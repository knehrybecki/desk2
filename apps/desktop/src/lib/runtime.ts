/** Runtime boundary for browser-only demonstrations. Never fall back after native errors. */
export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export const isBrowserPreview = (): boolean => !isTauriRuntime();

/** A second boundary protects fixture entry points from accidental native callers. */
export function assertBrowserPreview(): void {
  if (isTauriRuntime()) throw new Error("Browser preview data is unavailable in the installed app");
}
