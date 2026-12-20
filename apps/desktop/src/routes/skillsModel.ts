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

export interface SkillRow {
  name: string;
  /** codex, gemini, grok, opencode as "1"/"0". */
  access: string;
  mode: string;
  scripts: string;
  summary: string;
  first: string;
  second: string;
  source: string;
  path: string;
}

const dirOf = (p: string) => p.replace(/\/SKILL\.md$/, "");

export function buildSkillRows(skills: DiscoveredSkill[]): SkillRow[] {
  return skills.map((s) => ({
    name: s.name,
    access: bits(s.syncedAgents, AGENT_IDS.slice(1)),
    mode: MODE_OF[s.injectMode] ?? MODES[0],
    scripts: s.hasScripts ? "scripts/" : "",
    summary: s.description,
    first: "",
    second: "",
    source: dirOf(s.path),
    path: s.path,
  }));
}

export interface ServerRow {
  id: number;
  name: string;
  route: string;
  count: number;
  transport: string;
  access: string;
  connected: boolean;
  latency: number;
}

export function buildServerRows(servers: DiscoveredMcpServer[]): ServerRow[] {
  return servers.map((s, id) => ({
    id,
    name: s.name,
    route: s.useWireGuard ? "WireGuard onetun" : "",
    count: 0,
    transport: s.transport === "stdio" ? "stdio" : "HTTP",
    access: bits(["claude", ...s.syncedAgents], AGENT_IDS),
    connected: isBrowserPreview() && s.enabled,
    latency: 0,
  }));
}
