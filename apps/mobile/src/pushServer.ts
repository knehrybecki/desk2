import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import server from '@desk2/protocol/push-server.json';

/**
 * The server that passes notifications to Apple (`push-server/`). The phone registers there itself and
 * gives its computer a key: only that computer can send, and a key for a new one ends the old one.
 */
interface Right { owner: string; host: string; key: string; token: string }
const SAVED = 'desk2.push';
const OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const TIMEOUT_MS = 8000;

const secret = () => Array.from(Crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
async function load(): Promise<Right | null> {
  try {
    return JSON.parse((await SecureStore.getItemAsync(SAVED, OPTIONS)) ?? 'null') as Right | null;
  } catch {
    return null;
  }
}
const save = (right: Right) => SecureStore.setItemAsync(SAVED, JSON.stringify(right), OPTIONS);

// One after another: leaving a computer must not undo the pairing with the next one.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => {});
  return run;
}

/** True when there is nothing more to do: accepted, or refused in a way another try will not change. */
async function tell(right: Right, key: string | null): Promise<boolean> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${server.url}/v1/phone`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: right.token, owner: right.owner, key }),
      signal: abort.signal,
    });
    return res.ok || res.status === 400 || res.status === 403;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** The key for this computer, and whether the server knows it already. Without a server there is none. */
export async function allowSending(appleToken: string, host: string): Promise<{ key: string | null; registered: Promise<boolean> }> {
  if (!server.url) return { key: null, registered: Promise.resolve(true) };
  const token = appleToken.trim().toLowerCase();
  const right = await serial(async () => {
    const old = await load();
    const next = { owner: old?.owner ?? secret(), host, token, key: old?.host === host && old.key ? old.key : secret() };
    if (JSON.stringify(next) !== JSON.stringify(old)) await save(next);
    return next;
  });
  return { key: right.key, registered: serial(() => tell(right, right.key)) };
}

/** Nobody may send to this phone any more. False when the server could not be told. */
export function stopSending(): Promise<boolean> {
  if (!server.url) return Promise.resolve(true);
  return serial(async () => {
    const right = await load();
    if (!right) return true;
    // The next computer, also the same one, gets a new key.
    if (right.key) await save({ ...right, key: '' });
    return tell(right, null);
  });
}
