import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import server from '@desk2/protocol/push-server.json';

/**
 * The server that passes notifications to Apple (`push-server/`). The phone registers there itself and
 * gives its computer a key: only that computer can send, and a key for a new one ends the old one.
 */
interface Right {
  owner: string; host: string; token: string;
  /** Empty: nobody may send. */
  key: string;
  /** The key the server has confirmed for this token; missing when it does not know this phone yet. */
  told?: string;
}
const SAVED = 'desk2.push';
const OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const TIMEOUT_MS = 8000;

const secret = () => Array.from(Crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
async function load(): Promise<Right | null> {
  // An error of reading goes up: a new owner secret would lose the phone its place on the server.
  const raw = await SecureStore.getItemAsync(SAVED, OPTIONS);
  try {
    return JSON.parse(raw ?? 'null') as Right | null;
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
async function tell(right: Right): Promise<boolean> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${server.url}/v1/phone`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: right.token, owner: right.owner, key: right.key || null }),
      signal: abort.signal,
    });
    if (res.ok && right.told !== right.key) await save({ ...right, told: right.key });
    return res.ok || res.status === 400 || res.status === 403;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The key for this computer, and whether the server knows it already. Without a server there is none.
 * Null: not yet. The server takes the first who names a token as its owner, so the computer must not
 * get the token before the phone is registered.
 */
export async function allowSending(appleToken: string, host: string): Promise<{ key: string | null; registered: Promise<boolean> } | null> {
  if (!server.url) return { key: null, registered: Promise.resolve(true) };
  const token = appleToken.trim().toLowerCase();
  const right = await serial(async () => {
    const old = await load();
    const next: Right = {
      owner: old?.owner ?? secret(), host, token,
      key: old?.host === host && old.key ? old.key : secret(),
      ...(old?.token === token && old.told !== undefined ? { told: old.told } : {}),
    };
    if (JSON.stringify(next) !== JSON.stringify(old)) await save(next);
    return next;
  });
  const registered = serial(() => tell(right));
  if (right.told === undefined && !(await registered)) return null;
  return { key: right.key, registered };
}

/** Nobody may send to this phone any more. False when the server could not be told: `finishStopping` goes on. */
export function stopSending(): Promise<boolean> {
  return serial(async () => {
    const right = await load();
    if (!right) return true;
    // The next computer, also the same one, gets a new key.
    if (right.key) await save({ ...right, key: '' });
    return finish({ ...right, key: '' });
  });
}

/** Tells the server what it could not be told when sending was stopped, also after a restart of the app. */
export function finishStopping(): Promise<boolean> {
  return serial(async () => {
    const right = await load();
    return !right || right.key !== '' || finish(right);
  });
}
const finish = async (right: Right) => !server.url || right.told === '' || tell(right);
