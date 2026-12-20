import * as SecureStore from 'expo-secure-store';
import type { IrohNative, PairedHost } from './irohTransport';

// Everything lives in the iOS Keychain (Android Keystore) via expo-secure-store,
// never in plain files. This-device-only: it must not leave through a backup.
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};
const KEY_SECRET = 'desk2.iroh.secretKey';
const KEY_HOST = 'desk2.iroh.pairedHost';

/** The phone's iroh identity: created on first use, then read from the Keychain. */
export async function getOrCreateSecretKey(native: IrohNative): Promise<string> {
  const existing = await SecureStore.getItemAsync(KEY_SECRET, OPTIONS);
  if (existing && /^[0-9a-f]{64}$/.test(existing)) return existing;
  const fresh = native.generateSecretKey();
  await SecureStore.setItemAsync(KEY_SECRET, fresh, OPTIONS);
  return fresh;
}

export async function loadPairedHost(): Promise<PairedHost | null> {
  const raw = await SecureStore.getItemAsync(KEY_HOST, OPTIONS);
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as Partial<PairedHost>;
    if (typeof o.node !== 'string' || !o.node) return null;
    return {
      node: o.node,
      relay: typeof o.relay === 'string' ? o.relay : null,
      addrs: Array.isArray(o.addrs) ? o.addrs.filter((a): a is string => typeof a === 'string') : [],
    };
  } catch {
    return null;
  }
}

export async function savePairedHost(host: PairedHost): Promise<void> {
  await SecureStore.setItemAsync(KEY_HOST, JSON.stringify(host), OPTIONS);
}

export async function forgetPairedHost(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY_HOST, OPTIONS);
}
