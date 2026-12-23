import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, findProps, flush, type Runtime } from './testing/hookRuntime';

const env = vi.hoisted(() => ({
  app: {
    currentState: 'active', runs: new Set<(s: string) => void>(),
    addEventListener: (_: string, run: (s: string) => void) => { env.app.runs.add(run); return { remove: () => { env.app.runs.delete(run); } }; },
    go: (state: string) => { env.app.currentState = state; for (const run of [...env.app.runs]) run(state); },
  },
  permission: 'granted' as 'granted' | 'ask' | 'blocked',
  settingsOpened: 0,
  store: new Map<string, string>(),
  failSubstr: null as string | null,
  botNotifs: [] as Array<[string, string]>,
  onDecision: null as null | ((d: any, m: any) => void),
  back: null as null | (() => boolean),
  alerts: [] as any[],
  wakes: [] as any[],
  clipboard: '',
  known: true,
}));
vi.mock('./pushServer', () => ({ allowSending: async () => ({ key: null, registered: Promise.resolve(true) }), stopSending: async () => true, finishStopping: async () => true }));
vi.mock('./callAlerts', () => ({ startCallAlert: () => () => {} }));
vi.mock('react', async () => (await import('./testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (o: any) => o.ios },
  Settings: { get: () => undefined },
  StyleSheet: { create: (a: unknown) => a },
  View: 'VIEW',
  Alert: { alert: (...a: unknown[]) => env.alerts.push(a) },
  BackHandler: { addEventListener: (_: string, cb: () => boolean) => { env.back = cb; return { remove: () => {} }; } },
  AppState: env.app,
  Linking: { openSettings: async () => { env.settingsOpened += 1; }, getInitialURL: async () => null, addEventListener: () => ({ remove: () => {} }) },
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
vi.mock('expo-clipboard', () => ({ getStringAsync: async () => env.clipboard, setStringAsync: async (t: string) => { env.clipboard = t; } }));
vi.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaProvider: 'SafeAreaProvider', initialWindowMetrics: null }));
vi.mock('./callVoice', () => ({ loadCallVoice: () => null }));
vi.mock('./callNotifications', () => ({ dismissIncomingCallNotification: async () => {}, presentIncomingCallNotification: async () => {} }));
vi.mock('./approvalNotificationService', () => ({
  configureApprovalNotificationHandler: () => {},
  registerApprovalNotificationCategory: async () => {},
  subscribeToApprovalNotificationResponses: (o: any) => { env.onDecision = o.onDecision; return () => {}; },
  dismissApprovalNotification: async () => {},
  dismissAllApprovalNotifications: async () => {},
  generateApprovalNotificationNonce: () => 'nonce',
  readApplePushToken: async () => null,
  presentApprovalNotification: async () => {},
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
vi.mock('./theme', () => ({ ThemeProvider: 'ThemeProvider' }));
vi.mock('./useDeskTransport', () => ({ useDeskTransport: () => ({}) }));
const names = (...all: string[]) => Object.fromEntries(all.map((n) => [n, n]));
vi.mock('./components/Toast', () => ({ Toast: 'Toast' }));
vi.mock('./desk/ui', () => ({ C: {} }));
vi.mock('./desk/pickFile', () => ({
  pickFile: async () => ({ name: 'plan.txt', size: 5, read: async () => new TextEncoder().encode('hello'), close: () => {} }),
}));
vi.mock('./desk/CallScreen', () => names('CallScreen'));
vi.mock('./desk/ComputerScreens', () => names('ComputerScreen', 'AsleepScreen', 'RemoteScreen'));
vi.mock('./desk/FileScreens', () => names('FilesScreen'));
vi.mock('./desk/ListScreens', () => names('HomeScreen', 'BotsScreen', 'UsageScreen', 'Tabs'));
vi.mock('./desk/MoreScreens', () => names('NotificationsScreen', 'SettingsScreen'));
vi.mock('./desk/SessionScreens', () => names('ChatScreen', 'ChangesScreen', 'TerminalScreen', 'Composer'));
vi.mock('./desk/Sheets', () => names('AskSheet', 'BotSheet', 'ClipboardSheet', 'ListSheet', 'ModelSheet', 'NewSessionSheet','TextSheet', 'UnlockSheet'));
vi.mock('./desk/BotForm', () => ({ ...names('BotFormScreen'), NEW_BOT: {} }));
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
      bots: { bots: [] }, usage: { accounts: [] }, upload: { path: '/mac/plan.txt' }, screen: { id: 's', jpeg: 'AA', width: 10, height: 5, screen: { w: 100, h: 50 }, pointer: { x: 1, y: 1 } },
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
        pendingCalls: () => ({ type: 'pendingCalls', calls: [] }),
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
  await settle();
  return { view, settle, get, requests, actions, pass, world, all, composer: () => get('ChatScreen').composer.props };
}
const chatOf = () => ({ rev: '1', state: 'idle', agent: 'claude', title: null, found: true, cut: false, model: 'claude-opus-5-6', effort: null, permission: 'ask', turns: [] });
const rows = (get: (name: string) => any) => get('HomeScreen').places.flatMap((p: any) => p.branches.flatMap((b: any) => b.rows));
const answers = (requests: any[]) => requests.filter((r) => r.type === 'answerPermission');

beforeEach(() => {
  vi.useFakeTimers();
  env.app.currentState = 'active';
  env.permission = 'granted';
  env.settingsOpened = 0;
  env.store.clear();
  env.failSubstr = null;
  env.botNotifs.length = 0;
  env.alerts.length = 0;
  env.wakes.length = 0;
  rt = createRuntime();
});
afterEach(() => { rt.unmount(); vi.useRealTimers(); });

describe('what waits for the user', () => {
  it('receives and acknowledges bot replies without the right to approve', async () => {
    const { get, requests, pass, settle } = await shell({ asks: 'forbidden', replies: (ack) => (ack ? [] : [{ id: 'run-1', name: 'Report', failed: false, summary: 'Output', ts: nowSec() }]) });
    get('Tabs').onMore();
    get('ListSheet').items[0].run();
    await settle();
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
    expect(env.botNotifs).toEqual([['run-1', 'One: botRunDone']]);
    env.failSubstr = null;
    queue.push({ id: 'run-3', name: 'Three', failed: false, summary: 'Third', ts: nowSec() });
    await pass(5000);
    expect(env.botNotifs).toEqual([['run-1', 'One: botRunDone'], ['run-2', 'Two: botRunFailed'], ['run-3', 'Three: botRunDone']]);
    await pass(5000);
    expect(requests.filter((r) => r.type === 'botReplies').map((r) => r.ack)).toEqual([null, null, 'run-1', 'run-3']);
  });

  it('the switch follows the permission in the settings of the phone, there and back', async () => {
    const { get, settle } = await shell();
    get('Tabs').onMore();
    get('ListSheet').items.find((i: any) => i.name === 'Settings').run();
    await settle();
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
    expect(get('HomeScreen').asks).toMatchObject([{ id: 'mcp-1', agent: 'codex', line: 'desk.add_plan_item · title: Ship it' }]);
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
    get('HomeScreen').onAsk('mcp-2');
    await settle();
    world.asks = [];
    get('AskSheet').onAnswer(false);
    await settle();
    expect([get('AskSheet'), get('Toast').message]).toEqual([undefined, 'approvalStale']);

    // Answered on the computer while it is open here.
    world.asks = [desk('mcp-3')];
    await pass(5000);
    get('HomeScreen').onAsk('mcp-3');
    await settle();
    expect(get('AskSheet').ask.id).toBe('mcp-3');
    world.asks = [];
    await pass(5000);
    expect(get('AskSheet')).toBeUndefined();
    // Lapsed: it cannot be allowed.
    world.asks = [{ ...desk('mcp-4'), expiresAt: nowSec() - 1 }];
    await pass(5000);
    get('HomeScreen').onAsk('mcp-4');
    await settle();
    expect(get('AskSheet').ask.block).toBe('stale');
    // The second question of a listed session is not hidden behind the first.
    world.asks = [ask(), { ...desk('mcp-5'), slug }];
    await pass(5000);
    expect(get('HomeScreen').asks.map((a: any) => a.id)).toEqual(['mcp-5']);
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
    get('ListSheet').items[1].run();
    await settle();
    composer().onDraft('keep second');
    finish({ type: 'done', data: {} });
    await settle();
    expect(composer().draft).toBe('keep second');
    composer().onSend();
    await settle();
    expect(actions('say')[1]).toMatchObject({ slug: 'second', text: 'keep second' });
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
    const { get, composer, actions, settle } = await shell();
    get('HomeScreen').onOpen(slug);
    await settle();
    composer().onAdd();
    get('ListSheet').items[2].run();
    await settle();
    expect(composer().files).toEqual(['plan.txt']);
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
    env.alerts[0][2][1].onPress();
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
    const { get, actions, settle } = await shell({ on: {
      chat: () => ({ type: 'done', data: { ...chatOf(), state: 'working', window: true, effort: 'high' } }),
      models: () => ({ type: 'done', data: models }), setModel: () => ({ type: 'done', data: { waits, applies } }),
    } });
    get('HomeScreen').onOpen(slug);
    await settle();
    expect(get('ChatScreen').composer.props).toMatchObject({ agent: 'claude', model: 'Opus 5.6', effort: 'high' });
    get('ChatScreen').composer.props.onModel();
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
    const { get, actions, settle } = await shell({ on: {
      chat: () => ({ type: 'done', data: { ...chatOf(), window: true } }), setManager: () => ({ type: 'done', data: {} }),
    } });
    get('HomeScreen').onOpen(slug);
    await settle();
    expect(get('ChatScreen').chat.manager).toBe(false);
    get('ChatScreen').composer.props.onModel();
    await settle();
    expect(await get('ModelSheet').setManager(true)).toBe('Manager mode is on. It works from the next message.');
    expect(actions('setManager')).toEqual([{ kind: 'setManager', slug, on: true }]);
  });

  it('changes Claude in a terminal by its own commands and shows the choice until Claude tells it', async () => {
    let told: any = { model: 'claude-opus-5-6', effort: 'high' };
    let n = 0;
    const { get, actions, settle, pass, composer } = await shell({ on: { chat: () => ({ type: 'done', data: { ...chatOf(), ...told, rev: String(++n), state: 'working' } }) } });
    get('HomeScreen').onOpen(slug);
    await settle();
    composer().onModel();
    await settle();
    const before = await get('ModelSheet').load();
    expect(before).toMatchObject({ agent: 'claude', model: 'opus', effort: 'high' });
    await get('ModelSheet').apply({ ...before, model: 'sonnet', effort: 'low' }, before);
    await pass(4000);
    expect(actions('say').map((a) => a.text)).toEqual(['/model sonnet', '/effort low']);
    expect(composer()).toMatchObject({ model: 'Sonnet', effort: 'low' });
    expect(await get('ModelSheet').load()).toMatchObject({ model: 'sonnet', effort: 'low' });
    told = { model: 'claude-sonnet-5-6', effort: 'medium' };
    await pass(4000);
    expect(composer()).toMatchObject({ model: 'Sonnet 5.6', effort: 'medium' });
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

describe('conversations without a project, bots and Dot', () => {
  const form = { name: 'Fixer', prompt: 'Fix', avatar: 'bot-blob-blue', agent: 'claude', model: '', effort: '', accountId: '', permission: 'yolo', projectPath: '', when: { kind: 'manual' }, replies: 'phone', emailTo: '', fallback: '' };
  const bot = { id: 'b1', name: 'Fixer', avatar: 'bot-blob-blue', agent: 'claude', last: null, schedule: 'Every day at 7:00', paused: false, state: 'idle', routines: ['Every day at 7:00'], form };
  const bots = { bots: () => ({ type: 'done', data: { bots: [bot], dot: { id: 'd1', name: 'Dot', connected: true } } }) };

  it('starts a conversation with the chosen agent and goes on in it', async () => {
    const { get, composer, actions, settle } = await shell({ on: {
      talks: () => ({ type: 'done', data: { talks: [{ id: 'talk:1', title: 'Dinner', agent: 'codex', at: 1, state: 'idle', said: 'Soup', project: '', canDelete: true }] } }),
      newTalk: () => ({ type: 'done', data: { id: 'talk:2' } }),
      botChoices: () => ({ type: 'done', data: { agents: [{ id: 'codex', name: 'Codex', models: [{ id: 'gpt', name: 'GPT', efforts: ['low', 'high'] }] }] } }),
    } });
    get('HomeScreen').onPart('talks');
    await settle();
    expect(get('HomeScreen').talks).toMatchObject([{ title: 'Dinner', line: 'Codex, Soup' }]);
    get('HomeScreen').onNewTalk();
    await settle();
    expect(actions('chat')).toEqual([]);
    expect(get('ChatScreen').chat.hello).toBeTruthy();
    composer().onModel();
    const from = await get('ModelSheet').load();
    expect(from).toMatchObject({ agent: '', agents: [{ id: 'codex', models: [{ efforts: ['low', 'high'] }] }] });
    await get('ModelSheet').apply({ ...from, agent: 'codex', model: 'gpt', effort: 'low' }, from);
    await settle();
    expect(composer()).toMatchObject({ agent: 'codex', model: 'GPT', effort: 'low' });
    expect(get('ModelSheet')).toBeTruthy(); // stays open for the next choice
    get('ModelSheet').onClose();
    composer().onDraft('Hi');
    composer().onSend();
    await settle();
    expect(actions('newTalk')).toEqual([{ kind: 'newTalk', text: 'Hi', files: [], agent: 'codex', model: 'gpt', effort: 'low' }]);
    expect(actions('chat')[0].slug).toBe('talk:2');
    composer().onDraft('More');
    composer().onSend();
    await settle();
    expect(actions('say')).toEqual([{ kind: 'say', slug: 'talk:2', text: 'More', files: [] }]);
  });

  it('writes to a bot, the team and Dot', async () => {
    const { get, composer, actions, settle } = await shell({ on: bots });
    get('Tabs').onOpen('bots');
    await settle();
    for (const go of [() => get('BotsScreen').onOpen(bot), () => get('BotsScreen').onTeam(), () => get('BotsScreen').onDot()]) {
      go();
      await settle();
      composer().onDraft('Hello');
      composer().onSend();
      await settle();
      get('ChatScreen').onBack();
      await settle();
    }
    expect(actions('say').map((a) => a.slug)).toEqual(['bot:b1', 'team:', 'dot:d1']);
  });

  it('the first screen has what waits, the bots and the call', async () => {
    const { get, settle } = await shell({ on: bots, sessions: [session('one', { state: 'waiting' }), session('two')] });
    await settle();
    expect(get('HomeScreen').waiting.map((r: any) => r.session.slug)).toEqual(['one']);
    get('HomeScreen').onBot(get('HomeScreen').bots[0]);
    await settle();
    expect(get('ChatScreen').chat).toMatchObject({ title: 'Fixer', bots: [{ id: 'b1' }] });
    get('ChatScreen').onBack();
    await settle();
    get('HomeScreen').onCall();
    await settle();
    expect(get('CallScreen')).toBeTruthy();
  });

  it('each answer in the channel of the team can show the face of its bot', async () => {
    const { get, settle } = await shell({ on: bots });
    get('Tabs').onOpen('bots');
    await settle();
    get('BotsScreen').onTeam();
    await settle();
    expect(get('ChatScreen').chat.bots.map((b: any) => b.name)).toEqual(['Fixer']);
  });

  it('creates a bot, opens its chat, and deletes it only after a yes', async () => {
    const { get, actions, settle } = await shell({ on: { ...bots, saveBot: () => ({ type: 'done', data: { id: 'b1', form } }) } });
    get('Tabs').onOpen('bots');
    await settle();
    get('BotsScreen').onNew();
    await settle();
    expect(get('BotFormScreen').id).toBeUndefined();
    get('BotFormScreen').onSaved('b1', form);
    await settle();
    expect(get('ChatScreen').chat).toMatchObject({ title: 'Fixer', note: 'Every day at 7:00' });
    get('ChatScreen').onMenu();
    get('ListSheet').items.at(-1).run();
    await settle();
    expect(actions('deleteBot')).toEqual([]);
    env.alerts[0][2][1].onPress();
    await settle();
    expect(actions('deleteBot')).toEqual([{ kind: 'deleteBot', id: 'b1' }]);
    expect(get('BotsScreen')).toBeTruthy();
  });

  it('only runs the bots of an older Desk', async () => {
    const { get, settle } = await shell({ on: { bots: () => ({ type: 'done', data: { bots: [{ id: 'b1', name: 'Fixer', avatar: '', agent: 'claude', last: null }] } }) } });
    get('Tabs').onOpen('bots');
    await settle();
    get('BotsScreen').onOpen(get('BotsScreen').data.bots[0]);
    expect(get('BotSheet').bot.id).toBe('b1');
  });
});

describe('computer', () => {
  it('shows the screen, and in the remote control sends movements in one request at a time', async () => {
    let finish!: (v: unknown) => void;
    const { get, actions, settle } = await shell({ on: { input: () => new Promise((r) => { finish = r; }) } });
    get('Tabs').onOpen('computer');
    await settle();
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
    for (const more of [{ rights: { ...rights, screen: false } }, { locked: true }, { seesScreen: false }]) {
      rt = createRuntime();
      const { get, actions, settle, world } = await shell();
      world.computer = { ...world.computer, ...more };
      get('Tabs').onOpen('computer');
      await settle();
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
    const { get, actions, settle, world, pass } = await shell();
    world.computer = { ...world.computer, screenLocked: true };
    get('Tabs').onOpen('computer');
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
    const { get, actions, settle, pass } = await shell();
    get('Tabs').onOpen('computer');
    await settle();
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
    const { get, actions, settle, world, pass } = await shell();
    get('Tabs').onOpen('computer');
    await settle();
    get('ComputerScreen').onAct('sleep');
    await settle();
    expect(actions('power')).toEqual([]);
    world.down = true;
    world.on.power = () => { world.down = true; return { type: 'done', data: {} }; };
    world.down = false;
    env.alerts[0][2][1].onPress();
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

  it('knows a sleeping computer after a fresh start and says when waking did not help', async () => {
    env.store.set('desk2.computer.fixture', JSON.stringify({ name: 'Mac', network: [{ mac: 'aa', ip: '1.1.1.1', broadcast: '1.1.1.255' }], seen: 1, slept: false }));
    const { get, settle, pass } = await shell({ down: true });
    get('Tabs').onOpen('computer');
    await settle();
    expect(get('AsleepScreen')).toMatchObject({ name: 'Mac', slept: false, waking: false, onSessions: undefined });
    get('AsleepScreen').onWake();
    await settle();
    expect(get('AsleepScreen').waking).toBe(true);
    await pass(46_000);
    expect(get('AsleepScreen')).toMatchObject({ waking: false, failed: true });
  });

  it('can only take rights away', async () => {
    const { get, requests, settle } = await shell();
    get('Tabs').onMore();
    get('ListSheet').items[3].run();
    await settle();
    const less = { ...rights, screen: false };
    expect(get('AccessScreen')).toMatchObject({ rights, locked: true });
    get('AccessScreen').onChange(less);
    await settle();
    expect(requests.find((r) => r.type === 'keepRights')).toEqual({ type: 'keepRights', rights: less });
    expect(get('AccessScreen').rights).toEqual(less);
  });

  it('says that an older Desk is too old', async () => {
    const { get } = await shell({ on: { overview: () => refuse('bad_request'), computer: () => refuse('bad_request') } });
    expect(get('HomeScreen').message).toContain('newer Desk');
  });
});

describe('first start', () => {
  it('shows the welcome without a computer, and asks nothing of it', async () => {
    const { get, requests, all } = await shell({}, { host: null });
    expect(requests).toEqual([]);
    get('HelloScreen').onCode('desk://pair/x');
    expect(all.askFor).toHaveBeenCalledWith('desk://pair/x');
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

describe('answer call by text', () => {
  it('keeps the call and sends text through callSay instead of a session', async () => {
    const { get, requests, settle } = await shell();
    get('Tabs').onMore();
    get('ListSheet').items[1].run();
    await settle();
    get('CallScreen').onReplyText();
    await settle();
    get('CallScreen').textReply.onChange('My call reply');
    get('CallScreen').textReply.onSend();
    await settle();
    expect(requests.find((r) => r.type === 'callSay')).toMatchObject({ callId: 'text-call', text: 'My call reply' });
    expect(requests.some((r) => r.type === 'sendText')).toBe(false);
  });
});
