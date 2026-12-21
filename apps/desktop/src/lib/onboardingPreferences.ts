import { setPrefs } from "@/state/prefs";
import type { OnboardingSettings } from "./onboarding";

/** This is the voice controller's existing preference, not a second setting. */
export const WAKE_SETTINGS_KEY = "desk2.voice.wake";
export const WAKE_SETTINGS_EVENT = "desk2:voice-wake-settings";

/** Applied only after the backend accepted the step. Permission prompts are never simulated. */
export function applyOnboardingPreferences(settings: OnboardingSettings, fields: readonly (keyof OnboardingSettings)[]) {
  if (fields.includes("windowTheme") && settings.windowTheme) setPrefs({ windowTheme: settings.windowTheme });
  if (fields.includes("gesturesEnabled") && settings.gesturesEnabled !== null) setPrefs({ gesturesEnabled: settings.gesturesEnabled });
  if (fields.includes("voiceEnabled") && settings.voiceEnabled !== null) {
    const preference = { enabled: settings.voiceEnabled, phrase: "hej desk" };
    localStorage.setItem(WAKE_SETTINGS_KEY, JSON.stringify(preference));
    window.dispatchEvent(new CustomEvent(WAKE_SETTINGS_EVENT, { detail: preference }));
  }
}
