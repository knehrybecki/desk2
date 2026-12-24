import { Platform } from 'react-native';
import { requireNativeModule } from 'expo';

/** What the native module (Swift or Kotlin/JNI over the same Rust client) offers. Strings are JSON on the wire. */
export interface DeskIrohNative {
  /** New iroh secret key, 64 hex chars. The caller keeps it in the Keychain. */
  generateSecretKey(): string;
  /** Public node id of a secret key. */
  publicId(secretKeyHex: string): Promise<string>;
  /**
   * Dials the desktop. `addrs` are optional direct `ip:port` addresses (LAN/dev).
   * `fresh`: not the client that the Android service may already have for this computer.
   */
  connect(secretKeyHex: string, node: string, relay: string | null, addrs: string[], fresh: boolean): Promise<number>;
  /** One `RemoteRequest` JSON in, one `RemoteResponse` JSON out, on the client `handle` from `connect`. */
  request(handle: number, json: string): Promise<string>;
  /** Closes only that client. */
  close(handle: number): Promise<void>;
  /** Wake-on-LAN for `mac`, sent to each IPv4 address. Works without a connection. */
  wake(mac: string, targets: string[]): Promise<void>;
  /**
   * Android only: a service that keeps the connection in the background and shows notices from Desk
   * by itself. It stays after the app is closed, and works again after a restart of the phone.
   * It runs only with `notices` on and allowed by the phone; false when it was not started.
   */
  startKeepAlive?(secretKeyHex: string, node: string, relay: string | null, addrs: string[], notices: boolean, english: boolean): Promise<boolean>;
  /** Android only: removes the shown notices; the user is in the app now. */
  clearNotices?(): Promise<void>;
  /** Android only: the conversation on the screen, which needs no notice of its own. */
  setOpenChat?(chat: string | null): void;
  /** Android only: "Stop" was tapped in the notification, so `startKeepAlive` starts nothing until `clearStop`. */
  noticesStopped?(): boolean;
  clearStop?(): void;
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
