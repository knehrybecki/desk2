import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';

export interface GarminNativeStatus {
  sdkLinked: boolean;
  started: boolean;
  connected: boolean;
  deviceName: string | null;
  platform: 'android' | 'ios';
}

export interface GarminNativeMessageEvent {
  /** UTF-8 JSON object from the watch; binary `"b"` is carried either in `binaryBase64` or as JSON bytes. */
  json: string;
  /** Optional base64 payload for the binary `"b"` field of `"d"` chunks. */
  binaryBase64?: string | null;
}

export interface GarminNativeConnectionEvent {
  connected: boolean;
  deviceName?: string | null;
  sdkLinked: boolean;
}

/**
 * Low-level Expo native module (`DeskGarmin`).
 * Compiles cleanly even when Garmin Connect IQ Mobile SDK (AAR / XCFramework) is not yet bundled;
 * in that state `isSdkLinked()` returns `false` and `start()` / `sendMessage()` return `false` safely.
 */
export interface DeskGarminNative {
  isSdkLinked(): boolean;
  getStatus(): Promise<GarminNativeStatus>;
  start(watchAppId: string): Promise<boolean>;
  stop(): Promise<void>;
  sendMessage(payloadJson: string): Promise<boolean>;
  /** iOS only: forwards `desk://` Connect IQ device-selection return URLs when SDK is linked. */
  handleOpenUrl?(url: string): Promise<boolean>;
  addListener?(eventName: 'onGarminMessage', listener: (ev: GarminNativeMessageEvent) => void): { remove(): void };
  addListener?(eventName: 'onGarminConnectionChange', listener: (ev: GarminNativeConnectionEvent) => void): { remove(): void };
}

/**
 * Transport abstraction used by `apps/mobile/src/garmin/` so protocol logic, tests, and future
 * background adapters never depend directly on Expo or Garmin SDK globals.
 */
export interface GarminWatchTransport {
  readonly sdkLinked: boolean;
  start(watchAppId: string): Promise<boolean>;
  stop(): Promise<void>;
  send(message: Record<string, unknown>): Promise<boolean>;
  onMessage(listener: (raw: unknown) => void): () => void;
  onConnectionChange?(listener: (ev: GarminNativeConnectionEvent) => void): () => void;
}

/** Watch app UUID matching `apps/garmin/manifest.xml` (`d35c93014a7b4f1e9c2d8a1e7b6f5001`), dashed for iOS `UUID(uuidString:)` + Android `IQApp`. */
export const DEFAULT_GARMIN_WATCH_APP_ID = 'd35c9301-4a7b-4f1e-9c2d-8a1e7b6f5001';

/**
 * Loads the optional `DeskGarmin` native module on iOS and Android; returns `null` on web, Expo Go,
 * or test environments where the native module is absent.
 */
export function loadDeskGarmin(): DeskGarminNative | null {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return null;
  try {
    return requireOptionalNativeModule<DeskGarminNative>('DeskGarmin');
  } catch {
    return null;
  }
}

/** Adapts `DeskGarminNative` into the pure-JS `GarminWatchTransport` interface. */
export function createNativeGarminTransport(native: DeskGarminNative): GarminWatchTransport {
  return {
    get sdkLinked() {
      try {
        return native.isSdkLinked();
      } catch {
        return false;
      }
    },
    start(watchAppId: string) {
      return native.start(watchAppId);
    },
    stop() {
      return native.stop();
    },
    send(message: Record<string, unknown>) {
      return native.sendMessage(JSON.stringify(message));
    },
    onMessage(listener: (raw: unknown) => void) {
      if (typeof native.addListener !== 'function') return () => {};
      const sub = native.addListener('onGarminMessage', (ev) => {
        try {
          const parsed = JSON.parse(ev.json) as Record<string, unknown>;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof ev.binaryBase64 === 'string' && ev.binaryBase64.length > 0) {
            parsed.b = { b64: ev.binaryBase64 };
          }
          listener(parsed);
        } catch {
          // Ignore malformed native bridge JSON payloads.
        }
      });
      return () => sub.remove();
    },
    onConnectionChange(listener: (ev: GarminNativeConnectionEvent) => void) {
      if (typeof native.addListener !== 'function') return () => {};
      const sub = native.addListener('onGarminConnectionChange', listener);
      return () => sub.remove();
    },
  };
}
