import { invoke } from "@tauri-apps/api/core";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export interface CleanupSessionInput {
  slug: string;
  title: string;
  projectPath: string;
  projectName: string;
  worktreePath?: string | null;
  branch?: string | null;
  status: string;
  waitingForApproval?: boolean;
  idleMinutes: number;
  isManager?: boolean;
  pinned?: boolean;
}

export interface CleanupSwarmInput {
  id: string;
  title: string;
  projectPath: string;
  projectName: string;
  finished: boolean;
  idleMinutes: number;
}

export interface CleanupPreviewRequest {
  sessions: CleanupSessionInput[];
  swarms: CleanupSwarmInput[];
  activeSlug?: string | null;
  minIdleMinutes: number;
  keepLastPerProject: boolean;
}

export interface ReadySession {
  slug: string;
  title: string;
  projectPath: string;
  projectName: string;
  worktreePath?: string | null;
  branch?: string | null;
  idleMinutes: number;
  reason: string;
}

export interface KeptSession {
  slug: string;
  title: string;
  projectPath: string;
  projectName: string;
  worktreePath?: string | null;
  branch?: string | null;
  reason: string;
  tone: "amber" | "emerald" | "muted" | string;
}

export interface StaleSwarm {
  id: string;
  title: string;
  projectPath: string;
  projectName: string;
  idleMinutes: number;
}

export interface StaleBackground {
  chatId: string;
  names: string[];
}

export interface CleanupPreview {
  ready: ReadySession[];
  kept: KeptSession[];
  staleSwarms: StaleSwarm[];
  staleBg: StaleBackground[];
}

export interface CleanupRunRequest extends CleanupPreviewRequest {
  selectedSlugs: string[];
  selectedSwarms: string[];
  clearStaleBg: boolean;
}

export interface CleanupRunResult {
  closedSlugs: string[];
  archivedSwarms: string[];
  clearedBgChats: string[];
  skipped: KeptSession[];
  removedWorktrees: string[];
}

export type AutoCleanupIdleMinutes = 30 | 120 | 360;

export interface AutoCleanupPrefs {
  enabled: boolean;
  idleMinutes: AutoCleanupIdleMinutes;
  keepLastPerProject: boolean;
}

const PREFS_KEY = "desk.sessions.autoCleanup";
const HIDDEN_SWARMS_KEY = "desk.sessions.hiddenSwarms";

export function loadHiddenSwarms(): Set<string> {
  try {
    const raw = localStorage.getItem(HIDDEN_SWARMS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((x): x is string => typeof x === "string")) : new Set();
  } catch {
    return new Set();
  }
}

export function hideSwarmId(id: string): void {
  const next = loadHiddenSwarms();
  next.add(id);
  try {
    localStorage.setItem(HIDDEN_SWARMS_KEY, JSON.stringify([...next]));
  } catch {
    // Ignore storage errors.
  }
}

export const DEFAULT_AUTO_CLEANUP_PREFS: AutoCleanupPrefs = {
  enabled: false,
  idleMinutes: 120,
  keepLastPerProject: true,
};

export function loadAutoCleanupPrefs(): AutoCleanupPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_AUTO_CLEANUP_PREFS };
    const parsed = JSON.parse(raw) as Partial<AutoCleanupPrefs>;
    const idle: AutoCleanupIdleMinutes =
      parsed.idleMinutes === 30 || parsed.idleMinutes === 120 || parsed.idleMinutes === 360
        ? parsed.idleMinutes
        : DEFAULT_AUTO_CLEANUP_PREFS.idleMinutes;
    return {
      enabled: Boolean(parsed.enabled),
      idleMinutes: idle,
      keepLastPerProject:
        typeof parsed.keepLastPerProject === "boolean"
          ? parsed.keepLastPerProject
          : DEFAULT_AUTO_CLEANUP_PREFS.keepLastPerProject,
    };
  } catch {
    return { ...DEFAULT_AUTO_CLEANUP_PREFS };
  }
}

export function saveAutoCleanupPrefs(prefs: AutoCleanupPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

const WORKING = new Set(["working", "thinking", "running", "background"]);

/** Local deterministic fallback used outside Tauri (web preview and Vitest). */
export function computeLocalCleanupPreview(req: CleanupPreviewRequest): CleanupPreview {
  const ready: ReadySession[] = [];
  const kept: KeptSession[] = [];

  for (const s of req.sessions) {
    const keep = (reason: string, tone: KeptSession["tone"]) =>
      kept.push({
        slug: s.slug,
        title: s.title,
        projectPath: s.projectPath,
        projectName: s.projectName,
        worktreePath: s.worktreePath,
        branch: s.branch,
        reason,
        tone,
      });

    if (req.activeSlug && req.activeSlug === s.slug) {
      keep("Aktywna", "emerald");
      continue;
    }
    if (s.pinned) {
      keep("Przypięta", "muted");
      continue;
    }
    if (s.waitingForApproval) {
      keep("Czeka na zgodę", "amber");
      continue;
    }
    if (WORKING.has(s.status)) {
      keep("Pracuje", "emerald");
      continue;
    }
    if (s.idleMinutes < req.minIdleMinutes) {
      keep("Niedawno aktywna", "muted");
      continue;
    }
    ready.push({
      slug: s.slug,
      title: s.title,
      projectPath: s.projectPath,
      projectName: s.projectName,
      worktreePath: s.worktreePath,
      branch: s.branch,
      idleMinutes: s.idleMinutes,
      reason: s.worktreePath && s.worktreePath !== s.projectPath ? "Czysty, scalony worktree" : "Czyste drzewo",
    });
  }

  if (req.keepLastPerProject) {
    const keptPerProj = new Map<string, number>();
    for (const k of kept) keptPerProj.set(k.projectPath, (keptPerProj.get(k.projectPath) ?? 0) + 1);
    const byProj = new Map<string, number[]>();
    ready.forEach((r, idx) => {
      const list = byProj.get(r.projectPath) ?? [];
      list.push(idx);
      byProj.set(r.projectPath, list);
    });
    const toMove: number[] = [];
    for (const [proj, indices] of byProj.entries()) {
      if ((keptPerProj.get(proj) ?? 0) === 0 && indices.length > 0) {
        let newest = indices[0];
        for (const i of indices) {
          if (ready[i].idleMinutes < ready[newest].idleMinutes) newest = i;
        }
        toMove.push(newest);
      }
    }
    toMove.sort((a, b) => b - a);
    for (const idx of toMove) {
      const [r] = ready.splice(idx, 1);
      kept.push({
        slug: r.slug,
        title: r.title,
        projectPath: r.projectPath,
        projectName: r.projectName,
        worktreePath: r.worktreePath,
        branch: r.branch,
        reason: "Ostatnia sesja projektu",
        tone: "muted",
      });
    }
  }

  const staleSwarms: StaleSwarm[] = req.swarms
    .filter((sw) => sw.finished && sw.idleMinutes >= req.minIdleMinutes)
    .map((sw) => ({
      id: sw.id,
      title: sw.title,
      projectPath: sw.projectPath,
      projectName: sw.projectName,
      idleMinutes: sw.idleMinutes,
    }));

  return { ready, kept, staleSwarms, staleBg: [] };
}

export async function previewSessionCleanup(request: CleanupPreviewRequest): Promise<CleanupPreview> {
  if (isTauriRuntime()) {
    return invoke<CleanupPreview>("sessions_cleanup_preview", { request });
  }
  return computeLocalCleanupPreview(request);
}

export async function runSessionCleanup(request: CleanupRunRequest): Promise<CleanupRunResult> {
  if (isTauriRuntime()) {
    return invoke<CleanupRunResult>("sessions_cleanup_run", { request });
  }
  const preview = computeLocalCleanupPreview(request);
  const selected = new Set(request.selectedSlugs);
  const selectedSwarms = new Set(request.selectedSwarms);
  return {
    closedSlugs: preview.ready.filter((r) => selected.has(r.slug)).map((r) => r.slug),
    archivedSwarms: preview.staleSwarms.filter((sw) => selectedSwarms.has(sw.id)).map((sw) => sw.id),
    clearedBgChats: [],
    skipped: preview.kept,
    removedWorktrees: [],
  };
}
