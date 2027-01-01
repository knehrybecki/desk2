import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PeerComputer } from "@desk2/protocol";
import "@/components/file-panel/panel.css";
import { AskFirst } from "@/components/AskFirst";
import { Dialog } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { TileViewChoices } from "@/lib/chatUi";
import { toggleChanges, useChangesPane } from "@/lib/chatView";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { supportsTileChat } from "@/lib/tileChat";
import { tilePlaces } from "@/lib/tilePlaces";
import { agentName } from "@/lib/projectView";
import { Component } from "@/routes/dc/sessions.logic";
import template from "@/routes/dc/sessions.tpl.html?raw";
import { buildSesModel, type SessionThreadOverride } from "@/routes/sessionsModel";
import { waitingRows } from "@/routes/sessionsWaiting";
import { DeskContext, useDesk } from "@/state/deskContext";
import { useSwarmWords } from "@/routes/flow/swarmOpen";
import { InTerminal, PeerChatPane } from "./PeerChatPane";
import { usePeerDesk } from "./peerDesk";
import { ClosedPanel, HostHead } from "./PeerParts";
import type { PeerLink } from "./peerLink";
import { usePeers, usePeerState } from "./peers";
import { faultText, fill } from "./peerWords";

const NEW = "desk2:peer-new";
/** ⌘N and the palette, when the work is on another computer. */
export const newPeerSession = () => window.dispatchEvent(new Event(NEW));

const activeKey = (id: string) => `desk2.peer-slug.${id}`;

/**
 * Sesje of another computer. The screen and the chat are the ones of Desk; what they show and do comes only from
 * `link`. Nothing here calls this computer's own commands, so a path or a session of the two cannot be mixed up.
 */
export function PeerSessions({ computer, link }: { computer: PeerComputer; link: PeerLink }) {
  const tr = useTr();
  const toast = useToast();
  const own = useDesk();
  const { wanted } = usePeers();
  const state = usePeerState(link);
  const board = state.board!;
  const words = useSwarmWords();
  const name = computer.name;
  const only = fill(tr("Na razie tylko na {name}"), { name });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 15_000); return () => clearInterval(timer); }, []);
  const [active, setActiveSlug] = useState<string | null>(() => { try { return localStorage.getItem(activeKey(computer.id)); } catch { return null; } });
  const setActive = useCallback((slug: string | null) => {
    setActiveSlug(slug);
    try { if (slug) localStorage.setItem(activeKey(computer.id), slug); } catch { /* only for the next time */ }
  }, [computer.id]);
  const [hosts, setHosts] = useState<Record<string, HTMLElement>>({});
  const [terms, setTerms] = useState<Record<string, HTMLElement>>({});
  const [, setFront] = useState<Record<string, HTMLElement>>({});
  const place = useMemo(() => tilePlaces({ term: setTerms, chat: setHosts, front: setFront }), []);
  const [fresh, setFresh] = useState<{ project: string } | null>(null);
  const [ended, setEnded] = useState<string | null>(null);
  const [closing, setClosing] = useState<string | null>(null);
  const shortcuts = useRef<((id: string) => boolean) | null>(null);
  const keys = useRef<((e: React.KeyboardEvent) => void) | null>(null);
  const online = state.link === "on";

  // A session asked for from a notice; it may be on the list only with the next answer.
  useEffect(() => {
    const slug = wanted.current;
    if (!slug || ![...board.sessions, ...board.hidden].some((s) => s.slug === slug)) return;
    wanted.current = null;
    setActive(slug);
  });
  useEffect(() => {
    const open = () => setFresh({ project: "" });
    const press = (e: Event) => { if (shortcuts.current?.((e as CustomEvent<string>).detail)) e.preventDefault(); };
    // Taken here, so a path of the other computer is never opened on this one.
    const file = (e: Event) => { e.preventDefault(); toast(only); };
    window.addEventListener(NEW, open);
    window.addEventListener("desk-shortcut", press);
    window.addEventListener("desk-open-project-file", file);
    return () => { window.removeEventListener(NEW, open); window.removeEventListener("desk-shortcut", press); window.removeEventListener("desk-open-project-file", file); };
  }, [only, toast]);

  const { layout, accounts, desk } = usePeerDesk(link, board, only, active, setActive);
  const tiles = useMemo(() => new Map(board.chats.map((c) => [c.slug, c])), [board.chats]);
  const model = useMemo(() => buildSesModel({
    projects: board.projects, sessions: board.sessions, hidden: board.hidden, states: board.states, branches: new Map(board.branches), dirtyCounts: new Map(board.dirty),
    missingFolders: new Map(board.missing), layout, now, accounts, tr, threadOverrides: new Map(board.chats.flatMap((c) => (c.look ? [[c.slug, c.look as unknown as SessionThreadOverride] as const] : []))),
    chatNames: new Map(board.chats.flatMap((c) => (c.name ? [[c.slug, c.name] as const] : []))),
  }), [board, layout, now, accounts, tr]);
  // What each tile shows is said by the computer that has it.
  const views = useMemo(() => new TileViewChoices(), []);
  useMemo(() => { for (const c of board.chats) views.set(c.slug, c.view); }, [views, board.chats]);
  const waiting = useMemo(() => waitingRows({ sessions: model.sessions, projects: model.projects, pending: (slug) => tiles.get(slug)?.asks ?? null, states: board.states, notices: [], swarms: [], words, now }), [model, tiles, board.states, words, now]);

  const slugs = Object.keys(hosts).sort().join("\n");
  useEffect(() => { link.watch(slugs ? slugs.split("\n") : []); }, [link, slugs]);
  useEffect(() => () => link.watch([]), [link]);

  const fail = (e: unknown) => toast(faultText(e, name, tr));
  const open = async (project: string, agent: string, more: { branch?: string; account?: string; task?: string } = {}) => {
    const slug = await link.open({ project, agent, ...(more.branch && { branch: more.branch }), ...(more.account && { account: more.account }) });
    setActive(slug);
    if (more.task) void link.send(slug, more.task, []);
  };
  const launch = (project: string, agent: string) => {
    if (!online) return toast(fill(tr("Brak połączenia z {name}."), { name }));
    const agents = board.agents.filter((a) => a.installed && supportsTileChat(a.id));
    void open(project, (agents.find((a) => a.id === agent) ?? agents[0])?.id ?? "claude").catch(fail);
  };
  const no = () => { toast(only); };
  const refuse = () => Promise.reject(only);
  const actions = {
    launch, launchFrom: (path: string, agent: string) => launch(path, agent),
    reopen: async (path: string) => launch(path, "claude"),
    focus: setActive, closeSession: (slug: string) => setClosing(slug),
    setFont: () => {}, saveLayout: async () => {},
    // They work only on the computer with the files; the template shows them disabled, and a shortcut says why.
    open: refuse, wakeProject: refuse, wakeSession: refuse, showSessions: refuse, rename: refuse, renameSession: refuse, setAutostart: refuse, loadBranches: refuse, switchBranch: refuse,
    listFiles: refuse, readProjectFile: refuse, saveProjectFile: refuse, showNativeFile: refuse, reveal: refuse, createWorktree: refuse, cloudDecide: refuse, cloudAct: refuse, openCloudSession: refuse,
    closeWorktree: no, closeProject: no, sleepSession: no, restoreClosed: no, switchAccount: no, openRole: no, openBrowser: no, closeBrowser: () => {}, hideNativePreview: () => {}, closeNativePreview: () => {},
    reviewCloud: no, openCloudConsent: no,
  };
  // Until somebody chooses one, the screen shows the first.
  const shown = active && model.sessions.some((s) => s.slug === active) ? active : null;
  const openSlug = shown ?? Object.keys(hosts)[0] ?? null;
  // A session just opened comes with the next list, and after a start of Desk there the old ones come back one by one.
  // Until then no other tile takes the keyboard: it would be chosen instead.
  const coming = !!active && !shown && active !== ended;
  const activeChat = link.threads.idOf(openSlug ?? "");
  const changesOpen = useChangesPane(activeChat).open;
  const closed = closing ? model.sessions.find((s) => s.slug === closing) : undefined;
  const overlay = !!fresh || !!closing || own.paletteOpen || own.locked;
  return (
    <DeskContext.Provider value={desk}>
      <div className="file-panel-layout"><div className="file-panel-main"><DcView
        template={template}
        logic={Component}
        tr={tr}
        props={{
          model, actions, toast, tr, activeSlug: active, fontSize: layout.fontSize, home: board.home, layout, tileViews: views, place, keys: layout.keys, isTauri: false, overlayOpen: overlay,
          peer: { only }, hostHead: (head: { count: number; open: boolean; toggle: (e: unknown) => void }) => <HostHead {...head} />,
          go: (s: Screen) => { window.location.hash = `#${SCREEN_ROUTE[s]}`; },
          openSettings: (tab: string) => { window.location.hash = `#${SCREEN_ROUTE.opcje}?tab=${tab}`; },
          startupRestoring: !!board.restoring, closed: [], waiting, workflows: [], workflowStatus: "ready", worktreesOnDisk: () => false, changesOpen, browserOpen: false,
          toggleChanges: openSlug && hosts[openSlug] ? () => toggleChanges(activeChat) : undefined,
          bindShortcutRef: (fn: ((id: string) => boolean) | null) => { shortcuts.current = fn; },
          bindKeysRef: (fn: ((e: React.KeyboardEvent) => void) | null) => { keys.current = fn; },
          openNew: () => setFresh({ project: "" }), openRun: no, openHelper: no, openHistory: no,
        }}
      /></div>
        <ClosedPanel only={only} />
      </div>
      <div style={{ display: "contents" }} onKeyDown={(e) => keys.current?.(e)}>
        {Object.entries(hosts).map(([slug, host]) => createPortal(
          <div className="dc-talk chat-tile" onFocus={() => setActive(slug)}>
            <div className="sheet grow" style={{ flex: 1 }}><PeerChatPane link={link} computer={computer} slug={slug} layout={layout} focusInput={openSlug === slug && !overlay && !coming} /></div>
          </div>, host, `chat-${slug}`))}
        {Object.entries(terms).map(([slug, host]) => createPortal(<InTerminal name={name} onNew={() => { const s = board.sessions.find((x) => x.slug === slug); if (s) launch(s.path, s.agent); }} />, host, `term-${slug}`))}
      </div>
      {fresh && <NewSession computer={computer} projects={model.projects.map((p) => p.path)} board={board} onClose={() => setFresh(null)} onOpen={async (what) => { await open(what.project, what.agent, what); setFresh(null); }} offline={!online} />}
      {closing && (
        <Dialog label={tr("Zakończyć sesję")} onClose={() => setClosing(null)} className="pk-dialog">
          <h2>{fill(tr("Zakończyć „{title}” na {name}?"), { title: closed?.title ?? closing, name })}</h2>
          <AskFirst label={tr("Zakończyć sesję")} question={tr("Agent przestanie pracować. Rozmowa zostaje zapisana na tamtym komputerze.")} yes={tr("Zakończ sesję")} busy={!online} onNo={() => setClosing(null)}
            onYes={() => { const slug = closing; setClosing(null); setEnded(slug); void link.ask({ kind: "close", slug }).catch(fail); }} />
        </Dialog>
      )}
    </DeskContext.Provider>
  );
}

/** A chat there with its first task. The task waits here until the connection has carried it. */
function NewSession({ computer, projects, board, offline, onClose, onOpen }: {
  computer: PeerComputer; projects: string[]; board: NonNullable<ReturnType<typeof usePeerState>["board"]>; offline: boolean; onClose: () => void;
  onOpen: (what: { project: string; agent: string; branch?: string; task?: string }) => Promise<void>;
}) {
  const tr = useTr();
  const all = useMemo(() => board.projects.filter((p) => !p.worktreeOf).sort((a, b) => Number(projects.includes(b.path)) - Number(projects.includes(a.path)) || b.lastActiveMs - a.lastActiveMs), [board.projects, projects]);
  const agents = board.agents.filter((a) => a.installed && supportsTileChat(a.id));
  const [project, setProject] = useState(all[0]?.path ?? "");
  const [agent, setAgent] = useState(agents[0]?.id ?? "claude");
  const [branch, setBranch] = useState("");
  const [task, setTask] = useState("");
  const [busy, setBusy] = useState(false);
  const [fault, setFault] = useState("");
  const git = all.find((p) => p.path === project)?.isGit;
  const start = async () => {
    setBusy(true);
    setFault("");
    try { await onOpen({ project, agent, branch: branch.trim() || undefined, task: task.trim() || undefined }); }
    catch (e) { setFault(faultText(e, computer.name, tr)); setBusy(false); }
  };
  return (
    <Dialog label={fill(tr("Nowa sesja na {name}"), { name: computer.name })} onClose={onClose} className="pk-dialog">
      <h2>{fill(tr("Nowa sesja na {name}"), { name: computer.name })}</h2>
      <form className="stack" style={{ gap: 12 }} onSubmit={(e) => { e.preventDefault(); void start(); }}>
        <label className="lbl">{tr("Projekt")}<select className="field" value={project} onChange={(e) => setProject(e.target.value)}>{all.map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}</select></label>
        <label className="lbl">{tr("Agent")}<select className="field" value={agent} onChange={(e) => setAgent(e.target.value)}>{agents.map((a) => <option key={a.id} value={a.id}>{agentName(a.id)}</option>)}</select></label>
        <label className="lbl">{tr("Pierwsze zadanie")}<textarea className="field" rows={3} autoFocus value={task} onChange={(e) => setTask(e.target.value)} placeholder={tr("Co agent ma zrobić?")}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !busy && !offline && project) { e.preventDefault(); void start(); } }} /></label>
        {git && <label className="lbl">{tr("Osobna gałąź (opcjonalnie)")}<input className="field mono" value={branch} onChange={(e) => setBranch(e.target.value)} spellCheck={false} autoCorrect="off" autoCapitalize="none" autoComplete="off" /></label>}
        {fault && <p className="t-rose" role="alert">{fault}</p>}
        <div className="pk-acts">
          <button type="submit" className="btn-primary" disabled={busy || offline || !project}>{tr(busy ? "Otwieram" : "Zacznij")}</button>
          <button type="button" className="btn-ghost" onClick={onClose}>{tr("Anuluj")}</button>
        </div>
      </form>
    </Dialog>
  );
}
