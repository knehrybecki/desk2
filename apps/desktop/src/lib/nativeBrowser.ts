import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** The native pages of src-tauri/src/native_browser.rs. Nothing here shows one: `usePageStage` says where it stands. */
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
  state: () => call("state"),
  select: (defaultUrl: string | null, sessionId = DESK_SESSION) => call("select_session", { sessionId, defaultUrl }),
  open: (url: string, sessionId = DESK_SESSION) => call("open_tab", { sessionId, url, activate: true }),
  activate: (tabId: string) => call("activate_tab", { tabId }),
  /** Show an agent's tab, unless the person reads a page of their own there now. */
  follow: (tabId: string) => call("follow_tab", { tabId }),
  close: (tabId: string) => call("close_tab", { tabId }),
  navigate: (tabId: string, url: string) => call("navigate", { tabId, url }),
  action: (tabId: string, action: "back" | "forward" | "reload" | "stop") => call("action", { tabId, action }),
  onState: (fn: (snapshot: NativeBrowserSnapshot) => void) => listen<NativeBrowserSnapshot>("native-browser-state", (e) => e.payload && fn(e.payload)),
  onAgentPage: (fn: (page: AgentPage) => void) => listen<AgentPage>("browser-beside", (e) => e.payload && fn(e.payload)),
  onDownload: (fn: (download: PageDownload) => void) => listen<PageDownload>("native-browser-download", (e) => e.payload && fn(e.payload)),
  /** ⌘W while a page has the keyboard: Desk's page does not get that key (src-tauri/src/mac_keys.rs). */
  onCloseKey: (fn: () => void) => listen("native-page-close", () => fn()),
};
