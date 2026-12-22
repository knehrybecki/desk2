import { Platform } from 'react-native';
import { requireNativeModule } from 'expo';

/** What the native module (Swift or Kotlin/JNI over the same Rust client) offers. Strings are JSON on the wire. */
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
  /** Wake-on-LAN for `mac`, sent to each IPv4 address. Works without a connection. */
  wake(mac: string, targets: string[]): Promise<void>;
  /** Android only: keeps the P2P iroh tunnel alive in the background for real-time notifications. */
  startKeepAlive?(title: string, body: string): Promise<boolean>;
  /** Android only: stops the P2P background keep-alive service. */
  stopKeepAlive?(): Promise<void>;
}

export const NATIVE_UNAVAILABLE_MESSAGE = 'Brak natywnego modułu połączenia. Zainstaluj pełną wersję Desk zamiast Expo Go.';

/**
 * Real native transport on iOS and Android; web and incomplete builds stay unavailable.
 */
export function loadDeskIroh(): DeskIrohNative | null {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return null;
  try {
    return requireNativeModule<DeskIrohNative>('DeskIroh');
  } catch {
    return null;
  }
}
