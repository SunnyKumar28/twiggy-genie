import { useEffect, useRef, useState } from 'react';
import { startLiveVoice } from './liveVoice.ts';

type Phase = 'idle' | 'permission' | 'recording' | 'transcribing';

export function VoiceInput({
  disabled,
  onActive,
  onPreview,
  onTranscript,
}: {
  disabled: boolean;
  onActive: (active: boolean) => void;
  onPreview: (text: string) => void;
  onTranscript: (text: string) => void;
}) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [message, setMessage] = useState('');
  const session = useRef<AbortController | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);

  useEffect(
    () => () => {
      const active = session.current;
      if (!active) return;
      session.current = null;
      active.abort();
      onActive(false);
    },
    [onActive],
  );

  async function start() {
    if (session.current) return;
    setMessage('');
    onPreview('');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setMessage('Microphone recording is unavailable in this browser. You can type your message.');
      return;
    }
    const active = new AbortController();
    session.current = active;
    onActive(true);
    setPhase('permission');

    function finish() {
      if (session.current !== active) return;
      recorder.current = null;
      session.current = null;
      onActive(false);
      if (!active.signal.aborted) setPhase('idle');
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const releaseMicrophone = () => stream.getTracks().forEach((track) => track.stop());
      if (active.signal.aborted) {
        releaseMicrophone();
        return;
      }
      active.signal.addEventListener(
        'abort',
        () => {
          releaseMicrophone();
          finish();
        },
        { once: true },
      );

      const preferred = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((type) =>
        MediaRecorder.isTypeSupported(type),
      );
      const recording = new MediaRecorder(stream, preferred ? { mimeType: preferred } : undefined);
      const live = startLiveVoice(stream, active.signal, onPreview);
      const chunks: Blob[] = [];
      recording.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recording.onerror = () => {
        if (active.signal.aborted) return;
        setMessage('Recording stopped. Try again or type your message.');
        active.abort();
        setPhase('idle');
      };
      recording.onstop = async () => {
        window.clearTimeout(timer);
        releaseMicrophone();
        if (active.signal.aborted) return;
        setPhase('transcribing');
        try {
          const final = await live?.finish();
          if (active.signal.aborted) return;
          if (final) {
            onTranscript(final);
            setMessage('Review the transcript, then send it.');
            return;
          }
          const audio = new Blob(chunks, { type: recording.mimeType || chunks[0]?.type });
          if (!audio.size) throw new Error('No audio was recorded. Try again.');
          const response = await fetch('/api/voice/transcribe', {
            method: 'POST',
            headers: { 'Content-Type': audio.type },
            body: audio,
            signal: active.signal,
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.message || 'Couldn’t transcribe your message.');
          if (typeof result.text !== 'string' || !result.text.trim())
            throw new Error('No speech was detected.');
          if (!active.signal.aborted) {
            onTranscript(result.text);
            setMessage('Review the transcript, then send it.');
          }
        } catch (error) {
          if (!active.signal.aborted) {
            setMessage(error instanceof Error ? error.message : 'Couldn’t transcribe your message.');
          }
        } finally {
          finish();
        }
      };
      const timer = window.setTimeout(() => {
        if (recording.state === 'recording') recording.stop();
      }, 25_000);
      active.signal.addEventListener(
        'abort',
        () => {
          window.clearTimeout(timer);
          if (recording.state === 'recording') recording.stop();
        },
        { once: true },
      );
      recorder.current = recording;
      recording.start();
      setPhase('recording');
    } catch (error) {
      if (active.signal.aborted) return;
      setMessage(
        error instanceof DOMException && error.name === 'NotAllowedError'
          ? 'Microphone permission was denied. Allow access in your browser or type your message.'
          : 'Couldn’t start the microphone. Check that it is connected or type your message.',
      );
      active.abort();
      finish();
      setPhase('idle');
    }
  }

  return (
    <div className="voice">
      <button
        className="voice-button"
        type="button"
        disabled={disabled || phase === 'permission' || phase === 'transcribing'}
        aria-label={phase === 'recording' ? 'Stop recording' : 'Dictate a message'}
        title={phase === 'recording' ? 'Stop recording' : 'Dictate a message'}
        onClick={() => {
          if (recorder.current?.state === 'recording') {
            setPhase('transcribing');
            recorder.current.stop();
          } else {
            void start();
          }
        }}
      >
        <span className={phase === 'recording' ? 'stop-icon' : 'mic-icon'} aria-hidden="true" />
      </button>
      {(phase !== 'idle' || message) && (
        <p className="voice-status" aria-live="polite">
          {phase === 'permission'
            ? 'Waiting for microphone permission…'
            : phase === 'recording'
              ? 'Listening… Tap Stop when you finish.'
              : phase === 'transcribing'
                ? 'Transcribing…'
                : message}
        </p>
      )}
    </div>
  );
}
