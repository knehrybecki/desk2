import { skillsShareApi } from "./skillsShareApi";
import { replayApi, type PlayStatus, type RecordDraft, type RecordState, type Replay, type ReplayList } from "./replay";
import { mirrorReady, mirrorStep } from "./mirrorOrder";
import type { McpOperation, McpServer } from "./chatMcp";
import { isTauriRuntime } from "./runtime";
import type { BarMarks } from "./bar";
import type { LiveAssessment } from "./liveSession";
import type { QuickNumbers, QuickPlan, QuickReport } from "./quickBar";
import type { QuickIntent } from "./quickCommands";
import type { ScreenLook } from "./screenLive";
import type { UpdateProgress } from "./updateProgress";
import type { ChatAttachment } from "./chatStore";
import { launchView, setAcpAgents, setFreeAgents, type TileView } from "./tileChat";
import type { ResumeItem, ResumePlan } from "./updateResume";
import type { Remark, TakenRemark } from "./remarks";
import { getLiveModel, getLiveScreen } from "./voiceDefaults";
import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";

let liveChat: string | null = null;

function listenLocal<T>(event: string, cb: (payload: T) => void): Promise<() => void> {
  let target: string | undefined;
  try {
    target = getCurrentWebview().label;
  } catch {
    target = undefined;
  }
  return listen<T>(event, (ev) => cb(ev.payload), target ? { target } : undefined);
}
import {
  workflowFixtureApprove, workflowFixtureBus, workflowFixtureDelete, workflowFixtureList, workflowFixtureOnBus, workflowFixtureOnStatus,
  workflowFixturePause, workflowFixtureReassign, workflowFixtureRun, workflowFixtureSave, workflowFixtureSend, workflowFixtureStop,
} from "./workflowFixture";
import { fixtureAnswer, fixtureCommands, fixtureContext, fixtureInterrupt, fixtureListen, fixtureSend, fixtureStop } from "./chatFixture";
import {
  voiceFixtureListenDownload,
  voiceFixtureListenFinal,
  voiceFixtureListenLevel,
  voiceFixtureListenPartial,
  voiceFixtureModelCancel,
  voiceFixtureModelDownload,
  voiceFixtureSetShortcut,
  voiceFixtureShortcut,
  voiceFixtureModelStatus,
  voiceFixtureEngineStatus,
  voiceFixtureEngineSet,
  voiceFixtureEngineSetKey,
  voiceFixtureEngineClearKey,
  voiceFixtureLiveStart,
  voiceFixtureLiveStop,
  voiceFixtureLiveText,
  voiceFixtureListenLive,
  voiceFixtureStart,
  voiceFixtureStop,
  voiceFixtureHold,
  voiceFixtureListenState,
} from "./voiceFixture";
import type { Dictated } from "./dictation";
import { liveFixtureActivity, liveFixtureCapture, liveFixtureDo } from "./liveFixture";
import {
  AUTOMATIONS_RUN_EVENT,
  VOICE_DOWNLOAD_EVENT,
  VOICE_FINAL_EVENT,
  VOICE_LEVEL_EVENT,
  VOICE_PARTIAL_EVENT,
  VOICE_STATE_EVENT,
  LIVE_STOP_EVENT,
  VOICE_SPEAKING_EVENT,
  VOICE_BARGE_IN_EVENT,
  VOICE_LIVE_EVENT,
  VOICE_OUTPUT_LEVEL_EVENT,
  CALL_INCOMING_EVENT,
  CALL_REMOTE_HANDLED_EVENT,
  MCP_APPROVAL_EVENT,
  MCP_ACTION_LOG_EVENT,
  MCP_NOTIFICATION_EVENT,
  GUARDIAN_DOWNLOAD_EVENT,
  GUARDIAN_STATUS_EVENT,
  GUARDIAN_ALERT_EVENT,
  TRANSCRIPTION_UPDATE_EVENT,
} from "@desk2/protocol";
import {
  callFixtureListenIncoming,
  callFixtureStart,
  voiceFixtureListenSpeaking,
  voiceFixtureSpeak,
  voiceFixtureSpeakStop,
} from "./callFixture";
import { FLOW_DRAFT_EVENT, FLOW_PLAN_EVENT, FLOW_RUN_EVENT, WORKFLOW_BUS_EVENT, WORKFLOW_STATUS_EVENT, type FlowApproval, type FlowDraftEvent, type FlowRun, type FlowStartOptions, type FlowView } from "@desk2/protocol";
import { flowFixture } from "./flowFixture";
import { eveningFixture, usageFixture } from "./eveningFixture";
import {
  ARTIFACT_EVENT,
  REJECTED_CHANGED_EVENT,
  type Artifact,
  type ArtifactEvent,
  type ArtifactVerdict,
  type FrontEvent,
  type FrontKind,
  type FrontProject,
  type FrontRun,
  type FrontSnapshot,
  type FrontText,
  PROJECT_MEMORY_EVENT,
  type MemoryCheck,
  type MemoryDraft,
  type Passes,
  type ProjectMemory,
  type RejectedIdea,
  type RejectedSource,
} from "@desk2/protocol";

export const FRONT_EVENT = "front://event";

export type FrontSandboxKind = "macosSandboxExec" | "linuxBwrap" | "unsupported";

export interface FrontSandboxInfo {
  kind: FrontSandboxKind;
  detail: string;
  warning?: FrontText;
}

export interface FrontConsentChange {
  files: string[];
  diff: string;
  previousStart: string;
  currentStart: string;
}

export interface FrontAutoFixRecord {
  problemId: string;
  title: FrontText;
  kind: FrontKind;
}

export interface FrontAutoFixSummary {
  sessionId: string;
  rounds: number;
  fixed: FrontAutoFixRecord[];
  remaining: number;
  atMs: number;
}

export interface FrontMeta {
  waitingReason?: FrontText;
  diskWarning?: FrontText;
  sandbox: FrontSandboxInfo;
  consentChanged?: FrontConsentChange;
  autoFix: boolean;
  lastAutoFix?: FrontAutoFixSummary;
  unansweredRequests: number;
  hasMockConfig: boolean;
  preexistingOpenProblems: number;
}

export interface FrontStateEnvelope {
  epoch?: string;
  seq: number;
  snapshot: FrontSnapshot;
  meta: FrontMeta;
}

export interface FrontEventBatch {
  epoch?: string;
  root: string;
  dir: string;
  seq: number;
  events: FrontEvent[];
  meta?: FrontMeta;
}

export interface FrontFixResult {
  sessionId: string;
  openedNew: boolean;
  problemIds: string[];
}
import { artifactFixture } from "./artifactFixture";
import type {
  ScreenActivity,
  ScreenBox,
  ScreenDrawn,
  ScreenHalt,
  ScreenMet,
  ScreenFront,
  ScreenCapture,
  ScreenPermissions,
  ScreenSnapshot,
  AgentBusMessage,
  GateReport,
  Workflow,
  WorkflowBusEvent,
  WorkflowStatusEvent,
  WorkflowListItem,
  Account,
  AccountAgent,
  AccountUsage,
  AddedAccount,
  AgentInfo,
  Bot,
  BotRun,
  BotSpec,
  BotTemplate,
  AutomationChannelsInput,
  AutomationChannelsStatus,
  ChatAgent,
  ChatEvent,
  PersistentStatus,
  ChatPermission,
  CloudflaredStatus,
  CommitInfo,
  CommitDiff,
  GraphCommit,
  DiffFile,
  DiffHunk,
  DockerAgentAccess,
  DockerError,
  DockerHost,
  DockerHostCheck,
  DockerSnapshot,
  MapPrompt,
  PrCheck,
  GhWorkflow,
  GhWorkflowRun,
  PullRequest,
  RemoteInfo,
  RemotePairing,
  RemoteSettings,
  RemoteDevice,
  ReviewRepoStatus,
  ServerInventory,
  ServerService,
  SkillsMcpSyncReport,
  Bootstrap,
  ClaudeImportSummary,
  CoffeeLevel,
  CoffeeStatus,
  EveningMove,
  EveningStartOptions,
  EveningView,
  ContextReport,
  Conversation,
  GithubRepo,
  HistorySession,
  Layout,
  PastEvent,
  Project,
  RunTarget,
  SessionInfo,
  SessionState,
  SlashCommand,
  TileInfo,
  UpdateCheckResult,
  Usage,
  VoiceDownloadEvent,
  VoiceEvents,
  VoiceFinalEvent,
  VoiceLevelEvent,
  VoiceOutputLevelEvent,
  VoiceModelStatus,
  CallTimingEntry,
  CallVoiceStatus,
  VoiceLiveEngineStatus,
  VoiceLiveEvent,
  VoicePartialEvent,
  VoiceShortcut,
  VoiceSpeakingEvent,
  VoiceBargeInEvent,
  VoiceStartOptions,
  VoiceStopOptions,
  IncomingCallEvent,
  McpActionLogEntry,
  McpNotificationEvent,
  McpPendingApproval,
  RestoredSession,
  McpPlanItem,
  McpStatus,
  LazyMcpOverview,
  LazyMcpServerStatus,
  GuardianAlertEvent,
  GuardianClassifyResult,
  GuardianDownloadEvent,
  GuardianEventRecord,
  GuardianSelftestResult,
  GuardianSettings,
  GuardianStatus,
  TranscriptionAnswer,
  TranscriptionAudioSource,
  TranscriptionListItem,
  TranscriptionLiveStatus,
  TranscriptionRecord,
  TranscriptionSettings,
  TranscriptionSummaryAgent,
  TranscriptionTaskStatus,
} from "@desk2/protocol";
import {
  trFixtureAcceptPrivacy,
  trFixtureAppendNote,
  trFixtureCreatePlanTask,
  trFixtureDelete,
  trFixtureGet,
  trFixtureList,
  trFixtureListen,
  trFixturePause,
  trFixtureRenameSpeaker,
  trFixtureResume,
  trFixtureSaveToProject,
  trFixtureSetSettings,
  trFixtureSetTaskStatus,
  trFixtureSettings,
  trFixtureStart,
  trFixtureStatus,
  trFixtureStop,
  trFixtureSummarize,
  trFixtureAsk,
  trFixtureUpdateTitle,
} from "./transcriptionFixture";

function fixtureConversations(): Conversation[] {
  const t = new Date();
  t.setHours(21, 42, 0, 0);
  const at = (min: number) => t.getTime() - min * 60_000;
  return [
    { id: "crm-427", title: "Kolejka webhooków", prompt: "Webhooki czasem zapisują to samo zamówienie dwa razy.", branch: "fix/webhook-retry", modifiedMs: at(0) },
    { id: "crm-419", title: "Filtry zamówień", prompt: "Jak zapamiętać ostatnie filtry?", branch: "feat/order-filter", modifiedMs: at(86) },
    { id: "conv-403", title: "Zaokrąglanie kwot", prompt: "Sprawdź, skąd bierze się grosz różnicy.", branch: "fix/invoice-rounding", modifiedMs: at(274) },
    { id: "crm-401", title: "Powiadomienia push", prompt: "Kiedy wysyłamy powiadomienia?", branch: "feat/notifications", modifiedMs: at(437) },
    { id: "conv-392", title: "Import kontrahentów", prompt: "Jak wznowić przerwany import?", branch: "chore/import", modifiedMs: at(1700) },
  ];
}

const chatFixturePerm = new Map<string, ChatPermission>();

export { isTauriRuntime } from "./runtime";

/** A build-relevant file a manager branch changed, with its diff (shown before the final gate). */
export interface GateChangedFile { branch: string; path: string; diff: string }

export type AgentBrowserAction = "enable" | "disable" | "install" | "signIn" | "share";
export type AgentBrowserPlatform = "macos" | "windows" | "linux";
export interface DiscoveredBrowserProfile {
  sourceId: string;
  browser: string;
  browserName: string;
  folder: string;
  name: string;
  email: string | null;
  avatar: string | null;
  extensionCount: number;
  browserInstalled: boolean;
  locked: boolean;
  alreadyImported: boolean;
  accessBlocked?: boolean;
}
export interface DeskBrowserProfile {
  id: string;
  name: string;
  browser: string;
  browserName: string;
  folder: string;
  email: string | null;
  avatar: string | null;
  extensionCount: number;
  lastRefreshMs: number;
  isDefault: boolean;
  active: boolean;
  available: boolean;
  unavailableReason: string | null;
  cookiesOnly: boolean;
}
export interface AgentBrowserStatus {
  browser: string | null;
  browserUse: boolean;
  agents: Record<"claude" | "codex" | "gemini", boolean>;
  npxAvailable: boolean;
  profile: "empty" | "signingIn" | "incomplete" | "pending" | "shared";
  cookiesReady: boolean;
  platform: AgentBrowserPlatform;
  defaultProfile: string | null;
  profiles: DeskBrowserProfile[];
  sourceProfiles: DiscoveredBrowserProfile[];
  issue: string | null;
  preview?: boolean;
}
export interface AgentBrowserOutcome {
  status: AgentBrowserStatus;
  changed: boolean;
  message: string | null;
}

export interface EmbedSessionSummary {
  id: string | null;
  name: string;
  kind: "main" | "profile" | "bot" | string;
  browserName: string | null;
  running: boolean;
  port: number;
  tabCount: number;
}

export interface EmbedBrowserState {
  running: boolean;
  port: number;
  browserName: string | null;
  profileName: string;
  windowMode: "embedded" | "window";
  mcpReady: boolean;
  issue: string | null;
  activeProfileId?: string | null;
  sessions?: EmbedSessionSummary[];
}

export interface EmbedTab {
  id: string;
  title: string;
  url: string;
  faviconUrl: string | null;
}

export interface EmbedFrame {
  dataUrl: string;
  width: number;
  height: number;
  title: string | null;
  url: string | null;
}

export interface LocalGrounderStatus {
  runtime: "desk" | "ollama" | "lmstudio" | null;
  available: boolean;
  activeModel: string | null;
  installedModels: string[];
  recommendedModel: string;
  recommendedSize: string;
  pulling: boolean;
  pullPercent: number;
  pullStatus: string | null;
  error: string | null;
}

export interface GroundedPoint {
  x: number;
  y: number;
  model: string;
  ms: number;
}

export type EmbedInputEvent =
  | { kind: "click"; x: number; y: number; button?: "left" | "right" | "middle"; clickCount?: number }
  | { kind: "wheel"; x: number; y: number; deltaX: number; deltaY: number }
  | { kind: "text"; text: string }
  | { kind: "key"; key: string; code?: string; keyCode?: number; modifiers?: number };

// The web preview has no local CLI configs or browser process.
const browserFixtureSources: DiscoveredBrowserProfile[] = [
  {
    sourceId: "browseros:demo:Default",
    browser: "browseros",
    browserName: "BrowserOS",
    folder: "Default",
    name: "Praca",
    email: "adam@example.com",
    avatar: null,
    extensionCount: 4,
    browserInstalled: true,
    locked: false,
    alreadyImported: false,
  },
  {
    sourceId: "chrome:demo:Default",
    browser: "chrome",
    browserName: "Chrome",
    folder: "Default",
    name: "Osobisty",
    email: null,
    avatar: null,
    extensionCount: 7,
    browserInstalled: true,
    locked: true,
    alreadyImported: false,
  },
  {
    sourceId: "brave:demo:Profile 1",
    browser: "brave",
    browserName: "Brave",
    folder: "Profile 1",
    name: "Konto testowe",
    email: "qa@example.com",
    avatar: null,
    extensionCount: 2,
    browserInstalled: false,
    locked: false,
    alreadyImported: false,
  },
];

let browserFixture: AgentBrowserStatus = {
  browser: "Brave",
  browserUse: false,
  agents: { claude: false, codex: false, gemini: false },
  npxAvailable: true,
  profile: "empty",
  cookiesReady: false,
  platform: "macos",
  defaultProfile: null,
  profiles: [],
  sourceProfiles: browserFixtureSources.map((s) => ({ ...s })),
  issue: null,
  preview: true,
};

function syncFixtureStatus(): AgentBrowserStatus {
  const profiles = browserFixture.profiles.map((p) => ({
    ...p,
    isDefault: browserFixture.defaultProfile === p.id,
    active: browserFixture.browserUse && browserFixture.defaultProfile === p.id,
  }));
  const cookiesReady = browserFixture.profile === "shared" || profiles.some((p) => p.available);
  const sourceProfiles = browserFixture.sourceProfiles.map((s) => ({
    ...s,
    alreadyImported: profiles.some((p) => p.browser === s.browser && p.folder === s.folder),
  }));
  browserFixture = { ...browserFixture, profiles, cookiesReady, sourceProfiles };
  return browserFixture;
}

const FALLBACK_LAYOUT: Layout = {
  version: 2,
  lanes: [],
  autostart: [],
  extraFolders: [],
  notifications: true,
  colors: {},
  agents: [],
  projectsDir: "/Users/adam/Documents/projects",
  runs: {},
  cards: {},
  autoLayout: true,
  widths: [],
  heights: {},
  sizes: {},
  modes: {},
  tabs: {},
  theme: "desk",
  browser: "auto",
  fontSize: 13,
  minimized: [],
  titles: {},
  saved: { "/Users/adam/Documents/projects/acme-crm": { "conv-403": "Faktury · różnice VAT", "conv-392": "Import kontrahentów" } },
  dropdown: false,
  dropdownHeight: 65,
  dropdownAutohide: true,
  dropdownHotkey: "Super+Backquote",
  dropdownAnimation: 140,
  keys: {},
  tmuxMenu: false,
  winPlace: true,
  dropPath: true,
  language: "pl",
  promptAi: { enabled: false, url: "", model: "" },
  mcpEnabled: true,
  mcpDailyLimit: 50,
  lenses: true,
  lensesOff: [],
  chatUi: true,
  launchModes: { claude: "chat" },
  chatMatchTerminal: false,
  chatCards: true,
  pictures: true,
  picturesPerChat: 5,
  chatContrast: 100,
  columns: 3,
  permDefault: "ask",
  computerUse: false,
  computerAsk: true,
  computerPause: true,
  leaderAgent: "claude",
  nestLimit: 4,
  delegatedEffort: "low",
  autoCloseWorkers: false,
  managerYolo: true,
  freeAgents: [],
  coordApprove: false,
  lastSeenVersion: "2.0.12",
  guardian: {
    enabled: false,
    modelId: "qwen3.5-0.8b-q4_k_m",
    idleUnloadSecs: 180,
    stuckAfterSecs: 300,
    dailyLlmCallsLimit: 200,
    autoRouteVoice: false,
    allowProposeWrites: false,
    limitAlertPercent: 90,
  },
};

const FALLBACK_IMPORT: ClaudeImportSummary = {
  claudeConfigFound: true,
  scannedAtMs: Date.now(),
  mcpServers: [
    {
      id: "company-crm::global",
      name: "company-crm (acme-crm)",
      transport: "http",
      command: null,
      args: [],
      url: "https://crm.internal/mcp",
      envKeys: ["CRM_API_TOKEN"],
      source: "~/.claude.json",
      scope: "global",
      projectPath: null,
      enabled: true,
      syncedAgents: ["claude", "codex", "grok", "gemini"],
      approvalPolicy: "ask",
      useWireGuard: true,
    },
    {
      id: "allegro-mcp::global",
      name: "allegro-mcp",
      transport: "stdio",
      command: "node",
      args: ["dist/index.js"],
      url: null,
      envKeys: ["ALLEGRO_CLIENT_ID"],
      source: "~/.claude.json",
      scope: "global",
      projectPath: null,
      enabled: true,
      syncedAgents: ["claude", "codex", "grok"],
      approvalPolicy: "ask",
      useWireGuard: false,
    },
  ],
  skills: [
    {
      id: "claude-global::crm-db-rules",
      name: "crm-db-rules",
      description: "Reguły bazy danych i migracji Acme CRM",
      path: "~/.claude/skills/crm-db-rules/SKILL.md",
      source: "claude-global",
      projectPath: null,
      hasScripts: true,
      syncedAgents: ["claude", "codex", "grok", "gemini"],
      injectMode: "auto-inject",
    },
    {
      id: "claude-global::shadcn-tanstack-ui",
      name: "shadcn-tanstack-ui",
      description: "Standardy komponentów shadcn/ui + TanStack Router/Query/Table",
      path: "~/.claude/skills/shadcn-tanstack-ui/SKILL.md",
      source: "claude-global",
      projectPath: null,
      hasScripts: false,
      syncedAgents: ["claude", "codex", "gemini"],
      injectMode: "auto-inject",
    },
    {
      id: "desk-builtin::desk-mockups",
      name: "desk-mockups",
      description: "Use before you draw a mockup of a screen, design a new one or redesign an existing one.",
      path: "~/Library/Application Support/desk/builtin-skills/desk-mockups/SKILL.md",
      source: "desk-builtin",
      projectPath: null,
      hasScripts: false,
      content: "# Mockups of screens\n\n1. The project comes first.\n2. Open the references that fit.\n3. Check the mockup against the rules.\n4. Show it and wait.",
      syncedAgents: ["claude", "codex", "gemini", "agy", "opencode", "mistral-vibe"],
      injectMode: "auto-inject",
    },
  ],
};


const FALLBACK_ACCOUNTS: Account[] = [
  { id: "claude-default", agent: "claude", name: "Claude", dir: "~/.claude", builtin: true, isDefault: true },
  { id: "claude-2", agent: "claude", name: "Claude #2", dir: "~/Library/Application Support/desk/accounts/claude-2", builtin: false, isDefault: false },
  { id: "codex-default", agent: "codex", name: "Codex", dir: "~/.codex", builtin: true, isDefault: true },
  { id: "gemini-default", agent: "gemini", name: "Gemini", dir: "~/.gemini", builtin: true, isDefault: true },
  { id: "agy-default", agent: "agy" as Account["agent"], name: "Antigravity (agy)", dir: "~/.antigravity", builtin: true, isDefault: true },
];

const fixtureBot = (id: string, name: string, project: string, agent: string, trigger: Bot["triggers"][number], over: Partial<Bot> = {}): Bot => ({
  id, createdMs: 0, name, avatar: "#34d399", prompt: "Zbierz commity, nowe PR i wyniki testów.", host: "local", agent,
  projectPath: `/Users/adam/Documents/projects/${project}`, triggers: [trigger],
  permissions: { mode: "ask", allowedTools: [] }, replies: ["inApp"], dailyLimit: null, paused: false, ...over,
});

const FALLBACK_BOTS: Bot[] = [
  fixtureBot("job-1", "Poranne podsumowanie", "acme-crm", "claude", { kind: "schedule", cron: "30 8 * * *" }),
  fixtureBot("job-2", "Synchronizacja MCP Acme CRM", "acme-crm", "claude", { kind: "schedule", cron: "0 14 * * *" }),
  fixtureBot("job-3", "Cotygodniowe podbicie zależności", "shop-frontend", "codex", { kind: "schedule", cron: "0 7 * * 1" }),
  fixtureBot("job-4", "Zamiatanie niestabilnych testów", "desk_2.0", "codex", { kind: "schedule", cron: "0 9 * * 1-5" }, { paused: true }),
  fixtureBot("bot-1", "Majster", "shop-frontend", "claude", { kind: "gitPush", branch: null }, { avatar: "bot-fix", prompt: "Naprawiam zgłoszenia z kanału #dev i Linear." }),
  fixtureBot("bot-2", "Bot przeglądu PR", "acme-crm", "codex", { kind: "gitPr" }, { avatar: "bot-pr", permissions: { mode: "read", allowedTools: [] }, prompt: "Czytam diff i wyniki testów." }),
];

const FALLBACK_RUNS: BotRun[] = [
  { id: "r1", botId: "job-1", trigger: "schedule", startedMs: Date.now() - 3_600_000, endedMs: Date.now() - 3_564_000, status: "ok", summary: "Podsumowano 3 repo i 2 otwarte PR" },
  { id: "r2", botId: "bot-1", trigger: "git-push", startedMs: Date.now() - 7_200_000, endedMs: Date.now() - 7_150_000, status: "ok", summary: "Otworzył PR #218" },
  { id: "r3", botId: "bot-2", trigger: "git-pr", startedMs: Date.now() - 9_000_000, endedMs: Date.now() - 8_980_000, status: "ok", summary: "Zapisał 2 uwagi do obsługi sesji" },
];

const FALLBACK_DEVICES: RemoteDevice[] = [
  { name: "iPhone 17 Pro", nodeId: "7f3a1c21e0", pairedAt: 0, lastSeen: 0, route: { kind: "lan", latencyMs: 4 } },
  { name: "Pixel 10", nodeId: "b92d4417aa", pairedAt: 0, lastSeen: 0, route: { kind: "relay", latencyMs: 31 } },
  { name: "iPad", nodeId: "05c8e61b3f", pairedAt: 0, lastSeen: Math.floor(Date.now() / 1000) - 2 * 86400, route: null },
];

const FIX_ROOT = "/Users/adam/Documents/projects";
const FALLBACK_SESSIONS: SessionInfo[] = [
  { slug: "acme-crm-claude-1", path: `${FIX_ROOT}/acme-crm`, agent: "claude", instance: 1 },
  { slug: "acme-crm-wt-codex-1", path: `${FIX_ROOT}/acme-crm-wt-tests`, agent: "codex", instance: 1 },
  { slug: "shop-frontend-shell-1", path: `${FIX_ROOT}/shop-frontend`, agent: "shell", instance: 1 },
  { slug: "desk_2.0-claude-1", path: `${FIX_ROOT}/desk_2.0`, agent: "claude", instance: 1 },
];
const secondsAgo = (n: number) => Math.floor(Date.now() / 1000) - n;
const FALLBACK_STATES = (): SessionState[] => [
  { slug: "acme-crm-claude-1", state: "waiting", event: "", ts: secondsAgo(192), message: null, sessionId: null },
  { slug: "acme-crm-wt-codex-1", state: "working", event: "", ts: secondsAgo(134), message: null, sessionId: null },
  { slug: "shop-frontend-shell-1", state: "working", event: "", ts: secondsAgo(278), message: null, sessionId: null },
  { slug: "desk_2.0-claude-1", state: usageFixture().length ? "working" : "idle", event: "", ts: secondsAgo(840), message: null, sessionId: null },
];

const FALLBACK_REMOTE: RemoteInfo = { running: true, nodeId: "7f3a1c21e0c21e", relayUrl: null, devices: FALLBACK_DEVICES };

// Browser-only mutable fixtures so Docker and Przegląd render and behave cleanly outside Tauri.
const FALLBACK_DOCKER: DockerSnapshot = {
  groups: [
    {
      name: "acme-crm",
      isCompose: true,
      projectDir: `${FIX_ROOT}/acme-crm`,
      configFiles: [`${FIX_ROOT}/acme-crm/docker-compose.yml`],
      status: "running(3), exited(1)",
      agentAccess: "readLogs",
      containers: [
        {
          id: "a4b8c1d2e3f4",
          name: "acme-crm-api-1",
          service: "api",
          project: "acme-crm",
          image: "acme-crm/api:dev",
          state: "running",
          status: "Up 3 days (healthy)",
          health: "healthy",
          ports: [{ hostIp: "0.0.0.0", hostPort: 8000, containerPort: 8000, protocol: "tcp", label: "localhost:8000", previewUrl: "http://localhost:8000" }],
          cpuPercent: 6.2,
          memPercent: 2.6,
          memUsedBytes: 312 * 1024 * 1024,
          memLimitBytes: 12 * 1024 * 1024 * 1024,
          memUsage: "312MiB / 12GiB",
          networks: ["acme-crm_default"],
          mounts: ["acme-crm_uploads"],
        },
        {
          id: "c7d2e901a4b2",
          name: "acme-crm-postgres-1",
          service: "postgres",
          project: "acme-crm",
          image: "postgres:16-alpine",
          state: "running",
          status: "Up 3 days (healthy)",
          health: "healthy",
          ports: [{ hostIp: null, hostPort: null, containerPort: 5432, protocol: "tcp", label: "5432", previewUrl: null }],
          cpuPercent: 3.4,
          memPercent: 2.3,
          memUsedBytes: 284 * 1024 * 1024,
          memLimitBytes: 12 * 1024 * 1024 * 1024,
          memUsage: "284MiB / 12GiB",
          networks: ["acme-crm_default"],
          mounts: ["acme-crm_pgdata"],
        },
        {
          id: "e2f9104b8c6d",
          name: "acme-crm-redis-1",
          service: "redis",
          project: "acme-crm",
          image: "redis:7-alpine",
          state: "running",
          status: "Up 3 days (healthy)",
          health: "healthy",
          ports: [{ hostIp: null, hostPort: null, containerPort: 6379, protocol: "tcp", label: "6379", previewUrl: null }],
          cpuPercent: 0.8,
          memPercent: 0.3,
          memUsedBytes: 42 * 1024 * 1024,
          memLimitBytes: 12 * 1024 * 1024 * 1024,
          memUsage: "42MiB / 12GiB",
          networks: ["acme-crm_default"],
          mounts: ["acme-crm_redis"],
        },
        {
          id: "9f4c2a81e3b7",
          name: "acme-crm-worker-1",
          service: "worker",
          project: "acme-crm",
          image: "acme-crm/worker:dev",
          state: "exited",
          status: "Exited (1) 4 minutes ago",
          health: "unhealthy",
          ports: [],
          cpuPercent: 0,
          memPercent: 0,
          memUsedBytes: null,
          memLimitBytes: null,
          memUsage: null,
          networks: ["acme-crm_default"],
          mounts: [],
        },
      ],
    },
    {
      name: "shop-frontend",
      isCompose: true,
      projectDir: `${FIX_ROOT}/shop-frontend`,
      configFiles: [`${FIX_ROOT}/shop-frontend/docker-compose.yml`],
      status: "running(2)",
      agentAccess: "control",
      containers: [
        {
          id: "5a0c8d22e91f",
          name: "shop-nginx-1",
          service: "nginx",
          project: "shop-frontend",
          image: "nginx:1.27-alpine",
          state: "running",
          status: "Up 6 hours (healthy)",
          health: "healthy",
          ports: [{ hostIp: "0.0.0.0", hostPort: 8080, containerPort: 80, protocol: "tcp", label: "localhost:8080", previewUrl: "http://localhost:8080" }],
          cpuPercent: 0.4,
          memPercent: 0.2,
          memUsedBytes: 18 * 1024 * 1024,
          memLimitBytes: 12 * 1024 * 1024 * 1024,
          memUsage: "18MiB / 12GiB",
          networks: ["shop-frontend_default"],
          mounts: [],
        },
        {
          id: "1b6e4409fa12",
          name: "shop-web-1",
          service: "web",
          project: "shop-frontend",
          image: "shop/web:local",
          state: "running",
          status: "Up 6 hours (healthy)",
          health: "healthy",
          ports: [{ hostIp: "127.0.0.1", hostPort: 5173, containerPort: 5173, protocol: "tcp", label: "localhost:5173", previewUrl: "http://localhost:5173" }],
          cpuPercent: 4.1,
          memPercent: 1.8,
          memUsedBytes: 218 * 1024 * 1024,
          memLimitBytes: 12 * 1024 * 1024 * 1024,
          memUsage: "218MiB / 12GiB",
          networks: ["shop-frontend_default"],
          mounts: [],
        },
      ],
    },
    {
      name: "planner",
      isCompose: true,
      projectDir: `${FIX_ROOT}/planner`,
      configFiles: [`${FIX_ROOT}/planner/docker-compose.yml`],
      status: "exited(1)",
      agentAccess: "none",
      containers: [
        {
          id: "7d3f11c9b04a",
          name: "planner-app-1",
          service: "app",
          project: "planner",
          image: "planner/app:dev",
          state: "exited",
          status: "Exited (0) 2 days ago",
          health: "none",
          ports: [{ hostIp: "0.0.0.0", hostPort: 4173, containerPort: 4173, protocol: "tcp", label: "localhost:4173", previewUrl: "http://localhost:4173" }],
          cpuPercent: 0,
          memPercent: 0,
          memUsedBytes: null,
          memLimitBytes: null,
          memUsage: null,
          networks: ["planner_default"],
          mounts: ["planner_uploads"],
        },
      ],
    },
  ],
  images: [
    { id: "sha256:111", repository: "acme-crm/api", tag: "dev", size: "820MB", sizeBytes: 820_000_000, createdSince: "2 days ago", createdAt: "", digest: null, usedBy: ["acme-crm-api-1"] },
    { id: "sha256:222", repository: "acme-crm/worker", tag: "dev", size: "780MB", sizeBytes: 780_000_000, createdSince: "2 days ago", createdAt: "", digest: null, usedBy: ["acme-crm-worker-1"] },
    { id: "sha256:333", repository: "postgres", tag: "16-alpine", size: "280MB", sizeBytes: 280_000_000, createdSince: "3 weeks ago", createdAt: "", digest: null, usedBy: ["acme-crm-postgres-1"] },
    { id: "sha256:444", repository: "redis", tag: "7-alpine", size: "50MB", sizeBytes: 50_000_000, createdSince: "3 weeks ago", createdAt: "", digest: null, usedBy: ["acme-crm-redis-1"] },
    { id: "sha256:555", repository: "shop/web", tag: "local", size: "460MB", sizeBytes: 460_000_000, createdSince: "6 hours ago", createdAt: "", digest: null, usedBy: ["shop-web-1"] },
    { id: "sha256:666", repository: "nginx", tag: "1.27-alpine", size: "60MB", sizeBytes: 60_000_000, createdSince: "2 weeks ago", createdAt: "", digest: null, usedBy: ["shop-nginx-1"] },
    { id: "sha256:777", repository: "planner/app", tag: "dev", size: "640MB", sizeBytes: 640_000_000, createdSince: "5 days ago", createdAt: "", digest: null, usedBy: ["planner-app-1"] },
    { id: "sha256:888", repository: "node", tag: "20-bookworm", size: "1.2GB", sizeBytes: 1_200_000_000, createdSince: "4 weeks ago", createdAt: "", digest: null, usedBy: [] },
  ],
  volumes: [
    { name: "acme-crm_pgdata", driver: "local", mountpoint: "/var/lib/docker/volumes/acme-crm_pgdata/_data", scope: "local", size: "4.2GB", project: "acme-crm", usedBy: ["acme-crm-postgres-1"] },
    { name: "acme-crm_redis", driver: "local", mountpoint: "/var/lib/docker/volumes/acme-crm_redis/_data", scope: "local", size: "120MB", project: "acme-crm", usedBy: ["acme-crm-redis-1"] },
    { name: "planner_uploads", driver: "local", mountpoint: "/var/lib/docker/volumes/planner_uploads/_data", scope: "local", size: "1.85GB", project: "planner", usedBy: ["planner-app-1"] },
    { name: "shop_old_cache", driver: "local", mountpoint: "/var/lib/docker/volumes/shop_old_cache/_data", scope: "local", size: "1.1GB", project: null, usedBy: [] },
  ],
};

const FALLBACK_DOCKER_LOGS: Record<string, string[]> = {
  "9f4c2a81e3b7": [
    "22:14:02 INFO worker starting concurrency=4 queue=webhooks",
    "22:14:03 INFO connected to redis://redis:6379/0 (rtt=1.1 ms)",
    "22:14:05 WARN webhook retry limit exceeded for job_id=wh_8921 (attempt 5/5)",
    "22:14:07 ERROR FATAL: missing env WEBHOOK_SIGNING_SECRET in worker process",
    "22:14:07 ERROR unhandled exception during startup, exiting with code 1",
    "22:14:08 WARN supervisor: backoff 60s before next restart attempt",
  ],
  "a4b8c1d2e3f4": [
    "22:17:10 INFO listening on 0.0.0.0:8000 (env=development)",
    "22:17:21 INFO GET /api/health 200 2.4 ms",
    "22:17:44 INFO POST /api/clients/search 200 18.2 ms",
    "22:18:02 WARN slow query detected: crm_orders_by_day (142 ms)",
    "22:18:15 INFO GET /api/health 200 1.9 ms",
  ],
};

let fallbackDockerHosts: DockerHost[] = [
  { id: "produkcja", name: "Produkcja", url: "ssh://deploy@192.0.2.10" },
  { id: "testowy", name: "Testowy", url: "tcp://192.0.2.20:2375" },
  { id: "stary", name: "Stary serwer", url: "tcp://192.0.2.30:2375" },
];
const fallbackDockerRemote = new Map<string, DockerSnapshot>();
/** The demo Docker of this computer or of a demo server; "Stary serwer" never answers. */
function fallbackDocker(host?: string | null): DockerSnapshot {
  if (!host) return FALLBACK_DOCKER;
  const url = fallbackDockerHosts.find((h) => h.id === host)?.url ?? "";
  if (url.includes("192.0.2.30")) throw { kind: "noAnswer" } satisfies DockerError;
  let snapshot = fallbackDockerRemote.get(host);
  if (!snapshot) {
    const address = url.replace(/^\w+:\/\/(.*@)?|:\d+$/g, "");
    const group = structuredClone(FALLBACK_DOCKER.groups[0]);
    group.projectDir = "/srv/acme-crm";
    group.agentAccess = "none";
    for (const port of group.containers.flatMap((c) => c.ports)) {
      if (!port.previewUrl) continue;
      port.label = `:${port.hostPort}`;
      port.previewUrl = `http://${address}:${port.hostPort}`;
    }
    const names = new Set(group.containers.map((c) => c.name));
    const mine = <T extends { usedBy: string[] }>(list: T[]) => structuredClone(list.filter((x) => x.usedBy.some((n) => names.has(n))));
    snapshot = { groups: [group], images: mine(FALLBACK_DOCKER.images), volumes: mine(FALLBACK_DOCKER.volumes) };
    fallbackDockerRemote.set(host, snapshot);
  }
  return snapshot;
}

let fallbackDockerStreams = 0;
const fallbackDockerTimers = new Map<number, number>();

const FALLBACK_REVIEW_STATUS: ReviewRepoStatus = {
  branch: "feat/webhook-retry",
  headOid: "ac29d6e4f12b",
  upstream: "origin/main",
  ahead: 2,
  behind: 0,
  files: [
    { path: "src/api/webhook.ts", origPath: null, indexStatus: "M", worktreeStatus: "M", staged: true, unstaged: true, untracked: false, conflicted: false, state: "modified", flag: "M" },
    { path: "src/lib/retry.ts", origPath: null, indexStatus: null, worktreeStatus: "M", staged: false, unstaged: true, untracked: false, conflicted: false, state: "modified", flag: "M" },
    { path: "tests/webhook.test.ts", origPath: null, indexStatus: null, worktreeStatus: null, staged: false, unstaged: false, untracked: true, conflicted: false, state: "untracked", flag: "?" },
    { path: "src/lib/legacy.ts", origPath: null, indexStatus: null, worktreeStatus: "D", staged: false, unstaged: true, untracked: false, conflicted: false, state: "deleted", flag: "D" },
  ],
};

const FALLBACK_DIFFS_UNSTAGED: DiffFile[] = [
  {
    path: "src/api/webhook.ts",
    oldPath: null,
    status: "modified",
    isBinary: false,
    added: 12,
    removed: 4,
    hunks: [
      {
        header: "@@ -32,9 +32,17 @@ async function deliver(event: Event, url: string) {",
        oldStart: 32,
        oldLines: 9,
        newStart: 32,
        newLines: 17,
        lines: [
          { kind: "context", oldLine: 32, newLine: 32, content: "async function deliver(event: Event, url: string) {", noNewline: false },
          { kind: "del", oldLine: 33, newLine: null, content: '  const response = await fetch(url, { method: "POST", body: JSON.stringify(event) });', noNewline: false },
          { kind: "del", oldLine: 34, newLine: null, content: '  if (!response.ok) throw new Error("Błąd webhooka");', noNewline: false },
          { kind: "add", oldLine: null, newLine: 33, content: "  const key = event.id;", noNewline: false },
          { kind: "add", oldLine: null, newLine: 34, content: "  const send = async (attempt: number) => {", noNewline: false },
          { kind: "add", oldLine: null, newLine: 35, content: '    const response = await fetch(url, { method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify(event) });', noNewline: false },
          { kind: "add", oldLine: null, newLine: 36, content: "    if (response.ok) return response;", noNewline: false },
          { kind: "add", oldLine: null, newLine: 37, content: "    if (response.status === 429 || response.status >= 500) throw new RetryError(response.status);", noNewline: false },
          { kind: "add", oldLine: null, newLine: 38, content: "    throw new DeliveryError(response.status);", noNewline: false },
          { kind: "add", oldLine: null, newLine: 39, content: "  };", noNewline: false },
          { kind: "add", oldLine: null, newLine: 40, content: "  return retry(send, { maxAttempts: 3, baseDelay: 500, shouldRetry: (err) => err instanceof RetryError });", noNewline: false },
          { kind: "context", oldLine: 35, newLine: 41, content: "}", noNewline: false },
        ],
      },
    ],
  },
  {
    path: "src/lib/retry.ts",
    oldPath: null,
    status: "modified",
    isBinary: false,
    added: 7,
    removed: 4,
    hunks: [
      {
        header: "@@ -8,4 +8,7 @@ export async function retry",
        oldStart: 8,
        oldLines: 4,
        newStart: 8,
        newLines: 7,
        lines: [
          { kind: "del", oldLine: 8, newLine: null, content: "for (let i = 0; i < 2; i++) {", noNewline: false },
          { kind: "del", oldLine: 9, newLine: null, content: "  try { return await run(i); } catch {}", noNewline: false },
          { kind: "del", oldLine: 10, newLine: null, content: "}", noNewline: false },
          { kind: "add", oldLine: null, newLine: 8, content: "let attempt = 0;", noNewline: false },
          { kind: "add", oldLine: null, newLine: 9, content: "while (true) {", noNewline: false },
          { kind: "add", oldLine: null, newLine: 10, content: "  try { return await run(++attempt); } catch (err) {", noNewline: false },
          { kind: "add", oldLine: null, newLine: 11, content: "    if (attempt > options.maxAttempts || !options.shouldRetry(err)) throw err;", noNewline: false },
          { kind: "add", oldLine: null, newLine: 12, content: "    await sleep(options.baseDelay * 2 ** (attempt - 1));", noNewline: false },
          { kind: "add", oldLine: null, newLine: 13, content: "  }", noNewline: false },
          { kind: "add", oldLine: null, newLine: 14, content: "}", noNewline: false },
        ],
      },
    ],
  },
  {
    path: "src/lib/legacy.ts",
    oldPath: null,
    status: "deleted",
    isBinary: false,
    added: 0,
    removed: 3,
    hunks: [
      {
        header: "@@ -1,3 +0,0 @@",
        oldStart: 1,
        oldLines: 3,
        newStart: 0,
        newLines: 0,
        lines: [
          { kind: "del", oldLine: 1, newLine: null, content: "const retries = 2;", noNewline: false },
          { kind: "del", oldLine: 2, newLine: null, content: "const delay = 1000;", noNewline: false },
          { kind: "del", oldLine: 3, newLine: null, content: "export function defaultPolicy() { return { retries, delay }; }", noNewline: false },
        ],
      },
    ],
  },
];

const FALLBACK_DIFFS_STAGED: DiffFile[] = [
  {
    path: "src/api/webhook.ts",
    oldPath: null,
    status: "modified",
    isBinary: false,
    added: 1,
    removed: 0,
    hunks: [
      {
        header: "@@ -1,2 +1,3 @@",
        oldStart: 1,
        oldLines: 2,
        newStart: 1,
        newLines: 3,
        lines: [
          { kind: "context", oldLine: 1, newLine: 1, content: 'import { log } from "./log";', noNewline: false },
          { kind: "add", oldLine: null, newLine: 2, content: 'import { retry, RetryError } from "../lib/retry";', noNewline: false },
          { kind: "context", oldLine: 2, newLine: 3, content: "", noNewline: false },
        ],
      },
    ],
  },
];

const FALLBACK_COMMITS: CommitInfo[] = [
  { hash: "ac29d6e00001", shortHash: "ac29d6e", authorName: "Adam", authorEmail: "adam@example.com", date: new Date(Date.now() - 12 * 60_000).toISOString(), subject: "fix(crm): zachowaj identyfikator zdarzenia", body: "" },
  { hash: "871f2bc00002", shortHash: "871f2bc", authorName: "Codex", authorEmail: "codex@example.com", date: new Date(Date.now() - 36 * 60_000).toISOString(), subject: "test(api): dodaj odpowiedzi testowe CRM", body: "" },
  { hash: "26e15a400003", shortHash: "26e15a4", authorName: "Claude", authorEmail: "claude@example.com", date: new Date(Date.now() - 2 * 3600_000).toISOString(), subject: "refactor(webhook): wydziel klienta HTTP", body: "" },
  { hash: "bd7fc1800004", shortHash: "bd7fc18", authorName: "Grok", authorEmail: "grok@example.com", date: new Date(Date.now() - 86400_000).toISOString(), subject: "fix(logs): usuń dane klientów z logów", body: "" },
];

const FALLBACK_PRS: PullRequest[] = [
  {
    number: 219,
    title: "[CRM] Ponawianie webhooków CRM",
    headRefName: "feat/webhook-retry",
    author: { login: "adam", name: "Adam", isBot: false },
    isDraft: false,
    reviewDecision: "REVIEW_REQUIRED",
    statusCheckRollup: [
      { kind: "CheckRun", name: "lint", context: null, status: "COMPLETED", conclusion: "SUCCESS", state: null, description: null, detailsUrl: null, targetUrl: null, workflowName: "CI" },
      { kind: "CheckRun", name: "testy", context: null, status: "COMPLETED", conclusion: "FAILURE", state: null, description: "webhook.test.ts:24", detailsUrl: null, targetUrl: null, workflowName: "CI" },
      { kind: "CheckRun", name: "typecheck", context: null, status: "COMPLETED", conclusion: "SUCCESS", state: null, description: null, detailsUrl: null, targetUrl: null, workflowName: "CI" },
    ],
    url: "https://github.com/adam/acme-crm/pull/219",
  },
];

const FALLBACK_CHECKS: PrCheck[] = [
  { name: "lint", state: "SUCCESS", bucket: "pass", workflow: "CI", description: null, link: null, startedAt: null, completedAt: null },
  { name: "testy", state: "FAILURE", bucket: "fail", workflow: "CI", description: "webhook.test.ts:24 · Po odpowiedzi 429 były 4 próby zamiast 3.", link: null, startedAt: null, completedAt: null },
  { name: "typecheck", state: "SUCCESS", bucket: "pass", workflow: "CI", description: null, link: null, startedAt: null, completedAt: null },
];

let FALLBACK_SERVERS: ServerInventory = {
  hosts: [
    {
      alias: "vps-app",
      hostName: "203.0.113.10",
      user: "adam",
      port: 22,
      identityFile: "~/.ssh/id_ed25519_vps",
      proxyJump: null,
      tags: ["prod"],
      services: [
        { name: "nginx", port: 443, kind: "web", deployPath: "/etc/nginx/sites-enabled/crm.conf" },
        { name: "crm-api", port: 3000, kind: "web", deployPath: "/srv/crm" },
        { name: "crm-worker", port: 0, kind: "queue", deployPath: "/srv/crm" },
        { name: "postgres 16", port: 5432, kind: "db", deployPath: "/var/lib/postgresql/16/main" },
        { name: "redis", port: 6379, kind: "cache", deployPath: "/etc/redis/redis.conf" },
      ],
    },
    {
      alias: "app-mcp",
      hostName: "10.0.10.5",
      user: "adam",
      port: 22,
      identityFile: "~/.ssh/id_ed25519_vps",
      proxyJump: "vps-app",
      tags: ["prod"],
      services: [
        { name: "app-mcp", port: 8443, kind: "web", deployPath: "/opt/app-mcp" },
        { name: "wg-quick@wg0", port: 51820, kind: "other", deployPath: "/etc/wireguard/wg0.conf" },
        { name: "node_exporter", port: 9100, kind: "other", deployPath: null },
      ],
    },
    {
      alias: "build-box",
      hostName: "198.51.100.24",
      user: "adam",
      port: 22,
      identityFile: "~/.ssh/id_ed25519_work",
      proxyJump: null,
      tags: ["staging"],
      services: [
        { name: "actions-runner", port: 443, kind: "other", deployPath: "/srv/ci" },
        { name: "docker-registry", port: 5000, kind: "other", deployPath: "/srv/ci/docker-compose.yml" },
        { name: "caddy", port: 80, kind: "web", deployPath: "/etc/caddy/Caddyfile" },
      ],
    },
    {
      alias: "gpu-box",
      hostName: "10.0.0.20",
      user: "adam",
      port: 22,
      identityFile: "~/.ssh/id_ed25519_gpu",
      proxyJump: null,
      tags: ["dev"],
      services: [
        { name: "whisper-srv", port: 8000, kind: "web", deployPath: "/srv/models" },
        { name: "tts-srv", port: 8080, kind: "web", deployPath: "/srv/models" },
        { name: "vllm", port: 8001, kind: "other", deployPath: "/srv/models" },
        { name: "ollama", port: 11434, kind: "other", deployPath: "/srv/models" },
      ],
    },
    {
      alias: "sklep",
      hostName: "203.0.113.42",
      user: "adam",
      port: 22,
      identityFile: "~/.ssh/id_ed25519_vps",
      proxyJump: null,
      tags: ["prod"],
      services: [
        { name: "nginx", port: 443, kind: "web", deployPath: "/etc/nginx/sites-enabled/shop.conf" },
        { name: "shop-web", port: 4100, kind: "web", deployPath: "/srv/shop" },
        { name: "shop-api", port: 4200, kind: "web", deployPath: "/srv/shop" },
        { name: "postgres 16", port: 5432, kind: "db", deployPath: "/srv/shop" },
      ],
    },
    {
      alias: "staging-api",
      hostName: "198.51.100.31",
      user: "deploy",
      port: 22,
      identityFile: "~/.ssh/id_ed25519_work",
      proxyJump: null,
      tags: ["staging"],
      services: [
        { name: "nginx", port: 443, kind: "web", deployPath: "/etc/nginx/sites-enabled/staging.conf" },
        { name: "staging-api", port: 3100, kind: "web", deployPath: "/srv/staging" },
      ],
    },
  ],
  knownHostsCount: 14,
};

const fallbackServerMaps = new Map<string, ServerService[]>();

function isSafeFixtureAlias(alias: string): boolean {
  return Boolean(alias) && alias !== "." && alias !== ".." && !alias.startsWith("-") && /^[a-zA-Z0-9._-]+$/.test(alias);
}

function cloneServerInventory(inv: ServerInventory): ServerInventory {
  const changes: ServerInventory["changes"] = {};
  if (inv.changes) {
    for (const [alias, list] of Object.entries(inv.changes)) {
      changes[alias] = list.map((c) => ({ ...c }));
    }
  }
  return {
    knownHostsCount: inv.knownHostsCount,
    hosts: inv.hosts.map((h) => ({
      ...h,
      tags: [...h.tags],
      services: h.services.map((svc) => ({ ...svc })),
    })),
    changes,
  };
}

const FALLBACK_MCP_LOG: McpActionLogEntry[] = [
  {
    id: "mcp-fix-1",
    agent: "claude",
    session: "acme-crm-claude-1",
    tool: "create_bot",
    argsSummary: '{"name":"PR Guard","projectPath":"/Users/adam/Documents/projects/acme-crm"}',
    decision: "approved",
    decidedBy: "desktop",
    tsMs: Date.now() - 18 * 60_000,
    ok: true,
    result: "created bot PR Guard (bot-fix-1)",
  },
  {
    id: "mcp-fix-2",
    agent: "codex",
    session: "acme-crm-wt-codex-1",
    tool: "notify_owner",
    argsSummary: '{"title":"Testy","body":"48/48 testów zielone"}',
    decision: "denied",
    decidedBy: "phone",
    tsMs: Date.now() - 42 * 60_000,
    ok: false,
    result: "Owner denied desk.notify_owner (via phone)",
  },
];

const FALLBACK_MCP_PLAN: McpPlanItem[] = [];

export interface HistoryListing {
  sessions: HistorySession[];
  /** Also used to hide a bot run already saved or opened as a conversation. */
  botSessions: string[];
}

export const api = {
  ...skillsShareApi,
  bootstrap: async (): Promise<Bootstrap> => {
    if (!isTauriRuntime()) {
      return {
        layout: FALLBACK_LAYOUT,
        sessions: FALLBACK_SESSIONS,
        states: FALLBACK_STATES(),
        home: "/Users/adam",
        ownerFirstName: "Adam",
        projectsDir: "/Users/adam/Documents/projects",
        tmuxMissing: false,
        version: "2.0.0-alpha.1",
        isDev: true,
        supportDir: "~/Library/Application Support/desk-dev",
        tmuxSocket: "desk-dev",
      };
    }
    const boot = await invoke<Bootstrap>("bootstrap");
    setFreeAgents(boot.layout.freeAgents);
    return boot;
  },
  tmuxAvailable: async (): Promise<boolean> =>
    isTauriRuntime() ? invoke<boolean>("tmux_available") : true,
  claudeDiscoverAll: async (extraProjects: string[] = []): Promise<ClaudeImportSummary> => {
    if (!isTauriRuntime()) return FALLBACK_IMPORT;
    return invoke<ClaudeImportSummary>("claude_discover_all", { extraProjects });
  },
  promptAiVpn: async (): Promise<string | null> =>
    isTauriRuntime() ? invoke<string | null>("prompt_ai_vpn") : null,
  setPromptAiVpn: async (conf: string): Promise<string | null> =>
    isTauriRuntime() ? invoke<string | null>("set_prompt_ai_vpn", { conf }) : null,
  listProjects: async (extra: string[] = []): Promise<Project[]> => {
    if (!isTauriRuntime()) {
      return [
        { path: `${FIX_ROOT}/acme-crm`, name: "acme-crm", lastActiveMs: Date.now(), isGit: true, worktreeOf: null, claudeSessions: 2 },
        { path: `${FIX_ROOT}/acme-crm-wt-tests`, name: "acme-crm-wt-tests", lastActiveMs: Date.now(), isGit: true, worktreeOf: `${FIX_ROOT}/acme-crm`, claudeSessions: 2 },
        { path: `${FIX_ROOT}/shop-frontend`, name: "shop-frontend", lastActiveMs: Date.now(), isGit: true, worktreeOf: null, claudeSessions: 2 },
        { path: `${FIX_ROOT}/desk_2.0`, name: "desk_2.0", lastActiveMs: Date.now(), isGit: true, worktreeOf: null, claudeSessions: 2 },
        { path: `${FIX_ROOT}/planner`, name: "planner", lastActiveMs: Date.now(), isGit: true, worktreeOf: null, claudeSessions: 2 },
      ];
    }
    return invoke<Project[]>("list_projects", { extra });
  },
  listSessions: async (): Promise<SessionInfo[]> =>
    isTauriRuntime() ? invoke<SessionInfo[]>("list_sessions") : FALLBACK_SESSIONS,
  openSession: async (
    path: string,
    agent: string,
    instance: number,
    command?: string,
    resume?: string,
    restore = false,
    account?: string,
    view: TileView = launchView(agent),
    model?:string, effort?:string,
    place?: "auto" | "here" | "cloud",
    /** The first message of the agent, and the name of the branch a cloud result comes back as. */
    task?: string, branch?: string,
    /** The person opened it and sees its terminal: an agent that is missing may be installed there. */
    install = false,
  ): Promise<string> => {
    if (!isTauriRuntime()) return `${agent}-${instance}`;
    return invoke<string>("open_session", {
      path,
      agent,
      instance,
      command: command ?? null,
      resume: resume ?? null,
      restore,
      account: account ?? null,
      view, model:model??null,effort:effort??null,
      place: place ?? null,
      task: task ?? null,
      branch: branch ?? null,
      install,
    });
  },
  setTileView: async (slug: string, view: TileView): Promise<void> => {
    if (isTauriRuntime()) await invoke("set_tile_view", { slug, view });
  },
  /** What the tiles show: under a chat the core does not count what the terminal says. */
  tileViews: async (views: Record<string, TileView>): Promise<void> => {
    if (isTauriRuntime()) await invoke("tile_views", { views });
  },
  recentConversations: async (path: string, saved: string[] = []): Promise<Conversation[]> =>
    isTauriRuntime() ? invoke<Conversation[]>("recent_conversations", { path, saved }) : fixtureConversations(),
  /** Every conversation on this Mac, newest first. `count` also counts the messages (slow the first time). */
  sessionHistoryListing: async (count: boolean): Promise<HistoryListing> =>
    isTauriRuntime()
      ? invoke<HistoryListing>("session_history", { count })
      : { sessions: (await import("./historyFixture")).fixtureHistory(FIX_ROOT, count), botSessions: [] },
  sessionTranscript: async (agent: string, account: string, id: string): Promise<PastEvent[]> =>
    isTauriRuntime() ? invoke<PastEvent[]>("session_transcript", { agent, account, id }) : (await import("./historyFixture")).fixtureTranscript(id),
  projectFiles: async (path: string): Promise<string[]> =>
    isTauriRuntime() ? invoke<string[]>("project_files", { path }) : ["README.md", "package.json", "src/main.tsx"],
  projectDir: async (path: string, rel: string): Promise<string[]> =>
    isTauriRuntime() ? invoke<string[]>("project_dir", { path, rel }) : [],
  openFile: async (path: string, file: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("open_file", { path, file });
  },
  /** Its place comes from `usePageStage("preview", …)`. */
  previewFile: async (path: string, file: string, source?: boolean): Promise<string> =>
    isTauriRuntime() ? invoke<string>("preview_file", { path, file, source }) : file,
  runTargets: async (path: string): Promise<RunTarget[]> =>
    isTauriRuntime() ? invoke<RunTarget[]>("run_targets", { path }) : [{ source: "package.json", command: "pnpm dev" }],
  listAgents: async (): Promise<AgentInfo[]> => {
    const list = (await api.listAgentsRaw()).filter((a) => a.installed);
    setAcpAgents(list);
    return list;
  },
  listAgentsRaw: async (): Promise<AgentInfo[]> => {
    if (!isTauriRuntime()) {
      return [
        { id: "claude", name: "Claude Code", command: "claude", installed: true, installable: false, builtin: true, acp: false, installHint: "" },
        { id: "codex", name: "Codex", command: "codex", installed: true, installable: false, builtin: true, acp: false, installHint: "" },
        { id: "gemini", name: "Gemini", command: "gemini", installed: true, installable: false, builtin: true, acp: true, installHint: "" },
        { id: "shell", name: "shell", command: "", installed: true, installable: false, builtin: true, acp: false, installHint: "" },
      ];
    }
    return invoke<AgentInfo[]>("list_agents");
  },
  createProject: async (parent: string, name: string, git: boolean): Promise<string> =>
    invoke<string>("create_project", { parent, name, git }),
  githubRepos: async (): Promise<GithubRepo[]> =>
    isTauriRuntime()
      ? invoke<GithubRepo[]>("github_repos")
      : ["acme-crm", "shop-frontend", "desk"].map((name): GithubRepo => ({ fullName: `adam/${name}`, description: null, private: true })),
  /** The path of `parent/name` when that folder already exists. */
  existingProject: async (parent: string, name: string): Promise<string | null> =>
    isTauriRuntime() ? invoke<string | null>("existing_project", { parent, name }) : null,
  cloneProject: async (parent: string, name: string, repo: string): Promise<string> =>
    invoke<string>("clone_project", { parent, name, repo }),
  killSession: async (slug: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("kill_session", { slug });
  },
  /** Opens a closed session as it was; `resume`: the conversation of its terminal. Returns its slug, a new one when the old is taken. */
  reopenSession: async (s: Pick<SessionInfo, "slug" | "born" | "path" | "agent" | "instance" | "account">, depth: number, resume?: string, command?: string): Promise<string> =>
    isTauriRuntime()
      ? invoke<string>("reopen_session", { slug: s.slug, born: s.born ?? null, path: s.path, agent: s.agent, instance: s.instance, account: s.account ?? null, command: command ?? null, resume: resume ?? null, depth })
      : s.slug,
  /** Puts a session back under the one that gave it its work; not under a later session with the slug of that one. */
  placeSession: async (slug: string, parent: Pick<SessionInfo, "slug" | "born"> | null, depth: number): Promise<void> => {
    if (isTauriRuntime()) await invoke("place_session", { slug, parent: parent?.slug ?? null, parentBorn: parent?.born ?? null, depth });
  },
  /** The open session that holds this conversation. */
  conversationTile: async (id: string): Promise<string | null> =>
    isTauriRuntime() ? invoke<string | null>("conversation_tile", { id }) : null,
  /** The conversation of each session's chat, by slug, also of one still in its first answer. */
  tileConversations: async (): Promise<Record<string, string>> =>
    isTauriRuntime() ? invoke<Record<string, string>>("tile_conversations") : {},
  /** Which conversations became a Manager with YOLO and which no longer are; `fresh` forgets what was told before. */
  managerChats: async (on: string[], off: string[], fresh: boolean): Promise<void> => {
    if (isTauriRuntime()) await invoke("manager_chats", { on, off, fresh });
  },
  /** Sessions a restart took, saved and waiting paused (empty in the browser preview). */
  restorePending: async (): Promise<RestoredSession[]> =>
    isTauriRuntime() ? invoke<RestoredSession[]>("restore_pending") : [],
  restoreScreen: async (slug: string): Promise<string | null> =>
    isTauriRuntime() ? invoke<string | null>("restore_screen", { slug }) : null,
  restoreResume: async (slug: string): Promise<string> => invoke<string>("restore_resume", { slug }),
  restoreDiscard: async (slug: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("restore_discard", { slug });
  },
  saveLayout: async (layout: Layout): Promise<void> => {
    if (isTauriRuntime()) await invoke("save_layout", { layout });
    setFreeAgents(layout.freeAgents);
  },
  tileInfo: async (paths: string[]): Promise<TileInfo[]> =>
    isTauriRuntime()
      ? invoke<TileInfo[]>("tile_info", { paths })
      : paths.map((path) => ({ path, branch: "main", dirtyCount: 0 })),
  changelogText: async (): Promise<string> =>
    isTauriRuntime() ? invoke<string>("changelog_text") : import.meta.env.DEV ? (await import("../../../../CHANGELOG.md?raw")).default : "",
  ptyAttach: async (
    slug: string,
    cols: number,
    rows: number,
    onData: Channel<ArrayBuffer>,
  ): Promise<number> => invoke<number>("pty_attach", { slug, cols, rows, onData }),
  ptyWrite: async (id: number, data: string): Promise<void> => invoke<void>("pty_write", { id, data }),
  ptyResize: async (id: number, cols: number, rows: number): Promise<void> =>
    invoke<void>("pty_resize", { id, cols, rows }),
  ptyClose: async (id: number): Promise<void> => invoke<void>("pty_close", { id }),
  ptyCaptureRestore: async (slug: string): Promise<import("./terminalSurface").PaneRestore> =>
    invoke("pty_capture_restore", { slug }),
  /** Native view of a finished command, or null to keep the raw terminal output. */
  lensTry: async (command: string, output: string): Promise<import("@/lib/lenses").LensView | null> => {
    if (!isTauriRuntime()) return null;
    return invoke("lens_try", { command, output });
  },
  /** Types a line into a running session: attach, write, detach (tmux keeps the session). */
  typeIntoSession: async (slug: string, text: string): Promise<void> => {
    if (!isTauriRuntime()) return;
    const id = await invoke<number>("pty_attach", { slug, cols: 100, rows: 30, onData: new Channel<ArrayBuffer>() });
    await invoke("pty_write", { id, data: `${text}\r` });
    window.setTimeout(() => void invoke("pty_close", { id }).catch(() => {}), 600);
  },
  /** Puts text into a running session's prompt as one bracketed paste, without pressing Enter. */
  pasteIntoSession: async (slug: string, text: string): Promise<void> => {
    if (!isTauriRuntime()) return;
    const id = await invoke<number>("pty_attach", { slug, cols: 100, rows: 30, onData: new Channel<ArrayBuffer>() });
    await invoke("pty_write", { id, data: `\x1b[200~${text.replace(/\x1b/g, "")}\x1b[201~` });
    window.setTimeout(() => void invoke("pty_close", { id }).catch(() => {}), 600);
  },
  coffeeStatus: async (): Promise<CoffeeStatus> =>
    isTauriRuntime()
      ? invoke<CoffeeStatus>("coffee_status")
      : { level: "off", helperInstalled: false, sleepDisabled: false, stoppedBecause: null },
  coffeeSet: async (level: CoffeeLevel): Promise<CoffeeStatus> =>
    isTauriRuntime()
      ? invoke<CoffeeStatus>("coffee_set", { level })
      : { level, helperInstalled: false, sleepDisabled: level === "lid", stoppedBecause: null },
  coffeeRestore: async (): Promise<CoffeeStatus> =>
    isTauriRuntime()
      ? invoke<CoffeeStatus>("coffee_uninstall")
      : { level: "off", helperInstalled: false, sleepDisabled: false, stoppedBecause: null },
  eveningView: async (): Promise<EveningView> => (isTauriRuntime() ? invoke<EveningView>("evening_view") : eveningFixture()),
  /** Silence until this hour or duration, or another hour for the one that is on. `moves`: added to what was agreed to for this night. */
  eveningStart: async (hour: number, lid: boolean, moves: EveningMove[] = [], options?: EveningStartOptions): Promise<EveningView> =>
    isTauriRuntime()
      ? invoke<EveningView>("evening_start", {
          hour,
          lid,
          moves,
          ...(options?.mode ? { mode: options.mode } : {}),
          ...(options?.durationMin !== undefined ? { durationMin: options.durationMin } : {}),
          ...(options?.decisions?.length ? { decisions: options.decisions } : {}),
        })
      : eveningFixture({ hour, lid, moves, ...options }),
  /** The account a session may go on at this night, now that its own is used up. Null: none, it waits for the morning. */
  eveningAccount: async (conversation: string[], from: string): Promise<string | null> =>
    isTauriRuntime() ? invoke<string | null>("evening_account", { conversation, from }) : null,
  /** The session goes on under the slug `next` at the account `to`: what it stopped for waits for nobody. */
  eveningMoved: async (slug: string, next: string, from: string, to: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("evening_moved", { slug, new: next, from, to });
  },
  eveningEnd: async (): Promise<EveningView> => (isTauriRuntime() ? invoke<EveningView>("evening_end") : eveningFixture("end")),
  lockDesk: async (): Promise<void> => {
    if (isTauriRuntime()) await invoke("lock_desk");
  },
  unlockDesk: async (password?: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("unlock_desk", { password: password ?? null });
  },
  isLocked: async (): Promise<boolean> => (isTauriRuntime() ? invoke<boolean>("is_locked") : false),
  gestureEnvironment: async (): Promise<{ sleeping: boolean; revision: number; cameraAllowed?: boolean }> =>
    isTauriRuntime() ? invoke("gesture_environment") : { sleeping: false, revision: 0, cameraAllowed: true },
  onGestureEnvironment: async (cb: (state: { sleeping: boolean; revision: number; cameraAllowed?: boolean }) => void): Promise<() => void> =>
    isTauriRuntime() ? listen<{ sleeping: boolean; revision: number }>("gestures://environment", ev => cb(ev.payload)) : () => {},
  openCameraSettings: async (): Promise<void> => {
    if (isTauriRuntime()) await invoke("open_camera_settings");
  },
  systemQuitDialogShown: async (): Promise<void> => {
    if (isTauriRuntime()) await invoke("system_quit_dialog_shown");
  },
  cancelSystemQuit: async (): Promise<void> => {
    if (isTauriRuntime()) await invoke("cancel_system_quit");
  },
  quitDesk: async (): Promise<void> => {
    if (isTauriRuntime()) await invoke("quit_desk");
  },
  dropdownApply: async (keys?: Record<string, string>): Promise<void> => {
    if (isTauriRuntime()) await invoke("dropdown_apply", { keys: keys ?? null });
  },
  dropdownLeave: async (): Promise<void> => {
    if (isTauriRuntime()) await invoke("dropdown_leave");
  },
  openPreview: async (url: string): Promise<string> => invoke<string>("open_preview", { url }),
  previewVisible: async (visible: boolean): Promise<void> => invoke<void>("preview_visible", { visible }),
  previewClose: async (): Promise<void> => {
    if (isTauriRuntime()) await invoke("preview_close");
  },
  previewNav: async (action: "back" | "forward" | "reload"): Promise<void> =>
    invoke<void>("preview_nav", { action }),
  readText: async (path: string): Promise<string> =>
    isTauriRuntime() ? invoke<string>("read_text", { path }) : "// Preview file content\n",
  /** False: the file has another text by now than `base`, so nothing was written. */
  writeText: async (path: string, text: string, base?: string): Promise<boolean> => invoke<boolean>("write_text", { path, text, base: base ?? null }),
  /** How many files have changes that are not saved: Desk asks before it ends. */
  filesUnsaved: async (count: number): Promise<void> => {
    if (isTauriRuntime()) await invoke("files_unsaved", { count });
  },
  searchFiles: async (path: string, query: string): Promise<string[]> =>
    isTauriRuntime() ? invoke<string[]>("search_files", { path, query }) : [],
  revealPath: async (path: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("reveal_path", { path });
  },
  openInTerminal: async (path: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("open_in_terminal", { path });
  },
  openFolderInEditor: async (path: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("open_folder_in_editor", { path });
  },
  openSessionWindow: async (kind: string, id: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("open_session_window", { kind, id });
  },
  openExternal: async (url: string, browser?: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("open_external", { url, browser });
  },
  agentBrowserStatus: async (refreshSources?: boolean): Promise<AgentBrowserStatus> =>
    isTauriRuntime()
      ? invoke<AgentBrowserStatus>("agent_browser_status", { refreshSources: refreshSources ?? null })
      : syncFixtureStatus(),
  agentBrowserApply: async (action: AgentBrowserAction): Promise<AgentBrowserStatus> => {
    if (isTauriRuntime()) return invoke<AgentBrowserStatus>("agent_browser_apply", { action });
    if (action === "install") browserFixture = { ...browserFixture, agents: { claude: true, codex: true, gemini: true } };
    if (action === "enable" || action === "disable") browserFixture = { ...browserFixture, browserUse: action === "enable" };
    if (action === "signIn") browserFixture = { ...browserFixture, browserUse: false, profile: "pending" };
    if (action === "share") browserFixture = { ...browserFixture, browserUse: true, profile: "shared" };
    return syncFixtureStatus();
  },
  agentBrowserImportCookies: async (sourceId?: string): Promise<AgentBrowserOutcome> => {
    if (isTauriRuntime()) {
      return invoke<AgentBrowserOutcome>("agent_browser_import_cookies", { sourceId: sourceId ?? null });
    }
    const src = browserFixture.sourceProfiles.find((s) => (sourceId ? s.sourceId === sourceId : s.browserInstalled)) ?? browserFixture.sourceProfiles[0];
    const id = `${src.browser}-${src.folder.toLowerCase().replace(/\s+/g, "-")}`;
    if (!browserFixture.profiles.some((p) => p.id === id)) {
      browserFixture.profiles.push({
        id,
        name: src.name,
        browser: src.browser,
        browserName: src.browserName,
        folder: src.folder,
        email: src.email,
        avatar: src.avatar,
        extensionCount: src.extensionCount,
        lastRefreshMs: Date.now(),
        isDefault: !browserFixture.defaultProfile,
        active: false,
        available: src.browserInstalled,
        unavailableReason: src.browserInstalled ? null : `Brak przeglądarki ${src.browserName}.`,
        cookiesOnly: true,
      });
    }
    browserFixture.defaultProfile ??= id;
    browserFixture.profile = "shared";
    return {
      status: syncFixtureStatus(),
      changed: true,
      message: "Podgląd w wersji WWW: zasymulowano import ciasteczek.",
    };
  },
  agentBrowserImportProfiles: async (sourceIds: string[]): Promise<AgentBrowserOutcome> => {
    if (isTauriRuntime()) {
      return invoke<AgentBrowserOutcome>("agent_browser_import_profiles", { sourceIds });
    }
    let added = 0;
    for (const sid of sourceIds) {
      const src = browserFixture.sourceProfiles.find((s) => s.sourceId === sid);
      if (!src || !src.browserInstalled || src.locked) continue;
      const id = `${src.browser}-${src.folder.toLowerCase().replace(/\s+/g, "-")}`;
      if (!browserFixture.profiles.some((p) => p.id === id)) {
        browserFixture.profiles.push({
          id,
          name: src.name,
          browser: src.browser,
          browserName: src.browserName,
          folder: src.folder,
          email: src.email,
          avatar: src.avatar,
          extensionCount: src.extensionCount,
          lastRefreshMs: Date.now(),
          isDefault: !browserFixture.defaultProfile,
          active: false,
          available: true,
          unavailableReason: null,
          cookiesOnly: false,
        });
      }
      browserFixture.defaultProfile ??= id;
      added += 1;
    }
    if (added > 0) browserFixture.profile = "shared";
    return {
      status: syncFixtureStatus(),
      changed: added > 0,
      message: added > 0 ? `Podgląd w wersji WWW: zasymulowano import profili (${added}).` : null,
    };
  },
  agentBrowserRefreshProfile: async (profileId: string): Promise<AgentBrowserOutcome> => {
    if (isTauriRuntime()) {
      return invoke<AgentBrowserOutcome>("agent_browser_refresh_profile", { profileId });
    }
    browserFixture.profiles = browserFixture.profiles.map((p) =>
      p.id === profileId ? { ...p, lastRefreshMs: Date.now() } : p
    );
    return {
      status: syncFixtureStatus(),
      changed: true,
      message: "Podgląd w wersji WWW: zasymulowano odświeżenie profilu.",
    };
  },
  agentBrowserSetDefaultProfile: async (profileId: string | null): Promise<AgentBrowserOutcome> => {
    if (isTauriRuntime()) {
      return invoke<AgentBrowserOutcome>("agent_browser_set_default_profile", { profileId });
    }
    browserFixture.defaultProfile = profileId;
    return {
      status: syncFixtureStatus(),
      changed: true,
      message: "Podgląd w wersji WWW: zmieniono domyślny profil.",
    };
  },
  agentBrowserRemoveProfile: async (profileId: string): Promise<AgentBrowserOutcome> => {
    if (isTauriRuntime()) {
      return invoke<AgentBrowserOutcome>("agent_browser_remove_profile", { profileId });
    }
    browserFixture.profiles = browserFixture.profiles.filter((p) => p.id !== profileId);
    if (browserFixture.defaultProfile === profileId) {
      browserFixture.defaultProfile = browserFixture.profiles.find((p) => p.available)?.id ?? null;
    }
    return {
      status: syncFixtureStatus(),
      changed: true,
      message: "Podgląd w wersji WWW: usunięto profil demonstracyjny.",
    };
  },
  agentBrowserOpenFda: async (): Promise<void> => {
    if (isTauriRuntime()) await invoke("agent_browser_open_fda");
  },
  agentBrowserProfileDetails: async (
    profileId: string,
  ): Promise<{
    id: string;
    name: string;
    email: string | null;
    browser: string;
    browserName: string;
    running: boolean;
    extensions: { id: string; name: string; version: string }[];
    bookmarks: { label: string; url: string }[];
  } | null> => {
    if (!isTauriRuntime()) return null;
    return invoke("agent_browser_profile_details", { profileId });
  },
  agentBrowserImportFolder: async (browser: string, folderPath?: string | null): Promise<AgentBrowserOutcome> => {
    if (isTauriRuntime()) {
      return invoke<AgentBrowserOutcome>("agent_browser_import_folder", {
        browser,
        folderPath: folderPath ?? null,
      });
    }
    return { status: syncFixtureStatus(), changed: false, message: "Podgląd w wersji WWW: niedostępne." };
  },
  browserEmbedEnsureBotSession: async (botId: string, botName?: string | null): Promise<EmbedSessionSummary> =>
    isTauriRuntime()
      ? invoke<EmbedSessionSummary>("browser_embed_ensure_bot_session", { botId, botName: botName ?? null })
      : { id: `bot:${botId}`, name: botName || botId, kind: "bot", browserName: "Chrome", running: false, port: 0, tabCount: 0 },
  browserEmbedStatus: async (profileId?: string | null): Promise<EmbedBrowserState> =>
    isTauriRuntime()
      ? invoke<EmbedBrowserState>("browser_embed_status", { profileId: profileId ?? null })
      : {
          running: false,
          port: 0,
          browserName: "Chrome",
          profileName: "Profil Desk",
          windowMode: "embedded",
          mcpReady: true,
          issue: null,
          activeProfileId: profileId ?? null,
          sessions: [],
        },
  browserEmbedStart: async (visibleWindow?: boolean, initialUrl?: string, profileId?: string | null): Promise<EmbedBrowserState> =>
    isTauriRuntime()
      ? invoke<EmbedBrowserState>("browser_embed_start", {
          visibleWindow: visibleWindow ?? false,
          initialUrl: initialUrl ?? null,
          profileId: profileId ?? null,
        })
      : {
          running: true,
          port: 43001,
          browserName: "Chrome",
          profileName: "Profil Desk",
          windowMode: visibleWindow ? "window" : "embedded",
          mcpReady: true,
          issue: null,
          activeProfileId: profileId ?? null,
          sessions: [],
        },
  browserEmbedStop: async (profileId?: string | null): Promise<EmbedBrowserState> =>
    isTauriRuntime()
      ? invoke<EmbedBrowserState>("browser_embed_stop", { profileId: profileId ?? null })
      : {
          running: false,
          port: 0,
          browserName: "Chrome",
          profileName: "Profil Desk",
          windowMode: "embedded",
          mcpReady: true,
          issue: null,
          activeProfileId: profileId ?? null,
          sessions: [],
        },
  browserEmbedTabs: async (profileId?: string | null): Promise<EmbedTab[]> =>
    isTauriRuntime()
      ? invoke<EmbedTab[]>("browser_embed_tabs", { profileId: profileId ?? null })
      : [{ id: "tab-1", title: "Start", url: "https://example.com", faviconUrl: null }],
  browserEmbedNewTab: async (url?: string, profileId?: string | null): Promise<EmbedTab> =>
    isTauriRuntime()
      ? invoke<EmbedTab>("browser_embed_new_tab", { url: url ?? null, profileId: profileId ?? null })
      : { id: `tab-${Date.now()}`, title: "Nowa karta", url: url || "about:blank", faviconUrl: null },
  browserEmbedCloseTab: async (tabId: string, profileId?: string | null): Promise<void> => {
    if (isTauriRuntime()) await invoke("browser_embed_close_tab", { tabId, profileId: profileId ?? null });
  },
  browserEmbedActivateTab: async (tabId: string, profileId?: string | null): Promise<void> => {
    if (isTauriRuntime()) await invoke("browser_embed_activate_tab", { tabId, profileId: profileId ?? null });
  },
  browserEmbedNavigate: async (tabId: string, url: string, profileId?: string | null): Promise<string> =>
    isTauriRuntime()
      ? invoke<string>("browser_embed_navigate", { tabId, url, profileId: profileId ?? null })
      : url,
  browserEmbedHistory: async (tabId: string, direction: "back" | "forward" | "reload", profileId?: string | null): Promise<void> => {
    if (isTauriRuntime()) await invoke("browser_embed_history", { tabId, direction, profileId: profileId ?? null });
  },
  browserEmbedFrame: async (
    tabId: string,
    width?: number,
    height?: number,
    quality?: number,
    profileId?: string | null,
  ): Promise<EmbedFrame> =>
    isTauriRuntime()
      ? invoke<EmbedFrame>("browser_embed_frame", {
          tabId,
          width: width ?? null,
          height: height ?? null,
          quality: quality ?? null,
          profileId: profileId ?? null,
        })
      : { dataUrl: "", width: width ?? 1280, height: height ?? 820, title: "Podgląd", url: "https://example.com" },
  browserEmbedInput: async (tabId: string, event: EmbedInputEvent, profileId?: string | null): Promise<void> => {
    if (isTauriRuntime()) await invoke("browser_embed_input", { tabId, event, profileId: profileId ?? null });
  },
  browserEmbedInstallMcp: async (profileId?: string | null): Promise<EmbedBrowserState> =>
    isTauriRuntime()
      ? invoke<EmbedBrowserState>("browser_embed_install_mcp", { profileId: profileId ?? null })
      : {
          running: false,
          port: 0,
          browserName: "Chrome",
          profileName: "Profil Desk",
          windowMode: "embedded",
          mcpReady: true,
          issue: null,
          activeProfileId: profileId ?? null,
          sessions: [],
        },
  /** The bar over the system (state/bar.tsx). `voice`: called out loud, so it listens at once. */
  freefallOpen: async (voice = false): Promise<void> => {
    if (isTauriRuntime()) await invoke("freefall_open", { voice });
  },
  freefallClose: async (): Promise<void> => {
    if (isTauriRuntime()) await invoke("freefall_close");
  },
  /** Shows the bar without taking the keyboard from the application in front. */
  freefallAppear: async (): Promise<void> => {
    if (isTauriRuntime()) await invoke("freefall_open", { voice: false, quiet: true });
  },
  /** Right ⌘ held alone: the start, the end or the giving up of a short command. */
  onVoiceQuick: async (cb: (phase: "down" | "up" | "cancel") => void): Promise<() => void> =>
    isTauriRuntime() ? listenLocal<{ phase: "down" | "up" | "cancel" }>("voice://quick", ({ phase }) => cb(phase)) : () => {},
  /** What a short command means on the screen; null when an agent has to look. Changes nothing. */
  screenQuickPlan: async (intent: QuickIntent): Promise<QuickPlan | { refused: string } | null> =>
    isTauriRuntime() ? invoke("screen_quick_plan", { intent }) : null,
  screenQuickRun: async (id: number): Promise<QuickReport> => invoke("screen_quick_run", { id }),
  /** Whether the browser in front shows this https address now; reads no history and no page text. */
  screenQuickPageMatches: async (expectedUrl: string): Promise<boolean> => invoke("screen_quick_look", { expectedUrl }),
  /** The front window as a list of its controls and texts; null when there is none to read. */
  screenQuickLook: async (): Promise<ScreenLook | null> => (isTauriRuntime() ? invoke("screen_quick_look") : null),
  /** Numbers on the front window; with `id` and `part`, those of one of its six parts. */
  screenQuickNumbers: async (id?: number, part?: number): Promise<QuickNumbers | { none: true; app: string } | null> =>
    isTauriRuntime() ? invoke("screen_quick_numbers", { id, part }) : null,
  screenQuickPick: async (id: number, n: number): Promise<QuickPlan | null> =>
    isTauriRuntime() ? invoke("screen_quick_pick", { id, n }) : null,
  /** Registers the keys that call the bar; rejects, with the old ones still working, when they cannot be had. */
  freefallShortcut: async (keys: Record<string, string>): Promise<void> => {
    if (isTauriRuntime()) await invoke("freefall_shortcut", { keys });
  },
  /** What the person did in the bar since the last time: a BarOrder (JSON) each. */
  freefallOrders: async (): Promise<string[]> => (isTauriRuntime() ? invoke<string[]>("freefall_orders") : []),
  onFreefallOrders: async (cb: () => void): Promise<() => void> =>
    isTauriRuntime() ? listenLocal("freefall://orders", () => cb()) : () => {},
  /** What the bar should show: a BarView (JSON). */
  freefallShow: async (view: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("freefall_show", { view });
  },
  /** Draws over the other applications, instead of what was there; null takes it away. Resolves when the core has it. */
  freefallDraw: async (marks: BarMarks | null): Promise<void> => {
    if (isTauriRuntime()) await invoke("freefall_draw", { marks });
  },
  /** Brings Desk's window in front of the other applications. */
  showDesk: async (): Promise<void> => {
    if (isTauriRuntime()) await invoke("show_desk");
  },
  localGrounderStatus: async (): Promise<LocalGrounderStatus> =>
    isTauriRuntime()
      ? invoke<LocalGrounderStatus>("local_grounder_status")
      : {
          runtime: null,
          available: false,
          activeModel: null,
          installedModels: [],
          recommendedModel: "qwen3-vl:2b",
          recommendedSize: "~1.4 GB",
          pulling: false,
          pullPercent: 0,
          pullStatus: null,
          error: null,
        },
  localGrounderPull: async (model?: string): Promise<LocalGrounderStatus> =>
    isTauriRuntime()
      ? invoke<LocalGrounderStatus>("local_grounder_pull", { model: model ?? null })
      : {
          runtime: "desk",
          available: true,
          activeModel: model ?? "qwen3-vl:2b",
          installedModels: [model ?? "qwen3-vl:2b"],
          recommendedModel: "Qwen3-VL-2B (Desk)",
          recommendedSize: "~1.5 GB",
          pulling: false,
          pullPercent: 100,
          pullStatus: "Gotowy",
          error: null,
        },
  localLlmChat: async (
    history: { role: "user" | "assistant"; text: string }[],
    text: string,
    imagePath?: string | null,
  ): Promise<string> =>
    isTauriRuntime()
      ? invoke<string>("local_llm_chat", {
          history,
          text,
          imagePath: imagePath ?? null,
        })
      : "Wbudowany serwer lokalny Desk działa w aplikacji desktopowej.",
  localGrounderRefine: async (
    imagePath: string,
    target: string,
    width: number,
    height: number,
    model?: string,
  ): Promise<GroundedPoint | null> =>
    isTauriRuntime()
      ? invoke<GroundedPoint | null>("local_grounder_refine", {
          imagePath,
          target,
          width,
          height,
          model: model ?? null,
        })
      : null,
  updateCheck: async (): Promise<UpdateCheckResult> =>
    isTauriRuntime()
      ? invoke<UpdateCheckResult>("update_check")
      : {
          status: "unavailable",
          reason: "Sprawdzanie aktualizacji działa tylko w aplikacji desktopowej Desk.",
          releasesUrl: "https://github.com/knehrybecki/desk2/releases",
        },
  /** An update or restart is about to close Desk: `cb` writes down what works now. */
  onUpdateLeaving: async (cb: () => void): Promise<() => void> => (isTauriRuntime() ? listenLocal<null>("update://leaving", cb) : () => {}),
  onChatHistoryFlush: async (cb: () => void): Promise<() => void> => (isTauriRuntime() ? listenLocal<null>("chat-history://flush", cb) : () => {}),
  updateResumeSave: async (plan: Pick<ResumePlan, "items" | "left" | "leads">): Promise<void> => invoke("update_resume_save", { ...plan }),
  updateResumeCheckpoint: async (plan: Pick<ResumePlan, "items" | "left" | "leads">): Promise<void> =>
    isTauriRuntime() ? invoke("update_resume_checkpoint", { ...plan }) : undefined,
  updateResumePlan: async (): Promise<ResumePlan | null> => (isTauriRuntime() ? invoke("update_resume_plan") : null),
  updateResumeClaim: async (chatId: string): Promise<ResumeItem | null> => invoke("update_resume_claim", { chatId }),
  updateResumeDone: async (version: string, text: string, reason?: "update" | "restart", chat?: string): Promise<void> =>
    invoke("update_resume_done", { version, text, reason: reason ?? null, chat: chat ?? null }),
  updateInstall: async (version: string, onProgress?: (p: UpdateProgress) => void): Promise<void> => {
    const stop = onProgress && isTauriRuntime() ? await listen<UpdateProgress>("update://progress", (ev) => onProgress(ev.payload)) : undefined;
    try {
      await invoke<void>("update_install", { version });
    } finally {
      stop?.();
    }
  },
  // --- chat (chat.rs): headless agent chats streaming `chat://event` ---
  chatStart: async (chatId: string, agent: ChatAgent, cwd: string, model: string | null, effort: string | null, permission: ChatPermission, resume: string | null = null, options?:{disabledMcp?:string[];account?:string;provider?:string;screen?:boolean}): Promise<string | null> => {
    // Outside the four built-in backends the generic ACP kind carries the agent id.
    const builtin = ["claude", "codex", "gemini", "opencode"].includes(agent);
    if (isTauriRuntime()) return invoke<string | null>("chat_start", { chatId, agent: builtin ? agent : "acp", acpAgent: builtin ? null : agent, cwd, model, effort, permission, resume, disabledMcp:options?.disabledMcp??[],account:options?.account??null,provider:options?.provider??null,screen:options?.screen??false });
    chatFixturePerm.set(chatId, permission);
    return null;
  },
  chatMcpLive: (chatId: string, operation?: McpOperation): Promise<McpServer[]> =>
    isTauriRuntime() ? invoke("chat_mcp_live", { chatId, operation: operation ?? null }) : Promise.resolve([]),
  chatShellRun: (chatId: string, cwd: string, command: string): Promise<string> =>
    isTauriRuntime()
      ? invoke<string>("chat_shell_run", { chatId, cwd, command })
      : Promise.reject(new Error("Polecenia powłoki działają tylko w aplikacji desktopowej Desk.")),
  chatShellStop: (runId: string): Promise<boolean> =>
    isTauriRuntime() ? invoke<boolean>("chat_shell_stop", { runId }) : Promise.resolve(false),
  chatHistoryList: (): Promise<import("./chatHistory").ChatHistoryIndexEntry[]> =>
    isTauriRuntime() ? invoke("chat_history_list") : Promise.resolve([]),
  chatHistoryRead: (id: string, opts?: { limit?: number; before?: number }): Promise<import("./chatHistory").ChatHistoryPage | null> =>
    isTauriRuntime() ? invoke("chat_history_read", { id, limit: opts?.limit ?? null, before: opts?.before ?? null }) : Promise.resolve(null),
  chatHistoryWrite: (
    record: import("./chatHistory").StoredConversation,
    opts?: { keepPrefix?: number; baseFirstTurnId?: string; verify?: boolean; onlyIfLonger?: boolean },
  ): Promise<import("./chatHistory").ChatHistoryIndexEntry> =>
    invoke("chat_history_write", {
      record,
      keepPrefix: opts?.keepPrefix ?? null,
      baseFirstTurnId: opts?.baseFirstTurnId ?? null,
      verify: opts?.verify ?? null,
      onlyIfLonger: opts?.onlyIfLonger ?? null,
    }),
  chatHistoryPatchMeta: (
    id: string,
    patch: import("./chatHistory").MetaPatch,
  ): Promise<import("./chatHistory").ChatHistoryIndexEntry | null> =>
    isTauriRuntime() ? invoke("chat_history_patch_meta", { id, patch }) : Promise.resolve(null),
  chatHistoryCopy: (
    fromId: string,
    toId: string,
    toKind: import("./chatHistory").StoredKind,
    patch?: import("./chatHistory").MetaPatch,
  ): Promise<import("./chatHistory").ChatHistoryIndexEntry | null> =>
    isTauriRuntime() ? invoke("chat_history_copy", { fromId, toId, toKind, patch: patch ?? null }) : Promise.resolve(null),
  chatHistoryDelete: (id: string): Promise<boolean> =>
    isTauriRuntime() ? invoke("chat_history_delete", { id }) : Promise.resolve(false),
  chatHistoryStats: (): Promise<import("./chatHistory").ChatHistoryStats | null> =>
    isTauriRuntime() ? invoke("chat_history_stats") : Promise.resolve(null),
  chatHistoryRecover: (
    request: import("./chatHistory").RecoverRequest,
  ): Promise<import("./chatHistory").RecoverResult | null> =>
    isTauriRuntime() ? invoke("chat_history_recover", { request }) : Promise.resolve(null),
  chatHistoryFlushed: (): Promise<void> =>
    isTauriRuntime() ? invoke("chat_history_flushed") : Promise.resolve(),
  chatWarm: async (chatId: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("chat_warm", { chatId });
  },
  /** `owner`: the owner wrote this message. A Manager may start a swarm only while it works on one. */
  chatSend: async (chatId: string, text: string, attachments: ChatAttachment[], botCall?: true, owner?: true, secretIds?: string[]): Promise<void> => {
    if (isTauriRuntime()) await invoke("chat_send", { chatId, text, attachments, ...(botCall && { botCall }), ...(owner && { owner }), ...(secretIds?.length && { secretIds }) });
    else fixtureSend(chatId, text, chatFixturePerm.get(chatId) === "ask");
  },
  /** A message for the running turn (Claude only); `message_taken` with its id (a UUID) tells when it was read. Rejects when the agent cannot take it now. */
  chatSteer: async (chatId: string, id: string, text: string, attachments: ChatAttachment[], botCall?: true, owner?: true): Promise<void> => {
    if (isTauriRuntime()) await invoke("chat_steer", { chatId, id, text, attachments, ...(botCall && { botCall }), ...(owner && { owner }) });
    else throw new Error("No turn is running");
  },
  /** Takes a given message back. False: the agent has read it. */
  chatUnsteer: async (chatId: string, id: string): Promise<boolean> =>
    isTauriRuntime() ? invoke<boolean>("chat_unsteer", { chatId, id }) : false,
  chatInterrupt: async (chatId: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("chat_interrupt", { chatId });
    else fixtureInterrupt(chatId);
  },
  /** False: the change waits for a new process. */
  chatAdjust: async (chatId: string, { model, effort, perm }: { model?: string; effort?: string; perm?: ChatPermission }): Promise<boolean> =>
    isTauriRuntime() ? invoke<boolean>("chat_adjust", { chatId, model: model ?? null, effort: effort ?? null, permission: perm ?? null }) : true,
  /** A title for a conversation with this first message; null when its agent cannot write one. */
  chatTitle: async (agent: string, account: string | undefined, message: string): Promise<string | null> =>
    isTauriRuntime() ? invoke<string | null>("chat_title", { agent, account: account ?? null, message }) : null,
  chatAnswerPermission: async (chatId: string, requestId: string, allow: boolean, always: boolean): Promise<void> => {
    if (isTauriRuntime()) await invoke("chat_answer_permission", { chatId, requestId, allow, always });
    else fixtureAnswer(chatId, allow);
  },
  /** `passes`: what the safety brake then lets through, by question. */
  chatAnswerQuestion: async (chatId: string, requestId: string, answers: Record<string, string>, passes?: Record<string, Passes>): Promise<void> => {
    if (isTauriRuntime()) await invoke("chat_answer_question", { chatId, requestId, answers, passes });
    else fixtureAnswer(chatId, true);
  },
  /** An option of a question is held down right now; false: Desk saw no real press. */
  chatHoldOption: async (chatId: string, requestId: string, question: string, option: string): Promise<boolean> =>
    isTauriRuntime() ? await invoke<boolean>("chat_hold_option", { chatId, requestId, question, option }) : true,
  // --- persistent mode (persistent.rs) and the local worker (local_worker.rs). No demo data in the browser preview. ---
  persistentGet: async (chatId: string): Promise<PersistentStatus> =>
    isTauriRuntime() ? invoke<PersistentStatus>("persistent_get", { chatId }) : { status: "idle" },
  persistentStart: async (chatId: string, r: PersistentStartRequest, cwd: string): Promise<{ kicked: boolean; run: PersistentStatus }> => {
    if (!isTauriRuntime()) throw new Error("Tryb wytrwały działa tylko w aplikacji desktopowej Desk.");
    return invoke("persistent_start", { chatId, objective: r.objective, maxRounds: r.maxRounds ?? null, maxMinutes: r.maxMinutes ?? null, maxErrors: r.maxErrors ?? null, maxAgents: r.maxAgents ?? null, verifyCommand: r.verifyCommand ?? null, verifyTimeout: null, verifyCwd: cwd || null });
  },
  persistentResume: async (chatId: string, maxRounds?: number, maxMinutes?: number): Promise<{ kicked: boolean; run: PersistentStatus }> =>
    invoke("persistent_resume", { chatId, maxRounds: maxRounds ?? null, maxMinutes: maxMinutes ?? null }),
  persistentPause: async (chatId: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("persistent_pause", { chatId });
  },
  persistentConfirmFinish: async (chatId: string, reviewId?: string): Promise<PersistentStatus> =>
    invoke<PersistentStatus>("persistent_confirm_finish", { chatId, verificationReviewId: reviewId ?? null }),
  persistentRejectFinish: async (chatId: string): Promise<PersistentStatus> =>
    invoke<PersistentStatus>("persistent_reject_finish", { chatId }),
  persistentStop: async (chatId: string): Promise<PersistentStatus> => invoke<PersistentStatus>("persistent_stop", { chatId }),
  persistentReset: async (chatId: string): Promise<PersistentStatus> =>
    isTauriRuntime() ? invoke<PersistentStatus>("persistent_reset", { chatId }) : { status: "idle" },
  localWorkerGet: async (): Promise<LocalWorkerInfo> =>
    isTauriRuntime() ? invoke<LocalWorkerInfo>("local_worker_get") : { url: "", model: "", configured: false, calls: 0 },
  localWorkerSet: async (url: string, model: string): Promise<LocalWorkerInfo> => invoke<LocalWorkerInfo>("local_worker_set", { url, model }),
  localWorkerTest: async (): Promise<string> => invoke<string>("local_worker_test"),
  // --- optional terminal transcript viewer (mirror.rs) ---
  mirrorOpen: async (chatId: string): Promise<void> => {
    if (isTauriRuntime()) await mirrorStep(chatId, () => invoke("mirror_open", { chatId }));
  },
  mirrorClose: async (chatId: string): Promise<void> => {
    if (isTauriRuntime()) await mirrorStep(chatId, () => invoke("mirror_close", { chatId }));
  },
  mirrorSend: async (chatId: string, text: string, attachments: string[], reviewPath?: string): Promise<void> => {
    if (isTauriRuntime()) await mirrorReady(chatId);
    if (isTauriRuntime()) await invoke("mirror_send", { chatId, text, attachments, reviewPath });
  },
  mirrorSetMcp: async (chatId: string, name: string, enabled: boolean): Promise<void> => {
    if (isTauriRuntime()) await mirrorReady(chatId);
    if (isTauriRuntime()) await invoke("mirror_set_mcp", { chatId, name, enabled });
  },
  mirrorInterrupt: async (chatId: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("mirror_interrupt", { chatId });
  },
  mirrorAnswer: async (chatId: string, requestId: string, allow: boolean): Promise<void> => {
    if (isTauriRuntime()) await invoke("mirror_answer", { chatId, requestId, allow });
  },
  chatKnownSession: async (chatId: string, agent: string, account: string | undefined): Promise<string | null> =>
    isTauriRuntime() ? invoke<string | null>("chat_known_session", { chatId, agent, account: account ?? null }) : null,
  chatCarrySession: async (path: string, fromAccount: string, toAccount: string, session: string): Promise<boolean> =>
    isTauriRuntime() ? invoke<boolean>("chat_carry_session", { path, fromAccount, toAccount, session }) : false,
  routingLimited: async (agent: string, accountId: string, model: string): Promise<string | null> =>
    isTauriRuntime() ? invoke<string | null>("routing_limited", { agent, accountId, model }) : null,
  chatClose: async (chatId: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("chat_close", { chatId });
    else fixtureStop(chatId);
  },
  /** Subscribes to the normalized chat event stream; returns the unsubscribe function. */
  onChatEvent: async (cb: (e: ChatEvent) => void): Promise<() => void> =>
    isTauriRuntime() ? listenLocal<ChatEvent>("chat://event", cb) : fixtureListen(cb),
  /** What the Claude CLI of this account lists after "/". About a second, no tokens. */
  chatCommands: async (account: string | null): Promise<SlashCommand[]> =>
    isTauriRuntime() ? invoke<SlashCommand[]>("chat_commands", { account }) : fixtureCommands(),
  /** What fills the context of a Claude chat, also before its process starts. No tokens. */
  chatContext: async (chat: { chatId: string; cwd: string; account: string | null; model: string | null; permission: ChatPermission; session: string | null }): Promise<ContextReport> =>
    isTauriRuntime() ? invoke<ContextReport>("chat_context", chat) : fixtureContext(),
  chatDir: async (): Promise<string> => (isTauriRuntime() ? invoke<string>("chat_dir") : "/tmp/desk-chat"),
  tempChatCreate: async (id: string): Promise<{ id: string; cwd: string }> =>
    isTauriRuntime() ? invoke("temp_chat_create", { id }) : { id, cwd: `/tmp/desk-chat-temp/${id}` },
  tempChatKeep: async (id: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("temp_chat_keep", { id });
  },
  tempChatClose: async (id: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("temp_chat_close", { id });
  },
  handoffForSession: async (slug: string): Promise<{ slug: string; projectPath: string; projectName: string; fromChat: string; title: string } | null> =>
    isTauriRuntime() ? invoke("handoff_for_session_cmd", { slug }) : null,
  onFocusSession: async (cb: (ev: { slug: string; projectPath: string; fromChat: string; projectName: string }) => void): Promise<() => void> =>
    isTauriRuntime() ? listen("desk://focus-session", (ev) => cb(ev.payload as { slug: string; projectPath: string; fromChat: string; projectName: string })) : () => {},
  /** A new session, opened anywhere: by hand, by an agent or from the phone. Its slug may have been used before. */
  onSessionOpened: async (cb: (ev: { slug: string; path: string }) => void): Promise<() => void> =>
    isTauriRuntime() ? listen("desk://session-opened", (ev) => cb(ev.payload as { slug: string; path: string })) : () => {},
  /** A session closed by an agent or from the phone, not in this window. */
  onSessionClosed: async (cb: (session: SessionInfo) => void): Promise<() => void> =>
    isTauriRuntime() ? listen("desk://session-closed", (ev) => cb(ev.payload as SessionInfo)) : () => {},
  /** An agent's tool open_screen: the name of a screen (lib/nav.ts). */
  onOpenScreen: async (cb: (screen: string) => void): Promise<() => void> =>
    isTauriRuntime() ? listen("desk://open-screen", (ev) => cb(String(ev.payload))) : () => {},
  onHandoff: async (cb: (ev: { slug: string; projectPath: string; projectName: string; fromChat: string; title: string }) => void): Promise<() => void> =>
    isTauriRuntime() ? listen("desk://handoff", (ev) => cb(ev.payload as { slug: string; projectPath: string; projectName: string; fromChat: string; title: string })) : () => {},
  onProjectsChanged: async (cb: () => void): Promise<() => void> =>
    isTauriRuntime() ? listen("desk://projects-changed", () => cb()) : () => {},
  gitBranches: async (path: string): Promise<string[]> =>
    isTauriRuntime() ? invoke<string[]>("git_branches", { path }) : ["main"],
  gitSwitch: async (path: string, branch: string): Promise<void> =>
    invoke<void>("git_switch", { path, branch }),
  usage: async (agents: string[], fresh = false): Promise<Usage[]> => {
    if (!isTauriRuntime()) {
      return [
        {
          agent: "claude",
          windows: [
            { label: "5h", usedPercent: 42, resetsAt: Math.floor(Date.now() / 1000) + 6120 },
            { label: "7d", usedPercent: 18, resetsAt: Math.floor(Date.now() / 1000) + 259200 },
          ],
        },
        {
          agent: "codex",
          windows: [{ label: "5h", usedPercent: 15, resetsAt: Math.floor(Date.now() / 1000) + 9000 }],
        },
      ];
    }
    return invoke<Usage[]>("usage", fresh ? { agents, fresh } : { agents });
  },

  // --- accounts (accounts.rs) ---
  agentCliCommand: async (
    agent: string,
    opts?: { account?: string; runLogin?: boolean },
  ): Promise<string> =>
    invoke<string>("agent_cli_command", {
      agent,
      ...(opts?.account ? { account: opts.account } : {}),
      ...(opts?.runLogin ? { runLogin: true } : {}),
    }),
  accountsList: async (): Promise<Account[]> =>
    isTauriRuntime() ? invoke<Account[]>("accounts_list") : FALLBACK_ACCOUNTS,
  prepareAccountSwitch: async (path: string, fromAccount: string, toAccount: string, resume?: string): Promise<string | null> =>
    isTauriRuntime() ? invoke<string | null>("prepare_account_switch", { path, fromAccount, toAccount, resume: resume ?? null }) : null,
  accountAdd: async (agent: AccountAgent, name: string): Promise<AddedAccount> =>
    invoke<AddedAccount>("account_add", { agent, name }),
  accountRename: async (id: string, name: string): Promise<void> => invoke<void>("account_rename", { id, name }),
  accountRemove: async (id: string): Promise<string> => invoke<string>("account_remove", { id }),
  accountSetDefault: async (id: string): Promise<void> => invoke<void>("account_set_default", { id }),
  /** `fresh`: ask the providers again instead of taking the answer of the last minutes. */
  accountsUsage: async (agents: string[], fresh = false): Promise<AccountUsage[]> => {
    if (!isTauriRuntime()) {
      const reset = Math.floor(Date.now() / 1000);
      return [
        { accountId: "claude-default", agent: "claude", windows: [{ label: "5h", usedPercent: 74, resetsAt: reset + 6120 }, { label: "7d", usedPercent: 28, resetsAt: reset + 259200 }, { label: "7d", usedPercent: 72, resetsAt: reset + 259200, group: "Fable" }] },
        { accountId: "claude-2", agent: "claude", windows: [{ label: "5h", usedPercent: 12, resetsAt: reset + 11880 }, { label: "7d", usedPercent: 7, resetsAt: reset + 259200 }] },
        { accountId: "codex-default", agent: "codex", windows: [{ label: "5h", usedPercent: 31, resetsAt: reset + 8100 }, { label: "7d", usedPercent: 14, resetsAt: reset + 432000 }] },
        { accountId: "agy-default", agent: "agy", windows: [
          { label: "7d", usedPercent: 55, resetsAt: reset + 345600, group: "Gemini" },
          { label: "5h", usedPercent: 9, resetsAt: reset + 14400, group: "Gemini" },
          { label: "7d", usedPercent: 0, resetsAt: 0, group: "Claude and GPT" },
          { label: "5h", usedPercent: 0, resetsAt: 0, group: "Claude and GPT" },
        ] },
      ];
    }
    return invoke<AccountUsage[]>("accounts_usage", fresh ? { agents, fresh } : { agents });
  },
  /** By session that another one opened: when the newest commit was made in its folder, in unix seconds. */
  childCommits: async (): Promise<Record<string, number>> => (isTauriRuntime() ? invoke<Record<string, number>>("child_commits") : {}),
  /** What Claude in a terminal said about the limit that ended its last turn; null when no limit did. */
  sessionLimit: async (slug: string): Promise<string | null> => (isTauriRuntime() ? invoke<string | null>("session_limit", { slug }) : null),
  skillsMcpSync: async (extraProjects: string[] = []): Promise<SkillsMcpSyncReport> =>
    isTauriRuntime()
      ? invoke<SkillsMcpSyncReport>("skills_mcp_sync", { extraProjects })
      : { mcpServers: 2, skills: 2, targets: ["~/.codex/config.toml", "~/.gemini/settings.json"] },

  // --- remote (remote.rs) ---
  remoteStart: async (): Promise<RemoteInfo> => invoke<RemoteInfo>("remote_start"),
  remoteStop: async (): Promise<void> => invoke<void>("remote_stop"),
  remoteStatus: async (): Promise<RemoteInfo> =>
    isTauriRuntime() ? invoke<RemoteInfo>("remote_status") : FALLBACK_REMOTE,
  remotePairing: async (): Promise<RemotePairing> =>
    isTauriRuntime()
      ? invoke<RemotePairing>("remote_pairing")
      : { payload: "desk1:fixture-pairing-code", expiresAt: Math.floor(Date.now() / 1000) + 300 },
  remoteDevices: async (): Promise<RemoteDevice[]> =>
    isTauriRuntime() ? invoke<RemoteDevice[]>("remote_devices") : FALLBACK_DEVICES,
  remoteRevoke: async (nodeId: string): Promise<boolean> => invoke<boolean>("remote_revoke", { nodeId }),
  remoteSettings: async (): Promise<RemoteSettings> =>
    isTauriRuntime() ? invoke<RemoteSettings>("remote_settings") : { relayUrl: null, cloudflareTunnel: null },
  setRemoteSettings: async (settings: RemoteSettings): Promise<void> => {
    if (isTauriRuntime()) await invoke("set_remote_settings", { settings });
  },
  cloudflaredStatus: async (): Promise<CloudflaredStatus> =>
    isTauriRuntime() ? invoke<CloudflaredStatus>("cloudflared_status") : { state: "notInstalled" },
  cloudflaredStart: async (): Promise<CloudflaredStatus> => invoke<CloudflaredStatus>("cloudflared_start"),
  cloudflaredStop: async (): Promise<CloudflaredStatus> => invoke<CloudflaredStatus>("cloudflared_stop"),

  droppedPaths: async (): Promise<string[]> =>
    isTauriRuntime() ? invoke<string[]>("dropped_paths") : [],
  /** Paths of the files that were copied; empty when something else is on the clipboard. */
  pastedPaths: async (): Promise<string[]> =>
    isTauriRuntime() ? invoke<string[]>("pasted_paths") : [],
  /** Saves an image that has no file (a pasted screenshot) in Desk's own folder. */
  chatKeepImage: (data: string): Promise<string> => invoke<string>("chat_keep_image", { data }),
  createSessionWorktree: async (
    projectPath: string,
    branch: string,
    base?: string,
    agent?: string,
  ): Promise<{ path: string; branch: string; /** The disk it waits for: the session of `agent` opens by itself. */ waiting?: string }> => {
    if (!isTauriRuntime()) {
      throw new Error("Tworzenie worktree wymaga aplikacji desktopowej Desk.");
    }
    return invoke("create_session_worktree", {
      projectPath,
      branch,
      base: base?.trim() ? base.trim() : null,
      agent: agent ?? null,
    });
  },
  // --- workflows (orchestrator.rs) ---
  workflowList: async (): Promise<WorkflowListItem[]> => (isTauriRuntime() ? invoke<WorkflowListItem[]>("workflow_list") : workflowFixtureList()),
  workflowSave: async (workflow: Workflow): Promise<void> => {
    if (isTauriRuntime()) await invoke("workflow_save", { workflow });
    else workflowFixtureSave(workflow);
  },
  /** Deletes the workflow; resolves to the worktree folders that were kept because they hold changes. */
  workflowDelete: async (id: string): Promise<string[]> => {
    if (isTauriRuntime()) return invoke<string[]>("workflow_delete", { id });
    workflowFixtureDelete(id);
    return [];
  },
  workflowRun: async (id: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("workflow_run", { id });
    else workflowFixtureRun(id);
  },
  workflowPause: async (id: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("workflow_pause", { id });
    else workflowFixturePause(id);
  },
  workflowStop: async (id: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("workflow_stop", { id });
    else workflowFixtureStop(id);
  },
  /** Change who does a step; a running step moves to the new agent with the old one's context. */
  workflowReassign: async (id: string, nodeId: string, agent: string, accountId: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("workflow_reassign", { id, nodeId, agent, accountId });
    else workflowFixtureReassign(id, nodeId, agent, accountId);
  },
  /** Full final text of a finished step of the current run (null: none kept). */
  workflowNodeOutput: async (id: string, nodeId: string): Promise<string | null> =>
    isTauriRuntime() ? invoke<string | null>("workflow_node_output", { id, nodeId }) : null,
  managerGateStart: async (id: string, confirmBuildChanges = false): Promise<boolean> => (isTauriRuntime() ? invoke<boolean>("manager_gate_start", { id, confirmBuildChanges }) : false),
  managerGatePreview: async (id: string): Promise<GateChangedFile[]> => (isTauriRuntime() ? invoke<GateChangedFile[]>("manager_gate_preview", { id }) : []),
  managerGateStatus: async (id: string): Promise<GateReport | null> => (isTauriRuntime() ? invoke<GateReport | null>("manager_gate_status", { id }) : null),
  managerGateReset: async (id: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("manager_gate_reset", { id });
  },
  workflowApprove: async (id: string, nodeId: string, decisionId: string, approve: boolean): Promise<void> => {
    if (isTauriRuntime()) await invoke("workflow_approve", { id, nodeId, decisionId, approve });
    else workflowFixtureApprove(id, nodeId, decisionId, approve);
  },
  workflowBusMessages: async (id: string): Promise<AgentBusMessage[]> =>
    isTauriRuntime() ? invoke<AgentBusMessage[]>("workflow_bus_messages", { id }) : workflowFixtureBus(id),
  workflowBusSend: async (id: string, text: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("workflow_bus_send", { id, text });
    else workflowFixtureSend(id, text);
  },
  onWorkflowStatus: (cb: (e: WorkflowStatusEvent) => void): Promise<() => void> =>
    isTauriRuntime() ? listen<WorkflowStatusEvent>(WORKFLOW_STATUS_EVENT, (ev) => cb(ev.payload)) : workflowFixtureOnStatus(cb),
  onWorkflowBus: (cb: (e: WorkflowBusEvent) => void): Promise<() => void> =>
    isTauriRuntime() ? listen<WorkflowBusEvent>(WORKFLOW_BUS_EVENT, (ev) => cb(ev.payload)) : workflowFixtureOnBus(cb),

  // --- custom workflows (flow/) ---
  flowList: async (): Promise<FlowView[]> => (isTauriRuntime() ? invoke<FlowView[]>("flow_list") : flowFixture.list()),
  flowRuns: async (): Promise<FlowRun[]> => (isTauriRuntime() ? invoke<FlowRun[]>("flow_runs") : flowFixture.runs()),
  /** Starts the version the owner saw (`hash`); resolves to the id of the run. */
  flowRun: async (project: string, id: string, hash: string, options: FlowStartOptions = {}): Promise<string> =>
    isTauriRuntime() ? invoke<string>("flow_run", { project, id, hash, options }) : flowFixture.start(id, options),
  /** The run goes on with this version from the next step. */
  flowApply: async (run: string, hash: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("flow_apply", { run, hash });
  },
  flowPause: async (run: string): Promise<void> => (isTauriRuntime() ? invoke("flow_pause", { run }) : flowFixture.pause(run)),
  flowResume: async (run: string): Promise<void> => (isTauriRuntime() ? invoke("flow_resume", { run }) : flowFixture.resume(run)),
  flowStop: async (run: string): Promise<void> => (isTauriRuntime() ? invoke("flow_stop", { run }) : flowFixture.stop(run)),
  /** The owner's words to one session, or to all of them. */
  flowSay: async (run: string, role: string | null, text: string): Promise<void> => (isTauriRuntime() ? invoke("flow_say", { run, role, text }) : flowFixture.say(run, role, text)),
  flowAnswer: async (run: string, question: number, text: string): Promise<void> =>
    isTauriRuntime() ? invoke("flow_answer", { run, question, text }) : flowFixture.answer(run, question, text),
  /** Stops one session; the others go on. `role` is a key of `FlowRun.roles`, here and below. */
  flowStopSession: async (run: string, role: string): Promise<void> => (isTauriRuntime() ? invoke("flow_stop_session", { run, role }) : flowFixture.stopSession(run, role, true)),
  flowResumeSession: async (run: string, role: string): Promise<void> => (isTauriRuntime() ? invoke("flow_resume_session", { run, role }) : flowFixture.stopSession(run, role, false)),
  /** Joins the finished change into the main branch on this computer; `FlowRun.main` tells how it goes. */
  flowMerge: async (run: string): Promise<void> => (isTauriRuntime() ? invoke("flow_merge", { run }) : flowFixture.merge(run, "merged")),
  /** Takes it back, as long as nothing was added to the main branch since. */
  flowUnmerge: async (run: string): Promise<void> => (isTauriRuntime() ? invoke("flow_unmerge", { run }) : flowFixture.merge(run, "undone")),
  /** A repair of a finished change: the run goes on with a new part. */
  flowFix: async (run: string, text: string): Promise<void> => (isTauriRuntime() ? invoke("flow_fix", { run, text }) : flowFixture.fix(run, text)),
  /** The finished change as a unified diff: one file, or all of them. */
  flowDiff: async (run: string, path: string | null): Promise<string> => (isTauriRuntime() ? invoke<string>("flow_diff", { run, path }) : flowFixture.diff(path)),
  /** The last lines of a session's terminal. */
  flowPeek: async (run: string, role: string): Promise<string> => (isTauriRuntime() ? invoke<string>("flow_peek", { run, role }) : flowFixture.peek(role)),
  flowApprovals: async (run: string): Promise<FlowApproval[]> => (isTauriRuntime() ? invoke<FlowApproval[]>("flow_approvals", { run }) : []),
  flowApprove: async (run: string, role: string, requestId: string, allow: boolean): Promise<void> => {
    if (isTauriRuntime()) await invoke("flow_approve", { run, role, requestId, allow });
  },
  /** The session to change a workflow in; resolves to its slug. */
  flowEdit: async (project: string, id: string): Promise<string> => {
    if (!isTauriRuntime()) throw new Error("Zmiana workflow wymaga aplikacji desktopowej Desk.");
    return invoke<string>("flow_edit", { project, id });
  },
  onFlowRun: (cb: (run: FlowRun) => void): Promise<() => void> => (isTauriRuntime() ? listen<FlowRun>(FLOW_RUN_EVENT, (ev) => cb(ev.payload)) : flowFixture.onRun(cb)),
  /** Sets the hour the version with this hash starts at by itself. */
  flowPlan: async (project: string, id: string, hash: string, at: string, daily: boolean): Promise<void> =>
    isTauriRuntime() ? invoke("flow_plan", { project, id, hash, at, daily }) : flowFixture.plan(id, { at, daily }),
  flowUnplan: async (project: string, id: string): Promise<void> => (isTauriRuntime() ? invoke("flow_unplan", { project, id }) : flowFixture.plan(id, null)),
  onFlowPlan: (cb: () => void): Promise<() => void> => (isTauriRuntime() ? listen(FLOW_PLAN_EVENT, () => cb()) : flowFixture.onPlan(cb)),
  onFlowDraft: (cb: (e: FlowDraftEvent) => void): Promise<() => void> =>
    isTauriRuntime() ? listen<FlowDraftEvent>(FLOW_DRAFT_EVENT, (ev) => cb(ev.payload)) : flowFixture.onDraft(cb),

  // --- artifacts (artifacts/) ---
  artifactList: async (): Promise<Artifact[]> => (isTauriRuntime() ? invoke<Artifact[]>("artifact_list") : artifactFixture.list()),
  /** A picture among the artifacts, no wider than `width`, as an address of an image. */
  pictureView: async (id: string, version: number, width: number): Promise<string> =>
    isTauriRuntime() ? invoke<string>("picture_view", { id, version, width }) : artifactFixture.picture(id),
  /** Copies it into the folder `root` and answers with its place there. It never replaces a file. */
  pictureSave: async (id: string, version: number, root: string): Promise<string> =>
    isTauriRuntime() ? invoke<string>("picture_save", { id, version, root }) : "obrazki/obrazek.png",
  /** What the owner thinks of the version they saw; null takes it back. Refused when there is a newer one. */
  artifactDecide: async (id: string, version: number, verdict: ArtifactVerdict | null, note: string): Promise<Artifact> =>
    isTauriRuntime() ? invoke<Artifact>("artifact_decide", { id, version, verdict, note }) : artifactFixture.decide(id, verdict, note),
  /** Saves an older version again, as the newest one. */
  artifactRestore: async (id: string, version: number): Promise<Artifact> =>
    isTauriRuntime() ? invoke<Artifact>("artifact_restore", { id, version }) : artifactFixture.restore(id, version),
  onArtifact: (cb: (e: ArtifactEvent) => void): Promise<() => void> =>
    isTauriRuntime() ? listen<ArtifactEvent>(ARTIFACT_EVENT, (ev) => cb(ev.payload)) : artifactFixture.onChange(cb),

  // --- automations (automations.rs) ---
  automationsChannels: async (): Promise<AutomationChannelsStatus> => isTauriRuntime()
    ? invoke("automations_channels") : { settings: { smtp: null, grokModel: "" }, smtpReady: false, grokReady: false, hosts: [] },
  automationsChannelsSave: (input: AutomationChannelsInput): Promise<AutomationChannelsStatus> => invoke("automations_channels_save", { input }),
  automationsTestEmail: (to: string): Promise<void> => invoke("automations_test_email", { to }),
  automationsList: async (): Promise<Bot[]> => (isTauriRuntime() ? invoke<Bot[]>("automations_list") : FALLBACK_BOTS),
  automationsCreate: async (spec: BotSpec): Promise<Bot> => invoke<Bot>("automations_create", { spec }),
  automationsUpdate: async (id: string, spec: BotSpec): Promise<Bot> => invoke<Bot>("automations_update", { id, spec }),
  automationsDelete: async (id: string): Promise<void> => invoke<void>("automations_delete", { id }),
  automationsPause: async (id: string, paused: boolean): Promise<Bot> => invoke<Bot>("automations_pause", { id, paused }),
  /** `run`: again after that run, with the things that had woken it. */
  automationsRunNow: async (id: string, run?: string): Promise<void> => {
    if (isTauriRuntime()) await invoke<void>("automations_run_now", { id, run: run ?? null });
  },
  /** Wakes a bot now with what waits for it; `sample`: a try on the newest file. */
  automationsWake: async (id: string, sample = false): Promise<void> => invoke<void>("automations_wake", { id, sample }),
  /** The sources of all bots are read now, also those that wait after an error. */
  automationsLook: async (): Promise<void> => invoke<void>("automations_look"),
  /** How often the files of the last week would have woken a bot. */
  automationsWeek: async (folder: string, glob: string, added: boolean): Promise<number> => invoke<number>("automations_week", { folder, glob, added }),
  automationsRuns: async (id: string): Promise<BotRun[]> =>
    isTauriRuntime() ? invoke<BotRun[]>("automations_runs", { id }) : FALLBACK_RUNS.filter((r) => r.botId === id),
  automationsMemory: async (id: string): Promise<string> =>
    isTauriRuntime() ? invoke<string>("automations_memory", { id }) : "",
  automationsSaveMemory: async (id: string, memory: string): Promise<void> => {
    if (isTauriRuntime()) await invoke<void>("automations_save_memory", { id, memory });
  },
  automationsWorkspace: async (id: string): Promise<string> =>
    isTauriRuntime() ? invoke<string>("automations_workspace", { id }) : `/Users/adam/Library/Application Support/desk/automations/${id}/workspace`,
  automationsWebhook: async (id: string): Promise<{ url: string; secret: string }> => invoke("automations_webhook", { id }),
  automationsTemplates: async (): Promise<BotTemplate[]> =>
    isTauriRuntime() ? invoke<BotTemplate[]>("automations_templates") : [],
  onAutomationsRun: (cb: (run: BotRun) => void): Promise<() => void> =>
    isTauriRuntime() ? listenLocal<BotRun>(AUTOMATIONS_RUN_EVENT, cb) : Promise.resolve(() => {}),
  onAutomationsChanged: (cb: () => void): Promise<() => void> =>
    isTauriRuntime() ? listenLocal<unknown>("automations://changed", () => cb()) : Promise.resolve(() => {}),

  // --- docker (docker.rs, docker_hosts.rs); `host` is the id of a saved server, without it: this computer ---
  dockerHostsList: async (): Promise<DockerHost[]> =>
    isTauriRuntime() ? invoke<DockerHost[]>("docker_hosts_list") : [...fallbackDockerHosts],
  dockerHostSave: async (id: string | null, name: string, url: string): Promise<DockerHost> => {
    if (isTauriRuntime()) return invoke<DockerHost>("docker_host_save", { id, name, url });
    const host = { id: id ?? `demo-${Date.now()}`, name, url };
    fallbackDockerRemote.delete(host.id);
    fallbackDockerHosts = id ? fallbackDockerHosts.map((h) => (h.id === id ? host : h)) : [...fallbackDockerHosts, host];
    return host;
  },
  dockerHostRemove: async (id: string): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("docker_host_remove", { id });
      return;
    }
    fallbackDockerHosts = fallbackDockerHosts.filter((h) => h.id !== id);
  },
  /** Connects to an address, saved or not yet; `null` is this computer. */
  dockerHostCheck: async (url: string | null): Promise<DockerHostCheck> => {
    if (isTauriRuntime()) return invoke<DockerHostCheck>("docker_host_check", { url });
    if (url?.includes("192.0.2.30")) throw { kind: "noAnswer" } satisfies DockerError;
    const shown = fallbackDocker(fallbackDockerHosts.find((h) => h.url === url)?.id);
    return { version: "28.3.2", containers: shown.groups.flatMap((g) => g.containers).length };
  },
  dockerSnapshot: async (host: string | null = null): Promise<DockerSnapshot> =>
    isTauriRuntime() ? invoke<DockerSnapshot>("docker_snapshot", { host }) : structuredClone(fallbackDocker(host)),
  dockerStartContainer: async (id: string, host: string | null = null): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("docker_start_container", { host, id });
      return;
    }
    for (const g of fallbackDocker(host).groups) {
      const c = g.containers.find((x) => x.id === id);
      if (c) {
        c.state = "running";
        c.status = "Up just now (healthy)";
        c.health = "healthy";
        c.cpuPercent = 2.4;
        c.memUsedBytes = 128 * 1024 * 1024;
        c.memUsage = "128MiB / 12GiB";
      }
    }
  },
  dockerStopContainer: async (id: string, host: string | null = null): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("docker_stop_container", { host, id });
      return;
    }
    for (const g of fallbackDocker(host).groups) {
      const c = g.containers.find((x) => x.id === id);
      if (c) {
        c.state = "exited";
        c.status = "Exited (0) just now";
        c.health = "none";
        c.cpuPercent = 0;
        c.memUsedBytes = null;
        c.memUsage = null;
      }
    }
  },
  dockerRestartContainer: async (id: string, host: string | null = null): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("docker_restart_container", { host, id });
      return;
    }
    for (const g of fallbackDocker(host).groups) {
      const c = g.containers.find((x) => x.id === id);
      if (c) {
        c.state = "running";
        c.status = "Up just now (healthy)";
        c.health = "healthy";
      }
    }
  },
  dockerRemoveContainer: async (id: string, host: string | null = null): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("docker_remove_container", { host, id });
      return;
    }
    for (const g of fallbackDocker(host).groups) {
      g.containers = g.containers.filter((x) => x.id !== id);
    }
  },
  /** Which of these folders have a compose file. */
  dockerComposeDirs: async (paths: string[]): Promise<string[]> =>
    isTauriRuntime() ? invoke<string[]>("docker_compose_dirs", { paths }) : paths,
  dockerComposeUp: async (projectDir: string, projectName?: string, configFiles?: string[]): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("docker_compose_up", {
        projectDir,
        projectName: projectName ?? null,
        configFiles: configFiles ?? null,
      });
      return;
    }
    const g = FALLBACK_DOCKER.groups.find((x) =>
      projectName ? x.name === projectName : x.projectDir === projectDir,
    );
    if (g) {
      for (const c of g.containers) {
        c.state = "running";
        c.status = "Up just now (healthy)";
        c.health = "healthy";
      }
    }
  },
  dockerComposeDown: async (projectDir: string, projectName?: string, configFiles?: string[]): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("docker_compose_down", {
        projectDir,
        projectName: projectName ?? null,
        configFiles: configFiles ?? null,
      });
      return;
    }
    const g = FALLBACK_DOCKER.groups.find((x) =>
      projectName ? x.name === projectName : x.projectDir === projectDir,
    );
    if (g) {
      for (const c of g.containers) {
        c.state = "exited";
        c.status = "Exited (0) just now";
        c.health = "none";
        c.cpuPercent = 0;
        c.memUsedBytes = null;
        c.memUsage = null;
      }
    }
  },
  dockerContainerLogs: async (id: string, tail = 200, host: string | null = null): Promise<string[]> =>
    isTauriRuntime()
      ? invoke<string[]>("docker_container_logs", { host, id, tail })
      : (FALLBACK_DOCKER_LOGS[id] ?? ["INFO container ready to serve traffic"]).slice(-tail),
  dockerLogsFollow: async (id: string, tail: number, onLine: (line: string) => void, host: string | null = null): Promise<number> => {
    if (isTauriRuntime()) {
      const channel = new Channel<string>();
      channel.onmessage = onLine;
      return invoke<number>("docker_logs_follow", { host, id, tail, onLine: channel });
    }
    const streamId = ++fallbackDockerStreams;
    const initial = (FALLBACK_DOCKER_LOGS[id] ?? ["INFO container ready to serve traffic"]).slice(-tail);
    for (const line of initial) onLine(line);
    const timer = window.setInterval(() => {
      const now = new Date();
      const ts = [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
      onLine(`${ts} INFO heartbeat ok`);
    }, 2500);
    fallbackDockerTimers.set(streamId, timer);
    return streamId;
  },
  dockerLogsStop: async (streamId: number): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("docker_logs_stop", { streamId });
      return;
    }
    const timer = fallbackDockerTimers.get(streamId);
    if (timer !== undefined) {
      window.clearInterval(timer);
      fallbackDockerTimers.delete(streamId);
    }
  },
  dockerSetAgentAccess: async (project: string, access: DockerAgentAccess): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("docker_set_agent_access", { project, access });
      return;
    }
    const g = FALLBACK_DOCKER.groups.find((x) => x.name === project);
    if (g) g.agentAccess = access;
  },

  // --- review (review.rs) ---
  reviewStatus: async (path: string): Promise<ReviewRepoStatus> =>
    isTauriRuntime()
      ? invoke<ReviewRepoStatus>("review_status", { path })
      : { ...FALLBACK_REVIEW_STATUS, files: FALLBACK_REVIEW_STATUS.files.map((f) => ({ ...f })) },
  reviewDiff: async (path: string, staged: boolean, file: string | null = null): Promise<DiffFile[]> => {
    if (isTauriRuntime()) return invoke<DiffFile[]>("review_diff", { path, staged, file });
    const list = staged ? FALLBACK_DIFFS_STAGED : FALLBACK_DIFFS_UNSTAGED;
    return file ? list.filter((d) => d.path === file) : list;
  },
  /** What a branch made in the cloud changes, read without switching to it. */
  reviewBranchDiff: async (path: string, branch: string): Promise<DiffFile[]> =>
    isTauriRuntime() ? invoke<DiffFile[]>("review_diff", { path, staged: false, file: null, branch }) : FALLBACK_DIFFS_UNSTAGED,
  reviewStagePath: async (path: string, file: string): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("review_stage_path", { path, file });
      return;
    }
    const f = FALLBACK_REVIEW_STATUS.files.find((x) => x.path === file);
    if (f) {
      f.staged = true;
      f.unstaged = false;
      f.untracked = false;
      if (f.flag === "?") {
        f.flag = "A";
        f.state = "added";
      }
    }
  },
  reviewUnstagePath: async (path: string, file: string): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("review_unstage_path", { path, file });
      return;
    }
    const f = FALLBACK_REVIEW_STATUS.files.find((x) => x.path === file);
    if (f) {
      f.staged = false;
      f.unstaged = true;
    }
  },
  reviewStageHunk: async (path: string, file: string, hunk: DiffHunk, line?: number): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("review_stage_hunk", { path, file, hunk, line });
      return;
    }
    const f = FALLBACK_REVIEW_STATUS.files.find((x) => x.path === file);
    if (f) f.staged = true;
  },
  reviewDiscardPath: async (path: string, file: string): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("review_discard_path", { path, file });
      return;
    }
    const f = FALLBACK_REVIEW_STATUS.files.find((x) => x.path === file);
    if (f && !f.untracked) {
      f.unstaged = false;
      if (!f.staged) FALLBACK_REVIEW_STATUS.files = FALLBACK_REVIEW_STATUS.files.filter((x) => x.path !== file);
    }
  },
  reviewCommit: async (path: string, message: string): Promise<string> => {
    if (isTauriRuntime()) return invoke<string>("review_commit", { path, message });
    const hash = Math.random().toString(16).slice(2, 9);
    FALLBACK_COMMITS.unshift({
      hash: `${hash}0000`,
      shortHash: hash,
      authorName: "Adam",
      authorEmail: "adam@example.com",
      date: new Date().toISOString(),
      subject: message.trim().split("\n")[0] ?? message,
      body: "",
    });
    FALLBACK_REVIEW_STATUS.files = FALLBACK_REVIEW_STATUS.files.filter((f) => !f.staged);
    return hash;
  },
  reviewUntrackedDiff: (path: string, file: string): Promise<DiffFile | null> =>
    isTauriRuntime() ? invoke("review_untracked_diff", { path, file }) : Promise.resolve(null),
  reviewGraph: async (path: string, limit = 200, all = false): Promise<GraphCommit[]> =>
    isTauriRuntime()
      ? invoke<GraphCommit[]>("review_graph", { path, limit, all })
      : FALLBACK_COMMITS.map((commit, i, list) => ({ commit, parents: list[i + 1] ? [list[i + 1].hash] : [], refs: i ? "" : "HEAD -> feat/webhook-retry" })),
  /** What one commit changed. Without `file` the files come without their lines. */
  reviewCommitDiff: async (path: string, hash: string, file: string | null = null): Promise<CommitDiff> =>
    isTauriRuntime()
      ? invoke<CommitDiff>("review_commit_diff", { path, hash, file })
      : { body: "", files: FALLBACK_DIFFS_UNSTAGED.filter((d) => !file || d.path === file).map((d) => (file ? d : { ...d, hunks: [] })) },
  reviewUndo: (path: string, perform: boolean): Promise<boolean> =>
    isTauriRuntime() ? invoke("review_undo", { path, perform }) : Promise.resolve(false),
  reviewListCommits: async (path: string, limit = 40): Promise<CommitInfo[]> =>
    isTauriRuntime() ? invoke<CommitInfo[]>("review_list_commits", { path, limit }) : FALLBACK_COMMITS.slice(0, limit),
  reviewListPrs: async (path: string): Promise<PullRequest[]> =>
    isTauriRuntime() ? invoke<PullRequest[]>("review_list_prs", { path }) : [...FALLBACK_PRS],
  reviewCreatePr: async (
    path: string,
    title: string,
    body: string,
    base: string | null = null,
    draft = false,
  ): Promise<string> => {
    if (isTauriRuntime()) return invoke<string>("review_create_pr", { path, title, body, base, draft });
    const num = (FALLBACK_PRS[0]?.number ?? 219) + 1;
    const url = `https://github.com/adam/acme-crm/pull/${num}`;
    FALLBACK_PRS.unshift({
      number: num,
      title,
      headRefName: FALLBACK_REVIEW_STATUS.branch ?? "main",
      author: { login: "adam", name: "Adam", isBot: false },
      isDraft: draft,
      reviewDecision: null,
      statusCheckRollup: [],
      url,
    });
    return url;
  },
  reviewPrChecks: async (path: string, pr: number | null = null): Promise<PrCheck[]> =>
    isTauriRuntime() ? invoke<PrCheck[]>("review_pr_checks", { path, pr }) : FALLBACK_CHECKS,
  reviewPrDiff: async (path: string, pr: number): Promise<DiffFile[]> =>
    isTauriRuntime() ? invoke<DiffFile[]>("review_pr_diff", { path, pr }) : FALLBACK_DIFFS_UNSTAGED,
  reviewListWorkflows: async (path: string): Promise<GhWorkflow[]> =>
    isTauriRuntime() ? invoke<GhWorkflow[]>("review_list_workflows", { path }) : [],
  reviewListRuns: async (path: string, limit = 20): Promise<GhWorkflowRun[]> =>
    isTauriRuntime() ? invoke<GhWorkflowRun[]>("review_list_runs", { path, limit }) : [],
  reviewDispatchWorkflow: async (path: string, workflow: string, refName: string | null = null): Promise<void> => {
    if (isTauriRuntime()) await invoke<void>("review_dispatch_workflow", { path, workflow, refName });
  },
  reviewRerunWorkflow: async (path: string, runId: number, failedOnly = false): Promise<void> => {
    if (isTauriRuntime()) await invoke<void>("review_rerun_workflow", { path, runId, failedOnly });
  },

  // --- failed tests go back to the agent (ci_return) ---
  ciReturnView: async (path: string): Promise<CiReturnView | null> =>
    isTauriRuntime() ? invoke<CiReturnView>("ci_return_view", { path }) : null,
  ciReturnSet: async (path: string, on: boolean): Promise<void> => {
    if (isTauriRuntime()) await invoke<void>("ci_return_set", { path, on });
  },
  ciReturnStop: async (path: string, stop: boolean): Promise<void> => {
    if (isTauriRuntime()) await invoke<void>("ci_return_stop", { path, stop });
  },

  // --- Frontend screen checker (front/) ---
  frontDetect: async (cwd: string): Promise<FrontProject[]> =>
    isTauriRuntime() ? invoke<FrontProject[]>("front_detect", { cwd }) : [],
  frontState: async (cwd: string, dir?: string | null): Promise<FrontStateEnvelope | null> =>
    isTauriRuntime() ? invoke<FrontStateEnvelope | null>("front_state", { cwd, dir: dir ?? null }) : null,
  frontAllow: async (cwd: string, dir?: string | null, startRun = true): Promise<FrontStateEnvelope | null> =>
    isTauriRuntime()
      ? invoke<FrontStateEnvelope>("front_allow", { cwd, dir: dir ?? null, startRun })
      : null,
  frontRun: async (
    cwd: string,
    scope: FrontRun["scope"],
    dir?: string | null,
    changedFiles?: string[] | null,
  ): Promise<FrontStateEnvelope | null> =>
    isTauriRuntime()
      ? invoke<FrontStateEnvelope>("front_run", {
          cwd,
          dir: dir ?? null,
          scope,
          changedFiles: changedFiles ?? null,
        })
      : null,
  frontStop: async (cwd: string, dir?: string | null): Promise<boolean> =>
    isTauriRuntime() ? invoke<boolean>("front_stop", { cwd, dir: dir ?? null }) : false,
  frontKeep: async (
    cwd: string,
    problemId: string,
    kept: boolean,
    dir?: string | null,
  ): Promise<FrontStateEnvelope | null> =>
    isTauriRuntime()
      ? invoke<FrontStateEnvelope>("front_keep", { cwd, dir: dir ?? null, problemId, kept })
      : null,
  frontShot: async (
    cwd: string,
    name: string,
    thumb = false,
    dir?: string | null,
  ): Promise<string | null> =>
    isTauriRuntime()
      ? invoke<string>("front_shot", { cwd, dir: dir ?? null, name, thumb })
      : null,
  frontFix: async (
    cwd: string,
    problemIds: string[],
    dir?: string | null,
  ): Promise<FrontFixResult | null> =>
    isTauriRuntime()
      ? invoke<FrontFixResult>("front_fix", { cwd, dir: dir ?? null, problemIds })
      : null,
  frontFixStart: async (cwd: string, dir?: string | null): Promise<FrontFixResult | null> =>
    isTauriRuntime() ? invoke<FrontFixResult>("front_fix_start", { cwd, dir: dir ?? null }) : null,
  frontPrepareMocks: async (cwd: string, dir?: string | null): Promise<FrontFixResult | null> =>
    isTauriRuntime()
      ? invoke<FrontFixResult>("front_prepare_mocks", { cwd, dir: dir ?? null })
      : null,
  onFrontEvent: async (cb: (batch: FrontEventBatch) => void): Promise<() => void> => {
    if (!isTauriRuntime()) return () => {};
    return listen<FrontEventBatch>(FRONT_EVENT, (ev) => cb(ev.payload));
  },

  // --- Rejected ideas list (rejected.rs) ---
  rejectedList: async (project?: string | null, chat?: string | null): Promise<RejectedIdea[]> =>
    isTauriRuntime() ? invoke<RejectedIdea[]>("rejected_list", { project: project ?? null, chat: chat ?? null }) : [],
  rejectedAdd: async (
    project: string,
    source: RejectedSource,
    subject: string,
    text: string,
    chat?: string | null,
  ): Promise<RejectedIdea | null> =>
    isTauriRuntime()
      ? invoke<RejectedIdea | null>("rejected_add", { project, chat: chat ?? null, source, subject, text })
      : null,
  rejectedRemove: async (id: string): Promise<boolean> =>
    isTauriRuntime() ? invoke<boolean>("rejected_remove", { id }) : false,
  onRejectedChanged: async (cb: () => void): Promise<() => void> => {
    if (!isTauriRuntime()) return () => {};
    return listen<void>(REJECTED_CHANGED_EVENT, () => cb());
  },

  // --- Shared memory of a project (project_memory.rs). Null: the folder is no project ---
  projectMemoryView: async (folder: string): Promise<ProjectMemory | null> =>
    isTauriRuntime() ? invoke<ProjectMemory | null>("project_memory_view", { folder }) : null,
  projectMemoryCheck: async (folder: string, draft: MemoryDraft): Promise<MemoryCheck | null> =>
    isTauriRuntime() ? invoke<MemoryCheck | null>("project_memory_check", { folder, draft }) : null,
  projectMemorySave: async (folder: string, draft: MemoryDraft): Promise<ProjectMemory | null> =>
    isTauriRuntime() ? invoke<ProjectMemory | null>("project_memory_save", { folder, draft }) : null,
  projectMemoryRemove: async (folder: string, id: string): Promise<ProjectMemory | null> =>
    isTauriRuntime() ? invoke<ProjectMemory | null>("project_memory_remove", { folder, id }) : null,
  projectMemoryReject: async (folder: string, id: string): Promise<ProjectMemory | null> =>
    isTauriRuntime() ? invoke<ProjectMemory | null>("project_memory_reject", { folder, id }) : null,
  projectMemoryUndo: async (folder: string): Promise<ProjectMemory | null> =>
    isTauriRuntime() ? invoke<ProjectMemory | null>("project_memory_undo", { folder }) : null,
  projectMemoryEnable: async (folder: string, on: boolean): Promise<ProjectMemory | null> =>
    isTauriRuntime() ? invoke<ProjectMemory | null>("project_memory_enable", { folder, on }) : null,
  /** Into the queue. Returns how many were new. */
  projectMemorySuggest: async (folder: string, texts: string[], owner: boolean, source: string): Promise<number> =>
    isTauriRuntime() ? invoke<number>("project_memory_suggest", { folder, texts, owner, source }) : 0,
  projectMemoryImport: async (old: Record<string, unknown>): Promise<void> => {
    if (isTauriRuntime()) await invoke<void>("project_memory_import", { old });
  },
  onProjectMemoryChanged: async (cb: () => void): Promise<() => void> => {
    if (!isTauriRuntime()) return () => {};
    return listen<void>(PROJECT_MEMORY_EVENT, () => cb());
  },

  // --- servers (servers.rs) ---
  serversLoad: async (): Promise<ServerInventory> =>
    isTauriRuntime() ? invoke<ServerInventory>("servers_load") : cloneServerInventory(FALLBACK_SERVERS),
  serversScanSsh: async (): Promise<ServerInventory> =>
    isTauriRuntime() ? invoke<ServerInventory>("servers_scan_ssh") : cloneServerInventory(FALLBACK_SERVERS),
  serversSave: async (inventory: ServerInventory): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("servers_save", { inventory });
      return;
    }
    FALLBACK_SERVERS = cloneServerInventory(inventory);
  },
  serversMapPrompt: async (alias: string): Promise<MapPrompt> => {
    if (isTauriRuntime()) return invoke<MapPrompt>("servers_map_prompt", { alias });
    const host = FALLBACK_SERVERS.hosts.find((h) => h.alias === alias);
    if (!host) throw new Error(`servers: unknown host ${alias}`);
    if (!isSafeFixtureAlias(alias)) throw new Error(`servers: unsafe host alias ${alias}`);
    const cwd = "/tmp/desk-server-maps";
    const resultPath = `${cwd}/${alias}.json`;
    fallbackServerMaps.set(alias, [
      { name: "node_exporter", port: 9100, kind: "other", deployPath: null },
    ]);
    return {
      prompt: `Zmapuj usługi działające na serwerze ${alias} (${host.hostName ?? alias}) używając tylko poleceń odczytu przez SSH i zapisz wynik JSON do ${resultPath}.`,
      resultPath,
      cwd,
    };
  },
  serversMapResult: async (alias: string): Promise<ServerInventory | null> => {
    if (isTauriRuntime()) return invoke<ServerInventory | null>("servers_map_result", { alias });
    if (!isSafeFixtureAlias(alias)) throw new Error(`servers: unsafe host alias ${alias}`);
    const found = fallbackServerMaps.get(alias);
    if (!found) return null;
    const host = FALLBACK_SERVERS.hosts.find((h) => h.alias === alias);
    if (!host) throw new Error(`servers: unknown host ${alias}`);
    const merged = [...host.services];
    for (const svc of found) {
      if (!merged.some((x) => x.name === svc.name && x.port === svc.port)) {
        merged.push({ ...svc });
      }
    }
    host.services = merged;
    fallbackServerMaps.delete(alias);
    return cloneServerInventory(FALLBACK_SERVERS);
  },

  // --- voice (voice.rs) ---
  /** The answer: the number of the recording, `captureId` in the events about it. */
  voiceStart: async (opts?: VoiceStartOptions): Promise<number | null> => {
    if (isTauriRuntime()) {
      return await invoke<number>(
        "voice_start",
        opts
          ? {
              language: opts.language ?? null,
              modelId: opts.modelId ?? null,
              wakeWord: opts.wakeWord ?? null,
              owner: opts.owner ?? null,
              provider: opts.provider ?? null,
            }
          : undefined,
      );
    }
    voiceFixtureStart(opts);
    return null;
  },
  /** Without `which` it stops whoever listens. */
  voiceStop: async (which?: VoiceStopOptions): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("voice_stop", { ...which });
      return;
    }
    voiceFixtureStop();
  },
  voiceModelStatus: async (): Promise<VoiceModelStatus> =>
    isTauriRuntime() ? invoke<VoiceModelStatus>("voice_model_status") : voiceFixtureModelStatus(),
  voiceModelDownload: async (modelId: string): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("voice_model_download", { modelId });
      return;
    }
    voiceFixtureModelDownload(modelId);
  },
  voiceModelCancel: async (modelId?: string): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("voice_model_cancel", modelId !== undefined ? { modelId } : undefined);
      return;
    }
    voiceFixtureModelCancel(modelId);
  },
  voiceRemoveLegacyModels: async (): Promise<number> =>
    isTauriRuntime() ? invoke<number>("voice_remove_legacy_models") : 0,
  voiceRetryLast: async (): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("voice_retry_last");
    }
  },
  dictationWordsGet: async (): Promise<import("./dictationWords").UserWordsStore> =>
    isTauriRuntime()
      ? invoke<import("./dictationWords").UserWordsStore>("dictation_words_get")
      : (await import("./dictationWords")).emptyUserWordsStore(),
  dictationWordsAdd: async (
    heard: string,
    word: string,
  ): Promise<import("./dictationWords").UserWordsStore> =>
    isTauriRuntime()
      ? invoke<import("./dictationWords").UserWordsStore>("dictation_words_add", { heard, word })
      : (await import("./dictationWords")).emptyUserWordsStore(),
  dictationWordsUpdate: async (
    id: string,
    heard: string,
    word: string,
  ): Promise<import("./dictationWords").UserWordsStore> =>
    isTauriRuntime()
      ? invoke<import("./dictationWords").UserWordsStore>("dictation_words_update", { id, heard, word })
      : (await import("./dictationWords")).emptyUserWordsStore(),
  dictationWordsDelete: async (
    id: string,
    forceBlock = false,
  ): Promise<import("./dictationWords").UserWordsStore> =>
    isTauriRuntime()
      ? invoke<import("./dictationWords").UserWordsStore>("dictation_words_delete", { id, forceBlock })
      : (await import("./dictationWords")).emptyUserWordsStore(),
  dictationWordsSetLearning: async (
    enabled: boolean,
  ): Promise<import("./dictationWords").UserWordsStore> =>
    isTauriRuntime()
      ? invoke<import("./dictationWords").UserWordsStore>("dictation_words_set_learning", { enabled })
      : { ...(await import("./dictationWords")).emptyUserWordsStore(), learnFromEdits: enabled },
  dictationWordsPromoteCandidate: async (
    id: string,
  ): Promise<import("./dictationWords").UserWordsStore> =>
    isTauriRuntime()
      ? invoke<import("./dictationWords").UserWordsStore>("dictation_words_promote_candidate", { id })
      : (await import("./dictationWords")).emptyUserWordsStore(),
  dictationWordsRejectCandidate: async (
    id: string,
  ): Promise<import("./dictationWords").UserWordsStore> =>
    isTauriRuntime()
      ? invoke<import("./dictationWords").UserWordsStore>("dictation_words_reject_candidate", { id })
      : (await import("./dictationWords")).emptyUserWordsStore(),
  dictationWordsClearBlacklist: async (): Promise<import("./dictationWords").UserWordsStore> =>
    isTauriRuntime()
      ? invoke<import("./dictationWords").UserWordsStore>("dictation_words_clear_blacklist")
      : (await import("./dictationWords")).emptyUserWordsStore(),
  dictationWordsObserveEdit: async (
    dictated: string,
    edited: string,
    isPassword = false,
    isCodeOrShell = false,
  ): Promise<import("./dictationWords").LearnOutcome> =>
    isTauriRuntime()
      ? invoke<import("./dictationWords").LearnOutcome>("dictation_words_observe_edit", {
          dictated,
          edited,
          isPassword,
          isCodeOrShell,
        })
      : { learned: [], pending: [], rejectedReasons: [] },
  voiceOpenMicSettings: async (sound: boolean): Promise<void> => {
    if (isTauriRuntime()) await invoke("voice_open_mic_settings", { sound });
  },
  voiceShortcut: async (): Promise<VoiceShortcut> =>
    isTauriRuntime() ? invoke<VoiceShortcut>("voice_shortcut") : voiceFixtureShortcut(),
  voiceSetShortcut: async (shortcut: string): Promise<VoiceShortcut> =>
    isTauriRuntime() ? invoke<VoiceShortcut>("voice_set_shortcut", { shortcut }) : voiceFixtureSetShortcut(shortcut),
  voiceEngineStatus: async (): Promise<VoiceLiveEngineStatus> =>
    isTauriRuntime() ? invoke<VoiceLiveEngineStatus>("voice_engine_status") : voiceFixtureEngineStatus(),
  callVoiceStatus: async (refresh = false): Promise<CallVoiceStatus> =>
    isTauriRuntime()
      ? invoke<CallVoiceStatus>("call_voice_status", { refresh })
      : {
          choice: "auto",
          consent: "",
          effective: "local",
          reason: "codex_missing",
          needsConsent: false,
          codexReady: false,
        },
  callVoiceTimings: async (): Promise<CallTimingEntry[]> =>
    isTauriRuntime() ? invoke<CallTimingEntry[]>("call_voice_timings") : [],
  voiceEngineSet: async (choice: string): Promise<VoiceLiveEngineStatus> =>
    isTauriRuntime() ? invoke<VoiceLiveEngineStatus>("voice_engine_set", { choice }) : voiceFixtureEngineSet(choice),
  voiceEngineSetKey: async (provider: string, key: string): Promise<VoiceLiveEngineStatus> =>
    isTauriRuntime() ? invoke<VoiceLiveEngineStatus>("voice_engine_set_key", { provider, key }) : voiceFixtureEngineSetKey(provider, key),
  voiceEngineClearKey: async (provider: string): Promise<VoiceLiveEngineStatus> =>
    isTauriRuntime() ? invoke<VoiceLiveEngineStatus>("voice_engine_clear_key", { provider }) : voiceFixtureEngineClearKey(provider),
  /** `chat`: the chat of a session that gets the remarks said in the conversation. */
  voiceLiveStart: async (provider?: string, cwd?: string, chat?: string): Promise<VoiceLiveEngineStatus> => {
    liveChat = chat ?? null;
    return isTauriRuntime()
      ? invoke<VoiceLiveEngineStatus>("voice_live_start", {
          ...(provider ? { provider } : {}),
          ...(cwd ? { cwd } : {}),
          ...(provider === "claude" ? { model: getLiveModel() } : {}),
          screen: getLiveScreen(),
          ...(chat ? { chat } : {}),
        })
      : voiceFixtureLiveStart();
  },
  /** The chat that the last live conversation was started from. */
  voiceLiveChat: (): string | null => liveChat,
  remarksList: async (chat: string, session: string | null): Promise<Remark[]> =>
    isTauriRuntime() ? invoke<Remark[]>("remarks_list", { chat, session }) : [],
  remarksRemove: async (chat: string, id: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("remarks_remove", { chat, id });
  },
  remarksTake: async (chat: string): Promise<TakenRemark[]> =>
    isTauriRuntime() ? invoke<TakenRemark[]>("remarks_take", { chat }) : [],
  remarksSettle: async (chat: string, ids: string[], sent: boolean): Promise<void> => {
    if (isTauriRuntime()) await invoke("remarks_settle", { chat, ids, sent });
  },
  /** The session is closed: a new one with its name must not get these remarks. */
  remarksDetach: async (chat: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("remarks_detach", { chat });
  },
  /** The local conversation, which runs in this window, begins (`chat`) or ends (null). */
  remarksLive: async (chat: string | null, screen: boolean): Promise<void> => {
    if (isTauriRuntime()) await invoke("remarks_live", { chat, screen });
  },
  /** True: the sentence was a command about the remarks, and it is carried out. */
  remarksHeard: async (text: string): Promise<boolean> =>
    isTauriRuntime() ? invoke<boolean>("remarks_heard", { text }) : false,
  onRemarksChanged: async (cb: (chat: string) => void): Promise<() => void> =>
    isTauriRuntime() ? listenLocal<{ chat: string }>("remarks://changed", (e) => cb(e.chat)) : () => {},
  onRemarksCommand: async (cb: (e: { chat: string; command: "send" | "end" }) => void): Promise<() => void> =>
    isTauriRuntime() ? listenLocal<{ chat: string; command: "send" | "end" }>("remarks://command", cb) : () => {},
  voiceLiveStop: async (): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("voice_live_stop");
      return;
    }
    voiceFixtureLiveStop();
  },
  voiceLiveText: async (text: string): Promise<string> =>
    isTauriRuntime() ? invoke<string>("voice_live_text", { text }) : voiceFixtureLiveText(text),
  onVoiceLive: async (cb: (e: VoiceLiveEvent) => void): Promise<() => void> =>
    isTauriRuntime()
      ? listenLocal<VoiceLiveEvent>(VOICE_LIVE_EVENT, cb)
      : voiceFixtureListenLive(cb),
  onVoiceOutputLevel: async (cb: (e: VoiceOutputLevelEvent) => void): Promise<() => void> =>
    isTauriRuntime() ? listenLocal<VoiceOutputLevelEvent>(VOICE_OUTPUT_LEVEL_EVENT, cb) : () => {},
  onVoiceLevel: async (cb: (e: VoiceLevelEvent) => void): Promise<() => void> =>
    isTauriRuntime()
      ? listenLocal<VoiceLevelEvent>(VOICE_LEVEL_EVENT, cb)
      : voiceFixtureListenLevel(cb),
  onVoicePartial: async (cb: (e: VoicePartialEvent) => void): Promise<() => void> =>
    isTauriRuntime()
      ? listenLocal<VoicePartialEvent>(VOICE_PARTIAL_EVENT, cb)
      : voiceFixtureListenPartial(cb),
  onVoiceFinal: async (cb: (e: VoiceFinalEvent) => void): Promise<() => void> =>
    isTauriRuntime()
      ? listenLocal<VoiceFinalEvent>(VOICE_FINAL_EVENT, cb)
      : voiceFixtureListenFinal(cb),
  onVoiceState: async (cb: (e: VoiceEvents["voice://state"]) => void): Promise<() => void> =>
    isTauriRuntime()
      ? listenLocal<VoiceEvents["voice://state"]>(VOICE_STATE_EVENT, cb)
      : voiceFixtureListenState(cb),
  onVoiceStarting: async (cb: (e: VoiceEvents["voice://starting"]) => void): Promise<() => void> =>
    isTauriRuntime() ? listenLocal<VoiceEvents["voice://starting"]>("voice://starting", cb) : () => {},
  onVoiceError: async (cb: (e: VoiceEvents["voice://error"]) => void): Promise<() => void> =>
    isTauriRuntime()
      ? listenLocal<VoiceEvents["voice://error"]>("voice://error", cb)
      : () => {},
  onGlobalDictateToggle: async (cb: () => void): Promise<() => void> =>
    isTauriRuntime()
      ? listenLocal("voice://global-dictate-toggle", () => cb())
      : () => {},
  /** Browser fixtures only: stands in for holding Fn. */
  fixtureHoldFn: (down: boolean): void => voiceFixtureHold(down),

  // --- Ekran na żywo (screen/): capture and input on the primary display ---
  screenPermissions: async (): Promise<ScreenPermissions> =>
    isTauriRuntime()
      ? invoke<ScreenPermissions>("screen_permissions")
      : { supported: true, accessibility: true, screenRecording: true, inputMonitoring: true, reason: null },
  screenAx: async (): Promise<ScreenSnapshot> =>
    isTauriRuntime() ? invoke<ScreenSnapshot>("screen_ax") : { app: "", window: "", elements: [] },
  /** The application in front and its window, without what is in it. */
  screenFront: async (): Promise<ScreenFront> =>
    isTauriRuntime() ? invoke<ScreenFront>("screen_front") : { app: "", window: "", id: null },
  /** The window that a click at this point goes to, once the bar has stepped aside. */
  screenWindowAt: async (x: number, y: number): Promise<ScreenFront> =>
    isTauriRuntime() ? invoke<ScreenFront>("screen_window_at", { x, y }) : { app: "", window: "", id: null },
  screenCapture: async (): Promise<ScreenCapture> =>
    isTauriRuntime() ? invoke<ScreenCapture>("screen_capture") : liveFixtureCapture(),
  screenActivity: async (): Promise<ScreenActivity> =>
    isTauriRuntime() ? invoke<ScreenActivity>("screen_activity") : liveFixtureActivity(),
  /** `window`: the number of the only window that may get it, when the person was asked about one. */
  screenClick: async (x: number, y: number, button: "left" | "right", double: boolean, window: number | null): Promise<void> => {
    if (isTauriRuntime()) await invoke("screen_click", { x, y, button, double, window });
    else liveFixtureDo(`click ${x},${y}`, { x, y });
  },
  /** Where the window with this number is, in points of the desktop; null when it is gone. */
  screenWindowBox: async (window: number): Promise<ScreenBox | null> =>
    isTauriRuntime() ? invoke<ScreenBox | null>("screen_window_box", { window }) : { x: 0, y: 0, w: 1568, h: 980 },
  /** What takes a press at these points of a window; fails when not all of it was read. */
  screenUnder: async (points: [number, number][], window: number): Promise<ScreenMet[]> =>
    isTauriRuntime() ? invoke<ScreenMet[]>("screen_under", { points, window }) : points.map((p) => ({ press: false, label: "", vague: false, mark: p.join() })),
  /** One stroke with the button held, from the share `from` of it, only while the window is at `place`. */
  screenDraw: async (points: [number, number][], from: number, window: number, place: ScreenBox): Promise<ScreenDrawn> => {
    if (isTauriRuntime()) return invoke<ScreenDrawn>("screen_draw", { points, from, window, place });
    liveFixtureDo(`draw ${points.length}`, { x: points.at(-1)![0], y: points.at(-1)![1] });
    return { done: 1, halt: null };
  },
  /** Scrolls by pages what is at this point, or the front window. Tells what cut it short. */
  screenScroll: async (at: { x: number; y: number } | null, by: { right: number; down: number }): Promise<ScreenHalt | null> => {
    if (isTauriRuntime()) return invoke<ScreenHalt | null>("screen_scroll", { x: at?.x ?? null, y: at?.y ?? null, ...by, pages: true });
    liveFixtureDo(`scroll ${by.right},${by.down}`);
    return null;
  },
  screenMove: async (x: number, y: number): Promise<void> => {
    if (isTauriRuntime()) await invoke("screen_move", { x, y });
    else liveFixtureDo(`move ${x},${y}`, { x, y });
  },
  screenType: async (text: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("screen_type", { text });
    else liveFixtureDo(`type ${text.length}`);
  },
  /** `enter`: Enter after the words, or alone for the words typed before. */
  screenDictateInsert: async (text: string, enter: boolean): Promise<Dictated> => {
    if (isTauriRuntime()) return invoke<Dictated>("screen_dictate_insert", { text, enter });
    return "desk";
  },
  screenKey: async (combo: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("screen_key", { combo });
    else liveFixtureDo(`key ${combo}`);
  },
  screenOpenApp: async (name: string): Promise<string> =>
    isTauriRuntime() ? invoke<string>("screen_open_app", { name }) : name,
  /** The risk or the native identity of an ordinary target. */
  screenRisk: async (
    action: { type: "click"; x: number; y: number; button: "left" | "right"; double: boolean } | { type: "type"; text: string } | { type: "key"; key: string },
  ): Promise<LiveAssessment | null> => (isTauriRuntime() ? invoke("screen_risk", { action }) : null),
  screenGroundTarget: async (
    target: string,
    preferLocal = true,
  ): Promise<{
    app: string;
    window: string;
    label: string;
    x: number;
    y: number;
    width: number;
    height: number;
    source: "ax" | "local-2b";
    ms: number;
  } | null> =>
    isTauriRuntime()
      ? invoke("screen_ground_target", { target, preferLocal })
      : null,
  /** Esc Esc guard: while on, two Escapes within 600 ms emit live://stop. */
  liveGuard: async (mode: "off" | "listening" | "working" | "yielded" | "returning"): Promise<void> => {
    if (isTauriRuntime()) await invoke("live_guard", { mode });
  },
  onLiveStop: async (cb: () => void): Promise<() => void> =>
    isTauriRuntime() ? listen(LIVE_STOP_EVENT, () => cb()) : () => {},
  onVoiceDownload: async (cb: (e: VoiceDownloadEvent) => void): Promise<() => void> =>
    isTauriRuntime()
      ? listen<VoiceDownloadEvent>(VOICE_DOWNLOAD_EVENT, (ev) => cb(ev.payload))
      : voiceFixtureListenDownload(cb),
  voiceSpeak: async (text: string, engine?: "zonos3" | "reverb" | "piper"): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("voice_speak", engine ? { text, engine } : { text });
      return;
    }
    if (text) voiceFixtureSpeak(text);
  },
  voiceSpeakStop: async (): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("voice_speak_stop");
      return;
    }
    voiceFixtureSpeakStop();
  },
  voiceCallStart: async (call: IncomingCallEvent): Promise<void> => {
    if (isTauriRuntime()) {
      await invoke("voice_call_start", { call });
      return;
    }
    callFixtureStart(call);
  },
  botCallCheckRing: async (id: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("bot_call_check_ring", { id });
  },
  callPendingDismiss: async (id: string): Promise<boolean> =>
    // Outside the app there is no phone to compete with: the claim is won.
    isTauriRuntime() ? invoke<boolean>("call_pending_dismiss", { id }) : true,
  onVoiceSpeaking: async (cb: (e: VoiceSpeakingEvent) => void): Promise<() => void> =>
    isTauriRuntime()
      ? listenLocal<VoiceSpeakingEvent>(VOICE_SPEAKING_EVENT, cb)
      : voiceFixtureListenSpeaking(cb),
  onVoiceBargeIn: async (cb: (e: VoiceBargeInEvent) => void): Promise<() => void> =>
    isTauriRuntime() ? listenLocal<VoiceBargeInEvent>(VOICE_BARGE_IN_EVENT, cb) : () => {},
  onCallIncoming: async (cb: (e: IncomingCallEvent) => void): Promise<() => void> =>
    isTauriRuntime()
      ? listen<IncomingCallEvent>(CALL_INCOMING_EVENT, (ev) => cb(ev.payload))
      : callFixtureListenIncoming(cb),
  /** A paired phone answered or declined the ring: stop ringing here. */
  onCallRemoteHandled: async (cb: (id: string) => void): Promise<() => void> =>
    isTauriRuntime()
      ? listen<string>(CALL_REMOTE_HANDLED_EVENT, (ev) => cb(ev.payload))
      : () => {},

  // --- Local MCP server "desk" (mcp.rs) ---
  mcpStatus: async (): Promise<McpStatus> =>
    isTauriRuntime()
      ? invoke<McpStatus>("mcp_status")
      : {
          enabled: FALLBACK_LAYOUT.mcpEnabled,
          dailyLimit: FALLBACK_LAYOUT.mcpDailyLimit,
          running: FALLBACK_LAYOUT.mcpEnabled,
          port: FALLBACK_LAYOUT.mcpEnabled ? 48210 : null,
          activeSessions: 2,
          todayCounts: { claude: 1, codex: 1 },
          managerCounts: {},
          managerLimit: 300,
          readCounts: { claude: 4, codex: 2 },
          error: null,
        },
  mcpPendingApprovals: async (): Promise<McpPendingApproval[]> =>
    isTauriRuntime() ? invoke<McpPendingApproval[]>("mcp_pending_approvals") : [],
  mcpAnswerApproval: async (id: string, allow: boolean): Promise<void> => {
    if (isTauriRuntime()) await invoke("mcp_answer_approval", { id, allow });
  },
  mcpActionLog: async (limit = 100): Promise<McpActionLogEntry[]> =>
    isTauriRuntime() ? invoke<McpActionLogEntry[]>("mcp_action_log", { limit }) : FALLBACK_MCP_LOG.slice(0, limit),
  mcpPlan: async (projectPath?: string): Promise<McpPlanItem[]> =>
    isTauriRuntime()
      ? invoke<McpPlanItem[]>("mcp_plan", { projectPath: projectPath ?? null })
      : FALLBACK_MCP_PLAN.filter((i) => !projectPath || i.projectPath === projectPath),
  onMcpApproval: async (cb: (list: McpPendingApproval[]) => void): Promise<() => void> =>
    isTauriRuntime() ? listen<McpPendingApproval[]>(MCP_APPROVAL_EVENT, (ev) => cb(ev.payload)) : () => {},
  onMcpActionLog: async (cb: (entry: McpActionLogEntry) => void): Promise<() => void> =>
    isTauriRuntime() ? listen<McpActionLogEntry>(MCP_ACTION_LOG_EVENT, (ev) => cb(ev.payload)) : () => {},
  onMcpNotification: async (cb: (ev: McpNotificationEvent) => void): Promise<() => void> =>
    isTauriRuntime() ? listen<McpNotificationEvent>(MCP_NOTIFICATION_EVENT, (ev) => cb(ev.payload)) : () => {},

  // --- Lazy-start stdio MCP proxy (mcp_proxy/) ---
  mcpLazyOverview: async (): Promise<LazyMcpOverview> =>
    isTauriRuntime()
      ? invoke<LazyMcpOverview>("mcp_lazy_overview")
      : {
          enabled: true,
          servers: [
            {
              id: "browser-use",
              name: "browser-use",
              command: "uvx --python 3.12 browser-use@latest --cli-mcp",
              state: "waiting",
              eager: false,
              builtin: false,
              toolsCount: 4,
              cacheUpdatedAt: Math.floor(Date.now() / 1000) - 600,
              error: null,
              errorDetail: null,
            },
            {
              id: "osmates",
              name: "osmates",
              command: "/Applications/OSMates.app/Contents/Helpers/osmates mcp",
              state: "running",
              eager: false,
              builtin: false,
              toolsCount: 18,
              cacheUpdatedAt: Math.floor(Date.now() / 1000) - 1800,
              error: null,
              errorDetail: null,
            },
          ],
        },
  mcpLazySetEnabled: async (enabled: boolean): Promise<LazyMcpOverview> =>
    isTauriRuntime()
      ? invoke<LazyMcpOverview>("mcp_lazy_set_enabled", { enabled })
      : { enabled, servers: [] },
  mcpLazySetEager: async (name: string, eager: boolean): Promise<LazyMcpOverview> =>
    isTauriRuntime()
      ? invoke<LazyMcpOverview>("mcp_lazy_set_eager", { name, eager })
      : { enabled: true, servers: [] },
  mcpLazyRefresh: async (id: string): Promise<LazyMcpServerStatus> =>
    isTauriRuntime()
      ? invoke<LazyMcpServerStatus>("mcp_lazy_refresh", { id })
      : {
          id,
          name: id,
          command: id,
          state: "waiting",
          eager: false,
          builtin: false,
          toolsCount: 0,
          cacheUpdatedAt: Math.floor(Date.now() / 1000),
          error: null,
          errorDetail: null,
        },

  // --- Local 24/7 guardian (guardian/) ---
  guardianStatus: async (): Promise<GuardianStatus> =>
    isTauriRuntime()
      ? invoke<GuardianStatus>("guardian_status")
      : {
          enabled: Boolean(FALLBACK_LAYOUT.guardian?.enabled),
          modelId: FALLBACK_LAYOUT.guardian?.modelId ?? "qwen3.5-0.8b-q4_k_m",
          state: FALLBACK_LAYOUT.guardian?.enabled ? "missingModel" : "disabled",
          runtimePhase: "stopped",
          runtimeAvailable: false,
          runtimeDownloadPinned: false,
          lastRssBytes: null,
          lastLatencyMs: null,
          todayRuleEvents: 0,
          todayLlmCalls: 0,
          dailyLlmCallsLimit: FALLBACK_LAYOUT.guardian?.dailyLlmCallsLimit ?? 200,
          error: null,
          models: [
            {
              id: "qwen3.5-0.8b-q4_k_m",
              name: "Qwen3.5-0.8B (Q4_K_M)",
              license: "Apache-2.0",
              sizeBytes: 532_517_120,
              estimatedRamMb: 850,
              recommended: true,
              state: "missing",
              progress: 0,
              error: null,
            },
            {
              id: "qwen3-0.6b-q4_k_m",
              name: "Qwen3-0.6B (Q4_K_M)",
              license: "Apache-2.0",
              sizeBytes: 396_705_472,
              estimatedRamMb: 680,
              recommended: false,
              state: "missing",
              progress: 0,
              error: null,
            },
          ],
        },
  guardianSetEnabled: async (enabled: boolean): Promise<GuardianStatus> => {
    if (isTauriRuntime()) return invoke<GuardianStatus>("guardian_set_enabled", { enabled });
    const next: GuardianSettings = {
      enabled,
      modelId: FALLBACK_LAYOUT.guardian?.modelId ?? "qwen3.5-0.8b-q4_k_m",
      idleUnloadSecs: FALLBACK_LAYOUT.guardian?.idleUnloadSecs ?? 180,
      stuckAfterSecs: FALLBACK_LAYOUT.guardian?.stuckAfterSecs ?? 300,
      dailyLlmCallsLimit: FALLBACK_LAYOUT.guardian?.dailyLlmCallsLimit ?? 200,
      autoRouteVoice: FALLBACK_LAYOUT.guardian?.autoRouteVoice ?? false,
      allowProposeWrites: FALLBACK_LAYOUT.guardian?.allowProposeWrites ?? false,
      limitAlertPercent: FALLBACK_LAYOUT.guardian?.limitAlertPercent ?? 90,
    };
    FALLBACK_LAYOUT.guardian = next;
    return api.guardianStatus();
  },
  guardianModelDownload: async (modelId: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("guardian_model_download", { modelId });
  },
  guardianModelCancel: async (modelId?: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("guardian_model_cancel", { modelId: modelId ?? null });
  },
  guardianModelRemove: async (modelId: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("guardian_model_remove", { modelId });
  },
  guardianEvents: async (limit = 50): Promise<GuardianEventRecord[]> =>
    isTauriRuntime() ? invoke<GuardianEventRecord[]>("guardian_events", { limit }) : [],
  guardianClassifyNow: async (
    kind: "event" | "route" | "summary" | "log",
    payload: string,
    slug?: string,
  ): Promise<GuardianClassifyResult> => {
    if (isTauriRuntime()) {
      return invoke<GuardianClassifyResult>("guardian_classify_now", {
        kind,
        payload,
        slug: slug ?? null,
      });
    }
    return {
      source: "rule",
      classification: {
        category: "idle",
        alert: false,
        urgency: "low",
        reason_pl: "Podgląd przeglądarkowy: brak lokalnego modelu.",
      },
      route: null,
      summary: null,
      latencyMs: 0,
      bridgeNote: null,
    };
  },
  guardianRunSelftest: async (): Promise<GuardianSelftestResult> =>
    isTauriRuntime()
      ? invoke<GuardianSelftestResult>("guardian_run_selftest")
      : { passed: 0, total: 5, avgLatencyMs: 0, lastRssBytes: null, items: [] },
  onGuardianDownload: async (cb: (ev: GuardianDownloadEvent) => void): Promise<() => void> =>
    isTauriRuntime() ? listen<GuardianDownloadEvent>(GUARDIAN_DOWNLOAD_EVENT, (ev) => cb(ev.payload)) : () => {},
  onGuardianStatus: async (cb: (st: GuardianStatus) => void): Promise<() => void> =>
    isTauriRuntime() ? listen<GuardianStatus>(GUARDIAN_STATUS_EVENT, (ev) => cb(ev.payload)) : () => {},
  onGuardianAlert: async (cb: (ev: GuardianAlertEvent) => void): Promise<() => void> =>
    isTauriRuntime() ? listen<GuardianAlertEvent>(GUARDIAN_ALERT_EVENT, (ev) => cb(ev.payload)) : () => {},
  // --- Live transcription (voice/transcription.rs) ---
  transcriptionStatus: async (): Promise<TranscriptionLiveStatus> =>
    isTauriRuntime() ? invoke<TranscriptionLiveStatus>("transcription_status") : trFixtureStatus(),
  transcriptionSettings: async (): Promise<TranscriptionSettings> =>
    isTauriRuntime() ? invoke<TranscriptionSettings>("transcription_settings") : trFixtureSettings(),
  transcriptionSetSettings: async (settings: TranscriptionSettings): Promise<TranscriptionSettings> =>
    isTauriRuntime()
      ? invoke<TranscriptionSettings>("transcription_set_settings", { settings })
      : trFixtureSetSettings(settings),
  transcriptionAcceptPrivacy: async (): Promise<TranscriptionSettings> =>
    isTauriRuntime() ? invoke<TranscriptionSettings>("transcription_accept_privacy") : trFixtureAcceptPrivacy(),
  transcriptionStart: async (opts?: {
    title?: string;
    source?: TranscriptionAudioSource;
    diarize?: boolean;
    saveAudio?: boolean;
    projectPath?: string | null;
  }): Promise<TranscriptionLiveStatus> =>
    isTauriRuntime()
      ? invoke<TranscriptionLiveStatus>("transcription_start", {
          title: opts?.title ?? null,
          source: opts?.source ?? null,
          diarize: opts?.diarize ?? null,
          saveAudio: opts?.saveAudio ?? null,
          projectPath: opts?.projectPath ?? null,
        })
      : trFixtureStart(opts),
  transcriptionPause: async (): Promise<TranscriptionLiveStatus> =>
    isTauriRuntime() ? invoke<TranscriptionLiveStatus>("transcription_pause") : trFixturePause(),
  transcriptionResume: async (): Promise<TranscriptionLiveStatus> =>
    isTauriRuntime() ? invoke<TranscriptionLiveStatus>("transcription_resume") : trFixtureResume(),
  transcriptionStop: async (): Promise<TranscriptionRecord> =>
    isTauriRuntime() ? invoke<TranscriptionRecord>("transcription_stop") : trFixtureStop(),
  transcriptionList: async (query?: string): Promise<TranscriptionListItem[]> =>
    isTauriRuntime()
      ? invoke<TranscriptionListItem[]>("transcription_list", { query: query?.trim() ? query.trim() : null })
      : trFixtureList(query),
  transcriptionGet: async (id: string): Promise<TranscriptionRecord> =>
    isTauriRuntime() ? invoke<TranscriptionRecord>("transcription_get", { id }) : trFixtureGet(id),
  transcriptionRenameSpeaker: async (id: string, speakerId: string, name: string): Promise<TranscriptionRecord> =>
    isTauriRuntime()
      ? invoke<TranscriptionRecord>("transcription_rename_speaker", { id, speakerId, name })
      : trFixtureRenameSpeaker(id, speakerId, name),
  transcriptionUpdateTitle: async (id: string, title: string): Promise<TranscriptionRecord> =>
    isTauriRuntime()
      ? invoke<TranscriptionRecord>("transcription_update_title", { id, title })
      : trFixtureUpdateTitle(id, title),
  transcriptionSetTaskStatus: async (
    id: string,
    taskId: string,
    status: TranscriptionTaskStatus,
  ): Promise<TranscriptionRecord> =>
    isTauriRuntime()
      ? invoke<TranscriptionRecord>("transcription_set_task_status", { id, taskId, status })
      : trFixtureSetTaskStatus(id, taskId, status),
  transcriptionSummarize: async (
    id: string,
    agent: TranscriptionSummaryAgent = "local",
    allowCloud = false,
  ): Promise<TranscriptionRecord> =>
    isTauriRuntime()
      ? invoke<TranscriptionRecord>("transcription_summarize", { id, agent, allowCloud })
      : trFixtureSummarize(id, agent, allowCloud),
  transcriptionAsk: async (
    id: string,
    question: string,
    agent: TranscriptionSummaryAgent = "local",
    allowCloud = false,
  ): Promise<TranscriptionAnswer> =>
    isTauriRuntime()
      ? invoke<TranscriptionAnswer>("transcription_ask", { id, question, agent, allowCloud })
      : trFixtureAsk(id, question, agent, allowCloud),
  transcriptionSaveToProject: async (id: string, projectPath: string): Promise<TranscriptionRecord> =>
    isTauriRuntime()
      ? invoke<TranscriptionRecord>("transcription_save_to_project", { id, projectPath })
      : trFixtureSaveToProject(id, projectPath),
  transcriptionAppendNote: async (id: string, taskId: string, projectPath: string): Promise<string> =>
    isTauriRuntime()
      ? invoke<string>("transcription_append_note", { id, taskId, projectPath })
      : trFixtureAppendNote(id, taskId, projectPath),
  transcriptionCreatePlanTask: async (
    id: string,
    taskId: string,
    projectPath: string,
  ): Promise<McpPlanItem> =>
    isTauriRuntime()
      ? invoke<McpPlanItem>("transcription_create_plan_task", { id, taskId, projectPath })
      : trFixtureCreatePlanTask(id, taskId, projectPath),
  transcriptionSendPhone: async (id: string): Promise<void> => {
    if (!isTauriRuntime()) throw new Error("Podgląd w przeglądarce nie wysyła na telefon.");
    await invoke("transcription_send_phone", { id });
  },
  transcriptionDelete: async (id: string): Promise<void> => {
    if (isTauriRuntime()) await invoke("transcription_delete", { id });
    else trFixtureDelete(id);
  },
  onTranscriptionUpdate: async (cb: (status: TranscriptionLiveStatus) => void): Promise<() => void> =>
    isTauriRuntime()
      ? listen<TranscriptionLiveStatus>(TRANSCRIPTION_UPDATE_EVENT, (ev) => cb(ev.payload))
      : trFixtureListen(cb),

  // --- Pokaż raz, Desk powtórzy (screen/replay/) ---
  replayList: (): Promise<ReplayList> => replayApi.list(),
  replayGet: (id: string): Promise<Replay> => replayApi.get(id),
  replaySave: (recording: Replay): Promise<void> => replayApi.save(recording),
  replayDelete: (id: string): Promise<void> => replayApi.delete(id),
  replayRecordStart: (): Promise<RecordState> => replayApi.recordStart(),
  replayRecordStop: (cancel = false): Promise<RecordDraft> => replayApi.recordStop(cancel),
  replayRecordState: (): Promise<RecordState> => replayApi.recordState(),
  replayPlayStart: (id: string, given?: Record<number, string>): Promise<PlayStatus> => replayApi.playStart(id, given),
  replayPlayContinue: (opts?: { agree?: boolean; didIt?: boolean }): Promise<PlayStatus> => replayApi.playContinue(opts),
  replayPlayStop: (): Promise<void> => replayApi.playStop(),
  replayAgentDraft: (chatId: string) => replayApi.agentDraft(chatId),
  replayBrowserControls: (site?: string) => replayApi.browserControls(site),
  replayOpenBrowserTab: (): Promise<void> => replayApi.openBrowserTab(),
  onReplayRecordState: (cb: (state: RecordState) => void): Promise<() => void> => replayApi.onRecordState(cb),
  onReplayPlayStatus: (cb: (status: PlayStatus) => void): Promise<() => void> => replayApi.onPlayStatus(cb),
};

/** Failed tests of GitHub on their way back to the agent, for the branch of one folder (`View` in ci_return/watch.rs). */
export interface CiReturnView {
  on: boolean;
  branch: string;
  state: "none" | "watching" | "ready" | "sent" | "passed" | "tried" | "goal" | "cut" | "noChange" | "notPushed" | "others" | "stopped";
  attempt: number;
  of: number;
  tests: string[];
  goal: string;
}

export interface PersistentStartRequest {
  objective: string;
  maxRounds?: number;
  maxMinutes?: number;
  maxErrors?: number;
  maxAgents?: number;
  verifyCommand?: string;
}

export interface LocalWorkerInfo { url: string; model: string; configured: boolean; calls: number }
