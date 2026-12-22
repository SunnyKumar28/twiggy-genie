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
