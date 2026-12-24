import { describe, expect, it, vi } from 'vitest';

vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({ StyleSheet: { create: (s: unknown) => s }, View: 'View', Text: 'Text', Pressable: 'Pressable' }));
vi.mock('../theme', () => ({ FONTS: {} }));
vi.mock('../components/NtfySettings', () => ({ NtfySettings: 'NtfySettings' }));
vi.mock('../components/UpdateRow', () => ({ UpdateRow: 'UpdateRow' }));
vi.mock('./ListScreens', () => ({ Limits: 'Limits' }));
vi.mock('./Talks', () => ({ TalkLine: 'TalkLine' }));
vi.mock('./ui', () => ({
  C: {}, ICON: {}, STRONG: {}, MEDIUM: {}, themed: (make: () => unknown) => make(),
  ...Object.fromEntries(['Badge', 'Button', 'Count', 'Empty', 'Group', 'Icon', 'IconButton', 'Link', 'Mark', 'Page', 'Row', 'Scroll', 'SearchField', 'SwitchRow', 'T', 'Top'].map((n) => [n, n])),
}));

import { StoppedCard } from './Home';
import { SettingsScreen } from './MoreScreens';
import { words } from './words';

function all(node: any, type: string): any[] {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap((n) => all(n, type));
  return [...(node.type === type ? [node.props] : []), ...all(node.props?.children, type)];
}

describe('stopped notifications', () => {
  it.each(['pl', 'en'] as const)('the card on Start says what does not come and offers both ways (%s)', (locale) => {
    const w = words(locale), onResume = vi.fn(), onLeave = vi.fn();
    const card = StoppedCard({ w, onResume, onLeave });
    expect(all(card, 'T').map((p) => p.children)).toEqual([w.stoppedTitle, w.stoppedText]);
    const [resume, leave] = all(card, 'Button');
    expect([resume.label, leave.label]).toEqual([w.resumeNotices, w.leaveOff]);
    resume.onPress();
    leave.onPress();
    expect([onResume.mock.calls.length, onLeave.mock.calls.length]).toEqual([1, 1]);
  });
  it('Options lead to the settings of the phone only when it blocks notifications', () => {
    const w = words('pl'), onAllowNotices = vi.fn(), nothing = () => {};
    const screen = (more: object) => SettingsScreen({ w, locale: 'pl', onLocale: nothing, look: 'obsidian', onTheme: nothing, notices: false, onNotices: nothing, ntfy: null, computer: 'x', onRemote: nothing, onPolicy: nothing, onBack: nothing, ...more });
    expect(all(screen({ noticesNote: w.noticesStopped }), 'SwitchRow')[0]).toMatchObject({ on: false, note: w.noticesStopped });
    expect(all(screen({}), 'Button')).toEqual([]);
    const [button] = all(screen({ onAllowNotices }), 'Button');
    expect(button.label).toBe('Otwórz ustawienia telefonu');
    button.onPress();
    expect(onAllowNotices).toHaveBeenCalledTimes(1);
  });
});
