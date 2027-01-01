import type { PhoneBot } from '@desk2/protocol';
import { describe, expect, it, vi } from 'vitest';
import { deferred, flush, mount } from '../testing/hookRuntime';

const env = vi.hoisted(() => ({ names: (...all: string[]) => Object.fromEntries(all.map((n) => [n, n])) }));
vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({
  ...env.names('Image', 'Modal', 'Pressable', 'ScrollView', 'Text', 'View'),
  StyleSheet: { create: (s: unknown) => s, hairlineWidth: 1 }, Platform: { OS: 'android' }, useWindowDimensions: () => ({ width: 412, height: 915, fontScale: 1 }), Linking: { openURL: async () => {} },
}));
vi.mock('react-native-svg', () => ({ default: 'Svg', ...env.names('Defs', 'LinearGradient', 'Rect', 'Stop') }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('../theme', () => ({ FONTS: {} }));
vi.mock('./BotFace', () => env.names('BotFace'));
vi.mock('./Sheets', () => env.names('ConfirmSheet'));
vi.mock('./ui', () => ({ C: {}, ICON: {}, TOUCH: 48, NARROW: 400, Press: 'Pressable', Alive: 'Alive', STRONG: {}, MEDIUM: {}, themed: (make: () => unknown) => make(), ...env.names('Button', 'Count', 'Empty', 'Group', 'Icon', 'IconButton', 'Mark', 'NewsDot', 'Page', 'Row', 'Scroll', 'Spinner', 'T', 'Top') }));

import { botLine, BotsScreen } from './ListScreens';
import { BackgroundScreen } from './BackgroundScreen';
import { words } from './words';

const w = words('en');
const now = new Date(2026, 11, 25, 12, 0).getTime();
const bot = (last: Partial<NonNullable<PhoneBot['last']>>): PhoneBot =>
  ({ id: 'b1', name: 'Guard', avatar: '', agent: 'claude', last: { status: 'ok', started: now - 3_600_000, ended: now, summary: '', ...last } });
const reported = bot({ state: 'urgent', title: '2 urgent cases', lead: 'Card payments fail', summary: 'claude / opus / high: auto\nTokeny: 3\n## Pilne' });

it('keeps late background replies and stop confirmations on their own computer', async () => {
  const delayed = deferred<unknown>();
  const task = { token: 'from-mac', program: 'pnpm', session: 'shop', kind: 'command', since: 1000, stage: 'running', canStop: true };
  const mac = { host: { node: 'mac', relay: null, addrs: [] }, act: vi.fn()
    .mockResolvedValueOnce({ complete: true, tasks: [task, { ...task, token: 'guess', canStop: false }] })
    .mockReturnValueOnce(delayed.promise) };
  const pc = { host: { ...mac.host, node: 'pc' }, act: vi.fn()
    .mockResolvedValueOnce({ complete: false, tasks: [] })
    .mockResolvedValueOnce({ complete: true, tasks: [{ ...task, token: 'from-pc' }] })
    .mockResolvedValue({ complete: true, tasks: [] }) };
  let transport = mac;
  const screen = mount(() => (
    <BackgroundScreen w={words('pl')} locale="pl" node={transport.host.node} computer={transport === mac ? 'Dom' : 'Biuro'}
      transport={transport} active message={null} explain={String} onBack={() => {}} />
  ));
  const count = () => screen.all('Top')[0].props.note;
  const refresh = () => { screen.all('IconButton')[0].props.onPress(); count(); };
  try {
    expect(count()).toBe('W tle: ?');
    await flush();
    expect(screen.all('Button')).toHaveLength(1);
    screen.all('Button')[0].props.onPress();
    const old = screen.all('ConfirmSheet')[0].props;
    expect(old.text).toContain('Dom');
    refresh();
    transport = pc;
    expect(count()).toBe('W tle: ?');
    delayed.resolve({ complete: true, tasks: [task] });
    await flush();
    expect(count()).toBe('W tle: ?');
    expect(screen.all('Button')).toHaveLength(0);
    old.onYes();
    expect(mac.act).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'stopBackground' }));
    refresh();
    await flush();
    screen.all('Button')[0].props.onPress();
    const current = screen.all('ConfirmSheet')[0].props;
    expect(current.text).toContain('Biuro');
    current.onYes();
    await flush();
    expect(pc.act).toHaveBeenLastCalledWith({ kind: 'stopBackground', token: 'from-pc' });
    count();
    await flush();
    expect(count()).toBe('W tle: 0');
  } finally { screen.unmount(); }
});

describe('the line of a bot in the list', () => {
  it('says what the last run amounts to', () => {
    expect(botLine(reported, w)).toBe('2 urgent cases · Card payments fail');
    expect(botLine(bot({ state: 'quiet', title: 'Nothing new', lead: '' }), w)).toBe('Nothing new');
  });

  it('leaves out the header that an older Desk sends with the answer', () => {
    expect(botLine(bot({ summary: 'claude / opus / high: auto\nTokeny: 3\n## All good\nNothing to do.' }), w)).toBe('All good Nothing to do.');
  });

  it('reads the report line aloud with its time', () => {
    const none = () => {};
    const screen = mount(() => (
      <BotsScreen w={w} locale="en" now={now} data={{ bots: [reported] }} banner={null} online message={null} busy={false}
        onOpen={none} onTeam={none} onDot={none} onNew={none} onRun={none} onMenu={none} onBack={none} />
    ));
    expect(screen.all('Row').map((row) => row.props.label)).toContain('Guard, 2 urgent cases, 1 h, Card payments fail');
    screen.unmount();
  });
});
