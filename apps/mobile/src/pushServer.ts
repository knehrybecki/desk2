import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import server from '@desk2/protocol/push-server.json';

/**
 * The server that passes notifications to Apple (`push-server/`). The phone registers there itself and
 * gives each of its computers a key: only they can send, and each registration ends the keys it does not name.
 */
interface Right {
  owner: string; token: string;
  /** The computer on the screen and its key; empty: nobody may send. A server from before several computers knows only this one. */
  host: string; key: string;
  /** All computers that may send. What each has is kept under its own name, because the store takes 2 KB for one entry. */
  hosts?: string[];
  /** The server has confirmed that this token is ours. */
  known?: boolean;
  /** What the server has confirmed last, as `stateOf` says it: only what stands there may send. `true` is from an older app. */
  told?: string | boolean;
  /** The server takes several keys. */
  several?: boolean;
  /** The server has confirmed that nobody may send, and nothing was asked of it since. */
  ended?: boolean;
}
/** `tag`: random, comes back with each notification of this computer. Neither the server nor Apple learns a name from it. */
interface One { key: string; tag: string }
const SAVED = 'desk2.push';
const OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const TIMEOUT_MS = 8000;
// In memory only, without keys. A mirrored action may arrive while iOS has locked the Keychain.
let pairedTags: { host: string; tag: string }[] = [];

const random = (bytes: number) => Array.from(Crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
const secret = () => random(32);
const oneKey = (host: string) => `desk2.push.${host.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64)}`;
async function read<T>(name: string): Promise<T | null> {
  // An error of reading goes up: a new owner secret would lose the phone its place on the server.
  const raw = await SecureStore.getItemAsync(name, OPTIONS);
  try {
    return JSON.parse(raw ?? 'null') as T | null;
  } catch {
    return null;
  }
}
const load = () => read<Right>(SAVED);
const save = (right: Right) => SecureStore.setItemAsync(SAVED, JSON.stringify(right), OPTIONS);
const loadOne = (host: string) => read<One>(oneKey(host));
const forgetOne = (host: string) => SecureStore.deleteItemAsync(oneKey(host), OPTIONS);

interface Named extends One { host: string }
/** The keys as they are kept now. */
const named = async (right: Right): Promise<Named[]> => (await Promise.all((right.hosts ?? []).map(async (host) => ({ host, ...(await loadOne(host)) })))).filter((one): one is Named => !!one.key && !!one.tag);
/** Tags instead of keys: each key has its own. */
const stateOf = (right: Right, all: Named[]) => [right.token.slice(0, 8), all.find((one) => one.host === right.host)?.tag ?? '', ...all.map((one) => one.tag).sort()].join(' ');

// One after another: leaving a computer must not undo the pairing with the next one.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => {});
  return run;
}

/**
 * Tells the server the saved keys, inside `serial`. "ok" only when the server itself has confirmed it:
 * a page of a hotel Wi-Fi answers 200 too. "taken": another phone holds this token, so asking again
 * changes nothing.
 */
async function tell(): Promise<'ok' | 'taken' | 'failed'> {
  const right = await load();
  if (!right) return 'failed';
  const all = await named(right);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${server.url}/v1/phone`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // An older server reads only `key`, and then the computer on the screen can still send.
      body: JSON.stringify({ token: right.token, owner: right.owner, key: right.key || null, keys: all.map(({ key, tag }) => ({ key, tag })) }),
      signal: abort.signal,
    });
    const { code, keys } = (await res.json()) as { code?: string; keys?: number };
    if (res.ok && code === 'OK') {
      await save({ ...right, known: true, told: stateOf(right, all), several: keys === all.length, ended: !right.key && !all.length });
      return 'ok';
    }
    if (code === 'OTHER_PHONE') {
      // The place belongs to someone else, so there is no right of ours to end.
      await save({ ...right, known: false, told: false, ended: !right.key && !all.length });
      return 'taken';
    }
    return 'failed';
  } catch {
    return 'failed';
  } finally {
    clearTimeout(timer);
  }
}

export interface Sending {
  /**
   * What a computer gets as its key. Null: it may only send with an Apple key of its own. Undefined: it cannot send
   * now, so it does not get the address of the phone either.
   */
  keyOf: (host: string) => string | null | undefined;
  /** False when it is worth asking again. */
  registered: Promise<boolean>;
}

/**
 * The keys for `hosts`; `shown` is the one on the screen. A key is null without a server, and as long as the server does
 * not know it: a computer with an Apple key of its own sends without the server. Null instead of all this: not yet. The
 * server takes the first who names a token as its owner, so no computer may get the token before the phone is registered.
 */
export async function allowSending(appleToken: string, shown: string, hosts: string[]): Promise<Sending | null> {
  if (!server.url) return { keyOf: () => null, registered: Promise.resolve(true) };
  const token = appleToken.trim().toLowerCase();
  const { before, now } = await serial(async () => {
    const old = await load();
    const had = old?.hosts ?? [];
    const all: Named[] = [];
    for (const host of hosts) {
      // The key of the only computer of an older app stays, so that computer needs no news. A key that was ended never comes back.
      const kept = had.includes(host) ? await loadOne(host) : !old?.hosts && old?.host === host && old.key ? { key: old.key, tag: random(8) } : null;
      const one = kept ?? { key: secret(), tag: random(8) };
      if (!had.includes(host) || !kept) await SecureStore.setItemAsync(oneKey(host), JSON.stringify(one), OPTIONS);
      all.push({ host, ...one });
    }
    const next: Right = {
      ...old, owner: old?.owner ?? secret(), token, host: shown, key: all.find((one) => one.host === shown)?.key ?? '', hosts,
      // Never `ended` from here on: the request may arrive although its answer gets lost.
      ended: false, known: old?.token === token && old.known === true,
    };
    if (JSON.stringify(next) !== JSON.stringify(old)) await save(next);
    for (const gone of had.filter((host) => !hosts.includes(host))) await forgetOne(gone);
    pairedTags = all.map(({ host, tag }) => ({ host, tag }));
    return { before: old, now: { right: next, all } };
  });
  const keyOf = (several: boolean | undefined, sure: boolean): Sending['keyOf'] => (host) => {
    const one = now.all.find((x) => x.host === host);
    if (!one || (host !== shown && !several)) return undefined;
    return sure ? one.key : null;
  };
  // What the server has confirmed before holds also while it is away.
  const sure = !!before?.known && before.token === token && before.told === stateOf(now.right, now.all);
  const asked = serial(tell);
  if (sure) return { keyOf: keyOf(before.several, true), registered: asked.then((a) => a !== 'failed') };
  const answer = await asked;
  const after = await serial(load);
  if (answer === 'ok') return { keyOf: keyOf(after?.several, true), registered: Promise.resolve(true) };
  if (answer === 'taken') return { keyOf: keyOf(false, false), registered: Promise.resolve(true) };
  return now.right.known ? { keyOf: keyOf(false, false), registered: Promise.resolve(false) } : null;
}

/** Nobody may send to this phone any more. False when the server could not be told: `finishStopping` goes on. */
export function stopSending(): Promise<boolean> {
  return serial(async () => {
    pairedTags = [];
    const right = await load();
    if (!right) return true;
    // The next computer, also the same one, gets a new key.
    const next = { ...right, key: '', hosts: [] };
    if (right.key || right.hosts?.length) await save(next);
    for (const host of right.hosts ?? []) await forgetOne(host);
    return finish(next);
  });
}

/** This one computer may not send any more, the others may. It gets a new key if it is ever paired again. */
export function dropSending(host: string): Promise<boolean> {
  return serial(async () => {
    pairedTags = pairedTags.filter((one) => one.host !== host);
    const right = await load();
    if (!right || (right.host !== host && !right.hosts?.includes(host))) return true;
    await save({ ...right, hosts: (right.hosts ?? []).filter((one) => one !== host), ...(right.host === host && { key: '' }) });
    await forgetOne(host);
    const next = await load();
    return !next || finish(next);
  });
}

/** Tells the server what it could not be told when sending was stopped, also after a restart of the app. */
export function finishStopping(): Promise<boolean> {
  return serial(async () => {
    const right = await load();
    return !right || finish(right);
  });
}
const finish = async (right: Right) => {
  if (!server.url || right.ended === true) return true;
  // Something may still send: only a computer that has left is worth telling here, `allowSending` tells the rest.
  if (right.key && right.told === stateOf(right, await named(right))) return true;
  return (await tell()) !== 'failed';
};

/** Which computer a notification comes from. Null: one that has left, or a tag that is not ours. */
export async function hostOfTag(tag: string): Promise<string | null> {
  return serial(async () => {
    const tags = pairedTags.length ? pairedTags : await tagsFromStore();
    const matches = tags.filter((one) => one.tag === tag);
    return matches.length === 1 ? matches[0].host : null;
  });
}
async function tagsFromStore() {
  const right = await load();
  return right ? (await named(right)).map(({ host, tag }) => ({ host, tag })) : [];
}
/** For the names over the notifications (`names` in `native/notices`). */
export async function tagsOf(): Promise<{ host: string; tag: string }[]> {
  return serial(async () => {
    pairedTags = await tagsFromStore();
    return pairedTags;
  });
}
