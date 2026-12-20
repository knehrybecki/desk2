import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadCallVoice } from './callVoice';

/** Reuse the call recognizer; only a human tap may request microphone permission. */
export function useDictation(enabled: boolean, onText: (text: string) => void, scope: string | null = null) {
  const voice = useMemo(() => loadCallVoice(), []);
  const [recording, setRecording] = useState(false);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState('');
  const generation = useRef(0);
  const running = useRef(false);
  const current = useRef({ enabled, onText });
  current.current = { enabled, onText };
  const stop = useCallback(() => {
    generation.current += 1;
    if (running.current) voice?.stopListening();
    running.current = false;
    setRecording(false);
    setInterim('');
  }, [voice]);
  useEffect(() => {
    if (!enabled) stop();
    return stop;
  }, [enabled, scope, stop]);
  const toggle = useCallback(async () => {
    if (running.current) { stop(); return; }
    if (!current.current.enabled) return;
    if (!voice) { setError('unavailable'); return; }
    const gen = ++generation.current;
    const valid = () => generation.current === gen && current.current.enabled;
    setError('');
    running.current = true;
    setRecording(true);
    try {
      const allowed = await voice.requestPermissions();
      if (!valid()) return;
      if (!allowed) { setError('permission'); stop(); return; }
      let delivered = false;
      voice.listen({
        onInterim: text => { if (valid()) setInterim(text); },
        onFinal: text => {
          if (!valid() || delivered || !text.trim()) return;
          delivered = true;
          current.current.onText(text.trim());
          stop();
        },
        onError: () => { if (valid()) { setError('recognition'); stop(); } },
        onEnd: () => { if (valid()) stop(); },
      }, {speaker:false});
    } catch {
      if (valid()) { setError('recognition'); stop(); }
    }
  }, [stop, voice]);
  return { recording, interim, error, toggle };
}
