import { beforeEach, expect, it, vi } from 'vitest';
const phone = vi.hoisted(() => ({ saved: new Map<string, string>(), locked: false, n: 0, server: { url: 'https://push.test' } }));
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (k: string) => { if (phone.locked) throw new Error('locked'); return phone.saved.get(k) ?? null; },
  setItemAsync: async (k: string, v: string) => { phone.saved.set(k, v); },
  deleteItemAsync: async (k: string) => { phone.saved.delete(k); },
}));
vi.mock('expo-crypto', () => ({ getRandomValues: (b: Uint8Array) => b.fill(++phone.n) }));
vi.mock('@desk2/protocol/push-server.json', () => ({ default: phone.server }));
import { allowSending as allowAll, dropSending, finishStopping, hostOfTag, stopSending } from './pushServer';

/** With one computer, as most phones have it. */
const allowSending = async (token: string, host: string) => {
  const right = await allowAll(token, host, [host]);
  return right && { key: right.keyOf(host), registered: right.registered };
};
const sent: { token: string; owner: string; key: string | null; keys: { key: string; tag: string }[] }[] = [];
let status = 200;
let body: unknown = null;
let lost = false;
beforeEach(() => {
  phone.saved.clear();
  phone.server.url = 'https://push.test';
  sent.length = 0;
  status = 200;
  body = null;
  lost = false;
  vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
    expect(url).toBe('https://push.test/v1/phone');
    if (!status) throw new Error('offline');
    sent.push(JSON.parse(init.body));
    if (lost) throw new Error('answer lost');
    return { ok: status === 200, status, json: async () => { if (body === 'html') throw new Error('not JSON'); return body ?? { code: status === 200 ? 'OK' : 'ERROR' }; } };
  });
});
const allow = async (token: string, host: string) => {
  const right = await allowSending(token, host);
  if (!right) throw new Error('not yet');
  return { key: right.key, registered: await right.registered };
};

it('gives one computer a lasting key and the next one another, under the same owner', async () => {
  const first = await allow('AB', 'a');
  expect(first.key).toMatch(/^[0-9a-f]{64}$/);
  expect(first.registered).toBe(true);
  expect(await allow('AB', 'a')).toEqual(first);
  const second = await allow('AB', 'b');
  expect(second.key).not.toBe(first.key);
  expect(sent.map((s) => s.key)).toEqual([first.key, first.key, second.key]);
  expect(new Set(sent.map((s) => s.owner)).size).toBe(1);
  expect(sent[0]).toMatchObject({ token: 'ab' });
  expect(sent[0]!.owner).not.toBe(first.key);
});

it('ends the right when notifications go off, and pairing right after is not undone', async () => {
  const first = await allow('ab', 'a');
  const [, second] = await Promise.all([stopSending(), allow('ab', 'a')]);
  expect(sent.map((s) => s.key)).toEqual([first.key, null, second.key]);
  expect(second.key).not.toBe(first.key);
});

it('says when to try again', async () => {
  status = 0;
  expect(await allowSending('ab', 'a'), 'the computer must wait for the first registration').toBeNull();
  status = 200;
  await allow('ab', 'a');
  for (const [answer, done] of [[0, false], [500, false], [429, false], [403, false], [400, false]] as const) {
    status = answer;
    expect((await allow('ab', 'a')).registered).toBe(done);
  }
});

it('ends the right later when the server was away, also after a restart', async () => {
  await allow('ab', 'a');
  status = 0;
  expect(await stopSending()).toBe(false);
  expect(await finishStopping()).toBe(false);
  status = 200;
  expect(await finishStopping()).toBe(true);
  expect(sent.at(-1)!.key).toBeNull();
  const n = sent.length;
  await finishStopping();
  expect(sent).toHaveLength(n);
  await allow('ab', 'a');
  await finishStopping();
  expect(sent.at(-1)!.key, 'a right in use stays').not.toBeNull();
});

it('a registration whose answer got lost is ended too', async () => {
  await allow('ab', 'a');
  await stopSending();
  lost = true;
  await allowSending('ab', 'a');
  lost = false;
  expect(await stopSending()).toBe(true);
  expect(sent.at(-1)!.key).toBeNull();
});

it('switching off during a registration wins', async () => {
  await allow('ab', 'a');
  const right = await allowSending('ab', 'b');
  const stopped = stopSending();
  await right!.registered;
  expect(await stopped).toBe(true);
  expect(sent.at(-1)!.key).toBeNull();
  const n = sent.length;
  expect(await finishStopping()).toBe(true);
  expect(sent).toHaveLength(n);
  expect(JSON.parse(phone.saved.get('desk2.push')!)).toMatchObject({ key: '', ended: true });
});

it('believes only the server itself, and the computer gets nothing otherwise', async () => {
  for (const [s, b] of [[200, 'html'], [200, { ok: true }], [403, 'html'], [400, { code: 'BAD_REQUEST' }]] as const) {
    status = s; body = b;
    expect(await allowSending('ab', 'a')).toBeNull();
  }
  status = 403; body = 'html';
  expect(await stopSending()).toBe(false);
  body = { code: 'OTHER_PHONE' };
  expect(await stopSending()).toBe(true);
});

it('gives no key to a computer while the server does not know the phone, but never makes it wait', async () => {
  // Another phone holds the address: the computer sends with an Apple key of its own, or not at all.
  status = 403; body = { code: 'OTHER_PHONE' };
  const taken = await allowSending('ab', 'a');
  expect(taken!.key).toBeNull();
  expect(await taken!.registered, 'nothing to retry every 15 s').toBe(true);
  // The server was reached once, then goes away: the key it never confirmed is not given out.
  status = 200; body = null;
  expect((await allow('cd', 'a')).key).not.toBeNull();
  status = 0;
  const away = await allowSending('cd', 'a');
  expect(away!.key, 'confirmed before, so it stays').not.toBeNull();
  expect(await away!.registered).toBe(false);
  status = 500;
  const next = await allowSending('cd', 'b');
  expect(next, 'a new key for the same phone is not confirmed').toMatchObject({ key: null });
  expect(await next!.registered).toBe(false);
});

it('never makes a new owner when the old one cannot be read', async () => {
  await allow('ab', 'a');
  const before = phone.saved.get('desk2.push');
  phone.locked = true;
  await expect(allowSending('ab', 'a')).rejects.toThrow('locked');
  phone.locked = false;
  expect(phone.saved.get('desk2.push')).toBe(before);
});

const several = (n: number) => { body = { code: 'OK', keys: n }; };
const keysOf = async (shown: string, hosts: string[]) => { const right = await allowAll('ab', shown, hosts); return hosts.map((h) => right!.keyOf(h)); };

it('gives each computer its own key, and another one on the screen changes none of them', async () => {
  several(2);
  const keys = await keysOf('a', ['a', 'b']);
  expect(new Set(keys).size).toBe(2);
  expect(sent.at(-1)!.keys.map((k) => k.key)).toEqual(keys);
  expect(await keysOf('b', ['a', 'b'])).toEqual(keys);
  const [a, b] = sent.at(-1)!.keys;
  expect([await hostOfTag(a!.tag), await hostOfTag(b!.tag), await hostOfTag('0'.repeat(16))]).toEqual(['a', 'b', null]);
});

it('leaving one computer ends its key only, also later when the server was away', async () => {
  several(2);
  const [a, b] = await keysOf('a', ['a', 'b']);
  const gone = sent.at(-1)!.keys[1]!.tag;
  status = 0;
  expect(await dropSending('b')).toBe(false);
  expect(await hostOfTag(gone), 'its notifications lead nowhere from now on').toBeNull();
  status = 200; several(1);
  expect(await finishStopping()).toBe(true);
  expect(sent.at(-1)).toMatchObject({ key: a, keys: [{ key: a }] });
  several(2);
  const [still, fresh] = await keysOf('a', ['a', 'b']);
  expect(still).toBe(a);
  expect(fresh, 'paired again it is a new computer').not.toBe(b);
});

it('a server from before several computers serves the one on the screen, and the others get no address', async () => {
  body = { code: 'OK' };
  const [a, b] = await keysOf('a', ['a', 'b']);
  expect(a).toMatch(/^[0-9a-f]{64}$/);
  expect(b).toBeUndefined();
  expect(sent.at(-1)!.key).toBe(a);
  // The server is updated: the next asking finds it out.
  several(2);
  await keysOf('a', ['a', 'b']);
  expect((await keysOf('a', ['a', 'b'])).every(Boolean)).toBe(true);
});

it('keeps the key that an older app gave to its only computer', async () => {
  phone.saved.set('desk2.push', JSON.stringify({ owner: 'e'.repeat(64), host: 'a', token: 'ab', key: 'd'.repeat(64), known: true, told: true }));
  several(2);
  expect((await keysOf('a', ['a', 'b']))[0]).toBe('d'.repeat(64));
  expect(sent.at(-1)!.owner).toBe('e'.repeat(64));
  // The older app reads one key: the one of the computer on the screen.
  expect(JSON.parse(phone.saved.get('desk2.push')!)).toMatchObject({ host: 'a', key: 'd'.repeat(64) });
});

it('does nothing without a server or before any registration', async () => {
  expect(await stopSending()).toBe(true);
  phone.server.url = '';
  expect(await allow('ab', 'a')).toEqual({ key: null, registered: true });
  expect(sent).toEqual([]);
  expect(phone.saved.size).toBe(0);
});
