import { createElement, type ReactNode } from "react";
import { CommandMenu, commandId } from "./CommandMenu";
import { ContextPanel } from "./ContextPanel";
import { ModelPicker } from "./ModelPicker";
import { RichMarkdown } from "./RichMarkdown";
import { DictationWaveform } from "./DictationWaveform";
import { ChatDictation, rewriteDraft } from "@/lib/chatComposer";
import { api } from "@/lib/api";
import { micLease } from "@/lib/micLease";
import { getDictationProvider } from "@/lib/voiceDefaults";
import { mapAvatarState, type Account, type ChatAgent, type ChatPermission, type ClaudeQuotaStatus, type ContextReport, type PersistentState, type SlashCommand } from "@desk2/protocol";
import { DCLogic } from "@/dc/logic";
import type { Vals } from "@/dc/render";
import type { Lang } from "@/i18n";
import { isAcp, threadModel } from "@/lib/tileChat";
import { CHAT_EFFORTS, CHAT_MODELS, CHAT_PERMS, effortArg } from "@/lib/chatCatalog";
import { brandAvatarId, effortTier, type DiscoveredModel, type SelectedModel } from "@/lib/chatChoices";
import { BROWSER_TOOL } from "@/lib/browserSteps";
import {
  alwaysText,
  approvalText,
  contextPercent,
  describeTool,
  subagentCards,
  summarizeTools,
  turnDiffs,
  workedLabel,
  type AgentTurn,
  type Block,
  type CompactionBlock,
  type ToolKind,
} from "@/lib/chatModel";
import { tokenCount } from "@/lib/contextReport";
import { commandRows, deskCommands, findCommand, matching, parseCommand, typedCommand, type CommandRow } from "@/lib/slashCommands";
import type { PickedAttachment, Thread, ThreadMeta } from "@/lib/chatStore";
import { insertMark, isImage, pastedFiles, previewOf, renumberMarks } from "@/lib/attachments";
import { keepDraft, readDraft } from "@/lib/composerDrafts";
import { hasFileDrag } from "@/lib/dropPath";
import type { MessageQueue } from "@/lib/messageQueue";
import { draftsIn, type FlowDraft } from "@/routes/flow/drafts";
import { flowKey } from "@/routes/flow/flowModel";
import { QueueBar } from "./QueueBar";

export interface ChatPaneProps {
  thread: Thread;
  ownerFirstName?: string;
  /** Project files for the @ menu and installed skills for the / menu. */
  files: string[];
  skills: string[];
  mcp: { id: string; name: string }[];
  projects: { path: string; name: string }[];
  /** Folder of clean conversations (shown as a choice in the folder menu). */
  cleanDir: string;
  branch: string | null;
  dirtyCount?: number | null;
  agyInstalled?: boolean;
  availableAgents?: string[];
  claudeAccounts?: Account[];
  persistentOpen?: boolean;
  persistentStatus?: PersistentState;
  persistentBar?: ReactNode;
  /** The card of a workflow put together in this conversation. */
  flowCard?: (draft: FlowDraft) => ReactNode;
  /** In a Sesje tile the approval bar is the frame's, not the turn's. */
  tile: boolean;
  /** Optional custom bot avatar/name override (used in Boty workspace). */
  botAvatar?: string;
  botName?: string;
  actions: {
    send: (text: string, attachments: PickedAttachment[]) => void;
    /** Messages written while the agent works; without a queue the composer waits for the end of the turn. */
    queue?: MessageQueue;
    enqueue?: (text: string, attachments: PickedAttachment[]) => void;
    interrupt: () => void;
    answer: (id: string, allow: boolean, always: boolean) => void;
    configure: (patch: Partial<Pick<ThreadMeta, "modelIdx" | "acpModel" | "effort" | "perm" | "selectedModel" | "autoModel" | "managerMode" | "availableAgents" | "account" | "fastMode" | "ultracode" | "disabledMcp">>) => boolean | Promise<boolean>;
    setMcp?: (name: string, enabled: boolean) => Promise<void>;
    setFolder: (path: string | null) => void;
    pickFiles: () => Promise<PickedAttachment[]>;
    /** Pasted or dropped files, ready to send. */
    attachFiles?: (files: File[], from: "paste" | "drop") => Promise<PickedAttachment[]>;
    openFolder: () => void;
    /** `/resume [search]`: the conversations to go back to. */
    openHistory?: (search: string) => void;
    /** Claude's own commands for the "/" list. */
    loadCommands?: () => Promise<SlashCommand[]>;
    /** What fills the context of this conversation; only Claude can tell. */
    loadContext?: () => Promise<ContextReport>;
    /** `/clear`: an empty conversation from here on. False while the agent works. */
    clear?: () => boolean;
    /** `/rename`: left out where the conversation has no name of its own. */
    rename?: (name: string) => void;
    workflow: () => void;
    openAccounts?: () => void;
    togglePersistent?: () => void;
    loadBranches?: () => Promise<string[]>;
    switchBranch?: (branch: string) => Promise<void>;
    startLiveCall?: () => void;
    liveActive?: boolean;
    liveState?: "listening" | "thinking" | "speaking" | "muted" | null;
    liveText?: string | null;
    liveError?: string | null;
    toggleLiveMute?: () => void;
    expandLiveCall?: () => void;
    stopLiveCall?: () => void;
    fork?: (turnId: string) => void;
    copy?: (text: string) => Promise<void>;
    improve?: (text: string) => Promise<string>;
  };
  tr: (text: string, vars?: Record<string, string | number>) => string;
  lang: Lang;
  toast: (text: string) => void;
}

const D = {
  chevUp: "m18 15-6-6-6 6",
  chevDown: "m6 9 6 6 6-6",
  chevRight: "m9 6 6 6-6 6",
  read: "M12 6C8 3 5 4 2 4v14c3 0 6-1 10 2 4-3 7-2 10-2V4c-3 0-6-1-10 2v14",
  edit: "m15 5 4 4M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z",
  skill: "M10 3c0 6 3 9 8 9-5 0-8 3-8 9 0-6-3-9-8-9 5 0 8-3 8-9zM19 2v6M16 5h6",
  mcp: "m12 6 6 6M15 9l4-4M9 10l5 5-4 4a3.54 3.54 0 0 1-5-5zM5 19l-3 3M7 12l-2-2M12 17l2 2M11 5l1-1a5.66 5.66 0 0 1 8 8l-1 1",
  web: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M3 12h18M12 3c2.500 2.700 3.800 5.700 3.800 9s-1.300 6.300-3.800 9c-2.500-2.700-3.800-5.700-3.800-9S9.500 5.700 12 3",
  shell: "m4 5 7 7-7 7M12 19h8",
  task: "M12 5v14M5 12h14",
  shield: "M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6z",
  other: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6",
};

const ICON: Record<ToolKind, string> = { read: D.read, edit: D.edit, skill: D.skill, mcp: D.mcp, web: D.web, shell: D.shell, task: D.task, other: D.other };

const hhmm = (ms: number) => {
  const d = new Date(ms);
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
};
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const plural = (n: number, one: string, few: string, many: string) => (n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many);
/** `@file` or `/skill` being typed at the end of the message; a path is neither. */
const MENTION = /(^|\s)(@\S*|\/[\w:.-]*)$/;
/** What Claude says when there is nothing to condense yet. */
const TOO_SHORT = "Not enough messages to compact.";

/** Free height over an element, up to the top of the conversation: a tile cuts off what does not fit. */
function roomOver(el: Element | null | undefined): number {
  const pane = el?.closest(".chat-appearance");
  return pane ? Math.max(140, el!.getBoundingClientRect().top - pane.getBoundingClientRect().top - 18) : 480;
}

const QUOTA_COPY: Record<ClaudeQuotaStatus, string> = {
  credits_required: "Limit subskrypcji został wykorzystany. Zmień profil Claude lub model w selektorze albo spróbuj ponownie po odnowieniu.",
  cli_resumed: "Claude wznowił pracę po odnowieniu limitu subskrypcji.",
  reset_awaiting_user: "Limit subskrypcji został odnowiony — możesz kontynuować rozmowę.",
  wait_ended: "Zakończono oczekiwanie po limicie subskrypcji.",
};

const hasWorkBlock = (blocks: Block[]): boolean => blocks.some((b) => b.kind === "tool" || b.kind === "subagent" || b.kind === "permission");
const textOf = (blocks: Block[]) => blocks.filter((b) => b.kind === "text").map((b) => (b as { text: string }).text).join("\n\n");
const subText = (b: Extract<Block, { kind: "subagent" }>): string => textOf(b.children);

interface PaneState {
  drafts: Record<string, string>;
  attachments: Record<string, PickedAttachment[]>;
  menu: string;
  branches: string[];
  branchesLoading: boolean;
  work: Record<string, boolean>;
  sub: Record<string, boolean>;
  toolOpen: Record<string, boolean>;
  askOpen: Record<string, boolean>;
  listening: boolean;
  partialDraft: string;
  /** Files are held over the conversation. */
  dropping: boolean;
  /** Files being read; each has an empty tile. */
  loading: number;
  /** Claude's commands; null until it has told them. */
  commands: SlashCommand[] | null;
  /** Name of the chosen line of the "/" list; the first one when it is not there. */
  chosen: string;
  /** Free height for the "/" list or the context panel. */
  room: number;
  tick: number;
}

/** Rozmowa.dc.html conversation (history + composer) on a real chat thread. */
export class Component extends DCLogic<ChatPaneProps, PaneState> {
  private timer: number | undefined;
  private dictation: ChatDictation | undefined;
  private rewriting = false;
  private disposed = false;
  private field: HTMLTextAreaElement | null = null;
  private setField = (el: HTMLTextAreaElement | null) => { this.field = el; };
  /** Files still being read: a message sent now waits for them. */
  private reading: Promise<void> | null = null;
  /** Claude is telling its commands. */
  private listing: Promise<void> | null = null;
  private dropTimer: number | undefined;
  private async rewrite() {
    if (this.rewriting || !this.props.actions.improve) return;
    this.rewriting = true;
    try { await rewriteDraft(() => this.disposed ? "" : this.draft, (text) => this.setDraft(text, { menu: "" }), this.props.actions.improve); }
    catch (e) { this.props.toast(String(e)); }
    finally { this.rewriting = false; }
  }

  constructor(props: ChatPaneProps) {
    super(props);
    const id = props.thread.meta.id;
    const draft = readDraft(id);
    this.state = {
      drafts: { [id]: draft.text },
      attachments: { [id]: draft.attachments },
      menu: "",
      branches: [],
      branchesLoading: false,
      work: {},
      sub: {},
      toolOpen: {},
      askOpen: {},
      listening: false,
      partialDraft: "",
      dropping: false,
      loading: 0,
      commands: null,
      chosen: "",
      room: 0,
      tick: 0,
    };
  }

  /** What is written survives a switch to another conversation, which builds the composer anew. */
  setState(u: Parameters<DCLogic<ChatPaneProps, PaneState>["setState"]>[0]) {
    const { drafts, attachments } = this.state;
    super.setState(u);
    if (this.state.drafts !== drafts || this.state.attachments !== attachments) keepDraft(this.id, { text: this.draft, attachments: this.atts() });
  }

  private outside = (e: MouseEvent) => {
    if (this.state.menu && !(e.target as HTMLElement).closest?.("[data-popup]")) this.setState({ menu: "" });
  };
  /** Escape closes the open list and nothing else: the persistent mode and a mirrored terminal listen for it too. */
  private escape = (e: KeyboardEvent) => {
    const at = document.activeElement;
    const mine = !at || at === document.body || !!this.field?.closest(".chat-appearance")?.contains(at);
    if (e.key !== "Escape" || !this.state.menu || !mine || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    this.setState({ menu: "" });
  };

  componentDidMount() {
    this.disposed = false; // React mounts twice in development
    document.addEventListener("mousedown", this.outside);
    document.addEventListener("keydown", this.escape, true);
    this.timer = window.setInterval(() => {
      if (this.props.thread.chat.busy) this.setState({ tick: Date.now() });
    }, 1000);
  }
  componentWillUnmount() {
    document.removeEventListener("mousedown", this.outside);
    document.removeEventListener("keydown", this.escape, true);
    window.clearInterval(this.timer);
    window.clearTimeout(this.dropTimer);
    this.disposed = true;
    void this.dictation?.dispose();
  }
  componentDidUpdate(prev: ChatPaneProps) {
    if (prev.thread.meta.id !== this.props.thread.meta.id && (this.state.listening || this.state.partialDraft)) {
      void this.dictation?.dispose();
      this.setState({ listening: false, partialDraft: "" });
    }
  }

  private get id() {
    return this.props.thread.meta.id;
  }
  private get draft() {
    return this.state.drafts[this.id] ?? "";
  }
  private setDraft(v: string, extra: Partial<PaneState> = {}) {
    this.setState((s) => ({ drafts: { ...s.drafts, [this.id]: v }, ...extra }));
  }
  private atts() {
    return this.state.attachments[this.id] ?? [];
  }

  /** Reads pasted or dropped files and attaches them. */
  private read(files: File[], from: "paste" | "drop") {
    const { attachFiles } = this.props.actions;
    if (!files.length || !attachFiles) return;
    const now: Promise<void> = (this.reading ?? Promise.resolve())
      .then(() => attachFiles(files, from))
      .then((picked) => this.add(picked))
      .catch((e) => this.props.toast(String(e)))
      .finally(() => {
        if (this.reading === now) this.reading = null;
        this.setState((s) => ({ loading: s.loading - files.length }));
      });
    this.reading = now;
    this.setState((s) => ({ loading: s.loading + files.length }));
  }

  /** Attaches files; an image leaves its number at the cursor, so the text can point at it. */
  private add(picked: PickedAttachment[]) {
    if (!picked.length) return;
    const el = this.field;
    let text = this.draft;
    let from = text.length;
    let to = from;
    // During dictation the field shows more than the draft: the cursor would point at the wrong place.
    if (el && el.value === text) [from, to] = [el.selectionStart, el.selectionEnd];
    let n = this.atts().filter(isImage).length;
    for (const a of picked) {
      if (!isImage(a)) continue;
      const next = insertMark(text, from, to, this.tr("[Obraz #{n}]", { n: ++n }));
      text = next.text;
      from = to = next.caret;
    }
    this.setState((s) => ({ drafts: { ...s.drafts, [this.id]: text }, attachments: { ...s.attachments, [this.id]: [...this.atts(), ...picked] } }));
    el?.focus();
    requestAnimationFrame(() => el?.setSelectionRange(from, from));
  }

  private removeAttachment(index: number) {
    const atts = this.atts();
    const n = isImage(atts[index]) ? atts.slice(0, index + 1).filter(isImage).length : 0;
    this.setState((s) => ({
      attachments: { ...s.attachments, [this.id]: atts.filter((_, i) => i !== index) },
      drafts: n ? { ...s.drafts, [this.id]: renumberMarks(this.draft, (k) => (k === n ? null : k > n ? k - 1 : k)) } : s.drafts,
    }));
  }

  /** The agent that answers here; null until "Auto" has chosen one. */
  private get agent(): ChatAgent | null {
    const { meta } = this.props.thread;
    if (meta.mirror) return meta.tileAgent ?? threadModel(meta).agent;
    return meta.autoModel && !meta.autoDecision ? null : threadModel(meta).agent;
  }
  /** Claude has its commands everywhere but in "Tylko odczyt", where it runs without them. */
  private get hasCommands() {
    const { meta } = this.props.thread;
    return this.agent === "claude" && (meta.mirror || meta.perm !== "read");
  }

  /** What Desk does here for "/", or the terminal that this chat mirrors. */
  private ownCommands(): CommandRow[] {
    const { thread: { meta }, actions } = this.props;
    const terminal = meta.mirror && this.agent === "claude";
    return deskCommands({
      history: !!actions.openHistory,
      clear: !!actions.clear || terminal,
      compact: this.hasCommands ? "hint" : this.agent === "codex" && "plain",
      rename: !!actions.rename || terminal,
      model: !meta.mirror || terminal,
    }, (text) => this.tr(text));
  }
  private allCommands(): CommandRow[] {
    return commandRows(this.ownCommands(), this.hasCommands ? this.state.commands : [], this.props.skills, this.props.lang);
  }
  /** The lines of the open "/" list and the chosen one. */
  private shownCommands(): { rows: CommandRow[]; at: number; typed: string } {
    const typed = this.state.menu === "cmds" ? typedCommand(this.draft) : null;
    const rows = typed === null ? [] : matching(this.allCommands(), typed);
    return { rows, at: Math.max(0, rows.findIndex((c) => c.name === this.state.chosen)), typed: typed ?? "" };
  }

  /** Claude tells its commands in about a second; the ones it told before stay on the list meanwhile. */
  private listCommands(): Promise<void> {
    const { loadCommands } = this.props.actions;
    if (!this.hasCommands || !loadCommands) return Promise.resolve();
    this.listing ??= loadCommands()
      .then((commands) => this.setState({ commands }), () => {})
      .finally(() => {
        this.listing = null;
        this.setState({});
      });
    return this.listing;
  }

  /** Takes a line of the "/" list. */
  private pickCommand({ name, from }: CommandRow) {
    this.setDraft(`/${name}${from === "desk" ? "" : " "}`, { menu: "" });
    this.field?.focus();
    // These only open a window of Desk. The rest waits for Enter: something can follow, and "/c" must not clear.
    if (from === "desk") this.submit();
  }

  /** Keys of the open "/" list; the field keeps the focus. True: the key was for the list. */
  private commandKey(e: KeyboardEvent): boolean {
    const { rows, at, typed } = this.shownCommands();
    if (!rows.length || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step) this.setState({ chosen: rows[(at + step + rows.length) % rows.length].name });
    else if (e.key === "Tab" || (e.key === "Enter" && !findCommand([rows[at]], typed))) this.pickCommand(rows[at]);
    else return false;
    e.preventDefault();
    return true;
  }

  /**
   * A message that is a command: Desk does its own ones here, and one that nobody has stays in the field instead of
   * going to the model as text. True: there is nothing to send. `asked`: Claude had its chance to tell its commands.
   */
  private command(text: string, attached: boolean, asked: boolean): boolean {
    const cmd = parseCommand(text);
    if (!cmd) return false;
    const { thread: { meta, chat }, actions } = this.props;
    const own = findCommand(this.ownCommands(), cmd.name)?.name;
    const say = (why: string) => {
      this.props.toast(this.tr(why, { name: cmd.name }));
      return true;
    };
    const done = (left = "", menu = "") => {
      this.setDraft(left, { menu, partialDraft: "" });
      return true;
    };
    if (own === "resume" && !text.includes("\n")) {
      done();
      actions.openHistory?.(cmd.args);
      return true;
    }
    if (own === "model") return done("", "model");
    if (meta.mirror) return false;
    if (own === "clear") return actions.clear?.() ? done(cmd.args) : say("Poczekaj, aż agent skończy odpowiedź");
    if (own === "rename") {
      if (!cmd.args) return done("/rename ") && say("Dopisz nazwę po poleceniu /rename.");
      actions.rename?.(cmd.args);
      return done();
    }
    if (own === "compact") return !chat.sessionId && say("Nie ma jeszcze rozmowy do skondensowania.");
    if (cmd.args || attached || findCommand(this.allCommands(), cmd.name)) return false;
    if (this.agent === "claude" && !this.hasCommands) return say("W „Tylko odczyt” Claude nie ma polecenia „/{name}”.");
    if (this.agent === "codex" || (this.hasCommands && this.state.commands)) return say("Desk nie zna polecenia „/{name}”.");
    if (!this.hasCommands || !actions.loadCommands || asked) return false;
    const written = this.draft;
    void this.listCommands().then(() => {
      if (!this.disposed && this.draft === written) this.submit(true);
    });
    return true;
  }

  /** Now, or after the answer that is being written. */
  private deliver(text: string, attachments: PickedAttachment[]) {
    const { thread: { chat }, actions } = this.props;
    if (chat.busy) return actions.enqueue?.(text, attachments);
    const hist = this.field?.closest(".chat-appearance")?.querySelector<HTMLElement>(".history");
    if (hist) hist.scrollTop = 0;
    actions.send(text, attachments);
  }

  private submit(asked = false) {
    const { thread: { meta, chat }, actions } = this.props;
    if (this.reading) return void this.reading.then(() => this.submit());
    const combined = (this.state.partialDraft
      ? [this.draft.trimEnd(), this.state.partialDraft.trim()].filter(Boolean).join(" ")
      : this.draft
    ).trim();
    const atts = this.atts();
    if (this.command(combined, atts.length > 0, asked)) return;
    if ((!combined && !atts.length) || meta.mcpChanging || (chat.busy && !actions.queue)) return;
    if (this.state.listening) {
      void this.dictation?.dispose();
    }
    this.deliver(combined, atts);
    this.setState((s) => ({
      drafts: { ...s.drafts, [this.id]: "" },
      attachments: { ...s.attachments, [this.id]: [] },
      menu: "",
      listening: false,
      partialDraft: "",
    }));
    this.field?.focus();
  }

  private insert(token: string) {
    const base0 = this.draft.replace(MENTION, "$1").trimEnd();
    this.setDraft((base0 ? base0 + " " : "") + token, { menu: "" });
    this.field?.focus();
  }

  private openBranchMenu = () => {
    const next = this.state.menu === "branch" ? "" : "branch";
    this.setState({ menu: next });
    if (next === "branch" && this.props.actions.loadBranches) {
      this.setState({ branchesLoading: true });
      void this.props.actions.loadBranches()
        .then((list) => {
          if (!this.disposed) this.setState({ branches: list, branchesLoading: false });
        })
        .catch(() => {
          if (!this.disposed) this.setState({ branchesLoading: false });
        });
    }
  };

  /** Rows of the "Pracował…" list: tool calls and sub-agent cards, children indented under their sub-agent. */
  private rows(blocks: Block[], depth: number, out: Vals[], cards = subagentCards(blocks)) {
    const s = this.state;
    blocks.forEach((b, i) => {
      const pad = depth * 18 + "px";
      if (b.kind === "tool") {
        const info = describeTool(b.name, b.input, (text) => this.tr(text));
        const next = blocks[i + 1];
        if (info.kind === "task" && next && next.kind === "subagent" && next.id === b.id) return;
        const verb = info.verb ?? { read: this.tr("Przeczytał"), edit: this.tr("Zmienił"), skill: "Skill:", mcp: "MCP:", web: this.tr("Przeglądarka"), shell: this.tr("Uruchomił"), task: this.tr("Zadanie"), other: b.name }[info.kind];
        const open = !!s.toolOpen[b.id];
        const input = b.input.length > 600 ? b.input.slice(0, 600) + "…" : b.input;
        out.push({
          isTool: true, isSub: false, pad, icon: ICON[info.kind], verb, target: info.target || (info.kind === "other" || info.verb ? "" : b.name),
          running: b.status === "running", failed: b.status === "error", open,
          detail: open ? input + (b.output ? "\n\n" + (b.output.length > 1200 ? b.output.slice(0, 1200) + "…" : b.output) : "") : "",
          toggle: () => this.setState((p) => ({ toolOpen: { ...p.toolOpen, [b.id]: !p.toolOpen[b.id] } })),
        });
      } else if (b.kind === "permission" && b.state !== "pending") {
        const asked = describeTool(b.tool, b.summary, (text) => this.tr(text));
        out.push({
          isTool: true, isSub: false, pad, icon: D.shield, verb: b.state === "allowed" ? this.tr("Zezwolono") : b.state === "cancelled" ? this.tr("Anulowano") : this.tr("Odrzucono"), target: asked.kind === "web" || asked.kind === "mcp" ? asked.target : b.tool,
          running: false, failed: b.state === "denied", open: false, detail: "", toggle: () => {},
        });
      } else if (b.kind === "subagent") {
        const open = s.sub[b.id] ?? true;
        const detail = open ? subText(b) : "";
        const card = cards.find((c) => c.id === b.id);
        const failed = card?.status === "failed";
        const result = open && card ? card.result : "";
        out.push({
          task: card?.task ?? "", hasTask: !!card?.task, step: card?.step ?? "", hasStep: !!card?.step,
          result: result.length > 1200 ? result.slice(0, 1200) + "…" : result, hasResult: !!result, failed,
          isSub: true, isTool: false, pad, av: /gemini|antigravity|agy/i.test(b.agent) ? "antigravity" : /codex|gpt/i.test(b.agent) ? "codex" : "claude",
          avatarState: mapAvatarState({ status: b.status, working: b.status === "running" }),
          text: b.status === "running" ? this.tr("Sub-agent pracuje") : this.tr("Sub-agent zakończył"), agent: b.agent,
          running: b.status === "running", state: b.status === "running" ? this.tr("w toku") : failed ? this.tr("błąd") : this.tr("gotowe"), open, chev: open ? D.chevUp : D.chevDown,
          detail, hasDetail: !!detail,
          toggle: () => this.setState((p) => ({ sub: { ...p.sub, [b.id]: !(p.sub[b.id] ?? true) } })),
        });
        if (open) this.rows(b.children, depth + 1, out, cards);
      }
    });
  }

  private compactionText({ state, before, after }: CompactionBlock, said: string): string {
    if (state === "running") return this.tr("Kondensuję rozmowę…");
    if (state === "failed") return this.tr(said === TOO_SHORT ? "Rozmowa jest jeszcze za krótka, żeby ją skondensować." : "Nie udało się skondensować rozmowy.");
    if (!before || after === undefined) return this.tr("Rozmowa skondensowana");
    const { lang } = this.props;
    return this.tr("Rozmowa skondensowana: {before} → {after} tokenów", { before: tokenCount(before, lang), after: tokenCount(after, lang) });
  }

  private turnVals(t: AgentTurn, last: boolean, fallbackAvatar: string, fallbackModel: string, flowCards: Vals[]): Vals {
    const s = this.state;
    const { thread, actions } = this.props;
    const rows: Vals[] = [];
    this.rows(t.blocks, 0, rows);
    const sum = summarizeTools(t.blocks);
    const chips: Vals[] = [];
    if (sum.read) chips.push({ tone: "", icon: D.read, text: this.tr("Przeczytał {n} {w}", { n: sum.read, w: plural(sum.read, this.tr("plik"), this.tr("pliki"), this.tr("plików")) }) });
    for (const k of sum.skills) chips.push({ tone: "t-accent", icon: D.skill, text: "Skill: " + k });
    for (const k of sum.mcp) chips.push({ tone: "t-accent", icon: D.mcp, text: "MCP: " + k });
    if (sum.web.length) chips.push({ tone: "", icon: D.web, text: sum.web.slice(0, 3).join(", ") + (sum.web.length > 3 ? ` +${sum.web.length - 3}` : "") });
    if (sum.shell) chips.push({ tone: "", icon: D.shell, text: this.tr("Polecenia: {n}", { n: sum.shell }) });
    if (sum.edited.length) chips.push({ tone: "t-emerald", icon: D.edit, text: this.tr("Zmienił") + " " + sum.edited.slice(0, 2).join(", ") + (sum.edited.length > 2 ? ` +${sum.edited.length - 2}` : "") });
    const text = textOf(t.blocks);
    const usage = thread.meta.mirror && t.usage;
    const tokens = usage ? this.tr("Tokeny wejścia {input} · wyjścia {output}", { input: usage.inputTokens, output: usage.outputTokens }) : "";
    const running = t.running;
    const workOpen = s.work[t.id] ?? (running && !/[?&]work=0/.test(window.location.hash));
    const elapsed = (running ? Date.now() : t.endedAt ?? t.at) - t.at;
    const pend = thread.chat.pending;
    const asks = pend && approvalText(pend.tool, pend.summary, (text) => this.tr(text));
    const pid = pend?.id;
    const ask = !this.props.tile && last && running && !!pend;
    // A step of the browser is told whole in words.
    const askDefaultOpen = !!pend?.summary && pend.tool !== BROWSER_TOOL && (pend.summary.length > 160 || pend.summary.includes("\n"));
    const askOpen = pid ? (s.askOpen[pid] ?? askDefaultOpen) : false;
    const hasWork = hasWorkBlock(t.blocks);
    const showDuration = !hasWork && !running && !t.blocks.some((b) => b.kind === "compaction") && (!!text || !!t.error);
    const sameAsError = !!t.error && !!text && text.trim() === t.error.trim();
    const compactions = t.blocks.filter((b): b is CompactionBlock => b.kind === "compaction")
      .map((b) => ({ text: this.compactionText(b, text.trim()), running: b.state === "running" }));
    const hasText = !!text && !sameAsError && !(compactions.length && text.trim() === TOO_SHORT);
    const showMetaActions = hasText || (!!t.error && !running);
    const copyText = text || t.error || "";
    const turnProg = t.program ?? (t.agent === "gemini" && this.props.agyInstalled ? "agy" : undefined);
    const turnAvatar = this.props.botAvatar || (t.agent ? brandAvatarId(t.agent, turnProg) : fallbackAvatar);
    const turnModel = this.props.botName || t.model || fallbackModel;
    return {
      agentTurn: true, user: false, running, time: hhmm(t.at),
      agent: turnAvatar,
      model: turnModel,
      hasModelTag: Boolean(turnModel),
      avatarState: mapAvatarState({ error: t.error, waitingForApproval: ask, working: running }),
      thinking: running && !text && !rows.length && !compactions.some((c) => c.running),
      compactions,
      hasWork,
      showDuration,
      durationLabel: this.tr("Pracował {t}", { t: workedLabel(elapsed) }),
      rows, workOpen, workIcon: workOpen ? D.chevDown : D.chevRight,
      workLabel: running ? this.tr("Pracuje · {t}", { t: workedLabel(elapsed) }) : this.tr("Pracował {t}", { t: workedLabel(elapsed) }),
      toggleWork: () => this.setState((p) => ({ work: { ...p.work, [t.id]: !(p.work[t.id] ?? workOpen) } })),
      chips, hasChips: chips.length > 0, hasText, showMetaActions, text,
      richText: hasText ? createElement(RichMarkdown, { text, root: thread.meta.cwd }) : null,
      copy: () => void this.props.actions.copy?.(copyText).then(() => this.props.toast(this.tr("Skopiowano"))).catch((e) => this.props.toast(String(e))),
      quote: () => this.setDraft(copyText.split("\n").map((line) => "> " + line).join("\n") + "\n\n"),
      fork: () => this.props.actions.fork?.(t.id),
      diffs: turnDiffs(t.blocks), usage: usage && usage.costUsd ? tokens + " · $" + usage.costUsd : tokens,
      ask, askTitle: asks?.title ?? "",
      askHasCwd: !!pend?.cwd,
      askCwd: pend?.cwd ? this.tr("Katalog: {cwd}", { cwd: pend.cwd }) : "",
      askSummary: asks?.text ?? "",
      askHasRaw: !!pend?.summary,
      askRaw: pend ? pend.summary : "",
      askOpen,
      askToggleLabel: askOpen ? this.tr("Ukryj pełne żądanie") : this.tr("Pokaż pełne żądanie"),
      askToggle: () => {
        if (!pid) return;
        this.setState((p) => ({ askOpen: { ...p.askOpen, [pid]: !(p.askOpen[pid] ?? askDefaultOpen) } }));
      },
      askHasAlways: !!pend?.alwaysRule,
      askAlwaysHint: pend?.alwaysRule ? alwaysText(pend.alwaysRule, (text) => this.tr(text)) : "",
      askAllow: () => pend && actions.answer(pend.id, true, false),
      askAlways: () => pend?.alwaysRule && actions.answer(pend.id, true, true),
      askDeny: () => pend && actions.answer(pend.id, false, false),
      interrupted: t.interrupted, error: !!t.error, errorText: t.error ?? "",
      flowCards,
    };
  }

  /** Workflows drafted in each turn: only the newest version of one is a card, the earlier ones are a line. */
  private flowCards(): Vals[][] {
    const { meta, chat } = this.props.thread;
    const drafts = chat.turns.map((t) => (t.role === "agent" ? draftsIn(t.blocks, meta.projectPath ?? meta.cwd) : []));
    const newest = new Map(drafts.flat().map((d) => [flowKey(d), d]));
    return drafts.map((list) =>
      list.map((d) => {
        const full = newest.get(flowKey(d)) === d;
        return { full, old: !full, card: full ? this.props.flowCard?.(d) : null };
      }),
    );
  }

  renderVals(): Vals {
    const { thread, files, skills, mcp, projects, cleanDir, branch, actions } = this.props;
    const { meta, chat } = thread;
    const owner = this.props.ownerFirstName?.trim() ?? "";
    const s = this.state;
    const model = threadModel(meta);
    const acp = isAcp(model.agent);
    const chosenModel = meta.selectedModel?.id ?? meta.acpModel ?? chat.currentModel;
    const activeModel = chat.models.find((m) => m.id === chat.currentModel)?.name ?? chat.currentModel ?? model.name;
    const mirrorEffortNames: Record<string, string> = { xhigh: "Bardzo wysoki", auto: "Domyślny (terminal)" };
    const modelName = meta.mirror
      ? CHAT_MODELS.find((m) => m.agent === "claude" && m.id === meta.mirrorModel)?.name ?? meta.mirrorModel ?? this.tr("Model z terminala")
      : meta.autoModel ? meta.autoDecision ? "Auto · " + model.author + " · " + activeModel : "Auto"
      : acp ? meta.selectedModel?.name ?? chat.models.find((m) => m.id === chosenModel)?.name ?? model.name : model.name;
    const effortName = meta.mirror
      ? CHAT_EFFORTS.find((_, i) => effortArg("claude", i) === meta.mirrorEffort) ?? mirrorEffortNames[meta.mirrorEffort ?? ""] ?? meta.mirrorEffort ?? "Wysiłek z terminala"
      : meta.selectedModel?.effort ?? CHAT_EFFORTS[meta.effort];
    const tileAgent = meta.tileAgent;
    const claudeMirror = meta.mirror && (tileAgent ?? model.agent) === "claude";
    const effectiveProgram = meta.selectedModel?.program ?? (model.agent === "gemini" && this.props.agyInstalled ? "agy" : undefined);
    const author = tileAgent === "gemini" ? (this.props.agyInstalled ? "Antigravity" : "Gemini") : tileAgent === "agy" || tileAgent === "antigravity" ? "Antigravity" : model.author;
    const perm = CHAT_PERMS.find((p) => p.id === meta.perm) ?? CHAT_PERMS[2];
    const lastAgent = [...chat.turns].reverse().find((t) => t.role === "agent");
    const rawBrand = meta.autoModel && !meta.autoDecision
      ? "auto"
      : brandAvatarId(tileAgent || model.agent, effectiveProgram);
    const displayAvatar = this.props.botAvatar || rawBrand;
    const displayName = this.props.botName || author;
    const displaySub = this.props.botName ? this.props.botName : (meta.mirror && !claudeMirror ? "" : modelName);
    const flowCards = this.flowCards();
    const turns = chat.turns.map((t, i) =>
      t.role === "user"
        ? {
            user: true,
            agentTurn: false,
            text: t.text,
            hasText: !!t.text,
            files: t.attachments.filter((p) => !previewOf(p)).map(base),
            images: t.attachments.filter(previewOf).map((p) => ({ name: base(p), src: previewOf(p) })),
            hasImages: t.attachments.some(previewOf),
            time: hhmm(t.at),
            copy: () => void actions.copy?.(t.text).then(() => this.props.toast(this.tr("Skopiowano"))).catch((e) => this.props.toast(String(e))),
            quote: () => this.setDraft(t.text.split("\n").map((line) => "> " + line).join("\n") + "\n\n"),
          }
        : this.turnVals(t, t === lastAgent, displayAvatar, displaySub, flowCards[i]),
    );
    const draft = this.draft;
    const partial = s.partialDraft.trim();
    const displayDraft = partial
      ? (draft.trimEnd() ? `${draft.trimEnd()} ${partial}` : partial)
      : draft;
    const mention = MENTION.exec(draft)?.[2] ?? "";
    const q = mention.slice(1).toLowerCase();
    const fileList = (mention[0] === "@" ? files.filter((f) => f.toLowerCase().includes(q)) : files).slice(0, 8);
    const skillList = (mention[0] === "/" ? skills.filter((f) => f.toLowerCase().includes(q)) : skills).slice(0, 6);
    const atts = this.atts();
    const queueing = chat.busy && !!actions.queue && (!!displayDraft.trim() || atts.length > 0);
    const pct = contextPercent(chat.usage);
    const limit = chat.usage?.contextLimit ?? 200_000;
    const stampTime = chat.turns[0] ? hhmm(chat.turns[0].at) : "";
    const menu = (name: string) => () => this.setState({ menu: s.menu === name ? "" : name });
    const set = async (
      patch: Partial<Pick<ThreadMeta, "modelIdx" | "acpModel" | "effort" | "perm" | "selectedModel" | "autoModel" | "managerMode" | "availableAgents" | "account" | "fastMode" | "ultracode" | "disabledMcp">>,
      msg?: string,
      keepMenu = false,
    ) => {
      if (!keepMenu) this.setState({ menu: "" });
      if (!await actions.configure(patch)) return this.props.toast(this.tr("Poczekaj, aż agent skończy odpowiedź"));
      if (msg) this.props.toast(msg);
    };
    const activeEffortRaw = meta.mirror
      ? meta.mirrorEffort
      : meta.selectedModel?.effort ?? effortArg(model.agent, meta.effort);
    const activeEffortTier = meta.ultracode ? "max" : meta.fastMode ? "low" : effortTier(activeEffortRaw);
    const displayEffortName = meta.ultracode ? "Ultracode" : meta.fastMode ? "Fast" : this.tr(effortName);
    const mirrorEfforts = ["low", "medium", "high", "max"];
    const mirrorKnown: DiscoveredModel[] = CHAT_MODELS
      .filter((m) => m.agent === "claude")
      .map((m) => ({ agent: "claude", id: m.id, name: m.name, efforts: mirrorEfforts }));
    if (meta.mirror && meta.mirrorModel && !mirrorKnown.some((m) => m.id === meta.mirrorModel)) {
      mirrorKnown.unshift({ agent: "claude", id: meta.mirrorModel, name: modelName, efforts: mirrorEfforts });
    }
    const mirrorSelected: SelectedModel | undefined = meta.mirror && meta.mirrorModel
      ? { agent: "claude", id: meta.mirrorModel, name: modelName, efforts: mirrorEfforts, effort: meta.mirrorEffort ?? null }
      : undefined;
    const mirrorEffortToIndex = (level: string): number => {
      const idx = mirrorEfforts.indexOf(level.toLowerCase());
      return idx >= 0 ? idx : 2;
    };
    const folderFixed = !!meta.tile || chat.turns.length > 0;

    const claudeAccounts = this.props.claudeAccounts ?? [];
    const activeClaudeAcc = model.agent === "claude" && !meta.autoModel && claudeAccounts.length >= 2 && meta.account
      ? claudeAccounts.find((a) => a.id === meta.account && !a.isDefault)
      : undefined;

    const persistentActive = Boolean(
      this.props.persistentOpen || (this.props.persistentStatus && this.props.persistentStatus !== "idle"),
    );

    const dirtyCount = this.props.dirtyCount ?? null;
    const branchDirty = typeof dirtyCount === "number" && dirtyCount > 0;
    const branchList = s.branches.length ? s.branches : (branch ? [branch] : []);
    const canSwitchBranch = Boolean(meta.projectPath && branch && actions.loadBranches && actions.switchBranch);

    const quotaNotice = meta.apiFallback && Date.now() < meta.apiFallback.until
      ? this.tr("Aktywne: Claude API (profil {profile}) do {until}, potem wrócisz na subskrypcję.", { profile: meta.apiFallback.profile, until: new Date(meta.apiFallback.until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) })
      : chat.claudeQuota ? this.tr(QUOTA_COPY[chat.claudeQuota]) : "";

    const cmds = this.shownCommands();
    const cmdsId = `cx-cmds-${meta.id}`;
    const cmdsNote = s.menu !== "cmds" ? ""
      : this.agent === "claude" && !this.hasCommands ? this.tr("W trybie „Tylko odczyt” Claude nie ma innych poleceń.")
      : this.listing && !s.commands ? this.tr("Wczytuję polecenia…")
      : "";
    const canCondense = this.ownCommands().some((c) => c.name === "compact");

    const originText = meta.projectName
      ? (branch ? this.tr("Start w {proj} · {branch}", { proj: meta.projectName, branch }) : this.tr("Start w {proj}", { proj: meta.projectName }))
      : this.tr("Dziś, {t}", { t: stampTime });

    return {
      greeting: owner ? this.tr("Od czego zaczynamy, {name}?", { name: owner }) : this.tr("Od czego zaczynamy?"),
      hasTurns: turns.length > 0,
      stamp: originText,
      empty: !turns.length,
      agent: displayAvatar,
      name: displayName,
      model: displaySub,
      showManagerTag: !!meta.managerMode,
      profileBadge: activeClaudeAcc?.name ?? "",
      hasProfileBadge: Boolean(activeClaudeAcc),
      thinkLabel: this.tr("{who} myśli…", { who: this.props.botName || (tileAgent ? author : model.short) }),
      suggestPlan: () => this.insert(this.tr("Ułóż plan pracy na dziś.") + " "),
      suggestTest: () => this.insert(this.tr("Zaproponuj testy dla") + " "),
      turns,
      chatError: !!chat.error && !(lastAgent && lastAgent.error),
      chatErrorText: chat.error ?? "",
      quotaNotice,
      hasOpenAccounts: Boolean(actions.openAccounts),
      openAccounts: () => actions.openAccounts?.(),
      persistentBar: this.props.persistentBar ?? null,
      hasPersistentToggle: !meta.mirror && Boolean(actions.togglePersistent),
      persistentActive,
      togglePersistent: () => actions.togglePersistent?.(),
      // composer
      draft: displayDraft,
      streamingDraft: Boolean(partial),
      promptHint: s.listening ? this.tr("Mów teraz — słowa pojawią się tutaj…") : this.tr("Zapytaj o cokolwiek, @ plik albo / polecenie"),
      typeDraft: (e: { target: { value: string } }) => {
        const v = e.target.value;
        const typing = typedCommand(v) !== null ? "cmds" : MENTION.test(v) ? "plus" : "";
        this.setDraft(v, { partialDraft: "", chosen: "", menu: typing || (s.menu === "plus" || s.menu === "cmds" ? "" : s.menu) });
        if (typing !== "cmds" || s.menu === "cmds") return;
        this.setState({ room: roomOver(this.field?.closest(".composer")) });
        void this.listCommands();
      },
      composerKey: (e: KeyboardEvent & { nativeEvent?: { isComposing?: boolean } }) => {
        if (e.isComposing || e.nativeEvent?.isComposing || this.commandKey(e)) return;
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          this.submit();
        } else if (e.ctrlKey && e.key.toLowerCase() === "g") {
          e.preventDefault();
          void this.rewrite();
        } else if (e.key === "Escape" && meta.mirror) {
          e.preventDefault();
          actions.interrupt();
        }
      },
      commandMenu: cmds.rows.length || cmdsNote
        ? createElement(CommandMenu, {
            id: cmdsId, ...cmds, note: cmdsNote, room: s.room,
            onOver: (c) => this.setState({ chosen: c.name }),
            onPick: (c) => this.pickCommand(c),
          })
        : null,
      cmdsId: cmds.rows.length ? cmdsId : null,
      cmdsChosen: cmds.rows.length ? commandId(cmdsId, cmds.rows[cmds.at].name) : null,
      fieldRef: this.setField,
      attachments: atts.map((p, i) => {
        const src = isImage(p) ? previewOf(p.path) : undefined;
        return {
          path: p.path, src, file: !src, name: p.external ? this.tr("Poza projektem") + " · " + p.path : base(p.path),
          mark: "#" + atts.slice(0, i + 1).filter(isImage).length,
          remove: () => { this.removeAttachment(i); this.field?.focus(); },
        };
      }),
      loadingTiles: Array.from({ length: s.loading }, (_, i) => i),
      hasAttachments: atts.length > 0 || s.loading > 0,
      attach: async () => {
        this.setState({ menu: "" });
        this.add(await actions.pickFiles());
      },
      paste: (e: ClipboardEvent) => {
        const files = pastedFiles(e.clipboardData);
        if (!files.length || !actions.attachFiles) return;
        e.preventDefault();
        this.read(files, "paste");
      },
      dropping: s.dropping,
      dragOver: (e: DragEvent) => {
        if (!hasFileDrag(e.dataTransfer) || !actions.attachFiles) return;
        e.preventDefault();
        e.dataTransfer!.dropEffect = "copy";
        // No reliable event says that the files left, but this one repeats while they stay.
        window.clearTimeout(this.dropTimer);
        this.dropTimer = window.setTimeout(() => this.setState({ dropping: false }), 400);
        if (!s.dropping) this.setState({ dropping: true });
      },
      drop: (e: DragEvent) => {
        if (!hasFileDrag(e.dataTransfer) || !actions.attachFiles) return;
        e.preventDefault();
        window.clearTimeout(this.dropTimer);
        this.setState({ dropping: false });
        this.read(Array.from(e.dataTransfer!.files), "drop");
      },
      showPlus: s.menu === "plus", plusMenu: menu("plus"),
      files: fileList.map((path) => ({ path, add: () => this.insert("@" + path + " ") })), noFiles: !fileList.length,
      skills: skillList.map((name) => ({ name, add: () => this.insert("/" + name + " ") })), noSkills: !skillList.length,
      connectors: [...new Set(mcp.map((m) => m.name))].map((name) => ({
        name, on: !meta.disabledMcp?.includes(name), disabled: !!meta.mcpChanging || chat.busy,
        toggle: () => actions.setMcp?.(name, !!meta.disabledMcp?.includes(name))
          .catch((error) => this.props.toast(error instanceof Error ? error.message : String(error))),
      })), noConnectors: !mcp.length,
      rewrite: () => void this.rewrite(),
      workflow: actions.workflow,
      canConfigure: !meta.mirror && !acp,
      canConfigureModel: !meta.mirror || claudeMirror,
      canConfigureEffort: (!acp || !!meta.selectedModel?.effort) && (!meta.mirror || claudeMirror) && (!meta.autoModel || !!meta.autoDecision && !!meta.selectedModel?.effort),
      routeReason: meta.autoDecision?.reason ?? "",
      modelLabel: acp ? this.tr("Model {n}", { n: modelName }) : this.tr("Model {n}, wysiłek {e}", { n: modelName, e: this.tr(effortName) }),
      mirrored: !!meta.mirror, mirrorNote: this.tr("Ta sama rozmowa co w terminalu"),
      perm: meta.perm === "yolo" ? "full" : meta.perm, permName: this.tr(perm.name), showPerm: s.menu === "perm", permMenu: menu("perm"),
      perms: CHAT_PERMS.filter((p) => !(model.agent === "codex" && p.id === "ask")).map((p) => ({ name: this.tr(p.name), note: this.tr(p.note), on: p.id === meta.perm, pick: () => set({ perm: p.id as ChatPermission }, this.tr("Uprawnienia: {n}", { n: this.tr(p.name) })) })),
      picker: s.menu === "model"
        ? meta.mirror
          ? createElement(ModelPicker, {
              cwd: meta.cwd,
              account: meta.account,
              agent: "claude",
              selected: mirrorSelected,
              allowAuto: false,
              known: mirrorKnown,
              onClose: () => this.setState({ menu: "" }),
              onPick: (m) => {
                if (!m) return;
                const idx = CHAT_MODELS.findIndex((c) => c.agent === "claude" && c.id === m.id);
                void set(idx >= 0 ? { modelIdx: idx } : { selectedModel: m });
              },
              onEffortChange: (level) => {
                void set({ effort: mirrorEffortToIndex(level) }, undefined, true);
              },
            })
          : createElement(ModelPicker, {
              cwd: meta.cwd,
              account: meta.account,
              agent: meta.tileAgent,
              selected: meta.selectedModel,
              autoActive: !!meta.autoModel,
              managerActive: !!meta.managerMode,
              fastActive: !!meta.fastMode,
              ultracodeActive: !!meta.ultracode,
              persistentActive,
              allowAuto: true,
              onClose: () => this.setState({ menu: "" }),
              onAccountChange: (accountId) => {
                void set({ account: accountId }, this.tr("Profil Claude zmieniony"), true);
              },
              onToggleManager: () => {
                const next = !meta.managerMode;
                void set(
                  { managerMode: next, availableAgents: this.props.availableAgents },
                  next ? this.tr("Tryb Kierownika włączony") : this.tr("Wyłączono tryb Kierownika"),
                  true,
                );
              },
              onTogglePersistent: actions.togglePersistent,
              onToggleFast: () => {
                const nextFast = !meta.fastMode;
                const fastEff = meta.selectedModel?.efforts?.includes("low") ? "low" : meta.selectedModel?.efforts?.[0] ?? "low";
                const nextModel = meta.selectedModel
                  ? {
                      ...meta.selectedModel,
                      id: nextFast && /-(minimal|low|medium|high|xhigh|max)$/i.test(meta.selectedModel.id)
                        ? meta.selectedModel.id.replace(/-(minimal|low|medium|high|xhigh|max)$/i, `-${fastEff}`)
                        : meta.selectedModel.id,
                      effort: nextFast ? fastEff : meta.selectedModel.effort,
                    }
                  : undefined;
                void set({
                  fastMode: nextFast,
                  ultracode: nextFast ? false : meta.ultracode,
                  ...(nextFast ? { effort: 0 } : {}),
                  ...(nextModel ? { selectedModel: nextModel } : {}),
                }, nextFast ? "Tryb: Fast" : "Wyłączono tryb Fast", true);
              },
              onToggleUltracode: () => {
                const nextUltra = !meta.ultracode;
                const maxEff = meta.selectedModel?.efforts?.at(-1) ?? "max";
                const nextModel = meta.selectedModel
                  ? {
                      ...meta.selectedModel,
                      id: nextUltra && /-(minimal|low|medium|high|xhigh|max)$/i.test(meta.selectedModel.id)
                        ? meta.selectedModel.id.replace(/-(minimal|low|medium|high|xhigh|max)$/i, `-${maxEff}`)
                        : meta.selectedModel.id,
                      effort: nextUltra ? maxEff : meta.selectedModel.effort,
                    }
                  : undefined;
                void set({
                  ultracode: nextUltra,
                  fastMode: nextUltra ? false : meta.fastMode,
                  ...(nextUltra ? { effort: 3 } : {}),
                  ...(nextModel ? { selectedModel: nextModel } : {}),
                }, nextUltra ? "Tryb: Ultracode (Max)" : "Wyłączono tryb Ultracode", true);
              },
              known: acp ? chat.models.map((m) => ({ ...m, agent: model.agent, efforts: [] })) : [],
              onPick: (m) => set(m ? { selectedModel: m, autoModel: false, ...(!meta.tile && isAcp(m.agent) ? { perm: "ask" as ChatPermission } : {}) } : { autoModel: true }),
              onEffortChange: (level, m) => {
                if (m) {
                  void set({ selectedModel: { ...m, effort: level }, autoModel: false, fastMode: false, ultracode: false }, undefined, true);
                } else if (meta.selectedModel) {
                  void set({ selectedModel: { ...meta.selectedModel, effort: level }, autoModel: false, fastMode: false, ultracode: false }, undefined, true);
                } else {
                  const idx = mirrorEffortToIndex(level);
                  void set({ effort: idx, fastMode: false, ultracode: false }, undefined, true);
                }
              },
            })
        : null,
      effortName: displayEffortName, effortTier: activeEffortTier, showModels: s.menu === "model", modelMenu: menu("model"),
      models: acp
        ? chat.models.map((m) => ({ ...m, vendor: "", agent: model.agent, on: m.id === chosenModel, use: () => set({ acpModel: m.id }) }))
        : CHAT_MODELS.map((m, i) => ({ ...m, index: i }))
          .filter((m) => (!meta.mirror || m.agent === "claude") && (!meta.tileAgent || m.agent === meta.tileAgent))
          .map(({ index: i, ...m }) => ({ ...m, on: meta.mirror ? m.id === meta.mirrorModel : i === meta.modelIdx, use: () => set({ modelIdx: i, ...(m.agent === "codex" && meta.perm === "ask" ? { perm: "read" as ChatPermission } : {}) }) })),
      efforts: CHAT_EFFORTS.map((name, i) => ({ name: this.tr(name), on: meta.mirror ? effortArg("claude", i) === meta.mirrorEffort : i === meta.effort, pick: () => set({ effort: i }) })),
      ctxTitle: this.tr("Kontekst: {p}% z {l} tys. tokenów", { p: pct, l: Math.round(limit / 1000) }),
      ctxDash: ((pct / 100) * 50.27).toFixed(1) + " 50.3",
      ctxColor: pct >= 90 ? "var(--rose)" : pct >= 70 ? "var(--amber)" : pct > 0 ? "var(--accent)" : "var(--fg-muted)",
      showCtx: s.menu === "ctx",
      ctxMenu: (e: { currentTarget: Element }) => this.setState({ menu: s.menu === "ctx" ? "" : "ctx", room: roomOver(e.currentTarget) }),
      contextPanel: s.menu === "ctx"
        ? createElement(ContextPanel, {
            id: meta.id, chat, room: s.room, isolated: !meta.mirror && meta.perm === "read",
            // A mirrored terminal is known only by its session.
            load: this.agent === "claude" && (!meta.mirror || chat.sessionId) ? actions.loadContext : undefined,
            whyNot: canCondense || !this.agent ? "" : this.agent === "claude"
              ? "W „Tylko odczyt” Claude nie ma polecenia, które skraca rozmowę."
              : "Ten agent nie ma polecenia, które skraca rozmowę.",
            onCondense: () => {
              this.setState({ menu: "" });
              this.deliver("/compact", []);
            },
          })
        : null,
      listening: s.listening,
      notListening: !s.listening,
      dictationWave: s.listening ? createElement(DictationWaveform) : null,
      liveCall: () => actions.startLiveCall?.(),
      hasLiveCall: Boolean(actions.startLiveCall),
      liveActive: Boolean(actions.liveActive),
      liveState: actions.liveState ?? "",
      liveMuted: actions.liveState === "muted",
      liveMuteLabel: actions.liveState === "muted" ? this.tr("Odcisz") : this.tr("Wycisz"),
      liveStatusLabel:
        actions.liveText ||
        (actions.liveState === "muted"
          ? this.tr("Wyciszony")
          : actions.liveState === "speaking"
            ? this.tr("Mówi…")
            : actions.liveState === "thinking"
              ? this.tr("Myśli…")
              : this.tr("Rozmowa na żywo · słucham…")),
      liveHasError: Boolean(actions.liveError),
      liveError: actions.liveError ?? "",
      toggleLiveMute: () => actions.toggleLiveMute?.(),
      expandLiveCall: () => actions.expandLiveCall?.(),
      stopLiveCall: () => actions.stopLiveCall?.(),
      dictate: () => {
        if (s.listening) { void this.dictation?.stop().catch((e) => this.props.toast(String(e))); return; }
        if (actions.liveActive) { actions.stopLiveCall?.(); }
        void (async () => {
          await this.dictation?.dispose();
          this.setState({ partialDraft: "" });
          this.dictation = new ChatDictation(
            api,
            micLease,
            (text) => this.setDraft((this.draft.trimEnd() + " " + text).trim(), { partialDraft: "" }),
            (on) => this.setState((prev) => ({ listening: on, partialDraft: on ? prev.partialDraft : prev.partialDraft })),
            (msg) => this.props.toast(msg),
            (partialText) => this.setState({ partialDraft: partialText }),
            getDictationProvider(),
          );
          await this.dictation.start();
        })().catch((e) => this.props.toast(String(e)));
      },
      // While the agent works, Stop stays and Send appears as soon as there is something to queue.
      working: chat.busy,
      stop: () => actions.interrupt(),
      stopLabel: this.tr("Zatrzymaj odpowiedź"),
      stopClass: queueing ? "ctool" : "btn-round send",
      showSend: !chat.busy || queueing,
      disabled: !!meta.mcpChanging || (!displayDraft.trim() && !atts.length),
      sendLabel: chat.busy ? this.tr("Dodaj do kolejki (Enter)") : this.tr("Wyślij (Enter)"),
      queueBar: actions.queue
        ? createElement(QueueBar, {
            queue: actions.queue, threadId: meta.id, root: meta.cwd, busy: chat.busy,
            onEdit: (m) => {
              // Its images come first, so the ones already in the field get the following numbers.
              const own = renumberMarks(this.draft, (n) => n + m.attachments.filter(isImage).length);
              this.setState((st) => ({
                drafts: { ...st.drafts, [meta.id]: [m.text, own].filter(Boolean).join("\n") },
                attachments: { ...st.attachments, [meta.id]: [...m.attachments, ...this.atts()] },
              }));
            },
          })
        : null,
      send: () => this.submit(),
      // meta line
      host: this.tr("Ten Mac"), showHosts: s.menu === "hosts", hostMenu: menu("hosts"),
      hosts: [
        { name: this.tr("Ten Mac"), note: this.tr("lokalnie"), on: true, off: false, pick: () => this.setState({ menu: "" }) },
      ],
      folder: meta.projectName || this.tr("rozmowa"), folderTitle: folderFixed ? this.tr("Pokaż w plikach") : this.tr("Wybierz folder rozmowy"),
      showFolders: s.menu === "folders" && !folderFixed,
      folderMenu: folderFixed ? actions.openFolder : menu("folders"),
      folders: [
        { name: this.tr("Czysty folder"), note: cleanDir, on: meta.projectPath === null, pick: () => { actions.setFolder(null); this.setState({ menu: "" }); } },
        ...projects.map((p) => ({ name: p.name, note: p.path, on: meta.projectPath === p.path, pick: () => { actions.setFolder(p.path); this.setState({ menu: "" }); } })),
      ],
      inProject: !!meta.projectPath && !!branch,
      branch: branch ?? "",
      canSwitchBranch,
      staticBranch: !!meta.projectPath && !!branch && !canSwitchBranch,
      showBranches: s.menu === "branch" && canSwitchBranch,
      branchMenu: this.openBranchMenu,
      branchHeader: `git switch · ${meta.projectName || base(meta.cwd)}`,
      branchDirty,
      branchDirtyText: branchDirty ? this.tr("Niezapisane zmiany: {n}", { n: dirtyCount! }) : "",
      branchesLoading: s.branchesLoading,
      branchItems: branchList.map((br) => ({
        name: br,
        current: br === branch,
        pick: () => {
          this.setState({ menu: "" });
          if (br === branch) return;
          if (branchDirty) {
            this.props.toast(this.tr("Najpierw commit albo stash ({n} zmienionych plików).", { n: dirtyCount! }));
            return;
          }
          void actions.switchBranch?.(br)
            .then(() => this.props.toast(this.tr("Przełączono na gałąź {branch}.", { branch: br })))
            .catch((e) => this.props.toast(String(e)));
        },
      })),
    };
  }
}
