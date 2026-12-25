import type {
  RemoteDeskInfo, RemoteDevice, RemotePendingCall, RemotePermissionRequest, RemotePushSubscription, RemoteBotReply, RemoteSession,
} from '@desk2/protocol';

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
  /** Capabilities announced by the desktop (e.g. `['progress']`). Absent on older Desks. */
  can?: string[];
}

export interface CallProgress {
  activity: string | null;
  text: string | null;
}

export interface PairResult {
  paired: boolean;
  device: RemoteDevice;
}

/** The part of the `desk/1` protocol that calls and notices need; `IrohTransport` has the rest. */
export interface DeskTransport {
  readonly kind: 'iroh';
  readonly pushHostId?: string;

  listSessions(): Promise<RemoteSession[]>;
  getDeskInfo(): Promise<DeskInfoResult>;
  readLines(slug: string, lines: number): Promise<string>;
  sendText(slug: string, text: string): Promise<void>;
  pushSubscription?(): Promise<RemotePushSubscription | null>;
  /** Tells Desk where Apple delivers notifications for this iPhone, or that it wants none. */
  pushToken?(token: string | null, language: 'pl' | 'en', key: string | null): Promise<void>;
  botReplies?(ack: string | null): Promise<RemoteBotReply[]>;
  listPermissions(): Promise<RemotePermissionRequest[]>;
  answerPermission(id: string, allow: boolean): Promise<void>;
  pair(payload: string, deviceName?: string): Promise<PairResult>;

  /** Voice call as text over desk/1. */
  callStart(opts?: { project?: string | null; incomingId?: string | null }): Promise<StartedCall>;
  /** The agent's reply; empty `text` goes on waiting for a turn that timed out. */
  callSay(callId: string, text: string): Promise<string>;
  /** Live progress (current activity and partial reply text) during an active turn. */
  callProgress?(callId: string): Promise<CallProgress>;
  /** Hangs up, or declines a ring when given its id. */
  callEnd(callId: string): Promise<void>;
  /** Confirms to the desktop that an incoming call is ringing on this phone (ignored by older Desks). */
  callRinging?(callId: string, blocked?: boolean): Promise<void>;
  pendingCalls(): Promise<RemotePendingCall[]>;
}
