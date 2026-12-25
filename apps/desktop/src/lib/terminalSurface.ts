/** Visible terminals keep this many rows of history in xterm. */
export const FULL_SCROLLBACK = 10_000;
/** Hidden terminals keep a short tail; full history returns from tmux capture. */
export const BACKGROUND_SCROLLBACK = 200;

export interface PaneRestore {
  ansi: string;
  cursorX: number;
  cursorY: number;
  cols: number;
  rows: number;
  alternate: boolean;
}

export interface TerminalSink {
  rows: number;
  write(data: string | Uint8Array, callback?: () => void): void;
  refresh(start: number, end: number): void;
  reset(): void;
  setScrollback(rows: number): void;
  setCursorBlink(on: boolean): void;
}

export interface TerminalSurfaceOptions {
  capture?: () => Promise<PaneRestore | null>;
  /**
   * Nobody else can redraw this terminal (a session without tmux): it keeps its history while hidden
   * and only gets what came meanwhile. Replaying the session's whole output would repeat all it ever
   * did, also its writes to the clipboard.
   */
  keepHistory?: boolean;
}

/** A hidden terminal that keeps its history takes in what came once there is this much of it, so showing it stays quick. */
export const HIDDEN_BYTES = 64 * 1024;
/**
 * Maximum fallback bytes retained while a tmux-backed terminal is hidden.
 * Full history is restored via `tmux capture-pane` on show, so unbounded buffering
 * in hidden tabs would only waste WebView memory.
 */
export const HIDDEN_FALLBACK_BYTES = 128 * 1024;

/** Capture text uses LF; xterm needs CRLF, a reset of attributes and the saved cursor. */
export function paneRestorePayload(restore: PaneRestore): string {
  const body = restore.ansi.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n");
  const row = Math.max(0, restore.cursorY) + 1;
  const col = Math.max(0, restore.cursorX) + 1;
  return `${body}\x1b[0m\x1b[${row};${col}H`;
}

function concatChunks(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Gates xterm writes on visibility. Hidden tabs buffer PTY bytes and keep a
 * short scrollback; showing the tab restores history and paints once.
 */
export class TerminalSurface {
  private visible = true;
  private everHidden = false;
  private showing = false;
  private hiddenChunks: Uint8Array[] = [];
  private hiddenByteCount = 0;
  private duringShow: Uint8Array[] = [];
  private duringShowByteCount = 0;

  constructor(
    private readonly sink: TerminalSink,
    private readonly options: TerminalSurfaceOptions = {},
  ) {}

  get pendingBytes(): number {
    return this.hiddenByteCount + this.duringShowByteCount;
  }

  get isVisible(): boolean {
    return this.visible;
  }

  private pushHidden(data: Uint8Array): void {
    if (!this.options.keepHistory && data.byteLength >= HIDDEN_FALLBACK_BYTES) {
      const tail = data.subarray(data.byteLength - HIDDEN_FALLBACK_BYTES);
      this.hiddenChunks = [tail];
      this.hiddenByteCount = tail.byteLength;
      return;
    }
    this.hiddenChunks.push(data);
    this.hiddenByteCount += data.byteLength;
    if (this.options.keepHistory) {
      if (this.hiddenByteCount >= HIDDEN_BYTES) {
        this.flush(this.hiddenChunks);
        this.hiddenChunks = [];
        this.hiddenByteCount = 0;
      }
      return;
    }
    while (this.hiddenByteCount > HIDDEN_FALLBACK_BYTES && this.hiddenChunks.length > 1) {
      const dropped = this.hiddenChunks.shift()!;
      this.hiddenByteCount -= dropped.byteLength;
    }
  }

  push(data: Uint8Array): void {
    if (data.length === 0) return;
    if (this.showing) {
      this.duringShow.push(data);
      this.duringShowByteCount += data.byteLength;
      return;
    }
    if (!this.visible) {
      this.pushHidden(data);
      return;
    }
    this.sink.write(data);
  }

  async setVisible(visible: boolean): Promise<void> {
    if (visible === this.visible && !this.showing) return;
    if (!visible) {
      this.visible = false;
      this.everHidden = true;
      if (!this.options.keepHistory) this.sink.setScrollback(BACKGROUND_SCROLLBACK);
      this.sink.setCursorBlink(false);
      return;
    }

    this.visible = true;
    this.sink.setScrollback(FULL_SCROLLBACK);
    this.sink.setCursorBlink(true);

    if (!this.everHidden || this.options.keepHistory) {
      this.flush(this.hiddenChunks);
      this.hiddenChunks = [];
      this.hiddenByteCount = 0;
      this.refresh();
      return;
    }

    this.showing = true;
    const hidden = this.hiddenChunks;
    this.hiddenChunks = [];
    this.hiddenByteCount = 0;
    this.duringShow = [];
    this.duringShowByteCount = 0;

    let restored: PaneRestore | null = null;
    if (this.options.capture) {
      try {
        restored = await this.options.capture();
      } catch {
        restored = null;
      }
    }

    this.showing = false;
    if (!this.visible) {
      for (const chunk of hidden) this.pushHidden(chunk);
      for (const chunk of this.duringShow) this.pushHidden(chunk);
      this.duringShow = [];
      this.duringShowByteCount = 0;
      return;
    }

    if (restored) {
      this.sink.reset();
      this.sink.write(paneRestorePayload(restored));
      this.flush(this.duringShow);
    } else {
      this.flush(hidden.concat(this.duringShow));
    }
    this.duringShow = [];
    this.duringShowByteCount = 0;
    this.refresh();
  }

  private flush(chunks: Uint8Array[]): void {
    if (chunks.length === 0) return;
    this.sink.write(concatChunks(chunks));
  }

  private refresh(): void {
    const last = Math.max(0, this.sink.rows - 1);
    this.sink.refresh(0, last);
  }
}
