import type {
  PhoneAction,
  PhoneRights,
  RemoteBotReply,
  RemotePushSubscription,
  RemotePendingCall,
  RemotePermissionRequest,
  RemoteRequest,
  RemoteResponse,
  RemoteSession,
} from '@desk2/protocol';
import { parsePairingCode } from './pairingPayload';
import type { CallProgress, DeskInfoResult, DeskTransport, PairResult, StartedCall } from './transport';

export const DESK_IROH_ALPN = 'desk/1';

/** The native module (modules/desk-iroh): Rust does the framing, JS sends JSON. */
export interface IrohNative {
  generateSecretKey(): string;
  publicId(secretKeyHex: string): Promise<string>;
  /** Returns a handle: every connection is its own native client, so transports never share one. */
  connect(secretKeyHex: string, node: string, relay: string | null, addrs: string[], fresh: boolean): Promise<number>;
  request(handle: number, json: string): Promise<string>;
  close(handle: number): Promise<void>;
  /** Sends a wake-up packet for `mac` to each address (absent in older builds). */
  wake?(mac: string, targets: string[]): Promise<void>;
  /** Android only, see `modules/desk-iroh`. */
  startKeepAlive?(secretKeyHex: string, node: string, relay: string | null, addrs: string[], notices: boolean, english: boolean): Promise<boolean>;
  clearNotices?(): Promise<void>;
  setOpenChat?(chat: string | null): void;
  noticesStopped?(): boolean;
  keepAliveRunning?(): boolean;
  clearStop?(): void;
}

/** Where the desktop is; what the phone remembers after pairing. */
export interface PairedHost {
  node: string;
  relay: string | null;
  addrs: string[];
}

export type DeskErrorCode =
  | 'timeout'
  | 'unreachable'
  | 'bad_address'
  | 'not_paired'
  | 'protocol'
  | 'unknown'
  // codes the desktop sends: token, unauthorized, busy, too_large, internal, ...
  | (string & {});

export class DeskRemoteError extends Error {
  constructor(
    readonly code: DeskErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'DeskRemoteError';
  }
}

/** Native (Rust) failures are plain strings; give them a code the UI can act on. */
export function mapNativeError(e: unknown): DeskRemoteError {
  if (e instanceof DeskRemoteError) return e;
  const message = e instanceof Error ? e.message : String(e);
  const m = message.toLowerCase();
  let code: DeskErrorCode = 'unknown';
  if (m.includes('timed out')) code = 'timeout';
  else if (m.includes('bad node id') || m.includes('bad relay url') || m.includes('bad address')) code = 'bad_address';
  else if (m.includes('connect failed') || m.includes('not connected') || m.includes('closed')) code = 'unreachable';
  return new DeskRemoteError(code, message);
}

/**
 * Real transport to the desktop over iroh (ALPN `desk/1`). The Rust library frames
 * each request (u32 big-endian length + UTF-8 JSON, one per bidirectional stream),
 * so this class only turns calls into `RemoteRequest` JSON and checks the reply.
 */
export class IrohTransport implements DeskTransport {
  readonly kind = 'iroh' as const;

  private connecting: Promise<number> | null = null;
  private lastLatencyMs: number | null = null;
  private isConnected = false;
  /** Left for another computer: it never dials again, and an answer that comes later is dropped. */
  private closed = false;

  constructor(
    private readonly native: IrohNative,
    private readonly secretKey: string,
    private hostInfo: PairedHost | null
  ) {}

  get pushHostId(): string { return this.hostInfo?.node ?? ''; }

  get host(): PairedHost | null {
    return this.hostInfo;
  }

  get latencyMs(): number | null {
    return this.lastLatencyMs;
  }

  get connected(): boolean {
    return this.isConnected;
  }

  private checkOpen(): void {
    if (this.closed) throw new DeskRemoteError('unreachable', 'closed');
  }

  private ensureConnected(fresh = false): Promise<number> {
    const host = this.hostInfo;
    if (!host) return Promise.reject(new DeskRemoteError('not_paired', 'Najpierw sparuj telefon z komputerem'));
    if (!this.connecting) {
      const attempt: Promise<number> = this.native
        .connect(this.secretKey, host.node, host.relay, host.addrs, fresh)
        .catch((e) => {
          if (this.connecting === attempt) this.connecting = null;
          throw mapNativeError(e);
        });
      this.connecting = attempt;
    }
    return this.connecting;
  }

  /** Forgets the current connection (the next request dials again) and frees its native client. */
  private async dropConnection(): Promise<void> {
    const attempt = this.connecting;
    this.connecting = null;
    this.isConnected = false;
    if (!attempt) return;
    const handle = await attempt.catch(() => null);
    if (handle !== null) await this.native.close(handle).catch(() => {});
  }

  private async sendWithTiming(request: RemoteRequest): Promise<{ res: RemoteResponse; latencyMs: number }> {
    this.checkOpen();
    const connection = this.ensureConnected();
    const handle = await connection;
    // Left while it dialed: nothing may be asked of that computer any more.
    this.checkOpen();
    const startedAt = Date.now();
    let raw: string;
    try {
      raw = await this.native.request(handle, JSON.stringify(request));
    } catch (e) {
      const mapped = mapNativeError(e);
      // A dead client must not be cached forever: the next request redials.
      if (mapped.code === 'unreachable' && this.connecting === connection) await this.dropConnection();
      else if (mapped.code === 'timeout') this.isConnected = false;
      throw mapped;
    }
    this.checkOpen();
    const latencyMs = Math.max(0, Math.round(Date.now() - startedAt));
    let res: RemoteResponse;
    try {
      res = JSON.parse(raw) as RemoteResponse;
    } catch {
      throw new DeskRemoteError('protocol', 'Komputer odpowiedział nieczytelnie');
    }
    if (res.type === 'error') throw new DeskRemoteError(res.code, res.message);
    this.isConnected = true;
    return { res, latencyMs };
  }

  private async send(request: RemoteRequest): Promise<RemoteResponse> {
    const { res } = await this.sendWithTiming(request);
    return res;
  }

  private unexpected(res: RemoteResponse): never {
    throw new DeskRemoteError('protocol', `Unexpected response: ${res.type}`);
  }

  async pushSubscription(): Promise<RemotePushSubscription | null> {
    const res = await this.send({ type: "pushSubscription" });
    return res.type === "pushSubscription" ? res.subscription : this.unexpected(res);
  }

  async pushToken(token: string | null, language: 'pl' | 'en', key: string | null): Promise<void> {
    const res = await this.send({ type: 'pushToken', token, language, key });
    if (res.type !== 'done') this.unexpected(res);
  }

  /** Android: hands the connection to the background service, which shows the notices when `on`. */
  async keepAlive(on: boolean, language: 'pl' | 'en'): Promise<void> {
    const host = this.hostInfo;
    if (host) await this.native.startKeepAlive?.(this.secretKey, host.node, host.relay, host.addrs, on, language === 'en');
  }

  async clearNotices(): Promise<void> {
    await this.native.clearNotices?.();
  }

  /** Android: "Stop" was tapped in the ongoing notification. */
  noticesStopped(): boolean {
    return this.native.noticesStopped?.() ?? false;
  }

  /** Android: whether the keep-alive background service is currently running. */
  keepAliveRunning(): boolean | undefined {
    return this.native.keepAliveRunning?.();
  }

  /** The user has decided what happens after the stop; the next `keepAlive` counts again. */
  clearStop(): void {
    this.native.clearStop?.();
  }

  /** Which conversation is on the screen: only this one needs no notice while the app is in front. */
  setOpenChat(chat: string | null): void {
    this.native.setOpenChat?.(chat);
  }

  async listSessions(): Promise<RemoteSession[]> {
    const res = await this.send({ type: 'listSessions' });
    return res.type === 'sessions' ? res.sessions : this.unexpected(res);
  }

  async getDeskInfo(): Promise<DeskInfoResult> {
    const { res, latencyMs } = await this.sendWithTiming({ type: 'deskInfo' });
    if (res.type !== 'deskInfo') return this.unexpected(res);
    this.lastLatencyMs = latencyMs;
    return { info: res.info, latencyMs };
  }

  async readLines(slug: string, lines: number): Promise<string> {
    const res = await this.send({ type: 'readLines', slug, lines });
    return res.type === 'lines' ? res.text : this.unexpected(res);
  }

  async sendText(slug: string, text: string): Promise<void> {
    const res = await this.send({ type: 'sendText', slug, text });
    if (res.type !== 'sent') this.unexpected(res);
  }

  async botReplies(ack: string | null): Promise<RemoteBotReply[]> {
    const res = await this.send({ type: 'botReplies', ack });
    return res.type === 'botReplies' ? res.replies : this.unexpected(res);
  }

  async listPermissions(): Promise<RemotePermissionRequest[]> {
    const res = await this.send({ type: 'listPermissions' });
    return res.type === 'permissions' ? res.requests : this.unexpected(res);
  }

  async answerPermission(id: string, allow: boolean): Promise<void> {
    const res = await this.send({ type: 'answerPermission', id, allow });
    if (res.type !== 'answered') this.unexpected(res);
  }

  async callStart(opts: { project?: string | null; incomingId?: string | null } = {}): Promise<StartedCall> {
    const res = await this.send({
      type: 'callStart',
      project: opts.project ?? null,
      incomingId: opts.incomingId ?? null,
    });
    return res.type === 'callStarted'
      ? { callId: res.callId, project: res.project, greeting: res.greeting, ...(res.can?.length ? { can: res.can } : {}) }
      : this.unexpected(res);
  }

  async callSay(callId: string, text: string): Promise<string> {
    const res = await this.send({ type: 'callSay', callId, text });
    return res.type === 'callReply' ? res.text : this.unexpected(res);
  }

  async callProgress(callId: string): Promise<CallProgress> {
    const res = await this.send({ type: 'callProgress', callId });
    return res.type === 'callProgress'
      ? { activity: res.activity ?? null, text: res.text ?? null }
      : this.unexpected(res);
  }

  async callEnd(callId: string): Promise<void> {
    const res = await this.send({ type: 'callEnd', callId });
    if (res.type !== 'callEnded') this.unexpected(res);
  }

  async callRinging(callId: string, blocked = false): Promise<void> {
    const res = await this.send({ type: 'callRinging', callId, ...(blocked ? { blocked: true } : {}) });
    if (res.type !== 'done') this.unexpected(res);
  }

  async pendingCalls(): Promise<RemotePendingCall[]> {
    const res = await this.send({ type: 'pendingCalls' });
    return res.type === 'pendingCalls' ? res.calls : this.unexpected(res);
  }

  /** One action of `phone.rs`; `T` is its answer (`Phone*` in the protocol). */
  async act<T = Record<string, never>>(action: PhoneAction): Promise<T> {
    const res = await this.send({ type: 'do', action });
    return res.type === 'done' ? (res.data as T) : this.unexpected(res);
  }

  async keepRights(rights: PhoneRights): Promise<void> {
    const res = await this.send({ type: 'keepRights', rights });
    if (res.type !== 'done') this.unexpected(res);
  }

  async wake(mac: string, targets: string[]): Promise<void> {
    if (!this.native.wake) throw new DeskRemoteError('unsupported', 'Ta wersja aplikacji nie umie budzić komputera');
    await this.native.wake(mac, targets).catch((e) => { throw mapNativeError(e); });
  }

  /**
   * `payload` is the QR code (`desk://pair/...`). Dials the desktop and redeems the token.
   * An older Desk refuses `connect` before it looks at the token, so the same token still pairs.
   */
  async pair(payload: string, deviceName = 'Desk Mobile', rights?: PhoneRights): Promise<PairResult> {
    const p = parsePairingCode(payload);
    this.hostInfo = { node: p.node, relay: p.relay, addrs: p.addrs };
    await this.dropConnection();
    this.checkOpen();
    // The client that this process may still have for the same computer can hang on a lost connection.
    await this.ensureConnected(true);
    const plain = { type: 'pair', token: p.token, name: deviceName } as const;
    const res = await (rights
      ? this.send({ ...plain, type: 'connect', rights }).catch((e) => {
          if (e instanceof DeskRemoteError && e.code === 'bad_request') return this.send(plain);
          throw e;
        })
      : this.send(plain));
    if (res.type !== 'paired') this.unexpected(res);
    const now = Math.floor(Date.now() / 1000);
    return {
      paired: true,
      device: { name: deviceName, nodeId: p.node, pairedAt: now, lastSeen: now, terminalAccess: rights?.sessions ?? false, route: null },
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.dropConnection();
  }
}
