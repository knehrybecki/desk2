import type { SessionInfo } from "@desk2/protocol";

type LiveSession = Pick<SessionInfo, "path"> & Partial<Pick<SessionInfo, "agent" | "instance" | "account">>;

function normalizeSessionPath(path: string): string {
  const trimmed = path.trim();
  if (trimmed === "/" || /^[a-zA-Z]:[\\/]?$/.test(trimmed)) return trimmed;
  return trimmed.replace(/[\\/]+$/, "");
}

/**
 * Selects unique autostart project paths that do not already have a running session.
 */
export function selectAutostartPaths(
  autostart: readonly string[],
  runningSessions: readonly Pick<SessionInfo, "path">[],
): string[] {
  const running = new Set(runningSessions.map((s) => normalizeSessionPath(s.path)));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of autostart) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const norm = normalizeSessionPath(trimmed);
    if (seen.has(norm) || running.has(norm)) continue;
    seen.add(norm);
    out.push(trimmed);
  }
  return out;
}

export interface AutostartRunOptions {
  queue: readonly string[];
  listSessions: () => Promise<readonly LiveSession[]>;
  openSession: (path: string) => Promise<unknown>;
  isRunning?: (key: string, live: readonly LiveSession[]) => boolean;
  isLocked: () => boolean;
  onPausedByLock?: (remaining: string[]) => void;
  onError?: (path: string, err: unknown) => void;
  onAfterBatch?: () => Promise<void> | void;
}

/**
 * Runs the autostart queue sequentially, re-reading live sessions right before
 * each launch so sessions opened mid-startup (even with another agent or instance)
 * are never duplicated. Returns any unstarted paths remaining if paused by lock
 * or stopped because live sessions could not be queried.
 */
export async function runAutostartQueue(opts: AutostartRunOptions): Promise<string[]> {
  const remaining = selectAutostartPaths(opts.queue, []);
  let launchedAny = false;
  try {
    while (remaining.length > 0) {
      if (opts.isLocked()) {
        opts.onPausedByLock?.([...remaining]);
        return remaining;
      }
      let live: readonly LiveSession[];
      try {
        live = await opts.listSessions();
      } catch (err) {
        opts.onError?.(remaining[0], err);
        return remaining;
      }
      if (opts.isLocked()) {
        opts.onPausedByLock?.([...remaining]);
        return remaining;
      }
      const nextPath = remaining[0];
      if (opts.isRunning?.(nextPath, live) ?? (selectAutostartPaths([nextPath], live).length === 0)) {
        remaining.shift();
        continue;
      }
      try {
        await opts.openSession(nextPath);
        remaining.shift();
        launchedAny = true;
      } catch (err) {
        if (opts.isLocked()) {
          opts.onPausedByLock?.([...remaining]);
          return remaining;
        }
        remaining.shift();
        opts.onError?.(nextPath, err);
      }
    }
    return [];
  } finally {
    if (launchedAny) {
      await opts.onAfterBatch?.();
    }
  }
}

export interface AutostartSchedulerOptions {
  listSessions: () => Promise<readonly LiveSession[]>;
  openSession: (path: string) => Promise<unknown>;
  isRunning?: (key: string, live: readonly LiveSession[]) => boolean;
  isLocked: () => boolean;
  onPausedByLock?: (remaining: string[]) => void;
  onError?: (path: string, err: unknown) => void;
  onAfterBatch?: () => Promise<void> | void;
}

/**
 * Coordinates sequential autostart batches across lock/unlock transitions so an
 * unlock occurring while `onAfterBatch` is still awaited immediately resumes the
 * remaining queue instead of stranding entries until the next lock/unlock cycle.
 */
export function createAutostartScheduler(opts: AutostartSchedulerOptions) {
  let queue: string[] | null = null;
  let running = false;
  let pausedByLock = false;
  let resumeRequested = false;

  return {
    init(paths: readonly string[]) {
      if (queue === null) {
        queue = selectAutostartPaths(paths, []);
      }
    },
    get remaining(): readonly string[] {
      return queue ?? [];
    },
    get isRunning(): boolean {
      return running;
    },
    async kick(): Promise<void> {
      const currentQueue = queue;
      if (!currentQueue || currentQueue.length === 0 || opts.isLocked()) return;
      if (running) {
        // Remember an unlock that arrived while the previous batch was finishing.
        resumeRequested = true;
        return;
      }
      running = true;
      pausedByLock = false;
      resumeRequested = false;
      let active: string[] = currentQueue;
      try {
        while (active.length > 0 && !opts.isLocked()) {
          pausedByLock = false;
          resumeRequested = false;
          try {
            const next = await runAutostartQueue({
              queue: active,
              listSessions: opts.listSessions,
              openSession: opts.openSession,
              isRunning: opts.isRunning,
              isLocked: opts.isLocked,
              onPausedByLock: (rem) => {
                active = [...rem];
                queue = active;
                pausedByLock = true;
                opts.onPausedByLock?.(rem);
              },
              onError: opts.onError,
              onAfterBatch: opts.onAfterBatch,
            });
            active = next;
            queue = next;
          } catch (err) {
            // Preserve the queue captured by onPausedByLock if onAfterBatch rejects.
            if (!pausedByLock) throw err;
          }
          if (!pausedByLock || (!resumeRequested && opts.isLocked())) {
            break;
          }
        }
      } finally {
        running = false;
        resumeRequested = false;
      }
    },
  };
}
