import * as SecureStore from 'expo-secure-store';
import type { PhoneComputer } from '@desk2/protocol';

const OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const safe = (v: string) => v.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || 'default';

/** What the phone must know about a computer that does not answer: its name and where to send the wake-up packet. */
export interface LastComputer { name: string; os?: PhoneComputer['os']; network: PhoneComputer['network']; seen: number; slept: boolean }

export async function loadComputer(node: string): Promise<LastComputer | null> {
  try {
    const v = JSON.parse((await SecureStore.getItemAsync(`desk2.computer.${safe(node)}`, OPTIONS)) ?? 'null') as LastComputer | null;
    return v && typeof v.name === 'string' && Array.isArray(v.network) ? v : null;
  } catch {
    return null;
  }
}

export async function saveComputer(node: string, value: LastComputer): Promise<void> {
  // The store takes 2 KB: a few network cards are enough.
  await SecureStore.setItemAsync(`desk2.computer.${safe(node)}`, JSON.stringify({ ...value, network: value.network.slice(0, 6) }), OPTIONS).catch(() => {});
}

export async function forgetComputer(node: string): Promise<void> {
  await SecureStore.deleteItemAsync(`desk2.computer.${safe(node)}`, OPTIONS).catch(() => {});
}

/** Null until the user or the first start has decided. */
export async function loadNotices(): Promise<boolean | null> {
  const v = await SecureStore.getItemAsync('desk2.notices', OPTIONS).catch(() => null);
  return v === null ? null : v === 'on';
}

export async function saveNotices(on: boolean): Promise<void> {
  await SecureStore.setItemAsync('desk2.notices', on ? 'on' : 'off', OPTIONS).catch(() => {});
}
