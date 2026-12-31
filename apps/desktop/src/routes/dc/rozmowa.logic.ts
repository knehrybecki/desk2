import { NewConversation, WaitingConversation } from "./ConversationControls";
import { createElement, Fragment, type ReactElement, type ReactNode } from "react";
import { mapAvatarState } from "@desk2/protocol";
import { avatarToneStyle } from "@/components/AgentAvatar";
import { DCLogic } from "@/dc/logic";
import type { Vals } from "@/dc/render";
import { displayCombo, matchesKeyEvent, type KeyMap } from "@/lib/keys";
import { listMotion } from "@/lib/listMotion";
import { restOutOfView } from "@/lib/restOutOfView";
import { hasDeskModifier } from "@/lib/platform";
import type { Thread } from "@/lib/chatStore";
import { threadModel } from "@/lib/tileChat";
import { threadBrand } from "@/lib/sessionOverrides";
import { TRANSCRIPT_ROW, type LooseRow } from "@/lib/keptChats";
import type { ConversationState, DayGroup } from "@/lib/conversationList";
import { extractLiveCommand, isLiveConversation } from "@/lib/screenLive";
import { wakesText } from "@/lib/background";
import { treeStatusMeta } from "./sessions.logic";

export type RzConversation = LooseRow & ConversationState & {
  time: string;
  group: DayGroup;
  /** Local `HH:MM` time for live-group kids; falls back to `time` if omitted in tests. */
  clockTime?: string;
  /** Local calendar day key (`YYYY-MM-DD`) for per-day live grouping; computed from `at` if omitted. */
  dayKey?: string;
};
export interface RzSaved { id: string; name: string; description: string }

/** What a card shows. Not the whole thread: that one changes with every word of an answer. */
export interface RzCard {
  meta: Pick<Thread["meta"], "id" | "title" | "temporary" | "modelIdx" | "tileAgent" | "acpModel" | "selectedModel" | "projectPath" | "createdAt" | "screen">;
  chat: Pick<Thread["chat"], "sessionId" | "busy"> & { error: boolean; pending: boolean };
  liveCommand?: string;
  /** Whose face it has, when the settings of the conversation are not known here. */
  agent?: string;
}
export const cardOf = ({ meta, chat }: Thread): RzCard => {
  const liveCommand = isLiveConversation(meta.title, meta.screen) ? extractLiveCommand(chat.turns) : "";
  return {
    meta: {
      id: meta.id, title: meta.title, temporary: meta.temporary, modelIdx: meta.modelIdx, tileAgent: meta.tileAgent,
      acpModel: meta.acpModel, selectedModel: meta.selectedModel, projectPath: meta.projectPath, createdAt: meta.createdAt,
      ...(meta.screen ? { screen: true } : {}),
    },
    chat: { sessionId: chat.sessionId, busy: chat.busy, error: !!chat.error, pending: !!chat.pending },
    ...(liveCommand ? { liveCommand } : {}),
  };
};

export interface RozmowaProps {
  /** The cards: conversations the owner opened and has not closed, in their order. */
  threads: RzCard[];
  activeId: string;
  agyInstalled?: boolean;
  /** Every conversation of Rozmowy, open or not, newest first. */
  rows: RzConversation[];
  saved: RzSaved[];
  keys?: KeyMap;
  actions: {
    newChat: () => void;
    newTempChat: () => void;
    keepTemp: () => void;
    openHandoff: () => void;
    pick: (id: string) => void;
    closeTab: (id: string) => void;
    /** Shows a conversation from the list (opens its tab when it is closed). */
    open: (id: string) => void;
    /** Takes a conversation off the list. */
    remove: (id: string) => void;
    /** Saves a conversation under its title. */
    save: (id: string) => void;
    openSaved: (id: string) => void;
    renameSaved: (id: string, name: string) => void;
    removeSaved: (id: string) => void;
    pinActive: () => void;
    isPinned: boolean;
    resumeInTile: () => void;
    canResume: boolean;
  };
  /** The files the agent changed are open beside the active conversation. */
  changesOpen?: boolean;
  toggleChanges?: () => void;
  /** The list of conversations: shown, hidden, or open over a narrow screen. */
  list?: { show: boolean; drawer: boolean; hide: () => void; open: () => void };
  /** The row that chooses the computer; only with more than one. */
  hostHead?: ReactNode;
  /** The conversations are on another computer. `only`: why some things cannot be done from here; `cut`: that the list is not whole. */
  peer?: { only: string; cut: string };
  tr: (text: string) => string;
  toast: (text: string) => void;
  handoff?: { projectName: string; slug: string } | null;
}

interface TabTip {
  id: string;
  text: string;
  left: number;
  top: number;
  minLeft: number;
}

interface RzState {
  query: string;
  menu: string;
  editing: string;
  newName: string;
  fs: number;
  width: number;
  tabTip: TabTip | null;
}

const widthsPx = ["780px", "1040px", "100%"];
const DAYS: [DayGroup, string][] = [["today", "Dzisiaj"], ["yesterday", "Wczoraj"], ["week", "Ostatnie 7 dni"], ["older", "Starsze"]];

/** Polish plural category (singular / few / many) so `tr` maps cleanly to English too. */
function pluralKey(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  const mod10 = n % 10;
  const mod100 = n % 100;
  return mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? few : many;
}

/** Highlights the first case-insensitive occurrence of `q` in `text` with `<mark>`. */
function highlight(text: string, q: string): ReactElement {
  if (!q) return createElement(Fragment, null, text);
  const idx = text.toLowerCase().indexOf(q);
  if (idx < 0) return createElement(Fragment, null, text);
  return createElement(
    Fragment,
    null,
    text.slice(0, idx),
    createElement("mark", null, text.slice(idx, idx + q.length)),
    text.slice(idx + q.length),
  );
}

/** Status short word shown on the second line of a conversation row. */
function statusWordOf(status: string, wakesAt: number | undefined, tr: (t: string) => string): string {
  switch (status) {
    case "working": return tr("pracuje");
    case "background": return tr("pracuje w tle");
    case "waiting": return tr("czeka");
    case "error": return tr("błąd");
    case "wakes": return wakesAt ? wakesText(wakesAt, tr) : "";
    default: return "";
  }
}

/** Rozmowy sidebar and header ("Gałązka rozmów", Własny UI 9); the conversation itself is the shared ChatPane portalled into `.chat-host`. */
export class Component extends DCLogic<RozmowaProps, RzState> {
  private listRef = listMotion(".c-row");

  constructor(props: RozmowaProps) {
    super(props);
    this.state = { query: "", menu: "", editing: "", newName: "", fs: 15, width: 0, tabTip: null };
  }

  private clampTabTip = (el: HTMLDivElement | null) => {
    const tip = this.state.tabTip;
    if (!el || !tip) return;
    const width = el.offsetWidth || 260;
    const height = el.offsetHeight || 40;
    const maxLeft = Math.max(tip.minLeft, window.innerWidth - width - 8);
    const x = Math.round(Math.max(tip.minLeft, Math.min(tip.left, maxLeft)));
    const y = Math.round(Math.max(8, Math.min(tip.top, window.innerHeight - height - 8)));
    el.style.translate = `${x}px ${y}px`;
  };

  renderVals(): Vals {
    const { threads, activeId, rows, saved, actions } = this.props;
    const s = this.state;
    const q = s.query.trim().toLowerCase();
    const match = (...xs: (string | null | undefined)[]) => !q || xs.some((x) => (x ?? "").toLowerCase().includes(q));
    const active = threads.find((t) => t.meta.id === activeId);
    const hhmm = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
    const savedIds = new Set(saved.map((p) => p.id));

    const state = (r?: ConversationState) => {
      const status = r?.status ?? "";
      const meta = status ? treeStatusMeta(status) : null;
      const stateText = r?.wakesAt ? wakesText(r.wakesAt, (t) => this.tr(t)) : meta ? this.tr(meta.stateText) : "";
      const statusWord = statusWordOf(status, r?.wakesAt, (t) => this.tr(t));
      return {
        status,
        stateText,
        statusWord,
        icon: meta?.icon ?? "",
        unread: !!r?.unread,
        showDot: !status && !!r?.unread,
      };
    };

    const buildRow = (r: RzConversation, over?: { id?: string; title?: string; isSaved?: boolean; editing?: boolean; savedId?: string }) => {
      const av = r.agent || "claude";
      const st = state(r);
      const title = over?.title ?? (r.title || this.tr("Nowa rozmowa"));
      const project = r.projectName || "";
      const preview = r.preview || "";
      const detail = r.now || preview;
      const hasStatusLine = !!st.status && st.status !== "background";
      const hasDetail = hasStatusLine && !!detail;
      const isTmp = !hasStatusLine && !!r.temporary;
      const isNormal = !hasStatusLine && !isTmp;
      const showBgFallback = isNormal && st.status === "background" && !project && !preview;
      const showProjectDot = isNormal && !!project && !!preview;
      const byMePrefix = r.byMe ? `${this.tr("Ty")}: ` : "";
      const previewNode = preview
        ? createElement(Fragment, null, byMePrefix, highlight(preview, q))
        : createElement(Fragment, null, "");
      const detailNode = detail
        ? createElement(Fragment, null, r.now ? highlight(detail, q) : createElement(Fragment, null, byMePrefix, highlight(detail, q)))
        : createElement(Fragment, null, "");

      const canSave = !over?.isSaved && !!r.sessionId && !r.temporary;
      // A conversation from the terminal belongs to Claude Code: Desk does not delete its file.
      const canRemove = !over?.isSaved && !r.id.startsWith(TRANSCRIPT_ROW) && !r.temporary;
      const hasTools = !r.temporary && (!!over?.isSaved || canSave || canRemove);
      const rowActive = over?.isSaved ? (!!active && active.chat.sessionId === over.savedId) : r.id === activeId;

      return {
        ...st,
        av,
        tone: avatarToneStyle(av),
        id: over?.id ?? r.id,
        group: r.group,
        at: r.at,
        title,
        titleNode: highlight(title, q),
        time: r.time,
        project,
        projectNode: highlight(project, q),
        preview,
        previewNode,
        detailNode,
        hasStatusLine,
        hasDetail,
        isTmp,
        isNormal,
        showProject: isNormal && !!project,
        showProjectDot,
        showPreview: isNormal && !!preview,
        showBgFallback,
        temporary: !!r.temporary,
        active: rowActive,
        canSave,
        canRemove,
        hasTools,
        isSaved: !!over?.isSaved,
        editing: !!over?.editing,
        named: !over?.editing,
        pick: () => (over?.savedId ? actions.openSaved(over.savedId) : actions.open(r.id)),
        save: () => actions.save(r.id),
        remove: () => (over?.savedId ? actions.removeSaved(over.savedId) : actions.remove(r.id)),
      };
    };

    // Saved conversations (hidden completely when empty).
    const pins = saved
      .map((p) => {
        const matchRow = rows.find((r) => r.sessionId === p.id);
        return { p, matchRow };
      })
      .filter(({ p, matchRow }) => match(p.name, p.description, matchRow?.projectName, matchRow?.preview, matchRow?.now))
      .map(({ p, matchRow }) => {
        const commit = () => {
          if (!s.newName.trim()) { this.props.toast(this.tr("Wpisz nazwę rozmowy")); return; }
          actions.renameSaved(p.id, s.newName.trim());
          this.setState({ editing: "", newName: "" });
        };
        const baseRow: RzConversation = matchRow ?? {
          id: `saved:${p.id}`, title: p.name, projectName: "", sessionId: p.id, at: 0, open: false, temporary: false,
          agent: "claude", status: "", unread: false, time: "", group: "older", preview: p.description !== p.name ? p.description : "",
        };
        return {
          ...buildRow(baseRow, { id: `saved:${p.id}`, title: p.name, isSaved: true, editing: s.editing === p.id, savedId: p.id }),
          name: p.name,
          description: p.description,
          rename: () => this.setState({ editing: p.id, newName: p.name }),
          saveName: commit,
          key: (e: KeyboardEvent) => {
            if (e.key === "Enter") { e.preventDefault(); commit(); }
            else if (e.key === "Escape") { e.preventDefault(); this.setState({ editing: "", newName: "" }); }
          },
        };
      });

    // Waiting conversations (non-saved) go to the top under "Czeka na Ciebie".
    const waiting = rows
      .filter((r) =>
        r.status === "waiting"
        && !(r.sessionId && savedIds.has(r.sessionId))
        && (!r.temporary || !q)
        && match(r.title, r.projectName, r.preview, r.now, r.liveCommand),
      )
      .map((r) => {
        const row = buildRow(r);
        return { ...row, card: createElement(WaitingConversation, { row }) };
      });

    // Remaining conversations grouped by day. Those held by voice are on the list in Głos.
    const restRows = rows.filter((r) =>
      !(r.sessionId && savedIds.has(r.sessionId))
      && r.status !== "waiting"
      && (!r.temporary || !q),
    );

    const groups = DAYS.map(([day, label]) => {
      const items = restRows
        .filter((r) => r.group === day && match(r.title, r.projectName, r.preview, r.now))
        .map((r) => buildRow(r))
        .sort((a, b) => b.at - a.at);
      return { label: this.tr(label), rows: items };
    }).filter((g) => g.rows.length);

    const foundCount = waiting.length + pins.length + groups.reduce((sum, g) => sum + g.rows.length, 0);

    const hasAnyRows = rows.length > 0 || saved.length > 0;
    const hasQuery = !!q;
    const foundText = hasQuery && foundCount > 0
      ? this.tr(pluralKey(foundCount, "Znaleziono {n} rozmowę", "Znaleziono {n} rozmowy", "Znaleziono {n} rozmów")).replace("{n}", String(foundCount))
      : "";

    const waitingCount = rows.filter((r) => r.status === "waiting").length;
    const chatKey = displayCombo("chat", this.props.keys);
    const sideListKey = displayCombo("sidebar", this.props.keys);

    const showTabTip = (id: string, title: string) => (e: MouseEvent | FocusEvent) => {
      const btn = e.currentTarget as HTMLElement | null;
      const clip = btn?.querySelector<HTMLElement>(".clip");
      if (!clip || clip.scrollWidth <= clip.clientWidth) {
        if (this.state.tabTip?.id === id) this.setState({ tabTip: null });
        return;
      }
      const tab = btn?.closest<HTMLElement>(".ptab") ?? btn;
      const rect = tab!.getBoundingClientRect();
      const sheet = btn?.closest<HTMLElement>(".sheet");
      const minLeft = Math.round(sheet ? sheet.getBoundingClientRect().left + 8 : 8);
      this.setState({
        tabTip: {
          id,
          text: title,
          left: Math.round(Math.max(minLeft, rect.left)),
          top: Math.round(rect.top + 38),
          minLeft,
        },
      });
    };
    const hideTabTip = () => {
      if (this.state.tabTip) this.setState({ tabTip: null });
    };

    const tabs = threads.map((t) => {
      const av = t.agent ?? threadBrand(t.meta, threadModel(t.meta).agent, !!this.props.agyInstalled);
      const status = t.chat.pending ? "waiting" : t.chat.error ? "error" : t.chat.busy ? "working" : "";
      const baseTitle = t.liveCommand
        ? `${this.tr("Na żywo")}: ${t.liveCommand}`
        : (t.meta.title || this.tr("Nowa rozmowa"));
      const title = baseTitle + (t.meta.temporary ? " · " + this.tr("tymczasowa") : "");
      return {
        id: t.meta.id,
        title,
        av,
        tone: avatarToneStyle(av),
        status,
        state: mapAvatarState({ error: t.chat.error, waitingForApproval: t.chat.pending, busy: t.chat.busy }),
        // The face alone shows it on the card, so it is also said in words.
        says: t.chat.pending ? this.tr("czeka na Ciebie") : t.chat.error ? this.tr("błąd") : t.chat.busy ? this.tr("pracuje") : "",
        on: t.meta.id === activeId,
        canClose: true,
        pick: () => { hideTabTip(); actions.pick(t.meta.id); },
        close: () => { hideTabTip(); actions.closeTab(t.meta.id); },
        enter: showTabTip(t.meta.id, title),
        leave: hideTabTip,
      };
    });

    const newChat = () => { this.setState({ menu: "" }); actions.newChat(); };
    const newTempChat = () => { this.setState({ menu: "" }); actions.newTempChat(); };
    const menu = (name: string) => () => this.setState({ menu: s.menu === name ? "" : name });
    const setFs = (n: number) => this.setState({ fs: Math.max(12, Math.min(20, n)) });

    return {
      keys: (e: KeyboardEvent) => {
        if (e.defaultPrevented || e.isComposing) return;
        const key = e.key.toLowerCase();
        const mod = hasDeskModifier(e);
        if (key === "escape") {
          this.setState({ menu: "", editing: "", tabTip: null });
        }
        else if (mod && key === "=") { e.preventDefault(); setFs(s.fs + 1); }
        else if (mod && key === "-") { e.preventDefault(); setFs(s.fs - 1); }
        else if (mod && key === "0") { e.preventDefault(); setFs(15); }
        else if (matchesKeyEvent(e, "chat", this.props.keys)) { e.preventDefault(); actions.newChat(); }
      },
      listRef: this.listRef,
      restOutOfView,
      listShow: this.props.list?.show ?? true,
      listHidden: !(this.props.list?.show ?? true),
      listDrawer: !!this.props.list?.drawer,
      hideList: this.props.list?.hide,
      openList: this.props.list?.open,
      hideListTip: sideListKey ? `${this.tr("Ukryj listę")} (${sideListKey})` : this.tr("Ukryj listę"),
      openListTip: sideListKey ? `${this.tr("Pokaż listę")} (${sideListKey})` : this.tr("Pokaż listę"),
      openListLabel: waitingCount > 0 ? `${this.tr("Pokaż listę")} (${waitingCount})` : this.tr("Pokaż listę"),
      waitingCount,
      hasWaitingCount: waitingCount > 0,
      chatKey,
      outside: (e: MouseEvent) => { if (s.menu && !(e.target as HTMLElement).closest("[data-popup]")) this.setState({ menu: "" }); },
      newChat,
      newTempChat,
      split: createElement(NewConversation, {
        tr: (text) => this.tr(text), shortcut: chatKey, open: s.menu === "new",
        onOpenChange: (open) => this.setState({ menu: open ? "new" : "" }),
        newChat,
        newTempChat,
        noTemp: this.props.peer?.only,
      }),
      host: this.props.hostHead ?? null,
      hasHost: !!this.props.hostHead,
      onlyThere: !!this.props.peer,
      onlyThereTip: this.props.peer?.only,
      cutText: this.props.peer?.cut ?? "",
      hasCut: !!this.props.peer?.cut && !hasQuery,
      keepTemp: () => actions.keepTemp(),
      openHandoff: () => actions.openHandoff(),
      isTemp: !!active?.meta.temporary,
      handoff: this.props.handoff ?? null,
      hasHandoff: !!this.props.handoff,
      query: s.query,
      hasQuery,
      search: (e: { target: { value: string } }) => this.setState({ query: e.target.value }),
      searchKey: (e: KeyboardEvent) => {
        if (e.key === "Escape" && s.query) {
          e.preventDefault();
          e.stopPropagation();
          this.setState({ query: "" });
        }
      },
      clearSearch: () => this.setState({ query: "" }),
      hasFound: hasQuery && foundCount > 0,
      foundText,
      waiting,
      hasWaiting: waiting.length > 0,
      savedCount: pins.length,
      saved: pins,
      hasSaved: pins.length > 0,
      newName: s.newName,
      typeName: (e: { target: { value: string } }) => this.setState({ newName: e.target.value }),
      cancelRename: () => this.setState({ editing: "", newName: "" }),
      groups,
      noConversations: !hasAnyRows,
      noResults: hasAnyRows && hasQuery && foundCount === 0,
      // Kept for unit tests expecting `noList`.
      noList: !hasAnyRows || (hasQuery && foundCount === 0),
      tabs,
      tabTipText: s.tabTip?.text ?? "",
      hasTabTip: !!s.tabTip,
      tabTipRef: this.clampTabTip,
      onTabsScroll: hideTabTip,
      hasActive: !!active,
      noActive: !active,
      withoutProject: !!active && !active.meta.projectPath,
      changesOpen: !!this.props.changesOpen,
      toggleChanges: this.props.toggleChanges,
      showGear: s.menu === "gear",
      gearMenu: menu("gear"),
      fsLabel: s.fs + " px",
      fsDefault: s.fs === 15,
      fsUp: () => setFs(s.fs + 1),
      fsDown: () => setFs(s.fs - 1),
      fsReset: () => setFs(15),
      chatZoom: (s.fs / 15).toFixed(3),
      chatW: widthsPx[s.width],
      widths: [this.tr("Wygodna"), this.tr("Szeroka"), this.tr("Pełna")].map((label, i) => ({ label, on: s.width === i, pick: () => this.setState({ width: i }) })),
      canResume: actions.canResume,
      tileText: this.tr("Wznów w nowym kafelku"),
      resume: () => { this.setState({ menu: "" }); actions.resumeInTile(); },
      pinLabel: actions.isPinned ? this.tr("Usuń z zapisanych") : this.tr("Zapisz rozmowę"),
      pinChat: () => { this.setState({ menu: "" }); actions.pinActive(); },
      hhmm: active ? hhmm(active.meta.createdAt) : "",
    };
  }
}
