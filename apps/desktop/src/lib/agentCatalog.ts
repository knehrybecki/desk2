import type { AgentInfo } from "@desk2/protocol";
import { supportsTileChat } from "@/lib/tileChat";

/** The agent catalog on the UI side: what to show, what Auto may pick, how a tile opens. */

/** Letter and hue of an agent's badge: the same agent always looks the same, offline. */
export function agentBadge(id: string, name = id): { letter: string; hue: number } {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const letter = (name.match(/[A-Za-z0-9]/)?.[0] ?? "?").toUpperCase();
  return { letter, hue: hash % 360 };
}

/** Available (installed) agents in catalog order; the plain shell is not an agent. */
export function launchableAgents(agents: readonly AgentInfo[]): AgentInfo[] {
  return agents.filter((a) => a.id !== "shell" && a.installed);
}

/**
 * The core lists only agents that are installed, so a missing one is not on the list. Before the list came nothing is
 * known. The shell and a command of a project ("run") are no agents.
 */
export function isMissingAgent(agents: readonly Pick<AgentInfo, "id" | "installed">[] | undefined, id: string): boolean {
  if (!agents?.length || id === "shell" || id === "run") return false;
  const own = id === "agy" ? "antigravity" : id;
  return !agents.some((a) => a.id === own && a.installed);
}

/** Agents Auto routing may choose from: installed ones only. */
export function autoCandidates(agents: readonly AgentInfo[]): string[] {
  return agents.filter((a) => a.id !== "shell" && a.installed).map((a) => a.id);
}

/**
 * Chat opens in desk for an agent with a chat backend; any other agent (ACP or not)
 * runs in the session terminal until a chat backend exists for it.
 */
export function viewFor(agent: Pick<AgentInfo, "id">, requested: "chat" | "term"): "chat" | "term" {
  return requested === "chat" && supportsTileChat(agent.id) && agent.id !== "opencode" ? "chat" : "term";
}

export type InstallAction = { kind: "command"; text: string } | { kind: "link"; text: string } | { kind: "none"; text: "" };

/** How a missing agent is installed: run the command, read the page, or nothing to offer. */
export function installAction(agent: Pick<AgentInfo, "installed" | "installHint">): InstallAction {
  if (agent.installed || !agent.installHint) return { kind: "none", text: "" };
  return /^https?:\/\//.test(agent.installHint)
    ? { kind: "link", text: agent.installHint }
    : { kind: "command", text: agent.installHint };
}

/** Why a custom agent cannot be added, or null. The id may not shadow a catalog agent. */
export function customAgentError(name: string, command: string, existing: readonly Pick<AgentInfo, "id">[]): string | null {
  const id = name.trim().toLowerCase();
  if (!id || !command.trim()) return "Podaj nazwę i komendę.";
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(id)) return "Nazwa: małe litery, cyfry, kropka, myślnik.";
  if (existing.some((a) => a.id.toLowerCase() === id)) return "Agent o tej nazwie jest już na liście.";
  return null;
}
