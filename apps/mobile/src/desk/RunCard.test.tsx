import type { PhoneBotRun } from '@desk2/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
vi.mock('./ui', () => ({ C: {}, ICON: {}, STRONG: {}, MEDIUM: {}, themed: (make: () => unknown) => make(), ...env.names('Icon', 'Spinner') }));

import { RunCard, RunSign } from './RunCard';
import { words } from './words';

const w = words('en');
const now = new Date(2026, 11, 25, 12, 0).getTime();
const report = `claude / opus / high: auto
Tokeny: 12
The shop works, but payments need a look.

## Pilne
- **Card payments fail.** 14 failed tries. Zrób: switch the gateway. \`shop gateway backup\`

## Ważne
- **The mail queue grows.** 120 messages wait.

## Do wiadomości
- The backup went through.

## Numbers
Orders: 41.`;
const run = (more: Partial<PhoneBotRun> = {}): PhoneBotRun =>
  ({ id: 'r1', status: 'ok', trigger: 'Schedule', started: now - 60_000, ended: now, summary: report, title: '1 urgent case', notes: [], ...more });

let shown: ReturnType<typeof mount>;
afterEach(() => shown?.unmount());
const spies = () => ({ onRun: vi.fn(), onDiscuss: vi.fn(), onCopy: vi.fn(async (_: string) => true) });
function card(of: PhoneBotRun) {
  const on = spies();
  shown = mount(() => <RunCard w={w} locale="en" now={now} run={of} busy={false} {...on} />);
  return { ...shown, on, said: () => shown.texts().join('\n') };
}

describe('the card of a run', () => {
  it('has urgent cases whole and leaves the rest a step away', () => {
    const { said, texts, press, on } = card(run());
    expect(texts()).toEqual(expect.arrayContaining(['1 urgent case', 'Urgent', 'Card payments fail', 'shop gateway backup', 'The mail queue grows']));
    expect(said()).toContain('switch the gateway.');
    expect(said()).not.toContain('The backup went through.');
    expect(said()).not.toContain('Tokeny');
    press('For information, 1').onPress();
    expect(said()).toContain('The backup went through.');
    press('Discuss: Card payments fail').onPress();
    expect(on.onDiscuss).toHaveBeenCalledWith('Let us discuss this case from the report: Card payments fail. 14 failed tries. Action: switch the gateway.');
  });

  it('opens the whole report and comes back', () => {
    const { all, press, said } = card(run());
    expect(all('Modal')).toHaveLength(0);
    press('Read the whole report').onPress();
    expect(all('Modal')).toHaveLength(1);
    expect(said()).toContain('Orders: 41.');
    press('Back').onPress();
    expect(all('Modal')).toHaveLength(0);
  });

  it('says why a run failed and offers to run it again', () => {
    const { said, press, on } = card(run({ status: 'failed', summary: '-32603: no output', title: 'No report', what: 'The model did not answer.', advice: 'run it again.' }));
    expect(said()).toContain('The model did not answer.');
    expect(said()).toContain('run it again.');
    expect(said()).not.toContain('-32603');
    press('Technical details').onPress();
    expect(said()).toContain('-32603: no output');
    press('Run again').onPress();
    expect(on.onRun).toHaveBeenCalled();
  });

  it('shows what a run out of time had done', () => {
    const summary = 'claude / opus / high: auto\nTimed out after 30 minutes. The model was writing when it was stopped.\nSteps done: 4 (running commands).\n\nThe last thing the bot wrote:\n\nTwo sources checked.';
    const { said } = card(run({ status: 'failed', summary, title: 'No report', what: 'Desk stops a run after 30 minutes. The model was writing when it was stopped.', advice: 'run it again.' }));
    expect(said()).toContain('The model was writing when it was stopped.');
    expect(said()).toContain(w.runs.partial);
    expect(said()).toContain('Two sources checked.');
    expect(said()).not.toContain('claude / opus');
  });

  it('keeps a title with stars or two lines free of Markdown signs', () => {
    const { texts } = card(run({ summary: '## Pilne\n- **Error in src/*.ts\nsecond line.** Look.' }));
    expect(texts().join('\n')).not.toContain('**');
    expect(texts()).toContain('Error in src/*.ts second line');
  });

  it('asks about a long report within what the computer takes', () => {
    const { press, on } = card(run({ summary: `## Pilne\n- ${'ż'.repeat(9000)}\n\n## Notes\n${'€'.repeat(9000)}` }));
    press(`Discuss: ${'ż'.repeat(9000)}`).onPress();
    press('Read the whole report').onPress();
    press('Discuss in chat').onPress();
    for (const [said] of on.onDiscuss.mock.calls) expect(Buffer.byteLength(said as string)).toBeLessThanOrEqual(8192);
    expect(on.onDiscuss).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['refused tools', run({ status: 'failed', summary: 'claude / opus / high: auto\nTokeny: 1\nBrak uprawnień: Bash\nHalf of the report.' })],
    ['a run that still works', run({ status: 'running', summary: 'Half of the report.' })],
  ])('opens what is cut short after %s', (_, of) => {
    const { press, all } = card(of);
    press('Read the whole report').onPress();
    expect(all('Modal')).toHaveLength(1);
  });

  it('keeps the warnings of the run in the reader', () => {
    const { press, texts } = card(run({ notes: ['It was due at 7:00.'] }));
    press('Read the whole report').onPress();
    expect(texts().filter((t) => t === 'It was due at 7:00.')).toHaveLength(2);
  });

  it('leaves the contents open after a jump, so that the places do not move', () => {
    const { press, texts } = card(run());
    press('Read the whole report').onPress();
    press('Contents').onPress();
    press('Numbers').onPress();
    expect(texts()).toContain('Urgent, 1');
  });

  it('draws a state that a newer Desk may send', () => {
    shown = mount(() => <RunSign state={'later' as never} />);
    expect(shown.all('Icon')).toHaveLength(1);
  });

  it('shows a report without cases as a document', () => {
    const { texts, all } = card(run({ summary: '## Opinions\n\nA calm week.', title: 'Report' }));
    expect(texts()).toEqual(expect.arrayContaining(['Report', 'Opinions', 'A calm week.']));
    expect(all('Modal')).toHaveLength(0);
  });
});
