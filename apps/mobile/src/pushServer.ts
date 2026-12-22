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
  /** The server has confirmed exactly this key, so the computer may send with it. */
  told?: boolean;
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
 * Tells the server the saved key, inside `serial`. "ok" only when the server itself has confirmed it:
 * a page of a hotel Wi-Fi answers 200 too. "taken": another phone holds this token, so asking again
 * changes nothing. `expected`: do nothing when a later change replaced that key.
 */
async function tell(expected: string): Promise<'ok' | 'taken' | 'failed'> {
  const right = await load();
  if (!right || right.key !== expected) return 'failed';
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
      await save({ ...right, known: true, told: !!right.key, ended: !right.key });
      return 'ok';
    }
    if (code === 'OTHER_PHONE') {
      // The place belongs to someone else, so there is no right of ours to end.
      await save({ ...right, known: false, told: false, ended: !right.key });
      return 'taken';
    }
    return 'failed';
  } catch {
    return 'failed';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The key for this computer; `registered` is false when it is worth asking again. The key is null
 * without a server, and as long as the server does not know it: a computer with an Apple key of its
 * own sends without the server. Null instead of all this: not yet. The server takes the first who
 * names a token as its owner, so the computer must not get the token before the phone is registered.
 */
export async function allowSending(appleToken: string, host: string): Promise<{ key: string | null; registered: Promise<boolean> } | null> {
  if (!server.url) return { key: null, registered: Promise.resolve(true) };
  const token = appleToken.trim().toLowerCase();
  const right = await serial(async () => {
    const old = await load();
    const key = old?.host === host && old.key ? old.key : secret();
    const next: Right = {
      owner: old?.owner ?? secret(), host, token, key,
      // Never `ended` from here on: the request may arrive although its answer gets lost.
      ended: false,
      known: old?.token === token && old.known === true,
      told: old?.token === token && old.key === key && old.told === true,
    };
    if (JSON.stringify(next) !== JSON.stringify(old)) await save(next);
    return next;
  });
  const asked = serial(() => tell(right.key));
  if (right.told) return { key: right.key, registered: asked.then((a) => a !== 'failed') };
  const answer = await asked;
  if (answer === 'ok') return { key: right.key, registered: Promise.resolve(true) };
  if (answer === 'taken') return { key: null, registered: Promise.resolve(true) };
  return right.known ? { key: null, registered: Promise.resolve(false) } : null;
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
const finish = async (right: Right) => !server.url || right.ended === true || (await tell('')) !== 'failed';
