import { invoke } from "@tauri-apps/api/core";
import type { Usage } from "@desk2/protocol";
import { isTauriRuntime } from "./runtime";

export type RoutingKind = "code" | "review" | "research" | "writing" | "quick";
export type RoutingSize = "small" | "medium" | "large";
export interface RoutingProfile { kind: RoutingKind; size: RoutingSize; needsTools: boolean; needsVision: boolean }
export interface RoutingRule {
  kind?: RoutingKind | null;
  minSize?: RoutingSize | null;
  maxSize?: RoutingSize | null;
  needsTools?: boolean | null;
  needsVision?: boolean | null;
  agent: string;
  accountId?: string;
  model: string;
  effort: string;
}
export interface RouteDecision { agent: string; accountId: string; model: string; effort: string; reason: string; skipped: string[] }
export interface RouterStore {
  rules: RoutingRule[];
  log: { atMs: number; who: string; decision: RouteDecision }[];
  savings: { tokens: number; saved: number };
}
const empty: RouterStore = { rules: [], log: [], savings: { tokens: 0, saved: 0 } };
export const routingApi = {
  get: (): Promise<RouterStore> => isTauriRuntime() ? invoke("routing_get") : Promise.resolve(empty),
  save: (rules: RoutingRule[]): Promise<void> => isTauriRuntime() ? invoke("routing_save", { rules }) : Promise.resolve(),
  /** Shared by the new-session launcher and, later, the chat. Resolves only; never launches or approves tools. */
  resolve: (agent: string, model: string, effort: string, prompt: string, accountId = "", profile?: RoutingProfile, excluded: string[] = []): Promise<RouteDecision> =>
    invoke("routing_resolve", { agent, model, effort, prompt, accountId, profile, excluded }),
  status: (): Promise<{ ports: number[]; downloaded: string | null; activeBackground: number }> => isTauriRuntime()
    ? invoke("routing_status") : Promise.resolve({ ports: [], downloaded: null, activeBackground: 0 }),
};

const MODEL = /^[a-zA-Z0-9][a-zA-Z0-9._:/[\]@-]{0,99}$/;
export function validateRoutingRules(text: string): RoutingRule[] {
  const rows: unknown = JSON.parse(text);
  if (!Array.isArray(rows) || rows.length > 100) throw new Error("Nieprawidłowa lista reguł Auto.");
  for (const r of rows) {
    if (!r || typeof r !== "object" || !["claude", "codex", "gemini", "agy", "opencode"].includes(r.agent)
      || (r.model && (typeof r.model !== "string" || !MODEL.test(r.model)))
      || (r.effort && !["minimal", "none", "low", "medium", "high", "xhigh", "max"].includes(r.effort))) {
      throw new Error("Nieprawidłowy agent, model lub effort w regule Auto.");
    }
  }
  return rows as RoutingRule[];
}

export interface StatusReadings {
  usage: Usage[]; active: number; coffee: string; ports: number[];
  servers: number; containers: number; downloaded: string | null;
}
export function statusSegments(r: StatusReadings, tr: (text: string) => string = s => s) {
  const parts: { id: string; text: string; title: string }[] = [];
  for (const u of r.usage) {
    const windows = u.windows.filter(w => Number.isFinite(w.usedPercent));
    if (windows.length) parts.push({ id: `usage-${u.agent}`, text: `${u.agent}: ${windows.map(w => `${w.label} ${Math.round(w.usedPercent)}%`).join(" · ")}`, title: tr("Wykorzystany limit dostawcy") });
  }
  const add = (id: string, text: string, title = text) => parts.push({ id, text, title });
  if (r.coffee !== "off") add("coffee", `${tr("Kawa")}: ${tr(r.coffee === "lid" ? "z pokrywą" : "włączona")}`);
  if (r.active) add("active", `${tr("Aktywni agenci")}: ${r.active}`);
  if (r.ports.length) add("ports", `${tr("Porty")}: ${r.ports.length}`, r.ports.join(", "));
  if (r.servers) add("servers", `${tr("Serwery")}: ${r.servers}`);
  if (r.containers) add("docker", `Docker: ${r.containers}`);
  if (r.downloaded) add("update", `${tr("Pobrana aktualizacja")}: ${r.downloaded}`);
  return parts;
}
