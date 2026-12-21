import { invoke } from "@tauri-apps/api/core";

export interface ServeHostView { alias: string; user: string; host: string; port: number; fingerprint: string; version: string | null }
export interface ServeProbe { user: string; host: string; port: number; keyType: string; fingerprint: string }
export interface ServeSession { id: string; created: number; attached: number; cwd: string; command: string }

export const serveApi = {
  hosts: () => invoke<ServeHostView[]>("serve_hosts"),
  probe: (target: string) => invoke<ServeProbe>("serve_probe", { target }),
  add: (target: string, fingerprint: string) => invoke<ServeHostView[]>("serve_add", { target, fingerprint }),
  update: (alias: string) => invoke<ServeHostView[]>("serve_update", { alias }),
  remove: (alias: string, killSessions: boolean) => invoke<ServeHostView[]>("serve_remove", { alias, killSessions }),
  sessions: (alias: string) => invoke<ServeSession[]>("serve_sessions", { alias }),
  newSession: (alias: string, name: string, cwd?: string) => invoke<void>("serve_new_session", { alias, name, cwd: cwd || null }),
  attachCommand: (alias: string, session: string) => invoke<string>("serve_attach_command", { alias, session }),
  openWeb: (alias: string) => invoke<void>("serve_open_web", { alias }),
};

/** Backend errors look like `HOST_KEY_CHANGED: UWAGA ...`; the code decides the styling. */
export function serveErrorKind(message: string): "hostKey" | "other" {
  return /HOST_KEY_CHANGED/.test(message) ? "hostKey" : "other";
}
export function targetLabel(h: Pick<ServeHostView, "user" | "host" | "port">): string {
  return `${h.user}@${h.host}${h.port === 22 ? "" : ":" + h.port}`;
}
