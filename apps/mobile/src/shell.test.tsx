import { SWARM_ALL, swarmDemoRun, swarmDemoView, swarmEn } from '@desk2/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetKept } from './desk/kept';
import { words } from './desk/words';
import { PRIVACY_POLICY } from './privacyPolicy';
import { createRuntime, findProps, flush, type Runtime } from './testing/hookRuntime';

const env = vi.hoisted(() => ({
  app: {
    currentState: 'active', runs: new Set<(s: string) => void>(),
    addEventListener: (_: string, run: (s: string) => void) => { env.app.runs.add(run); return { remove: () => { env.app.runs.delete(run); } }; },
    go: (state: string) => { env.app.currentState = state; for (const run of [...env.app.runs]) run(state); },
  },
  permission: 'granted' as 'granted' | 'ask' | 'blocked',
  settingsOpened: 0,
  os: 'ios',
  store: new Map<string, string>(),
  failSubstr: null as string | null,
  botNotifs: [] as Array<[string, string]>,
  approvalNotifs: [] as string[],
  onDecision: null as null | ((d: any, m: any) => void),
  back: null as null | (() => boolean),
  alerts: [] as any[],
  looks: [] as string[],
  wakes: [] as any[],
  clipboard: '',
  known: true,
  opened: [] as string[],
  desk: {} as any,
  reports: [] as string[],
  tags: {} as Record<string, string>,
  shortcut: null as string | null,
  trigger: () => {},
  link: null as null | ((e: { url: string }) => void),
}));
vi.mock('./pushServer', () => ({ allowSending: async () => ({ keyOf: () => null, registered: Promise.resolve(true) }), hostOfTag: async (tag: string) => env.tags[tag] ?? null, tagsOf: async () => [], stopSending: async () => true, finishStopping: async () => true }));
vi.mock('./callAlerts', () => ({ startCallAlert: () => () => {}, loadCallAlerts: () => null, isRingSilenced: async () => false }));
vi.mock('react', async () => (await import('./testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({
  Platform: { get OS() { return env.os; }, select: (o: any) => o[env.os] },
  Settings: { get: () => undefined },
  StyleSheet: { create: (a: unknown) => a },
  View: 'VIEW',
  Dimensions: { get: () => ({ width: 412, height: 915 }) }, PixelRatio: { get: () => 2.625 },
  Alert: { alert: (...a: unknown[]) => env.alerts.push(a) },
  BackHandler: { addEventListener: (_: string, cb: () => boolean) => { env.back = cb; return { remove: () => {} }; } },
  AppState: env.app,
  Linking: { openURL: async (url: string) => { if (env.failSubstr === url) throw new Error('no browser'); env.opened.push(url); }, openSettings: async () => { env.settingsOpened += 1; }, getInitialURL: async () => null, addEventListener: (_: string, run: (e: { url: string }) => void) => { env.link = run; return { remove: () => {} }; } },
}));
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'x',
  getItemAsync: async (key: string) => env.store.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    if (env.failSubstr && key.includes(env.failSubstr)) throw new Error('storage full');
    env.store.set(key, value);
  },
  deleteItemAsync: async (key: string) => { env.store.delete(key); },
}));
vi.mock('expo-clipboard', () => ({ getStringAsync: async () => env.clipboard, setStringAsync: async (t: string) => { env.clipboard = t; return true; } }));
vi.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaProvider: 'SafeAreaProvider', initialWindowMetrics: null }));
vi.mock('./callVoice', async (actual) => ({ ...await actual<typeof import('./callVoice')>(), loadCallVoice: () => null }));
vi.mock('./callNotifications', () => ({
  dismissIncomingCallNotification: async () => {},
  presentIncomingCallNotification: async () => {},
  registerIncomingCallNotificationCategory: async () => {},
  subscribeToCallNotificationResponses: () => () => {},
}));
vi.mock('./approvalNotificationService', () => ({
  configureApprovalNotificationHandler: () => {},
  registerApprovalNotificationCategory: async () => {},
  subscribeToApprovalNotificationResponses: (o: any) => { env.onDecision = o.onDecision; return () => {}; },
  dismissApprovalNotification: async () => {},
  dismissAllApprovalNotifications: async () => {},
  generateApprovalNotificationNonce: () => 'nonce',
  readApplePushToken: async () => null,
  presentApprovalNotification: async (p: { id: string }) => { env.approvalNotifs.push(p.id); },
  presentBotReplyNotification: async (id: string, title: string) => { env.botNotifs.push([id, title]); },
  notificationPermission: async () => env.permission,
  requestApprovalNotificationPermission: async () => env.permission !== 'blocked',
  authenticateForApprovalAction: async () => env.known,
}));
// Strings come back as their own key, so a test can look for `approvalDetailsMissing`.
vi.mock('./i18n', () => ({
  I18nProvider: 'I18nProvider',
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: new Proxy({}, { get: (_, k) => String(k) }) }),
  formatString: (s: string) => s,
}));
vi.mock('./theme', () => ({ ThemeProvider: 'ThemeProvider', useTheme: () => ({ look: 'obsidian', setLook: (id: string) => env.looks.push(id), reducedMotion: false }) }));
vi.mock('./useDeskTransport', () => ({ useDeskTransport: () => env.desk }));
vi.mock('../modules/desk-iroh/src', () => ({ loadDeskIroh: () => ({
  takeDictationLink: () => { const url = env.shortcut; env.shortcut = null; return url; },
  addListener: (_: string, run: () => void) => { env.trigger = run; return { remove() {} }; },
}) }));
vi.mock('../modules/desk-garmin/src', () => ({
  DEFAULT_GARMIN_WATCH_APP_ID: 'd35c9301-4a7b-4f1e-9c2d-8a1e7b6f5001',
  loadDeskGarmin: () => null,
  createNativeGarminTransport: () => null,
}));
vi.mock('./demo/DemoShell', () => ({ DemoShell: 'DemoShell' }));
const names = (...all: string[]) => Object.fromEntries(all.map((n) => [n, n]));
vi.mock('./components/Toast', () => ({ Toast: 'Toast' }));
vi.mock('./components/CallReadinessCard', () => ({ CallReadinessCard: 'CallReadinessCard' }));
vi.mock('./desk/ui', () => ({ C: {}, ICON: {}, Segment: 'Segment' }));
vi.mock('./desk/pickFile', () => ({
  pickFile: async () => ({ name: 'plan.txt', size: 5, read: async () => new TextEncoder().encode('hello'), close: () => {} }),
}));
vi.mock('./desk/sharePicture', () => ({ sharePicture: async () => {} }));
vi.mock('./desk/CallScreen',() => names('CallScreen'));
vi.mock('./desk/BackgroundScreen', () => names('BackgroundScreen'));
vi.mock('./desk/ComputerScreens', () => ({ ...names('ComputerScreen', 'AsleepScreen', 'RemoteScreen'), computerState: () => 'state' }));
vi.mock('./desk/Evening', () => names('EveningCard', 'EveningRow', 'EveningSheet'));
vi.mock('./desk/FileScreens', () => names('FilesScreen', 'ChangesScreen', 'ReviewScreen'));
vi.mock('./desk/Inbox', () => names('Bell', 'InboxScreen', 'NoticeSwitches'));
vi.mock('./desk/Computers', () => ({ ...names('AskStrip', 'ComputersSheet', 'NoneOn', 'OtherAskSheet', 'Switcher'), seenAt: () => 'today' }));
vi.mock('./desk/Home',() => names('HomeScreen', 'Offline', 'SearchScreen', 'StoppedCard'));
vi.mock('./desk/ListScreens', () => names('BotsScreen', 'UsageScreen', 'Tabs'));
vi.mock('./desk/Mockups', () => names('MockupsScreen', 'MockupScreen', 'MockupRow'));
vi.mock('./desk/MoreScreens', () => names('MoreScreen', 'NotificationsScreen', 'SettingsScreen', 'RemoteAccessScreen'));
vi.mock('./desk/Sessions', () => names('SessionsScreen', 'SessionDrawer'));
vi.mock('./desk/SessionScreens', () => names('TerminalScreen'));
vi.mock('./desk/ChatScreen', () => names('ChatScreen'));
vi.mock('./desk/RunCard', () => names('RunCard'));
vi.mock('./desk/ChatSheets', () => names('OptionsSheet', 'WhenSheet'));
vi.mock('./desk/Composer', () => names('Composer', 'QueueRow'));
vi.mock('./desk/OfflineQueueView', () => names('OfflineConnStrip', 'OfflineQueueList', 'OfflineSafetyNotice'));
vi.mock('./desk/Sheets', () => names('AccountSheet', 'AskSheet', 'BotSheet', 'ClipboardSheet', 'ConfirmSheet', 'ListSheet', 'ModelSheet', 'NewSessionSheet', 'PermissionSheet', 'QueueSheet', 'TextSheet', 'UnlockSheet'));
vi.mock('./desk/ReportSheet', () => names('ReportSheet'));
vi.mock('./report', () => ({ reporter: () => async (text: string) => { env.reports.push(text); } }));
vi.mock('./desk/SwarmList', () => names('SwarmsScreen'));
vi.mock('./desk/SwarmPlanScreen', () => names('SwarmPlanScreen'));
vi.mock('./desk/SwarmScreen', () => names('SwarmMissing', 'SwarmScreen'));
vi.mock('./desk/Talks',() => names('OnlyRead', 'TalksScreen'));
vi.mock('./desk/BotForm', () => ({ ...names('BotFormSheet'), NEW_BOT: {} }));
vi.mock('./desk/StartScreens', () => names('AccessScreen', 'HelloScreen'));

const slug = 'real-session';
const askId = 'unit:tool:request-1';
const nowSec = () => Math.floor(Date.now() / 1000);
const rights = { sessions: true, approvals: true, screen: true, power: true, unlock: false, files: true };
const refuse = (code: string) => ({ type: 'error', code, message: code });
const session = (id: string, more = {}) => ({ slug: id, agent: 'claude', path: `/work/${id}`, instance: 0, state: 'idle', title: id, said: 'done', ...more });
const ask = (more = {}) => ({ id: askId, slug, message: 'Write', tool: 'Write', input: 'file_path: a.txt', ts: nowSec(), ...more });

interface World {
  asks: any[] | 'forbidden';
  answer: unknown;
  replies: (ack: string | null) => any[];
  sessions: any[];
  computer: any;
  /** Overrides the answer to one `do` action. */
  on: Record<string, (action: any) => any>;
  down: boolean;
  rings?: any[];
}

let rt: Runtime;
async function shell(change: Partial<World> = {}, props: Record<string, unknown> = {}) {
  const { DeskMobileShell } = await import('../App');
  const { IrohTransport } = await import('./irohTransport');
  const world: World = {
    asks: [], answer: { type: 'answered' }, replies: () => [], sessions: [session(slug)], on: {}, down: false,
    computer: { name: 'Mac', os: 'macos', locked: false, battery: null, celsius: null, awake: false, seesScreen: true, controls: true, network: [{ mac: 'aa', ip: '192.168.1.5', broadcast: '192.168.1.255' }], rights },
    ...change,
  };
  const requests: any[] = [];
  const chat = chatOf();
  const act = (a: any) => {
    if (world.on[a.kind]) return world.on[a.kind](a);
    const data: Record<string, unknown> = {
      computer: world.computer, overview: { sessions: world.sessions }, chat: a.after === '1' ? { rev: '1', same: true, state: 'idle' } : chat,
      inbox: { locked: false, rows: [], dots: [], muted: [], off: [] },
      bots: { bots: [] }, swarms: { runs: [], plans: [], ready: SWARM_ALL }, usage: { accounts: [] }, upload: { path: '/mac/plan.txt' }, screen: { id: 's', jpeg: 'AA', width: 10, height: 5, screen: { w: 100, h: 50 }, pointer: { x: 1, y: 1 } },
    };
    return { type: 'done', data: data[a.kind] ?? {} };
  };
  const native = {
    connect: async () => { if (world.down) throw new Error('connect failed'); return 1; },
    close: async () => {},
    wake: async (mac: string, targets: string[]) => { env.wakes.push([mac, targets]); },
    request: async (_: number, raw: string) => {
      const r = JSON.parse(raw);
      requests.push(r);
      if (world.down) throw new Error('connection closed');
      const answers: Record<string, () => unknown> = {
        do: () => act(r.action),
        listPermissions: () => (world.asks === 'forbidden' ? refuse('forbidden') : { type: 'permissions', requests: world.asks }),
        pendingCalls: () => ({ type: 'pendingCalls', calls: world.rings ?? [] }),
        botReplies: () => ({ type: 'botReplies', replies: world.replies(r.ack ?? null) }),
        readLines: () => ({ type: 'lines', slug: r.slug, text: 'preview' }),
        sendText: () => ({ type: 'sent' }),
        answerPermission: () => world.answer,
        keepRights: () => { world.computer = { ...world.computer, rights: r.rights }; return { type: 'done', data: {} }; },
        callStart: () => ({ type: 'callStarted', callId: 'text-call', greeting: null }),
        callSay: () => ({ type: 'callReply', text: 'Real answer' }),
        callEnd: () => ({ type: 'callEnded' }),
      };
      return JSON.stringify(await answers[r.type]());
    },
    ...(props.native as object | undefined),
  };
  const transport = new IrohTransport(native as any, 'key', 'host' in props ? null : { node: 'fixture', relay: null, addrs: [] });
  const all = {
    transport, starting: false, ask: null, askFor: vi.fn(), cancelAsk: vi.fn(), onPair: vi.fn(async () => true), disconnect: vi.fn(async () => {}), notice: null, ...props,
  };
  const view = () => rt.render(() => DeskMobileShell(all as any));
  const settle = async () => { for (let i = 0; i < 3; i += 1) { view(); await flush(); } return view(); };
  const get = (name: string) => findProps(view(), name);
  const actions = (kind: string) => requests.filter((r) => r.type === 'do' && r.action.kind === kind).map((r) => r.action);
  const pass = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await settle(); };
  /** A place in "More". */
  const more = async (place: string) => { get('Tabs').onOpen('more'); get('MoreScreen').onOpen(place); return settle(); };
  await settle();
  const composer = () => get('ChatScreen').composer.props;
  /** Behind the plus of the message field. */
  const options = () => { composer().onAdd(); return get('OptionsSheet'); };
  return { view, settle, get, requests, actions, pass, world, all, more, composer, options };
}
const item = (get: (name: string) => any, name: string) => get('ListSheet').items.find((i: any) => i.name === name);
const chatOf = () => ({ rev: '1', state: 'idle', agent: 'claude', title: null, found: true, cut: false, model: 'claude-opus-5-6', effort: null, permission: 'ask', turns: [] });
const rows = (get: (name: string) => any) => get('HomeScreen').places.flatMap((p: any) => p.branches.flatMap((b: any) => b.rows));
const answers = (requests: any[]) => requests.filter((r) => r.type === 'answerPermission');

beforeEach(() => {
  forgetKept('fixture');
  vi.useFakeTimers();
  env.app.currentState = 'active';
  env.permission = 'granted';
  env.settingsOpened = 0;
  env.os = 'ios';
  env.shortcut = null;
  env.store.clear();
  env.failSubstr = null;
  env.botNotifs.length = 0;
  env.approvalNotifs.length = 0;
  env.alerts.length = 0;
  env.looks.length = 0;
  env.wakes.length = 0;
  rt = createRuntime();
});
afterEach(() => { rt.unmount(); vi.useRealTimers(); });

it('only the private Action Button link starts the mic, in the visible chat and once after returning to the foreground', async () => {
  const start = vi.fn(async () => true);
  const s = await shell({}, { native: { startCallAudio: start } });
  env.link!({ url: 'desk://dictate' });
  await s.settle();
  expect(start).not.toHaveBeenCalled();
  env.shortcut = 'desk://dictate?pc=other';
  env.trigger();
  await s.settle();
  expect(start).not.toHaveBeenCalled();
  s.get('HomeScreen').onOpen(slug);
  await s.settle();
  s.composer().onDraft('keep this');
  env.app.go('background');
  await s.settle();
  env.shortcut = 'desk://dictate';
  await s.settle();
  expect(start).not.toHaveBeenCalled();
  env.app.go('active');
  await s.settle();
  env.trigger();
  await s.settle();
  expect(s.composer()).toMatchObject({ dictating: true, draft: 'keep this' });
  expect(start).toHaveBeenCalledTimes(1);
  expect(s.actions('say')).toEqual([]);
  expect(s.actions('answer')).toEqual([]);
});

it('consumes a cold shortcut only when pairing is loaded and opens a new unsent draft', async () => {
  env.shortcut = 'desk://dictate';
  const s = await shell({}, { starting: true, native: { startCallAudio: async () => true } });
  expect(env.shortcut).toBe('desk://dictate');
  s.all.starting = false;
  await s.settle();
  expect(s.get('ChatScreen').chat.title).toBe(words('en').newTalk);
  expect(s.composer().dictating).toBe(true);
  expect(s.actions('newTalk')).toEqual([]);
});

describe('"Stop" in the notification of Android', () => {
  /** The service as the app sees it: a stop holds until `clearStop`. */
  async function phone() {
    env.os = 'android';
    const service = { stopped: true };
    const startKeepAlive = vi.fn(async (..._: unknown[]) => !service.stopped);
    const app = await shell({}, { native: { startKeepAlive, clearNotices: async () => {}, setOpenChat: () => {}, noticesStopped: () => service.stopped, clearStop: () => { service.stopped = false; } } });
    return { ...app, service, card: () => app.get('HomeScreen').stopped?.props, heard: () => startKeepAlive.mock.calls.at(-1)![2], calls: startKeepAlive.mock };
  }
  const w = words('en');

  it('survives the opening of the app, and the card brings the notifications back', async () => {
    const { card, service, calls, settle, get } = await phone();
    expect(service.stopped).toBe(true);
    expect(env.store.get('desk2.notices')).toBe('on');
    const before = calls.calls.length;
    card().onResume();
    await settle();
    expect(service.stopped).toBe(false);
    expect(calls.calls.length).toBeGreaterThan(before);
    expect(card()).toBeUndefined();
    expect(get('Toast').message).toBe(w.resumedNotices);
  });
  it('left off, the card goes and the service hears it', async () => {
    const { card, service, heard, settle, more, get } = await phone();
    card().onLeave();
    await settle();
    expect([service.stopped, env.store.get('desk2.notices'), heard()]).toEqual([false, 'off', false]);
    expect(card()).toBeUndefined();
    await more('settings');
    expect(get('SettingsScreen')).toMatchObject({ notices: false, noticesNote: w.noticesAreOff });
  });
  it('shows as off in Options, and the switch there resumes', async () => {
    const { service, settle, more, get } = await phone();
    await more('settings');
    expect(get('SettingsScreen')).toMatchObject({ notices: false, noticesNote: w.noticesStopped });
    get('SettingsScreen').onNotices();
    await settle();
    expect(service.stopped).toBe(false);
    expect(get('SettingsScreen')).toMatchObject({ notices: true, noticesNote: undefined });
  });
  it('the recognition of the phone in calls is saved, and stays as it was when it cannot be', async () => {
    const { settle, more, get } = await phone();
    await more('settings');
    expect(get('SettingsScreen').phoneEars).toBe(true);
    get('SettingsScreen').onPhoneEars();
    await settle();
    expect([get('SettingsScreen').phoneEars, env.store.get('desk2.call.phoneEars')]).toEqual([false, '0']);
    env.failSubstr = 'phoneEars';
    get('SettingsScreen').onPhoneEars();
    await settle();
    env.failSubstr = null;
    expect([get('SettingsScreen').phoneEars, env.store.get('desk2.call.phoneEars')]).toEqual([false, '0']);
    get('SettingsScreen').onPhoneEars();
    await settle();
    expect(get('SettingsScreen').phoneEars).toBe(true);
  });
  it('a final refusal shows in Options at once, without leaving the app', async () => {
    env.store.set('desk2.notices', 'off');
    env.permission = 'ask';
    const { more, get, settle, service } = await phone();
    service.stopped = false;
    await more('settings');
    get('SettingsScreen').onNotices();
    await settle();
    env.permission = 'blocked';
    env.alerts.at(-1)[2][1].onPress();
    await settle();
    expect(get('SettingsScreen')).toMatchObject({ notices: false, noticesNote: w.noticesBlockedNote });
    expect(get('SettingsScreen').onAllowNotices).toBeTypeOf('function');
  });
  it('blocked by the phone, Options lead to its settings', async () => {
    env.store.set('desk2.notices', 'off');
    env.permission = 'blocked';
    const { more, get, settle, service } = await phone();
    await more('settings');
    expect(get('SettingsScreen').noticesNote).toBe(w.noticesBlockedNote);
    get('SettingsScreen').onAllowNotices();
    env.app.go('background');
    await settle();
    env.permission = 'granted';
    service.stopped = false;
    env.app.go('active');
    await settle();
    expect(env.settingsOpened).toBe(1);
    expect(get('SettingsScreen')).toMatchObject({ notices: true, onAllowNotices: undefined });
  });
});

describe('what waits for the user', () => {
  it('receives and acknowledges bot replies without the right to approve', async () => {
    // An older Desk, without the list: the phone keeps its own.
    const { get, requests, pass, more } = await shell({ asks: 'forbidden', on: { inbox: () => refuse('bad_request') }, replies: (ack) => (ack ? [] : [{ id: 'run-1', name: 'Report', failed: false, summary: 'Output', ts: nowSec() }]) });
    await more('notifications');
    expect(get('NotificationsScreen').items).toMatchObject([{ id: 'run-1', title: 'Report', text: 'Output', failed: false }]);
    await pass(5000);
    expect(requests.filter((r) => r.type === 'botReplies').map((r) => r.ack)).toEqual([null, 'run-1']);
    expect(get('NotificationsScreen').items).toHaveLength(1);
  });

  it('notifies every bot reply in a background batch and acks only what was stored', async () => {
    let queue: any[] = [];
    const { requests, pass, settle } = await shell({
      replies: (ack) => {
        const i = queue.findIndex((r) => r.id === ack);
        if (i >= 0) queue = queue.slice(i + 1);
        return queue.slice();
      },
    });
    await settle();
    env.app.currentState = 'background';
    queue = [{ id: 'run-1', name: 'One', failed: false, summary: 'First', ts: nowSec() }, { id: 'run-2', name: 'Two', failed: true, summary: 'Second', ts: nowSec() }];
    env.failSubstr = 'run-2';
    await pass(5000);
    const text = 'A new reply from a bot. The details are in Desk.';
    expect(env.botNotifs, 'it names no bot: it stands on a locked screen').toEqual([['run-1', text]]);
    env.failSubstr = null;
    queue.push({ id: 'run-3', name: 'Three', failed: false, summary: 'Third', ts: nowSec() });
    await pass(5000);
    expect(env.botNotifs).toEqual([['run-1', text], ['run-2', text], ['run-3', text]]);
    await pass(5000);
    expect(requests.filter((r) => r.type === 'botReplies').map((r) => r.ack)).toEqual([null, null, 'run-1', 'run-3']);
  });

  const entry = (more = {}) => ({
    id: 'n1', chat: slug, kind: 'approval', name: 'Real', project: '', agent: 'claude', child: false, at: nowSec(), text: 'Write', command: 'a.txt', answers: [], request: 'r', via: 'chat',
    cut: false, fresh: false, done: null, part: 'waiting', card: true, muted: false, ...more,
  });
  const listed = (state: { rows: any[]; dots?: string[]; muted?: string[]; off?: string[] }, answer: (act: any) => any = () => null) => ({
    inbox: (a: any) => (a.act && answer(a.act)) || { type: 'done', data: { locked: false, dots: [], muted: [], off: [], ...state } },
  });

  it('answers exactly the entry on the screen, and a settled one does nothing', async () => {
    const state = { rows: [entry()] };
    let stale = false;
    const { get, actions, settle, more } = await shell({ on: listed(state, (act) => { if (act.act === 'answer') { if (stale) return { type: 'error', code: 'action', message: 'stale' }; state.rows = []; } }) });
    await more('notifications');
    get('InboxScreen').onAnswer(get('InboxScreen').inbox.rows[0], { allow: true });
    await settle();
    expect(actions('inbox').filter((a) => a.act)).toEqual([{ kind: 'inbox', act: { act: 'answer', id: 'n1', allow: true } }]);
    expect(get('InboxScreen').inbox.rows).toEqual([]);
    stale = true;
    get('InboxScreen').onAnswer(entry(), { text: 'Yes' });
    await settle();
    expect(actions('inbox').filter((a) => a.act).at(-1).act).toEqual({ act: 'answer', id: 'n1', text: 'Yes' });
    expect(get('Toast').message).toBe('approvalStale');
  });

  it('a conversation opened on the phone is read everywhere, and is told once', async () => {
    const state = { rows: [entry({ id: 'd', kind: 'finished', part: 'finished', fresh: true })], dots: [slug] };
    const { get, actions, settle, pass } = await shell({ on: listed(state) });
    const seen = () => actions('inbox').filter((a) => a.act?.act === 'seen');
    expect(seen()).toEqual([]);
    expect(get('HomeScreen').bell.props.inbox.dots).toEqual([slug]);
    get('HomeScreen').onOpen(slug);
    await settle();
    await pass(12_000);
    expect(seen()).toEqual([{ kind: 'inbox', act: { act: 'seen', chat: slug } }]);
  });

  it('Start never says that nothing waits while the list has something', async () => {
    const mockup = entry({ kind: 'mockup', chat: 'mockup:m1', request: null });
    const { get, world, pass } = await shell({ on: listed({ rows: [mockup, entry({ id: 'd', kind: 'finished', part: 'finished' })] }) });
    expect(get('HomeScreen')).toMatchObject({ waits: [], listed: 1 });
    expect(get('HomeScreen').note).not.toContain('nothing waits');
    get('HomeScreen').onList();
    await pass(0);
    expect(get('InboxScreen').inbox.rows).toHaveLength(2);
    get('InboxScreen').onBack();
    world.on.inbox = listed({ rows: [] }).inbox;
    await pass(12_000);
    expect(get('HomeScreen').listed).toBe(0);
  });

  it('shows nothing of the list once Desk is locked', async () => {
    const { get, world, pass, more } = await shell({ on: listed({ rows: [entry()] }) });
    await more('notifications');
    expect(get('InboxScreen').inbox.rows).toHaveLength(1);
    world.on.inbox = () => refuse('locked');
    await pass(3000);
    expect(get('InboxScreen').inbox.rows).toEqual([]);
    expect(get('InboxScreen').message).toBeTruthy();
  });

  it('mutes a session from its menu and a kind from the settings', async () => {
    const { get, actions, settle, more } = await shell({ on: listed({ rows: [], off: ['short'] }) });
    get('HomeScreen').onOpen(slug);
    await settle();
    get('ChatScreen').onMenu();
    await settle();
    item(get, 'Mute notifications').run();
    await settle();
    expect(actions('inbox').at(-1).act).toEqual({ act: 'mute', chat: slug, on: true });
    get('ChatScreen').onMenu();
    await settle();
    expect(item(get, 'Turn notifications on')).toBeTruthy();
    get('ListSheet').onClose();
    get('ChatScreen').onBack();
    await more('settings');
    const switches = get('SettingsScreen').noticeOptions.props;
    expect(switches.off).toEqual(['short']);
    switches.onChange('finished', false);
    await settle();
    expect(actions('inbox').at(-1).act).toEqual({ act: 'phone', what: 'finished', on: false });
  });

  it('the switch follows the permission in the settings of the phone, there and back',async () => {
    const { get, settle, more } = await shell();
    await more('settings');
    expect(get('SettingsScreen').notices).toBe(true);
    const away = async (change: () => void = () => {}) => {
      env.app.go('background');
      await settle();
      change();
      env.app.go('active');
      await settle();
    };
    await away(() => { env.permission = 'blocked'; });
    expect(get('SettingsScreen').notices).toBe(false);
    expect(env.alerts, 'the user did it, so no question').toHaveLength(0);
    expect(env.store.get('desk2.notices'), 'the choice in the app stays').toBe('on');
    // Switched on in the app while the phone blocks them: the way leads through the settings.
    get('SettingsScreen').onNotices();
    await settle();
    env.alerts[0][2][1].onPress();
    await settle();
    expect(env.settingsOpened).toBe(1);
    await away(() => { env.permission = 'granted'; });
    expect(get('SettingsScreen').notices).toBe(true);
    // Off by choice stays off, whatever the phone allows.
    get('SettingsScreen').onNotices();
    await settle();
    await away();
    expect(get('SettingsScreen').notices).toBe(false);
  });

  it('M08 the list works without the right to approve and shows the question once it is given', async () => {
    const { get, world, pass } = await shell({ asks: 'forbidden' });
    expect(rows(get)).toMatchObject([{ group: 'ready' }]);
    world.asks = [ask()];
    await pass(5000);
    expect(rows(get)).toMatchObject([{ group: 'waiting', session: { slug } }]);
    expect(get('HomeScreen').places[0].waiting).toBe(1);
    expect(get('Tabs').waiting).toBe(1);
    world.asks = 'forbidden';
    await pass(5000);
    expect(get('Tabs').waiting).toBe(0);
  });

  it('M09 the card in the chat shows the whole request and only its button answers', async () => {
    const { get, requests, settle } = await shell({ asks: [ask({ input: 'content: x\nfile_path: /etc/hosts' })] });
    get('HomeScreen').onOpen(slug);
    await settle();
    expect(answers(requests)).toEqual([]);
    const { ask: card, onAnswer } = get('ChatScreen');
    expect(card.view.full).toBe('Write\ncontent: x\nfile_path: /etc/hosts');
    expect(card.block).toBeNull();
    onAnswer(true);
    onAnswer(true); // a second tap must not answer twice
    await settle();
    expect(answers(requests)).toEqual([{ type: 'answerPermission', id: askId, allow: true }]);
  });

  it('M09b a request without details, cut short or old cannot be allowed, only rejected', async () => {
    for (const [more, block, text] of [
      [{ message: null, tool: null, input: null }, 'missing', 'approvalDetailsMissing'],
      [{ inputTruncated: true }, 'truncated', 'approvalTruncated'],
      [{ ts: nowSec() - 3600 }, 'stale', 'approvalStale'],
    ] as const) {
      rt = createRuntime();
      const { get, requests, settle } = await shell({ asks: [ask(more)] });
      get('HomeScreen').onOpen(slug);
      await settle();
      expect(get('ChatScreen').ask).toMatchObject({ block, reason: text });
      get('ChatScreen').onAnswer(true);
      await settle();
      expect(answers(requests)).toEqual([]);
      expect(get('Toast').message).toBe(text);
      get('ChatScreen').onAnswer(false);
      await settle();
      expect(answers(requests)).toMatchObject([{ allow: false }]);
      rt.unmount();
    }
  });

  it('M09c a request that changed under the finger is not allowed', async () => {
    const { get, requests, world, settle, view } = await shell({ asks: [ask({ input: 'path: first' })] });
    get('HomeScreen').onOpen(slug);
    await settle();
    const old = get('ChatScreen').onAnswer;
    world.asks = [ask({ input: 'path: second' })];
    await vi.advanceTimersByTimeAsync(5000);
    await flush();
    old(true);
    await flush();
    expect(answers(requests)).toEqual([]);
    view();
    expect(get('ChatScreen').ask.view.inputLines).toEqual(['path: second']);
  });

  it('M09e a notification only opens the session of the request and never allows', async () => {
    const { get, requests, settle } = await shell({ asks: [ask()] });
    const { resolveApprovalNotificationAction } = await import('./approvalNotifications');
    const data = { kind: 'permission_request', requestId: askId, nonce: 'nonce' };
    for (const platform of ['ios', 'android']) {
      const decision = resolveApprovalNotificationAction({
        actionIdentifier: 'allow', data, defaultActionIdentifier: 'default', platform, pendingRequestIds: new Set([askId]), expectedNonces: new Map([[askId, 'nonce']]),
      });
      env.onDecision!(decision, { responseDateMs: Date.now(), actionIdentifier: 'allow', data, defaultActionIdentifier: 'default' });
      await settle();
    }
    expect(answers(requests)).toEqual([]);
    expect(get('ChatScreen').ask.id).toBe(askId);
  });

  it('M09f a question of Desk from a chat waits on the first screen, is answered once and goes when the computer answers', async () => {
    const desk = (id: string) => ask({ id, slug: 'talk:7', tool: 'desk.add_plan_item', input: 'title: Ship it', agent: 'codex', ts: nowSec() - 900, expiresAt: nowSec() + 900 });
    const { get, requests, settle, pass, world } = await shell({ asks: [desk('mcp-1')] });
    expect(get('HomeScreen').waits).toMatchObject([{ id: 'mcp-1', title: 'Codex asks for approval', code: 'desk.add_plan_item\ntitle: Ship it', whole: true }]);
    expect(get('Tabs').waiting).toBe(1);
    env.onDecision!({ type: 'open', requestId: 'mcp-1', reason: 'tap' }, {});
    await settle();
    // Asked 15 minutes ago, and still good: the computer says until when.
    expect(get('AskSheet')).toMatchObject({ agent: 'codex', ask: { block: null, view: { full: 'desk.add_plan_item\ntitle: Ship it' } } });
    const allow = get('AskSheet').onAnswer;
    world.asks = [];
    allow(true);
    allow(true);
    await settle();
    expect(answers(requests)).toEqual([{ type: 'answerPermission', id: 'mcp-1', allow: true }]);
    expect([get('AskSheet'), get('Tabs').waiting]).toEqual([undefined, 0]);

    // Rejected here a moment after the computer answered: no error, the card goes.
    world.asks = [desk('mcp-2')];
    world.answer = refuse('stale');
    await pass(5000);
    const wait = () => get('HomeScreen').onWait(get('HomeScreen').waits[0]);
    wait();
    await settle();
    world.asks = [];
    get('AskSheet').onAnswer(false);
    await settle();
    expect([get('AskSheet'), get('Toast').message]).toEqual([undefined, 'approvalStale']);

    // Answered on the computer while it is open here.
    world.asks = [desk('mcp-3')];
    await pass(5000);
    wait();
    await settle();
    expect(get('AskSheet').ask.id).toBe('mcp-3');
    world.asks = [];
    await pass(5000);
    expect(get('AskSheet')).toBeUndefined();
    // Lapsed: it cannot be allowed.
    world.asks = [{ ...desk('mcp-4'), expiresAt: nowSec() - 1 }];
    await pass(5000);
    expect(get('HomeScreen').waits[0].whole).toBe(false);
    wait();
    await settle();
    expect(get('AskSheet').ask.block).toBe('stale');
    // The second question of a listed session is not hidden behind the first.
    world.asks = [ask(), { ...desk('mcp-5'), slug }];
    await pass(5000);
    expect(get('HomeScreen').waits.map((a: any) => a.id)).toEqual([slug, 'mcp-5']);
    env.onDecision!({ type: 'open', requestId: 'mcp-5', reason: 'tap' }, {});
    await settle();
    expect(get('AskSheet').ask.id).toBe('mcp-5');
  });

  it('points at the terminal when the agent waits for something that is not an approval', async () => {
    const { get, settle } = await shell({ sessions: [session(slug, { state: 'waiting' })] });
    get('HomeScreen').onOpen(slug);
    await settle();
    expect(get('ChatScreen')).toMatchObject({ ask: null, terminalHint: true });
    get('ChatScreen').onTerminal();
    await settle();
    expect(get('TerminalScreen').text).toBe('preview');
    get('TerminalScreen').onChat();
    await settle();
    expect(get('ChatScreen')).toBeTruthy();
  });

  it('allows from the first screen what a hook or a chat of the window asks, once', async () => {
    const pending = { id: 'p1', title: 'Allow?', text: 'pnpm test', cut: false, questions: [] };
    const { get, actions, requests, settle } = await shell({ asks: [ask()], sessions: [session(slug), session('window', { state: 'waiting', ask: pending })] });
    const { waits, onAllow, onReject } = get('HomeScreen');
    expect(waits.map((x: any) => [x.id, x.whole])).toEqual([[slug, true], ['window', true]]);
    onAllow(waits[1]);
    onAllow(waits[1]);
    await settle();
    expect(actions('answer')).toEqual([{ kind: 'answer', slug: 'window', request: 'p1', allow: true }]);
    expect(answers(requests)).toEqual([]);
    onReject(waits[0]);
    await settle();
    expect(answers(requests)).toEqual([{ type: 'answerPermission', id: askId, allow: false }]);
  });
});

describe('conversation', () => {
  const two = [session(slug), session('second')];
  it('M10 sends to the open session and shows the message until the transcript has it', async () => {
    let turns: any[] = [];
    let rev = 'a';
    const { get, composer, actions, settle, pass } = await shell({
      sessions: two,
      on: { chat: (a) => ({ type: 'done', data: a.after === rev ? { rev, same: true, state: 'working' } : { rev, state: 'working', agent: 'claude', title: null, found: true, cut: false, model: null, effort: null, permission: 'ask', turns } }) },
    });
    get('HomeScreen').onOpen(slug);
    await settle();
    composer().onDraft('example');
    composer().onSend();
    await settle();
    expect(actions('say')).toEqual([{ kind: 'say', slug, text: 'example', files: [] }]);
    expect(composer().draft).toBe('');
    expect(get('ChatScreen').chat.waiting).toEqual(['example']);
    turns = [{ user: 'example', started: 1, ended: 2, blocks: [], files: [] }];
    rev = 'b';
    await pass(4000);
    expect(get('ChatScreen').chat.waiting).toEqual([]);
    expect(get('ChatScreen').chat.turns).toHaveLength(1);
  });

  it('asks only for the turns that it lacks, and for all of them when they do not fit', async () => {
    const turn = (n: number, text = `Answer ${n}`) => ({ user: `Question ${n}`, started: n, ended: n, blocks: [{ kind: 'text', text }], files: [] });
    let all: [string, ReturnType<typeof turn>][] = [['a', turn(1)], ['b', turn(2)]];
    let lost = false;
    const { get, actions, settle, pass } = await shell({
      on: {
        chat: (a) => ({ type: 'done', data: { ...chatOf(), rev: all.map(([rev]) => rev).join(), turns: all.filter(([rev]) => !a.have.includes(rev)).map(([, t]) => t).slice(lost && a.have.length ? 1 : 0), revs: all.map(([rev]) => rev) } }),
      },
    });
    get('HomeScreen').onOpen(slug);
    await settle();
    const seen = () => get('ChatScreen').chat.turns;
    expect(actions('chat')[0]).toMatchObject({ after: null, have: [] });
    expect(seen().map((t: any) => t.user)).toEqual(['Question 1', 'Question 2']);
    const first = seen()[0];
    all = [all[0], ['b2', turn(2, 'More')], ['c', turn(3)]];
    await pass(4000);
    expect(actions('chat').at(-1)).toMatchObject({ after: 'a,b', have: ['a', 'b'] });
    expect(seen().map((t: any) => t.blocks[0].text)).toEqual(['Answer 1', 'More', 'Answer 3']);
    expect(seen()[0]).toBe(first);
    lost = true;
    all = [...all, ['d', turn(4)]];
    await pass(4000);
    expect(actions('chat').at(-1)).toMatchObject({ after: null, have: [] });
    expect(seen()).toHaveLength(4);
  });

  it('reads the output of a command and a picture from the computer, when this Desk can send one', async () => {
    let can: string[] | undefined = ['picture'];
    const { get, composer, actions, settle, pass } = await shell({
      on: {
        chat: () => ({ type: 'done', data: { ...chatOf(), rev: String(can), can } }),
        step: () => ({ type: 'done', data: { text: 'ok', cut: false } }),
        savePicture: () => ({ type: 'done', data: { path: 'pictures/a.png' } }),
        picture: (a) => (a.path === '/a b.png' ? { type: 'done', data: { data: a.offset ? 'BB' : 'AA', next: a.offset ? null : 2, size: 4 } } : { type: 'error', code: 'bad_request', message: 'no' }),
      },
    });
    get('HomeScreen').onOpen(slug);
    await settle();
    const { load } = get('ChatScreen');
    expect(await load.output(5, 'c1')).toEqual({ text: 'ok', cut: false });
    expect(actions('step')[0]).toMatchObject({ slug, turn: 5, id: 'c1' });
    expect(await load.picture('file:///a%20b.png')).toBe('AABB');
    expect(actions('picture').map((a) => [a.width, a.offset])).toEqual([[1082, 0], [1082, 2]]);
    await expect(load.picture('x.png')).rejects.toThrow('newer Desk');
    expect(await load.save('p1')).toBe('pictures/a.png');
    expect(actions('savePicture')).toEqual([{ kind: 'savePicture', slug, id: 'p1' }]);
    composer().onDraft('Half a message');
    get('ChatScreen').onAnother('Kite');
    expect(composer().draft).toBe('Half a message\nMake another picture instead of "Kite".');
    can = undefined;
    await pass(4000);
    expect(get('ChatScreen').load.picture).toBeUndefined();
  });

  it('switching a tab sends to its slug and each session keeps its own draft', async () => {
    let finish!: (v: unknown) => void;
    const { get, composer, actions, settle } = await shell({ sessions: two, on: { say: () => new Promise((r) => { finish = r; }) } });
    get('HomeScreen').onOpen(slug);
    await settle();
    composer().onDraft('first draft');
    const before = composer();
    before.onSend();
    before.onSend(); // a double tap sends once
    await settle();
    expect(actions('say')).toHaveLength(1);
    get('ChatScreen').onTabs();
    expect(get('SessionDrawer').current).toBe(slug);
    get('SessionDrawer').onOpen('second');
    await settle();
    expect(get('SessionDrawer')).toBeUndefined();
    composer().onDraft('keep second');
    finish({ type: 'done', data: {} });
    await settle();
    expect(composer().draft).toBe('keep second');
    composer().onSend();
    await settle();
    expect(actions('say')[1]).toMatchObject({ slug: 'second', text: 'keep second' });
    // One conversation took the place of the other: "Back" does not lead through both.
    get('ChatScreen').onBack();
    expect(get('HomeScreen')).toBeTruthy();
  });

  it('keeps the draft when the computer refuses the message', async () => {
    const { get, composer, settle } = await shell({ on: { say: () => refuse('forbidden') } });
    get('HomeScreen').onOpen(slug);
    await settle();
    composer().onDraft('do not lose');
    composer().onSend();
    await settle();
    expect(composer().draft).toBe('do not lose');
    expect(get('ChatScreen').chat.waiting).toEqual([]);
    expect(get('Toast').message).toContain('does not have this right');
  });

  it('sends an attached file by the name that the computer gave it', async () => {
    const { get, composer, options, actions, settle } = await shell();
    get('HomeScreen').onOpen(slug);
    await settle();
    options().onAttach('document');
    await settle();
    expect(composer().files).toEqual([{ name: 'plan.txt', busy: false, image: undefined }]);
    expect(actions('upload')).toMatchObject([{ name: 'plan.txt', offset: 0, data: btoa('hello') }]);
    composer().onSend();
    await settle();
    expect(actions('say')).toEqual([{ kind: 'say', slug, text: '', files: ['/mac/plan.txt'] }]);
    expect(composer().files).toEqual([]);
  });

  it('asks before it closes a session', async () => {
    const { get, actions, settle } = await shell();
    get('HomeScreen').onOpen(slug);
    await settle();
    get('ChatScreen').onMenu();
    get('ListSheet').items.at(-1).run();
    await settle();
    expect(actions('closeSession')).toEqual([]);
    get('ConfirmSheet').onYes();
    await settle();
    expect(actions('closeSession')).toEqual([{ kind: 'closeSession', slug }]);
    expect(get('HomeScreen')).toBeTruthy();
  });

  it('marks a session that finished while the user was elsewhere, until it is opened', async () => {
    const { get, world, pass, settle } = await shell({ sessions: [session(slug, { state: 'working' })] });
    world.sessions = [session(slug)];
    await pass(4000);
    expect(rows(get)[0].fresh).toBe(true);
    get('HomeScreen').onOpen(slug);
    await settle();
    env.back!();
    expect(rows(get)[0].fresh).toBe(false);
  });

  it('answers what a chat of the window asks, in the chat, and never a request that was cut', async () => {
    let pending: any = { id: 'p1', title: 'Claude wants to run', text: 'rm x', cut: false, questions: [] };
    let n = 0;
    const { get, actions, requests, settle, pass } = await shell({ on: { chat: () => ({ type: 'done', data: { ...chatOf(), rev: String(++n), state: 'waiting', window: true, pending } }) } });
    get('HomeScreen').onOpen(slug);
    await settle();
    expect(get('ChatScreen')).toMatchObject({ ask: { id: 'p1', view: { full: 'rm x' }, block: null }, terminalHint: false });
    get('ChatScreen').onAnswer(true);
    get('ChatScreen').onAnswer(true);
    await settle();
    expect(actions('answer')).toEqual([{ kind: 'answer', slug, request: 'p1', allow: true }]);
    expect(answers(requests)).toEqual([]);
    pending = { ...pending, id: 'p2', cut: true };
    await pass(4000);
    expect(get('ChatScreen').ask.block).toBe('truncated');
    get('ChatScreen').onAnswer(true);
    await settle();
    expect(actions('answer')).toHaveLength(1);
    get('ChatScreen').onAnswer(false);
    await settle();
    expect(actions('answer')[1]).toMatchObject({ request: 'p2', allow: false });
  });

  it('changes the model and effort of a working chat of the window, and says when that waits', async () => {
    const models = { agent: 'claude', model: 'opus', effort: 'high', agents: [] };
    let waits: boolean | undefined = true;
    let applies: string | undefined;
    const { get, options, actions, settle } = await shell({ on: {
      chat: () => ({ type: 'done', data: { ...chatOf(), state: 'working', window: true, effort: 'high' } }),
      models: () => ({ type: 'done', data: models }), setModel: () => ({ type: 'done', data: { waits, applies } }),
    } });
    get('HomeScreen').onOpen(slug);
    await settle();
    expect(options().model).toMatchObject({ agent: 'claude', name: 'Opus 5.6', effort: 'high' });
    options().model.onPress();
    await settle();
    expect(await get('ModelSheet').load()).toEqual(models);
    expect(await get('ModelSheet').apply({ ...models, effort: 'low' }, models)).toContain('when the agent is done');
    [waits, applies] = [false, 'message'];
    expect(await get('ModelSheet').apply({ ...models, effort: 'low' }, models)).toBe('Saved. The new effort works from the next message.');
    applies = 'step';
    expect(await get('ModelSheet').apply({ ...models, model: 'haiku' }, models)).toBe('Saved. The new model works from the next step.');
    [waits, applies] = [undefined, undefined]; // an older Desk does not say
    expect(await get('ModelSheet').apply({ ...models, model: 'sonnet' }, models)).toBe('Changed.');
    expect(actions('setModel')).toEqual([
      { kind: 'setModel', slug, agent: 'claude', model: 'opus', effort: 'low' }, { kind: 'setModel', slug, agent: 'claude', model: 'opus', effort: 'low' },
      { kind: 'setModel', slug, agent: 'claude', model: 'haiku', effort: 'high' }, { kind: 'setModel', slug, agent: 'claude', model: 'sonnet', effort: 'high' },
    ]);
    const { apply, onClose } = get('ModelSheet');
    onClose();
    await settle();
    await apply(models, models); // answered after the sheet is gone
    expect(get('Toast').message).toBe('Changed.');
  });

  it('turns the lead on from the model sheet and says when it works', async () => {
    const { get, options, actions, settle } = await shell({ on: {
      chat: () => ({ type: 'done', data: { ...chatOf(), window: true } }), setManager: () => ({ type: 'done', data: {} }),
    } });
    get('HomeScreen').onOpen(slug);
    await settle();
    options().model.onPress();
    await settle();
    expect(await get('ModelSheet').setManager(true)).toBe('Manager mode is on. It works from the next message.');
    expect(actions('setManager')).toEqual([{ kind: 'setManager', slug, on: true }]);
  });

  it('changes Claude in a terminal by its own commands and shows the choice until Claude tells it', async () => {
    let told: any = { model: 'claude-opus-5-6', effort: 'high' };
    let n = 0;
    const { get, actions, settle, pass, options } = await shell({ on: { chat: () => ({ type: 'done', data: { ...chatOf(), ...told, rev: String(++n), state: 'working' } }) } });
    get('HomeScreen').onOpen(slug);
    await settle();
    options().model.onPress();
    await settle();
    const before = await get('ModelSheet').load();
    expect(before).toMatchObject({ agent: 'claude', model: 'opus', effort: 'high' });
    await get('ModelSheet').apply({ ...before, model: 'sonnet', effort: 'low' }, before);
    await pass(4000);
    expect(actions('say').map((a) => a.text)).toEqual(['/model sonnet', '/effort low']);
    expect(await get('ModelSheet').load()).toMatchObject({ model: 'sonnet', effort: 'low' });
    expect(options().model).toMatchObject({ name: 'Sonnet', effort: 'low' });
    told = { model: 'claude-sonnet-5-6', effort: 'medium' };
    await pass(4000);
    expect(options().model).toMatchObject({ name: 'Sonnet 5.6', effort: 'medium' });
  });

  it('shows a message once when the window has it, also in the queue', async () => {
    let queued: string[] = [];
    let n = 0;
    const { get, composer, settle, pass } = await shell({ on: {
      say: (a) => { queued = [a.text]; return { type: 'done', data: {} }; },
      chat: () => ({ type: 'done', data: { ...chatOf(), rev: String(++n), state: 'working', window: true, queued } }),
    } });
    get('HomeScreen').onOpen(slug);
    await settle();
    composer().onDraft('later');
    composer().onSend();
    await settle();
    await pass(4000);
    expect(get('ChatScreen').chat.waiting).toEqual(['later']);
  });
});

describe('what the message bar has like on the computer', () => {
  const inWindow = (more: any) => { let n = 0; return () => ({ type: 'done', data: { ...chatOf(), rev: String(++n), window: true, ...(typeof more === 'function' ? more() : more) } }); };

  it('changes the permission of a chat in the window; a terminal only shows it', async () => {
    let window = true;
    const { get, options, actions, settle, pass } = await shell({ on: { chat: () => inWindow({ window, permission: 'yolo' })() } });
    get('HomeScreen').onOpen(slug);
    await settle();
    options().permission.onPress();
    expect(get('PermissionSheet').value).toBe('yolo');
    get('PermissionSheet').onPick('read');
    await settle();
    expect(actions('setPermission')).toEqual([{ kind: 'setPermission', slug, permission: 'read' }]);
    expect(get('PermissionSheet')).toBeUndefined();
    window = false;
    await pass(4000);
    options().permission.onPress();
    expect(get('PermissionSheet').onPick).toBeUndefined();
  });

  it('leaves a line about what was allowed, and none when the computer refused it or an agent only asked', async () => {
    let pending: any = { id: 'p1', title: 'Allow?', text: 'pnpm\n  test', cut: false, questions: [] };
    let ok = true;
    const { get, settle, pass } = await shell({ on: { chat: inWindow(() => ({ state: 'waiting', pending })), answer: () => (ok ? { type: 'done', data: {} } : refuse('stale')) } });
    get('HomeScreen').onOpen(slug);
    await settle();
    const traces = () => get('ChatScreen').chat.traces.map((x: any) => [x.allow, x.what]);
    get('ChatScreen').onAnswer(true);
    await settle();
    expect(traces()).toEqual([[true, 'pnpm test']]);
    [pending, ok] = [{ ...pending, id: 'p2' }, false];
    await pass(4000);
    get('ChatScreen').onAnswer(false);
    await settle();
    [pending, ok] = [{ ...pending, id: 'p3', questions: [{ question: 'Which?', header: '', options: [], multi: false }] }, true];
    await pass(4000);
    get('ChatScreen').onAnswer(true, { 'Which?': 'Red' });
    await settle();
    expect(traces()).toHaveLength(1);
  });

  it('sends a quote with the next message, but leaves a command alone', async () => {
    const { get, composer, actions, settle } = await shell();
    get('HomeScreen').onOpen(slug);
    await settle();
    get('ChatScreen').onQuote('## Done\n\nThe rest');
    expect(composer().quote).toBe('Done');
    composer().onSend(); // nothing was written yet
    composer().onDraft('/compact');
    composer().onSend();
    await settle();
    get('ChatScreen').onQuote('Second');
    composer().onDraft('Why?');
    composer().onSend();
    await settle();
    expect(actions('say').map((a) => a.text)).toEqual(['/compact', '> Second\n\nWhy?']);
    expect(composer().quote).toBeUndefined();
  });

  it('gives a message its moment while the agent works, and forgets the choice after it', async () => {
    let queue: any[] = [{ id: 'old', text: 'later', mode: 'after' }];
    const { get, composer, actions, settle } = await shell({ on: {
      chat: inWindow(() => ({ state: 'working', queue })), say: (a) => { queue = [...queue, { id: 'new', text: a.text, mode: 'during' }]; return { type: 'done', data: {} }; },
    } });
    get('HomeScreen').onOpen(slug);
    await settle();
    composer().onDraft('later');
    const usual = composer().when.label;
    composer().when.onPress();
    get('WhenSheet').onPick('after');
    expect(get('WhenSheet')).toBeUndefined();
    expect(composer().when.label).not.toBe(usual);
    composer().onSend();
    await settle();
    expect(actions('queue')).toEqual([{ kind: 'queue', slug, id: 'new', mode: 'after' }]);
    expect(composer().when.label).toBe(usual);
    composer().onDraft('now');
    composer().onSend();
    await settle();
    expect(actions('queue')).toHaveLength(1);
  });

  it('offers no moment to an agent that is free, or to one in a terminal', async () => {
    let more: any = { state: 'idle', queue: [] };
    const { get, composer, settle, pass } = await shell({ on: { chat: inWindow(() => more) } });
    get('HomeScreen').onOpen(slug);
    await settle();
    expect(composer().when).toBeUndefined();
    more = { state: 'working', window: false };
    await pass(4000);
    expect(composer().when).toBeUndefined();
  });

  it('stops the agent, and says which account has nothing left and when it is back', async () => {
    const back = nowSec() + 3600;
    let more: any = { state: 'working' };
    const { get, actions, settle, pass } = await shell({ on: {
      chat: inWindow(() => more), usage: () => ({ type: 'done', data: { accounts: [{ agent: 'claude', windows: [{ label: '5h', usedPercent: 100, resetsAt: back }] }] } }),
    } });
    get('HomeScreen').onOpen(slug);
    await settle();
    get('ChatScreen').onStop();
    await settle();
    expect(actions('interrupt')).toEqual([{ kind: 'interrupt', slug }]);
    expect(get('ChatScreen').chat.limit).toBeNull();
    more = { state: 'idle', error: 'You have hit your usage limit.' };
    await pass(4000);
    expect(get('ChatScreen').chat.limit).toMatchObject({ agent: 'claude', until: back * 1000 });
    get('ChatScreen').onRetry();
    get('ChatScreen').onRetry(); // a double tap sends once
    await settle();
    expect(actions('say').map((a) => a.text)).toEqual(['Continue']);
    get('ChatScreen').onModel();
    expect(get('ModelSheet')).toBeTruthy();
  });

  it('copies through the phone and tells whether it worked', async () => {
    const { get, settle } = await shell();
    get('HomeScreen').onOpen(slug);
    await settle();
    expect(await get('ChatScreen').onCopy('answer')).toBe(true);
    expect(env.clipboard).toBe('answer');
  });

  it('says "always" only where the agent can take it', async () => {
    let pending: any = { id: 'p1', title: 'Allow?', text: 'pnpm test', cut: false, questions: [], always: 'Bash(pnpm test)' };
    const { get, actions, settle, pass } = await shell({ on: { chat: inWindow(() => ({ state: 'waiting', pending })) } });
    get('HomeScreen').onOpen(slug);
    await settle();
    expect(get('ChatScreen').ask.always).toBe('Bash(pnpm test)');
    get('ChatScreen').onAnswer(true, undefined, true);
    await settle();
    pending = { ...pending, id: 'p2', always: undefined };
    await pass(4000);
    get('ChatScreen').onAnswer(true, undefined, true);
    await settle();
    expect(actions('answer')).toEqual([{ kind: 'answer', slug, request: 'p1', allow: true, always: true }, { kind: 'answer', slug, request: 'p2', allow: true }]);
  });

  it('takes what is written under one question as the answer to it', async () => {
    const pending = { id: 'p1', title: '', text: '', cut: false, questions: [{ question: 'Which colour?', header: '', options: ['Red'], multi: false }] };
    const { get, composer, actions, settle } = await shell({ on: { chat: inWindow({ state: 'waiting', pending }) } });
    get('HomeScreen').onOpen(slug);
    await settle();
    composer().onDraft('Green');
    composer().onSend();
    await settle();
    expect(actions('answer')).toEqual([{ kind: 'answer', slug, request: 'p1', allow: true, answers: { 'Which colour?': 'Green' } }]);
    expect(actions('say')).toEqual([]);
    expect(composer().draft).toBe('');
  });

  it('shows the queue once, changes when a message goes, and takes it back to be edited', async () => {
    let queue: any[] = [{ id: 'q1', text: 'Then the tests', mode: 'after' }, { id: 'q2', text: 'gone', mode: 'now', state: 'sent' }];
    const { get, composer, actions, settle, pass } = await shell({ on: {
      chat: inWindow(() => ({ state: 'working', queued: ['Then the tests'], queue })), queue: () => ({ type: 'done', data: { text: 'Then all the tests' } }),
    } });
    get('HomeScreen').onOpen(slug);
    await settle();
    const list = () => get('ChatScreen').queue?.props.children ?? [];
    const lines = () => [list()].flat(3);
    expect(lines().map((l: any) => l.props.item.id)).toEqual(['q1']);
    expect(get('ChatScreen').chat.waiting).toEqual([]);
    lines()[0].props.onOpen();
    get('QueueSheet').onPick('during');
    await settle();
    expect([actions('queue').at(-1), get('QueueSheet')]).toEqual([{ kind: 'queue', slug, id: 'q1', mode: 'during' }, undefined]);
    composer().onDraft('and more');
    lines()[0].props.onOpen();
    get('QueueSheet').onFix();
    await settle();
    expect(actions('queue').at(-1)).toMatchObject({ mode: 'remove' });
    expect(composer().draft).toBe('Then all the tests\nand more');
    // Sent in the meantime: there is nothing left to change.
    lines()[0].props.onOpen();
    expect(get('QueueSheet')).toBeTruthy();
    queue = [];
    await pass(4000);
    expect(get('QueueSheet')).toBeUndefined();
  });

  it('keeps composer available offline for queuing while showing the offline strip with wake', async () => {
    const { get, world, pass } = await shell();
    get('HomeScreen').onOpen(slug);
    await pass(1000);
    world.down = true;
    await pass(12_000);
    const { composer, offlineBanner, chat } = get('ChatScreen');
    expect([composer.type, composer.props.offline, chat.busy]).toEqual(['Composer', true, false]);
    const strip = [offlineBanner?.props?.children].flat(3).find((x: any) => x?.type === 'OfflineConnStrip');
    expect(strip?.type).toBe('OfflineConnStrip');
    expect(typeof strip?.props?.onWake).toBe('function');
  });
});

describe('mockups', () => {
  const mockup = (more = {}) => ({ id: 'm1', title: 'Cart', project: 'shop', agent: 'claude', slug, at: 1, versions: [{ n: 1, at: 1 }, { n: 2, at: 2 }], verdict: null, note: '', ...more });

  it('shows in a conversation only its own mockups that wait, and leads to the decision', async () => {
    const list = [mockup(), mockup({ id: 'm2', verdict: 'accepted' }), mockup({ id: 'm3', slug: 'second' })];
    const { get, settle } = await shell({ on: { mockups: () => ({ type: 'done', data: { mockups: list } }) } });
    get('HomeScreen').onOpen(slug);
    await settle();
    const made = [get('ChatScreen').made.props.children].flat(3);
    expect(made.map((x: any) => x.props.mockup.id)).toEqual(['m1']);
    made[0].props.onOpen();
    await settle();
    expect(get('MockupScreen').mockup.id).toBe('m1');
  });

  it('counts what waits for a decision, and sends the decision about the shown version', async () => {
    let list = [mockup(), mockup({ id: 'm2', verdict: 'accepted' })];
    const { get, actions, settle } = await shell({ on: { mockups: () => ({ type: 'done', data: { mockups: list } }), mockup: () => ({ type: 'done', data: { data: '<p>', next: null, size: 3 } }) } });
    expect([get('Tabs').toReview, get('HomeScreen').toReview]).toEqual([1, 1]);
    get('HomeScreen').onMockups();
    await settle();
    expect(await get('MockupsScreen').read('m1', 2, 0)).toEqual({ data: '<p>', next: null, size: 3 });
    get('MockupsScreen').onOpen('m1');
    await settle();
    expect(get('Tabs')).toBeUndefined();
    list = [mockup({ verdict: 'changes', note: 'Bigger' }), list[1]];
    expect(await get('MockupScreen').onDecide(2, 'changes', 'Bigger')).toBe(true);
    await settle();
    expect(actions('decideMockup')).toEqual([{ kind: 'decideMockup', id: 'm1', version: 2, verdict: 'changes', note: 'Bigger' }]);
    expect(get('MockupScreen').mockup).toMatchObject({ verdict: 'changes', note: 'Bigger' });
    get('MockupScreen').onChat();
    await settle();
    expect(get('ChatScreen').chat.title).toBe(slug);
    get('ChatScreen').onBack();
    await settle();
    list = [];
    expect(get('MockupScreen')).toBeTruthy();
  });

  it('keeps the note when the decision did not arrive', async () => {
    const { get, settle } = await shell({ on: { mockups: () => ({ type: 'done', data: { mockups: [mockup({ slug: null })] } }), decideMockup: () => refuse('forbidden') } });
    get('Tabs').onOpen('mockups');
    await settle();
    get('MockupsScreen').onOpen('m1');
    await settle();
    expect(get('MockupScreen').onChat).toBeUndefined();
    expect(await get('MockupScreen').onDecide(2, 'accepted')).toBe(false);
    await settle();
    expect(get('MockupScreen').mockup.verdict).toBeNull();
    expect(get('Toast').message).toContain('does not have this right');
  });
});

describe('places', () => {
  it('has the same tree in Sessions, with a menu of each project', async () => {
    const project = { path: '/shop', name: 'shop', color: '#fff', group: null };
    const { get, settle } = await shell({ on: { overview: () => ({ type: 'done', data: { sessions: [session(slug, { project, branch: 'main' })], owner: 'Ala', places: [{ ...project, branches: [{ name: 'main', main: true }, { name: 'next', main: false }] }] } }) } });
    expect(get('HomeScreen').greeting).toMatch(/, Ala$/);
    get('Tabs').onOpen('sessions');
    await settle();
    const { places, onProject } = get('SessionsScreen');
    expect(places.map((p: any) => p.branches.map((b: any) => [b.name, b.rows.length]))).toEqual([[['main', 1], ['next', 0]]]);
    onProject(places[0]);
    item(get, 'New session').run();
    expect(get('NewSessionSheet').place).toBe('/shop');
    get('NewSessionSheet').onClose();
    get('SessionsScreen').onProject(places[0]);
    item(get, 'Files and preview').run();
    await settle();
    expect([get('FilesScreen').trail, get('Tabs').tab]).toEqual([[{ path: '/shop' }], 'sessions']);
  });

  it('finds a session, and reviews what its agent changed', async () => {
    const turns = [{ user: 'a', started: 1, ended: 2, blocks: [], files: [{ path: '/a.ts', added: 1, removed: 0, lines: [] }] }];
    const { get, settle, more } = await shell({ sessions: [session(slug), session('second')], on: { chat: () => ({ type: 'done', data: { ...chatOf(), turns } }) } });
    await more('search');
    get('SearchScreen').onQuery('SECOND');
    expect(get('SearchScreen').sessions.map((r: any) => r.session.slug)).toEqual(['second']);
    expect(get('Tabs').tab).toBeNull();
    await more('review');
    get('ReviewScreen').onOpen('second');
    await settle();
    expect(get('ChangesScreen')).toMatchObject({ title: 'second', files: [{ path: '/a.ts' }] });
  });

  it('changes the theme', async () => {
    const { get, settle, more } = await shell();
    await more('theme');
    item(get, 'Paper').run();
    await settle();
    expect([env.looks, get('ListSheet')]).toEqual([['light'], undefined]);
  });

  it('leads "Back" from every place to Start before it leaves the app', async () => {
    const { get, settle, more } = await shell();
    await more('bots');
    get('BotsScreen').onTeam();
    await settle();
    for (const seen of ['BotsScreen', 'MoreScreen', 'HomeScreen']) {
      expect(env.back!()).toBe(true);
      await settle();
      expect(get(seen), seen).toBeTruthy();
    }
    expect(env.back!()).toBe(false);
  });
});

describe('conversations without a project, bots and Dot', () => {
  const form = { name: 'Fixer', prompt: 'Fix', avatar: 'bot-blob-blue', agent: 'claude', model: '', effort: '', accountId: '', permission: 'yolo', projectPath: '', when: { kind: 'manual' }, replies: 'phone', emailTo: '', fallback: '' };
  const bot = { id: 'b1', name: 'Fixer', avatar: 'bot-blob-blue', agent: 'claude', last: null, schedule: 'Every day at 7:00', paused: false, state: 'idle', routines: ['Every day at 7:00'], form };
  const bots = { bots: () => ({ type: 'done', data: { bots: [bot], dot: { id: 'd1', name: 'Dot', connected: true } } }) };

  it('starts a conversation with the chosen agent and goes on in it', async () => {
    const { get, composer, options, actions, settle } = await shell({ on: {
      overview: () => ({ type: 'done', data: { sessions: [], permission: 'yolo' } }),
      talks: () => ({ type: 'done', data: { talks: [{ id: 'talk:1', title: 'Dinner', agent: 'codex', at: 1, state: 'idle', said: 'Soup', project: '', canDelete: true }] } }),
      newTalk: () => ({ type: 'done', data: { id: 'talk:2' } }),
      botChoices: () => ({ type: 'done', data: { agents: [{ id: 'codex', name: 'Codex', models: [{ id: 'gpt', name: 'GPT', efforts: ['low', 'high'] }] }] } }),
    } });
    get('HomeScreen').onTalks();
    await settle();
    expect(get('TalksScreen')).toMatchObject({ count: 1, talks: [{ title: 'Dinner', line: 'Codex, Soup' }] });
    get('TalksScreen').onQuery('zzz');
    expect(get('TalksScreen')).toMatchObject({ count: 1, talks: [] });
    get('TalksScreen').onNew();
    await settle();
    expect(actions('chat')).toEqual([]);
    expect(get('ChatScreen').chat.hello).toBeTruthy();
    options().model.onPress();
    const from = await get('ModelSheet').load();
    expect(from).toMatchObject({ agent: '', agents: [{ id: 'codex', models: [{ efforts: ['low', 'high'] }] }] });
    await get('ModelSheet').apply({ ...from, agent: 'codex', model: 'gpt', effort: 'low' }, from);
    await settle();
    expect(get('ModelSheet')).toBeTruthy(); // stays open for the next choice
    get('ModelSheet').onClose();
    expect(options().model).toMatchObject({ agent: 'codex', name: 'GPT', effort: 'low' });
    expect(options().permission.value).toBe('yolo');
    options().permission.onPress();
    get('PermissionSheet').onPick('ask');
    composer().onDraft('Hi');
    composer().onSend();
    await settle();
    expect(actions('setPermission')).toEqual([]);
    expect(actions('newTalk')).toEqual([{ kind: 'newTalk', text: 'Hi', files: [], permission: 'ask', agent: 'codex', model: 'gpt', effort: 'low' }]);
    expect(actions('chat')[0].slug).toBe('talk:2');
    composer().onDraft('More');
    composer().onSend();
    await settle();
    expect(actions('say')).toEqual([{ kind: 'say', slug: 'talk:2', text: 'More', files: [] }]);
  });

  describe('the conversations held by voice', () => {
    const w = words('en');
    const written = { id: 'talk:1', title: 'Dinner', agent: 'codex', at: 1, state: 'idle', said: 'Soup', project: '', canDelete: true };
    const row = (id: string, more = {}) => ({ id, title: 'What is this error?', agent: 'claude', at: Date.now(), state: 'idle', said: 'No permission.', byMe: false, ...more });
    const openVoice = async (s: Awaited<ReturnType<typeof shell>>) => { s.get('Tabs').onOpen('talks'); await s.settle(); s.get('TalksScreen').onView('voice'); await s.settle(); };
    const ids = (days: any[]) => days.flatMap((d) => d.rows.map((r: any) => r.talk.id));

    it('have a list of their own, asked for only while it is seen', async () => {
      const talks = (a: any) => ({ type: 'done', data: { talks: [written], ...(a.voice && { voice: [row('talk:fn'), row('talk:live', { title: '', screen: true, ms: 360_000, actions: 14 })] }) } });
      const s = await shell({ on: { talks, chat: (a) => ({ type: 'done', data: { ...chatOf(), window: true, voice: a.slug === 'talk:live' ? 'screen' : 'talk' } }), say: () => ({ type: 'done', data: {} }), deleteTalk: () => ({ type: 'done', data: {} }) } });
      s.get('Tabs').onOpen('talks');
      await s.settle();
      expect(s.actions('talks').some((a) => a.voice)).toBe(false);
      expect(s.get('TalksScreen')).toMatchObject({ view: 'talks', count: 1, talks: [{ title: 'Dinner' }], days: [] });
      await openVoice(s);
      expect(ids(s.get('TalksScreen').days)).toEqual(['talk:fn', 'talk:live']);
      expect(s.get('TalksScreen')).toMatchObject({ count: 2, talks: [{ talk: { id: 'talk:1' } }] });

      // A question asked with Fn goes on in writing.
      s.get('TalksScreen').onOpen('talk:fn');
      await s.settle();
      expect(s.get('ChatScreen').chat.title).toBe('What is this error?');
      s.composer().onDraft('And now?');
      s.composer().onSend();
      await s.settle();
      expect(s.actions('say')).toEqual([{ kind: 'say', slug: 'talk:fn', text: 'And now?', files: [] }]);

      // Live Screen is only read, and what can be done with it is to take it off the list.
      s.get('ChatScreen').onBack();
      s.get('TalksScreen').onOpen('talk:live');
      await s.settle();
      expect(s.get('ChatScreen')).toMatchObject({ chat: { title: w.voice.untitled }, onQuote: undefined, onStop: undefined, onModel: undefined });
      expect(s.composer()).toEqual({ text: w.voice.onlyRead });
      s.get('ChatScreen').onMenu();
      expect(s.get('ListSheet').items.map((i: any) => i.name)).not.toContain(w.rename);
      item(s.get, w.deleteTalk).run();
      expect(s.get('ConfirmSheet').text).toBe(w.voice.deleteText);
      s.get('ConfirmSheet').onYes();
      await s.settle();
      expect(s.actions('deleteTalk')).toEqual([{ kind: 'deleteTalk', id: 'talk:live' }]);
    });

    it('say that the computer needs a newer Desk when it knows no such list', async () => {
      const s = await shell({ on: { talks: () => ({ type: 'done', data: { talks: [written] } }) } });
      await openVoice(s);
      expect(s.get('TalksScreen')).toMatchObject({ view: 'voice', count: 0, days: [], message: w.oldDesk });
      s.get('TalksScreen').onView('talks');
      await s.settle();
      expect(s.get('TalksScreen')).toMatchObject({ count: 1, message: null, talks: [{ title: 'Dinner' }] });
    });
  });

  it('offers no permission for a new conversation that an older Desk would not listen to', async () => {
    const { get, composer, options, actions, settle } = await shell({ on: { newTalk: () => ({ type: 'done', data: { id: 'talk:2' } }) } });
    get('HomeScreen').onTalks();
    await settle();
    get('TalksScreen').onNew();
    await settle();
    expect(options().permission).toBeUndefined();
    composer().onDraft('Hi');
    composer().onSend();
    await settle();
    expect(actions('newTalk')).toEqual([{ kind: 'newTalk', text: 'Hi', files: [] }]);
  });

  it('writes to a bot, the team and Dot', async () => {
    const { get, composer, options, actions, settle, more } = await shell({ on: bots });
    await more('bots');
    for (const [go, files, stops] of [
      [() => get('BotsScreen').onOpen(bot), true, true], [() => get('BotsScreen').onTeam(), false, true], [() => get('BotsScreen').onDot(), false, false],
    ] as const) {
      go();
      await settle();
      // The computer takes no files for many at once, and cannot stop Dot.
      expect([!!options().onAttach, !!options().model, !!get('ChatScreen').onStop]).toEqual([files, files, stops]);
      get('OptionsSheet').onClose();
      composer().onDraft('Hello');
      composer().onSend();
      await settle();
      get('ChatScreen').onBack();
      await settle();
    }
    expect(actions('say').map((a) => a.slug)).toEqual(['bot:b1', 'team:', 'dot:d1']);
  });

  it('the first screen has what waits and the call, and a bot opens from its list', async () => {
    const { get, settle, more } = await shell({ on: bots, sessions: [session('one', { state: 'waiting' }), session('two')] });
    await settle();
    expect(get('HomeScreen').waits.map((x: any) => x.slug)).toEqual(['one']);
    get('HomeScreen').onVoice();
    await settle();
    expect(get('CallScreen')).toBeTruthy();
    get('CallScreen').call.end();
    await settle();
    expect(get('CallScreen')).toBeUndefined();
    await more('bots');
    get('BotsScreen').onOpen(get('BotsScreen').data.bots[0]);
    await settle();
    expect(get('ChatScreen').chat).toMatchObject({ title: 'Fixer', bot: { id: 'b1' } });
  });

  it('creates a bot, opens its chat, and deletes it only after a yes', async () => {
    const { get, options, actions, settle, more } = await shell({ on: { ...bots, saveBot: () => ({ type: 'done', data: { id: 'b1', form } }) } });
    await more('bots');
    get('BotsScreen').onNew();
    await settle();
    expect(get('BotFormSheet').id).toBeUndefined();
    expect(get('BotsScreen')).toBeTruthy(); // the list stays under it
    get('BotFormSheet').onSaved('b1', form);
    await settle();
    expect(get('BotFormSheet')).toBeUndefined();
    expect(get('ChatScreen').chat.title).toBe('Fixer');
    expect(options().schedule).toBe('Every day at 7:00');
    get('ChatScreen').onMenu();
    get('ListSheet').items.at(-1).run();
    await settle();
    expect(actions('deleteBot')).toEqual([]);
    get('ConfirmSheet').onYes();
    await settle();
    expect(actions('deleteBot')).toEqual([{ kind: 'deleteBot', id: 'b1' }]);
    expect(get('BotsScreen')).toBeTruthy();
  });

  it('shows the last run of the bot in its chat, and runs it or asks about it from there', async () => {
    const run = { id: 'r1', status: 'ok', trigger: 'Schedule', started: 5, ended: 9, summary: '## Pilne\n- **A.**', title: '1 urgent case', notes: [] };
    const { get, actions, settle, more } = await shell({ on: { ...bots, botRun: () => ({ type: 'done', data: { run } }) } });
    await more('bots');
    get('BotsScreen').onOpen(get('BotsScreen').data.bots[0]);
    await settle();
    expect(actions('botRun')).toEqual([{ kind: 'botRun', id: 'b1' }]);
    const shown = get('ChatScreen').run;
    expect(shown.at).toBe(5);
    expect(shown.card.props.run).toEqual(run);
    shown.card.props.onRun();
    shown.card.props.onDiscuss('About A');
    await settle();
    expect(actions('runBot')).toEqual([{ kind: 'runBot', id: 'b1' }]);
    expect(actions('say')).toEqual([{ kind: 'say', slug: 'bot:b1', text: 'About A', files: [], quote: true }]);
  });

  it('keeps the card of the open bot when the answer for another one comes late', async () => {
    const run = (id: string) => ({ id, status: 'ok', trigger: 'Schedule', started: 5, ended: 9, summary: 'x', title: id, notes: [] });
    const two = { bots: () => ({ type: 'done', data: { bots: [bot, { ...bot, id: 'b2' }] } }) };
    let late = (_: unknown) => {};
    const botRun = (a: any) => (a.id === 'b1' ? new Promise((done) => { late = done; }) : { type: 'done', data: { run: run('r2') } });
    const { get, settle, more } = await shell({ on: { ...two, botRun } });
    await more('bots');
    get('BotsScreen').onOpen(get('BotsScreen').data.bots[0]);
    await settle();
    get('ChatScreen').onBack();
    await settle();
    get('BotsScreen').onOpen(get('BotsScreen').data.bots[1]);
    await settle();
    late({ type: 'done', data: { run: run('r1') } });
    await settle();
    expect(get('ChatScreen').run.card.props.run.id).toBe('r2');
  });

  it('only runs the bots of an older Desk', async () => {
    const { get, more } = await shell({ on: { bots: () => ({ type: 'done', data: { bots: [{ id: 'b1', name: 'Fixer', avatar: '', agent: 'claude', last: null }] } }) } });
    await more('bots');
    get('BotsScreen').onOpen(get('BotsScreen').data.bots[0]);
    expect(get('BotSheet').bot.id).toBe('b1');
  });
});

describe('the account of a conversation', () => {
  const accounts = [{ agent: 'claude', account: 'work', name: 'Work', windows: [] }, { agent: 'claude', account: 'spare', name: 'Spare', windows: [] }, { agent: 'codex', account: 'c', name: 'Codex', windows: [] }];
  const desk = (sessions: () => unknown[], more: World['on'] = {}): World['on'] => ({
    overview: () => ({ type: 'done', data: { sessions: sessions(), accounts: true, permission: 'ask' } }),
    usage: () => ({ type: 'done', data: { accounts } }),
    chatAccount: () => ({ type: 'done', data: { id: 'work', restarts: true } }),
    ...more,
  });
  const openFirst = async (s: Awaited<ReturnType<typeof shell>>) => {
    s.get('HomeScreen').onOpen(slug);
    await s.settle();
    s.get('ChatScreen').onMenu();
  };

  it('changes it from the menu of a session and goes on in the session that starts', async () => {
    let now = [session(slug)];
    const s = await shell({ on: desk(() => now, { setChatAccount: () => { now = [session('moved', { was: [slug] })]; return { type: 'done', data: { slug: 'moved' } }; } }) });
    await s.settle();
    s.get('HomeScreen').onOpen(slug);
    await s.settle();
    s.composer().onDraft('Half a sentence');
    s.get('ChatScreen').onMenu();
    item(s.get, 'Account').run();
    await s.settle();
    const sheet = s.get('AccountSheet');
    expect(await sheet.load()).toEqual({ accounts: accounts.slice(0, 2), current: { id: 'work', restarts: true } });
    await sheet.change(accounts[1]);
    await s.settle();
    expect(s.actions('setChatAccount')).toEqual([{ kind: 'setChatAccount', slug, account: 'spare' }]);
    expect(s.get('AccountSheet')).toBeUndefined();
    expect(s.actions('chat').at(-1).slug).toBe('moved');
    // What was being written goes along.
    expect(s.composer().draft).toBe('Half a sentence');
  });

  it('keeps the sheet and the session when the computer refuses', async () => {
    const s = await shell({ on: desk(() => [session(slug)], { setChatAccount: () => refuse('The agent is still working.') }) });
    await s.settle();
    await openFirst(s);
    item(s.get, 'Account').run();
    await s.settle();
    await expect(s.get('AccountSheet').change(accounts[1])).rejects.toThrow('The agent is still working.');
    await s.settle();
    expect(s.get('AccountSheet')).toBeTruthy();
    expect(s.actions('chat').at(-1).slug).toBe(slug);
  });

  it('follows a session whose account was changed on the computer', async () => {
    let now = [session(slug)];
    const s = await shell({ on: desk(() => now) });
    await s.settle();
    s.get('HomeScreen').onOpen(slug);
    await s.settle();
    now = [session('moved', { was: [slug] })];
    await s.pass(5000);
    expect(s.actions('chat').at(-1).slug).toBe('moved');
  });

  it('has no account to choose for another agent or with an older Desk', async () => {
    for (const on of [desk(() => [session(slug, { agent: 'codex' })]), {}]) {
      const s = await shell({ on });
      await s.settle();
      await openFirst(s);
      expect(s.get('ListSheet').items.map((i: any) => i.name)).not.toContain('Account');
      rt.unmount();
      rt = createRuntime();
    }
  });

  it('allows switching only the account on mobile for Codex when >1 Codex account exists', async () => {
    const multiCodex = [
      ...accounts,
      { agent: 'codex', account: 'codex-firma2', name: 'Codex Firma', windows: [] },
    ];
    const s = await shell({
      on: desk(() => [session(slug, { agent: 'codex' })], {
        usage: () => ({ type: 'done', data: { accounts: multiCodex } }),
        chatAccount: () => ({ type: 'done', data: { id: 'c', agent: 'codex' } }),
        setChatAccount: () => ({ type: 'done', data: { slug } }),
      }),
    });
    await s.settle();
    await openFirst(s);
    item(s.get, 'Account').run();
    await s.settle();
    const sheet = s.get('AccountSheet');
    expect(await sheet.load()).toEqual({
      accounts: multiCodex.filter((a) => a.agent === 'codex'),
      current: { id: 'c', agent: 'codex' },
    });
    await sheet.change(multiCodex[3]);
    await s.settle();
    expect(s.actions('setChatAccount')).toEqual([{ kind: 'setChatAccount', slug, account: 'codex-firma2' }]);
  });

  it('starts a new conversation on the account chosen beside the model', async () => {
    const s = await shell({ on: desk(() => [], { newTalk: () => ({ type: 'done', data: { id: 'talk:2' } }), chatAccount: () => ({ type: 'done', data: { id: 'work' } }) }) });
    await s.settle();
    s.get('HomeScreen').onTalks();
    await s.settle();
    s.get('TalksScreen').onNew();
    await s.settle();
    s.options().model.onPress();
    expect(await s.get('ModelSheet').account.read()).toBe('Work');
    s.get('ModelSheet').account.open();
    await s.settle();
    await s.get('AccountSheet').change(accounts[1]);
    await s.settle();
    s.options().model.onPress();
    expect(await s.get('ModelSheet').account.read()).toBe('Spare');
    s.get('ModelSheet').onClose();
    s.composer().onDraft('Hi');
    s.composer().onSend();
    await s.settle();
    expect(s.actions('setChatAccount')).toEqual([]);
    expect(s.actions('newTalk')).toEqual([{ kind: 'newTalk', text: 'Hi', files: [], account: 'spare' }]);
  });
});

describe('computer', () => {
  it('shows the screen, and in the remote control sends movements in one request at a time', async () => {
    let finish!: (v: unknown) => void;
    const { get, actions, settle, more } = await shell({ on: { input: () => new Promise((r) => { finish = r; }) } });
    await more('computer');
    expect(get('ComputerScreen').frame.uri).toBe('data:image/jpeg;base64,AA');
    get('ComputerScreen').onControl();
    await settle();
    const { onMove, onSend } = get('RemoteScreen');
    onMove(1, 1);
    onMove(2, 0);
    onMove(3, 0);
    onSend({ kind: 'click', double: false });
    await flush();
    expect(actions('input')).toEqual([{ kind: 'input', events: [{ kind: 'move', dx: 1, dy: 1 }] }]);
    finish({ type: 'done', data: {} });
    await flush();
    expect(actions('input')[1].events).toEqual([{ kind: 'move', dx: 5, dy: 0 }, { kind: 'click', double: false }]);
  });

  it('asks for no picture without the right to it, or while Desk is locked', async () => {
    for (const change of [{ rights: { ...rights, screen: false } }, { locked: true }, { seesScreen: false }]) {
      rt = createRuntime();
      const { get, actions, settle, world, more } = await shell();
      world.computer = { ...world.computer, ...change };
      await more('computer');
      await vi.advanceTimersByTimeAsync(4000);
      await settle();
      const before = actions('screen').length;
      expect(get('ComputerScreen').screenNote).toBeTruthy();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(actions('screen')).toHaveLength(before);
      rt.unmount();
    }
  });

  it('unlocks the computer only with the right to it and after the phone knows its owner', async () => {
    const { get, actions, settle, world, pass, more } = await shell();
    world.computer = { ...world.computer, screenLocked: true };
    await more('computer');
    await pass(4000);
    expect(get('ComputerScreen').screenNote).toContain('locked');
    get('ComputerScreen').onAct('unlock');
    await settle();
    expect(get('Toast').message).toContain('Remote and phone');

    world.computer = { ...world.computer, rights: { ...rights, unlock: true } };
    await pass(4000);
    get('ComputerScreen').onAct('unlock');
    await settle();
    env.known = false;
    expect(await get('UnlockSheet').onUnlock('tajne')).toBeTruthy();
    expect(actions('unlock')).toEqual([]);

    env.known = true;
    world.on.unlock = () => ({ type: 'error', code: 'action', message: 'wrong password' });
    expect(await get('UnlockSheet').onUnlock('zle')).toContain('wrong password');
    world.on.unlock = () => { world.computer = { ...world.computer, screenLocked: false }; return { type: 'done', data: {} }; };
    expect(await get('UnlockSheet').onUnlock('tajne')).toBe('');
    await settle();
    expect(actions('unlock').at(-1)).toEqual({ kind: 'unlock', password: 'tajne' });
    expect(get('ComputerScreen').screenNote).toBeNull();
  });

  it('asks for a sharper picture only while it is zoomed', async () => {
    const { get, actions, settle, pass, more } = await shell();
    await more('computer');
    get('ComputerScreen').onControl();
    await settle();
    get('RemoteScreen').onSharp(true);
    await pass(200);
    expect(actions('screen').at(-1).width).toBe(1920);
    get('RemoteScreen').onSharp(false);
    await pass(200);
    expect(actions('screen').at(-1).width).toBe(1280);
  });

  it('puts to sleep only after a yes, then wakes the known network cards', async () => {
    const { get, actions, settle, world, pass, more } = await shell();
    await more('computer');
    get('ComputerScreen').onAct('sleep');
    await settle();
    expect(actions('power')).toEqual([]);
    world.down = true;
    world.on.power = () => { world.down = true; return { type: 'done', data: {} }; };
    world.down = false;
    get('ConfirmSheet').onYes();
    await settle();
    expect(actions('power')).toEqual([{ kind: 'power', act: 'sleep' }]);
    expect(get('AsleepScreen')).toMatchObject({ name: 'Mac', slept: true, canWake: true });
    get('AsleepScreen').onWake();
    await settle();
    expect(env.wakes).toEqual([['aa', ['192.168.1.255', '192.168.1.5']]]);
    expect(get('AsleepScreen').waking).toBe(true);
    world.down = false;
    await pass(5000);
    expect(get('ComputerScreen').computer.name).toBe('Mac');
  });

  it('says that the computer is silent long before the connection gives up', async () => {
    const { world, get, pass } = await shell();
    expect(get('HomeScreen')).toMatchObject({ online: true, banner: null });
    const never = () => new Promise<never>(() => {});
    for (const kind of ['computer', 'overview', 'usage', 'talks', 'mockups', 'bots', 'inbox', 'swarms']) world.on[kind] = never;
    await pass(10_000);
    expect(get('HomeScreen').online).toBe(true);
    await pass(25_000);
    expect(get('HomeScreen')).toMatchObject({ online: false, banner: { props: { name: 'Mac' } } });
  });

  it('does not pile up questions about approvals for a computer that is silent', async () => {
    const { transport } = (await shell()).all;
    let answer = (_: never[]) => {};
    const asked = vi.spyOn(transport, 'listPermissions').mockImplementation(() => new Promise((done) => { answer = done; }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveBeenCalledTimes(1);
    answer([]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('knows a sleeping computer after a fresh start and says when waking did not help', async () => {
    env.store.set('desk2.computer.fixture', JSON.stringify({ name: 'Mac', network: [{ mac: 'aa', ip: '1.1.1.1', broadcast: '1.1.1.255' }], seen: 1, slept: false }));
    const { get, settle, pass, more } = await shell({ down: true });
    expect(get('HomeScreen')).toMatchObject({ online: false, banner: { props: { name: 'Mac', canWake: true } } });
    await more('remote'); // no screen to control: the page of the computer has the way to wake it
    expect(get('AsleepScreen')).toMatchObject({ name: 'Mac', slept: false, waking: false, onSessions: undefined });
    get('AsleepScreen').onWake();
    await settle();
    expect(get('AsleepScreen').waking).toBe(true);
    await pass(46_000);
    expect(get('AsleepScreen')).toMatchObject({ waking: false, failed: true });
  });

  it('can only take rights away', async () => {
    const { get, requests, settle, more, all } = await shell();
    await more('access');
    const less = { ...rights, screen: false };
    expect(get('RemoteAccessScreen')).toMatchObject({ rights, computer: 'Mac' });
    get('RemoteAccessScreen').onChange(less);
    await settle();
    expect(requests.find((r) => r.type === 'keepRights')).toEqual({ type: 'keepRights', rights: less });
    expect(get('RemoteAccessScreen').rights).toEqual(less);
    get('RemoteAccessScreen').onDisconnect();
    expect(all.disconnect).not.toHaveBeenCalled();
    get('ConfirmSheet').onYes();
    await settle();
    expect(all.disconnect).toHaveBeenCalledTimes(1);
  });

  /** The computer on the screen and a second one, whose requests are kept apart. */
  async function two(change: Partial<World> = {}, props: Record<string, unknown> = {}) {
    const { IrohTransport } = await import('./irohTransport');
    const there: any[] = [];
    const wants = { id: 'there-1', title: 'Run?', text: 'pnpm import', cut: false, always: null, questions: [] };
    let answer: () => unknown = () => ({ type: 'done', data: {} });
    let asks = true;
    const second = new IrohTransport({
      connect: async () => 2, close: async () => { there.push({ type: 'closed' }); },
      request: async (_: number, raw: string) => {
        const r = JSON.parse(raw);
        there.push(r);
        const data: Record<string, unknown> = { overview: { sessions: [session(slug, { state: asks ? 'waiting' : 'idle', ...(asks && { ask: wants }) })] }, computer: { name: 'PC', os: 'windows', network: [] }, talks: { talks: [] }, swarms: { runs: [] } };
        if (r.type === 'listPermissions') return JSON.stringify({ type: 'permissions', requests: [] });
        if (!r.action) return JSON.stringify(r.type === 'pendingCalls' ? { type: 'pendingCalls', calls: [] } : { type: 'callEnded' });
        return JSON.stringify(r.action.kind === 'answer' ? answer() : { type: 'done', data: data[r.action.kind] });
      },
    } as any, 'key', { node: 'pc', relay: null, addrs: [] });
    const { transport } = await makeFirst();
    const choose = vi.fn(async () => {});
    const wish = { current: null as any };
    const s = await shell(change, { computers: [{ host: { node: 'fixture' }, transport }, { host: { node: 'pc' }, transport: second }], choose, wish, ...props });
    return { ...s, there, choose, wish, refuse: (code: string) => { answer = () => refuse(code); }, settled: () => { asks = false; } };
  }
  const makeFirst = async () => ({ transport: { host: { node: 'fixture' } } });

  it('distinguishes identically named computers when selecting a background task to stop', async () => {
    const s = await two({ computer: { name: 'PC', os: 'macos', network: [], rights } });
    await s.pass(0);
    await s.more('background');
    const screen = s.get('BackgroundScreen');
    expect(screen.transport.host.node).toBe(screen.node);
    expect(screen.computer).toBe('1 · PC');
    screen.banner.props.onPress();
    const picker = s.get('ComputersSheet');
    expect(picker.list.map((pc: any) => pc.name)).toEqual([screen.computer, '2 · PC']);
    picker.onPick('pc');
    expect(s.choose).toHaveBeenCalledWith('pc');
    expect(s.wish.current).toEqual({ node: 'pc', open: 'background' });
  });

  it('puts what waits on every computer in one list, and an answer goes only to the one that asked', async () => {
    const ask1 = { id: 'here-1', title: 'Run?', text: 'npm run deploy', cut: false, always: null, questions: [] };
    // The same slug on both computers: the name alone must never decide where an answer goes.
    const s = await two({ sessions: [session(slug, { state: 'waiting', ask: ask1 })] });
    await s.pass(0);
    const waits = s.get('HomeScreen').waits;
    expect(waits.map((x: any) => [x.from.node, x.slug, x.request])).toEqual([['fixture', slug, 'here-1'], ['pc', slug, 'there-1']]);
    expect(s.get('Tabs').waiting).toBe(2);
    s.get('HomeScreen').onAllow(waits[1]);
    await s.settle();
    expect(s.there.filter((r) => r.action?.kind === 'answer').map((r) => r.action)).toEqual([{ kind: 'answer', slug, request: 'there-1', allow: true }]);
    expect(s.actions('answer')).toEqual([]);
    s.get('HomeScreen').onReject(waits[0]);
    await s.settle();
    expect(s.actions('answer')).toEqual([{ kind: 'answer', slug, request: 'here-1', allow: false }]);
    expect(s.there.filter((r) => r.action?.kind === 'answer')).toHaveLength(1);
  });

  it('says it when the other computer has settled the request in the meantime', async () => {
    const s = await two();
    await s.pass(0);
    s.refuse('stale');
    s.get('HomeScreen').onAllow(s.get('HomeScreen').waits.at(-1));
    await s.settle();
    expect(s.get('Toast').message).toBe('approvalStale');
  });

  it('over an open conversation another computer only asks, and opening it changes the computer first', async () => {
    const s = await two();
    await s.pass(0);
    s.get('HomeScreen').onOpen(slug);
    await s.settle();
    expect(s.get('ChatScreen').computer).toBe('Mac');
    s.get('ChatScreen').strip.props.onOpen();
    await s.settle();
    s.get('OtherAskSheet').onOpen();
    expect(s.choose).toHaveBeenCalledWith('pc');
    expect(s.wish.current).toEqual({ node: 'pc', open: { session: slug, agent: 'claude' } });
    await s.settle();
    expect(s.actions('answer')).toEqual([]);
  });

  it('a notification leads to the computer it is from, and one from a computer that has left leads nowhere', async () => {
    const s = await two();
    await s.pass(0);
    env.link!({ url: 'desk://notifications?pc=pc&kind=desk-approval' });
    await s.settle();
    expect(s.get('OtherAskSheet').wait).toMatchObject({ request: 'there-1', from: { node: 'pc', name: 'PC' } });
    s.get('OtherAskSheet').onAnswer(false);
    await s.settle();
    expect(s.there.filter((r) => r.action?.kind === 'answer').map((r) => r.action)).toEqual([{ kind: 'answer', slug, request: 'there-1', allow: false }]);
    expect(s.actions('answer')).toEqual([]);

    // The same slug lives on both computers: only the link says which conversation it is.
    env.link!({ url: `desk://open?chat=${slug}&pc=pc&kind=desk-missed-call` });
    expect(s.wish.current).toEqual({ node: 'pc', open: { session: slug } });
    s.choose.mockClear();
    env.link!({ url: 'desk://notifications?pc=gone&kind=desk-approval' });
    env.tags = { aa: 'pc' };
    env.onDecision!({ type: 'open', reason: 'tap', from: 'bb', what: 'finished' }, {});
    await s.settle();
    expect(s.choose).not.toHaveBeenCalled();
    env.onDecision!({ type: 'open', reason: 'tap', from: 'aa', what: 'finished' }, {});
    await s.settle();
    expect(s.wish.current).toEqual({ node: 'pc', open: 'notifications' });
  });

  it('keeps voice conversations on the selected computer and names it when opening and deleting', async () => {
    const w = words('en');
    const row = { id: 'talk:fn', title: 'Check build', agent: 'claude', at: Date.now(), state: 'idle', said: 'Passing.', byMe: false };
    const s = await two({
      on: {
        talks: (a: any) => ({ type: 'done', data: { talks: [], ...(a.voice && { voice: [row] }) } }),
        chat: () => ({ type: 'done', data: { ...chatOf(), window: true, voice: 'talk' } }),
        deleteTalk: () => ({ type: 'done', data: {} }),
      },
    });
    await s.pass(0);
    s.get('Tabs').onOpen('talks');
    await s.settle();
    s.get('TalksScreen').onView('voice');
    await s.settle();
    expect(s.get('TalksScreen').days[0].rows[0].talk.id).toBe('talk:fn');
    s.get('TalksScreen').onOpen('talk:fn');
    await s.settle();
    expect(s.get('ChatScreen').computer).toBe('Mac');
    s.get('ChatScreen').onMenu();
    item(s.get, w.deleteTalk).run();
    expect(s.get('ConfirmSheet').text).toBe(w.voice.deleteOn('Mac'));
    s.get('ConfirmSheet').onYes();
    await s.settle();
    expect(s.actions('deleteTalk')).toEqual([{ kind: 'deleteTalk', id: 'talk:fn' }]);
    expect(s.there.filter((r) => r.action?.kind === 'deleteTalk')).toEqual([]);
  });

  it('asks before deleting a swiped talk or closing a swiped session, resets on cancel, and targets only the selected computer', async () => {
    const w = words('en');
    const can = { id: 'talk:1', title: 'Dinner', agent: 'claude', at: Date.now(), state: 'idle', said: 'Soup', project: '', canDelete: true };
    const no = { id: 'talk:2', title: 'Agent record', agent: 'claude', at: Date.now(), state: 'idle', said: 'Hi', project: '', canDelete: false };
    const s = await two({
      on: {
        talks: () => ({ type: 'done', data: { talks: [can, no] } }),
        deleteTalk: () => ({ type: 'done', data: {} }),
        closeSession: () => ({ type: 'done', data: {} }),
      },
    });
    await s.pass(0);

    // 1) Talks: swipe delete asks with the computer name; Cancel resets the row and sends nothing.
    s.get('Tabs').onOpen('talks');
    await s.settle();
    const resetTalk = vi.fn();
    s.get('TalksScreen').onDelete('talk:1', resetTalk);
    await s.settle();
    expect(s.get('ConfirmSheet')).toMatchObject({ title: w.deleteTalkAsk, text: w.deleteTalkOn('Mac'), yes: w.deleteTalk });
    s.get('ConfirmSheet').onClose();
    await s.settle();
    expect(resetTalk).toHaveBeenCalledOnce();
    expect(s.actions('deleteTalk')).toEqual([]);

    // Non-deletable talk (canDelete: false) does not open ConfirmSheet and resets immediately.
    const resetNo = vi.fn();
    s.get('TalksScreen').onDelete('talk:2', resetNo);
    await s.settle();
    expect(resetNo).toHaveBeenCalledOnce();
    expect(s.get('ConfirmSheet')).toBeUndefined();

    // Confirm sends deleteTalk only to the selected computer (never to the other one).
    s.get('TalksScreen').onDelete('talk:1', vi.fn());
    await s.settle();
    s.get('ConfirmSheet').onYes();
    await s.settle();
    expect(s.actions('deleteTalk')).toEqual([{ kind: 'deleteTalk', id: 'talk:1' }]);
    expect(s.there.filter((r) => r.action?.kind === 'deleteTalk')).toEqual([]);

    // 2) Sessions: swipe close asks with closeAsk + closeTextOn(name), cancels cleanly, confirms on selected computer only.
    s.get('Tabs').onOpen('sessions');
    await s.settle();
    const resetSession = vi.fn();
    s.get('SessionsScreen').onCloseSession(slug, resetSession);
    await s.settle();
    expect(s.get('ConfirmSheet')).toMatchObject({ title: w.closeAsk, text: w.closeTextOn('Mac'), yes: w.closeYes });
    s.get('ConfirmSheet').onClose();
    await s.settle();
    expect(resetSession).toHaveBeenCalledOnce();
    expect(s.actions('closeSession')).toEqual([]);

    s.get('SessionsScreen').onCloseSession(slug, vi.fn());
    await s.settle();
    s.get('ConfirmSheet').onYes();
    await s.settle();
    expect(s.actions('closeSession')).toEqual([{ kind: 'closeSession', slug }]);
    expect(s.there.filter((r) => r.action?.kind === 'closeSession')).toEqual([]);
  });

  it('shows the selected computer name and its own controls on the computer screen, and names it in inbox', async () => {
    const s = await two({ computer: { name: 'RawMac', os: 'macos', locked: false, battery: null, celsius: null, awake: false, seesScreen: true, controls: false, network: [], rights } });
    await s.pass(0);
    await s.more('notifications');
    expect(s.get('InboxScreen').from).toMatchObject({ node: 'fixture', name: 'RawMac' });
    s.get('InboxScreen').onBack();
    await s.settle();
    await s.more('computer');
    expect(s.get('ComputerScreen')).toMatchObject({ name: 'RawMac', screenNote: expect.any(String) });
    // Even if RemoteScreen is opened directly while controls is false, it names the computer and sends no input.
    s.get('ComputerScreen').onControl();
    await s.settle();
    expect(s.get('RemoteScreen')).toMatchObject({ computer: 'RawMac', error: expect.any(String) });
    s.get('RemoteScreen').onSend({ kind: 'click', double: false });
    await s.settle();
    expect(s.actions('input')).toEqual([]);
    expect(s.there.filter((r) => r.action?.kind === 'screen' || r.action?.kind === 'input')).toEqual([]);
  });

  it('hangs up on the other computers when the app leaves the screen', async () => {
    const s = await two();
    await s.pass(0);
    expect(s.there.some((r) => r.type === 'closed')).toBe(false);
    env.app.go('background');
    await s.settle();
    const asked = s.there.length;
    expect(s.there.at(-1)).toEqual({ type: 'closed' });
    await s.pass(120_000);
    expect(s.there).toHaveLength(asked);
  });

  it('keeps what was being written when another computer comes on the screen and back', async () => {
    const first = await shell();
    first.get('HomeScreen').onOpen(slug);
    await first.settle();
    first.composer().onDraft('half a sentence');
    await first.settle();
    rt.unmount();
    rt = createRuntime();
    const { IrohTransport } = await import('./irohTransport');
    const other = await shell({}, { transport: new IrohTransport({ connect: async () => { throw new Error('connect failed'); }, close: async () => {} } as any, 'key', { node: 'pc', relay: null, addrs: [] }) });
    other.get('HomeScreen').onOpen(slug);
    await other.settle();
    expect(JSON.stringify(other.get('ChatScreen').composer)).not.toContain('half a sentence');
    rt.unmount();
    rt = createRuntime();
    const back = await shell();
    back.get('HomeScreen').onOpen(slug);
    await back.settle();
    expect(back.composer().draft).toBe('half a sentence');
  });

  it('says that an older Desk is too old', async () => {
    const { get } = await shell({ on: { overview: () => refuse('bad_request'), computer: () => refuse('bad_request') } });
    expect(get('HomeScreen').message).toContain('newer Desk');
  });
});

describe('reporting an answer of an AI', () => {
  const turn = { user: 'private question', started: 7, ended: 9, blocks: [{ kind: 'text', text: 'Bad answer' }], files: [] };
  it('hands over the answer and the kind of AI, never a name from the computer, and remembers it', async () => {
    const helper = { id: 'b1', name: 'Secret helper', avatar: '', agent: 'codex', last: null, form: {} };
    const { get, settle, more } = await shell({ on: { bots: () => ({ type: 'done', data: { bots: [helper] } }), chat: () => ({ type: 'done', data: { ...chatOf(), agent: 'codex', turns: [turn] } }) } });
    await more('bots');
    get('BotsScreen').onOpen(helper);
    await settle();
    const { reported, onReport, chat } = get('ChatScreen');
    expect(reported(7)).toBe(false);
    onReport(chat.turns[0], chat.model);
    const sheet = get('ReportSheet');
    expect(sheet.answer).toEqual({ text: 'Bad answer', agent: 'Codex', model: 'Opus 5.6' });
    await sheet.send('what was shown');
    expect(env.reports).toEqual(['what was shown']);
    sheet.onSent();
    sheet.onClose();
    expect(!!get('ReportSheet')).toBe(false);
    expect([get('ChatScreen').reported(7), get('ChatScreen').reported(8)]).toEqual([true, false]);
  });

  it('works for the answer to a question asked on the side', async () => {
    const side = { id: 'q1', text: 'by the way', mode: 'btw', state: 'done', answer: 'Side answer' };
    const { get, settle } = await shell({ on: { chat: () => ({ type: 'done', data: { ...chatOf(), window: true, queue: [side] } }) } });
    get('HomeScreen').onOpen(slug);
    await settle();
    const row = () => findProps({ props: { children: get('ChatScreen').queue } }, 'QueueRow');
    expect(row().reported).toBe(false);
    row().onReport();
    expect(get('ReportSheet').answer).toEqual({ text: 'Side answer', agent: 'Claude', model: '' });
    get('ReportSheet').onSent();
    expect(row().reported).toBe(true);
  });
});

describe('swarms', () => {
  // As it comes from the computer: JSON.
  const run = JSON.parse(JSON.stringify(swarmDemoRun('large', 'work', Date.now()))) as ReturnType<typeof swarmDemoRun>;
  const theirs = Object.values(run.roles).flatMap((r) => r.slug ?? []);
  const view = swarmDemoView('large', Date.now());
  const plan = { project: view.project, projectName: view.projectName, id: view.id, name: view.def!.name, agents: 10, parts: 8, updatedMs: 1 };
  const done = (data: unknown) => ({ type: 'done', data });
  const on = { swarms: () => done({ runs: [run], plans: [plan], ready: SWARM_ALL }), swarm: (a: any) => done(a.after === run.seq ? { same: true } : { run }), swarmPlan: () => done(view) };
  const open = async (app: Awaited<ReturnType<typeof shell>>) => { await app.more('swarms'); app.get('SwarmsScreen').onOpen(run); await app.settle(); };

  it('stand in the tree as one row, without the sessions of their agents beside it', async () => {
    const app = await shell({ on, sessions: [session(slug), session(theirs[0], { path: run.project })] });
    app.get('Tabs').onOpen('sessions');
    await app.settle();
    const { places, swarms } = app.get('SessionsScreen');
    expect(places.flatMap((p: any) => p.branches.flatMap((b: any) => b.rows.map((r: any) => r.session.slug)))).toEqual([slug]);
    expect(places.map((p: any) => p.path)).toContain(run.project);
    expect(swarms.runs).toEqual([run]);
    expect(swarms.sessions.has(theirs[0])).toBe(true);
  });

  it('open whole, then ask only for what has changed, and are led from the phone', async () => {
    const app = await shell({ on });
    await open(app);
    expect(app.get('SwarmScreen')).toMatchObject({ run, can: { lead: true, decide: true } });
    expect(app.actions('swarm')[0]).toEqual({ kind: 'swarm', run: run.id });
    await app.pass(3000);
    expect(app.actions('swarm').at(-1)).toEqual({ kind: 'swarm', run: run.id, after: run.seq });
    expect(app.get('SwarmScreen').run).toEqual(run);
    expect(await app.get('SwarmScreen').onAct({ do: 'pause' })).toBe(true);
    expect(app.actions('swarmAct')).toEqual([{ kind: 'swarmAct', run: run.id, act: { do: 'pause' } }]);
  });

  it('end only after a yes', async () => {
    const app = await shell({ on });
    await open(app);
    app.get('SwarmScreen').onEnd();
    await app.settle();
    expect(app.actions('swarmAct')).toEqual([]);
    app.get('ConfirmSheet').onYes();
    await app.settle();
    expect(app.actions('swarmAct')).toEqual([{ kind: 'swarmAct', run: run.id, act: { do: 'stop' } }]);
  });

  it('say what the computer refused and keep the screen', async () => {
    const app = await shell({ on: { ...on, swarmAct: () => refuse('W main zmienił się ten sam plik.') } });
    await open(app);
    expect(await app.get('SwarmScreen').onAct({ do: 'merge' })).toBe(false);
    await app.settle();
    expect(app.get('Toast').message).not.toBe('');
    expect(app.get('SwarmScreen').run).toEqual(run);
  });

  it('start from the card with what was chosen, and open at once', async () => {
    const app = await shell({ on: { ...on, startSwarm: () => done({ run: run.id }) } });
    await app.more('swarms');
    app.get('SwarmsScreen').onPlan(plan);
    await app.settle();
    app.get('SwarmPlanScreen').onStart(4, '18:00');
    await app.settle();
    expect(app.actions('startSwarm')).toEqual([{ kind: 'startSwarm', project: view.project, id: view.id, hash: view.hash, maxSessions: 4, endAt: '18:00' }]);
    expect(app.get('SwarmScreen').run.id).toBe(run.id);
  });

  it('are only looked at without the right to approve', async () => {
    const world = { on, computer: { name: 'Mac', os: 'macos', locked: false, battery: null, celsius: null, awake: false, seesScreen: true, controls: true, network: [], rights: { ...rights, approvals: false } } };
    const app = await shell(world);
    await open(app);
    expect(app.get('SwarmScreen')).toMatchObject({ can: { lead: true, decide: false }, noRight: words('en').noRight });
  });

  it('with an older Desk give a plain message, not an error', async () => {
    const app = await shell({ on: { swarms: () => refuse('bad_request') } });
    await app.more('swarms');
    expect(app.get('SwarmsScreen')).toMatchObject({ old: true, data: null });
    expect(app.get('Toast').message).toBe('');
    // The rest of the app does not notice.
    app.get('SwarmsScreen').onBack();
    app.get('Tabs').onOpen('sessions');
    await app.settle();
    expect(app.get('SessionsScreen').swarms.runs).toEqual([]);
    expect(rowsOf(app.get('SessionsScreen').places)).toEqual([slug]);
  });

  it('have their name in "More" and how many there are', async () => {
    const app = await shell({ on });
    app.get('Tabs').onOpen('more');
    await app.settle();
    expect(app.get('MoreScreen').swarms).toEqual({ name: swarmEn.Roje, count: 2 });
  });
});
const rowsOf = (places: any[]) => places.flatMap((p) => p.branches.flatMap((b: any) => b.rows.map((r: any) => r.session.slug)));

describe('first start', () => {
  it('shows the welcome without a computer, and asks nothing of it', async () => {
    const { get, requests, all } = await shell({}, { host: null });
    expect(requests).toEqual([]);
    get('HelloScreen').onCode('desk://pair/x');
    expect(all.askFor).toHaveBeenCalledWith('desk://pair/x');
  });

  it('opens the privacy policy from the pairing screen and from the options, and says when it cannot', async () => {
    env.opened.length = 0;
    const first = await shell({}, { host: null });
    first.get('HelloScreen').onPolicy();
    const { get, more, settle } = await shell();
    await more('settings');
    get('SettingsScreen').onPolicy();
    expect(env.opened).toEqual([PRIVACY_POLICY.en, PRIVACY_POLICY.en]);
    env.failSubstr = PRIVACY_POLICY.en;
    get('SettingsScreen').onPolicy();
    await settle();
    expect(get('Toast').message).toBe('The browser could not be opened.');
  });

  it('shows the demo or the real app, never both, and only without a computer', async () => {
    const { default: App } = await import('../App');
    const find = (node: any): any => (!node || typeof node !== 'object' ? undefined : typeof node.type === 'function' ? node.type : [node.props?.children ?? []].flat(Infinity).map(find).find(Boolean));
    const Connected = find(App());
    const desk = (more = {}) => { env.desk = { transport: { host: null }, epoch: 0, starting: false, ask: null, notice: null, ...more }; return rt.render(() => Connected({})); };
    const demo = () => desk().type === 'DemoShell';
    expect(demo()).toBe(false);
    desk({ notice: { id: 3, text: 'old' } }).props.onDemo();
    expect(demo()).toBe(true);
    desk().props.onExit();
    // What was said before the demo is not said again.
    expect(desk({ notice: { id: 3, text: 'old' } }).props.notice).toBeNull();
    expect(desk({ notice: { id: 4, text: 'new' } }).props.notice).toMatchObject({ text: 'new' });

    for (const real of [{ ask: { url: 'desk://pair/x', name: null } }, { transport: { host: { node: 'n' } } }]) {
      desk().props.onDemo();
      expect(demo()).toBe(true);
      expect(desk(real).type).not.toBe('DemoShell');
      // It has ended: a pairing that was called off leads to the pairing screen.
      expect(demo()).toBe(false);
    }
  });

  it('a link asks first, with every right on, and connects with what was left on', async () => {
    const { get, all } = await shell({}, { host: null, ask: { url: 'desk://pair/x', name: 'Studio' } });
    expect(get('AccessScreen')).toMatchObject({ title: 'Connect to Studio?', rights });
    expect(all.onPair).not.toHaveBeenCalled();
    get('AccessScreen').onChange({ ...rights, files: false });
    get('AccessScreen').onConfirm();
    expect(all.onPair).toHaveBeenCalledWith('desk://pair/x', { ...rights, files: false });
  });
});

describe('"Done for today"', () => {
  const computerWith = (evening: unknown, more: object = {}) => ({ name: 'Mac', os: 'macos', locked: false, battery: null, celsius: null, awake: false, seesScreen: true, controls: true, network: [], rights, ...more, ...(evening !== null && { evening }) });
  const open = { night: null, lid: false, lidAsks: false };
  const nightTo = (hour: number) => ({ night: { since: nowSec(), until: nowSec() + 9 * 3600, hour }, lid: false, lidAsks: false });
  /** A computer that keeps its silence like the real one. */
  async function evening(state: unknown = open, change: Partial<World> = {}, more: object = {}) {
    const app = await shell({ computer: computerWith(state, more), ...change });
    app.world.on.evening ??= ({ act }: any) => {
      const next = act.act === 'end' ? open : { ...nightTo(act.hour), lid: !!act.lid };
      app.world.computer = { ...app.world.computer, evening: next };
      return { type: 'done', data: next };
    };
    return { ...app, card: () => app.get('HomeScreen').evening, said: () => app.actions('evening').map((a) => a.act) };
  }

  it('stands under the greeting only with a Desk that has it, with the right and a connection', async () => {
    expect((await evening()).card().type).toBe('EveningRow');
    rt.unmount(); rt = createRuntime();
    expect((await evening(null)).card(), 'an older Desk').toBeUndefined();
    rt.unmount(); rt = createRuntime();
    expect((await evening(open, {}, { rights: { ...rights, power: false } })).card(), 'no right').toBeUndefined();
    rt.unmount(); rt = createRuntime();
    expect((await evening(open, { down: true })).card(), 'no connection').toBeUndefined();
  });

  it('starts from the sheet, shows the silence at once and ends it', async () => {
    const { get, card, said, settle } = await evening();
    card().props.onPress();
    await settle();
    expect(await get('EveningSheet').onStart(8, true)).toBe('');
    get('EveningSheet').onClose();
    await settle();
    expect(said()).toEqual([{ act: 'start', hour: 8, lid: true }]);
    expect(get('HomeScreen')).toMatchObject({ silent: true, greeting: 'Silence until 8:00' });
    expect(card()).toMatchObject({ type: 'EveningCard', props: { gathered: { finished: 0, decide: 0, stopped: 0 } } });
    card().props.onBack();
    await settle();
    expect(said().at(-1)).toEqual({ act: 'end' });
    expect(get('HomeScreen').silent).toBe(false);
    expect(card().type).toBe('EveningRow');
  });

  it('keeps the sheet with the reason when the computer refuses', async () => {
    const { get, card, settle } = await evening(open, { on: { evening: () => refuse('locked') } });
    card().props.onPress();
    await settle();
    expect(await get('EveningSheet').onStart(7)).toBeTruthy();
    expect(get('HomeScreen').silent).toBe(false);
  });

  it('follows what was changed on the computer', async () => {
    const { get, world, pass } = await evening();
    world.computer = { ...world.computer, evening: nightTo(6) };
    await pass(10_000);
    expect(get('HomeScreen')).toMatchObject({ silent: true, greeting: 'Silence until 6:00' });
    world.computer = { ...world.computer, evening: open };
    await pass(10_000);
    expect(get('HomeScreen').silent).toBe(false);
  });

  it('shows the silence without buttons to a phone that may not end it', async () => {
    const { card } = await evening(nightTo(7), {}, { rights: { ...rights, power: false } });
    expect(card()).toMatchObject({ type: 'EveningCard', props: { onBack: undefined, onHour: undefined } });
  });

  it('raises no notification by itself, right after leaving the app too, and does again after the silence', async () => {
    const queue: any[] = [];
    const { world, pass } = await evening(open, { replies: (ack) => queue.slice(queue.findIndex((r) => r.id === ack) + 1) });
    env.app.go('background');
    // It began on the computer, and this app has not heard of it yet.
    world.computer = { ...world.computer, evening: nightTo(7) };
    queue.push({ id: 'run-1', name: 'One', failed: false, summary: 'First', ts: nowSec() });
    world.asks = [ask()];
    await pass(6000);
    expect(env.botNotifs).toEqual([]);
    expect(env.approvalNotifs).toEqual([]);
    world.computer = { ...world.computer, evening: open };
    queue.push({ id: 'run-2', name: 'Two', failed: false, summary: 'Second', ts: nowSec() });
    world.asks = [ask(), ask({ id: 'unit:tool:request-2' })];
    await pass(6000);
    expect(env.botNotifs.map(([id]) => id)).toEqual(['run-2']);
    expect(env.approvalNotifs).toEqual(['unit:tool:request-2']);
  });

  it('is said in a call: Desk answers it, and the agent never hears it', async () => {
    const { get, requests, more, settle, said } = await evening(open, { sessions: [session(slug, { state: 'working' })] });
    await more('voice');
    const say = async (text: string) => { get('CallScreen').call.submitText(text); await settle(); await settle(); };
    const heard = () => requests.filter((r) => r.type === 'callSay').map((r) => r.text).filter(Boolean);
    await say("I'm back");
    expect(heard(), 'no silence: an ordinary sentence').toEqual(["I'm back"]);
    await say('Done for today');
    expect(get('CallScreen').silent).toBe(true);
    expect(get('CallScreen').call.state.lines.at(-1).text).toBe('Silence until 7:00, 1 session is working.');
    await say("I'm back");
    expect(get('CallScreen').call.state.lines.at(-1).text).toBe('The silence is over.');
    expect(heard()).toHaveLength(1);
    expect(said()).toEqual([{ act: 'start', hour: 7 }, { act: 'end' }]);
  });
});

describe('talking to Desk', () => {
  it('connects at once, without a call to answer, and sends written words through callSay', async () => {
    const { get, requests, settle, more } = await shell();
    await more('voice');
    expect(requests.find((r) => r.type === 'callStart')).toMatchObject({ incomingId: null });
    expect(get('CallScreen').call.state.phase).toBe('listening');
    get('CallScreen').call.setTyping(true);
    await settle();
    get('CallScreen').call.submitText('My call reply');
    await settle();
    expect(requests.find((r) => r.type === 'callSay')).toMatchObject({ callId: 'text-call', text: 'My call reply' });
    expect(requests.some((r) => r.type === 'sendText')).toBe(false);
  });

  it('leaves at once a call in which nothing was said', async () => {
    const { get, settle, more } = await shell();
    await more('voice');
    get('CallScreen').call.end();
    await settle();
    expect(get('CallScreen')).toBeUndefined();
  });

  it('keeps a talk on the screen after its end until it is closed', async () => {
    const { get, settle, more } = await shell();
    await more('voice');
    get('CallScreen').call.submitText('Run the tests');
    await settle();
    get('CallScreen').call.end();
    await settle();
    expect(get('CallScreen').call.state).toMatchObject({ phase: 'ended' });
    expect(get('CallScreen').call.state.lines).toHaveLength(2);
    get('CallScreen').onClose();
    await settle();
    expect(get('CallScreen')).toBeUndefined();
    await more('voice');
    expect(get('CallScreen').call.state.lines).toEqual([]);
  });

  it('starts manual "Talk to Desk" on earpiece, remembers the user speaker toggle, and still starts incoming bot calls on earpiece', async () => {
    const { get, settle, more, pass, world } = await shell();
    // 1) Manual "Talk to Desk" starts on earpiece (speaker = false) by default.
    await more('voice');
    expect(get('CallScreen').speaker).toBe(false);
    // 2) Toggling Speaker switches to true and remembers the choice for manual calls.
    get('CallScreen').onSpeaker();
    await settle();
    expect(get('CallScreen').speaker).toBe(true);
    expect(env.store.get('desk2.call.ownSpeaker')).toBe('1');
    get('CallScreen').call.end();
    await settle();
    // 3) Opening "Talk to Desk" again restores the remembered choice (speaker = true).
    await more('voice');
    expect(get('CallScreen').speaker).toBe(true);
    get('CallScreen').call.end();
    await settle();
    // 4) Incoming bot call ALWAYS starts on earpiece (speaker = false) without overwriting manual preference.
    world.rings = [{ id: 'bot-call-9', agent: 'claude', title: 'Bot dzwoni', reason: 'Wynik', project: null, initialPrompt: null, ts: 99 }];
    await pass(3500);
    await settle();
    expect(get('CallScreen').call.state.phase).toBe('ringing');
    expect(get('CallScreen').speaker).toBe(false);
    expect(env.store.get('desk2.call.ownSpeaker')).toBe('1');
  });
});
