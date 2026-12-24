import { useSyncExternalStore } from "react";

/** What a program says about itself with the status escape (OSC 7501), over ssh too. */
export type ProgramState = "idle" | "working" | "blocked" | "done" | "error";
export type TabStatus = "idle" | "working" | "waiting" | "finished" | "error";

export interface ProgramReport {
  state: ProgramState;
  app?: string;
  kind?: string;
  msg?: string;
  progress?: number;
}

export interface ProgramStatus {
  status: TabStatus;
  report: ProgramReport;
  ts: number;
}

const STATES: ProgramState[] = ["idle", "working", "blocked", "done", "error"];
const TO_TAB: Record<ProgramState, TabStatus> = { idle: "idle", working: "working", blocked: "waiting", done: "finished", error: "error" };

function decode(b64: string): string {
  try {
    const bin = atob(b64);
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return "";
  }
}

/** `key=value` pairs separated by `:` (the payload after `7501;`). Null for a feature query, junk or an unknown state. */
export function parseProgramStatus(data: string): ProgramReport | null {
  if (!data || data === "?") return null;
  const kv = new Map<string, string>();
  for (const part of data.split(":")) {
    const eq = part.indexOf("=");
    if (eq > 0) kv.set(part.slice(0, eq), part.slice(eq + 1));
  }
  const state = kv.get("state");
  if (!state || !STATES.includes(state as ProgramState)) return null;
  const out: ProgramReport = { state: state as ProgramState };
  const app = kv.get("app");
  if (app) out.app = app;
  const kind = kv.get("kind");
  if (kind) out.kind = kind;
  const msg = kv.get("msg");
  if (msg) {
    const text = decode(msg);
    if (text) out.msg = text.slice(0, 2048);
  }
  const progress = Number(kv.get("progress"));
  if (kv.has("progress") && Number.isFinite(progress)) out.progress = Math.max(0, Math.min(100, Math.round(progress)));
  return out;
}

/** Latest status report per session slug. */
export class ProgramStatusStore {
  private map = new Map<string, ProgramStatus>();
  private snap: Record<string, ProgramStatus> = {};
  private subs = new Set<() => void>();

  report(slug: string, data: string, ts: number): void {
    const r = parseProgramStatus(data);
    if (!r) return;
    const prev = this.map.get(slug);
    const status = TO_TAB[r.state];
    if (prev && prev.status === status && prev.report.msg === r.msg && prev.report.progress === r.progress) return;
    this.map.set(slug, { status, report: r, ts });
    this.publish();
  }

  forget(slug: string): void {
    if (this.map.delete(slug)) this.publish();
  }

  get(slug: string): ProgramStatus | undefined {
    return this.map.get(slug);
  }

  getSnapshot = (): Record<string, ProgramStatus> => this.snap;

  subscribe = (fn: () => void): (() => void) => {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  };

  private publish(): void {
    this.snap = Object.fromEntries(this.map);
    for (const fn of this.subs) fn();
  }
}

export const programStatuses = new ProgramStatusStore();

export function useProgramStatuses(): Record<string, ProgramStatus> {
  return useSyncExternalStore(programStatuses.subscribe, programStatuses.getSnapshot, programStatuses.getSnapshot);
}
