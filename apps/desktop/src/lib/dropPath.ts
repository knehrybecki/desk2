import { isMac } from "./platform";

export type DropShell = "posix" | "powershell" | "cmd";

const POSIX_SAFE_RE = /^[a-zA-Z0-9._/:@+=-]+$/;
const PS_SAFE_RE = /^[a-zA-Z0-9._\\/:+-]+$/;
const CMD_SAFE_RE = /^[a-zA-Z0-9._\\/:@+=-]+$/;
// Reject ASCII C0/DEL (0x00-0x1f, 0x7f) and C1 controls (0x80-0x9f, incl. NEL, CSI, OSC).
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f]/;
// PowerShell treats Unicode single quotation marks (U+2018-U+201B) as string delimiters.
const PS_SMART_QUOTE_RE = /[\u2018-\u201b]/;
// Characters cmd.exe interprets even inside quotes or that can break quoting/expansion.
const CMD_UNSAFE_RE = /[\^&|<>%"]/;

function isWindowsPlatform(mac: boolean): boolean {
  if (mac) return false;
  if (typeof navigator === "undefined") return false;
  return /win/i.test(navigator.platform);
}

/**
 * Desk inserts dropped file paths via the macOS drag pasteboard.
 * On Windows/Linux `dragDropEnabled` stays false so tile dragging works,
 * and webviews do not expose local paths for dropped files.
 */
export function isDropPathSupported(mac: boolean = isMac()): boolean {
  return mac;
}

/** Default shell used when quoting dropped paths (Windows sessions run PowerShell via env.rs). */
export function defaultDropShell(mac: boolean = isMac()): DropShell {
  return isWindowsPlatform(mac) ? "powershell" : "posix";
}

function resolveShell(shellOrWindows: DropShell | boolean): DropShell {
  if (typeof shellOrWindows === "boolean") {
    return shellOrWindows ? "powershell" : "posix";
  }
  return shellOrWindows;
}

/** Returns why a path must be refused before quoting for `shell`, or null when safe. */
export function rejectDroppedPathReason(
  path: string,
  shellOrWindows: DropShell | boolean = defaultDropShell(),
): "control" | "ps-quote" | "cmd-meta" | null {
  if (CONTROL_CHAR_RE.test(path)) return "control";
  const shell = resolveShell(shellOrWindows);
  if (shell === "powershell" && PS_SMART_QUOTE_RE.test(path)) return "ps-quote";
  if (shell === "cmd" && CMD_UNSAFE_RE.test(path)) return "cmd-meta";
  return null;
}

/**
 * Quotes a single path for pasting into a shell prompt (no trailing newline).
 * Throws when the path contains control characters, PowerShell typographic quotes,
 * or unsafe cmd.exe metacharacters.
 */
export function quoteDroppedPath(
  path: string,
  shellOrWindows: DropShell | boolean = defaultDropShell(),
): string {
  const shell = resolveShell(shellOrWindows);
  const reason = rejectDroppedPathReason(path, shell);
  if (reason === "control") {
    throw new Error("Path contains control characters");
  }
  if (reason === "ps-quote") {
    throw new Error("Path contains typographic quotes unsafe for PowerShell");
  }
  if (reason === "cmd-meta") {
    throw new Error("Path contains characters unsafe for cmd.exe");
  }
  if (shell === "powershell") {
    if (PS_SAFE_RE.test(path)) return path;
    return `'${path.replace(/'/g, "''")}'`;
  }
  if (shell === "cmd") {
    if (CMD_SAFE_RE.test(path)) return path;
    return `"${path}"`;
  }
  if (POSIX_SAFE_RE.test(path)) return path;
  return `'${path.replace(/'/g, "'\\''")}'`;
}

export interface PreparedDroppedPaths {
  text: string;
  quoted: string[];
  rejected: string[];
}

/**
 * Validates and quotes dropped filesystem paths without executing Enter.
 * Any path containing control characters (or unsafe cmd.exe metacharacters) is skipped
 * and returned in `rejected` so callers can inform the user honestly.
 */
export function prepareDroppedPaths(
  paths: readonly string[],
  shellOrWindows: DropShell | boolean = defaultDropShell(),
): PreparedDroppedPaths {
  const shell = resolveShell(shellOrWindows);
  const quoted: string[] = [];
  const rejected: string[] = [];
  for (const raw of paths) {
    if (raw.length === 0) continue;
    // Check control characters before trimming so leading/trailing CR/LF/ESC/TAB cannot slip through.
    if (rejectDroppedPathReason(raw, shell) !== null) {
      rejected.push(raw);
      continue;
    }
    const cleaned = raw.trim();
    if (!cleaned) continue;
    quoted.push(quoteDroppedPath(cleaned, shell));
  }
  return {
    text: quoted.length === 0 ? "" : `${quoted.join(" ")} `,
    quoted,
    rejected,
  };
}

/** Formats safe dropped filesystem paths for insertion into a terminal without executing Enter. */
export function formatDroppedPaths(
  paths: readonly string[],
  shellOrWindows: DropShell | boolean = defaultDropShell(),
): string {
  return prepareDroppedPaths(paths, shellOrWindows).text;
}

/** True when a DragEvent carries filesystem files (ignores plain text or tile drags). */
export function hasFileDrag(dataTransfer: Pick<DataTransfer, "types"> | null | undefined): boolean {
  if (!dataTransfer?.types) return false;
  return Array.from(dataTransfer.types).includes("Files");
}

/**
 * Prefers native drag pasteboard paths from Rust, falling back to File.path if exposed by the webview.
 * Preserves raw non-empty strings so control characters are detected and rejected by prepareDroppedPaths.
 */
export function resolveDroppedPaths(
  nativePaths: readonly string[],
  files: ArrayLike<{ path?: string }> | null | undefined,
): string[] {
  const fromNative = nativePaths.filter((p) => p.length > 0 && (CONTROL_CHAR_RE.test(p) || p.trim().length > 0));
  if (fromNative.length > 0) return fromNative;
  if (!files) return [];
  const out: string[] = [];
  for (let i = 0; i < files.length; i++) {
    const p = files[i]?.path;
    if (typeof p === "string" && p.length > 0 && (CONTROL_CHAR_RE.test(p) || p.trim().length > 0)) {
      out.push(p);
    }
  }
  return out;
}
