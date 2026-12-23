import type { SessionState } from "@desk2/protocol";
import type { ProgramStatus } from "./programStatus";

export type AttentionKind = "permission" | "question" | "failed" | "waiting";

const MAX_INLINE_CHARS = 400;
const MAX_INLINE_LINES = 6;

/** True when the detail is longer than the card shows without scrolling: Allow is then not offered inline. */
export function detailTooLong(detail: string): boolean {
  return detail.length > MAX_INLINE_CHARS || detail.split("\n").length > MAX_INLINE_LINES;
}

export interface Question {
  question: string;
  header: string;
  options: string[];
  /** What the agent says about each option, in the same order; empty where it says nothing. */
  details: string[];
  multi: boolean;
}

/** The questions of an AskUserQuestion request (its raw tool input); empty when the text is not that shape. */
export function parseQuestions(raw: string): Question[] {
  try {
    const list = (JSON.parse(raw) as { questions?: unknown }).questions;
    if (!Array.isArray(list)) return [];
    return list.flatMap((q): Question[] => {
      if (!q || typeof q !== "object" || typeof (q as { question?: unknown }).question !== "string") return [];
      const o = q as { question: string; header?: unknown; options?: unknown; multiSelect?: unknown };
      const options = Array.isArray(o.options)
        ? o.options.flatMap((x: unknown) => {
            const { label, description } = (typeof x === "string" ? { label: x } : x ?? {}) as { label?: unknown; description?: unknown };
            return typeof label === "string" ? [{ label, detail: typeof description === "string" ? description : "" }] : [];
          })
        : [];
      return [{ question: o.question, header: typeof o.header === "string" ? o.header : "", options: options.map((x) => x.label), details: options.map((x) => x.detail), multi: o.multiSelect === true }];
    });
  } catch {
    return [];
  }
}

/** Answers by question text from chosen options and typed text; null while there is none. Claude takes a part of them too. */
export function buildAnswers(questions: Question[], picks: Record<string, string[]>, typed: Record<string, string>): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const q of questions) {
    const text = (typed[q.question] ?? "").trim();
    const parts = [...(picks[q.question] ?? []), ...(text ? [text] : [])];
    if (parts.length) out[q.question] = parts.join(", ");
  }
  return Object.keys(out).length ? out : null;
}

export interface AttentionCard {
  id: string;
  kind: AttentionKind;
  /** Session tile to bring up; null when the thread has no tile. */
  slug: string | null;
  threadId?: string;
  /** The permission request this card answers. */
  requestId?: string;
  title: string;
  detail: string;
  /** What a question card asks; an empty list means one free-text answer. */
  questions?: Question[];
  /** When Desk first saw the card; set by the tracker. */
  since: number;
}

export interface AttentionThread {
  id: string;
  tile: string | null;
  title: string;
  pending: { id: string; tool: string; text: string; raw?: string } | null;
  failed: { id: string; command: string; output: string } | null;
}

export interface AttentionInput {
  threads: AttentionThread[];
  states: SessionState[];
  programs: Record<string, ProgramStatus>;
  titleOf: (slug: string) => string;
}

const QUESTION_TOOLS = /^(AskUserQuestion|ask_user|request_user_input)$/i;
export const isQuestionTool = (tool: string): boolean => QUESTION_TOOLS.test(tool);

/** Everything that waits for the owner right now: chat approvals, questions, failed commands, terminal agents that wait. */
export function attentionCards(i: AttentionInput): AttentionCard[] {
  const out: AttentionCard[] = [];
  const covered = new Set<string>();
  for (const t of i.threads) {
    if (t.pending) {
      if (t.tile) covered.add(t.tile);
      const question = QUESTION_TOOLS.test(t.pending.tool);
      out.push({
        id: `perm:${t.id}:${t.pending.id}`,
        kind: question ? "question" : "permission",
        ...(question ? { questions: parseQuestions(t.pending.raw ?? "") } : {}),
        slug: t.tile,
        threadId: t.id,
        requestId: t.pending.id,
        title: t.title,
        detail: t.pending.text,
        since: 0,
      });
    }
    if (t.failed) {
      out.push({ id: `fail:${t.id}:${t.failed.id}`, kind: "failed", slug: t.tile, threadId: t.id, title: t.title, detail: t.failed.command, since: 0 });
    }
  }
  const slugs = new Set<string>();
  for (const s of i.states) if (s.state === "waiting") slugs.add(s.slug);
  for (const [slug, p] of Object.entries(i.programs)) if (p.status === "waiting") slugs.add(slug);
  for (const slug of slugs) {
    if (covered.has(slug)) continue;
    const question = i.programs[slug]?.report.kind === "question";
    out.push({
      id: `wait:${slug}`,
      kind: question ? "question" : "waiting",
      slug,
      title: i.titleOf(slug),
      detail: i.programs[slug]?.report.msg ?? "",
      since: 0,
    });
  }
  return out;
}

/** Remembers when each card first appeared, so the oldest can be found; dismissed cards do not come back. */
export class AttentionTracker {
  private seen = new Map<string, number>();
  private dismissed: Set<string>;
  /** Waiting sessions the person has gone to; one that stops waiting and waits again asks anew. */
  private opened = new Set<string>();
  private cards: AttentionCard[] = [];

  constructor(dismissed: Iterable<string> = []) {
    this.dismissed = new Set(dismissed);
  }

  update(cards: AttentionCard[], now: number): AttentionCard[] {
    const next = new Map<string, number>();
    const ids = new Set(cards.map((c) => c.id));
    for (const id of this.opened) if (!ids.has(id)) this.opened.delete(id);
    const live = cards.filter((c) => !this.dismissed.has(c.id) && !this.opened.has(c.id));
    for (const c of live) next.set(c.id, this.seen.get(c.id) ?? now);
    this.seen = next;
    this.cards = live.map((c) => ({ ...c, since: next.get(c.id)! })).sort((a, b) => a.since - b.since);
    return this.cards;
  }

  dismiss(id: string): void {
    this.dismissed.add(id);
    this.cards = this.cards.filter((c) => c.id !== id);
  }

  /** The person went to the session. Cards of a chat stay: they carry the answer, and the chat on screen hides them. */
  open(card: Pick<AttentionCard, "id" | "threadId">): void {
    if (card.threadId) return;
    this.opened.add(card.id);
    this.cards = this.cards.filter((c) => c.id !== card.id);
  }

  /** The card that has waited longest and can be brought up. */
  longest(): AttentionCard | null {
    return this.cards.find((c) => c.slug) ?? null;
  }
}
