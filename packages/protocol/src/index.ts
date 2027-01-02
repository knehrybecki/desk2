// Shared protocol types for Desk 2.0 (Desktop, Mobile iOS/Android, Relay).

import type { DeviceKind, PeerInfo } from "./peer";
import type { RunState } from "./report";
import type { PhoneSwarmAction } from "./swarmPhone";

export interface Project {
  path: string;
  name: string;
  lastActiveMs: number;
  isGit: boolean;
  worktreeOf: string | null;
  claudeSessions: number;
}

export type CardMode = "stack" | "row" | "tabs";

export interface PromptAi {
  enabled: boolean;
  url: string;
  model: string;
}

export interface CustomAgent {
  id: string;
  command: string;
  /** The command speaks ACP over stdio. */
  acp?: boolean;
}

export interface SleptSession {
  slug: string;
  path: string;
  agent: string;
  instance: number;
  account?: string | null;
  /** Conversation of its terminal, to go on with when it wakes up. */
  sessionId?: string | null;
  /** When the session began, Unix ms; absent in older saved layouts. */
  born?: number | null;
  /** Command of a run (`agent === "run"`); absent in layouts saved by 2.0.14 and older. */
  command?: string | null;
}

export interface ProjectGroup {
  id: string;
  name: string;
}

/** What Desk does when the processor is hot. */
export type ThermalMode = "off" | "slow" | "together" | "fans";

/** From `celsius` the fans run at `percent` of their maximum. */
export interface FanStep {
  celsius: number;
  percent: number;
}

/** The temperature turns yellow and red from these, °C. */
export interface ThermalColors {
  warm: number;
  hot: number;
}

/** `owner_events::What` without the call, which rings by itself. */
export type NoticeKind = "approval" | "question" | "failed" | "mockup" | "finished" | "botReply" | "summary" | "short";

/** `layout::Notices`: the kinds that are switched off in each place. */
export interface NoticeSettings {
  deskOff: string[];
  macOff: string[];
  phoneOff: string[];
  /** Work longer than this many seconds leaves a card that hangs; 0: all of it. */
  longAfter: number;
  /** The phones ring also while the owner works in Desk. */
  phoneWhileHere: boolean;
  /** Muted sessions still ask for approval and answers. */
  mutedAsks: boolean;
}

/** One row of the owner's list (`inbox.rs`), the same in the window and on the phones. */
export interface Notice {
  id: string;
  /** A session by its slug, `talk:<id>`, `bot:<id>` or `mockup:<id>`; no conversation: `flow:<...>`, `disk:<id>`, `guardian:`, `update:<...>`. */
  chat: string;
  kind: NoticeKind;
  name: string;
  /** Path of the folder; empty for a loose conversation. */
  project: string;
  agent: string;
  child: boolean;
  /** Unix seconds. */
  at: number;
  text: string;
  command: string;
  answers: string[];
  /** The request that an answer has to name. */
  request: string;
  via: "terminal" | "chat" | "tool";
  /** Not all of the request is here. */
  cut: boolean;
  fresh: boolean;
  done: string | null;
  part: "waiting" | "finished" | "earlier";
  /** Its card hangs in the window. */
  card: boolean;
  muted: boolean;
  /** A failure that was only read: its work still stands. */
  stands?: boolean;
  /** The computer it comes from, when that is another one of the owner. The window adds it. */
  computer?: string;
}

export interface NoticeView {
  locked: boolean;
  rows: Notice[];
  /** Conversations with a dot. */
  dots: string[];
  /** When the owner left the computer and came back, in seconds. */
  back?: [number, number];
}

/** `inbox::Act`. */
export type NoticeAct =
  | { act: "seen"; chat: string }
  | { act: "close"; ids: string[] }
  | { act: "lower"; ids: string[] }
  | { act: "readFinished" }
  | { act: "unread"; chat: string }
  | { act: "back" }
  | { act: "mute"; chat: string; on: boolean }
  | { act: "phone"; what: string; on: boolean }
  /** To exactly this entry: `allow` for an approval, `text` for one of its ready answers. */
  | { act: "answer"; id: string; allow?: boolean; text?: string };

/** What `inbox` answers a phone. */
export interface PhoneInbox extends NoticeView {
  /** Muted conversations and projects. */
  muted: string[];
  /** Kinds that no phone is told about. */
  off: string[];
}

/** How many builds and test suites run at once (src-tauri/src/heavy). */
export interface Smooth {
  on: boolean;
  mode: "gentle" | "balanced" | "full";
  /** Null: the limit of the mode. */
  builds: number | null;
  tests: number | null;
  memoryGuard: boolean;
  youFirst: boolean;
  /** Clone clean Rust target/ directories via APFS CoW on macOS. */
  sharedBuild?: boolean;
  /** Maximum size of Desk's saved target templates in GB (20..=100). */
  sharedLimitGb?: number;
  /** On macOS sessions that were given their work go without rust-analyzer. */
  lightRust?: boolean;
}

export interface Layout {
  statusBar?: boolean;
  /** Overheating (src-tauri/src/thermal.rs); temperatures in °C, `fanWait` in seconds. */
  thermalMode?: ThermalMode;
  thermalLimit?: number;
  fanSteps?: FanStep[];
  fanMargin?: number;
  fanWait?: number;
  emergencyOn?: boolean;
  emergencyAt?: number;
  /** Null: they follow the limits. */
  thermalColors?: ThermalColors | null;
  smooth?: Smooth;
  /** Hidden parts of the processor panel. */
  cpuHidden?: string[];
  /** Account choices are metadata only; credentials remain in the CLI directories. */
  tileAccounts?: Record<string, string>;
  projectAccounts?: Record<string, string>;
  /** Session slugs and project paths pinned to the top of Sesje. */
  pinned?: string[];
  unread?: string[];
  muted?: string[];
  slept?: SleptSession[];
  hiddenProjects?: string[];
  statuses?: Record<string, string>;
  projectGroups?: ProjectGroup[];
  projectGroupOf?: Record<string, string>;

  version: number;
  lanes: string[][];
  /** Projects (paths) in the order given by dragging; the others follow. */
  projectOrder?: string[];
  /** Column of a project in the grid, by path, once it was dragged there. */
  projectLanes?: Record<string, number>;
  /** Layout of the sessions in the tiles of the grid: "stack" | "row" | "tabs". */
  tileLayout?: string;
  /** The same for single projects, by path; it goes before `tileLayout`. */
  tileLayouts?: Record<string, string>;
  /** Sessions (slugs) in the order given by dragging. */
  sessionOrder?: string[];
  hiddenSessionSlugs?: string[];
  autostart: string[];
  extraFolders: string[];
  /** System notifications of the computer; one kind at a time: `notices.macOff`. */
  notifications: boolean;
  notices?: NoticeSettings;
  colors: Record<string, number>;
  /** Colors that are not on the list, "#RRGGBB" by project path; they go before `colors`. Older versions read only numbers there. */
  projectColors?: Record<string, string>;
  /** Icons picked for projects, by path (ids of `projectIcons.ts`). */
  projectIcons?: Record<string, string>;
  agents: CustomAgent[];
  projectsDir: string | null;
  runs: Record<string, string>;
  cards: Record<string, string>;
  autoLayout: boolean;
  widths: number[];
  heights: Record<string, number>;
  sizes: Record<string, number>;
  modes: Record<string, CardMode>;
  tabs: Record<string, string>;
  theme: string;
  browser: string;
  fontSize: number;
  minimized: string[];
  titles: Record<string, string>;
  saved: Record<string, Record<string, string>>;
  dropdown: boolean;
  dropdownHeight: number;
  dropdownAutohide: boolean;
  dropdownHotkey: string;
  dropdownAnimation: number;
  keys: Record<string, string>;
  tmuxMenu: boolean;
  winPlace: boolean;
  dropPath: boolean;
  language: string;
  promptAi: PromptAi;
  mcpEnabled: boolean;
  mcpDailyLimit: number;
  /** Native tables, trees and badges for common command output. Missing = on. */
  lenses?: boolean;
  /** Session slugs whose command lenses are turned off. */
  lensesOff?: string[];
  /** Optional when talking to a version predating chat defaults. */
  chatUi?: boolean;
  /** Inline graphic cards (`desk-karta`) in chat replies and agent prompt. Missing = on. */
  chatCards?: boolean;
  /** Agents may have pictures made by Antigravity or Codex, on the person's own limit. Missing = on. */
  pictures?: boolean;
  /** How many of them one conversation may have. Missing = 5. */
  picturesPerChat?: number;
  launchModes?: Record<string, "chat" | "cli">;
  chatMatchTerminal?: boolean;
  chatContrast?: number;
  columns?: number;
  permDefault?: "ask" | "edits" | "auto" | "yolo";
  /** Per-agent permission mode overrides (absent = inherit `permDefault`). */
  agentPerms?: Record<string, "ask" | "edits" | "auto" | "yolo">;
  /** Agent CLI update behavior: "off" | "remind" | "auto". */
  agentCliUpdates?: "off" | "remind" | "auto";
  /** Show a 5-minute prompt cache countdown in the sidebar when Claude goes idle. */
  promptCacheTimer?: boolean;
  /** Dictation provider used everywhere: `"local" | "claude" | "antigravity" | "codex"`. */
  dictationProvider?: string;
  /** Speech recognition language chosen manually in Voice settings: `"pl"` (default) or `"en"`. */
  speechLanguage?: "pl" | "en" | string;
  /** Preferred local TTS engine: `""` / `"auto"` / `"zonos3"` (default), `"reverb"`, `"piper"`, or `"off"`. */
  ttsEngine?: string;
  /** Selected synthetic Polish ZONOS3-Mini voice: `"piotr"` (default), `"marek"`, `"anna"`, or `"kasia"`. */
  ttsVoice?: "piotr" | "marek" | "anna" | "kasia" | string;
  /** Phone call voice engine: `"auto"` (default: ChatGPT via Codex when ready, else local), `"codex"`, or `"local"`. */
  callVoice?: "auto" | "codex" | "local";
  /** Remembered answer to the one-time OpenAI call audio consent prompt: `""` (unset), `"allow"`, or `"deny"`. */
  callVoiceConsent?: "" | "allow" | "deny";
  botCallOpenai?: string[];
  /** Automatically try the next eligible account when a usage limit is reached. */
  autoSwitchAccounts?: boolean;
  computerUse?: boolean;
  computerAsk?: boolean;
  /** Voice click approval policy ("3c. Zgody klikania"): `""` / `"free"` (default), `"safe"`, `"ask"`, or `"dry-run"`. */
  clickApproval?: "ask" | "safe" | "free" | "dry-run" | string;
  computerPause?: boolean;
  leaderAgent?: string;
  nestLimit?: number;
  /** Effort of a session that another one gives work to; "" leaves it to its agent. */
  delegatedEffort?: string;
  autoCloseWorkers?: boolean;
  /** A Manager with YOLO looks after its own sessions without a question. On when it is not set. */
  managerYolo?: boolean;
  /** Agents whose work costs nothing here, by the owner's word: a Manager gives them work first, without a question about money. */
  freeAgents?: string[];
  coordApprove?: boolean;
  lastSeenVersion?: string;
  guardian?: GuardianSettings;
}

export interface GuardianSettings {
  enabled: boolean;
  modelId: string;
  idleUnloadSecs: number;
  stuckAfterSecs: number;
  dailyLlmCallsLimit: number;
  autoRouteVoice: boolean;
  allowProposeWrites: boolean;
  limitAlertPercent: number;
}

export interface Update {
  version: string;
  url: string;
  /** Release notes from latest.json (`notes` / `body`). */
  notes?: string | null;
  /** RFC 3339 publish date from latest.json (`pub_date`), if present. */
  pubDate?: string | null;
  installable: boolean;
  /** Honest reason when in-place install is not supported (e.g. Linux .deb or Desk Dev). */
  manualReason?: string | null;
}

export type UpdateCheckResult =
  | ({ status: "available" } & Update)
  | { status: "upToDate" }
  | { status: "unavailable"; reason: string; releasesUrl: string };

export interface RunTarget {
  source: string;
  command: string;
}

export interface AgentInfo {
  id: string;
  /** Name to show; the id for a custom agent. */
  name: string;
  command: string;
  installed: boolean;
  installable: boolean;
  builtin: boolean;
  /** Speaks ACP, so its chat can open in desk. */
  acp: boolean;
  /** Its ACP chat has all the permission modes, so it is a choice in the model picker. */
  acpModes?: boolean;
  /** Where the safety brake looks at its steps: in its chats only, or in terminals, bots and workflows too. */
  brake?: "chat" | "everywhere";
  /** How to install a missing agent: the command, or the page to read. */
  installHint: string;
}

export interface GithubRepo {
  fullName: string;
  description: string | null;
  private: boolean;
}

export interface SessionInfo {
  view?: "chat" | "term";
  sessionId?: string | null;
  /** The session whose agent handed this one its task. */
  parent?: string;
  /** How many sessions stood above it when it was given its work. */
  depth?: number;
  /** When it began, Unix ms: a slug is used again by later sessions. */
  born?: number;
  /** Its terminal is gone, but the agent of its chat still runs. */
  orphan?: boolean;
  /** What the conversation in its terminal is called; absent until it has a name. */
  title?: string;
  slug: string;
  path: string;
  agent: string;
  instance: number;
  account?: string;
}

/** A session a restart took (tmux gone): saved, paused until the human resumes it. */
export interface RestoredSession {
  slug: string;
  path: string;
  agent: string;
  instance: number;
  account: string;
  /** Exact conversation it will resume (Claude session UUID, Codex thread); null when none was known. */
  resume: string | null;
  /** Unix seconds of the last snapshot. */
  savedAt: number;
  /** Last lines of the saved screen. */
  preview: string;
}

export type HookState = "working" | "waiting" | "idle" | "exited";

/** `ts` is Unix time in seconds, as the hooks write it. */
export interface SessionState {
  slug: string;
  state: HookState;
  event: string;
  ts: number;
  /** When this stretch of work began; the window keeps it, the hooks write only the last event. */
  since?: number;
  message: string | null;
  sessionId: string | null;
  /** Until when Claude keeps the conversation in its prompt cache, Unix ms; null when it is not known. */
  cacheExpiresMs?: number | null;
  /** What the answer that has just ended leaves at work: each wakes Claude when it ends. Only Claude in a terminal tells it. */
  background?: { id: string; name: string }[];
  /** When Claude in a terminal wakes by itself, Unix ms. Only a wakeup that comes once. */
  wakesAt?: number;
}

export interface Conversation {
  id: string;
  title: string | null;
  prompt: string;
  branch: string | null;
  modifiedMs: number;
}

/** One conversation of the session history: every folder, every account, Claude and Codex. */
export interface HistorySession {
  id: string;
  agent: "claude" | "codex";
  account: string;
  path: string;
  title: string;
  /** The last message; `mine` = written by the person. */
  last: { mine: boolean; text: string } | null;
  model: string | null;
  branch: string | null;
  /** null: not counted yet. */
  messages: number | null;
  modifiedMs: number;
  /** Terminal tile the conversation runs in now. */
  tile: string | null;
  /** It was in Manager mode. In an older conversation known only after its messages are counted. */
  manager?: boolean;
  /** Handed over by the owner to a Manager; Manager cannot close it or remove its worktree without asking. */
  adopted?: boolean;
  /** The conversation that gave this one its work. */
  lead?: string | null;
  /** How many conversations it gave work to. */
  children?: number;
  /** Its folder is no longer there: it can be read, but not continued in that place. */
  gone?: boolean;
  /** The project of a worktree that is gone. */
  worktreeOf?: string | null;
  /** Held by voice, with the assistant of Desk. */
  voice?: boolean;
}

export interface Bootstrap {
  layout: Layout;
  sessions: SessionInfo[];
  states: SessionState[];
  home: string;
  /** Local account display label; absent/unknown means a nameless greeting. */
  ownerFirstName?: string | null;
  projectsDir: string;
  tmuxMissing: boolean;
  persistent?: boolean;
  version?: string;
  isDev?: boolean;
  supportDir?: string;
  tmuxSocket?: string;
  wayland?: boolean;
}

export interface TileInfo {
  missing?: boolean;
  worktreeOf?: string | null;
  path: string;
  branch: string | null;
  dirtyCount?: number | null;
}

export interface ScreenCapabilities {
  read: boolean;
  click: boolean;
  stop: boolean;
}

export interface ScreenPermissions {
  supported: boolean;
  accessibility: boolean;
  screenRecording: boolean;
  /** Without it Desk hears no keys while another application is in front, so right ⌘ is silent there. */
  inputMonitoring: boolean;
  reason: string | null;
  platform?: "macos" | "windows" | "linux";
  session?: string;
  capabilities?: ScreenCapabilities;
}

export type CoffeeLevel = "off" | "awake" | "lid";

export interface CoffeeStatus {
  level: CoffeeLevel;
  helperInstalled: boolean;
  sleepDisabled: boolean;
  stoppedBecause: string | null;
}

/** From one account to another, by their ids. */
export interface EveningMove { from: string; to: string }

/** One reversible default decision taken by an agent for a skipped preflight question. */
export interface EveningAutoDecision {
  id: string;
  chat: string;
  name: string;
  agent: string;
  project: string;
  question: string;
  chosen: string;
  /** Other options from the original question, so the owner can switch with one click. */
  alternatives?: string[];
  /** Short note explaining why the default is safe and reversible. */
  reversibility?: string;
}

export interface EveningStartOptions {
  mode?: import("./evening").EveningAwayMode;
  durationMin?: number;
  decisions?: EveningAutoDecision[];
}

/** "Done for today" (`evening.rs`). Times in Unix seconds. */
export interface EveningView {
  /** The silence that is on now. */
  night: { since: number; until: number; mode?: import("./evening").EveningAwayMode; /** Accounts whose sessions may go on at another one this night, when they are used up. */ moves?: EveningMove[] } | null;
  /** `null`: this computer has none. */
  battery: { percent: number; charging: boolean } | null;
  /** Work goes on also with the lid closed. */
  lid: boolean;
  /** At least one phone is told of things. */
  phone: boolean;
  /** The night that has ended, as long as Start shows it. Never while Desk is locked or silent. */
  morning?: EveningMorning;
}

interface EveningOf { at: number; chat: string; name: string; agent: string; project: string }
/** What Desk did by itself in the silence: a session went on at another account, its failed tests went back to the agent, a reversible default decision was taken, or it spoke up. */
export type EveningStep =
  | ({ is: "moved"; from: string; to: string } & EveningOf)
  | ({ is: "tests"; root: string; branch: string; attempt: number; tests: string[]; /** How it is now, as `state` of `CiReturnView`. */ now: string } & EveningOf)
  | ({ is: "autoDecision"; id: string; question: string; chosen: string; alternatives?: string[]; reversibility?: string } & EveningOf)
  | { is: "said"; at: number; battery: boolean };

export interface EveningMorning {
  since: number;
  ended: number;
  /** Whether this was a shorter away period (`hour` / `hours`) or overnight (`night`). */
  mode?: import("./evening").EveningAwayMode;
  /** The oldest first. */
  steps: EveningStep[];
  /** What had finished by the end, whether or not it was read since. */
  results: Omit<Notice, "part" | "card" | "muted">[];
  /** Nightly measured improvement reports ready for the owner to review and merge. */
  measures?: MorningMeasureReport[];
}

export type FlowMeasureDirection = "less" | "more";
export type FlowMeasureThreshold = { kind: "absolute"; value: number } | { kind: "percent"; value: number };
export type FlowMeasureOutcome = "kept" | "worse" | "noise" | "tests_failed" | "touched_measure_file" | "measure_error";

export interface FlowMeasure {
  command: string;
  direction: FlowMeasureDirection;
  unit?: string;
  minImprovement: FlowMeasureThreshold;
  repeats?: number;
  protectedFiles?: string[];
  allowedFiles?: string[];
}

export interface FlowMeasureRound {
  round: number;
  title: string;
  summary?: string;
  files?: string[];
  before: number;
  after?: number;
  samples?: number[];
  delta?: number;
  outcome: FlowMeasureOutcome;
  commit?: string;
  durationMs?: number;
  atMs?: number;
}

export interface MorningMeasureReport {
  id: string;
  name: string;
  project: string;
  branch: string;
  chat: string;
  command: string;
  direction: FlowMeasureDirection;
  unit: string;
  repeats: number;
  thresholdLabel: string;
  base: number;
  final: number;
  rounds: FlowMeasureRound[];
}

export const REJECTED_CHANGED_EVENT = "rejected://changed";

export type RejectedSource = "mockup" | "task";

export interface RejectedIdea {
  id: string;
  project: string;
  chat?: string;
  source: RejectedSource;
  subject: string;
  text: string;
  createdAtMs: number;
}

/** The shared memory of a project has changed (project_memory.rs). */
export const PROJECT_MEMORY_EVENT = "memory://changed";

export type MemoryCategory = "rule" | "decision" | "pitfall" | "convention" | "exclusion";

export interface MemoryFact {
  id: string;
  category: MemoryCategory;
  text: string;
  pinned: boolean;
  /** An agent, or "owner", "talk" (cut out of a conversation), "old" (the memory Desk had before). */
  by: string;
  /** The conversation it comes from; empty when unknown. */
  source: string;
  createdAtMs: number;
}

/** Why a fact cannot be saved. */
export type MemoryProblem = { kind: "empty" | "long" | "marks" | "risky" | "duplicate" } | { kind: "full"; excess: number };

export interface ProjectMemory {
  project: string;
  enabled: boolean;
  facts: MemoryFact[];
  /** Proposals that wait for the owner. No agent gets them. */
  pending: (MemoryFact & { problem: MemoryProblem | null })[];
  /** Exactly what the agents get while it is on; empty without facts. */
  text: string;
  bytes: number;
  maxBytes: number;
  maxChars: number;
}

/** `id`: of a fact or a proposal; none for a new fact. */
export interface MemoryDraft { id: string | null; category: MemoryCategory; text: string; pinned: boolean }

export interface MemoryCheck { chars: number; bytes: number; problem: MemoryProblem | null }

export interface UsageWindow {
  label: string;
  usedPercent: number;
  resetsAt: number;
  /** Set when the quota applies to a model group. */
  group?: string;
}

export interface Usage {
  agent: string;
  windows: UsageWindow[];
}

export interface PtyExit {
  id: number;
  slug: string;
}

/** "Tryb wytrwały": Desk sends the next round itself until the agent finishes with evidence, stops, is paused or a budget is hit. */
export type PersistentState = "idle" | "active" | "paused" | "done" | "stopped";
export interface PersistentStatus {
  status: PersistentState;
  objective?: string;
  round?: number;
  maxRounds?: number;
  elapsedMinutes?: number;
  maxMinutes?: number;
  /** What the run waits for right now: helpers, an external job or the operator's verification command. */
  activity?: "team" | "waiting" | "verifying" | null;
  agentsUsed?: number;
  maxAgents?: number;
  /** Set only by the owner; the agent cannot change it. */
  verifyCommand?: string | null;
  lastVerification?: { passed: boolean; exitCode: number; output: string; timedOut: boolean; error: string | null; checkChanged?: boolean } | null;
  /** Calls of this run that went to the local worker model. */
  workerCalls?: number;
  /** The agent asked to finish but no independent review is possible: the owner must confirm. */
  awaitingConfirm?: boolean;
  verificationReview?: { id: string; diff: string; baselineMissing: boolean };
  reason?: string | null;
}

/** The four built-in chat backends, or the id of a catalog/custom agent that speaks ACP. */
export type ChatAgent = "claude" | "codex" | "gemini" | "opencode" | (string & {});
export type ChatPermission = "yolo" | "ask" | "read";
/** CLI diagnosis. Only `credits_required` (with the CLI's own reset time) lets Desk use the owner's configured API fallback. */
export type ClaudeQuotaStatus = "credits_required" | "wait_ended" | "cli_resumed" | "reset_awaiting_user";

/** `old` and `new`: the number of the first line before and after the change, 0 when nobody tells it. */
export interface Hunk {
  old: number;
  new: number;
  /** Each begins with a space, `+` or `-`. */
  lines: string[];
}
/** What a step of an agent did to one file, the same for every agent. */
export interface FileChange {
  path: string;
  kind: "add" | "update" | "delete";
  /** Where the file is now, when it was moved. */
  moved?: string;
  added: number;
  removed: number;
  hunks: Hunk[];
  /** Some lines were left out; the counts are of the whole change. */
  cut?: boolean;
}
export interface PlanStep {
  text: string;
  status: "pending" | "running" | "done";
}

/** One thing the safety brake holds until the person decides. `target` is taken from the command, not from the words of the agent. */
export interface BrakeHit { kind: "send" | "pay" | "publish" | "delete"; what: string; target: string }

/** Payload of chat://event. Text and thinking are incremental, usage is a snapshot. */
export type ChatEvent = { chatId: string } & ChatEventBody;
/** An event of a kept conversation; `at` in ms. */
export type PastEvent = { at: number } & ChatEventBody;
export type ChatEventBody =
  | { type: "turn_start" }
  /** Tile chat (mirror): a message the owner wrote in the terminal. */
  | { type: "user_message"; text: string }
  /** Another session wrote to this one. `address`: what an answer to it is sent to. */
  | { type: "peer_message"; from: string; address: string; text: string }
  /** The agent read a message it was given while it worked. `id`: the one it was given with. */
  | { type: "message_taken"; id: string; text: string; attachments: string[] }
  /** Tile chat (mirror): the terminal moved to another conversation; start over. */
  | { type: "reset" }
  /** Which conversation of the agent this is, told in its first answer long before the end of it. */
  | { type: "session"; sessionId: string }
  /** Settings observed in the terminal, never inferred from chat defaults. */
  | { type: "configuration"; model?: string; effort?: string }
  | { type: "text_delta"; text: string }
  /** An empty text only marks when the agent begins or stops thinking: most keep their thoughts to themselves. */
  | { type: "thinking_delta"; text: string }
  /**
   * `input`: JSON, or the plain text of a command. `parent`: the call that started the sub-agent whose step this is.
   * `changes`: what it is about to change.
   */
  | { type: "tool_call"; id: string; name: string; input: string; filePaths?: string[]; recordedAt?: number; parent?: string; changes?: FileChange[] }
  /** `changes`: what it did change. `ms`: how long it took, when the agent tells it. */
  | { type: "tool_result"; id: string; ok: boolean; output: string; filePaths?: string[]; changes?: FileChange[]; ms?: number }
  /** The whole list of steps the agent works by, every time it changes. */
  | { type: "plan"; steps: PlanStep[] }
  /** What a sub-agent says, which is not the answer of the conversation. */
  | { type: "subagent_text"; parentToolId: string; text: string }
  | { type: "subagent_start"; parentToolId: string; agent: string }
  | { type: "subagent_end"; parentToolId: string; agent: string }
  /** `alwaysRule`: scope (`Tool(scope)`) of the rule "always" adds; absent = "always" is not offered. `brake`: what the safety brake stopped. */
  | { type: "permission_request"; id: string; tool: string; summary: string; cwd?: string; alwaysRule?: string; brake?: BrakeHit[] }
  | { type: "permission_cancelled"; id: string }
  | {
      type: "usage";
      inputTokens: number;
      outputTokens: number;
      contextUsed: number | null;
      contextLimit: number | null;
      costUsd?: string;
    }
  | { type: "turn_end"; sessionId: string | null; interrupted: boolean }
  /** Project-wide file rule violated during a turn (checked post-turn; never reverted automatically). */
  | { type: "rule_violation"; ruleId: string; ruleName: string; files: string[]; sharedFolder: boolean }
  /** The agent replaces the conversation so far with a summary of it. Tokens before and after, if it tells them. */
  | { type: "compaction"; state: "running" | "done" | "failed"; before?: number; after?: number }
  | { type: "models"; models: { id: string; name: string; efforts?: string[] }[]; current: string | null }
  | { type: "claude_quota"; status: ClaudeQuotaStatus; /** Unix seconds, from the CLI. */ resetsAt?: number }
  | { type: "error"; message: string }
  | { type: "persistent"; status: PersistentStatus }
  /** Owner-run shell command typed with "!" in the desktop composer (never wakes the agent). */
  | { type: "shell_start"; id: string; command: string; cwd: string }
  | { type: "shell_output"; id: string; output: string; truncatedChars?: number }
  | { type: "shell_end"; id: string; ok: boolean; exitCode: number | null; stopped: boolean; output: string; truncatedChars?: number; ms: number };

/** A "/" command as the agent's own CLI lists it (`chat_commands`). */
export interface SlashCommand {
  name: string;
  /** Other names the CLI takes for it. */
  aliases: string[];
  /** What it does and its arguments, in the CLI's words. */
  text: string;
  hint: string;
  /** false: a skill, or a command of a plugin or of the person. */
  builtin: boolean;
}

/** What fills the context, counted by the agent's CLI (`chat_context`). */
export interface ContextPart {
  id: string;
  /** The CLI's own name, for a part the page does not know. */
  name: string;
  tokens: number;
  /** `deferred` is loaded only when the agent needs it, so it is not in `used`. */
  kind: "used" | "deferred" | "buffer" | "free";
}
export interface ContextReport {
  used: number;
  limit: number;
  parts: ContextPart[];
  /** false: without the MCP servers, which start with the next message. */
  live: boolean;
}

// ── Desk 2.0: Auto-Import from Claude (MCP Servers & Skills) ────────────────

export type McpTransport = "stdio" | "http" | "sse";

export interface DiscoveredMcpServer {
  id: string;
  name: string;
  transport: McpTransport;
  command: string | null;
  args: string[];
  url: string | null;
  envKeys: string[];
  source: string;
  scope: "global" | "project";
  projectPath: string | null;
  enabled: boolean;
  /** Target agents synced through Desk MCP Gateway */
  syncedAgents: string[];
  /** Policy for mutating tools */
  approvalPolicy: "auto" | "ask" | "read-only";
  useWireGuard: boolean;
}

export interface DiscoveredSkill {
  id: string;
  name: string;
  description: string;
  path: string;
  source: "claude-global" | "claude-project" | "claude-plugin" | "agents-global" | "grok-global" | "grok-project" | "desk-builtin" | "custom";
  projectPath: string | null;
  /** The whole text of a skill that comes with Desk. */
  content?: string;
  hasScripts: boolean;
  /** Target agents receiving this skill via transpiler/injector */
  syncedAgents: string[];
  injectMode: "auto-inject" | "handoff-only" | "manual";
}

export interface ClaudeImportSummary {
  mcpServers: DiscoveredMcpServer[];
  skills: DiscoveredSkill[];
  claudeConfigFound: boolean;
  scannedAtMs: number;
}

// ── Desk 2.0: Accounts per agent (accounts.rs) ──────────────────────────────

export type AccountAgent = "claude" | "codex" | "gemini" | "opencode";

export interface Account {
  apiProvider?: "openai" | "anthropic" | "grok";
  apiModel?: string;
  id: string;
  agent: AccountAgent;
  name: string;
  /** CLAUDE_CONFIG_DIR / CODEX_HOME / GEMINI_CLI_HOME */
  dir: string;
  /** The CLI's own folder; cannot be renamed or removed */
  builtin: boolean;
  isDefault: boolean;
}

export interface AddedAccount {
  account: Account;
  /** Run in a terminal tile to log in; Desk never sees credentials */
  loginCommand: string;
}

export interface AccountUsageWindow {
  label: "5h" | "7d";
  usedPercent: number;
  /** Unix seconds */
  resetsAt: number;
  /** Set when the limit is one group of models' only (Antigravity, one Claude model). */
  group?: string;
}

/** Why Desk has no current reading of an account. */
export type AccountUsageProblem = "signedOut" | "expired" | "unavailable" | "noReading" | "notShared" | "noCli" | "oldCli";

export interface AccountUsage {
  accountId: string;
  /** Antigravity has limits of its own but no accounts that Desk manages. */
  agent: AccountAgent | "agy";
  windows: AccountUsageWindow[];
  /** When the shown numbers were read, Unix seconds. */
  checkedAt?: number;
  problem?: AccountUsageProblem;
  /** Signs this account in; set together with a problem that signing in solves. */
  loginCommand?: string;
}

export interface SkillsMcpSyncReport {
  mcpServers: number;
  skills: number;
  /** Desk-managed files and folders written */
  targets: string[];
}

// ── Desk 2.0: Multi-Agent Workflow & Live Bus ───────────────────────────────

export type WorkflowNodeStatus = "pending" | "running" | "completed" | "waiting" | "paused" | "failed" | "stopped" | "rejected";

export interface WorkflowNode {
  model?: string;
  effort?: string;
  tokenBudget?: number;
  routeReason?: string;
  usedTokens?: number;
  /** Desk may hand this step to another agent on a usage limit or a stall. */
  handover?: boolean;
  /** Review step: id of the step it reviews (it runs on another provider and sends gaps back). */
  reviews?: string;
  id: string;
  role: string;
  agent: string;
  accountId: string;
  mode: "worktree" | "read-only" | "full";
  requireApproval: boolean;
  /** Single-use identifier of this waiting step. */
  decisionId?: string;
  status: WorkflowNodeStatus;
  summary: string;
  /** What the agent is asked to do (first prompt of its chat). */
  task: string;
}

export interface WorkflowEdge {
  from: string;
  to: string;
}

/** Step of the manager's final gate (orchestrator: manager.rs). */
export interface GateStep { name: string; state: "pending" | "running" | "passed" | "failed" | "skipped"; output: string }
/** Result of the final gate: works / partial / none. */
export interface GateReport {
  workflowId: string;
  finished: boolean;
  verdict: "works" | "partial" | "none" | null;
  merged: string[];
  conflicts: string[];
  steps: GateStep[];
  note: string;
}

export type WorkflowRunState = "idle" | "running" | "paused" | "done" | "failed" | "stopped";

/** A saved workflow (orchestrator.rs `workflow_list` adds `runState`). */
export interface Workflow {
  tokenBudget?: number;
  id: string;
  name: string;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  projectPath: string;
}

export interface WorkflowListItem extends Workflow {
  runState: WorkflowRunState;
  /** `seq` of the last status snapshot of the workflow (0: none yet). */
  seq: number;
}

/** Payload of `workflow://status`. */
export interface WorkflowStatusEvent {
  /** Increases with every snapshot; older ones are dropped. */
  seq: number;
  workflowId: string;
  runState: WorkflowRunState;
  nodes: WorkflowNode[];
}

/** Payload of `workflow://bus`: a bus message of one workflow. */
export type WorkflowBusEvent = AgentBusMessage & { workflowId: string };

export const WORKFLOW_STATUS_EVENT = "workflow://status";
export const WORKFLOW_BUS_EVENT = "workflow://bus";

export interface AgentBusMessage {
  id: string;
  from: string;
  to: string;
  ts: string;
  kind: "handoff" | "finding" | "approval" | "human";
  content: string;
  meta?: string;
}

// ── Desk 2.0: Custom workflows (apps/desktop/src-tauri/src/flow) ────────────

/** An agent on one account: who can sit down to the work of a session. */
export interface FlowSeat {
  agent: string;
  model?: string;
  effort?: string;
  account?: string;
}

export interface FlowRole extends FlowSeat {
  id: string;
  name: string;
  /** Who takes the work over at a limit, in order; after the last one comes the first again. */
  relay?: FlowSeat[];
  task: string;
  access: "czyta" | "zmienia";
  /** Sessions with the same copy see each other's changes. */
  copy: string;
  /** Every case it gets is a part: a session and a code copy of its own, `id~2` in `FlowRun.roles`. */
  forEach?: boolean;
  /** Hands out tasks while the workflow runs. */
  leader?: boolean;
  /** `@group` on the board. */
  group?: string;
  /** Does each case this many times, side by side; `pick` on a later session chooses one. */
  versions?: number;
  pick?: boolean;
  /** A session the owner has open already: it is asked, never opened or closed. */
  session?: string;
  /** Runs once on the joined copy after all parts are joined and tested. */
  afterJoin?: boolean;
}

/** A piece of the work known before the start. */
export interface FlowTask {
  title: string;
  detail: string;
  /** The session with `forEach` that gets it. */
  to: string;
  /** Files and folders it changes. Tasks that share one go one after another. */
  files: string[];
  /** Numbers of the tasks on the list it waits for, from 1. */
  after?: number[];
}

/** Work goes from one session to another after the result `on`. */
export interface FlowLink {
  from: string;
  to: string;
  on: string;
  label: string;
  split: boolean;
}

export interface FlowDef {
  version: number;
  id: string;
  name: string;
  goal: string;
  start: string[];
  roles: FlowRole[];
  links: FlowLink[];
  end: { at?: string; hours?: number; rounds?: number; emptyRounds?: number };
  stuck: "odloz" | "zapytaj" | "zdecyduj";
  main: "czeka-na-wlasciciela";
  maxSessions: number;
  maxTries: number;
  /** What the agent assumed instead of asking. */
  assumptions: string[];
  /** Percent of an account's limit at which the next one takes over. Left out: 90. */
  limitAt?: number;
  /** When the owner wants it started; the card offers that hour. */
  startAt?: { at: string; daily: boolean };
  /** The split into parts, when it is known before the start. Without it the sessions split the work as they go. */
  tasks?: FlowTask[];
  /** How many tasks the leader may hand out. Left out: 20. */
  maxTasks?: number;
  /** Commands that prove the joined work. Left out: the ones Desk finds in the project. */
  tests?: string[];
  /** Optional measurement configuration for nightly improvement runs. */
  measure?: FlowMeasure;
}

/** A pending permission prompt Desk can display in full and resolve from the Swarm screen. */
export interface FlowApproval {
  role: string;
  slug: string;
  requestId: string;
  tool: string;
  input: string;
  canAllow: boolean;
}

/** What the owner changed on the card before the start. */
export interface FlowStartOptions {
  maxSessions?: number;
  /** The latest hour it ends at, "18:00". */
  endAt?: string;
  /** Enable auto-approval (Claude: `auto` mode) for this single swarm run only. */
  autoApprove?: boolean;
  /** Confirm folder trust for this single swarm run and its working copies. */
  trustFolder?: boolean;
}

/** The hour a workflow starts at by itself. */
export interface FlowPlan {
  at: string;
  daily: boolean;
  /** Null: it will not start any more, `why` says what happened. */
  nextMs: number | null;
  /** The workflow has changed since: the owner has to confirm the hour again. */
  stale: boolean;
  why: string | null;
}

/** A saved workflow; `def` is null when its file cannot be read (`error` says why). */
export interface FlowView {
  project: string;
  projectName: string;
  id: string;
  def: FlowDef | null;
  /** Fingerprint of what the owner saw: starting takes exactly this version. */
  hash: string;
  /** The session that wrote it. */
  author: string | null;
  updatedMs: number;
  /** The sessions work in copies of the code; without git they work right in the folder. */
  git: boolean;
  warnings: string[];
  error: string | null;
  /** Its latest run. */
  run: string | null;
  plan: FlowPlan | null;
  /** Swarm agents currently ask for permissions; card offers a one-run opt-in. */
  needsAutoApprove?: boolean;
  /** Project is not yet trusted by at least one swarm agent; card asks once before Start. */
  needsTrust?: boolean;
}

export interface FlowHandover {
  role: string;
  result: string;
  text: string;
  items: { title: string; detail: string }[];
}

/** A case with a code copy of its own, worked on side by side with others. */
export interface FlowPart {
  no: number;
  /** The session that got it first. */
  role: string;
  copy: string;
  /** The copy it is joined into. */
  into: string;
  /** The last session that changed its files, and its agent. */
  author: string | null;
  agent: string | null;
  /** Files in which it clashed with the joined work; its author has them now. */
  conflict?: string[];
  /** Files it changed outside of its own. */
  strayed?: string[];
  /** The commit that joined it. */
  commit: string | null;
}

/** Why a case went back to work. Gone as soon as the repair is handed in. */
export interface FlowTrouble {
  /** `test`: the tests of the joined work; `check`: the session that checks; `conflict`: it clashed with the rest. */
  kind: "test" | "check" | "conflict";
  text: string;
  try: number;
  max: number;
}

/** A case on its way between the sessions. */
export interface FlowJob {
  abandoned?: boolean;
  id: number;
  /** The session that has the case, or gets it next. Its instance is `role~part.no` when the case is a part. */
  role: string;
  /** `waiting`: for the jobs in `after`, or the leader for its tasks. `merging`: checked, being joined. */
  state: "queued" | "active" | "split" | "saving" | "aside" | "done" | "merging" | "waiting";
  round: number;
  item: number | null;
  parent: number | null;
  from: FlowHandover[];
  /** Branches with its unfinished changes. */
  branches: string[];
  part?: FlowPart | null;
  /** Files and folders it is about. */
  files?: string[];
  /** Jobs that have to end first: the leader said so, or they are about the same files. */
  after?: number[];
  trouble?: FlowTrouble | null;
  /** One of several tries at the case `set`. `ready`: waits for the choice; `lost`: another one goes on. */
  version?: { no: number; set: number; state: "open" | "ready" | "chosen" | "lost" } | null;
  /** Chooses one of the versions of this case. */
  chooses?: number | null;
}

export interface FlowItem {
  id: number;
  title: string;
  detail: string;
  state: "new" | "aside" | "done";
  round: number;
  commit: string | null;
}

export interface FlowRoleRun {
  slug: string | null;
  copy: string;
  /** `handing`: near its limit, it describes the case for the next account. */
  phase: "idle" | "opening" | "sending" | "working" | "approval" | "handing";
  turn: "starting" | "idle" | "working" | "approval" | "limit" | "woke" | "gone";
  /** Which of its accounts works now: 0 is its own, then `relay`. */
  seat: number;
  /** That account in `FlowRun.accounts`. */
  account: string;
  /** Every account has run out: the case waits until then. */
  wakeMs: number | null;
  job: number | null;
  sinceMs: number;
  /** Cases this session has handed in. */
  done: number;
  notes: string[];
  /** Stopped by the owner; the others go on. `flow_resume_session` continues it where it was. */
  stopped?: boolean;
}

/** What one session has used up. Null: not known. */
export interface FlowSession {
  /** Its key in `FlowRun.roles`; a finished part has no entry there any more. */
  role: string;
  agent: string;
  model: string | null;
  account: string;
  /** Of the whole session. */
  tokens: number | null;
  /** How much of the limit of its account went to this session. */
  limitPercent: number | null;
  openedMs: number;
  closedMs: number | null;
}

/** From this moment on a session does this. The next entry of the same role ends it. */
export interface FlowMark {
  at: number;
  /** A key of `FlowRun.roles`, or null for Desk: joining, tests, the merge. */
  role: string | null;
  tone: "work" | "repair" | "check" | "question" | "test" | "limit" | "merge" | "wait" | "stopped" | "done";
  job: number | null;
  /** The number of the part it is about. */
  part: number | null;
  agent: string | null;
  account: string | null;
  /** How much of its account's limit the session had used up by then. Null: not known. */
  limitPercent?: number | null;
  text?: string;
}

/** The tests of the joined work in one copy. */
export interface FlowTests {
  /** `missing`: nothing in the project that Desk knows how to run. */
  state: "running" | "passed" | "failed" | "missing";
  sinceMs: number;
  endedMs: number | null;
  /** The commands, in order. */
  steps: string[];
  /** The end of what the failed one wrote. */
  output: string;
  /** Repairs in a row that did not help. */
  repairs: number;
  /** Null: the output does not say. */
  passed?: number | null;
  total?: number | null;
}

export interface FlowFile {
  path: string;
  added: number;
  removed: number;
}

/** What came out of the run: there once it is over and has changed something. */
export interface FlowOutcome {
  summary: string;
  /** One line per finished case. */
  done: string[];
  /** Who checked; `found`: how many times something went back for a repair. */
  checks: { role: string; agent: string; found: number }[];
  files: FlowFile[];
}

/** The way of the finished change to the main branch. */
export interface FlowMain {
  /** `refused`: `reason` says why, and nothing was changed. */
  state: "ready" | "testing" | "merged" | "undone" | "refused";
  reason: string;
  /** The branch it goes to. */
  branch: string;
  commit: string | null;
  sinceMs: number;
}

export interface FlowBusMsg {
  seq: number;
  at: number;
  /** `post`: a session wrote on the board. */
  kind: "round" | "handover" | "question" | "answer" | "owner" | "note" | "error" | "post";
  from: string | null;
  to: string | null;
  text: string;
  result: string | null;
  items: string[];
  question: number | null;
  /** Sessions a post is meant for. */
  mentions?: string[];
}

export interface FlowQuestion {
  id: number;
  job: number;
  role: string;
  slug: string | null;
  text: string;
  /** Why it asks. */
  why?: string;
  options: string[];
  askedMs: number;
  answer: string | null;
}

/** One run of a workflow; also the payload of `flow://run`. */
export interface FlowRun {
  /** The tile of the Manager that started it by itself; left out when the owner did. */
  manager?: string;
  resultName?: string | null;
  id: string;
  flowId: string;
  name: string;
  project: string;
  hash: string;
  def: FlowDef;
  state: "running" | "paused" | "waiting" | "done" | "stopped";
  /** Why it ended or waits. */
  reason: string;
  startedMs: number;
  endedMs: number | null;
  endAtMs: number | null;
  round: number;
  emptyRounds: number;
  roles: Record<string, FlowRoleRun>;
  jobs: FlowJob[];
  items: FlowItem[];
  /** `into`: the copy of a part and where it is joined. `untested`: joined since the last tests. */
  copies: Record<string, { path: string | null; branch: string | null; heldBy: number | null; commits: number; into?: string | null; tests?: FlowTests | null; untested?: boolean; retired?: boolean; wholeChecked?: boolean }>;
  bus: FlowBusMsg[];
  questions: FlowQuestion[];
  /** What is known about the limits of its accounts. */
  accounts: Record<string, { limit?: { used: number; resetsMs: number }; outUntilMs: number }>;
  /** Goes up with every visible change; older ones are dropped. */
  seq: number;
  git: boolean;
  /** By slug, also the closed ones. */
  sessions?: Record<string, FlowSession>;
  /** Who did what and when, from the start; survives restarts. */
  log?: FlowMark[];
  outcome?: FlowOutcome | null;
  main?: FlowMain | null;
}

/** A session has put a workflow together: payload of `flow://draft`. */
export interface FlowDraftEvent {
  project: string;
  id: string;
  name: string;
  author: string | null;
}

export const FLOW_RUN_EVENT = "flow://run";
export const FLOW_DRAFT_EVENT = "flow://draft";
export const FLOW_PLAN_EVENT = "flow://plan";

// ── Desk 2.0: artifacts (apps/desktop/src-tauri/src/artifacts/) ─────────────

export type ArtifactKind = "mockup" | "document" | "other";
export type ArtifactFormat = "html" | "markdown" | "svg" | "png" | "jpeg" | "gif" | "webp";
/** `cancelled`: the owner gave it up; nothing waits for them any more. */
export type ArtifactVerdict = "accepted" | "changes" | "cancelled";
/** Mockups only; `review`: waits for the owner. */
export type ArtifactState = "review" | ArtifactVerdict;

export interface ArtifactDecision {
  verdict: ArtifactVerdict;
  note: string;
  atMs: number;
  /** The session that got it from Desk; `lead`: its Kierownik, because the session itself was closed. */
  told?: { atMs: number; to: string; lead: boolean };
}

export interface ArtifactVersion {
  n: number;
  atMs: number;
  /** `agent` and `session` are empty when nobody knows who wrote the file. */
  author: { agent: string; session: string; tile: string | null; via: "tool" | "file" | "owner" };
  size: number;
  sha: string;
  /** What the author says is new. */
  note: string;
  restoredFrom: number | null;
  /** Something that looked like a password or a key was covered. */
  masked: boolean;
  decision: ArtifactDecision | null;
}

export interface Artifact {
  id: string;
  name: string;
  kind: ArtifactKind;
  format: ArtifactFormat;
  /** The main folder of the project; empty: a loose conversation. */
  project: string;
  projectName: string;
  createdMs: number;
  updatedMs: number;
  /** The newest one. */
  version: number;
  state: ArtifactState | null;
  /** The last decision has not reached a session yet: `closed` and `busy` say why it waits. */
  telling?: "now" | "closed" | "busy" | null;
  decision: ArtifactDecision | null;
  /** From the oldest; never empty. */
  versions: ArtifactVersion[];
}

/** Payload of `artifact://changed`. `saved`: a new version, not a decision of the owner. */
export type ArtifactEvent = Artifact & { saved: boolean };
export const ARTIFACT_EVENT = "artifact://changed";

// ── Desk 2.0: Bots & Automations (apps/desktop/src-tauri/src/automations.rs) ─

export type BotPermissionMode = "read" | "ask" | "yolo";

export type BotTrigger =
  | { kind: "schedule"; cron: string }
  | { kind: "gitPush"; branch: string | null }
  | { kind: "gitPr" }
  | { kind: "gitIssue"; label?: string }
  /** Completed GitHub Actions runs. Missing failuresOnly means failures only. */
  | { kind: "testResult"; branch?: string; failuresOnly?: boolean }
  | { kind: "webhook"; path: string }
  /** `glob` is relative to `folder`, and without one to the project. `added`: only files that come. `task`: what the bot does with them. */
  | { kind: "fileChange"; glob: string; folder?: string; added?: boolean; task?: string }
  | { kind: "manual" };

/** How things that happen wake a bot (automations/wakes.rs). Schedules do not ask here. */
export interface BotWake {
  pace: "now" | "hourly" | "daily";
  /** Times a day; the rest waits for tomorrow. */
  limit: number;
  /** Collect in the night and wake the bot once in the morning. */
  night: boolean;
}

export interface BotHappening {
  key: string;
  what: "added" | "changed" | "removed" | "push" | "pull" | "issue" | "testResult" | "call";
  /** Untrusted excerpts for a tool-free report. Never forward these to a bot chat. */
  github?: { kind: "pull" | "issue"; number: number; state: string; updatedAt: string; title: string; body: string; lastComment: string; head: string | null; labels: string[] }
    | { kind: "testResult"; run: number; name: string; branch: string | null; commit: string; conclusion: string; failed: boolean; error?: string };
  /** A path in the folder, a branch or a number. */
  name: string;
  folder?: string;
  atMs: number;
}

/** Why the bot sleeps although something may have happened. */
export type BotHold = "ready" | "nothing" | "merging" | "night" | "limit" | "stopped" | "pace" | "working" | "own";

/** How a bot sleeps now; only on a bot that things can wake. */
export interface BotSleep {
  hold: BotHold;
  untilMs: number | null;
  waiting: number;
  /** Since when the oldest of them waits. */
  sinceMs: number | null;
  /** Today. */
  woken: number;
  /** Looks of today that found nothing for the agent. */
  checks: number;
  checkedMs: number;
  /** `source`: "folder|<path>", "git", "github", "issues", "ci" or "webhook". */
  trouble: { source: string; sinceMs: number; text: string } | null;
}

/** `call`: the bot calls and says the result. */
export type BotReply = "inApp" | "notification" | "phonePush" | "email" | "call";

export interface BotSpec {
  model?: string;
  effort?: string;
  accountId?: string;
  tokenBudget?: number;
  /** Automatically switch to another account or available provider on usage/rate limit. */
  autoFailover?: boolean;
  /** Optional explicit backup agent id when primary hits a limit (e.g. "codex", "agy", "claude"). */
  fallbackAgent?: string;
  /** Optional backup model id. */
  fallbackModel?: string;
  /** Optional backup effort. */
  fallbackEffort?: string;
  /** Proactive alert mode: skip noisy notifications when a routine replies with [NO_ACTION] / [BRAK_ZMIAN]. */
  quietWhenNoAction?: boolean;
  name: string;
  /** Dot colour (#rrggbb) or an animal id */
  avatar: string;
  /** "Who it is and what it does": the system prompt */
  prompt: string;
  /** "local" or a remote host id */
  host: string;
  agent: string;
  projectPath: string;
  triggers: BotTrigger[];
  permissions: { mode: BotPermissionMode; allowedTools: string[] };
  replies: BotReply[];
  /** Explicit human-selected delivery address; never inferred from agent output. */
  emailTo?: string | null;
  /** A text-only review of Claude's result, without tool access or a follow-up loop. */
  reviewWithGrok?: boolean;
  /** Fixed read-only SSH repository report, not remote agent execution. */
  remoteReport?: boolean;
  /** Runs per local day; null is unlimited */
  dailyLimit: number | null;
  /** Minimum remaining account limit % required for scheduled starts (0 or null disables; default 30). */
  minLimitReservePct?: number | null;
  /** Automatically pause schedule after 3 consecutive empty runs (default true). */
  stopAfterEmptyRuns?: boolean;
  wake?: BotWake;
  paused: boolean;
}

export type BotPauseReason = { kind: "emptyRuns"; count: number; atMs: number };

export interface BotLimitWait {
  leftPct: number;
  requiredPct: number;
  resetsMs: number;
}

export interface Bot extends BotSpec {
  id: string;
  createdMs: number;
  /** Current live loopback webhook URL (no secret), when listening. */
  webhookUrl?: string | null;
  wakes?: BotSleep;
  /** What it still uses in the folder of Rozmowy, or why it still works there. In words. */
  folderNote?: string;
  /** Consecutive empty runs (reset on any valid result, including [NO_ACTION], or on resume). */
  consecutiveEmptyRuns?: number;
  /** Set when Desk automatically paused the bot (e.g. after 3 empty runs in a row). */
  pauseReason?: BotPauseReason | null;
  /** Set when the last scheduled start was held back by the limit reserve. */
  waitingLimit?: BotLimitWait | null;
}

export type BotRunStatus = "running" | "ok" | "failed" | "skipped";

export interface BotRun {
  id: string;
  botId: string;
  /** "schedule" | "catch-up" | "manual" | "git-push" | "git-pr" | "webhook" | "file-change" */
  trigger: string;
  startedMs: number;
  endedMs: number | null;
  status: BotRunStatus;
  summary: string;
  /** A schedule that fired late: when it was due, and whether the Mac slept (false: Desk was not running). */
  late?: { dueMs: number; asleep: boolean };
  /** What had happened, for a run that this has woken. `night`: it had waited for the morning. */
  woke?: { by: BotHappening[]; night?: boolean };
}

export interface BotTemplate {
  /** "repair" | "pr-review" | "security" | "morning" */
  id: string;
  description: string;
  spec: BotSpec;
}

/** Tauri event emitted on every run start and finish; payload is a BotRun. */
export const AUTOMATIONS_RUN_EVENT = "automations://run";

// ── Local voice and Live screen access ─────────────────────────────────────

export interface VoiceShortcut {
  /** Saved setting. Accepts "auto", "off", "Fn" (macOS), "RightCtrl"/"RightAlt" (Win/Linux), or an accelerator. */
  shortcut: string;
  /** Effective binding after fallback, null when disabled or unavailable. */
  active: string | null;
  /** Optional platform note (e.g. Wayland global shortcut notice). */
  note?: string;
}

/** Payload of voice://agent. */
export interface VoiceAgentEvent {
  text: string;
  owner?: MicOwner | null;
  captureId?: number;
}

/** Payload of voice://barge-in: the human interrupted Desk's speech; clear TTS queues. */
export interface VoiceBargeInEvent {
  owner?: MicOwner | null;
  captureId?: number;
  /** Milliseconds from the human's first loud speech block to silencing Desk. */
  leadMs: number;
  /** True when confirmed immediately by an explicit interruption word ("stop", "czekaj"). */
  byWord?: boolean;
}

/** Owner of the active microphone capture for transcript routing. */
export type MicOwner = "call" | "live" | "hold" | "wake" | "chat" | "narration";

/** Listen on the main webview. Only voice://agent requests agent action. */
export interface VoiceEvents {
  "voice://download": VoiceDownloadEvent;
  "voice://level": VoiceLevelEvent;
  "voice://partial": VoicePartialEvent;
  "voice://final": VoiceFinalEvent;
  /** Final utterance with its leading "Desk," or "Desk " removed. */
  "voice://agent": VoiceAgentEvent;
  "voice://speaking": VoiceSpeakingEvent;
  "voice://barge-in": VoiceBargeInEvent;
  "voice://output-level": VoiceOutputLevelEvent;
  "voice://engine": VoiceEngineStatus;
  /** `held`: a hold-to-talk session (Fn or the shortcut kept down). */
  "voice://state": {
    listening: boolean;
    held: boolean;
    captureId?: number;
    owner?: MicOwner | null;
    holdId?: number | null;
    /** It has ended by itself after a sentence, and the sentence is still on its way. */
    bySilence?: boolean;
  };
  /** The key of the dictation is down and the microphone is being switched on: nobody is heard yet. */
  "voice://starting": { held: boolean; captureId: number; holdId?: number | null };
  /** `kind`: what the person can put right about the microphone. `retryable`: the recording is still there. */
  "voice://error": {
    message: string; owner?: MicOwner | null; captureId?: number; retryable?: boolean; kind?: "denied" | "nodevice" | null;
  };
  "voice://live": VoiceLiveEvent;
  "call://incoming": IncomingCallEvent;
  /** Payload: the call id. A paired phone answered or declined the ring. */
  "call://remote-handled": string;
}

/** Global Quartz points, measured from the top left of the primary display. */
export interface ScreenPoint {
  x: number;
  y: number;
}

export interface ScreenElement extends ScreenPoint {
  /** Scoped to this snapshot. */
  id: string;
  role: string;
  title: string;
  w: number;
  h: number;
}

export interface ScreenSnapshot {
  app: string;
  window: string;
  elements: ScreenElement[];
}

export interface ScreenOcr {
  text: string;
  engine: "vision";
  confidence: number;
}

/**
 * A picture of the display with the front window (on a very wide display: of the area around that window),
 * kept in the support dir (newest few only).
 */
export interface ScreenCapture {
  path: string;
  /** Size of the PNG in pixels (what the model sees). */
  width: number;
  height: number;
  /** Top left corner of the captured area in global Quartz points; 0 when missing. */
  screenX?: number;
  screenY?: number;
  /** Size of the captured area in Quartz points (what clicks use). */
  screenWidth: number;
  screenHeight: number;
  /** The same PNG, for the preview (the webview cannot read local files). */
  pngBase64: string;
  /** Frontmost application and focused window title when the frame was captured. */
  targetApp?: string;
  targetWindow?: string;
  /** Quartz number of that window: it stays the same while the title changes. */
  targetId?: number;
}

/** The application in front and its window, read without scanning the window's contents. */
export interface ScreenFront {
  app: string;
  window: string;
  id: number | null;
}

/** Pointer position and seconds since the last key press: to notice a person taking over. */
export interface ScreenActivity {
  x: number;
  y: number;
  keyIdleSecs: number;
  /** Since a button of the mouse was last pressed, and since the last scrolling. */
  clickIdleSecs?: number;
  scrollIdleSecs?: number;
  /** A button of the mouse is down now. */
  held?: boolean;
}

export type ScreenClick = (ScreenPoint | { x?: never; y?: never }) & {
  button?: "left" | "right";
  double?: boolean;
  /** Quartz number of the only window that may get it. */
  window?: number | null;
};

/** A part of the desktop, in its points. */
export interface ScreenBox { x: number; y: number; w: number; h: number }

/** What cut a movement of the mouse short: the person, a window that has moved, or a stop. */
export type ScreenHalt = "taken" | "moved" | "stopped";

/**
 * What a stroke meets where the button goes down or up. `vague`: the program gives no name to it, as to a canvas and to a
 * button that it tells nobody about. `mark` stays the same while the same thing is there.
 */
export interface ScreenMet { press: boolean; label: string; vague: boolean; mark: string }

/** `done`: how much of a stroke is there, 0 to 1. */
export interface ScreenDrawn { done: number; halt: ScreenHalt | null }

/** Argument objects and resolved Tauri command results. */
export interface VoiceScreenCommands {
  voice_model_status(): VoiceModelStatus;
  /** Returns at once; progress and the outcome arrive on voice://download. */
  voice_model_download(args: { modelId: string }): void;
  voice_model_cancel(): void;
  voice_remove_legacy_models(): number;
  voice_retry_last(): void;
  /** `sound`: where the microphone is chosen; otherwise where Desk is allowed to hear. */
  voice_open_mic_settings(args: { sound: boolean }): void;
  /** The number of the recording: `captureId` in the events about it. */
  voice_start(args?: { language?: string | null; modelId?: string | null; wakeWord?: string | null }): number;
  voice_stop(): void;
  voice_speak(args: { text: string; engine?: "zonos3" | "reverb" | "piper" }): void;
  voice_speak_stop(): void;
  voice_call_start(args: { call: IncomingCallEvent }): void;
  voice_shortcut(): VoiceShortcut;
  voice_set_shortcut(args: { shortcut: string }): VoiceShortcut;
  voice_engine_status(): VoiceLiveEngineStatus;
  voice_engine_set(args: { choice: string }): VoiceLiveEngineStatus;
  voice_engine_set_key(args: { provider: string; key: string }): VoiceLiveEngineStatus;
  voice_engine_clear_key(args: { provider: string }): VoiceLiveEngineStatus;
  voice_live_start(): VoiceLiveEngineStatus;
  voice_live_stop(): void;
  voice_live_text(args: { text: string }): string;
  screen_ax(): ScreenSnapshot;
  /** Omit the PNG to read the main display. */
  screen_ocr(args?: { pngBase64?: string }): ScreenOcr;
  screen_move(args: ScreenPoint): void;
  /** Omit the coordinates to click at the current pointer. */
  screen_click(args?: ScreenClick): void;
  screen_window_box(args: { window: number }): ScreenBox | null;
  /** Fails when not all that lies at these points of the window was read. */
  screen_under(args: { points: [number, number][]; window: number }): ScreenMet[];
  /** One stroke with the left button held; `place`: where the window has to be. */
  screen_draw(args: { points: [number, number][]; from: number; window: number; place: ScreenBox }): ScreenDrawn;
  /** Without a point the front window scrolls. `pages`: of the window, otherwise points. */
  screen_scroll(args: { x: number | null; y: number | null; right: number; down: number; pages: boolean }): ScreenHalt | null;
  screen_capture(): ScreenCapture;
  screen_front(): ScreenFront;
  /** The window that a click at this point goes to, once the bar has stepped aside. */
  screen_window_at(args: ScreenPoint): ScreenFront;
  /** Types text as Unicode key events (max 2000 characters). */
  screen_type(args: { text: string }): void;
  /** One key or combination such as "return" or "cmd+t". */
  screen_key(args: { combo: string }): void;
  screen_activity(): ScreenActivity;
  /** On: two Escape presses within 600 ms emit live://stop. */
  live_guard(args: { mode: "off" | "listening" | "working" | "yielded" | "returning" }): void;
}

/** Emitted to the main window by live_guard. */
export const LIVE_STOP_EVENT = "live://stop";

// ── Remote access (iroh, desk/1) ────────────────────────────────────────────

/** How a paired phone currently reaches this desk. */
export type RemoteRouteKind = "lan" | "direct" | "relay";

export interface RemoteRouteInfo {
  kind: RemoteRouteKind;
  latencyMs: number;
}

export interface RemoteDevice {
  name: string;
  nodeId: string;
  /** Unix seconds. */
  pairedAt: number;
  /** Unix seconds. */
  lastSeen: number;
  /** Defaults to false until explicitly enabled on desktop. */
  terminalAccess?: boolean;
  /** Absent for a phone paired before these rights existed. */
  rights?: PhoneRights | null;
  /** Absent: a phone. */
  kind?: DeviceKind;
  /** null while the device is not connected. */
  route: RemoteRouteInfo | null;
}

/** Event `remote://status` carries the full list on every change. */
export type RemoteStatusEvent = RemoteDevice[];

export interface RemoteInfo {
  running: boolean;
  nodeId: string | null;
  relayUrl: string | null;
  devices: RemoteDevice[];
}

export interface RemotePairing {
  /** Render as a QR code. */
  payload: string;
  /** Unix seconds; the code lives 5 minutes and works once. */
  expiresAt: number;
}

export interface RemoteSettings {
  /** Self-hosted iroh relay; null uses the public n0 relays. */
  relayUrl: string | null;
  /** Name of the user's Cloudflare tunnel (`cloudflared tunnel run <name>`). */
  cloudflareTunnel: string | null;
}

export type CloudflaredStatus =
  | { state: "notInstalled" }
  | { state: "stopped" }
  | { state: "running"; pid: number }
  | { state: "exited"; code: number | null };

export interface RemoteSession {
  slug: string;
  path: string;
  agent: string;
  instance: number;
  state: "working" | "waiting" | "idle" | "exited" | null;
  /** Current git branch of `path`, when known. */
  branch?: string | null;
  /** Unix seconds of the last hook event for this session, when known. */
  lastActiveTs?: number | null;
}

export interface RemoteDeskStats {
  agentsLaunched: number;
  agentHours: number;
  prsCreated: number;
}

export interface RemoteDeskInfo {
  name: string;
  os: "macos" | "windows" | "linux";
  worktrees: number;
  activeSessions: number;
  /** Omitted when the desktop does not track these counters yet. */
  stats?: RemoteDeskStats;
}

export interface RemotePermissionRequest {
  id: string;
  slug: string;
  /** The hook's own message; when it sent none, only the tool name (never its arguments). */
  message: string | null;
  /** The tool the agent wants to run (absent from older desktops). */
  tool?: string | null;
  /** That tool's real arguments (target file, command, ...) as `key: value` lines. */
  input?: string | null;
  /** `input` was shortened: the phone must not approve what it cannot show. */
  inputTruncated?: boolean;
  ts: number;
  /** Who asks, when `slug` need not be a session of the list: an approval of Desk itself. */
  agent?: string | null;
  /** When the question lapses, unix s. Without it the phone counts from `ts`. */
  expiresAt?: number | null;
}

/** A call the desktop is ringing, offered to the paired phone. */
export interface RemotePendingCall {
  id: string;
  agent: string;
  title: string;
  reason: string;
  project: string | null;
  initialPrompt: string | null;
  ts: number;
  /** True when this bot does not yet have remembered OpenAI consent (`botCallOpenai`) and either its model or call voice uses OpenAI. */
  botOpenaiConsentNeeded?: boolean;
  /** True when the bot's own model may send words to OpenAI (false: local computer voice can answer without OpenAI consent). */
  botWordsNeedOpenai?: boolean;
}

export interface RemoteBotReply {
  id: string;
  name: string;
  failed: boolean;
  summary: string;
  /** Desktop time in seconds. */
  ts: number;
}

/** What a paired phone may do; one switch each on the phone and on the computer (`phone.rs`). */
export interface PhoneRights {
  sessions: boolean;
  approvals: boolean;
  screen: boolean;
  power: boolean;
  /** Typing the password on the lock screen of the computer. Off until the owner turns it on. */
  unlock: boolean;
  files: boolean;
}

export type PhoneInput =
  | { kind: "move"; dx: number; dy: number }
  | { kind: "click"; right?: boolean; double?: boolean }
  | { kind: "hold"; down: boolean }
  | { kind: "scroll"; dx: number; dy: number }
  | { kind: "type"; text: string }
  | { kind: "keys"; combo: string };

/**
 * When a change of a working agent starts to work: after the whole turn, a model at the next step, an effort with the
 * next message, or a model at the next step and its effort with the next message. Null: the agent is free, so at once.
 */
export type ChangeApplies = "turn" | "step" | "message" | "stepAndMessage" | null;

/** Only open background work. No commands, arguments, output, paths or failure details. */
export interface PhoneBackground {
  /** False when Desk cannot see all the agents. An empty list then means unknown. */
  complete: boolean;
  tasks: PhoneBackgroundTask[];
}

export interface PhoneBackgroundTask {
  /** Opaque handle for one task on the computer that answered. Never a PID. */
  token: string;
  program: string | null;
  session: string | null;
  kind: "command" | "watch" | "helper" | "other";
  since: number;
  stage: "running" | "stopping" | "refused";
  canStop: boolean;
}

/** Everything a phone can ask for beyond the terminals and approvals. */
export type PhoneAction =
  | PhoneSwarmAction
  | { kind: "computer" }
  | { kind: "overview" }
  | { kind: "background" }
  | { kind: "stopBackground"; token: string }
  /** `slug` with a ":" is a conversation without a terminal: `talk:`, `bot:`, `dot:` with an id, or `team:`. */
  /** `have`: the turns that the phone already keeps, by `PhoneChat.revs`. They are left out of the answer. */
  | { kind: "chat"; slug: string; after?: string | null; have?: string[]; cards?: boolean }
  /** What a command wrote: `turn` is the `started` of its turn, `id` the one of the step. Answers `PhoneOutput`. */
  | { kind: "step"; slug: string; turn: number; id: string }
  /**
   * One piece of a picture that an answer shows by its place on the computer, as a JPEG no wider than `width`, base64.
   * Only from the folders whose files the phone may read. Answers `PhoneMockupPart`; `offset` is the `next` of the piece before.
   */
  | { kind: "picture"; slug: string; path: string; width: number; offset: number }
  /** Copies the picture `id` that an agent had made into the project of the session. Answers `{ path }`, its place there. */
  | { kind: "savePicture"; slug: string; id: string }
  /** `quote`: the text is a bot's own report sent back to it: Desk reads no order for itself in it. */
  | { kind: "say"; slug: string; text: string; files?: string[]; quote?: boolean; clientMessageId?: string }
  /** One-use reference from the iPhone notification. Only the sending computer resolves it to a chat. */
  | { kind: "replyToNotice"; reply: string; text: string }
  | { kind: "interrupt"; slug: string }
  /**
   * Yes or no to `PhoneChat.pending`, or the answers by the text of each question. `always`: also the next requests of
   * this kind, where `PhoneAsk.always` says that the agent can.
   */
  | { kind: "answer"; slug: string; request: string; allow: boolean; always?: boolean; answers?: Record<string, string> }
  /** Only in a conversation of the window. */
  | { kind: "setPermission"; slug: string; permission: PhonePermission }
  /** Another time for a waiting message, or `remove`, which answers its text. */
  | { kind: "queue"; slug: string; id: string; mode: PhoneQueueMode | "remove" }
  | { kind: "models"; slug: string }
  /** Answers `{ waits, applies }`. `waits`: it starts to work only after what the agent does now. */
  | { kind: "setModel"; slug: string; agent: string; model: string; effort: string }
  /** Only where `PhoneModels.manager` is given. */
  | { kind: "setManager"; slug: string; on: boolean }
  /** `PhoneAccount`, or null: this conversation has no account to choose. Only where `PhoneOverview.accounts` is given. */
  | { kind: "chatAccount"; slug: string }
  /**
   * Another account for a conversation. Answers `{ slug, waits }`: a session starts again and has another slug;
   * `waits`: the agent finishes its answer first.
   */
  | { kind: "setChatAccount"; slug: string; account: string }
  /**
   * Answers `{ talks: PhoneTalk[] }`; with `voice` also `voice: PhoneVoiceTalk[]`. An older Desk does not know the word and
   * leaves that list out.
   */
  | { kind: "talks"; voice?: true }
  | { kind: "newTalk"; text: string; files?: string[]; agent?: string; model?: string; effort?: string; permission?: PhonePermission; account?: string }
  | { kind: "renameTalk"; id: string; title: string }
  | { kind: "moveTalk"; id: string; project: string }
  | { kind: "deleteTalk"; id: string }
  | { kind: "botChoices" }
  | { kind: "saveBot"; id?: string; bot: PhoneBotForm }
  | { kind: "deleteBot"; id: string }
  | { kind: "pauseBot"; id: string; paused: boolean }
  | { kind: "botRun"; id: string }
  | { kind: "botMemory"; id: string }
  | { kind: "saveBotMemory"; id: string; text: string }
  | { kind: "key"; slug: string; key: string }
  | { kind: "closeSession"; slug: string }
  | { kind: "choices" }
  /** `account`: a Claude account, which becomes the project's one, as on the computer. */
  | { kind: "newSession"; project: string; agent: string; branch?: string | null; task?: string | null; account?: string }
  | { kind: "bots" }
  | { kind: "runBot"; id: string }
  | { kind: "usage" }
  | { kind: "mockups" }
  /** One piece of what a version shows: an HTML page ready to be drawn. `offset` is the `next` of the piece before. */
  | { kind: "mockup"; id: string; version: number; offset: number }
  /** Null takes the decision back. `changes` needs a note. */
  | { kind: "decideMockup"; id: string; version: number; verdict: ArtifactVerdict | null; note?: string }
  | { kind: "power"; act: "screenOn" | "lock" | "sleep" }
  /** Only on the lock screen of macOS; the password is not kept anywhere. */
  | { kind: "unlock"; password: string }
  | { kind: "keepAwake"; on: boolean }
  /** "Done for today". Answers `PhoneEvening`. An older Desk does not know it, and `computer` has no `evening` then. */
  | { kind: "evening"; act: PhoneEveningAct }
  | { kind: "screen"; width: number; after?: string | null }
  | { kind: "input"; events: PhoneInput[] }
  | { kind: "clipboard" }
  | { kind: "setClipboard"; text: string }
  | { kind: "files"; path: string }
  | { kind: "readFile"; path: string }
  /** One piece of a file, base64. The first has `offset` 0; the answer names the file on the computer. */
  | { kind: "upload"; id: string; name: string; offset: number; data: string }
  | { kind: "secret_create"; label: string; value: string; conversationId?: string }
  | { kind: "secret_revoke"; id: string }
  /** The owner's list, after `act` when there is one. Answers `PhoneInbox`. */
  | { kind: "inbox"; act?: NoticeAct }
  /** Frontend screen check state for a known project, or ordered event batches since `afterSeq`. */
  | { kind: "frontState"; path: string; dir?: string; afterSeq?: number; epoch?: string }
  /** Small view screenshot (by `name`) or cropped problem image (by `problemId`), width in 100..=2000, chunked by `offset`. */
  | { kind: "frontShot"; path: string; dir?: string; name?: string; problemId?: string; width: number; offset?: number }
  /** Dispatch a fix task for one or more frontend problems in a known project. */
  | { kind: "frontFix"; path: string; dir?: string; problemIds: string[] }
  /** Mark a frontend problem as intentional ("to celowe") or undo it. */
  | { kind: "frontKeep"; path: string; dir?: string; problemId: string; kept: boolean };

export interface PhoneFrontProblem {
  id: string;
  kind: import("./front").FrontKind;
  severity: import("./front").FrontProblem["severity"];
  title: import("./front").FrontText;
  places: import("./front").FrontProblem["places"];
  status: import("./front").FrontProblem["status"];
}

export interface PhoneFrontState {
  epoch?: string;
  seq: number;
  root: string;
  dir: string;
  label: string;
  allowed: boolean;
  run: import("./front").FrontRun | null;
  views: import("./front").FrontView[];
  problems: PhoneFrontProblem[];
  waitingReason?: import("./front").FrontText | null;
  autoFix: boolean;
  lastAutoFix?: {
    sessionId: string;
    rounds: number;
    fixed: { problemId: string; title: import("./front").FrontText; kind: import("./front").FrontKind }[];
    remaining: number;
    atMs: number;
  } | null;
  preexistingOpenProblems: number;
}

export interface PhoneFrontEventBatch {
  epoch?: string;
  root: string;
  dir: string;
  seq: number;
  events: import("./front").FrontEvent[];
}

export interface PhoneFrontEventsPage {
  epoch?: string;
  seq?: number;
  resync?: boolean;
  events: PhoneFrontEventBatch[];
}

export interface PhoneFrontShotChunk {
  data: string;
  next: number | null;
  size: number;
  mimeType: string;
}

export interface PhoneFrontFixResult {
  sessionId: string;
  openedNew: boolean;
  problemIds: string[];
}

/** `lid`: only when the person has changed it. */
export type PhoneEveningAct =
  | { act: "start"; hour?: number; lid?: boolean; mode?: import("./evening").EveningAwayMode; durationMin?: number }
  | { act: "end" };

/** The silence of "Done for today", as a phone gets it. It names no session. */
export interface PhoneEvening {
  /** In seconds; `hour` is what the clock of the computer shows then. */
  night: { since: number; until: number; hour: number; mode?: import("./evening").EveningAwayMode } | null;
  /** Work goes on also with the lid closed. */
  lid: boolean;
  /** The computer would ask for a password first, so it can be switched on only there. */
  lidAsks: boolean;
}

export interface PhoneComputer {
  name: string;
  os: "macos" | "windows" | "linux";
  /** Desk itself is locked. */
  locked: boolean;
  /** The computer shows its lock screen. Missing in an older Desk. */
  screenLocked?: boolean;
  battery: { percent: number; charging: boolean } | null;
  celsius: number | null;
  /** "Always available" is on. */
  awake: boolean;
  /** "Done for today". Missing in an older Desk. */
  evening?: PhoneEvening;
  seesScreen: boolean;
  controls: boolean;
  /** The lock screen takes a password from the phone. Missing in an older Desk, which runs only macOS here. */
  unlocks?: boolean;
  /** Why this kind of session shows no screen. */
  screenLimit?: "wayland";
  /** Where a wake-up packet goes. */
  network: { mac: string; ip: string; broadcast: string }[];
  rights: PhoneRights;
  /** The version of Desk and what it can do for another computer. Missing in an older Desk. */
  version?: string;
  peer?: PeerInfo;
  /** Supports idempotent `clientMessageId` deduplication for `say`. Missing in an older Desk. */
  messageDedup?: boolean;
}

/** What `overview` answers. All but the sessions is missing from older desktops and while the window does not answer. */
export interface PhoneOverview {
  sessions: PhoneSession[];
  /** How the owner wants to be called. */
  owner?: string;
  /** The projects and branches of the list on the computer. It also has projects that no session works in now. */
  places?: PhonePlace[];
  /** What a new conversation starts with. Missing: this Desk takes no other choice from a phone. */
  permission?: PhonePermission;
  /** The account of a conversation can be chosen from a phone. Missing: this Desk is older. */
  accounts?: true;
}

/** The account that a conversation works on. */
export interface PhoneAccount {
  id: string;
  /** Agent this account belongs to (defaults to "claude" when omitted by older Desk versions). */
  agent?: string;
  /** A change ends the program of the session and starts it again on the new account. */
  restarts?: boolean;
}

export interface PhonePlace extends PhoneProject { branches: { name: string; main: boolean }[] }

export type PhonePermission = "read" | "ask" | "yolo";
/** `now`: a separate answer beside the work. */
export type PhoneQueueMode = "now" | "during" | "after" | "later";
export interface PhoneQueued {
  id: string; text: string; mode: PhoneQueueMode;
  /** Of `now`: what became of it. */
  state?: "running" | "done" | "failed" | "sent"; answer?: string;
}

export interface PhoneMockup {
  id: string; title: string; project: string; agent: string;
  /** The conversation that made it, when it is still there. */
  slug?: string | null;
  /** Unix ms. */
  at: number;
  versions: { n: number; at: number }[];
  /** Of the newest version; null: waits for the owner. */
  verdict: ArtifactVerdict | null;
  note: string;
}
/** `next`: where the following piece begins; null: this was the last one. `size`: bytes of the whole page. */
export interface PhoneMockupPart { data: string; next: number | null; size: number }
/** The end of what a command wrote. `cut`: its beginning stayed on the computer. */
export interface PhoneOutput { text: string; cut: boolean }

export interface PhoneSession extends RemoteSession {
  title: string;
  /** The last thing that the agent wrote. */
  said: string;
  /** The project as the window of Desk shows it; absent from older desktops and while the window does not answer. */
  project?: PhoneProject;
  /** The session that opened this one. */
  parent?: string | null;
  /** Manager mode is on: the crown. */
  manager?: boolean;
  /** Its model and effort in words. */
  uses?: string;
  /** What its chat in the window asks for. */
  ask?: PhoneAsk;
  /** The sub-agents that work inside this session now. */
  helpers?: PhoneHelper[];
  /** The slugs it had before its account was changed: a phone that shows one of them goes on with this session. */
  was?: string[];
}

export interface PhoneHelper { id: string; name: string; task: string; status: "running" | "done" | "failed" }

export interface PhoneProject { path: string; name: string; color: string; group: string | null }

/** What the agent in a chat waits for. */
export interface PhoneAsk {
  id: string;
  title: string;
  text: string;
  /** `text` was shortened: the phone must not approve what it cannot show. */
  cut: boolean;
  /** The agent can be allowed the same thing from now on: what exactly, in words to show before that is chosen. */
  always?: string;
  /**
   * Questions with ready answers; empty for a yes or no. `details`: what the agent says about each option, in the same
   * order; empty where it says nothing. `consent`: a yes goes outside or cannot be taken back, so nothing is chosen for
   * the owner; an older Desk does not say it. `brake`: what the safety brake of the computer lets through after a yes, or
   * that it asks once more, in words to show.
   */
  questions: { question: string; header: string; options: string[]; details?: string[]; multi: boolean; consent?: true; brake?: string }[];
}

export interface PhoneModel {
  id: string; name: string; efforts: string[];
  /** Score and cost by effort ("" for a model without one), as the desktop writes them: "IQ 57 · $0.42/task". */
  rates?: Record<string, string>;
}
export interface PhoneAgent { id: string; name: string; models: PhoneModel[] }
export interface PhoneModels {
  agent: string; model: string; effort: string; agents: PhoneAgent[];
  /** Manager mode; missing where it cannot be changed. */
  manager?: boolean;
}

/** A conversation without a project. `id` is its slug. */
export interface PhoneTalk {
  id: string;
  title: string;
  agent: string;
  /** Unix ms. */
  at: number;
  state: RemoteSession["state"];
  said: string;
  project: string;
  /** False: only the agent's own record of it exists, which Desk does not delete. */
  canDelete: boolean;
}

/** A conversation held by voice. It is never among `PhoneTalk`s. `id` is its slug. */
export interface PhoneVoiceTalk {
  id: string;
  /** "": the person said nothing in it. */
  title: string;
  agent: string;
  /** Unix ms. */
  at: number;
  state: RemoteSession["state"];
  /** The last sentence; `byMe`: of the person. */
  said: string;
  byMe: boolean;
  /** Ekran na żywo: the agent worked on the screen. It can only be read. */
  screen?: true;
  /** Of a live session, when they are known: how long it took and how many actions the agent did. */
  ms?: number;
  actions?: number;
}

export type PhoneBlock =
  | { kind: "text"; text: string }
  /** `ms`: how long a command took. `state` of a step that is no command: only "failed". `id`: the command wrote something, which `step` gives. */
  | { kind: "step"; name: string; detail: string; command?: boolean; state?: "running" | "done" | "failed"; ms?: number; id?: string }
  /** A message between two sessions. `who`: the other one; empty when its name is not known. */
  | { kind: "peer"; sent: boolean; who: string; text: string }
  /**
   * A picture that the agent had made. `shape`: "16:9". Once `made`: `id` (read it with `picture`, `path` "artifact:<id>"),
   * `from`: whose limit it used, `left`: how many more this conversation may have. `failed`: `text` says why.
   */
  | { kind: "picture"; state: "drawing" | "made" | "failed"; shape: string; id?: string; name?: string; from?: string; left?: number; text?: string };

export interface PhoneTurn {
  /** Whose answer it is, where several bots write. */
  by?: string;
  user: string;
  /** Unix ms. */
  started: number;
  ended: number;
  blocks: PhoneBlock[];
  files: {
    path: string; added: number; removed: number; lines: string[];
    /** Where each changed part begins: in `lines`, and in the file before and after. */
    parts?: { from: number; old: number; new: number }[];
  }[];
  /** The steps that the agent works by, as it last wrote them. */
  plan?: { text: string; status: "pending" | "running" | "done" }[];
  /** The sub-agents that it started. */
  helpers?: PhoneHelper[];
}

export type PhoneChat =
  | { rev: string; same: true; state: RemoteSession["state"] }
  | {
      rev: string;
      same?: undefined;
      state: RemoteSession["state"];
      agent: string;
      title: string | null;
      /** The agent already has a transcript. */
      found: boolean;
      /** Older messages stayed on the computer. */
      cut: boolean;
      model: string | null;
      effort: string | null;
      /** "ask" | "edits" | "auto" | "yolo": how Desk starts this agent. */
      permission: string;
      turns: PhoneTurn[];
      /** One for each turn, in order, when the phone asked with `have`; `turns` then has only the ones it lacks. */
      revs?: string[];
      /** The conversation runs in the window of Desk, not in a terminal: `answer`, `models` and `setModel` work. */
      window?: boolean;
      pending?: PhoneAsk | null;
      /** Messages that wait until the agent is free. */
      queued?: string[];
      /** The same messages and the ones answered beside the work, to change when each is sent. */
      queue?: PhoneQueued[];
      /** How much of the agent's context is used, in percent; null: not known yet. */
      context?: number | null;
      error?: string | null;
      /** The account has nothing left. */
      errorKind?: "limit";
      /** What this Desk can do here that an older one cannot. */
      can?: "picture"[];
      /** Held by voice. "screen": Ekran na żywo, which can only be read; "talk": it can be written in. */
      voice?: "talk" | "screen";
    };

export interface PhoneChoices {
  /** `account`: the Claude account that a new session of this project starts with, unless another is chosen. */
  projects: { path: string; name: string; git: boolean; active: number; account?: string }[];
  agents: { id: string; name: string }[];
}

export interface PhoneBot {
  id: string;
  name: string;
  avatar: string;
  agent: string;
  /**
   * `summary` is cut short; `state`, `title` and `lead` come from the whole of it, in the language of the computer
   * (absent from older desktops). The whole run: `botRun`.
   */
  last: { status: "running" | "ok" | "failed" | "skipped"; started: number; ended: number | null; summary: string; state?: RunState; title?: string; lead?: string } | null;
  /** When it works, in words. This and the rest: absent from older desktops. */
  schedule?: string;
  paused?: boolean;
  /** What its chat does now. */
  state?: RemoteSession["state"];
  routines?: string[];
  form?: PhoneBotForm;
}

/** The last run of a bot, whole: what the phone shows in the bot's conversation and in the reader. */
export interface PhoneBotRun {
  id: string;
  status: "running" | "ok" | "failed" | "skipped";
  /** What started it, in words. */
  trigger: string;
  started: number;
  ended: number | null;
  summary: string;
  title: string;
  /** Why it started late, and what Desk warns about. */
  notes: string[];
  /** Of a run that failed: what happened and what to do. */
  what?: string;
  advice?: string;
}

export interface PhoneBotRunAnswer {
  run: PhoneBotRun | null;
}

/** The bot as the form of the phone has it. */
export interface PhoneBotForm {
  name: string;
  prompt: string;
  avatar: string;
  agent: string;
  /** "" = chosen by Desk. */
  model: string;
  effort: string;
  accountId: string;
  permission: BotPermissionMode;
  /** "" = the bot's own folder. */
  projectPath: string;
  when: BotTrigger;
  replies: "phone" | "desk" | "email" | "call";
  emailTo: string;
  /** Agent that takes over at a limit; "" = chosen by Desk, "off" = none. */
  fallback: string;
}

export interface PhoneBots {
  bots: PhoneBot[];
  /** ChatGPT's Dot, when this computer has it. */
  dot?: { id: string; name: string; connected: boolean } | null;
}

export interface PhoneBotChoices {
  agents: PhoneAgent[];
  accounts: { id: string; agent: string; name: string }[];
  projects: { path: string; name: string }[];
  avatars: string[];
  templates: { id: string; note: string; form: PhoneBotForm }[];
}

export interface PhoneUsageWindow {
  label: string;
  usedPercent: number;
  /** Unix seconds */
  resetsAt: number;
  /** Set when the limit is one group of models' only. */
  group?: string;
}

/** One account of the screen "Accounts and limits". What is optional is missing from an older Desk. */
export interface PhoneUsage {
  agent: string;
  account: string;
  name: string | null;
  /** The limits that decide whether the account can work, all that an older phone shows. Empty without a reading. */
  windows: PhoneUsageWindow[];
  /** Every limit, also of single models and groups of models. */
  all?: PhoneUsageWindow[];
  /** When the numbers were read, Unix seconds. */
  checkedAt?: number;
  /** Why there is no current reading. */
  problem?: AccountUsageProblem;
  /** An account with an API key: its provider gives no limit. */
  api?: boolean;
}

export interface PhoneScreen {
  id: string;
  /** Base64; null when the picture is the one that the phone already has. */
  jpeg: string | null;
  width: number;
  height: number;
  /** The display and the pointer on it, in points. */
  screen: { w: number; h: number };
  pointer: { x: number; y: number };
}

export interface PhoneFolder {
  path: string;
  cut: boolean;
  entries: { name: string; folder: boolean; size: number }[];
}

export interface PhoneFile {
  path: string;
  size: number;
  binary?: boolean;
  cut?: boolean;
  text: string;
}

/** Wire format of ALPN `desk/1`: u32 big-endian length + JSON, one request per stream. */
export type RemoteRequest =
  | { type: "pair"; token: string; name: string }
  /** `pair` with the rights left on in the phone. A Desk older than these rights answers `bad_request`. */
  | { type: "connect"; token: string; name: string; rights: PhoneRights }
  /** A phone can only give rights up. */
  | { type: "keepRights"; rights: PhoneRights }
  | { type: "do"; action: PhoneAction }
  | { type: "listSessions" }
  | { type: "deskInfo" }
  | { type: "readLines"; slug: string; lines: number }
  | { type: "sendText"; slug: string; text: string }
  | { type: "listPermissions" }
  | { type: "botReplies"; ack: string | null }
  | { type: "answerPermission"; id: string; allow: boolean }
  /** Voice call as text. `project` must be a known project (else home, Read). `incomingId` answers a ring from `pendingCalls`. */
  | { type: "callStart"; project?: string | null; incomingId?: string | null }
  | { type: "callSay"; callId: string; text: string }
  /** Live progress (what the agent is doing and partial reply text) during an active turn. */
  | { type: "callProgress"; callId: string }
  /** Upgrades the stream to full-duplex encrypted binary call audio (IMA ADPCM 16 kHz mono + Reverb-TTS). */
  | { type: "callAudio"; callId: string; codec: "adpcm"; sampleRate: 16000 }
  /** Hangs up; for a still-ringing call id, declines it. */
  | { type: "callEnd"; callId: string }
  /** Phone confirms that an incoming call is actively ringing (or reports that system settings silenced it). */
  | { type: "callRinging"; callId: string; blocked?: boolean }
  /** Grants remembered per-bot OpenAI consent (`botCallOpenai`) for a currently ringing bot call. */
  | { type: "callAllowBotOpenai"; callId: string }
  | { type: "pendingCalls" }
  | { type: "pushSubscription" }
  /**
   * The address Apple gave the app on this iPhone; null when the phone wants no notifications.
   * `key` is the right to send to it through the server in `push-server/`; null when there is no server.
   */
  | { type: "pushToken"; token: string | null; language: "pl" | "en"; key?: string | null }
  /** Sent by the Android service, not by JavaScript. `done` answers with `{ notices: { id, kind, text }[], on }`. */
  | { type: "notices"; ack: string[]; allowed: boolean; wait: number; language: "pl" | "en"; ringCap?: boolean; ringBlocked?: boolean };

export type RemoteResponse =
  | { type: "paired" }
  | { type: "done"; data: unknown }
  | { type: "pushSubscription"; subscription: RemotePushSubscription | null }
  | { type: "sessions"; sessions: RemoteSession[] }
  | { type: "deskInfo"; info: RemoteDeskInfo }
  | { type: "lines"; slug: string; text: string }
  | { type: "sent" }
  | { type: "permissions"; requests: RemotePermissionRequest[] }
  | { type: "botReplies"; replies: RemoteBotReply[] }
  | { type: "answered" }
  | { type: "callStarted"; callId: string; project: string | null; greeting: string | null; can?: string[] }
  | { type: "callReply"; callId: string; text: string }
  | { type: "callProgress"; callId: string; activity?: string | null; text?: string | null }
  | { type: "callAudioReady"; codec: string; sampleRate: number; voice: string }
  | { type: "callEnded" }
  | { type: "pendingCalls"; calls: RemotePendingCall[] }
  | { type: "error"; code: string; message: string };

// ── Desk 2.0: Docker (apps/desktop/src-tauri/src/docker.rs) ─────────────────

export type DockerError =
  | { kind: "notInstalled" }
  | { kind: "daemonDown" }
  /** A server from the list did not answer in time. */
  | { kind: "noAnswer" }
  | { kind: "other"; message: string };

/** A server of the Docker screen (docker_hosts.rs). The local Docker is not on this list. */
export interface DockerHost {
  id: string;
  name: string;
  /** `ssh://[user@]host[:port]` or `tcp://host:port`. */
  url: string;
}

export interface DockerHostCheck {
  version: string;
  containers: number;
}

export type DockerAgentAccess = "none" | "readLogs" | "control";

export type ContainerHealth = "healthy" | "unhealthy" | "starting" | "none";

export interface DockerPortMapping {
  hostIp: string | null;
  hostPort: number | null;
  containerPort: number;
  protocol: string;
  label: string;
  previewUrl: string | null;
}

export interface DockerContainer {
  id: string;
  name: string;
  service: string | null;
  project: string | null;
  image: string;
  state: string;
  status: string;
  health: ContainerHealth;
  ports: DockerPortMapping[];
  cpuPercent: number;
  memPercent: number;
  memUsedBytes: number | null;
  memLimitBytes: number | null;
  memUsage: string | null;
  networks: string[];
  mounts: string[];
}

export interface DockerComposeGroup {
  name: string;
  isCompose: boolean;
  projectDir: string | null;
  configFiles: string[];
  status: string | null;
  agentAccess: DockerAgentAccess;
  containers: DockerContainer[];
}

export interface DockerImageInfo {
  id: string;
  repository: string;
  tag: string;
  size: string;
  sizeBytes: number | null;
  createdSince: string;
  createdAt: string;
  digest: string | null;
  usedBy: string[];
}

export interface DockerVolumeInfo {
  name: string;
  driver: string;
  mountpoint: string;
  scope: string;
  size: string | null;
  project: string | null;
  usedBy: string[];
}

export interface DockerSnapshot {
  groups: DockerComposeGroup[];
  images: DockerImageInfo[];
  volumes: DockerVolumeInfo[];
}

// ── Desk 2.0: Review / git / gh (apps/desktop/src-tauri/src/review.rs) ──────

export type ReviewFileState =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "copied"
  | "typeChanged"
  | "untracked"
  | "conflicted";

export interface ReviewStatusFile {
  path: string;
  origPath: string | null;
  indexStatus: string | null;
  worktreeStatus: string | null;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
  state: ReviewFileState;
  flag: string;
}

export interface ReviewRepoStatus {
  branch: string | null;
  headOid: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: ReviewStatusFile[];
}

export type DiffFileStatus =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "copied"
  | "typeChanged";

export type DiffLineKind = "add" | "del" | "context";

export interface DiffLine {
  kind: DiffLineKind;
  oldLine: number | null;
  newLine: number | null;
  content: string;
  noNewline: boolean;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface DiffFile {
  path: string;
  oldPath: string | null;
  status: DiffFileStatus;
  isBinary: boolean;
  added: number;
  removed: number;
  hunks: DiffHunk[];
}

export interface CommitInfo {
  hash: string;
  shortHash: string;
  authorName: string;
  authorEmail: string;
  date: string;
  subject: string;
  body: string;
}

export interface GraphCommit {
  commit: CommitInfo;
  parents: string[];
  /** Branches and tags on the commit, as `git log --decorate=short` writes them. */
  refs: string;
}

/** `files` have lines only when one file was asked for. */
export interface CommitDiff {
  body: string;
  files: DiffFile[];
}

export interface GhError {
  kind: "missing" | "notAuthenticated" | "commandFailed" | "invalidJson";
  message: string;
}

export interface PrAuthor {
  login: string;
  name: string | null;
  isBot: boolean;
}

export interface CheckRollupItem {
  kind: string | null;
  name: string | null;
  context: string | null;
  status: string | null;
  conclusion: string | null;
  state: string | null;
  description: string | null;
  detailsUrl: string | null;
  targetUrl: string | null;
  workflowName: string | null;
}

export interface PullRequest {
  number: number;
  title: string;
  headRefName: string;
  author: PrAuthor | null;
  isDraft: boolean;
  reviewDecision: string | null;
  statusCheckRollup: CheckRollupItem[];
  url: string;
}

export interface PrCheck {
  name: string;
  state: string;
  bucket: string | null;
  workflow: string | null;
  description: string | null;
  link: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface GhWorkflow {
  id: number;
  name: string;
  path: string;
  state: string;
}

export interface GhWorkflowRun {
  databaseId: number;
  workflowName: string;
  displayTitle: string;
  status: string;
  conclusion: string | null;
  headBranch: string;
  event: string;
  url: string;
  createdAt: string;
}

// ── Desk 2.0: Servers & SSH inventory (apps/desktop/src-tauri/src/servers.rs) ─

export type ServerTag = "prod" | "staging" | "dev";

export type ServiceKind = "web" | "db" | "cache" | "queue" | "other";

export interface ServerService {
  name: string;
  port: number;
  kind: ServiceKind;
  deployPath: string | null;
}

export interface ServerHost {
  alias: string;
  hostName: string | null;
  user: string | null;
  port: number;
  /** Path only; the private key file itself is never read. */
  identityFile: string | null;
  proxyJump: string | null;
  tags: ServerTag[];
  services: ServerService[];
}

export interface ServerChange {
  authorId: string;
  text: string;
  time: string;
}

export interface ServerInventory {
  hosts: ServerHost[];
  knownHostsCount: number;
  changes?: Record<string, ServerChange[]>;
}

export interface MapPrompt {
  prompt: string;
  resultPath: string;
  cwd: string;
}

// ── Desk 2.0: Voice (voice.rs) ──────────────────────────────────────────────

export const VOICE_LEVEL_EVENT = "voice://level";
export const VOICE_PARTIAL_EVENT = "voice://partial";
export const VOICE_FINAL_EVENT = "voice://final";
export const VOICE_STATE_EVENT = "voice://state";
export const VOICE_DOWNLOAD_EVENT = "voice://download";
export const VOICE_SPEAKING_EVENT = "voice://speaking";
export const VOICE_BARGE_IN_EVENT = "voice://barge-in";
export const VOICE_OUTPUT_LEVEL_EVENT = "voice://output-level";
export const VOICE_LIVE_EVENT = "voice://live";
export const CALL_INCOMING_EVENT = "call://incoming";
export const CALL_REMOTE_HANDLED_EVENT = "call://remote-handled";

export type VoiceModelState = "missing" | "downloading" | "ready" | "error";

export interface VoiceModelInfo {
  id: string;
  name: string;
  kind: string;
  sizeBytes: number;
  recommended: boolean;
  state: VoiceModelState;
  /** Download progress 0..100 */
  progress: number;
  error: string | null;
}

export interface VoiceSttStatus {
  configured: "tinyasr";
  language?: "pl" | "en";
  active: string | null;
  helperAvailable: boolean;
  disabled: boolean;
  failures: number;
  reason:
    | "helper_missing"
    | "model_missing"
    | "downloading"
    | "offline"
    | "restarted"
    | "unheard"
    | null;
}

export interface VoiceModelStatus {
  models: VoiceModelInfo[];
  activeSttId: string | null;
  activeTtsId: string | null;
  running: boolean;
  tts?: VoiceEngineStatus;
  stt?: VoiceSttStatus;
  /** Bytes occupied on disk by legacy Whisper/Parakeet model folders (never removed silently). */
  legacyModelsBytes?: number;
}

export interface VoiceEngineStatus {
  engine: "zonos3" | "reverb" | "piper-pl" | "system" | "unavailable";
  reason: "helper_missing" | "weights_missing" | "start_failed" | "unsupported_platform" | null;
  /** This build can run Reverb, whichever engine speaks now. */
  reverb?: boolean;
  /** This build can run ZONOS3-Mini, whichever engine speaks now. */
  zonos3?: boolean;
  /** Selected synthetic Polish ZONOS3-Mini voice ("piotr" | "marek" | "anna" | "kasia"). */
  voice?: "piotr" | "marek" | "anna" | "kasia";
}

export type VoiceEngineChoice = "auto" | "local" | "openai" | "gemini" | "claude";
export type VoiceEngineId = "local" | "openai" | "gemini" | "claude";

/** Cloud/local live voice engine choice (Głos → silnik). Not the TTS engine status. */
export interface CallVoiceStatus {
  choice: "auto" | "codex" | "local";
  consent: "" | "allow" | "deny";
  effective: "codex" | "codex_stt" | "local";
  reason:
    | "codex_active"
    | "codex_stt_fallback"
    | "choice_local"
    | "waiting_consent"
    | "consent_denied"
    | "codex_missing"
    | "custom_endpoint"
    | "not_chatgpt_plan"
    | "rate_limited"
    | "realtime_unsupported"
    | "probe_failed";
  needsConsent: boolean;
  codexReady: boolean;
}

export type CallTimingRoute = "codex" | "codex_stt" | "phone" | "whisper";
export type CallTimingKind = "barge_in";

/** Local-only voice call reply timing or cut-in trace (durations & metadata only, never speech text or audio). */
export interface CallTimingEntry {
  ts: number;
  route: CallTimingRoute;
  agent: string;
  model: string;
  sttMs?: number;
  agentMs?: number;
  ttsMs?: number;
  totalMs: number;
  kind?: CallTimingKind;
}

export interface VoiceLiveEngineStatus {
  choice: VoiceEngineChoice;
  active: VoiceEngineId;
  openaiKey: boolean;
  geminiKey: boolean;
  claudeKey: boolean;
  costUsd: number;
  computerControl: boolean;
}

export interface VoiceLiveEvent {
  /** "blind": the screen was wanted, but the assistant does not see it; `text` says why. The conversation goes on. */
  kind: "start" | "stop" | "reply" | "user" | "fallback" | "blind";
  engine?: VoiceEngineId | string;
  choice?: VoiceEngineChoice | string;
  text?: string;
  done?: boolean;
  dropped?: boolean;
  history?: string[];
  /** With "fallback": Claude Code waits for the person (first start, sign-in), and `text` says what to do. */
  setup?: boolean;
}

export interface VoiceStartOptions {
  language?: string;
  modelId?: string;
  wakeWord?: string;
  owner?: MicOwner;
  /** Native subscription dictation provider (`"claude" | "antigravity" | "codex" | "local"`). */
  provider?: string;
}

/** Which recording to stop. Without both it is whoever listens. */
export interface VoiceStopOptions {
  owner?: MicOwner;
  captureId?: number;
}

export interface VoiceLevelEvent {
  /** Normalized input level 0..1 */
  level: number;
  rms: number;
  muted: boolean;
}

export interface VoicePartialEvent {
  text: string;
  language: string | null;
  captureId?: number;
  owner?: MicOwner | null;
  holdId?: number | null;
}

export interface VoiceFinalEvent {
  text: string;
  language: string | null;
  durationMs: number;
  captureId?: number;
  owner?: MicOwner | null;
  holdId?: number | null;
  /** Nothing more comes of this recording. */
  last?: boolean;
}

export interface VoiceDownloadEvent {
  modelId: string;
  downloadedBytes: number;
  totalBytes: number;
  /** Progress 0..100 */
  percent: number;
  done: boolean;
  error: string | null;
}

export interface VoiceSpeakingEvent {
  state: "start" | "end";
  text: string;
}

export interface VoiceOutputLevelEvent {
  source: "tts" | "live";
  streamId: number;
  /** RMS of played PCM in 0..1. Null means playback has no audio queued. */
  level: number | null;
}

export type CallPhase = "idle" | "ringing" | "active" | "ended" | "declined";

export interface IncomingCallEvent {
  id: string;
  agent: string;
  title: string;
  subtitle?: string | null;
  reason: string;
  /** What the caller says first: who it is, what goes on and why it calls. Without it: the reason. */
  greeting?: string;
  /** A bot calls: the call goes on in its own conversation. */
  botId?: string;
  /** The specific bot run whose report triggered the call. */
  botRunId?: string | null;
  /** Desk core identified the configured bot recipient as OpenAI or unknown. */
  botWordsNeedOpenai?: boolean;
  cwd?: string | null;
  initialPrompt?: string | null;
  workflowId?: string | null;
  /** Live session offered by the opt-in rule engine; never create a new chat for it. */
  sessionSlug?: string;
}

// ── Desk 2.0: Local MCP server "desk" (apps/desktop/src-tauri/src/mcp.rs) ────

export const MCP_APPROVAL_EVENT = "mcp://approval";
export const MCP_ACTION_LOG_EVENT = "mcp://action-log";
export const MCP_NOTIFICATION_EVENT = "mcp://notification";

export type McpActionDecision =
  | "automatic"
  | "approved"
  | "denied"
  | "timeout"
  | "blocked"
  | "limitExceeded";

export interface McpPendingApproval {
  id: string;
  agent: string;
  sessionSlug: string;
  /** The conversation as the phone lists it: a tile, `talk:…`, `bot:…`. */
  conversation: string;
  tool: string;
  title: string;
  summary: string;
  details: string;
  inputTruncated: boolean;
  ts: number;
  expiresAt: number;
}

export interface McpActionLogEntry {
  id: string;
  agent: string;
  session: string;
  tool: string;
  argsSummary: string;
  decision: McpActionDecision;
  decidedBy: string | null;
  tsMs: number;
  ok: boolean;
  result: string;
}

export interface McpStatus {
  enabled: boolean;
  dailyLimit: number;
  running: boolean;
  port: number | null;
  activeSessions: number;
  todayCounts: Record<string, number>;
  /** What Managers did today without a question, by agent, and how much of it a day allows. */
  managerCounts: Record<string, number>;
  managerLimit: number;
  readCounts: Record<string, number>;
  error: string | null;
}

export interface McpPlanItem {
  id: string;
  projectPath: string;
  title: string;
  notes: string;
  status: string;
  createdBy: string;
  createdMs: number;
  doneAtMs?: number;
  shippedVersion?: string;
  shippedCommit?: string;
  doneReason?: string;
}

export interface McpNotificationEvent {
  title: string;
  body: string;
  agent: string;
  session: string;
}

export type LazyMcpServerState = "waiting" | "running" | "eager" | "error";

export interface LazyMcpServerStatus {
  id: string;
  name: string;
  command: string;
  state: LazyMcpServerState;
  eager: boolean;
  builtin: boolean;
  toolsCount: number;
  cacheUpdatedAt: number;
  error: string | null;
  errorDetail: string | null;
}

export interface LazyMcpOverview {
  enabled: boolean;
  servers: LazyMcpServerStatus[];
}

// ── Desk 2.0: Local 24/7 guardian (apps/desktop/src-tauri/src/guardian/) ────

export const GUARDIAN_DOWNLOAD_EVENT = "guardian://download";
export const GUARDIAN_STATUS_EVENT = "guardian://status";
export const GUARDIAN_ALERT_EVENT = "guardian://alert";

export type GuardianModelState = "missing" | "downloading" | "ready" | "error";

export interface GuardianModelInfo {
  id: string;
  name: string;
  license: string;
  sizeBytes: number;
  estimatedRamMb: number;
  recommended: boolean;
  state: GuardianModelState;
  progress: number;
  error: string | null;
}

export interface GuardianStatus {
  enabled: boolean;
  modelId: string;
  state:
    | "disabled"
    | "missingModel"
    | "missingRuntime"
    | "downloading"
    | "ready"
    | "starting"
    | "running"
    | "sleeping"
    | "error";
  runtimePhase: "stopped" | "starting" | "running" | "sleeping";
  runtimeAvailable: boolean;
  runtimeDownloadPinned: boolean;
  lastRssBytes: number | null;
  lastLatencyMs: number | null;
  todayRuleEvents: number;
  todayLlmCalls: number;
  dailyLlmCallsLimit: number;
  error: string | null;
  models: GuardianModelInfo[];
}

export interface GuardianDownloadEvent {
  modelId: string;
  part: "model" | "runtime";
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  done: boolean;
  error: string | null;
}

export interface GuardianEventRecord {
  id: string;
  tsMs: number;
  source: "rule" | "llm" | "mcp";
  kind: string;
  slug: string;
  alert: boolean;
  urgency: string | null;
  summary: string;
  latencyMs: number | null;
}

export interface GuardianAlertEvent {
  slug: string;
  category:
    | "stuck_agent"
    | "waiting_approval"
    | "limit_hit"
    | "test_failing"
    | "idle"
    | "normal_progress";
  urgency: "low" | "medium" | "high";
  reasonPl: string;
  source: string;
  tsMs: number;
}

export interface GuardianSelftestItem {
  id: string;
  ok: boolean;
  latencyMs: number;
  detail: string;
}

export interface GuardianSelftestResult {
  passed: number;
  total: number;
  avgLatencyMs: number;
  lastRssBytes: number | null;
  items: GuardianSelftestItem[];
}

export interface GuardianClassifyResult {
  source: string;
  classification: {
    category: GuardianAlertEvent["category"];
    alert: boolean;
    urgency: GuardianAlertEvent["urgency"];
    reason_pl: string;
  } | null;
  route: {
    tool: string;
    args: Record<string, unknown>;
    needs_clarification: boolean;
  } | null;
  summary: { lines: string[] } | null;
  latencyMs: number | null;
  bridgeNote: string | null;
}

export interface RemotePushSubscription { server: string; topic: string; mode: "ntfy"; }
// ── Desk 2.0: Live transcription (apps/desktop/src-tauri/src/voice/transcription.rs) ─

export const TRANSCRIPTION_UPDATE_EVENT = "transcription://update";

export type TranscriptionAudioSource = "mic" | "micAndSystem";
export type TranscriptionSummaryAgent = "local" | "claude" | "codex" | "antigravity";
export type TranscriptionPhase = "idle" | "recording" | "paused" | "summarizing";
export type TranscriptionTaskStatus =
  | "open"
  | "session"
  | "workflow"
  | "task"
  | "notes"
  | "skipped";

export interface SystemAudioSupport {
  supported: boolean;
  backend: string;
  note: string;
}

export interface TranscriptionSettings {
  privacyAccepted: boolean;
  retentionDays: number | null;
  saveAudio: boolean;
  diarize: boolean;
  defaultSource: TranscriptionAudioSource;
  defaultProjectPath: string | null;
}

export interface TranscriptionSegment {
  id: number;
  startMs: number;
  endMs: number;
  speakerId: string;
  channel: string;
  text: string;
}

export interface TranscriptionTask {
  id: string;
  owner: string;
  title: string;
  due: string;
  status: TranscriptionTaskStatus;
}

export interface TranscriptionSummary {
  overview: string;
  decisions: string[];
  tasks: TranscriptionTask[];
  openQuestions: string[];
  modelUsed: string;
  generatedMs: number;
}

export interface TranscriptionRecord {
  id: string;
  title: string;
  createdMs: number;
  durationMs: number;
  source: TranscriptionAudioSource;
  projectPath: string | null;
  markdownPath: string;
  audioPath: string | null;
  speakers: Record<string, string>;
  segments: TranscriptionSegment[];
  summary: TranscriptionSummary | null;
  saved: boolean;
}

export interface TranscriptionListItem {
  id: string;
  title: string;
  createdMs: number;
  durationMs: number;
  source: TranscriptionAudioSource;
  projectPath: string | null;
  segmentCount: number;
  speakerCount: number;
  hasSummary: boolean;
  taskCount: number;
  snippet: string;
}

export interface TranscriptionLiveStatus {
  phase: TranscriptionPhase;
  sessionId: string | null;
  title: string;
  source: TranscriptionAudioSource;
  diarize: boolean;
  saveAudio: boolean;
  projectPath: string | null;
  startedMs: number;
  elapsedMs: number;
  paused: boolean;
  partialText: string;
  partialChannel: string;
  segments: TranscriptionSegment[];
  speakers: Record<string, string>;
  chunkCount: number;
  droppedChunks: number;
  audioWarning: string | null;
  lastRecordId: string | null;
  systemAudio: SystemAudioSupport;
}

export interface TranscriptionAnswer {
  answer: string;
  modelUsed: string;
  citations: string[];
}

export * from "./avatar";
export * from "./consent";
export * from "./days";
export * from "./evening";
export * from "./front";
export * from "./frontState";
export * from "./chatCards";
export * from "./liveBoard";
export * from "./peer";
export * from "./report";
export * from "./swarm";
export * from "./swarmDemo";
export * from "./swarmPhone";
export * from "./swarmWords";
export interface AutomationChannels {
  smtp: { host: string; port: number; username: string; from: string; tls: "implicit" | "startTls" } | null;
  grokModel: string;
}
export interface AutomationChannelsStatus {
  settings: AutomationChannels;
  smtpReady: boolean;
  grokReady: boolean;
  hosts: string[];
}
export interface AutomationChannelsInput {
  settings: AutomationChannels;
  smtpPassword?: string;
  grokKey?: string;
}

export * from "./chatSecrets";

export type ConflictMode = "before_edit" | "detected";

export interface ConflictNotice {
  sessionId: string;
  turnId: string;
  mode: ConflictMode;
  otherSessionId: string;
  otherSessionName: string;
  otherAgent: string;
  filePath: string;
  linesLabel: string;
  /** Sanitized plain-text diff lines (never HTML/Markdown). */
  diffLines: string[];
  diffOmittedReason?: string | null;
}
