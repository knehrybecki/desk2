import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ setPrefs: vi.fn() }));
vi.mock("@/state/prefs", () => ({ setPrefs: mocks.setPrefs }));
import { applyOnboardingPreferences, WAKE_SETTINGS_EVENT, WAKE_SETTINGS_KEY } from "./onboardingPreferences";
import { emptyOnboarding } from "./onboarding";

beforeEach(() => {
  mocks.setPrefs.mockReset();
  vi.stubGlobal("window", { dispatchEvent: vi.fn() });
  vi.stubGlobal("localStorage", { setItem: vi.fn() });
  vi.stubGlobal("CustomEvent", class { constructor(public type: string, public options: unknown) {} });
});
afterEach(() => vi.unstubAllGlobals());

describe("saved feature choices", () => {
  it("uses the existing global gesture and wake preferences, with an explicit same-window notification", () => {
    const settings = { ...emptyOnboarding(), voiceEnabled: true, gesturesEnabled: true };
    applyOnboardingPreferences(settings, ["voiceEnabled", "gesturesEnabled"]);
    expect(mocks.setPrefs).toHaveBeenCalledExactlyOnceWith({ gesturesEnabled: true });
    expect(localStorage.setItem).toHaveBeenCalledExactlyOnceWith(WAKE_SETTINGS_KEY, JSON.stringify({ enabled: true, phrase: "hej desk" }));
    expect(window.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: WAKE_SETTINGS_EVENT }));
  });
  it("does not switch microphones or cameras on while reading another step", () => {
    applyOnboardingPreferences({ ...emptyOnboarding(), voiceEnabled: true, gesturesEnabled: true, windowTheme: "light" }, ["ownerName"]);
    expect(mocks.setPrefs).not.toHaveBeenCalled();
    expect(localStorage.setItem).not.toHaveBeenCalled();
    expect(window.dispatchEvent).not.toHaveBeenCalled();
  });
  it("turning both features off reaches the same consumers", () => {
    applyOnboardingPreferences({ ...emptyOnboarding(), voiceEnabled: false, gesturesEnabled: false }, ["voiceEnabled", "gesturesEnabled"]);
    expect(mocks.setPrefs).toHaveBeenCalledWith({ gesturesEnabled: false });
    expect(localStorage.setItem).toHaveBeenCalledWith(WAKE_SETTINGS_KEY, JSON.stringify({ enabled: false, phrase: "hej desk" }));
  });
});
