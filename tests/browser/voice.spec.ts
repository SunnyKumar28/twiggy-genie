import { expect, test } from '@playwright/test';

test('voice dictation drafts editable text and sends it only after the user clicks Send', async ({
  page,
}) => {
  await page.addInitScript(() => {
    let attempts = 0;
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => {
        if (++attempts === 1) throw new DOMException('Denied', 'NotAllowedError');
        return new MediaStream();
      },
    });
    class TestRecorder {
      static isTypeSupported() {
        return true;
      }
      mimeType = 'audio/webm';
      state = 'inactive';
      ondataavailable?: (event: { data: Blob }) => void;
      onstop?: () => void;
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['audio'], { type: this.mimeType }) });
        this.onstop?.();
      }
    }
    Object.defineProperty(window, 'MediaRecorder', { value: TestRecorder });
  });
  let chatRequests = 0;
  await page.route('**/api/chat', async (route) => {
    chatRequests++;
    expect(route.request().postDataJSON()).toEqual({ text: 'show me spicy chicken' });
    await route.continue();
  });
  await page.route('**/api/voice/transcribe', async (route) => {
    expect(route.request().headers()['content-type']).toBe('audio/webm');
    expect(route.request().postData()).toBe('audio');
    await route.fulfill({ json: { text: 'show me chicken' } });
  });
  await page.goto('/');
  await page.getByLabel('Email').fill('voice-browser@example.com');
  await page.getByLabel('Password').fill('browser-test-password');
  await page.getByLabel('Delivery address').fill('Bengaluru city centre');
  await page.getByLabel('Diet').selectOption('nonveg');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();

  const mic = page.getByRole('button', { name: 'Dictate a message' });
  const composer = page.getByRole('textbox', { name: 'Message Genie' });
  await mic.click();
  await expect(page.getByText(/microphone permission was denied/i)).toBeVisible();
  await mic.click();
  await expect(page.getByText(/listening/i)).toBeVisible();
  await page.getByRole('button', { name: 'Stop recording' }).click();
  await expect(composer).toHaveValue('show me chicken');
  expect(chatRequests).toBe(0);
  await composer.fill('show me spicy chicken');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.locator('.choices button').first()).toContainText(/chicken/i);
  expect(chatRequests).toBe(1);
});

test('live speech updates the draft while the mic is recording', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => ({
        getAudioTracks: () => [{}],
        getTracks: () => [{ stop() {} }],
      }),
    });
    class Recorder {
      static isTypeSupported() {
        return true;
      }
      state = 'inactive';
      onstop?: () => void;
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    }
    const node = { connect: () => node };
    Object.defineProperty(window, 'MediaRecorder', { value: Recorder });
    Object.defineProperty(window, 'AudioContext', {
      value: class {
        sampleRate = 16000;
        state = 'running';
        destination = node;
        audioWorklet = { addModule: async () => {} };
        createMediaStreamSource() {
          return node;
        }
        async close() {
          this.state = 'closed';
        }
        async resume() {}
      },
    });
    Object.defineProperty(window, 'AudioWorkletNode', {
      value: class {
        port = {};
        connect() {
          return node;
        }
      },
    });
  });
  let sendNextPreview = () => {};
  await page.routeWebSocket('**/api/voice/live', (socket) => {
    socket.send(JSON.stringify({ type: 'preview', text: 'spicy chicken' }));
    sendNextPreview = () =>
      socket.send(JSON.stringify({ type: 'preview', text: 'spicy chicken with roti' }));
    socket.onMessage((message) => {
      if (message === 'end')
        socket.send(JSON.stringify({ type: 'done', text: 'spicy chicken with roti' }));
    });
  });
  await page.route('**/api/chat', () => {
    throw new Error('Dictation unexpectedly submitted the draft');
  });
  await page.goto('/');
  await page.getByLabel('Email').fill('live-voice-browser@example.com');
  await page.getByLabel('Password').fill('browser-test-password');
  await page.getByLabel('Delivery address').fill('Bengaluru city centre');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();

  const draft = page.getByRole('textbox', { name: 'Message Genie' });
  await draft.fill('Find me');
  await page.getByRole('button', { name: 'Dictate a message' }).click();
  await expect(draft).toHaveValue('Find me spicy chicken');
  sendNextPreview();
  await expect(draft).toHaveValue('Find me spicy chicken with roti');
  await expect(page.getByRole('button', { name: 'Send message' })).toBeDisabled();
  await page.getByRole('button', { name: 'Stop recording' }).click();
  await expect(page.getByRole('button', { name: 'Send message' })).toBeEnabled();
  await expect(draft).toHaveValue('Find me spicy chicken with roti');
  await expect(draft).toBeEditable();
});
