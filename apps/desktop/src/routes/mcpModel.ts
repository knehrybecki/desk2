import type {
  LazyMcpOverview,
  LazyMcpServerState,
  McpActionDecision,
  McpActionLogEntry,
  McpStatus,
} from "@desk2/protocol";

export interface McpLogRowView {
  id: string;
  time: string;
  agent: string;
  session: string;
  tool: string;
  argsSummary: string;
  decisionText: string;
  decisionTone: string;
  result: string;
  resultTone: string;
}

const DECISION_LABEL: Record<McpActionDecision, string> = {
  automatic: "Bez pytania",
  approved: "Zatwierdzono",
  denied: "Odrzucono",
  timeout: "Upłynął czas",
  blocked: "Zablokowano",
  limitExceeded: "Limit dzienny",
};

export function formatMcpTime(tsMs: number): string {
  const d = new Date(tsMs);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function formatMcpDecision(
  entry: Pick<McpActionLogEntry, "decision" | "decidedBy">,
  tr: (text: string) => string = (s) => s,
): { text: string; tone: string } {
  const base = tr(DECISION_LABEL[entry.decision] ?? entry.decision);
  const text = entry.decidedBy ? `${base} (${entry.decidedBy})` : base;
  const tone =
    entry.decision === "approved" || entry.decision === "automatic"
      ? "badge--emerald"
      : entry.decision === "denied" || entry.decision === "blocked" || entry.decision === "limitExceeded"
        ? "t-rose"
        : "t-amber";
  return { text, tone };
}

export function mcpLogRows(
  entries: McpActionLogEntry[],
  tr: (text: string) => string = (s) => s,
): McpLogRowView[] {
  return entries.map((entry) => {
    const decision = formatMcpDecision(entry, tr);
    return {
      id: entry.id,
      time: formatMcpTime(entry.tsMs),
      agent: entry.agent,
      session: entry.session,
      tool: `desk.${entry.tool}`,
      argsSummary: entry.argsSummary,
      decisionText: decision.text,
      decisionTone: decision.tone,
      result: entry.result,
      resultTone: entry.ok ? "t-emerald" : "t-rose",
    };
  });
}

export function totalMcpReads(status: Pick<McpStatus, "readCounts"> | null | undefined): number {
  if (!status?.readCounts) return 0;
  return Object.values(status.readCounts).reduce((sum, n) => sum + (Number.isFinite(n) ? n : 0), 0);
}

export interface LazyMcpRowView {
  id: string;
  name: string;
  command: string;
  stateLabel: string;
  stateBadgeClass: string;
  eager: boolean;
  builtin: boolean;
  toolsText: string;
  error: string;
  errorDetail: string;
}

const LAZY_STATE_LABEL: Record<LazyMcpServerState, string> = {
  waiting: "Czeka na użycie",
  running: "Działa",
  eager: "Zawsze od startu",
  error: "Błąd startu",
};

const LAZY_STATE_CLASS: Record<LazyMcpServerState, string> = {
  waiting: "badge",
  running: "badge t-emerald",
  eager: "badge t-amber",
  error: "badge t-rose",
};

export function lazyMcpServerRows(
  overview: LazyMcpOverview | null | undefined,
  tr: (text: string) => string = (s) => s,
): LazyMcpRowView[] {
  if (!overview?.servers?.length) return [];
  return overview.servers.map((s) => {
    const effectiveState: LazyMcpServerState = s.error
      ? "error"
      : !overview.enabled || s.eager
        ? "eager"
        : s.state;
    return {
      id: s.id,
      name: s.name,
      command: s.command,
      stateLabel: tr(LAZY_STATE_LABEL[effectiveState] ?? effectiveState),
      stateBadgeClass: LAZY_STATE_CLASS[effectiveState] ?? "badge",
      eager: s.eager,
      builtin: s.builtin,
      toolsText: s.toolsCount > 0 ? `${s.toolsCount} ${tr("narzędzi")}` : tr("Brak listy w cache"),
      error: s.error ?? "",
      errorDetail: s.errorDetail ?? "",
    };
  });
}

export function formatMcpTodayUsage(
  status: (Pick<McpStatus, "todayCounts" | "dailyLimit"> & Partial<Pick<McpStatus, "managerCounts" | "managerLimit">>) | null | undefined,
  dailyLimit: number,
  manager = "Kierownik",
): string {
  const used = (counts: Record<string, number> | undefined, limit: number, who: (agent: string) => string) =>
    Object.entries(counts ?? {}).filter(([, n]) => n > 0).map(([agent, n]) => `${who(agent)}: ${n}/${limit}`);
  return [
    ...used(status?.todayCounts, status?.dailyLimit ?? dailyLimit, (agent) => agent),
    ...used(status?.managerCounts, status?.managerLimit ?? 0, (agent) => `${manager} (${agent})`),
  ].join(" · ");
}
