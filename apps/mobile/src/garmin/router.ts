import type { RemotePermissionRequest } from '@desk2/protocol';
import type { SavedHost, SavedHosts } from '../pairingStore';
import type { DeskTransport, StartedCall } from '../transport';
import {
  buildComputerListPacket,
  GARMIN_MAX_COMPUTERS,
  GARMIN_SHORT_ID_LEN,
  type ComputerListSnapshotEntry,
  type PhoneComputerListMessage,
} from './protocol';

/**
 * Restricted Desk transport surface exposed to the Garmin bridge.
 *
 * SECURITY: Intentionally omits `answerPermission` and generic `act` so the watch bridge has NO
 * code path that can approve or reject `ConsentCard` requests — only read-only `listPermissions`
 * (to report `ap: 1` pointing the owner to the phone) and voice-call RPCs.
 */
export type GarminDeskTransport = Pick<DeskTransport, 'callStart' | 'callSay' | 'callEnd'> &
  Partial<Pick<DeskTransport, 'callProgress' | 'listPermissions' | 'getDeskInfo'>> & {
    /** Optional encrypted audio transcription hook on the selected desktop (e.g. TinyASR/Parakeet). */
    transcribeAudio?: (audio: {
      format: 'opus' | 'adpcm';
      sampleRate: 8000 | 16000;
      rawBytes: Uint8Array;
      pcm16At16k?: Int16Array;
      wavBytes?: Uint8Array;
    }) => Promise<string>;
  };

export interface GarminComputerEntry {
  host: SavedHost;
  name: string;
  online: boolean;
  working: number;
  meta?: string;
  transport: GarminDeskTransport;
}

export interface GarminComputerRegistry {
  /** All currently paired computers from `pairingStore.ts` (order preserved, max 10). */
  computers: readonly GarminComputerEntry[];
  /** Node id of the currently selected computer in the phone (`pairingStore.at`). */
  activeNode: string | null;
}

export type ResolveComputerResult =
  | { ok: true; computer: GarminComputerEntry }
  | { ok: false; code: 'PC_UNKNOWN' | 'IROH_UNREACHABLE'; message: string; computer?: GarminComputerEntry };

/** Short computer ID sent over BLE (first 8 chars of `SavedHost.node`, per `PROTOCOL.md`). */
export function computerShortId(node: string): string {
  return node.slice(0, GARMIN_SHORT_ID_LEN);
}

/** Verifies that `node` genuinely exists in `pairingStore` (`SavedHosts`). */
export function isPairedHost(saved: SavedHosts, node: string): boolean {
  return saved.hosts.some((h) => h.node === node);
}

/**
 * Strips any consent-mutating methods from a full `DeskTransport` / `IrohTransport` before passing
 * it to the Garmin bridge. Defense in depth: even at runtime the Garmin target cannot answer consents.
 */
export function toGarminDeskTransport(
  transport: DeskTransport & Partial<Pick<GarminDeskTransport, 'transcribeAudio'>>,
): GarminDeskTransport {
  const safe: GarminDeskTransport = {
    callStart: (opts?: { project?: string | null; incomingId?: string | null }): Promise<StartedCall> =>
      transport.callStart(opts),
    callSay: (callId: string, text: string): Promise<string> => transport.callSay(callId, text),
    callEnd: (callId: string): Promise<void> => transport.callEnd(callId),
    listPermissions: (): Promise<RemotePermissionRequest[]> => transport.listPermissions(),
    getDeskInfo: () => transport.getDeskInfo(),
  };
  if (typeof transport.callProgress === 'function') {
    safe.callProgress = (callId: string) => transport.callProgress!(callId);
  }
  if (typeof transport.transcribeAudio === 'function') {
    safe.transcribeAudio = (audio) => transport.transcribeAudio!(audio);
  }
  return safe;
}

/**
 * Strictly resolves the destination computer for a Garmin session:
 * - If `requestedPcId` is non-empty: matches ONLY against `registry.computers` (exact `host.node`
 *   or unique 8-char `shortId`). NEVER silently falls back to `activeNode` or `computers[0]`.
 * - If `requestedPcId` is empty (`""`): resolves `registry.activeNode` and verifies it exists in
 *   `registry.computers`. NEVER silently falls back to another computer.
 * - Rejects offline computers immediately with `IROH_UNREACHABLE`.
 */
export function resolveGarminComputer(
  registry: GarminComputerRegistry,
  requestedPcId: string,
): ResolveComputerResult {
  const paired = registry.computers.slice(0, GARMIN_MAX_COMPUTERS);
  const targetId = requestedPcId.trim();

  if (paired.length === 0) {
    return {
      ok: false,
      code: 'PC_UNKNOWN',
      message: 'Brak sparowanych komputerów w aplikacji Desk.',
    };
  }

  let matched: GarminComputerEntry | undefined;

  if (targetId.length > 0) {
    const exact = paired.find((entry) => entry.host.node === targetId);
    if (exact) {
      matched = exact;
    } else if (targetId.length === GARMIN_SHORT_ID_LEN) {
      const prefixMatches = paired.filter((entry) => computerShortId(entry.host.node) === targetId);
      if (prefixMatches.length > 1) {
        return {
          ok: false,
          code: 'PC_UNKNOWN',
          message: 'Niejednoznaczny identyfikator komputera. Odśwież listę na zegarku.',
        };
      }
      matched = prefixMatches[0];
    }
    if (!matched) {
      return {
        ok: false,
        code: 'PC_UNKNOWN',
        message: 'Wybrany komputer nie jest sparowany z tym telefonem.',
      };
    }
  } else {
    if (!registry.activeNode) {
      return {
        ok: false,
        code: 'PC_UNKNOWN',
        message: 'Nie wybrano aktywnego komputera w telefonie.',
      };
    }
    matched = paired.find((entry) => entry.host.node === registry.activeNode);
    if (!matched) {
      return {
        ok: false,
        code: 'PC_UNKNOWN',
        message: 'Aktywny komputer nie znajduje się już na liście sparowanych.',
      };
    }
  }

  if (!matched.online) {
    return {
      ok: false,
      code: 'IROH_UNREACHABLE',
      message: 'Wybrany komputer jest offline lub uśpiony.',
      computer: matched,
    };
  }

  return { ok: true, computer: matched };
}

/** Builds the `"st"` watch computer-list snapshot from the paired registry (max 10, < 450 B). */
export function buildComputerSnapshot(registry: GarminComputerRegistry): PhoneComputerListMessage {
  const paired = registry.computers.slice(0, GARMIN_MAX_COMPUTERS);
  const activeIdx = registry.activeNode
    ? Math.max(
        0,
        paired.findIndex((c) => c.host.node === registry.activeNode),
      )
    : 0;

  const entries: ComputerListSnapshotEntry[] = paired.map((c) => {
    const defaultMeta = !c.online
      ? 'Offline'
      : c.working > 0
        ? `Połączony · ${c.working} pracują`
        : 'Połączony · gotowy';
    return {
      shortId: computerShortId(c.host.node),
      name: c.host.label?.trim() || c.name || computerShortId(c.host.node),
      online: c.online,
      working: c.working,
      meta: c.meta ?? defaultMeta,
    };
  });

  return buildComputerListPacket(entries, activeIdx);
}
