import { Fragment, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Loader2, RefreshCw, Search, X } from "lucide-react";
import type { HistorySession } from "@desk2/protocol";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Seg } from "@/components/ui/seg";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { chatSettings, initialTileView, type TileView } from "@/lib/chatUi";
import { fmtKey, hasDeskModifier } from "@/lib/platform";
import { agentName } from "@/lib/projectView";
import { closeHistory, findSessions, folderNames, groupSessions, modelName, useHistory, type HistoryRequest, type HistoryScope } from "@/lib/sessionHistory";
import { formatRelativeDate } from "@/routes/reviewModel";
import { useChats } from "@/state/chats";
import { useDesk } from "@/state/deskContext";
import { usePrefs, useT } from "@/state/prefs";
import { useResumeSession } from "@/state/resume";
import "@/components/chat/parts.css";
import "./history.css";

const PAGE = 5;
const STEPS: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: PAGE, PageUp: -PAGE };
const NONE: HistorySession[] = [];
const keyOf = (s: HistorySession) => `${s.agent}:${s.account}:${s.id}`;

/** "Historia sesji" (`/resume`): the conversations kept on this computer, to go back to. */
export function SessionHistory({ locked }: { locked: boolean }) {
  const request = useHistory();
  const { paletteOpen } = useDesk();
  useEffect(() => {
    if (locked || paletteOpen) closeHistory();
  }, [locked, paletteOpen]);
  return request && !locked ? <HistoryWindow {...request} /> : null;
}

function HistoryWindow({ path, search }: HistoryRequest) {
  const t = useT();
  const { lang } = usePrefs();
  const toast = useToast();
  const client = useQueryClient();
  const { layout, projects } = useDesk();
  const { threads } = useChats();
  const resume = useResumeSession();
  const windowId = useId();
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  const [before] = useState(() => document.activeElement as HTMLElement | null);
  const [query, setQuery] = useState(search);
  const [scope, setScope] = useState<HistoryScope>();
  const [folded, setFolded] = useState<string[]>([]);
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState("");

  const { data: looseDir } = useQuery({ queryKey: ["chat-dir"], queryFn: () => api.chatDir(), staleTime: Infinity });
  const listed = useQuery({ queryKey: ["session-history"], queryFn: () => api.sessionHistory(false) });
  // Counting messages reads whole conversations: the list does not wait for it.
  const counted = useQuery({ queryKey: ["session-history", "counted"], queryFn: () => api.sessionHistory(true), enabled: listed.isSuccess });
  const counts = useMemo(() => new Map(counted.data?.map((s) => [keyOf(s), s.messages])), [counted.data]);

  const sessions = listed.data ?? NONE;
  const nearby = useMemo(() => !!path && findSessions(sessions, "project", path, search, projects).length > 0, [sessions, path, search, projects]);
  const near = scope ?? (nearby ? "project" : "all");
  const groups = useMemo(() => groupSessions(findSessions(sessions, near, path, query, projects)), [sessions, near, path, query, projects]);
  const names = useMemo(() => folderNames(groups.map((g) => g.path), projects), [groups, projects]);
  const rows = groups.flatMap((g) => (folded.includes(g.path) ? [] : g.sessions));
  const current = rows.find((s) => keyOf(s) === picked) ?? rows[0];
  const total = groups.reduce((n, g) => n + g.sessions.length, 0);
  const rowId = (s: HistorySession) => `${windowId}-${keyOf(s)}`;

  useEffect(() => {
    field.current?.focus();
    return () => {
      if (!moved.current) before?.focus?.({ preventScroll: true });
    };
  }, [before]);

  const isOpen = (s: HistorySession) => !!s.tile || threads.some((c) => !c.meta.mirror && c.chat.sessionId === s.id);
  /** What Enter does with a conversation, and what it does together with ⌘. */
  const ways = (s: HistorySession): { first: string; view: TileView; second?: string; other?: TileView } => {
    const view = initialTileView(s.agent, layout ?? {});
    const text = (v: TileView) => t(v === "chat" ? "hist.goChat" : "hist.goTerm");
    if (isOpen(s)) return { first: t("hist.goThere"), view };
    if (s.path === looseDir) return { first: t("hist.go"), view: "chat" };
    if (!chatSettings(layout ?? {}).on) return { first: text(view), view };
    const other = view === "chat" ? "term" : "chat";
    return { first: text(view), view, second: text(other), other };
  };
  const hint = current && ways(current);

  const open = async (s: HistorySession, other: boolean) => {
    if (busy) return;
    const way = ways(s);
    setPicked(keyOf(s));
    setBusy(keyOf(s));
    try {
      await resume(s, (other && way.other) || way.view);
      moved.current = true;
      closeHistory();
    } catch (e) {
      toast(t("toast.failed", { e: e instanceof Error ? e.message : String(e) }));
      setBusy("");
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const step = STEPS[e.key];
    if (step && current) {
      const at = Math.min(rows.length - 1, Math.max(0, rows.indexOf(current) + step));
      setPicked(keyOf(rows[at]));
      if (at) document.getElementById(rowId(rows[at]))?.scrollIntoView({ block: "nearest" });
      else list.current?.scrollTo({ top: 0 }); // together with the name of its folder
    } else if (e.key === "Enter" && e.target === field.current) {
      if (current) void open(current, hasDeskModifier(e.nativeEvent));
    } else if (e.key === "Escape") closeHistory();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const info = (s: HistorySession): ReactNode[] => {
    const messages = s.messages ?? counts.get(keyOf(s));
    return [
      <span>{agentName(s.agent)}</span>,
      !!messages && <span>{messages === 1 ? t("hist.message") : t("hist.messages", { n: messages })}</span>,
      <span>{formatRelativeDate(new Date(s.modifiedMs).toISOString(), lang, Date.now())}</span>,
      s.model && <span>{modelName(s.model)}</span>,
      s.branch && <span className="sh-branch sh-cut">{s.branch}</span>,
    ].filter(Boolean);
  };

  return (
    <div className="scrim" style={{ paddingTop: 72 }} onClick={closeHistory}>
      <div className="sh" role="dialog" aria-modal="true" aria-label={t("hist.title")} tabIndex={-1} onKeyDown={onKeyDown} onClick={(e) => e.stopPropagation()}>
        <header className="sh-head">
          <h2>{t("hist.title")}</h2>
          <button type="button" className="icon-btn" title={t("hist.refresh")} aria-label={t("hist.refresh")}
            onClick={() => void client.invalidateQueries({ queryKey: ["session-history"] })}>
            <RefreshCw size={15} className={listed.isFetching ? "sh-spin" : undefined} />
          </button>
          <button type="button" className="icon-btn" title={`${t("common.close")} (Esc)`} aria-label={t("common.close")} onClick={closeHistory}><X size={15} /></button>
        </header>
        <div className="sh-find">
          <label>
            <Search size={15} />
            <input ref={field} className="field" role="combobox" value={query} placeholder={t("hist.search")} aria-label={t("hist.search")}
              aria-expanded="true" aria-autocomplete="list" aria-controls={`${windowId}-list`} aria-activedescendant={current && rowId(current)}
              autoComplete="off" spellCheck={false}
              onChange={(e) => { setQuery(e.target.value); setPicked(""); }} />
          </label>
          {path && (
            <Seg className="sh-tabs" label={t("hist.scope")} value={near} onChange={(id) => { setScope(id); setPicked(""); }}
              options={[{ id: "folder", label: t("hist.folder") }, { id: "project", label: t("hist.project") }, { id: "all", label: t("hist.all") }]} />
          )}
        </div>
        {/* The field keeps the cursor: the arrows and Enter work after a click too. */}
        <div ref={list} id={`${windowId}-list`} className="sh-list" role="listbox" aria-label={t("hist.list")} onMouseDown={(e) => e.preventDefault()}>
          {groups.map((g, i) => {
            const closed = folded.includes(g.path);
            return (
              <div key={g.path} role="group" aria-labelledby={`${windowId}-g${i}`}>
                <button type="button" id={`${windowId}-g${i}`} className="sh-group" aria-expanded={!closed} title={g.path}
                  onClick={() => setFolded(closed ? folded.filter((p) => p !== g.path) : [...folded, g.path])}>
                  <ChevronRight size={13} className="cx-chev" />
                  <span className="sh-cut">{g.path === looseDir ? t("nav.rozmowa") : names.get(g.path)}</span>
                  <span className="sh-count">{g.sessions.length}</span>
                </button>
                {!closed && g.sessions.map((s) => (
                  <div key={keyOf(s)} id={rowId(s)} className="sh-row" role="option" aria-selected={s === current} aria-busy={busy === keyOf(s) || undefined}
                    onClick={(e) => void open(s, hasDeskModifier(e))}>
                    <span className="sh-title">
                      <span className="sh-cut">{s.title}</span>
                      {isOpen(s) && <span className="cx-tag sh-live"><span className="dot dot--emerald" />{t("hist.open")}</span>}
                    </span>
                    {s.last && <span className="sh-last"><b>{s.last.mine ? t("hist.you") : `${agentName(s.agent)}:`}</b> {s.last.text}</span>}
                    {busy === keyOf(s) ? (
                      <span className="sh-info" role="status"><Loader2 size={14} className="sh-spin" />{t("hist.resuming")}</span>
                    ) : (
                      <span className="sh-info">
                        <AgentAvatar id={s.agent} size="xs" />
                        {info(s).map((part, n) => <Fragment key={n}>{n > 0 && <span className="sh-sep" />}{part}</Fragment>)}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            );
          })}
          {!total && (
            <div className="sh-none" role="status">
              {listed.isPending ? t("hist.loading") : listed.isError ? t("hist.failed", { e: String(listed.error) }) : t(sessions.length ? "hist.none" : "hist.empty")}
            </div>
          )}
        </div>
        <footer className="sh-foot">
          <span><span className="kbd">↑↓</span>{t("hist.move")}</span>
          {hint && <span><span className="kbd">⏎</span>{hint.first}</span>}
          {hint?.second && <span><span className="kbd">{fmtKey("⌘⏎")}</span>{hint.second}</span>}
          <span className="sh-total" role="status">{t("hist.total", { n: total })}</span>
        </footer>
      </div>
    </div>
  );
}
