import type { Layout } from "@desk2/protocol";
import type { CSSProperties } from "react";
import { supportsTileChat } from "./tileChat";

export type TileView = "chat" | "term";
type ChatLayout = Partial<Pick<Layout, "chatUi" | "launchModes" | "chatMatchTerminal" | "chatContrast">>;

/** Agents that run a structured background chat process inside a tile (Claude, Codex, Gemini/Antigravity, OpenCode, ACP). */
export const hasTileChat = (agent: string): boolean => supportsTileChat(agent);

export function chatSettings(layout: ChatLayout = {}) {
  return {
    on: layout.chatUi !== false,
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

/** Scoped to this app runtime, not persisted: a reopened tile follows the current defaults. */
export class TileViewChoices {
  private readonly views = new Map<string, TileView>();
  private readonly workflows = new Set<string>();

  /** `workflow`: the session works in its terminal, so it shows that once it is known to be one. */
  get(id: string, agent: string, layout: ChatLayout = {}, hash = "", workflow = false): TileView {
    if (workflow && !this.workflows.has(id)) {
      this.workflows.add(id);
      this.views.set(id, "term");
    }
    const view = this.views.get(id) ?? initialTileView(agent, layout, hash);
    this.views.set(id, view);
    return view;
  }

  /** What the tile shows, or would show once it is on the screen. */
  peek(id: string, agent: string, layout: ChatLayout = {}, workflow = false): TileView {
    if (workflow && !this.workflows.has(id)) return "term";
    return this.views.get(id) ?? initialTileView(agent, layout);
  }

  set(id: string, view: TileView): void { this.views.set(id, view); }

  retain(ids: string[]): void {
    const live = new Set(ids);
    for (const id of this.views.keys()) if (!live.has(id)) this.views.delete(id);
    for (const id of this.workflows) if (!live.has(id)) this.workflows.delete(id);
  }
}

export const sessionTileViews = new TileViewChoices();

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
