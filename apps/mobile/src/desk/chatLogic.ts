import type { PhoneBlock, PhoneTurn, PhoneUsage } from '@desk2/protocol';
import { blocks, plain } from './blocks';
import { big, folderName } from './logic';
import type { Words } from './words';

export type Step = Extract<PhoneBlock, { kind: 'step' }>;
export const stepsOf = (turn: PhoneTurn): Step[] => turn.blocks.filter((b): b is Step => b.kind === 'step');
/** Only a command tells that it failed. */
export const failures = (steps: Step[]) => steps.filter((b) => b.state === 'failed').length;

type StepKind = 'read' | 'search' | 'edit' | 'web' | 'task' | 'plan';
// The tools of the agents, as `chatModel.ts` on the computer groups them.
const KINDS: [StepKind, RegExp][] = [
  ['read', /^(?:Read|read_file|NotebookRead|view_image)$/i], ['search', /^(?:Grep|Glob|LS)$/i], ['web', /^(?:WebFetch|WebSearch|web_search|search_web)$/i],
  ['edit', /^(?:Edit|Write|edit_file|write_file|replace|MultiEdit|NotebookEdit|apply_patch|file_change|fileChange)$/i],
  ['plan', /^(?:TodoWrite|Task(?:Create|Update|List|Get))$/], ['task', /^(?:Task|Agent|spawn_agent|invoke_subagent)$/i],
];
const kindOfStep = (name: string) => KINDS.find(([, names]) => names.test(name))?.[0];

/** One command, or several other steps in a row told in one sentence. */
export type StepRow = { command: Step } | { title: string; details: string[]; edit: boolean };

export function stepRows(steps: Step[], w: Words): StepRow[] {
  const out: ({ command: Step } | { steps: Step[] })[] = [];
  for (const b of steps) {
    const last = out[out.length - 1];
    if (b.command) out.push({ command: b });
    else if (last && 'steps' in last) last.steps.push(b);
    else out.push({ steps: [b] });
  }
  return out.map((row) => {
    if ('command' in row) return row;
    const kinds = new Map<string, Step[]>();
    for (const b of row.steps) {
      const kind = kindOfStep(b.name) ?? `:${b.name}`;
      kinds.set(kind, [...(kinds.get(kind) ?? []), b]);
    }
    const title = [...kinds].map(([kind, all]) => (kind.startsWith(':') ? (all.length > 1 ? `${kind.slice(1)} ×${all.length}` : kind.slice(1)) : w.conv.did[kind as StepKind](all.length, folderName(all[0].detail)))).join(', ');
    return { title: big(title), details: [...new Set(row.steps.map((b) => b.detail).filter(Boolean))], edit: [...kinds.keys()].every((kind) => kind === 'edit') };
  });
}

/** What the agent does at this moment, in one line, from the last thing that came. */
export function doingNow(turn: PhoneTurn | undefined, w: Words): string {
  const last = turn?.blocks[turn.blocks.length - 1];
  const d = w.conv.doing;
  if (!last) return d.none;
  if (last.kind !== 'step') return d.text;
  if (last.command) return last.state === 'running' && last.detail ? `${d.shell}: ${last.detail}` : d.none;
  const kind = kindOfStep(last.name);
  if (!kind) return last.detail && last.name.startsWith('mcp__') ? last.detail : last.detail ? `${last.name}: ${last.detail}` : last.name || d.other;
  return ['read', 'search', 'edit'].includes(kind) && last.detail ? `${d[kind]} ${folderName(last.detail)}` : d[kind];
}

export const clock = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

/** What the user answered to a request here. The phone keeps it only while the app runs. */
export interface Trace { allow: boolean; what: string; at: number }

/** The answers that belong to a turn: given after it began and before the next one did. */
export const tracesOf = (traces: Trace[], turns: PhoneTurn[], i: number) => {
  const from = i === 0 ? -Infinity : turns[i].started;
  const to = turns[i + 1]?.started ?? Infinity;
  return traces.filter((t) => t.at >= from && t.at < to);
};

const QUOTE = 240;
/** The beginning of an answer, enough for the agent to know which one it is. */
export function quoteOf(answer: string): string {
  const part = blocks(answer).find((b) => (b.kind === 'text' || b.kind === 'head' || b.kind === 'item' || b.kind === 'quote') && b.text.trim());
  const line = plain(part && 'text' in part ? part.text : answer).replace(/\s+/g, ' ').trim();
  // A letter made of two parts must not be cut in half.
  return line.length > QUOTE ? `${line.slice(0, QUOTE).replace(/[\uD800-\uDBFF]$/, '')}…` : line;
}
export const withQuote = (quote: string | undefined, text: string) => (quote ? [`> ${quote}`, text].filter(Boolean).join('\n\n') : text);
/** The same apart again, for the bubble of a message. */
export function apart(message: string): { quote: string; text: string } {
  const m = /^((?:>.*(?:\n|$))+)\n*([\s\S]*)$/.exec(message);
  return m ? { quote: m[1].replace(/^>\s?/gm, '').trim(), text: m[2] } : { quote: '', text: message };
}

export interface Limit {
  agent: string;
  /** When it can work again, Unix ms; missing: the computer does not say, or it is not sure which account it is. */
  until?: number; windows: PhoneUsage['windows'];
}

const LIMIT = /(?:usage|rate|session|weekly|daily|hour|plan|message|request|opus|sonnet)\s*limits?\b|limit (?:reached|exceeded|hit)|hit your .{0,40}limit|out of (?:extra )?usage|quota|limit (?:użycia|zużycia|zapytań)/i;
/** The memory of a conversation has a limit too, which no hour gives back. */
const OTHER = /context|kontekst|token limit|input length/i;
const FULL = 99;

/** The error of an answer as a used up limit of the account; null: something else went wrong. */
export function limitOf(error: string | null | undefined, agent: string, accounts: PhoneUsage[] | null, now: number): Limit | null {
  if (!error || !LIMIT.test(error) || OTHER.test(error)) return null;
  const mine = (accounts ?? []).filter((a) => a.agent === agent && a.windows.length);
  const used = (a: PhoneUsage) => a.windows.filter((v) => v.usedPercent >= FULL && v.resetsAt * 1000 > now);
  const full = mine.filter((a) => used(a).length);
  const account = full.length === 1 ? full[0] : !full.length && mine.length === 1 ? mine[0] : null;
  const until = account ? Math.max(0, ...used(account).map((v) => v.resetsAt * 1000)) : 0;
  return { agent, windows: account?.windows ?? [], ...(until && { until }) };
}

/** "o 18:40", or with the day when it is not today. */
export function whenBack(until: number, now: number, w: Words, locale: string): string {
  if (new Date(until).toDateString() === new Date(now).toDateString()) return w.conv.at(clock(until));
  return new Date(until).toLocaleString(locale === 'en' ? 'en-GB' : 'pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
