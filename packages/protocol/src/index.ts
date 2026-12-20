// Shared protocol types for Desk 2.0 (Desktop, Mobile iOS/Android, Relay).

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
}

export interface Layout {
  /** Account choices are metadata only; credentials remain in the CLI directories. */
  tileAccounts?: Record<string, string>;
  projectAccounts?: Record<string, string>;

  version: number;
  lanes: string[][];
  hiddenSessionSlugs?: string[];
  autostart: string[];
  extraFolders: string[];
  notifications: boolean;
  colors: Record<string, number>;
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

export interface PreviewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RunTarget {
  source: string;
  command: string;
}

export interface AgentInfo {
  id: string;
  command: string;
  installed: boolean;
  installable: boolean;
  builtin: boolean;
}

export interface GithubRepo {
  fullName: string;
  description: string | null;
  private: boolean;
}

export interface SessionInfo {
  slug: string;
  path: string;
  agent: string;
  instance: number;
  account?: string;
}

export type HookState = "working" | "waiting" | "idle" | "exited";

export interface SessionState {
  slug: string;
  state: HookState;
  event: string;
  ts: number;
  message: string | null;
  sessionId: string | null;
}

export interface Conversation {
  id: string;
  title: string | null;
  prompt: string;
  branch: string | null;
  modifiedMs: number;
}

export interface Bootstrap {
  layout: Layout;
  sessions: SessionInfo[];
  states: SessionState[];
  home: string;
  projectsDir: string;
  tmuxMissing: boolean;
  version?: string;
  isDev?: boolean;
  supportDir?: string;
  tmuxSocket?: string;
}

export interface TileInfo {
  path: string;
  branch: string | null;
}

export type CoffeeLevel = "off" | "awake" | "lid";

export interface CoffeeStatus {
  level: CoffeeLevel;
  helperInstalled: boolean;
  sleepDisabled: boolean;
  stoppedBecause: string | null;
}

export interface UsageWindow {
  label: string;
  usedPercent: number;
  resetsAt: number;
}

export interface Usage {
  agent: string;
  windows: UsageWindow[];
}

export interface PtyExit {
  id: number;
  slug: string;
}

export type ChatAgent = "claude" | "codex";
export type ChatPermission = "yolo" | "ask" | "read";

/** Payload of chat://event. Text and thinking are incremental, usage is a snapshot. */
export type ChatEvent = { chatId: string } & (
  | { type: "turn_start" }
  /** Tile chat (mirror): a message the owner wrote in the terminal. */
  | { type: "user_message"; text: string }
  /** Tile chat (mirror): the terminal moved to another conversation; start over. */
  | { type: "reset" }
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; text: string }
  | { type: "tool_call"; id: string; name: string; input: string }
  | { type: "tool_result"; id: string; ok: boolean; output: string }
  | { type: "subagent_start"; parentToolId: string; agent: string }
  | { type: "subagent_end"; parentToolId: string; agent: string }
  /** `alwaysRule`: scope (`Tool(scope)`) of the rule "always" adds; absent = "always" is not offered. */
  | { type: "permission_request"; id: string; tool: string; summary: string; cwd?: string; alwaysRule?: string }
  | { type: "permission_cancelled"; id: string }
  | {
      type: "usage";
      inputTokens: number;
      outputTokens: number;
      contextUsed: number | null;
      contextLimit: number | null;
    }
  | { type: "turn_end"; sessionId: string | null; interrupted: boolean }
  | { type: "error"; message: string }
);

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
  source: "claude-global" | "claude-project" | "claude-plugin" | "agents-global" | "custom";
  projectPath: string | null;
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

export type AccountAgent = "claude" | "codex" | "gemini";

export interface Account {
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
}

export interface AccountUsage {
  accountId: string;
  agent: AccountAgent;
  windows: AccountUsageWindow[];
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

export type WorkflowRunState = "idle" | "running" | "paused" | "done" | "failed" | "stopped";

/** A saved workflow (orchestrator.rs `workflow_list` adds `runState`). */
export interface Workflow {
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

// ── Desk 2.0: Bots & Automations (apps/desktop/src-tauri/src/automations.rs) ─

export type BotPermissionMode = "read" | "ask" | "yolo";

export type BotTrigger =
  | { kind: "schedule"; cron: string }
  | { kind: "gitPush"; branch: string | null }
  | { kind: "gitPr" }
  | { kind: "webhook"; path: string }
  | { kind: "fileChange"; glob: string }
  | { kind: "manual" };

export type BotReply = "inApp" | "notification" | "phonePush";

export interface BotSpec {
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
  /** Runs per local day; null is unlimited */
  dailyLimit: number | null;
  paused: boolean;
}

export interface Bot extends BotSpec {
  id: string;
  createdMs: number;
  /** Current live loopback webhook URL (no secret), when listening. */
  webhookUrl?: string | null;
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
  /** Saved setting. Accepts "auto", "off", "Fn" on macOS, or an accelerator. */
  shortcut: string;
  /** Effective binding after fallback, null when disabled or unavailable. */
  active: string | null;
}

/** Payload of voice://agent. */
export interface VoiceAgentEvent {
  text: string;
}

/** Owner of the active microphone capture for transcript routing. */
export type MicOwner = "call" | "live" | "hold";

/** Listen on the main webview. Only voice://agent requests agent action. */
export interface VoiceEvents {
  "voice://download": VoiceDownloadEvent;
  "voice://level": VoiceLevelEvent;
  "voice://partial": VoicePartialEvent;
  "voice://final": VoiceFinalEvent;
  /** Final utterance with its leading "Desk," or "Desk " removed. */
  "voice://agent": VoiceAgentEvent;
  "voice://speaking": VoiceSpeakingEvent;
  /** `held`: a hold-to-talk session (Fn or the shortcut kept down). */
  "voice://state": {
    listening: boolean;
    held: boolean;
    captureId?: number;
    owner?: MicOwner | null;
    holdId?: number | null;
  };
  "voice://error": { message: string };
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

/** A screenshot of the primary display, kept in the support dir (newest few only). */
export interface ScreenCapture {
  path: string;
  /** Size of the PNG in pixels (what the model sees). */
  width: number;
  height: number;
  /** Size of the primary display in Quartz points (what clicks use). */
  screenWidth: number;
  screenHeight: number;
  /** The same PNG, for the preview (the webview cannot read local files). */
  pngBase64: string;
  /** Frontmost application and focused window title when the frame was captured. */
  targetApp?: string;
  targetWindow?: string;
}

/** Pointer position and seconds since the last key press: to notice a person taking over. */
export interface ScreenActivity {
  x: number;
  y: number;
  keyIdleSecs: number;
}

export type ScreenClick = (ScreenPoint | { x?: never; y?: never }) & {
  button?: "left" | "right";
  double?: boolean;
};

/** Argument objects and resolved Tauri command results. */
export interface VoiceScreenCommands {
  voice_model_status(): VoiceModelStatus;
  /** Returns at once; progress and the outcome arrive on voice://download. */
  voice_model_download(args: { modelId: string }): void;
  voice_model_cancel(): void;
  voice_start(args?: { language?: string | null; modelId?: string | null; wakeWord?: string | null }): void;
  voice_stop(): void;
  voice_speak(args: { text: string }): void;
  voice_speak_stop(): void;
  voice_call_start(args: { call: IncomingCallEvent }): void;
  voice_shortcut(): VoiceShortcut;
  voice_set_shortcut(args: { shortcut: string }): VoiceShortcut;
  screen_ax(): ScreenSnapshot;
  /** Omit the PNG to read the main display. */
  screen_ocr(args?: { pngBase64?: string }): ScreenOcr;
  screen_move(args: ScreenPoint): void;
  /** Omit the coordinates to click at the current pointer. */
  screen_click(args?: ScreenClick): void;
  screen_capture(): ScreenCapture;
  /** Types text as Unicode key events (max 2000 characters). */
  screen_type(args: { text: string }): void;
  /** One key or combination such as "return" or "cmd+t". */
  screen_key(args: { combo: string }): void;
  screen_activity(): ScreenActivity;
  /** On: two Escape presses within 600 ms emit live://stop. */
  live_guard(args: { active: boolean }): void;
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
}

export interface RemoteBotReply {
  id: string;
  name: string;
  failed: boolean;
  summary: string;
  /** Desktop time in seconds. */
  ts: number;
}

/** Wire format of ALPN `desk/1`: u32 big-endian length + JSON, one request per stream. */
export type RemoteRequest =
  | { type: "pair"; token: string; name: string }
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
  /** Hangs up; for a still-ringing call id, declines it. */
  | { type: "callEnd"; callId: string }
  | { type: "pendingCalls" };

export type RemoteResponse =
  | { type: "paired" }
  | { type: "sessions"; sessions: RemoteSession[] }
  | { type: "deskInfo"; info: RemoteDeskInfo }
  | { type: "lines"; slug: string; text: string }
  | { type: "sent" }
  | { type: "permissions"; requests: RemotePermissionRequest[] }
  | { type: "botReplies"; replies: RemoteBotReply[] }
  | { type: "answered" }
  | { type: "callStarted"; callId: string; project: string | null; greeting: string | null }
  | { type: "callReply"; callId: string; text: string }
  | { type: "callEnded" }
  | { type: "pendingCalls"; calls: RemotePendingCall[] }
  | { type: "error"; code: string; message: string };

// ── Desk 2.0: Docker (apps/desktop/src-tauri/src/docker.rs) ─────────────────

export type DockerError =
  | { kind: "notInstalled" }
  | { kind: "daemonDown" }
  | { kind: "other"; message: string };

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

export interface ServerInventory {
  hosts: ServerHost[];
  knownHostsCount: number;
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

export interface VoiceModelStatus {
  models: VoiceModelInfo[];
  activeSttId: string | null;
  activeTtsId: string | null;
  running: boolean;
}

export interface VoiceStartOptions {
  language?: string;
  modelId?: string;
  wakeWord?: string;
  owner?: MicOwner;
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

export type CallPhase = "idle" | "ringing" | "active" | "ended" | "declined";

export interface IncomingCallEvent {
  id: string;
  agent: string;
  title: string;
  subtitle?: string | null;
  reason: string;
  cwd?: string | null;
  initialPrompt?: string | null;
  workflowId?: string | null;
}

// ── Desk 2.0: Local MCP server "desk" (apps/desktop/src-tauri/src/mcp.rs) ────

export const MCP_APPROVAL_EVENT = "mcp://approval";
export const MCP_ACTION_LOG_EVENT = "mcp://action-log";
export const MCP_NOTIFICATION_EVENT = "mcp://notification";

export type McpActionDecision =
  | "approved"
  | "denied"
  | "timeout"
  | "blocked"
  | "limitExceeded";

export interface McpPendingApproval {
  id: string;
  agent: string;
  sessionSlug: string;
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
}

export interface McpNotificationEvent {
  title: string;
  body: string;
  agent: string;
  session: string;
}
