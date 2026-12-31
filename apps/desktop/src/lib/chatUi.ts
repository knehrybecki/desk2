import type { Layout } from "@desk2/protocol";
import type { CSSProperties } from "react";
import { supportsTileChat } from "./tileChat";

export type TileView = "chat" | "term";
type ChatLayout = Partial<Pick<Layout, "chatUi" | "chatCards" | "pictures" |"launchModes" | "chatMatchTerminal" | "chatContrast">>;

/** Agents that run a structured background chat process inside a tile (Claude, Codex, Gemini/Antigravity, OpenCode, ACP). */
export const hasTileChat = (agent: string): boolean => supportsTileChat(agent);

export function chatSettings(layout: ChatLayout = {}) {
  return {
    on: layout.chatUi !== false,
    cards: layout.chatCards !== false,
    pictures: layout.pictures !== false,
    matchTerminal: layout.chatMatchTerminal === true,
    contrast: normalizeChatContrast(layout.chatContrast),
  };
}

export function normalizeChatContrast(value: number | undefined): number {
  return Number.isFinite(value) ? Math.min(100, Math.max(50, Math.round(value!))) : 100;
}

export function launchMode(agent: string, layout: ChatLayout = {}): "chat" | "cli" {
  if (!hasTileChat(agent)) return "cli";
  return layout.launchModes?.[agent] === "cli" ? "cli" : "chat";
}

export function initialTileView(agent: string, layout: ChatLayout = {}, hash = ""): TileView {
  if (!chatSettings(layout).on || !hasTileChat(agent)) return "term";
  const requested = new URLSearchParams(hash.split("?")[1] ?? "").get("view");
  if (requested === "chat") return "chat";
  if (requested === "term") return "term";
  return launchMode(agent, layout) === "chat" ? "chat" : "term";
}

type TileViewStorage = Pick<Storage, "getItem" | "setItem">;
const TILE_VIEWS_KEY = "desk2.tile-views";

function safeStorage(): TileViewStorage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

/** Per-tile view choices (`chat` vs `term`), persisted across restarts & updates when backed by storage. */
export class TileViewChoices {
  private readonly views = new Map<string, TileView>();
  private readonly workflows = new Set<string>();
  /** Chosen for sessions that are not on the list yet. */
  private readonly coming = new Set<string>();
  private readonly storage: TileViewStorage | null;

  constructor(storage: TileViewStorage | null = null) {
    this.storage = storage;
    this.load();
  }

  private load(): void {
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(TILE_VIEWS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object") return;
      for (const [id, view] of Object.entries(parsed)) {
        if (view === "chat" || view === "term") this.views.set(id, view);
      }
    } catch {
      /* ignore corrupted storage */
    }
  }

  private readonly listeners = new Set<() => void>();
  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };

  private save(): void {
    this.listeners.forEach((l) => l());
    if (!this.storage) return;
    try {
      this.storage.setItem(TILE_VIEWS_KEY, JSON.stringify(Object.fromEntries(this.views)));
    } catch {
      /* ignore quota / privacy errors */
    }
  }

  /** `workflow`: the session works in its terminal, so it shows that once it is known to be one. */
  get(id: string, agent: string, layout: ChatLayout = {}, hash = "", workflow = false): TileView {
    if (workflow && !this.workflows.has(id)) {
      this.workflows.add(id);
      this.views.set(id, "term");
      this.save();
    }
    const existing = this.views.get(id);
    if (existing) return existing;
    const view = initialTileView(agent, layout, hash);
    this.views.set(id, view);
    return view;
  }

  /** What the tile shows, or would show once it is on the screen. */
  peek(id: string, agent: string, layout: ChatLayout = {}, workflow = false): TileView {
    if (workflow && !this.workflows.has(id)) return "term";
    return this.views.get(id) ?? initialTileView(agent, layout);
  }

  set(id: string, view: TileView): void {
    if (this.views.get(id) === view) return;
    this.views.set(id, view);
    this.save();
  }

  /** The view the person picked for a session being opened. Call it before the session is on the list: its tile then starts with it. */
  choose(id: string, view: TileView): void {
    this.coming.add(id);
    // An older run with the same slug must not turn the new session into a terminal.
    this.workflows.add(id);
    this.set(id, view);
  }

  /** Moves an explicit tile view choice when a session changes slug (e.g. account switch). */
  move(from: string, to: string): void {
    if (from === to) return;
    const view = this.views.get(from);
    if (!view) return;
    this.views.delete(from);
    this.views.set(to, view);
    if (this.workflows.delete(from)) this.workflows.add(to);
    this.save();
  }

  retain(ids: string[]): void {
    const live = new Set(ids);
    for (const id of this.coming) {
      if (live.has(id)) this.coming.delete(id);
      else live.add(id);
    }
    let changed = false;
    for (const id of this.views.keys()) {
      if (!live.has(id)) {
        this.views.delete(id);
        changed = true;
      }
    }
    for (const id of this.workflows) if (!live.has(id)) this.workflows.delete(id);
    if (changed) this.save();
  }
}

export const sessionTileViews = new TileViewChoices(safeStorage());

export function chatAppearance(layout: ChatLayout = {}): CSSProperties {
  const { matchTerminal, contrast } = chatSettings(layout);
  const background = matchTerminal ? "var(--terminal-bg)" : "var(--canvas)";
  const foreground = matchTerminal ? "var(--terminal-fg)" : "var(--fg)";
  return {
    "--chat-font": matchTerminal ? "var(--font-mono)" : "var(--font-sans)",
    "--chat-bg": background,
    "--chat-fg": `color-mix(in srgb, ${foreground} ${contrast}%, ${background})`,
    "--chat-muted": `color-mix(in srgb, var(--chat-fg) 68%, ${background})`,
  } as CSSProperties;
}
