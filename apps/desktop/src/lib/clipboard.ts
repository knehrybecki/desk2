import { isTauriRuntime } from "./runtime";

/** The app window may not write to the clipboard by itself: there the plugin does it. */
export async function copyText(text: string): Promise<void> {
  if (isTauriRuntime()) await (await import("@tauri-apps/plugin-clipboard-manager")).writeText(text);
  else await navigator.clipboard.writeText(text);
}
