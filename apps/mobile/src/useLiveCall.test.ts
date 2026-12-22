import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, deferred, flush, type Runtime } from './testing/hookRuntime';

const alerts=vi.hoisted(()=>({start:vi.fn(),stop:vi.fn()}));
vi.mock('./callAlerts',()=>({startCallAlert:()=>{alerts.start();return alerts.stop;}}));
vi.mock('react', async () => (await import('./testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, Settings: { get: () => undefined } }));
vi.mock('./callNotifications', () => ({
  dismissIncomingCallNotification: async () => {},
  presentIncomingCallNotification: async () => {},
}));
const voiceRef: { current: unknown } = { current: null };
vi.mock('./callVoice', () => ({ loadCallVoice: () => voiceRef.current }));

import { DeskRemoteError } from './irohTransport';
import { useLiveCall } from './useLiveCall';

const noop = () => {};
const ok = async () => {};

function client(cfg: Record<string, unknown> = {}) {
  return {
    kind: 'iroh',
    pendingCalls: async () => [],
    callStart: async () => ({ callId: 'X', greeting: null }),
    callSay: async () => 'reply',
    callEnd: ok,
    ...cfg,
  } as any;
}

let rt: Runtime;
function mount(transport: any, voice: any = null) {
  voiceRef.current = voice;
  rt = createRuntime();
  const opts: any = { transport, appActive: true, speaker: false, notificationsEnabled: false, texts: {} };
  const view = () => rt.render(() => useLiveCall(opts));
  const connect = async () => {
    view().open();
    view().answer(true);
    await flush();
    expect(view().state.phase).toBe('listening');
  };
  return { view, opts, connect };
}

function fakeVoice() {
  const v: any = {
    handlers: null as any,
    listens: 0,
    requestPermissions: async () => true,
    listen: (h: any) => {
      v.handlers = h;
      v.listens++;
    },
    stopListening: () => {
      v.handlers = null;
    },
    speak: noop,
    stopSpeaking: noop,
  };
  return v;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  rt?.unmount();
  vi.useRealTimers();
});

describe('live call: ownership of attempts, peers and turns', () => {
  it('M01 changing the paired desktop ends the old call on the old one and drops its speech', async () => {
    const received: unknown[] = [];
    const ended: string[] = [];
    const voice = fakeVoice();
    const { view, opts } = mount(client({ callEnd: async (id: string) => void ended.push(id) }), voice);
    view().open();
    view().answer();
    await flush();
    view();
    expect(voice.handlers).toBeTruthy();
    const stale = voice.handlers;
    opts.transport = client({ callSay: async (id: string, text: string) => (received.push([id, text]), 'other') });
    view();
    stale.onFinal('words for A');
    await flush();
    expect(received).toEqual([]);
    expect(ended).toEqual(['X']);
    expect(view().state.phase).toBe('idle');
  });

  it('M02 a late callStart of an older attempt cannot claim the new attempt', async () => {
    const a = deferred<any>(), b = deferred<any>(), q = [a, b], ended: string[] = [];
    const { view } = mount(client({ callStart: () => q.shift()!.promise, callEnd: async (id: string) => void ended.push(id) }));
    view().open();
    view().answer(true);
    view().end();
    view().open();
    view().answer(true);
    a.resolve({ callId: 'A' });
    await flush();
    b.resolve({ callId: 'B' });
    await flush();
    expect(view().state.callId).toBe('B');
    expect(ended).toEqual(['A']);
  });

  it('M03 a later ring with a reused id rings again', async () => {
    let ts = 1;
    const { view } = mount(client({ pendingCalls: async () => [{ id: 'demo-call-1', title: 'Desk', reason: 'test', ts, project: null, initialPrompt: null }] }));
    view();
    await flush();
    expect(view().state.ring).toBeTruthy();
    view().decline();
    view();
    ts = 2;
    await vi.advanceTimersByTimeAsync(1500);
    view();
    await vi.advanceTimersByTimeAsync(3000);
    await flush();
    expect(view().state.phase).toBe('ringing');
  });

  it('M04 words the desktop refused (busy) are not answered with an older result', async () => {
    const sent: string[] = [];
    const { view, connect } = mount(client({ callSay: async (_: string, text: string) => { sent.push(text); if (text) throw new DeskRemoteError('busy', 'previous turn'); return 'previous result'; } }));
    await connect();
    view().submitText('new');
    await flush();
    expect(sent).toEqual(['new']);
    expect(view().state.lines.map((l) => l.text)).not.toContain('previous result');
    expect(view().state.error).toBeTruthy();
    expect(view().state.phase).toBe('listening');
  });

  it('a longer job from the call of a session: says once that it is working and waits for the result', async () => {
    const sent: string[] = [], spoken: string[] = [], result = deferred<string>();
    const voice = fakeVoice();
    voice.speak = (s: string[], done: () => void) => { spoken.push(...s); done(); };
    const { view, opts } = mount(client({
      callStart: async () => ({ callId: 'agent-call-1', greeting: null }),
      callSay: async (_: string, text: string) => { sent.push(text); if (sent.length <= 20) throw new DeskRemoteError('timeout', 'x'); return result.promise; },
    }), voice);
    opts.texts = { working: 'Pracuję nad tym.' };
    view().open();
    view().answer();
    await flush();
    view();
    voice.handlers.onFinal('Popraw testy');
    for (let i = 0; i < 30; i++) await flush();
    view();
    expect(spoken).toEqual(['Pracuję nad tym.']);
    expect(view().state.phase).toBe('thinking');
    result.resolve('Zrobione.');
    await flush();
    view();
    expect(sent.filter(Boolean)).toEqual(['Popraw testy']);
    expect(view().state.lines.map((l) => l.text)).toEqual(['Popraw testy', 'Pracuję nad tym.', 'Zrobione.']);
    expect(spoken).toEqual(['Pracuję nad tym.', 'Zrobione.']);
  });

  it('M05 a call the desktop no longer has ends the call and stops listening', async () => {
    const turn = deferred<string>();
    const voice = fakeVoice();
    const { view } = mount(client({ callSay: () => turn.promise }), voice);
    view().open();
    view().answer();
    await flush();
    view();
    voice.handlers.onFinal('text');
    view();
    turn.reject(new DeskRemoteError('no_call', 'expired'));
    await flush();
    expect(view().state.phase).toBe('ended');
    view();
    expect(voice.handlers).toBeNull();
    expect(voice.listens).toBe(1);
  });

  it('M07 hangup during callStart without redial closes the late call', async () => {
    const start = deferred<any>(), ended: string[] = [];
    const { view } = mount(client({ callStart: () => start.promise, callEnd: async (id: string) => void ended.push(id) }));
    view().open();
    view().answer(true);
    view().end();
    start.resolve({ callId: 'A' });
    await flush();
    expect(ended).toEqual(['A']);
    expect(view().state.phase).toBe('ended');
  });

  it('M11 a late answer of call A resolving before B starts does not leak its prompt', async () => {
    const late = deferred<any>(), texts: unknown[] = [];
    let rings: any[] = [{ id: 'desk-A', reason: 'hello', title: 'first', initialPrompt: 'first call only', project: null, ts: 1 }];
    const { view } = mount(client({
      pendingCalls: async () => rings,
      callStart: async ({ incomingId }: any) => (incomingId ? late.promise : { callId: 'B' }),
      callSay: async (id: string, text: string) => (texts.push([id, text]), 'ok'),
    }));
    view();
    await flush();
    view().answer(true);
    view().end();
    view();
    rings = [];
    late.resolve({ callId: 'A' });
    await flush();
    view().open();
    view().answer(true);
    await flush();
    view();
    await flush();
    expect(texts).toEqual([]);
  });

  it('M12 hangup before the permission result prevents starting a call', async () => {
    const permission = deferred<boolean>(), starts: string[] = [];
    const voice = { ...fakeVoice(), requestPermissions: () => permission.promise };
    const { view } = mount(client({ callStart: async () => (starts.push('started'), { callId: 'A' }) }), voice);
    view().open();
    view().answer();
    view().end();
    view();
    permission.resolve(true);
    await flush();
    expect(starts).toEqual([]);
  });

  it('M13 a timed-out accepted turn is collected without resending the words', async () => {
    const sent: string[] = [];
    const { view, connect } = mount(client({ callSay: async (_: string, text: string) => { sent.push(text); if (text) throw new DeskRemoteError('timeout', 'slow'); return 'this result'; } }));
    await connect();
    view().submitText('once');
    await flush();
    expect(sent).toEqual(['once', '']);
    expect(view().state.lines.at(-1)!.text).toBe('this result');
  });

  it('M14 an old call A cannot put its prompt into the active call B', async () => {
    const late = deferred<any>(), turn = deferred<string>(), texts: unknown[] = [];
    let rings: any[] = [{ id: 'desk-A', reason: 'hello', title: 'first', initialPrompt: 'first call only', project: null, ts: 1 }];
    const { view } = mount(client({
      pendingCalls: async () => rings,
      callStart: async ({ incomingId }: any) => (incomingId ? late.promise : { callId: 'B' }),
      callSay: async (id: string, text: string) => (texts.push([id, text]), turn.promise),
    }));
    view();
    await flush();
    view().answer(true);
    view().end();
    view();
    rings = [];
    view().open();
    view().answer(true);
    await flush();
    view().submitText('B only');
    await flush();
    expect(view().state.phase).toBe('thinking');
    late.resolve({ callId: 'A' });
    await flush();
    turn.resolve('reply');
    await flush();
    view();
    view();
    await flush();
    expect(texts).toEqual([['B', 'B only']]);
  });

  it('M15 an incoming ring prompt is shown, never sent for the user by answering', async () => {
    const got: unknown[] = [];
    const { view } = mount(client({
      pendingCalls: async () => [{ id: 'call', agent: 'claude', title: 'Desk', ts: 1, reason: 'status', project: '/fixture', initialPrompt: 'undisplayed request' }],
      callSay: async (id: string, text: string) => (got.push([id, text]), 'ok'),
    }));
    view();
    await flush();
    expect(view().state.phase).toBe('ringing');
    expect(view().state.ring?.initialPrompt).toBe('undisplayed request'); // carried to the screen
    view().answer(true);
    await flush();
    view();
    await flush();
    expect(got).toEqual([]);
  });

  it('every step of a call goes to the desktop it was dialed on', async () => {
    const callsA: string[] = [];
    const A = client({ callStart: async () => ({ callId: 'A1', greeting: null }), callSay: async (id: string, t: string) => (callsA.push(`${id}:${t}`), 'ok') });
    const { view, opts, connect } = mount(A);
    await connect();
    opts.transport = client({ callSay: async () => { throw new Error('wrong desktop'); } });
    view().submitText('hi'); // the hook was re-rendered with B: the call is already gone
    await flush();
    expect(callsA).toEqual([]);
    expect(view().state.callId).toBeNull();
  });
});

describe('text-only reply to an incoming call', () => {
  it('uses the call id without microphone permissions, listening or speech output', async () => {
    const voice = { ...fakeVoice(), requestPermissions: vi.fn(async () => true), speak: vi.fn() };
    const sent: unknown[] = [];
    const {view} = mount(client({
      pendingCalls: async () => [{id:'incoming',title:'Real agent',reason:'Question',ts:1,project:null,initialPrompt:null}],
      callStart: async ({incomingId}:any) => { expect(incomingId).toBe('incoming'); return {callId:'text-call',greeting:'Hello'}; },
      callSay: async (id:string,text:string) => {sent.push([id,text]); return 'Real answer';},
    }), voice);
    view(); await flush();
    view().answer(true); await flush(); view(); view(); await flush();
    expect(view().state.phase).toBe('listening');
    view().submitText('My text'); await flush(); view(); view(); await flush();
    expect(sent).toEqual([['text-call','My text']]);
    expect(view().state.lines.at(-1)?.text).toBe('Real answer');
    expect(voice.requestPermissions).not.toHaveBeenCalled();
    expect(voice.speak).not.toHaveBeenCalled();
    expect(voice.listens).toBe(0);
  });
});

it('an authenticated incoming call rings only in foreground and stops on decline',async()=>{
 const {view,opts}=mount(client({pendingCalls:async()=>[{id:'native-ring',title:'Desk',reason:'test',ts:20,project:null,initialPrompt:null}]}));
 alerts.start.mockClear();alerts.stop.mockClear();
 view();await flush();view();
 expect(view().state.phase).toBe('ringing');expect(alerts.start).toHaveBeenCalledOnce();
 opts.appActive=false;view();expect(alerts.stop).toHaveBeenCalledOnce();
 opts.appActive=true;view();expect(alerts.start).toHaveBeenCalledTimes(2);
 view().decline();view();expect(alerts.stop).toHaveBeenCalledTimes(2);
});
