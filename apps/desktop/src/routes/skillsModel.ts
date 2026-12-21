import { isBrowserPreview } from "@/lib/runtime";
import type { DiscoveredMcpServer, DiscoveredSkill } from "@desk2/protocol";

/** Column order of the "access" strings: claude, codex, gemini, grok, opencode (skills drop the first). */
export const AGENT_IDS = ["claude", "codex", "gemini", "grok", "opencode"] as const;
export const MODES = ["Natywnie (SKILL.md)", "Wstrzyknięcie do promptu", "Narzędzie + hook"] as const;

const MODE_OF: Record<DiscoveredSkill["injectMode"], (typeof MODES)[number]> = {
  "auto-inject": MODES[0],
  "handoff-only": MODES[1],
  manual: MODES[2],
};

const bits = (synced: string[], ids: readonly string[]) => ids.map((id) => (synced.includes(id) ? "1" : "0")).join("");

export interface ProjectSource {
  projectPath: string;
  file: string;
}

function skillProjectSource(skill: DiscoveredSkill): ProjectSource | undefined {
  if (!skill.projectPath) return;
  const root = skill.projectPath.replaceAll("\\", "/").replace(/\/+$/, "");
  const path = skill.path.replaceAll("\\", "/");
  if (path.startsWith(root + "/")) {
    return { projectPath: skill.projectPath, file: path.slice(root.length + 1) };
  }
}

export interface SkillRow {
  id: string;
  name: string;
  /** codex, gemini, grok, opencode as "1"/"0". */
  access: string;
  claudeOn: boolean;
  mode: string;
  scripts: string;
  summary: string;
  first: string;
  second: string;
  source: string;
  path: string;
  projectSource?: ProjectSource;
  writableAgents?: string[];
}

const dirOf = (p: string) => p.replace(/\/SKILL\.md$/, "");

export function buildSkillRows(skills: DiscoveredSkill[]): SkillRow[] {
  return skills.map((s) => ({
    id: s.id,
    name: s.name,
    access: bits(s.syncedAgents, AGENT_IDS.slice(1)),
    claudeOn: isBrowserPreview() || s.syncedAgents.includes("claude"),
    mode: MODE_OF[s.injectMode] ?? MODES[0],
    scripts: s.hasScripts ? "scripts/" : "",
    summary: s.description,
    first: "",
    second: "",
    source: dirOf(s.path),
    path: s.path,
    projectSource: skillProjectSource(s),
    writableAgents: s.projectPath ? [] : s.source === "grok-global" ? ["grok"] :
      [...(["claude-global", "agents-global"].includes(s.source) ? ["claude"] : []), "codex", "gemini", "opencode"],
  }));
}

export interface ServerRow {
  id: string | number;
  name: string;
  route: string;
  count: number;
  transport: string;
  access: string;
  connected: boolean;
  latency: number;
  source: string;
  projectSource?: ProjectSource;
  writableAgents?: string[];
}

export function buildServerRows(servers: DiscoveredMcpServer[]): ServerRow[] {
  return servers.map((s, index) => ({
    id: s.id ?? index,
    name: s.name,
    route: s.useWireGuard ? "WireGuard onetun" : "",
    count: 0,
    transport: s.transport === "stdio" ? "stdio" : "HTTP",
    access: bits(isBrowserPreview() ? ["claude", ...s.syncedAgents] : s.syncedAgents, AGENT_IDS),
    connected: isBrowserPreview() && s.enabled,
    latency: 0,
    source: s.source === "grok" ? "Grok" : s.source,
    projectSource: s.projectPath && (s.source === ".mcp.json" || s.source === "grok")
      ? { projectPath: s.projectPath, file: s.source === "grok" ? ".grok/config.toml" : ".mcp.json" }
      : undefined,
    writableAgents: s.projectPath ? [] : s.source === "grok" ? ["grok"] : ["claude", "codex", "gemini", "opencode"],
  }));
}
