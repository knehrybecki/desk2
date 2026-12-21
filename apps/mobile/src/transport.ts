import type {
  AccountUsage,
  RemoteDeskInfo,
  RemoteDeskStats,
  RemoteBotReply,
  RemotePushSubscription,
  RemoteDevice,
  RemotePairing,
  RemotePendingCall,
  RemotePermissionRequest,
  RemoteRouteInfo,
  RemoteRouteKind,
  RemoteRequest,
  RemoteResponse,
  RemoteSession,
  RemoteSettings,
} from '@desk2/protocol';
import type {
  BotCard,
  DiffFile,
  EnrichedSession,
  HomeStatItem,
  HostDescriptor,
  ModelOption,
  NotificationItem,
  PermOption,
  PermissionCardMeta,
  ProjectGroup,
  QuickInsertItem,
  SessionTabItem,
  TermLine,
  UsageRowItem,
  WorkedToolItem,
} from './types';

export type {
  AccountUsage,
  RemoteDeskInfo,
  RemoteDeskStats,
  RemoteDevice,
  RemotePairing,
  RemotePendingCall,
  RemotePermissionRequest,
  RemoteRequest,
  RemoteResponse,
  RemoteRouteInfo,
  RemoteRouteKind,
  RemoteSession,
  RemoteSettings,
};

export interface DeskInfoResult {
  info: RemoteDeskInfo;
  /** Round-trip time of the `deskInfo` request measured on the phone, in ms. */
  latencyMs: number;
}

export interface StartedCall {
  callId: string;
  /** The project folder the call runs in, null at home (read-only). */
  project: string | null;
  /** What the agent says first (the reason it called), if anything. */
  greeting: string | null;
}

export interface PairResult {
  paired: boolean;
  device: RemoteDevice;
}

export interface DeskDemoMetadata {
  hosts: HostDescriptor[];
  models: ModelOption[];
  permOptions: PermOption[];
  projects: ProjectGroup[];
  enrichedSessions: EnrichedSession[];
  sessionTabs: SessionTabItem[];
  bots: BotCard[];
  workedTools: WorkedToolItem[];
  initialFiles: DiffFile[];
  termSeed: TermLine[];
  termHistory: string[];
  callScriptPl: string[];
  callScriptEn: string[];
  notifications: NotificationItem[];
  quickInserts: QuickInsertItem[];
  permissionMeta: Record<string, PermissionCardMeta>;
  homeStats: HomeStatItem[];
  usageRows: UsageRowItem[];
  accountUsage: AccountUsage[];
}

/**
 * Single data boundary matching the Desktop ALPN `desk/1` RPC protocol
 * defined in `@desk2/protocol`.
 *
 * The six core methods mirror `RemoteRequest` / `RemoteResponse`:
 * - listSessions()
 * - readLines(slug, lines)
 * - sendText(slug, text)
 * - listPermissions()
 * - answerPermission(id, allow)
 * - pair(payload, deviceName?)
 */
export interface DeskTransport {
  readonly kind: 'mock' | 'iroh';
  readonly pushHostId?: string;

  listSessions(): Promise<RemoteSession[]>;
  getDeskInfo(): Promise<DeskInfoResult>;
  readLines(slug: string, lines: number): Promise<string>;
  sendText(slug: string, text: string): Promise<void>;
  pushSubscription?(): Promise<RemotePushSubscription | null>;
  botReplies?(ack: string | null): Promise<RemoteBotReply[]>;
  listPermissions(): Promise<RemotePermissionRequest[]>;
  answerPermission(id: string, allow: boolean): Promise<void>;
  pair(payload: string, deviceName?: string): Promise<PairResult>;

  /** Voice call as text over desk/1 (the demo transport has none and rejects). */
  callStart(opts?: { project?: string | null; incomingId?: string | null }): Promise<StartedCall>;
  /** The agent's reply; empty `text` goes on waiting for a turn that timed out. */
  callSay(callId: string, text: string): Promise<string>;
  /** Hangs up, or declines a ring when given its id. */
  callEnd(callId: string): Promise<void>;
  pendingCalls(): Promise<RemotePendingCall[]>;

  // Extended desktop metadata methods (paired device status, remote settings, demo UI details)
  getDevices(): Promise<RemoteDevice[]>;
  getSettings(): Promise<RemoteSettings>;
  updateSettings(next: RemoteSettings): Promise<RemoteSettings>;
  getPairingPreview(): Promise<RemotePairing>;
  getMetadata(): Promise<DeskDemoMetadata>;
  resetDemoState(): Promise<void>;
}

export { MockTransport, createMockTransport } from './mockTransport';
export { IrohTransport } from './irohTransport';
export { DeskRemoteError } from './irohTransport';
