import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import type { IrohTransport } from './irohTransport';

/**
 * Android: React Native stops the timers of the app when it leaves the screen, so a service in Kotlin
 * keeps the connection and shows the notices. This gives it the computer and the switch, and calls it
 * again at every return to the app: the permission may have changed in the settings of the phone.
 * `on` is null until the switch has been read. `chat` is the conversation on the screen. `stopped`: the
 * service refuses to run after "Stop" in its notification, and is called again when that is over.
 */
export function useBackgroundNotices(transport: IrohTransport, on: boolean | null, language: 'pl' | 'en', chat: string | null, stopped = false): void {
  const node = transport.host?.node ?? null;
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    // For some 5 s after the app has left the screen Android still calls it visible, and a notice of
    // that time would be taken for seen.
    const say = (state?: string | null) => transport.setOpenChat(state === 'active' ? chat : null);
    say(AppState.currentState);
    const listener = AppState.addEventListener('change', say);
    return () => { listener.remove(); transport.setOpenChat(null); };
  }, [transport, chat]);
  useEffect(() => {
    if (Platform.OS !== 'android' || !node || on === null) return;
    const start = () => {
      transport.keepAlive(on, language).catch(() => {});
      // Behind another app they are still news.
      if (AppState.currentState === 'active') transport.clearNotices().catch(() => {});
    };
    // Also with the question of Android on top of the app: a change must not wait for the next return.
    start();
    const listener = AppState.addEventListener('change', (next) => { if (next === 'active') start(); });
    return () => listener.remove();
  }, [transport, node, on, language, stopped]);
}
