import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "./runtime";
import { emptyOnboarding, type OnboardingSettings, type OnboardingSnapshot, type OnboardingPatch, type PermissionName } from "./onboarding";

let preview = emptyOnboarding();
const previewSnapshot = (): OnboardingSnapshot => ({
  state: preview, systemName: null, projectExists: Boolean(preview.projectPath), agents: [], accounts: [],
  permissions: { microphone: "unsupported", camera: "unsupported", screen: "unsupported", accessibility: "unsupported" },
  legacy: "missing", paired: false, platform: "browser",
});

export const onboardingApi = {
  status: (): Promise<OnboardingSnapshot> => isTauriRuntime() ? invoke("onboarding_status") : Promise.resolve(previewSnapshot()),
  markShown: (): Promise<OnboardingSettings> => isTauriRuntime() ? invoke("onboarding_mark_shown") : Promise.resolve(preview = { ...preview, shown: true }),
  save: (patch: OnboardingPatch): Promise<OnboardingSettings> => isTauriRuntime() ? invoke("onboarding_save", { patch }) : Promise.resolve(preview = { ...preview, ...patch }),
  importLegacy: (): Promise<OnboardingSettings> => invoke("onboarding_import_legacy"),
  openPermission: (permission: PermissionName): Promise<void> => invoke("onboarding_open_permission", { permission }),
};
