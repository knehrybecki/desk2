import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, File, Folder, PanelRight, RefreshCw, X, ExternalLink, FolderOpen, GitBranch } from "lucide-react";
import { useT } from "@/state/prefs";
import { useDesk } from "@/state/deskContext";
import { useToast } from "@/components/ui/toast";
import { isTauriRuntime } from "@/lib/api";
import { SCREEN_ROUTE } from "@/lib/nav";
import type { Turn } from "@/lib/chatModel";
import { filesBackend } from "./backend";
import { SessionNote } from "./SessionNote";
import { DataOutline } from "./DataOutline";
import { CodePreview } from "./CodePreview";
import { fileEdits, filePath, loadSettings, OPEN_FILE_EVENT, panelSettings, saveSettings, visibleTree, type FileScope, type PanelSettings } from "./model";
import "./panel.css";

interface PanelContext { sessionKey: string; root: string; tile?: string; base?: string | null; turns?: Turn[] }

export function FilePanelLayout({ sessionKey, root, tile, base, turns = [], conversation, temporary, review, children }:
  PanelContext & { children: ReactNode; conversation?: string | null; temporary?: boolean; review?: { tile: string } | { thread: string } }) {
  const desk = useDesk();
  const t = useT();
  const navigate = useNavigate();
  // Native child webviews otherwise paint above React dialogs. Suspend their
  // content whenever a modal opens, not just for the global command palette.
  const [modalOpen, setModalOpen] = useState(false);
  useEffect(() => {
    const check = () => setModalOpen([...document.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"]')].some(e => e.getClientRects().length > 0));
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "aria-hidden", "open", "style", "class"] });
    check();
    return () => observer.disconnect();
  }, []);
  const blocked = modalOpen || desk.locked || desk.paletteOpen || desk.runOpen || desk.newProjectOpen || Boolean(desk.accountSwitchSlug);
  return <div className="file-panel-layout" onClickCapture={event => {
    const element = event.target as HTMLElement;
    const target = element.closest<HTMLElement>("[data-file-path], a[href], code");
    if (!target) return;
    const value = target.dataset.filePath ?? target.getAttribute("href") ?? target.textContent ?? "";
    if (!/[./]/.test(value) || /\s/.test(value) && !target.dataset.filePath && target.tagName !== "A") return;
    const path = filePath(root, value);
    if (!path) return;
    event.preventDefault();
    event.stopPropagation();
    window.dispatchEvent(new CustomEvent(OPEN_FILE_EVENT, { detail: { root, path } }));
  }}>
    <div className="file-panel-main">
      {sessionKey && !desk.locked && <div className="fp-session-tools">
        <SessionNote key={JSON.stringify([root, sessionKey])} root={root} session={sessionKey} conversation={conversation} temporary={temporary} />
        {review && <button className="icon-btn" type="button" title={t("fp.reviewLink")} aria-label={t("fp.reviewLink")}
          onClick={() => void navigate({ to: SCREEN_ROUTE.przeglad, search: review })}><GitBranch size={16} /></button>}
      </div>}
      {children}
    </div>
    <FilePanel key={sessionKey + "\0" + root} sessionKey={sessionKey} root={root} tile={tile} base={base} turns={turns} blocked={blocked} />
  </div>;
}

function FilePanel({ sessionKey, root, tile, base, turns = [], blocked }: PanelContext & { blocked: boolean }) {
  const t = useT();
  const toast = useToast();
  const key = JSON.stringify([root, sessionKey]);
  const [settings, setSettings] = useState<PanelSettings>(() => loadSettings(window.localStorage, key));
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"all" | "artifacts" | "changes">("all");
  const [mode, setMode] = useState<"preview" | "diff">("preview");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const open = settings.open && Boolean(root) && !blocked;
  const patch = (p: Partial<PanelSettings>) => setSettings(s => panelSettings({ ...s, ...p }));
  useEffect(() => saveSettings(window.localStorage, key, settings), [key, settings]);

  const selected = filePath(root, settings.selected) ?? "";
  const evidence = useMemo(() => fileEdits(root, turns), [root, turns]);
  const scope: FileScope = { tile, base, edits: evidence.edits };
  const snapshot = useQuery({ queryKey: ["file-panel", root, sessionKey, scope], queryFn: () => filesBackend.snapshot(root, scope), enabled: open, refetchInterval: open ? 2000 : false, retry: false });
  const files = snapshot.data?.files ?? [];
  const changes = snapshot.data?.changes ?? [];
  const artifacts = useMemo(() => new Set(evidence.paths), [evidence]);
  const filtered = tab === "changes" ? changes : tab === "artifacts" ? files.filter(f => artifacts.has(f.path)) : files;
  const rows = useMemo(() => visibleTree(filtered, query, expanded), [filtered, query, expanded]);
  const change = changes.find(f => f.path === selected);
  const entry = mode === "diff" ? change : files.find(f => f.path === selected);
  const revision = entry ? entry.modified + ":" + entry.size + ":" + entry.status : "";
  const canLoad = open && Boolean(entry) && (mode === "diff" || entry?.modified !== "deleted");
  const content = useQuery({
    queryKey: ["file-panel-content", root, sessionKey, selected, revision, mode, snapshot.data?.baseCommit, scope],
    queryFn: () => mode === "diff" ? filesBackend.diff(root, selected, scope).then(text => ({ kind: "text" as const, text })) : filesBackend.read(root, selected),
    enabled: canLoad, retry: false,
  });
  const select = (path: string) => {
    patch({ open: true, selected: path });
    setExpanded(cur => { const next = new Set(cur); const p = path.split("/"); for (let i=1;i<p.length;i++) next.add(p.slice(0,i).join("/")); return next; });
  };
  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<{root?: string; path?: string}>).detail;
      if (blocked || !detail || detail.root !== root || typeof detail.path !== "string") return;
      const path = filePath(root, detail.path);
      if (path) { select(path); setMode("preview"); setTab("all"); setQuery(""); }
    };
    const onKey = (e: KeyboardEvent) => {
      if (!blocked && root && (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.code === "KeyE") {
        e.preventDefault(); e.stopImmediatePropagation(); setSettings(s => ({ ...s, open: !s.open }));
      }
    };
    window.addEventListener(OPEN_FILE_EVENT, onOpen);
    window.addEventListener("keydown", onKey, true);
    return () => { window.removeEventListener(OPEN_FILE_EVENT, onOpen); window.removeEventListener("keydown", onKey, true); };
  }, [root, blocked]);
  const toggleFolder = (path: string) => setExpanded(cur => { const next = new Set(cur); if (next.has(path)) next.delete(path); else next.add(path); return next; });
  const external = (action: "editor" | "reveal") => void filesBackend.external(root, selected, action).catch(e => toast(String(e)));
  const bodyRef = useRef<HTMLDivElement>(null);
  const native = open && mode === "preview" && content.data?.kind === "preview" && !content.isError;
  useEffect(() => {
    if (!native || !isTauriRuntime() || !bodyRef.current) return;
    let dead = false;
    const bounds = () => { const r = bodyRef.current!.getBoundingClientRect(); return { x:r.x,y:r.y,width:r.width,height:r.height }; };
    void filesBackend.preview(root, selected, bounds()).catch(e => { if (!dead) toast(String(e)); });
    const resize = new ResizeObserver(() => { if (!dead) void filesBackend.bounds(bounds()).catch(() => {}); });
    resize.observe(bodyRef.current);
    const onResize = () => { if (!dead) void filesBackend.bounds(bounds()).catch(() => {}); };
    window.addEventListener("resize", onResize);
    return () => { dead=true; resize.disconnect(); window.removeEventListener("resize",onResize); void filesBackend.close().catch(() => {}); };
  }, [native, root, selected, revision]);

  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!dragging) return;
    const move = (e: PointerEvent) => patch({ width: window.innerWidth-e.clientX });
    const up = () => setDragging(false);
    window.addEventListener("pointermove",move); window.addEventListener("pointerup",up); window.addEventListener("pointercancel",up);
    return () => { window.removeEventListener("pointermove",move); window.removeEventListener("pointerup",up); window.removeEventListener("pointercancel",up); };
  }, [dragging]);

  if (!open) return <div className="fp-closed"><button className="icon-btn" title={t("filePanel.toggle") + " · Ctrl/⌘+Shift+E"} aria-label={t("filePanel.toggle")} disabled={!root || blocked} onClick={() => patch({open:true})}><PanelRight size={18}/></button>{!root && <span className="fp-no-root">{t("filePanel.noRoot")}</span>}</div>;
  return <aside className="file-panel-open" aria-label={t("filePanel.title")} style={{width: settings.width}}>
    <div className="fp-resize" role="separator" aria-label={t("filePanel.resize")} aria-orientation="vertical" aria-valuenow={settings.width} aria-valuemin={280} aria-valuemax={760} tabIndex={0}
      onPointerDown={e => { e.preventDefault(); setDragging(true); }} onKeyDown={e => { if(e.key==="ArrowLeft"||e.key==="ArrowRight") { e.preventDefault(); patch({width:settings.width+(e.key==="ArrowLeft"?20:-20)}); } }}/>
    <header className="fp-header"><strong>{t("filePanel.title")}</strong><span className="grow"/><button className="icon-btn" aria-label={t("filePanel.refresh")} onClick={() => { void snapshot.refetch(); if (canLoad) void content.refetch(); }}><RefreshCw size={15}/></button><button className="icon-btn" aria-label={t("filePanel.close")} onClick={() => patch({open:false})}><X size={17}/></button></header>
    <div className="fp-tabs" role="tablist">{(["all","artifacts","changes"] as const).map(id => <button key={id} role="tab" aria-selected={tab===id} className={tab===id?"active":""} onClick={() => { setTab(id); setMode(id === "changes" ? "diff" : "preview"); }}>{t(("filePanel."+id) as "filePanel.all")}</button>)}</div>
    <input className="fp-search" aria-label={t("filePanel.search")} placeholder={t("filePanel.search")} value={query} onChange={e => setQuery(e.target.value)}/>
    {tab!=="all" && <p className="fp-hint">{t(tab==="artifacts"?"filePanel.artifactHint":"filePanel.changeHint")}</p>}
    <div className="fp-tree" role="tree" aria-label={t("filePanel.tree")}>
      {rows.map(row => <button key={row.path} role="treeitem" aria-level={row.depth+1} aria-expanded={row.directory?(expanded.has(row.path)||Boolean(query)):undefined} aria-selected={!row.directory&&selected===row.path} className={selected===row.path?"selected":""} style={{paddingLeft:12+row.depth*14}} title={row.path} onClick={() => { if (row.directory) toggleFolder(row.path); else { select(row.path); if (tab === "changes") setMode("diff"); } }}>
        {row.directory ? <><span>{expanded.has(row.path)||query?<ChevronDown size={12}/>:<ChevronRight size={12}/>}</span><Folder size={14}/></> : <File size={14}/>}<span className="fp-name">{row.name}</span><span className="fp-status">{row.status}</span>
      </button>)}
      {!rows.length && <p className="fp-hint">{t(snapshot.isPending ? "filePanel.loading" : tab === "changes" && !snapshot.data?.changes ? "filePanel.noBase" : "filePanel.empty")}</p>}
    </div>
    {snapshot.isError && <p className="fp-error" role="alert">{t("filePanel.error")} {String(snapshot.error)}</p>}
    {snapshot.data?.truncated && <p className="fp-hint">{t("filePanel.limit")}</p>}
    {snapshot.data?.gitError && <p className="fp-hint">{t("filePanel.gitError")}</p>}
    <div className="fp-file"><span className="fp-name" title={selected}>{selected || t("filePanel.preview")}</span>{selected&&<>
      <button className="icon-btn" aria-label={t("filePanel.editor")} title={t("filePanel.editor")} onClick={() => external("editor")}><ExternalLink size={14}/></button>
      <button className="icon-btn" aria-label={t("filePanel.reveal")} title={t("filePanel.reveal")} onClick={() => external("reveal")}><FolderOpen size={14}/></button></>}</div>
    {selected&&<div className="fp-tabs"><button className={mode==="preview"?"active":""} onClick={() => setMode("preview")}>{t("filePanel.preview")}</button><button className={mode==="diff"?"active":""} onClick={() => setMode("diff")}>{t("filePanel.diff")}</button></div>}
    <div className="fp-content" ref={bodyRef}>
      {!selected ? <p className="fp-hint">{t("filePanel.choose")}</p> :
      snapshot.isPending ? <p className="fp-hint" role="status">{t("filePanel.loading")}</p> :
      mode === "diff" && !change ? <p className="fp-hint">{t(snapshot.data?.changes ? "filePanel.noDiff" : "filePanel.noBase")}</p> :
      mode === "preview" && (!entry || entry.modified === "deleted") ? <p className="fp-hint">{t("filePanel.deleted")}</p> :
      content.isPending ? <p className="fp-hint" role="status">{t("filePanel.loading")}</p> :
      content.isError ? <p className="fp-error" role="alert">{String(content.error)}</p> :
      content.data?.kind==="preview" ? <p className="fp-hint">{t(isTauriRuntime()?"filePanel.native":"filePanel.desktop")}</p> :
      content.data?.kind==="binary" ? <p className="fp-hint">{content.data.text}</p> :
      content.data?.kind === "text" && mode === "preview" && /\.(json|ya?ml)$/i.test(selected)
        ? <DataOutline key={selected} text={content.data.text} path={selected} /> :
      content.data?.text ? <CodePreview text={content.data.text} diff={mode==="diff"}/> : <p className="fp-hint">{t("filePanel.noDiff")}</p>}
    </div>
    <footer className="fp-footer"><span>{t("filePanel.live")}</span><span title={t("filePanel.safe")}>{files.length} · {t("filePanel.safe")}</span></footer>
  </aside>;
}
