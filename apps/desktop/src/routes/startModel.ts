import type { Account, AccountUsage, AgentInfo, Bot, BotRun, Conversation, HookState, McpPendingApproval, McpPlanItem, Project, SessionInfo, SessionState } from "@desk2/protocol";

export interface StartInput {
  projects: Project[];
  sessions: SessionInfo[];
  states: SessionState[];
  agents: AgentInfo[];
  accounts: Account[];
  usage: AccountUsage[];
  approvals: McpPendingApproval[];
  tasks: McpPlanItem[];
  bots: Bot[];
  runs: BotRun[];
  conversations: (Conversation & { path: string; project: string })[];
  branches: Map<string, string | null>;
}
export function emptyStartInput(): StartInput {
  return { projects: [], sessions: [], states: [], agents: [], accounts: [], usage: [], approvals: [], tasks: [], bots: [], runs: [], conversations: [], branches: new Map() };
}
const rank: Record<HookState, number> = { waiting: 0, working: 1, idle: 2, exited: 3 };

/** No synthetic totals, utilization curves or fallback provider percentages. */
export function buildStartSnapshot(input: StartInput) {
  const states = new Map(input.states.map(s => [s.slug, s]));
  const projects = input.projects.map(project => {
    const sessions = input.sessions.filter(s => s.path === project.path);
    const current = sessions.map(s => states.get(s.slug)).filter((s): s is SessionState => !!s)
      .sort((a, b) => rank[a.state] - rank[b.state] || b.ts - a.ts);
    return { ...project, sessions: sessions.length, slug: sessions[0]?.slug,
      state: current[0]?.state ?? null, detail: current[0]?.message ?? "",
      branch: input.branches.get(project.path) ?? null };
  }).sort((a, b) => b.sessions - a.sessions || b.lastActiveMs - a.lastActiveMs);
  const quotas = input.usage.flatMap(usage => usage.windows
    .filter(w => Number.isFinite(w.usedPercent))
    .map(w => ({ id: usage.accountId + ":" + w.label,
      name: input.accounts.find(a => a.id === usage.accountId)?.name ?? usage.accountId,
      agent: usage.agent, label: w.label, value: w.usedPercent, resetsAt: w.resetsAt })));
  const fleet = input.agents.map(agent => ({ ...agent, sessions: input.sessions.filter(s => s.agent === agent.id).length }));
  return {
    projects, quotas, fleet,
    approvals: [...input.approvals].sort((a, b) => b.ts - a.ts),
    tasks: [...input.tasks].sort((a, b) => b.createdMs - a.createdMs),
    bots: input.bots,
    runs: [...input.runs].sort((a, b) => b.startedMs - a.startedMs),
    conversations: [...input.conversations].sort((a, b) => b.modifiedMs - a.modifiedMs),
    totalSessions: input.sessions.length,
  };
}
export type StartSnapshot = ReturnType<typeof buildStartSnapshot>;
