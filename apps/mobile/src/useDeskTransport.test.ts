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
vi.mock('./pairingStore', () => ({
  loadPairedHost: async () => env.saved,
  getOrCreateSecretKey: async () => 'key',
  savePairedHost: async () => {},
}));

import { useDeskTransport } from './useDeskTransport';

const code = (node: string, token = 't') =>
  'desk://pair/' + Buffer.from(JSON.stringify({ v: 1, node, token })).toString('base64url');

let rt: Runtime;
const hook = () => rt.render(() => useDeskTransport());

function nativeFake(reply: (n: number, raw: any) => any) {
  const open = new Set<number>();
  let next = 1;
  return {
    open,
    connect: async () => (open.add(next), next++),
    request: async (_h: number, raw: string) => JSON.stringify(reply(0, JSON.parse(raw))),
    close: async (h: number) => void open.delete(h),
  };
}

beforeEach(() => {
  env.confirm = [];
  env.alerts = 0;
  env.saved = null;
  rt = createRuntime();
});
afterEach(() => rt.unmount());

describe('useDeskTransport', () => {
  it('M06 a spent pairing token frees the native client it dialed', async () => {
    env.native = nativeFake(() => ({ type: 'error', code: 'token', message: 'expired' }));
    hook();
    await flush();
    env.receive!({ url: code('nodeA', 'spent') });
    await flush();
    expect(hook().notice?.text).toContain('Kod parowania');
    expect(env.native.open.size).toBe(0);
  });

  it('pairs, then a link for another desktop needs a yes, and a no keeps the first', async () => {
    env.native = nativeFake((_, r) => (r.type === 'pair' ? { type: 'paired' } : { type: 'sessions', sessions: [] }));
    hook();
    await flush();
    env.receive!({ url: code('nodeA') });
    await flush();
    const first = hook();
    expect(first.transport.kind).toBe('iroh');
    expect(first.epoch).toBe(1);
    expect(env.alerts).toBe(0); // nothing to replace yet

    env.confirm = [false];
    env.receive!({ url: code('nodeB') });
    await flush();
    const kept = hook();
    expect(env.alerts).toBe(1);
    expect(kept.transport).toBe(first.transport);
    expect(kept.epoch).toBe(1);
    expect(env.native.open.size).toBe(1); // the refused dial did not leak

    env.confirm = [true];
    env.receive!({ url: code('nodeB') });
    await flush();
    const replaced = hook();
    expect(replaced.transport).not.toBe(first.transport);
    expect(replaced.epoch).toBe(2); // the shell is keyed by it: all peer state restarts
    expect(env.native.open.size).toBe(1); // the old desktop's client was closed
  });

  it('pairing again with the same desktop does not ask', async () => {
    env.native = nativeFake((_, r) => (r.type === 'pair' ? { type: 'paired' } : { type: 'sessions', sessions: [] }));
    hook();
    await flush();
    env.receive!({ url: code('nodeA') });
    await flush();
    env.receive!({ url: code('nodeA', 'again') });
    await flush();
    expect(env.alerts).toBe(0);
    expect(hook().epoch).toBe(2);
  });
});

describe('real pairing without a fixture fallback', () => {
  it('starts empty instead of displaying a sample computer before pairing', async () => {
    env.native = null;
    const state = hook();
    expect(state.transport.kind).toBe('iroh');
    expect((await state.transport.getMetadata()).projects).toEqual([]);
  });
  it('retains the saved desktop while offline instead of switching to demo data', async () => {
    env.saved = {node: 'saved', relay: null, addrs: []};
    env.native = nativeFake(() => { throw new Error('connect failed'); });
    hook(); await flush();
    const state = hook();
    expect(state.transport.kind).toBe('iroh');
    expect((state.transport as any).host.node).toBe('saved');
    expect((await state.transport.getMetadata()).projects).toEqual([]);
  });
  it('manual paste uses the same pairing, persistence and replacement confirmation as a link', async () => {
    env.native = nativeFake((_, r) => r.type === 'pair' ? {type:'paired'} : {type:'sessions',sessions:[]});
    hook(); await flush();
    expect(await hook().pairFromUrl(code('manual'))).toBe(true);
    expect((hook().transport as any).host.node).toBe('manual');
    expect(await hook().pairFromUrl('123456')).toBe(false);
  });
});
