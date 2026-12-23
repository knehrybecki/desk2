import type { ChangeApplies, PhoneBot, PhoneBotChoices, PhoneBotForm, PhoneBots, PhoneChat, PhoneChoices, PhoneComputer, PhoneModels, PhoneRights, PhoneSession, PhoneTalk, PhoneTurn, PhoneUsage, RemotePermissionRequest } from '@desk2/protocol';
import * as Clipboard from 'expo-clipboard';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, BackHandler, Linking, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, initialWindowMetrics } from 'react-native-safe-area-context';
import { authenticateForApprovalAction, configureApprovalNotificationHandler } from './src/approvalNotificationService';
import { Toast } from './src/components/Toast';
import { AsleepScreen, ComputerScreen, RemoteScreen, type Act } from './src/desk/ComputerScreens';
import { FilesScreen } from './src/desk/FileScreens';
import { BotFormScreen, NEW_BOT } from './src/desk/BotForm';
import { BotsScreen, HomeScreen, Tabs, UsageScreen, type Part, type Tab } from './src/desk/ListScreens';
import { ALL_RIGHTS, NEW_TALK, RIGHT_NAMES, agentName, ago, askRows, finished, folderName, inSession, isShell, kindOf, modelName, places, sessionRows, sessionTitle, talkRows, terminalModels } from './src/desk/logic';
import { loadComputer, saveComputer, forgetComputer, type LastComputer } from './src/desk/memory';
import { NotificationsScreen, SettingsScreen, type Notice } from './src/desk/MoreScreens';
import { pickFile, type Pick } from './src/desk/pickFile';
import { ChangesScreen, ChatScreen, Composer, TerminalScreen, type Ask } from './src/desk/SessionScreens';
import { AskSheet, BotSheet, ClipboardSheet, ListSheet, ModelSheet, NewSessionSheet, TextSheet, UnlockSheet, type Item } from './src/desk/Sheets';
import { AccessScreen, HelloScreen } from './src/desk/StartScreens';
import { C } from './src/desk/ui';
import { MAX_UPLOAD, upload } from './src/desk/upload';
import { useApprovals } from './src/desk/useApprovals';
import { useClock, usePoll } from './src/desk/usePoll';
import { useHand, useScreen } from './src/desk/useRemote';
import { words } from './src/desk/words';
import { I18nProvider, formatString, useI18n } from './src/i18n';
import { DeskRemoteError, type IrohTransport } from './src/irohTransport';
import { liveTexts } from './src/liveTexts';
import { noticeText } from './src/ntfy';
import { approvalBlock, describePermission } from './src/permissionView';
import { CallScreen } from './src/desk/CallScreen';
import { ThemeProvider } from './src/theme';
import { useDeskTransport, type DeskTransportState } from './src/useDeskTransport';
import { useDictation } from './src/useDictation';
import { useLiveCall } from './src/useLiveCall';
import { useApplePush } from './src/useApplePush';
import { useBackgroundNotices } from './src/useBackgroundNotices';
import { useNtfy } from './src/useNtfy';

configureApprovalNotificationHandler();

type Chat = Extract<PhoneChat, { turns: PhoneTurn[] }>;
type Screen =
  | { k: 'session'; slug: string; terminal: boolean }
  | { k: 'changes'; files: PhoneTurn['files'] }
  | { k: 'botForm'; id?: string; form: PhoneBotForm }
  | { k: 'remote' | 'files' | 'notifications' | 'settings' | 'access' | 'pair' | 'call' };
type Sheet =
  | { k: 'new'; preset?: string; place?: string }
  | { k: 'bot'; bot: PhoneBot }
  | { k: 'ask'; id: string }
  | { k: 'rename' | 'move' | 'routines' | 'memory'; slug: string }
  | { k: 'menu' |'tabs' | 'model' | 'more' | 'clipboard' | 'attach' | 'unlock' };
interface Attached { id: string; name: string; path: string | null }
interface Written { text: string; seen: number; at: number }

const NONE: never[] = [];
const WAKE_MS = 45_000;
const hexId = () => Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
const has = (turns: PhoneTurn[], text: string) => turns.filter((t) => t.user.includes(text)).length;
const unreachable = (e: unknown) => e instanceof DeskRemoteError && (e.code === 'unreachable' || e.code === 'timeout');

export interface ShellProps extends Omit<DeskTransportState, 'epoch' | 'transport' | 'pairFromUrl'> {
  transport: IrohTransport;
  onPair: DeskTransportState['pairFromUrl'];
}

export function DeskMobileShell({ transport, starting, ask: link, askFor, cancelAsk, onPair, disconnect, notice: deskNotice }: ShellProps) {
  const { t, locale, setLocale } = useI18n();
  const w = words(locale);
  const voice = liveTexts(locale);
  const node = transport.host?.node ?? null;
  const ntfy = useNtfy(transport);

  const [tab, setTab] = useState<Tab>('home');
  const [stack, setStack] = useState<Screen[]>([]);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const sheetRef = useRef(sheet);
  sheetRef.current = sheet;
  const [toast, setToast] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const top = stack[stack.length - 1] ?? null;
  const slug = top?.k === 'session' ? top.slug : null;
  const slugRef = useRef(slug);
  slugRef.current = slug;

  const [sessions, setSessions] = useState<PhoneSession[] | null>(null);
  const [homeError, setHomeError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [query, setQuery] = useState<string | null>(null);
  const [computer, setComputer] = useState<PhoneComputer | null>(null);
  const [online, setOnline] = useState<boolean | null>(null);
  const [last, setLast] = useState<LastComputer | null>(null);
  const [waking, setWaking] = useState(0);
  const [wakeFailed, setWakeFailed] = useState(false);
  const [part, setPart] = useState<Part>('projects');
  const [talks, setTalks] = useState<PhoneTalk[] | null>(null);
  const [talkError, setTalkError] = useState<string | null>(null);
  /** Who a new conversation starts with; null: the computer decides. */
  const [talkWith, setTalkWith] = useState<{ agent: string; model: string; effort: string; name: string } | null>(null);
  /** Chosen for an agent in a terminal, which tells its new model only with the next answer. `was`: what it told before. */
  const [chosen, setChosen] = useState<Record<string, Partial<Record<'model' | 'effort', { value: string; was: string | null }>>>>({});
  const [bots, setBots] = useState<PhoneBots | null>(null);
  const [moves, setMoves] = useState<PhoneChoices['projects'] | null>(null);
  const [deciding, setDeciding] = useState(false);
  const [usage, setUsage] = useState<PhoneUsage[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rights, setRights] = useState<PhoneRights>(ALL_RIGHTS);
  const [trail, setTrail] = useState<{ path: string; file?: boolean }[]>([]);
  const [readIds, setReadIds] = useState<ReadonlySet<string>>(() => new Set<string>());

  const [chats, setChats] = useState<Record<string, Chat>>({});
  const [chatErrors, setChatErrors] = useState<Record<string, string>>({});
  const [written, setWritten] = useState<Record<string, Written[]>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [attached, setAttached] = useState<Record<string, Attached[]>>({});
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [lines, setLines] = useState<Record<string, string>>({});
  const [lineError, setLineError] = useState('');

  const [speaker, setSpeaker] = useState(false);
  const [callText, setCallText] = useState(false);
  const [callDraft, setCallDraft] = useState('');
  const [dictated, setDictated] = useState<{ text: string; id: number } | null>(null);

  const notify = useCallback((text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 4000);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  useEffect(() => { if (deskNotice) notify(deskNotice.text); }, [deskNotice, notify]);

  const explain = useCallback((e: unknown): string => {
    if (unreachable(e)) return w.noConnection;
    if (e instanceof DeskRemoteError) {
      if (e.code === 'forbidden') return w.noRight;
      if (e.code === 'locked') return w.deskLocked;
      if (e.code === 'bad_request') return w.oldDesk;
      if (e.code === 'unauthorized') return w.notPaired;
    }
    return w.failed(e instanceof Error ? e.message : String(e));
  }, [w]);
  const act = useMemo(() => transport.act.bind(transport) as IrohTransport['act'], [transport]);

  const open = useCallback((next: Screen) => { setSheet(null); setStack((s) => [...s, next]); }, []);
  const back = useCallback(() => setStack((s) => s.slice(0, -1)), []);
  const openSession = useCallback((id: string, agent?: string) => {
    setSheet(null);
    setFresh((f) => (f.has(id) ? new Set([...f].filter((x) => x !== id)) : f));
    setStack([{ k: 'session', slug: id, terminal: !!agent && isShell(agent) }]);
  }, []);

  const approvals = useApprovals({
    transport, sessions: sessions ?? NONE, t, w, locale, notify,
    onOpen: (id) => {
      const request = approvals.requests.find((r) => r.id === id);
      if (request && inSession(sessions ?? NONE, approvals.requests, request)) openSession(request.slug);
      else if (request) setSheet({ k: 'ask', id: request.id });
      else { setSheet(null); setStack([]); setTab('home'); }
    },
  });
  // Null until the switch has been read: neither the iPhone nor the Android service may guess it.
  const noticesOn = approvals.known ? approvals.enabled : null;
  const applePush = useApplePush(transport, noticesOn, locale === 'en' ? 'en' : 'pl');
  useBackgroundNotices(transport, noticesOn, locale === 'en' ? 'en' : 'pl', slug);
  const active = approvals.active && !!node;
  const current = sessions?.find((s) => s.slug === slug) ?? null;
  const chat = slug ? chats[slug] ?? null : null;
  const kind = slug === null ? null : kindOf(slug);
  const bot = kind === 'bot' ? bots?.bots.find((b) => `bot:${b.id}` === slug) ?? null : null;
  const talk = kind === 'talk' ? talks?.find((x) => x.id === slug) ?? null : null;
  // A chat of the window asks in the chat itself; a terminal through the hooks.
  const pending = chat?.window ? chat.pending ?? null : null;
  const request = slug && !pending ? approvals.requests.find((r) => r.slug === slug) ?? null : null;
  const state = chat?.window ? chat.state : current?.state ?? chat?.state;
  const inChat = top?.k === 'session' && !top.terminal;
  const now = useClock(inChat && state === 'working');

  // ------------------------------------------------------------ readings ----

  useEffect(() => {
    let alive = true;
    if (node) void loadComputer(node).then((v) => { if (alive && v) setLast((l) => l ?? v); });
    return () => { alive = false; };
  }, [node]);

  const lastRef = useRef(last);
  lastRef.current = last;
  const askComputer = usePoll(async () => {
    try {
      const next = await act<PhoneComputer>({ kind: 'computer' });
      setComputer(next);
      setOnline(true);
      setWaking(0);
      setWakeFailed(false);
      const before = lastRef.current;
      const seen = { name: next.name, network: next.network, seen: Date.now(), slept: false };
      setLast(seen);
      if (node && (!before || before.slept || seen.seen - before.seen > 60_000 || before.name !== seen.name || JSON.stringify(before.network) !== JSON.stringify(seen.network))) {
        await saveComputer(node, seen);
      }
    } catch (e) {
      // Any answer, even a refusal, comes from a computer that is awake.
      setOnline(!unreachable(e));
      if (!unreachable(e)) setHomeError(explain(e));
    }
  }, top || tab !== 'computer' ? 10_000 : 4000, active, `${tab}:${waking > 0}`);

  useEffect(() => {
    if (!waking) return;
    const timer = setTimeout(() => { setWaking(0); setWakeFailed(true); }, WAKE_MS);
    return () => clearTimeout(timer);
  }, [waking]);

  const sessionsRef = useRef<PhoneSession[]>([]);
  const askSessions = usePoll(async () => {
    try {
      const next = (await act<{ sessions: PhoneSession[] }>({ kind: 'overview' })).sessions;
      const done = finished(sessionsRef.current, next).filter((s) => s !== slugRef.current);
      sessionsRef.current = next;
      setSessions(next);
      setHomeError(null);
      setOnline(true);
      if (done.length) setFresh((f) => new Set([...f, ...done]));
    } catch (e) {
      if (unreachable(e)) setOnline(false);
      else { sessionsRef.current = []; setSessions([]); }
      setHomeError(explain(e));
    }
  }, 4000, active && (!top || top.k === 'session'));

  const askList = usePoll(async () => {
    try {
      if (tab !== 'usage') setBots(await act<PhoneBots>({ kind: 'bots' }));
      else setUsage((await act<{ accounts: PhoneUsage[] }>({ kind: 'usage' })).accounts);
      setListError(null);
    } catch (e) {
      setListError(explain(e));
    }
  }, 10_000, active && (!top || kind === 'bot') && tab !== 'computer', tab);

  const askTalks = usePoll(async () => {
    try {
      setTalks((await act<{ talks: PhoneTalk[] }>({ kind: 'talks' })).talks);
      setTalkError(null);
    } catch (e) {
      setTalkError(explain(e));
    }
  }, 6000, active && !top && tab === 'home' && part === 'talks');

  const askChat = usePoll(async () => {
    if (!slug || slug === NEW_TALK) return;
    const asked = Date.now();
    try {
      const next = await act<PhoneChat>({ kind: 'chat', slug, after: chats[slug]?.rev ?? null });
      setChats((all) => {
        if (!next.same) return { ...all, [slug]: next };
        return all[slug] && all[slug].state !== next.state ? { ...all, [slug]: { ...all[slug], state: next.state } } : all;
      });
      setChatErrors((all) => (all[slug] ? { ...all, [slug]: '' } : all));
      if (!next.same) {
        setWritten((all) => {
          // The window takes a message at once: what it answers later already has it, in the conversation or in the queue.
          const left = (all[slug] ?? NONE).filter((m) => (next.window ? m.at > asked : has(next.turns, m.text) <= m.seen && Date.now() - m.at < 600_000));
          return left.length === (all[slug]?.length ?? 0) ? all : { ...all, [slug]: left };
        });
      }
    } catch (e) {
      setChatErrors((all) => ({ ...all, [slug]: explain(e) }));
    }
  }, state === 'working' ? 2000 : 3500, active && inChat, slug ?? '');

  const askLines = usePoll(async () => {
    if (!slug) return;
    try {
      const text = await transport.readLines(slug, 200);
      setLines((all) => (all[slug] === text ? all : { ...all, [slug]: text }));
      setLineError('');
    } catch (e) {
      setLineError(explain(e));
    }
  }, 1500, active && top?.k === 'session' && top.terminal, slug ?? '');

  // ------------------------------------------------------- the computer ----

  const remote = top?.k === 'remote';
  const [sharp, setSharp] = useState(false);
  const screenNote = !computer ? null
    : computer.screenLocked ? w.macLocked : computer.locked ? w.deskLocked
      : !computer.rights.screen ? w.noScreenRight
        : !computer.seesScreen || !computer.controls ? w.noScreenPermission : null;
  const watching = active && online !== false && !!computer && !screenNote && (remote || (!top && tab === 'computer'));
  const { frame, pointer, error: screenError, nudge } = useScreen(act, watching, !remote ? 800 : sharp ? 1920 : 1280,remote ? 60 : 2500);
  const send = useHand(act, (e) => notify(explain(e)));
  const move = useCallback((dx: number, dy: number) => {
    if (frame) nudge(dx, dy, frame.screen);
    send({ kind: 'move', dx, dy });
  }, [frame, nudge, send]);

  const attempt = useCallback(async (job: () => Promise<unknown>, done?: string): Promise<boolean> => {
    try {
      await job();
      if (done) notify(done);
      return true;
    } catch (e) {
      notify(explain(e));
      return false;
    }
  }, [explain, notify]);

  const confirm = (title: string, text: string, yes: string, run: () => void) =>
    Alert.alert(title, text, [{ text: w.cancel, style: 'cancel' }, { text: yes, style: 'destructive', onPress: run }]);

  const onAct = (what: Act) => {
    if (what === 'files') { setTrail([]); open({ k: 'files' }); }
    else if (what === 'clipboard') setSheet({ k: 'clipboard' });
    else if (what === 'unlock') {
      if (computer?.rights.unlock) setSheet({ k: 'unlock' });
      else notify(w.noUnlockRight);
    } else if (what === 'terminal') {
      const known = sessions?.find((s) => isShell(s.agent) && s.state !== 'exited');
      if (known) openSession(known.slug, known.agent);
      else setSheet({ k: 'new', preset: 'shell' });
    } else if (what === 'sleep') {
      confirm(w.sleepAsk, w.sleepText, w.sleep, () => {
        void attempt(() => act({ kind: 'power', act: 'sleep' })).then((ok) => {
          if (!ok || !lastRef.current) return;
          const slept = { ...lastRef.current, slept: true, seen: Date.now() };
          setLast(slept);
          setOnline(false);
          if (node) void saveComputer(node, slept);
        });
      });
    } else void attempt(() => act({ kind: 'power', act: what }), what === 'lock' ? w.lockDone : w.screenOnDone);
  };

  const unlock = async (password: string): Promise<string> => {
    if (!(await authenticateForApprovalAction(true, { allowPrompt: w.unlockAsk, rejectPrompt: w.unlockAsk }))) return w.unlockUnknown;
    try {
      await act({ kind: 'unlock', password });
    } catch (e) {
      return explain(e);
    }
    setSheet(null);
    notify(w.unlockDone);
    askComputer();
    return '';
  };

  const wake = () => {
    if (!last?.network.length) return;
    setWakeFailed(false);
    setWaking(Date.now());
    void Promise.allSettled(last.network.map((n) => transport.wake(n.mac, [n.broadcast, n.ip].filter(Boolean)))).then((all) => {
      if (all.some((r) => r.status === 'fulfilled')) return;
      setWaking(0);
      setWakeFailed(true);
    });
  };

  // ------------------------------------------------------------- session ----

  const draft = slug ? drafts[slug] ?? '' : '';
  const setDraft = (id: string, change: (old: string) => string) => setDrafts((all) => ({ ...all, [id]: change(all[id] ?? '') }));
  const files = slug ? attached[slug] ?? NONE : NONE;
  const setFiles = (id: string, change: (old: Attached[]) => Attached[]) => setAttached((all) => ({ ...all, [id]: change(all[id] ?? []) }));

  const say = async (id: string, text: string, paths: string[]) => { await act({ kind: 'say', slug: id, text, files: paths }); };

  const submit = () => {
    const text = draft.trim();
    if (!slug || sendingRef.current || (!text && !files.length)) return;
    if (files.some((f) => !f.path)) return;
    sendingRef.current = true;
    setSending(true);
    const paths = files.map((f) => f.path ?? '');
    if (slug === NEW_TALK) {
      act<{ id: string }>({ kind: 'newTalk', text, files: paths, ...(talkWith && { agent: talkWith.agent, model: talkWith.model, effort: talkWith.effort }) })
        .then(({ id }) => {
          setDraft(slug, () => '');
          setFiles(slug, () => []);
          // Unless the user went elsewhere in the meantime.
          if (slugRef.current === NEW_TALK) setStack([{ k: 'session', slug: id, terminal: false }]);
        })
        .catch((e) => notify(explain(e)))
        .finally(() => { sendingRef.current = false; setSending(false); });
      return;
    }
    say(slug, text, paths)
      .then(() => {
        // What was typed in the meantime, here or in another session, stays.
        setDraft(slug, (old) => (old === draft ? '' : old));
        setFiles(slug, (old) => old.filter((f) => !files.includes(f)));
        const shown = text || files.map((f) => f.name).join(', ');
        if (!text.startsWith('/')) {
          setWritten((all) => ({ ...all, [slug]: [...(all[slug] ?? []), { text: shown, seen: has(chats[slug]?.turns ?? NONE, shown), at: Date.now() }] }));
        }
        askChat();
      })
      .catch((e) => notify(explain(e)))
      .finally(() => { sendingRef.current = false; setSending(false); });
  };

  const attach = async (kind: Pick) => {
    setSheet(null);
    if (!slug) return;
    const id = hexId();
    try {
      const file = await pickFile(kind);
      if (!file) return;
      if (file === 'denied') { notify(w.cameraDenied); return; }
      if (file.size > MAX_UPLOAD) { file.close(); notify(w.tooLarge); return; }
      setFiles(slug, (old) => [...old, { id, name: file.name, path: null }]);
      const path = await upload(act, id, file);
      setFiles(slug, (old) => old.map((f) => (f.id === id ? { ...f, path } : f)));
    } catch (e) {
      setFiles(slug, (old) => old.filter((f) => f.id !== id));
      notify(explain(e));
    }
  };

  const dictation = useDictation(active && (inChat || remote), (text) => {
    if (remote) setDictated((d) => ({ text, id: (d?.id ?? 0) + 1 }));
    else if (slug) setDraft(slug, (old) => `${old.trimEnd()} ${text}`.trimStart());
  }, remote ? 'remote' : slug);
  useEffect(() => { if (dictation.error) notify(w.noDictation); }, [dictation.error]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each error

  const setting = (what: 'model' | 'effort'): string => {
    const told = chat?.[what] ?? null;
    const mine = slug ? chosen[slug]?.[what] : undefined;
    return (mine && !chat?.window && mine.was === told ? mine.value : told) ?? '';
  };

  /** The models of the open chat, or those that a new conversation can start with. */
  const loadModels = async (): Promise<PhoneModels> => {
    if (slug === NEW_TALK) {
      const { agents } = await act<PhoneBotChoices>({ kind: 'botChoices' });
      return { agent: talkWith?.agent ?? '', model: talkWith?.model ?? '', effort: talkWith?.effort ?? '', agents };
    }
    if (slug && chat?.window) return act<PhoneModels>({ kind: 'models', slug });
    return terminalModels(current?.agent ?? chat?.agent ?? '', setting('model'), setting('effort'), w.modelDefault);
  };
  const applyModel = async (next: PhoneModels, before: PhoneModels): Promise<string> => {
    const { agent, model, effort } = next;
    if (!slug) return '';
    if (slug === NEW_TALK) {
      const known = next.agents.find((a) => a.id === agent);
      setTalkWith({ agent, model, effort, name: known?.models.find((m) => m.id === model)?.name || known?.name || agent });
      return '';
    }
    // The sheet tells what happened; once it is closed, the toast does.
    const tell = (text: string) => { if (sheetRef.current?.k !== 'model') notify(text); return text; };
    try {
      if (chat?.window) {
        const { waits, applies } = await act<{ waits?: boolean; applies?: ChangeApplies }>({ kind: 'setModel', slug, agent, model, effort });
        askChat();
        if (waits || applies === 'turn') return tell(w.changeWaits);
        return tell(applies ? w.changeApplies[applies] : w.changed);
      }
      for (const what of ['model', 'effort'] as const) {
        if (!next[what] || next[what] === before[what]) continue;
        await say(slug, `/${what} ${next[what]}`, []);
        setChosen((all) => ({ ...all, [slug]: { ...all[slug], [what]: { value: next[what], was: chat?.[what] ?? null } } }));
      }
      return tell(w.changed);
    } catch (e) {
      tell(explain(e));
      throw e;
    }
  };

  const setManager = async (on: boolean): Promise<string> => {
    if (slug) await act({ kind: 'setManager', slug, on });
    askList();
    return on ? w.managerOn : w.managerOff;
  };

  // An older Desk has no chat with a bot for the phone.
  const openBot = (b: PhoneBot) => (b.form ? openSession(`bot:${b.id}`) : setSheet({ k: 'bot', bot: b }));
  const editBot = (b: PhoneBot) => { if (b.form) open({ k: 'botForm', id: b.id, form: b.form }); };
  const runBot = (b: PhoneBot) => { setBusy(true); return attempt(() => act({ kind: 'runBot', id: b.id }), w.botStarted).then((ok) => { askList(); return ok; }).finally(() => setBusy(false)); };

  // ---------------------------------------------------------------- call ----

  const callTexts = useMemo(() => ({
    ringChannel: t.callRingChannel, ringTitle: (ring: { title: string }) => ring.title,
    noPermission: t.callNoPermission, unreachable: t.callUnreachable, timeout: t.callTimeout, working: t.callWorking,
  }), [t.callNoPermission, t.callRingChannel, t.callTimeout, t.callUnreachable, t.callWorking]);
  const openCall = useRef(() => {});
  const live = useLiveCall({ transport, appActive: approvals.active, speaker, notificationsEnabled: approvals.enabled, texts: callTexts, onDevOpen: () => openCall.current() });
  const showCall = useCallback(() => {
    setSheet(null);
    setCallText(false);
    setCallDraft('');
    setStack((s) => [...s.filter((x) => x.k !== 'call'), { k: 'call' }]);
  }, []);
  openCall.current = () => { showCall(); live.open(); };
  const { phase, error: callError } = live.state;
  const ringId = phase === 'ringing' ? live.state.ring?.id ?? null : null;
  const calling = top?.k === 'call';
  useEffect(() => { if (ringId && approvals.active && !calling) showCall(); }, [approvals.active, calling, ringId, showCall]);
  useEffect(() => {
    if (phase !== 'ended' || !calling) return;
    back();
    notify(callError ? formatString(t.callFailedToast, { error: callError }) : t.callEndedRealToast);
  }, [back, callError, calling, notify, phase, t.callEndedRealToast, t.callFailedToast]);

  // ---------------------------------------------------------- navigation ----

  const goBack = useRef((): boolean => false);
  goBack.current = () => {
    if (link) { cancelAsk(); return true; }
    if (sheet) { setSheet(null); return true; }
    if (calling) { if (phase === 'ringing') live.decline(); else live.end(); return true; }
    if (top?.k === 'files' && trail.length) { setTrail(trail.slice(0, -1)); return true; }
    if (top) { back(); return true; }
    if (query !== null) { setQuery(null); return true; }
    if (tab !== 'home') { setTab('home'); return true; }
    return false;
  };
  useEffect(() => {
    // Only Android has this button; elsewhere the event never comes.
    const sub = BackHandler.addEventListener('hardwareBackPress', () => goBack.current());
    return () => sub.remove();
  }, []);
  useEffect(() => {
    // A notice only opens the inbox; it never answers or picks an approval.
    const inbox = (url: string | null | undefined) => { if (url === 'desk://notifications') open({ k: 'notifications' }); };
    void Linking.getInitialURL().then(inbox).catch(() => {});
    const sub = Linking.addEventListener('url', ({ url }) => inbox(url));
    return () => sub.remove();
  }, [open]);

  // ---------------------------------------------------------------- view ----

  const name = computer?.name ?? last?.name ?? 'Desk';
  const placed = useMemo(() => places(sessionRows(sessions ?? NONE, approvals.requests, fresh, w, query ?? '')), [approvals.requests, fresh, query, sessions, w]);
  const waitingRows = useMemo(() => sessionRows(sessions ?? NONE, approvals.requests, fresh, w).filter((r) => r.group === 'waiting'), [approvals.requests, fresh, sessions, w]);
  // Not before the sessions are known: a question of one of them would jump from place to place.
  const asks = useMemo(() => (sessions ? askRows(sessions, approvals.requests, w) : NONE), [approvals.requests, sessions, w]);
  const asked = sheet?.k === 'ask' ? approvals.requests.find((r) => r.id === sheet.id) ?? null : null;
  // Answered on the computer or lapsed: nothing is left to decide.
  useEffect(() => { if (sheet?.k === 'ask' && !asked) setSheet(null); }, [asked, sheet]);
  const talked = useMemo(() => talkRows(talks ?? NONE, w, query ?? ''), [query, talks, w]);
  const when = (ms: number) => ago(ms, now, w, locale);
  const notices: Notice[] = [
    ...ntfy.items.map((n) => ({ id: `ntfy:${n.id}`, title: 'Desk', text: noticeText(n.kind, locale), ts: n.time, failed: false })),
    ...approvals.replies.map((r) => ({ id: r.id, title: r.name, text: r.summary || (r.failed ? t.botRunFailed : t.botRunDone), ts: r.ts, failed: r.failed })),
  ].sort((a, b) => b.ts - a.ts).map(({ ts, ...n }) => ({ ...n, when: when(ts * 1000), read: readIds.has(n.id) }));
  const unread = notices.filter((n) => !n.read).length;
  const myRights = computer?.rights ?? null;

  const askOf = (r: RemotePermissionRequest): Ask => {
    const block = approvalBlock(r, Math.floor(now / 1000));
    const reason = block && (block === 'truncated' ? t.approvalTruncated : block === 'stale' ? t.approvalStale : t.approvalDetailsMissing);
    return { id: r.id, title: r.agent ? w.wants(agentName(r.agent, w)) : undefined, view: describePermission(r), block, reason };
  };
  const card: Ask | null = pending ? {
    id: pending.id, who: bot?.name, title: pending.title, view: { full: pending.text }, questions: pending.questions, block: pending.cut ? 'truncated' : null, reason: pending.cut ? w.askCut : null,
  } : request && askOf(request);
  const decidingRef = useRef(false);
  const answer = (allow: boolean, answers?: Record<string, string>) => {
    if (request) { void approvals.answer(request, allow); return; }
    if (!pending || !slug || decidingRef.current || (allow && pending.cut)) return;
    decidingRef.current = true;
    setDeciding(true);
    void attempt(() => act({ kind: 'answer', slug, request: pending.id, allow, ...(answers && allow && { answers }) }), allow ? undefined : w.rejected)
      .finally(() => { decidingRef.current = false; setDeciding(false); askChat(); });
  };

  const view = () => {
    if (link) {
      return (
        <AccessScreen
          w={w} title={w.connectTo(link.name ?? w.theComputer)} text={w.connectText} button={busy ? w.connecting : w.connect} rights={rights} busy={busy} onChange={setRights} onBack={cancelAsk}
          onConfirm={() => { setBusy(true); void onPair(link.url, rights).finally(() => setBusy(false)); }}
        />
      );
    }
    if (!node) return <HelloScreen w={w} onCode={askFor} />;
    if (top?.k === 'session') {
      const fresh1 = slug === NEW_TALK;
      const plain = kind === 'session';
      const botCount = bots?.bots.length ?? 0;
      const agent = current?.agent ?? chat?.agent ?? talk?.agent ?? bot?.agent ?? (plain ? 'shell' : '');
      const title = kind === 'team' ? w.team : kind === 'dot' ? bots?.dot?.name ?? 'Dot' : bot?.name ?? talk?.title
        ?? (fresh1 ? w.newTalk : current ? sessionTitle(current, w) : chat?.title || (plain ? slug ?? '' : w.newTalk));
      const place = kind === 'team' ? w.teamNote(botCount) : kind === 'dot' ? w.dotNote : bot ? (bot.paused ? w.paused : bot.schedule ?? '')
        : kind === 'talk' ? talk?.project || w.noProject : current ? [current.project?.name ?? folderName(current.path), current.branch].filter(Boolean).join(', ') : name;
      const shared = {
        w, tabs: sessions?.length ?? 0, onBack: () => setStack([]), onMenu: fresh1 || kind === 'team' ? undefined : () => setSheet({ k: 'menu' }), onTabs: plain ? () => setSheet({ k: 'tabs' }) : undefined,
        ask: card, answering: approvals.answering || deciding, onAnswer: answer,
      };
      if (top.terminal) {
        return (
          <TerminalScreen
            {...shared} key={top.slug} title={title} note={isShell(agent) ? place : `${w.terminal}, ${place}`} agent={agent} text={lines[top.slug] ?? ''} error={lineError} loading={lines[top.slug] === undefined}
            onKey={(key) => { void attempt(() => act({ kind: 'key', slug: top.slug, key })).then(askLines); }}
            onRun={async (text) => { const ok = await attempt(() => transport.sendText(top.slug, text)); askLines(); return ok; }}
          />
        );
      }
      const known = agent === 'claude' || agent === 'codex';
      const message = chatErrors[top.slug] || (!chat ? w.loading : kind === 'bot' ? w.botEmpty : kind === 'team' ? w.teamEmpty : kind === 'dot' ? w.dotEmpty : chat.found || known ? w.chatEmpty : w.chatNone);
      const hint = kind === 'talk' ? w.writeMessage : kind === 'bot' ? w.botHint : kind === 'dot' ? w.dotHint : kind === 'team' ? w.teamHint(bots?.bots[0]?.name ?? w.tabBots) : w.ask;
      const shared1 = kind === 'team' || kind === 'dot';
      const queued = chat?.queued ?? NONE;
      const effort = fresh1 ? talkWith?.effort ?? '' : setting('effort');
      return (
        <ChatScreen
          {...shared} key={top.slug} now={now} terminalHint={state === 'waiting' && !card && plain && !chat?.window} onTerminal={() => setStack([{ ...top, terminal: true }])} onFiles={(f) => open({ k: 'changes', files: f })}
          chat={{
            agent: kind === 'bot' || shared1 || fresh1 ? '' : agent, bots: bot ? [bot] : kind === 'team' ? bots?.bots ?? NONE : NONE, title, note: place, manager: plain && !!current?.manager, tabs: shared.tabs, turns: chat?.turns ?? NONE, busy: state === 'working', cut: chat?.cut ?? false, message,
            hello: fresh1 ? { title: w.talkTitle, text: w.talkText } : undefined, error: chat?.error,
            waiting: [...queued, ...(written[top.slug] ?? NONE).map((m) => m.text)],
          }}
          composer={(
            <Composer
              w={w} hint={hint} draft={draft} onDraft={(text) => setDraft(top.slug, () => text)} files={files.map((f) => (f.path ? f.name : `${f.name}…`))}
              onRemoveFile={(i) => setFiles(top.slug, (old) => old.filter((_, j) => j !== i))} onAdd={shared1 ? undefined : () => setSheet({ k: 'attach' })}
              agent={fresh1 ? talkWith?.agent ?? '' : (chat?.window && chat.agent) || agent} model={fresh1 ? talkWith?.name ?? w.defaultAgent : modelName(setting('model'))} effort={w.effort[effort] ?? effort} onModel={shared1 ? undefined : () => setSheet({ k: 'model' })}
              dictating={dictation.recording} interim={dictation.interim} onDictate={() => { void dictation.toggle(); }} onCall={() => openCall.current()}
              sending={sending || files.some((f) => !f.path)} busy={state === 'working'} onSend={submit}
              onStop={() => { void attempt(() => act({ kind: 'interrupt', slug: top.slug }), w.stopped).then(askChat); }}
            />
          )}
        />
      );
    }
    switch (top?.k) {
      case 'changes': return <ChangesScreen w={w} files={top.files} onBack={back} />;
      case 'botForm': return (
        <BotFormScreen
          w={w} id={top.id} start={top.form} act={act} explain={explain} onBack={back}
          onSaved={(id, form) => {
            // Shown at once; the next reading brings the rest.
            const old = bots?.bots.find((b) => b.id === id);
            const saved: PhoneBot = { ...(old ?? { id, last: null }), name: form.name, avatar: form.avatar, agent: form.agent, form };
            setBots((b) => b && { ...b, bots: old ? b.bots.map((x) => (x.id === id ? saved : x)) : [...b.bots, saved] });
            notify(w.saved);
            openSession(`bot:${id}`);
            askList();
          }}
        />
      );
      case 'files': return <FilesScreen w={w} act={act} explain={explain} trail={trail} onTrail={setTrail} onClose={back} onCopy={(text) => { void attempt(() => Clipboard.setStringAsync(text), w.copied); }} />;
      case 'notifications': return <NotificationsScreen w={w} items={notices} onOpen={(id) => setReadIds((r) => new Set([...r, id]))} onBack={() => { setReadIds(new Set(notices.map((n) => n.id))); back(); }} />;
      case 'pair': return <HelloScreen w={w} onCode={askFor} onBack={back} />;
      case 'access': return (
        <AccessScreen
          w={w} title={w.accessTitle} text={w.accessText} rights={myRights ?? ALL_RIGHTS} locked busy={busy || !myRights} onBack={back}
          onChange={(next) => { setBusy(true); void attempt(() => transport.keepRights(next)).then(askComputer).finally(() => setBusy(false)); }}
        />
      );
      case 'settings': return (
        <SettingsScreen
          w={w} locale={locale} onLocale={setLocale} notices={approvals.enabled} onNotices={() => { void approvals.setNotices(!approvals.enabled); }} ntfy={applePush ? null : ntfy} computer={name} onBack={back}
          onDisconnect={() => confirm(w.disconnectAsk, w.disconnectText, w.disconnect, () => { void forgetComputer(node); void attempt(disconnect); })}
        />
      );
      case 'remote': return (
        <RemoteScreen
          w={w} name={name} frame={frame} pointer={pointer} error={screenNote ?? (screenError && (online === false ? w.noConnection : w.failed(screenError)))} onMove={move} onSend={send} onSharp={setSharp} onClose={back}
          dictating={dictation.recording} onDictate={() => { void dictation.toggle(); }} dictated={dictated}
        />
      );
      case 'call': return (
        <CallScreen
          callState={phase === 'ringing' || phase === 'idle' ? 'ringing' : 'live'} callSec={live.state.sec} callLines={live.state.lines} callMuted={live.state.muted} callSpeaker={speaker}
          title={live.state.ring?.title ?? t.callRealTitle} liveTitle={live.state.ring?.title ?? t.callLiveAgent} phase={phase} error={callError} computer={name}
          // What the other side asks for is shown before it is answered.
          subtitle={live.state.ring ? [live.state.ring.reason, live.state.ring.project, live.state.ring.initialPrompt].filter((x) => x?.trim()).join('\n') : t.callRealSub}
          status={callError && phase !== 'ended' ? callError
            : phase === 'connecting' ? t.callConnecting
              : phase === 'listening' ? (callText ? voice.callTextReady : live.state.muted ? t.callMuteHint : t.callListening)
                : phase === 'thinking' ? t.callThinking : phase === 'speaking' ? t.callTapToInterrupt : null}
          onBargeIn={live.bargeIn}
          textReply={callText ? {
            value: callDraft, busy: phase !== 'listening', onChange: setCallDraft,
            onSend: () => { if (phase === 'listening' && callDraft.trim()) { live.submitText(callDraft); setCallDraft(''); } },
          } : undefined}
          onDecline={live.decline} onAnswer={() => live.answer()} onToggleMute={live.toggleMute} onToggleSpeaker={() => setSpeaker((v) => !v)} onEnd={live.end}
          onReplyText={() => { setCallText(true); setCallDraft(''); live.answer(true); }}
        />
      );
    }
    return (
      <>
        <View style={{ flex: 1 }}>
          {tab === 'home' ? (
            <HomeScreen
              w={w} locale={locale} now={now} online={online === true} status={online === null ? w.reaching : online ? w.connected(name) : w.offline(name)} part={part} onPart={setPart}
              waiting={waitingRows} asks={asks} onAsk={(id) => setSheet({ k: 'ask', id })} bots={bots?.bots ?? NONE} onBot={openBot} onCall={() => openCall.current()}
              loading={part === 'talks' ? talks === null : sessions === null} message={part === 'talks' ? talkError : homeError} places={placed} talks={talked}
              query={query} onQuery={setQuery} onOpen={(id) => openSession(id, sessions?.find((s) => s.slug === id)?.agent)} onNew={(project) => setSheet({ k: 'new', place: project })}
              onNewTalk={() => openSession(NEW_TALK)} onComputer={() => setTab('computer')}
            />
          ) : tab === 'bots' ? (
            <BotsScreen
              w={w} locale={locale} now={now} data={bots} message={listError} onTeam={() => openSession('team:')} onDot={() => { if (bots?.dot) openSession(`dot:${bots.dot.id}`); }}
              onOpen={openBot} onNew={() => open({ k: 'botForm', form: NEW_BOT })}
            />
          )
            : tab === 'usage' ? <UsageScreen w={w} locale={locale} now={now} accounts={usage} message={listError} />
              : online && computer ? (
                <ComputerScreen
                  w={w} computer={computer} frame={frame} screenNote={screenNote} onControl={() => open({ k: 'remote' })} onAct={onAct}
                  onAwake={() => {
                    const on = !computer.awake;
                    setComputer({ ...computer, awake: on });
                    void attempt(() => act({ kind: 'keepAwake', on })).then(askComputer);
                  }}
                />
              ) : (
                <AsleepScreen
                  w={w} locale={locale} now={now} name={name} slept={last?.slept ?? false} seen={last?.seen ?? null} waking={waking > 0 || online === null} failed={wakeFailed}
                  canWake={!!last?.network.length} onWake={wake} onSessions={sessions?.length ? () => setTab('home') : undefined}
                />
              )}
        </View>
        <Tabs w={w} tab={tab} waiting={waitingRows.length + asks.length} onOpen={(next) => { setListError(null); setTab(next); }} onMore={() => setSheet({ k: 'more' })} />
      </>
    );
  };

  const menu = (): Item[] => {
    if (top?.k !== 'session') return [];
    const turns = chat?.turns ?? NONE;
    const gone = (ask: string, text: string, label: string, run: () => Promise<unknown>, after: () => void) => ({
      name: label,
      run: () => { setSheet(null); confirm(ask, text, label, () => { void attempt(run).then((ok) => { if (ok) { setStack([]); after(); } }); }); },
    });
    const changed: Item = { name: w.fileChanges, run: () => open({ k: 'changes', files: turns.flatMap((x) => x.files) }) };
    if (kind === 'dot') {
      return [
        { name: w.refresh, run: () => { setSheet(null); askChat(); } },
        { name: w.dotAccount, note: w.dotOn },
      ];
    }
    if (kind === 'bot') {
      if (!bot) return [];
      return [
        { name: w.runNow, run: () => { setSheet(null); void runBot(bot); } },
        { name: w.routines, note: bot.schedule, run: () => setSheet({ k: 'routines', slug: top.slug }) },
        { name: w.memory, run: () => setSheet({ k: 'memory', slug: top.slug }) },
        { name: w.editBot, run: () => editBot(bot) },
        changed,
        {
          name: bot.paused ? w.resumeBot : w.pauseBot,
          run: () => { setSheet(null); void attempt(() => act({ kind: 'pauseBot', id: bot.id, paused: !bot.paused }), bot.paused ? w.botResumed : w.botPaused).then(askList); },
        },
        gone(w.deleteBotAsk(bot.name), w.deleteBotText, w.deleteBot, () => act({ kind: 'deleteBot', id: bot.id }), () => {
          setBots((b) => b && { ...b, bots: b.bots.filter((x) => x.id !== bot.id) });
          askList();
        }),
      ];
    }
    if (kind === 'talk') {
      return [
        { name: w.rename, run: () => setSheet({ k: 'rename', slug: top.slug }) },
        {
          name: w.toProject,
          run: () => {
            setSheet({ k: 'move', slug: top.slug });
            void attempt(async () => setMoves((await act<PhoneChoices>({ kind: 'choices' })).projects));
          },
        },
        ...(turns.some((x) => x.files.length) ? [changed] : []),
        ...(talk && !talk.canDelete ? [{ name: w.deleteTalk, note: w.onlyRecord }] : [gone(w.deleteTalkAsk, w.deleteTalkText, w.deleteTalk, () => act({ kind: 'deleteTalk', id: top.slug }), () => {
          setTalks((all) => all?.filter((x) => x.id !== top.slug) ?? null);
          askTalks();
        })]),
      ];
    }
    const agent = current?.agent ?? chat?.agent ?? 'shell';
    const shell = isShell(agent);
    return [
      ...(shell ? [] : [
        changed,
        { name: top.terminal ? w.showChat : w.showTerminal, run: () => { setSheet(null); setStack([{ ...top, terminal: !top.terminal }]); } },
        { name: w.stopAgent, run: () => { setSheet(null); void attempt(() => act({ kind: 'interrupt', slug: top.slug }), w.stopped); } },
      ]),
      {
        name: w.closeSession,
        run: () => {
          setSheet(null);
          confirm(w.closeAsk, w.closeText, w.closeSession, () => {
            void attempt(() => act({ kind: 'closeSession', slug: top.slug })).then((ok) => { if (ok) { setStack([]); askSessions(); } });
          });
        },
      },
    ];
  };

  const sheets = () => {
    const close = () => setSheet(null);
    switch (sheet?.k) {
      case 'new': return <NewSessionSheet w={w} computer={name} preset={sheet.preset} place={sheet.place} act={act} explain={explain} onClose={close} onDone={(id) => { openSession(id, sheet.preset); askSessions(); }} />;
      case 'bot': return (
        <BotSheet
          w={w} bot={bots?.bots.find((b) => b.id === sheet.bot.id) ?? sheet.bot} busy={busy} onClose={close}
          onRun={() => { void runBot(sheet.bot).then((ok) => { if (ok) close(); }); }}
        />
      );
      case 'ask': return asked && <AskSheet w={w} agent={asked.agent || 'desk'} ask={askOf(asked)} busy={approvals.answering} onAnswer={(allow) => { void approvals.answer(asked, allow); }} onClose={close} />;
      case 'rename': return (
        <TextSheet
          w={w} title={w.rename} hint={w.talkName} onClose={close} load={async () => talk?.title ?? chat?.title ?? ''}
          save={async (title) => {
            try {
              await act({ kind: 'renameTalk', id: sheet.slug, title: title.trim() });
            } catch (e) { return explain(e); }
            setTalks((all) => all?.map((x) => (x.id === sheet.slug ? { ...x, title: title.trim() } : x)) ?? null);
            close();
            askChat();
            return '';
          }}
        />
      );
      case 'move': return (
        <ListSheet
          key={moves ? 'ready' : 'loading'} w={w} title={w.toProject} note={moves ? undefined : w.loading} search onClose={close}
          items={[{ path: '', name: w.noProject }, ...(moves ?? [])].slice(0, moves ? undefined : 0).map((p) => ({
            name: p.name, note: p.path || undefined, on: talk ? (p.path ? talk.project === p.name : !talk.project) : false,
            run: () => {
              close();
              void attempt(() => act({ kind: 'moveTalk', id: sheet.slug, project: p.path }), w.moved).then((ok) => {
                if (ok) setTalks((all) => all?.map((x) => (x.id === sheet.slug ? { ...x, project: p.path ? p.name : '' } : x)) ?? null);
              });
            },
          }))}
        />
      );
      case 'routines': return (
        <ListSheet w={w} title={w.routines} note={w.routinesNote} onClose={close} items={bot?.routines?.length ? bot.routines.map((r) => ({ name: r, run: () => editBot(bot) })) : [{ name: w.noRoutines }]} />
      );
      case 'memory': return (
        <TextSheet
          w={w} title={w.memory} hint={w.memoryHint} long onClose={close} load={async () => (await act<{ text: string }>({ kind: 'botMemory', id: sheet.slug.slice(4) })).text}
          save={async (text) => {
            try {
              await act({ kind: 'saveBotMemory', id: sheet.slug.slice(4), text });
            } catch (e) { return explain(e); }
            close();
            notify(w.saved);
            return '';
          }}
        />
      );
      case 'menu': return <ListSheet w={w} title={bot?.name ?? talk?.title ?? (kind === 'dot' ? bots?.dot?.name ?? 'Dot' : current ? sessionTitle(current, w) : w.more)} items={menu()} onClose={close} />;
      case 'tabs': return (
        <ListSheet
          w={w} title={w.openTabs} onClose={close}
          items={[
            ...(sessions ?? NONE).map((s) => ({ name: sessionTitle(s, w), note: `${agentName(s.agent, w)}, ${folderName(s.path)}`, on: s.slug === slug, run: () => openSession(s.slug, s.agent) })),
            { name: w.newTab, run: () => setSheet({ k: 'new' }) },
          ]}
        />
      );
      case 'model': return <ModelSheet w={w} hint={slug === NEW_TALK ? w.modelNew : w.modelHint} permission={slug === NEW_TALK ? '' : chat?.permission ?? ''} load={loadModels} apply={applyModel} setManager={setManager} explain={explain} onClose={close} />;
      case 'attach': return <ListSheet w={w} title={w.attach} onClose={close} items={([['photo', w.photo], ['camera', w.camera], ['document', w.document]] as const).map(([kind, label]) => ({ name: label, run: () => { void attach(kind); } }))} />;
      case 'unlock': return <UnlockSheet w={w} name={name} onUnlock={unlock} onClose={close} />;
      case 'clipboard': return (
        <ClipboardSheet
          w={w} act={act} explain={explain} onClose={close}
          onCopy={(text) => { close(); void attempt(() => Clipboard.setStringAsync(text), w.copied); }}
          onSend={() => {
            close();
            void attempt(async () => {
              const text = await Clipboard.getStringAsync();
              if (!text) { notify(w.phoneClipboardEmpty); return; }
              await act({ kind: 'setClipboard', text });
              notify(w.clipboardSent);
            });
          }}
        />
      );
      case 'more': return (
        <ListSheet
          w={w} title={w.more} onClose={close}
          items={[
            { name: w.notifications, note: w.newCount(unread), run: () => open({ k: 'notifications' }) },
            { name: w.talk, run: () => openCall.current() },
            { name: w.connectedComputer, note: name, run: () => open({ k: 'pair' }) },
            { name: w.accessTitle, note: myRights ? (RIGHT_NAMES.every((r) => r === 'unlock' || myRights[r]) ? w.fullAccess : w.partAccess) : undefined, run: () => open({ k: 'access' }) },
            { name: w.settings, run: () => open({ k: 'settings' }) },
          ]}
        />
      );
      default: return null;
    }
  };

  return (
    <View style={styles.root}>
      <StatusBar style="light" />
      {starting && !link ? null : view()}
      {link ? null : sheets()}
      <Toast message={toast} bottom={top?.k === 'session' ? 84 : top || !node || link ? 20 : 76} closeLabel={w.close} onDismiss={() => setToast('')} />
    </View>
  );
}

function Connected() {
  const { locale } = useI18n();
  const { transport, epoch, pairFromUrl, ...rest } = useDeskTransport(locale);
  return <DeskMobileShell key={epoch} transport={transport} onPair={pairFromUrl} {...rest} />;
}

export default function App() {
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <ThemeProvider>
        <I18nProvider>
          <Connected />
        </I18nProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({ root: { flex: 1, backgroundColor: C.bg } });
