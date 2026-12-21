import type { AgentInfo } from "@desk2/protocol";
import { WINDOW_THEMES } from "./windowThemes";

export const ONBOARDING_ROUTE = "/onboarding";
export const ONBOARDING_QUERY = ["onboarding"] as const;
export const ONBOARDING_STEPS = ["owner", "agents", "project", "permissions", "features", "theme", "phone", "legacy"] as const;
export type OnboardingStep = typeof ONBOARDING_STEPS[number];
export type PermissionName = "microphone" | "camera" | "screen" | "accessibility";
export type PermissionStatus = "granted" | "denied" | "restricted" | "notDetermined" | "unsupported" | "unknown";
export type Decision = "pending" | "skipped" | "done";
export interface OnboardingSettings {
  shown: boolean;
  ownerName: string;
  agent: string;
  projectPath: string;
  permissionsReviewed: boolean;
  voiceEnabled: boolean | null;
  gesturesEnabled: boolean | null;
  windowTheme: string;
  phone: Decision;
  legacy: Decision;
}
export interface OnboardingSnapshot {
  state: OnboardingSettings;
  systemName: string | null;
  projectExists: boolean;
  agents: AgentInfo[];
  accounts: { id: string; agent: string; name: string; present: boolean; loginHint: string }[];
  permissions: Record<PermissionName, PermissionStatus>;
  legacy: "missing" | "available";
  paired: boolean;
  platform: string;
}
export type OnboardingPatch = Partial<Omit<OnboardingSettings, "shown">>;

export const emptyOnboarding = (): OnboardingSettings => ({
  shown: false, ownerName: "", agent: "", projectPath: "", permissionsReviewed: false,
  voiceEnabled: null, gesturesEnabled: null, windowTheme: "", phone: "pending", legacy: "pending",
});

/** Use the saved preference only while that agent is still actually available. */
export function onboardingAgentOptions(agents: AgentInfo[], preferred?: string): AgentInfo[] {
  const found = agents.find(agent => agent.id === preferred && agent.installed);
  return found ? [found, ...agents.filter(agent => agent !== found)] : agents;
}

/** Absence is loading/error, never a new installation with fictional defaults. */
export const shouldShowOnboarding = (state: OnboardingSettings | null | undefined): boolean => Boolean(state && !state.shown);

export async function claimFirstRun(state: OnboardingSettings, persist: () => Promise<OnboardingSettings>): Promise<boolean> {
  if (!shouldShowOnboarding(state)) return false;
  await persist();
  return true;
}

/** Explicit opt-outs count as choices. A QR or an absent permission is never treated as consent. */
export function onboardingProgress(snapshot: OnboardingSnapshot) {
  const { state: s } = snapshot;
  const done: Record<OnboardingStep, boolean> = {
    owner: Boolean(s.ownerName.trim()),
    agents: snapshot.agents.some(a => a.id === s.agent && a.installed),
    project: Boolean(s.projectPath && snapshot.projectExists),
    permissions: s.permissionsReviewed,
    features: typeof s.voiceEnabled === "boolean" && typeof s.gesturesEnabled === "boolean",
    theme: WINDOW_THEMES.some(t => t.id === s.windowTheme),
    phone: s.phone === "skipped" || (s.phone === "done" && snapshot.paired),
    legacy: s.legacy !== "pending",
  };
  const steps = ONBOARDING_STEPS.map(id => ({ id, done: done[id] }));
  const count = steps.filter(s => s.done).length;
  return { steps, done: count, complete: count === steps.length };
}

/** Existing package commands are hints only. Setup never runs an installer or signs in for the person. */
export const AGENT_HELP: Record<string, { install: string; login: string }> = {
  claude: { install: "https://code.claude.com/docs/en/setup", login: "claude auth login" },
  codex: { install: "https://developers.openai.com/codex/cli", login: "codex login" },
  gemini: { install: "https://geminicli.com/docs/get-started/installation/", login: "gemini" },
  opencode: { install: "https://opencode.ai/docs/", login: "opencode auth login" },
  aider: { install: "https://aider.chat/docs/install.html", login: "aider" },
  cursor: { install: "https://cursor.com/docs/cli/installation", login: "cursor-agent login" },
};
