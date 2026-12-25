import { describe, expect, it, vi } from 'vitest';
import type { RemoteRequest, RemoteResponse } from '@desk2/protocol';
import { DeskRemoteError, IrohTransport, mapNativeError, type IrohNative } from './irohTransport';

const NODE = 'abc123';
const SECRET = 'a'.repeat(64);

function fakeNative(handler: (req: RemoteRequest) => RemoteResponse | Error) {
  const calls: { connect: unknown[][]; requests: RemoteRequest[]; closed: number } = {
    connect: [],
    requests: [],
    closed: 0,
  };
  const native: IrohNative = {
    generateSecretKey: () => SECRET,
    publicId: async () => 'me',
    connect: async (...args) => {
      calls.connect.push(args);
      return calls.connect.length;
    },
    request: async (_handle, json) => {
      const req = JSON.parse(json) as RemoteRequest;
      calls.requests.push(req);
      const out = handler(req);
      if (out instanceof Error) throw out;
      return JSON.stringify(out);
    },
    close: async () => {
      calls.closed += 1;
    },
  };
  return { native, calls };
}

const host = { node: NODE, relay: null, addrs: ['127.0.0.1:1'] };

describe('IrohTransport', () => {
  it('sends listSessions and returns the sessions', async () => {
    const sessions = [{ slug: 's', path: '/p', agent: 'claude', instance: 0, state: 'idle' as const }];
    const { native, calls } = fakeNative(() => ({ type: 'sessions', sessions }));
    const t = new IrohTransport(native, SECRET, host);
    expect(await t.listSessions()).toEqual(sessions);
    expect(calls.connect).toEqual([[SECRET, NODE, null, ['127.0.0.1:1'], false]]);
    expect(calls.requests).toEqual([{ type: 'listSessions' }]);
  });

  it('reads only the paired host push subscription and propagates an opt-out', async () => {
    const subscription = { server:'https://notify.example.test', topic:'desk-' + 'a'.repeat(64), mode:'ntfy' as const };
    let enabled = true;
    const { native, calls } = fakeNative(() => ({type:'pushSubscription',subscription:enabled ? subscription : null}));
    const t = new IrohTransport(native,SECRET,host);
    expect(t.pushHostId).toBe(NODE);
    expect(await t.pushSubscription()).toEqual(subscription);
    enabled = false;
    expect(await t.pushSubscription()).toBeNull();
    expect(calls.requests).toEqual([{type:'pushSubscription'},{type:'pushSubscription'}]);
  });

  it('never obtains a push topic without pairing or after a revoked pairing', async () => {
    const { native, calls } = fakeNative(() => ({type:'error',code:'unauthorized',message:'revoked'}));
    const unpaired = new IrohTransport(native,SECRET,null);
    expect(unpaired.pushHostId).toBe('');
    await expect(unpaired.pushSubscription()).rejects.toMatchObject({code:'not_paired'});
    expect(calls.requests).toEqual([]);
    const revoked = new IrohTransport(native,SECRET,host);
    await expect(revoked.pushSubscription()).rejects.toMatchObject({code:'unauthorized'});
  });

  it('connects once for several requests', async () => {
    const { native, calls } = fakeNative(() => ({ type: 'lines', slug: 's', text: 'hi' }));
    const t = new IrohTransport(native, SECRET, host);
    await Promise.all([t.readLines('s', 2), t.readLines('s', 3)]);
    expect(calls.connect).toHaveLength(1);
    expect(calls.requests.map((r) => r.type)).toEqual(['readLines', 'readLines']);
  });

  it('maps a desktop error response to DeskRemoteError', async () => {
    const { native } = fakeNative(() => ({ type: 'error', code: 'unauthorized', message: 'device is not paired' }));
    const t = new IrohTransport(native, SECRET, host);
    await expect(t.listSessions()).rejects.toMatchObject({
      name: 'DeskRemoteError',
      code: 'unauthorized',
    });
  });

  it('maps native failures to a coded error', async () => {
    const { native } = fakeNative(() => new Error('request timed out'));
    const t = new IrohTransport(native, SECRET, host);
    await expect(t.sendText('s', 'x')).rejects.toBeInstanceOf(DeskRemoteError);
    await expect(t.sendText('s', 'x')).rejects.toMatchObject({ code: 'timeout' });
  });

  it('runs a voice call: start, say, pending rings, hang up', async () => {
    const { native, calls } = fakeNative((req) => {
      switch (req.type) {
        case 'callStart':
          return { type: 'callStarted', callId: 'call-1', project: req.project ?? null, greeting: 'Cześć' };
        case 'callSay':
          return { type: 'callReply', callId: req.callId, text: `echo ${req.text}` };
        case 'pendingCalls':
          return {
            type: 'pendingCalls',
            calls: [{ id: 'r', agent: 'claude', title: 't', reason: 'x', project: null, initialPrompt: null, ts: 1 }],
          };
        default:
          return { type: 'callEnded' };
      }
    });
    const t = new IrohTransport(native, SECRET, host);
    expect(await t.callStart({ incomingId: 'r' })).toEqual({ callId: 'call-1', project: null, greeting: 'Cześć' });
    expect(await t.callSay('call-1', 'hej')).toBe('echo hej');
    expect((await t.pendingCalls())[0].id).toBe('r');
    await t.callEnd('call-1');
    expect(calls.requests).toEqual([
      { type: 'callStart', project: null, incomingId: 'r' },
      { type: 'callSay', callId: 'call-1', text: 'hej' },
      { type: 'pendingCalls' },
      { type: 'callEnd', callId: 'call-1' },
    ]);
  });

  it('supports callStarted.can + callProgress and stays compatible with older Desk and older app payloads', async () => {
    const { native, calls } = fakeNative((req) => {
      switch (req.type) {
        case 'callStart':
          return { type: 'callStarted', callId: 'call-2', project: null, greeting: null, can: ['progress'] };
        case 'callProgress':
          return { type: 'callProgress', callId: req.callId, activity: 'Czytam app.ts', text: 'Pierwsze zdanie. ' };
        default:
          return { type: 'callEnded' };
      }
    });
    const t = new IrohTransport(native, SECRET, host);
    const started = await t.callStart();
    expect(started).toEqual({ callId: 'call-2', project: null, greeting: null, can: ['progress'] });
    expect(await t.callProgress('call-2')).toEqual({ activity: 'Czytam app.ts', text: 'Pierwsze zdanie. ' });
    expect(calls.requests).toEqual([
      { type: 'callStart', project: null, incomingId: null },
      { type: 'callProgress', callId: 'call-2' },
    ]);

    // Older Desk omits `can`: new app sees no `can` field and falls back cleanly.
    const older = new IrohTransport(
      fakeNative(() => ({ type: 'callStarted', callId: 'call-old', project: null, greeting: 'Cześć' })).native,
      SECRET,
      host
    );
    expect(await older.callStart()).toEqual({ callId: 'call-old', project: null, greeting: 'Cześć' });
  });

  it('surfaces the desktop call errors with their codes', async () => {
    const { native } = fakeNative(() => ({ type: 'error', code: 'no_call', message: 'no such call' }));
    const t = new IrohTransport(native, SECRET, host);
    await expect(t.callSay('x', 'hej')).rejects.toMatchObject({ code: 'no_call' });
    await expect(t.callStart()).rejects.toMatchObject({ code: 'no_call' });
  });

  it('rejects an unexpected response type', async () => {
    const { native } = fakeNative(() => ({ type: 'sent' }));
    const t = new IrohTransport(native, SECRET, host);
    await expect(t.listPermissions()).rejects.toMatchObject({ code: 'protocol' });
  });

  it('pairs from the QR payload, remembers the host and returns the device', async () => {
    const { native, calls } = fakeNative(() => ({ type: 'paired' }));
    const t = new IrohTransport(native, SECRET, null);
    const payload = {
      v: 1,
      node: NODE,
      relay: 'https://relay.example./',
      token: 'TOK',
      addrs: [],
    };
    const code = 'desk://pair/' + Buffer.from(JSON.stringify(payload)).toString('base64url');
    const res = await t.pair(code, 'iPhone');
    expect(res.paired).toBe(true);
    expect(res.device.name).toBe('iPhone');
    expect(calls.requests).toEqual([{ type: 'pair', token: 'TOK', name: 'iPhone' }]);
    expect(t.host).toEqual({ node: NODE, relay: 'https://relay.example./', addrs: [] });
  });

  it('refuses requests before pairing', async () => {
    const { native } = fakeNative(() => ({ type: 'sessions', sessions: [] }));
    const t = new IrohTransport(native, SECRET, null);
    await expect(t.listSessions()).rejects.toMatchObject({ code: 'not_paired' });
  });

  it('sends deskInfo, measures request RTT excluding connect, and tracks connection state', async () => {
    const info = { name: 'Mac-Studio', os: 'macos' as const, worktrees: 3, activeSessions: 1 };
    let now = 1000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const native: IrohNative = {
        generateSecretKey: () => SECRET,
        publicId: async () => 'me',
        connect: async () => {
          now += 250;
          return 1;
        },
        request: async (_handle, json) => {
          const req = JSON.parse(json) as RemoteRequest;
          expect(req).toEqual({ type: 'deskInfo' });
          now += 17;
          return JSON.stringify({ type: 'deskInfo', info });
        },
        close: async () => {},
      };
      const t = new IrohTransport(native, SECRET, host);
      expect(t.connected).toBe(false);
      expect(t.latencyMs).toBeNull();
      expect(await t.getDeskInfo()).toEqual({ info, latencyMs: 17 });
      expect(t.connected).toBe(true);
      expect(t.latencyMs).toBe(17);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('rejects an unexpected response to deskInfo and clears connected on timeout', async () => {
    const { native } = fakeNative(() => ({ type: 'sent' }));
    const t = new IrohTransport(native, SECRET, host);
    await expect(t.getDeskInfo()).rejects.toMatchObject({ code: 'protocol' });

    const timeoutNative = fakeNative(() => new Error('request timed out')).native;
    const t2 = new IrohTransport(timeoutNative, SECRET, host);
    await expect(t2.getDeskInfo()).rejects.toMatchObject({ code: 'timeout' });
    expect(t2.connected).toBe(false);
  });

  it('close() closes the native connection', async () => {
    const { native, calls } = fakeNative(() => ({ type: 'sessions', sessions: [] }));
    const t = new IrohTransport(native, SECRET, host);
    await t.listSessions();
    await t.close();
    expect(calls.closed).toBe(1);
  });
});

describe('mapNativeError', () => {
  it.each([
    ['connect timed out', 'timeout'],
    ['request timed out', 'timeout'],
    ['connect failed: no route', 'unreachable'],
    ['not connected', 'unreachable'],
    ['bad node id: x', 'bad_address'],
    ['weird', 'unknown'],
  ])('%s -> %s', (msg, code) => {
    expect(mapNativeError(new Error(msg)).code).toBe(code);
  });
});

// Emulates DeskIrohModule.swift: every connect is its own client with a handle.
function handleNative() {
  const clients = new Map<number, { node: string; dead: boolean }>();
  let next = 1;
  const native: IrohNative = {
    generateSecretKey: () => SECRET,
    publicId: async () => 'me',
    connect: async (_k, node) => {
      clients.set(next, { node, dead: false });
      return next++;
    },
    request: async (handle, json) => {
      const c = clients.get(handle);
      if (!c || c.dead) throw new Error('not connected');
      const req = JSON.parse(json);
      if (req.type === 'pair') return JSON.stringify({ type: 'paired' });
      return JSON.stringify({ type: 'sessions', sessions: [] });
    },
    close: async (handle) => {
      clients.delete(handle);
    },
  };
  return { native, clients };
}

function pairCode(node: string) {
  return 'desk://pair/' + Buffer.from(JSON.stringify({ v: 1, node, relay: null, token: 'tok' })).toString('base64url');
}

describe('IrohTransport native clients', () => {
  it('closing the old transport after re-pairing does not kill the new one', async () => {
    const { native, clients } = handleNative();
    const t1 = new IrohTransport(native, SECRET, { node: 'deskA', relay: null, addrs: [] });
    await t1.listSessions();
    const t2 = new IrohTransport(native, SECRET, null);
    await t2.pair(pairCode('deskB'));
    await t1.close();
    expect([...clients.values()].map((c) => c.node)).toEqual(['deskB']);
    expect(await t2.listSessions()).toEqual([]);
  });

  it('a computer that was left is never dialed again, and its late answer is dropped', async () => {
    const { native, calls } = fakeNative(() => ({ type: 'sessions', sessions: [] }));
    let answer!: (raw: string) => void;
    native.request = () => new Promise((done) => { answer = done; });
    const t = new IrohTransport(native, SECRET, { node: 'deskA', relay: null, addrs: [] });
    const late = t.listSessions();
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
    await t.close();
    answer(JSON.stringify({ type: 'sessions', sessions: [] }));
    await expect(late).rejects.toMatchObject({ code: 'unreachable' });
    await expect(t.listSessions()).rejects.toMatchObject({ code: 'unreachable' });
    expect(t.connected).toBe(false);
    expect(calls).toMatchObject({ connect: [expect.anything()], closed: 1 });
  });

  it('left while it still dials: nothing is asked there, and the client that comes late is closed', async () => {
    const { native, calls } = fakeNative(() => ({ type: 'paired' }));
    let dialed!: (handle: number) => void;
    native.connect = () => new Promise((done) => { dialed = done; });
    const t = new IrohTransport(native, SECRET, null);
    const pairing = t.pair(pairCode('deskA'));
    await vi.waitFor(() => expect(dialed).toBeTypeOf('function'));
    const closing = t.close();
    dialed(1);
    await expect(pairing).rejects.toMatchObject({ code: 'unreachable' });
    await closing;
    expect(calls).toMatchObject({ requests: [], closed: 1 });
  });

  it('a pairing asks for a fresh client, and dialing again after a lost connection does not', async () => {
    const { native, clients } = handleNative();
    const fresh: boolean[] = [];
    const connect = native.connect;
    native.connect = (...args) => { fresh.push(args[4]); return connect(...args); };
    const t = new IrohTransport(native, SECRET, null);
    await t.pair(pairCode('deskA'));
    await t.listSessions();
    for (const c of clients.values()) c.dead = true;
    await t.listSessions().catch(() => {});
    await t.listSessions();
    expect(fresh).toEqual([true, false]);
  });

  it('redials after the native client reports not connected', async () => {
    const { native, clients } = handleNative();
    const t = new IrohTransport(native, SECRET, { node: 'deskA', relay: null, addrs: [] });
    await t.listSessions();
    for (const c of clients.values()) c.dead = true;
    await expect(t.listSessions()).rejects.toMatchObject({ code: 'unreachable' });
    expect(await t.listSessions()).toEqual([]);
    expect(clients.size).toBe(1);
  });
});

describe('rights and actions', () => {
  const rights = { sessions: true, approvals: false, screen: true, power: true, unlock: false, files: true };
  const code = 'desk://pair/' + Buffer.from(JSON.stringify({ v: 1, node: 'n', relay: null, token: 'once' })).toString('base64url');

  it('connects with the chosen rights, and with the same token by the old request when Desk is older', async () => {
    const asked: any[] = [];
    let old = false;
    const { native } = fakeNative((r: any) => {
      asked.push(r);
      return old && r.type === 'connect' ? { type: 'error', code: 'bad_request', message: 'unknown variant' } : { type: 'paired' };
    });
    await new IrohTransport(native, SECRET, null).pair(code, 'Telefon', rights);
    expect(asked).toEqual([{ type: 'connect', token: 'once', name: 'Telefon', rights }]);
    old = true;
    await new IrohTransport(native, SECRET, null).pair(code, 'Telefon', rights);
    expect(asked.slice(1)).toEqual([{ type: 'connect', token: 'once', name: 'Telefon', rights }, { type: 'pair', token: 'once', name: 'Telefon' }]);
  });

  it('a refused token is not tried again by the old request', async () => {
    const asked: any[] = [];
    const { native } = fakeNative((r: any) => { asked.push(r.type); return { type: 'error', code: 'token', message: 'used' }; });
    await expect(new IrohTransport(native, SECRET, null).pair(code, 'Telefon', rights)).rejects.toMatchObject({ code: 'token' });
    expect(asked).toEqual(['connect']);
  });

  it('returns the data of an action and says when this build cannot wake a computer', async () => {
    const { native } = fakeNative((r: any) => ({ type: 'done', data: { echo: r.action.kind } }));
    const t = new IrohTransport(native, SECRET, host);
    expect(await t.act({ kind: 'computer' })).toEqual({ echo: 'computer' });
    await expect(t.wake('aa:bb:cc:dd:ee:ff', ['192.168.1.255'])).rejects.toMatchObject({ code: 'unsupported' });
  });
});
