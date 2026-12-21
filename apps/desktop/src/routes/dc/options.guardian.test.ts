import { describe, expect, it, vi } from "vitest";
import { Component as OptionsLogic } from "./options.logic";
import tpl from "./options.tpl.html?raw";

function makeGuardian(enabled = false, state = "sleeping", runtimeAvailable = true, runtimeDownloadPinned = true) {
  const actions = {
    patchLayout: vi.fn(), guardianSetEnabled: vi.fn().mockResolvedValue(undefined),
    guardianDownload: vi.fn().mockResolvedValue(undefined), guardianSelftest: vi.fn(),
  };
  const inst = new OptionsLogic({
    tab: "orchestration", layout: { guardian: { enabled } }, sessions: [], hiddenSessions: [],
    guardianStatus: { state, runtimeAvailable, runtimeDownloadPinned, todayRuleEvents: 0, todayLlmCalls: 0, models: [
      { id: "qwen3.5-0.8b-q4_k_m", name: "Fixture", state: "ready", sizeBytes: 4, estimatedRamMb: 850, license: "Apache-2.0" },
    ] },
    actions, toast: vi.fn(), go: vi.fn(), tr: (s: string) => s,
  });
  return { inst, actions, values: () => inst.renderVals().guardian };
}

describe("guardian owner controls", () => {
  it("never starts a model or downloads on rendering settings", () => {
    const { actions, values } = makeGuardian();
    expect(values().enabled).toBe(false);
    expect(actions.guardianSetEnabled).not.toHaveBeenCalled();
    expect(actions.guardianDownload).not.toHaveBeenCalled();
    expect(actions.guardianSelftest).not.toHaveBeenCalled();
  });

  it("offers download of the pinned runtime even when the weights are already installed", () => {
    const { actions, values } = makeGuardian(true, "missingRuntime", false);
    expect(values().canDownload).toBe(true);
    values().download();
    expect(actions.guardianDownload).toHaveBeenCalledWith("qwen3.5-0.8b-q4_k_m");
  });

  it("does not offer an unpinned runtime on unsupported systems", () => {
    const { values } = makeGuardian(true, "missingRuntime", false, false);
    expect(values().canDownload).toBe(false);
  });

  it("keeps selftest disabled while guardian is off even with ready weights", async () => {
    const { actions, values } = makeGuardian(false, "disabled");
    expect(values().selftestDisabled).toBe(true);
    await values().selftest();
    expect(actions.guardianSelftest).not.toHaveBeenCalled();
  });

  it("does not present estimated RAM or unloaded child as measured zero RAM", () => {
    const { values } = makeGuardian(true);
    expect(values().badgeText).not.toContain("0 MB");
    expect(values().modelMeta).toContain("szacunek");
    expect(tpl).not.toContain("≤ 1 GB RAM");
    expect(tpl).not.toContain("do 0 MB RAM");
    expect(tpl).not.toContain("zainstaluj llama-server");
  });
});
