import type { PhoneBlock, PhoneChat, PhoneTurn, PhoneUsage } from '@desk2/protocol';
import { blocks, plain } from './blocks';
import { big, folderName } from './logic';
import type { Words } from './words';

export type Step = Extract<PhoneBlock, { kind: 'step' }>;
export const stepsOf = (turn: PhoneTurn): Step[] => turn.blocks.filter((b): b is Step => b.kind === 'step');
/** An older Desk tells it only of commands. */
export const failures = (steps: Step[]) => steps.filter((b) => b.state === 'failed').length;

type StepKind = 'read' | 'search' | 'edit' | 'web' | 'task' | 'plan';
// The tools of the agents, as `chatModel.ts` on the computer groups them.
const KINDS: [StepKind, RegExp][] = [
  ['read', /^(?:Read|read_file|NotebookRead|view_image)$/i], ['search', /^(?:Grep|Glob|LS)$/i], ['web', /^(?:WebFetch|WebSearch|web_search|search_web)$/i],
  ['edit', /^(?:Edit|Write|edit_file|write_file|replace|MultiEdit|NotebookEdit|apply_patch|file_change|fileChange)$/i],
  ['plan', /^(?:TodoWrite|Task(?:Create|Update|List|Get))$/], ['task', /^(?:Task|Agent|spawn_agent|invoke_subagent)$/i],
];
const kindOfStep = (name: string) => KINDS.find(([, names]) => names.test(name))?.[0];

/** One command, or several other steps in a row told in one sentence. One that failed stands by itself. */
export type StepRow = { command: Step } | { title: string; details: string[]; edit: boolean; failed: boolean };

export function stepRows(steps: Step[], w: Words): StepRow[] {
  const out: ({ command: Step } | { steps: Step[]; failed: boolean })[] = [];
  for (const b of steps) {
    const last = out[out.length - 1];
    const failed = b.state === 'failed';
    if (b.command) out.push({ command: b });
    else if (last && 'steps' in last && !last.failed && !failed) last.steps.push(b);
    else out.push({ steps: [b], failed });
  }
  return out.map((row) => {
    if ('command' in row) return row;
    const kinds = new Map<string, Step[]>();
    for (const b of row.steps) {
      const kind = kindOfStep(b.name) ?? `:${b.name}`;
      kinds.set(kind, [...(kinds.get(kind) ?? []), b]);
    }
    const title = [...kinds].map(([kind, all]) => (kind.startsWith(':') ? (all.length > 1 ? `${kind.slice(1)} ×${all.length}` : kind.slice(1)) : w.conv.did[kind as StepKind](all.length, folderName(all[0].detail)))).join(', ');
    return { title: big(title), details: [...new Set(row.steps.map((b) => b.detail).filter(Boolean))], edit: [...kinds.keys()].every((kind) => kind === 'edit'), failed: row.failed };
  });
}

/** Which step of its plan the agent is at, from 1; 0: it has no plan. */
export function planStep(plan: PhoneTurn['plan']): number {
  if (!plan?.length) return 0;
  const at = plan.findIndex((p) => p.status === 'running');
  return at >= 0 ? at + 1 : Math.min(plan.length, plan.filter((p) => p.status === 'done').length + 1);
}

/** The lines of a changed file with their numbers: of a removed one as it was, of the others as they are now. `gap`: another part begins. */
export function numbered({ lines, parts }: PhoneTurn['files'][number]): { text: string; n?: number; gap?: boolean }[] {
  const starts = new Map(parts?.map((p) => [p.from, p]));
  let at: { old: number; new: number } | null = null;
  return lines.map((text, i) => {
    const part = starts.get(i);
    if (part) at = { old: part.old, new: part.new };
    const gap = part && i > 0 ? { gap: true } : {};
    if (!at || !/^[ +-]/.test(text)) return { text, ...gap };
    if (text[0] === '-') return { text, n: at.old++, ...gap };
    if (text[0] === ' ') at.old++;
    return { text, n: at.new++, ...gap };
  });
}

type Whole = Extract<PhoneChat, { turns: PhoneTurn[] }>;
/**
 * The whole conversation from an answer with only the new turns and from what the phone had when it asked. A turn that did not
 * change stays the same object, so it is not drawn again. Null: they do not fit, and the phone has to ask for everything.
 */
export function joined(next: Whole, before: Whole | undefined): Whole | null {
  if (!next.revs) return next;
  const kept = new Map(before?.revs?.map((rev, i) => [rev, before.turns[i]]));
  const fresh = [...next.turns];
  const turns = next.revs.map((rev) => kept.get(rev) ?? fresh.shift());
  return fresh.length || turns.some((t) => !t) ? null : { ...next, turns: turns as PhoneTurn[] };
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

/**
 * The limits that decide whether an account can work: the general ones, or, without any, those of the group of models
 * with the most room. A full limit of one model does not stop the account. As on the computer.
 */
export function deciding(windows: PhoneUsage['windows']): PhoneUsage['windows'] {
  const general = windows.filter((v) => !v.group);
  if (general.length) return general;
  const peak = (group?: string) => Math.max(...windows.filter((v) => v.group === group).map((v) => v.usedPercent));
  const freest = [...windows].sort((a, b) => peak(a.group) - peak(b.group))[0];
  return windows.filter((v) => v.group === freest?.group);
}

/** The error of an answer as a used up limit of the account; null: something else went wrong. The computer says which it is (`errorKind`), an older one does not. */
export function limitOf(chat: { error?: string | null; errorKind?: string } | null, agent: string, accounts: PhoneUsage[] | null, now: number): Limit | null {
  const error = chat?.error;
  if (!error || (chat.errorKind !== 'limit' && (!LIMIT.test(error) || OTHER.test(error)))) return null;
  const mine = (accounts ?? []).filter((a) => a.agent === agent && a.windows.length);
  const used = (a: PhoneUsage) => deciding(a.windows).filter((v) => v.usedPercent >= FULL && v.resetsAt * 1000 > now);
  const full = mine.filter((a) => used(a).length);
  const account = full.length === 1 ? full[0] : !full.length && mine.length === 1 ? mine[0] : null;
  const until = account ? Math.max(0, ...used(account).map((v) => v.resetsAt * 1000)) : 0;
  return { agent, windows: account ? deciding(account.windows) : [], ...(until && { until }) };
}

/** "o 18:40", or with the day when it is not today. */
export function whenBack(until: number, now: number, w: Words, locale: string): string {
  if (new Date(until).toDateString() === new Date(now).toDateString()) return w.conv.at(clock(until));
  return new Date(until).toLocaleString(locale === 'en' ? 'en-GB' : 'pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
