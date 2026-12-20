import { DCLogic } from "@/dc/logic";
import type { Vals } from "@/dc/render";
import { CHAT_MODELS } from "@/lib/chatCatalog";
import { displayCombo, matchesKeyEvent, type KeyMap } from "@/lib/keys";
import { hasDeskModifier } from "@/lib/platform";
import type { Thread } from "@/lib/chatStore";

export interface RzConversation { id: string; title: string; branch: string | null; time: string; open: boolean }
export interface RzSaved { id: string; name: string; description: string }
export interface RzBot { id: string; name: string; av: string; time: string; last: string; live: boolean }

export interface RozmowaProps {
  /** Open chat threads (tabs), newest first; tile chats are not listed. */
  threads: Thread[];
  activeId: string;
  projects: { path: string; name: string }[];
  project: string;
  recent: RzConversation[];
  saved: RzSaved[];
  bots: RzBot[];
  keys?: KeyMap;
  actions: {
    newChat: () => void;
    pick: (id: string) => void;
    closeTab: (id: string) => void;
    chooseProject: (path: string) => void;
    resumeRecent: (id: string) => void;
    openSaved: (id: string) => void;
    renameSaved: (id: string, name: string) => void;
    removeSaved: (id: string) => void;
    pinActive: () => void;
    isPinned: boolean;
    resumeInTile: () => void;
    canResume: boolean;
    openBot: (id: string) => void;
    newBot: () => void;
  };
  tr: (text: string) => string;
  toast: (text: string) => void;
}

interface RzState { query: string; menu: string; editing: string; newName: string; fs: number; width: number }

const widthsPx = ["780px", "1040px", "100%"];

/** Rozmowy sidebar and header (Rozmowa.dc.html); the conversation itself is the shared ChatPane portalled into `.chat-host`. */
export class Component extends DCLogic<RozmowaProps, RzState> {
  constructor(props: RozmowaProps) {
    super(props);
    this.state = { query: "", menu: "", editing: "", newName: "", fs: 15, width: 0 };
  }

  renderVals(): Vals {
    const { threads, activeId, projects, project, recent, saved, bots, actions } = this.props;
    const s = this.state;
    const q = s.query.trim().toLowerCase();
    const match = (...xs: (string | null | undefined)[]) => !q || xs.some((x) => (x ?? "").toLowerCase().includes(q));
    const active = threads.find((t) => t.meta.id === activeId);
    const model = (t: Thread) => CHAT_MODELS[t.meta.modelIdx] ?? CHAT_MODELS[0];
    const hhmm = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
    const loose = threads.filter((t) => !t.meta.projectPath && match(t.meta.title)).map((t) => ({ title: t.meta.title || this.tr("Nowa rozmowa"), active: t.meta.id === activeId, pick: () => actions.pick(t.meta.id) }));
    const rows = recent.filter((r) => match(r.title, r.branch)).map((r) => ({ ...r, active: threads.some((t) => t.meta.id === activeId && t.chat.sessionId === r.id), branch: r.branch ?? "", pick: () => actions.resumeRecent(r.id) }));
    const pins = saved.filter((p) => match(p.name, p.description)).map((p) => {
      const commit = () => {
        if (!s.newName.trim()) { this.props.toast(this.tr("Wpisz nazwę rozmowy")); return; }
        actions.renameSaved(p.id, s.newName.trim());
        this.setState({ editing: "", newName: "" });
      };
      return {
        name: p.name, description: p.description, editing: s.editing === p.id, named: s.editing !== p.id, active: !!active && active.chat.sessionId === p.id,
        pick: () => actions.openSaved(p.id), rename: () => this.setState({ editing: p.id, newName: p.name }), remove: () => actions.removeSaved(p.id), save: commit,
        key: (e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); commit(); } else if (e.key === "Escape") this.setState({ editing: "", newName: "" }); },
      };
    });
    const tabs = threads.map((t) => ({
      title: t.meta.title || this.tr("Nowa rozmowa"), av: model(t).agent, on: t.meta.id === activeId, canClose: true,
      pick: () => actions.pick(t.meta.id), close: () => actions.closeTab(t.meta.id),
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
      chatKey: displayCombo("chat", this.props.keys),
      outside: (e: MouseEvent) => { if (s.menu && !(e.target as HTMLElement).closest("[data-popup]")) this.setState({ menu: "" }); },
      newChat: () => actions.newChat(),
      query: s.query, search: (e: { target: { value: string } }) => this.setState({ query: e.target.value }),
      newBot: () => actions.newBot(),
      bots: bots.map((b) => ({ name: b.name, av: b.av, live: b.live, time: b.time, last: b.last, active: false, pick: () => actions.openBot(b.id) })),
      savedCount: pins.length, saved: pins, noSaved: !pins.length, savedHint: q ? this.tr("Brak pasujących nazw.") : this.tr("Użyj zakładki przy tytule rozmowy."),
      newName: s.newName, typeName: (e: { target: { value: string } }) => this.setState({ newName: e.target.value }), cancelRename: () => this.setState({ editing: "", newName: "" }),
      hasLoose: !!loose.length, loose,
      project, projectOptions: projects, chooseProject: (e: { target: { value: string } }) => actions.chooseProject(e.target.value),
      recent: rows, noRecent: !rows.length,
      tabs, hasActive: !!active, noActive: !active,
      withoutProject: !!active && !active.meta.projectPath,
      showGear: s.menu === "gear", gearMenu: menu("gear"),
      fsLabel: s.fs + " px", fsDefault: s.fs === 15, fsUp: () => setFs(s.fs + 1), fsDown: () => setFs(s.fs - 1), fsReset: () => setFs(15),
      chatZoom: (s.fs / 15).toFixed(3), chatW: widthsPx[s.width],
      widths: [this.tr("Wygodna"), this.tr("Szeroka"), this.tr("Pełna")].map((label, i) => ({ label, on: s.width === i, pick: () => this.setState({ width: i }) })),
      tileText: this.tr("Wznów w nowym kafelku"), resume: () => { this.setState({ menu: "" }); actions.resumeInTile(); },
      pinLabel: actions.isPinned ? this.tr("Usuń z zapisanych") : this.tr("Zapisz rozmowę"), pinChat: () => { this.setState({ menu: "" }); actions.pinActive(); },
      hhmm: active ? hhmm(active.meta.createdAt) : "",
    };
  }
}
