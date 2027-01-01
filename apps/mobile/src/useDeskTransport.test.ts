import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, flush, type Runtime } from './testing/hookRuntime';

vi.mock('react', async () => (await import('./testing/hookRuntime')).reactMock);

const env = vi.hoisted(() => ({
  reply: (_message: any) => {},
  state: 'active',
  unlock: () => {},
  locked: false,
  receive: null as null | ((e: { url: string }) => void),
  native: null as any,
  store: new Map<string, string>(),
}));
vi.mock('react-native', () => ({
  AppState: {
    get currentState() { return env.state; },
    addEventListener: (_: string, fn: (s: string) => void) => {
      env.unlock = () => { env.locked = false; env.state = 'active'; fn('active'); };
      return { remove() {} };
    },
  },
  Platform: { OS: 'ios' },
  Settings: { get: () => undefined, set: () => {} },
  Linking: {
    getInitialURL: async () => null,
    addEventListener: (_: string, cb: (e: { url: string }) => void) => {
      env.receive = cb;
      return { remove: () => {} };
    },
  },
}));
vi.mock('../modules/desk-iroh/src', () => ({ loadDeskIroh: () => env.native, NATIVE_UNAVAILABLE_MESSAGE: 'native unavailable' }));
const server = vi.hoisted(() => ({ dropped: [] as string[] }));
vi.mock('./pushServer', () => ({ hostOfTag: async (tag: string) => tag === 'fromA' ? 'nodeA' : null, dropSending: async (host: string) => { server.dropped.push(host); return true; } }));
vi.mock('./approvalNotificationService', () => ({
  subscribeToNoticeReplies: (fn: typeof env.reply) => { env.reply = fn; return () => {}; },
  noticeReplyFailed: async () => {},
}));
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'x',
  getItemAsync: async (key: string) => { if (env.locked) throw new Error('locked'); return env.store.get(key) ?? null; },
  setItemAsync: async (key: string, value: string) => { env.store.set(key, value); },
  deleteItemAsync: async (key: string) => { env.store.delete(key); },
}));

import { ALL_RIGHTS } from './desk/logic';
import { loadHosts } from './pairingStore';
import { PAIR_MS, useDeskTransport } from './useDeskTransport';

const code = (node: string, token = 't', more = {}) =>
  'desk://pair/' + Buffer.from(JSON.stringify({ v: 1, node, token, ...more })).toString('base64url');

let rt: Runtime;
const hook = () => rt.render(() => useDeskTransport());

function nativeFake(reply: (raw: any) => any) {
  const open = new Set<number>();
  const asked: any[] = [];
  let next = 1;
  return {
    open,
    asked,
    connect: async () => (open.add(next), next++),
    request: async (_h: number, raw: string) => {
      const r = JSON.parse(raw);
      asked.push(r);
      return JSON.stringify(reply(r));
    },
    close: async (h: number) => void open.delete(h),
    generateSecretKey: () => 'a'.repeat(64),
  };
}
const paired = () => nativeFake((r) => (r.type === 'connect' ? { type: 'paired' } : { type: 'sessions', sessions: [] }));
const pair = async (url: string) => {
  const done = hook().pairFromUrl(url, ALL_RIGHTS);
  await flush();
  return done;
};

/** The computers of this phone and the one on its screen, as they are kept. */
const kept = async () => { const { hosts, at } = await loadHosts(); return { nodes: hosts.map((h) => h.node), at }; };

beforeEach(() => {
  env.state = 'active';
  env.locked = false;
  server.dropped = [];
  env.store.clear();
  rt = createRuntime();
});
afterEach(() => { rt.unmount(); vi.useRealTimers(); });

describe('useDeskTransport', () => {
  it('a link only asks: nothing is dialed before the yes', async () => {
    env.native = paired();
    hook();
    await flush();
    env.receive!({ url: code('nodeA', 't', { name: 'Studio' }) });
    await flush();
    expect(hook().ask).toEqual({ url: code('nodeA', 't', { name: 'Studio' }), name: 'Studio' });
    expect(env.native.open.size).toBe(0);
    hook().cancelAsk();
    expect(hook().ask).toBeNull();
    env.receive!({ url: 'desk://notifications' }); // another desk:// link is not a pairing code
    expect(hook()).toMatchObject({ ask: null, notice: null });
  });

  it('M06 a spent pairing token frees the native client it dialed', async () => {
    env.native = nativeFake(() => ({ type: 'error', code: 'token', message: 'expired' }));
    hook();
    await flush();
    expect(await pair(code('nodeA', 'spent'))).toBe(false);
    expect(hook().notice?.text).toContain('Kod parowania');
    expect(env.native.open.size).toBe(0);
  });

  it('connects with the rights, and a second computer joins the first instead of taking its place', async () => {
    env.native = paired();
    hook();
    await flush();
    env.receive!({ url: code('nodeA') });
    expect(await pair(code('nodeA'))).toBe(true);
    expect(env.native.asked).toEqual([{ type: 'connect', token: 't', name: 'iPhone', rights: ALL_RIGHTS }]);
    const first = hook();
    expect(first).toMatchObject({ epoch: 1, ask: null });

    expect(await pair(code('nodeB'))).toBe(true);
    const both = hook();
    expect(both.epoch).toBe(2); // the shell is keyed by it: nothing of one computer is shown at the other
    expect(both.transport.host?.node).toBe('nodeB');
    expect(both.computers.map((c) => c.host.node)).toEqual(['nodeA', 'nodeB']);
    expect(env.native.open.size).toBe(2);

    await hook().choose('nodeA');
    expect(hook().transport).toBe(first.transport); // the connection stayed, so an answer on its way arrives
    expect(await kept()).toEqual({ nodes: ['nodeA', 'nodeB'], at: 'nodeA' });
    expect(env.native.asked.some((r: any) => r.type === 'pushToken')).toBe(false);
  });

  it('pairing again with the same computer keeps its place and its name, and frees the old connection', async () => {
    env.native = paired();
    hook();
    await flush();
    await pair(code('nodeA'));
    await pair(code('nodeB'));
    await hook().rename('nodeA', '  Studio ');
    await pair(code('nodeA', 'again'));
    expect(hook().computers.map((c) => [c.host.node, c.host.label])).toEqual([['nodeA', 'Studio'], ['nodeB', undefined]]);
    expect(env.native.open.size).toBe(2);
  });

  it('leaves one computer and nothing of the others', async () => {
    env.native = paired();
    hook();
    await flush();
    await pair(code('nodeA'));
    await pair(code('nodeB'));
    const { transport, epoch } = hook();
    await hook().disconnect('nodeA'); // not the one on the screen
    await flush();
    expect(hook()).toMatchObject({ epoch, transport });
    expect(await kept()).toEqual({ nodes: ['nodeB'], at: 'nodeB' });
    expect([...env.store.keys()].filter((k) => k.includes('nodeA'))).toEqual([]);
    expect(server.dropped).toEqual(['nodeA']); // the other one can still send
    await hook().disconnect('nodeB');
    await flush();
    expect(env.native.asked.at(-1)).toMatchObject({ type: 'pushToken', token: null }); // no more notifications from it
    expect(server.dropped).toEqual(['nodeA', 'nodeB']);
    expect(hook().transport.host).toBeNull();
    expect(await kept()).toEqual({ nodes: [], at: null });
    expect(env.native.open.size).toBe(0);
  });

  it('takes over the computer of an older version, also one that was paired after going back to it', async () => {
    const old = (node: string) => JSON.stringify({ node, relay: 'https://r.example', addrs: ['192.0.2.5:9'] });
    env.store.set('desk2.iroh.pairedHost', old('nodeA'));
    env.native = paired();
    hook();
    await flush();
    expect(hook().transport.host).toEqual({ node: 'nodeA', relay: 'https://r.example', addrs: ['192.0.2.5:9'] });
    await pair(code('nodeB'));
    // The older version reads one entry only: it finds the computer that was on the screen.
    expect(JSON.parse(env.store.get('desk2.iroh.pairedHost')!).node).toBe('nodeB');
    env.store.set('desk2.iroh.pairedHost', old('nodeC'));
    expect(await kept()).toEqual({ nodes: ['nodeA', 'nodeB', 'nodeC'], at: 'nodeC' });
  });

  it('a pairing right after leaving a computer waits until that computer has been told', async () => {
    const order: string[] = [];
    let release = () => {};
    const gate = new Promise<void>((done) => { release = done; });
    env.native = nativeFake((r) => (r.type === 'connect' ? { type: 'paired' } : { type: 'sessions', sessions: [] }));
    const request = env.native.request;
    env.native.request = async (h: number, raw: string) => {
      const r = JSON.parse(raw);
      order.push(r.type);
      if (r.type === 'pushToken') await gate;
      return request(h, raw);
    };
    hook();
    await flush();
    await pair(code('nodeA'));
    await hook().disconnect('nodeA');
    const next = hook().pairFromUrl(code('nodeB'), ALL_RIGHTS);
    await flush();
    expect(order).toEqual(['connect', 'pushToken']);
    release();
    expect(await next).toBe(true);
    expect(order).toEqual(['connect', 'pushToken', 'connect']);
  });

  /** Computers by node; a silent one takes every question and never answers, or does not even let itself be dialed. */
  function computers(silent: Set<string>, undialable = new Set<string>()) {
    const messages: unknown[] = [];
    const nodes = new Map<number, string>();
    const late: Array<() => void> = [];
    const closed: string[] = [];
    const paired: string[] = [];
    let next = 1;
    env.native = {
      connect: async (_k: string, node: string) => {
        if (undialable.has(node)) await new Promise<void>((done) => { late.push(done); });
        nodes.set(next, node);
        return next++;
      },
      request: async (h: number, raw: string) => {
        const node = nodes.get(h)!;
        if (silent.has(node)) await new Promise<void>((done) => { late.push(done); });
        const { type, action } = JSON.parse(raw);
        if (type === 'do') { messages.push({ node, action }); return JSON.stringify({ type: 'done', data: {} }); }
        if (type === 'connect') paired.push(node);
        return JSON.stringify(type === 'connect' ? { type: 'paired' } : { type: 'sessions', sessions: [] });
      },
      close: async (h: number) => { closed.push(nodes.get(h)!); },
      generateSecretKey: () => 'a'.repeat(64),
    };
    return { late, closed, paired, messages };
  }

  it('waits for unlock on cold launch and sends Watch text only to its paired sender, even with another computer selected', async () => {
    const { messages } = computers(new Set());
    hook();
    await flush();
    await pair(code('nodeA'));
    await pair(code('nodeB'));
    rt.unmount();
    rt = createRuntime();
    env.state = 'background';
    env.locked = true;
    hook();
    const reply = { from: 'fromA', reply: 'c'.repeat(32), text: 'Yes', date: Date.now() };
    env.reply(reply);
    await flush();
    expect(messages).toEqual([]);
    env.unlock();
    await flush();
    expect(hook().transport.host?.node).toBe('nodeB');
    expect(messages).toEqual([{ node: 'nodeA', action: { kind: 'replyToNotice', reply: reply.reply, text: 'Yes' } }]);
    env.state = 'background';
    env.reply({ ...reply, reply: 'd'.repeat(32) });
    await flush();
    expect(messages[1]).toMatchObject({ node: 'nodeA' });
    await hook().disconnect('nodeA');
    env.reply(reply);
    env.reply({ ...reply, from: 'unknown' });
    await flush();
    expect(messages).toHaveLength(2);
  });

  it('a silent old computer holds nothing up, and its late answer changes nothing at the new one', async () => {
    vi.useFakeTimers();
    const silent = new Set<string>();
    const { late, closed } = computers(silent);
    hook();
    await flush();
    await pair(code('nodeA'));
    const old = hook().transport;
    silent.add('nodeA');
    const asked = old.listSessions().then(() => 'taken', () => 'dropped');
    expect(await pair(code('nodeB'))).toBe(true);
    const now = hook();
    expect(now).toMatchObject({ epoch: 2, ask: null });
    await hook().disconnect('nodeA');
    // An iPhone first tells it that it wants no more notifications, for 3 s at most.
    await vi.advanceTimersByTimeAsync(3000);
    late.forEach((done) => done());
    expect(await asked).toBe('dropped');
    await flush();
    expect(closed).toEqual(expect.arrayContaining(['nodeA']));
    expect(closed).not.toContain('nodeB');
    expect(hook()).toMatchObject({ epoch: 2, transport: now.transport });
    expect(await kept()).toEqual({ nodes: ['nodeB'], at: 'nodeB' });
    expect(await hook().transport.listSessions()).toEqual([]);
  });

  it('of several quick changes the last one counts', async () => {
    const { late, paired } = computers(new Set(['nodeC']), new Set(['nodeB']));
    hook();
    await flush();
    await pair(code('nodeA'));
    const b = hook().pairFromUrl(code('nodeB'), ALL_RIGHTS);
    await flush();
    const c = hook().pairFromUrl(code('nodeC'), ALL_RIGHTS);
    await flush();
    const d = hook().pairFromUrl(code('nodeD'), ALL_RIGHTS);
    await flush();
    expect(await Promise.all([b, c, d])).toEqual([false, false, true]);
    late.forEach((done) => done());
    await flush();
    expect(paired).not.toContain('nodeB'); // its dialing ended too late to ask anything
    expect(hook()).toMatchObject({ epoch: 2, notice: null });
    expect(hook().transport.host?.node).toBe('nodeD');
    expect(await kept()).toEqual({ nodes: ['nodeA', 'nodeD'], at: 'nodeD' });
  });

  it('going back, or opening another code, ends the pairing under way', async () => {
    const { late } = computers(new Set(), new Set(['nodeA', 'nodeB']));
    hook();
    await flush();
    hook().askFor(code('nodeA'));
    const a = hook().pairFromUrl(code('nodeA'), ALL_RIGHTS);
    await flush();
    hook().cancelAsk();
    expect(await a).toBe(false);
    hook().askFor(code('nodeB'));
    const b = hook().pairFromUrl(code('nodeB'), ALL_RIGHTS);
    await flush();
    hook().askFor(code('nodeB')); // the same code once more changes nothing
    hook().askFor(code('nodeC'));
    expect(await b).toBe(false);
    late.forEach((done) => done());
    await flush();
    expect(hook()).toMatchObject({ epoch: 0, notice: null, ask: { url: code('nodeC') } });
    expect(await kept()).toEqual({ nodes: [], at: null });
  });

  it('a silent new computer is given up after 20 s with a message, and another one can be chosen', async () => {
    vi.useFakeTimers();
    computers(new Set(), new Set(['nodeB']));
    hook();
    await flush();
    await pair(code('nodeA'));
    hook().askFor(code('nodeB'));
    let done: boolean | null = null;
    void hook().pairFromUrl(code('nodeB'), ALL_RIGHTS).then((v) => { done = v; });
    await vi.advanceTimersByTimeAsync(PAIR_MS - 1);
    expect(done).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(done).toBe(false);
    expect(hook()).toMatchObject({ epoch: 1, notice: { text: expect.stringContaining('Nie można połączyć się z komputerem') }, ask: { url: code('nodeB') } });
    expect(await kept()).toEqual({ nodes: ['nodeA'], at: 'nodeA' });
    expect(await pair(code('nodeC'))).toBe(true);
    expect(hook().transport.host?.node).toBe('nodeC');
  });

  it('starts empty before pairing, and with the saved desktop at once even while it sleeps', async () => {
    env.native = null;
    expect(hook()).toMatchObject({ starting: false });
    expect(hook().transport.host).toBeNull();
    rt.unmount();
    rt = createRuntime();
    env.store.set('desk2.iroh.pairedHost', JSON.stringify({ node: 'saved', relay: null, addrs: [] }));
    env.native = nativeFake(() => { throw new Error('connect failed'); });
    expect(hook().starting).toBe(true);
    await flush();
    expect(hook().starting).toBe(false);
    expect(hook().transport.host?.node).toBe('saved');
    expect(env.native.asked).toEqual([]);
  });

  it('refuses text that is not a pairing link', async () => {
    env.native = paired();
    hook();
    await flush();
    hook().askFor('123456');
    expect(hook()).toMatchObject({ ask: null, notice: { text: expect.stringContaining('desk://pair/') } });
  });
});
