import type { ChangeApplies, FlowRun, FlowView, FrontStoreState, Notice as InboxNotice, NoticeAct, PhoneAccount, PhoneBot, PhoneBotChoices, PhoneBotForm, PhoneBotRun, PhoneBotRunAnswer, PhoneBots, PhoneChat, PhoneChoices, PhoneComputer, PhoneEvening, PhoneEveningAct, PhoneInbox, PhoneMockup, PhoneModels, PhoneOutput, PhoneOverview, PhonePermission, PhoneQueued, PhoneQueueMode, PhoneRights, PhoneSession, PhoneSwarm, PhoneSwarmPlan, PhoneSwarms, PhoneTalk, PhoneTurn, PhoneUsage, PhoneVoiceTalk, RemotePermissionRequest, SwarmAct, SwarmReady } from '@desk2/protocol';
import { setProblemKept } from '@desk2/protocol';
import * as Clipboard from 'expo-clipboard';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, Dimensions, Linking, PixelRatio, Platform, View } from 'react-native';
import { SafeAreaProvider, initialWindowMetrics } from 'react-native-safe-area-context';
import { authenticateForApprovalAction, configureApprovalNotificationHandler } from './src/approvalNotificationService';
import { loadDeskIroh } from './modules/desk-iroh/src';
import { loadCallAlerts, type CallActionEvent } from './src/callAlerts';
import { Toast } from './src/components/Toast';
import { AsleepScreen, ComputerScreen, computerState, RemoteScreen, type Act } from './src/desk/ComputerScreens';
import { ChangesScreen, FilesScreen, ReviewScreen } from './src/desk/FileScreens';
import { BotFormSheet, NEW_BOT } from './src/desk/BotForm';
import type { Ask } from './src/desk/AskCard';
import { BackgroundScreen } from './src/desk/BackgroundScreen';
import { joined, limitOf, quoteOf, withQuote, type Trace } from './src/desk/chatLogic';
import { ChatScreen } from './src/desk/ChatScreen';
import { OptionsSheet, WhenSheet } from './src/desk/ChatSheets';
import { Composer, QueueRow } from './src/desk/Composer';
import { isQueueableChatTarget, offlineQueue } from './src/desk/offlineQueue';
import type { OfflineMessage } from './src/desk/offlineQueueStore';
import { OfflineConnStrip, OfflineQueueList, OfflineSafetyNotice } from './src/desk/OfflineQueueView';
import { EveningCard, EveningRow, EveningSheet } from './src/desk/Evening';
import { gathered, nightOf, planOf, sayEvening } from './src/desk/eveningPlan';
import { fetchFrontShotChunked, fetchFrontSnapshot, pollFrontUpdates, runFrontFix, runFrontKeep, type MobileFrontProjectState } from './src/desk/frontClient';
import { FrontMobileFlow } from './src/desk/FrontScreens';
import { HomeScreen, Offline, SearchScreen, StoppedCard } from './src/desk/Home';
import { Bell, InboxScreen, NoticeSwitches, type Say } from './src/desk/Inbox';
import { afterAct, bellOf, muteActs, newsIn, newsOf, noConversation, partsOf } from './src/desk/inboxLogic';
import { inboxWords } from './src/desk/inboxWords';
import { BotsScreen, Tabs, UsageScreen, type Tab } from './src/desk/ListScreens';
import { ALL_RIGHTS, NEW_TALK, agentName, ago, allFiles, finished, folderName, greeting, inSession, isShell, kindOf, modelName, places, sessionRows, sessionTitle, talkRows, terminalModels, voiceDays, voiceTitle, whyNoScreen, type Place, type Wait } from './src/desk/logic';
import { AskStrip, ComputersSheet, NoneOn, OtherAskSheet, seenAt, Switcher, type PcView } from './src/desk/Computers';
import { forgetKept, useKept } from './src/desk/kept';
import { useOthers, waitingOf } from './src/desk/useOthers';
import { forgetBotReplies } from './src/botReplyStore';
import { forgetNtfy } from './src/ntfyStore';
import { loadComputer, saveComputer, forgetComputer, type LastComputer } from './src/desk/memory';
import { MockupRow, MockupScreen, MockupsScreen } from './src/desk/Mockups';
import type { ReadPart } from './src/desk/mockupPage';
import { CallReadinessCard } from './src/components/CallReadinessCard';
import { MoreScreen, NotificationsScreen, RemoteAccessScreen, SettingsScreen, type MorePlace, type Notice } from './src/desk/MoreScreens';
import { pickFile, type Pick } from './src/desk/pickFile';
import { pathOf, pictureOf, type OnDemand } from './src/desk/pictures';
import { SessionDrawer, SessionsScreen, type TreeProps } from './src/desk/Sessions';
import { ReportSheet } from './src/desk/ReportSheet';
import { answerOf, type Answer } from './src/desk/reportText';
import { TerminalScreen } from './src/desk/SessionScreens';
import { sharePicture } from './src/desk/sharePicture';
import { AccountSheet, AskSheet, BotSheet,ClipboardSheet, ConfirmSheet, ListSheet, ModelSheet, NewSessionSheet, PermissionSheet, QueueSheet, TextSheet, UnlockSheet, type Item } from './src/desk/Sheets';
import { useSettled } from './src/desk/settled';
import { AccessScreen, HelloScreen } from './src/desk/StartScreens';
import { SwarmsScreen } from './src/desk/SwarmList';
import { besideSwarms, swarmTr, withSwarms } from './src/desk/swarmLogic';
import { SwarmPlanScreen } from './src/desk/SwarmPlanScreen';
import { SwarmMissing, SwarmScreen } from './src/desk/SwarmScreen';
import { OnlyRead, TalksScreen, type TalkView } from './src/desk/Talks';
import { C, ICON, Segment, type Tone } from './src/desk/ui';
import { MAX_UPLOAD, upload } from './src/desk/upload';
import { useApprovals } from './src/desk/useApprovals';
import { RunCard } from './src/desk/RunCard';
import { useClock, usePoll } from './src/desk/usePoll';
import { useHand, useScreen } from './src/desk/useRemote';
import { words } from './src/desk/words';
import { I18nProvider, useI18n } from './src/i18n';
import { DeskRemoteError, type IrohTransport } from './src/irohTransport';
import { noticeText } from './src/ntfy';
import { DemoShell } from './src/demo/DemoShell';
import { approvalBlock, describePermission } from './src/permissionView';
import { policyUrl } from './src/privacyPolicy';
import { reporter } from './src/report';
import { CallScreen } from './src/desk/CallScreen';
import { ThemeProvider, useTheme } from './src/theme';
import { useDeskTransport, type DeskTransportState } from './src/useDeskTransport';
import { useDictation } from './src/useDictation';
import { useLiveCall } from './src/useLiveCall';
import { parseDeskOpenChatUrl, parseNoticeUrl } from './src/callLogic';
import { loadOwnCallSpeaker, saveOwnCallSpeaker } from './src/callSpeakerPref';
import { loadPhoneEars, savePhoneEars } from './src/phoneEarsPref';
import { speechLang } from './src/callVoice';
import { hostOfTag, tagsOf } from './src/pushServer';
import { useApplePush } from './src/useApplePush';
import { useBackgroundNotices } from './src/useBackgroundNotices';
import { useGarminBridge } from './src/garmin/useGarminBridge';
import { useStoppedNotices } from './src/useStoppedNotices';
import { useNtfy } from './src/useNtfy';

configureApprovalNotificationHandler();

type Chat = Extract<PhoneChat, { turns: PhoneTurn[] }>;
type Screen =
  | { k: 'session'; slug: string; terminal: boolean }
  | { k: 'changes'; files: PhoneTurn['files']; title: string }
  | { k: 'mockup'; id: string }
  | { k: 'front'; path: string; name: string }
  | { k: 'swarm'; run: string; name: string }
  | { k: 'swarmPlan'; plan: PhoneSwarmPlan }
  | { k: 'computer' | 'background' | 'bots' | 'swarms' | 'usage' | 'search' | 'review' | 'remote' | 'files' | 'notifications' | 'settings' | 'access' | 'pair' | 'call' };
type Sheet =
  | { k: 'new'; preset?: string; place?: string }
  | { k: 'bot'; bot: PhoneBot }
  | { k: 'botForm'; id?: string; form: PhoneBotForm }
  | { k: 'ask'; id: string }
  | { k: 'project'; place: Place }
  | { k: 'queue'; id: string }
  | { k: 'confirm'; title: string; text: string; yes: string; bad: boolean; run: () => void; cancel?: () => void }
  | { k: 'report'; id: string; answer: Answer; send: (text: string) => Promise<void> }
  | { k: 'menu' | 'rename' | 'move' | 'routines' | 'memory' | 'account'; slug: string }
  | { k: 'model' | 'permission' | 'clipboard' | 'options' | 'when' | 'unlock' | 'theme' | 'evening' | 'computers' }
  | { k: 'pc' | 'pcName' | 'pcLeave'; node: string }
  | { k: 'otherAsk'; wait: Wait };
let startLinkRead = false;
/** What was chosen on one computer and is done once it is on the screen. */
export interface Wish { node: string; open: { session: string; agent?: string } | { ring: CallActionEvent } | 'access' | 'start' | 'notifications' | 'background' }
interface Attached { id: string; name: string; path: string | null; image?: string; localUri?: string; size?: number }
interface Written { text: string; seen: number; at: number }

/** These fill the phone. Every other screen keeps the bar with the tabs. */
const WHOLE: Screen['k'][] = ['session', 'remote', 'call', 'mockup', 'pair', 'swarm', 'swarmPlan'];
/** What belongs to one conversation: another one takes its place. */
const OF_SESSION: Screen['k'][] = ['session', 'changes', 'call'];

const NONE: never[] = [];
const NO_COMPUTERS: DeskTransportState['computers'] = [];
/** Until the computer says what it can do with a swarm. */
const NOT_READY: SwarmReady = { stopOne: false, merge: false, fix: false, diff: false, options: false };
const NO_INBOX: PhoneInbox = { locked: false, rows: [], dots: [], muted: [], off: [] };
const WAKE_MS = 45_000;
/** Longer than the rarest question to the computer (10 s) and a slow answer to it. */
const SILENT_MS = 20_000;
/** A notification does not wait longer for the computer to say whether it is silent. */
const QUIET_MS = 3000;
const hexId = () => Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
const has = (turns: PhoneTurn[], text: string) => turns.filter((t) => t.user.includes(text)).length;
const unreachable = (e: unknown) => e instanceof DeskRemoteError && (e.code === 'unreachable' || e.code === 'timeout');

type ManyComputers = { [K in 'computers' | 'choose' | 'rename']: DeskTransportState[K] };
export interface ShellProps extends Omit<DeskTransportState, 'epoch' | 'transport' | 'pairFromUrl' | 'computers' | 'choose' | 'rename'>, Partial<ManyComputers> {
  /** Outlives the shell, which starts anew with each computer. */
  wish?: { current: Wish | null };
  transport: IrohTransport;
  onPair: DeskTransportState['pairFromUrl'];
  onDemo?: () => void;
}

export function DeskMobileShell({ transport, starting, ask: link, askFor, cancelAsk, onPair, onDemo, disconnect, computers = NO_COMPUTERS, choose, rename, wish, notice: deskNotice }: ShellProps) {
  const { t, locale, setLocale } = useI18n();
  const { look, setLook } = useTheme();
  const w = words(locale);
  const node = transport.host?.node ?? null;
  const ntfy = useNtfy(transport);

  const [tab, setTab] = useState<Tab>('start');
  const [stack, setStack] = useState<Screen[]>([]);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const sheetRef = useRef(sheet);
  sheetRef.current = sheet;
  /** The tree of sessions over a conversation. */
  const [tree, setTree] = useState(false);
  const [toast, setToast] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const top = (stack[stack.length - 1] ?? null) as Screen | null;
  const slug = top?.k === 'session' ? top.slug : null;
  const slugRef = useRef(slug);
  slugRef.current = slug;

  const [overview, setOverview] = useState<PhoneOverview | null>(null);
  const sessions = overview?.sessions ?? null;
  const [homeError, setHomeError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [query, setQuery] = useState('');
  const [talkQuery, setTalkQuery] = useState('');
  const [computer, setComputer] = useState<PhoneComputer | null>(null);
  const [online, setOnline] = useState<boolean | null>(null);
  const [last, setLast] = useState<LastComputer | null>(null);
  const [waking, setWaking] = useState(0);
  const [wakeFailed, setWakeFailed] = useState(false);
  const [talks, setTalks] = useState<PhoneTalk[] | null>(null);
  const [talkError, setTalkError] = useState<string | null>(null);
  const [talkView, setTalkView] = useState<TalkView>('talks');
  /** The conversations held by voice; "old": the computer has a Desk from before their list. */
  const [voice, setVoice] = useState<PhoneVoiceTalk[] | 'old' | null>(null);
  /** Who a new conversation starts with; null: the computer decides. */
  const [talkWith, setTalkWith] = useState<{ agent: string; model: string; effort: string; name: string } | null>(null);
  const [talkPermission, setTalkPermission] = useState<PhonePermission | null>(null);
  /** The Claude account of a new conversation; null: the computer decides. */
  const [talkAccount, setTalkAccount] = useState<string | null>(null);
  /** Chosen for an agent in a terminal, which tells its new model only with the next answer. `was`: what it told before. */
  const [chosen, setChosen] = useState<Record<string, Partial<Record<'model' | 'effort', { value: string; was: string | null }>>>>({});
  const [bots, setBots] = useState<PhoneBots | null>(null);
  const [botError, setBotError] = useState<string | null>(null);
  const [moves, setMoves] = useState<PhoneChoices['projects'] | null>(null);
  const [deciding, setDeciding] = useState(false);
  const [usage, setUsage] = useState<PhoneUsage[] | null>(null);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [mockups, setMockups] = useState<PhoneMockup[] | null>(null);
  const [mockupError, setMockupError] = useState<string | null>(null);
  const [frontByProject, setFrontByProject] = useState<Record<string, MobileFrontProjectState>>({});
  const frontByProjectRef = useRef(frontByProject);
  frontByProjectRef.current = frontByProject;
  const frontFetchedRef = useRef<Set<string>>(new Set());
  const [swarms, setSwarms] = useState<PhoneSwarms | null>(null);
  const [swarmError, setSwarmError] = useState<string | null>(null);
  /** The computer has a Desk from before swarms. */
  const [noSwarms, setNoSwarms] = useState(false);
  const [swarm, setSwarm] = useState<FlowRun | null>(null);
  const [swarmPlan, setSwarmPlan] = useState<FlowView | null>(null);
  const [busy, setBusy] = useState(false);
  const [rights, setRights] = useState<PhoneRights>(ALL_RIGHTS);
  const [trail, setTrail] = useState<{ path: string; file?: boolean }[]>([]);
  const [readIds, setReadIds] = useState<ReadonlySet<string>>(() => new Set<string>());
  const i = inboxWords(locale);
  const [inbox, setInbox] = useState<PhoneInbox | null>(null);
  const [inboxError, setInboxError] = useState<string | null>(null);
  /** It keeps no list: the phone shows its own notices, as before. */
  const [noInbox, setNoInbox] = useState(false);
  const [settling, setSettling] = useState(false);
  /** Answers of an AI that were reported here, till the app is closed. */
  const [reported, setReported] = useState<ReadonlySet<string>>(() => new Set<string>());

  const [chats, setChats] = useState<Record<string, Chat>>({});
  const [chatErrors, setChatErrors] = useState<Record<string, string>>({});
  const [written, setWritten] = useState<Record<string, Written[]>>({});
  const [drafts, setDrafts] = useKept<Record<string, string>>(node, 'drafts', {});
  /** A file that was still on its way when the computer was left never arrived; offline local copies stay. */
  const [attached, setAttached] = useKept<Record<string, Attached[]>>(node, 'files', {}, (all) => Object.fromEntries(Object.entries(all).map(([id, files]) => [id, files.filter((f) => f.path || f.localUri)])));
  /** A piece of an answer that goes with the next message. */
  const [quotes, setQuotes] = useKept<Record<string, string>>(node, 'quotes', {});
  const [queueTick, setQueueTick] = useState(0);
  const [editingQueueId, setEditingQueueId] = useState<string | null>(null);
  useEffect(() => { setEditingQueueId(null); }, [slug]);
  useEffect(() => {
    void offlineQueue.load();
    return offlineQueue.subscribe(() => setQueueTick((n) => n + 1));
  }, []);
  /** When a working agent gets the next message; missing: as the computer does by itself. */
  const [moments, setMoments] = useState<Record<string, PhoneQueueMode>>({});
  const [traces, setTraces] = useState<Record<string, Trace[]>>({});
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [lines, setLines] = useState<Record<string, string>>({});
  const [lineError, setLineError] = useState('');

  const [speaker, setSpeaker] = useState(false);
  const ownSpeakerRef = useRef(false);
  const [phoneEars, setPhoneEars] = useState(true);
  useEffect(() => {
    let alive = true;
    void loadOwnCallSpeaker().then((saved) => {
      if (alive) ownSpeakerRef.current = saved;
    });
    void loadPhoneEars().then((saved) => { if (alive) setPhoneEars(saved); });
    return () => { alive = false; };
  }, []);
  const [dictated, setDictated] = useState<{ text: string; id: number } | null>(null);

  const notify = useCallback((text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 4000);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  useEffect(() => { if (deskNotice) notify(deskNotice.text); }, [deskNotice, notify]);
  const openPolicy = () => { void Linking.openURL(policyUrl(locale)).catch(() => notify(w.policyFailed)); };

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
  /** When the computer last answered anything. */
  const heard = useRef(0);
  const act = useMemo(() => ((action: Parameters<IrohTransport['act']>[0]) => transport.act(action).then(
    (got) => { heard.current = Date.now(); return got; },
    (e: unknown) => { if (!unreachable(e)) heard.current = Date.now(); throw e; },
  )) as IrohTransport['act'], [transport]);

  const open = useCallback((next: Screen) => { setSheet(null); setTree(false); setStack((s) => [...s, next]); }, []);
  const back = useCallback(() => setStack((s) => s.slice(0, -1)), []);
  const toTab = useCallback((next: Tab) => { setSheet(null); setTree(false); setStack([]); setTab(next); }, []);
  const openSession = useCallback((id: string, agent?: string) => {
    setSheet(null);
    setTree(false);
    setFresh((f) => (f.has(id) ? new Set([...f].filter((x) => x !== id)) : f));
    // From the tree one conversation takes the place of another: "Back" then leads to where the first one was opened.
    setStack((s) => [...s.filter((x) => !OF_SESSION.includes(x.k)), { k: 'session', slug: id, terminal: !!agent && isShell(agent) }]);
  }, []);
  const leaveSession = useCallback(() => setStack((s) => s.filter((x) => !OF_SESSION.includes(x.k))), []);
  /** A session goes on under another slug, at another account: the open screen and what was being written go along. */
  const follow = useCallback((from: string, to: string) => {
    const carry = <T,>(all: Record<string, T>): Record<string, T> => {
      if (!(from in all)) return all;
      const { [from]: kept, ...rest } = all;
      return { ...rest, [to]: kept };
    };
    setStack((s) => s.map((x) => (x.k === 'session' && x.slug === from ? { ...x, slug: to } : x)));
    setDrafts(carry);
    setAttached(carry);
    setQuotes(carry);
  }, []);

  const inboxTurn = useRef({ asked: 0, shown: 0 });
  /** Reads the list of the computer, after `what` when there is something to tell it. */
  const tellInbox = useCallback(async (what?: NoticeAct) => {
    const turn = ++inboxTurn.current.asked;
    try {
      const next = await act<PhoneInbox>(what ? { kind: 'inbox', act: what } : { kind: 'inbox' });
      // An answer that was on its way before a newer one says what was true then.
      if (turn < inboxTurn.current.shown) return;
      inboxTurn.current.shown = turn;
      setInbox(afterAct(next, what));
      setInboxError(null);
      setNoInbox(false);
    } catch (e) {
      if (!what && e instanceof DeskRemoteError) {
        if (e.code === 'bad_request') { setNoInbox(true); setInbox(null); }
        // Nothing of the list may stay on the screen of a phone that may not read it now.
        else if (['locked', 'forbidden', 'unauthorized'].includes(e.code)) { setInbox(null); setInboxError(explain(e)); }
      }
      throw e;
    }
  }, [act, explain]);

  const computerRef = useRef(computer);
  const readComputer = useCallback(async () => {
    const next = await act<PhoneComputer>({ kind: 'computer' });
    computerRef.current = next;
    setComputer(next);
    return next;
  }, [act]);
  /** "Done for today" goes on: this app raises nothing by itself. It may have begun on the computer a moment ago, so the computer is asked. */
  const quiet = useCallback(async (): Promise<boolean> => {
    // An older Desk has no silence.
    if (computerRef.current && !computerRef.current.evening) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([readComputer().catch(() => {}), new Promise<void>((done) => { timer = setTimeout(done, QUIET_MS); })]);
    clearTimeout(timer);
    return !!nightOf(computerRef.current, Date.now());
  }, [readComputer]);

  const many = computers.length > 1;
  const name = computers.find((c) => c.host.node === node)?.host.label ?? computer?.name ?? last?.name ?? 'Desk';
  /** A notification of one computer was touched; set below, where the other computers are known. */
  const goToRef = useRef<(to: string, what: Wish['open']) => void>(() => {});
  const fromNotice = useRef<(from: string, what: string, chat?: string) => void>(() => {});
  const approvals = useApprovals({
    transport, off: inbox?.off ?? NONE, quiet, t, w, locale, notify, name: many ? name : '',
    onElsewhere: (from) => fromNotice.current(from, 'approval'),
    onPush: (tag, what) => { void hostOfTag(tag).catch(() => null).then((from) => { if (from) fromNotice.current(from, what); }); },
    onOpen: (id) => {
      const request = approvals.requests.find((r) => r.id === id);
      if (request && inSession(sessions ?? NONE, approvals.requests, request)) openSession(request.slug);
      else if (request) setSheet({ k: 'ask', id: request.id });
      else {
        const missed = !id ? inbox?.rows.find((r) => r.fresh && r.id.startsWith('missed-call:') && r.chat) : null;
        if (missed) openSession(missed.chat);
        else toTab('start');
      }
    },
  });
  // Null until the switch has been read: neither the iPhone nor the Android service may guess it.
  const noticesOn = approvals.known ? approvals.enabled : null;
  /** Counts how often the computers got their tags for notifications. */
  const [tagged, setTagged] = useState(0);
  const applePush = useApplePush(transport, noticesOn, locale === 'en' ? 'en' : 'pl', useMemo(() => computers.map((c) => c.transport).filter((one) => one.host?.node !== node), [computers, node]), useCallback(() => setTagged((n) => n + 1), []));
  const { stopped: noticesStopped, clear: clearStop } = useStoppedNotices(transport);
  useEffect(() => {
    if (Platform.OS === 'android') loadCallAlerts()?.setLocale?.(locale);
  }, [locale]);
  /** After "Stop" in the notification; the switch itself has not changed. */
  const resumeNotices = () => {
    clearStop();
    if (approvals.enabled) notify(w.resumedNotices); else void approvals.setNotices(true);
  };
  const leaveNoticesOff = () => { void approvals.setNotices(false).then(() => { clearStop(); notify(w.leftOff); }); };
  const active = approvals.active && !!node;
  const current = sessions?.find((s) => s.slug === slug) ?? null;
  const chat = slug ? chats[slug] ?? null : null;
  const kind = slug === null ? null : kindOf(slug);
  const bot = kind === 'bot' ? bots?.bots.find((b) => `bot:${b.id}` === slug) ?? null : null;
  const talk = kind === 'talk' ? talks?.find((x) => x.id === slug) ?? null : null;
  const spoken: PhoneVoiceTalk[] = Array.isArray(voice) ? voice : NONE;
  /** A conversation held by voice; "screen" can only be read. Once it is open the computer says it, also when it is not on the list here. */
  const voiceOf = (id: string): 'talk' | 'screen' | undefined => {
    const row = spoken.find((x) => x.id === id);
    return chats[id]?.voice ?? (row && (row.screen ? 'screen' : 'talk'));
  };
  const held = slug ? voiceOf(slug) : undefined;
  // A chat of the window asks in the chat itself; a terminal through the hooks.
  const pending = chat?.window ? chat.pending ?? null : null;
  const request = slug && !pending ? approvals.requests.find((r) => r.slug === slug) ?? null : null;
  const state = chat?.window ? chat.state : current?.state ?? chat?.state;
  const inChat = top?.k === 'session' && !top.terminal;
  /** The account that answers here has nothing left: the screen counts the time till it is back. */
  const limited = inChat && !!limitOf(chat, '', null, 0);
  const now = useClock(inChat && (state === 'working' || limited));
  /** The screen that is seen, by one name. */
  const at = top?.k ?? tab;
  const whole = !!top && WHOLE.includes(top.k);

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
      const next = await readComputer();
      setOnline(true);
      setWaking(0);
      setWakeFailed(false);
      const before = lastRef.current;
      const seen = { name: next.name, os: next.os, network: next.network, seen: Date.now(), slept: false };
      setLast(seen);
      if (node && (!before || before.slept || seen.seen - before.seen > 60_000 || before.name !== seen.name || before.os !== seen.os || JSON.stringify(before.network) !== JSON.stringify(seen.network))) {
        await saveComputer(node, seen);
      }
    } catch (e) {
      // Any answer, even a refusal, comes from a computer that is awake.
      setOnline(!unreachable(e));
      if (!unreachable(e)) setHomeError(explain(e));
    }
  }, at === 'computer' || waking > 0 ? 4000 : 10_000, active, `${at === 'computer'}:${waking > 0}`);

  // The connection gives up only after a minute or two. Till then the phone would show old things as if they were true.
  useEffect(() => {
    if (!active) return;
    heard.current = Date.now();
    const timer = setInterval(() => { if (Date.now() - heard.current > SILENT_MS) setOnline(false); }, 2000);
    return () => clearInterval(timer);
  }, [active]);

  useEffect(() => {
    if (!waking) return;
    const timer = setTimeout(() => { setWaking(0); setWakeFailed(true); }, WAKE_MS);
    return () => clearTimeout(timer);
  }, [waking]);

  const sessionsRef = useRef<PhoneSession[]>([]);
  const askSessions = usePoll(async () => {
    try {
      const next = await act<PhoneOverview>({ kind: 'overview' });
      const done = finished(sessionsRef.current, next.sessions).filter((s) => s !== slugRef.current);
      sessionsRef.current = next.sessions;
      // Its account was changed on the computer: the same session is now under another slug.
      const gone = slugRef.current;
      const moved = gone && !next.sessions.some((s) => s.slug === gone) ? next.sessions.find((s) => s.was?.includes(gone)) : undefined;
      if (gone && moved) follow(gone, moved.slug);
      // While the window is busy only the sessions come: the rest is still true.
      setOverview((old) => ({ ...next, owner: next.owner ?? old?.owner, places: next.places ?? old?.places, permission: next.permission ?? old?.permission }));
      setHomeError(null);
      setOnline(true);
      if (done.length) setFresh((f) => new Set([...f, ...done]));
    } catch (e) {
      if (unreachable(e)) setOnline(false);
      else { sessionsRef.current = []; setOverview({ sessions: [] }); }
      setHomeError(explain(e));
    }
  }, 4000, active && !['remote', 'call', 'files', 'pair'].includes(at));

  usePoll(tellInbox, at === 'notifications' ? 3000 : 6000, active && !['remote', 'call', 'files', 'pair'].includes(at));
  // What is on the screen here has been read, on every device.
  const seenNews = useRef('');
  const news = active && slug ? newsOf(inbox, slug) : null;
  useEffect(() => {
    if (!slug || news === null) return;
    const key = `${slug}\n${news}`;
    if (seenNews.current === key) return;
    seenNews.current = key;
    tellInbox({ act: 'seen', chat: slug }).catch(() => { seenNews.current = ''; });
    // Each reading of the list tries again what did not arrive.
  }, [inbox, news, slug, tellInbox]);
  useEffect(() => { if (news === null) seenNews.current = ''; }, [news]);

  const askBots = usePoll(async () => {
    try {
      setBots(await act<PhoneBots>({ kind: 'bots' }));
      setBotError(null);
    } catch (e) {
      setBotError(explain(e));
    }
  }, 10_000, active && (at === 'more' || at === 'bots' || sheet?.k === 'evening' || (kind !== null && kind !== 'session' && kind !== 'talk')));

  // The whole last run of the bot whose chat is open. An older Desk has none to give, and then there is no card.
  const botOpen = kind === 'bot' && slug ? slug.slice(4) : '';
  const [botRun, setBotRun] = useState<{ bot: string; run: PhoneBotRun | null } | null>(null);
  const stillOpen = useRef(botOpen);
  stillOpen.current = botOpen;
  usePoll(async () => {
    const { run } = await act<PhoneBotRunAnswer>({ kind: 'botRun', id: botOpen });
    // The answer for a bot that was left must not take the place of the open one.
    if (stillOpen.current === botOpen) setBotRun({ bot: botOpen, run });
  }, 5000, active && inChat && !!botOpen, botOpen);

  const askUsage = usePoll(async () => {
    try {
      setUsage((await act<{ accounts: PhoneUsage[] }>({ kind: 'usage' })).accounts);
      setUsageError(null);
    } catch (e) {
      setUsageError(explain(e));
    }
  }, 20_000, active && (at === 'start' || at === 'usage' || at === 'swarm' || at === 'swarmPlan' || limited));

  const askSwarms = usePoll(async () => {
    try {
      const told = await act<Partial<PhoneSwarms>>({ kind: 'swarms' });
      // A computer that leaves a list out has none: the app must not close over it.
      setSwarms({ runs: told.runs ?? [], plans: told.plans ?? [], ready: told.ready ?? NOT_READY });
      setSwarmError(null);
      setNoSwarms(false);
    } catch (e) {
      // An older Desk does not know what a swarm is and refuses the request itself.
      setNoSwarms(e instanceof DeskRemoteError && e.code === 'bad_request');
      setSwarmError(explain(e));
      // What was true a moment ago stays only while the computer does not answer.
      if (!unreachable(e)) setSwarms(null);
    }
  }, noSwarms ? 60_000 : at === 'start' ? 15_000 : 5000, active && (tree || at === 'start' || at === 'sessions' || at === 'more' || at === 'swarms'));

  // The open one, whole. It comes only when something in it has changed.
  const openRun = top?.k === 'swarm' ? top.run : '';
  const swarmNow = useRef({ open: openRun, run: swarm });
  swarmNow.current = { open: openRun, run: swarm };
  const askSwarm = usePoll(async () => {
    const have = swarmNow.current.run;
    try {
      const got = await act<PhoneSwarm>({ kind: 'swarm', run: openRun, ...(have?.id === openRun && { after: have.seq }) });
      // The answer for a swarm that was left must not take the place of the open one.
      if ('run' in got && swarmNow.current.open === openRun) setSwarm(got.run);
      setSwarmError(null);
    } catch (e) {
      setSwarmError(explain(e));
    }
  }, 2500, active && !!openRun, openRun);
  const wantedPlan = top?.k === 'swarmPlan' ? top.plan : null;
  usePoll(async () => {
    if (!wantedPlan) return;
    try {
      const got = await act<FlowView>({ kind: 'swarmPlan', project: wantedPlan.project, id: wantedPlan.id });
      // The same version again: what the owner has chosen on the screen stays.
      setSwarmPlan((old) => (old?.hash === got.hash && old.id === got.id && old.project === got.project ? old : got));
      setSwarmError(null);
    } catch (e) {
      setSwarmError(explain(e));
      if (!unreachable(e)) setSwarmPlan(null);
    }
  }, 6000, active && !!wantedPlan, wantedPlan ? `${wantedPlan.project}\n${wantedPlan.id}` : '');

  // What went wrong with one screen says nothing about the next one.
  useEffect(() => setSwarmError(null), [openRun, wantedPlan]);

  /** Read only while it is seen: it can be long, and the first screen has no use for it. */
  const seesVoice = at === 'talks' && talkView === 'voice';
  const askTalks = usePoll(async () => {
    try {
      const got = await act<{ talks: PhoneTalk[]; voice?: PhoneVoiceTalk[] }>({ kind: 'talks', ...(seesVoice && { voice: true as const }) });
      setTalks(got.talks);
      if (seesVoice) setVoice(got.voice ?? 'old');
      setTalkError(null);
    } catch (e) {
      setTalkError(explain(e));
    }
  }, 6000, active && (at === 'start' || at === 'talks' || at === 'search' || (kind === 'talk' && slug !== NEW_TALK && !held)), String(seesVoice));

  const askMockups = usePoll(async () => {
    try {
      setMockups((await act<{ mockups: PhoneMockup[] }>({ kind: 'mockups' })).mockups);
      setMockupError(null);
    } catch (e) {
      setMockupError(explain(e));
    }
  }, 15_000, active && (!whole || at === 'mockup' || inChat));
  const readMockup = useCallback<ReadPart>((id, version, offset) => act({ kind: 'mockup', id, version, offset }), [act]);
  /** What a conversation reads after a tap. Its errors go to the screen as they are, so they are put into words here. */
  const loads = useMemo(() => {
    const said = (e: unknown): never => { throw new Error(explain(e)); };
    return (of: string, sends: boolean, project: boolean): OnDemand => ({
      output: (turn, id) => act<PhoneOutput>({ kind: 'step', slug: of, turn, id }).catch(said),
      picture: sends ? (path) => {
        // Sharp also when it is brought closer, but no larger than what a phone shows at once.
        const width = Math.min(2000, Math.round(Dimensions.get('window').width * PixelRatio.get()));
        return pictureOf((offset) => act({ kind: 'picture', slug: of, path: pathOf(path), width, offset })).catch(said);
      } : undefined,
      save: sends && project ? (id) => act<{ path: string }>({ kind: 'savePicture', slug: of, id }).then((done) => done.path, said) : undefined,
      share: sharePicture,
    });
  }, [act, explain]);

  const askChat = usePoll(async () => {
    if (!slug || slug === NEW_TALK) return;
    const asked = Date.now();
    try {
      const before = chats[slug];
      const read = await act<PhoneChat>({ kind: 'chat', slug, after: before?.rev ?? null, have: before?.revs ?? [], cards: true });
      const next = read.same ? read : joined(read, before) ?? await act<Chat>({ kind: 'chat', slug, after: null, have: [], cards: true });
      setChats((all) => {
        if (!next.same) return { ...all, [slug]: next };
        return all[slug] && all[slug].state !== next.state ? { ...all, [slug]: { ...all[slug], state: next.state } } : all;
      });
      setChatErrors((all) => (all[slug] ? { ...all, [slug]: '' } : all));
      if (!next.same) {
        if (node) void offlineQueue.clearSent(node, slug);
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

  const remote = at === 'remote';
  const [sharp, setSharp] = useState(false);
  const screenNote = computer && whyNoScreen(computer, w);
  const watching = active && online !== false && !!computer && !screenNote && (remote || at === 'computer');
  const { frame, pointer, error: screenError, nudge } = useScreen(act, watching, !remote ? 800 : sharp ? 1920 : 1280, remote ? 60 : 2500);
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

  const confirm = (title: string, text: string, yes: string, run: () => void, bad = true, cancel?: () => void) => setSheet({ k: 'confirm', title, text, yes, bad, run, cancel });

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
      }, false);
    } else void attempt(() => act({ kind: 'power', act: what }), what === 'lock' ? w.lockDone : w.screenOnDone);
  };
  const keepAwake = () => {
    if (!computer) return;
    const on = !computer.awake;
    setComputer({ ...computer, awake: on });
    void attempt(() => act({ kind: 'keepAwake', on })).then(askComputer);
  };
  /** Starts or ends the silence, and shows at once what the computer answers. */
  const setEvening = useCallback(async (what: PhoneEveningAct) => {
    const evening = await act<PhoneEvening>({ kind: 'evening', act: what });
    if (computerRef.current) setComputer((computerRef.current = { ...computerRef.current, evening }));
  }, [act]);
  const [ending, setEnding] = useState(false);
  const comeBack = () => {
    setEnding(true);
    void attempt(() => setEvening({ act: 'end' })).then(() => { setEnding(false); askComputer(); });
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

  /** `quote`: the words are a bot's own report, so the computer takes no order from them. */
  const say = async (id: string, text: string, paths: string[], quote?: true, clientMessageId?: string) => {
    await act({ kind: 'say', slug: id, text, files: paths, quote, ...(clientMessageId && { clientMessageId }) });
  };

  useEffect(() => {
    if (!active || online !== true || !node || !computer) return;
    void offlineQueue.flushNode(node, {
      act,
      messageDedup: !!computer.messageDedup,
      onSent: (msg) => {
        if (msg.slug === slugRef.current) askChat();
      },
    });
  }, [active, online, node, computer, act, askChat, queueTick]);

  const decidingRef = useRef(false);
  /** To the question of a chat in the window. Resolves to false when it did not arrive. */
  const decide = async (id: string, requestId: string, allow: boolean, more: { answers?: Record<string, string>; always?: boolean } = {}): Promise<boolean> => {
    if (decidingRef.current) return false;
    decidingRef.current = true;
    setDeciding(true);
    const ok = await attempt(() => act({ kind: 'answer', slug: id, request: requestId, allow, ...(allow && more) }), allow ? undefined : w.rejected);
    decidingRef.current = false;
    setDeciding(false);
    askChat();
    askSessions();
    return ok;
  };
  const answer = (allow: boolean, answers?: Record<string, string>, always?: boolean) => {
    if (!slug) return;
    const id = slug;
    // What was allowed or rejected stays in the conversation, as one line.
    const leave = (full: string) => (ok: boolean) => {
      const what = full.replace(/\s+/g, ' ').trim();
      if (ok && what) setTraces((all) => ({ ...all, [id]: [...(all[id] ?? []), { allow, what, at: Date.now() }] }));
    };
    if (request) { void approvals.answer(request, allow).then(leave(describePermission(request).full)); return; }
    if (!pending || (allow && pending.cut)) return;
    void decide(id, pending.id, allow, { ...(answers && { answers }), ...(always && !!pending.always && { always }) }).then(leave(pending.questions.length ? '' : pending.text || pending.title));
  };

  const quote = slug ? quotes[slug] ?? '' : '';
  const setQuote = (id: string, text: string) => setQuotes((all) => ({ ...all, [id]: text }));
  /** Only a chat in the window of Desk keeps messages for later, and only while the agent works. */
  const canWait = !!chat?.window && !!chat.queue && state === 'working';
  const moment = (slug && moments[slug]) || 'during';
  /** Gives the message that was just sent the moment chosen for it. */
  const postpone = async (id: string, text: string, mode: PhoneQueueMode, before: ReadonlySet<string>) => {
    const next = await act<PhoneChat>({ kind: 'chat', slug: id, after: null });
    const mine = next.same ? undefined : next.queue?.find((q) => !q.state && !before.has(q.id) && q.text.trim() === text);
    // The agent became free in the meantime and has it already.
    if (mine && mine.mode !== mode) await act({ kind: 'queue', slug: id, id: mine.id, mode });
  };

  const submit = () => {
    const typed = draft.trim();
    // A command must stay at the beginning.
    const text = typed.startsWith('/') ? typed : withQuote(typed || files.length ? quote : '', typed);
    if (!slug || sendingRef.current || (!text && !files.length)) return;
    if (editingQueueId) {
      const targetId = editingQueueId;
      void offlineQueue.edit(targetId, text).then((ok) => {
        if (!ok) {
          notify(w.offlineQueue.alreadySending);
        } else {
          setDraft(slug, () => '');
          setQuote(slug, '');
          setEditingQueueId(null);
        }
      });
      return;
    }
    if (online === false) {
      const check = isQueueableChatTarget({
        slug,
        isNewTalk: slug === NEW_TALK,
        isTerminal: top?.k === 'session' && !!top.terminal,
        isReadOnly: held === 'screen',
        hasPendingApproval: !!request || (!!pending && !pending.questions.length),
        hasPendingQuestion: !!pending?.questions.length,
        text,
      });
      if (!check.ok) {
        const msg =
          check.reason === 'approval' || check.reason === 'question'
            ? w.offlineQueue.safetyApproval
            : check.reason === 'terminal'
              ? w.offlineQueue.safetyTerminal
              : check.reason === 'command'
                ? w.offlineQueue.safetyCommand
                : check.reason === 'new_talk'
                  ? w.offlineQueue.safetyNewTalk
                  : w.voice.onlyRead;
        notify(msg);
        return;
      }
      if (!node) return;
      sendingRef.current = true;
      setSending(true);
      const localFiles = files
        .filter((f): f is Attached & { localUri: string } => !!f.localUri)
        .map((f) => ({ sourceUri: f.localUri, name: f.name, size: f.size ?? 0, isImage: !!f.image }));
      void offlineQueue
        .enqueue({ node, slug, text, quote: quote || undefined, attachments: localFiles })
        .then(() => {
          setDraft(slug, (old) => (old === draft ? '' : old));
          setQuote(slug, '');
          setFiles(slug, (old) => old.filter((f) => !files.includes(f)));
          notify(w.offlineQueue.savedToQueue);
        })
        .catch((e) => notify(explain(e)))
        .finally(() => { sendingRef.current = false; setSending(false); });
      return;
    }
    if (files.some((f) => !f.path && !f.localUri)) return;
    if (files.some((f) => !f.path && f.localUri) && node && slug !== NEW_TALK) {
      sendingRef.current = true;
      setSending(true);
      const localFiles = files
        .filter((f): f is Attached & { localUri: string } => !!f.localUri)
        .map((f) => ({ sourceUri: f.localUri, name: f.name, size: f.size ?? 0, isImage: !!f.image }));
      void offlineQueue
        .enqueue({ node, slug, text, quote: quote || undefined, attachments: localFiles })
        .then(() => {
          setDraft(slug, (old) => (old === draft ? '' : old));
          setQuote(slug, '');
          setFiles(slug, (old) => old.filter((f) => !files.includes(f)));
        })
        .catch((e) => notify(explain(e)))
        .finally(() => { sendingRef.current = false; setSending(false); });
      return;
    }
    if (files.some((f) => !f.path)) return;
    // One question: what is written under it is one's own answer to it.
    if (pending?.questions.length === 1 && text && !files.length) {
      const at1 = slug;
      void decide(at1, pending.id, true, { answers: { [pending.questions[0].question]: text } }).then((ok) => { if (ok) { setDraft(at1, (old) => (old === draft ? '' : old)); setQuote(at1, ''); } });
      return;
    }
    sendingRef.current = true;
    setSending(true);
    const paths = files.map((f) => f.path ?? '');
    if (slug === NEW_TALK) {
      // An account is Claude's: a conversation with another agent has none.
      const account = overview?.accounts && (!talkWith || talkWith.agent === 'claude') ? talkAccount : null;
      act<{ id: string }>({ kind: 'newTalk', text, files: paths, ...(talkPermission && { permission: talkPermission }), ...(talkWith && { agent: talkWith.agent, model: talkWith.model, effort: talkWith.effort }), ...(account && { account }) })
        .then(({ id }) => {
          setDraft(slug, () => '');
          setFiles(slug, () => []);
          // Unless the user went elsewhere in the meantime.
          if (slugRef.current === NEW_TALK) openSession(id);
        })
        .catch((e) => notify(explain(e)))
        .finally(() => { sendingRef.current = false; setSending(false); });
      return;
    }
    const later = canWait && moment !== 'during' ? moment : null;
    const before = new Set((chat?.queue ?? NONE).map((q) => q.id));
    say(slug, text, paths)
      .then(async () => {
        // What was typed in the meantime, here or in another session, stays.
        setDraft(slug, (old) => (old === draft ? '' : old));
        setQuote(slug, '');
        setMoments(({ [slug]: _, ...rest }) => rest);
        setFiles(slug, (old) => old.filter((f) => !files.includes(f)));
        const shown = text || files.map((f) => f.name).join(', ');
        if (!text.startsWith('/')) {
          setWritten((all) => ({ ...all, [slug]: [...(all[slug] ?? []), { text: shown, seen: has(chats[slug]?.turns ?? NONE, shown), at: Date.now() }] }));
        }
        if (later) await attempt(() => postpone(slug, text, later, before));
        askChat();
      })
      .catch((e) => notify(explain(e)))
      .finally(() => { sendingRef.current = false; setSending(false); });
  };

  /** After a used up limit: the agent goes on from where it stopped. */
  const goOn = (id: string) => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    void attempt(() => say(id, w.conv.goOn, [])).then(askChat).finally(() => { sendingRef.current = false; setSending(false); });
  };
  const copy = (text: string) => Clipboard.setStringAsync(text).catch(() => false);

  const queue = (chat?.queue ?? NONE).filter((q) => q.state !== 'sent');
  /** One that is taken out moves the others under the same finger. */
  const queueStill = useSettled(queue.map((q) => q.id).join('\n'));
  const requeue = async (item: PhoneQueued, mode: PhoneQueueMode | 'remove', edit = false) => {
    if (!slug) return;
    const id = slug;
    setBusy(true);
    const ok = await attempt(async () => {
      const taken = await act<{ text?: string }>({ kind: 'queue', slug: id, id: item.id, mode });
      if (edit) setDraft(id, (old) => [taken.text ?? item.text, old.trim()].filter(Boolean).join('\n'));
    });
    setBusy(false);
    if (ok) setSheet(null);
    askChat();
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
      if (online === false) {
        file.close();
        if (slug === NEW_TALK) { notify(w.offlineQueue.safetyNewTalk); return; }
        if (!file.uri) { notify(w.noConnection); return; }
        setFiles(slug, (old) => [...old, { id, name: file.name, path: null, image: file.image, localUri: file.uri, size: file.size }]);
        return;
      }
      setFiles(slug, (old) => [...old, { id, name: file.name, path: null, image: file.image }]);
      const path = await upload(act, id, file);
      setFiles(slug, (old) => old.map((f) => (f.id === id ? { ...f, path } : f)));
    } catch (e) {
      setFiles(slug, (old) => old.filter((f) => f.id !== id));
      notify(explain(e));
    }
  };

  const dictation = useDictation(active && ((inChat && online !== false && held !== 'screen') || remote), (text) => {
    if (remote) setDictated((d) => ({ text, id: (d?.id ?? 0) + 1 }));
    else if (slug) setDraft(slug, (old) => `${old.trimEnd()} ${text}`.trimStart());
  }, remote ? 'remote' : slug, { transport, online: online === true });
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
        const { waits: later, applies } = await act<{ waits?: boolean; applies?: ChangeApplies }>({ kind: 'setModel', slug, agent, model, effort });
        askChat();
        if (later || applies === 'turn') return tell(w.changeWaits);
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
    askSessions();
    return on ? w.managerOn : w.managerOff;
  };

  const loadAccount = async (id: string): Promise<{ accounts: PhoneUsage[]; current: PhoneAccount | null }> => {
    const [usageRes, current] = await Promise.all([act<{ accounts: PhoneUsage[] }>({ kind: 'usage' }), act<PhoneAccount | null>({ kind: 'chatAccount', slug: id })]);
    const agent = current?.agent ?? 'claude';
    return { accounts: usageRes.accounts.filter((a) => a.agent === agent), current: current?.id && id === NEW_TALK && talkAccount ? { ...current, id: talkAccount } : current?.id ? current : null };
  };
  const changeAccount = async (id: string, account: PhoneUsage) => {
    const done = () => setSheet((s) => (s?.k === 'account' && s.slug === id ? null : s));
    if (id === NEW_TALK) { setTalkAccount(account.account); done(); return; }
    try {
      const { slug: next, waits: later } = await act<{ slug: string; waits?: boolean }>({ kind: 'setChatAccount', slug: id, account: account.account });
      done();
      if (next !== id) follow(id, next);
      notify(later ? w.changeWaits : w.accountChanged(account.name || w.account));
      askChat();
      askSessions();
    } catch (e) {
      // The sheet says it; once it is closed, the toast does.
      if (sheetRef.current?.k !== 'account') notify(explain(e));
      throw e;
    }
  };
  /** Claude always has account switching when supported; other account-bearing agents when >1 account exists. */
  const hasAccount = (id: string): boolean => {
    if (!overview?.accounts) return false;
    const what = kindOf(id);
    const of = what === 'bot' ? bots?.bots.find((b) => `bot:${b.id}` === id)?.agent
      : what === 'talk' ? chats[id]?.agent ?? [...(talks ?? NONE), ...spoken].find((x) => x.id === id)?.agent
        : what === 'session' ? sessions?.find((s) => s.slug === id)?.agent ?? chats[id]?.agent : undefined;
    if (of === 'claude') return true;
    if (of === 'codex' || of === 'gemini') return (usage ?? []).filter((a) => a.agent === of).length > 1;
    return false;
  };
  /** Beside the model, where the computer has it too. */
  const accountBesideModel = () => {
    const canNewTalk = overview?.accounts && (!talkWith || talkWith.agent === 'claude' || ((talkWith.agent === 'codex' || talkWith.agent === 'gemini') && (usage ?? []).filter((a) => a.agent === talkWith.agent).length > 1));
    if (!slug || !(slug === NEW_TALK ? canNewTalk : hasAccount(slug))) return undefined;
    const id = slug;
    return {
      read: async () => {
        const { accounts, current } = await loadAccount(id);
        const mine = accounts.find((a) => a.account === current?.id);
        return mine ? mine.name || w.account : null;
      },
      open: () => setSheet({ k: 'account', slug: id }),
    };
  };

  // An older Desk does not tell what a new conversation starts with, and would not listen to a choice: then there is none.
  const permission = slug === NEW_TALK ? (overview?.permission ? talkPermission ?? overview.permission : '') : chat?.permission ?? '';
  const setPermission = (next: PhonePermission) => {
    setSheet(null);
    if (!slug || next === permission) return;
    if (slug === NEW_TALK) { setTalkPermission(next); return; }
    void attempt(() => act({ kind: 'setPermission', slug, permission: next }), w.permissionDone(w.permissionLong[next])).then(askChat);
  };

  // An older Desk has no chat with a bot for the phone.
  const openBot = (b: PhoneBot) => (b.form ? openSession(`bot:${b.id}`) : setSheet({ k: 'bot', bot: b }));
  const editBot = (b: PhoneBot) => { if (b.form) setSheet({ k: 'botForm', id: b.id, form: b.form }); };
  const runBot = (b: PhoneBot) => { setBusy(true); return attempt(() => act({ kind: 'runBot', id: b.id }), w.botStarted).then((ok) => { askBots(); return ok; }).finally(() => setBusy(false)); };

  /** What an agent changed, of a session whose conversation is not open. */
  const reviewOf = (id: string, title: string) => {
    void attempt(async () => {
      const read = chats[id] ?? await act<Chat>({ kind: 'chat', slug: id, after: null });
      open({ k: 'changes', files: allFiles(read.turns), title });
    });
  };

  // ---------------------------------------------------------------- call ----

  const callTexts = useMemo(() => ({
    ringChannel: t.callRingChannel, ringTitle: (ring: { title: string }) => ring.title,
    answerLabel: t.callAnswer, declineLabel: t.callDecline,
    noPermission: t.callNoPermission, noVoice: t.callNoVoice, voiceError: t.callVoiceError,
    voiceNetwork: t.callVoiceNetwork, voiceUnsupported: t.callVoiceUnsupported, micBusy: t.callMicBusy,
    locked: t.callDeskLocked, noAccess: t.callNoAccess, limit: t.callLimit, noEngine: t.callNoEngine,
    callGone: t.callGone, emptyReply: t.callEmptyReply, ttsFailed: t.callTtsFailed, ttsNoVoice: t.callTtsNoVoice,
    fallbackNoReverb: t.callFallbackNoReverb, fallbackWeakLink: t.callFallbackWeakLink, phoneEarsOff: t.callPhoneEarsOff,
    unreachable: t.callUnreachable, timeout: t.callTimeout, working: t.callWorking,
  }), [t]);
  const openCall = useRef(() => {});
  /** "Done for today" and "I'm back", said or written in a call. */
  const evening = useCallback((text: string) => sayEvening(text, {
    w, computer: readComputer, act: setEvening, explain,
    works: async () => (await act<PhoneOverview>({ kind: 'overview' })).sessions.filter((s) => s.state === 'working').length,
  }), [act, explain, readComputer, setEvening, w]);
  const ringElsewhere = (action: CallActionEvent['action'] | 'open', id: string): boolean => {
    const one = computers.find((c) => c.host.node !== node && id.startsWith(`${c.host.node}/`));
    // A computer that has left this phone: its ring is not answered by another one.
    if (!one) return /^[0-9a-f]{64}\//.test(id);
    const ring = id.slice(one.host.node.length + 1);
    if (action === 'decline') void one.transport.callEnd(ring).catch(() => {});
    else if (action !== 'end') goToRef.current(one.host.node, action === 'open' ? 'start' : { ring: { action, id: ring } });
    return true;
  };
  const live = useLiveCall({ name: many ? name : undefined, elsewhere: ringElsewhere, evening, quiet, transport, appActive: approvals.active, speaker, lang: speechLang(locale), phoneEars: loadPhoneEars, notificationsEnabled: approvals.enabled, texts: callTexts, onDevOpen: () => openCall.current() });
  const showCall = useCallback(() => {
    setSheet(null);
    setTree(false);
    setStack((s) => [...s.filter((x) => x.k !== 'call'), { k: 'call' }]);
  }, []);
  const actOnRing = useRef(live.act);
  actOnRing.current = live.act;
  openCall.current = () => { setSpeaker(ownSpeakerRef.current); showCall(); live.open(); };
  const { phase } = live.state;
  const ringId = live.state.ring?.id ?? null;
  const calling = top?.k === 'call';
  useEffect(() => {
    if (!ringId) return;
    // Answered incoming calls behave like a regular phone call (earpiece / headset by default).
    setSpeaker(false);
  }, [ringId]);
  const callNeedsScreen = (phase === 'ringing' && !!ringId) || phase === 'connecting' || phase === 'listening' || phase === 'thinking' || phase === 'speaking';
  useEffect(() => { if (callNeedsScreen && approvals.active && !calling) showCall(); }, [approvals.active, callNeedsScreen, calling, showCall]);
  // An ended call stays when there is something to read or to do about it; else its screen closes by itself.
  const nothingLeft = phase === 'ended' && !live.state.lines.length && !live.state.failure && !live.state.error;
  useEffect(() => {
    if (!calling || !(nothingLeft || phase === 'idle')) return;
    back();
    if (nothingLeft) notify(t.callEndedRealToast);
  }, [back, calling, nothingLeft, notify, phase, t.callEndedRealToast]);
  const onStack = stack.some((x) => x.k === 'call');
  // Only an authenticated AppIntent can supply this link. Public Linking URLs never start the microphone.
  const [dictateIn, setDictateIn] = useState<string | null>(null);
  const shortcut = useRef(() => {});
  shortcut.current = () => {
    if (!active || link || calling || callNeedsScreen || dictation.recording || at === 'pair') return;
    if (online === false) { notify(w.noConnection); return; }
    if (computer?.rights?.sessions === false) { notify(w.noRight); return; }
    if (inbox?.locked) { notify(w.deskLocked); return; }
    const target = inChat && slug && held !== 'screen' && !pending && !request && state !== 'waiting'
      && !isShell(current?.agent ?? chat?.agent ?? '') ? slug : NEW_TALK;
    if (target === NEW_TALK && slug !== NEW_TALK) { setTalkPermission(null); setTalkAccount(null); }
    openSession(target);
    setDictateIn(target);
  };
  useEffect(() => {
    if (Platform.OS !== 'ios' || starting || !approvals.active) return;
    const native = loadDeskIroh();
    if (!native?.takeDictationLink) return;
    const receive = () => { if (native.takeDictationLink?.() === 'desk://dictate') shortcut.current(); };
    const sub = native.addListener?.('onDictationLink', receive);
    receive();
    return () => sub?.remove();
  }, [starting, approvals.active]);
  // Wait for the composer and its dictation scope to change before recording.
  useEffect(() => {
    if (!dictateIn) return;
    setDictateIn(null);
    if (active && !link && !callNeedsScreen && inChat && slug === dictateIn && !sheet && !tree &&
        !dictation.recording && held !== 'screen' && !pending && !request && online !== false) void dictation.toggle();
  }, [dictateIn, active, link, callNeedsScreen, inChat, slug, sheet, tree, dictation.recording, dictation.toggle, held, pending, request, online]);
  const closeCall = live.close;
  useEffect(() => { if (phase === 'ended' && !onStack) closeCall(); }, [closeCall, onStack, phase]);

  // ---------------------------------------------------------- navigation ----

  const goBack = useRef((): boolean => false);
  goBack.current = () => {
    if (link) { cancelAsk(); return true; }
    if (sheet) { if (sheet.k === 'confirm') sheet.cancel?.(); setSheet(null); return true; }
    if (tree) { setTree(false); return true; }
    if (calling && phase !== 'ended') { if (phase === 'ringing') live.decline(); else live.end(); return true; }
    if (top?.k === 'files' && trail.length) { setTrail(trail.slice(0, -1)); return true; }
    if (top) { back(); return true; }
    if (tab !== 'start') { setTab('start'); return true; }
    return false;
  };
  useEffect(() => {
    // Only Android has this button; elsewhere the event never comes.
    const sub = BackHandler.addEventListener('hardwareBackPress', () => goBack.current());
    return () => sub.remove();
  }, []);
  useEffect(() => {
    // A notice only opens the inbox or the conversation that called; it never answers or picks an approval.
    const routeUrl = (url: string | null | undefined) => {
      const { rest, pc, kind: what } = parseNoticeUrl(url);
      const chat = parseDeskOpenChatUrl(rest);
      // One of this phone's computers, or from an older notification the only one.
      if (pc && (chat || rest === 'desk://notifications')) { fromNotice.current(pc, pc === node ? 'list' : what, chat ?? undefined); return; }
      if (rest === 'desk://notifications') { open({ k: 'notifications' }); return; }
      if (chat) openSession(chat);
    };
    // The link that started the app counts once: the shell starts anew with each computer and would follow it again.
    if (!startLinkRead) {
      startLinkRead = true;
      void Linking.getInitialURL().then(routeUrl).catch(() => {});
    }
    const sub = Linking.addEventListener('url', ({ url }) => routeUrl(url));
    return () => sub.remove();
  }, [open, openSession]);

  // ---------------------------------------------------------------- view ----

  const on = online === true;
  /** Instead of "Loading", which would never end. */
  const silent = online === false ? w.noConnection : null;
  const rows = useMemo(() => sessionRows(sessions ?? NONE, approvals.requests, fresh, w), [approvals.requests, fresh, sessions, w]);
  const placed = useMemo(() => places(rows, overview?.places), [overview?.places, rows]);
  const runs = swarms?.runs ?? (NONE as FlowRun[]);
  /** In the tree the agents of a swarm stand under its row, not beside it. */
  const treePlaces = useMemo(() => withSwarms(places(besideSwarms(rows, runs), overview?.places), runs), [overview?.places, rows, runs]);
  const openSlugs = useMemo(() => new Set((sessions ?? NONE).map((x) => x.slug)), [sessions]);
  const talked = useMemo(() => talkRows(talks ?? NONE, w), [talks, w]);
  const seconds = Math.floor(now / 1000);
  const others = useOthers(computers, node, active && !['remote', 'call', 'pair'].includes(at), w, locale);
  const nameOf = (c: DeskTransportState['computers'][number]) => (c.host.node === node ? name : c.host.label ?? others.news[c.host.node]?.last?.name ?? w.computer);
  // The names stand over the notifications, also while this app sleeps. With one computer there is nothing to tell apart.
  useBackgroundNotices(transport, noticesOn, locale === 'en' ? 'en' : 'pl', slug, noticesStopped, computers.map((c) => ({ host: { node: c.host.node, relay: c.host.relay, addrs: c.host.addrs }, name: many ? nameOf(c) : '' })));
  const names = many ? JSON.stringify(computers.map((c) => [c.host.node, nameOf(c)])) : '[]';
  useEffect(() => {
    if (Platform.OS !== 'ios' || !node) return;
    let alive = true;
    const called = new Map(JSON.parse(names) as [string, string][]);
    void tagsOf().then((tags) => {
      if (alive) transport.setNoticeNames(Object.fromEntries(tags.flatMap(({ host, tag }) => (called.has(host) ? [[tag, called.get(host)!]] : []))));
    }).catch(() => {});
    return () => { alive = false; };
  }, [names, node, tagged, transport]);
  // Not before the sessions are known: a question of one of them would jump from place to place.
  const waiting = useMemo<Wait[]>(() => {
    if (!sessions) return NONE;
    return waitingOf(rows, approvals.requests, talked, runs, usage ?? NONE, seconds, w, locale);
  }, [approvals.requests, locale, rows, runs, seconds, sessions, talked, usage, w]);
  const elsewhere = computers.filter((c) => c.host.node !== node);
  const otherWaits: Wait[] = elsewhere.flatMap((c) => (others.news[c.host.node]?.waits ?? NONE).map((x) => ({ ...x, from: { node: c.host.node, name: nameOf(c), os: others.news[c.host.node]?.last?.os } })));
  /** One list for all computers: the one on the screen first, then the others in the order in which they were added. */
  const allWaits: Wait[] = !many || !node ? (on ? waiting : NONE) : [...(on ? waiting : NONE).map((x) => ({ ...x, from: { node, name, os: computer?.os ?? last?.os } })), ...otherWaits];
  const isOther = (x: Wait) => !!x.from && x.from.node !== node;
  const waitKey = (x: Wait) => [x.from?.node, x.id, x.request].join('\n');
  /** Put away over a conversation; on the first screen they go on waiting. */
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set<string>());
  const pcs: PcView[] = computers.map((c) => {
    const news = others.news[c.host.node];
    const here = c.host.node === node;
    const known = here ? last : news?.last;
    return {
      node: c.host.node, name: nameOf(c), os: here ? computer?.os ?? last?.os : news?.last?.os, online: here ? online : news?.online ?? null, seen: known?.seen ? seenAt(known.seen, now, w, locale) : undefined,
      working: here ? rows.filter((r) => r.group === 'working').length : news?.working ?? 0, waiting: here ? waiting.length : news?.waits.length ?? 0,
      queued: offlineQueue.countWaitingForNode(c.host.node),
    };
  });
  useGarminBridge({
    activeNode: node,
    computers: computers.map((c, idx) => {
      const pc = pcs[idx];
      return {
        host: c.host,
        transport: c.transport,
        name: pc?.name ?? nameOf(c),
        online: pc?.online !== false,
        working: pc?.working ?? 0,
      };
    }),
  });
  const noneOn = many && pcs.every((pc) => pc.online === false);
  const goTo = (to: string, what: Wish['open']) => { setSheet(null); if (wish) wish.current = { node: to, open: what }; void choose?.(to); };
  goToRef.current = goTo;
  useEffect(() => {
    const want = wish?.current;
    if (!want || want.node !== node) return;
    wish.current = null;
    if (want.open === 'access' || want.open === 'notifications' || want.open === 'background') open({ k: want.open });
    else if (want.open === 'start') return;
    else if ('ring' in want.open) actOnRing.current(want.open.ring);
    else openSession(want.open.session, want.open.agent);
  }, [node, open, openSession, wish]);
  /** The computer whose request a touched notification is about, till it has said what it asks. */
  const [asker, setAsker] = useState<{ node: string; before: unknown } | null>(null);
  fromNotice.current = (from, what, chat) => {
    // It has left this phone in the meantime: there is nothing to show and nobody to answer.
    if (!computers.some((c) => c.host.node === from)) return;
    if (chat) { if (from === node) openSession(chat); else goTo(from, { session: chat }); return; }
    if (from === node) { if (what === 'approval') toTab('start'); else if (what !== 'call') open({ k: 'notifications' }); return; }
    if (what === 'approval') { toTab('start'); setAsker({ node: from, before: others.news[from] }); others.again(from); return; }
    goTo(from, what === 'call' ? 'start' : 'notifications');
  };
  const askerNews = asker ? others.news[asker.node] : undefined;
  useEffect(() => {
    // What was known before the touch may be hours old.
    if (!asker || !askerNews || askerNews === asker.before || askerNews.online === null) return;
    setAsker(null);
    // Exactly one: that is the one the notification is about. Of several the first screen shows all.
    const asks = otherWaits.filter((x) => x.from?.node === asker.node);
    if (asks.length === 1) setSheet({ k: 'otherAsk', wait: asks[0] });
  }, [asker, askerNews]); // eslint-disable-line react-hooks/exhaustive-deps -- the list is made from this very answer
  const answerOther = (x: Wait, allow: boolean) => {
    setSheet((s) => (s?.k === 'otherAsk' ? null : s));
    void others.answer(x, allow).then((sent) => { if (sent) notify(allow ? w.allowed : w.rejected); })
      // Answered there in the meantime: nothing was done.
      .catch((e) => notify(e instanceof DeskRemoteError && (e.code === 'stale' || e.message === 'stale') ? t.approvalStale : `${x.from?.name}: ${explain(e)}`));
  };
  const openOther = (x: Wait) => { if (x.from) goTo(x.from.node, x.slug ? { session: x.slug, agent: x.agent } : 'start'); };
  const otherAsk = sheet?.k === 'otherAsk' ? otherWaits.find((x) => waitKey(x) === waitKey(sheet.wait)) ?? null : null;
  useEffect(() => { if (sheet?.k === 'otherAsk' && !otherAsk) setSheet(null); }, [otherAsk, sheet]);
  const leavePc = (gone: string) => { void attempt(async () => {
    await disconnect(gone);
    forgetKept(gone);
    await Promise.all([forgetComputer(gone), forgetBotReplies(gone), forgetNtfy(gone)]);
  }); };
  const toReview = (mockups ?? NONE).filter((m: PhoneMockup) => !m.verdict).length;
  const asked = sheet?.k === 'ask' ? approvals.requests.find((r) => r.id === sheet.id) ?? null : null;
  // Answered on the computer or lapsed: nothing is left to decide.
  useEffect(() => { if (sheet?.k === 'ask' && !asked) setSheet(null); }, [asked, sheet]);
  const queued = sheet?.k === 'queue' ? queue.find((q) => q.id === sheet.id && !q.state) ?? null : null;
  useEffect(() => { if (sheet?.k === 'queue' && !queued) setSheet(null); }, [queued, sheet]);
  const mockup = top?.k === 'mockup' ? mockups?.find((m) => m.id === top.id) ?? null : null;
  useEffect(() => { if (top?.k === 'mockup' && mockups && !mockup) back(); }, [back, mockup, mockups, top]);
  const when = (ms: number) => ago(ms, now, w, locale);
  const notices: Notice[] = [
    ...ntfy.items.map((n) => ({ id: `ntfy:${n.id}`, title: 'Desk', text: noticeText(n.kind, locale), ts: n.time, failed: false })),
    ...approvals.replies.map((r) => ({ id: r.id, title: r.name, text: r.summary || (r.failed ? t.botRunFailed : t.botRunDone), ts: r.ts, failed: r.failed })),
  ].sort((a, b) => b.ts - a.ts).map(({ ts, ...n }) => ({ ...n, when: when(ts * 1000), read: readIds.has(n.id) }));
  const unread = noInbox ? notices.filter((n) => !n.read).length : inbox ? bellOf(inbox).all : 0;
  /** Everything that waits for the owner: the list also has what no conversation here asks for, such as a mockup. */
  const asking = Math.max(waiting.length, inbox ? partsOf(inbox).waiting.length : 0);
  const marks = useMemo(() => (inbox ?newsIn(inbox, i) : undefined), [i, inbox]);
  const openNotice = (n: InboxNotice) => {
    const r = n.request ? approvals.requests.find((x) => x.id === n.request) : undefined;
    if (n.chat.startsWith('mockup:')) open({ k: 'mockup', id: n.chat.slice('mockup:'.length) });
    else if (noConversation(n.chat)) void tellInbox({ act: 'seen', chat: n.chat }).catch(() => {});
    // Its conversation cannot show the question.
    else if (r && !inSession(sessions ?? NONE, approvals.requests, r)) setSheet({ k: 'ask', id: r.id });
    else openSession(n.chat, agentOf(n.chat));
  };
  const settleNotice = async (n: InboxNotice, how: Say) => {
    if (settling) return;
    setSettling(true);
    try {
      await tellInbox({ act: 'answer', id: n.id, ...how });
      notify('allow' in how && !how.allow ? w.rejected : 'allow' in how ? w.allowed : i.answered);
    } catch (e) {
      // Answered elsewhere in the meantime: nothing was done.
      notify(e instanceof DeskRemoteError && (e.code === 'stale' || e.message === 'stale') ? t.approvalStale : explain(e));
      await tellInbox().catch(() => {});
    } finally {
      setSettling(false);
    }
  };
  const myRights = computer?.rights ?? null;
  const night = on ? nightOf(computer, now) : null;
  const working = rows.filter((r) => r.group === 'working').length;
  /** The same right as for "Keep awake". */
  const mayEnd = !!myRights?.power;
  const atEvening = !on || !computer?.evening ? undefined
    : night ? <EveningCard w={w} gathered={gathered(inbox)} busy={ending} onBack={mayEnd ? comeBack : undefined} onHour={mayEnd ? () => setSheet({ k: 'evening' }) : undefined} />
      : mayEnd ? <EveningRow w={w} onPress={() => setSheet({ k: 'evening' })} /> : undefined;
  const agentOf = (id: string) => sessions?.find((s) => s.slug === id)?.agent;
  const canWake = !!last?.network.length;
  const wakeText = waking ? w.wakingText : wakeFailed ? w.wakeFailed : null;
  // Two computers can have the same name. Use the same distinguishing number
  // in the picker, above the list and in the destructive confirmation.
  const choices = at === 'background' && many ? pcs.map((pc, index) =>
    pcs.some((other) => other.node !== pc.node && other.name === pc.name)
      ? { ...pc, name: `${index + 1} · ${pc.name}` } : pc) : pcs;
  const selectedPc = choices.find((pc) => pc.node === node);
  const switcher = many && selectedPc ? <Switcher w={w} now={selectedPc} others={choices.filter((pc) => pc.node !== node)} onPress={() => { setTree(false); setSheet({ k: 'computers' }); }} /> : undefined;
  const offline = online === false ? <Offline w={w} name={name} note={wakeText ?? (last?.seen ? w.seen(when(last.seen)) : w.silentText)} waking={waking > 0} canWake={canWake} onWake={wake} /> : null;
  const trouble = noneOn ? <NoneOn w={w} /> : offline && many ? <View style={{ marginHorizontal: 4 }}>{offline}</View> : offline;
  const banner = many && !top ? <>{switcher}{trouble}</> : trouble;
  const caller = whole ? otherWaits.find((x) => !hidden.has(waitKey(x))) : undefined;
  const strip = caller && <AskStrip w={w} wait={caller} onOpen={() => setSheet({ k: 'otherAsk', wait: caller })} onHide={() => setHidden((all) => new Set([...all, ...otherWaits.map(waitKey)]))} />;
  const flat = online === false ? <Offline flat w={w} name={name} note={wakeText ?? (canWake ? w.wakeToWrite : w.silentText)} waking={waking > 0} canWake={canWake} onWake={wake} /> : null;

  const askOf = (r: RemotePermissionRequest): Ask => {
    const block = approvalBlock(r, seconds);
    const reason = block && (block === 'truncated' ? t.approvalTruncated : block === 'stale' ? t.approvalStale : t.approvalDetailsMissing);
    return { computer: many ? name : undefined, id: r.id, title: r.agent ? w.wants(agentName(r.agent, w)) : undefined, view: describePermission(r), block, reason };
  };
  const placeOf = (x: PhoneSession) => [x.project?.name ?? folderName(x.path), x.branch && w.conv.branch(x.branch)].filter(Boolean).join(', ');
  const card: Ask | null = pending ? {
    computer: many ? name : undefined, id: pending.id, who: bot?.name, title: pending.title, view: { full: pending.text }, questions: pending.questions, block: pending.cut ? 'truncated' : null, reason: pending.cut ? w.askCut : null, always: pending.always,
    where: current ? placeOf(current) : undefined,
  } : request && { ...askOf(request), where: current ? placeOf(current) : undefined };

  const onWait = (wait: Wait) => {
    if (isOther(wait)) { openOther(wait); return; }
    const run = runs.find((r) => wait.id === `swarm:${r.id}`);
    if (run) { openSwarm(run); return; }
    if (wait.slug) openSession(wait.slug, agentOf(wait.slug));
    else setSheet({ k: 'ask', id: wait.id });
  };
  const onWaitAnswer = (wait: Wait, allow: boolean) => {
    if (isOther(wait)) { answerOther(wait, allow); return; }
    if (wait.window && wait.slug && wait.request) { void decide(wait.slug, wait.request, allow); return; }
    const r = approvals.requests.find((x) => x.id === wait.request);
    if (r) void approvals.answer(r, allow);
  };
  const frontStatesByProject = useMemo(() => {
    const out: Record<string, FrontStoreState> = {};
    for (const [k, v] of Object.entries(frontByProject)) out[k] = v.state;
    return out;
  }, [frontByProject]);
  const openSwarm = (run: FlowRun) => open({ k: 'swarm', run: run.id, name: run.name });
  const swarmCan = { lead: on && !busy && !!myRights?.sessions, decide: on && !busy && !!myRights?.approvals };
  const mayNotDecide = myRights && !myRights.approvals ? w.noRight : undefined;
  const leadSwarm = async (what: SwarmAct): Promise<boolean> => {
    setBusy(true);
    const ok = await attempt(() => act({ kind: 'swarmAct', run: openRun, act: what }));
    setBusy(false);
    askSwarm();
    return ok;
  };
  /** Shared confirmation + removal flow for both menus and swipe gestures, always targeting this computer. */
  const removeSpec = (id: string): { ask: string; text: string; label: string; yes: string; d: string; run: () => Promise<unknown>; after: () => void } | null => {
    const what = kindOf(id);
    if (voiceOf(id)) {
      return {
        ask: w.deleteTalkAsk, text: many ? w.voice.deleteOn(name) : w.voice.deleteText, label: w.deleteTalk, yes: w.deleteTalk, d: ICON.trash,
        run: () => act({ kind: 'deleteTalk', id }),
        after: () => { setVoice((all) => (Array.isArray(all) ? all.filter((x) => x.id !== id) : all)); askTalks(); },
      };
    }
    if (what === 'talk') {
      const mine = talks?.find((x) => x.id === id) ?? null;
      if (mine && !mine.canDelete) return null;
      return {
        ask: w.deleteTalkAsk, text: many ? w.deleteTalkOn(name) : w.deleteTalkText, label: w.deleteTalk, yes: w.deleteTalk, d: ICON.trash,
        run: () => act({ kind: 'deleteTalk', id }),
        after: () => { setTalks((all) => all?.filter((x) => x.id !== id) ?? null); askTalks(); },
      };
    }
    if (what === 'session') {
      return {
        ask: w.closeAsk, text: many ? w.closeTextOn(name) : w.closeText, label: w.closeSession, yes: w.closeYes, d: ICON.close,
        run: () => act({ kind: 'closeSession', slug: id }), after: askSessions,
      };
    }
    return null;
  };
  const askRemove = (id: string, reset?: () => void) => {
    const spec = removeSpec(id);
    if (!spec) { reset?.(); return; }
    confirm(spec.ask, spec.text, spec.yes, () => {
      reset?.();
      void attempt(spec.run).then((ok) => { if (ok) { if (slugRef.current === id) leaveSession(); spec.after(); } });
    }, true, reset);
  };
  const shared: TreeProps = {
    w, locale, now, news: marks, places: treePlaces, computer: name, online: on, message: sessions === null ? homeError ?? silent ?? w.loading : treePlaces.length ? null : homeError,
    swarms: { runs, usage: usage ?? NONE, sessions: openSlugs, onOpen: openSwarm },
    waits: allWaits, switcher, onWait: (wait) => { setTree(false); onWait(wait); },
    onComputer: () => open({ k: 'computer' }), onOpen: (id) => openSession(id, agentOf(id)), onCloseSession: (id, reset) => { setTree(false); askRemove(id, reset); }, onNew: (project) => { setTree(false); setSheet({ k: 'new', place: project }); }, onProject: (place) => { setTree(false); setSheet({ k: 'project', place }); },
    frontByProject: frontStatesByProject,
    onOpenFront: (place) => { setTree(false); open({ k: 'front', path: place.path, name: place.name }); },
  };
  useEffect(() => {
    if (!on || !transport || placed.length === 0) return;
    let alive = true;
    for (const place of placed) {
      if (!place.path || frontFetchedRef.current.has(place.path)) continue;
      frontFetchedRef.current.add(place.path);
      void fetchFrontSnapshot(transport, place.path).then((entry) => {
        if (!alive || !entry) return;
        setFrontByProject((cur) => ({ ...cur, [place.path]: entry }));
      });
    }
    return () => { alive = false; };
  }, [on, transport, placed]);

  // Poll incremental Front events (`afterSeq`) ONLY while the Front screen is open.
  const openFrontPath = top?.k === 'front' ? top.path : null;
  useEffect(() => {
    if (!on || !transport || !openFrontPath) return;
    let alive = true;
    const tick = async () => {
      const cur = frontByProjectRef.current[openFrontPath];
      if (!cur) return;
      try {
        const next = await pollFrontUpdates(transport, openFrontPath, cur);
        if (alive && next !== cur) {
          setFrontByProject((all) => ({ ...all, [openFrontPath]: next }));
        }
      } catch {
        // Ignore transient poll errors; owner-initiated commands surface errors directly.
      }
    };
    const timer = setInterval(() => { void tick(); }, 2500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [on, transport, openFrontPath]);
  const newTalk = () => { setTalkPermission(null); setTalkAccount(null); openSession(NEW_TALK); };
  const go = (place: MorePlace) => {
    if (place === 'files') setTrail([]);
    if (place === 'search') setQuery('');
    if (place === 'voice') openCall.current();
    else if (place === 'theme') setSheet({ k: 'theme' });
    // Without a connection there is no screen to control, but there is a way to wake the computer.
    else open({ k: place === 'remote' && !on ? 'computer' : place });
  };

  const plain = kind === 'session';
  /** Many answer here, or Dot: no files to add and no model to choose. */
  const group = kind === 'team' || kind === 'dot';
  const agent = current?.agent ?? chat?.agent ?? talk?.agent ?? bot?.agent ?? (plain ? 'shell' : '');
  /** The AI that answers here; empty before the first message, when the computer decides. */
  const answers = slug === NEW_TALK ? talkWith?.agent ?? '' : (chat?.window && chat.agent) || agent;
  const strength = slug === NEW_TALK ? talkWith?.effort ?? '' : setting('effort');
  const effort = w.effort[strength] ?? strength;
  const options = () => (
    <OptionsSheet
      w={w} onClose={() => setSheet(null)} onAttach={group ? undefined : (what) => { void attach(what); }} onCall={() => openCall.current()} context={chat?.context}
      model={group ? undefined : { agent: answers, name: slug === NEW_TALK ? talkWith?.name ?? w.defaultAgent : modelName(setting('model')), effort, onPress: () => setSheet({ k: 'model' }) }}
      permission={group || !permission || (plain && isShell(agent)) ? undefined : { value: permission, onPress: () => setSheet({ k: 'permission' }) }}
      schedule={bot ? (bot.paused ? w.paused : bot.schedule ?? undefined) : undefined} computer={name} where={current ? placeOf(current) : kind === 'talk' ? talk?.project || w.noProjectSmall : ''}
    />
  );

  const sessionView = (at1: Extract<Screen, { k: 'session' }>) => {
    const first = slug === NEW_TALK;
    const botCount = bots?.bots.length ?? 0;
    const onlyRead = held === 'screen';
    const title = kind === 'team' ? w.team : kind === 'dot' ? bots?.dot?.name ?? 'Dot' : bot?.name ?? talk?.title
      ?? (held ? menuTitle(at1.slug) : first ? w.newTalk : current ? sessionTitle(current, w) : chat?.title || (plain ? slug ?? '' : w.newTalk));
    const project = kind === 'talk' ? talk?.project ?? '' : current ? current.project?.name ?? folderName(current.path) : '';
    const where = [project, current?.branch].filter(Boolean).join(' · ');
    const note = kind === 'team' ? w.teamNote(botCount) : kind === 'dot' ? w.dotNote : bot ? (bot.paused ? w.paused : bot.schedule ?? '') : where || (kind === 'talk' ? w.noProjectSmall : name);
    const asks = !!card || state === 'waiting';
    const badge: [string, Tone] | undefined = !plain || !on ? undefined : asks ? [w.badges.waiting, 'waiting'] : state === 'working' ? [w.badges.working, 'busy'] : [w.badges.ready, 'done'];
    const both = {
      w, onBack: leaveSession, onMenu: first || kind === 'team' ? undefined : () => setSheet({ k: 'menu', slug: at1.slug }), onTabs: () => setTree(true),
      ask: on ? card : null, answering: approvals.answering || deciding, onAnswer: answer,
    };
    if (at1.terminal) {
      const terminalOffline = flat ? (
        <View style={{ gap: 8 }}>
          <OfflineSafetyNotice text={w.offlineQueue.safetyTerminal} />
          {flat}
        </View>
      ) : null;
      return (
        <TerminalScreen
          {...both} key={at1.slug} title={title} note={many ? `${name} · ${note}` : note} strip={strip} state={badge} agent={agent} manager={!!current?.manager} text={lines[at1.slug] ?? ''} error={lineError} loading={lines[at1.slug] === undefined} offline={terminalOffline}
          onChat={isShell(agent) ? undefined : () => setStack((s) => [...s.slice(0, -1), { ...at1, terminal: false }])}
          onKey={(key) => { void attempt(() => act({ kind: 'key', slug: at1.slug, key })).then(askLines); }}
          onRun={async (text) => { const ok = await attempt(() => transport.sendText(at1.slug, text)); askLines(); return ok; }}
        />
      );
    }
    const known = agent === 'claude' || agent === 'codex';
    const wrong = chatErrors[at1.slug];
    const message = wrong || (!chat ? silent ?? w.loading : held ? w.voice.empty : kind === 'team' ? w.teamEmpty : chat.found || known ? w.chatEmpty : w.chatNone);
    const hello = !wrong && (first || (chat && (kind === 'bot' || kind === 'dot'))) ? { title: w.startWith(overview?.owner ?? ''), text: kind === 'bot' ? w.botEmpty : kind === 'dot' ? w.dotEmpty : [name, w.noProjectSmall].join(', ') } : undefined;
    const hint = pending?.questions.length === 1 ? w.conv.ownAnswer : kind === 'bot' ? w.botHint : kind === 'dot' ? w.dotHint : kind === 'team' ? w.teamHint(bots?.bots[0]?.name ?? w.tabBots)
      : answers && !isShell(answers) ? w.conv.writeTo(agentName(answers, w)) : w.writeMessage;
    const made = (mockups ?? NONE).filter((m: PhoneMockup) => m.slug === at1.slug && !m.verdict).slice(0, 3);
    const mine = (written[at1.slug] ?? NONE).map((m) => m.text);
    // Only what kind of AI it was: a name that the user gave to a bot stays here.
    const report = (id: string, text: string, model: string) => setSheet({ k: 'report', id, answer: { text, agent: kind === 'dot' ? 'Dot' : kind === 'team' ? w.tabBots : agentName(answers, w), model }, send: reporter() });
    const run = bot && botRun?.bot === bot.id ? botRun.run : null;
    const offlineItemsList = offlineQueue.listForChat(node, at1.slug);
    const canWriteOffline = online === false && !first && !onlyRead;
    const offlineBanner = canWriteOffline ? (
      <View style={{ gap: 6 }}>
        {card ? <OfflineSafetyNotice text={w.offlineQueue.safetyApproval} /> : null}
        <OfflineConnStrip
          w={w} name={name} note={wakeText ?? (last?.seen ? w.seen(when(last.seen)) : w.silentText)}
          canWake={canWake} waking={waking > 0} onWake={wake} showPlatformNote
        />
      </View>
    ) : undefined;
    const offlineItemsNode = offlineItemsList.length ? (
      <OfflineQueueList
        w={w} now={now} items={offlineItemsList}
        onSendNow={(id) => { void offlineQueue.confirmSendNow(id); }}
        onEdit={(item: OfflineMessage) => { setEditingQueueId(item.clientMessageId); setDraft(at1.slug, () => item.text); }}
        onRemove={(id) => {
          void offlineQueue.remove(id).then((ok) => {
            if (!ok) notify(w.offlineQueue.alreadySending);
            else if (editingQueueId === id) { setEditingQueueId(null); setDraft(at1.slug, () => ''); }
          });
        }}
      />
    ) : undefined;
    return (
      <ChatScreen
        run={bot && run ? {
          at: run.started,
          card: <RunCard key={run.id} w={w} locale={locale} now={now} run={run} busy={busy || run.status === 'running'}
            onRun={() => { void runBot(bot); }} onDiscuss={(what) => { void attempt(() => say(at1.slug, what, [], true)).then(askChat); }} onCopy={copy} />,
        } : undefined}
        // Answers are remembered with their colours: another look draws them anew.
        {...both} computer={many ? name : undefined} strip={strip} key={`${at1.slug}:${look}`} locale={locale} now={now} terminalHint={on && state === 'waiting' && !card && plain && !chat?.window} onTerminal={() => setStack((s) => [...s.slice(0, -1), { ...at1, terminal: true }])}
        load={loads(at1.slug, !!chat?.can?.includes('picture') && myRights?.files !== false, plain)}
        onAnother={onlyRead ? undefined : (name) => setDraft(at1.slug, (old) => [old.trimEnd(), w.conv.askAnother(name)].filter(Boolean).join('\n'))}
        onStarter={(text) => setDraft(at1.slug, () => text)} onCopy={copy} onQuote={onlyRead ? undefined : (text) => setQuote(at1.slug, quoteOf(text))}
        // The computer cannot stop Dot, and a live session is led on its own screen.
        onStop={kind === 'dot' || onlyRead ? undefined : () => { void attempt(() => act({ kind: 'interrupt', slug: at1.slug }), w.stopped).then(askChat); }}
        onRetry={() => goOn(at1.slug)} onModel={group || onlyRead ? undefined : () => setSheet({ k: 'model' })}
        made={made.length ? <View style={{ gap: 8 }}>{made.map((m) => <MockupRow key={m.id} w={w} mockup={m} read={readMockup} onOpen={() => open({ k: 'mockup', id: m.id })} />)}</View> : undefined}
        reported={(started) => reported.has(`${at1.slug}:${started}`)} onReport={(turn, model) => report(`${at1.slug}:${turn.started}`, answerOf(turn), model)}
        chat={{
          agent: kind === 'bot' ? '' : kind === 'dot' ? 'dot' : kind === 'team' ? '' : answers, bot: bot ?? undefined,
          title, turns: chat?.turns ?? NONE, busy: on && state === 'working', cut: chat?.cut ?? false, from: where || undefined, model: modelName(setting('model')), effort, message, hello, error: chat?.error,
          limit: on && !onlyRead ? limitOf(chat, answers, usage, now) : null, traces: traces[at1.slug] ?? NONE,
          // An older Desk only tells what waits, not when each of it is sent.
          waiting: [...(chat?.queue ? NONE : chat?.queued ?? NONE), ...mine],
        }}
        offlineItems={offlineItemsNode}
        offlineBanner={offlineBanner}
        composer={first && flat ? (
          <View style={{ gap: 8 }}>
            <OfflineSafetyNotice text={w.offlineQueue.safetyNewTalk} />
            {flat}
          </View>
        ) : (onlyRead ? <OnlyRead text={w.voice.onlyRead} /> :
          <Composer
            w={w} hint={canWriteOffline ? w.offlineQueue.writeOffline : hint} draft={draft} onDraft={(text) => setDraft(at1.slug, () => text)} files={files.map((f) => ({ name: f.name, busy: !f.path && !f.localUri, image: f.image }))}
            onRemoveFile={(i) => setFiles(at1.slug, (old) => old.filter((_, j) => j !== i))} quote={quote || undefined} onDropQuote={() => setQuote(at1.slug, '')} onAdd={() => setSheet({ k: 'options' })}
            when={canWait ? { label: w.queue[moment], onPress: () => setSheet({ k: 'when' }) } : undefined}
            offline={canWriteOffline}
            editing={editingQueueId ? { onCancel: () => { setEditingQueueId(null); setDraft(at1.slug, () => ''); } } : undefined}
            dictating={dictation.recording} interim={dictation.interim} dictationSource={dictation.source} onDictate={() => { void dictation.toggle(); }} sending={sending || files.some((f) => !f.path && !f.localUri)} onSend={submit}
          />
        )}
        queue={!flat && queue.length ? (
          <View style={{ gap: 8 }}>
            {queue.map((q) => (
              <QueueRow
                key={q.id} w={w} item={q} busy={busy || !queueStill} onOpen={() => setSheet({ k: 'queue', id: q.id })} onRemove={() => { void requeue(q, 'remove'); }}
                reported={reported.has(`${at1.slug}:${q.id}`)} onReport={() => report(`${at1.slug}:${q.id}`, q.answer ?? '', '')} onCopy={copy}
              />
            ))}
          </View>
        ) : undefined}
      />
    );
  };

  const screen = () => {
    switch (top?.k) {
      case 'session': return sessionView(top);
      case 'front': {
        const entry = frontByProject[top.path];
        if (!entry) return null;
        const dir = entry.dir || undefined;
        return (
          <FrontMobileFlow
            projectName={top.name}
            state={entry.state}
            loader={{
              loadShot: (opts) =>
                fetchFrontShotChunked(transport, {
                  path: top.path,
                  dir,
                  problemId: opts.problemId,
                  name: opts.problemId ? undefined : opts.name,
                }),
            }}
            actions={{
              onFixAll: (ids) => runFrontFix(transport, top.path, ids, dir),
              onFixOne: (id) => runFrontFix(transport, top.path, [id], dir),
              onKeep: async (id) => {
                setFrontByProject((cur) =>
                  cur[top.path] ? { ...cur, [top.path]: { ...cur[top.path], state: setProblemKept(cur[top.path].state, id, true) } } : cur,
                );
                try {
                  const updated = await runFrontKeep(transport, top.path, id, true, dir);
                  if (updated) setFrontByProject((cur) => ({ ...cur, [top.path]: updated }));
                } catch (err) {
                  setFrontByProject((cur) =>
                    cur[top.path] ? { ...cur, [top.path]: { ...cur[top.path], state: setProblemKept(cur[top.path].state, id, false) } } : cur,
                  );
                  throw err;
                }
              },
              onUndoKeep: async (id) => {
                setFrontByProject((cur) =>
                  cur[top.path] ? { ...cur, [top.path]: { ...cur[top.path], state: setProblemKept(cur[top.path].state, id, false) } } : cur,
                );
                try {
                  const updated = await runFrontKeep(transport, top.path, id, false, dir);
                  if (updated) setFrontByProject((cur) => ({ ...cur, [top.path]: updated }));
                } catch (err) {
                  setFrontByProject((cur) =>
                    cur[top.path] ? { ...cur, [top.path]: { ...cur[top.path], state: setProblemKept(cur[top.path].state, id, true) } } : cur,
                  );
                  throw err;
                }
              },
            }}
            locale={locale}
            onBack={back}
          />
        );
      }
      case 'background': return node && (
        <BackgroundScreen key={node} w={w} locale={locale} node={node} computer={selectedPc?.name ?? name} transport={transport} active={active}
          banner={switcher} message={silent ?? (myRights?.sessions === false ? w.noRight : inbox?.locked ? w.deskLocked : null)}
          explain={explain} onBack={back} />
      );
      case 'swarms': return (
        <SwarmsScreen w={w} locale={locale} now={now} data={swarms} usage={usage ?? NONE} old={noSwarms} message={swarmError ?? silent} banner={banner} onOpen={openSwarm} onPlan={(plan) => open({ k: 'swarmPlan', plan })} onBack={back} />
      );
      case 'swarm': return swarm?.id === top.run ? (
        <SwarmScreen
          key={`${top.run}:${look}`} w={w} locale={locale} now={now} run={swarm} usage={usage ?? NONE} can={swarmCan} ready={swarms?.ready ?? NOT_READY} offline={flat ?? undefined} noRight={mayNotDecide} sessions={openSlugs} onAct={leadSwarm} onOpen={(id) => openSession(id, agentOf(id))} onBack={back}
          onEnd={() => confirm(swarmTr(locale)('Zakończ rój'), swarmTr(locale)('Rój się skończy i nie da się go już wznowić'), swarmTr(locale)('Zakończ rój'), () => { void leadSwarm({ do: 'stop' }); })}
        />
      ) : <SwarmMissing w={w} name={top.name} message={swarmError ?? silent ?? w.loading} onBack={back} />;
      case 'swarmPlan': return swarmPlan?.def && swarmPlan.id === top.plan.id && swarmPlan.project === top.plan.project ? (
        <SwarmPlanScreen
          key={`${swarmPlan.hash}:${look}`} w={w} locale={locale} plan={swarmPlan} usage={usage ?? NONE} can={swarmCan.decide} options={!!swarms?.ready.options} busy={busy} offline={flat ?? undefined} noRight={mayNotDecide} onBack={back}
          onStart={(maxSessions, endAt) => {
            setBusy(true);
            void attempt(async () => {
              const { run } = await act<{ run: string }>({ kind: 'startSwarm', project: swarmPlan.project, id: swarmPlan.id, hash: swarmPlan.hash, maxSessions, endAt });
              setStack((all) => [...all.slice(0, -1), { k: 'swarm', run, name: top.plan.name }]);
            }).finally(() => setBusy(false));
          }}
        />
      ) : <SwarmMissing w={w} name={top.plan.name} message={swarmError ?? silent ?? w.loading} onBack={back} />;
      case 'changes': return <ChangesScreen w={w} files={top.files} title={top.title} onBack={back} />;
      case 'review': return <ReviewScreen w={w} rows={rows} onOpen={(id) => reviewOf(id, rows.find((r) => r.session.slug === id)?.title ?? id)} onBack={back} />;
      case 'mockup': return mockup && (
        <MockupScreen
          key={mockup.id} w={w} locale={locale} now={now} mockup={mockup} read={readMockup} busy={busy} offline={flat ?? undefined} explain={explain} onBack={back}
          onChat={mockup.slug ? () => openSession(mockup.slug!, agentOf(mockup.slug!)) : undefined}
          onDecide={async (version, verdict, note) => {
            setBusy(true);
            const ok = await attempt(() => act({ kind: 'decideMockup', id: mockup.id, version, verdict, ...(note && { note }) }));
            if (ok) setMockups((all) => all?.map((m) => (m.id === mockup.id ? { ...m, verdict, note: note ?? '' } : m)) ?? null);
            setBusy(false);
            askMockups();
            return ok;
          }}
        />
      );
      case 'bots': return (
        <BotsScreen
          w={w} locale={locale} now={now} data={bots} news={marks} banner={banner} online={on} message={botError ?? silent} busy={busy} onOpen={openBot} onTeam={() => openSession('team:')} onDot={() => { if (bots?.dot) openSession(`dot:${bots.dot.id}`); }}
          onNew={() => setSheet({ k: 'botForm', form: NEW_BOT })} onRun={(b) => { void runBot(b); }} onMenu={(b) => setSheet({ k: 'menu', slug: `bot:${b.id}` })} onBack={back}
        />
      );
      case 'usage': return <UsageScreen w={w} locale={locale} now={now} accounts={usage} banner={banner} message={usageError ?? silent} onBack={back} />;
      case 'files': return <FilesScreen w={w} act={act} explain={explain} trail={trail} onTrail={setTrail} onClose={back} onCopy={(text) => { void attempt(() => Clipboard.setStringAsync(text), w.copied); }} />;
      case 'notifications': if (!noInbox) return (
        <InboxScreen
          w={w} i={i} locale={locale} now={now} inbox={inbox ?? NO_INBOX} from={many && node ? { node, name, os: computer?.os ?? last?.os } : undefined} message={inbox ? (inbox.locked ? w.deskLocked : null) : inboxError ?? (online === false ? w.noConnection : w.loading)} banner={banner}
          bots={bots?.bots ?? NONE} rights={myRights?.approvals ?? false} online={on} busy={settling} onAnswer={(n, how) => { void settleNotice(n, how); }} onOpen={openNotice}
          onRead={() => { void attempt(() => tellInbox({ act: 'readFinished' })); }} onSettings={() => open({ k: 'settings' })} onBack={back}
        />
      );
      return <NotificationsScreen w={w} computer={many ? name : undefined} items={notices} onOpen={(id) => setReadIds((r) => new Set([...r, id]))} onBack={() => { setReadIds(new Set(notices.map((n) => n.id))); back(); }} />;
      case 'pair': return <HelloScreen w={w} onCode={askFor} onBack={back} />;
      case 'access': return (
        <RemoteAccessScreen
          w={w} computer={name} rights={myRights} busy={busy || !on} banner={banner} onBack={back} onPair={() => open({ k: 'pair' })}
          onChange={(next) => { setBusy(true); void attempt(() => transport.keepRights(next)).then(askComputer).finally(() => setBusy(false)); }}
          onDisconnect={() => { if (!node) return; if (many) setSheet({ k: 'pcLeave', node }); else confirm(w.disconnectAsk, w.disconnectText, w.disconnect, () => leavePc(node)); }}
        />
      );
      case 'settings': return (
        <SettingsScreen
          w={w} locale={locale} onLocale={setLocale} look={look} onTheme={() => setSheet({ k: 'theme' })} notices={approvals.enabled && !noticesStopped} onNotices={() => { if (noticesStopped) resumeNotices(); else void approvals.setNotices(!approvals.enabled); }}
          noticesNote={Platform.OS !== 'android' || !approvals.known ? undefined : approvals.blocked ? w.noticesBlockedNote : noticesStopped ? w.noticesStopped : approvals.enabled ? undefined : w.noticesAreOff}
          onAllowNotices={Platform.OS === 'android' && approvals.blocked ? approvals.allowInPhone : undefined}
          callReadiness={
            <CallReadinessCard
              locale={locale}
              noticesEnabled={approvals.enabled}
              noticesStopped={noticesStopped}
              keepAliveRunning={transport.keepAliveRunning?.()}
              onEnableNotices={() => { if (noticesStopped) resumeNotices(); else void approvals.setNotices(true); }}
            />
          }
          phoneEars={phoneEars}
          onPhoneEars={() => { const next = !phoneEars; setPhoneEars(next); void savePhoneEars(next).then((saved) => { if (!saved) { setPhoneEars(!next); notify(w.callEarsFailed); } }); }}
          ntfy={applePush ? null : ntfy} computer={name} androidPackage={transport.packageName?.()}
          onRemote={() => open({ k: 'access' })} onPolicy={openPolicy} onBack={back}
          noticeOptions={inbox && !inbox.locked ? <NoticeSwitches i={i} off={inbox.off} disabled={!on || !approvals.enabled} onChange={(what, tell) => { void attempt(() => tellInbox({ act: 'phone', what, on: tell })); }} /> : undefined}
        />
      );
      case 'search': {
        const wanted = query.trim().toLocaleLowerCase();
        return (
          <SearchScreen
            w={w} locale={locale} now={now} query={query} onQuery={setQuery} sessions={sessionRows(sessions ?? NONE, approvals.requests, fresh, w, query)} talks={talkRows(talks ?? NONE, w, query)}
            places={placed.filter((p) => `${p.name} ${p.path}`.toLocaleLowerCase().includes(wanted))} onOpen={(id) => openSession(id, agentOf(id))} onProject={(place) => setSheet({ k: 'project', place })} onTalk={openSession} onBack={back}
            actions={[
              ...(on ? [
                { d: ICON.plus, name: w.newSession, run: () => setSheet({ k: 'new' }) }, { d: ICON.chat, name: w.newTalk, run: newTalk }, { d: ICON.wave, name: w.speak, run: () => openCall.current() }, { d: ICON.monitor, name: w.control, run: () => go('remote') },
              ] : []),
              { d: ICON.sliders, name: w.settings, run: () => open({ k: 'settings' }) },
            ]}
          />
        );
      }
      case 'computer': return on && computer ? (
        <ComputerScreen w={w} computer={computer} name={name} frame={frame} screenNote={screenNote} onControl={() => open({ k: 'remote' })} onAct={onAct} onAwake={keepAwake} onAccess={() => open({ k: 'access' })} onBack={back} />
      ) : (
        <AsleepScreen
          w={w} locale={locale} now={now} name={name} slept={last?.slept ?? false} seen={last?.seen ?? null} waking={waking > 0 || online === null} failed={wakeFailed}
          canWake={canWake} onWake={wake} onSessions={sessions?.length ? () => toTab('sessions') : undefined} onAccess={() => open({ k: 'access' })} onBack={back}
        />
      );
      case 'remote': return (
        <RemoteScreen
          w={w} computer={name} frame={frame} pointer={pointer} error={screenNote ?? (screenError && (online === false ? w.noConnection : w.failed(screenError)))} onMove={screenNote ? () => {} : move} onSend={screenNote ? () => {} : send} onSharp={setSharp} onClipboard={() => setSheet({ k: 'clipboard' })} onClose={back}
          dictating={dictation.recording} dictationSource={dictation.source} onDictate={() => { void dictation.toggle(); }} dictated={dictated}
        />
      );
      case 'call': return (
        <CallScreen
          w={w} call={live} computer={name} owner={overview?.owner ?? ''} silent={!!night}
          note={wakeText ?? (last?.seen ? w.seen(when(last.seen)) : null)} canWake={canWake} waking={waking > 0} onWake={wake}
          speaker={speaker} onSpeaker={() => setSpeaker((v) => {
            const next = !v;
            if (!live.state.ring) {
              ownSpeakerRef.current = next;
              void saveOwnCallSpeaker(next);
            }
            return next;
          })} onCopy={copy} onClose={back}
          onSettings={() => { Linking.openSettings().catch(() => {}); }}
        />
      );
    }
    switch (tab) {
      case 'sessions': return <SessionsScreen {...shared} banner={banner} onSearch={() => go('search')} />;
      case 'talks': return (
        <TalksScreen
          w={w} locale={locale} now={now} banner={banner} view={talkView} onView={setTalkView} days={seesVoice ? voiceDays(spoken, now, w, talkQuery) : NONE}
          talks={talkQuery.trim() ? talkRows(talks ?? NONE, w, talkQuery) : talked} count={(seesVoice ? spoken : talked).length} query={talkQuery} onQuery={setTalkQuery} online={on}
          message={seesVoice && voice === 'old' ? w.oldDesk : (seesVoice ? voice : talks) === null ? talkError ?? silent ?? w.loading : talkError}
          onOpen={(id) => openSession(id)} onMore={(id) => setSheet({ k: 'menu', slug: id })} onDelete={askRemove} onNew={newTalk}
        />
      );
      case 'mockups': return <MockupsScreen w={w} locale={locale} now={now} mockups={mockups} message={mockupError ?? silent} banner={banner} read={readMockup} onOpen={(id) => open({ k: 'mockup', id })} />;
      case 'more': return (
        <MoreScreen
          banner={switcher} w={w} computer={name} state={on && computer ? computerState(computer, w) : online === false ? w.silentState : w.loading} bots={bots?.bots.length ?? 0} swarms={{ name: swarmTr(locale)('Roje'), count: runs.length + (swarms?.plans.length ?? 0) }} unread={unread} look={look} awake={on && computer ? computer.awake : null} onAwake={keepAwake} onOpen={go}
        />
      );
      default: return (
        <HomeScreen
          stopped={noticesStopped && !approvals.blocked ? <StoppedCard w={w} onResume={resumeNotices} onLeave={leaveNoticesOff} /> : undefined}
          bell={noInbox ? undefined : <Bell i={i} inbox={inbox ?? NO_INBOX} onPress={() => go('notifications')} />}
          listed={on && !allWaits.length ? asking : 0} onList={() => go('notifications')}
          w={w} locale={locale} now={now} evening={atEvening} silent={!!night} greeting={night ? w.evening.until(night.hour) : greeting(new Date(now), overview?.owner ?? '', w)} online={on} loading={sessions === null} message={homeError ?? silent} banner={banner}
          note={online === false ? (last?.seen ? w.lastKnown(when(last.seen)) : '') : !sessions ? '' : night ? w.evening.silent(working) : w.nowRuns(working + pcs.reduce((n, pc) => n + (pc.node === node ? 0 : pc.working), 0), asking + otherWaits.length)}
          waits={allWaits} busy={approvals.answering || deciding} onAllow={(x) => onWaitAnswer(x, true)} onReject={(x) => onWaitAnswer(x, false)} onWait={onWait} places={placed} talks={talked} usage={usage ?? NONE} usageLost={usageError} toReview={toReview}
          onNew={() => setSheet({ k: 'new' })} onTalks={() => toTab('talks')} onTalk={(id) => openSession(id)} onVoice={() => openCall.current()} onOpen={(id) => openSession(id, agentOf(id))} onSessions={() => toTab('sessions')} onAccounts={() => open({ k: 'usage' })} onMockups={() => toTab('mockups')} onSearch={() => go('search')}
        />
      );
    }
  };

  const view = () => {
    if (link) {
      return (
        <AccessScreen
          w={w} title={w.connectTo(link.name ?? w.theComputer)} text={node ? [w.connectText, w.fleet.stays(name), many ? '' : w.fleet.eachApart].filter(Boolean).join(' ') : w.connectText} button={busy ? w.connecting : w.connect} rights={rights} busy={busy} onChange={setRights} onBack={cancelAsk}
          onConfirm={() => { setBusy(true); void onPair(link.url, rights).finally(() => setBusy(false)); }}
        />
      );
    }
    if (!node) return <HelloScreen w={w} onCode={askFor} onDemo={onDemo} onPolicy={openPolicy} />;
    return (
      <>
        <View style={{ flex: 1 }}>{screen()}</View>
        {whole ? null : <Tabs w={w} tab={top?.k === 'search' ? null : tab} waiting={allWaits.length} toReview={toReview} onOpen={toTab} />}
      </>
    );
  };

  /** What can be done with a conversation, from its own screen or from a list. */
  const menu = (id: string): Item[] => {
    const what = kindOf(id);
    const its = chats[id];
    const helper = what === 'bot' ? bots?.bots.find((b) => `bot:${b.id}` === id) ?? null : null;
    const turns = its?.turns ?? NONE;
    const title = menuTitle(id);
    const gone = (ask: string, text: string, label: string, run: () => Promise<unknown>, after: () => void, d = ICON.trash, yes = label): Item => ({
      d, name: label, run: () => confirm(ask, text, yes, () => { void attempt(run).then((ok) => { if (ok) { if (slugRef.current === id) leaveSession(); after(); } }); }),
    });
    const mute = muteActs(inbox?.muted ?? NONE, id);
    const hush: Item[] = !inbox || inbox.locked ? [] : [{
      d: mute.on ? ICON.bellOff : ICON.bell, name: mute.on ? i.mute : i.unmute, note: what === 'bot' ? i.onlyBot : i.onlySession,
      run: () => { setSheet(null); void attempt(async () => { for (const one of mute.acts) await tellInbox(one); }); },
    }];
    const changed: Item = { d: ICON.git, name: w.fileChanges, note: w.fileChangesNote, run: () => (its ? open({ k: 'changes', files: allFiles(turns), title }) : reviewOf(id, title)) };
    const account: Item[] = hasAccount(id) ? [{ d: ICON.user, name: w.accountOne, note: w.accountHint, run: () => setSheet({ k: 'account', slug: id }) }] : [];
    if (what === 'dot') {
      return [
        { d: ICON.refresh, name: w.refresh, run: () => { setSheet(null); askChat(); } },
        { d: ICON.user, name: w.dotAccount, note: w.dotOn },
      ];
    }
    if (what === 'bot') {
      if (!helper) return [];
      return [
        { d: ICON.play, name: w.runNow, run: () => { setSheet(null); void runBot(helper); } },
        { d: ICON.clock, name: w.routines, note: helper.schedule, run: () => setSheet({ k: 'routines', slug: id }) },
        { d: ICON.layers, name: w.memory, note: w.memoryHint, run: () => setSheet({ k: 'memory', slug: id }) },
        { d: ICON.pencil, name: w.editBot, run: () => editBot(helper) },
        ...account,
        ...(turns.some((x) => x.files.length) ? [changed] : []),
        {
          d: helper.paused ? ICON.play : ICON.pause, name: helper.paused ? w.resumeBot : w.pauseBot,
          run: () => { setSheet(null); void attempt(() => act({ kind: 'pauseBot', id: helper.id, paused: !helper.paused }), helper.paused ? w.botResumed : w.botPaused).then(askBots); },
        },
        ...hush,
        gone(w.deleteBotAsk(helper.name), w.deleteBotText, w.deleteBot, () => act({ kind: 'deleteBot', id: helper.id }), () => {
          setBots((b) => b && { ...b, bots: b.bots.filter((x) => x.id !== helper.id) });
          askBots();
        }),
      ];
    }
    const byVoice = voiceOf(id);
    if (byVoice) {
      // Its name is what was said first, and it belongs to its own list, so there is nothing to rename or to move.
      const spec = removeSpec(id);
      return [
        ...(byVoice === 'talk' ? account : []),
        ...(turns.some((x) => x.files.length) ? [changed] : []),
        ...hush,
        ...(spec ? [{ d: spec.d, name: spec.label, run: () => askRemove(id) }] : []),
      ];
    }
    if (what === 'talk') {
      const spec = removeSpec(id);
      return [
        { d: ICON.pencil, name: w.rename, run: () => setSheet({ k: 'rename', slug: id }) },
        ...account,
        {
          d: ICON.folder, name: w.toProject,
          run: () => {
            setSheet({ k: 'move', slug: id });
            void attempt(async () => setMoves((await act<PhoneChoices>({ kind: 'choices' })).projects));
          },
        },
        ...(turns.some((x) => x.files.length) ? [changed] : []),
        ...hush,
        ...(!spec ? [{ d: ICON.trash, name: w.deleteTalk, note: w.onlyRecord }] : [{ d: spec.d, name: spec.label, run: () => askRemove(id) }]),
      ];
    }
    const shell = isShell(agentOf(id) ?? its?.agent ?? 'shell');
    const closeSpec = removeSpec(id);
    return [
      ...account,
      ...(shell ? [] : [changed]),
      { d: ICON.panel, name: w.openSessions, note: w.openSessionsNote, run: () => { setSheet(null); setTree(true); } },
      ...(!shell && state === 'working' ? [{ d: ICON.stop, name: w.stopAgent, run: () => { setSheet(null); void attempt(() => act({ kind: 'interrupt', slug: id }), w.stopped); } }] : []),
      ...hush,
      ...(closeSpec ? [{ d: closeSpec.d, name: closeSpec.label, run: () => askRemove(id) }] : []),
    ];
  };
  const menuTitle = (id: string): string => {
    const what = kindOf(id);
    if (what === 'dot') return bots?.dot?.name ?? 'Dot';
    if (what === 'bot') return bots?.bots.find((b) => `bot:${b.id}` === id)?.name ?? w.more;
    if (voiceOf(id)) {
      const row = spoken.find((x) => x.id === id);
      return row ? voiceTitle(row, w) : chats[id]?.title || w.voice.untitled;
    }
    if (what === 'talk') return talks?.find((x) => x.id === id)?.title || chats[id]?.title || w.newTalk;
    const session = sessions?.find((s) => s.slug === id);
    return session ? sessionTitle(session, w) : w.more;
  };

  const sheets = () => {
    const close = () => setSheet(null);
    switch (sheet?.k) {
      case 'account': return <AccountSheet key={sheet.slug} w={w} locale={locale} load={() => loadAccount(sheet.slug)} change={(a) => changeAccount(sheet.slug, a)} explain={explain} onClose={close} />;
      case 'new': return <NewSessionSheet w={w} locale={locale} computer={name}preset={sheet.preset} place={sheet.place} act={act} explain={explain} onClose={close} onDone={(id) => { openSession(id, sheet.preset); askSessions(); }} />;
      case 'bot': return (
        <BotSheet
          w={w} bot={bots?.bots.find((b) => b.id === sheet.bot.id) ?? sheet.bot} busy={busy} onClose={close}
          onRun={() => { void runBot(sheet.bot).then((ok) => { if (ok) close(); }); }}
        />
      );
      case 'botForm': return (
        <BotFormSheet
          w={w} id={sheet.id} start={sheet.form} act={act} explain={explain} onClose={close}
          onSaved={(id, form) => {
            // Shown at once; the next reading brings the rest.
            const old = bots?.bots.find((b) => b.id === id);
            const saved: PhoneBot = { ...(old ?? { id, last: null }), name: form.name, avatar: form.avatar, agent: form.agent, form };
            setBots((b) => b && { ...b, bots: old ? b.bots.map((x) => (x.id === id ? saved : x)) : [...b.bots, saved] });
            notify(w.saved);
            openSession(`bot:${id}`);
            askBots();
          }}
        />
      );
      case 'computers': return <ComputersSheet w={w} list={choices} at={node ?? ''} onPick={(to) => {
        if (at === 'background' && to !== node) goTo(to, 'background');
        else { close(); void choose?.(to); }
      }} onMore={(of) => setSheet({ k: 'pc', node: of })} onAdd={() => open({ k: 'pair' })} onClose={close} />;
      case 'pc': case 'pcName': case 'pcLeave': {
        const pc = pcs.find((x) => x.node === sheet.node);
        const one = computers.find((c) => c.host.node === sheet.node);
        if (!pc || !one) return null;
        if (sheet.k === 'pcName') return <TextSheet w={w} title={w.fleet.nameTitle} hint={w.fleet.nameHint} load={async () => pc.name} save={async (label) => { try { await rename?.(pc.node, label); } catch (e) { return explain(e); } close(); return ''; }} onClose={close} />;
        if (sheet.k === 'pcLeave') {
          const stay = pcs.filter((x) => x !== pc);
          return <ConfirmSheet w={w} title={w.fleet.leave} text={[w.fleet.leaveText(pc.name), stay.length === 1 ? w.fleet.stays(stay[0].name) : stay.length ? w.fleet.othersStay : '', w.fleet.back].filter(Boolean).join(' ')} yes={w.disconnect} bad onClose={close} onYes={() => { close(); leavePc(pc.node); }} />;
        }
        const network = (pc.node === node ? last : others.news[pc.node]?.last)?.network ?? NONE;
        return (
          <ListSheet
            w={w} title={pc.name} onClose={close}
            items={[
              ...(pc.online === false && network.length ? [{
                d: ICON.power, name: w.wake, note: w.fleet.sameWifi,
                run: () => {
                  close();
                  if (pc.node === node) { wake(); return; }
                  notify(w.waking);
                  void Promise.allSettled(network.map((n) => one.transport.wake(n.mac, [n.broadcast, n.ip].filter(Boolean)))).then(() => others.again(pc.node));
                },
              }] : []),
              { d: ICON.pencil, name: w.fleet.rename, note: w.fleet.renameNote, run: () => setSheet({ k: 'pcName', node: pc.node }) },
              { d: ICON.shield, name: w.fleet.may, run: () => { if (pc.node === node) open({ k: 'access' }); else goTo(pc.node, 'access'); } },
              { d: ICON.close, name: w.disconnect, bad: true, run: () => setSheet({ k: 'pcLeave', node: pc.node }) },
            ]}
          />
        );
      }
      case 'otherAsk': return otherAsk && <OtherAskSheet w={w} wait={otherAsk} busy={false} onAnswer={(allow) => answerOther(otherAsk, allow)} onOpen={otherAsk.slug || !otherAsk.whole ? () => openOther(otherAsk) : undefined} onClose={close} />;
      case 'confirm': return <ConfirmSheet w={w} title={sheet.title} text={sheet.text} yes={sheet.yes} bad={sheet.bad} onClose={() => { sheet.cancel?.(); close(); }} onYes={() => { close(); sheet.run(); }} />;
      case 'report': return <ReportSheet w={w} answer={sheet.answer} send={sheet.send} onSent={() => setReported((all) => new Set([...all, sheet.id]))} onClose={close} />;
      case 'ask': return asked && <AskSheet w={w} agent={asked.agent || 'desk'} ask={askOf(asked)} busy={approvals.answering} onAnswer={(allow) => { void approvals.answer(asked, allow); }} onClose={close} />;
      case 'project': {
        const { place } = sheet;
        return (
          <ListSheet
            w={w} title={place.name} onClose={close}
            items={[
              { d: ICON.plus, name: w.newSession, run: () => setSheet({ k: 'new', place: place.path }) },
              { d: ICON.folder, name: w.filesLong, run: () => { setTrail([{ path: place.path }]); open({ k: 'files' }); } },
              { d: ICON.git, name: w.reviewLong, run: () => open({ k: 'review' }) },
            ]}
          />
        );
      }
      case 'evening': return computer?.evening && (
        <EveningSheet
          w={w} computer={computer} night={night} plan={planOf(rows, waiting, bots?.bots ?? NONE, w)} onClose={close}
          onStart={async (hour, lid, away) => {
            try {
              await setEvening({
                act: 'start',
                hour,
                ...(lid !== undefined && { lid }),
                ...(away ? { mode: away.mode, ...(away.durationMin !== undefined && { durationMin: away.durationMin }) } : {}),
              });
            } catch (e) { return explain(e); }
            askComputer();
            return '';
          }}
        />
      );
      case 'theme': return (
        <ListSheet
          w={w} title={w.theme} note={w.themeNote} onClose={close}
          items={([['obsidian', ICON.moon], ['light', ICON.sun]] as const).map(([id, d]) => ({ d, name: w.looks[id][0], note: w.looks[id][1], on: look === id, run: () => { setLook(id); close(); } }))}
        />
      );
      case 'permission': return <PermissionSheet w={w} value={permission} onPick={slug === NEW_TALK || chat?.window ? setPermission : undefined} onClose={close} />;
      case 'queue': return queued && <QueueSheet w={w} item={queued} busy={busy} onPick={(mode) => { if (mode === queued.mode) close(); else void requeue(queued, mode); }} onFix={() => { void requeue(queued, 'remove', true); }} onRemove={() => { void requeue(queued, 'remove'); }} onClose={close} />;
      case 'rename': return (
        <TextSheet
          w={w} title={w.rename} hint={w.talkName} onClose={close} load={async () => menuTitle(sheet.slug)}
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
      case 'move': {
        const mine = talks?.find((x) => x.id === sheet.slug);
        return (
          <ListSheet
            key={moves ? 'ready' : 'loading'} w={w} title={w.toProject} note={moves ? undefined : w.loading} search onClose={close}
            items={[{ path: '', name: w.noProject }, ...(moves ?? [])].slice(0, moves ? undefined : 0).map((p) => ({
              d: p.path ? ICON.folder : ICON.chat, name: p.name, note: p.path || undefined, on: mine ? (p.path ? mine.project === p.name : !mine.project) : false,
              run: () => {
                close();
                void attempt(() => act({ kind: 'moveTalk', id: sheet.slug, project: p.path }), w.moved).then((ok) => {
                  if (ok) setTalks((all) => all?.map((x) => (x.id === sheet.slug ? { ...x, project: p.path ? p.name : '' } : x)) ?? null);
                });
              },
            }))}
          />
        );
      }
      case 'routines': {
        const its = bots?.bots.find((b) => `bot:${b.id}` === sheet.slug);
        return <ListSheet w={w} title={w.routines} note={w.routinesNote} onClose={close} items={its?.routines?.length ? its.routines.map((r) => ({ d: ICON.clock, name: r, run: () => editBot(its) })) : [{ name: w.noRoutines }]} />;
      }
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
      case 'menu': return (
        <ListSheet
          w={w} title={menuTitle(sheet.slug)} items={menu(sheet.slug)} onClose={close}
          top={top?.k === 'session' && kind === 'session' && !isShell(current?.agent ?? chat?.agent ?? 'shell') ? (
            <Segment
              name={w.view} value={top.terminal ? 'terminal' : 'chat'} items={[{ id: 'chat', label: w.chat }, { id: 'terminal', label: w.terminal }]}
              onPick={(id) => { close(); setStack((s) => [...s.slice(0, -1), { ...top, terminal: id === 'terminal' }]); }}
            />
          ) : undefined}
        />
      );
      case 'model': return <ModelSheet w={w} hint={slug === NEW_TALK ? w.modelNew : w.modelHint} context={chat?.context} load={loadModels} apply={applyModel} setManager={setManager} account={accountBesideModel()} explain={explain} onClose={close} />;
      case 'options': return slug && options();
      case 'when': return slug && canWait && <WhenSheet w={w} value={moment} onPick={(mode) => { setMoments((all) => ({ ...all, [slug]: mode })); close(); }} onClose={close} />;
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
      default: return null;
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <StatusBar style={look === 'light' ? 'dark' : 'light'} />
      {starting && !link ? null : view()}
      {link || !tree ? null : <SessionDrawer {...shared} current={slug} onClose={() => setTree(false)} />}
      {link ? null : sheets()}
      <Toast message={toast} bottom={top?.k === 'session' || top?.k === 'swarm' || top?.k === 'swarmPlan' ? 100 : whole || !node || link ? 20 : 76} closeLabel={w.close} onDismiss={() => setToast('')} />
    </View>
  );
}

function Connected() {
  const { locale } = useI18n();
  const { transport, epoch, pairFromUrl, ...rest } = useDeskTransport(locale);
  const [demo, setDemo] = useState(false);
  const wish = useRef<Wish | null>(null);
  /** The last message that was there before the demo: it is not said again after it. */
  const [said, setSaid] = useState(0);
  // A pairing link and a computer both end the demo: made-up and real things never stand side by side.
  const real = !!rest.ask || !!transport.host;
  useEffect(() => { if (real) setDemo(false); }, [real]);
  if (demo && !real) return <DemoShell onExit={() => setDemo(false)} />;
  return (
    <DeskMobileShell
      key={epoch} wish={wish} transport={transport} onPair={pairFromUrl} {...rest} notice={rest.notice && rest.notice.id > said ? rest.notice : null}
      onDemo={() => { setSaid(rest.notice?.id ?? 0); setDemo(true); }}
    />
  );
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
