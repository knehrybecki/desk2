import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '../testing/hookRuntime';
import { initialCallState, type CallState } from '../callLogic';

const env = vi.hoisted(() => ({ names: (...all: string[]) => Object.fromEntries(all.map((n) => [n, n])), window: { width: 412, height: 915, fontScale: 1 }, os: { OS: 'android' } }));
vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({
  ...env.names('Pressable', 'ScrollView', 'Text', 'TextInput', 'View', 'Modal'),
  StyleSheet: { create: (s: unknown) => s }, Platform: env.os, useWindowDimensions: () => env.window,
}));
vi.mock('react-native-svg', () => ({ default: 'Svg', ...env.names('Defs', 'LinearGradient', 'Rect', 'Stop') }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('../theme', () => ({ FONTS: {} }));
vi.mock('../i18n', async () => {
  const { en } = await import('../i18n/en');
  return { useI18n: () => ({ t: en, locale: 'en' }), formatString: (s: string, p: Record<string, unknown>) => s.replace(/\{(\w+)\}/g, (_, k) => String(p[k])) };
});
vi.mock('./CallBars', () => env.names('CallBars'));
vi.mock('./Markdown', () => env.names('Markdown'));
vi.mock('./ui', () => ({ C: {}, ICON: {}, STRONG: {}, MEDIUM: {}, themed: (make: () => unknown) => make(), ...env.names('AgentIcon', 'Icon', 'Keyboard', 'Page', 'Spinner') }));

import { CallScreen } from './CallScreen';
import { words } from './words';

const w = words('en');
let shown: ReturnType<typeof mount>;
beforeEach(() => { env.window = { width: 412, height: 915, fontScale: 1 }; env.os.OS = 'android'; });
afterEach(() => shown?.unmount());

const lines = [{ id: 'cl-1', who: 'u' as const, text: 'Run the tests' }, { id: 'cl-2', who: 'a' as const, text: 'Two fail.' }];

function screen(state: Partial<CallState> = {}, props: Record<string, unknown> = {}) {
  const call = {
    state: { ...initialCallState(), phase: 'listening' as const, callId: 'c', ...state },
    open: vi.fn(), answer: vi.fn(), decline: vi.fn(), end: vi.fn(), toggleMute: vi.fn(), setTyping: vi.fn(),
    tryAgain: vi.fn(), dismissProblem: vi.fn(), bargeIn: vi.fn(), submitText: vi.fn(), onLevel: vi.fn(() => () => {}),
  };
  const on = { onWake: vi.fn(), onSpeaker: vi.fn(), onCopy: vi.fn(async (_: string) => true), onClose: vi.fn(), onSettings: vi.fn() };
  shown = mount(() => <CallScreen w={w} call={call} computer="Mac" canWake waking={false} note={null} speaker={false} {...on} {...props} />);
  return { ...shown, call, on };
}

describe('the call screen', () => {
  it('shows a ring as a call to the user: who, about what, and what it asks for', () => {
    const { texts, press, call } = screen({
      phase: 'ringing', callId: null,
      ring: { id: 'r', agent: 'codex', title: 'Deploy', reason: 'Ready to ship?', project: '/x/shop-api', initialPrompt: 'run deploy.sh' },
    });
    expect(texts()).toEqual(expect.arrayContaining(['Codex is calling', 'shop-api', 'Ready to ship?', 'run deploy.sh', 'From “Mac”']));
    press('Answer')!.onPress();
    press('Decline')!.onPress();
    press('Reply with text')!.onPress();
    expect(call.answer.mock.calls).toEqual([[], [true]]);
    expect(call.decline).toHaveBeenCalledOnce();
  });

  it('names the folder once when the ring is titled after it', () => {
    const { texts } = screen({ phase: 'ringing', callId: null, ring: { id: 'r', title: 'shop-api', reason: 'Ready?', project: '/x/shop-api', initialPrompt: null, ts: 1 } });
    expect(texts().filter((x) => x === 'shop-api')).toHaveLength(1);
  });

  it('takes the caller from the title the computer gives a ring, and says it once in the language of the app', () => {
    const ring = { id: 'r', agent: 'claude', title: 'Fixer dzwoni', reason: 'A result waits.', project: null, initialPrompt: null, ts: 1 };
    const { texts } = screen({ phase: 'ringing', callId: null, ring });
    expect(texts()).toContain('Fixer is calling');
    expect(texts()).not.toContain('Fixer dzwoni');
    shown.unmount();
    expect(screen({ ring }).texts()).toContain('Fixer');
  });

  it('says that it connects, and only lets the call be ended', () => {
    const { texts, press, call } = screen({ phase: 'connecting', callId: null });
    expect(texts()).toContain('Connecting to “Mac”');
    expect(press('Mute')!.disabled).toBe(true);
    press('End')!.onPress();
    expect(call.end).toHaveBeenCalledOnce();
  });

  it('listens with three things to do, always in the same place', () => {
    const { texts, labels, press, call, all } = screen();
    expect(texts()).toEqual(expect.arrayContaining(['Desk', 'Listening', 'What do you need?', 'You are talking to Claude on “Mac”.']));
    expect(labels()).toEqual(['Type', 'Mute', 'End']);
    expect(all('CallBars')[0].props.kind).toBe('you');
    press('Type')!.onPress();
    press('Mute')!.onPress();
    expect(call.setTyping).toHaveBeenCalledWith(true);
    expect(call.toggleMute).toHaveBeenCalledOnce();
  });

  it('shows the words while they are said', () => {
    const { texts } = screen({ lines, heard: 'and fix' });
    expect(texts()).toEqual(expect.arrayContaining(['Run the tests', 'and fix', 'I hear you']));
  });

  it('shows the answer as in the chat and lets the reading be stopped', () => {
    const { texts, press, call, all } = screen({ phase: 'speaking', lines });
    expect(all('Markdown')[0].props.text).toBe('Two fail.');
    expect(texts()).toContain('Answering');
    press('Stop reading')!.onPress();
    expect(call.bargeIn).toHaveBeenCalledOnce();
  });

  it('says that it does not listen: muted, thinking, and stopped reading', () => {
    const muted = screen({ muted: true });
    expect(muted.texts()).toContain('Microphone muted');
    expect(muted.labels()).toContain('Turn mic on');
    muted.unmount();
    const thinking = screen({ phase: 'thinking', lines: lines.slice(0, 1), sec: 20, since: 8 });
    expect(thinking.texts()).toEqual(expect.arrayContaining(['Thinking', 'The computer is working, 12 s. I will listen after I answer.']));
    thinking.unmount();
    const withActivity = screen({ phase: 'thinking', lines: lines.slice(0, 1), sec: 20, since: 8, activity: 'Reading cart.ts' });
    expect(withActivity.texts()).toEqual(expect.arrayContaining(['Thinking', 'Reading cart.ts, 12 s. I will listen after I answer.']));
    withActivity.unmount();
    const working = screen({ phase: 'thinking', working: true, lines });
    expect(working.texts()).toContain('Working in the background');
    working.unmount();
    expect(screen({ cut: true, lines }).texts()).toEqual(expect.arrayContaining(['Reading stopped', 'Reading stopped. The answer stays.']));
  });

  it('writes in a field as in the chat, with "End" at the top', () => {
    const { all, press, call, texts } = screen({ typing: true, lines });
    expect(texts()).toContain('The microphone waits while you type.');
    expect(press('Send')!.disabled).toBe(true);
    all('TextInput')[0].props.onChangeText(' Fix both ');
    press('Send')!.onPress();
    expect(call.submitText).toHaveBeenCalledWith(' Fix both ');
    expect(all('TextInput')[0].props.value).toBe('');
    press('Talk')!.onPress();
    expect(call.setTyping).toHaveBeenCalledWith(false);
    press('End')!.onPress();
    expect(call.end).toHaveBeenCalledOnce();
  });

  it('keeps a problem on the screen with a way on', () => {
    const late = screen({ lines: lines.slice(0, 1), error: 'slow', again: 'collect' });
    expect(late.texts()).toContain('No answer in time');
    late.press('Keep waiting')!.onPress();
    late.press('Skip')!.onPress();
    expect(late.call.tryAgain).toHaveBeenCalledOnce();
    expect(late.call.dismissProblem).toHaveBeenCalledOnce();
    late.unmount();
    expect(screen({ error: 'no', again: 'send' }).labels()).toContain('Send again');
    shown.unmount();
    const other = screen({ error: 'The mic is off.', again: null });
    expect(other.texts()).toContain('The mic is off.');
    expect(other.labels()).toContain('Skip');
    expect(other.labels()).not.toContain('Keep waiting');
  });

  it('offers the settings or writing when the microphone is refused', () => {
    const { press, call, on, texts } = screen({ phase: 'ended', failure: 'mic', error: 'x' });
    expect(texts()).toContain('No microphone access');
    press('Open settings')!.onPress();
    press('Type instead')!.onPress();
    press('Close')!.onPress();
    expect(on.onSettings).toHaveBeenCalledOnce();
    expect(call.open).toHaveBeenCalledWith(true);
    expect(on.onClose).toHaveBeenCalledOnce();
  });

  it('offers to wake a computer that does not answer', () => {
    const { press, call, on, texts } = screen({ phase: 'ended', failure: 'offline', error: 'x' }, { note: 'Last seen: 14:02.' });
    expect(texts()).toEqual(expect.arrayContaining(['“Mac” does not answer', 'The computer is asleep or offline. Last seen: 14:02.']));
    press('Wake up')!.onPress();
    press('Try again')!.onPress();
    expect(on.onWake).toHaveBeenCalledOnce();
    expect(call.open).toHaveBeenCalledOnce();
  });

  it('keeps the talk after its end, to copy it or to go on', async () => {
    const { press, call, on, texts, all } = screen({ phase: 'ended', lines, sec: 134 });
    expect(texts()).toEqual(expect.arrayContaining(['Call ended', '2:14, Mac', 'Run the tests']));
    expect(all('Markdown')[0].props.text).toBe('Two fail.');
    await press('Copy conversation')!.onPress();
    expect(on.onCopy).toHaveBeenCalledWith('You: Run the tests\n\nDesk: Two fail.');
    press('Keep talking')!.onPress();
    press('Close')!.onPress();
    expect(call.open).toHaveBeenCalledOnce();
    expect(on.onClose).toHaveBeenCalledOnce();
  });

  it('says why a call failed when there is nothing else to offer', () => {
    const { texts, labels } = screen({ phase: 'ended', error: 'This phone has no access.' });
    expect(texts()).toContain('This phone has no access.');
    expect(labels()).toEqual(['Close', 'Try again']);
  });

  it('has the speaker only on an iPhone, at the top', () => {
    env.os.OS = 'ios';
    const { press, on } = screen();
    press('Speaker')!.onPress();
    expect(on.onSpeaker).toHaveBeenCalledOnce();
  });

  it('keeps room on a small phone with large letters', () => {
    env.window = { width: 360, height: 640, fontScale: 1.6 };
    const { texts, all, press } = screen({ phase: 'speaking', lines });
    expect(texts()).not.toContain('Or just start talking.');
    expect(all('CallBars')).toHaveLength(0);
    expect(press('Stop reading')).toBeTruthy();
    expect(texts()).not.toContain('Stop');
  });
});
