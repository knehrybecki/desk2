import type { PickedAttachment } from "./chatStore";

/**
 * Messages written but not sent, per conversation. The composer is built anew when the owner switches
 * conversations, so what they were writing has to live outside it. The text also survives a restart.
 */
export interface ComposerDraft { text: string; attachments: PickedAttachment[] }

const KEY = "desk2.drafts";
const LIMIT = 40;
const attached = new Map<string, PickedAttachment[]>();

function texts(): Record<string, string> {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return all && typeof all === "object" ? (all as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export const readDraft = (id: string): ComposerDraft => {
  const text = texts()[id];
  return { text: typeof text === "string" ? text : "", attachments: attached.get(id) ?? [] };
};

export function keepDraft(id: string, draft: ComposerDraft) {
  if (draft.attachments.length) attached.set(id, draft.attachments);
  else attached.delete(id);
  const { [id]: old, ...rest } = texts();
  if ((old ?? "") === draft.text) return;
  const entries = Object.entries(rest).slice(-(LIMIT - 1));
  if (draft.text) entries.push([id, draft.text]);
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch { /* full storage: the text still lives in the open composer */ }
}
