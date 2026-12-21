import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
import { onboardingApi } from "./onboardingApi";

beforeEach(() => { vi.stubGlobal("window", { __TAURI_INTERNALS__: {} }); native.invoke.mockReset(); });
afterEach(() => vi.unstubAllGlobals());

describe("native first-run commands", () => {
  it("routes every operation through the desktop command, never a demo success", async () => {
    native.invoke.mockRejectedValue(new Error("unavailable"));
    for (const action of [() => onboardingApi.status(), () => onboardingApi.markShown(), () => onboardingApi.save({ ownerName: "Zofia" }), () => onboardingApi.openPermission("camera"), () => onboardingApi.importLegacy()]) {
      await expect(action()).rejects.toThrow("unavailable");
    }
    expect(native.invoke.mock.calls.map(c => c[0])).toEqual(["onboarding_status", "onboarding_mark_shown", "onboarding_save", "onboarding_open_permission", "onboarding_import_legacy"]);
  });
  it("only changes the explicitly confirmed fields", async () => {
    native.invoke.mockResolvedValue({});
    await onboardingApi.save({ voiceEnabled: false, gesturesEnabled: false });
    expect(native.invoke).toHaveBeenCalledExactlyOnceWith("onboarding_save", { patch: { voiceEnabled: false, gesturesEnabled: false } });
  });
  it("browser preview is honest about missing detection and does not request permissions", async () => {
    vi.stubGlobal("window", {});
    const snapshot = await onboardingApi.status();
    expect(snapshot.accounts).toEqual([]);
    expect(snapshot.agents).toEqual([]);
    expect(snapshot.paired).toBe(false);
    expect(snapshot.platform).toBe("browser");
    expect(native.invoke).not.toHaveBeenCalled();
  });
});
