import { useCallback, useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';
import type { IrohTransport } from './irohTransport';

/**
 * Android: "Stop" in the ongoing notification works without the app, so the app reads it at every
 * return. The panel of notifications does not hide the app: closing it brings only `focus`.
 */
export function useStoppedNotices(transport: IrohTransport): { stopped: boolean; clear: () => void } {
  const [stopped, setStopped] = useState(false);
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const read = () => setStopped(transport.noticesStopped());
    read();
    const listeners = [AppState.addEventListener('focus', read), AppState.addEventListener('change', (next) => { if (next === 'active') read(); })];
    return () => { for (const listener of listeners) listener.remove(); };
  }, [transport]);
  const clear = useCallback(() => { transport.clearStop(); setStopped(false); }, [transport]);
  return { stopped, clear };
}
