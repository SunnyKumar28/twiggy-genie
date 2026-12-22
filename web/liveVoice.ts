export function startLiveVoice(
  stream: MediaStream,
  signal: AbortSignal,
  onPreview: (text: string) => void,
) {
  if (!stream.getAudioTracks().length || !window.AudioContext || !window.AudioWorkletNode) return;

  let context: AudioContext;
  try {
    context = new AudioContext({ sampleRate: 16_000 });
  } catch {
    return;
  }
  if (!context.audioWorklet || context.sampleRate !== 16_000) {
    void context.close();
    return;
  }
  const address = new URL('/api/voice/live', window.location.href);
  address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(address);
  const waiting: ArrayBuffer[] = [];
  let stopped = false;
  let closed = false;
  let deadline: number | undefined;
  let resolveFinal: (text: string) => void = () => {};
  const final = new Promise<string>((resolve) => {
    resolveFinal = resolve;
  });

  function close(text = '') {
    if (closed) return;
    closed = true;
    window.clearTimeout(deadline);
    ws.close();
    if (context.state !== 'closed') void context.close();
    resolveFinal(text);
  }

  const sendAudio = (buffer: ArrayBuffer) => {
    if (ws.bufferedAmount > 64_000) return close();
    ws.send(buffer);
  };
  ws.onopen = () => {
    for (const buffer of waiting.splice(0)) {
      if (closed) break;
      sendAudio(buffer);
    }
    if (stopped && !closed) ws.send('end');
  };
  ws.onclose = () => close();
  ws.onerror = () => close();
  ws.onmessage = (message) => {
    try {
      const data = JSON.parse(message.data);
      if (typeof data.text !== 'string') return;
      if (data.type === 'done') close(data.text);
      if (data.type === 'preview') onPreview(data.text);
    } catch {
      close();
    }
  };
  signal.addEventListener('abort', () => close(), { once: true });
  void context.audioWorklet
    .addModule('/voice-capture.js')
    .then(async () => {
      if (closed || stopped) return;
      const source = context.createMediaStreamSource(stream);
      const processor = new AudioWorkletNode(context, 'voice-capture', {
        channelCount: 1,
        channelCountMode: 'explicit',
      });
      processor.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
        if (stopped || closed) return;
        if (ws.readyState === WebSocket.OPEN) sendAudio(data);
        else if (waiting.length < 64) waiting.push(data);
        else close();
      };
      // The worklet emits audio data to the app and sends silence to the speakers.
      source.connect(processor).connect(context.destination);
      await context.resume();
    })
    .catch(() => close());

  return {
    async finish() {
      if (!stopped && !closed) {
        stopped = true;
        if (ws.readyState === WebSocket.OPEN) ws.send('end');
        deadline = window.setTimeout(() => close(), 4000);
      }
      return final;
    },
  };
}
