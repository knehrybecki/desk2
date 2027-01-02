// @ts-nocheck -- logic ported from Sesje.dc.html (mockup runtime contract); real sessions come in through props.model (routes/sessionsModel.ts) and actions (routes/sessions.tsx).
import { createElement, Fragment } from "react";
import { SessionConflictBadge } from "@/components/conflicts/SessionConflictStack";
import { avatarToneStyle } from "@/components/AgentAvatar";
import { FrontHeaderSwitcher, FrontTreeRow } from "@/components/front/FrontSessionSlot";
import { WaitingList } from "@/components/kit/work/WaitingList";
import { SessionsCleanupPopover } from "@/components/SessionsCleanupPopover";
import { SWARM } from "../sessionsWaiting";
import { EverySecond } from "@/components/EverySecond";
import { PriceMark } from "@/components/PriceMark";
import { helperModel, wakesText } from "@/lib/background";
import { modelTitle } from "@/lib/modelPrice";
import { withColumns } from "@/lib/arrange";
import { DCLogic } from "@/dc/logic";
import { hasTileChat, TileViewChoices } from "@/lib/chatUi";
import { displayCombo, focusShortcutIndex, matchesKeyEvent } from "@/lib/keys";
import { fmtKey, hasDeskModifier } from "@/lib/platform";
import { listMotion } from "@/lib/listMotion";
import { prefersReducedMotion as isReducedMotion } from "@desk2/ui";
import { restOutOfView } from "@/lib/restOutOfView";
import { projectIconPath } from "@/lib/projectIcons";
import { dropFileDraft, fileDraft, fileDraftsIn, fileDraftSaved, keepFileDraft, sameText } from "@/lib/fileDrafts";
import { readFolds, storeFolds, withFolds } from "@/lib/treeFolds";
import { classifyFile, isNativePreviewKind, normalizePreviewUrl, parseDelimitedRows } from "../filesModel";
import { allNestedElsewhere, branchRows, claudeCacheCountdown, foldedUnder, gridColumns, MAX_COLUMNS, nestSessions, orderedSessions, pickPreviewFile, resolveProjectRoleAccess, worktreeBranchInput, worktreePathPreview } from "../sessionsModel";
import { focusQuietly, forgetQuietFocus, isQuietFocus } from "@/lib/quietFocus";
import { cloudBanner,cloudNote, cloudTreeHint, isCloudActive, isCloudAvailable, serviceForAgent, withoutTask } from "@/lib/cloud";
import { adoptSessionToManager, detachSessionFromManager } from "@/lib/managerLedger";

const IC_CLOUD = 'M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z';
const IC_SHIELD = 'M12 2c3 2 5 3 8 3v6q0 7-8 11-8-4-8-11V5q3 0 8-3zM12 8v4m0 4h.01';
const IC_ERR = 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v6m0 3h.01';
const IC_BACK = 'M12 4v11m-5-5 5 5 5-5M4 20h16';

const IC_LAPTOP = 'M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16';
const IC_SERVER = 'M2 6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM2 14a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM6 8h.01M6 16h.01';
const IC_SPIN = 'M21 12a9 9 0 1 1-6.219-8.56';
/** Work in the background: two arcs, so it differs from work by its shape as well. */
const IC_BEHIND = 'M3.54 8.92a9 9 0 0 1 16.92 0M20.46 15.08a9 9 0 0 1-16.92 0';
const IC_CLOCK = 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3 2';
const IC_MOON = 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z';
const IC_CHECK = 'm5 12 4 4L19 6';
const IC_DOT = 'M12 12m-4 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0';
const IC_CHEV_DOWN = 'm6 9 6 6 6-6';
const IC_CHEV_RIGHT = 'm9 18 6-6-6-6';
const IC_CHEV_UP = 'm18 15-6-6-6 6';
const IC_CHAT = 'M21 14a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z';
const IC_TERMINAL = 'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM8 9l3 3-3 3M13 15h4';
const IC_VIEW_GRID = 'M3 3h7v10H3zM14 3h7v6h-7zM14 13h7v8h-7zM3 17h7v4H3z';
const IC_VIEW_FULL = 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7';
const IC_VIEW_PREV = 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM14 3v18';
const IC_LAY_STACK = 'M3 4h18v7H3zM3 13h18v7H3z';
const IC_LAY_ROW = 'M3 4h8v16H3zM13 4h8v16h-8z';
const IC_LAY_TABS = 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 9h18M9 5v4';
const IC_MIN = 'M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7';

const HOSTS = [
  { id: 'local', name: 'Ten Mac', detail: '', icon: IC_LAPTOP }
];

const WT_HOST_OPTS = [
  { id: 'local', label: 'Ten komputer (lokalnie)', hostId: 'local' }
];

const WT_AGENTS = [
  { id: 'claude', label: 'Claude Code', model: 'Claude Opus' },
  { id: 'codex', label: 'Codex', model: 'Codex' },
  { id: 'gemini', label: 'Gemini', model: 'Gemini' },
  { id: 'shell', label: 'Tylko shell', model: 'shell' }
];

const PERMISSIONS = ['Tylko czytanie', 'Pyta o zgodę', 'YOLO'];
const MODEL_CYCLE = [
  { short: 'Opus', full: 'Claude Opus' },
  { short: 'Sonnet', full: 'Claude Sonnet' },
  { short: 'Codex', full: 'Codex' },
  { short: 'Gemini', full: 'Gemini' }
];

const BLANK_SESSION = {
  view: 'term', draft: '', permIdx: 2, modelIdx: 0, isWorker: false, openWork: false, taskOpen: false, metaOpen: false,
  request: '', report: '', duration: '', readFile: '', file: '', workers: [], logs: [], replies: []
};

/** The model counts `elapsed` anew at every reading; between them it is counted from `readAt`. */
function workedFor(sess) {
  return fmtElapsed(sess.elapsed + (sess.readAt ? (Date.now() - sess.readAt) / 1000 : 0));
}

function fmtElapsed(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? m + ' min ' + String(r).padStart(2, '0') + ' s' : r + ' s';
}

function parseMdBlocks(md) {
  const out = [];
  const lines = String(md || '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw) continue;
    if (raw.startsWith('## ')) out.push({ isH1: false, isH2: true, isP: false, isLi: false, text: raw.slice(3) });
    else if (raw.startsWith('# ')) out.push({ isH1: true, isH2: false, isP: false, isLi: false, text: raw.slice(2) });
    else if (raw.startsWith('- ')) out.push({ isH1: false, isH2: false, isP: false, isLi: true, text: raw.slice(2) });
    else out.push({ isH1: false, isH2: false, isP: true, isLi: false, text: raw });
  }
  return out;
}

function parseCsv(csv, sep = ',') {
  const rows = parseDelimitedRows(String(csv || ''), sep);
  if (!rows.length) return { headers: [], rows: [] };
  return {
    headers: rows[0].map((c) => ({ val: c.text })),
    rows: rows.slice(1).map((r) => ({ cells: r.map((c) => ({ val: c.text })) }))
  };
}


/** In a split view a session asked for that is in neither pane takes the pane that has the focus. */
function splitSlot(state, id) {
  if (!state.split || state.mode !== 'full' || id === state.pairA || id === state.pairB) return {};
  return state.focusedSess === state.pairB ? { pairB: id } : { pairA: id };
}

function statusMeta(st) {
  if (st === 'working') return { icon: IC_SPIN, stateText: 'pracuje', working: true, badge: 'badge se-status badge--emerald', dot: 'dot dot--emerald is-work' };
  // A build or a test suite of it stands in the queue of heavy work.
  if (st === 'background') return { icon: IC_BEHIND, stateText: 'pracuje w tle', working: false, badge: 'badge se-status', dot: 'dot dot--emerald is-background' };
  if (st === 'wakes') return { icon: IC_CLOCK, stateText: '', working: false, badge: 'badge se-status', dot: 'dot' };
  if (st === 'queued') return { icon: IC_CLOCK, stateText: 'w kolejce', working: false, badge: 'badge se-status', dot: 'dot' };
  if (st === 'waiting') return { icon: IC_DOT, stateText: 'czeka', working: false, badge: 'badge se-status badge--amber', dot: 'dot dot--amber is-ask' };
  if (st === 'error') return { icon: IC_ERR, stateText: 'błąd', working: false, badge: 'badge se-status badge--rose', dot: 'dot dot--rose is-bad' };
  if (st === 'finished') return { icon: IC_CHECK, stateText: 'zakończony', working: false, badge: 'badge se-status badge--emerald', dot: 'dot dot--emerald' };
  return { icon: IC_CHECK, stateText: 'bezczynny', working: false, badge: 'badge se-status', dot: 'dot' };
}

/** The state icon of a session in the list; Rozmowy draws the same one. */
export function treeStatusMeta(st) {
  if (st === 'working') return { icon: IC_SPIN, stateText: 'pracuje', working: true };
  if (st === 'background') return { icon: IC_BEHIND, stateText: 'pracuje w tle', working: false };
  // Its words have a time: `wakesText`.
  if (st === 'wakes') return { icon: IC_CLOCK, stateText: '', working: false };
  if (st === 'queued') return { icon: IC_CLOCK, stateText: 'czeka w kolejce', working: false };
  if (st === 'waiting') return { icon: IC_DOT, stateText: 'czeka na Ciebie', working: false };
  if (st === 'error') return { icon: IC_ERR, stateText: 'błąd', working: false };
  if (st === 'finished') return { icon: IC_CHECK, stateText: 'zakończony', working: false };
  return { icon: IC_CHECK, stateText: 'gotowe', working: false };
}

/** Size of a menu of a tile at most (`.se .menu`). */
const MENU_WIDTH = 238;
const MENU_HEIGHT = 320;

export class Component extends DCLogic {
  constructor(props) {
    super(props);
    this.tileViews = props.tileViews || new TileViewChoices();
    const startMode = props && props.req && props.req.mode === 'grid' && props.req.n ? 'grid' : 'full';
    this.state = {
      mode: startMode,
      barMenu: false,
      barMore: false,
      layout: (props && props.layout && props.layout.tileLayout) || 'stack',
      font: Math.max(10, Math.min(18, (props && props.fontSize) || 12)),
      showTree: true,
      drawer: false,
      split: false,
      pairA: null,
      pairB: null,
      reflow: false,
      // Not in the model: a new one comes with every event of an agent, and would open the tree again.
      folds: readFolds(),
      projects: [],
      sessions: [],
      focusedProj: null,
      focusedSess: null,
      activeTabByProj: {},
      branchList: {},
      renamingId: null,
      renamingAt: '',
      rename: '',
      branchMenuId: null,
      moreMenuId: null,
      moreMenuPos: null,
      branchMenuPos: null,
      splitQuery: '',
      // Files only: web pages open in the browser beside the session (actions.openBrowser).
      previewKind: 'md',
      previewUrl: '',
      previewAddr: '',
      addrHistory: [],
      addrIdx: 0,
      previewWide: false,
      pvEdit: false,
      pvDraft: '',
      /** The text on the disk that the edit began from, and whether the disk has another one by now. */
      pvBase: '',
      pvChanged: false,
      pvFiles: [],
      pvFilesProj: '',
      pvProjectPath: '',
      pvRelPath: '',
      pvAbsPath: '',
      pvText: '',
      pvLoading: false,
      pvError: '',
      pvSaving: false,
      wtModal: false,
      adoptConfirm: null as null | { slug: string; managerSlug: string; title: string },
      wtBusy: false,
      wtProj: '',
      wtHost: 'local',
      wtSource: 'branch',
      wtQuery: '',
      wtTask: '',
      wtAgent: 'claude',
      wtAdv: false,
      wtBase: '',
      wtAnother: false,
      wtAssessment: null,
      cloudWhyById: {},
      localToast: null
    };
    this.timers = [];
    this.alive = true;
    this.wtAssessSeq = 0;
    this.pvSeq = 0;
    this.pvListSeq = 0;
    this.pvSavingKeys = new Set();
    this.pvLoadingProj = '';
    this.lastNativeKey = '';
    this.streamIdx = {};
    this.streamTurn = 0;
    this.seq = 1;
    this.toastSeq = 0;
    this.rootEl = null;
    // The same function each time, or React would take the list away and give it back with every render.
    this.treeRef = listMotion('.se-proj, .se-work-row, .se-item-row, .se-helper');
    this.boardRef = listMotion('.frame, .sess', { settle: false });
    this.revealed = null;
    this.revealing = 0;
    this.shownTab = null;
    this.tabFrame = 0;
    this.syncedModel = null;
    this.syncedActiveSlug = null;
    this.appliedActiveSlug = null;
    this.previewReturn = { mode: startMode, split: false };
  }

  componentDidMount() {
    // React StrictMode unmounts and remounts the same controller instance in dev.
    this.alive = true;
    this.props.bindShortcutRef?.((id) => this.runShortcutAction(id));
    this.props.bindKeysRef?.((e) => this.handleKeyDown(e));
  }

  componentDidUpdate(prevProps) {
    const r = this.props.req;
    const pr = prevProps && prevProps.req;
    if (r && r.n !== undefined && (!pr || r.n !== pr.n)) {
      const mode = r.mode === 'full' ? 'full' : 'grid';
      this.setState({ mode, split: mode === 'full' ? this.state.split : false, branchMenuId: null, moreMenuId: null });
    }
    if (this.state.mode === 'preview') {
      const proj = this.activePreviewProject();
      if (proj && this.state.pvFilesProj !== proj.path && this.pvLoadingProj !== proj.path) {
        void this.loadPreviewFiles(proj.path, this.state.previewKind);
      }
    }
    this.syncNativePreview();
    this.revealFocused();
    this.revealTab();
  }

  /** Scrolls the work tree to a session the person has just gone to, with its project row when both fit. */
  revealFocused() {
    const tree = this.rootEl?.querySelector('.se-tree');
    const swarm = this.props.swarms?.shown;
    const id = !tree ? null : swarm ? 'swarm:' + swarm.id : this.state.focusedSess;
    if (id === this.revealed) return;
    forgetQuietFocus(this.revealed);
    this.revealed = id;
    const sess = swarm || this.state.sessions.find((x) => x.id === id);
    if (!tree || !sess || (!swarm && isQuietFocus(sess.slug))) return;
    // What is folded has no row of its own: then the row that holds it.
    const project = [...tree.querySelectorAll('.se-proj')].find((el) => el.dataset.ctxId === sess.projId);
    const own = tree.querySelector('.se-item[aria-current=true],.se-work[aria-current=true],.se-under[data-holds=true]');
    const row = own?.closest('.se-item-row,.se-work-row') ?? own;
    // Asked for now, the whole page would be measured in the middle of the switch and once more before it is drawn.
    cancelAnimationFrame(this.revealing);
    this.revealing = requestAnimationFrame(() => {
      project?.scrollIntoView?.({ block: 'nearest' });
      row?.scrollIntoView?.({ block: 'nearest' });
    });
  }

  /** Brings the chosen tab into its strip when it stands outside. Only the strip scrolls, never the page around it. */
  revealTab() {
    const tab = this.rootEl?.querySelector('.ftabs > .ftab[data-on=true]');
    const id = tab?.dataset.tab ?? null;
    this.holdTab(tab ?? null);
    if (id === this.shownTab) return;
    // A strip that has just come stands at once where it should.
    const glide = this.shownTab !== null && !isReducedMotion();
    this.shownTab = id;
    cancelAnimationFrame(this.tabFrame);
    if (!tab) return;
    this.tabFrame = requestAnimationFrame(() => this.bringTab(tab, glide));
  }

  bringTab(tab, glide) {
    const strip = tab.parentElement;
    if (!strip) return;
    const at = tab.getBoundingClientRect();
    const room = strip.getBoundingClientRect();
    const by = at.left < room.left || at.width > room.width ? at.left - room.left : Math.max(0, at.right - room.right);
    if (by) strip.scrollTo({ left: strip.scrollLeft + by, behavior: glide ? 'smooth' : 'auto' });
  }

  /** The chosen tab stays whole also when its name comes later (a session from History) or the window gets narrower. */
  holdTab(tab) {
    if (tab === this.heldTab) return;
    this.heldTab = tab;
    this.tabSize?.disconnect();
    this.tabSize = null;
    if (!tab?.parentElement || typeof ResizeObserver === 'undefined') return;
    // The first call only tells the sizes of now; `revealTab` sees to those.
    let first = true;
    this.tabSize = new ResizeObserver(() => {
      if (first) first = false;
      else this.bringTab(tab, false);
    });
    this.tabSize.observe(tab);
    this.tabSize.observe(tab.parentElement);
  }

  /** An ordinary wheel only turns up and down; over the tabs it goes along them. */
  wheelTabs = (e) => {
    const strip = e.currentTarget;
    if (e.ctrlKey || e.shiftKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX) || strip.scrollWidth <= strip.clientWidth) return;
    // Lines and pages instead of pixels, as some mice count.
    strip.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? strip.clientWidth : 1);
  };

  componentWillUnmount() {
    this.alive = false;
    cancelAnimationFrame(this.tabFrame);
    cancelAnimationFrame(this.revealing);
    this.holdTab(null);
    this.pvLoadingProj = '';
    this.lastNativeKey = '';
    this.props.bindShortcutRef?.(null);
    this.props.bindKeysRef?.(null);
    this.props.actions?.closeNativePreview?.();
    this.timers.forEach((id) => {
      clearTimeout(id);
      clearInterval(id);
    });
    this.timers = [];
  }

  later(fn, ms) {
    const id = setTimeout(fn, ms);
    this.timers.push(id);
    return id;
  }

  notify(text, actLabel, run) {
    const toast = this.props.toast;
    if (typeof toast === 'function') {
      toast(text, actLabel, run);
      return;
    }
    const id = ++this.toastSeq;
    this.setState({ localToast: { id, text, actLabel: actLabel || '', run: run || null } });
    this.later(() => {
      this.setState((s) => (s.localToast && s.localToast.id === id ? { localToast: null } : null));
    }, 4500);
  }

  goTo(screen, fallback) {
    const go = this.props.go;
    if (typeof go === 'function') go(screen);
    else this.notify(fallback || ('Nawigacja → ' + screen + ' (dostępne w pełnej aplikacji).'));
  }

  /** Mirrors the real sessions/projects (props.model) into the mockup's state, keeping UI-only fields. */
  sync() {
    const model = this.props.model;
    const active = this.props.activeSlug;
    const swarm = this.props.swarms?.shown ?? null;
    // Back from a swarm: the session chosen meanwhile may be the active one from before.
    const externalFocus = active !== this.syncedActiveSlug || (!!this.syncedSwarm && !swarm);
    // Keep waiting for a saved active session until it actually arrives in the model
    // (without tmux, only sleeping sessions exist while startup restore is still running).
    const pendingActive = !!active && this.appliedActiveSlug !== active;
    this.syncedSwarm = swarm;
    if (!model || (model === this.syncedModel && !externalFocus)) return;
    this.syncedModel = model;
    this.syncedActiveSlug = active;
    const prevP = new Map(this.state.projects.map((p) => [p.id, p]));
    const prevS = new Map(this.state.sessions.map((x) => [x.id, x]));
    const projects = model.projects.map((p) => {
      const o = prevP.get(p.id);
      return { ...p, collapsed: o ? o.collapsed : false, weight: o ? o.weight : p.weight, branches: o ? o.branches : [] };
    });
    if (!this.props.startupRestoring) this.tileViews.retain(model.sessions.map((x) => x.id));
    const sessions = model.sessions.map((x) => ({
      ...BLANK_SESSION, ...(prevS.get(x.id) || {}), ...x,
      view: x.orphan ? 'chat' : this.tileViews.get(x.id, x.agent, this.props.layout, window.location.hash, x.workflow),
    }));
    // A slug is used again: what was folded under an ended session does not fold a new one.
    const present = new Set(sessions.map((x) => x.id));
    const ended = [...prevS.keys()].filter((id) => !present.has(id) && this.state.folds.has('session:' + id)).map((id) => 'session:' + id);
    if (ended.length) storeFolds(ended, false);
    const requested = sessions.find((x) => x.slug === active);
    if (requested) this.appliedActiveSlug = active;
    // Desk on the other computer has just started and still brings its sessions back: the chosen one is chosen again when it comes.
    else if (!active || this.props.peer) this.appliedActiveSlug = null;
    const wantRequested = (externalFocus || pendingActive) && requested;
    // A session that has just fallen asleep gives the focus to an awake one, so that the next ⌘Q has something to act on.
    const last = sessions.find((x) => x.id === this.state.focusedSess);
    const awake = last?.slept && prevS.has(last.id) && !prevS.get(last.id).slept
      ? sessions.find((x) => !x.slept && x.projId === last.projId) || sessions.find((x) => !x.slept) : null;
    const fs = wantRequested || awake || last || requested || sessions[0];
    // Not the person's choice: the focused session is gone or asleep and Desk takes another.
    if (this.state.focusedSess && !wantRequested && fs && (awake || !last)) focusQuietly(fs.slug);
    const live = projects.find((p) => p.inGrid && !p.empty);
    if (wantRequested) {
      const target = projects.find((p) => p.id === requested.projId);
      if (target) target.collapsed = false;
    }
    this.state = {
      ...this.state, ...(wantRequested ? splitSlot(this.state, requested.id) : {}),
      projects, sessions, folds: withFolds(this.state.folds, ended, false), focusedSess: fs?.id ?? null,
      focusedProj: fs?.projId ?? live?.id ?? null,
      activeTabByProj: fs ? { ...this.state.activeTabByProj, [fs.projId]: fs.id } : this.state.activeTabByProj,
    };
  }

  triggerReflow() {
    this.setState((s) => {
      const projects = s.projects.map((p, i) => ({
        ...p,
        weight: p.approvalPending ? 1.35 : p.empty ? 0.85 : (i % 2 === 0 ? 1.05 : 1)
      }));
      return { reflow: true, projects };
    });
    this.notify('Ułożono kafelki.');
    if (!isReducedMotion()) {
      this.later(() => this.setState({ reflow: false }), 400);
    } else {
      this.setState({ reflow: false });
    }
  }

  setFont(n) {
    this.setState({ font: n });
    if (this.props.actions) this.props.actions.setFont(n);
  }

  focusSession(sessId) {
    const s = this.state;
    const sess = s.sessions.find((x) => x.id === sessId);
    if (!sess) return;
    if (this.props.actions) this.props.actions.focus(sess.slug);
    this.setState((prev) => ({
      ...splitSlot(prev, sess.id),
      focusedSess: sess.id,
      focusedProj: sess.projId,
      drawer: false,
      activeTabByProj: { ...prev.activeTabByProj, [sess.projId]: sess.id },
      projects: prev.projects.map((p) => (p.id === sess.projId ? { ...p, inGrid: true, empty: false, collapsed: false } : p))
    }));
  }

  /** A row of "Czeka na Ciebie": opens the session or the swarm, and never answers for the owner. */
  openWaiting(id) {
    if (id.startsWith(SWARM)) {
      this.props.swarms.show(id.slice(SWARM.length));
      this.setState({ drawer: false });
      return;
    }
    const sess = this.state.sessions.find((x) => x.id === id);
    const proj = sess && this.state.projects.find((p) => p.id === sess.projId);
    if (proj) this.props.setProjectFrontOpen?.(proj.path, false);
    this.focusSession(id);
  }

  /** What an empty project offers: its hidden sessions, its closed ones, or a new one. */
  reopenText(proj) {
    if (proj.hidden?.length) return this.tr('Pokaż projekt');
    return this.closedOf(proj) ? this.tr('Przywróć projekt') : this.tr('Otwórz sesję');
  }

  closedOf(proj) {
    return (this.props.closed || []).find((r) => r.kind === 'project' && r.path === proj.path);
  }

  reopenProject(projId) {
    const proj = this.state.projects.find((p) => p.id === projId);
    if (!proj) return;
    const live = this.state.sessions.find((x) => x.projId === projId && !x.slept);
    if (live) { this.focusSession(live.id); return; }
    const sleeping = this.state.sessions.find((x) => x.projId === projId && x.slept);
    if (sleeping && this.props.actions.wakeProject) {
      this.props.actions.wakeProject(proj.path).catch((e) => this.notify(String(e)));
      return;
    }
    if (proj.hidden?.length) {
      this.props.actions.showSessions(proj.hidden).catch((e) => this.notify(String(e)));
      return;
    }
    const closed = this.closedOf(proj);
    if (closed) { this.props.actions.restoreClosed(closed.id); return; }
    this.props.actions.reopen(proj.path)
      .then(() => this.notify(this.tr('Otwarto ponownie {name}.', { name: proj.name })))
      .catch((e) => this.notify(String(e)));
  }

  addSecondSession() {
    const s = this.state;
    const proj = s.projects.find((p) => p.id === s.focusedProj && p.inGrid && !p.empty) || s.projects.find((p) => p.inGrid && !p.empty);
    if (!proj) return;
    const cur = s.sessions.find((x) => x.id === s.focusedSess && x.projId === proj.id);
    if(this.props.actions.launch){this.props.actions.launch(proj.path,cur ? cur.agent : 'claude');return;}
    this.props.actions.open(proj.path, cur ? cur.agent : 'claude')
      .then(() => this.notify(this.tr('Dodano drugą sesję w {name}.', { name: proj.name })))
      .catch((e) => this.notify(String(e)));
  }

  addShellTile() {
    const s = this.state;
    const sess = s.sessions.find((x) => x.id === s.focusedSess);
    const path = sess?.wtId || this.props.home;
    if (!path) return;
    this.props.actions.open(path, 'shell')
      .then(() => this.notify(this.tr('Dodano nowy kafelek terminala.')))
      .catch((e) => this.notify(String(e)));
  }

  closeTile(projId) {
    const s = this.state;
    const proj = s.projects.find((p) => p.id === projId);
    if (!proj) return;
    this.setState({ branchMenuId: null, moreMenuId: null });
    const cloud = s.sessions.filter((x) => x.projId === projId && x.cloud);
    if (cloud.length && cloud.length === s.sessions.filter((x) => x.projId === projId).length) {
      cloud.forEach((x) => this.closeSession(x));
      return;
    }
    this.props.actions.closeProject(proj.path, proj.name);
  }

  /** Close and terminate one session, whether from the shortcut or the tab's ×. */
  closeSession(sess) {
    this.setState({ branchMenuId: null, moreMenuId: null });
    const run = sess.cloud;
    if (!run) {
      this.props.actions.closeSession(sess.slug);
      return;
    }
    if (isCloudActive(run)) {
      // One click must not throw away what the agent is doing.
      this.setState((prev) => ({ cloudWhyById: { ...prev.cloudWhyById, [run.id]: true } }));
      this.notify(this.tr('Agent w chmurze jeszcze pracuje. Zatrzymaj go na pasku pod kafelkiem.'));
      return;
    }
    void this.runCloudAction(run, 'close');
  }

  /** ⌘Q. A run in the cloud cannot sleep: it is closed, as by its ×. */
  sleepFocused() {
    const s = this.state;
    const sess = s.sessions.find((x) => x.id === s.focusedSess && x.projId === s.focusedProj);
    if (sess?.cloud) this.closeSession(sess);
    else if (sess) this.props.actions.sleepSession(sess.slug);
  }

  restoreTile() {
    this.props.actions.restoreClosed();
  }

  submitDraft() {}

  activePreviewProject() {
    const s = this.state;
    const sess = s.sessions.find((x) => x.id === s.focusedSess);
    if (sess) {
      const p = s.projects.find((pr) => pr.id === sess.projId);
      if (p) return { path: sess.wtId || p.path, name: p.name };
    }
    const p = s.projects.find((pr) => pr.id === s.focusedProj) || s.projects[0];
    return p ? { path: p.path, name: p.name } : null;
  }

  previewKindForPath(rel) {
    const kind = classifyFile(rel);
    if (kind === 'markdown') return 'md';
    if (kind === 'csv' || kind === 'tsv') return 'csv';
    if (kind === 'image') return 'img';
    return 'code';
  }

  hideNativeNow() {
    if (this.lastNativeKey !== '') {
      this.lastNativeKey = '';
      this.props.actions?.hideNativePreview?.();
    }
  }

  pushPreviewHistory(url, kind) {
    this.setState((prev) => {
      const nextHist = prev.addrHistory.slice(0, prev.addrIdx + 1);
      if (nextHist[nextHist.length - 1] !== url) nextHist.push(url);
      return {
        mode: 'preview',
        previewUrl: url,
        previewAddr: url,
        previewKind: kind,
        pvEdit: false,
        addrHistory: nextHist,
        addrIdx: nextHist.length - 1
      };
    });
  }

  /** The browser beside the session takes the place of the file preview. Without an address: its last page or the start page. */
  openBrowser(url) {
    this.setState({ barMenu: false, ...(this.state.mode === 'preview' ? this.previewReturn : {}) });
    this.props.actions?.openBrowser?.(url);
  }

  toggleBrowser() {
    if (this.props.browserOpen) { this.setState({ barMenu: false }); this.props.actions?.closeBrowser?.(); }
    else this.openBrowser();
  }

  enterPreview() {
    if (this.state.mode !== 'preview') this.previewReturn = { mode: this.state.mode, split: this.state.split };
    this.setState({ mode: 'preview', split: false });
    const proj = this.activePreviewProject();
    if (proj && this.state.pvFilesProj !== proj.path && this.pvLoadingProj !== proj.path) {
      void this.loadPreviewFiles(proj.path, this.state.previewKind);
    }
  }

  async loadPreviewFiles(projPath, wantedKind, explicitRel) {
    if (!this.props.actions?.listFiles) return;
    const seq = ++this.pvListSeq;
    this.pvLoadingProj = projPath;
    this.hideNativeNow();
    // Do not set pvFilesProj until the listing resolves so tab switches wait for it instead of reading [].
    this.setState({ pvFiles: [], pvLoading: true, pvError: '' });
    try {
      const files = await this.props.actions.listFiles(projPath);
      if (!this.alive || seq !== this.pvListSeq) return;
      this.pvLoadingProj = '';
      this.setState({ pvFiles: files, pvFilesProj: projPath });
      // Read the live tab kind (the user may have switched it while listing).
      const activeKind = this.state.previewKind;
      if (explicitRel) {
        await this.loadPreviewFile(projPath, explicitRel, wantedKind);
      } else if (fileDraftsIn(projPath).length) {
        // An edit that was left opens again, with the text that was not saved (M-42).
        await this.loadPreviewFile(projPath, fileDraftsIn(projPath).at(-1).rel);
      } else {
        const picked = pickPreviewFile(files, activeKind);
        if (picked) {
          await this.loadPreviewFile(projPath, picked, activeKind);
        } else {
          this.hideNativeNow();
          this.setState({ pvRelPath: '', pvAbsPath: '', pvText: '', pvProjectPath: projPath, pvLoading: false, pvError: '' });
        }
      }
    } catch (e) {
      if (!this.alive || seq !== this.pvListSeq) return;
      this.pvLoadingProj = '';
      // Mark pvFilesProj so componentDidUpdate does not spin retrying; reload retries explicitly.
      this.setState({ pvFilesProj: projPath, pvLoading: false, pvError: String(e) });
    }
  }

  async loadPreviewFile(projPath, rel, forcedKind, recordHistory = true) {
    const kind = forcedKind || this.previewKindForPath(rel);
    if (recordHistory) this.pushPreviewHistory(rel, kind);
    else this.setState({ mode: 'preview', previewUrl: rel, previewAddr: rel, previewKind: kind, pvEdit: false });

    const native = kind === 'img' || isNativePreviewKind(classifyFile(rel));
    if (native) {
      this.pvSeq += 1;
      const saveKey = `${projPath}\0${rel}`;
      this.setState({ pvProjectPath: projPath, pvRelPath: rel, pvAbsPath: '', pvText: '', pvLoading: false, pvError: '', pvSaving: this.pvSavingKeys.has(saveKey) });
      return;
    }
    if (!this.props.actions?.readProjectFile) return;
    this.hideNativeNow();
    const seq = ++this.pvSeq;
    const saveKey = `${projPath}\0${rel}`;
    this.setState({ pvProjectPath: projPath, pvRelPath: rel, pvAbsPath: '', pvText: '', pvLoading: true, pvError: '', pvSaving: this.pvSavingKeys.has(saveKey) });
    try {
      const res = await this.props.actions.readProjectFile(projPath, rel);
      if (!this.alive || seq !== this.pvSeq) return;
      const draft = fileDraft(projPath, rel);
      const other = !!draft && !sameText(draft.base, res.text) && !sameText(draft.source, res.text);
      const base = other ? draft.base : res.text;
      if (draft && !other) keepFileDraft(projPath, rel, draft.source, base);
      const unsaved = fileDraft(projPath, rel);
      this.setState({
        pvLoading: false, pvAbsPath: res.absPath, pvText: res.text, pvError: '', pvBase: base, pvChanged: other,
        ...(unsaved ? { pvEdit: true, pvDraft: unsaved.source } : {})
      });
    } catch (e) {
      if (!this.alive || seq !== this.pvSeq) return;
      const draft = fileDraft(projPath, rel);
      if (!draft) { this.setState({ pvLoading: false, pvAbsPath: '', pvText: '', pvError: String(e) }); return; }
      // The file is gone, but the text that was not saved is not.
      this.setState({ pvLoading: false, pvAbsPath: '', pvText: draft.base, pvError: '', pvBase: draft.base, pvEdit: true, pvDraft: draft.source, pvChanged: true });
      this.notify(String(e));
    }
  }

  selectPreviewKind(kind) {
    const proj = this.activePreviewProject();
    this.pvSeq += 1;
    this.hideNativeNow();
    this.setState({ mode: 'preview', previewKind: kind, pvEdit: false, pvError: '' });
    if (!proj) {
      this.setState({ pvRelPath: '', pvAbsPath: '', pvText: '', pvLoading: false, pvSaving: false });
      return;
    }
    // Wait for an in-flight listing for this project instead of reporting empty or starting a duplicate fetch.
    if (this.pvLoadingProj === proj.path) {
      this.setState({ pvLoading: true, pvRelPath: '', pvAbsPath: '', pvText: '' });
      return;
    }
    if (this.state.pvFilesProj !== proj.path) {
      void this.loadPreviewFiles(proj.path, kind);
      return;
    }
    const picked = pickPreviewFile(this.state.pvFiles, kind);
    if (picked) {
      void this.loadPreviewFile(proj.path, picked, kind);
    } else {
      this.hideNativeNow();
      this.setState({ pvProjectPath: proj.path, pvRelPath: '', pvAbsPath: '', pvText: '', pvLoading: false, pvError: '', pvSaving: false });
    }
  }

  syncNativePreview() {
    const actions = this.props.actions;
    if (!actions || !this.props.isTauri) return;
    const s = this.state;
    const blocked = !!this.props.overlayOpen || s.wtModal || s.killTargetId || s.barMenu || s.barMore || s.branchMenuId || s.moreMenuId;
    const isNativeFile = !!s.pvRelPath && !!s.pvProjectPath && (s.previewKind === 'img' || isNativePreviewKind(classifyFile(s.pvRelPath)));
    const shouldShow = s.mode === 'preview' && !this.props.swarms?.shown && !blocked && !s.pvEdit && !s.pvLoading && !s.pvError && isNativeFile;

    if (!shouldShow) {
      this.hideNativeNow();
      return;
    }

    const key = `file:${s.pvProjectPath}:${s.pvRelPath}`;
    if (this.lastNativeKey === key) return;
    this.lastNativeKey = key;
    actions.showNativeFile?.(s.pvProjectPath, s.pvRelPath).catch((e) => {
      if (this.alive && this.lastNativeKey === key) {
        this.lastNativeKey = '';
        this.setState({ pvError: String(e) });
      }
    });
  }

  /** The address bar of the file preview: a path in the project; a web address goes to the browser. */
  openAddress(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return;
    const web = normalizePreviewUrl(trimmed);
    if (web && !this.state.pvFiles.includes(trimmed)) {
      this.openBrowser(web);
      return;
    }
    const otherScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !/^[a-zA-Z]:[\\/]/.test(trimmed);
    const proj = this.activePreviewProject();
    if (otherScheme || !proj) {
      this.hideNativeNow();
      this.setState({ mode: 'preview', previewAddr: trimmed, pvEdit: false, pvLoading: false, pvError: this.tr('Podaj poprawny adres URL.') });
      return;
    }
    this.setState({ previewAddr: trimmed });
    void this.loadPreviewFile(proj.path, trimmed);
  }

  typePreview(value) {
    const s = this.state;
    this.setState({ pvDraft: value });
    keepFileDraft(s.pvProjectPath, s.pvRelPath, value, s.pvBase);
  }

  /** Back to the text on the disk. The message can undo it. */
  discardPreview() {
    const { pvProjectPath: project, pvRelPath: rel } = this.state;
    const draft = fileDraft(project, rel);
    if (!draft) return;
    dropFileDraft(project, rel);
    const reload = () => {
      const now = this.state;
      if (this.alive && now.pvProjectPath === project && now.pvRelPath === rel) void this.loadPreviewFile(project, rel, now.previewKind, false);
    };
    this.setState({ pvEdit: false, pvDraft: '', pvChanged: false });
    reload();
    this.notify(this.tr('Odrzucono zmiany w {path}.', { path: rel }), this.tr('Cofnij'), () => {
      keepFileDraft(project, rel, draft.source, draft.base);
      reload();
    });
  }

  /** `over`: the person knows that the file has another text by now and wants this one. */
  async savePreviewFile(over = false) {
    const s = this.state;
    const rel = s.pvRelPath;
    const projPath = s.pvProjectPath;
    const draft = s.pvDraft;
    const absPath = s.pvAbsPath || undefined;
    if (!rel || !projPath || !this.props.actions?.saveProjectFile) return;
    const saveKey = `${projPath}\0${rel}`;
    if (this.pvSavingKeys.has(saveKey)) return;
    const loadSeq = this.pvSeq;
    this.pvSavingKeys.add(saveKey);
    this.setState({ pvSaving: true });
    try {
      const written = await this.props.actions.saveProjectFile(projPath, rel, absPath, draft, over ? undefined : s.pvBase);
      this.pvSavingKeys.delete(saveKey);
      if (written !== false) fileDraftSaved(projPath, rel, draft);
      if (!this.alive) return;
      if (written === false) {
        this.setState((cur) => ({
          pvSaving: this.pvSavingKeys.has(`${cur.pvProjectPath}\0${cur.pvRelPath}`),
          ...(cur.pvProjectPath === projPath && cur.pvRelPath === rel ? { pvChanged: true } : {})
        }));
        this.notify(this.tr('Nie zapisano: {name} zmienił się na dysku.', { name: rel }));
        return;
      }
      this.setState((cur) => {
        const curKey = `${cur.pvProjectPath}\0${cur.pvRelPath}`;
        const savingPatch = { pvSaving: this.pvSavingKeys.has(curKey) };
        const sameFile = cur.pvProjectPath === projPath && cur.pvRelPath === rel && this.pvSeq === loadSeq;
        if (!sameFile) return savingPatch;
        // Preserve edits typed while the save was in flight; only exit edit mode if draft matches saved text.
        return {
          ...savingPatch,
          pvText: draft,
          pvBase: draft,
          pvChanged: false,
          pvEdit: cur.pvDraft === draft ? false : cur.pvEdit
        };
      });
      this.notify(this.tr('Zapisano {path}.', { path: rel }));
    } catch (e) {
      this.pvSavingKeys.delete(saveKey);
      if (!this.alive) return;
      this.setState((cur) => ({ pvSaving: this.pvSavingKeys.has(`${cur.pvProjectPath}\0${cur.pvRelPath}`) }));
      this.notify(String(e));
    }
  }

  cloudEnabled() {
    return isCloudAvailable(this.props.cloudStatus);
  }

  refreshCloudAssessment(projId, host, agent) {
    if (!this.cloudEnabled() || !this.props.actions?.cloudDecide) {
      this.setState({ wtAssessment: null });
      return;
    }
    const proj = this.state.projects.find((p) => p.id === projId) || this.state.projects[0];
    const wish = host === 'cloud' || host === 'here' ? host : 'auto';
    const seq = ++this.wtAssessSeq;
    if (!proj || !serviceForAgent(agent)) {
      const label = (WT_AGENTS.find((a) => a.id === agent) || {}).label || agent;
      const none = { project: proj ? proj.path : '', service: label, wish, busy: false, allowed: false, available: false, place: null, why: 'unavailable', refused: true, budgets: [] };
      this.setState({ wtAssessment: wish === 'cloud' ? none : null });
      return;
    }
    void this.props.actions.cloudDecide(proj.path, agent, wish, false)
      .then((res) => {
        if (this.alive && seq === this.wtAssessSeq) this.setState({ wtAssessment: res });
      })
      .catch(() => {
        if (this.alive && seq === this.wtAssessSeq) this.setState({ wtAssessment: null });
      });
  }

  async runCloudAction(run, actionId) {
    if (actionId === 'keep') {
      this.setState((prev) => ({ cloudWhyById: { ...prev.cloudWhyById, [run.id]: false } }));
      return;
    }
    if (actionId === 'review') {
      this.props.actions.reviewCloud(run.id);
      return;
    }
    if (actionId === 'handoff') {
      const other = run.service === 'claude' ? 'codex' : 'claude';
      try {
        await this.props.actions.open(run.workDir, other, { place: 'here', task: run.task });
        this.notify(this.tr('Przekazano zadanie do {other}.', { other: other === 'codex' ? 'Codex' : 'Claude' }));
      } catch (e) {
        this.notify(String(e));
      }
      return;
    }
    if (actionId === 'open') {
      if (run.url) await this.props.actions.openCloudSession(run.url).catch((e) => this.notify(String(e)));
      return;
    }
    if (!this.props.actions?.cloudAct) return;
    try {
      await this.props.actions.cloudAct(run.id, actionId);
      if (actionId === 'close' && run.state.kind === 'readyToMerge') this.notify(this.tr('Zadanie w chmurze zamknięte. Gałąź {branch} zostaje.', { branch: run.state.branch }));
      if (actionId === 'merge') this.notify(this.tr('Wynik scalony do {base}.', { base: run.baseBranch }));
      else if (actionId === 'discard') this.notify(this.tr('Wynik odrzucony. Gałąź główna bez zmian.'));
      else if (actionId === 'moveLocal') {
        this.setState((prev) => ({ cloudWhyById: { ...prev.cloudWhyById, [run.id]: false } }));
        await this.props.actions.open(run.workDir, run.service === 'colab' ? 'claude' : run.service, { place: 'here', task: run.task });
        this.notify(this.tr('Sesja przeniesiona na tego Maca.'));
      } else if (actionId === 'retry') {
        this.notify(this.tr('Zadanie wysłane do chmury.'));
      }
    } catch (e) {
      this.notify(String(e));
    }
  }

  async createWorktree() {
    const s = this.state;
    if (s.wtBusy) return;
    const proj = s.projects.find((p) => p.id === s.wtProj) || s.projects[0];
    if (!proj) return;
    const cloudOn = this.cloudEnabled();
    const wish = cloudOn && (s.wtHost === 'auto' || s.wtHost === 'here' || s.wtHost === 'cloud') ? s.wtHost : undefined;
    if (!cloudOn && s.wtHost !== 'local') {
      this.notify(this.tr('Tworzenie worktree na zdalnym hoście nie jest jeszcze obsługiwane.'));
      return;
    }
    if (cloudOn && wish === 'cloud' && (!s.wtAssessment || s.wtAssessment.refused)) {
      return;
    }
    const task = cloudOn && wish !== 'here' && s.wtAgent !== 'shell' ? s.wtTask.trim() : '';
    if (wish === 'cloud' && !task) {
      this.notify(this.tr('Napisz, co agent ma zrobić w chmurze.'));
      return;
    }
    const goesCloud = cloudOn && (wish === 'cloud' || (wish === 'auto' && !!task && s.wtAssessment?.place === 'cloud'));
    const branchInput = worktreeBranchInput(s.wtQuery, s.wtSource);
    // The branch of a cloud result can take its name from the task.
    if (!branchInput && !goesCloud) {
      this.notify(this.tr('Podaj nazwę gałęzi dla nowego worktree.'));
      return;
    }
    const base = s.wtBase.trim() || undefined;
    this.setState({ wtBusy: true });
    try {
      if (goesCloud) {
        // The note said the cloud, so it is the cloud also when the computer has just calmed down.
        const slug = await this.props.actions.open(proj.path, s.wtAgent, { place: 'cloud', task, branch: branchInput || undefined });
        if (!this.alive) return;
        // Without a slug the person closed the question about the account.
        this.setState((prev) => slug ? { wtBusy: false, wtModal: prev.wtAnother, wtQuery: '', wtTask: '' } : { wtBusy: false });
        return;
      }
      const created = await this.props.actions.createWorktree(proj.path, branchInput, base, s.wtAgent);
      if (created.waiting) {
        if (!this.alive) return;
        this.setState((prev) => ({ wtBusy: false, wtModal: prev.wtAnother, wtQuery: '' }));
        this.notify(this.tr('Czeka na dysk „{disk}”. Sesja na gałęzi {branch} otworzy się sama, gdy go podłączysz.', { disk: created.waiting, branch: created.branch }));
        return;
      }
      await this.props.actions.open(created.path, s.wtAgent, task ? { place: 'here', task } : undefined);
      if (!this.alive) return;
      this.setState((prev) => ({ wtBusy: false, wtModal: prev.wtAnother, wtQuery: '', wtTask: '' }));
      this.notify(this.tr('Utworzono worktree {branch} i uruchomiono sesję w {name}.', { branch: created.branch, name: proj.name }));
    } catch (e) {
      if (!this.alive) return;
      this.setState({ wtBusy: false });
      this.notify(String(e));
    }
  }

  roleAccessFor(proj) {
    const path = proj ? proj.path : '';
    const workflows = Array.isArray(this.props.workflows) ? this.props.workflows : [];
    const status = this.props.workflowStatus || 'ready';
    return resolveProjectRoleAccess(path, workflows, status);
  }

  openRole(role, proj) {
    const s = this.state;
    const targetProj = proj || s.projects.find((p) => p.id === s.focusedProj) || s.projects[0];
    const access = this.roleAccessFor(targetProj);
    const btn = role === 'worker' ? access.worker : access.lead;
    if (!btn.enabled) {
      this.notify(this.tr(btn.reason));
      return;
    }
    const pSessions = targetProj ? s.sessions.filter((x) => x.projId === targetProj.id) : [];
    const sess = pSessions.find((x) => x.id === s.focusedSess) || pSessions[0] || s.sessions.find((x) => x.id === s.focusedSess) || s.sessions[0];
    if (this.props.actions && typeof this.props.actions.openRole === 'function') {
      this.props.actions.openRole(role, sess ? sess.slug : undefined);
      return;
    }
    this.goTo('workflow');
  }

  projStatus(proj, sessions) {
    if (proj.approvalPending) return 'waiting';
    const ps = sessions.filter((x) => x.projId === proj.id);
    if (ps.some((x) => x.status === 'waiting')) return 'waiting';
    if (ps.some((x) => x.status === 'error')) return 'error';
    if (ps.some((x) => x.status === 'working')) return 'working';
    return 'idle';
  }

  runShortcutAction(id) {
    const s = this.state;
    // These are about the session on the screen, and a swarm is there now.
    if (this.props.swarms?.shown && ['full', 'preview', 'arrange', 'fold', 'kill', 'close', 'account'].includes(id)) return true;
    if (id === 'full') { this.setState({ mode: s.mode === 'full' ? 'grid' : 'full', split: false }); return true; }
    if (id === 'preview') {
      if (s.mode === 'preview') this.setState(this.previewReturn);
      else this.toggleBrowser();
      return true;
    }
    if (id === 'arrange') { this.triggerReflow(); return true; }
    if (id === 'second') { this.addSecondSession(); return true; }
    if (id === 'restore') { this.restoreTile(); return true; }
    if (id === 'terminal') { this.addShellTile(); return true; }
    if (id === 'run') {
      if (typeof this.props.openRun === 'function') this.props.openRun();
      else this.notify('Uruchom (⌘U): w pełnej aplikacji otwiera wybór skryptów.');
      return true;
    }
    if (id === 'newProject') {
      if (typeof this.props.openNew === 'function') this.props.openNew();
      else this.notify('Nowy projekt (⌘N): w pełnej aplikacji otwiera kreator projektu.');
      return true;
    }
    if (id === 'fold') {
      this.foldTile(s.focusedProj);
      return true;
    }
    if (id === 'kill') {
      const target = s.projects.find((p) => p.id === s.focusedProj);
      if (target && !target.empty) {
        // ⌘⇧Q ends the selected tab's session, as in the old Desk; a lone tab is the whole tile.
        const sess = s.sessions.find((x) => x.id === s.focusedSess && x.projId === target.id);
        if (sess) this.props.actions.closeSession(sess.slug, true);
      }
      return true;
    }
    if (id === 'account') {
      const session = s.sessions.find((x) => x.id === s.focusedSess);
      if (session) this.props.actions.switchAccount?.(session.slug);
      return true;
    }
    if (id === 'close') { this.sleepFocused(); return true; }
    if (id === 'sidebar') { this.toggleTree(); return true; }
    if (id === 'prevProject' || id === 'nextProject') { this.stepProject(id === 'nextProject' ? 1 : -1); return true; }
    // `session3` is ⌘3: the third session of the shown project. A number that it has not is nobody else's.
    const nth = /^session([1-9])$/.exec(id);
    if (nth && (s.sessions.length || this.props.swarms?.list.length)) {
      const swarms = this.swarmsOf(this.shownProject());
      const at = Number(nth[1]) - 1;
      const target = this.projectSessions(this.shownProject())[at - swarms.length];
      if (swarms[at]) this.props.swarms.show(swarms[at].id);
      else if (target) this.focusSession(target.id);
      return true;
    }
    return false;
  }

  /** The swarms of a project: rows above its sessions, so ⌘1–9 count them first. */
  swarmsOf(projId) {
    return (this.props.swarms?.list ?? []).filter((x) => x.projId === projId);
  }

  /** The project whose sessions ⌘1–9 reach. */
  shownProject() {
    const s = this.state;
    return this.props.swarms?.shown?.projId ?? (s.sessions.find((x) => x.id === s.focusedSess) || s.sessions[0])?.projId ?? s.focusedProj;
  }

  /** Sessions of a project in the order of the work tree; the tabs and ⌘1–9 follow it. */
  projectSessions(projId) {
    const project = this.state.projects.find((p) => p.id === projId) || { id: projId, worktrees: [] };
    return orderedSessions(project, this.state.sessions);
  }

  /** "⌘2" of a session: every project counts from 1. */
  sessionKey(sess) {
    const at = this.projectSessions(sess.projId).findIndex((x) => x.id === sess.id);
    return at < 0 ? '' : this.numberKey(this.swarmsOf(sess.projId).length + at + 1);
  }

  /** The words of a tooltip with the shortcut: where there is no room for both, only the tooltip has it. */
  withKey(text, key) {
    return key ? text + ' (' + key + ')' : text;
  }

  /** Why a button that works only on the other computer does nothing here; empty on this one. */
  get afarTip() {
    return this.props.peer?.only ?? '';
  }

  numberKey(n) {
    return n <= 9 ? fmtKey('⌘' + n) : '';
  }

  /** The open project before or after the shown one, in the order of the work tree; the ends of the list meet. */
  neighbourProject(step) {
    const open = this.state.projects.filter((p) => this.swarmsOf(p.id).length || this.state.sessions.some((x) => x.projId === p.id));
    const at = open.findIndex((p) => p.id === this.shownProject());
    return at < 0 || open.length < 2 ? undefined : open[(at + step + open.length) % open.length];
  }

  /** ⌘← / ⌘→: to the session last used in that project. */
  stepProject(step) {
    const proj = this.neighbourProject(step);
    if (!proj) return;
    const own = this.projectSessions(proj.id);
    const target = own.find((x) => x.id === this.state.activeTabByProj[proj.id]) || own[0];
    if (target) this.focusSession(target.id);
    else this.props.swarms.show(this.swarmsOf(proj.id)[0].id);
  }

  /** In a narrow window the tree is a drawer, so what is on the screen decides, not `showTree` alone. */
  toggleTree() {
    const shown = this.rootEl
      ? [...this.rootEl.querySelectorAll('.se-side')].some((el) => getComputedStyle(el).display !== 'none')
      : this.state.showTree;
    this.setState({ showTree: !shown, drawer: !shown });
  }

  /** Folds or unfolds a row of the work tree. A click in WebKit gives a button no focus, and the keys of the row need it. */
  fold(keys, shut, e) {
    storeFolds(keys, shut);
    this.setState((s) => ({ folds: withFolds(s.folds, keys, shut) }));
    e?.currentTarget?.focus?.({ preventScroll: true });
  }

  /** ← folds and → unfolds the row with the focus. */
  treeKeys(e) {
    if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.target.closest('input')) return;
    const button = e.target.closest('.se-host') || e.target.closest('.se-proj, .se-work-row, .se-item-row')?.querySelector('[aria-expanded]');
    if (!button || (button.getAttribute('aria-expanded') === 'true') === (e.key === 'ArrowRight')) return;
    e.preventDefault();
    const at = e.target;
    button.click();
    at.focus({ preventScroll: true });
  }

  /** The arrow of a session with others under it, and the row that stands for them while they are folded. */
  foldButton(under, shut, holds, key) {
    const marks = ['waiting', 'error', 'working'].filter((st) => under[st]).map((st) => ({ status: st, icon: treeStatusMeta(st).icon, count: under[st] }));
    const what = [
      this.tr(shut ? 'Rozwiń podsesje: {n}' : 'Zwiń podsesje: {n}', { n: under.count }),
      ...(shut && under.waiting ? [this.tr('czeka na Ciebie: {n}', { n: under.waiting })] : []),
      ...(shut && under.error ? [this.tr('z błędem: {n}', { n: under.error })] : []),
      ...(shut && under.working ? [this.tr('pracuje: {n}', { n: under.working })] : []),
      ...(holds ? [this.tr('tu jest otwarta sesja')] : [])
    ];
    return {
      open: !shut, shut, marks, holds, label: what.join(', '), count: under.count,
      toggle: (e) => this.fold([key], !shut, e), show: () => this.fold([key], false)
    };
  }

  handleKeyDown(e) {
    if (e.defaultPrevented || this.props.overlayOpen) return;
    const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
    const terminal = !!e.target?.closest?.('.xterm');
    const typing = !terminal && (tag === 'input' || tag === 'textarea' || tag === 'select');
    const mod = hasDeskModifier(e);
    const s = this.state;
    const keys = this.props.keys;

    if (e.key === 'Escape') {
      const consume = () => { e.preventDefault(); e.stopPropagation?.(); };
      if (s.barMenu || s.barMore) { this.setState({ barMenu: false, barMore: false }); consume(); return; }
      if (s.branchMenuId || s.moreMenuId) { this.setState({ branchMenuId: null, moreMenuId: null }); consume(); return; }
      if (s.wtModal) { this.setState({ wtModal: false }); consume(); return; }
      if (s.renamingId) { this.setState({ renamingId: null, rename: '' }); consume(); return; }
      if (s.pvEdit) { this.setState({ pvEdit: false }); consume(); return; }
      if (s.mode !== 'grid' && (mod || (!typing && !terminal))) { this.setState({ mode: 'grid', split: false }); consume(); return; }
    }
    if (e.isComposing) return;
    const k = e.key.toLowerCase();
    const editMod = e.metaKey || e.ctrlKey;
    if (editMod && k === 's' && s.mode === 'preview' && s.pvEdit) { e.preventDefault(); e.stopPropagation?.(); void this.savePreviewFile(); return; }
    if (editMod && k === 'enter' && s.wtModal) { e.preventDefault(); e.stopPropagation?.(); void this.createWorktree(); return; }
    if (typing) {
      // Session shortcuts with ⌘ do not edit text, so they work from the chat composer too.
      const idx = focusShortcutIndex(e);
      const id = idx !== null ? `session${idx + 1}`
        : editMod && !e.altKey && !e.shiftKey && ['second', 'terminal', 'run', 'newProject', 'sidebar'].find((x) => matchesKeyEvent(e, x, keys))
        // The field of a chat has the focus right after a session is closed.
        || (matchesKeyEvent(e, 'restore', keys) && 'restore')
        // With a text in the field these keys go to the start and the end of the line.
        || (tag !== 'select' && !e.target.value && ['prevProject', 'nextProject'].find((x) => matchesKeyEvent(e, x, keys)));
      if (id && this.runShortcutAction(id)) { e.preventDefault(); e.stopPropagation?.(); }
      return;
    }

    const handled = ['full', 'preview', 'arrange', 'second', 'restore', 'terminal', 'run', 'newProject', 'fold', 'kill', 'close', 'account', 'sidebar', 'prevProject', 'nextProject']
      .find((id) => matchesKeyEvent(e, id, keys));
    if (handled) { e.preventDefault(); e.stopPropagation?.(); this.runShortcutAction(handled); }
    else if (mod && (k === '-' || k === '_')) { e.preventDefault(); this.setFont(Math.max(10, s.font - 1)); }
    else if (mod && (k === '=' || k === '+')) { e.preventDefault(); this.setFont(Math.min(18, s.font + 1)); }
    else if (mod && k === '0') { e.preventDefault(); this.setFont(12); }
    else {
      const idx = focusShortcutIndex(e);
      if (idx !== null && this.runShortcutAction(`session${idx + 1}`)) { e.preventDefault(); e.stopPropagation?.(); }
    }
  }

  /** The chat of a tile is an agent of its own, so it works also where Desk holds the terminals itself (no tmux). */
  canChat(sess) {
    return !!sess && !this.props.unavailable?.has(sess.slug)
      && (['auto', 'agy', 'antigravity'].includes(sess.agent) || hasTileChat(sess.agent));
  }

  setSessionView(id, view) {
    const session = this.state.sessions.find((x) => x.id === id);
    if (!session || (view === 'chat' ? !this.canChat(session) : session.orphan)) return;
    this.tileViews.set(id, view);
    this.setState((prev) => ({ barMenu: false, sessions: prev.sessions.map((x) => x.id === id ? { ...x, view } : x) }));
  }

  /** How the sessions of a tile are laid out: the project's own choice, else the one of the whole grid. */
  tileLayout(proj) {
    return this.props.layout?.tileLayouts?.[proj.path] || this.state.layout;
  }

  foldTile(id) {
    this.setState((prev) => ({ projects: prev.projects.map((p) => (p.id === id ? { ...p, collapsed: !p.collapsed } : p)) }));
  }

  /** Where a menu goes: at the button that opened it, above it when there is more room there. Null when that is not known. */
  menuPos(e, side) {
    const btn = e?.currentTarget?.getBoundingClientRect?.();
    const root = this.rootEl?.getBoundingClientRect?.();
    if (!btn || !root || !btn.width) return null;
    const below = root.bottom - btn.bottom;
    const above = btn.top - root.top;
    const y = below < MENU_HEIGHT && above > below ? `bottom: ${Math.round(root.bottom - btn.top + 6)}px` : `top: ${Math.max(40, Math.round(btn.bottom - root.top + 6))}px`;
    const from = side === 'right' ? root.right - btn.right : btn.left - root.left;
    const x = Math.max(12, Math.min(Math.round(from), Math.round(root.width - MENU_WIDTH - 12)));
    return `position: absolute; ${y}; ${side}: ${x}px; z-index: 40`;
  }

  /** Opens the name field of a session: in the tree, on its tab or in its tile. */
  renameSession(sess, place) {
    if (this.props.peer) return this.notify(this.afarTip);
    this.setState({ renamingId: sess.id, renamingAt: place, rename: sess.title, moreMenuId: null });
  }

  naming(sess, place) {
    return this.state.renamingId === sess.id && this.state.renamingAt === place;
  }

  /** Saves the name of a project or a session. An empty name of a session gives back its automatic title. */
  commitName(tell) {
    const id = this.state.renamingId;
    if (!id) return;
    const name = this.state.rename.trim();
    const sess = this.state.sessions.find((x) => x.id === id);
    this.setState({ renamingId: null, rename: '' });
    if (sess ? name === sess.title || (!name && !sess.named) : !name) return;
    Promise.resolve(sess ? this.props.actions.renameSession(sess.slug, name) : this.props.actions.rename(id, name))
      .then(() => {
        if (this.alive && tell && name) this.notify(this.tr('Zmieniono nazwę na {name}.', { name }));
      })
      .catch((err) => {
        if (this.alive) this.notify(String(err));
      });
  }

  /** Gives a project its own layout; an empty one goes back to that of the whole grid. */
  setTileLayout(path, id) {
    const { [path]: _, ...others } = this.props.layout?.tileLayouts || {};
    this.saveLayout({ tileLayouts: id ? { ...others, [path]: id } : others });
  }

  saveLayout(patch) {
    Promise.resolve(this.props.actions.saveLayout(patch)).catch((e) => this.notify(String(e)));
  }

  /** The heavy work of a session that waits its turn; not while the session needs the person. */
  queueOf(sess) {
    return sess.status === 'waiting' || sess.status === 'error' ? null : this.props.queued?.[sess.slug];
  }

  /** The state to show: the answer has ended, but a helper or a command of it still works, or the agent wakes by itself. Who acts on a state reads `status`. */
  lookOf(sess) {
    // A chat works on also after the terminal behind it has ended.
    const rests = sess.status === 'idle' || (sess.status === 'finished' && sess.orphan);
    if (!rests) return sess.status;
    if (sess.openWork || this.props.background?.[sess.slug]?.works) return 'background';
    return this.wakesAt(sess) > Date.now() ? 'wakes' : sess.status;
  }

  /** A terminal tells it by its hook, a chat by its background. */
  wakesAt(sess) {
    return sess.wakesAt || this.props.wakes?.[sess.slug] || 0;
  }

  /** The words of the state `look` of a session. */
  lookText(sess, look, meta) {
    const tr = (t) => this.tr(t);
    return look === 'wakes' ? wakesText(this.wakesAt(sess), tr) : tr(meta.stateText);
  }

  /** What works in the background of a session, for the button of its header. */
  backgroundOf(sess) {
    const bg = sess ? this.props.background?.[sess.slug] : null;
    return { hasBackground: !!bg, bg: bg || {} };
  }

  buildPane(sess, proj, activeFlag, choices, forceMode) {
    const s = this.state;
    const canChat = this.canChat(sess);
    const isChat = canChat && sess.view === 'chat';
    const st = statusMeta(sess.status);
    const modelObj = MODEL_CYCLE[sess.modelIdx % MODEL_CYCLE.length];
    return {
      id: sess.id,
      isLive: true,
      isPicker: false,
      ...this.backgroundOf(sess),
      path: sess.wtId,
      projPath: proj.path,
      active: activeFlag,
      tooltip: proj.name + ' · ' + sess.name + ' · ' + sess.title,
      focus: () => { if (s.focusedSess !== sess.id) { this.props.actions.focus(sess.slug); this.setState({ focusedSess: sess.id, focusedProj: proj.id }); } },
      press: () => { if (s.focusedSess !== sess.id) { this.props.actions.focus(sess.slug); this.setState({ focusedSess: sess.id, focusedProj: proj.id }); } },
      many: choices.length > 1,
      drop: s.mode === 'grid' && choices.length === 1 ? 'session' : '',
      dropAxis: this.tileLayout(proj) === 'row' ? 'x' : 'y',
      choices,
      working: st.working,
      timer: createElement(EverySecond, null, () => this.tr('Pracuje {time}', { time: workedFor(sess) })),
      slug: sess.slug,
      termRef: this.props.place?.('term', sess.slug),
      chatRef: this.props.place?.('chat', sess.slug),
      accountName: sess.accountName,
      showAccount: !!sess.accountName,
      accountTitle: this.tr('Zmień konto Claude'),
      switchAccount: () => this.props.actions.switchAccount?.(sess.slug),
      canChat: canChat && !sess.cloud,
      // Nothing runs in a tile that sleeps: it says so instead of staying empty.
      asleep: !!sess.slept,
      wake: () => this.props.actions.wakeSession?.(sess.slug).catch((e) => this.notify(String(e))),
      chat: isChat && !sess.cloud && !sess.slept,
      terminal: !isChat && !sess.cloud && !sess.slept,
      isCloud: !!sess.cloud,
      cloudLogs: sess.cloud ? (sess.cloud.logs || []).map((text) => ({
        ink: text.startsWith('✓') ? 'good' : text.startsWith('✗') ? 'warn' : text.startsWith('Desk:') ? 'note' : text.startsWith('$ ') ? 'cmd' : '',
        text
      })) : [],
      asChat: () => this.setSessionView(sess.id, 'chat'),
      asTerm: () => this.setSessionView(sess.id, 'term'),
      worker: !!sess.isWorker,
      taskOpen: !!sess.taskOpen,
      taskIcon: sess.taskOpen ? IC_CHEV_UP : IC_CHEV_DOWN,
      toggleTask: () => this.setState((prev) => ({ sessions: prev.sessions.map((x) => (x.id === sess.id ? { ...x, taskOpen: !x.taskOpen } : x)) })),
      logs: sess.logs.map((l) => ({
        classes: l.fresh ? 'se-log flash' : 'se-log',
        ink: l.ink || '',
        text: l.text,
        link: !!l.link
      })),
      preview: (e) => {
        if (e && e.preventDefault) e.preventDefault();
        this.openBrowser();
      },
      draft: sess.draft,
      blank: !sess.draft,
      type: (e) => {
        const val = e.target.value;
        this.setState((prev) => ({ sessions: prev.sessions.map((x) => (x.id === sess.id ? { ...x, draft: val } : x)) }));
      },
      enter: (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          this.submitDraft(sess.id);
        }
      },
      request: sess.request,
      agent: sess.agent,
      name: sess.name,
      model: sess.model,
      report: sess.report,
      duration: st.working ? this.tr('Pracuje {time}', { time: workedFor(sess) }) : (sess.duration || this.tr('Gotowe')),
      meta: !!sess.metaOpen,
      metaIcon: sess.metaOpen ? IC_CHEV_DOWN : IC_CHEV_RIGHT,
      toggleMeta: () => this.setState((prev) => ({ sessions: prev.sessions.map((x) => (x.id === sess.id ? { ...x, metaOpen: !x.metaOpen } : x)) })),
      readFile: sess.readFile || 'README.md',
      file: sess.file || 'src/index.ts',
      workers: (sess.workers || []).map((w) => ({
        text: w.text,
        time: w.time,
        open: !!w.open,
        icon: w.open ? IC_CHEV_UP : IC_CHEV_DOWN,
        detail: w.detail,
        toggle: () => this.setState((prev) => ({
          sessions: prev.sessions.map((x) => (x.id === sess.id
            ? { ...x, workers: x.workers.map((wk) => (wk.id === w.id ? { ...wk, open: !wk.open } : wk)) }
            : x))
        }))
      })),
      replies: (sess.replies || []).map((r) => ({
        classes: (r.who === 'user' ? 'bubble' : 'se-chat-log') + (r.fresh ? ' flash' : ''),
        ink: r.ink || '',
        text: r.text
      })),
      context: () => {
        const token = '@' + (sess.file || 'src/index.ts') + ' ';
        this.setState((prev) => ({ sessions: prev.sessions.map((x) => (x.id === sess.id ? { ...x, draft: x.draft + token } : x)) }));
        this.notify('Dodano kontekst: ' + token.trim());
      },
      permission: PERMISSIONS[sess.permIdx % PERMISSIONS.length],
      permissions: () => {
        const nextIdx = (sess.permIdx + 1) % PERMISSIONS.length;
        this.setState((prev) => ({ sessions: prev.sessions.map((x) => (x.id === sess.id ? { ...x, permIdx: nextIdx } : x)) }));
        this.notify('Uprawnienia: ' + PERMISSIONS[nextIdx]);
      },
      shortModel: modelObj.short,
      models: () => {
        const nextIdx = (sess.modelIdx + 1) % MODEL_CYCLE.length;
        const m = MODEL_CYCLE[nextIdx];
        this.setState((prev) => ({ sessions: prev.sessions.map((x) => (x.id === sess.id ? { ...x, modelIdx: nextIdx, model: m.full, shortModel: m.short } : x)) }));
        this.notify('Model: ' + m.full);
      },
      dictate: () => this.notify('Dyktowanie lokalne — pełna obsługa w sekcji Głos.'),
      unsendable: !sess.draft.trim(),
      send: () => this.submitDraft(sess.id)
    };
  }

  buildChoice(sess, proj, selected, onPick) {
    const look = this.lookOf(sess);
    const st = statusMeta(look);
    return {
      id: sess.id,
      agent: sess.agent,
      name: sess.named ? sess.title : sess.name,
      title: sess.title,
      naming: this.naming(sess, 'tile'),
      still: !this.naming(sess, 'tile'),
      rename: () => this.renameSession(sess, 'tile'),
      projId: sess.projId,
      key: this.sessionKey(sess),
      status: sess.status,
      tooltip: this.withKey(proj.name + ' · ' + sess.title + ' (' + this.lookText(sess, look, st) + ')', this.sessionKey(sess)),
      selected,
      wait: sess.status === 'waiting',
      working: st.working,
      pick: onPick
    };
  }

  buildFrame(proj, panesOverride, forceBodyClass) {
    const s = this.state;
    const pSessions = this.projectSessions(proj.id);
    if (proj.empty || !pSessions.length) {
      return {
        empty: true,
        live: false,
        id: proj.id,
        color: proj.color,
        name: proj.name,
        path: proj.path,
        reopen: () => this.reopenProject(proj.id),
        closedText: this.tr(proj.hidden?.length ? 'Sesje schowane ·' : 'Sesja zamknięta ·'),
        reopenText: this.reopenText(proj),
        classes: 'frame frame--collapsed se-closed',
        focused: false,
        status: 'idle',
        stack: false,
        weight: proj.weight || 0.9,
        minHeight: 0,
        naming: false,
        named: true,
        pick: () => this.reopenProject(proj.id),
        rename: () => {},
        branch: proj.branch,
        hasBranch: !!proj.branch,
        showHeadBranch: false,
        branches: () => {},
        switching: false,
        badge: 'badge se-status',
        dot: 'dot',
        stateText: this.tr('zamknięty'),
        expanded: false,
        maximize: () => {},
        maxText: '',
        maxIcon: IC_VIEW_FULL,
        more: () => {},
        menuOpen: false,
        close: () => {},
        bodyClass: 'frame-body grow',
        panes: [], chatSeg: false, paneChat: false, paneTerm: false, asChat: () => {}, asTerm: () => {}, paneTimer: '', paneWorking: false,
        isCloud: false,
        ...this.backgroundOf(null),
        cloudWhyOpen: false,
        toggleCloudWhy: () => {},
        hasCloudBar: false,
        cloudBarTone: 'info',
        cloudBarIcon: IC_CLOUD,
        cloudBarTitle: '',
        cloudBarDetail: '',
        cloudBarActions: [],
        leadDisabled: true,
        workerDisabled: true,
        leadTitle: '',
        workerTitle: '',
        hasRoleReason: false,
        roleReason: '',
        openLead: () => {},
        openWorker: () => {}
      };
    }

    const stName = this.projStatus(proj, s.sessions);
    // One tile says one thing: in the queue only when nobody else in it works.
    const queued = pSessions.some((x) => this.queueOf(x)) && !pSessions.some((x) => x.status === 'waiting' || x.status === 'error' || (x.status === 'working' && !this.queueOf(x)));
    const behind = stName === 'idle' && pSessions.some((x) => this.lookOf(x) === 'background');
    const waking = stName === 'idle' && !behind ? pSessions.filter((x) => this.lookOf(x) === 'wakes').sort((a, b) => this.wakesAt(a) - this.wakesAt(b))[0] : null;
    const look = queued ? 'queued' : behind ? 'background' : waking ? 'wakes' : stName;
    const st = statusMeta(look);
    const expanded = s.mode !== 'grid' || !proj.collapsed;
    let panes = panesOverride;
    let bodyClass = forceBodyClass;
    const tileLayout = this.tileLayout(proj);

    if (!panes) {
      if (tileLayout === 'tabs' && pSessions.length > 1) {
        const chosenId = s.activeTabByProj[proj.id];
        const activeSess = pSessions.find((x) => x.id === chosenId) || pSessions[0];
        const choices = pSessions.map((x) => ({ drop: 'session', ...this.buildChoice(x, proj, x.id === activeSess.id, () => {
          this.focusSession(x.id);
        }) }));
        panes = [this.buildPane(activeSess, proj, s.focusedSess === activeSess.id, choices)];
        bodyClass = 'frame-body grow se-multi';
      } else {
        panes = pSessions.map((x) => this.buildPane(x, proj, s.focusedSess === x.id, [
          this.buildChoice(x, proj, s.focusedSess === x.id, () => this.focusSession(x.id))
        ]));
        if (tileLayout === 'stack') bodyClass = 'frame-body frame-body--stack grow' + (panes.length > 1 ? ' se-multi' : '');
        else bodyClass = 'frame-body grow se-row' + (panes.length > 1 ? ' se-multi' : '');
      }
    }

    // Its button is in the header of the tile; beside others, each session has it in its own.
    const alone = panes.length === 1 ? pSessions.find((x) => x.id === panes[0].id) : null;
    if (alone) panes = [{ ...panes[0], hasBackground: false }];

    const classes = [
      'frame',
      'surface',
      stName === 'waiting' ? 'live-border is-amber' : (stName === 'working' ? 'live-border' : ''),
      !expanded ? 'frame--collapsed' : '',
      s.reflow ? 'se-reflow' : ''
    ].filter(Boolean).join(' ');

    const roleAccess = this.roleAccessFor(proj);
    const leadReason = roleAccess.lead.reason ? this.tr(roleAccess.lead.reason) : '';
    const workerReason = roleAccess.worker.reason ? this.tr(roleAccess.worker.reason) : '';
    const roleReason = !roleAccess.lead.enabled ? leadReason : (!roleAccess.worker.enabled ? workerReason : '');
    const cloudSess = pSessions.find((x) => x.id === s.focusedSess && x.cloud) || pSessions.find((x) => x.cloud);
    const cloudRun = cloudSess ? cloudSess.cloud : null;
    const cloudWhyOpen = !!(cloudRun && s.cloudWhyById[cloudRun.id]);
    const bar = cloudRun ? cloudBanner(cloudRun, cloudWhyOpen, (t) => this.tr(t)) : null;
    // A taken name got a number, so the real one is known with the result.
    const cloudBranch = cloudRun ? cloudRun.state.branch || cloudRun.targetBranch : '';
    const barIcon = bar ? (bar.tone === 'ok' ? IC_BACK : bar.tone === 'zle' ? IC_ERR : bar.tone === 'info' ? IC_CLOUD : IC_CLOCK) : IC_CLOUD;

    return {
      empty: false,
      live: true,
      id: proj.id,
      color: proj.color,
      name: proj.name,
      path: proj.path,
      reopen: () => this.reopenProject(proj.id),
      classes,
      focused: s.focusedProj === proj.id,
      status: stName,
      stack: expanded && s.mode === 'grid' && tileLayout === 'stack' && panes.length > 1,
      drag: s.mode === 'grid' ? 'project' : '',
      weight: proj.weight || 1,
      minHeight: tileLayout === 'stack' && panes.length > 1 ? 430 : 280,
      naming: s.renamingId === proj.id,
      named: s.renamingId !== proj.id,
      pick: () => {
        const first = pSessions.find((x) => x.id === s.activeTabByProj[proj.id]) || pSessions[0];
        this.focusSession(first.id);
      },
      rename: () => this.setState({ renamingId: proj.id, rename: proj.name, moreMenuId: null }),
      branch: cloudBranch || proj.branch,
      hasBranch: !!(cloudBranch || proj.branch),
      // In Chat mode the interactive branch switcher lives in the bottom composer meta bar.
      showHeadBranch: !!(cloudBranch || proj.branch) && !(panes.length === 1 && !!panes[0].chat),
      isCloud: !!cloudRun,
      ...this.backgroundOf(alone),
      cloudWhyOpen,
      toggleCloudWhy: () => cloudRun && this.setState((prev) => ({ cloudWhyById: { ...prev.cloudWhyById, [cloudRun.id]: !prev.cloudWhyById[cloudRun.id] } })),
      hasCloudBar: !!bar,
      cloudBarTone: bar ? bar.tone : 'info',
      cloudBarIcon: barIcon,
      cloudBarTitle: bar ? bar.title : '',
      cloudBarDetail: bar ? bar.detail : '',
      cloudBarActions: bar ? bar.actions.map((a) => ({
        cls: (a.primary ? 'btn-primary' : 'btn-ghost') + ' btn-sm',
        label: a.label,
        run: () => void this.runCloudAction(cloudRun, a.id),
      })) : [],
      branches: (e) => {
        const pos = this.menuPos(e, 'left');
        this.setState((prev) => ({ branchMenuId: prev.branchMenuId === proj.id ? null : proj.id, branchMenuPos: pos, moreMenuId: null }));
        this.props.actions.loadBranches(proj.path).then((list) => this.setState((prev) => ({ branchList: { ...prev.branchList, [proj.id]: list } }))).catch(() => {});
      },
      switching: s.branchMenuId === proj.id,
      badge: st.badge,
      dot: st.dot,
      stateText: this.lookText(waking, look, st),
      expanded,
      maximize: () => {
        if (s.mode === 'full') this.setState({ mode: 'grid', split: false });
        else {
          const first = pSessions.find((x) => x.id === s.activeTabByProj[proj.id]) || pSessions[0];
          if (first && this.props.actions) this.props.actions.focus(first.slug);
          this.setState({ mode: 'full', split: false, focusedProj: proj.id, focusedSess: first.id });
        }
      },
      maxText: this.tr(s.mode === 'full' ? "Wróć do siatki ⌘Esc" : "Pełny ekran ⌘E"),
      maxIcon: s.mode === 'full' ? IC_MIN : IC_VIEW_FULL,
      more: (e) => {
        const pos = this.menuPos(e, 'right');
        this.setState((prev) => ({
          moreMenuId: prev.moreMenuId === proj.id ? null : proj.id,
          moreMenuPos: prev.moreMenuId === proj.id ? null : pos,
          branchMenuId: null,
        }));
      },
      menuOpen: s.moreMenuId === proj.id,
      close: () => this.closeTile(proj.id),
      chatSeg: panes.length === 1 && !panes[0].many && !!panes[0].canChat,
      paneChat: panes.length ? !!panes[0].chat : false,
      paneTerm: panes.length ? !!panes[0].terminal : false,
      asChat: panes.length ? panes[0].asChat : () => {},
      asTerm: panes.length ? panes[0].asTerm : () => {},
      paneTimer: panes.length ? panes[0].timer : null,
      paneWorking: panes.length ? !!panes[0].working : false,
      frontOpen: Boolean(this.props.frontOpenByProj && this.props.frontOpenByProj[proj.path]),
      frontRef: this.props.place?.('front', proj.path),
      branchTip: this.afarTip || 'git switch · ' + (cloudBranch || proj.branch),
      moreTip: this.afarTip || this.tr('Więcej opcji'),
      closeTip: this.afarTip || this.tr('Zamknij projekt'),
      frontSwitcher: this.props.peer ? null : createElement(FrontHeaderSwitcher, {
        projectPath: proj.path,
        active: Boolean(this.props.frontOpenByProj && this.props.frontOpenByProj[proj.path]),
        onSelect: (open) => this.props.setProjectFrontOpen && this.props.setProjectFrontOpen(proj.path, open),
      }),
      bodyClass,
      panes,
      showRolebar: roleAccess.lead.enabled || roleAccess.worker.enabled,
      leadDisabled: !roleAccess.lead.enabled,
      workerDisabled: !roleAccess.worker.enabled,
      leadTitle: roleAccess.lead.enabled ? this.tr('Otwórz węzeł lidera w Workflow') : leadReason,
      workerTitle: roleAccess.worker.enabled ? this.tr('Otwórz węzeł workera w Workflow') : workerReason,
      hasRoleReason: !!roleReason,
      roleReason,
      openLead: () => this.openRole('lead', proj),
      openWorker: () => this.openRole('worker', proj)
    };
  }

  renderVals() {
    this.sync();
    const s = this.state;
    const openNewProp = this.props.openNew;
    const openRunProp = this.props.openRun;
    const openNew = () => {
      if (typeof openNewProp === 'function') openNewProp();
      else this.notify('Nowy projekt (⌘N): w pełnej aplikacji otwiera kreator projektu.');
    };
    const openRun = () => {
      if (typeof openRunProp === 'function') openRunProp();
      else this.notify('Uruchom (⌘U): w pełnej aplikacji otwiera wybór skryptów.');
    };

    const swarm = this.props.swarms?.shown ?? null;
    // The row of the open session; none while a swarm is in its place.
    const at = swarm ? null : s.focusedSess;
    const curSess = s.sessions.find((x) => x.id === s.focusedSess) || s.sessions[0] || null;
    const curProj = curSess ? (s.projects.find((p) => p.id === curSess.projId) || s.projects[0]) : s.projects[0];

    const shownProj = this.shownProject();
    const prevProj = this.neighbourProject(-1);
    const nextProj = this.neighbourProject(1);

    const waits = this.props.waiting ?? [];
    // The list may be hidden: its button then says that somebody waits.
    const openTree = waits.length ? this.tr('Pokaż drzewo pracy') + ' · ' + this.tr('czeka na Ciebie: {n}', { n: waits.length }) : this.tr('Pokaż drzewo pracy');
    const hosts = HOSTS.filter((h) => h.id === 'local' || s.projects.some((p) => p.hostId === h.id)).map((h) => {
      const hProjs = s.projects.filter((p) => p.hostId === h.id);
      const hCount = [...s.sessions, ...(this.props.swarms?.list ?? [])].filter((x) => hProjs.some((p) => p.id === x.projId)).length;
      return {
        name: this.tr(h.name),
        // With another computer of the owner this row is the place to choose one.
        alone: !this.props.hostHead,
        head: this.props.hostHead?.({ count: hCount, open: !s.folds.has('host:' + h.id), toggle: (e) => this.fold(['host:' + h.id], !s.folds.has('host:' + h.id), e) }) ?? null,
        detail: h.detail,
        icon: h.icon,
        count: hCount,
        open: !s.folds.has('host:' + h.id),
        toggle: (e) => this.fold(['host:' + h.id], !s.folds.has('host:' + h.id), e),
        projects: hProjs.map((p) => {
          const pSess = s.sessions.filter((x) => x.projId === p.id);
          const pSwarms = this.swarmsOf(p.id);
          // One that a Manager started stands under it, like its sessions; when that one is closed, above the rest.
          const leads = new Set(pSess.map((x) => x.slug));
          const swarmsFor = (of) => pSwarms.map((x, i) => ({ x, i })).filter(({ x }) => (leads.has(x.manager) ? x.manager : null) === of);
          const swarmRows = (of, depth, tailRails: number[] = []) => {
            const list = swarmsFor(of);
            const ownRail = Math.max(0, depth - 1);
            const rows = list.map(({ x, i }, idx) => {
              const moreInList = idx < list.length - 1;
              const rowRails = moreInList && !tailRails.includes(ownRail)
                ? [...tailRails, ownRail].sort((a, b) => a - b)
                : tailRails;
              return this.props.swarms.row(x.id, this.numberKey(i + 1), p.id === shownProj, () => this.setState({ drawer: false }), depth, rowRails);
            });
            return rows.length ? createElement(Fragment, null, rows) : null;
          };
          const here = swarm?.projId === p.id;
          const projKey = p.id === nextProj?.id ? displayCombo('nextProject', this.props.keys) : p.id === prevProj?.id ? displayCombo('prevProject', this.props.keys) : '';
          const hasSessions = pSess.length > 0 || pSwarms.length > 0 || !!p.hidden?.length;
          const branchOf = (x) => { const own = p.worktrees.find((w) => w.id === x.wtId); return own?.label ?? own?.branch; };
          const pWts = branchRows(p.worktrees).filter(({ wt, ids }) =>
            wt.missing || (wt.main ? hasSessions : !allNestedElsewhere(pSess.filter((x) => ids.has(x.wtId)), pSess))).map(({ wt, ids }) => {
            const rows = nestSessions(pSess.filter((x) => ids.has(x.wtId)), pSess);
            const wSess = rows.map((row) => row.entry);
            const wLooks = wSess.map((x) => this.queueOf(x) ? 'queued' : this.lookOf(x));
            const wtStatus = wLooks.includes('waiting') ? 'waiting'
              : wLooks.includes('error') ? 'error'
                : (wLooks.includes('working') || wLooks.includes('background')) ? 'working' : 'idle';
            const wtColor = wtStatus === 'waiting' ? 'var(--amber)' : wtStatus === 'error' ? 'var(--rose)' : wtStatus === 'working' ? 'var(--emerald)' : 'var(--fg-subtle)';
            // Folders on one branch share the row, and which of them is the first can change.
            const keys = [...ids].map((id) => 'branch:' + id);
            const shut = keys.some((key) => s.folds.has(key));
            const shown = foldedUnder(rows, (x) => s.folds.has('session:' + x.id), at);
            const summaryMarks = ['waiting', 'error', 'working']
              .map((st) => ({
                status: st,
                count: wLooks.filter((look) => st === 'working' ? (look === 'working' || look === 'background') : look === st).length,
              }))
              .filter((m) => m.count > 0)
              .map((m) => {
                const tm = treeStatusMeta(m.status);
                return { status: m.status, icon: tm.icon, stateText: this.tr(tm.stateText), count: m.count };
              });
            return {
              branch: wt.label ?? wt.branch,
              missing: !!wt.missing && !wt.main,
              close: () => this.props.actions.closeWorktree(wt.path, wt.label),
              path: wt.path,
              projPath: p.path,
              color: wtColor,
              main: !!wt.main,
              on: wSess.some((x) => x.id === at) || (here && ids.has(p.id)),
              open: !shut,
              holds: shut && (wSess.some((x) => x.id === at) || (here && ids.has(p.id))),
              hasSummary: shut && wSess.length > 0,
              summaryCount: wSess.length,
              summaryMarks,
              // A swarm works in copies of its own and brings its change here.
              swarms: ids.has(p.id) ? swarmRows(null, 0, shown.length > 0 ? [0] : []) : null,
              toggle: (e) => this.fold(keys, !shut, e),
              sessions: shown.map(({ entry: en, depth, under, shut: closed, holds }, idx) => {
                const queue = this.queueOf(en);
                const status = queue ? 'queued' : this.lookOf(en);
                const tm = treeStatusMeta(status);
                const behind = this.props.background?.[en.slug];
                const bg = behind?.row;
                const cloudHint = en.cloud ? cloudTreeHint(en.cloud, (t) => this.tr(t)) : '';
                const d = Math.min(depth, 3);
                const entrySwarmList = swarmsFor(en.slug);
                const hasRail = (k: number) => {
                  for (let j = idx + 1; j < shown.length; j++) {
                    const jd = Math.min(shown[j].depth, 3);
                    if (k === 0) {
                      if (jd <= 1) return true;
                    } else {
                      if (jd <= k) return false;
                      if (jd === k + 1) return true;
                    }
                  }
                  return false;
                };
                const ancestorRails: number[] = [];
                for (let k = 0; k < d; k++) {
                  if (hasRail(k)) ancestorRails.push(k);
                }
                const hasChildSession = hasRail(d);
                const rawHelpers = (closed ? [] : en.helpers || []).map((h) => ({ ...h, model: behind?.models[h.id] }));
                const hasSwarms = entrySwarmList.length > 0;
                const hasSubRows = !!queue || !!bg || !!cloudHint || closed || rawHelpers.length > 0 || hasSwarms;
                const railsStr = (list: number[]) => (list.length ? list.join(' ') : '');
                const subRails = (moreUnder: boolean) => railsStr(moreUnder ? [...ancestorRails, d] : ancestorRails);
                const hasAfterQueue = !!bg || !!cloudHint || closed || rawHelpers.length > 0 || hasSwarms || hasChildSession;
                const hasAfterBg = !!cloudHint || closed || rawHelpers.length > 0 || hasSwarms || hasChildSession;
                const hasAfterCloud = closed || rawHelpers.length > 0 || hasSwarms || hasChildSession;
                const hasAfterUnder = rawHelpers.length > 0 || hasSwarms || hasChildSession;
                const swarmTailRails = hasChildSession ? [...ancestorRails, d] : ancestorRails;
                const helpers = rawHelpers.map((h, hIdx) => ({
                  name: h.name,
                  task: [h.model && modelTitle(h.model), h.task].filter(Boolean).join(' · '),
                  price: createElement(PriceMark, { model: h.model && helperModel(h.model) }),
                  open: () => this.props.openHelper?.(en.slug, h.id),
                  status: h.status === 'running' ? 'working' : h.status === 'failed' ? 'error' : 'finished',
                  stateText: this.tr(h.status === 'running' ? 'pracuje' : h.status === 'failed' ? 'błąd' : 'zakończony'),
                  rails: subRails(hIdx < rawHelpers.length - 1 || hasSwarms || hasChildSession),
                }));
                const word = en.slept ? '' : status === 'waiting' ? this.tr('czeka') : status === 'error' ? this.tr('błąd') : '';
                return {
                  depth: d,
                  more: d === 0 ? (hasSubRows || hasChildSession) : false,
                  rails: d > 0 ? railsStr(ancestorRails) : '',
                  kids: d > 0 && (hasSubRows || hasChildSession),
                  tone: avatarToneStyle(en.agent),
                  word,
                  hasWord: !!word,
                  queueRails: subRails(hasAfterQueue),
                  bgRails: subRails(hasAfterBg),
                  cloudHintRails: subRails(hasAfterCloud),
                  underRails: subRails(hasAfterUnder),
                  child: depth > 0,
                  manager: !!en.manager,
                  adopted: !!en.adopted,
                  adoptToManager: (managerSlug: string) => {
                    if (en.slug) this.setState({ adoptConfirm: { slug: en.slug, managerSlug, title: en.title || en.slug } });
                  },
                  detachFromManager: (managerSlug: string) => {
                    if (en.slug) void detachSessionFromManager(en.slug, managerSlug);
                  },
                  lead: depth === 0 && !en.manager && under.count > 0,
                  helpers,
                  hasUnder: under.count > 0,
                  fold: this.foldButton(under, closed, holds, 'session:' + en.id),
                  helperDepth: Math.min(depth + 1, 4),
                  swarms: swarmRows(en.slug, Math.min(depth + 1, 3), swarmTailRails),
                  id: en.id,
                  slug: en.slug,
                  path: en.wtId,
                  projPath: p.path,
                  unread: !!en.unread,
                  muted: !!en.muted,
                  slept: !!en.slept,
                  face: en.slept ? 'asleep' : undefined,
                  agent: en.agent,
                  working: tm.working,
                  title: en.title,
                  naming: this.naming(en, 'tree'),
                  still: !this.naming(en, 'tree'),
                  rename: () => this.renameSession(en, 'tree'),
                  model: en.model,
                  age: en.age,
                  hasAge: !!en.age,
                  cacheTimer: en.cacheExpiresMs ? createElement(EverySecond, null, () => {
                    const left = claudeCacheCountdown(en.cacheExpiresMs, Date.now());
                    return left && createElement('span', { className: 'se-cache-timer', title: this.tr('Czas ważności cache promptów Claude') }, '⏱ ' + left);
                  }) : null,
                  conflictBadge: createElement(SessionConflictBadge, { sessionId: en.slug || en.id }),
                  queue: queue || {},
                  queued: !!queue,
                  hasBackground: !!bg,
                  bg: bg ? { ...bg, status: bg.status || 'background', price: createElement(PriceMark, { model: bg.model && helperModel(bg.model) }) } : {},
                  price: createElement(PriceMark, { model: en.priced }),
                  isCloud: !!en.cloud,
                  hasCloudHint: !!cloudHint,
                  cloudHint,
                  status,
                  stateText: en.slept ? this.tr('uśpiona') : this.lookText(en, status, tm),
                  icon: en.slept ? IC_MOON : tm.icon,
                  active: en.id === at,
                  key: this.sessionKey(en),
                  // Numbers of the other projects work after ⌘← / ⌘→.
                  keyOn: p.id === shownProj,
                  tooltip: this.withKey(p.name + ' · ' + (branchOf(en) || wt.branch) + ' · ' + en.title, p.id === shownProj && this.sessionKey(en)) + (en.why ? '\n' + en.why : ''),
                  pick: () => {
                    this.props.setProjectFrontOpen && this.props.setProjectFrontOpen(p.path, false);
                    this.focusSession(en.id);
                  },
                  frontRow: !this.props.peer && depth === 0 && en === shown[0]?.entry ? createElement(FrontTreeRow, {
                    projectPath: p.path,
                    depth: Math.min(depth + 1, 4),
                    more: hasChildSession,
                    active: Boolean(this.props.frontOpenByProj && this.props.frontOpenByProj[p.path]),
                    onOpen: () => {
                      this.focusSession(en.id);
                      this.props.setProjectFrontOpen && this.props.setProjectFrontOpen(p.path, true);
                    },
                  }) : null
                };
              })
            };
          });
          return {
            id: p.id,
            path: p.path,
            name: p.name,
            color: p.color,
            icon: projectIconPath(p.icon, p.talks),
            // Conversations have no branches to show.
            repo: !p.talks,
            pinned: !!p.pinned,
            unread: !!p.unread,
            muted: !!p.muted,
            groupName: p.groupName || '',
            key: projKey,
            tooltip: this.withKey(p.name, projKey),
            open: !s.folds.has('project:' + p.id),
            holds: s.folds.has('project:' + p.id) && (here || pSess.some((x) => x.id === at)),
            empty: !pSwarms.length && (p.empty || !pSess.length),
            canRemove: !hasSessions && !!this.props.actions?.removeProject,
            remove: () => this.props.actions?.removeProject?.(p.path, p.name),
            removeTip: this.tr('Usuń z listy. Folder na dysku zostaje.'),
            reopen: () => this.reopenProject(p.id),
            reopenText: this.reopenText(p),
            newSessionTip: this.tr('Nowa sesja w {name}. Shift i kliknięcie: wybór czat albo terminal.', { name: p.name }),
            newSession: (e) => {
              if (typeof this.props.actions?.launchFrom === 'function') {
                this.props.actions.launchFrom(p.path, 'claude', e.currentTarget, e.shiftKey);
              } else if (this.props.actions && typeof this.props.actions.launch === 'function') {
                this.props.actions.launch(p.path, 'claude');
              } else {
                this.reopenProject(p.id);
              }
            },
            toggle: (e) => this.fold(['project:' + p.id], !s.folds.has('project:' + p.id), e),
            nodes: pWts
          };
        })
      };
    });

    const views = [
      { label: 'Siatka', key: '', icon: IC_VIEW_GRID, on: s.mode === 'grid', pick: () => this.setState({ mode: 'grid', split: false }) },
      { label: 'Pełny ekran', key: fmtKey('⌘E'), icon: IC_VIEW_FULL, on: s.mode === 'full', pick: () => this.setState({ mode: 'full' }) },
      { label: 'Przeglądarka', key: fmtKey('⌘W'), icon: IC_VIEW_PREV, on: !!this.props.browserOpen, pick: () => this.toggleBrowser() }
    ];

    const toggleSplit = () => this.setState((prev) => {
      if (prev.split) return { split: false, splitQuery: '' };
      const a = prev.focusedSess;
      const b = prev.sessions.find((x) => x.id !== a && x.projId === prev.focusedProj) || prev.sessions.find((x) => x.id !== a);
      return { split: true, pairA: a, pairB: b ? b.id : '__picker__', splitQuery: '' };
    });
    const layouts = [
      { label: 'Stos', icon: IC_LAY_STACK, tip: 'Sesje jedna pod drugą', on: s.layout === 'stack', pick: () => { this.setState({ layout: 'stack' }); this.saveLayout({ tileLayout: 'stack' }); this.notify('Układ: stos'); } },
      { label: 'Rząd', icon: IC_LAY_ROW, tip: 'Sesje obok siebie', on: s.layout === 'row', pick: () => { this.setState({ layout: 'row' }); this.saveLayout({ tileLayout: 'row' }); this.notify('Układ: rząd'); } },
      { label: 'Karty', icon: IC_LAY_TABS, tip: 'Sesje jako karty w kafelku', on: s.layout === 'tabs', pick: () => { this.setState({ layout: 'tabs' }); this.saveLayout({ tileLayout: 'tabs' }); this.notify('Układ: karty'); } }
    ];

    // Scope top-bar tabs strictly to the active project/session so switching projects switches tabs cleanly.
    const activeProjId = (curSess && curSess.projId) || s.focusedProj || (s.projects[0] && s.projects[0].id) || null;
    const scopedTabs = activeProjId ? this.projectSessions(activeProjId) : s.sessions;
    const tabs = scopedTabs.map((en) => {
      const p = s.projects.find((pr) => pr.id === en.projId) || s.projects[0];
      const look = this.lookOf(en);
      const tm = treeStatusMeta(look);
      return {
        id: en.id,
        slug: en.slug,
        path: en.wtId,
        projPath: (p && p.path) || en.projId,
        active: en.id === s.focusedSess,
        agent: en.agent,
        tone: avatarToneStyle(en.agent),
        face: en.slept ? 'asleep' : undefined,
        working: tm.working,
        status: look,
        stateText: en.slept ? this.tr('uśpiona') : this.lookText(en, look, tm),
        icon: en.slept ? IC_MOON : tm.icon,
        title: en.title,
        naming: this.naming(en, 'tab'),
        still: !this.naming(en, 'tab'),
        rename: () => this.renameSession(en, 'tab'),
        key: this.sessionKey(en),
        tooltip: this.withKey((p ? p.name + ' · ' : '') + en.name + ' · ' + en.title, this.sessionKey(en)),
        pick: () => this.focusSession(en.id),
        close: () => this.closeSession(en)
      };
    });

    const minis = s.sessions
      .filter((x) => x.id !== (curSess && curSess.id))
      .slice(0, 9)
      .map((en) => {
        const key = en.projId === shownProj ? this.sessionKey(en) : '';
        const p = s.projects.find((pr) => pr.id === en.projId) || s.projects[0];
        const look = this.lookOf(en);
        const tm = treeStatusMeta(look);
        const lastLog = en.logs && en.logs.length ? en.logs[en.logs.length - 1].text : en.title;
        return {
          id: en.id,
          slug: en.slug,
          path: en.wtId,
          projPath: (p && p.path) || en.projId,
          agent: en.agent,
          working: tm.working,
          name: en.name,
          key,
          color: p.color,
          project: p.name,
          status: look,
          stateText: this.lookText(en, look, tm),
          icon: tm.icon,
          title: en.title,
          last: lastLog,
          tooltip: this.withKey(p.name + ' · ' + en.title, key),
          pick: () => this.focusSession(en.id)
        };
      });

    let lanes = [];
    if (s.mode === 'grid') {
      const visible = s.projects.filter((p) => p.inGrid);
      const laneCount = gridColumns(this.props.layout);
      lanes = Array.from({ length: laneCount }, (_, idx) => ({
        lane: String(idx),
        frames: visible.filter((p) => (laneCount === 1 ? true : Math.min(laneCount - 1, Math.max(0, p.lane)) === idx)).map((p) => this.buildFrame(p)),
      }));
    } else if (s.mode === 'full' && s.split) {
      const byId = (id) => s.sessions.find((x) => x.id === id);
      const lead = byId(s.pairA) || curSess;
      const pickedB = s.pairB && s.pairB !== '__picker__' ? byId(s.pairB) : null;
      const worker = pickedB && pickedB.id !== (lead && lead.id) ? pickedB : null;
      if (lead) {
        const leadProj = s.projects.find((p) => p.id === lead.projId) || curProj;
        const leadPane = this.buildPane(lead, leadProj, s.focusedSess === lead.id, [
          this.buildChoice(lead, leadProj, s.focusedSess === lead.id, () => this.focusSession(lead.id))
        ]);
        if (worker) {
          const workerProj = s.projects.find((p) => p.id === worker.projId) || curProj;
          const workerPane = this.buildPane(worker, workerProj, s.focusedSess === worker.id, [
            this.buildChoice(worker, workerProj, s.focusedSess === worker.id, () => this.focusSession(worker.id))
          ]);
          if (leadProj.id !== workerProj.id) {
            leadPane.choices.forEach((c) => { c.name = leadProj.name + ' · ' + c.name; });
            workerPane.choices.forEach((c) => { c.name = workerProj.name + ' · ' + c.name; });
          }
          lanes = [{ frames: [this.buildFrame(leadProj, [leadPane, workerPane], 'frame-body grow se-row se-multi')] }];
        } else {
          const q = (s.splitQuery || '').trim().toLowerCase();
          const allSplitActions = [
            {
              id: 'agent',
              kind: 'agent',
              agent: 'claude',
              icon: '',
              label: this.tr('Nowy agent Claude'),
              key: fmtKey('⌘D'),
              run: () => {
                if (this.props.actions && typeof this.props.actions.launch === 'function') {
                  this.props.actions.launch(leadProj.path, 'claude');
                } else {
                  this.addSecondSession();
                }
              },
            },
            {
              id: 'term',
              kind: 'icon',
              agent: '',
              icon: 'M4 17l6-6-6-6M12 19h8',
              label: this.tr('Terminal'),
              key: fmtKey('⌘T'),
              run: () => this.addShellTile(),
            },
            {
              id: 'browser',
              kind: 'icon',
              agent: '',
              icon: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z',
              label: this.tr('Przeglądarka'),
              key: fmtKey('⌘W'),
              run: () => this.toggleBrowser(),
            },
            {
              id: 'markdown',
              kind: 'icon',
              agent: '',
              icon: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M9 13h6M9 17h4',
              label: this.tr('Markdown'),
              key: fmtKey('⌘⇧M'),
              run: () => {
                this.selectPreviewKind('md');
                this.enterPreview();
              },
            },
          ];
          const otherSessions = s.sessions
            .filter((x) => x.id !== lead.id)
            .map((x) => {
              const xp = s.projects.find((p) => p.id === x.projId) || leadProj;
              return {
                id: 'sess:' + x.id,
                kind: 'agent',
                agent: x.agent,
                icon: '',
                label: xp.name + ' · ' + x.title,
                key: '',
                run: () => this.setState({ pairB: x.id, splitQuery: '' }),
              };
            });
          const splitItems = [...allSplitActions, ...otherSessions].filter((item) => !q || item.label.toLowerCase().includes(q));
          const pickerPane = {
            id: '__picker__',
            slug: '__picker__',
            isPicker: true,
            isLive: false,
            active: false,
            path: leadProj.path,
            projPath: leadProj.path,
            tooltip: this.tr('Nowy panel'),
            focus: () => {},
            press: () => {},
            showAccount: false,
            many: false,
            choices: [],
            working: false,
            worker: false,
            terminal: false,
            chat: false,
            splitQuery: s.splitQuery || '',
            typeSplitQuery: (e) => this.setState({ splitQuery: e.target.value }),
            closeSplit: () => this.setState({ split: false, splitQuery: '' }),
            splitItems: splitItems.map((it) => ({ ...it, isAgent: it.kind === 'agent', isIcon: it.kind === 'icon', hasKey: !!it.key })),
          };
          lanes = [{ frames: [this.buildFrame(leadProj, [leadPane, pickerPane], 'frame-body grow se-row se-multi')] }];
        }
      }
    } else if (curSess && curProj) {
      const singlePane = this.buildPane(curSess, curProj, true, [
        this.buildChoice(curSess, curProj, true, () => this.focusSession(curSess.id))
      ]);
      lanes = [{ frames: [this.buildFrame(curProj, [singlePane], 'frame-body grow')] }];
    }

    const branchProj = s.branchMenuId ? s.projects.find((p) => p.id === s.branchMenuId) : null;
    const moreProj = s.moreMenuId ? s.projects.find((p) => p.id === s.moreMenuId) : null;
    const moreSessions = moreProj ? s.sessions.filter((x) => x.projId === moreProj.id) : [];
    const moreSess = moreSessions.find((x) => x.id === s.focusedSess) || moreSessions.find((x) => x.id === s.activeTabByProj[moreProj.id]) || moreSessions[0];
    const moreChat = !!moreSess && this.canChat(moreSess) && moreSess.view === 'chat';
    const lastClosed = (this.props.closed || [])[0];

    const previewKinds = [
      { id: 'md', label: 'Markdown' },
      { id: 'img', label: 'Obraz' },
      { id: 'csv', label: 'Tabela' },
      { id: 'code', label: 'Kod' }
    ].map((k) => ({
      label: k.label,
      on: s.previewKind === k.id,
      pick: () => this.selectPreviewKind(k.id)
    }));

    const isTauri = !!this.props.isTauri;
    const isTsv = s.pvRelPath.toLowerCase().endsWith('.tsv');
    // The preview shows what is typed, also before it is saved.
    const pvShown = fileDraft(s.pvProjectPath, s.pvRelPath)?.source ?? s.pvText;
    const csvParsed = s.previewKind === 'csv' && s.pvRelPath && !s.pvLoading && !s.pvError ? parseCsv(pvShown, isTsv ? '\t' : ',') : { headers: [], rows: [] };
    const pvFileName = s.pvRelPath || '—';
    const pvHasFile = !!s.pvRelPath && !s.pvLoading && !s.pvError;
    const pvIsNativeFile = pvHasFile && (s.previewKind === 'img' || isNativePreviewKind(classifyFile(s.pvRelPath)));
    const pvEditable = pvHasFile && !pvIsNativeFile && (s.previewKind === 'md' || s.previewKind === 'csv' || s.previewKind === 'code');
    const pvUnsaved = pvEditable && !!fileDraft(s.pvProjectPath, s.pvRelPath);
    const pvEmpty = s.previewKind !== 'img' && !s.pvLoading && !s.pvError && !s.pvRelPath;
    const pvEmptyText = s.previewKind === 'img' || pvIsNativeFile
      ? (s.pvRelPath ? this.tr('Podgląd obrazów działa w aplikacji desktopowej Desk.') : this.tr('Brak pliku tego typu w projekcie.'))
      : this.tr('Brak pliku tego typu w projekcie.');
    const showImgSlot = pvIsNativeFile && isTauri;
    const showImgPlaceholder = (s.previewKind === 'img' || pvIsNativeFile) && !showImgSlot && !s.pvLoading && !s.pvError;

    const wtProjects = s.projects.filter((p) => p.hostId === 'local').map((p) => ({ id: p.id, name: p.name }));
    const wtSelProj = s.projects.find((p) => p.id === s.wtProj) || s.projects[0];
    const wtSelAgent = WT_AGENTS.find((a) => a.id === s.wtAgent) || WT_AGENTS[0];
    const wtSources = [
      { id: 'branch', label: 'Gałąź' },
      { id: 'smart', label: 'Z opisu' }
    ].map((src) => ({
      label: src.label,
      on: s.wtSource === src.id,
      pick: () => this.setState({ wtSource: src.id })
    }));
    const wtPhMap = {
      branch: 'Wpisz nazwę gałęzi, np. feat/login',
      smart: 'Opisz zadanie — zamienię tekst na nazwę gałęzi'
    };
    const wtBranchPreview = worktreeBranchInput(s.wtQuery, s.wtSource);
    const wtPathStr = worktreePathPreview(wtSelProj ? wtSelProj.path : '', wtBranchPreview, this.props.worktreesOnDisk?.(wtSelProj ? wtSelProj.path : ''));
    const cloudOn = this.cloudEnabled();
    const wtHostOpts = cloudOn
      ? [
          { id: 'auto', label: this.tr('Desk wybierze'), hostId: 'local' },
          { id: 'here', label: this.tr('Ten Mac'), hostId: 'local' },
          { id: 'cloud', label: this.tr('Chmura'), hostId: 'local' },
        ]
      : WT_HOST_OPTS.map(h => ({ ...h, label: this.tr(h.label) }));
    const wtHasTask = !!s.wtTask.trim();
    const wtVerdict = cloudOn && s.wtAssessment ? (wtHasTask ? s.wtAssessment : withoutTask(s.wtAssessment)) : null;
    const wtCloudNote = wtVerdict ? cloudNote(wtVerdict, wtSelProj ? wtSelProj.name : '', (t) => this.tr(t), wtSelProj ? wtSelProj.branch : '') : null;
    const wtToCloud = cloudOn && (s.wtHost === 'cloud' || (wtVerdict ? wtVerdict.place === 'cloud' : false));
    const wtCloudIcon = wtCloudNote ? (wtCloudNote.icon === 'cloud' ? IC_CLOUD : wtCloudNote.icon === 'shield' ? IC_SHIELD : IC_LAPTOP) : IC_LAPTOP;

    // While the sessions come back, a project of which only a sleeping one is there would say that it is closed.
    const comingBack = !!this.props.startupRestoring && !lanes.some((lane) => lane.frames.some((frame) => frame.live));
    return {
      screenRef: (el) => { this.rootEl = el; },
      treeRef: this.treeRef,
      restOutOfView,
      boardRef: this.boardRef,
      // A press anywhere else closes a menu of the bar.
      remember: (e) => { if ((s.barMenu || s.barMore) && !e.target?.closest?.('[data-bar-menu]')) this.setState({ barMenu: false, barMore: false }); },
      keys: (e) => this.handleKeyDown(e),
      treeKeys: (e) => this.treeKeys(e),
      showTree: s.showTree,
      drawer: s.drawer,
      count: s.sessions.length + (this.props.swarms?.list.length ?? 0),
      noSwarm: !swarm,
      swarm: swarm ? this.props.swarms.screen(createElement('button', {
        type: 'button', className: 'icon-btn se-open-tree', 'data-hidden': s.showTree, 'data-waits': waits.length || undefined, title: openTree, 'aria-label': openTree,
        onClick: () => this.setState({ showTree: true, drawer: true }),
      }, createElement('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        createElement('path', { d: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM9 3v18' })))) : null,
      hideTree: () => this.setState({ showTree: false, drawer: false }),
      // In a narrow window the tree is a drawer over the board; a wide one ignores `drawer`.
      unhideTree: () => this.setState({ showTree: true, drawer: true }),
      hosts,
      openTree,
      waitCount: waits.length || undefined,
      waiting: waits.length ? createElement(WaitingList, { rows: waits, onOpen: (id) => this.openWaiting(id) }) : null,
      newWorktree: () => {
        // The dialog of another computer asks for the project, the agent and the branch.
        if (this.props.peer) return this.props.openNew();
        const projId = curProj ? curProj.id : (s.projects[0] ? s.projects[0].id : '');
        const host = this.cloudEnabled() ? 'auto' : 'local';
        this.setState({ wtModal: true, wtProj: projId, wtHost: host, wtQuery: '', wtBase: '', branchMenuId: null, moreMenuId: null });
        this.refreshCloudAssessment(projId, host, s.wtAgent);
      },
      font: s.font,
      fontMin: s.font <= 10,
      fontMax: s.font >= 18,
      smaller: () => this.setFont(Math.max(10, s.font - 1)),
      defaultFont: () => this.setFont(12),
      bigger: () => this.setFont(Math.min(18, s.font + 1)),
      views,
      layouts: layouts.map(l => ({ ...l, label: this.tr(l.label), tip: this.tr(l.tip) })),
      columns: gridColumns(this.props.layout),
      columnsMin: gridColumns(this.props.layout) <= 1,
      columnsMax: gridColumns(this.props.layout) >= MAX_COLUMNS,
      fewerColumns: () => this.saveLayout(withColumns(this.props.model, Math.max(1, gridColumns(this.props.layout) - 1))),
      moreColumns: () => this.saveLayout(withColumns(this.props.model, Math.min(MAX_COLUMNS, gridColumns(this.props.layout) + 1))),
      grid: s.mode === 'grid',
      detail: s.mode !== 'grid',
      full: s.mode === 'full',
      preview: s.mode === 'preview' && !swarm,
      showMinis: s.mode === 'preview' && minis.length > 0,
      backGrid: () => this.setState({ mode: 'grid', split: false }),
      split: s.split,
      splitText: s.split ? 'Jedna sesja' : 'Druga sesja obok',
      toggleSplit,
      arrange: () => this.triggerReflow(),
      second: () => this.addSecondSession(),
      shell: () => this.addShellTile(),
      restore: () => this.restoreTile(),
      noClosed: !lastClosed,
      restoreText: !lastClosed ? this.tr('Przywróć zamkniętą') : this.tr(lastClosed.kind === 'project' ? 'Przywróć projekt {name}' : 'Przywróć sesję {name}', { name: lastClosed.name }),
      openNew,
      cleanupButton: !this.props.peer && createElement(SessionsCleanupPopover, {
        sessions: s.sessions.map((x) => {
          const proj = s.projects.find((p) => p.id === x.projId);
          const wt = proj?.worktrees?.find((w) => w.id === x.wtId);
          const elapsedSec = Math.max(0, (x.elapsed || 0) + (x.readAt ? Math.floor((Date.now() - x.readAt) / 1000) : 0));
          return {
            slug: x.slug,
            title: x.title || x.slug,
            projectPath: proj?.path || "",
            projectName: proj?.name || "",
            worktreePath: wt && !wt.main ? wt.path : null,
            branch: wt?.branch || null,
            status: x.openWork || x.thinking ? "working" : (x.status || "idle"),
            waitingForApproval: x.status === "waiting",
            idleMinutes: Math.floor(elapsedSec / 60),
            isManager: !!x.manager,
            pinned: !!x.pinned,
          };
        }),
        swarms: (this.props.swarms?.list ?? []).map((sw) => {
          const proj = s.projects.find((p) => p.id === sw.projId);
          return {
            id: sw.id,
            title: sw.title || sw.id,
            projectPath: proj?.path || "",
            projectName: proj?.name || "",
            finished: !!sw.finished,
            idleMinutes: sw.idleMinutes ?? 0,
          };
        }),
        activeSlug: (s.sessions.find((x) => x.id === s.focusedSess) || null)?.slug ?? null,
        onCloseSession: (slug) => {
          const found = this.state.sessions.find((x) => x.slug === slug);
          if (found) this.closeSession(found);
        },
        onArchiveSwarm: (id) => {
          this.props.swarms?.remove?.(id);
        },
        onOpenSession: (slug) => {
          const found = this.state.sessions.find((x) => x.slug === slug);
          if (found) this.pickSession(found);
        },
        onOpenHistory: () => this.props.openHistory?.(),
        onOpenSettings: () => this.props.openSettings?.("orchestration"),
      }),
      // On another computer it opens a session in a project that is there.
      newText: this.tr(this.props.peer ? 'Nowa sesja' : 'Nowy projekt'),
      newTip: this.tr(this.props.peer ? 'Nowa sesja ⌘N' : 'Nowy projekt ⌘N'),
      openRun,
      openHistory: this.props.openHistory,
      afar: !!this.props.peer,
      afarTip: this.afarTip || undefined,
      historyTip: this.afarTip || this.tr('Historia sesji'),
      hasChanges: !!this.props.toggleChanges, changesOpen: !!this.props.changesOpen, toggleChanges: this.props.toggleChanges,
      tabs, wheelTabs: this.wheelTabs,
      minis,
      barMenu: !!s.barMenu, toggleBarMenu: () => this.setState({ barMenu: !s.barMenu, barMore: false }),
      // In a narrow window „Historia” and „Obok” are under one button with a name.
      barMore: !!s.barMore, toggleBarMore: () => this.setState({ barMore: !s.barMore, barMenu: false }),
      moreHistory: () => { this.setState({ barMore: false }); this.props.openHistory?.(); },
      moreSplit: () => { this.setState({ barMore: false }); toggleSplit(); },
      gearHasSession: !!curSess,
      gearNoChat: !this.canChat(curSess),
      gearChatLabel: this.canChat(curSess) ? this.tr('Czat') : this.tr('Czat niedostępny dla tego agenta'),
      gearSessName: curSess ? curSess.name : '',
      gearChat: this.canChat(curSess) && curSess.view === 'chat',
      gearTerm: !(this.canChat(curSess) && curSess.view === 'chat'),
      gearCanChat: this.canChat(curSess),
      gearToChat: () => this.setSessionView(this.state.focusedSess, 'chat'),
      gearToTerm: () => this.setSessionView(this.state.focusedSess, 'term'),
      gearViews: [
        { label: 'Jedna sesja', key: fmtKey('⌘E'), on: s.mode === 'full', pick: () => this.setState({ mode: 'full', barMenu: false }) },
        { label: 'Siatka', key: '', on: s.mode === 'grid', pick: () => this.setState({ mode: 'grid', split: false, barMenu: false }) },
        { label: 'Przeglądarka', key: fmtKey('⌘W'), on: !!this.props.browserOpen, pick: () => this.toggleBrowser() }
      ],
      fontDefault: s.font === 12,
      gearSettings: () => { this.setState({ barMenu: false }); this.props.openSettings?.('agents'); },
      boardClass: (s.mode === 'grid' ? 'lanes grow' : 'lanes grow se-lone') + (s.reflow ? ' se-reflow' : ''),
      noFrames: !lanes.some(lane => lane.frames.length) || comingBack,
      // After a start the sessions come back one by one. A locked Desk waits with it for its owner.
      bringingBack: !!this.props.startupRestoring, noneYet: !this.props.startupRestoring,
      backTitle: this.tr(this.props.startupLocked ? 'Sesje wrócą po odblokowaniu Deska' : 'Wznawiam sesje'),
      backText: this.props.startupLocked ? '' : this.tr('Za chwilę będą tu sesje, które były otwarte przed zamknięciem Deska.'),
      lanes: comingBack ? [] : lanes,
      rename: s.rename,
      renameInput: (e) => this.setState({ rename: e.target.value }),
      renameKey: (e) => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation?.();
        if (e.key === 'Enter') this.commitName(true);
        else this.setState({ renamingId: null, rename: '' });
      },
      commitName: () => this.commitName(false),
      review: () => this.goTo('przeglad', 'Przegląd diffu dostępny w zakładce Przegląd i git.'),
      files: () => this.goTo('pliki', 'Drzewo plików dostępne w zakładce Pliki i podgląd.'),
      openLead: () => this.openRole('lead', curProj),
      openWorker: () => this.openRole('worker', curProj),
      copySelection: () => {
        if (typeof window !== 'undefined' && window.getSelection) {
          const txt = String(window.getSelection()).trim();
          if (txt) {
            if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(txt)
                .then(() => this.notify('Skopiowano zaznaczenie.'))
                .catch((e) => this.notify(String(e)));
            } else {
              this.notify('Schowek jest niedostępny.');
            }
          }
        }
      },
      rightClick: (e) => {
        if (e && e.preventDefault) e.preventDefault();
        this.notify('Prawy klik trafia do programu w terminalu. Menu tmuxa włączysz w Ustawieniach.');
      },
      addrBack: () => {
        if (s.addrIdx <= 0) return;
        const ni = s.addrIdx - 1;
        const url = s.addrHistory[ni];
        const proj = this.activePreviewProject();
        this.setState({ addrIdx: ni });
        if (proj) void this.loadPreviewFile(proj.path, url, undefined, false);
      },
      noAddrBack: s.addrIdx <= 0,
      addrReload: () => {
        if (s.pvRelPath && s.pvProjectPath) {
          void this.loadPreviewFile(s.pvProjectPath, s.pvRelPath, s.previewKind, false);
          return;
        }
        const proj = this.activePreviewProject();
        if (proj) void this.loadPreviewFiles(proj.path, s.previewKind);
      },
      previewUrl: s.previewAddr,
      typePreviewUrl: (e) => this.setState({ previewAddr: e.target.value }),
      previewUrlKey: (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation?.();
          this.setState({ previewAddr: s.pvRelPath || s.previewUrl });
          return;
        }
        if (e.key !== 'Enter') return;
        e.preventDefault();
        e.stopPropagation?.();
        this.openAddress(s.previewAddr);
      },
      previewWide: s.previewWide,
      previewWideText: s.previewWide ? 'Zwęż podgląd' : 'Powiększ podgląd',
      previewWideIcon: s.previewWide ? IC_MIN : IC_VIEW_FULL,
      togglePreviewWide: () => this.setState((prev) => ({ previewWide: !prev.previewWide })),
      previewKinds,
      pvLoading: s.pvLoading,
      hasPvError: !!s.pvError,
      pvError: s.pvError,
      pvEmpty,
      pvEmptyText,
      showImgSlot,
      showImgPlaceholder,
      pvIsMd: s.previewKind === 'md' && pvHasFile && !pvIsNativeFile,
      pvIsImg: s.previewKind === 'img' || pvIsNativeFile,
      pvIsCsv: s.previewKind === 'csv' && pvHasFile && !pvIsNativeFile,
      pvIsCode: s.previewKind === 'code' && pvHasFile && !pvIsNativeFile,
      pvEditable,
      pvEditMode: s.pvEdit && pvEditable,
      pvViewMode: !(s.pvEdit && pvEditable),
      pvEditLabel: s.pvEdit ? 'Podgląd' : '✎ Edytuj',
      pvFileName,
      pvDraft: s.pvDraft,
      typePvDraft: (e) => this.typePreview(e.target.value),
      pvUnsaved,
      pvChanged: s.pvChanged && !!pvUnsaved,
      discardPv: () => this.discardPreview(),
      savePvMine: () => void this.savePreviewFile(true),
      pvEditKey: (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          e.stopPropagation?.();
          void this.savePreviewFile();
        }
      },
      togglePvEdit: () => {
        if (!pvEditable) return;
        if (s.pvEdit) {
          this.setState({ pvEdit: false });
          return;
        }
        this.setState({ pvEdit: true, pvDraft: fileDraft(s.pvProjectPath, s.pvRelPath)?.source ?? s.pvText });
      },
      savePvFile: () => void this.savePreviewFile(),
      mdBlocks: s.previewKind === 'md' && pvHasFile ? parseMdBlocks(pvShown) : [],
      csvHeaders: csvParsed.headers,
      csvRows: csvParsed.rows,
      codeLines: s.previewKind === 'code' && pvHasFile ? String(pvShown).split('\n').map((line, i) => ({ num: String(i + 1).padStart(2, ' '), text: line })) : [],
      closePopovers: () => this.setState({ branchMenuId: null, moreMenuId: null }),
      branchMenuOpen: !!branchProj,
      branchMenuFrame: branchProj ? branchProj.name : '',
      branchMenuDirty: !!(branchProj && branchProj.dirty),
      branchMenuDirtyText: branchProj && branchProj.dirty
        ? (branchProj.dirtyCount
          ? this.tr('Niezapisane zmiany: {n}', { n: branchProj.dirtyCount })
          : this.tr('Niezapisane zmiany w repozytorium'))
        : '',
      branchMenuStyle: s.branchMenuPos || 'position: absolute; top: 146px; left: 320px; z-index: 40',
      branchItems: branchProj ? (s.branchList[branchProj.id] || (branchProj.branch ? [branchProj.branch] : [])).map((br) => ({
        name: br,
        current: br === branchProj.branch,
        pick: () => {
          if (br === branchProj.branch) { this.setState({ branchMenuId: null }); return; }
          if (branchProj.dirty) {
            this.setState({ branchMenuId: null });
            this.notify(branchProj.dirtyCount
              ? this.tr('Najpierw commit albo stash ({n} zmienionych plików).', { n: branchProj.dirtyCount })
              : this.tr('Najpierw commit albo stash niezapisanych zmian.'));
            return;
          }
          this.setState({ branchMenuId: null });
          this.props.actions.switchBranch(branchProj.path, br).then(() => this.notify(this.tr('Przełączono {name} na {branch}.', { name: branchProj.name, branch: br }))).catch((e) => this.notify(String(e)));
        }
      })) : [],
      moreMenuOpen: !!moreProj,
      moreMenuFrame: moreProj ? moreProj.name : '',
      moreMenuStyle: s.moreMenuPos || 'position: absolute; top: 86px; right: 16px; z-index: 40',
      // What the head of a tile had as bare icons; here it has names.
      moreCanChat: !!moreSess && this.canChat(moreSess),
      moreViewText: this.tr(moreChat ? 'Przełącz na Terminal' : 'Przełącz na Czat'),
      moreViewIcon: moreChat ? IC_TERMINAL : IC_CHAT,
      moreToView: () => { this.setState({ moreMenuId: null }); if (moreSess) this.setSessionView(moreSess.id, moreChat ? 'term' : 'chat'); },
      moreCanFold: s.mode === 'grid',
      moreFoldText: this.tr(moreProj?.collapsed ? 'Rozwiń kafelek' : 'Zwiń kafelek'),
      moreFoldIcon: moreProj?.collapsed ? IC_CHEV_RIGHT : IC_CHEV_DOWN,
      moreFoldKey: fmtKey('⌘J'),
      moreFold: () => {
        this.setState({ moreMenuId: null });
        if (moreProj) this.foldTile(moreProj.id);
      },
      moreAuto: !!(moreProj && moreProj.auto),
      moreAutoMark: moreProj && moreProj.auto ? '✓' : '',
      moreLayouts: moreProj ? [['', 'Jak w całej siatce'], ['stack', 'Stos'], ['row', 'Rząd'], ['tabs', 'Karty']].map(([id, label]) => {
        const own = this.props.layout?.tileLayouts?.[moreProj.path] || '';
        return {
          label: this.tr(label),
          on: own === id,
          pick: () => {
            this.setState({ moreMenuId: null });
            this.setTileLayout(moreProj.path, id);
          }
        };
      }) : [],
      moreRename: () => {
        if (!moreProj) return;
        this.setState({ renamingId: moreProj.id, rename: moreProj.name, moreMenuId: null });
      },
      moreToggleAuto: () => {
        if (!moreProj) return;
        const next = !moreProj.auto;
        this.setState({ moreMenuId: null });
        Promise.resolve(this.props.actions.setAutostart(moreProj.path, next))
          .then(() => this.notify(moreProj.name + (next ? ': startuje z aplikacją.' : ': nie startuje z aplikacją.')))
          .catch((e) => this.notify(String(e)));
      },
      moreFinder: () => {
        if (!moreProj) return;
        this.setState({ moreMenuId: null });
        this.props.actions.reveal(moreProj.path).catch((e) => this.notify(String(e)));
      },
      moreCopyPath: () => {
        if (!moreProj) return;
        this.setState({ moreMenuId: null });
        if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(moreProj.path)
            .then(() => this.notify('Skopiowano ścieżkę: ' + moreProj.path))
            .catch((e) => this.notify(String(e)));
        } else {
          this.notify('Schowek jest niedostępny.');
        }
      },
      moreAskKill: () => {
        if (!moreProj) return;
        this.closeTile(moreProj.id);
      },
      wtModalOpen: s.wtModal,
      closeWtModal: () => this.setState({ wtModal: false }),
      adoptConfirmOpen: !!s.adoptConfirm,
      adoptConfirmTitle: s.adoptConfirm?.title || '',
      closeAdoptConfirm: () => this.setState({ adoptConfirm: null }),
      confirmAdoptToManager: () => {
        const pending = this.state.adoptConfirm;
        this.setState({ adoptConfirm: null });
        if (pending) void adoptSessionToManager(pending.slug, pending.managerSlug);
      },
      wtProj: s.wtProj,
      wtProjColor: wtSelProj ? wtSelProj.color : 'var(--accent)',
      wtProjects,
      pickWtProj: (e) => {
        const projId = e.target.value;
        this.setState({ wtProj: projId });
        this.refreshCloudAssessment(projId, s.wtHost, s.wtAgent);
      },
      wtHostLabel: cloudOn ? this.tr('Uruchom na (tylko ta sesja)') : this.tr('Uruchom na'),
      wtHost: s.wtHost,
      wtHosts: wtHostOpts,
      pickWtHost: (e) => {
        const host = cloudOn ? e.target.value : 'local';
        this.setState({ wtHost: host });
        this.refreshCloudAssessment(s.wtProj, host, s.wtAgent);
      },
      wtHasCloudNote: !!wtCloudNote,
      wtCloudNoteTon: wtCloudNote && (wtCloudNote.tone === 'stop' || wtCloudNote.tone === 'warn') ? 'brak' : '',
      wtCloudNoteIcon: wtCloudIcon,
      wtCloudNoteTitle: wtCloudNote ? wtCloudNote.title : '',
      wtCloudNoteDetail: wtCloudNote ? wtCloudNote.detail : '',
      wtCloudHasEstimate: !!(wtCloudNote && wtCloudNote.estimateLabel),
      wtCloudEstLabel: wtCloudNote ? wtCloudNote.estimateLabel : '',
      wtCloudEstHere: wtCloudNote ? wtCloudNote.hereText : '',
      wtCloudEstCloud: wtCloudNote ? wtCloudNote.cloudText : '',
      wtCloudCanConsent: !!(wtCloudNote && wtCloudNote.canOpenConsent),
      openCloudConsent: () => {
        this.setState({ wtModal: false });
        if (this.props.actions?.openCloudConsent) this.props.actions.openCloudConsent();
        else this.goTo('opcje');
      },
      wtSubmitDisabled: !!(s.wtBusy || (wtCloudNote && wtCloudNote.blocked) || (cloudOn && s.wtHost === 'cloud' && (!wtVerdict || !wtHasTask))),
      wtSubmitLabel: wtToCloud ? this.tr('Wyślij do chmury') : this.tr('Utwórz worktree'),
      wtAsksTask: cloudOn && s.wtHost !== 'here' && s.wtAgent !== 'shell',
      wtTask: s.wtTask,
      wtTaskLabel: s.wtHost === 'cloud' ? this.tr('Zadanie dla agenta') : this.tr('Zadanie dla agenta (opcjonalnie)'),
      typeWtTask: (e) => this.setState({ wtTask: e.target.value }),
      // The cloud starts from the last commit of the project's branch and makes no worktree here.
      wtHere: !wtToCloud,
      wtSources,
      wtQuery: s.wtQuery,
      wtPlaceholder: wtPhMap[s.wtSource] || wtPhMap.branch,
      typeWtQuery: (e) => this.setState({ wtQuery: e.target.value }),
      wtInputKey: (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation?.();
          void this.createWorktree();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation?.();
          this.setState({ wtModal: false });
        }
      },
      wtAgent: s.wtAgent,
      wtAgentClass: wtSelAgent.id,
      wtAgents: WT_AGENTS,
      pickWtAgent: (e) => {
        const agent = e.target.value;
        this.setState({ wtAgent: agent });
        this.refreshCloudAssessment(s.wtProj, s.wtHost, agent);
      },
      wtAdv: s.wtAdv,
      toggleWtAdv: () => this.setState((prev) => ({ wtAdv: !prev.wtAdv })),
      wtBase: s.wtBase,
      typeWtBase: (e) => this.setState({ wtBase: e.target.value }),
      wtBranchPreview: wtBranchPreview || '—',
      wtPathPreview: wtPathStr,
      wtAnother: s.wtAnother,
      toggleWtAnother: () => this.setState((prev) => ({ wtAnother: !prev.wtAnother })),
      wtBusy: s.wtBusy,
      createWorktree: () => void this.createWorktree(),
      hasLocalToast: !!s.localToast,
      localToastText: s.localToast ? s.localToast.text : '',
      localToastHasAct: !!(s.localToast && s.localToast.actLabel),
      localToastActLabel: s.localToast ? s.localToast.actLabel : '',
      runLocalToastAct: () => {
        const lt = s.localToast;
        this.setState({ localToast: null });
        if (lt && lt.run) lt.run();
      }
    };
  }
}
