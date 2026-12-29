import { useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { readApplePushToken } from './approvalNotificationService';
import { loadNotices } from './desk/memory';
import { DeskRemoteError } from './irohTransport';
import { allowSending, finishStopping, stopSending } from './pushServer';
import type { DeskTransport } from './transport';

const RETRY_MS = 15000;
/** A computer that is not on the screen and does not answer: each try dials for up to 30 s. */
const RETRY_OTHER_MS = 60000;

/**
 * Gives every computer the address of this iPhone at Apple, so that notifications come while the app is asleep.
 * It repeats at every return to the app: Apple may change the address, and Desk may have lost it.
 * True once the computer on the screen (`shown`) has it. An app signed without the push entitlement gets no address
 * and stays as it was. `enabled` is null while the switch is being read or the user is being asked: nothing happens then.
 */
export function useApplePush(shown: DeskTransport, enabled: boolean | null, language: 'pl' | 'en', others: DeskTransport[] = [], onKeys?: () => void): boolean {
  const host = shown.pushHostId || '';
  const [on, setOn] = useState(false);
  const given = useRef(new Set<DeskTransport>());
  const rest = useRef(others);
  rest.current = others;
  const hosts = others.map((t) => t.pushHostId).join('\n');

  // A computer left while the server was away: also without any computer now.
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    let busy = false, done = false;
    const finish = async () => {
      if (busy || done || AppState.currentState !== 'active') return;
      busy = true;
      done = await finishStopping().catch(() => false);
      busy = false;
    };
    void finish();
    const timer = setInterval(() => void finish(), RETRY_MS);
    const listener = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      done = false;
      void finish();
    });
    return () => { clearInterval(timer); listener.remove(); };
  }, [host, hosts]);

  useEffect(() => {
    if (Platform.OS !== 'ios' || !host || !shown.pushToken) { setOn(false); return; }
    if (enabled === null) return;
    let alive = true, busy = false, done = false;
    /** The computers that have heard it since the app came to the front, and when to ask the silent ones again. */
    let told = new Set<DeskTransport>();
    let again = new Map<DeskTransport, number>();
    const all = [shown, ...rest.current.filter((t) => t.pushHostId && t.pushToken)];
    /** Tells one computer; false when it is worth another try. */
    const inform = async (one: DeskTransport, token: string | null, key: string | null): Promise<boolean> => {
      if (told.has(one)) return true;
      if ((again.get(one) ?? 0) > Date.now()) return false;
      try {
        await one.pushToken!(token, language, key);
      } catch (e) {
        // An older Desk does not know the request: asking again will not teach it.
        if (!(e instanceof DeskRemoteError && e.code === 'bad_request')) {
          if (one !== shown) again.set(one, Date.now() + RETRY_OTHER_MS);
          return false;
        }
        told.add(one);
        return true;
      }
      told.add(one);
      if (token) given.current.add(one); else given.current.delete(one);
      if (one === shown && alive) setOn(!!token);
      return true;
    };
    const sync = async () => {
      if (!alive || busy || done || AppState.currentState !== 'active') return;
      busy = true;
      try {
        if (enabled) {
          const token = await readApplePushToken();
          if (!alive) return;
          // Not yet, perhaps: Apple may give the address a moment after the permission.
          if (!token) return;
          const right = await allowSending(token, host, all.map((t) => t.pushHostId!));
          if (!alive || !right) return;
          onKeys?.();
          // At once: a computer that is off must not hold up the others.
          const heard = await Promise.all(all.map((one) => {
            const key = right.keyOf(one.pushHostId!);
            return key === undefined ? true : inform(one, token, key);
          }));
          if (!(await right.registered) || heard.includes(false)) return;
        } else {
          setOn(false);
          // A computer that was never given an address needs no news, unless "off" is what the user chose.
          const off = (await loadNotices()) === false;
          if (!alive) return;
          const news = all.filter((one) => off || given.current.has(one));
          if (!news.length) { done = true; return; }
          const stopped = stopSending();
          const heard = await Promise.all(news.map((one) => inform(one, null, null)));
          if (!(await stopped) || heard.includes(false)) return;
        }
        done = true;
      } catch {
        // Tried again in a moment.
      } finally {
        busy = false;
      }
    };
    void sync();
    const timer = setInterval(() => void sync(), RETRY_MS);
    const listener = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      done = false;
      told = new Set();
      again = new Map();
      void sync();
    });
    return () => { alive = false; clearInterval(timer); listener.remove(); };
  }, [shown, host, hosts, enabled, language, onKeys]);

  return on;
}
