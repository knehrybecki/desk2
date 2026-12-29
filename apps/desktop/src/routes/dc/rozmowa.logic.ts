import { mapAvatarState } from "@desk2/protocol";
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
import { wakesText } from "@/lib/background";
import { treeStatusMeta } from "./sessions.logic";

export type RzConversation = LooseRow & ConversationState & { time: string; group: DayGroup };
export interface RzSaved { id: string; name: string; description: string }

/** What a card shows. Not the whole thread: that one changes with every word of an answer. */
export interface RzCard {
  meta: Pick<Thread["meta"], "id" | "title" | "temporary" | "modelIdx" | "tileAgent" | "acpModel" | "selectedModel" | "projectPath" | "createdAt">;
  chat: Pick<Thread["chat"], "sessionId" | "busy"> & { error: boolean; pending: boolean };
}
export const cardOf = ({ meta, chat }: Thread): RzCard => ({
  meta: { id: meta.id, title: meta.title, temporary: meta.temporary, modelIdx: meta.modelIdx, tileAgent: meta.tileAgent, acpModel: meta.acpModel, selectedModel: meta.selectedModel, projectPath: meta.projectPath, createdAt: meta.createdAt },
  chat: { sessionId: chat.sessionId, busy: chat.busy, error: !!chat.error, pending: !!chat.pending },
});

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
  tr: (text: string) => string;
  toast: (text: string) => void;
  handoff?: { projectName: string; slug: string } | null;
}

interface RzState { query: string; menu: string; editing: string; newName: string; fs: number; width: number }

const widthsPx = ["780px", "1040px", "100%"];
const DAYS: [DayGroup, string][] = [["today", "Dzisiaj"], ["yesterday", "Wczoraj"], ["week", "Ostatnie 7 dni"], ["older", "Starsze"]];

/** Rozmowy sidebar and header (Rozmowa.dc.html); the conversation itself is the shared ChatPane portalled into `.chat-host`. */
export class Component extends DCLogic<RozmowaProps, RzState> {
  private listRef = listMotion(".saved, .conv");

  constructor(props: RozmowaProps) {
    super(props);
    this.state = { query: "", menu: "", editing: "", newName: "", fs: 15, width: 0 };
  }

  renderVals(): Vals {
    const { threads, activeId, rows, saved, actions } = this.props;
    const s = this.state;
    const q = s.query.trim().toLowerCase();
    const match = (...xs: (string | null | undefined)[]) => !q || xs.some((x) => (x ?? "").toLowerCase().includes(q));
    const active = threads.find((t) => t.meta.id === activeId);
    const hhmm = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
    const savedIds = new Set(saved.map((p) => p.id));
    const state = (r?: ConversationState) => {
      const meta = r?.status ? treeStatusMeta(r.status) : null;
      return { status: r?.status ?? "", stateText: r?.wakesAt ? wakesText(r.wakesAt, (t) => this.tr(t)) : meta ? this.tr(meta.stateText) : "", icon: meta?.icon ?? "", unread: !!r?.unread };
    };
    // Saved conversations have their own place above. Temporary ones stay out of the search.
    const shown = rows.filter((r) => !(r.sessionId && savedIds.has(r.sessionId)) && (!r.temporary || !q) && match(r.title, r.projectName));
    const list = shown
      .map((r) => ({
        ...state(r),
        id: r.id,
        group: r.group,
        title: r.title || this.tr("Nowa rozmowa"),
        time: r.time,
        project: r.projectName,
        temporary: r.temporary,
        active: r.id === activeId,
        canSave: !!r.sessionId && !r.temporary,
        // A conversation from the terminal belongs to Claude Code: Desk does not delete its file.
        canRemove: !r.id.startsWith(TRANSCRIPT_ROW) && !r.temporary,
        pick: () => actions.open(r.id),
        save: () => actions.save(r.id),
        remove: () => actions.remove(r.id),
      }));
    const pins = saved.filter((p) => match(p.name, p.description)).map((p) => {
      const commit = () => {
        if (!s.newName.trim()) { this.props.toast(this.tr("Wpisz nazwę rozmowy")); return; }
        actions.renameSaved(p.id, s.newName.trim());
        this.setState({ editing: "", newName: "" });
      };
      return {
        ...state(rows.find((r) => r.sessionId === p.id)),
        id: `saved:${p.id}`, name: p.name, description: p.description, editing: s.editing === p.id, named: s.editing !== p.id, active: !!active && active.chat.sessionId === p.id,
        pick: () => actions.openSaved(p.id), rename: () => this.setState({ editing: p.id, newName: p.name }), remove: () => actions.removeSaved(p.id), save: commit,
        key: (e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); commit(); } else if (e.key === "Escape") this.setState({ editing: "", newName: "" }); },
      };
    });
    const tabs = threads.map((t) => ({
      title: (t.meta.title || this.tr("Nowa rozmowa")) + (t.meta.temporary ? " · " + this.tr("tymczasowa") : ""),
      av: threadBrand(t.meta, threadModel(t.meta).agent, !!this.props.agyInstalled),
      state: mapAvatarState({ error: t.chat.error, waitingForApproval: t.chat.pending, busy: t.chat.busy }),
      on: t.meta.id === activeId,
      canClose: true,
      pick: () => actions.pick(t.meta.id),
      close: () => actions.closeTab(t.meta.id),
    }));
    const menu = (name: string) => () => this.setState({ menu: s.menu === name ? "" : name });
    const setFs = (n: number) => this.setState({ fs: Math.max(12, Math.min(20, n)) });
    return {
      keys: (e: KeyboardEvent) => {
        if (e.defaultPrevented || e.isComposing) return;
        const key = e.key.toLowerCase();
        const mod = hasDeskModifier(e);
        if (key === "escape") this.setState({ menu: "", editing: "" });
        else if (mod && key === "=") { e.preventDefault(); setFs(s.fs + 1); }
        else if (mod && key === "-") { e.preventDefault(); setFs(s.fs - 1); }
        else if (mod && key === "0") { e.preventDefault(); setFs(15); }
        else if (matchesKeyEvent(e, "chat", this.props.keys)) { e.preventDefault(); actions.newChat(); }
      },
      listRef: this.listRef,
      restOutOfView,
      listShow: this.props.list?.show ?? true, listHidden: !(this.props.list?.show ?? true), listDrawer: !!this.props.list?.drawer,
      hideList: this.props.list?.hide, openList: this.props.list?.open,
      chatKey: displayCombo("chat", this.props.keys),
      outside: (e: MouseEvent) => { if (s.menu && !(e.target as HTMLElement).closest("[data-popup]")) this.setState({ menu: "" }); },
      newChat: () => actions.newChat(),
      newTempChat: () => actions.newTempChat(),
      keepTemp: () => actions.keepTemp(),
      openHandoff: () => actions.openHandoff(),
      isTemp: !!active?.meta.temporary,
      handoff: this.props.handoff ?? null,
      hasHandoff: !!this.props.handoff,
      query: s.query, search: (e: { target: { value: string } }) => this.setState({ query: e.target.value }),
      savedCount: pins.length, saved: pins, noSaved: !pins.length, savedHint: q ? this.tr("Brak pasujących nazw.") : this.tr("Użyj zakładki przy tytule rozmowy."),
      newName: s.newName, typeName: (e: { target: { value: string } }) => this.setState({ newName: e.target.value }), cancelRename: () => this.setState({ editing: "", newName: "" }),
      groups: DAYS.map(([day, label]) => ({ label: this.tr(label), rows: list.filter((r) => r.group === day) })).filter((g) => g.rows.length),
      noList: !list.length, listHint: q ? this.tr("Brak pasujących rozmów.") : this.tr("Tu pojawią się Twoje rozmowy."),
      tabs, hasActive: !!active, noActive: !active,
      withoutProject: !!active && !active.meta.projectPath,
      changesOpen: !!this.props.changesOpen, toggleChanges: this.props.toggleChanges,
      showGear: s.menu === "gear", gearMenu: menu("gear"),
      fsLabel: s.fs + " px", fsDefault: s.fs === 15, fsUp: () => setFs(s.fs + 1), fsDown: () => setFs(s.fs - 1), fsReset: () => setFs(15),
      chatZoom: (s.fs / 15).toFixed(3), chatW: widthsPx[s.width],
      widths: [this.tr("Wygodna"), this.tr("Szeroka"), this.tr("Pełna")].map((label, i) => ({ label, on: s.width === i, pick: () => this.setState({ width: i }) })),
      canResume: actions.canResume, tileText: this.tr("Wznów w nowym kafelku"), resume: () => { this.setState({ menu: "" }); actions.resumeInTile(); },
      pinLabel: actions.isPinned ? this.tr("Usuń z zapisanych") : this.tr("Zapisz rozmowę"), pinChat: () => { this.setState({ menu: "" }); actions.pinActive(); },
      hhmm: active ? hhmm(active.meta.createdAt) : "",
    };
  }
}
