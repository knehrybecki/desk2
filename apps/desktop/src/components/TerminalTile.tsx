import { useEffect, useRef, type DragEvent } from "react";
import { Channel } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { ClipboardAddon } from "@xterm/addon-clipboard";
import { api, isTauriRuntime } from "@/lib/api";
import { focusShortcutIndex, matchesKeyEvent, OPTION_KEYS, terminalShortcutSequence, type KeyMap } from "@/lib/keys";
import { hasFileDrag, isDropPathSupported, prepareDroppedPaths, resolveDroppedPaths } from "@/lib/dropPath";
import { terminalTheme, themeById } from "@/lib/themes";
import { cn } from "@/lib/utils";
import { useT } from "@/state/prefs";
import { useToast } from "@/components/ui/toast";
import type { HookState, SessionInfo } from "@desk2/protocol";
import { Maximize2, Terminal as TerminalIcon, Trash2, X } from "lucide-react";

interface TerminalTileProps {
  session: SessionInfo;
  themeId: string;
  fontSize: number;
  hookState?: HookState;
  branch?: string | null;
  active?: boolean;
  focusInput?: boolean;
  keys?: KeyMap;
  onFocus?: () => void;
  onClose?: () => void;
  onKill?: () => void;
  onFullscreen?: () => void;
  /** Only the xterm surface, no header: Sesje draws its own frame (routes/sessions.tsx). */
  bare?: boolean;
  /** When true (layout.dropPath), files dropped on this tile insert their quoted path into the session. */
  dropPathEnabled?: boolean;
}

export function TerminalTile({
  session,
  themeId,
  fontSize,
  hookState = "idle",
  branch,
  active,
  focusInput = true,
  keys,
  onFocus,
  onClose,
  onKill,
  onFullscreen,
  bare,
  dropPathEnabled = true,
}: TerminalTileProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const fitRef = useRef<FitAddon | null>(null);
  const ptyIdRef = useRef<number | null>(null);
  const toast = useToast();
  const t = useT();
  const canDropPath = dropPathEnabled && isDropPathSupported();

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const term = new Terminal({
      fontSize,
      fontFamily: '"JetBrains Mono", Menlo, Monaco, "SF Mono", monospace',
      theme: terminalTheme(themeById(themeId)),
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 10_000,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon((_ev, uri) => void api.openExternal(uri)));
    term.loadAddon(new ClipboardAddon());
    term.open(el);
    fit.fit();
    termRef.current = term;
    fitRef.current = fit;

    let disposed = false;

    if (isTauriRuntime()) {
      const ch = new Channel<ArrayBuffer>();
      ch.onmessage = (buf) => {
        if (!disposed) {
          term.write(new Uint8Array(buf));
        }
      };
      api
        .ptyAttach(session.slug, Math.max(term.cols, 40), Math.max(term.rows, 12), ch)
        .then((id) => {
          if (disposed) {
            void api.ptyClose(id);
            return;
          }
          ptyIdRef.current = id;
          fit.fit();
          void api.ptyResize(id, Math.max(term.cols, 40), Math.max(term.rows, 12));
        })
        .catch((err) => {
          term.writeln(`\r\n\x1b[31m[Desk PTY error] ${String(err)}\x1b[0m`);
        });

      term.attachCustomKeyEventHandler((e) => {
        if (e.isComposing) return true;
        // App shortcuts bubble to the session controller instead of being consumed by xterm.
        if (OPTION_KEYS.some(([id]) => matchesKeyEvent(e, id, keysRef.current)) || focusShortcutIndex(e) !== null) return false;
        const data = terminalShortcutSequence(e);
        if (!data) return true;
        if (e.type === "keydown") {
          e.preventDefault();
          const id = ptyIdRef.current;
          if (!e.repeat && id !== null) void api.ptyWrite(id, data);
        }
        return false;
      });

      const sub = term.onData((data) => {
        if (ptyIdRef.current !== null) {
          void api.ptyWrite(ptyIdRef.current, data);
        }
      });

      const ro = new ResizeObserver(() => {
        if (disposed) return;
        fit.fit();
        if (ptyIdRef.current !== null && term.cols > 1 && term.rows > 1) {
          void api.ptyResize(ptyIdRef.current, term.cols, term.rows);
        }
      });
      ro.observe(el);

      return () => {
        disposed = true;
        sub.dispose();
        ro.disconnect();
        if (ptyIdRef.current !== null) {
          void api.ptyClose(ptyIdRef.current);
          ptyIdRef.current = null;
        }
        term.dispose();
      };
    } else {
      term.writeln(`\x1b[38;5;75m● Desk 2.0 Web Preview\x1b[0m · ${session.agent} (${session.path})`);
      term.writeln(`\x1b[90mUruchom przez 'pnpm dev' (Tauri 2) aby podpiąć żywy tmux PTY.\x1b[0m`);
      term.write("\r\n$ ");
      const sub = term.onData((d) => term.write(d === "\r" ? "\r\n$ " : d));
      const ro = new ResizeObserver(() => fit.fit());
      ro.observe(el);
      return () => {
        disposed = true;
        sub.dispose();
        ro.disconnect();
        term.dispose();
      };
    }
  }, [session.slug]);

  useEffect(() => {
    if (active && focusInput) termRef.current?.focus();
  }, [active, focusInput, session.slug]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.theme = terminalTheme(themeById(themeId));
    term.options.fontSize = fontSize;
    fitRef.current?.fit();
  }, [themeId, fontSize]);

  const dotClass =
    hookState === "working"
      ? "bg-emerald-400 animate-pulse"
      : hookState === "waiting"
        ? "bg-amber-400 animate-pulse"
        : hookState === "exited"
          ? "bg-rose-500"
          : "bg-zinc-500";

  const projectName = session.path.split(/[\\/]/).filter(Boolean).pop() ?? session.path;

  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!canDropPath || !hasFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!canDropPath || !hasFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    onFocus?.();
    const files = Array.from(e.dataTransfer.files) as { path?: string }[];
    void (async () => {
      const nativePaths = isTauriRuntime() ? await api.droppedPaths().catch(() => []) : [];
      const paths = resolveDroppedPaths(nativePaths, files);
      if (paths.length === 0) {
        toast(t("drop.unavailable"));
        return;
      }
      const prepared = prepareDroppedPaths(paths);
      if (prepared.rejected.length > 0) {
        toast(t("drop.skipped", { n: prepared.rejected.length }));
      }
      const ptyId = ptyIdRef.current;
      if (!prepared.text || ptyId === null) return;
      await api.ptyWrite(ptyId, prepared.text).catch((err) => {
        toast(t("toast.failed", { e: String(err) }));
      });
    })();
  };

  if (bare) {
    return (
      <div
        ref={hostRef}
        onMouseDown={onFocus}
        onDragOver={onDragOver}
        onDrop={onDrop}
        className="h-full w-full min-h-0"
      />
    );
  }

  return (
    <div
      onMouseDown={onFocus}
      onDragOver={onDragOver}
      onDrop={onDrop}
      className={cn(
        "flex flex-col rounded-lg border bg-card overflow-hidden min-h-[240px] h-full transition-colors",
        active ? "border-sky-500/60 ring-1 ring-sky-500/20" : "border-border",
      )}
    >
      <div className="h-8 px-2.5 border-b border-border bg-secondary/60 flex items-center justify-between gap-2 select-none shrink-0">
        <div className="flex items-center gap-2 min-w-0 text-[11px] font-mono">
          <span className={cn("w-2 h-2 rounded-full shrink-0", dotClass)} />
          <TerminalIcon className="w-3 h-3 text-muted-foreground shrink-0" />
          <span className="font-semibold text-foreground truncate">{session.agent}</span>
          <span className="text-muted-foreground">·</span>
          <span className="text-sky-400 truncate">{projectName}</span>
          {branch && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-background border border-border text-muted-foreground truncate">
              {branch}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {onFullscreen && (
            <button
              onClick={onFullscreen}
              title="Pełny ekran (⌘E)"
              className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <Maximize2 className="w-3 h-3" />
            </button>
          )}
          {onClose && (
            <button
              onClick={onClose}
              title="Zamknij kafelek — sesja zostaje w tmux (⌘Q)"
              className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
          {onKill && (
            <button
              onClick={onKill}
              title="Zabij sesję tmux (⌘⇧Q)"
              className="p-1 rounded hover:bg-rose-500/20 text-muted-foreground hover:text-rose-400 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>
      <div ref={hostRef} className="flex-1 min-h-0 bg-background" />
    </div>
  );
}
