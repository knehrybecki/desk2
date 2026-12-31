import type { ComposerDraft } from "@/lib/composerDrafts";

export interface Cards { ids: string[]; /** "": none. */ active: string }
const NONE: Cards = { ids: [], active: "" };
const LAST = (computer: string) => `desk2.peer-talk.${computer}`;
const storage = () => { try { return localStorage; } catch { return null; } };

/**
 * The cards of Rozmowy of each other computer. They outlive the screen and the connection; over a restart only the one
 * last looked at comes back, as with the own ones (`lib/talkTabs.ts`).
 */
const all = new Map<string, Cards>();
const listeners = new Set<() => void>();

export const subscribeCards = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export function cardsOf(computer: string): Cards {
  let cards = all.get(computer);
  if (!cards) {
    const last = storage()?.getItem(LAST(computer));
    all.set(computer, (cards = last ? { ids: [last], active: last } : NONE));
  }
  return cards;
}

function set(computer: string, cards: Cards) {
  all.set(computer, cards);
  try {
    if (cards.active) storage()?.setItem(LAST(computer), cards.active);
    else storage()?.removeItem(LAST(computer));
  } catch { /* only for the next time */ }
  listeners.forEach((l) => l());
}

/** `first`: a new conversation goes in front. */
export function showCard(computer: string, slug: string, first = false) {
  const { ids } = cardsOf(computer);
  set(computer, { ids: ids.includes(slug) ? ids : first ? [slug, ...ids] : [...ids, slug], active: slug });
}

export function closeCard(computer: string, slug: string) {
  const { ids, active } = cardsOf(computer);
  const at = ids.indexOf(slug);
  if (at < 0) return;
  const rest = ids.filter((x) => x !== slug);
  set(computer, { ids: rest, active: active === slug ? rest[Math.min(at, rest.length - 1)] ?? "" : active });
}

export function forgetCards() {
  all.clear();
}

/**
 * What the person was writing when they chose another computer under the message field: it goes on in a new conversation
 * there. It waits here until the Rozmowy of either computer are on the screen, so that nothing is lost when the other
 * one does not answer.
 */
let moving: Pick<ComposerDraft, "text" | "attachments"> | null = null;
export const moveDraft = (draft: typeof moving) => { moving = draft; };
export function takeDraft() {
  const draft = moving;
  moving = null;
  return draft;
}
