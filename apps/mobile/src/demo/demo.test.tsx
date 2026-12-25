import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, findProps, flush, type Runtime } from '../testing/hookRuntime';

const env = vi.hoisted(() => ({
  locale: 'en', looks: [] as string[], locales: [] as string[], opened: [] as string[], touched: [] as string[], back: null as null | (() => boolean),
  names: (...all: string[]) => Object.fromEntries(all.map((n) => [n, n])),
}));
/** Anything that reaches the store of the phone, the native module or the notifications is written down. */
const guarded = (name: string, ...all: string[]) => Object.fromEntries(all.map((n) => [n, async () => { env.touched.push(`${name}.${n}`); return null; }]));

vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({
  StyleSheet: { create: (s: unknown) => s }, View: 'View',
  BackHandler: { addEventListener: (_: string, run: () => boolean) => { env.back = run; return { remove: () => { env.back = null; } }; } },
  Linking: { openURL: async (url: string) => { env.opened.push(url); } },
}));
vi.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
vi.mock('expo-secure-store', () => guarded('store', 'getItemAsync', 'setItemAsync', 'deleteItemAsync'));
vi.mock('expo-notifications', () => guarded('notifications', 'getPermissionsAsync', 'requestPermissionsAsync', 'scheduleNotificationAsync', 'getDevicePushTokenAsync'));
vi.mock('../../modules/desk-iroh/src', () => ({ loadDeskIroh: () => { env.touched.push('iroh'); return null; } }));
vi.mock('../i18n', () => ({ useI18n: () => ({ locale: env.locale, setLocale: (l: string) => env.locales.push(l) }) }));
vi.mock('../theme', () => ({ useTheme: () => ({ look: 'obsidian', setLook: (id: string) => env.looks.push(id) }) }));
vi.mock('./DemoBar', () => env.names('DemoBar'));
vi.mock('./DrawnScreen', () => ({ ...env.names('DrawnScreen'), DRAWN: { w: 1440, h: 900 } }));
vi.mock('../components/Toast', () => env.names('Toast'));
vi.mock('../desk/ui', () => ({ C: {}, ICON: {}, IconButton: 'IconButton' }));
vi.mock('../desk/ComputerScreens', () => ({ ...env.names('ComputerScreen', 'RemoteScreen'), computerState: () => 'state' }));
vi.mock('../desk/Evening', () => env.names('EveningCard', 'EveningRow', 'EveningSheet'));
vi.mock('../desk/Home',() => env.names('HomeScreen'));
vi.mock('../desk/ListScreens', () => env.names('BotsScreen', 'UsageScreen', 'Tabs'));
vi.mock('../desk/Mockups', () => env.names('MockupsScreen'));
vi.mock('../desk/MoreScreens', () => env.names('MoreScreen', 'SettingsScreen'));
vi.mock('../desk/Sessions', () => env.names('SessionsScreen'));
vi.mock('../desk/ChatScreen', () => env.names('ChatScreen'));
vi.mock('../desk/ChatSheets', () => env.names('OptionsSheet'));
vi.mock('../desk/Composer', () => env.names('Composer'));
vi.mock('../desk/ReportSheet', () => env.names('ReportSheet'));
vi.mock('../desk/Sheets',() => env.names('ListSheet'));
vi.mock('../desk/Talks', () => env.names('TalksScreen'));

import { words } from '../desk/words';
import { PRIVACY_POLICY } from '../privacyPolicy';
import { BOUQUETS, CART, demoData, MORNING, RAIN, TALK } from './data';
import { DemoShell } from './DemoShell';

let rt: Runtime;
const network = vi.fn(async () => { throw new Error('no network in the demo'); });
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 24, 10, 44));
  vi.stubGlobal('fetch', network);
  vi.stubGlobal('XMLHttpRequest', network);
  vi.stubGlobal('WebSocket', network);
  Object.assign(env, { locale: 'en', looks: [], locales: [], opened: [], touched: [] });
  network.mockClear();
  rt = createRuntime();
});
afterEach(() => { rt.unmount(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function demo() {
  const onExit = vi.fn();
  const view = () => rt.render(() => DemoShell({ onExit }));
  const get = (name: string) => { view(); return findProps(view(), name); };
  return { onExit, get, toast: () => get('Toast').message, composer: () => get('ChatScreen').composer.props };
}
const texts = (chat: any) => chat.turns.flatMap((t: any) => [t.user, ...t.blocks.map((b: any) => b.text ?? b.name)]).filter(Boolean);

describe('the demo', () => {
  it('shows made-up projects, sessions, bots and limits on the real screens', () => {
    const { get } = demo();
    const w = words('en');
    expect(get('HomeScreen')).toMatchObject({ greeting: 'Good morning', note: '1 agent is working, 1 thing waits for you', online: true });
    expect(get('HomeScreen').waits).toMatchObject([{ kind: 'approval', title: 'Cart on the phone', code: 'npm run deploy:preview', whole: true }]);
    expect(get('Tabs')).toMatchObject({ tab: 'start', waiting: 1 });
    get('Tabs').onOpen('sessions');
    expect(get('SessionsScreen').places.map((p: any) => [p.name, p.branches[0].rows.map((r: any) => [r.title, r.group])])).toEqual([
      ['flower-shop', [['Cart on the phone', 'waiting'], ['Bouquet filters', 'working']]], ['weather-app', [['Rain chart', 'ready']]],
    ]);
    get('SessionsScreen').onComputer();
    expect(get('ComputerScreen').computer).toMatchObject({ name: 'Demo computer', battery: { percent: 82 } });
    get('Tabs').onOpen('more');
    get('MoreScreen').onOpen('bots');
    expect(get('BotsScreen').data.bots.map((b: any) => b.name)).toEqual(['Morning review', 'Night tests']);
    get('BotsScreen').onBack();
    get('MoreScreen').onOpen('usage');
    expect(get('UsageScreen').accounts.map((a: any) => [a.agent, ...a.windows.map((v: any) => v.usedPercent)])).toEqual([['claude', 42, 26], ['codex', 18, 11]]);
    get('Tabs').onOpen('mockups');
    expect(get('MockupsScreen').mockups).toEqual([]);
    expect(w.mockups.none).toBeTruthy();
  });

  it('stands under its bar on every screen, and "Exit" is always there', () => {
    const { get, onExit } = demo();
    const under = (screen: string) => { const bar = get('DemoBar'); expect(findProps({ props: bar }, screen), screen).toBeTruthy(); bar.onExit(); };
    const visit = (tab: string, screen: string) => { get('Tabs').onOpen(tab); under(screen); };
    visit('start', 'HomeScreen');
    visit('sessions', 'SessionsScreen');
    visit('talks', 'TalksScreen');
    visit('mockups', 'MockupsScreen');
    visit('more', 'MoreScreen');
    for (const [place, screen] of [['computer', 'ComputerScreen'], ['bots', 'BotsScreen'], ['usage', 'UsageScreen'], ['settings', 'SettingsScreen']]) {
      get('MoreScreen').onOpen(place);
      under(screen);
      get(screen).onBack();
    }
    get('MoreScreen').onOpen('computer');
    get('ComputerScreen').onControl();
    under('RemoteScreen');
    get('RemoteScreen').onClose();
    get('Tabs').onOpen('talks');
    get('TalksScreen').onOpen(TALK);
    under('ChatScreen');
    expect(onExit).toHaveBeenCalledTimes(11);
  });

  it('answers an approval in both ways', () => {
    const { get } = demo();
    get('HomeScreen').onWait(get('HomeScreen').waits[0]);
    expect(get('ChatScreen')).toMatchObject({ ask: { view: { full: 'npm run deploy:preview' }, block: null, where: 'flower-shop, branch main' }, chat: { busy: false, traces: [] } });
    get('ChatScreen').onAnswer(true);
    expect(get('ChatScreen')).toMatchObject({ ask: null, chat: { busy: true, traces: [{ allow: true, what: 'npm run deploy:preview' }] } });
    expect(get('ChatScreen').chat.turns.at(-1).blocks).toMatchObject([{ command: true, detail: 'npm run deploy:preview', state: 'running' }]);
    rt.unmount();
    rt = createRuntime();
    const again = demo();
    again.get('HomeScreen').onReject(again.get('HomeScreen').waits[0]);
    expect(again.get('HomeScreen').waits).toEqual([]);
    again.get('HomeScreen').onOpen(CART);
    expect(texts(again.get('ChatScreen').chat).at(-1)).toBe('All right, I am not publishing a preview. The changes stay in the files.');
  });

  it('says that no AI answers here', () => {
    const { get, composer } = demo();
    get('HomeScreen').onOpen(RAIN);
    composer().onSend();
    expect(get('ChatScreen').chat.turns).toHaveLength(1);
    composer().onDraft('  Hello  ');
    composer().onSend();
    expect(texts(get('ChatScreen').chat).slice(-2)).toEqual(['Hello', 'This is a demo, so no AI model answers here. Once you connect a computer, your agent will answer.']);
    expect(composer().draft).toBe('');
    // An unfinished turn: nothing was answered, so there is nothing to report.
    expect(get('ChatScreen').chat.turns.at(-1).ended).toBe(0);
  });

  it('shows how an answer is reported, without a way to send it', () => {
    const { get } = demo();
    get('HomeScreen').onOpen(RAIN);
    const [turn] = get('ChatScreen').chat.turns;
    expect(get('ChatScreen').reported(turn.started)).toBe(false);
    get('ChatScreen').onReport(turn, 'GPT');
    expect(get('ReportSheet')).toMatchObject({ answer: { agent: 'Claude', model: 'GPT' } });
    expect(get('ReportSheet').answer.text).toBeTruthy();
    expect(get('ReportSheet').send).toBeUndefined();
    get('ReportSheet').onSent();
    expect(env.back!()).toBe(true);
    expect(!!get('ReportSheet')).toBe(false);
    expect(get('ChatScreen').reported(turn.started)).toBe(true);
  });

  it('says what needs a computer, and moves the pointer over the drawing', () => {
    const { get, toast, composer } = demo();
    const w = words('en');
    const no = (run: () => void) => { get('Toast').onDismiss(); run(); expect(toast()).toBe(w.demo.notHere); };
    no(() => get('HomeScreen').onNew());
    no(() => get('HomeScreen').onVoice());
    no(() => get('HomeScreen').onSearch());
    get('Tabs').onOpen('more');
    for (const place of ['files', 'review', 'voice', 'notifications', 'access', 'remote', 'search']) no(() => get('MoreScreen').onOpen(place));
    get('MoreScreen').onOpen('settings');
    expect(get('SettingsScreen')).toMatchObject({ notices: false, noticesNote: 'Off in the demo', ntfy: null });
    no(() => get('SettingsScreen').onNotices());
    no(() => get('SettingsScreen').onUpdate());
    get('SettingsScreen').onBack();
    get('MoreScreen').onOpen('computer');
    no(() => get('ComputerScreen').onAct('sleep'));
    get('ComputerScreen').onControl();
    const { pointer, note } = get('RemoteScreen');
    expect(note).toBe('A drawn example, not a real screen');
    get('RemoteScreen').onMove(10, -20);
    expect(get('RemoteScreen').pointer).toEqual({ x: pointer.x + 10, y: pointer.y - 20 });
    get('RemoteScreen').onMove(9999, 9999);
    expect(get('RemoteScreen').pointer).toEqual({ x: 1440, y: 900 });
    no(() => get('RemoteScreen').onSend({ kind: 'keys', combo: 'escape' }));
    get('Tabs');
    get('RemoteScreen').onClose();
    get('Tabs').onOpen('sessions');
    get('SessionsScreen').onOpen(BOUQUETS);
    no(() => composer().onDictate());
    for (const press of ['onStop', 'onRetry', 'onModel', 'onMenu']) no(() => get('ChatScreen')[press]());
    for (const press of [(o: any) => o.onAttach('photo'), (o: any) => o.onCall(), (o: any) => o.model.onPress(), (o: any) => o.permission.onPress()]) {
      composer().onAdd();
      expect(get('OptionsSheet')).toMatchObject({ computer: 'Demo computer', where: 'flower-shop, branch main' });
      no(() => press(get('OptionsSheet')));
      expect(!!get('OptionsSheet')).toBe(false);
    }
    composer().onAdd();
    expect(!!get('OptionsSheet')).toBe(true);
    expect(env.back!()).toBe(true);
    expect(!!get('OptionsSheet')).toBe(false);
    get('ChatScreen').onTabs();
    expect(get('Tabs').tab).toBe('sessions');
  });

  it('quotes an answer, and copies nothing to the clipboard of the phone', async () => {
    const { get, composer, toast } = demo();
    get('HomeScreen').onOpen(RAIN);
    expect(await get('ChatScreen').onCopy('text')).toBe(false);
    expect(toast()).toBe(words('en').demo.notHere);
    get('ChatScreen').onQuote('**Done.** The chart is ready.');
    expect(composer().quote).toBe('Done. The chart is ready.');
    composer().onDraft('Thanks');
    composer().onSend();
    expect(get('ChatScreen').chat.turns.at(-1).user).toBe('> Done. The chart is ready.\n\nThanks');
    expect(composer().quote).toBeUndefined();
  });

  it('goes back with the button of Android, and leaves the app only from the first screen', () => {
    const { get, onExit } = demo();
    get('Tabs').onOpen('more');
    get('MoreScreen').onOpen('theme');
    expect(get('ListSheet')).toBeTruthy();
    expect(env.back!()).toBe(true);
    expect(!!get('ListSheet')).toBe(false);
    get('MoreScreen').onOpen('bots');
    expect(!!get('BotsScreen')).toBe(true);
    expect(env.back!()).toBe(true);
    expect(!!get('MoreScreen')).toBe(true);
    expect(env.back!()).toBe(true);
    expect(!!get('HomeScreen')).toBe(true);
    expect(env.back!()).toBe(false);
    expect(onExit).not.toHaveBeenCalled();
  });

  it('has "Done for today": the sheet, the silence, another hour and the return', async () => {
    const { get } = demo();
    const card = () => get('HomeScreen').evening;
    expect(card().type).toBe('EveningRow');
    card().props.onPress();
    expect(get('EveningSheet')).toMatchObject({ night: null, computer: { battery: { percent: 82, charging: false }, evening: { lid: false } } });
    expect(get('EveningSheet').plan.map((r: any) => [r.title, r.state])).toEqual(expect.arrayContaining([['Bouquet filters', 'works'], ['Cart on the phone', 'approval']]));
    expect(env.back!()).toBe(true);
    expect(!!get('EveningSheet')).toBe(false);
    expect(card().type).toBe('EveningRow');

    card().props.onPress();
    expect(await get('EveningSheet').onStart(7, true)).toBe('');
    get('EveningSheet').onClose();
    expect(get('HomeScreen')).toMatchObject({ silent: true, greeting: 'Silence until 7:00', note: '1 session is working. The phone and the Mac are silent.' });
    expect(card()).toMatchObject({ type: 'EveningCard', props: { gathered: { decide: 1 } } });
    card().props.onHour();
    expect(get('EveningSheet')).toMatchObject({ night: { hour: 7, until: new Date(2026, 11, 25, 7).getTime() / 1000 }, computer: { evening: { lid: true } } });
    await get('EveningSheet').onStart(9);
    get('EveningSheet').onClose();
    expect(get('HomeScreen').greeting).toBe('Silence until 9:00');
    card().props.onBack();
    expect(get('HomeScreen')).toMatchObject({ silent: false, greeting: 'Good morning' });
    expect(env.touched).toEqual([]);
  });

  it('starts anew every time', () => {
    const first = demo();
    first.get('HomeScreen').onAllow(first.get('HomeScreen').waits[0]);
    first.get('Tabs').onOpen('more');
    rt.unmount();
    rt = createRuntime();
    expect(demo().get('HomeScreen').waits).toHaveLength(1);
  });

  it('touches neither the store of the phone nor the network, the computer or the notifications', async () => {
    const { get, composer } = demo();
    for (const [tab, screen] of [['start', 'HomeScreen'], ['sessions', 'SessionsScreen'], ['talks', 'TalksScreen'], ['mockups', 'MockupsScreen'], ['more', 'MoreScreen']]) {
      get('Tabs').onOpen(tab);
      expect(get(screen)).toBeTruthy();
    }
    for (const id of [CART, BOUQUETS, RAIN, TALK, MORNING]) {
      get('Tabs').onOpen('talks');
      get('TalksScreen').onOpen(id);
      composer().onDraft('x');
      composer().onSend();
      if (get('ChatScreen').ask) get('ChatScreen').onAnswer(true);
      get('ChatScreen').onBack();
    }
    get('Tabs').onOpen('more');
    get('MoreScreen').onOpen('settings');
    get('SettingsScreen').onLocale('pl');
    get('SettingsScreen').onTheme();
    get('ListSheet').items[1].run();
    get('SettingsScreen').onPolicy();
    await vi.advanceTimersByTimeAsync(120_000);
    await flush();
    expect(env.touched).toEqual([]);
    expect(network).not.toHaveBeenCalled();
    // The language and the theme belong to the app, so only these are kept.
    expect([env.locales, env.looks, env.opened]).toEqual([['pl'], ['light'], [PRIVACY_POLICY.en]]);
  });

  it('says everything in both languages', () => {
    const at = new Date(2026, 11, 24, 10, 44).getTime();
    const said = (locale: string) => {
      const { computer, sessions, talks, bots, chats, shop } = demoData(locale, at, 'reject', at);
      return [computer.name, shop, ...sessions.flatMap((s) => [s.title, s.project!.name]), ...talks.map((t) => t.title), ...bots.bots.flatMap((b) => [b.name, b.schedule ?? '']), ...Object.values(chats).flatMap((c) => [c.began ?? '', ...texts(c)])];
    };
    const [pl, en] = [said('pl'), said('en')];
    expect(pl).toHaveLength(en.length);
    pl.forEach((text, i) => { if (text) expect(text).not.toBe(en[i]); });
    expect(en.join('')).not.toMatch(/[ąćęłńóśźż]/i);
    const { pl: a, en: b } = { pl: words('pl').demo, en: words('en').demo };
    for (const key of Object.keys(a) as (keyof typeof a)[]) expect(a[key], key).not.toBe(b[key]);
  });
});

describe('what the demo is made of', () => {
  const src = resolve(import.meta.dirname, '..');
  /** Every file and package that the demo loads, also through other files. Types are gone in the app. */
  const reached = () => {
    const files = new Set<string>();
    const packages = new Set<string>();
    const walk = (file: string) => {
      if (files.has(file)) return;
      files.add(file);
      if (!/\.tsx?$/.test(file)) return;
      const code = readFileSync(file, 'utf8');
      for (const [, , from] of code.matchAll(/^(import|export)\s(?!type\s)(?:[^;]*?\sfrom\s+)?'([^']+)'/gm)) {
        if (!from.startsWith('.')) { packages.add(from); continue; }
        const base = resolve(dirname(file), from);
        const found = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((f) => /\.\w+$/.test(f) && existsSync(f));
        if (!found) throw new Error(`${from} in ${file}`);
        walk(found);
      }
      expect(code, file).not.toMatch(/\b(require|import)\(/);
    };
    walk(resolve(src, 'demo/DemoShell.tsx'));
    return { files: [...files].map((f) => relative(src, f).replaceAll('\\', '/')), packages: [...packages] };
  };

  it('has no way to a pairing, the store, the server or the notifications', () => {
    const { files, packages } = reached();
    expect(files).toEqual(expect.arrayContaining(['demo/data.ts', 'desk/ChatScreen.tsx', 'desk/ChatSheets.tsx', 'desk/Composer.tsx','desk/Sheets.tsx', 'theme.ts', 'i18n/index.ts']));
    const real = [
      'pairingStore', 'pairingPayload', 'desk/memory', 'botReplyStore', 'ntfyStore', 'pushServer', 'report', 'irohTransport', 'useDeskTransport', 'useNtfy', 'useApplePush', 'useBackgroundNotices', 'useLiveCall', 'useDictation',
      'approvalNotificationService', 'callNotifications', 'desk/useApprovals', 'desk/upload', 'desk/pickFile',
    ];
    for (const name of real) expect(files, name).not.toContain(`${name}.ts`);
    expect(files.filter((f) => f.includes('modules/'))).toEqual([]);
    expect(packages.filter((p) => p.startsWith('expo-')).sort()).toEqual(['expo-clipboard', 'expo-secure-store', 'expo-status-bar']);
  });

  it('uses the store only for the language and the theme, and the network nowhere', () => {
    const { files } = reached();
    const having = (what: RegExp) => files.filter((f) => /\.tsx?$/.test(f) && what.test(readFileSync(resolve(src, f), 'utf8'))).sort();
    expect(having(/expo-secure-store/)).toEqual(['i18n/index.ts', 'theme.ts']);
    // The search for a newer version, which the demo replaces with `onUpdate`, and ntfy, whose settings it does not show.
    expect(having(/\bfetch\b|XMLHttpRequest|WebSocket|EventSource/)).toEqual(['appUpdate.ts', 'ntfy.ts']);
    expect(having(/expo-clipboard/)).toEqual(['components/NtfySettings.tsx']);
  });
});
