import type { Account, Bot, BotRun, FlowView, Notice } from "@desk2/protocol";
import { isConsent, isQuestionTool, parseQuestions, recommended } from "@/lib/attention";
import { nextCronDate } from "@/lib/botMemory";
import type { PermissionDetails } from "@/lib/chatModel";
import type { UsageSample } from "@/lib/accountDataApi";
import { about, roomiest, runsOut, type Room, type RunsOut } from "@/lib/limitForecast";
import { answersOf } from "@/lib/notices";
import type { WorkRow } from "./startModel";

/** Questions of the window "Done for today". */
export const MOST = 3;
/** Kept as an answer of a card, beside the answers of its agent (`0`, `1`, …). */
export const LATER = "later", ALLOW = "allow", DENY = "deny", MOVE = "move";

export interface Option { text: string; name: string; rec: boolean; detail: string }
interface Base { id: string; /** Since when it waits, Unix seconds. */ at: number }
export interface ApprovalCard extends Base { kind: "approval"; n: Notice; text: string; command: string; /** All of the request is here. */ whole: boolean }
export interface QuestionCard extends Base { kind: "question"; n: Notice; text: string; consent: boolean; options: Option[] }
export interface LimitCard extends Base { kind: "limit"; from: string; to: Room; out: RunsOut; slugs: string[] }
export type Card = ApprovalCard | QuestionCard | LimitCard;
export type Asked = (n: Notice) => PermissionDetails | null;

const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const seen = (text: string) => text.replace(UNSEEN, (c) => (c === "\n" || c === "\t" ? c : `\\u{${c.codePointAt(0)!.toString(16)}}`));

/** All that a tool was given, for reading: the command as it is, then the other fields by name. Signs that cannot be seen are written out. */
export function requestText(summary: string): string {
  let input: unknown;
  try { input = JSON.parse(summary); } catch { return seen(summary); }
  if (!input || typeof input !== "object" || Array.isArray(input)) return seen(summary);
  const { command, ...rest } = input as Record<string, unknown>;
  const said = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
  const lines = Object.entries(rest).map(([name, v]) => `${name}: ${said(v)}`);
  return seen((command === undefined ? lines : [said(command), ...lines]).join("\n")) || summary;
}

/** Null: it cannot be answered from the window, so it stays in the plan. */
export function cardOf(n: Notice, asked: Asked): ApprovalCard | QuestionCard | null {
  if (n.part !== "waiting" || (n.kind !== "approval" && n.kind !== "question") || n.via === "terminal" || !n.request) return null;
  const base = { id: n.id, at: n.at, n };
  const request = n.via === "chat" ? asked(n) : null;
  if (n.via === "chat" && !request) return null;
  const questions = request ? parseQuestions(request.summary) : [];
  if (n.kind === "question" || (request && isQuestionTool(request.tool))) {
    const [q] = questions;
    // Several questions, or several answers to one, are answered in the conversation.
    if (questions.length !== 1 || q.multi || !q.options.length) return null;
    return { ...base, kind: "question", text: q.question, consent: isConsent(q), options: q.options.map((text, i) => ({ text, ...recommended(text), detail: q.details[i] })) };
  }
  if (!answersOf(n).deny) return null;
  return { ...base, kind: "approval", text: n.text, command: request ? requestText(request.summary) : n.command, whole: request ? true : !n.cut };
}

/** 0: consents, 1: a limit, 2: the rest. */
const rank = (c: Card) => (c.kind === "limit" ? 1 : c.kind === "approval" || c.consent ? 0 : 2);

/** What was shown stays as long as it waits: a new question takes only a free place. */
export function shownCards(cards: readonly Card[], before: readonly string[], most = MOST): Card[] {
  const sorted = [...cards].sort((a, b) => rank(a) - rank(b) || a.at - b.at);
  const kept = sorted.filter((c) => before.includes(c.id)).slice(0, most);
  const more = sorted.filter((c) => !kept.includes(c)).slice(0, most - kept.length);
  return sorted.filter((c) => kept.includes(c) || more.includes(c));
}

/** "Pick recommended": the ordinary questions with exactly one recommendation. */
export function picksOf(cards: readonly Card[]): Record<string, string> {
  return Object.fromEntries(cards.flatMap((c) => {
    if (c.kind !== "question" || c.consent) return [];
    const rec = c.options.flatMap((o, i) => (o.rec ? [String(i)] : []));
    return rec.length === 1 ? [[c.id, rec[0]]] : [];
  }));
}

/** An account whose sessions will stop before the silence ends, and what happens then. */
export interface LimitEnd {
  from: string;
  out: RunsOut;
  slugs: string[];
  /** `ask`: there is an account to go on with; `auto`: Desk goes over by itself; `agreed`: for this night; `none`: they stop. */
  then: { is: "ask" | "auto" | "agreed"; to: Room } | { is: "none" };
}

export function limitEnds(i: {
  work: readonly WorkRow[]; accounts: readonly Account[]; limits: readonly Room[]; samples: readonly UsageSample[];
  /** Agreed to for this night: from one account to another. */
  moves: readonly { from: string; to: string }[]; auto: boolean; now: number; until: number;
}): LimitEnd[] {
  const out = (id: string) => {
    const end = runsOut(i.samples, id, i.now);
    return end && end.at < i.until ? { ...end, at: about(end.at) } : null;
  };
  const spent = new Set(i.accounts.filter((a) => out(a.id)).map((a) => a.id));
  return [...new Set(i.work.flatMap((r) => r.account ?? []))].flatMap((from): LimitEnd[] => {
    const end = out(from);
    if (!end) return [];
    const slugs = i.work.filter((r) => r.account === from).map((r) => r.slug);
    const agreed = i.moves.find((m) => m.from === from);
    const known = agreed && i.limits.find((l) => l.id === agreed.to);
    // Only a session of Claude can go on at another account.
    const to = i.accounts.find((a) => a.id === from)?.agent === "claude" ? known ?? roomiest(i.accounts, i.limits, from, spent) : null;
    return [{ from, out: end, slugs, then: !to ? { is: "none" } : { is: known ? "agreed" : i.auto ? "auto" : "ask", to } }];
  }).sort((a, b) => a.out.at - b.out.at);
}

export const limitCards = (ends: readonly LimitEnd[]): LimitCard[] => ends.flatMap((e): LimitCard[] =>
  (e.then.is === "ask" ? [{ kind: "limit", id: `limit:${e.from}`, at: e.out.at / 1000, from: e.from, to: e.then.to, out: e.out, slugs: e.slugs }] : []));

export interface NightStart { id: string; name: string; bot?: Bot; at: number }
/** Bots and workflows that start by themselves until then, the first one first. */
export function nightStarts(bots: readonly Bot[], runs: readonly BotRun[], flows: readonly FlowView[], now: number, until: number): NightStart[] {
  const before = (at: number | null | undefined): at is number => !!at && at > now && at < until;
  const ofBots = bots.flatMap((bot): NightStart[] => {
    if (bot.paused || runs.some((r) => r.botId === bot.id && r.status === "running")) return [];
    const next = (bot.triggers ?? []).flatMap((t) => (t.kind === "schedule" ? nextCronDate(t.cron, now)?.getTime() ?? [] : []));
    const at = next.length ? Math.min(...next) : null;
    return before(at) ? [{ id: `bot:${bot.id}`, name: bot.name, bot, at }] : [];
  });
  const ofFlows = flows.flatMap(({ project, id, def, plan }): NightStart[] =>
    (def && plan && !plan.stale && before(plan.nextMs) ? [{ id: `flow:${project}\n${id}`, name: def.name, at: plan.nextMs }] : []));
  return [...ofBots, ...ofFlows].sort((a, b) => a.at - b.at);
}

/** The next time the clock shows this hour, as `evening.rs` counts it. */
export function nextHour(hour: number, now: number): number {
  const at = new Date(now);
  at.setHours(hour, 0, 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.getTime();
}
