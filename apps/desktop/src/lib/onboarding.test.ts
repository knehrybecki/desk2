import { describe, expect, it, vi } from "vitest";
import { onboardingProgress, shouldShowOnboarding, claimFirstRun, emptyOnboarding, onboardingAgentOptions, onboardingCoreAgents, type OnboardingSnapshot } from "./onboarding";

const snapshot = (): OnboardingSnapshot => ({
  state: emptyOnboarding(), systemName: null, projectExists: false,
  agents: [], accounts: [], permissions: { microphone: "notDetermined", camera: "denied", screen: "denied", accessibility: "denied", fullDisk: "denied" },
  legacy: "missing", paired: false, platform: "macos",
});

describe("real first-run progress", () => {
  it("the saved installed agent becomes the first choice for a new project, without inventing a missing one", () => {
    const agents = ["claude", "codex", "shell"].map(id => ({ id, name: id, command: id, installed: id !== "codex", installable: false, builtin: true, acp: false, installHint: "" }));
    expect(onboardingAgentOptions(agents, "shell").map(a => a.id)).toEqual(["shell", "claude", "codex"]);
    expect(onboardingAgentOptions(agents, "codex")).toEqual(agents);
    expect(onboardingAgentOptions(agents, "unknown")).toEqual(agents);
    expect(agents[0].id).toBe("claude");
  });
  it("filters onboarding tiles to core everyday agents while counting extra catalog entries", () => {
    const agents = ["aider", "codex", "claude", "devin", "amp", "shell"].map(id => ({ id, name: id, command: id, installed: true, installable: false, builtin: true, acp: false, installHint: "" }));
    const { primary, extraCount } = onboardingCoreAgents(agents);
    expect(primary.map(a => a.id)).toEqual(["claude", "codex", "shell"]);
    expect(extraCount).toBe(3);
    expect(onboardingCoreAgents(agents, "aider").primary.map(a => a.id)).toEqual(["claude", "codex", "shell", "aider"]);
  });
  it("does not infer completed steps from demo fixtures or defaults", () => {
    expect(onboardingProgress(snapshot()).done).toBe(0);
    expect(shouldShowOnboarding(snapshot().state)).toBe(true);
    expect(shouldShowOnboarding(null)).toBe(false);
  });
  it("checks the saved agent against current real detection without requiring a first project", () => {
    const data = snapshot();
    data.state.ownerName = "Zofia";
    data.state.agent = "claude";
    data.state.permissionsReviewed = true;
    data.state.voiceEnabled = false;
    data.state.gesturesEnabled = false;
    data.state.windowTheme = "obsidian";
    data.state.phone = "skipped";
    data.state.legacy = "skipped";
    expect(onboardingProgress(data).done).toBe(6);
    data.agents = [{ id: "claude", name: "Claude Code", command: "claude", installed: true, installable: false, builtin: true, acp: false, installHint: "" }];
    expect(onboardingProgress(data)).toMatchObject({ done: 7, complete: true });
  });
  it("requires paired device proof, never a displayed QR", () => {
    const data = snapshot();
    data.state.phone = "done";
    expect(onboardingProgress(data).steps.find(s => s.id === "phone")?.done).toBe(false);
    data.paired = true;
    expect(onboardingProgress(data).steps.find(s => s.id === "phone")?.done).toBe(true);
  });
  it("shows automatically once, even when the owner postpones finishing", async () => {
    let saved = emptyOnboarding();
    const persist = vi.fn(async () => (saved = { ...saved, shown: true }));
    expect(await claimFirstRun(saved, persist)).toBe(true);
    expect(await claimFirstRun(saved, persist)).toBe(false);
    expect(persist).toHaveBeenCalledTimes(1);
  });
  it("does not navigate on a failed persistence write", async () => {
    const persist = vi.fn().mockRejectedValue(new Error("disk full"));
    await expect(claimFirstRun(emptyOnboarding(), persist)).rejects.toThrow("disk full");
  });
});
