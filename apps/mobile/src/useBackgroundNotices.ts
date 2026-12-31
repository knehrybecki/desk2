import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import type { IrohTransport, NoticePlace } from './irohTransport';

/**
 * Android: React Native stops the timers of the app when it leaves the screen, so a service in Kotlin
 * keeps the connections and shows the notices. This gives it the computers and the switch, and calls it
 * again at every return to the app: the permission may have changed in the settings of the phone.
 * `on` is null until the switch has been read. `chat` is the conversation on the screen. `stopped`: the
 * service refuses to run after "Stop" in its notification, and is called again when that is over.
 * `places`: all computers of this phone; a computer that is not named here any more shows nothing from then on.
 */
export function useBackgroundNotices(transport: IrohTransport, on: boolean | null, language: 'pl' | 'en', chat: string | null, stopped = false, places: NoticePlace[] = []): void {
  const node = transport.host?.node ?? null;
  const all = useRef(places);
  all.current = places;
  const key = JSON.stringify(places);
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    // For some 5 s after the app has left the screen Android still calls it visible, and a notice of
    // that time would be taken for seen.
    const say = (state?: string | null) => transport.setOpenChat(state === 'active' ? chat : null, state === 'active');
    say(AppState.currentState);
    const listener = AppState.addEventListener('change', say);
    return () => { listener.remove(); transport.setOpenChat(null, false); };
  }, [transport, chat]);
  useEffect(() => {
    if (Platform.OS !== 'android' || !node || on === null) return;
    const start = () => {
      transport.keepAlive(on, language, all.current).catch(() => {});
      // Behind another app they are still news. What another computer has to say stays until that one is on the screen.
      if (AppState.currentState === 'active') transport.clearNotices().catch(() => {});
    };
    // Also with the question of Android on top of the app: a change must not wait for the next return.
    start();
    const listener = AppState.addEventListener('change', (next) => { if (next === 'active') start(); });
    return () => listener.remove();
  }, [transport, node, on, language, stopped, key]);
}
