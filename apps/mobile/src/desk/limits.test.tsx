import type { PhoneUsage } from '@desk2/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '../testing/hookRuntime';

const env = vi.hoisted(() => ({ names: (...all: string[]) => Object.fromEntries(all.map((n) => [n, n])) }));
vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({
  ...env.names('Image', 'Modal', 'Pressable', 'ScrollView', 'Text', 'TextInput', 'View'),
  StyleSheet: { create: (s: unknown) => s, hairlineWidth: 1 }, Platform: { OS: 'android' }, useWindowDimensions: () => ({ width: 412, height: 915, fontScale: 1 }), Keyboard: { addListener: () => ({ remove: () => {} }) },
}));
vi.mock('react-native-svg', () => ({ default: 'Svg', ...env.names('Defs', 'LinearGradient', 'Rect', 'Stop', 'Path', 'Circle') }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('../theme', () => ({ FONTS: {} }));
vi.mock('./BotFace', () => env.names('BotFace'));
vi.mock('./BotForm', () => env.names('BotForm'));
vi.mock('./ui', () => ({ C: {}, ICON: {}, FIELD: {}, STRONG: {}, MEDIUM: {}, themed: (make: () => unknown) => make(), T: 'Text', ...env.names('Button', 'Empty', 'Group', 'Icon', 'IconButton', 'Mark', 'Page', 'Row', 'Scroll', 'Top') }));

import { limitOf } from './chatLogic';
import { Limits, UsageScreen } from './ListScreens';
import { words } from './words';

const w = words('en');
const now = new Date(2026, 11, 24, 12, 0).getTime();
const at = (hours: number) => (now + hours * 3600_000) / 1000;
const win = (label: string, usedPercent: number, hours: number, group?: string) => ({ label, usedPercent, resetsAt: at(hours), ...(group && { group }) });
const account = (more: Partial<PhoneUsage>): PhoneUsage => ({ agent: 'claude', account: 'a', name: 'Work', windows: [], ...more });

const general = [win('5h', 3, 2), win('7d', 54, 100)];
const claude = account({ account: 'work', windows: general, all: [...general, win('7d', 95, 100, 'Fable')], checkedAt: at(0) });
const agy = account({
  agent: 'agy', account: 'agy-default', name: 'Antigravity (agy)', checkedAt: at(0),
  windows: [win('5h', 0, 2, 'Claude and GPT'), win('7d', 0, 100, 'Claude and GPT')],
  all: [win('5h', 60, 2, 'Gemini'), win('7d', 70, 100, 'Gemini'), win('5h', 0, 2, 'Claude and GPT'), win('7d', 0, 100, 'Claude and GPT')],
});
const out = account({ account: 'home', name: 'Home', problem: 'signedOut', all: [] });
const key = account({ agent: 'codex', account: 'key', name: 'Key', api: true, all: [] });

let shown: ReturnType<typeof mount> | undefined;
afterEach(() => shown?.unmount());
const lines = (element: () => unknown) => { shown?.unmount(); shown = mount(element as never); return shown.texts(); };
const full = (accounts: PhoneUsage[]) => lines(() => <Limits w={w} now={now} locale="en" accounts={accounts} />);
const screen = (accounts: PhoneUsage[] | null, message: string | null = null, banner: unknown = null) =>
  lines(() => <UsageScreen w={w} locale="en" now={now} accounts={accounts} banner={banner as never} message={message} onBack={() => {}} />);

describe('the limits of the accounts on the phone', () => {
  it('shows both windows, the limit of one model and both groups of Antigravity, with when they are back', () => {
    const texts = full([claude, agy]);
    expect(texts).toEqual(expect.arrayContaining([
      'Week · resets 28 Dec, 16:00', 'Fable · Week · resets 28 Dec, 16:00',
      'Gemini · Week · resets 28 Dec, 16:00', 'Claude and GPT · 5 hours · resets in 2 h', '95%', '60%', '70%',
    ]));
    expect(texts.filter((t) => t.endsWith('%'))).toHaveLength(7);
  });

  it('says why an account has no reading, and that an API key has no limit', () => {
    expect(full([claude, out, key])).toEqual(expect.arrayContaining([
      'Claude · Work', 'Claude · Home', 'The account is not signed in.', 'Codex', 'The provider gives no limit for an API key.',
    ]));
    expect(full([account({ agent: 'gemini', account: 'g', name: 'Gemini', all: [] })])).toContain('No reading');
  });

  it('says from when old numbers are, and also fresh ones when the computer does not answer', () => {
    const from = (checkedAt: number) => account({ windows: general, all: general, checkedAt });
    expect(full([from(at(-1))])).toContain('As of 11:00.');
    expect(full([from(at(-48))])).toContain('As of 22 Dec, 12:00.');
    expect(full([from(at(-0.1))]).join()).not.toContain('As of');
    expect(screen([from(at(-0.1))], 'No connection')).toEqual(expect.arrayContaining(['No connection', 'As of 11:54.', '54%']));
  });

  it('does not take a lost connection for no limits', () => {
    screen(null, 'No connection');
    expect(shown!.all('Empty').map((e) => e.props)).toEqual([{ text: 'No connection' }]);
  });

  it('shows what an older Desk sends, and names its groups', () => {
    const old = account({ windows: [...general, win('7d', 95, 100, 'Fable')] });
    expect(full([old])).toEqual(expect.arrayContaining(['Fable · Week · resets 28 Dec, 16:00', '95%']));
    expect(limitOf({ error: 'usage limit' }, 'claude', [account({ windows: [win('5h', 10, 2), win('7d', 100, 100, 'Fable')] })], now)).toEqual({ agent: 'claude', windows: [win('5h', 10, 2)] });
  });

  it('keeps one line for each account on the first screen', () => {
    const texts = lines(() => <Limits short w={w} now={now} locale="en" accounts={[claude, agy, out]} />);
    expect(texts.filter((t) => t.endsWith('%'))).toEqual(['3%', '0%']);
    expect(texts).toContain('Claude and GPT · 5 hours · resets in 2 h');
    expect(texts).not.toContain('Claude · Home');
  });
});
