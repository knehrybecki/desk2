import type { RemoteRouteInfo, RemoteSession } from '@desk2/protocol';

export type ScreenId =
  | 'parowanie'
  | 'start'
  | 'sesje'
  | 'sesja'
  | 'zmiany'
  | 'zgoda'
  | 'polaczenie'
  | 'powiadomienia'
  | 'ustawienia';

export type PlatformStyle = 'ios' | 'android';

export type NetMode = 'lan' | 'internet';

export type PermModeId = 'ask' | 'edits' | 'full';

export type AvatarId =
  | 'claude'
  | 'codex'
  | 'gemini'
  | 'grok'
  | 'aider'
  | 'opencode'
  | 'shell'
  | 'adam'
  | 'bot-pr'
  | 'bot-fix'
  | 'bot-crm'
  | 'bot-morning'
  | 'bot-sec'
  | 'bot-blob-orange'
  | 'bot-blob-blue'
  | 'bot-blob-green'
  | 'bot-blob-pink'
  | 'bot-blob-violet'
  | 'bot-blob-teal'
  | 'bot-blob-yellow'
  | 'bot-blob-grey';

export interface HostDescriptor {
  id: string;
  name: string;
  nodeId: string;
  lanIp: string;
  lanNote: string;
  lanMs: number;
  tunnelHost: string;
  tunnelMs: number;
  alwaysTunnel: boolean;
  worktreesCount: number;
  activeCount: number;
}

export interface HostRouteDisplay {
  isLan: boolean;
  isTunnel: boolean;
  kind: RemoteRouteInfo['kind'] | 'unknown';
  latencyMs: number;
  full: string;
  short: string;
  lat: string;
  sheetDesc: string;
}

export interface ModelOption {
  id: string;
  name: string;
  vendor: string;
  av: AvatarId;
}

export interface PermOption {
  id: PermModeId;
  nameKey: 'permAskName' | 'permEditsName' | 'permFullName';
  descKey: 'permAskDesc' | 'permEditsDesc' | 'permFullDesc';
}

export interface SessionTabItem {
  slug: string;
  av: AvatarId;
  label: string;
  kind: 'claude' | 'codex' | 'terminal';
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'agent';
  text: string;
  time: string;
  streaming: boolean;
  done: boolean;
}

export interface WorkedToolItem {
  id: string;
  labelPl: string;
  labelEn: string;
  meta: string;
  tone: 'subtle' | 'emerald';
}

export interface TermLine {
  id: string;
  kind: 'cmd' | 'muted' | 'ok' | 'err' | 'out' | 'link';
  text: string;
}

export interface DiffLine {
  kind: 'ctx' | 'add' | 'del';
  text: string;
}

export interface DiffFile {
  path: string;
  add: number;
  del: number;
  staged: boolean;
  open: boolean;
  lines: DiffLine[];
}

export type GitStage = 'edit' | 'committed' | 'pushing' | 'pushed';

export interface HomeStatItem {
  id: 'agents' | 'hours' | 'prs';
  num: string;
  labelKey: 'statAgents' | 'statHours' | 'statPrs';
}

export interface UsageRowItem {
  accountId: string;
  name: string;
  av: AvatarId;
  h5: number;
  d7: number;
}

export interface BotCard {
  id: string;
  av: AvatarId;
  namePl: string;
  nameEn: string;
  lastPl: string;
  lastEn: string;
  timePl: string;
  timeEn: string;
  detailPl: string;
  detailEn: string;
  sessionSlug: string;
}

export interface SessionTreeEntry {
  slug: string;
  av: AvatarId;
  titlePl: string;
  titleEn: string;
  model: string;
  dot: 'emerald' | 'amber' | 'muted';
  agePl: string;
  ageEn: string;
  tab: number;
}

export interface WorktreeGroup {
  name: string;
  branch: string;
  selected: boolean;
  dot: 'emerald' | 'amber' | 'muted';
  tabCount: number;
  sessions: SessionTreeEntry[];
}

export interface ProjectGroup {
  name: string;
  worktrees: WorktreeGroup[];
}

export interface NotificationItem {
  id: string;
  group: 'today' | 'yesterday' | 'other';
  av: AvatarId;
  titlePl: string;
  titleEn: string;
  descPl: string;
  descEn: string;
  timePl: string;
  timeEn: string;
  tone: 'amber' | 'emerald' | 'rose' | 'muted';
  target: 'zgoda' | 'codex' | 'start' | 'zmiany' | 'sesja';
}

export interface QuickInsertItem {
  token: string;
  descPl: string;
  descEn: string;
}

export interface PermissionCardMeta {
  id: string;
  slug: string;
  av: AvatarId;
  titlePl: string;
  titleEn: string;
  descPl: string;
  descEn: string;
  envLabel: string;
  detailPl: string;
  detailEn: string;
  diffPath: string;
  diffAdd: number;
  diffDel: number;
  diffLines: DiffLine[];
}

export interface CallLine {
  id: string;
  who: 'a' | 'u';
  text: string;
}

export interface EnrichedSession extends RemoteSession {
  project: string;
  worktree: string;
  branch: string;
  titlePl: string;
  titleEn: string;
  model: string;
  agePl: string;
  ageEn: string;
  tabIndex: number;
}
