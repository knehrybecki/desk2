import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PhoneRights } from '@desk2/protocol';
import { Alert, Linking, Platform, Settings } from 'react-native';
import { NATIVE_UNAVAILABLE_MESSAGE, loadDeskIroh } from '../modules/desk-iroh/src';
import { ALL_RIGHTS } from './desk/logic';
import { DeskRemoteError, IrohTransport } from './irohTransport';
import { isPairingCode, PairingCodeError, parsePairingCode } from './pairingPayload';
import { stopSending } from './pushServer';
import { forgetPairedHost, getOrCreateSecretKey, loadPairedHost, savePairedHost } from './pairingStore';

export interface DeskTransportState {
  transport: IrohTransport;
  /** The saved pairing is still being read: nothing to show yet. */
  starting: boolean;
  /** A scanned, pasted or opened code that waits for the user's yes and for the rights. */
  ask: { url: string; name: string | null } | null;
  askFor: (url: string) => void;
  cancelAsk: () => void;
  pairFromUrl: (url: string, rights?: PhoneRights) => Promise<boolean>;
  disconnect: () => Promise<void>;
  /** A message for the user (toast), changes on every new event. */
  notice: { text: string; id: number } | null;
  /** Counts the desktops this app has switched to: everything that belongs to one desktop is keyed by it. */
  epoch: number;
}

const pl = {
  replaceTitle: 'Zmienić komputer?',
  replaceText: 'Ten telefon jest połączony z innym komputerem. Zastąpić go nowym? Trwająca rozmowa z tamtym zostanie zakończona.',
  cancel: 'Anuluj', replace: 'Zastąp', kept: 'Zostajesz przy dotychczasowym komputerze',
  token: 'Kod parowania jest zły, zużyty albo wygasł. Pokaż nowy na komputerze.',
  unreachable: 'Nie można połączyć się z komputerem. Sprawdź, czy Desk działa i zdalny dostęp jest włączony.',
  notCode: 'Wklej pełny link parowania desk://pair/.',
  native: NATIVE_UNAVAILABLE_MESSAGE,
};
const en: typeof pl = {
  replaceTitle: 'Change the computer?',
  replaceText: 'This phone is connected to another computer. Replace it with the new one? A call with the old one will end.',
  cancel: 'Cancel', replace: 'Replace', kept: 'You stay with the computer you had',
  token: 'The pairing code is wrong, used or out of date. Show a new one on the computer.',
  unreachable: 'Cannot reach the computer. Check that Desk is running and remote access is on.',
  notCode: 'Paste the whole pairing link desk://pair/.',
  native: 'This build has no connection module.',
};

/** Asks before a pairing link replaces the desktop the phone is paired with. */
function confirmReplaceDesktop(w: typeof pl): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      w.replaceTitle,
      w.replaceText,
      [
        { text: w.cancel, style: 'cancel', onPress: () => resolve(false) },
        { text: w.replace, style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) }
    );
  });
}

function describeError(e: unknown, w: typeof pl): string {
  // The exact reason is in Polish; in English the way out is the same for all of them.
  if (e instanceof PairingCodeError) return w === en ? en.token : e.message;
  if (e instanceof DeskRemoteError) {
    switch (e.code) {
      case 'token':
        return w.token;
      case 'timeout':
      case 'unreachable':
        return w.unreachable;
      default:
        return e.message;
    }
  }
  return e instanceof Error ? e.message : String(e);
}

/** A computer this iPhone leaves must not go on sending it notifications. One that is off keeps its list. */
async function leave(old: IrohTransport, next: string | undefined): Promise<void> {
  if (Platform.OS !== 'ios' || !old.host || old.host.node === next) return;
  // The next computer gets a key of its own, which ends the old one.
  // Without the server now, `useApplePush` tells it later.
  if (!next) void stopSending().catch(() => {});
  await Promise.race([old.pushToken(null, 'pl', null).catch(() => {}), new Promise((done) => setTimeout(done, 3000))]);
}

/** A computer answers a pairing at once or not at all; the native dialing would go on for 30 s. */
export const PAIR_MS = 20_000;

class Abandoned extends Error {}

/** One pairing: `unless` waits for a step of it, or throws `Abandoned` as soon as the user has chosen otherwise. */
class Pairing {
  over = false;
  end: () => void = () => {};
  private readonly ended = new Promise<void>((done) => { this.end = () => { this.over = true; done(); }; });
  constructor(readonly url: string) {}

  async unless<T>(step: Promise<T>): Promise<T> {
    const got = await Promise.race([step, this.ended.then(() => { throw new Abandoned(); })]);
    if (this.over) throw new Abandoned();
    return got;
  }
}

async function within<T>(ms: number, job: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new DeskRemoteError('timeout', 'pairing timed out')), ms); });
  try {
    return await Promise.race([job, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * An empty unpaired transport until a desktop is paired; never a demo fallback.
 * A `desk://pair/...` link (the QR code content) only asks; `pairFromUrl` connects after the user's yes.
 */
export function useDeskTransport(locale = 'pl'): DeskTransportState {
  const text = useRef(pl);
  text.current = locale === 'en' ? en : pl;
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
  const [starting, setStarting] = useState(!!native);
  const [ask, setAsk] = useState<DeskTransportState['ask']>(null);
  const [epoch, setEpoch] = useState(0);
  const [notice, setNotice] = useState<DeskTransportState['notice']>(null);
  const noticeId = useRef(0);
  const realRef = useRef<IrohTransport | null>(null);
  /** A computer being left: it is told that this phone no longer wants its notifications. */
  const leaving = useRef<Promise<unknown>>(Promise.resolve());
  // Resume and pairing run one after the other, never interleaved.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const serial = useCallback(<T,>(job: () => Promise<T>): Promise<T> => {
    const run = queue.current.then(job, job);
    queue.current = run.catch(() => {});
    return run;
  }, []);
  /** The pairing under way. Another choice ends it, so a silent computer never holds up the next one. */
  const pairing = useRef<Pairing | null>(null);
  const abandon = useCallback(() => { pairing.current?.end(); pairing.current = null; }, []);

  const say = useCallback((text: string) => {
    noticeId.current += 1;
    setNotice({ text, id: noticeId.current });
  }, []);

  const adopt = useCallback((t: IrohTransport | null) => {
    const old = realRef.current;
    realRef.current = t;
    setReal(t);
    setEpoch((n) => n + 1);
    if (old) {
      // A pairing that follows waits for it: the new computer's key must not come before the old one's end.
      const left = leave(old, t?.host?.node).catch(() => {}).finally(() => { old.close().catch(() => {}); });
      leaving.current = Promise.all([leaving.current, left]);
    }
  }, []);

  // Resume a saved pairing. The first request dials, so a sleeping computer does not hold up the start.
  useEffect(() => {
    if (!native) return;
    let cancelled = false;
    serial(async () => {
      // A pairing link that arrived first wins over the saved pairing.
      if (realRef.current) return;
      const host = await loadPairedHost();
      if (!host || cancelled) return;
      const t = new IrohTransport(native, await getOrCreateSecretKey(native), host);
      if (!cancelled && !realRef.current) adopt(t);
    }).catch((e) => say(describeError(e, text.current))).finally(() => { if (!cancelled) setStarting(false); });
    return () => {
      cancelled = true;
    };
  }, [adopt, native, say, serial]);

  const askFor = useCallback((url: string) => {
    if (!isPairingCode(url)) {
      say(text.current.notCode);
      return;
    }
    try {
      setAsk({ url: url.trim(), name: parsePairingCode(url).name });
      if (pairing.current?.url !== url.trim()) abandon();
    } catch (e) {
      say(describeError(e, text.current));
    }
  }, [abandon, say]);
  const cancelAsk = useCallback(() => { abandon(); setAsk(null); }, [abandon]);

  const pairFromUrl = useCallback(
    async (url: string, rights?: PhoneRights) => {
      if (!isPairingCode(url)) {
        say(text.current.notCode);
        return false;
      }
      if (!native) {
        say(text.current.native);
        return false;
      }
      abandon();
      const mine = new Pairing(url.trim());
      pairing.current = mine;
      return serial(async () => {
        let t: IrohTransport | null = null;
        let adopted = false;
        try {
          await mine.unless(leaving.current);
          // Replacing a paired desktop is the user's decision, never a side effect of a link.
          const current = realRef.current?.host?.node;
          if (current && current !== parsePairingCode(url).node && !(await mine.unless(confirmReplaceDesktop(text.current)))) {
            say(text.current.kept);
            return false;
          }
          t = new IrohTransport(native, await getOrCreateSecretKey(native), null);
          await mine.unless(within(PAIR_MS, t.pair(url, Platform.OS === 'android' ? 'Android' : 'iPhone', rights)));
          // From here it is this computer: what is saved and what is shown must stay the same one.
          if (t.host) await savePairedHost(t.host);
          adopt(t);
          adopted = true;
          setAsk((a) => (a && a.url !== mine.url ? a : null));
          return true;
        } catch (e) {
          if (!(e instanceof Abandoned)) say(describeError(e, text.current));
          return false;
        } finally {
          if (pairing.current === mine) pairing.current = null;
          // A rejected token still dialed: free the native client it allocated. Also when it gets there only later.
          if (t && !adopted) t.close().catch(() => {});
        }
      });
    },
    [abandon, adopt, native, say, serial]
  );

  const disconnect = useCallback(() => {
    abandon();
    return serial(async () => {
      await forgetPairedHost();
      adopt(null);
    });
  }, [abandon, adopt, serial]);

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
        pairFromUrl(devCode, ALL_RIGHTS).catch(() => {});
      }
    }
    // Other desk:// links (a notification that opens the inbox) belong to the shell.
    const open = (url: string | null | undefined) => { if (url && isPairingCode(url)) askFor(url); };
    Linking.getInitialURL().then(open).catch(() => {});
    const sub = Linking.addEventListener('url', ({ url }) => open(url));
    return () => sub.remove();
  }, [askFor, pairFromUrl]);

  // The background service of Android starts in `useBackgroundNotices`; without a computer it ends here.
  useEffect(() => {
    if (Platform.OS === 'android' && native && !starting && !real?.host) native.stopKeepAlive?.().catch(() => {});
  }, [native, real, starting]);

  return { transport: real ?? unpaired, starting, ask, askFor, cancelAsk, notice, epoch, pairFromUrl, disconnect };
}
