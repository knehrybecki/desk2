import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** The native pages of src-tauri/src/native_browser.rs. One is visible at a time, drawn above the DOM. */
export interface NativeTab {
  id: string;
  sessionId: string;
  url: string;
  title: string;
  loading: boolean;
  /** Nothing opened: no such address or no connection. */
  failed?: boolean;
  /** An agent works in this tab now. */
  agent?: boolean;
  zoom: number;
}
export interface NativeBrowserSnapshot {
  activeSession: string;
  activeTabId: string | null;
  visible: boolean;
  tabs: NativeTab[];
  sessionCounts: Record<string, number>;
}
export interface Bounds { x: number; y: number; width: number; height: number }
/** An agent opened a page (browser_tool.rs): `chat` is its conversation, `session` the browser it works in. */
export interface AgentPage { chat: string; session: string; tab: string }
/** A file a page saves in Downloads; `ok` is null while it runs. */
export interface PageDownload { sessionId: string; tabId: string; path: string; ok: boolean | null }

/** The browser session of Przeglądarka itself: shared logins and tabs. */
export const DESK_SESSION = "desk";
/** A bot's own browser: its tabs and logins show only beside that bot's chat. */
export const botSession = (botId: string) => `bot:${botId}`;
export const isBotSession = (session: string) => session.startsWith("bot:");

const call = (command: string, args?: Record<string, unknown>) => invoke<NativeBrowserSnapshot>(`native_browser_${command}`, args);

export const nativeBrowser = {
  select: (bounds: Bounds | null, defaultUrl: string, sessionId = DESK_SESSION) => call("select_session", { sessionId, bounds, defaultUrl }),
  open: (url: string, bounds: Bounds | null, sessionId = DESK_SESSION) => call("open_tab", { sessionId, url, bounds, activate: true }),
  activate: (tabId: string, bounds: Bounds | null) => call("activate_tab", { tabId, bounds }),
  /** Show an agent's tab, unless the person reads a page of their own there now. */
  follow: (tabId: string) => call("follow_tab", { tabId }),
  close: (tabId: string) => call("close_tab", { tabId }),
  navigate: (tabId: string, url: string) => call("navigate", { tabId, url }),
  action: (tabId: string, action: "back" | "forward" | "reload" | "stop") => call("action", { tabId, action }),
  setBounds: (bounds: Bounds) => invoke<void>("native_browser_set_bounds", { bounds }),
  setVisible: (visible: boolean) => invoke<void>("native_browser_set_visible", { visible }),
  onState: (fn: (snapshot: NativeBrowserSnapshot) => void) => listen<NativeBrowserSnapshot>("native-browser-state", (e) => e.payload && fn(e.payload)),
  onAgentPage: (fn: (page: AgentPage) => void) => listen<AgentPage>("browser-beside", (e) => e.payload && fn(e.payload)),
  onDownload: (fn: (download: PageDownload) => void) => listen<PageDownload>("native-browser-download", (e) => e.payload && fn(e.payload)),
};

type Box = Pick<DOMRect, "left" | "top" | "right" | "bottom">;
const meets = (a: Box, b: Box) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/**
 * The part of the pane the page may fill. It covers everything in the DOM, so it makes room for cards and toasts
 * (`notices`, cut off at the top or the bottom) and disappears under a menu or a dialog (`layers`).
 */
export function pageArea(stage: Box, layers: Box[], notices: Box[]): Bounds | null {
  if (layers.some((layer) => meets(stage, layer))) return null;
  let { top, bottom } = stage;
  for (const notice of notices) {
    if (!meets({ ...stage, top, bottom }, notice)) continue;
    if (notice.top - top > bottom - notice.bottom) bottom = notice.top - 8;
    else top = notice.bottom + 8;
  }
  const area = { x: Math.round(stage.left), y: Math.round(top), width: Math.round(stage.right - stage.left), height: Math.round(bottom - top) };
  return area.width < 80 || area.height < 80 ? null : area;
}
