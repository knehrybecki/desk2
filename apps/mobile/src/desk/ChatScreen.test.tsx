import type { PhoneTurn } from '@desk2/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flush, mount } from '../testing/hookRuntime';

const env = vi.hoisted(() => ({ names: (...all: string[]) => Object.fromEntries(all.map((n) => [n, n])), window: { width: 412, height: 915, fontScale: 1 } }));
vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({
  ...env.names('Image', 'Modal', 'Pressable', 'ScrollView', 'Text', 'TextInput', 'View'),
  StyleSheet: { create: (s: unknown) => s, hairlineWidth: 1 }, Platform: { OS: 'android' }, useWindowDimensions: () => env.window, Keyboard: { addListener: () => ({ remove: () => {} }) }, Linking: { openURL: async () => {} },
}));
vi.mock('react-native-svg', () => ({ default: 'Svg', ...env.names('Defs', 'LinearGradient', 'Rect', 'Stop') }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('react-native-webview', () => env.names('WebView'));
vi.mock('../theme',() => ({ FONTS: {} }));
vi.mock('./BotFace', () => env.names('BotFace'));
vi.mock('./ui', () => ({ C: {}, ICON: {}, FIELD: {}, STRONG: {}, MEDIUM: {}, themed: (make: () => unknown) => make(), ...env.names('AgentIcon', 'Icon', 'Keyboard', 'Page', 'Spinner') }));

import { AskCard, type Ask } from './AskCard';
import { ChatScreen, type ChatView } from './ChatScreen';
import { Composer } from './Composer';
import { words } from './words';

const w = words('en');
const at = (h: number, m: number) => new Date(2026, 11, 24, h, m).getTime();
const now = at(12, 5);
const turn = (more: Partial<PhoneTurn> = {}): PhoneTurn => ({ user: 'Question', started: at(12, 0), ended: at(12, 2), blocks: [{ kind: 'text', text: 'Answer' }], files: [], ...more });
const step = (more: object) => ({ kind: 'step', name: 'Shell', detail: 'pnpm test', command: true, ...more }) as PhoneTurn['blocks'][number];

let shown: ReturnType<typeof mount>;
beforeEach(() => { vi.useFakeTimers(); env.window = { width: 412, height: 915, fontScale: 1 }; });
afterEach(() => { shown?.unmount(); vi.useRealTimers(); });

const spies = () => ({
  onAnswer: vi.fn(), onTerminal: vi.fn(), onStarter: vi.fn(), onReport: vi.fn(), onCopy: vi.fn(async (_: string) => true), onQuote: vi.fn(), onStop: vi.fn(), onRetry: vi.fn(), onModel: vi.fn(), onBack: vi.fn(), onMenu: vi.fn(), onTabs: vi.fn(),
});
function chat(more: Partial<ChatView> = {}, props: Partial<Parameters<typeof ChatScreen>[0]> = {}) {
  const on = spies();
  const view: ChatView = { agent: 'claude', title: 'Cart', turns: [], busy: false, cut: false, model: 'Opus 5.6', effort: 'high', message: null, waiting: [], traces: [], ...more };
  shown = mount(() => <ChatScreen w={w} locale="en" now={now} chat={view} ask={null} answering={false} terminalHint={false} composer={null} reported={() => false} {...on} {...props} />);
  return { ...shown, on };
}

describe('the conversation', () => {
  it('has the run of a bot in its place in time, also before anyone wrote', () => {
    const run = { at: at(12, 1), card: 'THE REPORT' };
    const order = chat({ turns: [turn({ user: 'zebra' }), turn({ user: 'walrus', started: at(12, 3) })] }, { run }).all('ScrollView')[0];
    const said = JSON.stringify(order);
    expect(said.indexOf('THE REPORT')).toBeGreaterThan(said.indexOf('zebra'));
    expect(said.indexOf('THE REPORT')).toBeLessThan(said.indexOf('walrus'));
    shown.unmount();
    const empty = chat({ hello: { title: 'Start', text: '' }, message: 'No messages yet' }, { run });
    expect(JSON.stringify(empty.all('ScrollView')[0])).toContain('THE REPORT');
    expect(empty.texts()).not.toContain('Start');
    expect(empty.texts()).not.toContain('No messages yet');
  });

  it('tells above an answer how many steps it took and how many failed, and opens them', () => {
    const { press, texts } = chat({ turns: [turn({ blocks: [step({ state: 'failed' }), step({ state: 'done' }), { kind: 'text', text: 'Answer' }] })] });
    const line = `${w.stepCount(2)}, 2 min, 1 error, Work steps`;
    expect(texts()).toContain('1 error');
    press(line).onPress();
    expect(texts()).toEqual(expect.arrayContaining(['Work steps', 'Opus 5.6, high level, since 12:00']));
    expect(texts().filter((t) => t.startsWith('pnpm test'))).toHaveLength(2);
  });

  it('copies, quotes and reports an answer, but not one that is still being written', async () => {
    const { press, labels, on } = chat({ turns: [turn()] });
    press('Copy').onPress();
    await flush();
    expect(on.onCopy).toHaveBeenCalledWith('Answer');
    expect(labels()).toContain('Copied');
    press('Quote').onPress();
    expect(on.onQuote).toHaveBeenCalledWith('Answer');
    press(w.report.say).onPress();
    expect(on.onReport).toHaveBeenCalledWith(expect.objectContaining({ started: at(12, 0) }), 'Opus 5.6');
    expect(chat({ turns: [turn({ ended: 0 })], busy: true }).labels()).not.toContain('Quote');
  });

  it('says what the agent does now, and can stop it whatever stands in the field', () => {
    const turns = [turn({ ended: 0, blocks: [step({ state: 'running' })] })];
    const busy = chat({ turns, busy: true }, { composer: <Composer {...field} draft="Half a message" /> });
    expect(busy.texts()).toEqual(expect.arrayContaining(['Running: pnpm test', '5 min, 1 step']));
    busy.press('Stop the agent').onPress();
    expect(busy.on.onStop).toHaveBeenCalledTimes(1);
    // Nothing can stop Dot; and a request takes the place of the work.
    expect(chat({ turns, busy: true }, { onStop: undefined }).labels()).not.toContain('Stop the agent');
    expect(chat({ turns, busy: true }, { ask: request }).labels()).not.toContain('Stop the agent');
  });

  it('lets the cards above the field scroll, so a keyboard never pushes the field away', () => {
    const { all } = chat({ turns: [turn({ ended: 0 })], busy: true }, { queue: 'the queue', composer: 'the field' });
    const cards = all('ScrollView').filter((v) => [v.props.children].flat().includes('the queue'));
    expect(cards.map((v) => v.props.style.flexShrink)).toEqual([1]);
    expect([cards[0].props.children].flat()).not.toContain('the field');
    expect(chat({ turns: [turn()] }, { composer: 'the field' }).all('ScrollView')).toHaveLength(1);
  });

  it('puts "Stop" under the text where very large letters would cut it', () => {
    const columns = () => chat({ turns: [turn({ ended: 0 })], busy: true }).all('View').filter((v) => [v.props.style].flat().some((s) => s?.flexDirection === 'column')).length;
    expect(columns()).toBe(0);
    env.window = { width: 360, height: 640, fontScale: 1.6 };
    expect(columns()).toBe(1);
  });

  it('shows the plan and the sub-agents of the work after a tap', () => {
    const plan = [{ text: 'Find the total', status: 'done' as const }, { text: 'Check the tests', status: 'running' as const }, { text: 'Take a picture', status: 'pending' as const }];
    const helpers = [{ id: 'h', name: 'Explore', task: 'Reads the price list', status: 'running' as const }, { id: 'i', name: 'Explore', task: '', status: 'failed' as const }];
    const turns = [turn({ ended: 0, blocks: [step({ state: 'running' })], plan, helpers })];
    const { press, texts, all } = chat({ turns, busy: true });
    expect(texts()).toContain('5 min, step 2 of 3');
    expect(texts()).not.toContain('Check the tests');
    press('Running: pnpm test, 5 min, step 2 of 3, Plan').onPress();
    expect(texts()).toEqual(expect.arrayContaining(['Find the total', 'Check the tests', 'Take a picture', 'Sub-agents', 'Reads the price list']));
    expect(all('View').map((v) => v.props.accessibilityLabel)).toEqual(expect.arrayContaining(['Find the total, done', 'Check the tests, in progress', 'Take a picture, waiting', 'Explore, failed']));
    press('Running: pnpm test, 5 min, step 2 of 3, Plan').onPress();
    expect(texts()).not.toContain('Check the tests');
  });

  it('numbers the lines of a change when the computer tells where they are', () => {
    const file = { path: '/shop/cart.ts', added: 1, removed: 1, lines: ['-const a = 1', '+const a = 2', ' end'], parts: [{ from: 0, old: 9, new: 9 }] };
    const { press, texts } = chat({ turns: [turn({ files: [file] })] });
    press('See the changes').onPress();
    expect(texts().filter((t) => /^[ \d]\d$/.test(t))).toEqual([' 9', ' 9', '10']);
  });

  it('shows the changed files under the answer, each with its lines', () => {
    const { press, texts } = chat({ turns: [turn({ files: [{ path: '/shop/cart.ts', added: 1, removed: 1, lines: ['-const a = 1', '+const a = 2'] }] })] });
    expect(texts()).toEqual(expect.arrayContaining(['1 file changed', '+1', '−1']));
    press('See the changes').onPress();
    expect(texts()).toEqual(expect.arrayContaining(['Changes in 1 file', '/shop/cart.ts', '- const a = 1', '+ const a = 2']));
  });

  const load = (more: object = {}) => ({ output: vi.fn(async () => ({ text: 'All passed', cut: true })), picture: vi.fn(async (_: string) => 'AAAA'), share: vi.fn(async () => {}), ...more });

  it('reads what a command wrote only when its step is opened', async () => {
    const from = load();
    const { press, texts, labels, on } = chat({ turns: [turn({ blocks: [step({ id: 'c1' }), step({ detail: 'ls' }), { kind: 'text', text: 'Answer' }] })] }, { load: from });
    press(`${w.stepCount(2)}, 2 min, Work steps`).onPress();
    expect(texts()).not.toContain('All passed');
    expect(from.output).not.toHaveBeenCalled();
    press('Shell, pnpm test').onPress();
    labels();
    await flush();
    expect(from.output).toHaveBeenCalledExactlyOnceWith(at(12, 0), 'c1');
    expect(texts()).toEqual(expect.arrayContaining(['All passed', w.conv.outputCut]));
    press(w.conv.copyOutput).onPress();
    expect(on.onCopy).toHaveBeenCalledWith('All passed');
    // This one wrote nothing.
    press('Shell, ls').onPress();
    labels();
    expect(from.output).toHaveBeenCalledTimes(1);
  });

  it('says why the output of a command did not come', async () => {
    const { press, texts, labels } = chat({ turns: [turn({ blocks: [step({ id: 'c1' })] })] }, { load: load({ output: async () => { throw new Error('No connection'); } }) });
    press(`${w.stepCount(1)}, 2 min, Work steps`).onPress();
    press('Shell, pnpm test').onPress();
    labels();
    await flush();
    expect(texts()).toContain('No connection');
  });

  it('brings a picture from the computer after a tap, opens it whole and gives it to the phone', async () => {
    const from = load();
    const { press, all } = chat({ turns: [turn({ blocks: [{ kind: 'text', text: '![Shot](/shop/cart.png)' }] })] }, { load: from });
    expect(from.picture).not.toHaveBeenCalled();
    press(`Shot, ${w.conv.showPicture}`).onPress();
    expect(all('Spinner')).toHaveLength(1);
    await flush();
    expect(from.picture).toHaveBeenCalledExactlyOnceWith('/shop/cart.png');
    expect(all('Image')[0].props.source).toEqual({ uri: 'data:image/jpeg;base64,AAAA' });
    press('Shot').onPress();
    expect(all('WebView')[0].props).toMatchObject({ javaScriptEnabled: false, source: { html: expect.stringContaining('base64,AAAA') } });
    press(w.conv.share).onPress();
    await flush();
    expect(from.share).toHaveBeenCalledWith('AAAA', 'Shot');
    press(w.close).onPress();
    expect(all('WebView')).toHaveLength(0);
  });

  it('says why a picture did not come, and does not offer one that cannot come', async () => {
    const turns = [turn({ blocks: [{ kind: 'text', text: '![Shot](a.png)' }] })];
    const one = chat({ turns }, { load: load({ picture: async () => { throw new Error('Not in a project'); } }) });
    one.press(`Shot, ${w.conv.showPicture}`).onPress();
    await flush();
    expect(one.texts()).toContain('Not in a project');
    expect(one.press('Shot, Not in a project').disabled).toBe(false);
    expect(chat({ turns }, { load: load({ picture: undefined }) }).press(`Shot, ${w.conv.pictureThere}`).disabled).toBe(true);
  });

  it('shows the time of a message after a tap, with its quote apart', () => {
    const { press, texts } = chat({ turns: [turn({ user: '> Done.\n\nWhy?' })] });
    expect(texts()).toEqual(expect.arrayContaining(['Done.', 'Why?']));
    expect(texts()).not.toContain('12:00');
    press('> Done.\n\nWhy?').onPress();
    expect(texts()).toContain('12:00');
  });

  it('keeps what was allowed, and shows a limit with a way out instead of the error', () => {
    const { texts, press, on } = chat({ turns: [turn()], traces: [{ allow: true, what: 'pnpm add x', at: at(12, 1) }], error: 'usage limit', limit: { agent: 'claude', until: at(14, 0), windows: [] } });
    expect(texts()).toEqual(expect.arrayContaining(['Allowed at 12:01: pnpm add x', 'Claude limit is back at 14:00']));
    expect(texts()).not.toContain('usage limit');
    press('Retry').onPress();
    press('Change the model').onPress();
    expect([on.onRetry, on.onModel].map((f) => f.mock.calls.length)).toEqual([1, 1]);
    expect(chat({ turns: [turn()], error: 'Broken' }).texts()).toContain('Broken');
  });

  it('is not broken by a block, a step or a field that it does not know', () => {
    const odd = { kind: 'hologram', deep: { a: 1 } } as unknown as PhoneTurn['blocks'][number];
    const { texts } = chat({ turns: [{ ...turn({ blocks: [odd, step({ state: 'paused', name: '', detail: '', command: false }), { kind: 'text', text: 'Answer' }] }), extra: [1] } as PhoneTurn] });
    expect(texts()).toContain('Answer');
  });

  it('begins with ready questions, and switches the session from its name', () => {
    const { press, texts, on } = chat({ hello: { title: 'Where do we start?', text: 'Mac, no project' } });
    expect(texts()).toEqual(expect.arrayContaining(['Where do we start?', 'Mac, no project']));
    press(w.starters[0]).onPress();
    expect(on.onStarter).toHaveBeenCalledWith(w.starters[0]);
    press('Cart').onPress();
    expect(on.onTabs).toHaveBeenCalled();
  });
});

const request: Ask = { id: 'p1', view: { full: 'pnpm add dinero.js' }, block: null, reason: null, where: 'shop, branch cart' };
function ask(more: Partial<Ask> = {}, busy = false) {
  const onAnswer = vi.fn();
  shown = mount(() => <AskCard w={w} agent="claude" ask={{ ...request, ...more }} busy={busy} onAnswer={onAnswer} />);
  shown.labels();
  return { ...shown, onAnswer };
}

describe('the card of a request', () => {
  it('shows the whole request and allows it only a moment after it came', async () => {
    const { press, texts, onAnswer } = ask({ always: 'Bash(pnpm add)' });
    expect(texts()).toEqual(expect.arrayContaining(['Claude asks for approval', 'shop, branch cart', 'pnpm add dinero.js', 'Bash(pnpm add)']));
    expect([press('Allow').disabled, press('Always allow. Bash(pnpm add)').disabled, press('Reject').disabled]).toEqual([true, true, false]);
    await vi.advanceTimersByTimeAsync(700);
    expect(press('Allow').disabled).toBe(false);
    press('Allow').onPress();
    press('Always allow. Bash(pnpm add)').onPress();
    press('Reject').onPress();
    expect(onAnswer.mock.calls).toEqual([[true], [true, undefined, true], [false]]);
  });

  it('has no "Allow" for a request that was cut, is old or tells nothing', async () => {
    for (const block of ['truncated', 'stale', 'missing'] as const) {
      const { labels, texts } = ask({ block, reason: 'Why not', always: 'x' });
      await vi.advanceTimersByTimeAsync(700);
      expect(labels(), block).toEqual(['Reject']);
      expect(texts()).toContain('Why not');
      shown.unmount();
    }
  });

  it('sends an answer only with "Answer": one tap on an option chooses it', async () => {
    const questions = [{ question: 'Which colour?', header: '', options: ['Red', 'Green'], details: ['Loud.', ''], multi: false }];
    const { press, texts, onAnswer } = ask({ questions });
    await vi.advanceTimersByTimeAsync(700);
    expect(texts()).toContain('Loud.');
    expect(press('Red, Loud.').accessibilityState).toEqual({ checked: true });
    press('Green').onPress();
    expect(onAnswer).not.toHaveBeenCalled();
    press('Answer').onPress();
    expect(onAnswer).toHaveBeenCalledWith(true, { 'Which colour?': 'Green' });
  });

  it('chooses nothing for a consent: the owner has to choose before "Answer"', async () => {
    const plain = { header: '', options: ['Yes', 'No'], multi: false };
    // Told by the rule of the app, also when Desk is older and does not say it; or by Desk, whose rule may be newer.
    for (const question of [{ ...plain, question: 'Deploy to production?' }, { ...plain, question: 'Go on?', details: ['Overwrites the file.', ''] }, { ...plain, question: 'Go on?', consent: true as const }]) {
      const { press, onAnswer } = ask({ questions: [question] });
      await vi.advanceTimersByTimeAsync(700);
      expect(press('Answer').disabled).toBe(true);
      press('No').onPress();
      press('Answer').onPress();
      expect(onAnswer).toHaveBeenCalledWith(true, { [question.question]: 'No' });
      shown.unmount();
    }
  });

  it('waits for an answer to each of several questions', async () => {
    const questions = [{ question: 'Which?', header: '', options: ['A', 'B'], multi: true }, { question: 'Name?', header: '', options: [], multi: false }];
    const { press, all, onAnswer } = ask({ questions });
    await vi.advanceTimersByTimeAsync(700);
    press('A').onPress();
    press('B').onPress();
    expect(press('Answer').disabled).toBe(true);
    all('TextInput').at(-1)!.props.onChangeText('Ola');
    expect(press('Answer').disabled).toBe(false);
    press('Answer').onPress();
    expect(onAnswer).toHaveBeenCalledWith(true, { 'Which?': 'A, B', 'Name?': 'Ola' });
  });
});

const field = {
  w, hint: 'Message Claude', draft: '', onDraft: () => {}, files: [], onRemoveFile: () => {}, onDropQuote: () => {}, onAdd: () => {}, dictating: false, interim: '', onDictate: () => {}, sending: false, onSend: () => {},
};
describe('the message field', () => {
  const show = (more: Partial<Parameters<typeof Composer>[0]> = {}) => { shown = mount(() => <Composer {...field} {...more} />); return shown; };

  it('sends only when there is something to send and nothing is on its way', () => {
    const off = (more: Partial<Parameters<typeof Composer>[0]>) => show(more).press('Send')?.disabled;
    expect([off({}), off({ draft: '  ' }), off({ quote: 'Done.' }), off({ draft: 'x' }), off({ draft: 'x', dictating: true }), off({ files: [{ name: 'a.txt', busy: false }] })]).toEqual([true, true, true, false, true, false]);
    expect(show({ draft: 'x', sending: true }).press(w.sending).disabled).toBe(true);
  });

  it('shows what is added, and says it when it is still being sent', () => {
    const { all, texts, labels } = show({ files: [{ name: 'photo.jpg', busy: true, image: 'file:///photo.jpg' }, { name: 'plan.txt', busy: false }], quote: 'Done.' });
    expect(all('Image')[0].props).toMatchObject({ source: { uri: 'file:///photo.jpg' }, accessibilityLabel: 'photo.jpg' });
    expect(all('Spinner')).toHaveLength(1);
    expect(texts()).toEqual(expect.arrayContaining(['plan.txt', 'Done.']));
    expect(labels()).toEqual(expect.arrayContaining(['Remove photo.jpg', 'Remove plan.txt', 'Remove the quote']));
  });

  it('says less in the empty field when the letters are large and the phone small', () => {
    env.window = { width: 360, height: 640, fontScale: 1.6 };
    expect(show().all('TextInput')[0].props.placeholder).toBe('Message');
  });
});
