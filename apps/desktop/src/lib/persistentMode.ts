import type { PersistentStatus } from "@desk2/protocol";

/** Pure helpers of "Tryb wytrwały" (persistent mode): texts of the status bar and parsing of the budget fields. */

type Tr = (text: string, vars?: Record<string, string | number>) => string;

const REASONS: Record<string, string> = {
  restarted: "Desk został uruchomiony ponownie. Wznów ręcznie, gdy chcesz kontynuować.",
  cancelled: "Wstrzymane przez Ciebie.",
  closed: "Rozmowa została zamknięta.",
  locked: "Desk jest zablokowany.",
  "round-limit": "Wyczerpany limit rund.",
  "time-limit": "Wyczerpany limit czasu.",
  error: "Zbyt wiele błędów z rzędu.",
  "verify-failed": "Polecenie weryfikujące nie mogło się wykonać albo przekroczyło czas.",
  "verify-check-changed-again": "Pliki weryfikacji znów się zmieniły. Wznów tryb, aby powtórzyć sprawdzenie.",
  "stopped by owner": "Zatrzymane przez Ciebie.",
};

/** Budget reasons: resuming needs a bigger limit. */
export const budgetReason = (reason: string | null | undefined): "rounds" | "minutes" | null =>
  reason === "round-limit" ? "rounds" : reason === "time-limit" ? "minutes" : null;

export function reasonText(reason: string | null | undefined, tr: Tr): string {
  if (!reason) return "";
  if (REASONS[reason]) return tr(REASONS[reason]);
  const changed = "finished (verified, but the check itself changed): ";
  if (reason.startsWith(changed)) return tr("Zaakceptowano wynik po zmianie weryfikacji. {summary}", { summary: reason.slice(changed.length) });
  const missing = "finished (verified without a baseline): ";
  if (reason.startsWith(missing)) return tr("Zaakceptowano wynik bez zapisu plików z początku pracy. {summary}", { summary: reason.slice(missing.length) });
  if (reason.startsWith("finished")) return reason.replace(/^finished( \(verified\))?: /, "");
  if (reason.startsWith("send-failed")) return tr("Nie udało się wysłać kolejnej rundy.");
  return reason;
}

const ACTIVITY: Record<string, string> = {
  team: "pomocnicy pracują",
  waiting: "czeka na zewnętrzne zadanie",
  verifying: "trwa weryfikacja",
};

/** One line for the status bar: round, budget used and the current activity. */
export function statusLine(s: PersistentStatus, tr: Tr): string {
  if (s.status === "idle") return "";
  const parts = [tr("runda {n}/{max}", { n: s.round ?? 0, max: s.maxRounds ?? 0 })];
  parts.push(tr("{n}/{max} min", { n: s.elapsedMinutes ?? 0, max: s.maxMinutes ?? 0 }));
  if (s.maxAgents) parts.push(tr("pomocnicy {n}/{max}", { n: s.agentsUsed ?? 0, max: s.maxAgents }));
  if (s.workerCalls) parts.push(tr("lokalny worker: {n}", { n: s.workerCalls }));
  if (s.verifyCommand) parts.push(tr("weryfikacja: {cmd}", { cmd: s.verifyCommand }));
  if (s.status === "active" && s.activity) parts.push(tr(ACTIVITY[s.activity] ?? s.activity));
  return parts.join(" · ");
}

/** Share of the tighter budget already spent, 0..1 (for the progress bar). */
export function budgetUsed(s: PersistentStatus): number {
  const rounds = s.maxRounds ? (s.round ?? 0) / s.maxRounds : 0;
  const minutes = s.maxMinutes ? (s.elapsedMinutes ?? 0) / s.maxMinutes : 0;
  return Math.min(1, Math.max(rounds, minutes));
}

/** A whole number in [min, max] from a text field; empty means "use the default" (undefined). */
export function parseBudget(raw: string, min: number, max: number): number | undefined | "invalid" {
  const text = raw.trim();
  if (!text) return undefined;
  if (!/^\d+$/.test(text)) return "invalid";
  const n = Number(text);
  return n >= min && n <= max ? n : "invalid";
}

export interface StartForm { objective: string; rounds: string; minutes: string; errors: string; agents: string; verify: string }

export interface StartRequest {
  objective: string;
  maxRounds?: number;
  maxMinutes?: number;
  maxErrors?: number;
  maxAgents?: number;
  verifyCommand?: string;
}

/** Validates the start panel. Returns the request or the name of the first bad field. */
export function startRequest(f: StartForm): StartRequest | { error: keyof StartForm } {
  const objective = f.objective.trim();
  if (!objective) return { error: "objective" };
  const rounds = parseBudget(f.rounds, 1, 1000);
  const minutes = parseBudget(f.minutes, 1, 10_000);
  const errors = parseBudget(f.errors, 1, 50);
  const agents = parseBudget(f.agents, 0, 20);
  for (const [name, v] of [["rounds", rounds], ["minutes", minutes], ["errors", errors], ["agents", agents]] as const) {
    if (v === "invalid") return { error: name };
  }
  const verify = f.verify.trim();
  return {
    objective,
    ...(rounds !== undefined && rounds !== "invalid" ? { maxRounds: rounds } : {}),
    ...(minutes !== undefined && minutes !== "invalid" ? { maxMinutes: minutes } : {}),
    ...(errors !== undefined && errors !== "invalid" ? { maxErrors: errors } : {}),
    ...(agents !== undefined && agents !== "invalid" ? { maxAgents: agents } : {}),
    ...(verify ? { verifyCommand: verify } : {}),
  };
}
