import type { Account, AccountUsage, Bot, BotRun, FlowView, HookState, McpPlanItem, Project, SessionInfo, SessionState } from "@desk2/protocol";
import type { UsageSample } from "../lib/accountDataApi";
import type { Thread } from "../lib/chatStore";
import { decidingWindows } from "../lib/limits";
import { tileChatId } from "../lib/tileChat";
import type { SesModel, SesSession } from "./sessionsModel";
import { isToday } from "./startText";

export interface StartInput {
  projects: Project[];
  sessions: SessionInfo[];
  states: SessionState[];
  accounts: Account[];
  usage: AccountUsage[];
  tasks: McpPlanItem[];
  bots: Bot[];
  runs: BotRun[];
  /** Of the window "Done for today": the readings of the accounts, the workflows with an hour, and whether Desk changes accounts by itself. */
  samples?: UsageSample[];
  flows?: FlowView[];
  autoSwitch?: boolean;
}
export function emptyStartInput(): StartInput {
  return { projects: [], sessions: [], states: [], accounts: [], usage: [], tasks: [], bots: [], runs: [] };
}
const rank: Record<HookState, number> = { waiting: 0, working: 1, idle: 2, exited: 3 };

/** What is left of one account in its tightest window, in percent. */
export interface Limit { id: string; agent: string; name: string; label: string; left: number; resetsAt: number; other?: { label: string; left: number } }
/** From here down an account is said to run out. */
export const LOW = 20;

/** The account that runs out first is first. */
export function limitsOf(usage: readonly AccountUsage[], accounts: readonly Account[]): Limit[] {
  return usage.flatMap((u): Limit[] => {
    const [tight, other] = decidingWindows(u.windows.filter((w) => Number.isFinite(w.usedPercent)))
      .map((w) => ({ label: w.label, resetsAt: w.resetsAt, left: Math.min(100, Math.max(0, Math.round(100 - w.usedPercent))) }))
      .sort((a, b) => a.left - b.left);
    if (!tight) return [];
    return [{ id: u.accountId, agent: u.agent, name: accounts.find((a) => a.id === u.accountId)?.name ?? u.accountId, ...tight, ...(other && { other: { label: other.label, left: other.left } }) }];
  }).sort((a, b) => a.left - b.left);
}

export interface BotDay { bot: Bot; run: BotRun }
/** The last run of today of every bot, what went wrong first. */
export function botsToday(bots: readonly Bot[], runs: readonly BotRun[], now: number): BotDay[] {
  const bad = (r: BotRun) => Number(r.status === "failed" || r.status === "skipped");
  return bots.flatMap((bot): BotDay[] => {
    const [run] = runs.filter((r) => r.botId === bot.id && isToday(r.startedMs, now)).sort((a, b) => b.startedMs - a.startedMs);
    return run ? [{ bot, run }] : [];
  }).sort((a, b) => bad(b.run) - bad(a.run) || b.run.startedMs - a.run.startedMs);
}

/**
 * The account a session works on. A terminal has its own; a chat may have been given another one, and one that picks its
 * agent by itself also goes over to another account by itself, so it has none here.
 */
export function workAccounts(sessions: readonly SessionInfo[], threads: readonly Thread[]): Map<string, string> {
  return new Map(sessions.flatMap((s): [string, string][] => {
    const meta = threads.find((t) => t.meta.id === tileChatId(s.slug) && !t.meta.mirror)?.meta;
    if (meta?.autoModel) return [];
    const id = meta?.account || s.account || (s.agent === "claude" || s.agent === "codex" ? `${s.agent}-default` : "");
    return id ? [[s.slug, id]] : [];
  }));
}

export interface WorkRow { slug: string; agent: string; title: string; place: string; projectPath?: string; since: number; helper: boolean; helpers: number; account?: string; state?: "working" | "thinking" | "background" }
/** Who works now, the longest first; a session that another working one started stands after them. */
export function workRows(model: SesModel | null, since: ReadonlyMap<string, number>, now: number): WorkRow[] {
  const busy = (model?.sessions ?? []).filter((s) => s.status === "working");
  const row = (s: SesSession): WorkRow => {
    const proj = model?.projects.find((p) => p.id === s.projId);
    const helper = busy.some((x) => x.slug === s.parent);
    const state: WorkRow["state"] = s.openWork ? "background" : s.thinking ? "thinking" : "working";
    return {
      slug: s.slug, agent: s.agent, title: s.title, place: proj?.name ?? "", projectPath: proj?.path, since: since.get(s.slug) ?? now,
      helper, helpers: busy.filter((x) => x.parent === s.slug).length, state,
    };
  };
  return busy.map(row).sort((a, b) => Number(a.helper) - Number(b.helper) || a.since - b.since);
}

/** No synthetic totals, utilization curves or fallback provider percentages. */
export function buildStartSnapshot(input: StartInput) {
  const states = new Map(input.states.map(s => [s.slug, s]));
  const projects = input.projects.map(project => {
    const sessions = input.sessions.filter(s => s.path === project.path);
    const current = sessions.map(s => states.get(s.slug)).filter((s): s is SessionState => !!s)
      .sort((a, b) => rank[a.state] - rank[b.state] || b.ts - a.ts);
    return { ...project, sessions: sessions.length, slug: sessions[0]?.slug,
      state: current[0]?.state ?? null, detail: current[0]?.message ?? "" };
  }).sort((a, b) => b.sessions - a.sessions || b.lastActiveMs - a.lastActiveMs);
  return {
    projects,
    limits: limitsOf(input.usage, input.accounts),
    tasks: [...input.tasks].sort((a, b) => b.createdMs - a.createdMs),
    bots: input.bots,
    runs: input.runs,
    accounts: input.accounts,
    samples: input.samples ?? [],
    flows: input.flows ?? [],
    autoSwitch: input.autoSwitch ?? false,
    totalSessions: input.sessions.length,
  };
}
export type StartSnapshot = ReturnType<typeof buildStartSnapshot>;
