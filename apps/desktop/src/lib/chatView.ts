import { useSyncExternalStore } from "react";
import type { ChatView } from "./answerParts";

/** What the person sees of the agent's work: the same in every chat, and the changes that are open beside each one. */

const VIEW_KEY = "desk2.chat.view";
export const CHAT_VIEWS: ChatView[] = ["normal", "thinking", "full"];

/** A remark on a line of a change, for the next message. `old`: a line that is no longer there. */
export interface Remark { path: string; line: number; old: boolean; text: string }

export interface ChangesPaneState {
  open: boolean;
  /** The answer whose changes are shown; null: the last one that changed something. */
  turnId: string | null;
  /** The file to show first. A new object for every request, so that the same file can be asked for again. */
  show: { path: string } | null;
  notes: Remark[];
}

const NO_CHANGES: ChangesPaneState = { open: false, turnId: null, show: null, notes: [] };
const panes = new Map<string, ChangesPaneState>();
const listeners = new Set<() => void>();
const publish = () => listeners.forEach((fn) => fn());
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

function kept(): ChatView {
  try {
    return CHAT_VIEWS.find((v) => v === localStorage.getItem(VIEW_KEY)) ?? "normal";
  } catch {
    return "normal";
  }
}
let view = kept();

/** The same for a static rendering, as in tests. */
const useShared = <T>(get: () => T) => useSyncExternalStore(subscribe, get, get);

export const useChatView = () => useShared(() => view);
export function setChatView(next: ChatView) {
  view = next;
  try { localStorage.setItem(VIEW_KEY, next); } catch { /* no storage: until the app closes */ }
  publish();
}
export const nextChatView = () => setChatView(CHAT_VIEWS[(CHAT_VIEWS.indexOf(view) + 1) % CHAT_VIEWS.length]);

export const changesPane = (chatId: string) => panes.get(chatId) ?? NO_CHANGES;
export const useChangesPane = (chatId: string) => useShared(() => changesPane(chatId));
function change(chatId: string, patch: Partial<ChangesPaneState>) {
  panes.set(chatId, { ...changesPane(chatId), ...patch });
  publish();
}
export const openChanges = (chatId: string, turnId: string | null = null, path?: string) =>
  change(chatId, { open: true, turnId, show: path ? { path } : null });
export const closeChanges = (chatId: string) => change(chatId, { open: false });
export const toggleChanges = (chatId: string) => (changesPane(chatId).open ? closeChanges(chatId) : openChanges(chatId));

const sameLine = (a: Omit<Remark, "text">) => (b: Remark) => a.path === b.path && a.line === b.line && a.old === b.old;
export const addRemark = (chatId: string, remark: Remark) =>
  change(chatId, { notes: [...changesPane(chatId).notes.filter((note) => !sameLine(remark)(note)), remark] });
export const dropRemark = (chatId: string, remark: Remark) => change(chatId, { notes: changesPane(chatId).notes.filter((note) => note !== remark) });
export const clearRemarks = (chatId: string) => change(chatId, { notes: [] });
