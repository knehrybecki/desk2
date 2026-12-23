import { useEffect, useRef, useState, type DragEvent } from "react";
import { api, isTauriRuntime } from "@/lib/api";
import { type KeyMap } from "@/lib/keys";
import { hasFileDrag, isDropPathSupported, prepareDroppedPaths, resolveDroppedPaths } from "@/lib/dropPath";
import {
  acquireLiveTerminal,
  dismissLiveTerminalLens,
  disposeLiveTerminal,
  focusLiveTerminal,
  liveTerminalPtyId,
  mountLiveTerminal,
  parkLiveTerminal,
  setLiveTerminalKeys,
  updateLiveTerminalLook,
  watchLiveTerminalLens,
  writeLiveTerminalInput,
} from "@/lib/liveTerminal";
import type { LensView } from "@/lib/lenses";
import { cn } from "@/lib/utils";
import { watchVisibleTerminal } from "@/lib/visibleChats";
import { useT } from "@/state/prefs";
import { LensPanel } from "@/components/LensPanel";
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
  /** Native command views. Off leaves the terminal unchanged. */
  lensesEnabled?: boolean;
  /** The session runs in tmux (see LiveTerminalOptions). */
  tmux?: boolean;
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
  lensesEnabled = true,
  tmux,
}: TerminalTileProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [lens, setLens] = useState<LensView | null>(null);
  const toast = useToast();
  const t = useT();
  const canDropPath = dropPathEnabled && isDropPathSupported();

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    acquireLiveTerminal({
      slug: session.slug,
      agent: session.agent,
      path: session.path,
      themeId,
      fontSize,
      tmux,
    });
    setLiveTerminalKeys(session.slug, keys);
    mountLiveTerminal(session.slug, el);
    return () => {
      parkLiveTerminal(session.slug);
    };
    // Theme and font update in a separate effect so the PTY stays attached.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.slug]);

  useEffect(() => {
    setLiveTerminalKeys(session.slug, keys);
  }, [keys, session.slug]);

  // After the mount effect above created the live terminal for this slug.
  useEffect(() => watchLiveTerminalLens(session.slug, lensesEnabled, setLens), [lensesEnabled, session.slug]);
  const lensPanel = lens && lensesEnabled ? <LensPanel view={lens} onDismiss={() => dismissLiveTerminalLens(session.slug)} /> : null;

  useEffect(() => (hostRef.current ? watchVisibleTerminal(hostRef.current, session.slug) : undefined), [session.slug]);

  useEffect(() => {
    if (active && focusInput) focusLiveTerminal(session.slug);
  }, [active, focusInput, session.slug]);

  useEffect(() => {
    updateLiveTerminalLook(session.slug, themeId, fontSize);
  }, [themeId, fontSize, session.slug]);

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
      if (!prepared.text) return;
      writeLiveTerminalInput(session.slug, prepared.text);
    })();
  };

  if (bare) {
    return (
      <div className="lens-host h-full w-full min-h-0" onMouseDown={onFocus} onDragOver={onDragOver} onDrop={onDrop}>
        <div ref={hostRef} className="h-full w-full min-h-0" />
        {lensPanel}
      </div>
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
              onClick={() => {
                disposeLiveTerminal(session.slug);
                onClose();
              }}
              title="Zamknij kafelek — sesja zostaje w tmux (⌘Q)"
              className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
          {onKill && (
            <button
              onClick={() => {
                disposeLiveTerminal(session.slug);
                onKill();
              }}
              title="Zabij sesję tmux (⌘⇧Q)"
              className="p-1 rounded hover:bg-rose-500/20 text-muted-foreground hover:text-rose-400 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>
      <div className="lens-host flex-1 min-h-0 bg-background">
        <div ref={hostRef} className="h-full w-full" />
        {lensPanel}
      </div>
    </div>
  );
}
