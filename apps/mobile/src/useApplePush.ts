import { useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { readApplePushToken } from './approvalNotificationService';
import { loadNotices } from './desk/memory';
import { DeskRemoteError } from './irohTransport';
import { allowSending, finishStopping, stopSending } from './pushServer';
import type { DeskTransport } from './transport';

const RETRY_MS = 15000;

/**
 * Gives Desk the address of this iPhone at Apple, so that notifications come while the app is asleep.
 * It repeats at every return to the app: Apple may change the address, and Desk may have lost it.
 * True once Desk has it. An app signed without the push entitlement gets no address and stays as it was.
 * `enabled` is null while the switch is being read or the user is being asked: nothing happens then.
 */
export function useApplePush(transport: DeskTransport, enabled: boolean | null, language: 'pl' | 'en'): boolean {
  const host = transport.pushHostId || '';
  const [on, setOn] = useState(false);
  const given = useRef<DeskTransport | null>(null);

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
  }, [host]);

  useEffect(() => {
    if (Platform.OS !== 'ios' || !host || !transport.pushToken) { setOn(false); return; }
    if (enabled === null) return;
    let alive = true, busy = false, done = false;
    const sync = async () => {
      if (!alive || busy || done || AppState.currentState !== 'active') return;
      busy = true;
      try {
        if (enabled) {
          const token = await readApplePushToken();
          if (!alive) return;
          // Not yet, perhaps: Apple may give the address a moment after the permission.
          if (!token) return;
          const right = await allowSending(token, host);
          if (!alive || !right) return;
          await transport.pushToken!(token, language, right.key);
          given.current = transport;
          if (alive) setOn(true);
          if (!(await right.registered)) return;
        } else {
          setOn(false);
          // A computer that was never given an address needs no news, unless "off" is what the user chose.
          if (given.current !== transport && (await loadNotices()) !== false) { done = true; return; }
          if (!alive) return;
          const stopped = stopSending();
          await transport.pushToken!(null, language, null);
          given.current = null;
          if (!(await stopped)) return;
        }
        done = true;
      } catch (e) {
        // An older Desk does not know the request: asking again will not teach it.
        if (e instanceof DeskRemoteError && e.code === 'bad_request') done = true;
      } finally {
        busy = false;
      }
    };
    void sync();
    const timer = setInterval(() => void sync(), RETRY_MS);
    const listener = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      done = false;
      void sync();
    });
    return () => { alive = false; clearInterval(timer); listener.remove(); };
  }, [transport, host, enabled, language]);

  return on;
}
