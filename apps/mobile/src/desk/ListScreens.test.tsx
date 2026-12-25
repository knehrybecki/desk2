import type { PhoneBot } from '@desk2/protocol';
import { describe, expect, it, vi } from 'vitest';
import { mount } from '../testing/hookRuntime';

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
vi.mock('./ui', () => ({ C: {}, ICON: {}, STRONG: {}, MEDIUM: {}, themed: (make: () => unknown) => make(), ...env.names('Button', 'Count', 'Empty', 'Group', 'Icon', 'IconButton', 'Mark', 'NewsDot', 'Page', 'Row', 'Scroll', 'Spinner', 'T', 'Top') }));

import { botLine, BotsScreen } from './ListScreens';
import { words } from './words';

const w = words('en');
const now = new Date(2026, 11, 25, 12, 0).getTime();
const bot = (last: Partial<NonNullable<PhoneBot['last']>>): PhoneBot =>
  ({ id: 'b1', name: 'Guard', avatar: '', agent: 'claude', last: { status: 'ok', started: now - 3_600_000, ended: now, summary: '', ...last } });
const reported = bot({ state: 'urgent', title: '2 urgent cases', lead: 'Card payments fail', summary: 'claude / opus / high: auto\nTokeny: 3\n## Pilne' });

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
