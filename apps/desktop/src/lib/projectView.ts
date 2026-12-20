import type { Project, SessionInfo, SessionState } from "@desk2/protocol";

export type ProjectStatus = "working" | "waiting" | "idle" | "none";

// Project dot colours of the mockup (Artboard-k8x5 PROJECTS).
export const PROJECT_COLORS = ["#F59E0B", "#34D399", "#38BDF8", "#A78BFA", "#FB7185", "#94A3B8"];

export function projectColor(project: Project, colors: Record<string, number>): string {
  const idx = colors[project.path];
  if (typeof idx === "number") return PROJECT_COLORS[idx % PROJECT_COLORS.length];
  let h = 0;
  for (const ch of project.name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PROJECT_COLORS[h % PROJECT_COLORS.length];
}

/** The most urgent state among the project's live sessions: waiting > working > idle; none if no session. */
export function projectStatus(path: string, sessions: SessionInfo[], states: SessionState[]): ProjectStatus {
  const mine = sessions.filter((s) => s.path === path);
  if (mine.length === 0) return "none";
  const kinds = mine.map((s) => states.find((st) => st.slug === s.slug)?.state ?? "idle");
  if (kinds.includes("waiting")) return "waiting";
  if (kinds.includes("working")) return "working";
  return "idle";
}

export const AGENT_NAMES: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  gemini: "Gemini",
  opencode: "opencode",
  aider: "aider",
  grok: "Grok 4 (API)",
  shell: "shell",
  cursor: "Cursor",
};

export function agentName(id: string): string {
  return AGENT_NAMES[id] ?? id;
}
