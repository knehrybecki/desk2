import type { PickedAttachment } from "./chatStore";

/**
 * Messages written but not sent, per conversation. The composer is built anew when the owner switches
 * conversations, so what they were writing has to live outside it. The text also survives a restart.
 */
export interface ComposerDraft {
  text: string;
  attachments: PickedAttachment[];
  /** It goes to a swarm. Kept until Desk closes, like the attachments. */
  swarm?: boolean;
}

const KEY = "desk2.drafts";
const LIMIT = 40;
const attached = new Map<string, PickedAttachment[]>();
const swarms = new Set<string>();
/** Texts that are not in the storage yet. A write there parses and saves all drafts, so it does not follow every key. */
const waiting = new Map<string, string>();
const WRITE_MS = 400;
let timer: ReturnType<typeof setTimeout> | undefined;

function texts(): Record<string, string> {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return all && typeof all === "object" ? (all as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export const readDraft = (id: string): ComposerDraft => {
  const text = waiting.get(id) ?? texts()[id];
  return { text: typeof text === "string" ? text : "", attachments: attached.get(id) ?? [], swarm: swarms.has(id) };
};

export function keepDraft(id: string, draft: ComposerDraft) {
  if (draft.attachments.length) attached.set(id, draft.attachments);
  else attached.delete(id);
  if (draft.swarm) swarms.add(id);
  else swarms.delete(id);
  waiting.set(id, draft.text);
  // Sent or deleted: it must not come back after a restart.
  if (!draft.text) flushDrafts();
  // Not put off by the next key, so that long typing without a pause is saved too.
  else timer ??= setTimeout(flushDrafts, WRITE_MS);
}

/** Saves what waits, at once. */
export function flushDrafts() {
  clearTimeout(timer);
  timer = undefined;
  if (!waiting.size) return;
  const all = texts();
  let changed = false;
  for (const [id, text] of waiting) {
    if ((all[id] ?? "") === text) continue;
    changed = true;
    delete all[id];
    if (text) all[id] = text;
  }
  waiting.clear();
  if (!changed) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-LIMIT))));
  } catch { /* full storage: the text still lives in the open composer */ }
}

// The field, the window or the whole application may be gone before the timer.
if (typeof window !== "undefined") {
  document.addEventListener("focusout", flushDrafts, true);
  document.addEventListener("visibilitychange", flushDrafts);
  for (const end of ["blur", "pagehide", "beforeunload"]) window.addEventListener(end, flushDrafts);
}

type EditDraft = (edit: (old: string) => string) => void;
const composers = new Map<string, { put: EditDraft; submit?: () => void }>();
let touched = "";

/** The composer on the screen takes text itself: it holds the draft, and would write over one changed behind it. */
export function registerComposer(id: string, put: EditDraft, submit?: () => void): () => void {
  const composer = { put, submit };
  composers.set(id, composer);
  return () => { if (composers.get(id) === composer) composers.delete(id); };
}

/** The person writes here, or started a live conversation from here. */
export const touchComposer = (id: string) => { touched = id; };

/** The composer that "write here" means: the last one used, else `usual`, else the last one drawn. */
export const currentComposer = (usual?: string | null): string | null =>
  composers.has(touched) ? touched : usual ?? [...composers.keys()].at(-1) ?? null;

/** Sends what the composer holds, like its button. False: it is not on the screen, or it is empty. */
export function submitComposer(id: string): boolean {
  const submit = composers.get(id)?.submit;
  const { text, attachments } = readDraft(id);
  if (!submit || (!text.trim() && !attachments.length)) return false;
  submit();
  return true;
}

/** Adds text at the end of a message being written, whether its composer is open or not. False: it did not get there. */
export function addToDraft(id: string, text: string, gap = "\n\n"): boolean {
  const join = (old: string) => [old.trimEnd(), text].filter(Boolean).join(gap);
  const put = composers.get(id)?.put;
  if (put) {
    put(join);
    return true;
  }
  const draft = readDraft(id);
  const next = join(draft.text);
  keepDraft(id, { ...draft, text: next });
  flushDrafts();
  return readDraft(id).text === next;
}
