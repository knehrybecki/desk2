import type { AgentInfo, ChatAgent, Layout, SessionInfo } from "@desk2/protocol";
import { CHAT_MODELS, effortArg, type ChatModelOption } from "./chatCatalog";
import type { ChatStore, CreateOptions, Thread, ThreadMeta } from "./chatStore";
import {agentLabel} from "./chatChoices";

export type TileView = "chat" | "term";

/** Chat of a Sesje tile. Not `tile:`: Rust `chat_start` takes that for the tile's terminal. */
export const TILE_CHAT = "seschat:";
export const tileChatId = (slug: string) => TILE_CHAT + slug;

/** What the chat in a tile asks. The conversation in the tile's terminal is another one: its question has its own card. */
export const tileQuestion = (threads: readonly Thread[], slug: string) => threads.find((t) => t.meta.id === tileChatId(slug))?.chat.pending ?? null;

const BUILTIN_CHAT = ["claude", "codex", "gemini", "opencode"];

/** Catalog and custom agents whose chat runs over ACP (installed, outside the four built-ins). */
let acpAgents = new Set<string>();
/** Those of them whose chat has all the permission modes. */
let modeAgents = new Set<string>();
let openCodeHere = false;
export function setAcpAgents(agents: readonly Pick<AgentInfo, "id" | "acp" | "acpModes" | "installed">[]) {
  const generic = agents.filter((a) => a.acp && a.installed && !BUILTIN_CHAT.includes(a.id));
  acpAgents = new Set(generic.map((a) => a.id));
  modeAgents = new Set(generic.filter((a) => a.acpModes).map((a) => a.id));
  openCodeHere = agents.some((a) => a.id === "opencode" && a.installed);
}
/** True for an agent that chats through the generic ACP path rather than a built-in backend. */
export const isGenericAcp = (agent?: string) => !!agent && acpAgents.has(agent);
/** A generic agent that is a full choice in the model picker. */
export const hasAcpModes = (agent?: string) => !!agent && modeAgents.has(agent);

/** What the owner called free in Options. */
let freeAgents: readonly string[] = [];
export function setFreeAgents(ids: readonly string[] | undefined) {
  freeAgents = ids ?? [];
}
/** The free agents that are here and can be given work. */
export const freePeers = () => freeAgents.filter((id) => (id === "opencode" ? openCodeHere : hasAcpModes(id)));

export function supportsTileChat(agent: string): agent is ChatAgent {
  return BUILTIN_CHAT.includes(agent) || acpAgents.has(agent);
}

export const isAcp = (agent?: string) => agent === "gemini" || agent === "opencode" || isGenericAcp(agent);

/** Chats that the core starts in ask mode only: ACP agents whose other permission modes it does not know. */
export const asksOnly = (agent?: string, program?: string) => isAcp(agent) && program !== "agy" && !hasAcpModes(agent);

/** Resolve the view before open_session. A terminal login command must always get a PTY. */
export function launchView(
  agent: string, requested?: TileView, layout?: Partial<Layout> & { chatUi?: boolean; launchModes?: Record<string, string> },
  hash = typeof window === "undefined" ? "" : window.location.hash,
): TileView {
  if (!supportsTileChat(agent) || layout?.chatUi === false) return "term";
  const view = requested ?? new URLSearchParams(hash.split("?")[1]).get("view");
  if (view === "term" || view === "chat") return view;
  return layout?.launchModes?.[agent] === "chat" ? "chat" : "term";
}

/** ACP uses the selected agent's own model. Never substitute a catalog model from another CLI. */
export function threadModel(meta: Pick<ThreadMeta, "tileAgent" | "modelIdx" | "acpModel" | "selectedModel">): ChatModelOption {
  if(meta.selectedModel){const m=meta.selectedModel;return {...m,author:agentLabel(m.agent,m.program),short:agentLabel(m.agent,m.program),vendor:""};}
  const agent = meta.tileAgent;
  if (agent && isAcp(agent)) {
    const name = agentLabel(agent);
    return { agent, name, author: name, short: name, vendor: "", id: meta.acpModel ?? "" };
  }
  return CHAT_MODELS[meta.modelIdx] ?? CHAT_MODELS[0];
}

/** The effort a thread asks its agent for; null: Auto chooses it, or the agent has none to set. */
export function threadEffort(meta: Pick<ThreadMeta, "tileAgent" | "modelIdx" | "acpModel" | "selectedModel" | "autoModel" | "effort">): string | null {
  if (meta.autoModel) return null;
  if (meta.selectedModel) return meta.selectedModel.effort;
  const { agent } = threadModel(meta);
  return agent === "claude" || agent === "codex" ? effortArg(agent, meta.effort) : null;
}

/** The agents that a lead can give work to. */
export function chatPeers(agents: readonly AgentInfo[]): string[] {
  const installed = agents.filter((a) => a.installed && (a.acpModes || [...BUILTIN_CHAT, "antigravity"].includes(a.id)));
  return [...new Set(installed.map((a) => (a.id === "antigravity" || (a.id === "gemini" && a.command === "agy") ? "agy" : a.id)))];
}

/**
 * What a tile's own chat starts with. It is never locked to one agent: the person can switch between every installed
 * provider, Auto, Kierownik and Claude profile.
 */
export function tileChatOptions(
  { slug, path, agent, account }: Pick<SessionInfo, "slug" | "path" | "agent" | "account">, layout: Pick<Layout, "permDefault" | "agentPerms"> | null, agents: AgentInfo[],
): CreateOptions {
  // The same choice as for the agent's terminal (`Layout::perm_for`).
  const perm = layout?.agentPerms?.[agent.trim().toLowerCase()] ?? layout?.permDefault;
  const program = agent === "antigravity" || agent === "agy" ? "gemini" : agent;
  // An agent outside the list of models brings its own; without this the chat of its tile would start Claude.
  const own = agents.find((a) => a.id === program && a.installed && a.acpModes);
  return {
    id: tileChatId(slug), tile: slug, mirror: false, cwd: path, projectPath: path,
    projectName: path.split(/[\\/]/).filter(Boolean).pop() ?? path,
    modelIdx: Math.max(0, CHAT_MODELS.findIndex((m) => m.agent === program)),
    ...(own && { selectedModel: { agent: own.id, id: "", name: own.name, efforts: [], effort: null } }),
    perm: perm === "yolo" ? "yolo" : "ask",
    account: account || undefined,
    availableAgents: chatPeers(agents),
  };
}

export function openTileChat(store: ChatStore, session: SessionInfo, layout?: Pick<Layout, "permDefault" | "agentPerms"> | null) {
  const { agent, slug, path, sessionId } = session;
  if (!supportsTileChat(agent) || session.view === "term") return;
  const id = `tile:${slug}`;
  if (store.get(id)) {
    store.resumeTile(id, sessionId);
    return;
  }
  const perm = layout?.agentPerms?.[agent.trim().toLowerCase()] ?? layout?.permDefault;
  store.create({
    id, tile: slug, tileAgent: agent, account:session.account||undefined, cwd: path, projectPath: path, projectName: path.split(/[\\/]/).filter(Boolean).pop() ?? path,
    modelIdx: CHAT_MODELS.findIndex((model) => model.agent === agent), perm: perm === "yolo" ? "yolo" : "ask", sessionId: sessionId ?? undefined,
  });
}
