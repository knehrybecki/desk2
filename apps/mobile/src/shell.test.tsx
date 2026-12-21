import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, findProps, flush, type Runtime } from './testing/hookRuntime';

const appState = vi.hoisted(() => ({ currentState: 'active', addEventListener: () => ({ remove: () => {} }) }));
const secureStore = vi.hoisted(() => ({ data: new Map<string, string>(), failSubstr: null as string | null }));
const botNotifs = vi.hoisted(() => [] as Array<[string, string]>);
vi.mock('./callAlerts',()=>({startCallAlert:()=>()=>{}}));
vi.mock('react', async () => (await import('./testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  Settings: { get: () => undefined },
  StyleSheet: { create: (a: unknown) => a },
  View: 'VIEW',
  ActivityIndicator: 'LOAD',
  BackHandler: { addEventListener: () => ({ remove: () => {} }) },
  AppState: appState,
  Linking: {getInitialURL:async()=>null,addEventListener:()=>({remove:()=>{}})},
}));
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  getItemAsync: async (key: string) => secureStore.data.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    if (secureStore.failSubstr && key.includes(secureStore.failSubstr)) {
      throw new Error('storage full');
    }
    secureStore.data.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    secureStore.data.delete(key);
  },
}));
vi.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaProvider: 'SafeAreaProvider', initialWindowMetrics: null }));
vi.mock('./callVoice', () => ({ loadCallVoice: () => null }));
vi.mock('./callNotifications', () => ({
  dismissIncomingCallNotification: async () => {},
  presentIncomingCallNotification: async () => {},
}));
const notif = vi.hoisted(() => ({ onDecision: null as null | ((d: any, m: any) => void) }));
vi.mock('./approvalNotificationService', () => ({
  configureApprovalNotificationHandler: () => {},
  registerApprovalNotificationCategory: async () => {},
  subscribeToApprovalNotificationResponses: (o: { onDecision: (d: any, m: any) => void }) => {
    notif.onDecision = o.onDecision;
    return () => {};
  },
  dismissApprovalNotification: async () => {},
  dismissAllApprovalNotifications: async () => {},
  generateApprovalNotificationNonce: () => 'nonce',
  presentApprovalNotification: async () => {},
  presentBotReplyNotification: async (id: string, title: string) => {
    botNotifs.push([id, title]);
  },
  requestApprovalNotificationPermission: async () => true,
  authenticateForApprovalAction: async () => true,
}));
// Strings come back as their own key, so a test can look for `approvalDetailsMissing`.
vi.mock('./i18n', () => ({
  I18nProvider: 'I18nProvider',
  useI18n: () => ({ locale: 'en', t: new Proxy({}, { get: (_, k) => String(k) }) }),
  formatString: (s: string) => s,
}));
vi.mock('./theme', () => ({
  ThemeProvider: 'ThemeProvider',
  useTheme: () => ({ theme: { isLight: false }, reducedMotion: true, platformStyle: 'ios' }),
}));
vi.mock('./homeMapping', () => ({ mapIrohHomeCards: () => ({ stats: [], computer: undefined, resume: undefined }) }));
vi.mock('./useDeskTransport', () => ({ useDeskTransport: () => ({}) }));
for (const [mod, name] of [
  ['./components/ApprovalBanner', 'ApprovalBanner'],
  ['./components/ApprovalSheet', 'ApprovalSheet'],
  ['./components/BotSheet', 'BotSheet'],
  ['./components/HostSheet', 'HostSheet'],
  ['./components/ModelSheet', 'ModelSheet'],
  ['./components/MoreSheet', 'MoreSheet'],
  ['./components/PlusSheet', 'PlusSheet'],
  ['./components/ToastBanner', 'ToastBanner'],
  ['./screens/CallScreen', 'CallScreen'],
  ['./screens/ChangesScreen', 'ChangesScreen'],
  ['./screens/NotificationsScreen', 'NotificationsScreen'],
  ['./screens/PairingScreen', 'PairingScreen'],
  ['./screens/PermissionScreen', 'PermissionScreen'],
  ['./screens/SessionScreen', 'SessionScreen'],
  ['./screens/SessionsScreen', 'SessionsScreen'],
  ['./screens/SettingsScreen', 'SettingsScreen'],
  ['./screens/StartScreen', 'StartScreen'],
] as const) {
  vi.doMock(mod, () => ({ [name]: name }));
}

const slug = 'real-session';
const permissionId = 'unit:tool:request-1';
const nowSec = () => Math.floor(Date.now() / 1000);

type Perm = { id: string; slug: string; message: string | null; tool?: string | null; input?: string | null; ts: number; inputTruncated?: boolean } | 'forbidden';

async function shell(
  perms: () => Perm[] | 'forbidden',
  repliesHandler?: (ack: string | null) => Array<{ id: string; name: string; failed: boolean; summary: string; ts: number }>,
  options: { sessions?: () => any[]; send?: () => Promise<unknown> } = {}
) {
  const { DeskMobileShell } = await import('../App');
  const { IrohTransport } = await import('./irohTransport');
  const requests: any[] = [];
  const native = {
    generateSecretKey: () => 'k',
    publicId: async () => 'id',
    connect: async () => 1,
    close: async () => {},
    request: async (_: number, raw: string) => {
      const r = JSON.parse(raw);
      requests.push(r);
      const p = perms();
      const responses: Record<string, unknown> = {
        listSessions: { type: 'sessions', sessions: options.sessions?.() ?? [{ slug, agent: 'claude', path: '/fixture' }] },
        deskInfo: { type: 'deskInfo', info: { name: 'fake', os: 'macos', worktrees: 1, activeSessions: 0 } },
        listPermissions: p === 'forbidden' ? { type: 'error', code: 'forbidden', message: 'disabled' } : { type: 'permissions', requests: p },
        pendingCalls: { type: 'pendingCalls', calls: [] },
        botReplies: {
          type: 'botReplies',
          replies: repliesHandler
            ? repliesHandler(r.ack ?? null)
            : r.ack
              ? []
              : [{ id: 'run-1', name: 'Report', failed: false, summary: 'Output', ts: nowSec() }],
        },
        readLines: { type: 'lines', slug, text: 'preview' },
        sendText: r.type === 'sendText' && options.send ? await options.send() : { type: 'sent' },
        answerPermission: { type: 'answered' },
        callStart: {type:'callStarted',callId:'text-call',greeting:null},
        callSay: {type:'callReply',text:'Real answer'},
        callEnd: {type:'callEnded'},
      };
      if (!responses[r.type]) throw new Error('unknown message ' + raw);
      return JSON.stringify(responses[r.type]);
    },
  };
  const transport = new IrohTransport(native as any, 'key', { node: 'fixture', relay: null, addrs: [] });
  const view = () => rt.render(() => DeskMobileShell({ transport, deskNotice: null }));
  view();
  await flush();
  view();
  await flush();
  return { view, requests };
}

let rt: Runtime;
beforeEach(() => {
  vi.useFakeTimers();
  appState.currentState = 'active';
  secureStore.data.clear();
  secureStore.failSubstr = null;
  botNotifs.length = 0;
  rt = createRuntime();
});
afterEach(() => {
  rt.unmount();
  vi.useRealTimers();
});

describe('app shell against a real transport', () => {
  it('receives and acknowledges real bot replies independently of terminal access', async () => {
    const { view, requests } = await shell(() => 'forbidden');
    findProps(view(), 'StartScreen').onOpenNotifications();
    const list = () => findProps(view(), 'NotificationsScreen').notifications;
    expect(list()).toMatchObject([{ id: 'run-1', descPl: 'Output', tone: 'emerald' }]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(requests.filter((r) => r.type === 'botReplies')).toEqual([
      { type: 'botReplies', ack: null }, { type: 'botReplies', ack: 'run-1' },
    ]);
    expect(list()).toHaveLength(1);
  });

  it('notifies every bot reply in a background batch and acks only what was stored', async () => {
    let queue: Array<{ id: string; name: string; failed: boolean; summary: string; ts: number }> = [];
    const { view, requests } = await shell(
      () => 'forbidden',
      (ack) => {
        if (ack) {
          const i = queue.findIndex((r) => r.id === ack);
          if (i >= 0) queue = queue.slice(i + 1);
        }
        return queue.slice();
      }
    );
    findProps(view(), 'StartScreen').onOpenSettings();
    findProps(view(), 'SettingsScreen').onToggleApprovalNotifications();
    await flush();
    view();
    appState.currentState = 'background';
    queue = [
      { id: 'run-1', name: 'One', failed: false, summary: 'First', ts: nowSec() },
      { id: 'run-2', name: 'Two', failed: true, summary: 'Second', ts: nowSec() },
    ];
    secureStore.failSubstr = 'run-2';
    await vi.advanceTimersByTimeAsync(5000);
    await flush();
    expect(botNotifs).toEqual([['run-1', 'One · botRunDone']]);

    secureStore.failSubstr = null;
    queue.push({ id: 'run-3', name: 'Three', failed: false, summary: 'Third', ts: nowSec() });
    await vi.advanceTimersByTimeAsync(5000);
    await flush();
    expect(botNotifs).toEqual([
      ['run-1', 'One · botRunDone'],
      ['run-2', 'Two · botRunFailed'],
      ['run-3', 'Three · botRunDone'],
    ]);

    await vi.advanceTimersByTimeAsync(5000);
    await flush();
    // Startup poll saw an empty queue (nothing to ack yet), so the next poll sends ack: null again.
    expect(requests.filter((r) => r.type === 'botReplies').map((r) => r.ack)).toEqual([
      null,
      null,
      'run-1',
      'run-3',
    ]);
  });

  it('M08 the home screen loads without terminal access and recovers when it is switched on', async () => {
    let allowed = false;
    const real: Perm[] = [{ id: permissionId, slug, message: 'Write\nfile_path: a.txt', tool: 'Write', input: 'file_path: a.txt', ts: nowSec() }];
    const { view } = await shell(() => (allowed ? real : 'forbidden'));
    expect(findProps(view(), 'LOAD')).toBeUndefined();
    const home = findProps(view(), 'StartScreen');
    expect(home).toBeTruthy();
    expect(home.accessOff).toBe(true); // a visible state, not an endless spinner
    expect(home.pendingRequests).toEqual([]);

    allowed = true;
    await vi.advanceTimersByTimeAsync(5000);
    await flush();
    view();
    await flush();
    const after = findProps(view(), 'StartScreen');
    expect(after.accessOff).toBe(false);
    expect(after.pendingRequests).toHaveLength(1);
  });

  it('M09 an inspected request shows its real tool and target, never the demo migration', async () => {
    const { view, requests } = await shell(() => [
      { id: permissionId, slug, message: 'Write\nfile_path: unit.txt', tool: 'Write', input: 'file_path: unit.txt', ts: nowSec() },
    ]);
    findProps(view(), 'StartScreen').onInspectPermission(permissionId);
    const sheet = findProps(view(), 'ApprovalSheet');
    expect(sheet.visible).toBe(true);
    expect(sheet.meta).toBeNull(); // no demo card
    expect(sheet.real.view.tool).toBe('Write');
    expect(sheet.real.view.inputLines).toEqual(['file_path: unit.txt']);
    expect(sheet.real.block).toBeNull();
    sheet.onApprove();
    await flush();
    expect(requests.find((r) => r.type === 'answerPermission')).toMatchObject({ id: permissionId, allow: true });
  });

  it('M09b a request without details or an old one cannot be approved from the phone', async () => {
    const { view, requests } = await shell(() => [
      { id: 'a:tool:1', slug, message: null, ts: nowSec() },
      { id: 'b:tool:2', slug, message: 'Bash\ncommand: ls', tool: 'Bash', input: 'command: ls', ts: nowSec() - 3600 },
    ]);
    const home = findProps(view(), 'StartScreen');
    expect(home.approvalBlocked).toEqual({ 'a:tool:1': 'missing', 'b:tool:2': 'stale' });
    home.onApprovePermission('a:tool:1');
    home.onApprovePermission('b:tool:2');
    await flush();
    expect(requests.find((r) => r.type === 'answerPermission')).toBeUndefined();
    home.onRejectPermission('a:tool:1'); // declining stays possible
    await flush();
    expect(requests.find((r) => r.type === 'answerPermission')).toMatchObject({ id: 'a:tool:1', allow: false });
  });

  it('M09c the home card Approve opens the sheet with the full input and answers nothing', async () => {
    const { view, requests } = await shell(() => [
      { id: permissionId, slug, message: 'Write', tool: 'Write', input: 'content: x\nfile_path: /etc/hosts', ts: nowSec() },
    ]);
    findProps(view(), 'StartScreen').onApprovePermission(permissionId);
    await flush();
    expect(requests.find((r) => r.type === 'answerPermission')).toBeUndefined();
    const sheet = findProps(view(), 'ApprovalSheet');
    expect(sheet.visible).toBe(true);
    expect(sheet.real.view.inputLines).toEqual(['content: x', 'file_path: /etc/hosts']);
    sheet.onApprove(); // only the sheet answers
    await flush();
    expect(requests.find((r) => r.type === 'answerPermission')).toMatchObject({ id: permissionId, allow: true });
  });

  it('M09d a truncated request says it is too long, not that details are missing', async () => {
    const { view, requests } = await shell(() => [
      { id: permissionId, slug, message: 'Bash', tool: 'Bash', input: 'command: ls', inputTruncated: true, ts: nowSec() },
    ]);
    const home = findProps(view(), 'StartScreen');
    expect(home.approvalBlocked).toEqual({ [permissionId]: 'truncated' });
    // The approval screen's Approve goes through the same guard as every other approve path.
    notif.onDecision!({ type: 'open', requestId: permissionId, reason: 'tap' }, {});
    await flush();
    findProps(view(), 'PermissionScreen').onApprove(permissionId);
    await flush();
    expect(requests.find((r) => r.type === 'answerPermission')).toBeUndefined();
    expect(findProps(view(), 'ToastBanner').message).toBe('approvalTruncated');
  });

  it('M09e a notification Allow response opens the approval screen and never approves', async () => {
    const { view, requests } = await shell(() => [
      { id: permissionId, slug, message: 'Write', tool: 'Write', input: 'file_path: a.txt', ts: nowSec() },
    ]);
    const { resolveApprovalNotificationAction } = await import('./approvalNotifications');
    const data = { kind: 'permission_request', requestId: permissionId, nonce: 'nonce' };
    for (const platform of ['ios', 'android']) {
      const decision = resolveApprovalNotificationAction({
        actionIdentifier: 'allow',
        data,
        defaultActionIdentifier: 'default',
        platform,
        pendingRequestIds: new Set([permissionId]),
        expectedNonces: new Map([[permissionId, 'nonce']]),
      });
      notif.onDecision!(decision, { responseDateMs: Date.now(), actionIdentifier: 'allow', data, defaultActionIdentifier: 'default' });
      await flush();
      view();
    }
    expect(requests.find((r) => r.type === 'answerPermission')).toBeUndefined();
    expect(findProps(view(), 'PermissionScreen').focusedRequestId).toBe(permissionId);
  });

  it('M10 sending from a selected real session targets that session, not a demo slug', async () => {
    const { view, requests } = await shell(() => []);
    findProps(view(), 'StartScreen').onOpenAllSessions();
    const list = findProps(view(), 'SessionsScreen');
    list.onOpenSession(list.sessions[0]);
    findProps(view(), 'SessionScreen').onChangeDraft('example');
    findProps(view(), 'SessionScreen').onSend();
    await flush();
    const sent = requests.find((r) => r.type === 'sendText');
    expect(sent).toMatchObject({ slug, text: 'example' });
  });

  it('M10b with no session selected nothing is sent anywhere', async () => {
    const { view, requests } = await shell(() => []);
    findProps(view(), 'StartScreen').onOpenSession(999);
    findProps(view(), 'SessionScreen').onChangeDraft('example');
    findProps(view(), 'SessionScreen').onSend();
    await flush();
    expect(requests.find((r) => r.type === 'sendText')).toBeUndefined();
  });
});

describe('connected screens never show the fixture', () => {
  it('uses the real projects, tabs and an honest missing metadata state', async () => {
    const {view} = await shell(() => []);
    const home = findProps(view(), 'StartScreen');
    expect(home.real).toBe(true);
    expect(home.projects[0].name).toBe('/fixture');
    expect(home.projects[0].worktrees[0].sessions[0].slug).toBe(slug);
    expect(home.bots).toEqual([]);
    expect(home.usageRows).toEqual([]);
    home.onOpenSession(0);
    const session = findProps(view(), 'SessionScreen');
    expect(session.liveSession.title).toBe(slug);
    expect(session.tabs.map((s: {slug: string}) => s.slug)).toEqual([slug]);
    await flush();
    expect(findProps(view(), 'SessionScreen').liveSession.text).toBe('preview');
    session.onOpenChanges();
    expect(findProps(view(), 'ChangesScreen').unavailable).toBeTruthy();
  });
  it('opens the actual session from a home card and sends to that session', async () => {
    const {view, requests} = await shell(() => []);
    findProps(view(), 'StartScreen').onOpenSession(0);
    findProps(view(), 'SessionScreen').onChangeDraft('home message');
    findProps(view(), 'SessionScreen').onSend();
    await flush();
    expect(requests.find(r => r.type === 'sendText')).toMatchObject({slug, text:'home message'});
  });
  it('removes demo network and simulation controls from real settings', async () => {
    const {view} = await shell(() => []);
    findProps(view(), 'StartScreen').onOpenSettings();
    expect(findProps(view(), 'SettingsScreen').real).toBe(true);
    findProps(view(), 'SettingsScreen').onOpenPairing();
    expect(findProps(view(), 'PairingScreen').real).toBe(true);
  });
});

describe('real session routing and refresh', () => {
  const twoSessions = () => [
    {slug, agent:'claude', path:'/fixture', state:'idle',instance:0},
    {slug:'second',agent:'shell',path:'/other',state:'idle',instance:0},
  ];
  it('switching a tab sends to its slug, not the previously opened session', async () => {
    const {view,requests} = await shell(()=>[],undefined,{sessions:twoSessions});
    findProps(view(),'StartScreen').onOpenSession(0);
    findProps(view(),'SessionScreen').onSelectTab(1);
    findProps(view(),'SessionScreen').onChangeDraft('for second');
    findProps(view(),'SessionScreen').onSend(); await flush();
    expect(requests.find(r=>r.type==='sendText')).toMatchObject({slug:'second',text:'for second'});
  });
  it('prevents a double send and does not clear a draft in a different session', async () => {
    let finish!: (v:unknown)=>void;
    const {view,requests} = await shell(()=>[],undefined,{sessions:twoSessions,send:()=>new Promise(r=>{finish=r;})});
    findProps(view(),'StartScreen').onOpenSession(0);
    findProps(view(),'SessionScreen').onChangeDraft('first draft');
    const before=findProps(view(),'SessionScreen');
    before.onSend(); before.onSend(); await flush();
    expect(requests.filter(r=>r.type==='sendText')).toHaveLength(1);
    before.onSelectTab(1);
    findProps(view(),'SessionScreen').onChangeDraft('keep second');
    finish({type:'sent'}); await flush();
    expect(findProps(view(),'SessionScreen').draft).toBe('keep second');
  });
  it('preserves the draft when the desktop refuses the send', async () => {
    const {view} = await shell(()=>[],undefined,{send:async()=>({type:'error',code:'forbidden',message:'disabled'})});
    findProps(view(),'StartScreen').onOpenSession(0);
    findProps(view(),'SessionScreen').onChangeDraft('do not lose');
    findProps(view(),'SessionScreen').onSend(); await flush();
    expect(findProps(view(),'SessionScreen').draft).toBe('do not lose');
    expect(findProps(view(),'ToastBanner').message).toBe('sendFailedToast');
  });
  it('refreshes available sessions and opens the session belonging to an approval', async () => {
    let available=twoSessions().slice(0,1);
    const {view} = await shell(()=>[{id:permissionId,slug:'second',tool:'Read',input:'path: x',message:'Read',ts:nowSec()}],
      undefined,{sessions:()=>available});
    available=twoSessions();
    await vi.advanceTimersByTimeAsync(10000); await flush();
    findProps(view(),'StartScreen').onInspectPermission(permissionId);
    findProps(view(),'ApprovalSheet').onOpenSession();
    expect(findProps(view(),'SessionScreen').liveSession.title).toBe('second');
  });
  it('updates tool details even when id, message and timestamp stay the same', async () => {
    const time=nowSec();
    let input='path: first';
    const {view} = await shell(()=>[{id:permissionId,slug,tool:'Read',input,message:'Read',ts:time}]);
    findProps(view(),'StartScreen').onInspectPermission(permissionId);
    expect(findProps(view(),'ApprovalSheet').real.view.inputLines).toEqual(['path: first']);
    input='path: second';
    await vi.advanceTimersByTimeAsync(5000); await flush();
    expect(findProps(view(),'ApprovalSheet').real.view.inputLines).toEqual(['path: second']);
  });
});

describe('answer call by text', () => {
  it('keeps the call and sends text through callSay instead of opening the first unrelated session', async () => {
    const {view,requests}=await shell(()=>[]);
    findProps(view(),'StartScreen').onOpenSettings();
    findProps(view(),'SettingsScreen').onTriggerCall();
    findProps(view(),'CallScreen').onReplyText();
    await flush();
    const call=findProps(view(),'CallScreen');
    expect(call.real.textReply).toBeDefined();
    call.real.textReply.onChange('My call reply');
    findProps(view(),'CallScreen').real.textReply.onSend();
    await flush();
    expect(requests.find(r=>r.type==='callSay')).toMatchObject({callId:'text-call',text:'My call reply'});
    expect(requests.some(r=>r.type==='sendText')).toBe(false);
  });
});
