import { useCallback, useEffect, useRef, useState } from 'react';
import type { PhoneAction, PhoneInput, PhoneScreen } from '@desk2/protocol';
import { squeeze } from './logic';

type Act = <R>(action: PhoneAction) => Promise<R>;

/** `n` counts the pictures, so the same picture seen twice is still two of them. */
export interface Frame { n: number; uri: string; width: number; height: number; screen: { w: number; h: number } }

/** The picture of the screen, asked for again after each answer while `on`. */
export function useScreen(act: Act, on: boolean, width: number, pause: number) {
  const [frame, setFrame] = useState<Frame | null>(null);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const [error, setError] = useState('');
  /** Movements that the picture does not show yet: until they arrive its pointer is old. */
  const ahead = useRef(0);
  const count = useRef(0);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last: string | null = null;
    const next = async () => {
      let wait = pause;
      const moved = ahead.current;
      try {
        const shot = await act<PhoneScreen>({ kind: 'screen', width, after: last });
        if (!alive) return;
        last = shot.id;
        if (shot.jpeg) setFrame({ n: count.current += 1, uri: `data:image/jpeg;base64,${shot.jpeg}`, width: shot.width, height: shot.height, screen: shot.screen });
        if (moved === ahead.current) setPointer(shot.pointer);
        setError('');
      } catch (e) {
        if (!alive) return;
        setError(e instanceof Error ? e.message : String(e));
        wait = 3000;
      }
      timer = setTimeout(() => { void next(); }, wait);
    };
    void next();
    return () => { alive = false; clearTimeout(timer); };
  }, [act, on, pause, width]);
  /** Moves the drawn pointer at once; the computer corrects it with the next picture. */
  const nudge = useCallback((dx: number, dy: number, area: { w: number; h: number }) => {
    ahead.current += 1;
    setPointer((p) => p && { x: Math.min(area.w, Math.max(0, p.x + dx)), y: Math.min(area.h, Math.max(0, p.y + dy)) });
  }, []);
  return { frame, pointer, error, nudge };
}

/** Sends what the fingers do: one request at a time, in order, with the movements in between joined. */
export function useHand(act: Act, onError: (e: unknown) => void) {
  const queue = useRef<PhoneInput[]>([]);
  const busy = useRef(false);
  const fail = useRef(onError);
  fail.current = onError;
  const flush = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      while (queue.current.length) {
        const all = squeeze(queue.current);
        queue.current = all.slice(64);
        await act({ kind: 'input', events: all.slice(0, 64) });
      }
    } catch (e) {
      // What waited belongs to a moment that has passed.
      queue.current = [];
      fail.current(e);
    } finally {
      busy.current = false;
    }
  }, [act]);
  return useCallback((...events: PhoneInput[]) => {
    queue.current.push(...events);
    void flush();
  }, [flush]);
}
