import type {
  PhoneAction,
  PhoneFrontEventBatch,
  PhoneFrontEventsPage,
  PhoneFrontFixResult,
  PhoneFrontShotChunk,
  PhoneFrontState,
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
import type { CallAudioEvent, CallAudioHandle, CallProgress, DeskInfoResult, DeskTransport, PairResult, StartedCall } from './transport';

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
  startKeepAlive?(secretKeyHex: string, places: string, notices: boolean, english: boolean): Promise<boolean>;
  clearNotices?(node: string): Promise<void>;
  setOpenChat?(node: string | null, chat: string | null): void;
  /** iPhone only, see `modules/desk-iroh`. */
  setNoticeNames?(names: string): void;
  noticesStopped?(): boolean;
  keepAliveRunning?(): boolean;
  packageName?(): string | null;
  clearStop?(): void;
  startCallAudio?(handle: number, callId: string, speaker: boolean, phoneEars: boolean): Promise<boolean>;
  setCallAudioSpeaker?(speaker: boolean): void;
  setCallAudioMuted?(muted: boolean): void;
  bargeInCallAudio?(): void;
  stopCallAudio?(): Promise<void>;
  addListener?(eventName: 'onCallAudioEvent', listener: (ev: { json: string }) => void): { remove(): void };
  addListener?(eventName: 'onCallAudioLevel', listener: (ev: { level: number; source?: 'user' | 'agent' }) => void): { remove(): void };
}

/** Where the desktop is; what the phone remembers after pairing. */
export interface PairedHost {
  node: string;
  relay: string | null;
  addrs: string[];
}

/** A computer as the background service of Android knows it. `name` is empty when there is only one. */
export interface NoticePlace { host: PairedHost; name: string }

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

  /** Android: hands the connections of all computers to the background service, which shows the notices when `on`. */
  async keepAlive(on: boolean, language: 'pl' | 'en', places: NoticePlace[] = []): Promise<void> {
    if (!this.hostInfo) return;
    const all = places.length ? places : [{ host: this.hostInfo, name: '' }];
    await this.native.startKeepAlive?.(this.secretKey, JSON.stringify(all.map(({ host: { node, relay, addrs }, name }) => ({ node, relay, addrs, name }))), on, language === 'en');
  }

  /** Android: takes away what the service shows of this computer. */
  async clearNotices(): Promise<void> {
    if (this.hostInfo) await this.native.clearNotices?.(this.hostInfo.node);
  }

  /** iPhone: the names that stand over the notifications, by tag. */
  setNoticeNames(names: Record<string, string>): void {
    this.native.setNoticeNames?.(JSON.stringify(names));
  }

  /** Android: "Stop" was tapped in the ongoing notification. */
  noticesStopped(): boolean {
    return this.native.noticesStopped?.() ?? false;
  }

  /** Android: whether the keep-alive background service is currently running. */
  keepAliveRunning(): boolean | undefined {
    return this.native.keepAliveRunning?.();
  }

  /** Android: application id of the running APK. */
  packageName(): string | null | undefined {
    return this.native.packageName?.();
  }

  /** The user has decided what happens after the stop; the next `keepAlive` counts again. */
  clearStop(): void {
    this.native.clearStop?.();
  }

  /** Which conversation is on the screen: only this one needs no notice while the app is `inFront`. */
  setOpenChat(chat: string | null, inFront: boolean): void {
    this.native.setOpenChat?.(inFront ? this.hostInfo?.node ?? null : null, chat);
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

  async openCallAudio(
    callId: string,
    opts: { speaker: boolean; phoneEars: boolean; onEvent(e: CallAudioEvent): void; onLevel(level: number, source?: 'user' | 'agent'): void },
  ): Promise<CallAudioHandle> {
    if (typeof this.native.startCallAudio !== 'function') {
      throw new DeskRemoteError('unsupported', 'native call audio is not available');
    }
    this.checkOpen();
    const handle = await this.ensureConnected();
    this.checkOpen();
    const subs: Array<{ remove(): void }> = [];
    if (typeof this.native.addListener === 'function') {
      subs.push(
        this.native.addListener('onCallAudioEvent', ({ json }) => {
          try {
            const parsed = JSON.parse(json) as CallAudioEvent;
            if (parsed && typeof parsed.kind === 'string') opts.onEvent(parsed);
          } catch {
            // Ignore malformed JSON events.
          }
        }),
      );
      subs.push(
        this.native.addListener('onCallAudioLevel', ({ level, source }) => {
          if (typeof level === 'number' && Number.isFinite(level)) opts.onLevel(level, source);
        }),
      );
    }
    try {
      await this.native.startCallAudio(handle, callId, opts.speaker, opts.phoneEars);
    } catch (e) {
      subs.forEach((s) => s.remove());
      throw mapNativeError(e);
    }
    let stopped = false;
    return {
      setSpeaker: (speaker) => { if (!stopped) this.native.setCallAudioSpeaker?.(speaker); },
      setMuted: (muted) => { if (!stopped) this.native.setCallAudioMuted?.(muted); },
      bargeIn: () => { if (!stopped) this.native.bargeInCallAudio?.(); },
      stop: async () => {
        if (stopped) return;
        stopped = true;
        subs.forEach((s) => s.remove());
        await this.native.stopCallAudio?.().catch(() => {});
      },
    };
  }

  /** Streams microphone audio over the encrypted iroh link to Desk's TinyASR engine for live dictation. */
  async openDictationAudio(opts: {
    onEvent(e: CallAudioEvent): void;
    onLevel?(level: number, source?: 'user' | 'agent'): void;
  }): Promise<CallAudioHandle> {
    return this.openCallAudio('__dictate__', {
      speaker: false,
      phoneEars: false,
      onEvent: opts.onEvent,
      onLevel: (level, source) => opts.onLevel?.(level, source),
    });
  }

  async callEnd(callId: string): Promise<void> {
    const res = await this.send({ type: 'callEnd', callId });
    if (res.type !== 'callEnded') this.unexpected(res);
  }

  async callRinging(callId: string, blocked = false): Promise<void> {
    const res = await this.send({ type: 'callRinging', callId, ...(blocked ? { blocked: true } : {}) });
    if (res.type !== 'done') this.unexpected(res);
  }

  async callAllowBotOpenai(callId: string): Promise<void> {
    const res = await this.send({ type: 'callAllowBotOpenai', callId });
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

  /** Frontend screen check state for a known project (`Action::FrontState` without `afterSeq`). */
  async frontState(path: string, dir?: string): Promise<PhoneFrontState | null> {
    return this.act<PhoneFrontState | null>({
      kind: 'frontState',
      path,
      ...(dir ? { dir } : {}),
    });
  }

  /** Ordered phone-safe event batches since `afterSeq` (`Action::FrontState` with `afterSeq`). */
  async frontEventsSince(
    path: string,
    afterSeq: number,
    dir?: string,
    epoch?: string,
  ): Promise<PhoneFrontEventsPage> {
    const res = await this.act<{
      epoch?: string;
      seq?: number;
      resync?: boolean;
      events?: PhoneFrontEventBatch[];
    }>({
      kind: 'frontState',
      path,
      afterSeq,
      ...(dir ? { dir } : {}),
      ...(epoch ? { epoch } : {}),
    });
    return {
      epoch: res?.epoch,
      seq: res?.seq,
      resync: Boolean(res?.resync),
      events: res?.events ?? [],
    };
  }

  /** One base64 chunk of a view screenshot (`name`) or cropped problem (`problemId`), width clamped to `picture::WIDTHS` (100..=2000). */
  async frontShot(opts: {
    path: string;
    dir?: string;
    name?: string;
    problemId?: string;
    width: number;
    offset?: number;
  }): Promise<PhoneFrontShotChunk> {
    const width = Math.max(100, Math.min(2000, Math.round(opts.width)));
    return this.act<PhoneFrontShotChunk>({
      kind: 'frontShot',
      path: opts.path,
      ...(opts.dir ? { dir: opts.dir } : {}),
      ...(opts.name ? { name: opts.name } : {}),
      ...(opts.problemId ? { problemId: opts.problemId } : {}),
      width,
      offset: opts.offset ?? 0,
    });
  }

  /** Dispatch a fix task for one or more frontend problems (`Action::FrontFix`). */
  async frontFix(path: string, problemIds: string[], dir?: string): Promise<PhoneFrontFixResult> {
    return this.act<PhoneFrontFixResult>({
      kind: 'frontFix',
      path,
      ...(dir ? { dir } : {}),
      problemIds,
    });
  }

  /** Mark a frontend problem as intentional ("to celowe") or undo it (`Action::FrontKeep`). */
  async frontKeep(path: string, problemId: string, kept: boolean, dir?: string): Promise<PhoneFrontState | null> {
    return this.act<PhoneFrontState | null>({
      kind: 'frontKeep',
      path,
      ...(dir ? { dir } : {}),
      problemId,
      kept,
    });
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

  /** Hangs up till the next request: an open connection wakes the phone every 5 s. What is on its way still arrives. */
  async rest(): Promise<void> {
    await this.dropConnection();
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.dropConnection();
  }
}
