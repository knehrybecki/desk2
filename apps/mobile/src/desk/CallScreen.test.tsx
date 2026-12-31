import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '../testing/hookRuntime';
import { initialCallState, type CallState } from '../callLogic';

const env = vi.hoisted(() => ({
  names: (...all: string[]) => Object.fromEntries(all.map((n) => [n, n])),
  window: { width: 412, height: 915, fontScale: 1 },
  os: { OS: 'android' },
  look: 'obsidian' as 'obsidian' | 'light',
  reducedMotion: false,
}));
vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({
  ...env.names('Pressable', 'ScrollView', 'Text', 'TextInput', 'View', 'Modal'),
  StyleSheet: { create: (s: unknown) => s },
  Platform: env.os,
  useWindowDimensions: () => env.window,
}));
vi.mock('react-native-svg', () => ({ default: 'Svg', ...env.names('Defs', 'LinearGradient', 'RadialGradient', 'Rect', 'Stop') }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('../theme', () => ({ FONTS: {}, useTheme: () => ({ look: env.look, reducedMotion: env.reducedMotion }) }));
vi.mock('../i18n', async () => {
  const { en } = await import('../i18n/en');
  return { useI18n: () => ({ t: en, locale: 'en' }), formatString: (s: string, p: Record<string, unknown>) => s.replace(/\{(\w+)\}/g, (_, k) => String(p[k])) };
});
vi.mock('./CallGlow', () => env.names('CallAura', 'DockAura', 'DeskLightBars'));
vi.mock('./DeskMark', () => env.names('DeskMark'));
vi.mock('./Markdown', () => env.names('Markdown'));
vi.mock('./ui', () => ({ C: {}, ICON: {}, TOUCH: 48, NARROW: 400, Press: 'Pressable', Alive: 'Alive', STRONG: {}, MEDIUM: {}, themed: (make: () => unknown) => make(), ...env.names('AgentIcon', 'Icon', 'Keyboard', 'Spinner') }));

import { CallScreen } from './CallScreen';
import { words } from './words';

const w = words('en');
let shown: ReturnType<typeof mount>;
beforeEach(() => {
  env.window = { width: 412, height: 915, fontScale: 1 };
  env.os.OS = 'android';
  env.look = 'obsidian';
  env.reducedMotion = false;
});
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
  it('shows an incoming call from an agent with Desk sage-green light bars', () => {
    const { texts, press, call, all } = screen({
      phase: 'ringing', callId: null,
      ring: { id: 'r', agent: 'codex', title: 'Deploy', reason: 'Ready to ship?', project: '/x/shop-api', initialPrompt: 'run deploy.sh' },
    });
    expect(texts()).toEqual(expect.arrayContaining(['Codex is calling', 'shop-api', 'Ready to ship?', 'run deploy.sh', 'From “Mac”']));
    expect(texts()).not.toContain('Bot');
    expect(all('CallAura')[0].props.mode).toBe('ring');
    expect(all('DeskLightBars')[0].props.mode).toBe('ring');
    press('Answer')!.onPress();
    press('Decline')!.onPress();
    press('Reply with text')!.onPress();
    expect(call.answer.mock.calls).toEqual([[], [true]]);
    expect(call.decline).toHaveBeenCalledOnce();
  });

  it('transitions smoothly in-place from ringing to connecting, listening, and ended without dropping glow components', () => {
    const ring = { id: 'r-flow', agent: 'claude', title: 'Claude dzwoni', reason: 'Ready?', project: null, initialPrompt: null, ts: 1 };
    let state: CallState = { ...initialCallState(), phase: 'ringing', ring };
    const call = {
      get state() { return state; },
      open: vi.fn(), answer: vi.fn(), decline: vi.fn(), end: vi.fn(), toggleMute: vi.fn(), setTyping: vi.fn(),
      tryAgain: vi.fn(), dismissProblem: vi.fn(), bargeIn: vi.fn(), submitText: vi.fn(), onLevel: vi.fn(() => () => {}),
    };
    const on = { onWake: vi.fn(), onSpeaker: vi.fn(), onCopy: vi.fn(async (_: string) => true), onClose: vi.fn(), onSettings: vi.fn() };
    shown = mount(() => <CallScreen w={w} call={call} computer="Mac" canWake waking={false} note={null} speaker={false} {...on} />);

    expect(shown.all('CallAura')[0].props.mode).toBe('ring');
    expect(shown.all('DockAura')[0].props.mode).toBe('ring');
    expect(shown.all('DeskLightBars')[0].props.mode).toBe('ring');

    // Answer: transitions directly to connect, then listening, keeping the exact same glow slots.
    state = { ...state, phase: 'connecting' };
    expect(shown.all('CallAura')[0].props.mode).toBe('connect');
    expect(shown.all('DockAura')[0].props.mode).toBe('connect');
    expect(shown.all('DeskLightBars')[0].props.mode).toBe('connect');

    state = { ...state, phase: 'listening', callId: 'r-flow' };
    expect(shown.all('CallAura')[0].props.mode).toBe('listen');
    expect(shown.all('DockAura')[0].props.mode).toBe('listen');
    expect(shown.all('DeskLightBars')[0].props.mode).toBe('listen');

    // Ended / missed / declined: glow switches cleanly to off.
    state = { ...state, phase: 'ended' };
    expect(shown.all('CallAura')[0].props.mode).toBe('off');
  });

  it('marks an incoming call from a bot with the Bot badge and icon', () => {
    const { texts, all, press, call } = screen({
      phase: 'ringing', callId: null,
      ring: { id: 'bot-call-1', title: 'Test Assistant dzwoni', reason: 'Two tests failed.', project: '/x/shop-api', initialPrompt: null, ts: 1 },
    });
    expect(texts()).toEqual(expect.arrayContaining(['Bot', 'Test Assistant is calling', 'shop-api', 'Two tests failed.']));
    expect(all('AgentIcon')).toHaveLength(0);
    press('Answer')!.onPress();
    expect(call.answer).toHaveBeenCalledOnce();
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
    expect(screen({ ring }).texts()).toContain('Fixer · Mac');
  });

  it('greets by owner name in Desk two-tone typography and omits the name when absent', () => {
    const withName = screen({}, { owner: 'Alex' });
    expect(withName.all('DeskMark')).toHaveLength(1);
    expect(withName.texts()).toEqual(expect.arrayContaining(['Hi, Alex.', 'How can I help?', 'Listening', 'Ask Desk…']));
    expect(withName.all('CallAura')[0].props.mode).toBe('listen');
    expect(withName.all('DeskLightBars')[0].props.mode).toBe('listen');
    withName.unmount();

    const withoutName = screen({}, { owner: '' });
    expect(withoutName.texts()).toEqual(expect.arrayContaining(['Hi.', 'How can I help?']));
    expect(withoutName.texts()).not.toContain('Hi, .');
  });

  it('replaces the welcome with the conversation after the first words', () => {
    const { all, texts } = screen({ lines }, { owner: 'Alex' });
    expect(all('DeskMark')).toHaveLength(0);
    expect(texts()).not.toContain('Hi, Alex.');
    expect(texts()).toContain('Run the tests');
  });

  it('says that it connects, dims the mic, and lets the call be ended', () => {
    const { texts, press, call, all } = screen({ phase: 'connecting', callId: null });
    expect(texts()).toEqual(expect.arrayContaining(['Connecting to “Mac”', 'Connecting…']));
    expect(all('CallAura')[0].props.mode).toBe('connect');
    expect(press('Mute')!.disabled).toBe(true);
    press('End')!.onPress();
    expect(call.end).toHaveBeenCalledOnce();
  });

  it('listens with one Desk dock holding type, mute and end', () => {
    const { labels, press, call, all } = screen({}, { owner: 'Alex' });
    expect(labels()).toEqual(['Speaker', 'Type', 'Mute', 'End']);
    expect(all('DeskLightBars')[0].props.mode).toBe('listen');
    press('Type')!.onPress();
    press('Mute')!.onPress();
    expect(call.setTyping).toHaveBeenCalledWith(true);
    expect(call.toggleMute).toHaveBeenCalledOnce();
  });

  it('shows live recognized words and switches the light bars to hearing mode', () => {
    const { texts, all } = screen({ lines, heard: 'and fix' });
    expect(texts()).toEqual(expect.arrayContaining(['Run the tests', 'and fix', 'I hear you']));
    expect(all('CallAura')[0].props.mode).toBe('hear');
    expect(all('DeskLightBars')[0].props.mode).toBe('hear');
  });

  it('shows the answer as in the chat and lets the reading be stopped', () => {
    const { texts, press, call, all } = screen({ phase: 'speaking', lines });
    expect(all('Markdown')[0].props.text).toBe('Two fail.');
    expect(texts()).toContain('Speaking');
    expect(all('DeskLightBars')[0].props.mode).toBe('speak');
    press('Stop reading')!.onPress();
    expect(call.bargeIn).toHaveBeenCalledOnce();
  });

  it('says that it does not listen: muted, thinking, and stopped reading', () => {
    const muted = screen({ muted: true });
    expect(muted.texts()).toContain('Microphone muted');
    expect(muted.labels()).toContain('Turn mic on');
    expect(muted.all('CallAura')[0].props.mode).toBe('muted');
    expect(muted.all('DeskLightBars')[0].props.mode).toBe('muted');
    muted.unmount();

    const thinking = screen({ phase: 'thinking', lines: lines.slice(0, 1), sec: 20, since: 8 });
    expect(thinking.texts()).toEqual(expect.arrayContaining(['Thinking', 'The computer is working, 12 s.']));
    expect(thinking.all('CallAura')[0].props.mode).toBe('think');
    expect(thinking.all('DeskLightBars')[0].props.mode).toBe('think');
    thinking.unmount();

    const withActivity = screen({ phase: 'thinking', lines: lines.slice(0, 1), sec: 20, since: 8, activity: 'Reading cart.ts' });
    expect(withActivity.texts()).toEqual(expect.arrayContaining(['Thinking', 'Reading cart.ts, 12 s']));
    withActivity.unmount();

    const working = screen({ phase: 'thinking', working: true, lines });
    expect(working.texts()).toContain('Working in the background');
    working.unmount();

    expect(screen({ cut: true, lines }).texts()).toEqual(expect.arrayContaining(['Reading stopped', 'Reading stopped. The answer stays.']));
  });

  it('transforms the dock into a typing field with "End" at the top', () => {
    const { all, press, call, texts } = screen({ typing: true, lines });
    expect(texts()).toContain('The microphone waits while you type.');
    expect(all('CallAura')[0].props.mode).toBe('type');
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

  it('keeps a problem on the screen with a way on and warm amber light', () => {
    const late = screen({ lines: lines.slice(0, 1), error: 'slow', again: 'collect' });
    expect(late.texts()).toContain('No answer in time');
    expect(late.all('CallAura')[0].props.mode).toBe('warn');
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
    const { press, call, on, texts, all } = screen({ phase: 'ended', failure: 'mic', error: 'x' });
    expect(texts()).toContain('No microphone access');
    expect(all('CallAura')[0].props.mode).toBe('off');
    press('Open settings')!.onPress();
    press('Type instead')!.onPress();
    press('Close')!.onPress();
    expect(on.onSettings).toHaveBeenCalledOnce();
    expect(call.open).toHaveBeenCalledWith(true);
    expect(on.onClose).toHaveBeenCalledOnce();
  });

  it('shows a clear OpenAI consent prompt instead of a second Answer screen when a bot needs consent', () => {
    const { press, call, texts, all } = screen({
      phase: 'ended',
      failure: 'openai_consent',
      error: 'consent required',
      ring: { id: 'bot-call-1', agent: 'codex', title: 'Bot dzwoni', reason: 'Result', project: null, initialPrompt: null, ts: 1 },
    });
    expect(texts()).toContain('Consent to send words to OpenAI');
    expect(texts()).not.toContain('Answer');
    expect(all('CallAura')[0].props.mode).toBe('off');
    press('Connect after allowing')!.onPress();
    press('Decline')!.onPress();
    expect(call.answer).toHaveBeenCalledWith(false, { allowBotOpenai: true });
    expect(call.decline).toHaveBeenCalledOnce();
  });

  it('embeds one-tap bot OpenAI consent and computer-voice alternative on the same incoming ring screen', () => {
    const { press, call, texts } = screen({
      phase: 'ringing',
      callId: null,
      ring: {
        id: 'bot-call-2',
        agent: 'claude',
        title: 'Monitor dzwoni',
        reason: 'Report ready.',
        project: null,
        initialPrompt: null,
        ts: 1,
        botOpenaiConsentNeeded: true,
        botWordsNeedOpenai: false,
      },
    });
    expect(texts()).toEqual(expect.arrayContaining(['Answer & allow', 'Answer with computer voice', 'Decline']));
    press('Answer & allow')!.onPress();
    press('Answer with computer voice')!.onPress();
    expect(call.answer.mock.calls).toEqual([[false, { allowBotOpenai: true }], [false]]);
  });

  it('shows the active voice engine and fallback reason under the header during a call', () => {
    const codex = screen({ phase: 'listening', voiceRoute: { engine: 'codex', reason: 'codex_active' } });
    expect(codex.texts()).toContain('ChatGPT via Codex');
    codex.unmount();

    const resetAt = Math.floor(new Date(2026, 11, 28, 13, 9, 0).getTime() / 1000);
    const limited = screen({ phase: 'listening', voiceRoute: { engine: 'local', reason: 'rate_limited', resetAt } });
    expect(limited.texts()).toContain('Computer voice · Codex limit until 13:09');
    limited.unmount();

    const noBot = screen({ phase: 'listening', voiceRoute: { engine: 'local', reason: 'bot_no_consent' } });
    expect(noBot.texts()).toContain('Computer voice · no OpenAI consent for this bot');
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
    expect(texts()).toEqual(expect.arrayContaining(['Call ended', '2:14 · Mac', 'Run the tests']));
    expect(all('Markdown')[0].props.text).toBe('Two fail.');
    expect(all('CallAura')[0].props.mode).toBe('off');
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
    expect(labels()).toEqual(['Close', 'Close', 'Try again']);
  });

  it('shows the speaker button on both Android and iPhone so earpiece and speakerphone can be toggled', () => {
    const android = screen();
    android.press('Speaker')!.onPress();
    expect(android.on.onSpeaker).toHaveBeenCalledOnce();
    shown.unmount();

    env.os.OS = 'ios';
    const { press, on } = screen();
    press('Speaker')!.onPress();
    expect(on.onSpeaker).toHaveBeenCalledOnce();
  });

  it('shows the quiet one-line old-Desk voice notice in the existing status hint slot (en and pl)', async () => {
    const en = screen({ phase: 'listening', voiceNotice: 'old_desk' });
    expect(en.texts()).toContain('Using phone voice — update Desk on the computer for Desk voice.');
    shown.unmount();

    const plMod = await import('../i18n/pl');
    expect(plMod.pl.callOldDeskVoiceHint).toBe('Głos z telefonu — zaktualizuj Desk na komputerze dla głosu Deska.');

    const normal = screen({ phase: 'listening', voiceNotice: null });
    expect(normal.texts()).toContain('Pause and I will send it.');
    expect(normal.texts()).not.toContain('Using phone voice — update Desk on the computer for Desk voice.');
  });

  it('adapts cleanly on a small phone with 160% text while keeping Stop and thinking progress', () => {
    env.window = { width: 360, height: 640, fontScale: 1.6 };
    const { texts, press, all } = screen({ phase: 'speaking', lines });
    expect(texts()).not.toContain('Just speak or tap “Stop”.');
    expect(texts()).toContain('Type…');
    expect(all('DeskLightBars')[0].props.compact).toBe(true);
    expect(press('Stop reading')).toBeTruthy();
    expect(texts()).not.toContain('Stop');
    shown.unmount();

    const thinking = screen({ phase: 'thinking', lines: lines.slice(0, 1), sec: 15, since: 3 });
    expect(thinking.texts()).toEqual(expect.arrayContaining(['Thinking', 'The computer is working, 12 s.']));
  });
});
