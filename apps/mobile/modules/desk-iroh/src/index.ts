import { Platform } from 'react-native';
import { requireNativeModule } from 'expo';

/** What the native module (Swift/Rust on iOS) offers. Strings are JSON on the wire. */
export interface DeskIrohNative {
  /** New iroh secret key, 64 hex chars. The caller keeps it in the Keychain. */
  generateSecretKey(): string;
  /** Public node id of a secret key. */
  publicId(secretKeyHex: string): Promise<string>;
  /** Dials the desktop. `addrs` are optional direct `ip:port` addresses (LAN/dev). */
  connect(secretKeyHex: string, node: string, relay: string | null, addrs: string[]): Promise<number>;
  /** One `RemoteRequest` JSON in, one `RemoteResponse` JSON out, on the client `handle` from `connect`. */
  request(handle: number, json: string): Promise<string>;
  /** Closes only that client. */
  close(handle: number): Promise<void>;
}

export const ANDROID_SOON_MESSAGE = 'Połączenie iroh na Androidzie wkrótce';

/**
 * The native module on iOS; null on Android (the Kotlin side is a stub for now,
 * see android/) and on web, so callers can show `ANDROID_SOON_MESSAGE`.
 */
export function loadDeskIroh(): DeskIrohNative | null {
  if (Platform.OS !== 'ios') return null;
  try {
    return requireNativeModule<DeskIrohNative>('DeskIroh');
  } catch {
    return null;
  }
}
