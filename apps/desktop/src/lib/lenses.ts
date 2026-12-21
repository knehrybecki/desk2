/** Command lenses: native views of finished shell output. The PTY bytes stay unchanged. */

export interface LensBadge {
  text: string;
  tone: string;
}

export interface LensTreeItem {
  label: string;
  detail: string;
  tone: string;
  children: LensTreeItem[];
}

export interface LensView {
  id: string;
  kind: string;
  title: string;
  badges: LensBadge[];
  columns: string[];
  rows: string[][];
  tree: LensTreeItem[];
  raw: string;
}

const MAX_OUTPUT = 1_048_576;
const IDLE_MS = 450;

export function lensesActive(
  layout: { lenses?: boolean; lensesOff?: string[] } | null | undefined,
  slug: string,
): boolean {
  if (layout?.lenses === false) return false;
  return !(layout?.lensesOff ?? []).includes(slug);
}

export function looksLikePrompt(line: string): boolean {
  const t = line.replace(/\s+$/u, "");
  if (!t) return false;
  return /[%#$>❯]\s*$/u.test(t);
}

/** Visible command output between the echoed command and the next prompt, or null when unsure. */
export function extractCommandOutput(lines: string[], command: string): string | null {
  let end = lines.length - 1;
  while (end >= 0 && lines[end]!.trim() === "") end -= 1;
  if (end < 1 || !looksLikePrompt(lines[end]!)) return null;
  let cmdAt = -1;
  for (let i = end - 1; i >= 0; i -= 1) {
    const line = lines[i]!;
    if (line.includes(command)) {
      cmdAt = i;
      break;
    }
    if (looksLikePrompt(line)) break;
  }
  if (cmdAt < 0) return null;
  return lines.slice(cmdAt + 1, end).join("\n");
}

function interactiveChunk(text: string): boolean {
  return (
    text.includes("\x1b[?1049h") ||
    text.includes("\x1b[?47h") ||
    text.includes("\x1b[?1047h") ||
    text.includes("\x1b[6n")
  );
}

function mouseEnable(text: string): boolean {
  return text.includes("\x1b[?1000h") || text.includes("\x1b[?1002h");
}

function mouseDisable(text: string): boolean {
  return text.includes("\x1b[?1000l") || text.includes("\x1b[?1002l");
}

/**
 * Tracks a typed command from terminal input and decides when its output is
 * complete. Untrusted input (history, completion, arrows) never starts a lens.
 */
export class LensTracker {
  typed = "";
  trusted = true;
  command: string | null = null;
  captured = "";
  interactive = false;
  mouse = false;
  mouseAtStart = false;
  idleMs = IDLE_MS;

  input(data: string): void {
    if (this.command) {
      this.interactive = true;
      this.command = null;
      this.captured = "";
      return;
    }
    if (data.includes("\x1b")) this.trusted = false;
    for (const ch of data) {
      if (ch === "\r" || ch === "\n") this.submit();
      else if (ch === "\x7f" || ch === "\b") this.typed = this.typed.slice(0, -1);
      else if (ch === "\x03" || ch === "\x15") {
        this.typed = "";
        this.trusted = true;
      } else if (ch < " ") this.trusted = false;
      else this.typed += ch;
    }
  }

  output(chunk: string): void {
    if (mouseEnable(chunk)) this.mouse = true;
    if (mouseDisable(chunk)) this.mouse = false;
    if (!this.command) return;
    this.captured += chunk;
    if (this.captured.length > MAX_OUTPUT || interactiveChunk(chunk)) this.interactive = true;
    if (mouseEnable(chunk) && !this.mouseAtStart) this.interactive = true;
  }

  /** True when the visible buffer ends with a prompt, so the command may have finished. */
  promptBack(visibleLines: string[]): boolean {
    let end = visibleLines.length - 1;
    while (end >= 0 && visibleLines[end]!.trim() === "") end -= 1;
    return end >= 0 && looksLikePrompt(visibleLines[end]!);
  }

  /** Returns the command and visible output when the lens may run; otherwise null. */
  complete(visibleLines: string[]): { command: string; output: string } | null {
    const command = this.command;
    const interactive = this.interactive;
    this.command = null;
    this.captured = "";
    this.interactive = false;
    if (!command || interactive) return null;
    const output = extractCommandOutput(visibleLines, command);
    if (output === null) return null;
    return { command, output };
  }

  get running(): boolean {
    return this.command !== null;
  }

  private submit(): void {
    const line = this.typed.trim();
    const ok = this.trusted && line.length > 0;
    this.typed = "";
    this.trusted = true;
    if (!ok) return;
    this.command = line;
    this.captured = "";
    this.interactive = false;
    this.mouseAtStart = this.mouse;
  }
}
