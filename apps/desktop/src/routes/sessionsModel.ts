import type { ModelRef } from "@/lib/modelPrice";
import type { ProgramStatus, TabStatus } from "@/lib/programStatus";
import type { Account, Layout, Project, SessionInfo, SessionState } from "@desk2/protocol";
import { effortLabel } from "@/lib/chatChoices";
import { isPersistentLabel } from "@/lib/chatTopic";
import { cloudRunStatus, serviceInfo, type CloudRun } from "@/lib/cloud";
import { timeText } from "@/lib/work";
import { agentName, projectColor } from "@/lib/projectView";
import { projectOnDisk, type KnownDisk } from "@/lib/worktreeDisk";
import { legacySessionKey, parseStoredSession, projectTitleKey, storedSessionKey } from "@/state/sessionParity";

/** Shapes the Sesje mockup logic works with (see dc/sessions.logic.ts). */
export interface SesWorktree { label?: string; missing?: boolean; id: string; branch: string; path: string; main: boolean }
export interface SesProject {
  id: string; name: string; hostId: "local"; color: string; path: string; branch: string; branches: string[];
  dirty: boolean; dirtyCount: number | null; auto: boolean; lane: number; inGrid: boolean; empty: boolean; collapsed: boolean;
  approvalPending: boolean; weight: number; worktrees: SesWorktree[];
  pinned: boolean; unread: boolean; muted: boolean; status: string | null; groupId: string | null; groupName: string | null;
  /** The icon the person picked for it. */
  icon?: string | null;
  /** Not a repository but the folder of conversations without a project. */
  talks: boolean;
  /** Its sessions that run but were taken off the screen. */
  hidden: string[];
}
export interface SesSession {
  view?: SessionInfo["view"];
  id: string; projId: string; wtId: string; agent: string; name: string; model: string; shortModel: string; title: string;
  status: TabStatus; openWork?: boolean; thinking?: boolean; wakesAt?: number; age: string; /** Until when the prompt cache of an idle Claude lasts, Unix ms; only when the person wants to see it. */ cacheExpiresMs?: number; elapsed: number; /** When `elapsed` was counted, Unix ms. */ readAt?: number; slug: string; accountName: string | null;
  pinned: boolean; unread: boolean; muted: boolean; slept: boolean; sessionStatus: string | null;
  /** The title is a name given to this session, not an automatic one. */
  named?: boolean;
  /** A workflow opened it and writes to it in its terminal. */
  workflow: boolean;
  /** Its terminal is gone, but the agent of its chat still works. */
  orphan?: boolean;
  /** Its chat is in Manager mode, or its terminal has given work to other sessions. */
  manager?: boolean;
  /** The session that handed this one its task. */
  parent?: string;
  /** Why Desk took this model for that task. */
  why?: string;
  /** Agents working inside this session's chat, which have no tile of their own. */
  helpers?: SesHelper[];
  /** Its model, where Desk knows the price of it. */
  priced?: ModelRef;
  /** Cloud run metadata when this session runs in the cloud. */
  cloud?: CloudRun;
}
export interface SesHelper { id: string; name: string; task: string; status: "running" | "done" | "failed" }
export interface SesModel{ projects: SesProject[]; sessions: SesSession[] }

/** The branch rows of a project in the tree. Folders on the same branch share one row, the first folder's; an unknown branch joins none. */
export function branchRows<T extends { id: string; branch: string; missing?: boolean }>(worktrees: T[]): { wt: T; ids: Set<string> }[] {
  const rows: { wt: T; ids: Set<string> }[] = [];
  for (const wt of worktrees) {
    const same = wt.branch && !wt.missing ? rows.find((row) => !row.wt.missing && row.wt.branch === wt.branch) : undefined;
    if (same) same.ids.add(wt.id);
    else rows.push({ wt, ids: new Set([wt.id]) });
  }
  return rows;
}

/**
 * The rows of one worktree as a tree: each session followed by the ones it gave
 * work to, wherever in the project those run. `all` are the project's sessions.
 */
export function nestSessions<T extends { id: string; parent?: string }>(own: T[], all: T[]): { entry: T; depth: number }[] {
  const byId = new Map(all.map((x) => [x.id, x]));
  // A slug can be used again, so two sessions may end up naming each other: neither is then a child.
  const underParent = (x: T) => {
    const seen = new Set([x.id]);
    for (let up = x.parent ? byId.get(x.parent) : undefined; up; up = up.parent ? byId.get(up.parent) : undefined) {
      if (seen.has(up.id)) return false;
      seen.add(up.id);
    }
    return seen.size > 1;
  };
  const rows: { entry: T; depth: number }[] = [];
  const add = (entry: T, depth: number) => {
    rows.push({ entry, depth });
    for (const child of all) if (child.parent === entry.id && underParent(child)) add(child, depth + 1);
  };
  for (const entry of own) if (!underParent(entry)) add(entry, 0);
  return rows;
}

/** Whether the tree shows every session of this worktree under the one that gave it work, on another branch: its own row would be empty. */
export function allNestedElsewhere<T extends { id: string; parent?: string }>(own: T[], all: T[]): boolean {
  return own.length > 0 && !nestSessions(own, all).length;
}

/** What hangs under a session in the tree: the sessions it gave work to and the agents inside them all. */
export interface Under { count: number; waiting: number; error: number; working: number }

/**
 * The rows that show when some sessions are folded, each with what hangs under it.
 * `holds`: the row is folded and the open session is under it.
 */
export function foldedUnder<T extends { id: string; status: TabStatus; helpers?: SesHelper[] }>(
  rows: { entry: T; depth: number }[], folded: (entry: T) => boolean, open: string | null,
): { entry: T; depth: number; under: Under; shut: boolean; holds: boolean }[] {
  let hidden = Infinity;
  return rows.flatMap(({ entry, depth }, at) => {
    if (depth > hidden) return [];
    const end = rows.findIndex((row, i) => i > at && row.depth <= depth);
    const below = rows.slice(at + 1, end < 0 ? undefined : end).map((row) => row.entry);
    const helpers = [entry, ...below].flatMap((x) => x.helpers ?? []);
    const count = (status: TabStatus, helper?: SesHelper["status"]) =>
      below.filter((x) => x.status === status).length + helpers.filter((h) => h.status === helper).length;
    const under = { count: below.length + helpers.length, waiting: count("waiting"), error: count("error", "failed"), working: count("working", "running") };
    const shut = under.count > 0 && folded(entry);
    hidden = shut ? depth : Infinity;
    return [{ entry, depth, under, shut, holds: shut && below.some((x) => x.id === open) }];
  });
}

export interface SessionThreadOverride {
  /** Effective vendor brand logo id (e.g. "claude", "codex", "antigravity", "auto"). */
  brandAvatar: string;
  /** Live model label shown under the session item. */
  modelLabel: string;
  /** The model to say the price of. */
  priced?: ModelRef;
  /** Effort of the chat; shown at a session that another one gave work to. */
  effort?: string | null;
  /** Why Desk took this model for work from another session. */
  why?: string;
  /** Current chat topic when the user has not set a custom layout title. */
  title?: string;
  /** Active account id (for Claude profile display). */
  accountId?: string;
  /** Whether the chat thread is currently running a turn. */
  busy?: boolean;
  /** Live chat turn is still thinking (no output/tool blocks yet, or last block is thinking). */
  thinking?: boolean;
  /** When the answer it writes now began, Unix ms. */
  busySince?: number;
  /** Its chat waits for the person's permission; it is busy meanwhile. */
  waiting?: boolean;
  /** The last work of its chat ended with an error. */
  failed?: boolean;
  /** Whether Manager mode is on in the chat. */
  manager?: boolean;
  helpers?: SesHelper[];
}

/** Columns of the grid: as many as the person chose, else two. */
export function gridColumns(layout: Partial<Pick<Layout, "autoLayout" | "columns">> | null | undefined): number {
  return layout?.autoLayout === false ? Math.max(1, Math.min(MAX_COLUMNS, layout.columns ?? 2)) : 2;
}
export const MAX_COLUMNS = 8;

/** Sessions of a project in the order of the work tree. */
export function orderedSessions<T extends { id: string; projId: string; wtId: string; parent?: string }>(project: { id: string; worktrees: SesWorktree[] }, all: T[]): T[] {
  const own = all.filter((x) => x.projId === project.id);
  const rows = branchRows(project.worktrees).flatMap(({ ids }) => nestSessions(own.filter((x) => ids.has(x.wtId)), own).map((row) => row.entry));
  return [...new Set([...rows, ...own])];
}

export interface SesInput {
  projects: Project[];
  /** Sessions whose tile is open. */
  sessions: SessionInfo[];
  /** Sessions closed with the tile close button but still running in tmux. */
  hidden: SessionInfo[];
  states: SessionState[];
  missingFolders?: Map<string, string | null>;
  branches: Map<string, string | null>;
  dirtyCounts?: Map<string, number | null>;
  layout: Layout;
  now: number;
  accounts?: Account[];
  /** What programs in the panes report about themselves (OSC 7501), by session slug. */
  programs?: Record<string, ProgramStatus>;
  /** Live unified chat thread overrides keyed by session slug so avatars & models track the picked model. */
  threadOverrides?: Map<string, SessionThreadOverride>;
  /** Names of kept chats, by slug: a chat is in memory only once it was opened. */
  chatNames?: ReadonlyMap<string, string>;
  /** Sessions a workflow opened, by slug: their role with the workflow's name, and its project. */
  flows?: Map<string, { title: string; project: string; waiting?: boolean }>;
  /** Projects with a swarm on the list; they stay on it also when no session of theirs is open. */
  swarms?: string[];
  /** The folder where conversations without a project run. */
  chatDir?: string;
  /** Disks with worktrees: a session on one belongs to its project also while the disk is away. */
  disks?: KnownDisk[];
  /** Active/recent cloud runs shown in the tree and tiles. */
  cloudRuns?: CloudRun[];
  tr?: Tr;
}
type Tr = (text: string) => string;

/** Copies of the code that workflows and delegating sessions made and the scan of projects has not found yet. */
function newCopies(i: SesInput): Project[] {
  const known = new Set(i.projects.map((p) => normalizeProjectPath(p.path)));
  const all = [...i.sessions, ...i.hidden];
  const mainRoots = [...new Set([
    ...i.projects.filter((p) => !p.worktreeOf).map((p) => normalizeProjectPath(p.path)),
    ...all.map((s) => normalizeProjectPath(s.path)),
  ])];
  const isWorktreeOf = (child: string, root: string) =>
    child.startsWith(`${root}-worktrees/`) || child.startsWith(`${root}-worktrees\\`);
  return all.flatMap((s) => {
    const normPath = normalizeProjectPath(s.path);
    // Only a worktree Desk itself made (<project>-worktrees/…) is taken for a copy of the parent's project.
    const parent = all.find((x) => x.slug === s.parent)?.path;
    const parentRoot = parent ? rootPathOf(parent, i.projects) : undefined;
    const fromParent = parentRoot && isWorktreeOf(normPath, parentRoot) ? parentRoot : undefined;
    const fromKnown = mainRoots.find((root) => isWorktreeOf(normPath, root));
    const from = i.missingFolders?.get(s.path) ?? i.flows?.get(s.slug)?.project ?? projectOnDisk(s.path, i.disks ?? [])
      ?? fromParent ?? fromKnown;
    if (!from || normalizeProjectPath(from) === normPath || known.has(normPath)) return [];
    known.add(normPath);
    return [{ path: normPath, name: baseName(normPath), lastActiveMs: 0, isGit: true, worktreeOf: rootPathOf(from, i.projects), claudeSessions: 0 }];
  });
}

/** A hook that works or waits wins (it is live); otherwise a program's own report, then the hook's idle or exit. */
export function tabStatus(hook: SessionState | undefined, program: ProgramStatus | undefined): TabStatus {
  if (hook?.state === "working" || hook?.state === "waiting") return hook.state;
  if (program && program.status !== "idle") return program.status;
  return hook?.state === "exited" ? "finished" : "idle";
}

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

const CACHE_SHOWN_MS = 10 * 60 * 1000;

/** The last 10 minutes of Claude's prompt cache (`M:SS`), or "". */
export function claudeCacheCountdown(expiresMs: number, now: number): string {
  const leftMs = expiresMs - now;
  if (leftMs <= 0 || leftMs > CACHE_SHOWN_MS) return "";
  const totalSec = Math.ceil(leftMs / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function ageText(ms: number, tr: Tr = (text) => text): string {
  if (!Number.isFinite(ms) || ms < 0) return tr("teraz");
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 1) return tr("teraz");
  if (min < 60) return `${min} min`;
  const hrs = Math.round(min / 60);
  if (hrs > 24 * 365) return "";
  return tr("{n} godz.").replace("{n}", String(hrs));
}

/** Normalizes project paths across platforms, stripping Windows verbatim disk prefixes (`\\?\C:\`). */
export function normalizeProjectPath(path: string): string {
  const trimmed = path.trim();
  const unverbatim = /^\\\\\?\\[a-zA-Z]:/.test(trimmed) ? trimmed.slice(4) : trimmed;
  if (unverbatim === "/" || /^[a-zA-Z]:[\\/]?$/.test(unverbatim)) return unverbatim;
  return unverbatim.replace(/[\\/]+$/, "");
}

/** The project a session belongs to: the repository itself, never one of its worktrees. */
export function rootPathOf(path: string, projects: Project[]): string {
  const norm = normalizeProjectPath(path);
  const hit = projects.find((p) => normalizeProjectPath(p.path) === norm);
  return normalizeProjectPath(hit?.worktreeOf ?? hit?.path ?? norm);
}

type Titles = Record<string, string>;
/** The name the person gave this session. */
const givenTitle = (s: SessionInfo, titles: Titles) => titles[s.slug] ?? titles[storedSessionKey(s)] ?? titles[legacySessionKey(s)];

/** What a session is called in the list: the given name, the task of its flow, its chat or terminal, else its agent. */
export function sessionTitle(s: SessionInfo, titles: Titles, flow: string | undefined, override: SessionThreadOverride | undefined, tr: (key: string) => string, kept?: string): string {
  const name = override?.modelLabel || agentName(s.agent);
  const clean = (v?: string) => {
    const trimmed = v?.trim();
    return trimmed && !isPersistentLabel(trimmed) ? trimmed : "";
  };
  const chat = clean(override?.title) || (s.view === "chat" && clean(kept));
  return givenTitle(s, titles) ?? flow ?? (chat || clean(s.title) || clean(kept) || (s.instance > 0 ? `${name} #${s.instance + 1}` : name));
}

export function buildSesModel(input: SesInput): SesModel {
  const i = { ...input, projects: [...input.projects, ...newCopies(input)] };
  const tr = i.tr ?? ((text) => text);
  const hiddenProjects = new Set((i.layout.hiddenProjects ?? []).map(normalizeProjectPath));
  const inHiddenProject = (path: string) => {
    const norm = normalizeProjectPath(path);
    return [...hiddenProjects].some((root) => norm === root || norm.startsWith(`${root}/`) || norm.startsWith(`${root}\\`));
  };
  const slept = i.layout.slept ?? [];
  const sleptSlugs = new Set(slept.map((item) => item.slug));
  const liveSessions = i.sessions.filter((session) => !sleptSlugs.has(session.slug) && !inHiddenProject(session.path));
  const hiddenLive = i.hidden.filter((session) => !sleptSlugs.has(session.slug) && !inHiddenProject(session.path));
  const sleptSessions: SessionInfo[] = slept
    .filter((item) => !inHiddenProject(item.path))
    .map((item) => ({ slug: item.slug, path: item.path, agent: item.agent, instance: item.instance, account: item.account ?? undefined }));
  const all = [...liveSessions, ...hiddenLive, ...sleptSessions];
  const visible = new Set(liveSessions.map((s) => s.slug));
  const roots = new Map<string, Project>();
  for (const p of i.projects) {
    const norm = normalizeProjectPath(p.path);
    if (!p.worktreeOf && !hiddenProjects.has(norm)) roots.set(norm, { ...p, path: norm });
  }
  const wanted = new Set(i.layout.autostart.flatMap((key) => {
    const parsed = parseStoredSession(key);
    return parsed ? [rootPathOf(parsed.path, i.projects)] : [];
  }));
  for (const s of all) wanted.add(rootPathOf(s.path, i.projects));
  const activeCloud = (i.cloudRuns ?? []).filter((r) => !["cancelled", "discarded", "movedLocal"].includes(r.state.kind) && !inHiddenProject(r.projectRoot));
  for (const r of activeCloud) wanted.add(rootPathOf(r.projectRoot, i.projects));
  for (const path of i.swarms ?? []) if (!inHiddenProject(path)) wanted.add(rootPathOf(path, i.projects));
  for (const path of [...wanted]) if (hiddenProjects.has(path)) wanted.delete(path);
  const pinned = new Set(i.layout.pinned ?? []);
  const unread = new Set(i.layout.unread ?? []);
  const muted = new Set(i.layout.muted ?? []);
  const groupName = (path: string) => {
    const id = i.layout.projectGroupOf?.[path];
    return { id: id ?? null, name: i.layout.projectGroups?.find((g) => g.id === id)?.name ?? null };
  };

  // What the person arranged by hand goes before pins and names; the rest follows it.
  const placed = (order: string[] | undefined) => {
    const at = new Map((order ?? []).map((id, index) => [id, index]));
    return (id: string) => at.get(id) ?? Number.MAX_SAFE_INTEGER;
  };
  const projectPlace = placed(i.layout.projectOrder);
  const sessionPlace = placed(i.layout.sessionOrder);

  const projects: SesProject[] = [];
  [...wanted].forEach((path, idx) => {
    const root = roots.get(path) ?? ({ path, name: baseName(path), lastActiveMs: 0, isGit: false, worktreeOf: null, claudeSessions: 0 } as Project);
    const mine = all.filter((s) => rootPathOf(s.path, i.projects) === path);
    const wtPaths = [
      path,
      ...i.projects.filter((p) => p.worktreeOf && normalizeProjectPath(p.worktreeOf) === path).map((p) => normalizeProjectPath(p.path)),
      ...mine.map((s) => normalizeProjectPath(s.path)),
    ];
    const worktrees: SesWorktree[] = [...new Set(wtPaths)]
      .filter((wp) => wp === path || mine.some((s) => normalizeProjectPath(s.path) === wp))
      .map((wp) => {
        const branch = i.branches.get(wp)
          ?? mine.filter((s) => normalizeProjectPath(s.path) === wp).map((s) => i.branches.get(s.path)).find(Boolean)
          ?? "";
        const missing = i.missingFolders?.has(wp);
        const name = branch.trim() || baseName(wp) || wp;
        const label = missing ? name + " · " + tr("folder usunięty") : name;
        return { id: wp, branch, path: wp, main: wp === path, label, missing };
      });
    const first = (wt: SesWorktree) => Math.min(...mine.filter((s) => normalizeProjectPath(s.path) === wt.path).map((s) => sessionPlace(s.slug)), Number.MAX_SAFE_INTEGER);
    worktrees.sort((a, b) => first(a) - first(b));
    const live = mine.filter((s) => visible.has(s.slug));
    const mineCloud = activeCloud.filter((r) => rootPathOf(r.projectRoot, i.projects) === path);
    const laneCount = gridColumns(i.layout);
    // `lanes` keep every new session in the first column; once columns are chosen, a new project takes the next one in turn.
    const lane = Object.keys(i.layout.projectLanes ?? {}).length ? -1 : i.layout.lanes.findIndex((l) => l.some((key) => {
      const session = parseStoredSession(key);
      return Boolean(session && rootPathOf(session.path, i.projects) === path);
    }));
    const rawDirty = i.dirtyCounts?.get(path);
    const dirtyCount = typeof rawDirty === "number" ? rawDirty : null;
    const group = groupName(path);
    const talks = !!i.chatDir && normalizeProjectPath(path) === normalizeProjectPath(i.chatDir);
    projects.push({
      id: path,
      name: i.layout.titles[projectTitleKey(path)] ?? (talks ? tr("Rozmowy") : root.name),
      talks,
      hidden: hiddenLive.filter((s) => rootPathOf(s.path, i.projects) === path).map((s) => s.slug),
      hostId: "local",
      color: projectColor(root, i.layout.colors, i.layout.projectColors),
      icon: i.layout.projectIcons?.[path] ?? null,
      path,
      branch: i.branches.get(path) ?? "",
      branches: [],
      dirty: dirtyCount !== null && dirtyCount > 0,
      dirtyCount,
      auto: i.layout.autostart.includes(path),
      lane: Math.min(laneCount - 1, i.layout.projectLanes?.[path] ?? (lane >= 0 ? lane : idx % laneCount)),
      inGrid: live.length > 0 || mineCloud.length > 0,
      empty: live.length === 0 && mineCloud.length === 0,
      collapsed: false,
      approvalPending: false,
      weight: 1,
      worktrees,
      pinned: pinned.has(path),
      unread: unread.has(path) || mine.some((s) => unread.has(s.slug)),
      muted: muted.has(path),
      status: i.layout.statuses?.[path] ?? null,
      groupId: group.id,
      groupName: group.name,
    });
  });
  projects.sort((a, b) => projectPlace(a.id) - projectPlace(b.id) || Number(b.pinned) - Number(a.pinned) || (a.groupName ?? "").localeCompare(b.groupName ?? "") || a.name.localeCompare(b.name));

  const parents = new Set(liveSessions.map((s) => s.parent));
  const order = new Map(i.layout.lanes.flat().map((key, index) => [key, index]));
  const rank = (s: SessionInfo) => order.get(storedSessionKey(s)) ?? order.get(legacySessionKey(s)) ?? Number.MAX_SAFE_INTEGER;
  const sessions: SesSession[] = [...liveSessions, ...sleptSessions].sort((a, b) => sessionPlace(a.slug) - sessionPlace(b.slug) || Number(pinned.has(b.slug)) - Number(pinned.has(a.slug)) || rank(a) - rank(b)).map((s) => {
    const hook = i.states.find((x) => x.slug === s.slug);
    // The hook writes seconds, `now` is in milliseconds.
    const st = hook && { ...hook, ts: hook.ts * 1000 };
    const asleep = sleptSessions.some((item) => item.slug === s.slug);
    const override = i.threadOverrides?.get(s.slug);
    const baseStatus = asleep ? "idle" : tabStatus(st, i.programs?.[s.slug]);
    const flowWaiting = Boolean(!asleep && i.flows?.get(s.slug)?.waiting);
    const status: TabStatus = asleep ? baseStatus
      : (override?.waiting || flowWaiting) ? "waiting"
        : override?.busy ? "working"
          : override?.failed && baseStatus === "idle" ? "error" : baseStatus;
    // The terminal under a chat knows nothing of its answers: its last change is older.
    const since = (override?.busy ? override.busySince : st?.ts) ?? 0;
    const effectiveAgent = override?.brandAvatar || s.agent;
    const name = override?.modelLabel || agentName(s.agent);
    const customTitle = givenTitle(s, i.layout.titles);
    const title = sessionTitle(s, i.layout.titles, i.flows?.get(s.slug)?.title, override, tr, i.chatNames?.get(s.slug));
    const effectiveAccount = override?.accountId ?? s.account;
    return {
      ...(s.view ? { view: s.view } : {}),
      id: s.slug, slug: s.slug, projId: rootPathOf(s.path, i.projects), wtId: normalizeProjectPath(s.path), agent: effectiveAgent, name, model: s.parent && override?.effort ? `${name} · ${tr(effortLabel(override.effort))}` : name, shortModel: name,
      accountName: !override && effectiveAgent === "claude" && (i.accounts?.filter((a) => a.agent === "claude").length ?? 0) >= 2
        ? i.accounts?.find((a) => a.id === (effectiveAccount || "claude-default"))?.name ?? null
        : null,
      title, named: !!customTitle, status, orphan: s.orphan, age: asleep ? tr("uśpiona") : s.orphan ? tr("bez terminala") : st && st.ts > 0 ? ageText(i.now - st.ts, tr) : "",
      cacheExpiresMs: !asleep && i.layout.promptCacheTimer && effectiveAgent === "claude" && (status === "idle" || status === "waiting") ? st?.cacheExpiresMs ?? undefined : undefined,
      elapsed: status === "working" && since > 0 ? Math.max(0, Math.round((i.now - since) / 1000)) : 0,
      readAt: i.now,
      pinned: pinned.has(s.slug) || pinned.has(rootPathOf(s.path, i.projects)),
      unread: unread.has(s.slug) || unread.has(rootPathOf(s.path, i.projects)),
      muted: muted.has(s.slug) || muted.has(rootPathOf(s.path, i.projects)),
      slept: asleep,
      workflow: i.flows?.has(s.slug) ?? false,
      // A terminal has no Manager mode to turn on: it leads once it has given work. A chat gets a title with its first message.
      manager: override?.manager || (!override?.title && !asleep && parents.has(s.slug)),
      parent: s.parent,
      // Claude in a terminal says by its hook what its answer has left at work.
      openWork: Boolean(!asleep && hook?.background?.length),
      thinking: Boolean(!asleep && override?.thinking),
      // Always named, also when empty: a key left out would keep the old value (`sync` in sessions.logic.ts).
      wakesAt: asleep ? undefined : hook?.wakesAt,
      why: s.orphan ? tr("Terminal tej sesji się zakończył, ale agent czatu działa dalej. Możesz ją otworzyć albo zakończyć.") : override?.why,
      helpers: asleep ? undefined : override?.helpers,
      priced: override?.priced,
      sessionStatus: i.layout.statuses?.[s.slug] ?? i.layout.statuses?.[rootPathOf(s.path, i.projects)] ?? null,
    };
  });
  for (const run of activeCloud) {
    const projId = rootPathOf(run.projectRoot, i.projects);
    const model = run.model || serviceInfo(run.service).name;
    sessions.push({
      id: run.slug,
      slug: run.slug,
      projId,
      wtId: projId,
      agent: run.service === "colab" ? "claude" : run.service,
      name: model,
      model,
      shortModel: model,
      accountName: null,
      title: run.task,
      named: true,
      status: cloudRunStatus(run),
      age: timeText(run.elapsedSecs),
      elapsed: run.elapsedSecs,
      readAt: i.now,
      pinned: pinned.has(run.slug),
      unread: unread.has(run.slug),
      muted: muted.has(run.slug),
      slept: false,
      workflow: false,
      sessionStatus: null,
      cloud: run,
    });
  }
  return { projects, sessions };
}

export type PreviewKind = "page" | "md" | "img" | "csv" | "code";

const CODE_EXTS = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "rs", "py", "go", "json", "jsonc", "css",
  "toml", "yaml", "yml", "sh", "sql", "xml", "txt",
]);
const IMG_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg"]);

function extOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? "";
  const idx = name.lastIndexOf(".");
  return idx > 0 ? name.slice(idx + 1).toLowerCase() : "";
}

/** Picks a real project file for the requested preview tab, or null when the project has none. */
export function pickPreviewFile(files: readonly string[], kind: Exclude<PreviewKind, "page">): string | null {
  const regular = files.filter((f) => f && !f.endsWith("/"));
  if (kind === "md") {
    const readme = regular.find((f) => /^readme\.(md|markdown|mdx)$/i.test(f.split(/[\\/]/).pop() ?? ""));
    return readme ?? regular.find((f) => ["md", "markdown", "mdx"].includes(extOf(f))) ?? null;
  }
  if (kind === "csv") {
    return regular.find((f) => ["csv", "tsv"].includes(extOf(f))) ?? null;
  }
  if (kind === "img") {
    return regular.find((f) => IMG_EXTS.has(extOf(f))) ?? null;
  }
  return regular.find((f) => CODE_EXTS.has(extOf(f))) ?? null;
}

const PL_FOLD: Record<string, string> = {
  ą: "a", ć: "c", ę: "e", ł: "l", ń: "n", ó: "o", ś: "s", ź: "z", ż: "z",
};

/**
 * Turns user input from the "Nowy worktree" modal into the branch argument for
 * `create_session_worktree`. In `branch` mode the input is sent verbatim so the
 * Rust validator reports invalid branch names honestly.
 */
export function worktreeBranchInput(query: string, source: string): string {
  const trimmed = query.trim();
  if (!trimmed) return "";
  if (source === "branch") return trimmed;
  const ascii = trimmed
    .toLowerCase()
    .replace(/[ąćęłńóśźż]/g, (ch) => PL_FOLD[ch] ?? ch)
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 48);
  return ascii;
}

/** Computes the preview path matching `orchestrator::session_worktree_path`. `onDisk`: the project's folder on the external disk. */
export function worktreePathPreview(projectPath: string, branchInput: string, onDisk?: string | null): string {
  const cut = projectPath.replace(/[\\/]+$/, "");
  const sep = cut.includes("\\") && !cut.includes("/") ? "\\" : "/";
  const idx = Math.max(cut.lastIndexOf("/"), cut.lastIndexOf("\\"));
  const parent = idx >= 0 ? cut.slice(0, idx) : "";
  const name = idx >= 0 ? cut.slice(idx + 1) : cut;
  const trimmed = branchInput.trim();
  let group = "_";
  let slug = "nowy-worktree";
  if (trimmed.includes("/")) {
    const [g, s] = trimmed.split("/", 2);
    if (g) group = g;
    if (s) slug = s;
  } else if (trimmed) {
    slug = trimmed;
  }
  const base = onDisk ? onDisk : parent ?`${parent}${sep}${name}-worktrees` : `${name}-worktrees`;
  return `${base}${sep}session${sep}${group}${sep}${slug}`;
}

/** Selects the workflow node corresponding to the lead/worker role button in Sessions. */
export function pickRoleNodeId(
  nodes: readonly { id: string; role: string; mode: string }[],
  role: "lead" | "worker",
): string | null {
  if (nodes.length === 0) return null;
  if (role === "lead") {
    const hit = nodes.find((n) => /lider|lead|koordynator|coordinator/i.test(n.role) || /lead/i.test(n.id));
    return (hit ?? nodes[0]).id;
  }
  const worker = nodes.find((n) => n.mode === "worktree") ?? nodes.find((n, i) => i > 0);
  return (worker ?? nodes[0]).id;
}

export interface WorkflowRoleSummary {
  id: string;
  projectPath: string;
  nodes: readonly { id: string; role: string; mode: string }[];
}

export type WorkflowLoadStatus = "loading" | "ready" | "error";

export interface RoleButtonAccess {
  enabled: boolean;
  nodeId: string | null;
  reason: string;
}

export interface ProjectRoleAccess {
  hasWorkflow: boolean;
  lead: RoleButtonAccess;
  worker: RoleButtonAccess;
}

/** Computes Lead/Worker button availability for a project, with a short honest reason when disabled. */
export function resolveProjectRoleAccess(
  projectPath: string,
  workflows: readonly WorkflowRoleSummary[],
  status: WorkflowLoadStatus,
): ProjectRoleAccess {
  const disabled = (reason: string): ProjectRoleAccess => ({
    hasWorkflow: false,
    lead: { enabled: false, nodeId: null, reason },
    worker: { enabled: false, nodeId: null, reason },
  });
  if (!projectPath) return disabled("Brak aktywnego projektu.");
  if (status === "loading") return disabled("Sprawdzam workflow projektu…");
  if (status === "error") return disabled("Nie udało się wczytać workflow.");
  const normProj = normalizeProjectPath(projectPath);
  const wf = workflows.find((w) => normalizeProjectPath(w.projectPath) === normProj);
  if (!wf) return disabled("Brak workflow dla tego projektu.");
  const leadId = pickRoleNodeId(wf.nodes, "lead");
  const workerId = pickRoleNodeId(wf.nodes, "worker");
  return {
    hasWorkflow: true,
    lead: leadId
      ? { enabled: true, nodeId: leadId, reason: "" }
      : { enabled: false, nodeId: null, reason: "Workflow nie ma żadnych kroków." },
    worker: workerId
      ? { enabled: true, nodeId: workerId, reason: "" }
      : { enabled: false, nodeId: null, reason: "Workflow nie ma żadnych kroków." },
  };
}
