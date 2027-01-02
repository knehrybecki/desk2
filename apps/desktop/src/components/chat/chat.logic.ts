import { McpPanel } from "./McpPanel";
import { isMcpName, parseMcpOperation, type McpOperation, type McpServer } from "@/lib/chatMcp";
import { createElement, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { CommandMenu, commandId } from "./CommandMenu";
import { ContextPanel } from "./ContextPanel";
import { ModelPicker, type PickerSource } from "./ModelPicker";
import { AnswerParts, OwnerShellCard, WorkStatusLine } from "./AnswerParts";
import { ChangesPane } from "./ChangesPane";
import { CopyButton } from "./CopyButton";
import { UserMessageText } from "./UserMessageText";
import { DictationWaveform } from "./DictationWaveform";
import { ComposerCaption, ComposerLight, ComposerWork } from "@/components/kit/composer/Composer";
import { lightState, workStep } from "@/lib/composerLight";
import { nextCaption } from "@/lib/liveStage";
import { ConsentAnswer, ConsentCard } from "@/components/kit/work/ConsentCard";
import { RuleViolationCard } from "./RuleViolationCard";
import { AgentBrowserSaveCard } from "@/components/replays/AgentSaveReplayDialog";
import { hasSuccessfulBrowserWork } from "@/lib/replay";
import { PriceMark } from "@/components/PriceMark";
import { isChatMotionActive, MOTION_MS } from "@/lib/chatMotion";
import { attachChatScroll, type ScrollKeeper } from "@/lib/chatScroll";
import { isExpensive, pricedModel } from "@/lib/modelPrice";
import { ChatDictation, rewriteDraft } from "@/lib/chatComposer";
import { api } from "@/lib/api";
import { rememberDictatedField } from "@/lib/dictationWords";
import { micLease } from "@/lib/micLease";
import { getDictationProvider } from "@/lib/voiceDefaults";
import { humanError, mapAvatarState, type Account, type Artifact, type ChangeApplies, type ChatAgent, type ChatPermission, type ClaudeQuotaStatus, type ContextReport, type PersistentState, type SlashCommand } from "@desk2/protocol";
import { DCLogic } from "@/dc/logic";
import type { Vals } from "@/dc/render";
import type { Lang } from "@/i18n";
import { isQuestionTool } from "@/lib/attention";
import { asksOnly, isAcp, isGenericAcp, threadModel } from "@/lib/tileChat";
import { CHAT_EFFORTS, CHAT_MODELS, CHAT_PERMS, NO_BRAKE_NOTE, effortArg } from "@/lib/chatCatalog";
import { brandAvatarId, effortLabel, effortTier, type DiscoveredModel, type SelectedModel } from "@/lib/chatChoices";
import { askedChange, writesWholeFile, changedFiles, type ChatView } from "@/lib/answerParts";
import { alwaysText, answeredWhat, approvalSummary, askNeedsRaw, askTitle, contextPercent, describeTool, workedLabel, type AgentTurn, type Block, type Turn } from "@/lib/chatModel";
import { CHAT_VIEWS, nextChatView, setChatView, toggleChanges } from "@/lib/chatView";
import { hasDeskModifier, isMac } from "@/lib/platform";
import { chatOwnsSelectAll, formatChatTranscript, isChatSelectAllKey, isTextField, shouldSelectComposerFirst } from "@/lib/chatSelection";
import { commandRows, deskCommands, findCommand, matching, parseCommand, typedCommand, type CommandRow } from "@/lib/slashCommands";
import { createChatSecret, revokeChatSecret } from "@/lib/chatSecrets";
import { detectPastedSecret, type ChatSecretMeta, type DetectedSecret } from "@desk2/protocol";
import { SecretDetectBar, SecretDialog, SecretPill } from "./SecretDialog";
import { NarrationLiveBar, NarrationPickDialog, NarrationPreviewDialog } from "./NarrationFlow";
import {
  buildNarrationPackage,
  discardNarration,
  dropNarrationFrame,
  fetchNarrationSources,
  listenNarrationEvents,
  openNarrationMicSettings,
  openNarrationScreenSettings,
  startNarration,
  stopNarration,
  type NarrationDraft,
  type NarrationFrame,
  type NarrationLiveStatus,
  type NarrationSources,
} from "@/lib/narration";
import { parseOwnerShell } from "@/lib/ownerShell";
import type { PickedAttachment, Thread, ThreadMeta } from "@/lib/chatStore";
import { insertMark, isImage, pastedFiles, previewOf, renumberMarks } from "@/lib/attachments";
import { flushDrafts, keepDraft, readDraft, registerComposer, touchComposer } from "@/lib/composerDrafts";
import { canAskSwarm } from "@/lib/swarmAsk";
import { displayCombo, polishesPrompt, type KeyMap } from "@/lib/keys";
import { asDraft, keepSentImages, recallable } from "@/lib/messageRecall";
import { hasFileDrag, registerFileDrop } from "@/lib/dropPath";
import { insertNewLine, startsNewLine } from "@/lib/newLine";
import type { MessageQueue, QueuedMessage } from "@/lib/messageQueue";
import { draftsIn, type FlowDraft } from "@/routes/flow/drafts";
import { flowKey } from "@/routes/flow/flowModel";
import { artifactsOf } from "@/routes/artifacts/found";
import { fitMenu, roomOver } from "./fitMenu";
import { QuestionBar } from "./QuestionBar";
import { QueueBar } from "./QueueBar";

/** The conversation is on another computer of the owner. */
export interface ChatPeer {
  name: string;
  /** Why nothing can be sent or allowed now; empty when it can. */
  off: string;
  /** Why requests cannot be answered from here at all; empty when they can. */
  noConsents: string;
  /** Why files cannot be sent from here; empty when they can. */
  noFiles: string;
  /** Why a button that works only there does nothing here. */
  only: string;
  /** Models, agents and accounts of that computer. */
  source: PickerSource;
}

/** A computer in the menu under the message field. `pick` gets what is written in the field. */
export interface ComputerChoice { name: string; note: string; on: boolean; pick: (draft: { text: string; attachments: PickedAttachment[] }) => void }

export interface ChatPaneProps {
  thread: Thread;
  peer?: ChatPeer;
  /** Where the conversation can go on, when the owner has more than one computer. */
  computers?: ComputerChoice[];
  ownerFirstName?: string;
  /** Project files for the @ menu and installed skills for the / menu. */
  files: string[];
  skills: string[];
  mcp: { id: string; name: string }[];
  /** The agent reads its connections from settings of its own, so `mcp` is not the whole list. */
  ownMcp?: boolean;
  projects: { path: string; name: string }[];
  /** Folder of clean conversations (shown as a choice in the folder menu). */
  cleanDir: string;
  branch: string | null;
  /** Why no message can be sent from here now; what was written stays in the field. */
  blocked?: string;
  dirtyCount?: number | null;
  agyInstalled?: boolean;
  availableAgents?: string[];
  /** Agents whose chats the safety brake looks at. */
  brakedAgents?: string[];
  accounts?: Account[];
  claudeAccounts?: Account[];
  autoSwitchAccounts?: boolean;
  persistentOpen?: boolean;
  persistentStatus?: PersistentState;
  persistentBar?: ReactNode;
  /** Why the assistant of the live conversation here does not see the screen. */
  liveNotice?: ReactNode;
  /** The card of a workflow put together in this conversation. */
  flowCard?: (draft: FlowDraft) => ReactNode;
  /** The card of an artifact saved in this conversation, and all of them: some come as files. */
  artifactCard?: (id: string) => ReactNode;
  artifacts?: Artifact[];
  /** What happened beside the conversation (the runs of a bot), each card where it falls in time. Oldest first. */
  events?: { at: number; id: string; card: ReactNode }[];
  /** A run card to show and scroll to, even when it is older than the visible turn window. */
  focusRun?: { id: string } | null;
  /** How much of the agent's work is shown; the same in every chat. */
  view?: ChatView;
  /** The files the agent changed are open beside the conversation. */
  changesOpen?: boolean;
  /** The shortcuts changed in Options. */
  keys?: KeyMap;
  /** The conversation is a tile of Sesje. */
  tile: boolean;
  /** Optional custom bot avatar/name override (used in Boty workspace). */
  botAvatar?: string;
  botName?: string;
  /** Earlier turns still available on disk or in the agent's transcript beyond `thread.chat.turns`. */
  hasMoreHistory?: boolean;
  /** Known count of unloaded earlier turns on disk (0 when only an unmeasured transcript chunk remains). */
  moreHistoryCount?: number;
  /** True while an older history chunk is being fetched from disk/transcript. */
  loadingOlderHistory?: boolean;
  /** Fetches the next older history chunk into the store. */
  onLoadOlderHistory?: () => void;
  /** Fetches all of the older history. `whole` is false when a part of it could not be read. */
  loadWholeHistory?: () => Promise<{ turns: readonly Turn[]; whole: boolean }>;
  /** Desk's tools are on and this is no bot: the owner can hand a task to a swarm from here. */
  swarms?: boolean;
  actions: {
    /** `swarm`: the owner turned the button "Rój" on for this message. */
    send: (text: string, attachments: PickedAttachment[], swarm?: true, secretIds?: string[]) => void;
    /** Messages written while the agent works; without a queue the composer waits for the end of the turn. */
    queue?: MessageQueue;
    enqueue?: (text: string, attachments: PickedAttachment[], swarm?: true, when?: "now" | "after") => void;
    /** The owner clicked on a card in the conversation: its words come from the agent, so they are not the owner's own. */
    sendFromCard?: (text: string, attachments: PickedAttachment[]) => void;
    interrupt: () => void;
    answer: (id: string, allow: boolean, always: boolean) => void;
    /** Answers to the agent's questions, by the question. False when they did not get there. */
    answerQuestion?: (id: string, answers: Record<string, string>) => Promise<boolean>;
    /** Only where the safety brake takes a consent from a question: see `onHold` in QuestionBar.tsx. */
    holdOption?: (id: string, question: string, option: string) => Promise<boolean>;
    /** True: done. Words: why it was refused. */
    configure: (patch: Partial<Pick<ThreadMeta, "modelIdx" | "acpModel" | "effort" | "perm" | "selectedModel" | "autoModel" | "managerMode" | "availableAgents" | "account" | "fastMode" | "ultracode" | "disabledMcp">>) => boolean | string | Promise<boolean | string>;
    /** Asks which account the session of this tile goes on with. */
    switchSessionAccount?: () => void;
    /** When what was changed since `before` starts to work. */
    changeApplies?: (before: ThreadMeta) => ChangeApplies;
    liveMcp?: (operation?: McpOperation) => Promise<McpServer[]>;
    setMcp?: (name: string, enabled: boolean) => Promise<void>;
    setFolder: (path: string | null) => void;
    pickFiles: () => Promise<PickedAttachment[]>;
    /** Pasted or dropped files, ready to send. */
    attachFiles?: (files: File[], from: "paste" | "drop", paths?: string[]) => Promise<PickedAttachment[]>;
    openFolder: () => void;
    /** Shows the changes in the project, beside a request for a consent. */
    openReview?: () => void;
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
    /** Runs a shell command typed by the owner with "!" in this window's composer. */
    runShell?: (command: string) => Promise<void>;
    /** Stops a running owner shell command by run id. */
    stopShell?: (runId: string) => Promise<void>;
  };
  tr: (text: string, vars?: Record<string, string | number>) => string;
  lang: Lang;
  toast: (text: string) => void;
}

const VIEW_TEXT: Record<ChatView, { name: string; note: string }> = {
  normal: { name: "Zwykły", note: "Odpowiedzi, zmiany w plikach i krótkie podsumowanie kroków" },
  thinking: { name: "Z myśleniem", note: "Dodatkowo to, nad czym agent się zastanawia" },
  full: { name: "Pełny", note: "Każdy krok osobno, z poleceniami i wynikami" },
};

/** The sign of a request; a plan has none of its own. */
const kindOf = (tool: string, summary: string) => {
  const { kind } = describeTool(tool, summary);
  return kind === "plan" ? "other" : kind;
};

const hhmm = (ms: number) => {
  const d = new Date(ms);
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
};
const base = (p: string | null | undefined) => (p ? p.split(/[\\/]/).filter(Boolean).pop() ?? p : "");
/** `@file` or `/skill` being typed at the end of the message; a path is neither. */
const MENTION = /(^|\s)(@\S*|\/[\w:.-]*)$/;

const QUOTA_COPY: Record<ClaudeQuotaStatus, string> = {
  credits_required: "Limit subskrypcji został wykorzystany. Zmień profil Claude lub model w selektorze albo spróbuj ponownie po odnowieniu.",
  cli_resumed: "Claude wznowił pracę po odnowieniu limitu subskrypcji.",
  reset_awaiting_user: "Limit subskrypcji został odnowiony — możesz kontynuować rozmowę.",
  wait_ended: "Zakończono oczekiwanie po limicie subskrypcji.",
};

const textOf = (blocks: Block[]) => blocks.filter((b) => b.kind === "text").map((b) => (b as { text: string }).text).join("\n\n");

interface PaneState {
  drafts: Record<string, string>;
  attachments: Record<string, PickedAttachment[]>;
  /** Conversations whose next message goes to a swarm. */
  swarm: Record<string, boolean>;
  menu: string;
  mcpRequest?: { operation?: McpOperation; invalid?: boolean };
  branches: string[];
  branchesLoading: boolean;
  listening: boolean;
  partialDraft: string;
  /** Files are held over the conversation. */
  dropping: boolean;
  secretOpen: boolean;
  secretInitName: string;
  secretInitValue: string;
  secretFromPaste: boolean;
  secretBusy: boolean;
  secretError: string;
  detectedSecret: DetectedSecret | null;
  draftSecrets: ChatSecretMeta[];
  sentSecrets: Record<number, ChatSecretMeta[]>;
  /** Screen + voice narration state ("Nagraj ekran i opowiedz"). */
  narrationPhase: "idle" | "pick" | "recording" | "preview";
  narrationLoading: boolean;
  narrationBusy: boolean;
  narrationError: string;
  narrationSources: NarrationSources | null;
  narrationLive: NarrationLiveStatus | null;
  narrationLiveWords: string[];
  narrationPartial: string;
  narrationLevel: number;
  narrationDraft: NarrationDraft | null;
  narrationTranscript: string;
  narrationFrames: NarrationFrame[];
  /** Files being read; each has an empty tile. */
  loading: number;
  /** The text that is being improved. Once the field says something else, its answer is of no use. */
  improving: string | null;
  /** Claude's commands; null until it has told them. */
  commands: SlashCommand[] | null;
  /** Name of the chosen line of the "/" list; the first one when it is not there. */
  chosen: string;
  /** Free height for the "/" list or the context panel. */
  room: number;
  tick: number;
  /** Number of latest turns rendered in DOM (prevents unbounded DOM/RAM growth on long chats). */
  visibleLimit: number;
  /** True when the reader scrolled up above the bottom of the log (shows the floating "Na dół" button). */
  away: boolean;
  /** Collapsed 1-line confirmation shown after answering an approval bar in this pane. */
  resolvedAsks: Record<string, { text: string; allow: boolean }>;
}

/** How long a message waits for its last dictated words, also when none are on the screen yet. */
const LAST_WORDS_MS = 1500;
const LAST_WORDS_UNSEEN_MS = 6000;
/** Initial turn window kept in the DOM for long conversations (older turns load on demand). */
export const INITIAL_VISIBLE_TURNS = 30;
const LOAD_MORE_TURNS = 30;
/** Drawn in the first frame of an opened conversation, and then in each next one until the initial window is full. */
const OPENING_TURNS = 8;

/** The field of the message grows by itself (rozmowa.css). */
const GROWS = typeof CSS !== "undefined" && !!CSS.supports?.("field-sizing", "content");

/** Rozmowa.dc.html conversation (history + composer) on a real chat thread. */
export class Component extends DCLogic<ChatPaneProps, PaneState> {
  private timer: number | undefined;
  private dictation: ChatDictation | undefined;
  /** Set while a message waits for the last dictated words. */
  private lastWords: number | undefined;
  /** The text that the height of the field was last set for. */
  private grownFor = "";
  private disposed = false;
  private field: HTMLTextAreaElement | null = null;
  private unregisterDrop?: () => void;
  private unregisterDraft?: () => void;
  private narrationUnsub?: () => void;
  /** The conversation whose draft the cursor is in. The browser leaves it before the first letter of a draft that came back. */
  private caretOf = "";
  /** The first focus in a conversation puts the cursor behind the draft. A click then moves it to its own place. */
  private onFieldFocus = () => {
    touchComposer(this.id);
    if (this.caretOf === this.id) return;
    this.caretOf = this.id;
    this.field?.setSelectionRange(this.field.value.length, this.field.value.length);
  };
  private setField = (el: HTMLTextAreaElement | null) => {
    this.unregisterDrop?.();
    this.field?.removeEventListener("focus", this.onFieldFocus);
    this.field = el;
    this.caretOf = "";
    el?.addEventListener("focus", this.onFieldFocus);
    const talk = this.talkEl();
    if (talk) this.unregisterDrop = registerFileDrop(talk, (paths) => this.read([], "drop", paths));
  };
  private historyEl: HTMLElement | null = null;
  private setHistory = (el: HTMLElement | null) => {
    if (this.historyEl === el) return;
    this.historyEl = el;
    this.syncScrollKeeper();
  };
  private turnsNode: HTMLElement | null = null;
  private setTurns = (el: HTMLElement | null) => {
    if (this.turnsNode === el) return;
    this.turnsNode = el;
    this.syncScrollKeeper();
  };
  private scrollKeeper: ScrollKeeper<HTMLElement> | null = null;
  private scrollDispose: (() => void) | null = null;
  private scrollBound: { history: HTMLElement; turns: HTMLElement } | null = null;
  private shrinkTimer: number | undefined;
  private openingFrame = 0;
  /** User turn ids sent now from this pane (or promoted from this pane's queue): only these animate in. */
  private sentHereIds = new Set<string>();
  private pendingLocalSend: { threadId: string; prevCount: number } | null = null;
  /** Snapshot of queued items in this pane so messages leaving the queue into the conversation glide in. */
  private prevQueueTexts = new Map<string, string>();
  private queueUnsub: (() => void) | null = null;
  private recentlyDequeuedTexts = new Set<string>();
  /** Live turns observed running in this pane, and those that just settled with motion active. */
  private runningTurnIds = new Set<string>();
  private settledLiveTurns = new Set<string>();
  /** Approval ids present on mount vs newly arrived live with motion active. */
  private seenAskIds = new Set<string>();
  private enteredAskIds = new Set<string>();
  private dismissedViolations = new Set<string>();
  /** Turns that are here, and those that came one at a time to a conversation already on the screen. */
  private knownTurnIds: Set<string> | null = null;
  private newTurnIds = new Set<string>();
  private allSelected = false;
  private selecting = false;
  private pendingSelectAll = false;
  /** Counts what was copied in Desk: a later copy is never replaced by an earlier one that was still loading. */
  private copies = 0;
  /** Files still being read: a message sent now waits for them. */
  private reading: Promise<void> | null = null;
  /** Claude is telling its commands. */
  private listing: Promise<void> | null = null;
  private dropTimer: number | undefined;
  /** The sent message that the arrow up put in the field. It counts only as long as nothing in the field has changed. */
  private recalled: { turnId: string; text: string; attachments: PickedAttachment[] } | null = null;
  /** Threads whose current draft arrived via voice dictation or programmatic insert without owner typing confirmation. */
  private untypedDrafts = new Set<string>();
  private flowCardsCache: {
    turns: ChatPaneProps["thread"]["chat"]["turns"];
    tile: string | null;
    project: string;
    artifacts: ChatPaneProps["artifacts"];
    flowCard: ChatPaneProps["flowCard"];
    artifactCard: ChatPaneProps["artifactCard"];
    value: Vals[][];
  } | null = null;
  private shownTurns: { from: unknown[]; turns: Vals[]; hiddenTurns: number; changesPane: ReactNode } | null = null;
  private consent: { from: ChatPaneProps; card: ReactNode } | null = null;
  private async rewrite() {
    const text = this.draft;
    if (!text.trim() || this.state.improving === text || !this.props.actions.improve) return;
    this.setState({ improving: text });
    try { await rewriteDraft(() => this.disposed ? "" : this.draft, (text) => {
      this.setDraft(text, { menu: "" });
      // The browser leaves the cursor, and so the view, at the end: a long text is read from its beginning.
      requestAnimationFrame(() => this.field?.scrollTo({ top: 0 }));
    }, this.props.actions.improve); }
    catch (e) { this.props.toast(String(e)); }
    finally { this.setState((s) => (s.improving === text ? { improving: null } : {})); }
  }

  constructor(props: ChatPaneProps) {
    super(props);
    const id = props.thread.meta.id;
    const draft = readDraft(id);
    this.state = {
      drafts: { [id]: draft.text },
      attachments: { [id]: draft.attachments },
      swarm: { [id]: !!draft.swarm },
      menu: "",
      branches: [],
      branchesLoading: false,
      listening: false,
      partialDraft: "",
      dropping: false,
      secretOpen: false,
      secretInitName: "",
      secretInitValue: "",
      secretFromPaste: false,
      secretBusy: false,
      secretError: "",
      detectedSecret: null,
      draftSecrets: [],
      sentSecrets: {},
      narrationPhase: "idle",
      narrationLoading: false,
      narrationBusy: false,
      narrationError: "",
      narrationSources: null,
      narrationLive: null,
      narrationLiveWords: [],
      narrationPartial: "",
      narrationLevel: 0,
      narrationDraft: null,
      narrationTranscript: "",
      narrationFrames: [],
      loading: 0,
      improving: null,
      commands: null,
      chosen: "",
      room: 0,
      tick: 0,
      visibleLimit: OPENING_TURNS,
      away: false,
      resolvedAsks: {},
    };
    const initialPending = props.thread.chat.pending?.id;
    if (initialPending) this.seenAskIds.add(initialPending);
    for (const t of props.thread.chat.turns) {
      if (t.role === "agent" && t.running) this.runningTurnIds.add(t.id);
    }
    this.snapshotQueue(props);
  }

  private snapshotQueue(props: ChatPaneProps = this.props) {
    const q = props.actions.queue;
    this.prevQueueTexts.clear();
    if (!q || typeof q.list !== "function") return;
    for (const m of q.list(props.thread.meta.id)) {
      if (m.mode !== "later") this.prevQueueTexts.set(m.id, m.text);
    }
  }

  private bindQueueWatcher() {
    this.queueUnsub?.();
    this.queueUnsub = null;
    const q = this.props.actions.queue;
    if (!q || typeof q.list !== "function" || typeof q.subscribe !== "function") return;
    this.snapshotQueue();
    this.queueUnsub = q.subscribe(() => {
      const next = new Map<string, string>();
      for (const m of q.list(this.id)) {
        if (m.mode !== "later") next.set(m.id, m.text);
      }
      for (const [id, text] of this.prevQueueTexts) {
        if (!next.has(id)) this.recentlyDequeuedTexts.add(text);
      }
      this.prevQueueTexts = next;
    });
  }

  private syncScrollKeeper() {
    if (this.scrollBound && (this.scrollBound.history !== this.historyEl || this.scrollBound.turns !== this.turnsNode)) {
      this.scrollDispose?.();
      this.scrollDispose = null;
      this.scrollKeeper = null;
      this.scrollBound = null;
    }
    if (!this.historyEl || !this.turnsNode || this.scrollBound) return;
    const attached = attachChatScroll(
      this.historyEl,
      this.turnsNode,
      (away) => {
        if (!this.disposed && this.state.away !== away) this.setState({ away });
      },
      () => this.maybeLoadOlder(),
    );
    this.scrollKeeper = attached.keeper;
    this.scrollDispose = attached.dispose;
    this.scrollBound = { history: this.historyEl, turns: this.turnsNode };
  }

  /** The end of the conversation shows at once. The turns above it come in the next frames, where nothing moves by them. */
  private fillWindow = () => {
    if (this.state.visibleLimit >= INITIAL_VISIBLE_TURNS) return;
    this.openingFrame = requestAnimationFrame(() => {
      if (this.state.visibleLimit >= INITIAL_VISIBLE_TURNS) return;
      const log = this.historyEl;
      // Short turns leave a part of the screen empty: then the whole window is needed before this frame is drawn.
      const short = !log || log.scrollHeight <= log.clientHeight * 1.5;
      // "Select all" may have asked for every turn meanwhile: that is never taken back.
      const more = () => this.setState((st) => ({ visibleLimit: Math.max(st.visibleLimit, short ? INITIAL_VISIBLE_TURNS : Math.min(INITIAL_VISIBLE_TURNS, st.visibleLimit + OPENING_TURNS)) }));
      if (short) flushSync(more);
      else more();
      this.fillWindow();
    });
  };

  private maybeLoadOlder() {
    // While the window fills by itself, its top is not where the person has scrolled to.
    if (this.disposed || this.state.visibleLimit < INITIAL_VISIBLE_TURNS) return;
    const total = this.props.thread.chat.turns.length;
    const startIdx = Math.max(0, total - this.state.visibleLimit);
    if (startIdx > 0) {
      this.setState((st) => ({ visibleLimit: st.visibleLimit + LOAD_MORE_TURNS }));
      if (startIdx <= LOAD_MORE_TURNS && this.props.hasMoreHistory && !this.props.loadingOlderHistory) {
        this.props.onLoadOlderHistory?.();
      }
    } else if (this.props.hasMoreHistory && !this.props.loadingOlderHistory) {
      this.props.onLoadOlderHistory?.();
    }
  }

  /** Smoothly shrinks a tall multi-line composer back to its base height right after sending. */
  private animateComposerShrink() {
    const el = this.field;
    if (!el || !isChatMotionActive(this.id)) return;
    const beforeH = el.getBoundingClientRect().height;
    const minH = parseFloat(window.getComputedStyle(el).minHeight) || 36;
    if (beforeH <= minH + 6) return;
    window.clearTimeout(this.shrinkTimer);
    el.style.height = `${beforeH}px`;
    el.classList.add("is-shrinking");
    requestAnimationFrame(() => {
      if (this.disposed || this.field !== el) return;
      el.style.height = `${minH}px`;
    });
    const finish = () => {
      window.clearTimeout(this.shrinkTimer);
      el.classList.remove("is-shrinking");
      el.style.height = "";
      this.grownFor = "";
      this.growField();
    };
    this.shrinkTimer = window.setTimeout(finish, MOTION_MS.enter + 40);
  }

  private resetThreadMotion(nextProps: ChatPaneProps) {
    this.sentHereIds.clear();
    this.pendingLocalSend = null;
    this.recentlyDequeuedTexts.clear();
    this.runningTurnIds.clear();
    this.settledLiveTurns.clear();
    this.seenAskIds.clear();
    this.enteredAskIds.clear();
    this.knownTurnIds = null;
    this.newTurnIds.clear();
    const pendId = nextProps.thread.chat.pending?.id;
    if (pendId) this.seenAskIds.add(pendId);
    for (const t of nextProps.thread.chat.turns) {
      if (t.role === "agent" && t.running) this.runningTurnIds.add(t.id);
    }
    this.scrollKeeper?.reset();
    if (this.historyEl) this.historyEl.scrollTop = 0;
    if (this.state.away || Object.keys(this.state.resolvedAsks).length) {
      this.setState({ away: false, resolvedAsks: {} });
    }
    this.bindQueueWatcher();
  }

  /** Tracks live transitions synchronously during render so entrances apply on the very first frame. */
  private syncLiveTransitions() {
    const curTurns = this.props.thread.chat.turns;
    const motion = isChatMotionActive(this.id);
    // Detect locally sent or queue-dispatched user turns (never remote/phone/history turns).
    if (this.pendingLocalSend && this.pendingLocalSend.threadId === this.id && curTurns.length > this.pendingLocalSend.prevCount) {
      for (let i = this.pendingLocalSend.prevCount; i < curTurns.length; i++) {
        const t = curTurns[i]!;
        if (t.role === "user") {
          if (motion) this.sentHereIds.add(t.id);
          this.pendingLocalSend = null;
          break;
        }
      }
    } else if (this.recentlyDequeuedTexts.size > 0) {
      for (let i = curTurns.length - 1; i >= 0; i--) {
        const t = curTurns[i]!;
        if (t.role === "user" && !this.sentHereIds.has(t.id) && this.recentlyDequeuedTexts.delete(t.text)) {
          if (motion) this.sentHereIds.add(t.id);
          break;
        }
      }
    }
    // A history that loads later brings many turns at once: those are only shown.
    if (curTurns.length !== this.knownTurnIds?.size) {
      const known = this.knownTurnIds;
      const fresh = known ? curTurns.filter((t) => !known.has(t.id)) : [];
      if (motion && fresh.length <= 2 && fresh.at(-1) === curTurns.at(-1)) for (const t of fresh) this.newTurnIds.add(t.id);
      this.knownTurnIds = new Set(curTurns.map((t) => t.id));
    }
    // Track live running -> finished turns so end meta actions settle smoothly once.
    for (const t of curTurns) {
      if (t.role !== "agent") continue;
      if (t.running) {
        this.runningTurnIds.add(t.id);
      } else if (this.runningTurnIds.delete(t.id) && motion) {
        this.settledLiveTurns.add(t.id);
      }
    }
    // Track newly appearing approval bars (never replay on old/switched threads).
    const pendId = this.props.thread.chat.pending?.id;
    if (pendId && !this.seenAskIds.has(pendId)) {
      this.seenAskIds.add(pendId);
      if (motion) this.enteredAskIds.add(pendId);
    }
  }

  /** What is written survives a switch to another conversation, which builds the composer anew. */
  setState(u: Parameters<DCLogic<ChatPaneProps, PaneState>["setState"]>[0]) {
    const { drafts, attachments, swarm } = this.state;
    super.setState(u);
    if (this.state.drafts !== drafts || this.state.attachments !== attachments || this.state.swarm !== swarm) {
      keepDraft(this.id, { text: this.draft, attachments: this.atts(), swarm: !!this.state.swarm[this.id] });
    }
  }

  private outside = (e: MouseEvent) => {
    if (this.state.menu && !(e.target as HTMLElement).closest?.("[data-popup]")) this.setState({ menu: "" });
  };
  /** Escape closes the open list and nothing else: the persistent mode and a mirrored terminal listen for it too. */
  private escape = (e: KeyboardEvent) => {
    const at = document.activeElement;
    const pane = this.field?.closest(".chat-appearance");
    // WebKit gives a clicked button no focus: it stays on the session around this chat, which would leave full screen.
    const mine = !at || at === document.body || (!!pane && (pane.contains(at) || at.contains(pane)));
    if (e.key !== "Escape" || !this.state.menu || !mine || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    if (this.state.menu === "mcp") this.field?.focus();
    this.setState({ menu: "" });
  };

  private talkEl(): HTMLElement | null {
    return this.field?.closest<HTMLElement>(".cx-talk") ?? null;
  }

  private turnsEl(): HTMLElement | null {
    return this.talkEl()?.querySelector<HTMLElement>(".turns") ?? null;
  }

  private clearAllSelected() {
    this.allSelected = false;
    this.pendingSelectAll = false;
    const turns = this.turnsEl();
    if (turns) delete turns.dataset.allSelected;
  }

  private agentSpeakerFallback(): string {
    const model = threadModel(this.props.thread.meta);
    const tileAgent = this.props.thread.meta.tileAgent;
    if (tileAgent === "gemini") return this.props.agyInstalled ? "Antigravity" : "Gemini";
    if (tileAgent === "agy" || tileAgent === "antigravity") return "Antigravity";
    return model.author;
  }

  private selectTurnsDom(): boolean {
    const talk = this.talkEl();
    const history = talk?.querySelector<HTMLElement>(".history");
    const turns = talk?.querySelector<HTMLElement>(".turns");
    if (!talk || !history || !turns || !this.props.thread.chat.turns.length) return false;
    turns.dataset.allSelected = "true";
    this.allSelected = true;
    this.selecting = true;
    try {
      if (this.field && document.activeElement === this.field) this.field.blur();
      history.focus({ preventScroll: true });
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(turns);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } finally {
      queueMicrotask(() => { this.selecting = false; });
    }
    return true;
  }

  private handleSelectAll(): boolean {
    const talk = this.talkEl();
    if (!chatOwnsSelectAll(talk)) return false;
    const active = document.activeElement;
    if (active === this.field && this.field) {
      if (shouldSelectComposerFirst(this.field)) {
        this.field.select();
        return true;
      }
    } else if (isTextField(active)) {
      return false;
    }
    const total = this.props.thread.chat.turns.length;
    if (!total) return true;
    if (this.state.visibleLimit < total) {
      this.pendingSelectAll = true;
      this.setState({ visibleLimit: total });
    }
    this.selectTurnsDom();
    return true;
  }

  private onSelectKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing) return;
    const talk = this.talkEl();
    if (!chatOwnsSelectAll(talk)) return;
    if (!isChatSelectAllKey(e, isTextField(document.activeElement))) return;
    // Held down it is still one press: it must not go on from the draft to the conversation.
    if (e.repeat || this.handleSelectAll()) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  private onSelectShortcut = (e: Event) => {
    if ((e as CustomEvent<string>).detail !== "selectAll" || e.defaultPrevented) return;
    if (this.handleSelectAll()) e.preventDefault();
  };

  private onPointerDown = (e: MouseEvent) => {
    if (this.allSelected && e.button === 0 && !e.ctrlKey) this.clearAllSelected();
  };

  private onSelectionChange = () => {
    if (this.selecting || !this.allSelected) return;
    const turns = this.turnsEl();
    const sel = window.getSelection();
    if (!turns || !sel || sel.isCollapsed || !sel.rangeCount || !turns.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      this.clearAllSelected();
    }
  };

  private onCopy = (e: ClipboardEvent) => {
    this.copies++;
    if (!this.allSelected) return;
    const turns = this.turnsEl();
    const sel = window.getSelection();
    if (!turns || !sel || sel.isCollapsed || !sel.rangeCount || !turns.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      this.clearAllSelected();
      return;
    }
    const labels = {
      userLabel: this.tr("Ty"),
      agentLabel: this.agentSpeakerFallback(),
      botName: this.props.botName,
      threadError: this.props.thread.chat.error,
    };
    const transcript = formatChatTranscript(this.props.thread.chat.turns, labels);
    if (!transcript) return;
    if (e.clipboardData) {
      e.clipboardData.setData("text/plain", transcript);
      e.preventDefault();
      e.stopPropagation();
    } else {
      e.preventDefault();
      void this.props.actions.copy?.(transcript);
    }
    if (this.props.hasMoreHistory) void this.copyWhole(labels);
  };

  /**
   * The event has to be answered at once, with what is loaded. The rest comes from the disk, and then the whole
   * conversation takes its place. The earlier messages are not drawn for that, so a long one does not stop the window.
   */
  private async copyWhole(labels: Parameters<typeof formatChatTranscript>[1]) {
    const { loadWholeHistory, actions, toast, thread } = this.props;
    const copied = this.copies;
    let count = thread.chat.turns.length;
    let whole = false;
    try {
      const all = await loadWholeHistory?.();
      if (copied !== this.copies) return;
      if (all && actions.copy && all.turns.length > count) {
        await actions.copy(formatChatTranscript(all.turns, labels));
        count = all.turns.length;
      }
      whole = !!all?.whole && count === all.turns.length;
    } catch (error) {
      console.warn("copy whole conversation", error);
    }
    toast(whole
      ? this.tr("Skopiowano całą rozmowę. Wiadomości: {n}.", { n: count })
      : this.tr("Skopiowano tylko część rozmowy. Wiadomości: {n}. Wcześniejszych nie udało się wczytać.", { n: count }));
  }

  private pickComputer(to: ComputerChoice) {
    const id = this.id;
    const draft = { text: this.draft, attachments: this.atts() };
    this.setState({ menu: "" });
    if (to.on) return;
    to.pick(draft);
    // Only an empty conversation goes there with its words; else they stay in this one.
    if (this.props.thread.chat.turns.length) return;
    this.setState((s) => ({ drafts: { ...s.drafts, [id]: "" }, attachments: { ...s.attachments, [id]: [] } }));
  }

  /** Lines sent here from a file go into the message that is being written. */
  private bindDraft() {
    this.unregisterDraft?.();
    this.unregisterDraft = registerComposer(this.id, (edit) => {
      this.untypedDrafts.add(this.id);
      this.setDraft(edit(this.draft));
    }, () => this.submit(false, true));
  }

  componentDidMount() {
    this.bindDraft();
    this.growField();
    this.syncScrollKeeper();
    this.bindQueueWatcher();
    this.disposed = false; // React mounts twice in development
    this.fillWindow();
    document.addEventListener("mousedown", this.outside);
    document.addEventListener("mousedown", this.onPointerDown, true);
    document.addEventListener("keydown", this.escape, true);
    document.addEventListener("keydown", this.onSelectKey, true);
    document.addEventListener("selectionchange", this.onSelectionChange);
    document.addEventListener("copy", this.onCopy, true);
    window.addEventListener("desk-shortcut", this.onSelectShortcut);
    this.timer = window.setInterval(() => {
      if (this.props.thread.chat.busy && !document.hidden) this.setState({ tick: Date.now() });
    }, 1000);
  }
  /** A web view without `field-sizing` keeps the field at two lines, so its height is set here. */
  private growField() {
    const el = this.field;
    if (!el || GROWS || el.value === this.grownFor) return;
    this.grownFor = el.value;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }
  componentWillUnmount() {
    flushDrafts();
    this.unregisterDraft?.();
    document.removeEventListener("mousedown", this.outside);
    document.removeEventListener("mousedown", this.onPointerDown, true);
    document.removeEventListener("keydown", this.escape, true);
    document.removeEventListener("keydown", this.onSelectKey, true);
    document.removeEventListener("selectionchange", this.onSelectionChange);
    document.removeEventListener("copy", this.onCopy, true);
    window.removeEventListener("desk-shortcut", this.onSelectShortcut);
    window.clearInterval(this.timer);
    window.clearTimeout(this.dropTimer);
    window.clearTimeout(this.shrinkTimer);
    cancelAnimationFrame(this.openingFrame);
    this.scrollDispose?.();
    this.scrollDispose = null;
    this.scrollKeeper = null;
    this.scrollBound = null;
    this.queueUnsub?.();
    this.queueUnsub = null;
    this.disposed = true;
    this.clearAllSelected();
    this.forgetLastWords();
    this.narrationUnsub?.();
    this.narrationUnsub = undefined;
    void this.dictation?.dispose();
  }
  componentDidUpdate(prev: ChatPaneProps) {
    this.growField();
    this.syncScrollKeeper();
    if (this.state.menu) fitMenu(this.field);
    if (prev.thread.meta.id !== this.props.thread.meta.id) {
      this.clearAllSelected();
      this.bindDraft();
      this.caretOf = "";
      if (this.field && document.activeElement === this.field) this.onFieldFocus();
      this.resetThreadMotion(this.props);
      if (this.state.visibleLimit !== INITIAL_VISIBLE_TURNS) {
        this.setState({ visibleLimit: INITIAL_VISIBLE_TURNS });
      }
      if (this.state.listening || this.state.partialDraft || this.lastWords !== undefined) {
        this.forgetLastWords();
        void this.dictation?.dispose();
        this.setState({ listening: false, partialDraft: "" });
      }
    } else {
      if (prev.actions.queue !== this.props.actions.queue) this.bindQueueWatcher();
      const prevTurns = prev.thread.chat.turns;
      const nextTurns = this.props.thread.chat.turns;
      if (prevTurns !== nextTurns && prevTurns.length > 0 && nextTurns.length > prevTurns.length) {
        const prevFirstId = prevTurns[0]!.id;
        const prepended = nextTurns.findIndex((turn) => turn.id === prevFirstId);
        // Only expand the rendered window when the top of `prevTurns` was already visible;
        // when scrolled at the bottom with hidden turns above, keep the viewport untouched.
        // Loaded for copying, they are not drawn: the button above the messages still shows them.
        if (prepended > 0 && !this.allSelected && this.state.visibleLimit >= prevTurns.length) {
          this.setState((st) => ({ visibleLimit: st.visibleLimit + prepended }));
        }
      }
    }
    if (this.pendingSelectAll) {
      this.pendingSelectAll = false;
      this.selectTurnsDom();
    }
    // The button that closed the pane is gone, and the focus with it: the keys of the chat would stop working.
    if (prev.changesOpen && !this.props.changesOpen && document.activeElement === document.body) this.field?.focus();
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
  /** Puts a message in the field as a quote, and the cursor under it. */
  private quote(text: string) {
    const quoted = text.split("\n").map((line) => "> " + line).join("\n") + "\n\n";
    this.setDraft(quoted);
    this.field?.focus();
    requestAnimationFrame(() => {
      if (this.field?.value === quoted) this.field.setSelectionRange(quoted.length, quoted.length);
    });
  }
  private atts() {
    return this.state.attachments[this.id] ?? [];
  }

  /** Reads pasted or dropped files and attaches them. */
  private read(files: File[], from: "paste" | "drop", paths?: string[]) {
    const { attachFiles } = this.props.actions;
    const count = paths?.length || files.length;
    if (!count || !attachFiles) return;
    if (this.props.peer?.noFiles) return this.props.toast(this.props.peer.noFiles);
    const now: Promise<void> = (this.reading ?? Promise.resolve())
      .then(() => paths ? attachFiles(files, from, paths) : attachFiles(files, from))
      .then((picked) => this.add(picked))
      .catch((e) => this.props.toast(String(e)))
      .finally(() => {
        if (this.reading === now) this.reading = null;
        this.setState((s) => ({ loading: s.loading - count }));
      });
    this.reading = now;
    this.setState((s) => ({ loading: s.loading + count }));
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

  /** The error of an answer in words, when Desk knows it; the raw words stay under them. */
  private failure(raw: string): { text: string; raw: string } {
    if (/^(?:Nie udało się automatycznie przełączyć|Desk próbował kolejnych|Auto nie ma teraz|Auto próbowało|Auto nie przełączyło|Limit konta przerwał pracę)/.test(raw.trim())) {
      return { text: raw, raw: "" };
    }
    const { kind, minutes } = humanError(raw);
    const serverErr = kind === "other" && raw.trim().length <= 400
      && /\b(?:500|502|503|504|529)\b|internal server error|bad gateway|service unavailable|overloaded|server_error|api_error/i.test(raw);
    const said = kind === "silent" ? this.tr("Model nie odpowiedział w {n} min. Wyślij wiadomość jeszcze raz albo wybierz inny model.", { n: minutes })
      : kind === "limit"
        ? this.props.autoSwitchAccounts === false
          ? this.tr("Konto wyczerpało limit. Automatyczne przełączanie jest wyłączone — wybierz inne konto lub model w selektorze albo włącz je w Konta i limity.")
          : this.tr("Konto wyczerpało limit. Poczekaj na odnowienie albo wybierz inne konto lub model.")
      : kind === "login" ? this.tr("Konto nie jest zalogowane. Zaloguj je w Ustawieniach i wyślij wiadomość jeszcze raz.")
      : serverErr ? this.tr("Serwer modelu nie odpowiada. To, co powstało do tej pory, zostaje.")
      : "";
    return said ? { text: said, raw } : { text: raw, raw: "" };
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
  /** Whether this thread's agent accepts mid-turn messages without interrupting (Claude headless). */
  private get canLiveSteer(): boolean {
    const { meta } = this.props.thread;
    return !meta.mirror && !meta.apiFallback && this.agent === "claude";
  }

  /** Claude has its commands everywhere but in "Tylko odczyt", where it runs without them. */
  private get hasCommands() {
    const { meta } = this.props.thread;
    return this.agent === "claude" && (meta.mirror || meta.perm !== "read");
  }

  private get canSwarm() {
    return !!this.props.swarms && canAskSwarm(this.props.thread.meta);
  }
  /** The next message goes to a swarm. */
  private get swarming() {
    return this.canSwarm && !!this.state.swarm[this.id];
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
      mcp: true,
      shell: !!actions.runShell,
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
  private pickCommand({ name, from, prefix }: CommandRow) {
    if (prefix === "!") {
      this.untypedDrafts.delete(this.id);
      this.setDraft("!", { menu: "" });
      this.field?.focus();
      return;
    }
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

  /** The files of the open "@" list and the chosen one. */
  private shownFiles(): { files: string[]; at: number } {
    const shell = !!this.props.actions.runShell && parseOwnerShell(this.draft).kind === "shell";
    const mention = this.state.menu === "plus" && !shell ? MENTION.exec(this.draft)?.[2] ?? "" : "";
    if (mention[0] !== "@") return { files: this.props.files.slice(0, 8), at: -1 };
    const q = mention.slice(1).toLowerCase();
    const files = this.props.files.filter((f) => f.toLowerCase().includes(q)).slice(0, 8);
    return { files, at: files.length ? Math.max(0, files.indexOf(this.state.chosen)) : -1 };
  }

  private pickFile(path: string) {
    this.insert("@" + path + " ");
  }

  /** Keys of the open "@" list, as of the "/" list. Without a file on it Enter sends the message. */
  private fileKey(e: KeyboardEvent): boolean {
    const { files, at } = this.shownFiles();
    if (at < 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step) this.setState({ chosen: files[(at + step + files.length) % files.length] });
    else if (e.key === "Tab" || e.key === "Enter") this.pickFile(files[at]);
    else return false;
    e.preventDefault();
    return true;
  }

  /** A message that waited goes back to the field, before what is written there. */
  private editQueued(m: QueuedMessage) {
    // Its images come first, so the ones already in the field get the following numbers.
    const own = renumberMarks(this.draft, (n) => n + m.attachments.filter(isImage).length);
    this.setState((s) => ({
      drafts: { ...s.drafts, [this.id]: [m.text, own].filter(Boolean).join("\n") },
      attachments: { ...s.attachments, [this.id]: [...m.attachments, ...this.atts()] },
      ...(m.swarm ? { swarm: { ...s.swarm, [this.id]: true } } : {}),
    }));
    this.field?.focus();
    // At its end, before what was written there already.
    requestAnimationFrame(() => {
      if (this.field?.value.startsWith(m.text)) this.field.setSelectionRange(m.text.length, m.text.length);
    });
  }

  /**
   * The arrow up in an empty field: the newest message that waits comes back to be changed, or else the last sent one.
   * The next arrows go through the sent ones, until the text is changed or the cursor moved. True: the key was for this.
   */
  private recallKey(e: KeyboardEvent): boolean {
    const up = e.key === "ArrowUp";
    if ((!up && e.key !== "ArrowDown") || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;
    const s = this.state;
    if (s.menu || s.listening || s.partialDraft || s.loading) return false;
    const { thread: { chat }, actions: { queue } } = this.props;
    const now = this.recalled;
    const browsing = !!now && (!!this.draft || !!this.atts().length) && this.draft === now.text && this.atts() === now.attachments;
    if (browsing) {
      const el = this.field;
      const atEnd = !el || (el.selectionStart === el.value.length && el.selectionEnd === el.value.length);
      if (!atEnd && !(up && el.selectionStart === 0 && el.selectionEnd === 0)) return false;
    } else {
      if (!up || this.draft || this.atts().length) return false;
      const id = this.id;
      const m = queue?.list(id).findLast((x) => x.mode !== "later" && x.state !== "running" && x.state !== "done");
      if (queue && m) {
        e.preventDefault();
        void queue.release(id, m.id).then((free) => {
          // In another conversation by now: it stays in its queue.
          if (free && !this.disposed && this.id === id && queue.take(id, m.id)) this.editQueued(m);
        });
        return true;
      }
    }
    const all = recallable(chat.turns);
    const at = browsing ? all.findIndex((t) => t.id === now.turnId) : all.length;
    if (at < 0 || (!up && at === all.length) || !all.length) return false;
    e.preventDefault();
    const turn = all[Math.max(0, at + (up ? -1 : 1))];
    const { text, attachments } = turn ? asDraft(turn) : { text: "", attachments: [] };
    this.recalled = turn ? { turnId: turn.id, text, attachments } : null;
    this.setState((st) => ({ drafts: { ...st.drafts, [this.id]: text }, attachments: { ...st.attachments, [this.id]: attachments } }));
    requestAnimationFrame(() => {
      const el = this.field;
      if (!el || el.value !== text) return;
      el.setSelectionRange(text.length, text.length);
      el.scrollTop = el.scrollHeight;
    });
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
    if (own === "mcp") {
      const operation = parseMcpOperation(cmd.args);
      this.setDraft("", {
        menu: "mcp", partialDraft: "",
        mcpRequest: { operation: operation ?? undefined, invalid: !!cmd.args && !operation },
      });
      return true;
    }
    if (own === "model") return done("", "model");
    if (own === "secret") {
      this.setDraft("", {
        menu: "",
        secretOpen: true,
        secretInitName: "",
        secretInitValue: "",
        secretFromPaste: false,
        secretError: "",
      });
      return true;
    }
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
  private deliver(text: string, attachments: PickedAttachment[], swarm = false, when: "now" | "after" = "now") {
    const { thread: { chat }, actions } = this.props;
    const how = swarm ? [true] as const : [] as const;
    keepSentImages(attachments);
    this.animateComposerShrink();
    if (chat.busy) {
      return when === "after"
        ? actions.enqueue?.(text, attachments, swarm ? true : undefined, "after")
        : actions.enqueue?.(text, attachments, ...how);
    }
    this.pendingLocalSend = { threadId: this.id, prevCount: chat.turns.length };
    if (this.scrollKeeper) {
      this.scrollKeeper.goToBottom(false);
    } else {
      const hist = this.field?.closest(".chat-appearance")?.querySelector<HTMLElement>(".history");
      if (hist) hist.scrollTop = 0;
    }
    const draftSecrets = this.state.draftSecrets;
    const secretIds = draftSecrets.length ? draftSecrets.map((sec) => sec.id) : undefined;
    if (draftSecrets.length) {
      const turnIdx = chat.turns.length;
      this.setState({
        draftSecrets: [],
        detectedSecret: null,
        sentSecrets: { ...this.state.sentSecrets, [turnIdx]: draftSecrets },
      });
    }
    if (secretIds) actions.send(text, attachments, swarm ? true : undefined, secretIds);
    else if (swarm) actions.send(text, attachments, true);
    else actions.send(text, attachments);
  }

  private narrationKey() {
    return isMac() ? "⌘⇧R" : "Ctrl+Shift+R";
  }

  private openNarrationPicker() {
    if (this.state.narrationPhase === "recording") return;
    this.setState({
      menu: "",
      narrationPhase: "pick",
      narrationError: "",
      narrationBusy: false,
    });
    void this.loadNarrationSources();
  }

  private async loadNarrationSources() {
    this.setState({ narrationLoading: true, narrationError: "" });
    try {
      const sources = await fetchNarrationSources();
      if (!this.disposed) this.setState({ narrationSources: sources, narrationLoading: false });
    } catch (err) {
      if (!this.disposed) this.setState({ narrationLoading: false, narrationError: String(err) });
    }
  }

  private async beginNarration(opts: { sourceId: string; sourceLabel: string; micId: string; maxFrames: number }) {
    this.setState({
      narrationBusy: true,
      narrationError: "",
      narrationLiveWords: [],
      narrationPartial: "",
      narrationLevel: 0,
    });
    this.narrationUnsub?.();
    this.narrationUnsub = listenNarrationEvents({
      onState: (status) => {
        if (this.disposed) return;
        if (status.stoppedReason === "locked") {
          this.narrationUnsub?.();
          this.narrationUnsub = undefined;
          this.setState({
            narrationPhase: "idle",
            narrationLive: null,
            narrationBusy: false,
          });
          return;
        }
        if (status.stoppedReason === "escape" && this.state.narrationPhase === "recording" && !this.state.narrationBusy) {
          void this.finishNarration(false);
          return;
        }
        if (status.active) {
          this.setState({ narrationLive: status });
        }
      },
      onPartial: (text) => {
        if (this.disposed || this.state.narrationPhase !== "recording") return;
        this.setState({ narrationPartial: text });
      },
      onFinal: (text) => {
        if (this.disposed) return;
        const clean = text.trim();
        if (!clean) return;
        if (this.state.narrationPhase === "recording") {
          this.setState((prev) => ({
            narrationLiveWords: [...prev.narrationLiveWords, clean],
            narrationPartial: "",
          }));
        } else if (this.state.narrationPhase === "preview") {
          this.setState((prev) => ({
            narrationTranscript: prev.narrationTranscript.includes(clean)
              ? prev.narrationTranscript
              : [prev.narrationTranscript.trim(), clean].filter(Boolean).join(" "),
          }));
        }
      },
      onLevel: (level) => {
        if (!this.disposed && this.state.narrationPhase === "recording") {
          this.setState({ narrationLevel: level });
        }
      },
      onVoiceError: (message) => {
        if (!this.disposed && this.state.narrationPhase === "recording") {
          this.props.toast(message);
        }
      },
    });
    try {
      const live = await startNarration(opts);
      if (this.disposed) return;
      this.setState({
        narrationPhase: "recording",
        narrationLive: live,
        narrationBusy: false,
      });
    } catch (err) {
      this.narrationUnsub?.();
      this.narrationUnsub = undefined;
      if (!this.disposed) {
        this.setState({ narrationBusy: false, narrationError: String(err) });
      }
    }
  }

  private async finishNarration(cancel: boolean) {
    if (this.state.narrationBusy) return;
    this.setState({ narrationBusy: true });
    try {
      const draft = await stopNarration(cancel);
      if (this.disposed) return;
      if (cancel) {
        this.narrationUnsub?.();
        this.narrationUnsub = undefined;
        this.setState({
          narrationPhase: "idle",
          narrationLive: null,
          narrationBusy: false,
          narrationLiveWords: [],
          narrationPartial: "",
          narrationLevel: 0,
        });
        return;
      }
      const spoken = [...this.state.narrationLiveWords, this.state.narrationPartial]
        .map((s) => s.trim())
        .filter(Boolean)
        .join(" ");
      this.setState({
        narrationPhase: "preview",
        narrationLive: null,
        narrationBusy: false,
        narrationDraft: draft,
        narrationFrames: draft.frames,
        narrationTranscript: spoken,
      });
    } catch (err) {
      if (!this.disposed) {
        this.setState({ narrationBusy: false });
        this.props.toast(String(err));
      }
    }
  }

  private sendNarration() {
    const draft = this.state.narrationDraft;
    if (!draft) return;
    const { text, attachments } = buildNarrationPackage({
      transcript: this.state.narrationTranscript,
      frames: this.state.narrationFrames,
      steps: draft.steps,
      sourceLabel: draft.sourceLabel,
      durationMs: draft.durationMs,
      waylandMode: draft.waylandMode,
      tr: (t, vars) => this.tr(t, vars),
    });
    this.narrationUnsub?.();
    this.narrationUnsub = undefined;
    this.setState({
      narrationPhase: "idle",
      narrationDraft: null,
      narrationTranscript: "",
      narrationFrames: [],
      narrationLiveWords: [],
      narrationPartial: "",
      narrationLevel: 0,
    });
    if (text || attachments.length) {
      this.deliver(text, attachments);
    }
  }

  /** Dictated text goes where the draft is; a message that waited for it goes out. */
  private heard(text: string) {
    this.untypedDrafts.add(this.id);
    const next = (this.draft.trimEnd() + " " + text).trim();
    this.setDraft(next, { partialDraft: "" });
    rememberDictatedField(this.field, text, next);
    if (this.lastWords !== undefined) this.sendHeard();
  }

  /** Sent while still dictating: the microphone goes off and the last words have a moment to come. */
  private awaitLastWords() {
    this.lastWords = window.setTimeout(() => this.sendHeard(), this.state.partialDraft.trim() ? LAST_WORDS_MS : LAST_WORDS_UNSEEN_MS);
    void this.dictation?.stop().catch((e) => this.props.toast(String(e)));
  }

  private forgetLastWords() {
    window.clearTimeout(this.lastWords);
    this.lastWords = undefined;
  }

  private sendHeard() {
    this.forgetLastWords();
    this.submit(false, true);
  }

  private submit(asked = false, heard = false, when: "now" | "after" = "now") {
    const { thread: { meta, chat }, actions } = this.props;
    if (this.state.listening && this.dictation && !heard && this.lastWords === undefined) return this.awaitLastWords();
    // Pressed again, it does not wait any more.
    this.forgetLastWords();
    if (this.reading) return void this.reading.then(() => this.submit(asked, heard, when));
    const rawDraft = this.state.partialDraft
      ? [this.draft.trimEnd(), this.state.partialDraft.trim()].filter(Boolean).join(" ")
      : this.draft;
    const atts = this.atts();
    const canShell = Boolean(actions.runShell) && !heard && !this.state.listening && !this.state.partialDraft && !this.untypedDrafts.has(this.id);
    const parsedShell = canShell ? parseOwnerShell(rawDraft) : { kind: "normal" as const };
    if (parsedShell.kind === "shell") {
      if (!parsedShell.command) return;
      if (this.props.blocked) return this.props.toast(this.props.blocked);
      this.animateComposerShrink();
      this.setState((s) => ({
        drafts: { ...s.drafts, [this.id]: "" },
        menu: "",
        partialDraft: "",
      }));
      this.field?.focus();
      void actions.runShell!(parsedShell.command).catch((e) => this.props.toast(String(e)));
      return;
    }
    const combined = (parsedShell.kind === "escaped" ? parsedShell.text : rawDraft).trim();
    if (this.command(combined, atts.length > 0, asked)) return;
    if ((!combined && !atts.length) || meta.mcpChanging || (chat.busy && !actions.queue)) return;
    if (this.props.blocked) return this.props.toast(this.props.blocked);
    // Words that come later would land in the next message.
    if (this.state.listening || this.state.partialDraft || heard) void this.dictation?.dispose();
    this.untypedDrafts.delete(this.id);
    // An agent takes a command only alone, without what Desk adds: the swarm waits for the next message.
    const command = this.swarming ? parseCommand(combined) : null;
    const swarm = this.swarming && !command;
    if (command) this.props.toast(this.tr("„/{name}” poszło bez roju. Rój czeka na następną wiadomość.", { name: command.name }));
    this.deliver(combined, atts, swarm, when);
    this.setState((s) => ({
      ...(swarm ? { swarm: { ...s.swarm, [this.id]: false } } : {}),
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

  /** Remarks on the changes of files go into the message that is being written. */
  private addRemarks = (text: string) => {
    this.setDraft([this.draft.trimEnd(), text].filter(Boolean).join("\n\n"));
    this.field?.focus();
  };

  private async copy(text: string): Promise<boolean> {
    try {
      if (!this.props.actions.copy) return false;
      await this.props.actions.copy(text);
      this.props.toast(this.tr("Skopiowano"));
      return true;
    } catch (e) {
      this.props.toast(String(e));
      return false;
    }
  }

  private turnVals(t: AgentTurn, last: boolean, fallbackAvatar: string, fallbackModel: string, thinkLabel: string, who: string, flowCards: Vals[]): Vals {
    const s = this.state;
    const { thread, actions } = this.props;
    const text = textOf(t.blocks);
    const usage = thread.meta.mirror && t.usage;
    const tokens = usage ? this.tr("Tokeny wejścia {input} · wyjścia {output}", { input: usage.inputTokens, output: usage.outputTokens }) : "";
    const running = t.running;
    const elapsed = (running ? Date.now() : t.endedAt ?? t.at) - t.at;
    const pend = thread.chat.pending;
    const ask = last && running && !!pend && !isQuestionTool(pend.tool);
    const sameAsError = !!t.error && !!text && text.trim() === t.error.trim();
    const hasText = !!text && !sameAsError;
    const lastBlock = t.blocks.at(-1);
    // Nothing to say while the person has to answer, or while the line of the compaction says it.
    const live = running && !(last && pend) && !(lastBlock?.kind === "compaction" && lastBlock.state === "running");
    const showMetaActions = !running && (!!t.error || t.blocks.some((b) => b.kind !== "compaction"));
    const copyText = text || t.error || "";
    const turnProg = t.program ?? (t.agent === "gemini" && this.props.agyInstalled ? "agy" : undefined);
    const turnAvatar = this.props.botAvatar || (t.agent ? brandAvatarId(t.agent, turnProg) : fallbackAvatar);
    const turnModel = this.props.botName || t.model || fallbackModel;
    const view = this.props.view ?? "normal";
    const thinking = live && (!lastBlock || lastBlock.kind === "thinking");
    const avatarState = mapAvatarState({ error: t.error, waitingForApproval: ask, status: thinking ? "thinking" : undefined, working: running });
    const working = live && !!lastBlock && lastBlock.kind !== "thinking";
    const workStatus = thinking
      ? createElement(WorkStatusLine, {
          chatId: thread.meta.id,
          agent: turnAvatar,
          avatarState,
          running,
          label: thinkLabel,
        })
      : working
        ? createElement(WorkStatusLine, {
            chatId: thread.meta.id,
            agent: turnAvatar,
            avatarState,
            running,
            label: this.tr("Pracuje"),
            elapsedMs: elapsed,
            showElapsed: true,
          })
        : null;
    const resolved = !ask ? s.resolvedAsks[t.id] : undefined;
    const metaEnter = this.settledLiveTurns.has(t.id);
    const agentColor = (t.agent ?? this.agent ?? "").toLowerCase();
    // Show "Zapisz jako powtórkę" ONLY on the latest completed, non-errored, non-interrupted turn with mutating browser work.
    const browserReplayCard =
      last && !running && !t.error && !t.interrupted && hasSuccessfulBrowserWork(t.blocks)
        ? createElement(AgentBrowserSaveCard, {
            key: `replay-${t.id}`,
            chatId: thread.meta.id,
            agent: t.agent,
            tr: (phrase: string) => this.tr(phrase),
            toast: this.props.toast,
          })
        : null;
    return {
      key: t.id,
      agentTurnClass: this.newTurnIds.has(t.id) ? "agent-turn is-new" : "agent-turn",
      agentTurn: true, user: false, running, at: t.at, time: hhmm(t.at),
      agent: turnAvatar,
      agentColor,
      model: turnModel,
      hasModelTag: Boolean(turnModel),
      avatarState,
      thinking,
      working,
      workStatus,
      workLabel: this.tr("Pracuje · {t}", { t: workedLabel(elapsed) }),
      durationLabel: elapsed >= 1000 ? this.tr("Pracował {t}", { t: workedLabel(elapsed) }) : "",
      hasText,
      showMetaActions,
      hasFoot: Boolean(workStatus || showMetaActions),
      metaActionsClass: metaEnter ? "msg-actions is-agent is-enter" : "msg-actions is-agent",
      hasCopy: !!copyText,
      parts: t.blocks.length
        ? createElement(AnswerParts, {
            chatId: thread.meta.id, turnId: t.id, blocks: t.blocks, view, root: thread.meta.cwd, running, noText: sameAsError,
            at: running ? undefined : t.endedAt ?? t.seen ?? t.at,
            stale: !last,
            agent: turnAvatar, agentName: turnModel, who, since: t.at, waits: last && running && !!pend,
          })
        : null,
      copyButton: copyText ? createElement(CopyButton, { onCopy: () => this.copy(copyText) }) : null,
      quote: () => this.quote(copyText),
      fork: () => this.props.actions.fork?.(t.id),
      noFork: !this.props.actions.fork,
      forkTitle: this.props.peer?.only ?? this.tr("Nowa rozmowa stąd"),
      usage: usage && usage.costUsd ? tokens + " · $" + usage.costUsd : tokens,
      asked: resolved ? createElement(ConsentAnswer, { allowed: resolved.allow, text: resolved.text }) : null,
      browserReplayCard,
      interrupted: t.interrupted, error: !!t.error, errorText: this.failure(t.error ?? "").text, errorRaw: this.failure(t.error ?? "").raw,
      flowCards,
    };
  }

  /** The request the agent waits with, over the message field. Typing does not make it anew. */
  private consentCard(who: string, turnId: string | undefined): ReactNode {
    if (this.consent?.from === this.props) return this.consent.card;
    const { thread, actions } = this.props;
    const pend = thread.chat.pending;
    // A question has its own form: a yes here would close it without an answer.
    if (!pend || isQuestionTool(pend.tool)) {
      const violations = (thread.chat.ruleViolations ?? []).filter((v) => !this.dismissedViolations.has(`${turnId ?? ""}:${v.ruleId}`));
      if (!pend && violations.length > 0) {
        const v = violations[0];
        const key = `${turnId ?? ""}:${v.ruleId}`;
        const card = createElement(RuleViolationCard, {
          key,
          violation: v,
          agentName: who,
          onAskFix: (files, ruleName) => {
            this.dismissedViolations.add(key);
            this.consent = null;
            this.setState({});
            actions.send(`Cofnij zmiany naruszające zakaz projektu „${ruleName}” w plikach: ${files.join(", ")}.`, []);
          },
          onOpenDiff: () => actions.openReview?.(),
          onAllowOnce: () => {
            this.dismissedViolations.add(key);
            this.consent = null;
            this.setState({});
          },
        });
        this.consent = { from: this.props, card };
        return card;
      }
      this.consent = { from: this.props, card: null };
      return null;
    }
    const tr = (text: string) => this.tr(text);
    const request = approvalSummary(pend.tool, pend.summary, tr);
    const brake = pend.brake ?? [];
    const answer = (allow: boolean, always: boolean, click: ReactMouseEvent) => {
      const what = answeredWhat(pend, tr);
      const said = allow ? (always ? this.tr("Zezwolono zawsze") : this.tr("Zezwolono")) : this.tr("Odrzucono");
      if (turnId) this.setState((prev) => ({ resolvedAsks: { ...prev.resolvedAsks, [turnId]: { text: `${said}: ${what}`, allow } } }));
      actions.answer(pend.id, allow, always);
      // WebKit gives the focus of a clicked button to what is around it and can hold it, here the whole screen. So only a
      // field where somebody writes counts as taken. A press of a key (no `detail`) leaves the keyboard where it is.
      if (click.detail && !document.activeElement?.matches("input, textarea, select, [contenteditable]:not([contenteditable=false])")) this.field?.focus();
    };
    const card = createElement(ConsentCard, {
      // Whether the file is there already is not looked up: the agent chose the path and nobody has agreed yet. On Windows
      // a look at `\\host\share`, also through a link in the project, would already connect to that computer.
      note: writesWholeFile(pend.tool) && createElement("span", { className: "kw-replaces" }, tr("Może zastąpić cały plik")),
      key: pend.id, who, kind: pend.tool === "commandExecution" ? "shell" : pend.tool === "fileChange" ? "edit" : kindOf(pend.tool, pend.summary), change: brake.length ? null : askedChange(pend.tool, pend.summary), title: askTitle(pend, tr), place: this.props.peer ? [this.props.peer.name, pend.cwd].filter(Boolean).join(" · ") : pend.cwd, disabled: !!this.props.peer?.off || !!this.props.peer?.noConsents, why: this.props.peer?.noConsents, request, raw: pend.summary, rawOpen: askNeedsRaw(pend.tool, pend.summary), brake,
      always: pend.alwaysRule ? alwaysText(pend.alwaysRule, tr) : undefined, enter: this.enteredAskIds.has(pend.id),
      onAllow: (e) => answer(true, false, e), onAlways: (e) => answer(true, true, e), onDeny: (e) => answer(false, false, e), onReview: actions.openReview,
    });
    this.consent = { from: this.props, card };
    return card;
  }

  /** Workflows and artifacts saved in each turn: only the newest version of one is a card, the earlier ones are a line. */
  private flowCards(): Vals[][] {
    const { meta, chat } = this.props.thread;
    const project = meta.projectPath ?? meta.cwd;
    const cache = this.flowCardsCache;
    if (
      cache &&
      cache.turns === chat.turns &&
      cache.tile === meta.tile &&
      cache.project === project &&
      cache.artifacts === this.props.artifacts &&
      cache.flowCard === this.props.flowCard &&
      cache.artifactCard === this.props.artifactCard
    ) {
      return cache.value;
    }
    const drafts = chat.turns.map((t) => (t.role === "agent" ? draftsIn(t.blocks, project) : []));
    const newest = new Map(drafts.flat().map((d) => [flowKey(d), d]));
    const saved = artifactsOf(chat.turns, meta.tile, this.props.artifacts ?? []);
    const last = new Map(saved.flat().map((a) => [a.id, a]));
    const value = drafts.map((list, i) => [
      ...list.map((d) => {
        const full = newest.get(flowKey(d)) === d;
        return { full, old: !full, card: full ? this.props.flowCard?.(d) : null };
      }),
      ...saved[i].map((a) => {
        const full = last.get(a.id) === a;
        return { full, old: !full, card: full ? this.props.artifactCard?.(a.id) : null };
      }),
    ]);
    this.flowCardsCache = {
      turns: chat.turns,
      tile: meta.tile,
      project,
      artifacts: this.props.artifacts,
      flowCard: this.props.flowCard,
      artifactCard: this.props.artifactCard,
      value,
    };
    return value;
  }

  /** The messages in the window of the conversation. All they depend on is in `from` in `renderVals`. */
  private listTurns(lastAgent: Turn | undefined, avatar: string, modelName: string, thinkLabel: string, who: string): { turns: Vals[]; hiddenTurns: number; changesPane: ReactNode } {
    const { thread: { meta, chat }, actions } = this.props;
    const s = this.state;
    const flowCards = this.flowCards();
    const events = [...(this.props.events ?? [])];
    const focusEvent = this.props.focusRun ? events.find((event) => event.id === this.props.focusRun!.id) : undefined;
    const eventsBefore = (at: number): Vals[] => {
      const next = events.findIndex((e) => e.at >= at);
      return events.splice(0, next < 0 ? events.length : next).map((e) => ({ key: `ev:${e.id}`, user: false, agentTurn: false, event: true, at: e.at, card: e.card }));
    };
    let startIdx = Math.max(0, chat.turns.length - s.visibleLimit);
    if (focusEvent && startIdx > 0 && focusEvent.at < chat.turns[startIdx]!.at) {
      const afterFocus = chat.turns.findIndex((turn) => turn.at > focusEvent.at);
      startIdx = afterFocus <= 0 ? 0 : Math.min(startIdx, afterFocus - 1);
    }
    if (startIdx > 0 && chat.turns[startIdx]) {
      // Older side-events before the visible turn window stay hidden until earlier turns are expanded.
      eventsBefore(chat.turns[startIdx]!.at);
    }
    this.syncLiveTransitions();
    const turns: Vals[] = chat.turns.slice(startIdx).flatMap((t, offset) => {
      const i = startIdx + offset;
      return [
        ...eventsBefore(t.at),
        t.role === "shell"
          ? {
              key: t.id,
              user: false,
              agentTurn: false,
              event: true,
              at: t.at,
              card: createElement(OwnerShellCard, {
                turn: t,
                chatId: meta.id,
                onStop: actions.stopShell ? () => void actions.stopShell!(t.id) : undefined,
              }),
            }
          : t.role === "user"
            ? (() => {
                const files = t.attachments.filter((p) => !previewOf(p)).map(base);
                return {
                  key: t.id,
                  user: true,
                  agentTurn: false,
                  userTurnClass: this.sentHereIds.has(t.id) ? "user-turn stack is-sent" : this.newTurnIds.has(t.id) ? "user-turn stack is-new" : "user-turn stack",
                  agentColor: (this.agent ?? "").toLowerCase(),
                  at: t.at,
                  text: t.text,
                  textSlot: t.text ? createElement(UserMessageText, { text: t.text }) : null,
                  hasText: !!t.text,
                  files,
                  hasFiles: files.length > 0,
                  secretPills: (() => {
                    const list = s.sentSecrets[i];
                    if (!list?.length) return null;
                    return createElement(
                      "div",
                      { className: "sent-files" },
                      list.map((sec) =>
                        createElement(SecretPill, {
                          key: sec.id,
                          secret: sec,
                          mode: "sent",
                          state: sec.revoked ? "revoked" : Date.now() >= sec.expiresAtMs ? "expired" : "active",
                          tr: (txt: string) => this.tr(txt),
                          onRemove: (id: string) => {
                            void revokeChatSecret(id)
                              .then((updated) => {
                                const cur = this.state.sentSecrets[i] ?? [];
                                this.setState({
                                  sentSecrets: {
                                    ...this.state.sentSecrets,
                                    [i]: cur.map((item) => (item.id === id ? updated : item)),
                                  },
                                });
                              })
                              .catch((err) => this.props.toast(String(err)));
                          },
                        }),
                      ),
                    );
                  })(),
                  images: t.attachments.filter(previewOf).map((p) => ({ name: base(p), src: previewOf(p) })),
                  hasImages: t.attachments.some(previewOf),
                  during: !!t.during,
                  time: hhmm(t.at),
                  copyButton: createElement(CopyButton, { onCopy: () => this.copy(t.text) }),
                  quote: () => this.quote(t.text),
                };
              })()
            : this.turnVals(t, t === lastAgent, avatar, modelName, thinkLabel, who, flowCards[i]),
      ];
    });
    turns.push(...eventsBefore(Infinity));
    const changesPane = this.props.changesOpen
      ? createElement(ChangesPane, { chatId: meta.id, turns: chat.turns, root: meta.cwd, onRemarks: this.addRemarks })
      : null;
    return { turns, hiddenTurns: startIdx, changesPane };
  }

  renderVals(): Vals {
    const { thread, skills, mcp, projects, cleanDir, branch, actions } = this.props;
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
    const priced = pricedModel(thread);
    const effortName = meta.mirror
      ? CHAT_EFFORTS.find((_, i) => effortArg("claude", i) === meta.mirrorEffort) ?? mirrorEffortNames[meta.mirrorEffort ?? ""] ?? meta.mirrorEffort ?? "Wysiłek z terminala"
      : meta.selectedModel?.effort ? effortLabel(meta.selectedModel.effort) : CHAT_EFFORTS[meta.effort];
    const tileAgent = meta.tileAgent;
    const claudeMirror = meta.mirror && (tileAgent ?? model.agent) === "claude";
    const effectiveProgram = meta.selectedModel?.program ?? (model.agent === "gemini" && this.props.agyInstalled ? "agy" : undefined);
    const author = tileAgent === "gemini" ? (this.props.agyInstalled ? "Antigravity" : "Gemini") : tileAgent === "agy" || tileAgent === "antigravity" ? "Antigravity" : model.author;
    const perm = CHAT_PERMS.find((p) => p.id === meta.perm) ?? CHAT_PERMS[2];
    // Until "Auto" has chosen, it may be an agent without the brake.
    const braked = !(meta.autoModel && !meta.autoDecision) && !!this.props.brakedAgents?.includes(model.agent);
    const lastAgent = [...chat.turns].reverse().find((t) => t.role === "agent");
    const rawBrand = meta.autoModel && !meta.autoDecision
      ? "auto"
      : brandAvatarId(tileAgent || model.agent, effectiveProgram);
    const displayAvatar = this.props.botAvatar || rawBrand;
    const displayName = this.props.botName || author;
    const displaySub = this.props.botName ? this.props.botName : (meta.mirror && !claudeMirror ? "" : modelName);
    // Typing changes nothing here: the messages stay as they were drawn.
    const from = [this.props, chat.turns, s.visibleLimit, s.resolvedAsks, s.tick];
    if (!this.shownTurns || from.some((x, i) => x !== this.shownTurns!.from[i])) {
      const thinkLabel = this.tr("{who} myśli…", { who: this.props.botName || (tileAgent ? author : model.short) });
      this.shownTurns = { from, ...this.listTurns(lastAgent, displayAvatar, displaySub, thinkLabel, displayName) };
    }
    const { turns, hiddenTurns, changesPane } = this.shownTurns;
    const draft = this.draft;
    const partial = s.partialDraft.trim();
    const displayDraft = partial
      ? (draft.trimEnd() ? `${draft.trimEnd()} ${partial}` : partial)
      : draft;
    const mention = MENTION.exec(draft)?.[2] ?? "";
    const q = mention.slice(1).toLowerCase();
    const { files: fileList, at: fileAt } = this.shownFiles();
    const filesId = `cx-files-${meta.id}`;
    const skillList = (mention[0] === "/" ? skills.filter((f) => f.toLowerCase().includes(q)) : skills).slice(0, 6);
    const atts = this.atts();
    const queueing = chat.busy && !!actions.queue && (!!displayDraft.trim() || atts.length > 0);
    const liveSteer = this.canLiveSteer;
    const improving = s.improving !== null && s.improving === this.draft;
    const light = lightState({
      live: actions.liveActive ? actions.liveState : null, dictating: s.listening, improving, busy: chat.busy, waits: !!chat.pending,
      ready: !!displayDraft.trim() || atts.length > 0,
    });
    const atWork = light === "working" && lastAgent?.role === "agent" && lastAgent.running ? lastAgent : null;
    const pct = contextPercent(chat.usage);
    const limit = chat.usage?.contextLimit ?? 200_000;
    const stampTime = chat.turns[0] ? hhmm(chat.turns[0].at) : "";
    const menu = (name: string) => () => this.setState({ menu: s.menu === name ? "" : name });
    /** What to say about a change that a working agent does not follow at once. */
    const appliesText = () => {
      switch (actions.changeApplies?.(meta)) {
        case "turn": return this.tr("Zapisane. Zadziała, gdy agent skończy to, co robi teraz.");
        case "step": return this.tr("Zapisane. Nowy model zadziała od następnego kroku.");
        case "message": return this.tr("Zapisane. Nowy wysiłek zadziała od następnej wiadomości.");
        case "stepAndMessage": return this.tr("Zapisane. Nowy model zadziała od następnego kroku, a wysiłek od następnej wiadomości.");
        default: return "";
      }
    };
    const set = async (
      patch: Partial<Pick<ThreadMeta, "modelIdx" | "acpModel" | "effort" | "perm" | "selectedModel" | "autoModel" | "managerMode" | "availableAgents" | "account" | "fastMode" | "ultracode" | "disabledMcp">>,
      msg?: string,
      keepMenu = false,
    ) => {
      if (!keepMenu) this.setState({ menu: "" });
      const done = await actions.configure(patch);
      if (done !== true) return this.props.toast(done || this.tr("Tej zmiany nie da się zrobić w tej rozmowie."));
      const text = appliesText() || msg;
      if (text) this.props.toast(text);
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
    const folderFixed = !!this.props.botName || !!meta.tile || chat.turns.length > 0;

    const allAccounts = this.props.accounts ?? this.props.claudeAccounts ?? [];
    const agentAccounts = effectiveProgram === "agy" ? [] : allAccounts.filter((a) => a.agent === model.agent);
    const activeProfileAcc = !meta.autoModel && agentAccounts.length >= 2 && meta.account
      ? agentAccounts.find((a) => a.id === meta.account && !a.isDefault)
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
    const submittingMcp = /^\/mcp(?:\s|$)/.test(displayDraft.trim());
    const shellParsed = actions.runShell && !s.listening && !partial && !this.untypedDrafts.has(this.id)
      ? parseOwnerShell(draft)
      : { kind: "normal" as const };
    const shellMode = shellParsed.kind === "shell";
    const shellCommand = shellMode ? shellParsed.command : "";
    const canCondense = this.ownCommands().some((c) => c.name === "compact");
    const swarming = this.swarming;
    const sendQueues = queueing && !liveSteer && !s.listening && !shellMode && !submittingMcp;

    const originText = meta.projectName
      ? (branch ? this.tr("Start w {proj} · {branch}", { proj: meta.projectName, branch }) : this.tr("Start w {proj}", { proj: meta.projectName }))
      : this.tr("Dziś, {t}", { t: stampTime });

    return {
      greeting: owner ? this.tr("Od czego zaczynamy, {name}?", { name: owner }) : this.tr("Od czego zaczynamy?"),
      hasTurns: chat.turns.length > 0,
      stamp: originText,
      empty: !turns.length,
      agent: displayAvatar,
      name: displayName,
      model: displaySub,
      showManagerTag: !!meta.managerMode,
      profileBadge: activeProfileAcc?.name ?? "",
      hasProfileBadge: Boolean(activeProfileAcc),
      thinkLabel: this.tr("{who} myśli…", { who: this.props.botName || (tileAgent ? author : model.short) }),
      suggestPlan: () => this.insert(this.tr("Ułóż plan pracy na dziś.") + " "),
      suggestTest: () => this.insert(this.tr("Zaproponuj testy dla") + " "),
      hasOlderTurns: hiddenTurns > 0 || Boolean(this.props.hasMoreHistory),
      olderTurnsLabel: this.props.loadingOlderHistory
        ? this.tr("Wczytuję wcześniejsze wiadomości…")
        : hiddenTurns + (this.props.moreHistoryCount ?? 0) > 0
          ? this.tr("Pokaż wcześniejsze wiadomości ({n})", { n: hiddenTurns + (this.props.moreHistoryCount ?? 0) })
          : this.tr("Pokaż wcześniejsze wiadomości"),
      showOlderTurns: () => this.maybeLoadOlder(),
      historyRef: this.setHistory,
      turnsRef: this.setTurns,
      showScrollDown: s.away ? "true" : "false",
      scrollDownTabIndex: s.away ? 0 : -1,
      scrollDownHidden: s.away ? "false" : "true",
      scrollDownLabel: this.tr("Przewiń na dół rozmowy"),
      scrollDownText: this.tr("Na dół"),
      scrollToBottom: () => {
        const smooth = isChatMotionActive(this.id);
        this.scrollKeeper?.goToBottom(smooth);
        if (this.historyEl) {
          if (smooth && typeof this.historyEl.scrollTo === "function") {
            this.historyEl.scrollTo({ top: 0, behavior: "smooth" });
          } else {
            this.historyEl.scrollTop = 0;
          }
        }
      },
      turns,
      chatError: !!chat.error && !(lastAgent && lastAgent.error),
      chatErrorText: this.failure(chat.error ?? "").text,
      chatErrorRaw: this.failure(chat.error ?? "").raw,
      quotaNotice,
      hasOpenAccounts: Boolean(actions.openAccounts),
      openAccounts: () => actions.openAccounts?.(),
      persistentBar: this.props.persistentBar ?? null,
      liveNotice: this.props.liveNotice ?? null,
      hasPersistentToggle: !meta.mirror && Boolean(actions.togglePersistent || this.props.peer),
      // They stay in their place and say why they do nothing.
      toolsOff: !!this.props.peer,
      persistentTitle: this.props.peer?.only ?? this.tr("Tryb wytrwały — dodatek działający z każdym modelem"),
      swarmTitle: this.props.peer?.only ?? this.tr("Rój: kilku agentów robi to zadanie naraz"),
      persistentActive,
      togglePersistent: () => actions.togglePersistent?.(),
      hasSwarmToggle: this.canSwarm || !!this.props.peer,
      swarmActive: swarming,
      toggleSwarm: () => {
        this.setState((st) => ({ swarm: { ...st.swarm, [this.id]: !swarming } }));
        this.field?.focus();
      },
      // A command of the shell runs without the agent, so then its own line stands there.
      swarmMode: swarming && !shellMode,
      // composer
      draft: displayDraft,
      streamingDraft: Boolean(partial),
      shellMode,
      shellModeLabel: this.tr("Polecenie powłoki · wykona się lokalnie, bez agenta"),
      shellModeCwd: meta.projectName || base(meta.cwd || cleanDir),
      promptHint: s.listening
        ? this.tr("Mów teraz — słowa pojawią się tutaj…")
        : chat.busy && actions.queue
          ? liveSteer
            ? this.tr("Napisz polecenie — Enter wyśle od razu")
            : this.tr("Dopisz coś — Enter doda do kolejki")
        : actions.runShell
          ? this.tr("Zapytaj o cokolwiek, @ plik, / polecenie albo ! w powłoce")
          : this.tr("Zapytaj o cokolwiek, @ plik albo / polecenie"),
      typeDraft: (e: { target: { value: string } }) => {
        const v = e.target.value;
        this.untypedDrafts.delete(this.id);
        // In a command of the shell "@host" and "/tmp" are its own words, and Enter runs exactly what is written.
        const shell = !!actions.runShell && parseOwnerShell(v).kind === "shell";
        const typing = typedCommand(v) !== null ? "cmds" : !shell && MENTION.test(v) ? "plus" : "";
        this.setDraft(v, { partialDraft: "", chosen: "", menu: typing || (s.menu === "plus" || s.menu === "cmds" ? "" : s.menu) });
        if (typing !== "cmds" || s.menu === "cmds") return;
        this.setState({ room: roomOver(this.field?.closest(".composer")) });
        void this.listCommands();
      },
      composerKey: (e: KeyboardEvent & { nativeEvent?: { isComposing?: boolean } }) => {
        if (e.isComposing || e.nativeEvent?.isComposing) return;
        // First: the person may have given it a chord with Enter or an arrow.
        if (polishesPrompt(e, this.props.keys)) {
          e.preventDefault();
          if (!e.repeat) void this.rewrite();
          return;
        }
        if (this.commandKey(e) || this.fileKey(e) || this.recallKey(e)) return;
        if (startsNewLine(e) && this.field) {
          e.preventDefault();
          insertNewLine(this.field);
        } else if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          this.submit();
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
      // While one is chosen, Enter belongs to the list: the autocorrection reads it too.
      cmdsId: cmds.rows.length ? cmdsId : fileAt >= 0 ? filesId : null,
      cmdsChosen: cmds.rows.length ? commandId(cmdsId, cmds.rows[cmds.at].name) : fileAt >= 0 ? `${filesId}-${fileAt}` : null,
      filesId,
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
      attachOff: !!this.props.peer?.noFiles,
      attachTitle: this.props.peer?.noFiles || this.tr("Załącz plik albo obrazek"),
      attach: async () => {
        this.setState({ menu: "" });
        this.add(await actions.pickFiles());
      },
      paste: (e: ClipboardEvent) => {
        const files = pastedFiles(e.clipboardData);
        if (files.length && actions.attachFiles) {
          e.preventDefault();
          this.read(files, "paste");
          return;
        }
        const pasted = e.clipboardData?.getData("text/plain") ?? "";
        const found = detectPastedSecret(pasted);
        if (found) {
          this.setState({ detectedSecret: found });
        }
      },
      openSecret: () => {
        this.setState({
          menu: "",
          secretOpen: true,
          secretInitName: "",
          secretInitValue: "",
          secretFromPaste: false,
          secretError: "",
        });
      },
      narrationKey: this.narrationKey(),
      narrationOff: !!this.props.peer?.noFiles || !!this.props.blocked || s.narrationPhase === "recording",
      narrationActive: s.narrationPhase === "recording",
      narrationTitle: this.props.peer?.noFiles || this.tr("Nagraj ekran i opowiedz · {key}", { key: this.narrationKey() }),
      openNarration: () => this.openNarrationPicker(),
      narrationBar:
        s.narrationPhase === "recording" && s.narrationLive
          ? createElement(NarrationLiveBar, {
              status: s.narrationLive,
              liveText: [...s.narrationLiveWords, s.narrationPartial].filter(Boolean).join(" "),
              level: s.narrationLevel,
              stopping: s.narrationBusy,
              tr: (txt: string, vars?: Record<string, string | number>) => this.tr(txt, vars),
              onStop: () => void this.finishNarration(false),
              onCancel: () => void this.finishNarration(true),
            })
          : null,
      narrationDialog:
        s.narrationPhase === "pick"
          ? createElement(NarrationPickDialog, {
              open: true,
              loading: s.narrationLoading,
              starting: s.narrationBusy,
              error: s.narrationError,
              data: s.narrationSources,
              tr: (txt: string, vars?: Record<string, string | number>) => this.tr(txt, vars),
              onClose: () => this.setState({ narrationPhase: "idle", narrationError: "", narrationBusy: false }),
              onRefresh: () => void this.loadNarrationSources(),
              onOpenScreenSettings: () => void openNarrationScreenSettings().catch((e) => this.props.toast(String(e))),
              onOpenMicSettings: () => void openNarrationMicSettings().catch((e) => this.props.toast(String(e))),
              onStart: (opts) => void this.beginNarration(opts),
            })
          : s.narrationPhase === "preview" && s.narrationDraft
            ? createElement(NarrationPreviewDialog, {
                open: true,
                draft: s.narrationDraft,
                transcript: s.narrationTranscript,
                frames: s.narrationFrames,
                supportsImages: !meta.mirror,
                tr: (txt: string, vars?: Record<string, string | number>) => this.tr(txt, vars),
                onTranscriptChange: (next) => this.setState({ narrationTranscript: next }),
                onRemoveFrame: (frameId) => {
                  const sid = this.state.narrationDraft?.sessionId ?? "";
                  this.setState({
                    narrationFrames: this.state.narrationFrames.filter((f) => f.id !== frameId),
                  });
                  if (sid) void dropNarrationFrame(sid, frameId).catch(() => {});
                },
                onDiscard: () => {
                  const sid = this.state.narrationDraft?.sessionId ?? "";
                  this.setState({
                    narrationPhase: "idle",
                    narrationDraft: null,
                    narrationTranscript: "",
                    narrationFrames: [],
                  });
                  if (sid) void discardNarration(sid).catch(() => {});
                },
                onSend: () => this.sendNarration(),
              })
            : null,
      secretDetectBar: s.detectedSecret
        ? createElement(SecretDetectBar, {
            detected: s.detectedSecret,
            tr: (txt: string) => this.tr(txt),
            onDismiss: () => this.setState({ detectedSecret: null }),
            onSavePrivately: (detected: DetectedSecret) => {
              this.setState({
                secretOpen: true,
                secretInitName: detected.suggestedName,
                secretInitValue: detected.raw,
                secretFromPaste: true,
                secretError: "",
              });
            },
          })
        : null,
      draftSecretsBar: s.draftSecrets.length
        ? createElement(
            "div",
            { className: "attached row", style: { flexWrap: "wrap", gap: "6px" } },
            s.draftSecrets.map((sec) =>
              createElement(SecretPill, {
                key: sec.id,
                secret: sec,
                mode: "draft",
                tr: (txt: string) => this.tr(txt),
                onRemove: (id: string) => {
                  this.setState({ draftSecrets: this.state.draftSecrets.filter((item) => item.id !== id) });
                  void revokeChatSecret(id).catch((err) => this.props.toast(String(err)));
                },
              }),
            ),
          )
        : null,
      secretDialog: s.secretOpen
        ? createElement(SecretDialog, {
            open: true,
            initialName: s.secretInitName,
            initialValue: s.secretInitValue,
            busy: s.secretBusy,
            saveError: s.secretError,
            tr: (txt: string) => this.tr(txt),
            onClose: () => this.setState({ secretOpen: false, secretError: "", secretBusy: false }),
            onSubmit: async (label: string, value: string) => {
              this.setState({ secretBusy: true, secretError: "" });
              try {
                const created = await createChatSecret(label, value, this.id);
                if (this.state.secretFromPaste && this.state.detectedSecret) {
                  const cleaned = this.draft
                    .replace(this.state.detectedSecret.raw, "")
                    .replace(/\s{2,}/g, " ")
                    .trim();
                  this.setDraft(cleaned, { detectedSecret: null });
                }
                this.setState({
                  secretOpen: false,
                  secretBusy: false,
                  secretError: "",
                  draftSecrets: [...this.state.draftSecrets, created],
                });
              } catch (err) {
                this.setState({ secretBusy: false, secretError: String(err) });
              }
            },
          })
        : null,
      dropping: s.dropping,
      dragOver: (e: DragEvent) => {
        if (!hasFileDrag(e.dataTransfer) || !actions.attachFiles) return;
        e.preventDefault();
        e.dataTransfer!.dropEffect = "copy";
        // No reliable event says that the files left, but this one repeats while they stay.
        window.clearTimeout(this.dropTimer);
        this.dropTimer = window.setTimeout(() => this.setState({ dropping: false }), 400);
        if (!s.dropping && !this.props.peer?.noFiles) this.setState({ dropping: true });
      },
      drop: (e: DragEvent) => {
        if (!hasFileDrag(e.dataTransfer) || !actions.attachFiles) return;
        e.preventDefault();
        window.clearTimeout(this.dropTimer);
        this.setState({ dropping: false });
        this.read(Array.from(e.dataTransfer!.files), "drop");
      },
      showPlus: s.menu === "plus",
      plusMenu: (e: MouseEvent) => {
        // WebKit can leave focus on the session behind the clicked button.
        // Keep Escape in this pane even when its composer was not focused.
        (e.currentTarget as HTMLButtonElement).focus({ preventScroll: true });
        menu("plus")();
      },
      files: fileList.map((path, i) => ({ path, id: `${filesId}-${i}`, chosen: i === fileAt ? "true" : "false", add: () => this.pickFile(path) })), noFiles: !fileList.length,
      skills: skillList.map((name) => ({ name, add: () => this.insert("/" + name + " ") })), noSkills: !skillList.length,
      mcpPanel: s.menu === "mcp" && createElement(McpPanel, {
        key: this.id,
        request: s.mcpRequest,
        configured: mcp.map((server) => server.name).filter(isMcpName),
        disabled: meta.disabledMcp ?? [],
        load: this.agent === "claude" && !meta.mirror && !this.props.blocked ? actions.liveMcp : undefined,
        manage: meta.perm !== "read",
        toggle: meta.perm !== "read" && !meta.mirror && (this.agent === "claude" || this.agent === "codex" || this.agent === "gemini" || this.agent === "opencode") ? actions.setMcp : undefined,
        close: () => { this.setState({ menu: "" }); this.field?.focus(); },
      }),
      connectors: [...new Set(mcp.map((m) => m.name))].map((name) => ({
        name, on: !meta.disabledMcp?.includes(name), disabled: !!meta.mcpChanging,
        toggle: () => actions.setMcp?.(name, !!meta.disabledMcp?.includes(name))
          .then(() => { const text = appliesText(); if (text) this.props.toast(text); })
          .catch((error) => this.props.toast(error instanceof Error ? error.message : String(error))),
      })), noConnectors: !mcp.length || !!this.props.ownMcp,
      noConnectorsText: this.tr(this.props.ownMcp ? "Ten agent używa połączeń z własnych ustawień. Zobaczysz je na ekranie „Skille i połączenia”." : "Brak serwerów MCP."),
      rewrite: () => void this.rewrite(),
      improving,
      light,
      composerLight: createElement(ComposerLight, { state: light }),
      composerWork: createElement(ComposerWork, {
        title: light === "improving" ? this.tr("Poprawiam prompt…") : atWork ? this.tr("{who} pracuje", { who: displayName }) : "",
        step: atWork ? workStep(atWork.blocks, (text) => this.tr(text)) : undefined,
        since: atWork?.at,
      }),
      rewriteKey: displayCombo("polish", this.props.keys).replace("Spacja", this.tr("Spacja")),
      workflow: actions.workflow,
      canConfigure: !meta.mirror && !asksOnly(model.agent, effectiveProgram),
      canConfigureModel: !meta.mirror || claudeMirror,
      canConfigureEffort: (!acp || !!meta.selectedModel?.effort) && (!meta.mirror || claudeMirror) && (!meta.autoModel || !!meta.autoDecision && !!meta.selectedModel?.effort),
      routeReason: meta.autoDecision?.reason ?? meta.routeReason ?? "",
      modelLabel: (acp && !meta.selectedModel?.effort ? this.tr("Model {n}", { n: modelName }) : this.tr("Model {n}, wysiłek {e}", { n: modelName, e: this.tr(effortName) }))
        + (priced && isExpensive(priced) ? `, ${this.tr("droższy")}` : ""),
      priceMark: createElement(PriceMark, { model: priced }),
      mirrored: !!meta.mirror, mirrorNote: this.tr("Ta sama rozmowa co w terminalu"),
      perm: meta.perm === "yolo" ? "full" : meta.perm, permName: this.tr(perm.name), showPerm: s.menu === "perm", permMenu: menu("perm"),
      perms: CHAT_PERMS.filter((p) => !(model.agent === "codex" && p.id === "ask") && !(isGenericAcp(model.agent) && p.id === "read")).map((p) => ({ name: this.tr(p.name), note: this.tr(p.id === "yolo" && !braked ? NO_BRAKE_NOTE : p.note), on: p.id === meta.perm, pick: () => set({ perm: p.id as ChatPermission }, this.tr("Uprawnienia: {n}", { n: this.tr(p.name) })) })),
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
              onAccountChange: actions.switchSessionAccount
                ? () => {
                    this.setState({ menu: "" });
                    actions.switchSessionAccount!();
                  }
                : undefined,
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
              from: this.props.peer?.source,
              account: meta.account,
              agent: meta.tileAgent,
              // Nobody picked a model yet: the default one is in use, with its level.
              selected: meta.selectedModel ?? (meta.autoModel ? undefined : {
                agent: model.agent, id: model.id, name: model.name, efforts: [], effort: acp ? null : effortArg(model.agent, meta.effort),
              }),
              autoActive: !!meta.autoModel,
              managerActive: !!meta.managerMode,
              fastActive: !!meta.fastMode,
              ultracodeActive: !!meta.ultracode,
              persistentActive,
              allowAuto: true,
              onClose: () => this.setState({ menu: "" }),
              onAccountChange: (accountId) => {
                if (effectiveProgram === "agy") return;
                if (meta.autoModel && !meta.autoDecision) return;
                void set(
                  { account: accountId, ...(meta.autoModel ? { autoModel: false } : {}) },
                  this.tr("Zmieniono konto"),
                  true,
                );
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
              known: acp ? chat.models.map((m) => ({ ...m, agent: model.agent, ...(effectiveProgram ? { program: effectiveProgram } : {}), efforts: m.efforts ?? [] })) : [],
              onPick: (m, pickedAccount) => set(
                m
                  ? {
                      selectedModel: m,
                      autoModel: false,
                      ...(pickedAccount && m.program !== "agy" ? { account: pickedAccount } : {}),
                      ...((!meta.tile && asksOnly(m.agent, m.program)) || (meta.perm === "read" && isGenericAcp(m.agent)) ? { perm: "ask" as ChatPermission } : {}),
                    }
                  : { autoModel: !meta.autoModel },
              ),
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
      ctxPct: `${pct}%`,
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
      // What was said is the caption; beside the sign stands the state.
      liveCaption: actions.liveState ? createElement(ComposerCaption, { key: meta.id, text: actions.liveText ?? "", mode: actions.liveState }) : null,
      liveStatusLabel:
        (nextCaption(null, { text: actions.liveText ?? "" }) ? "" : actions.liveText) ||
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
            (text) => this.heard(text),
            (on) => this.setState((prev) => ({ listening: on, partialDraft: on ? prev.partialDraft : prev.partialDraft })),
            (msg) => this.props.toast(msg),
            (partialText) => this.setState({ partialDraft: partialText }),
            getDictationProvider(),
          );
          await this.dictation.start();
        })().catch((e) => this.props.toast(String(e)));
      },
      // While the agent works, Stop stays and Send appears as soon as there is something to queue. During dictation
      // the only square stops the dictation, and the round button always sends.
      working: chat.busy && !s.listening,
      stop: () => actions.interrupt(),
      stopLabel: this.tr("Zatrzymaj odpowiedź"),
      stopClass: queueing ? "ctool" : "btn-round send",
      showSendAfter: queueing && liveSteer && !s.listening && !shellMode && !submittingMcp && !this.props.peer,
      sendAfter: () => this.submit(false, false, "after"),
      sendAfterText: this.tr("Po skończeniu"),
      sendAfterLabel: this.tr("Wyślij po skończeniu obecnej pracy"),
      showSend: submittingMcp || shellMode || !chat.busy || queueing || (s.listening && !!actions.queue),
      sendQueues,
      sendRegular: !sendQueues,
      sendClass: sendQueues ? "btn-round send has-text" : "btn-round send",
      sendQueueText: this.tr("Do kolejki"),
      disabled: shellMode ? !shellCommand : !submittingMcp && (!!meta.mcpChanging || (!displayDraft.trim() && !atts.length && !s.listening)),
      sendLabel: shellMode
        ? this.tr("Uruchom polecenie (Enter)")
        : submittingMcp
          ? this.tr("Pokaż serwery MCP")
          : chat.busy
            ? liveSteer
              ? this.tr("Wyślij od razu (Enter)")
              : this.tr("Dodaj do kolejki (Enter)")
            : this.tr("Wyślij (Enter)"),
      consentBar: this.consentCard(displayName, lastAgent?.id),
      questionBar: actions.answerQuestion
        ? createElement(QuestionBar, {
            key: meta.id, threadId: meta.id, pending: chat.pending, mirror: !!meta.mirror,
            onAnswer: actions.answerQuestion, onReject: (rid) => actions.answer(rid, false, false), onHold: actions.holdOption, off: this.props.peer?.off || this.props.peer?.noConsents,
          })
        : null,
      queueBar: actions.queue
        ? createElement(QueueBar, {
            queue: actions.queue, threadId: meta.id, root: meta.cwd, busy: chat.busy,
            canSteer: liveSteer,
            onEdit: (m) => this.editQueued(m),
          })
        : null,
      send: () => this.submit(),
      changesPane,
      paneKeys: (e: KeyboardEvent) => {
        if (e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.code === "KeyO") nextChatView();
        else if (hasDeskModifier(e) && e.shiftKey && !e.altKey && e.code === "KeyD") toggleChanges(meta.id);
        else if (hasDeskModifier(e) && e.shiftKey && !e.altKey && e.code === "KeyR" && !this.props.peer?.noFiles && !this.props.blocked) {
          this.openNarrationPicker();
        }
        else return;
        e.preventDefault();
        e.stopPropagation();
      },
      viewLabel: this.tr("Widok: {name}", { name: this.tr(VIEW_TEXT[this.props.view ?? "normal"].name).toLowerCase() }),
      showViews: s.menu === "view",
      viewMenu: menu("view"),
      views: CHAT_VIEWS.map((id) => ({
        name: this.tr(VIEW_TEXT[id].name), note: this.tr(VIEW_TEXT[id].note), on: id === (this.props.view ?? "normal"),
        pick: () => { setChatView(id); this.setState({ menu: "" }); },
      })),
      // meta line
      host: this.props.computers?.find((c) => c.on)?.name ?? this.props.peer?.name ?? this.tr("Ten Mac"), showHosts: s.menu === "hosts", hostMenu: menu("hosts"),
      hosts: this.props.computers?.map((c) => ({ ...c, off: false, pick: () => this.pickComputer(c) })) ?? [
        { name: this.props.peer?.name ?? this.tr("Ten Mac"), note: this.props.peer ? "" : this.tr("lokalnie"), on: true, off: false, pick: () => this.setState({ menu: "" }) },
      ],
      folder: meta.projectName || (this.props.botName ? this.tr("Prywatny folder bota") : this.tr("rozmowa")), folderTitle: folderFixed ? this.tr("Pokaż w plikach") : this.tr("Wybierz folder rozmowy"),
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
      branchHeader: `git switch · ${meta.projectName || base(meta.cwd || cleanDir)}`,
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
