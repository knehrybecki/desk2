import type {
  AgentInfo,
  CheckRollupItem,
  DiffFile,
  GhError,
  PrCheck,
  ReviewStatusFile,
  SessionInfo,
} from "@desk2/protocol";

export interface SplitPath {
  name: string;
  dir: string;
}

export interface FileDiffTotals {
  added: number;
  deleted: number;
  addRatio: number;
  byPath: Map<string, { added: number; deleted: number }>;
}

export type CheckOutcome = "pass" | "fail" | "pending";

export interface RollupSummary {
  passed: number;
  failed: number;
  pending: number;
  total: number;
}

export interface ReviewNote {
  /** Pull request the comment is about; empty for local changes. */
  pr?: number | null;
  file: string;
  id: string;
  line: number;
  text: string;
  sent: boolean;
  removed?: boolean;
  code?: string;
}

export function splitPath(path: string): SplitPath {
  const idx = path.lastIndexOf("/");
  if (idx < 0) return { name: path, dir: "" };
  return { name: path.slice(idx + 1), dir: path.slice(0, idx) };
}

export function fileTone(flag: string): string {
  if (flag === "A" || flag === "?") return "t-emerald";
  if (flag === "D" || flag === "U") return "t-rose";
  return "t-accent";
}

export const DIFF_FLAG: Record<DiffFile["status"], string> = { added: "A", deleted: "D", renamed: "R", copied: "C", typeChanged: "T", modified: "M" };

/** The path as the system writes it: git always answers with `/`. */
export function absolutePath(root: string, file: string): string {
  const windows = /^([a-z]:|\\\\)/i.test(root);
  const base = root.replace(windows ? /[\\/]+$/ : /\/+$/, "");
  return windows ? `${base}\\${file.replace(/\//g, "\\")}` : `${base}/${file}`;
}

/** Only tracked, non-conflicted files can be discarded via `git checkout --`. */
export function canDiscard(file: ReviewStatusFile): boolean {
  return !file.untracked && !file.conflicted;
}

/** Computes aggregate + per-file line counts across both unstaged and staged diffs. */
export function buildDiffTotals(unstaged: DiffFile[], staged: DiffFile[]): FileDiffTotals {
  const byPath = new Map<string, { added: number; deleted: number }>();
  let added = 0;
  let deleted = 0;
  for (const d of [...unstaged, ...staged]) {
    const prev = byPath.get(d.path) ?? { added: 0, deleted: 0 };
    byPath.set(d.path, { added: prev.added + d.added, deleted: prev.deleted + d.removed });
    added += d.added;
    deleted += d.removed;
  }
  const total = added + deleted;
  return {
    added,
    deleted,
    addRatio: total > 0 ? Math.round((100 * added) / total) : 50,
    byPath,
  };
}

/** Recognizes a structured GhError serialized by Tauri commands. */
export function parseGhError(err: unknown): GhError {
  if (typeof err === "object" && err !== null && "kind" in err) {
    const rec = err as { kind?: unknown; message?: unknown };
    const kind = rec.kind;
    if (kind === "missing" || kind === "notAuthenticated" || kind === "commandFailed" || kind === "invalidJson") {
      return { kind, message: String(rec.message ?? "") };
    }
  }
  return { kind: "commandFailed", message: String(err) };
}

/** Classifies a single `gh pr checks` item into pass / fail / pending. */
export function summarizeCheck(check: PrCheck): CheckOutcome {
  const bucket = (check.bucket ?? "").toLowerCase();
  if (bucket === "pass" || bucket === "skipping") return "pass";
  if (bucket === "fail" || bucket === "cancel") return "fail";
  if (bucket === "pending") return "pending";

  const state = check.state.toUpperCase();
  if (state === "SUCCESS" || state === "SKIPPED" || state === "NEUTRAL") return "pass";
  if (state === "FAILURE" || state === "ERROR" || state === "CANCELLED" || state === "TIMED_OUT" || state === "ACTION_REQUIRED") {
    return "fail";
  }
  return "pending";
}

/** Summarizes a PullRequest's `statusCheckRollup` array. */
export function summarizeRollup(rollup: CheckRollupItem[]): RollupSummary {
  let passed = 0;
  let failed = 0;
  let pending = 0;
  for (const item of rollup) {
    const val = (item.conclusion ?? item.state ?? item.status ?? "").toUpperCase();
    if (val === "SUCCESS" || val === "SKIPPED" || val === "NEUTRAL") passed += 1;
    else if (val === "FAILURE" || val === "ERROR" || val === "CANCELLED" || val === "TIMED_OUT" || val === "ACTION_REQUIRED") {
      failed += 1;
    } else {
      pending += 1;
    }
  }
  return { passed, failed, pending, total: rollup.length };
}

/** Formats an ISO commit timestamp into a compact relative label. */
export function formatRelativeDate(iso: string, lang: "pl" | "en", nowMs: number): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diffMin = Math.max(0, Math.floor((nowMs - ts) / 60_000));
  if (diffMin < 1) return lang === "pl" ? "teraz" : "now";
  if (diffMin < 60) return lang === "pl" ? `${diffMin} min temu` : `${diffMin}m ago`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return lang === "pl" ? `${diffH} godz. temu` : `${diffH}h ago`;
  const diffD = Math.floor(diffH / 24);
  if (diffD === 1) return lang === "pl" ? "wczoraj" : "yesterday";
  return lang === "pl" ? `${diffD} dni temu` : `${diffD}d ago`;
}

/** Built-in coding agents from agents.rs (excludes `shell` and project `run` commands). */
export const BUILTIN_CODING_AGENTS: ReadonlySet<string> = new Set([
  "claude",
  "codex",
  "gemini",
  "agy",
  "antigravity",
  "opencode",
  "aider",
  "cursor",
]);

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/g;
const CONTROL_CHARS_EXCEPT_NL_RE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;

/** Returns true only for coding agents (known built-ins or configured custom agents with a command), never shell/run. */
export function isCodingAgent(
  agent: string,
  agents: readonly Pick<AgentInfo, "id" | "command">[] = [],
): boolean {
  const id = agent.trim();
  const lower = id.toLowerCase();
  if (!lower || lower === "shell" || lower === "run") return false;
  if (BUILTIN_CODING_AGENTS.has(lower)) return true;
  return agents.some((a) => {
    const aId = a.id.trim();
    const aLower = aId.toLowerCase();
    if (!aLower || aLower === "shell" || aLower === "run") return false;
    return aId === id && a.command.trim().length > 0;
  });
}

/** Resolve only the selected agent, even when other agents share its folder. */
export function findAgentSessionForProject(
  sessions: readonly SessionInfo[],
  projectPath: string,
  activeSlug: string | null,
  agents: readonly Pick<AgentInfo, "id" | "command">[] = [],
): SessionInfo | null {
  if (!projectPath || !activeSlug) return null;
  return sessions.find((session) =>
    session.slug === activeSlug && session.path === projectPath && isCodingAgent(session.agent, agents),
  ) ?? null;
}

/** Strips control characters (C0, DEL, C1) except newline; normalizes CRLF to LF first. */
export function sanitizeNoteText(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(CONTROL_CHARS_EXCEPT_NL_RE, "");
}

/** Strips newlines and all control characters (C0, DEL, C1) from a file path. */
export function sanitizeFilePath(path: string): string {
  return path.replace(CONTROL_CHARS_RE, "");
}

/** Builds a sanitized plain-text review prompt for sending notes to an active agent session. */
export function formatNotesForAgent(notes: ReviewNote[]): string {
  if (!notes.length) return "";
  return notes
    .map((n) => {
      const excerpt = n.code === undefined ? "" : ` [${n.removed ? "-" : " "}${sanitizeNoteText(n.code).slice(0, 240)}]`;
      return `- ${n.pr ? `PR #${n.pr} ` : ""}${sanitizeFilePath(n.file)}:${n.line}${excerpt} — ${sanitizeNoteText(n.text)}`;
    })
    .join("\n");
}

export function repoUndoShortcut(event: KeyboardEvent): boolean {
  const target = event.target as HTMLElement | null;
  return !event.defaultPrevented && !event.repeat && !event.isComposing
    && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.code === "KeyZ"
    && !target?.closest?.("input,textarea,select,[contenteditable]:not([contenteditable=false]),.xterm");
}
