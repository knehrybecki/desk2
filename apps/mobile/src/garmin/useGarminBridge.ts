import { useEffect, useMemo, useRef } from 'react';
import {
  createNativeGarminTransport,
  DEFAULT_GARMIN_WATCH_APP_ID,
  loadDeskGarmin,
  type GarminWatchTransport,
} from '../../modules/desk-garmin/src';
import { loadHosts, type SavedHost } from '../pairingStore';
import type { DeskTransport } from '../transport';
import type { GarminTranscriber } from './audioPipeline';
import { GarminBridge, type GarminVoiceDispatcher } from './bridge';
import {
  computerShortId,
  toGarminDeskTransport,
  type GarminComputerEntry,
  type GarminComputerRegistry,
} from './router';

export interface GarminComputerSource {
  host: SavedHost;
  transport: DeskTransport;
  name?: string;
  online: boolean;
  working: number;
  meta?: string;
}

export interface UseGarminBridgeOptions {
  /** Paired computers from `useDeskTransport` enriched with online/working state. */
  computers: readonly GarminComputerSource[];
  /** Active computer node id from `pairingStore.at` / `useDeskTransport`. */
  activeNode: string | null;
  /** Optional custom watch app UUID (defaults to `DEFAULT_GARMIN_WATCH_APP_ID`). */
  watchAppId?: string;
  /** Optional injected watch transport (defaults to native `DeskGarmin` when linked). */
  watchTransport?: GarminWatchTransport | null;
  /** Optional custom STT cascade. */
  transcriber?: GarminTranscriber;
  /** Optional custom voice dispatcher. */
  dispatchVoiceCommand?: GarminVoiceDispatcher;
}

/**
 * Wires the optional native Garmin Connect IQ bridge to Desk's multi-computer `pairingStore` state.
 * Safe no-op when `DeskGarmin` native module or Garmin SDK is not present (e.g. Expo Go / CI / web).
 */
export function useGarminBridge(options: UseGarminBridgeOptions): void {
  const {
    computers,
    activeNode,
    watchAppId = DEFAULT_GARMIN_WATCH_APP_ID,
    watchTransport,
    transcriber,
    dispatchVoiceCommand,
  } = options;

  const transport = useMemo<GarminWatchTransport | null>(() => {
    if (watchTransport !== undefined) return watchTransport;
    const native = loadDeskGarmin();
    if (!native) return null;
    const wrapped = createNativeGarminTransport(native);
    return wrapped.sdkLinked ? wrapped : null;
  }, [watchTransport]);

  const registry = useMemo<GarminComputerRegistry>(
    () => ({
      activeNode,
      computers: computers.map(
        (c): GarminComputerEntry => ({
          host: c.host,
          name: c.host.label?.trim() || c.name?.trim() || computerShortId(c.host.node),
          online: c.online,
          working: c.working,
          meta: c.meta,
          transport: toGarminDeskTransport(c.transport),
        }),
      ),
    }),
    [activeNode, computers],
  );

  const registryRef = useRef<GarminComputerRegistry>(registry);
  registryRef.current = registry;

  const bridgeRef = useRef<GarminBridge | null>(null);

  useEffect(() => {
    if (!transport) return;
    const bridge = new GarminBridge({
      watch: transport,
      getRegistry: () => registryRef.current,
      verifyPairingStore: loadHosts,
      transcriber,
      dispatchVoiceCommand,
    });
    bridgeRef.current = bridge;
    void bridge.start(watchAppId).catch(() => {});
    return () => {
      bridgeRef.current = null;
      void bridge.dispose();
    };
  }, [dispatchVoiceCommand, transcriber, transport, watchAppId]);

  // Push fresh computer list snapshots to the watch whenever computers or their status change.
  const snapshotKey = useMemo(
    () =>
      `${activeNode ?? ''}|${registry.computers
        .map((c) => `${c.host.node}:${c.name}:${c.online ? 1 : 0}:${c.working}:${c.meta ?? ''}`)
        .join(',')}`,
    [activeNode, registry.computers],
  );

  useEffect(() => {
    if (!bridgeRef.current) return;
    void bridgeRef.current.pushComputerList().catch(() => {});
  }, [snapshotKey]);
}
