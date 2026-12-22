import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, type Runtime } from './testing/hookRuntime';
vi.mock('react', async () => (await import('./testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({
  View: 'View', Text: 'Text', TextInput: 'TextInput', ScrollView: 'ScrollView', Image: 'Image',
  Pressable: 'Pressable', KeyboardAvoidingView: 'KeyboardAvoidingView',
  Animated: {
    Value: class { setValue() {} interpolate() { return 1; } },
    View: 'AnimatedView',
    loop: () => ({start() {}, stop() {}}),
    sequence: () => ({}), delay: () => ({}), timing: () => ({}),
  },
  Platform: { OS: 'ios' }, StyleSheet: { create: (s: unknown) => s }, StatusBar: {currentHeight:0},
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({left:0,right:0,top:0,bottom:34}) }));
vi.mock('./theme', () => ({
  useTheme: () => ({ theme: { canvas:'#000', elevated:'#111', fg:'#fff', fgMuted:'#aaa' }, platformStyle:'ios', themeId:'dark', setThemeId:vi.fn(), setPlatformStyle:vi.fn() }),
  FONTS: {sans:'sans',mono:'mono'}, RADII: {card:16,pill:99,xl:12},
  THEME_ORDER:[], THEMES:{}, withAlpha:(s:string)=>s,
}));
vi.mock('./i18n', () => ({
  useI18n: () => ({locale:'pl', t:new Proxy({}, {get:(_,k)=>String(k)}), setLocale:vi.fn()}),
  formatString:(s:string)=>s,
}));
vi.mock('./components/Icons', async (original) => Object.fromEntries(Object.keys(await original() as object).map(k => [k, 'Icon:' + k])));
vi.mock('./components/QrScanner', () => ({ QrScanner: 'QrScanner' }));
vi.mock('./components/SwitchToggle', () => ({ SwitchToggle: 'SwitchToggle' }));
vi.mock('./components/Avatar', () => ({Avatar:'Avatar'}));
vi.mock('./components/BottomSheet', () => ({BottomSheet:({children,title}:any) => <ViewStub title={title}>{children}</ViewStub>}));
const ViewStub = 'View' as any;

import { CallScreen } from './screens/CallScreen';
import { StartScreen } from './screens/StartScreen';
import { SessionScreen } from './screens/SessionScreen';
import { ChangesScreen } from './screens/ChangesScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { PairingScreen } from './screens/PairingScreen';
import { MoreSheet } from './components/MoreSheet';
import { NotificationsScreen } from './screens/NotificationsScreen';
import { liveMetadata, liveRoute } from './liveData';
import { liveTexts } from './liveTexts';

let rt: Runtime;
beforeEach(()=>{rt=createRuntime();});
afterEach(()=>rt.unmount());
function expand(node: any): any {
  if (Array.isArray(node)) return node.map(expand);
  if (!node || typeof node !== 'object') return node;
  if (typeof node.type === 'function') return expand(node.type(node.props));
  return {...node, props:{...node.props, children:expand(node.props?.children)}};
}
function nodes(node:any, type:string): any[] {
  if (Array.isArray(node)) return node.flatMap(n=>nodes(n,type));
  if (!node || typeof node !== 'object') return [];
  return [...(node.type===type?[node.props]:[]), ...nodes(node.props?.children,type)];
}
function text(node:any): string {
  if (Array.isArray(node)) return node.map(text).join(' ');
  if (!node || typeof node==='boolean') return '';
  if (typeof node !== 'object') return String(node);
  return [node.props?.title ?? '', text(node.props?.children)].join(' ');
}
const view = (fn:()=>any) => rt.render(()=>expand(fn()));
const m = liveMetadata([],null,'paired');
const route = liveRoute(null,false);
const defaults:any = new Proxy({}, {get:()=>vi.fn()});
const args = (extra:any) => ({...extra, ...Object.fromEntries([
  'onBack','onOpenSettings','onOpenNotifications','onOpenHostSheet','onResumeSession','onOpenSession','onOpenAllSessions',
  'onOpenPairing','onNewWorktree','onRefreshUsage','onApprovePermission','onRejectPermission','onInspectPermission','onOpenBot',
  'onSelectTab','onNewTab','onOpenChanges','onOpenMore','onToggleWorked','onChangeDraft','onOpenPlus','onOpenModel','onToggleDictate','onSend',
  'onChangeTermInput','onSubmitTerm','onPressTermKey','onPressLocalhost','onRefresh','onSwitchNet','onSaveRemoteSettings',
  'onToggleApprovalNotifications','onTriggerBanner','onTriggerCall','onOpenPermissions','onResetDemo','onResetPair','onSimulateScan',
  'onToggleManual','onChangeCode','onSubmitCode','onToggleTunnel','onGoStart','onGoSession','onClose','onGoChanges','onGoSessions','onGoSettings',
  'onMarkAllRead','onOpenNotification',
].map(k=>[k,defaults[k]]))});
describe('connected UI content', () => {
  it('keeps Start sections but uses one-sentence empty states, never fixture counts or bots', () => {
    const tree = view(()=>StartScreen(args({real:true, activeHost:m.hosts[0],route,unreadCount:0,homeStats:[],
      computerCard:{name:'Real Desk',connected:false,statusText:'Offline',metaText:''},
      resumeCard:{title:'Brak sesji',subtitle:'',avatar:'shell',dot:'muted',disabled:true},
      pendingRequests:[],permissionMeta:{},usageRows:[],projects:[],bots:[],
    })));
    expect(text(tree)).toContain(liveTexts('pl').usage);
    expect(text(tree)).toContain(liveTexts('pl').projects);
    expect(text(tree)).toContain(liveTexts('pl').bots);
    expect(text(tree)).not.toMatch(/webhook-retry|acme|botsActiveCount|resumeTitle/);
  });
  it('shows only actual output with a 16px composer and no invented PR/tools/model', () => {
    const tree=view(()=>SessionScreen(args({
      liveSession:{title:'real-session',text:'From the real desktop',error:'',loading:false,selected:true,sending:false,refresh:vi.fn()},
      tabs:[],activeTab:0,activeHost:m.hosts[0],route,draft:'Hello',workedTools:[],claudeMsgs:[],codexMsgs:[],termLog:[],
    })));
    expect(text(tree)).toContain('From the real desktop');
    expect(text(tree)).not.toMatch(/webhook-retry|PR #418|21:38|pnpm test/);
    const input=nodes(tree,'TextInput')[0];
    expect(input.editable).toBe(true);
    expect(input.style.some((s:any)=>s.fontSize===16)).toBe(true);
    expect(nodes(tree,'Pressable').find(p=>text(p.children).trim()==='Wyślij')?.disabled).toBe(false);
  });
  it('disables sending when no session is selected and explains the empty screen', () => {
    const tree=view(()=>SessionScreen(args({
      liveSession:{title:'Sesja',text:'',error:'',loading:false,selected:false,sending:false,refresh:vi.fn()},
      tabs:[],activeTab:0,activeHost:m.hosts[0],route,draft:'Hello',
    })));
    expect(text(tree)).toContain(liveTexts('pl').session);
    expect(nodes(tree,'TextInput')[0].editable).toBe(false);
    expect(nodes(tree,'Pressable').find(p=>text(p.children).trim()==='Wyślij')?.disabled).toBe(true);
  });
  it('Git never pretends that a branch, diff, commit or push exists without an endpoint', () => {
    const tree=view(()=>ChangesScreen(args({files:[],unavailable:liveTexts('pl').git})));
    expect(text(tree)).toContain(liveTexts('pl').git);
    expect(text(tree)).not.toContain('fix/webhook-retry');
    expect(nodes(tree,'TextInput')).toHaveLength(0);
  });
  it('settings show the real transport and do not offer fake network saves or demo triggers', () => {
    const tree=view(()=>SettingsScreen(args({real:true,activeHost:m.hosts[0],route,devices:[],remoteSettings:{relayUrl:null,cloudflareTunnel:null}})));
    expect(text(tree)).toContain(liveTexts('pl').network);
    expect(text(tree)).toContain(liveTexts('pl').devices);
    expect(text(tree)).not.toMatch(/settingsTransportMock|settingsResetDemo|settingsShowBanner/);
    expect(nodes(tree,'TextInput')).toHaveLength(0);
  });
  it('pairing accepts a full link without a fake QR, six-digit restriction or simulated tunnel', () => {
    const tree=view(()=>PairingScreen(args({real:true,pairCode:'desk://pair/test'})));
    const input=nodes(tree,'TextInput')[0];
    expect(input.value).toBe('desk://pair/test');
    expect(input.maxLength).toBeUndefined();
    expect(input.keyboardType).not.toBe('numeric');
    expect(text(tree)).not.toMatch(/482910|MacBook Pro|pairTunnelStep/);
  });
  it('a scanned pairing code goes straight to pairing', () => {
    const onScanCode=vi.fn();
    const tree=view(()=>PairingScreen(args({real:true,pairCode:'',onScanCode})));
    nodes(tree,'QrScanner')[0].onCode('desk://pair/scanned');
    expect(onScanCode).toHaveBeenCalledWith('desk://pair/scanned');
  });
  it('More uses the live session title and contains no simulated approval banner', () => {
    const tree=view(()=>MoreSheet(args({visible:true,realTitle:'actual session'})));
    expect(text(tree)).toContain('actual session');
    expect(text(tree)).not.toContain('webhook-retry');
    expect(text(tree)).not.toContain('moreBanner');
    expect(text(tree)).not.toContain('moreCall');
    expect(text(tree)).toContain('Rozmowa z agentem');
  });
  it('notifications show an empty sentence, not blank Today and Yesterday groups', () => {
    const tree=view(()=>NotificationsScreen(args({notifications:[],readIds:{}})));
    expect(text(tree)).toContain('Nie ma jeszcze powiadomień');
    expect(text(tree)).not.toContain('yesterday');
  });
});

it('offers a 16px text reply in the real call and disables microphone and speaker controls', () => {
  const send=vi.fn();
  const tree=view(()=>CallScreen({
    callState:'live',callSec:2,callLines:[{id:'one',who:'a',text:'Actual question'}],
    scriptLength:0,callMuted:false,callSpeaker:false,callApproved:false,route,
    real:{title:'Real',subtitle:'',liveTitle:'Real',status:'Text only',onBargeIn:vi.fn(),
      textReply:{value:'My reply',busy:false,onChange:vi.fn(),onSend:send}},
    onDecline:vi.fn(),onReplyText:vi.fn(),onAnswer:vi.fn(),onToggleMute:vi.fn(),onToggleSpeaker:vi.fn(),onApproveVoice:vi.fn(),onEnd:vi.fn(),
  }));
  expect(text(tree)).toContain('Actual question');
  const input=nodes(tree,'TextInput')[0];
  expect(input.style.some((s:any)=>s.fontSize===16)).toBe(true);
  const buttons=nodes(tree,'Pressable');
  const submit=buttons.find(b=>b.accessibilityLabel==='Wyślij');
  expect(submit.disabled).toBe(false); submit.onPress(); expect(send).toHaveBeenCalledOnce();
  expect(buttons.filter(b=>b.accessibilityState?.selected===false).every(b=>b.disabled)).toBe(true);
});

it("uses the call machine state, not translated display text, for the avatar", () => {
  const tree = view(() => CallScreen({
    callState: "live", callSec: 1, callLines: [], scriptLength: 0,
    callMuted: false, callSpeaker: true, callApproved: false, route,
    real: { title: "Agent", subtitle: "", liveTitle: "Agent", phase: "speaking", error: null,
      status: "Tap to interrupt", onBargeIn: vi.fn() },
    onDecline: vi.fn(), onReplyText: vi.fn(), onAnswer: vi.fn(), onToggleMute: vi.fn(),
    onToggleSpeaker: vi.fn(), onApproveVoice: vi.fn(), onEnd: vi.fn(),
  }));
  expect(nodes(tree, "Avatar").every((a) => a.state === "speaking")).toBe(true);
  expect(nodes(tree, "Avatar").length).toBeGreaterThan(0);
});
