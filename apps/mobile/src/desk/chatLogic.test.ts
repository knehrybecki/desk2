import type { PhoneBlock, PhoneTurn, PhoneUsage } from '@desk2/protocol';
import { describe, expect, it } from 'vitest';
import { apart, doingNow, failures, limitOf, quoteOf, stepRows, stepsOf, tracesOf, whenBack, withQuote, type Step } from './chatLogic';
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
    for (const error of [said, "You've hit your session limit", '5-hour limit reached', 'Rate limit exceeded', 'Quota exceeded']) expect(limitOf(error, 'claude', null, now), error).toMatchObject({ agent: 'claude', windows: [] });
    for (const error of [null, '', 'Connection closed', 'Context limit reached', 'maximum token limit', 'Time limit for the command']) expect(limitOf(error, 'claude', null, now), String(error)).toBeNull();
  });

  it('comes back when the last full window does', () => {
    expect(limitOf(said, 'claude', [account('codex', 100), account('claude', 100, 40)], now)?.until).toBe(now + 2 * 3600_000);
    expect(limitOf(said, 'claude', [account('claude', 100, 100)], now)?.until).toBe(now + 60 * 3600_000);
  });

  it('gives no hour when it does not know which account it was, or the window is already new', () => {
    expect(limitOf(said, 'claude', [account('claude', 100), account('claude', 100)], now)).toEqual({ agent: 'claude', windows: [] });
    expect(limitOf(said, 'claude', [account('claude', 100)], now + 3 * 3600_000)?.until).toBeUndefined();
  });

  it('says the day when it is not today', () => {
    expect(whenBack(now + 2 * 3600_000, now, w, 'en')).toBe('at 14:00');
    expect(whenBack(now + 2 * 3600_000, now, pl, 'pl')).toBe('o 14:00');
    expect(whenBack(now + 60 * 3600_000, now, w, 'en')).toContain('27 Dec');
  });
});
