import type { GarminWatchTransport } from '../../modules/desk-garmin/src';
import { DeskRemoteError } from '../irohTransport';
import type { SavedHosts } from '../pairingStore';
import {
  AudioPreparationError,
  createGarminTranscriber,
  prepareGarminAudio,
  type GarminTranscriber,
  type PrepareAudioOptions,
} from './audioPipeline';
import {
  buildErrorPacket,
  buildProgressPacket,
  buildReplyPacket,
  CONSENT_PHONE_ONLY_MESSAGE,
  parseWatchMessage,
  type GarminErrorCode,
  type PhoneToWatchMessage,
} from './protocol';
import {
  GarminChunkReassembler,
  type AssembledAudioSession,
  type GarminReassemblerOptions,
} from './reassembler';
import {
  buildComputerSnapshot,
  isPairedHost,
  resolveGarminComputer,
  type GarminComputerEntry,
  type GarminComputerRegistry,
} from './router';

/**
 * Voice command dispatched to the selected computer.
 * Always targets **Rozmowy głosowe** (`voice: true`, `destination: 'voice'`, `source: 'garmin'`).
 */
export interface GarminVoiceCommand {
  readonly sessionId: string;
  readonly pcNode: string;
  readonly text: string;
  readonly voice: true;
  readonly destination: 'voice';
  readonly source: 'garmin';
}

export interface GarminVoiceReply {
  readonly agentName: string;
  readonly agentBrand: string;
  readonly bodyText: string;
  /** True when the agent paused on a `ConsentCard` — watch only tells the user to open the phone. */
  readonly needsApproval: boolean;
}

export type GarminVoiceDispatcher = (
  command: GarminVoiceCommand,
  computer: GarminComputerEntry,
  signal: AbortSignal,
) => Promise<GarminVoiceReply>;

export interface GarminBridgeOptions {
  watch: GarminWatchTransport;
  /** Live multi-computer registry from `useDeskTransport` / `pairingStore.ts`. */
  getRegistry: () => GarminComputerRegistry;
  /**
   * Optional persistence check against `pairingStore.ts` (`loadHosts`).
   * When supplied, every command verifies that the target `node` still exists in `pairingStore`
   * immediately before dispatching over `iroh`.
   */
  verifyPairingStore?: () => Promise<SavedHosts>;
  transcriber?: GarminTranscriber;
  prepareAudioOptions?: PrepareAudioOptions;
  dispatchVoiceCommand?: GarminVoiceDispatcher;
  reassemblerOptions?: Omit<GarminReassemblerOptions, 'onTimeout'>;
}

function mapDeskError(error: unknown): { code: GarminErrorCode; message: string } {
  if (error instanceof AudioPreparationError) {
    return { code: 'PROTOCOL_ERROR', message: error.message };
  }
  if (error instanceof DeskRemoteError) {
    switch (error.code) {
      case 'locked':
        return { code: 'PC_LOCKED', message: 'Wybrany komputer jest zablokowany.' };
      case 'unreachable':
      case 'timeout':
      case 'not_paired':
        return { code: 'IROH_UNREACHABLE', message: 'Wybrany komputer nie odpowiada lub jest uśpiony.' };
      default:
        return { code: 'AGENT_ERROR', message: error.message || 'Błąd komunikacji z komputerem.' };
    }
  }
  const text = error instanceof Error ? error.message : String(error);
  return { code: 'AGENT_ERROR', message: text || 'Nie udało się wykonać polecenia.' };
}

/**
 * Default encrypted Desk voice dispatcher using the existing `callStart` -> `callSay` -> `callEnd`
 * voice-call RPC on the selected computer so the conversation lands in **Rozmowy głosowe**.
 *
 * Read-only `listPermissions()` before/after detects whether the agent paused on a `ConsentCard`
 * so the watch displays `ap: 1` ("Otwórz w telefonie — bez zgody z zegarka"). This dispatcher NEVER
 * calls `answerPermission` or any consent-mutating endpoint.
 */
export const dispatchViaDeskVoiceCall: GarminVoiceDispatcher = async (command, computer, signal) => {
  if (signal.aborted) {
    return { agentName: 'Desk', agentBrand: 'desk', bodyText: '', needsApproval: false };
  }

  let beforePermIds = new Set<string>();
  if (computer.transport.listPermissions) {
    try {
      const existing = await computer.transport.listPermissions();
      beforePermIds = new Set(existing.map((p) => p.id));
    } catch {
      // Best-effort snapshot; permission listing may not be granted to this phone.
    }
  }

  const started = await computer.transport.callStart({ project: null });
  const callId = started.callId;
  try {
    if (signal.aborted) {
      return { agentName: 'Desk', agentBrand: 'desk', bodyText: '', needsApproval: false };
    }
    const replyText = await computer.transport.callSay(callId, command.text);

    let needsApproval = false;
    if (computer.transport.listPermissions) {
      try {
        const after = await computer.transport.listPermissions();
        needsApproval = after.some((p) => !beforePermIds.has(p.id));
      } catch {
        // Ignore read-only check failure; reply text is still valid.
      }
    }

    return {
      agentName: 'Desk',
      agentBrand: 'desk',
      bodyText: needsApproval && !replyText.trim() ? CONSENT_PHONE_ONLY_MESSAGE : replyText,
      needsApproval,
    };
  } finally {
    await computer.transport.callEnd(callId).catch(() => {});
  }
};

/**
 * Coordinates BLE watch sessions (`apps/garmin/PROTOCOL.md`) with paired Desk computers (`pairingStore.ts`):
 * - Answers `"hi"` and computer changes with compact `"st"` snapshots
 * - Validates target `pcId` strictly against paired computers (never silently falls back to another PC)
 * - Reassembles sequenced `<= 448 B` chunks with dedup, out-of-order support, ACK (`"k"`), size/20 s caps, timeout
 * - Decodes Plan B IMA ADPCM -> PCM16 or forwards Ogg/Opus through desktop/phone STT
 * - Sends recognized commands ONLY to the chosen computer in **Rozmowy głosowe** (`voice: true`)
 * - Enforces hard consent security: the watch can NEVER approve or reject a `ConsentCard`
 */
export class GarminBridge {
  private readonly watch: GarminWatchTransport;
  private readonly getRegistry: () => GarminComputerRegistry;
  private readonly verifyPairingStore?: () => Promise<SavedHosts>;
  private readonly transcriber: GarminTranscriber;
  private readonly prepareAudioOptions?: PrepareAudioOptions;
  private readonly dispatchVoiceCommand: GarminVoiceDispatcher;
  private readonly reassembler: GarminChunkReassembler;

  /** Maps an active recording `sessionId` to the exact resolved `host.node` pinned at `"b"`. */
  private readonly pinnedNodes = new Map<string, string>();
  /** In-flight STT/agent AbortControllers keyed by `sessionId`, cancelled immediately on `"x"`. */
  private readonly inflight = new Map<string, AbortController>();
  private unsubscribeMsg: (() => void) | null = null;
  private unsubscribeConn: (() => void) | null = null;
  private disposed = false;

  constructor(options: GarminBridgeOptions) {
    this.watch = options.watch;
    this.getRegistry = options.getRegistry;
    this.verifyPairingStore = options.verifyPairingStore;
    this.transcriber = options.transcriber ?? createGarminTranscriber();
    this.prepareAudioOptions = options.prepareAudioOptions;
    this.dispatchVoiceCommand = options.dispatchVoiceCommand ?? dispatchViaDeskVoiceCall;
    this.reassembler = new GarminChunkReassembler({
      ...options.reassemblerOptions,
      onTimeout: (sessionId, error) => {
        this.pinnedNodes.delete(sessionId);
        void this.sendToWatch(error);
      },
    });
  }

  /** Subscribes to watch events and initializes the native transport (if SDK is linked). */
  async start(watchAppId: string): Promise<boolean> {
    if (this.disposed) return false;
    this.stopListeners();
    this.unsubscribeMsg = this.watch.onMessage((raw) => {
      void this.handleRawMessage(raw);
    });
    if (this.watch.onConnectionChange) {
      this.unsubscribeConn = this.watch.onConnectionChange((ev) => {
        if (ev.connected) {
          void this.pushComputerList();
        }
      });
    }
    return this.watch.start(watchAppId);
  }

  /** Stops all active transfers, aborts in-flight jobs, and unsubscribes from watch events. */
  async stop(): Promise<void> {
    this.stopListeners();
    this.reassembler.dispose();
    this.pinnedNodes.clear();
    for (const controller of this.inflight.values()) {
      controller.abort();
    }
    this.inflight.clear();
    await this.watch.stop().catch(() => {});
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.stop();
  }

  /** Pushes the current `"st"` snapshot of paired computers to the watch. */
  async pushComputerList(): Promise<boolean> {
    if (this.disposed) return false;
    const snapshot = buildComputerSnapshot(this.getRegistry());
    return this.sendToWatch(snapshot);
  }

  /** Entry point for one inbound watch dictionary (also callable directly in tests). */
  async handleRawMessage(raw: unknown): Promise<void> {
    if (this.disposed) return;

    const parsed = parseWatchMessage(raw);
    if (!parsed.ok) {
      if (parsed.code === 'CONSENT_FORBIDDEN') {
        await this.sendToWatch(
          buildErrorPacket(parsed.sessionId || 'consent', 'CONSENT_FORBIDDEN', parsed.detail),
        );
      } else if (parsed.sessionId) {
        await this.sendToWatch(buildErrorPacket(parsed.sessionId, 'PROTOCOL_ERROR', parsed.detail));
      }
      return;
    }

    const msg = parsed.message;
    switch (msg.t) {
      case 'hi': {
        await this.pushComputerList();
        return;
      }

      case 'b': {
        const resolved = resolveGarminComputer(this.getRegistry(), msg.c);
        if (!resolved.ok) {
          await this.sendToWatch(buildErrorPacket(msg.s, resolved.code, resolved.message));
          if (resolved.code === 'PC_UNKNOWN') {
            await this.pushComputerList();
          }
          return;
        }

        if (this.verifyPairingStore) {
          const persisted = await this.verifyPairingStore();
          if (!isPairedHost(persisted, resolved.computer.host.node)) {
            await this.sendToWatch(
              buildErrorPacket(msg.s, 'PC_UNKNOWN', 'Wybrany komputer nie jest już sparowany z telefonem.'),
            );
            await this.pushComputerList();
            return;
          }
        }

        this.pinnedNodes.set(msg.s, resolved.computer.host.node);
        const res = this.reassembler.handleBegin(msg);
        if (res.kind === 'ack') {
          await this.sendToWatch(res.ack);
        } else if (res.kind === 'error') {
          this.pinnedNodes.delete(msg.s);
          await this.sendToWatch(res.error);
        }
        return;
      }

      case 'd': {
        const res = this.reassembler.handleData(msg);
        if (res.kind === 'ack') {
          await this.sendToWatch(res.ack);
        } else if (res.kind === 'error') {
          this.pinnedNodes.delete(msg.s);
          await this.sendToWatch(res.error);
        }
        return;
      }

      case 'e': {
        const res = this.reassembler.handleEnd(msg);
        if (res.kind === 'ack') {
          await this.sendToWatch(res.ack);
          return;
        }
        if (res.kind === 'error') {
          this.pinnedNodes.delete(msg.s);
          await this.sendToWatch(res.error);
          return;
        }
        if (res.kind === 'complete') {
          const pinnedNode = this.pinnedNodes.get(msg.s);
          this.pinnedNodes.delete(msg.s);
          await this.sendToWatch(res.ack);
          await this.processCompletedSession(res.session, pinnedNode ?? res.session.computerId);
        }
        return;
      }

      case 'x': {
        this.reassembler.handleCancel(msg);
        this.pinnedNodes.delete(msg.s);
        const running = this.inflight.get(msg.s);
        if (running) {
          running.abort();
          this.inflight.delete(msg.s);
        }
        return;
      }
    }
  }

  private async processCompletedSession(session: AssembledAudioSession, targetNodeId: string): Promise<void> {
    const controller = new AbortController();
    this.inflight.set(session.sessionId, controller);
    const { signal } = controller;

    try {
      const target = await this.verifyTargetComputer(session.sessionId, targetNodeId);
      if (!target || signal.aborted) return;

      await this.sendToWatch(buildProgressPacket(session.sessionId, 'stt'));
      if (signal.aborted) return;

      const prepared = prepareGarminAudio(session, this.prepareAudioOptions);
      const rawTranscript = await this.transcriber.transcribe(prepared, target, signal);
      if (signal.aborted) return;

      const transcript = rawTranscript.replace(/\s+/g, ' ').trim();
      if (!transcript) {
        await this.sendToWatch(
          buildErrorPacket(session.sessionId, 'STT_EMPTY', 'Nie rozpoznano mowy w nagraniu.'),
        );
        return;
      }

      await this.sendToWatch(buildProgressPacket(session.sessionId, 'agent', transcript));
      if (signal.aborted) return;

      // Re-verify right before dispatch: never send to a computer that was unpaired during STT.
      const confirmedTarget = await this.verifyTargetComputer(session.sessionId, target.host.node);
      if (!confirmedTarget || signal.aborted) return;

      const command: GarminVoiceCommand = {
        sessionId: session.sessionId,
        pcNode: confirmedTarget.host.node,
        text: transcript,
        voice: true,
        destination: 'voice',
        source: 'garmin',
      };

      const reply = await this.dispatchVoiceCommand(command, confirmedTarget, signal);
      if (signal.aborted) return;

      await this.sendToWatch(
        buildReplyPacket({
          sessionId: session.sessionId,
          agentName: reply.agentName,
          agentBrand: reply.agentBrand,
          heardText: transcript,
          bodyText: reply.bodyText,
          needsApproval: reply.needsApproval,
        }),
      );
    } catch (error) {
      if (signal.aborted) return;
      const mapped = mapDeskError(error);
      await this.sendToWatch(buildErrorPacket(session.sessionId, mapped.code, mapped.message));
    } finally {
      if (this.inflight.get(session.sessionId) === controller) {
        this.inflight.delete(session.sessionId);
      }
    }
  }

  private async verifyTargetComputer(
    sessionId: string,
    targetNodeId: string,
  ): Promise<GarminComputerEntry | null> {
    const resolved = resolveGarminComputer(this.getRegistry(), targetNodeId);
    if (!resolved.ok) {
      await this.sendToWatch(buildErrorPacket(sessionId, resolved.code, resolved.message));
      if (resolved.code === 'PC_UNKNOWN') {
        await this.pushComputerList();
      }
      return null;
    }

    if (this.verifyPairingStore) {
      const persisted = await this.verifyPairingStore();
      if (!isPairedHost(persisted, resolved.computer.host.node)) {
        await this.sendToWatch(
          buildErrorPacket(sessionId, 'PC_UNKNOWN', 'Wybrany komputer nie jest już sparowany z telefonem.'),
        );
        await this.pushComputerList();
        return null;
      }
    }

    return resolved.computer;
  }

  private stopListeners(): void {
    this.unsubscribeMsg?.();
    this.unsubscribeMsg = null;
    this.unsubscribeConn?.();
    this.unsubscribeConn = null;
  }

  private async sendToWatch(message: PhoneToWatchMessage): Promise<boolean> {
    if (this.disposed) return false;
    return this.watch.send(message as unknown as Record<string, unknown>);
  }
}
