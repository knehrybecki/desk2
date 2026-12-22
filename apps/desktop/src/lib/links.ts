import { useSyncExternalStore } from "react";
import { api } from "@/lib/api";
import { isMac } from "@/lib/platform";
import { DESK_SESSION } from "@/lib/nativeBrowser";
import { visibleChats } from "@/lib/visibleChats";

export type LinkIntent = "menu" | "system" | "beside";
export interface LinkMenuState { url: string; x: number; y: number }
interface LinkState {
  menu: LinkMenuState | null;
  /** Browser sessions whose pane is open: the shared one beside sessions, and each bot's own. */
  open: ReadonlySet<string>;
  /** The browser session of the screen that can show the pane now. */
  host: string | null;
  /** Grows with every address sent to a pane. */
  request: number;
}
type LinkClick = Pick<MouseEvent, "metaKey" | "ctrlKey" | "shiftKey" | "clientX" | "clientY" | "detail" | "preventDefault"> & { target?: EventTarget | null };

let state: LinkState = { menu: null, open: new Set(), host: null, request: 0 };
const pending = new Map<string, string>();
let hosts: { session: string }[] = [];
let systemBrowser: string | undefined;
let onError: (message: string) => void = (message) => console.error("link", message);
const listeners = new Set<() => void>();

function set(patch: Partial<LinkState>) {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
}

export const linkState = () => state;
export const useLinks = () =>
  useSyncExternalStore((fn) => {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  }, linkState);

/** The normalized address, or null when it is not a web page. */
export function webUrl(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** Click = menu, ⌘ click = system browser, ⇧⌘ click = beside the session (Ctrl outside macOS). */
export function linkIntent(event: Pick<MouseEvent, "metaKey" | "ctrlKey" | "shiftKey">, mac = isMac()): LinkIntent {
  if (!(mac ? event.metaKey : event.ctrlKey)) return "menu";
  return event.shiftKey ? "beside" : "system";
}

export const setSystemBrowser = (browser: string | undefined) => void (systemBrowser = browser);
export const setLinkErrorHandler = (handler: (message: string) => void) => void (onError = handler);

export function openInSystemBrowser(url: string) {
  void api.openExternal(url, systemBrowser).catch((e) => onError(String(e)));
}

/**
 * Opens the pane of the screen that is on (a bot's chat: that bot's browser), without an address on its last page.
 * False when no screen can show it: the caller then uses the Przeglądarka screen.
 */
export function openBeside(url?: string): boolean {
  if (!state.host) return false;
  closedAt.delete(state.host);
  if (url) pending.set(state.host, url);
  set({ open: new Set(state.open).add(state.host), request: state.request + 1 });
  return true;
}
/** Closed by the person: an agent does not open it again for a while. */
export function closeBeside(session: string = DESK_SESSION) {
  pending.delete(session);
  closedAt.set(session, Date.now());
  const open = new Set(state.open);
  if (open.delete(session)) set({ open });
}

const KEEP_CLOSED = 10 * 60_000;
const closedAt = new Map<string, number>();

/**
 * An agent opened a page. A bot has its own browser, so its pane waits open for the person; the browser of the sessions
 * opens only beside the conversation the page belongs to. Returns true when the person sees that conversation.
 */
export function agentOpened({ chat, session }: { chat: string; session: string }): boolean {
  const visible = visibleChats().has(chat);
  if (!visible && session === DESK_SESSION) return false;
  if (Date.now() - (closedAt.get(session) ?? -KEEP_CLOSED) < KEEP_CLOSED) return false;
  if (!state.open.has(session)) set({ open: new Set(state.open).add(session) });
  return visible;
}

/** The address waiting for the pane. Read once: an effect that runs twice must not open two tabs. */
export function takePendingUrl(session: string = DESK_SESSION): string | null {
  const url = pending.get(session) ?? null;
  pending.delete(session);
  return url;
}

/** Called by a screen that shows the pane; `session` is the browser session of that pane. */
export function registerBesideHost(session: string = DESK_SESSION): () => void {
  const host = { session };
  hosts = [...hosts, host];
  set({ host: session });
  return () => {
    hosts = hosts.filter((h) => h !== host);
    set({ host: hosts[hosts.length - 1]?.session ?? null });
  };
}

export const closeLinkMenu = () => {
  if (state.menu) set({ menu: null });
};

/** Every web link of a chat or a terminal goes through here. Returns false for anything but a web page. */
export function openLink(event: LinkClick, raw: string): boolean {
  const url = webUrl(raw);
  if (!url) return false;
  event.preventDefault();
  const intent = linkIntent(event);
  if (intent === "system") {
    closeLinkMenu();
    openInSystemBrowser(url);
  } else if (intent === "beside" && openBeside(url)) {
    closeLinkMenu();
  } else {
    // Enter on a focused link has no pointer position.
    const box = event.detail === 0 && event.target instanceof Element ? event.target.getBoundingClientRect() : null;
    set({ menu: { url, x: box ? box.left : event.clientX, y: box ? box.bottom : event.clientY } });
  }
  return true;
}
