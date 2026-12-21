import { invoke } from "@tauri-apps/api/core";
import type { ClaudeImportSummary } from "@desk2/protocol";
import { isTauriRuntime } from "./runtime";

export interface AgentPlugin {
  id: string;
  name: string;
  agent: string;
  path: string;
  enabled: boolean;
  version: string;
}
export interface SkillsHubData {
  summary: ClaudeImportSummary;
  plugins: AgentPlugin[];
}
export interface AddMcpInput {
  name: string;
  command: string;
  envNames: string[];
  agent: string;
}
export interface McpProbeResult {
  latencyMs: number;
  tools: number;
}

function nativeOnly() {
  if (!isTauriRuntime()) throw new Error("Ta akcja wymaga aplikacji Desk.");
}

/** These mutating calls run only after an explicit action in the hub. */
export const skillsDataApi = {
  load: (extraProjects: string[]) => {
    nativeOnly();
    return invoke<SkillsHubData>("skills_hub_load", { extraProjects });
  },
  toggle: (kind: "skill" | "mcp", id: string, agent: string, enabled: boolean, extraProjects: string[]) => {
    nativeOnly();
    return invoke<void>("skills_hub_toggle", { kind, id, agent, enabled, extraProjects });
  },
  add: (input: AddMcpInput, extraProjects: string[]) => {
    nativeOnly();
    return invoke<void>("skills_hub_add", { input, extraProjects });
  },
  test: (id: string, extraProjects: string[]) => {
    nativeOnly();
    return invoke<McpProbeResult>("skills_hub_test", { id, extraProjects });
  },
};
