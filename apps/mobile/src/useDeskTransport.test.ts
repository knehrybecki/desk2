import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, flush, type Runtime } from './testing/hookRuntime';

vi.mock('react', async () => (await import('./testing/hookRuntime')).reactMock);

const env = vi.hoisted(() => ({
  receive: null as null | ((e: { url: string }) => void),
  confirm: [] as boolean[],
  alerts: 0,
  native: null as any,
  saved: null as any,
}));
vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  Settings: { get: () => undefined, set: () => {} },
  Linking: {
    getInitialURL: async () => null,
    addEventListener: (_: string, cb: (e: { url: string }) => void) => {
      env.receive = cb;
      return { remove: () => {} };
    },
  },
  Alert: {
    alert: (_t: string, _m: string, buttons: Array<{ onPress?: () => void }>) => {
      env.alerts++;
      const yes = env.confirm.shift() ?? false;
      buttons[yes ? 1 : 0].onPress?.();
    },
  },
}));
vi.mock('../modules/desk-iroh/src', () => ({ loadDeskIroh: () => env.native, NATIVE_UNAVAILABLE_MESSAGE: 'native unavailable' }));
const server = vi.hoisted(() => ({ stopped: 0 }));
vi.mock('./pushServer', () => ({ stopSending: async () => { server.stopped += 1; return true; } }));
vi.mock('./pairingStore', () => ({
  loadPairedHost: async () => env.saved,
  getOrCreateSecretKey: async () => 'key',
  savePairedHost: async (host: unknown) => { env.saved = host; },
  forgetPairedHost: async () => { env.saved = null; },
}));

import { ALL_RIGHTS } from './desk/logic';
import { useDeskTransport } from './useDeskTransport';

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
  };
}
const paired = () => nativeFake((r) => (r.type === 'connect' ? { type: 'paired' } : { type: 'sessions', sessions: [] }));
const pair = async (url: string) => {
  const done = hook().pairFromUrl(url, ALL_RIGHTS);
  await flush();
  return done;
};

beforeEach(() => {
  env.confirm = [];
  env.alerts = 0;
  env.saved = null;
  rt = createRuntime();
});
afterEach(() => rt.unmount());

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

  it('connects with the rights, then another desktop needs a yes, and a no keeps the first', async () => {
    env.native = paired();
    hook();
    await flush();
    env.receive!({ url: code('nodeA') });
    expect(await pair(code('nodeA'))).toBe(true);
    expect(env.native.asked).toEqual([{ type: 'connect', token: 't', name: 'iPhone', rights: ALL_RIGHTS }]);
    const first = hook();
    expect(first).toMatchObject({ epoch: 1, ask: null });
    expect(env.alerts).toBe(0); // nothing to replace yet

    env.confirm = [false];
    await pair(code('nodeB'));
    const kept = hook();
    expect(env.alerts).toBe(1);
    expect(kept.transport).toBe(first.transport);
    expect(kept.epoch).toBe(1);
    expect(env.native.open.size).toBe(1); // the refused dial did not leak

    env.confirm = [true];
    await pair(code('nodeB'));
    const replaced = hook();
    expect(replaced.transport).not.toBe(first.transport);
    expect(replaced.epoch).toBe(2); // the shell is keyed by it: all peer state restarts
    expect(env.native.open.size).toBe(1); // the old desktop's client was closed
  });

  it('pairing again with the same desktop does not ask', async () => {
    env.native = paired();
    hook();
    await flush();
    await pair(code('nodeA'));
    await pair(code('nodeA', 'again'));
    expect(env.alerts).toBe(0);
    expect(hook().epoch).toBe(2);
  });

  it('forgets the desktop after disconnecting', async () => {
    env.native = paired();
    hook();
    await flush();
    await pair(code('nodeA'));
    expect(env.saved.node).toBe('nodeA');
    await hook().disconnect();
    await flush();
    expect(env.native.asked.at(-1)).toMatchObject({ type: 'pushToken', token: null }); // no more notifications from it
    expect(env.saved).toBeNull();
    expect(hook().transport.host).toBeNull();
    expect(env.native.open.size).toBe(0);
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
    await hook().disconnect();
    const next = hook().pairFromUrl(code('nodeB'), ALL_RIGHTS);
    await flush();
    expect(order).toEqual(['connect', 'pushToken']);
    release();
    expect(await next).toBe(true);
    expect(order).toEqual(['connect', 'pushToken', 'connect']);
  });

  it('starts empty before pairing, and with the saved desktop at once even while it sleeps', async () => {
    env.native = null;
    expect(hook()).toMatchObject({ starting: false });
    expect(hook().transport.host).toBeNull();
    rt.unmount();
    rt = createRuntime();
    env.saved = { node: 'saved', relay: null, addrs: [] };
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
