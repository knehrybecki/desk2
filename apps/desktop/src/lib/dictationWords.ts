export const MAX_TINYASR_HINTS = 64;

export type WordSource = "manual" | "learned";

export interface WordEntry {
  id: string;
  heard: string;
  word: string;
  source: WordSource;
  caseFamily: boolean;
  hits: number;
  lastUsedAt: number;
  createdAt: number;
}

export interface WordCandidate {
  id: string;
  heard: string;
  word: string;
  count: number;
  lastSeenAt: number;
}

export interface BlockedWord {
  heard: string;
  word: string;
  blockedAt: number;
}

export interface UserWordsStore {
  version: number;
  learnFromEdits: boolean;
  entries: WordEntry[];
  candidates: WordCandidate[];
  blocked: BlockedWord[];
}

export interface LearnOutcome {
  learned: WordEntry[];
  pending: WordCandidate[];
  rejectedReasons: string[];
}

export function emptyUserWordsStore(): UserWordsStore {
  return {
    version: 1,
    learnFromEdits: true,
    entries: [],
    candidates: [],
    blocked: [],
  };
}

/** Matches Rust `prioritized_entries`: manual first, then most recently used, then most hits. */
export function prioritizeWords(entries: WordEntry[]): WordEntry[] {
  return entries.slice().sort((a, b) => {
    if (a.source !== b.source) return a.source === "manual" ? -1 : 1;
    if (b.lastUsedAt !== a.lastUsedAt) return b.lastUsedAt - a.lastUsedAt;
    if (b.hits !== a.hits) return b.hits - a.hits;
    return b.createdAt - a.createdAt;
  });
}

export interface BudgetSummary {
  sorted: WordEntry[];
  rankById: Map<string, number>;
  total: number;
  manualCount: number;
  learnedCount: number;
  manualInBudget: number;
  learnedInBudget: number;
  deskSlots: number;
  overflow: number;
}

export function computeBudgetSummary(entries: WordEntry[], maxHints = MAX_TINYASR_HINTS): BudgetSummary {
  const sorted = prioritizeWords(entries);
  const rankById = new Map<string, number>();
  sorted.forEach((entry, idx) => rankById.set(entry.id, idx + 1));

  const active = sorted.slice(0, maxHints);
  const manualInBudget = active.filter((e) => e.source === "manual").length;
  const learnedInBudget = active.filter((e) => e.source === "learned").length;
  const deskSlots = Math.max(0, maxHints - active.length);
  const overflow = Math.max(0, sorted.length - maxHints);

  return {
    sorted,
    rankById,
    total: sorted.length,
    manualCount: sorted.filter((e) => e.source === "manual").length,
    learnedCount: sorted.filter((e) => e.source === "learned").length,
    manualInBudget,
    learnedInBudget,
    deskSlots,
    overflow,
  };
}

// ---------- Stage 2: tracking dictated text in Desk fields ----------

const SPAN_TTL_MS = 3 * 60 * 1000;

interface DictatedSpan {
  /** Snapshot of the entire field value right after dictation was inserted. */
  fieldTextAfterInsert: string;
  /** The dictated fragment itself. */
  dictatedText: string;
  insertedAt: number;
  observed: boolean;
}

const activeSpans = new WeakMap<HTMLElement, DictatedSpan>();

/** Records that Desk just inserted `dictatedText` into `el`, so a subsequent user edit can be observed. */
export function rememberDictatedField(
  el: HTMLElement | null,
  dictatedText: string,
  fieldValueOverride?: string,
): void {
  if (!el || !dictatedText.trim()) return;
  if (el instanceof HTMLInputElement && el.type === "password") return;
  const value =
    fieldValueOverride ??
    (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement
      ? el.value
      : el.textContent ?? "");
  activeSpans.set(el, {
    fieldTextAfterInsert: value,
    dictatedText: dictatedText.trim(),
    insertedAt: Date.now(),
    observed: false,
  });
}

/**
 * Returns `{ dictated, edited }` if `el` had a recent dictation that the user modified,
 * and marks it observed so the same edit is not sent twice.
 */
export function consumeDictatedEdit(
  el: HTMLElement | null,
  now = Date.now(),
): { dictated: string; edited: string } | null {
  if (!el) return null;
  if (el instanceof HTMLInputElement && el.type === "password") {
    activeSpans.delete(el);
    return null;
  }
  const span = activeSpans.get(el);
  if (!span || span.observed) return null;
  if (now - span.insertedAt > SPAN_TTL_MS) {
    activeSpans.delete(el);
    return null;
  }
  const currentValue =
    el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement
      ? el.value
      : el.textContent ?? "";
  span.observed = true;
  activeSpans.delete(el);
  if (!currentValue.trim() || currentValue === span.fieldTextAfterInsert) return null;
  return {
    dictated: span.fieldTextAfterInsert,
    edited: currentValue,
  };
}
