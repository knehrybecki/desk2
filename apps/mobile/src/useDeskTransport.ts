import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Linking, Platform, Settings } from 'react-native';
import { NATIVE_UNAVAILABLE_MESSAGE, loadDeskIroh } from '../modules/desk-iroh/src';
import { DeskRemoteError, IrohTransport } from './irohTransport';
import { isPairingCode, PairingCodeError, parsePairingCode } from './pairingPayload';
import { getOrCreateSecretKey, loadPairedHost, savePairedHost } from './pairingStore';
import type { DeskTransport } from './transport';

export interface DeskTransportState {
  transport: DeskTransport;
  pairFromUrl: (url: string) => Promise<boolean>;
  /** A message for the user (toast), changes on every new event. */
  notice: { text: string; id: number } | null;
  /** Counts the desktops this app has switched to: everything that belongs to one desktop is keyed by it. */
  epoch: number;
}

/** Asks before a pairing link replaces the desktop the phone is paired with. */
export function confirmReplaceDesktop(): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      'Zmienić komputer?',
      'Ten telefon jest sparowany z innym komputerem. Zastąpić go nowym? Trwająca rozmowa z tamtym zostanie zakończona.',
      [
        { text: 'Anuluj', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Zastąp', style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) }
    );
  });
}

function describeError(e: unknown): string {
  if (e instanceof PairingCodeError) return e.message;
  if (e instanceof DeskRemoteError) {
    switch (e.code) {
      case 'token':
        return 'Kod parowania jest zły, zużyty albo wygasł. Pokaż nowy na komputerze.';
      case 'timeout':
      case 'unreachable':
        return 'Nie można połączyć się z komputerem. Sprawdź, czy Desk działa i zdalny dostęp jest włączony.';
      default:
        return e.message;
    }
  }
  return e instanceof Error ? e.message : String(e);
}

/**
 * An empty unpaired transport until a desktop is paired; never a demo fallback.
 * Pairing happens when the app opens a `desk://pair/...` link (the QR code content).
 */
export function useDeskTransport(): DeskTransportState {
  const native = useMemo(() => loadDeskIroh(), []);
  // No host means IrohTransport refuses all RPCs before reaching this adapter.
  const unpaired = useMemo(() => new IrohTransport(native ?? {
    generateSecretKey: () => { throw new Error('Native transport unavailable'); },
    publicId: async () => { throw new Error('Native transport unavailable'); },
    connect: async () => { throw new Error('Native transport unavailable'); },
    request: async () => { throw new Error('Native transport unavailable'); },
    close: async () => {},
  }, '', null), [native]);
  const [real, setReal] = useState<IrohTransport | null>(null);
  const [epoch, setEpoch] = useState(0);
  const [notice, setNotice] = useState<DeskTransportState['notice']>(null);
  const noticeId = useRef(0);
  const realRef = useRef<IrohTransport | null>(null);
  // Resume and pairing run one after the other, never interleaved.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const serial = useCallback(<T,>(job: () => Promise<T>): Promise<T> => {
    const run = queue.current.then(job, job);
    queue.current = run.catch(() => {});
    return run;
  }, []);

  const say = useCallback((text: string) => {
    noticeId.current += 1;
    setNotice({ text, id: noticeId.current });
  }, []);

  const adopt = useCallback((t: IrohTransport) => {
    const old = realRef.current;
    realRef.current = t;
    setReal(t);
    setEpoch((n) => n + 1);
    old?.close().catch(() => {});
  }, []);

  // Resume a saved pairing.
  useEffect(() => {
    if (!native) return;
    let cancelled = false;
    serial(async () => {
      // A pairing link that arrived first wins over the saved pairing.
      if (realRef.current) return;
      const host = await loadPairedHost();
      if (!host || cancelled) return;
      const t = new IrohTransport(native, await getOrCreateSecretKey(native), host);
      try {
        await t.listSessions();
      } catch (e) {
        say(describeError(e));
        // Retain the saved peer while offline, so a later retry can reconnect.
      }
      if (!cancelled && !realRef.current) adopt(t);
      else t.close().catch(() => {});
    }).catch((e) => say(describeError(e)));
    return () => {
      cancelled = true;
    };
  }, [adopt, native, say, serial]);

  // Pair from a desk://pair/... link.
  const pairFromUrl = useCallback(
    async (url: string) => {
      if (!isPairingCode(url)) {
        say('Wklej pełny link parowania desk://pair/.');
        return false;
      }
      if (!native) {
        say(NATIVE_UNAVAILABLE_MESSAGE);
        return false;
      }
      return serial(async () => {
        let t: IrohTransport | null = null;
        let adopted = false;
        try {
          // Replacing a paired desktop is the user's decision, never a side effect of a link.
          const current = realRef.current?.host?.node;
          if (current && current !== parsePairingCode(url).node && !(await confirmReplaceDesktop())) {
            say('Zostajesz przy dotychczasowym komputerze');
            return false;
          }
          t = new IrohTransport(native, await getOrCreateSecretKey(native), null);
          await t.pair(url, Platform.OS === 'android' ? 'Android' : 'iPhone');
          if (t.host) await savePairedHost(t.host);
          adopt(t);
          adopted = true;
          say('Sparowano z komputerem');
          return true;
        } catch (e) {
          say(describeError(e));
          return false;
        } finally {
          // A rejected token still dialed: free the native client it allocated.
          if (t && !adopted) t.close().catch(() => {});
        }
      });
    },
    [adopt, native, say, serial]
  );

  useEffect(() => {
    // Dev builds only: a code placed in NSUserDefaults (`xcrun simctl spawn booted defaults
    // write <bundle id> desk2.devPairCode '<desk://pair/...>'`) pairs without the system
    // "open in app?" prompt, for automated end-to-end runs on the simulator.
    if (__DEV__ && Platform.OS === 'ios') {
      const devCode = Settings.get('desk2.devPairCode');
      // A value written from outside the app (simctl) is not removed by Settings.set, so
      // remember the code that was used instead of pairing with it again on every launch.
      if (typeof devCode === 'string' && devCode && Settings.get('desk2.devPairCodeUsed') !== devCode) {
        Settings.set({ 'desk2.devPairCodeUsed': devCode });
        pairFromUrl(devCode).catch(() => {});
      }
    }
    Linking.getInitialURL()
      .then((url) => (url ? pairFromUrl(url) : undefined))
      .catch(() => {});
    const sub = Linking.addEventListener('url', ({ url }) => {
      pairFromUrl(url).catch(() => {});
    });
    return () => sub.remove();
  }, [pairFromUrl]);

  // Keep the P2P iroh tunnel alive on Android while paired so approvals, bot replies,
  // and full-screen calls arrive immediately in the background without Firebase/cloud push.
  useEffect(() => {
    if (Platform.OS !== 'android' || !native) return;
    if (real?.host) {
      native.startKeepAlive?.('Desk P2P', 'Połączono z komputerem przez iroh — powiadomienia aktywne').catch(() => {});
    } else {
      native.stopKeepAlive?.().catch(() => {});
    }
  }, [native, real]);

  return { transport: real ?? unpaired, notice, epoch, pairFromUrl };
}
