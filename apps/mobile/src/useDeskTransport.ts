import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PhoneRights } from '@desk2/protocol';
import { AppState, Linking, Platform, Settings } from 'react-native';
import { NATIVE_UNAVAILABLE_MESSAGE, loadDeskIroh } from '../modules/desk-iroh/src';
import { ALL_RIGHTS } from './desk/logic';
import { loadComputer, saveComputer } from './desk/memory';
import { offlineQueue } from './desk/offlineQueue';
import { DeskRemoteError, IrohTransport } from './irohTransport';
import { isPairingCode, PairingCodeError, parsePairingCode } from './pairingPayload';
import { dropSending, hostOfTag } from './pushServer';
import { noticeReplyFailed, subscribeToNoticeReplies } from './approvalNotificationService';
import { APPROVAL_RESPONSE_TTL_SEC } from './approvalNotifications';
import { dropHost, getOrCreateSecretKey, loadHosts, MAX_HOSTS, saveHosts, type SavedHost, type SavedHosts } from './pairingStore';

export interface DeskTransportState {
  transport: IrohTransport;
  /** The saved pairing is still being read: nothing to show yet. */
  starting: boolean;
  /** A scanned, pasted or opened code that waits for the user's yes and for the rights. */
  ask: { url: string; name: string | null } | null;
  askFor: (url: string) => void;
  cancelAsk: () => void;
  pairFromUrl: (url: string, rights?: PhoneRights) => Promise<boolean>;
  /** Every computer of this phone, in the order in which they were added; `transport` belongs to one of them. */
  computers: { host: SavedHost; transport: IrohTransport }[];
  /** Brings another computer on the screen. The connections of all of them stay as they are. */
  choose: (node: string) => Promise<void>;
  /** The name in this phone only; empty: as the computer calls itself. */
  rename: (node: string, label: string) => Promise<void>;
  /** Leaves this one computer, the others stay. */
  disconnect: (node: string) => Promise<void>;
  /** A message for the user (toast), changes on every new event. */
  notice: { text: string; id: number } | null;
  /** Counts the changes of the desktop on the screen: everything that belongs to one desktop is keyed by it. */
  epoch: number;
}

const pl = {
  replyFailed: 'Nie udało się potwierdzić wysłania odpowiedzi. Sprawdź rozmowę w Desku.',
  tooMany: 'Ten telefon ma już 10 komputerów. Rozłącz któryś, żeby dodać nowy.',
  token: 'Kod parowania jest zły, zużyty albo wygasł. Pokaż nowy na komputerze.',
  unreachable: 'Nie można połączyć się z komputerem. Sprawdź, czy Desk działa i zdalny dostęp jest włączony.',
  notCode: 'Wklej pełny link parowania desk://pair/.',
  native: NATIVE_UNAVAILABLE_MESSAGE,
};
const en: typeof pl = {
  replyFailed: 'Could not confirm delivery. Check the conversation in Desk.',
  tooMany: 'This phone already has 10 computers. Disconnect one to add another.',
  token: 'The pairing code is wrong, used or out of date. Show a new one on the computer.',
  unreachable: 'Cannot reach the computer. Check that Desk is running and remote access is on.',
  notCode: 'Paste the whole pairing link desk://pair/.',
  native: 'This build has no connection module.',
};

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
async function leave(old: IrohTransport): Promise<void> {
  if (Platform.OS !== 'ios' || !old.host) return;
  // Only its own key ends. Without the server now, `useApplePush` tells it later.
  void dropSending(old.host.node).catch(() => {});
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

interface Known { all: DeskTransportState['computers']; at: string | null }
const NOBODY: Known = { all: [], at: null };
const current = (known: Known) => known.all.find((c) => c.host.node === known.at);
const saved = (known: Known): SavedHosts => ({ hosts: known.all.map((c) => c.host), at: known.at });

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
  const [known, setKnown] = useState<Known>(NOBODY);
  const [starting, setStarting] = useState(!!native);
  const [ask, setAsk] = useState<DeskTransportState['ask']>(null);
  const [epoch, setEpoch] = useState(0);
  const [notice, setNotice] = useState<DeskTransportState['notice']>(null);
  const noticeId = useRef(0);
  const knownRef = useRef<Known>(NOBODY);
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

  /** What is shown from now on. Another computer on the screen, or the same one paired anew, starts everything afresh. */
  const adopt = useCallback((next: Known) => {
    const before = knownRef.current;
    knownRef.current = next;
    setKnown(next);
    if (current(before)?.transport !== current(next)?.transport) setEpoch((n) => n + 1);
  }, []);

  // Resume the saved pairings. The first request dials, so a sleeping computer does not hold up the start.
  useEffect(() => {
    if (!native) return;
    let cancelled = false;
    let cancelWait: (() => void) | undefined;
    const resume = async () => {
      const { hosts, at } = await loadHosts();
      if (!hosts.length || cancelled) return;
      const key = await getOrCreateSecretKey(native);
      if (!cancelled) adopt({ all: hosts.map((host) => ({ host, transport: new IrohTransport(native, key, host) })), at });
    };
    serial(async () => {
      try { await resume(); } catch (e) {
        // A Watch reply can launch the app while its WHEN_UNLOCKED keys are unavailable.
        if (cancelled || Platform.OS !== 'ios' || AppState.currentState === 'active') throw e;
        await new Promise<void>((done) => {
          const sub = AppState.addEventListener('change', (state) => { if (state === 'active') cancelWait?.(); });
          cancelWait = () => { sub.remove(); done(); };
        });
        if (!cancelled) await resume();
      }
    }).catch((e) => say(describeError(e, text.current))).finally(() => { if (!cancelled) setStarting(false); });
    return () => {
      cancelled = true;
      cancelWait?.();
    };
  }, [adopt, native, say, serial]);

  // Above the per-computer shell so that switching computers cannot replay a reply or redirect it.
  useEffect(() => {
    if (!native || Platform.OS !== 'ios') return;
    return subscribeToNoticeReplies((message) => {
      const task = native.beginNoticeReply?.().catch(() => undefined);
      // Resolve after resume and any pending unpair. Do not hold up pairing while dialing.
      void serial(async () => {
        const node = await hostOfTag(message.from);
        const target = knownRef.current.all.find((c) => c.host.node === node)?.transport;
        if (!node || target?.host?.node !== node || Date.now() - message.date >= APPROVAL_RESPONSE_TTL_SEC * 1000) throw new Error('stale');
        return target;
      }).then((target) => target.act({ kind: 'replyToNotice', reply: message.reply, text: message.text }))
        .catch(async () => {
          if (AppState.currentState === 'active') say(text.current.replyFailed);
          else await noticeReplyFailed(text.current.replyFailed).catch(() => {});
        }).finally(async () => {
          const id = await task;
          if (id !== undefined) await native.endNoticeReply?.(id).catch(() => {});
        });
    });
  }, [native, say, serial]);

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
          const { node, name } = parsePairingCode(url);
          const before = knownRef.current;
          const old = before.all.find((c) => c.host.node === node);
          if (!old && before.all.length >= MAX_HOSTS) { say(text.current.tooMany); return false; }
          t = new IrohTransport(native, await getOrCreateSecretKey(native), null);
          await mine.unless(within(PAIR_MS, t.pair(url, Platform.OS === 'android' ? 'Android' : 'iPhone', rights)));
          if (!t.host) return false;
          if (name && !(await loadComputer(node))) await saveComputer(node, { name, network: [], seen: Date.now(), slept: false });
          // The same computer keeps its place and its name.
          const mineNow = { host: { ...old?.host, ...t.host }, transport: t };
          const all = old ? before.all.map((c) => (c === old ? mineNow : c)) : [...before.all, mineNow];
          // From here it is known: what is saved and what is shown must stay the same.
          await saveHosts(saved({ all, at: node }));
          adopt({ all, at: node });
          old?.transport.close().catch(() => {});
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

  const choose = useCallback((node: string) => { abandon(); return serial(async () => {
    const now = knownRef.current;
    if (now.at === node || !now.all.some((c) => c.host.node === node)) return;
    const next = { ...now, at: node };
    adopt(next);
    await saveHosts(saved(next)).catch(() => {});
  }); }, [abandon, adopt, serial]);

  const rename = useCallback((node: string, label: string) => serial(async () => {
    const now = knownRef.current;
    const all = now.all.map((c) => {
      if (c.host.node !== node) return c;
      const { label: _, ...host } = c.host;
      return { ...c, host: label.trim() ? { ...host, label: label.trim().slice(0, 60) } : host };
    });
    await saveHosts(saved({ ...now, all }));
    adopt({ ...now, all });
  }), [adopt, serial]);

  const disconnect = useCallback((node: string) => {
    abandon();
    return serial(async () => {
      const now = knownRef.current;
      const gone = now.all.find((c) => c.host.node === node);
      if (!gone) return;
      const all = now.all.filter((c) => c !== gone);
      const next = { all, at: now.at === node ? all[0]?.host.node ?? null : now.at };
      await dropHost(node, saved(next));
      void offlineQueue.purgeNode(node).catch(() => {});
      adopt(next);
      const left = leave(gone.transport).catch(() => {}).finally(() => { gone.transport.close().catch(() => {}); });
      // A pairing that follows waits for it: the new computer's key must not come before the old one's end.
      leaving.current = Promise.all([leaving.current, left]);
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

  const real = current(known)?.transport ?? null;
  // The background service of Android starts in `useBackgroundNotices`; without a computer it ends here.
  useEffect(() => {
    if (Platform.OS === 'android' && native && !starting && !real?.host) native.stopKeepAlive?.().catch(() => {});
  }, [native, real, starting]);

  return { transport: real ?? unpaired, computers: known.all, choose, rename, starting, ask, askFor, cancelAsk, notice, epoch, pairFromUrl, disconnect };
}
