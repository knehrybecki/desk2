import { EarlyInput } from "./earlyInput";
import { programStatuses } from "./programStatus";
import { Channel } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { ClipboardAddon } from "@xterm/addon-clipboard";
import { WebglAddon } from "@xterm/addon-webgl";
import { api, isTauriRuntime } from "@/lib/api";
import { ClipGate } from "@/lib/clipGate";
import { programCopy } from "@/lib/clipNotice";
import { copyText } from "@/lib/clipboard";
import { isNaming } from "@/lib/naming";
import { FrameQueue } from "@/lib/frameQueue";
import { focusShortcutIndex, matchesKeyEvent, OPTION_KEYS, terminalShortcutSequence, type KeyMap } from "@/lib/keys";
import { LensTracker, type LensView } from "@/lib/lenses";
import { openLink } from "@/lib/links";
import { terminalTheme, themeById } from "@/lib/themes";
import { FULL_SCROLLBACK, TerminalSurface, type PaneRestore } from "@/lib/terminalSurface";
import { attachWebglRenderer, type WebglAddonLike } from "@/lib/terminalWebgl";

export interface LiveTerminalOptions {
  slug: string;
  agent: string;
  path: string;
  themeId: string;
  fontSize: number;
  /** The session runs in tmux, which can redraw the terminal; without it only the terminal has the history. */
  tmux?: boolean;
}

interface LiveTerminal {
  slug: string;
  term: Terminal;
  fit: FitAddon;
  surface: TerminalSurface;
  ptyId: number | null;
  attaching: boolean;
  keys: KeyMap | undefined;
  host: HTMLElement | null;
  observer: ResizeObserver | null;
  webgl: WebglAddonLike | null;
  themeId: string;
  /** Has a place on the screen, but its turn to be drawn there has not come yet. */
  queued: boolean;
  /** Size the PTY was last told; the same one is not sent again. */
  sentSize: string;
  recoverTimer: number | null;
  disposed: boolean;
  preview: boolean;
  dataSub: { dispose(): void } | null;
  /** Clipboard writes from programs here, allowed right after a click or a key in this terminal. */
  clip: ClipGate;
  /** Ends the listeners of clicks and keys. */
  inputs: AbortController;
  mountGen: number;
  /** Focus was asked for while the terminal was still hidden (just switched to): it gets it once it shows. */
  focusWhenShown: boolean;
  /** Keys typed before the PTY is attached, replayed once it exists. */
  early: EarlyInput;
  /** OSC 7501 program status handler (tab status, also over ssh). */
  osc: { dispose(): void } | null;
  /** Native view of the last finished command (lenses), shown over the tile. */
  lens: { tracker: LensTracker; decoder: TextDecoder; idle: number | undefined; on: boolean; view: LensView | null; listener: ((v: LensView | null) => void) | null };
}

const lives = new Map<string, LiveTerminal>();
const frames = new FrameQueue();

/**
 * WebKit and Chromium keep about 16 WebGL contexts in a page and each holds a GPU glyph atlas in VRAM.
 * Cap active WebGL terminals at 4 so WebKit.GPU stays lean; extra visible tiles fall back to the DOM renderer.
 */
const MAX_WEBGL = 4;

function parkingLot(): HTMLElement {
  let el = document.getElementById("desk-terminal-park");
  if (!el) {
    el = document.createElement("div");
    el.id = "desk-terminal-park";
    el.setAttribute("aria-hidden", "true");
    el.style.cssText = "position:fixed;left:-10000px;top:0;width:0;height:0;overflow:hidden;pointer-events:none";
    document.body.appendChild(el);
  }
  return el;
}

function sinkFor(term: Terminal) {
  return {
    get rows() {
      return term.rows;
    },
    write(data: string | Uint8Array, callback?: () => void) {
      term.write(data, callback);
    },
    refresh(start: number, end: number) {
      term.refresh(start, end);
    },
    reset() {
      term.reset();
    },
    setScrollback(rows: number) {
      term.options.scrollback = rows;
    },
    setCursorBlink(on: boolean) {
      term.options.cursorBlink = on;
    },
  };
}

function dropWebgl(live: LiveTerminal): void {
  if (live.recoverTimer !== null) {
    window.clearTimeout(live.recoverTimer);
    live.recoverTimer = null;
  }
  if (live.webgl) {
    try {
      live.webgl.dispose();
    } catch {
      /* renderer already gone */
    }
    live.webgl = null;
  }
}

function ensureWebgl(live: LiveTerminal): void {
  if (live.disposed || !live.surface.isVisible || live.webgl) return;
  if ([...lives.values()].filter((other) => other.webgl).length >= MAX_WEBGL) return;
  live.webgl = attachWebglRenderer(
    { loadAddon: (addon) => live.term.loadAddon(addon as WebglAddon) },
    WebglAddon,
    () => {
      live.webgl = null;
      if (live.disposed || !live.surface.isVisible) return;
      live.recoverTimer = window.setTimeout(() => {
        live.recoverTimer = null;
        ensureWebgl(live);
        if (live.surface.isVisible) live.term.refresh(0, Math.max(0, live.term.rows - 1));
      }, 250);
    },
  );
}

function fitAndResize(live: LiveTerminal): void {
  if (live.disposed || !live.host) return;
  live.fit.fit();
  if (live.ptyId !== null && live.term.cols > 1 && live.term.rows > 1) {
    const size = `${live.ptyId}:${live.term.cols}x${live.term.rows}`;
    if (size === live.sentSize) return;
    live.sentSize = size;
    void api.ptyResize(live.ptyId, live.term.cols, live.term.rows);
  }
}

async function captureRestore(slug: string): Promise<PaneRestore | null> {
  if (!isTauriRuntime()) return null;
  return api.ptyCaptureRestore(slug);
}

function setLens(live: LiveTerminal, view: LensView | null): void {
  if (live.lens.view === view) return;
  live.lens.view = view;
  live.lens.listener?.(view);
}

function visibleLines(term: Terminal): string[] {
  const buf = term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < buf.length; i += 1) lines.push(buf.getLine(i)?.translateToString(true) ?? "");
  return lines;
}

function armLensIdle(live: LiveTerminal): void {
  if (live.lens.idle !== undefined) window.clearTimeout(live.lens.idle);
  live.lens.idle = window.setTimeout(() => finishLens(live), live.lens.tracker.idleMs);
}

function finishLens(live: LiveTerminal): void {
  const { tracker } = live.lens;
  live.lens.idle = undefined;
  if (live.disposed || !tracker.running) return;
  const lines = visibleLines(live.term);
  if (tracker.interactive || live.term.buffer.active.type === "alternate") {
    tracker.complete(lines);
    return;
  }
  if (!tracker.promptBack(lines)) {
    armLensIdle(live);
    return;
  }
  const done = tracker.complete(lines);
  if (!done || !live.lens.on) return;
  void api.lensTry(done.command, done.output).then((view) => {
    if (!live.disposed && live.lens.on && view) setLens(live, view);
  }).catch(() => {});
}

function lensOutput(live: LiveTerminal, bytes: Uint8Array): void {
  if (!live.lens.on || !live.surface.isVisible) return;
  live.lens.tracker.output(live.lens.decoder.decode(bytes, { stream: true }));
  if (live.lens.tracker.running) armLensIdle(live);
}

function lensInput(live: LiveTerminal, data: string): void {
  live.lens.tracker.input(data);
  if (live.lens.tracker.running) setLens(live, null);
}

const TERM_QUERY_REPLY = /^\x1b(?:\[[?>=]?[0-9;]*[cRnu~]|][0-9]+;[^\x07\x1b]*(?:\x07|\x1b\\)|P>\|[^\x1b]*\x1b\\)$/;

function attachPty(live: LiveTerminal): void {
  if (!isTauriRuntime() || live.ptyId !== null || live.attaching || live.disposed) return;
  live.attaching = true;
  const ch = new Channel<ArrayBuffer>();
  ch.onmessage = (buf) => {
    if (live.disposed) return;
    const bytes = new Uint8Array(buf);
    live.surface.push(bytes);
    lensOutput(live, bytes);
  };
  void api
    .ptyAttach(live.slug, Math.max(live.term.cols, 40), Math.max(live.term.rows, 12), ch)
    .then((id) => {
      live.attaching = false;
      if (live.disposed) {
        void api.ptyClose(id);
        return;
      }
      live.ptyId = id;
      live.early.ready();
      fitAndResize(live);
    })
    .catch((err) => {
      live.attaching = false;
      live.surface.push(new TextEncoder().encode(`\r\n\x1b[31m[Desk PTY error] ${String(err)}\x1b[0m`));
    });
}

function bindInput(live: LiveTerminal): void {
  live.term.attachCustomKeyEventHandler((e) => {
    if (e.isComposing) return true;
    if (OPTION_KEYS.some(([id]) => matchesKeyEvent(e, id, live.keys)) || focusShortcutIndex(e) !== null) return false;
    const data = terminalShortcutSequence(e);
    if (!data) return true;
    if (e.type === "keydown") {
      e.preventDefault();
      if (!e.repeat) {
        lensInput(live, data);
        live.early.write(data);
      }
    }
    return false;
  });
  live.dataSub = live.term.onData((data) => {
    if (TERM_QUERY_REPLY.test(data)) {
      if (live.ptyId !== null) void api.ptyWrite(live.ptyId, data);
      return;
    }
    lensInput(live, data);
    live.early.write(data);
  });
  // Programs (also over ssh) report what they are doing with OSC 7501; the tab shows it.
  live.osc = live.term.parser.registerOscHandler(7501, (data) => {
    programStatuses.report(live.slug, data, Date.now());
    return true;
  });
}

function createLive(opts: LiveTerminalOptions): LiveTerminal {
  const term = new Terminal({
    fontSize: opts.fontSize,
    fontFamily: '"JetBrains Mono", Menlo, Monaco, "SF Mono", monospace',
    theme: terminalTheme(themeById(opts.themeId)),
    cursorBlink: true,
    allowProposedApi: true,
    scrollback: FULL_SCROLLBACK,
    // Hyperlinks printed by programs (OSC 8, e.g. Claude Code). Without a handler xterm calls window.open, which does nothing here.
    linkHandler: { activate: (ev, uri) => void openLink(ev, uri) },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((ev, uri) => void openLink(ev, uri)));
  // The webview refuses writes of a script, so OSC 52 goes through the app. Programs asking to read the clipboard get nothing.
  const clip = new ClipGate();
  term.loadAddon(new ClipboardAddon(undefined, {
    readText: () => "",
    writeText: async (selection: string, text) => {
      if (selection !== "" && selection !== "c") return;
      await programCopy(clip, opts.path.split(/[\\/]/).filter(Boolean).pop() ?? opts.slug, text, copyText);
    },
  }));

  const live: LiveTerminal = {
    slug: opts.slug,
    term,
    fit,
    surface: new TerminalSurface(sinkFor(term), { capture: () => captureRestore(opts.slug), keepHistory: !opts.tmux }),
    ptyId: null,
    attaching: false,
    keys: undefined,
    host: null,
    observer: null,
    webgl: null,
    themeId: opts.themeId,
    queued: false,
    sentSize: "",
    recoverTimer: null,
    disposed: false,
    preview: !isTauriRuntime(),
    dataSub: null,
    clip,
    inputs: new AbortController(),
    mountGen: 0,
    focusWhenShown: false,
    early: new EarlyInput((data) => {
      const id = live.ptyId;
      if (id !== null) void api.ptyWrite(id, data);
    }),
    osc: null,
    lens: { tracker: new LensTracker(), decoder: new TextDecoder(), idle: undefined, on: true, view: null, listener: null },
  };

  if (live.preview) {
    term.writeln(`\x1b[38;5;75m● Desk 2.0 Web Preview\x1b[0m · ${opts.agent} (${opts.path})`);
    term.writeln(`\x1b[90mUruchom przez 'pnpm dev' (Tauri 2) aby podpiąć żywy tmux PTY.\x1b[0m`);
    term.write("\r\n$ ");
    live.dataSub = term.onData((d) => {
      live.surface.push(new TextEncoder().encode(d === "\r" ? "\r\n$ " : d));
    });
  } else {
    bindInput(live);
  }
  return live;
}

/** A new theme object repaints everything, so only a real change is set. */
function setLook(live: LiveTerminal, themeId: string, fontSize: number): boolean {
  if (live.themeId === themeId && live.term.options.fontSize === fontSize) return false;
  if (live.themeId !== themeId) live.term.options.theme = terminalTheme(themeById(themeId));
  live.term.options.fontSize = fontSize;
  live.themeId = themeId;
  return true;
}

export function acquireLiveTerminal(opts: LiveTerminalOptions): LiveTerminal {
  const existing = lives.get(opts.slug);
  if (existing && !existing.disposed) {
    setLook(existing, opts.themeId, opts.fontSize);
    return existing;
  }
  const live = createLive(opts);
  lives.set(opts.slug, live);
  return live;
}

export function setLiveTerminalKeys(slug: string, keys: KeyMap | undefined): void {
  const live = lives.get(slug);
  if (live) live.keys = keys;
}

/** Lenses on or off for this terminal, and who shows the current view. Returns the unsubscribe. */
export function watchLiveTerminalLens(slug: string, on: boolean, listener: (v: LensView | null) => void): () => void {
  const live = lives.get(slug);
  if (!live || live.disposed) return () => {};
  live.lens.on = on;
  if (!on) setLens(live, null);
  live.lens.listener = listener;
  listener(live.lens.view);
  return () => {
    if (live.lens.listener === listener) live.lens.listener = null;
  };
}

export function dismissLiveTerminalLens(slug: string): void {
  const live = lives.get(slug);
  if (live) setLens(live, null);
}

/** Text for the session's PTY (drops, sent selections); held until the PTY is attached. */
export function writeLiveTerminalInput(slug: string, text: string): void {
  const live = lives.get(slug);
  if (live && !live.disposed) live.early.write(text);
}

export function liveTerminalPtyId(slug: string): number | null {
  return lives.get(slug)?.ptyId ?? null;
}

/** Only real clicks and keys count, not what the terminal sends by itself. A selection may end anywhere. */
function watchInput(live: LiveTerminal): void {
  let pressed = false;
  const on = { capture: true, signal: live.inputs.signal };
  const note = (e: Event) => { if (e.isTrusted) live.clip.input(Date.now()); };
  live.term.element?.addEventListener("keydown", note, on);
  live.term.element?.addEventListener("mousedown", (e) => { pressed = true; note(e); }, on);
  window.addEventListener("mouseup", (e) => {
    if (pressed) note(e);
    pressed = false;
  }, on);
}

export function mountLiveTerminal(slug: string, host: HTMLElement): void {
  const live = lives.get(slug);
  if (!live || live.disposed) return;
  live.host = host;
  live.mountGen += 1;
  live.queued = true;
  live.sentSize = "";
  frames.drop(slug);
  frames.add(slug, () => showLiveTerminal(live, host));
}

/** Draws the terminal in its place; a grid shows many, a few in each frame. */
function showLiveTerminal(live: LiveTerminal, host: HTMLElement): void {
  if (live.disposed || live.host !== host) return;
  live.queued = false;
  const gen = live.mountGen;
  if (!live.term.element) {
    live.term.open(host);
    watchInput(live);
  } else if (live.term.element.parentElement !== host) host.appendChild(live.term.element);

  live.observer?.disconnect();
  live.observer = new ResizeObserver(() => fitAndResize(live));
  live.observer.observe(host);

  attachPty(live);
  void live.surface.setVisible(document.visibilityState !== "hidden").then(() => {
    if (live.disposed || live.host !== host || live.mountGen !== gen) return;
    fitAndResize(live);
    if (live.focusWhenShown) focusLiveTerminal(live.slug);
    frames.add(live.slug, () => {
      if (live.mountGen === gen) ensureWebgl(live);
    });
  });
}

export function parkLiveTerminal(slug: string): void {
  const live = lives.get(slug);
  if (!live || live.disposed) return;
  live.observer?.disconnect();
  live.observer = null;
  live.host = null;
  live.focusWhenShown = false;
  live.queued = false;
  live.mountGen += 1;
  frames.drop(slug);
  dropWebgl(live);
  void live.surface.setVisible(false);
  if (live.term.element) parkingLot().appendChild(live.term.element);
}

export function updateLiveTerminalLook(slug: string, themeId: string, fontSize: number): void {
  const live = lives.get(slug);
  if (!live || live.disposed) return;
  if (setLook(live, themeId, fontSize) && live.surface.isVisible && !live.queued) fitAndResize(live);
}

export function focusLiveTerminal(slug: string): void {
  const live = lives.get(slug);
  if (!live || live.disposed) return;
  live.focusWhenShown = live.queued || !live.surface.isVisible;
  if (live.queued) frames.hurry(slug);
  if (!live.focusWhenShown && !isNaming()) live.term.focus();
}

export function setLiveTerminalsDocumentVisible(visible: boolean): void {
  for (const live of lives.values()) {
    if (live.disposed || !live.host || live.queued) continue;
    if (visible) {
      void live.surface.setVisible(true).then(() => {
        if (live.disposed || !live.host) return;
        fitAndResize(live);
        ensureWebgl(live);
      });
    } else {
      dropWebgl(live);
      void live.surface.setVisible(false);
    }
  }
}

export function retainLiveTerminals(slugs: Iterable<string>): void {
  const keep = slugs instanceof Set ? slugs : new Set(slugs);
  for (const slug of [...lives.keys()]) {
    if (!keep.has(slug)) disposeLiveTerminal(slug);
  }
}

export function disposeLiveTerminal(slug: string): void {
  const live = lives.get(slug);
  if (!live) return;
  live.disposed = true;
  frames.drop(slug);
  if (live.lens.idle !== undefined) window.clearTimeout(live.lens.idle);
  live.lens.listener = null;
  live.observer?.disconnect();
  live.dataSub?.dispose();
  live.osc?.dispose();
  live.inputs.abort();
  live.early.discard();
  programStatuses.forget(slug);
  dropWebgl(live);
  if (live.ptyId !== null) {
    void api.ptyClose(live.ptyId);
    live.ptyId = null;
  }
  live.term.dispose();
  lives.delete(slug);
}

export function disposeAllLiveTerminals(): void {
  for (const slug of [...lives.keys()]) disposeLiveTerminal(slug);
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", disposeAllLiveTerminals);
}
if (import.meta.hot) {
  import.meta.hot.dispose(disposeAllLiveTerminals);
}
