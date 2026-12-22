import { Problem } from './commerce.ts';

export function sarvamVoiceKey() {
  return (
    process.env.SARVAM_API_KEY ||
    (process.env.LLM_BASE_URL?.startsWith('https://api.sarvam.ai/')
      ? process.env.LLM_API_KEY
      : undefined)
  );
}

const audioFormats: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'mp4',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
};

export async function transcribeVoice(recording: unknown, contentType: string) {
  const type = contentType.split(';')[0].trim().toLowerCase();
  if (!Object.hasOwn(audioFormats, type) || !Buffer.isBuffer(recording) || !recording.length) {
    throw new Problem('INVALID_AUDIO', 'Record a short voice message and try again.', 415);
  }
  const key = sarvamVoiceKey();
  if (!key)
    throw new Problem(
      'VOICE_UNAVAILABLE',
      'Voice input is unavailable. You can type your message.',
      503,
    );

  const body = new FormData();
  body.set('file', new Blob([new Uint8Array(recording)], { type }), 'voice.' + audioFormats[type]);
  body.set('model', 'saaras:v4');
  body.set('mode', 'translate');

  try {
    const response = await fetch('https://api.sarvam.ai/speech-to-text', {
      method: 'POST',
      headers: { 'api-subscription-key': key },
      body,
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      console.warn('Voice transcription rejected with HTTP ' + response.status);
      throw new Error('Transcription unavailable');
    }
    const result = await response.json();
    const text = typeof result.transcript === 'string' ? result.transcript.trim() : '';
    if (!text)
      throw new Problem('NO_SPEECH', 'No speech was detected. Try again or type your message.', 422);
    return text.slice(0, 1000);
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem(
      'VOICE_FAILED',
      'Couldn’t transcribe the recording. Try again or type your message.',
      502,
    );
  }
}
