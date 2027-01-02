import type { UserSketchStroke } from "@desk2/protocol";

export interface CardDraftState {
  choices: Record<string, string>;
  choiceHistory: [string, string | undefined][];
  sentLines: string[] | null;
  sending: boolean;
  sketch: UserSketchStroke[];
  comment: string;
  sketchSent: boolean;
  showText: boolean;
  compareMode: "suwak" | "obok";
  compareSlider: number;
  activeNode: string | null;
  drawnOnce: boolean;
  planComments: Record<string, string>;
  planSelectedKey: string | null;
  planShowDiff: boolean;
  planSent: boolean;
}

const DEFAULT_DRAFT: CardDraftState = {
  choices: {},
  choiceHistory: [],
  sentLines: null,
  sending: false,
  sketch: [],
  comment: "",
  sketchSent: false,
  showText: false,
  compareMode: "suwak",
  compareSlider: 50,
  activeNode: null,
  drawnOnce: false,
  planComments: {},
  planSelectedKey: null,
  planShowDiff: true,
  planSent: false,
};

const STORAGE_PREFIX = "desk2.chat-card.v1:";
const MAX_STORED_KEYS = 200;

const drafts = new Map<string, CardDraftState>();
const listeners = new Map<string, Set<() => void>>();

function safeSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}

function loadDraft(key: string): CardDraftState {
  const existing = drafts.get(key);
  if (existing) return existing;
  const store = safeSessionStorage();
  if (store) {
    try {
      const raw = store.getItem(STORAGE_PREFIX + key);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<CardDraftState>;
        const hydrated: CardDraftState = {
          ...DEFAULT_DRAFT,
          ...parsed,
          // Never resurrect an in-flight sending lock across reloads.
          sending: false,
          choices: parsed.choices && typeof parsed.choices === "object" ? parsed.choices : {},
          choiceHistory: Array.isArray(parsed.choiceHistory) ? parsed.choiceHistory : [],
          sentLines: Array.isArray(parsed.sentLines) ? parsed.sentLines : null,
          sketch: Array.isArray(parsed.sketch) ? parsed.sketch : [],
          comment: typeof parsed.comment === "string" ? parsed.comment : "",
          compareMode: parsed.compareMode === "obok" ? "obok" : "suwak",
          compareSlider: typeof parsed.compareSlider === "number" ? Math.max(0, Math.min(100, parsed.compareSlider)) : 50,
          activeNode: typeof parsed.activeNode === "string" ? parsed.activeNode : null,
          planComments: parsed.planComments && typeof parsed.planComments === "object" ? parsed.planComments : {},
          planSelectedKey: typeof parsed.planSelectedKey === "string" ? parsed.planSelectedKey : null,
          planShowDiff: typeof parsed.planShowDiff === "boolean" ? parsed.planShowDiff : true,
          planSent: Boolean(parsed.planSent),
        };
        drafts.set(key, hydrated);
        return hydrated;
      }
    } catch {
      /* ignore corrupt storage */
    }
  }
  return DEFAULT_DRAFT;
}

function persistDraft(key: string, next: CardDraftState): void {
  const store = safeSessionStorage();
  if (!store) return;
  try {
    if (drafts.size > MAX_STORED_KEYS) {
      const oldest = drafts.keys().next().value;
      if (oldest) {
        drafts.delete(oldest);
        store.removeItem(STORAGE_PREFIX + oldest);
      }
    }
    const { sending: _sending, ...serializable } = next;
    store.setItem(STORAGE_PREFIX + key, JSON.stringify(serializable));
  } catch {
    /* ignore quota errors */
  }
}

function emit(key: string): void {
  const subs = listeners.get(key);
  if (!subs) return;
  for (const fn of subs) fn();
}

export function getCardDraft(key: string): CardDraftState {
  return loadDraft(key);
}

export function updateCardDraft(key: string, updater: (prev: CardDraftState) => CardDraftState): CardDraftState {
  const prev = loadDraft(key);
  const next = updater(prev);
  if (next === prev) return prev;
  drafts.set(key, next);
  persistDraft(key, next);
  emit(key);
  return next;
}

export function subscribeCardDraft(key: string, listener: () => void): () => void {
  let subs = listeners.get(key);
  if (!subs) {
    subs = new Set();
    listeners.set(key, subs);
  }
  subs.add(listener);
  return () => {
    subs?.delete(listener);
    if (subs && subs.size === 0) listeners.delete(key);
  };
}

/** Test helper to clear persisted card drafts between runs. */
export function resetAllCardDrafts(): void {
  drafts.clear();
  listeners.clear();
  const store = safeSessionStorage();
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i += 1) {
      const k = store.key(i);
      if (k && k.startsWith(STORAGE_PREFIX)) keys.push(k);
    }
    for (const k of keys) store.removeItem(k);
  } catch {
    /* ignore */
  }
}

/** Deterministic short hash for a card body so cards inside one reply keep distinct draft keys. */
export function cardContentKey(threadId: string, turnId: string, raw: string): string {
  let h = 2166136261;
  for (let i = 0; i < raw.length; i += 1) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${threadId || "local"}:${turnId || "turn"}:${(h >>> 0).toString(36)}`;
}
