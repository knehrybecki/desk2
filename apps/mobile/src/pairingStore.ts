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

/** One of the computers of this phone. */
export interface SavedHost extends PairedHost {
  /** What the owner calls it in this phone; missing: as the computer calls itself. */
  label?: string;
}
/** In the order in which they were added. `at`: the one on the screen. */
export interface SavedHosts { hosts: SavedHost[]; at: string | null }
/** More than this no phone could watch over without harm to its battery. */
export const MAX_HOSTS = 10;

// The store takes 2 KB for one entry, so every computer has its own and the list only names them.
const KEY_LIST = 'desk2.iroh.hosts';
const keyOf = (node: string) => `desk2.iroh.host.${node.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64)}`;

function readHost(raw: string | null): SavedHost | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as Partial<SavedHost>;
    if (typeof o.node !== 'string' || !o.node) return null;
    return {
      node: o.node,
      relay: typeof o.relay === 'string' ? o.relay : null,
      addrs: Array.isArray(o.addrs) ? o.addrs.filter((a): a is string => typeof a === 'string') : [],
      ...(typeof o.label === 'string' && o.label && { label: o.label }),
    };
  } catch {
    return null;
  }
}

const saveHost = (host: SavedHost) => SecureStore.setItemAsync(keyOf(host.node), JSON.stringify(host), OPTIONS);

/**
 * Also takes over the only computer of the versions before: it needs no new pairing. That entry goes on naming the
 * computer on the screen, so an older version finds it, and one that was paired there joins the list here.
 */
export async function loadHosts(): Promise<SavedHosts> {
  const [list, before] = await Promise.all([SecureStore.getItemAsync(KEY_LIST, OPTIONS), SecureStore.getItemAsync(KEY_HOST, OPTIONS)]);
  let nodes: string[] = [];
  try {
    const got = JSON.parse(list ?? '[]') as unknown;
    if (Array.isArray(got)) nodes = got.filter((n): n is string => typeof n === 'string');
  } catch { /* An unreadable list: the computer on the screen is still known. */ }
  const hosts = (await Promise.all(nodes.map(async (node) => readHost(await SecureStore.getItemAsync(keyOf(node), OPTIONS))))).filter((h): h is SavedHost => !!h);
  const last = readHost(before);
  if (last && !hosts.some((h) => h.node === last.node)) hosts.push(last);
  const all: SavedHosts = { hosts, at: last?.node ?? hosts[0]?.node ?? null };
  // Written down before anything relies on it.
  if (last && !nodes.includes(last.node)) await saveHosts(all);
  return all;
}

/** The computers first and the list of them after: whatever fails between, nothing that is named is missing. */
export async function saveHosts({ hosts, at }: SavedHosts): Promise<void> {
  await Promise.all(hosts.map(saveHost));
  await SecureStore.setItemAsync(KEY_LIST, JSON.stringify(hosts.map((h) => h.node)), OPTIONS);
  const now = hosts.find((h) => h.node === at);
  if (now) await SecureStore.setItemAsync(KEY_HOST, JSON.stringify(now), OPTIONS);
  else await SecureStore.deleteItemAsync(KEY_HOST, OPTIONS);
}

/** Only this computer: `left` is what stays. */
export async function dropHost(node: string, left: SavedHosts): Promise<void> {
  await saveHosts(left);
  await SecureStore.deleteItemAsync(keyOf(node), OPTIONS);
}
