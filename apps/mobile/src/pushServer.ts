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
  /** The server has confirmed that this token is ours. */
  known?: boolean;
  /** The server has confirmed that nobody may send, and nothing was asked of it since. */
  ended?: boolean;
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

/**
 * Tells the server the saved key, inside `serial`. True only when the server itself has confirmed it:
 * a page of a hotel Wi-Fi answers 200 too. `expected`: do nothing when a later change replaced that key.
 */
async function tell(expected: string): Promise<boolean> {
  const right = await load();
  if (!right || right.key !== expected) return false;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${server.url}/v1/phone`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: right.token, owner: right.owner, key: right.key || null }),
      signal: abort.signal,
    });
    const { code } = (await res.json()) as { code?: string };
    if (res.ok && code === 'OK') {
      await save({ ...right, known: true, ended: !right.key });
      return true;
    }
    // The place belongs to someone else, so there is no right of ours to end.
    if (!right.key && code === 'OTHER_PHONE') {
      await save({ ...right, known: false, ended: true });
      return true;
    }
    return false;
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
      // Never `ended` from here on: the request may arrive although its answer gets lost.
      ended: false,
      known: old?.token === token && old.known === true,
    };
    if (JSON.stringify(next) !== JSON.stringify(old)) await save(next);
    return next;
  });
  const registered = serial(() => tell(right.key));
  if (!right.known && !(await registered)) return null;
  return { key: right.key, registered };
}

/** Nobody may send to this phone any more. False when the server could not be told: `finishStopping` goes on. */
export function stopSending(): Promise<boolean> {
  return serial(async () => {
    const right = await load();
    if (!right) return true;
    // The next computer, also the same one, gets a new key.
    if (right.key) await save({ ...right, key: '' });
    return finish(right);
  });
}

/** Tells the server what it could not be told when sending was stopped, also after a restart of the app. */
export function finishStopping(): Promise<boolean> {
  return serial(async () => {
    const right = await load();
    return !right || right.key !== '' || finish(right);
  });
}
const finish = async (right: Right) => !server.url || right.ended === true || tell('');
