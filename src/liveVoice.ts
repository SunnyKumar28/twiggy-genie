import type { IncomingMessage, Server } from 'node:http';
import WebSocket, { WebSocketServer } from 'ws';
import { sarvamVoiceKey } from './voice.ts';

const sampleRate = 16_000;
const maxAudioBytes = sampleRate * 2 * 27;
const maxSessions = 24;

function relay(client: WebSocket, key: string) {
  const url = new URL('wss://api.sarvam.ai/speech-to-text-realtime/ws');
  url.search = new URLSearchParams({
    language_code: 'auto',
    model: 'saaras:v4',
    mode: 'translate',
    stream_type: 'fast',
    encoding: 'linear16',
    sample_rate: String(sampleRate),
  }).toString();
  const provider = new WebSocket(url, {
    headers: { 'api-subscription-key': key },
    handshakeTimeout: 5000,
  });
  const queued: Buffer[] = [];
  const segments = new Map<number, string>();
  let ending = false;
  let ready = false;
  let total = 0;
  const timeout = setTimeout(() => client.close(1000), 32_000);
  const finish = (text: string) => {
    if (client.readyState !== WebSocket.OPEN) return;
    client.send(JSON.stringify({ type: 'done', text }));
    client.close(1000);
  };
  const fullText = (partial?: { index: number; text: string }) => {
    const ordered = new Map(segments);
    if (partial) ordered.set(partial.index, partial.text);
    return [...ordered.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, text]) => text.trim())
      .filter(Boolean)
      .join(' ')
      .slice(0, 1000);
  };

  client.on('message', (data, binary) => {
    if (ending) return;
    if (!binary) {
      if (data.toString() !== 'end') return client.close(1003);
      ending = true;
      if (ready) provider.send(JSON.stringify({ event: 'end' }));
      return;
    }
    if (!Buffer.isBuffer(data) || data.length % 2) return client.close(1003);
    total += data.length;
    if (total > maxAudioBytes || provider.bufferedAmount > 128_000) return client.close(1009);
    if (ready) provider.send(data, { binary: true });
    else queued.push(data);
  });
  provider.on('message', (data) => {
    if (client.readyState !== WebSocket.OPEN) return;
    try {
      const event = JSON.parse(data.toString());
      if (event.event === 'session.begin') {
        ready = true;
        for (const frame of queued.splice(0)) provider.send(frame, { binary: true });
        if (ending) provider.send(JSON.stringify({ event: 'end' }));
      }
      if (event.event === 'transcript.partial' || event.event === 'transcript.final') {
        if (typeof event.text !== 'string' || typeof event.utterance_idx !== 'number') return;
        if (event.event === 'transcript.final') segments.set(event.utterance_idx, event.text);
        client.send(
          JSON.stringify({
            type: 'preview',
            text: fullText({ index: event.utterance_idx, text: event.text }),
          }),
        );
      }
      if (event.event === 'session.end') finish(fullText());
      if (event.event === 'error' && event.is_fatal) finish('');
    } catch {
      finish('');
    }
  });
  provider.on('error', () => finish(''));
  provider.on('close', () => finish(''));
  client.on('error', () => client.terminate());
  client.on('close', () => {
    clearTimeout(timeout);
    provider.terminate();
  });
}

export function attachLiveVoice(
  server: Server,
  authorize: (request: IncomingMessage) => Promise<string>,
) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const active = new Set<string>();
  server.on('upgrade', async (request, socket, head) => {
    const reject = (status: string) =>
      socket.end('HTTP/1.1 ' + status + '\r\nConnection: close\r\n\r\n');
    socket.on('error', () => socket.destroy());
    if (request.url !== '/api/voice/live') return reject('404 Not Found');
    try {
      const owner = await authorize(request);
      const key = sarvamVoiceKey();
      if (socket.destroyed) return;
      if (!key) return reject('503 Service Unavailable');
      if (active.has(owner) || active.size >= maxSessions) return reject('429 Too Many Requests');
      sockets.handleUpgrade(request, socket, head, (client) => {
        active.add(owner);
        client.once('close', () => active.delete(owner));
        relay(client, key);
      });
    } catch {
      reject('401 Unauthorized');
    }
  });
  return () => {
    for (const socket of sockets.clients) socket.close(1001);
    sockets.close();
  };
}
