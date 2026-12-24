import type { PhoneBlock, PhoneTurn, PhoneUsage } from '@desk2/protocol';
import { describe, expect, it } from 'vitest';
import { apart, doingNow, failures, joined, limitOf, numbered, planStep, quoteOf, stepRows, stepsOf, tracesOf, whenBack, withQuote, type Step } from './chatLogic';
import { words } from './words';

const w = words('en');
const pl = words('pl');
const step = (name: string, detail = '', more: Partial<Step> = {}): Step => ({ kind: 'step', name, detail, command: false, ...more } as Step);
const command = (detail: string, state?: Step['state'], ms?: number) => step('Shell', detail, { command: true, state, ms } as Partial<Step>);
const turn = (blocks: PhoneBlock[], started = 1): PhoneTurn => ({ user: 'x', started, ended: 0, blocks, files: [] });
const text = (t: string): PhoneBlock => ({ kind: 'text', text: t });

describe('what the agent does now', () => {
  it('tells the last thing that came', () => {
    expect(doingNow(undefined, w)).toBe('Thinking');
    expect(doingNow(turn([]), w)).toBe('Thinking');
    expect(doingNow(turn([step('Read', '/shop/src/cart.ts')]), w)).toBe('Reading cart.ts');
    expect(doingNow(turn([step('Read', '/a.ts'), text('So')]), w)).toBe('Writing the answer');
    expect(doingNow(turn([command('pnpm test', 'running')]), w)).toBe('Running: pnpm test');
    expect(doingNow(turn([command('pnpm test', 'running')]), pl)).toBe('Uruchamia: pnpm test');
    // The command ended: what comes next is not known yet.
    expect(doingNow(turn([command('pnpm test', 'done')]), w)).toBe('Thinking');
  });

  it('shows a tool that it does not know, also one without a name', () => {
    expect(doingNow(turn([step('Paint', 'sky.png')]), w)).toBe('Paint: sky.png');
    expect(doingNow(turn([step('mcp__crm__get_task', 'get_task')]), w)).toBe('get_task');
    expect(doingNow(turn([step('')]), w)).toBe('Working');
  });
});

describe('the steps of an answer', () => {
  it('keeps each command and tells the steps between them in one sentence', () => {
    const steps = stepsOf(turn([step('Read', '/a/one.ts'), step('Read', '/a/two.ts'), step('Grep', 'price'), text('…'), command('pnpm test', 'failed', 900), step('Edit', '/a/one.ts'), command('pnpm test', 'done')]));
    expect(steps).toHaveLength(6);
    expect(failures(steps)).toBe(1);
    const rows = stepRows(steps, w);
    expect(rows.map((r) => ('command' in r ? r.command.detail : [r.details, r.edit]))).toEqual([[['/a/one.ts', '/a/two.ts', 'price'], false], 'pnpm test', [['/a/one.ts'], true], 'pnpm test']);
  });

  it('counts a tool that it does not know by its name', () => {
    const [row] = stepRows([step('Paint', 'a'), step('Paint', 'b')], w);
    expect('title' in row && row.title).toBe('Paint ×2');
  });

  it('leaves a step that failed by itself', () => {
    const rows = stepRows([step('Read', 'a.ts'), step('Read', 'b.ts', { state: 'failed' }), step('Read', 'c.ts'), step('Read', 'd.ts')], w);
    expect(rows).toMatchObject([{ title: 'Read a.ts', failed: false }, { title: 'Read b.ts', failed: true }, { title: 'Read 2 files', failed: false }]);
  });

  it('tells which step of the plan it is', () => {
    const plan = (...all: ('done' | 'running' | 'pending')[]) => planStep(all.map((status) => ({ text: 'x', status })));
    expect([planStep(undefined), plan(), plan('done', 'running', 'pending'), plan('done', 'pending'), plan('done', 'done'), plan('pending')]).toEqual([0, 0, 2, 2, 2, 1]);
  });
});

describe('the lines of a changed file', () => {
  const file = (lines: string[], parts?: { from: number; old: number; new: number }[]) => numbered({ path: '/a.ts', added: 0, removed: 0, lines, parts });

  it('have the numbers of the file before and after, in each part anew', () => {
    const rows = file([' a', '-b', '+c', '+d', ' e', '\\ No newline', ' x', '+y'], [{ from: 0, old: 12, new: 12 }, { from: 6, old: 90, new: 91 }]);
    expect(rows.map((r) => r.n)).toEqual([12, 13, 13, 14, 15, undefined, 91, 92]);
    expect(rows.map((r) => !!r.gap)).toEqual([false, false, false, false, false, false, true, false]);
  });

  it('have none from an older Desk', () => {
    expect(file(['+a', ' b'])).toEqual([{ text: '+a' }, { text: ' b' }]);
  });
});

describe('a conversation that comes in pieces', () => {
  const [a, b, c] = [1, 2, 3].map((n) => turn([text(String(n))], n));
  const chat = (turns: PhoneTurn[], revs?: string[]) => ({ rev: 'r', state: 'idle', turns, revs }) as unknown as NonNullable<Parameters<typeof joined>[1]>;

  it('keeps the turns that did not change as the same objects, in the order of the computer', () => {
    const before = chat([a, b], ['1', '2']);
    const next = joined(chat([c], ['1', '3']), before)!;
    expect(next.turns).toEqual([a, c]);
    expect(next.turns[0]).toBe(a);
    // The older ones went out of the answer, and one came between.
    expect(joined(chat([c], ['2', '3', '1']), before)!.turns).toEqual([b, c, a]);
    expect(joined(chat([a, b], ['1', '2']), undefined)!.turns).toEqual([a, b]);
    expect(joined(chat([], []), before)!.turns).toEqual([]);
  });

  it('is whole from an older Desk, and asked for again when the pieces do not fit', () => {
    const whole = chat([a, c]);
    expect(joined(whole, chat([a, b], ['1', '2']))).toBe(whole);
    expect(joined(chat([], ['1', '9']), chat([a], ['1']))).toBeNull();
    expect(joined(chat([b, c], ['1', '2']), chat([a], ['1']))).toBeNull();
  });
});

describe('a quote', () => {
  it('takes the first words of an answer without the marks of Markdown', () => {
    expect(quoteOf('## Done\n\nThe rest')).toBe('Done');
    expect(quoteOf('The **sum** is in `cart.ts`.\nSecond line.')).toContain('The sum is in cart.ts.');
    expect(quoteOf('a'.repeat(500))).toBe(`${'a'.repeat(240)}…`);
    expect(quoteOf(`${'a'.repeat(239)}😀 and more`)).toBe(`${'a'.repeat(239)}…`);
  });

  it('goes before the message and comes apart again', () => {
    expect(withQuote('', 'Why?')).toBe('Why?');
    const sent = withQuote('Done.', 'Why?\n\n> not mine');
    expect(sent).toBe('> Done.\n\nWhy?\n\n> not mine');
    expect(apart(sent)).toEqual({ quote: 'Done.', text: 'Why?\n\n> not mine' });
    expect(apart('No quote')).toEqual({ quote: '', text: 'No quote' });
    expect(withQuote('Done.', '')).toBe('> Done.');
    expect(apart('> Done.')).toEqual({ quote: 'Done.', text: '' });
  });
});

describe('what was answered to the requests', () => {
  it('stands under the turn in which it was given', () => {
    const turns = [turn([], 100), turn([], 200)];
    const traces = [{ allow: true, what: 'a', at: 50 }, { allow: true, what: 'b', at: 150 }, { allow: false, what: 'c', at: 250 }];
    expect(turns.map((_, i) => tracesOf(traces, turns, i).map((t) => t.what))).toEqual([['a', 'b'], ['c']]);
  });
});

describe('a used up limit', () => {
  const now = new Date(2026, 11, 24, 12, 0).getTime();
  const at = (hours: number) => now / 1000 + hours * 3600;
  const account = (agent: string, ...used: number[]) => ({ agent, windows: used.map((usedPercent, i) => ({ label: i ? '7d' : '5h', usedPercent, resetsAt: at(i ? 60 : 2) })) }) as unknown as PhoneUsage;
  const said = 'You have hit your usage limit.';

  it('is told apart from other errors', () => {
    for (const error of [said, "You've hit your session limit", '5-hour limit reached', 'Rate limit exceeded', 'Quota exceeded']) expect(limitOf({ error }, 'claude', null, now), error).toMatchObject({ agent: 'claude', windows: [] });
    for (const error of [null, '', 'Connection closed', 'Context limit reached', 'maximum token limit', 'Time limit for the command']) expect(limitOf({ error }, 'claude', null, now), String(error)).toBeNull();
    expect(limitOf(null, 'claude', null, now)).toBeNull();
    // What the computer says about it counts more than the words.
    expect(limitOf({ error: 'resource_exhausted', errorKind: 'limit' }, 'claude', null, now)).toEqual({ agent: 'claude', windows: [] });
  });

  it('comes back when the last full window does', () => {
    expect(limitOf({ error: said }, 'claude', [account('codex', 100), account('claude', 100, 40)], now)?.until).toBe(now + 2 * 3600_000);
    expect(limitOf({ error: said }, 'claude', [account('claude', 100, 100)], now)?.until).toBe(now + 60 * 3600_000);
  });

  it('gives no hour when it does not know which account it was, or the window is already new', () => {
    expect(limitOf({ error: said }, 'claude', [account('claude', 100), account('claude', 100)], now)).toEqual({ agent: 'claude', windows: [] });
    expect(limitOf({ error: said }, 'claude', [account('claude', 100)], now + 3 * 3600_000)?.until).toBeUndefined();
  });

  it('says the day when it is not today', () => {
    expect(whenBack(now + 2 * 3600_000, now, w, 'en')).toBe('at 14:00');
    expect(whenBack(now + 2 * 3600_000, now, pl, 'pl')).toBe('o 14:00');
    expect(whenBack(now + 60 * 3600_000, now, w, 'en')).toContain('27 Dec');
  });
});
