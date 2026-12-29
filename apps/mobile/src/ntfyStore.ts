import * as SecureStore from 'expo-secure-store';
import type { NtfyNotice } from './ntfy';

const OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
export interface NtfyState { enabled: boolean; topic: string; cursor: string | null; seen: string[]; items: NtfyNotice[] }
export const emptyNtfy = (): NtfyState => ({enabled:false,topic:'',cursor:null,seen:[],items:[]});
const key = (host: string) => 'desk2.ntfy.' + host.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128);
export async function loadNtfy(host: string): Promise<NtfyState> {
  const [raw, preference] = await Promise.all([SecureStore.getItemAsync(key(host), OPTIONS), SecureStore.getItemAsync(key(host) + '.enabled', OPTIONS)]);
  const enabled = preference === 'true';
  if (!raw) return { ...emptyNtfy(), enabled };
  try {
    const s = JSON.parse(raw) as NtfyState;
    if (typeof s.topic !== 'string' || !Array.isArray(s.seen) || !Array.isArray(s.items)) return emptyNtfy();
    return { enabled, topic:s.topic, cursor:typeof s.cursor === 'string' ? s.cursor : null,
      seen:s.seen.filter(v=>typeof v==='string').slice(-128),
      items:s.items.filter(v=>v && typeof v.id==='string' && typeof v.time==='number' && ['approval','finished','botReply','call'].includes(v.kind)).slice(-32) };
  } catch { return emptyNtfy(); }
}
export async function saveNtfy(host: string, value: NtfyState): Promise<void> {
  const { enabled: _enabled, ...messages } = value;
  await SecureStore.setItemAsync(key(host), JSON.stringify(messages), OPTIONS);
}

// Separate keys: an in-flight poll must never turn a user's opt-out back on.
export async function saveNtfyEnabled(host: string, enabled: boolean): Promise<void> {
  await SecureStore.setItemAsync(key(host) + '.enabled', String(enabled), OPTIONS);
}

export async function forgetNtfy(host: string): Promise<void> {
  await Promise.all([key(host), key(host) + '.enabled'].map((k) => SecureStore.deleteItemAsync(k, OPTIONS).catch(() => {})));
}
