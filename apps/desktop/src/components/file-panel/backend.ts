import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "@/lib/api";
import type { PreviewBounds } from "@desk2/protocol";
import type { FileScope, FileSnapshot } from "./model";

export interface FileContent { kind: "text" | "preview" | "binary"; text: string }
// Serialize the native child-view lifecycle across selections and route unmounts.
let previewQueue = Promise.resolve();
function previewCommand(command: string, args?: Record<string, unknown>): Promise<void> {
  const operation = previewQueue.then(() => invoke<void>(command, args));
  previewQueue = operation.catch(() => {});
  return operation;
}

const fixtureChanges = [{ path: "src/main.ts", status: "M", size: 65, modified: "2" }];
export const filesBackend = {
  snapshot: (path: string, scope: FileScope): Promise<FileSnapshot> => isTauriRuntime()
    ? invoke("file_panel_snapshot", { path, scope })
    : Promise.resolve({ files: [
      { path: "README.md", status: "", size: 28, modified: "1" },
      { path: "src/main.ts", status: "M", size: 65, modified: "2" },
      { path: "docs/diagram.mmd", status: "??", size: 32, modified: "1" },
    ], truncated: false, gitError: false, changes: fixtureChanges, baseCommit: "browser-preview" }),
  read: (path: string, file: string): Promise<FileContent> => isTauriRuntime()
    ? invoke("file_panel_read", { path, file })
    : Promise.resolve({ kind: "text", text: file.endsWith(".ts") ? 'export const greeting = "Witaj";\n// Podgląd przeglądarkowy\n' : "# Dokument projektu\n\nPodgląd przeglądarkowy." }),
  diff: (path: string, file: string, scope: FileScope): Promise<string> => isTauriRuntime()
    ? invoke("file_panel_diff", { path, file, scope })
    : Promise.resolve('-const greeting = "Hej";\n+export const greeting = "Witaj";\n'),
  external: (path: string, file: string, action: "editor" | "reveal"): Promise<void> => isTauriRuntime()
    ? invoke("file_panel_external", { path, file, action })
    : Promise.reject(new Error("Ta akcja wymaga aplikacji desktopowej.")),
  preview: (path: string, file: string, bounds: PreviewBounds): Promise<void> => previewCommand("file_panel_preview", { path, file, bounds }),
  bounds: (bounds: PreviewBounds): Promise<void> => previewCommand("file_panel_bounds", { bounds }),
  close: (): Promise<void> => isTauriRuntime() ? previewCommand("file_panel_close") : Promise.resolve(),
};
