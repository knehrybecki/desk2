import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, deferred, flush, type Runtime } from './testing/hookRuntime';

const platform = vi.hoisted(() => ({ OS: 'ios' as 'ios' | 'android' }));
const alerts = vi.hoisted(() => {
  const listeners = new Map<string, Array<(p: any) => void>>();
  let pendingAction: any = null;
  return {
    start: vi.fn(),
    stop: vi.fn(),
    shown: vi.fn(),
    dismissed: vi.fn(),
    silenced: vi.fn(async (_channel: string, _inFront: boolean) => false),
    route: vi.fn(async (_active: boolean, speaker: boolean): Promise<any> => ({
      active: _active,
      route: speaker ? 'speaker' : 'earpiece',
      loudspeaker: speaker,
    })),
    consumeCallAction: vi.fn(async () => {
      const next = pendingAction;
      pendingAction = null;
      return next;
    }),
    setPendingAction: (action: any) => { pendingAction = action; },
    addListener: vi.fn((ev: string, fn: (p: any) => void) => {
      const list = listeners.get(ev) ?? [];
      list.push(fn);
      listeners.set(ev, list);
      return { remove: () => void list.splice(list.indexOf(fn), 1) };
    }),
    emit: (ev: string, payload: any) => {
      listeners.get(ev)?.slice().forEach((fn) => fn(payload));
    },
    clearListeners: () => { listeners.clear(); pendingAction = null; },
  };
});
vi.mock('./callAlerts', () => ({
  startCallAlert: () => { alerts.start(); return alerts.stop; },
  isRingSilenced: alerts.silenced,
  loadCallAlerts: () => ({
    setCallAudioRoute: alerts.route,
    addListener: alerts.addListener,
    consumeCallAction: alerts.consumeCallAction,
  }),
}));
vi.mock('react', async () => (await import('./testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({ Platform: platform, Settings: { get: () => undefined } }));
vi.mock('./callNotifications', () => ({
  dismissIncomingCallNotification: async (id: string) => { alerts.dismissed(id); },
  presentIncomingCallNotification: async (n: { id: string }) => { alerts.shown(n.id); return 'notification'; },
  registerIncomingCallNotificationCategory: async () => {},
  subscribeToCallNotificationResponses: () => () => {},
}));
const voiceRef: { current: unknown } = { current: null };
vi.mock('./callVoice', () => ({ CALL_LANG: 'pl-PL', loadCallVoice: () => voiceRef.current }));

import { DeskRemoteError } from './irohTransport';
import { CALL_PROGRESS_POLL_MS, SPEAKER_REOPEN_DELAY_MS, useLiveCall } from './useLiveCall';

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
    view().open(true);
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
    options: null as unknown,
    listen: (h: any, o: unknown) => {
      v.options = o;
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

describe('live call: "Done for today"', () => {
  const said = (view: () => ReturnType<typeof useLiveCall>) => view().state.lines.map((l) => l.text);

  it('answers what is for Desk itself, and gives the agent everything else', async () => {
    const heard: string[] = [];
    const { view, opts, connect } = mount(client({ callSay: async (_: string, text: string) => { heard.push(text); return 'reply'; } }));
    opts.evening = (text: string) => (text === 'plain' ? null : Promise.resolve(text === 'Done for today' ? 'Silence until 7:00.' : null));
    await connect();
    for (const text of ['Done for today', 'plain', "I'm back"]) { view().submitText(text); await flush(); await flush(); view(); }
    expect(heard).toEqual(['plain', "I'm back"]);
    expect(said(view)).toEqual(['Done for today', 'Silence until 7:00.', 'plain', 'reply', "I'm back", 'reply']);
  });

  it('leaves every word to the session in a call that is about it', async () => {
    const { view, opts, connect } = mount(client({ callStart: async () => ({ callId: 'agent-call-1', greeting: null }) }));
    opts.evening = vi.fn();
    await connect();
    view().submitText('Done for today');
    await flush();
    expect(opts.evening).not.toHaveBeenCalled();
    expect(said(view)).toEqual(['Done for today', 'reply']);
  });

  it('shows no notification of a call during the silence', async () => {
    const ring = { id: 'r', title: 'Desk', reason: 'test', ts: 1, project: null, initialPrompt: null };
    for (const silent of [true, false]) {
      alerts.shown.mockClear();
      const { view, opts } = mount(client({ pendingCalls: async () => [ring] }));
      Object.assign(opts, { appActive: false, notificationsEnabled: true, quiet: async () => silent, texts: { ringTitle: () => 'Desk', ringBody: () => '' } });
      view();
      await vi.advanceTimersByTimeAsync(4000);
      await flush();
      expect(alerts.shown.mock.calls.length).toBe(silent ? 0 : 1);
      rt.unmount();
    }
  });
});

describe('live call: ownership of attempts, peers and turns', () => {
  it('M01 changing the paired desktop ends the old call on the old one and drops its speech', async () => {
    const received: unknown[] = [];
    const ended: string[] = [];
    const voice = fakeVoice();
    const { view, opts } = mount(client({ callEnd: async (id: string) => void ended.push(id) }), voice);
    view().open();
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
    view().open(true);
    view().end();
    view().open(true);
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
    view().open(true);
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
    view().open(true);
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
    view().open(true);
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
    const voice = Object.assign(fakeVoice(), { requestPermissions: vi.fn(async () => true), speak: vi.fn() });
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

describe('the call the user starts', () => {
  const connecting = async (view: () => ReturnType<typeof useLiveCall>) => { await flush(); view(); view(); await flush(); view(); };

  it('goes straight to connecting and listening, without a ring to answer', async () => {
    const voice = fakeVoice();
    const starts: unknown[] = [];
    const { view } = mount(client({ callStart: async (o: unknown) => (starts.push(o), { callId: 'own', greeting: null }) }), voice);
    view().open();
    expect(view().state.phase).toBe('connecting');
    await connecting(view);
    expect(view().state.phase).toBe('listening');
    expect(starts).toEqual([{ incomingId: null }]);
    expect(voice.handlers).toBeTruthy();
  });

  it('never answers a real ring by itself', async () => {
    const starts: unknown[] = [];
    const { view } = mount(client({
      pendingCalls: async () => [{ id: 'r', agent: 'codex', title: 'Deploy', reason: 'ready', ts: 1, project: null, initialPrompt: null }],
      callStart: async () => (starts.push('start'), { callId: 'A' }),
    }), fakeVoice());
    view(); await flush();
    view().open();
    await flush();
    expect(view().state.phase).toBe('ringing');
    expect(view().state.ring?.agent).toBe('codex');
    expect(starts).toEqual([]);
  });

  it('can be written instead of said: no permission, no listening, no reading aloud', async () => {
    const voice = Object.assign(fakeVoice(), { requestPermissions: vi.fn(async () => true), speak: vi.fn() });
    const { view } = mount(client({ callStart: async () => ({ callId: 'own', greeting: 'Hello' }) }), voice);
    view().open(true);
    await connecting(view);
    expect(view().state).toMatchObject({ phase: 'listening', typing: true });
    expect(voice.requestPermissions).not.toHaveBeenCalled();
    expect(voice.speak).not.toHaveBeenCalled();
    expect(voice.listens).toBe(0);
  });

  it('switches between speaking and writing at any time, also when muted', async () => {
    const voice = Object.assign(fakeVoice(), { requestPermissions: vi.fn(async () => true) });
    const sent: string[] = [];
    const { view } = mount(client({ callSay: async (_: string, text: string) => (sent.push(text), 'ok') }), voice);
    view().open();
    await connecting(view);
    view().toggleMute(); view();
    view().setTyping(true); await flush(); view(); view();
    expect(voice.handlers).toBeNull();
    view().submitText('napisane');
    await connecting(view);
    expect(sent).toEqual(['napisane']);
    view().toggleMute(); view();
    view().setTyping(false); await flush(); view(); view();
    expect(view().state.typing).toBe(false);
    expect(voice.requestPermissions).toHaveBeenCalledTimes(2);
    expect(voice.handlers).toBeTruthy();
  });

  it('stays in writing, and says why, when the microphone is not allowed after all', async () => {
    const voice = { ...fakeVoice(), requestPermissions: async () => false };
    const { view, opts } = mount(client(), voice);
    opts.texts = { noPermission: 'Brak zgody.' };
    view().open(true);
    await connecting(view);
    view().setTyping(false);
    await connecting(view);
    expect(view().state).toMatchObject({ typing: true, error: 'Brak zgody.', phase: 'listening' });
  });

  it('shows the words while they are said and passes on how loud the voice is', async () => {
    const voice = fakeVoice();
    const { view, opts } = mount(client(), voice);
    opts.lang = 'en-US';
    view().open();
    await connecting(view);
    const heard: number[] = [];
    const off = view().onLevel((v) => heard.push(v));
    voice.handlers.onInterim('check the');
    expect(view().state.heard).toBe('check the');
    voice.handlers.onLevel(0.5);
    off();
    voice.handlers.onLevel(0.9);
    expect(heard).toEqual([0.5]);
    expect(voice.options).toMatchObject({ lang: 'en-US' });
  });

  it('reads the reply in the language of the app', async () => {
    const voice = fakeVoice();
    const said: unknown[] = [];
    voice.speak = (chunks: string[], done: () => void, lang: string) => { said.push([chunks, lang]); done(); };
    const { view, opts } = mount(client({ callStart: async () => ({ callId: 'own', greeting: 'Hi.' }) }), voice);
    opts.lang = 'en-US';
    view().open();
    await connecting(view);
    expect(said).toEqual([[['Hi.'], 'en-US']]);
  });

  it('a turn that outlasts every wait can be collected later, without sending the words again', async () => {
    const sent: string[] = [];
    let ready = false;
    const { view } = mount(client({ callSay: async (_: string, text: string) => { sent.push(text); if (!ready) throw new DeskRemoteError('timeout', 'x'); return 'late answer'; } }));
    view().open(true);
    await connecting(view);
    view().submitText('long job');
    for (let i = 0; i < 5; i++) await flush();
    view();
    expect(view().state).toMatchObject({ phase: 'listening', again: 'collect' });
    ready = true;
    sent.length = 0;
    view().tryAgain();
    await connecting(view);
    expect(sent).toEqual(['']);
    expect(view().state.lines.map((l) => l.text)).toEqual(['long job', 'late answer']);
  });

  it('refused words can be sent again, once on the screen', async () => {
    const sent: string[] = [];
    let busy = true;
    const { view } = mount(client({ callSay: async (_: string, text: string) => { sent.push(text); if (busy) throw new DeskRemoteError('busy', 'x'); return 'ok'; } }));
    view().open(true);
    await connecting(view);
    view().submitText('again');
    await connecting(view);
    expect(view().state.again).toBe('send');
    busy = false;
    view().tryAgain();
    await connecting(view);
    expect(sent).toEqual(['again', 'again']);
    expect(view().state.lines.map((l) => l.text)).toEqual(['again', 'ok']);
  });

  it('a computer that cannot be reached and a refused microphone leave a way out', async () => {
    const { view } = mount(client({ callStart: async () => { throw new DeskRemoteError('unreachable', 'x'); } }));
    view().open(true);
    await connecting(view);
    expect(view().state).toMatchObject({ phase: 'ended', failure: 'offline' });

    const starts: unknown[] = [];
    const second = mount(client({ callStart: async () => (starts.push('s'), { callId: 'A' }) }), { ...fakeVoice(), requestPermissions: async () => false });
    second.view().open();
    await connecting(second.view);
    expect(second.view().state).toMatchObject({ phase: 'ended', failure: 'mic' });
    expect(starts).toEqual([]);
  });

  it('keeps an ended call on the screen until it is closed, and still hears a new ring', async () => {
    let rings: any[] = [];
    const { view } = mount(client({ pendingCalls: async () => rings, callStart: async () => ({ callId: 'own', greeting: 'Hello' }) }));
    view().open(true);
    await connecting(view);
    view().end(); view();
    await vi.advanceTimersByTimeAsync(10_000);
    view();
    expect(view().state.phase).toBe('ended');
    expect(view().state.lines).toHaveLength(1);
    rings = [{ id: 'r', agent: 'claude', title: 'Deploy', reason: 'ready', ts: 2, project: null, initialPrompt: null }];
    await vi.advanceTimersByTimeAsync(10_000);
    view();
    expect(view().state).toMatchObject({ phase: 'ringing', lines: [] });
    view().decline(); view();
    view().close();
    expect(view().state.phase).toBe('idle');
  });

  it('Etap 2: speaks and shows live activity, then starts reading on the first sentence without repeating', async () => {
    const turn = deferred<string>();
    const spoken: string[] = [];
    const doneQueue: (() => void)[] = [];
    let stopped = 0;
    const voice = {
      ...fakeVoice(),
      speak(chunks: string[], onDone: () => void) {
        spoken.push(...chunks);
        doneQueue.push(onDone);
      },
      stopSpeaking() {
        stopped += 1;
      },
    };
    const steps = [
      { activity: 'Czytam cart.ts', text: null },
      { activity: null, text: 'Przechodzi 41 z 44. Nie przechodzą' },
      { activity: null, text: 'Przechodzi 41 z 44. Nie przechodzą dwa rabaty. Mam' },
    ];
    let pollIdx = 0;
    const { view } = mount(
      client({
        callStart: async () => ({ callId: 'c-prog', project: null, greeting: null, can: ['progress'] }),
        callSay: () => turn.promise,
        callProgress: async () => steps[Math.min(pollIdx++, steps.length - 1)],
      }),
      voice
    );
    view().open();
    await connecting(view);
    expect(view().state.can).toEqual(['progress']);
    view().submitText('Sprawdź testy');
    view();

    // First poll: shows and speaks what the computer is doing.
    await vi.advanceTimersByTimeAsync(CALL_PROGRESS_POLL_MS);
    view();
    expect(view().state.phase).toBe('thinking');
    expect(view().state.activity).toBe('Czytam cart.ts');
    expect(spoken).toEqual(['Czytam cart.ts']);

    // Second poll: first complete sentence arrives while callSay is STILL pending!
    await vi.advanceTimersByTimeAsync(CALL_PROGRESS_POLL_MS);
    view();
    expect(view().state.phase).toBe('speaking');
    expect(stopped).toBeGreaterThanOrEqual(1); // activity speech stopped immediately
    expect(spoken).toEqual(['Czytam cart.ts', 'Przechodzi 41 z 44.']);
    expect(view().state.lines.at(-1)?.text).toBe('Przechodzi 41 z 44. Nie przechodzą');

    // Finish speaking first sentence, third poll brings second sentence.
    doneQueue.pop()!();
    await vi.advanceTimersByTimeAsync(CALL_PROGRESS_POLL_MS);
    view();
    expect(spoken).toEqual(['Czytam cart.ts', 'Przechodzi 41 z 44.', 'Nie przechodzą dwa rabaty.']);

    // Final callSay resolves with the third sentence: speaks ONLY the remaining tail!
    turn.resolve('Przechodzi 41 z 44. Nie przechodzą dwa rabaty. Mam je poprawić?');
    await flush();
    view();
    doneQueue.pop()!();
    await flush();
    view();
    expect(spoken).toEqual(['Czytam cart.ts', 'Przechodzi 41 z 44.', 'Nie przechodzą dwa rabaty.', 'Mam je poprawić?']);
    doneQueue.pop()!();
    view();
    expect(view().state.phase).toBe('listening');
    expect(view().state.lines.at(-1)?.text).toBe('Przechodzi 41 z 44. Nie przechodzą dwa rabaty. Mam je poprawić?');
  });

  it('Etap 2 compat: new app against an older Desk (no `can`) never polls callProgress and reads the full reply', async () => {
    const turn = deferred<string>();
    const progressCalls = vi.fn(async () => ({ activity: 'x', text: null }));
    const spoken: string[] = [];
    const voice = {
      ...fakeVoice(),
      speak(chunks: string[], onDone: () => void) {
        spoken.push(...chunks);
        onDone();
      },
    };
    const { view } = mount(
      client({
        callStart: async () => ({ callId: 'c-old', project: null, greeting: null }),
        callSay: () => turn.promise,
        callProgress: progressCalls,
      }),
      voice
    );
    view().open();
    await connecting(view);
    view().submitText('Hej');
    await vi.advanceTimersByTimeAsync(2000);
    view();
    expect(progressCalls).not.toHaveBeenCalled();
    expect(view().state.activity).toBeNull();
    turn.resolve('Gotowe. Wszystko działa.');
    await flush();
    view();
    expect(spoken).toEqual(['Gotowe.', 'Wszystko działa.']);
    expect(view().state.phase).toBe('listening');
  });

  it('Etap 2: barge-in during streaming stops speech and keeps the full final answer without restarting TTS', async () => {
    const turn = deferred<string>();
    const spoken: string[] = [];
    const voice = {
      ...fakeVoice(),
      speak(chunks: string[]) {
        spoken.push(...chunks);
      },
    };
    const { view } = mount(
      client({
        callStart: async () => ({ callId: 'c-cut', project: null, greeting: null, can: ['progress'] }),
        callSay: () => turn.promise,
        callProgress: async () => ({ activity: null, text: 'Pierwsze zdanie. Drugie zdanie' }),
      }),
      voice
    );
    view().open();
    await connecting(view);
    view().submitText('Opowiedz');
    await vi.advanceTimersByTimeAsync(600);
    view();
    expect(view().state.phase).toBe('speaking');
    expect(spoken).toEqual(['Pierwsze zdanie.']);
    view().bargeIn();
    view();
    expect(view().state).toMatchObject({ phase: 'listening', cut: true });
    turn.resolve('Pierwsze zdanie. Drugie zdanie. Trzecie zdanie.');
    await flush();
    view();
    expect(spoken).toEqual(['Pierwsze zdanie.']); // never restarted TTS
    expect(view().state.phase).toBe('listening');
    expect(view().state.lines.at(-1)?.text).toBe('Pierwsze zdanie. Drugie zdanie. Trzecie zdanie.');
  });

  it('words said over a reply that still comes wait for its end, and the older answer stays whole', async () => {
    const first = deferred<string>();
    const sent: string[] = [];
    let running = false;
    const { view } = mount(
      client({
        callStart: async () => ({ callId: 'c-over', project: null, greeting: null, can: ['progress'] }),
        // As the desktop: one turn at a time.
        callSay: async (_: string, text: string) => {
          if (running) throw new DeskRemoteError('busy', 'previous turn');
          sent.push(text);
          running = true;
          try { return sent.length === 1 ? await first.promise : 'Second answer.'; } finally { running = false; }
        },
        callProgress: async () => ({ activity: null, text: 'First sentence. Second' }),
      }),
      fakeVoice()
    );
    view().open();
    await connecting(view);
    view().submitText('Tell me');
    await vi.advanceTimersByTimeAsync(600);
    view();
    expect(view().state.phase).toBe('speaking');
    view().submitText('Something else');
    await connecting(view);
    expect(view().state).toMatchObject({ phase: 'thinking', error: null });
    expect(sent).toEqual(['Tell me']);
    first.resolve('First sentence. Second sentence.');
    for (let i = 0; i < 3; i++) await connecting(view);
    expect(sent).toEqual(['Tell me', 'Something else']);
    expect(view().state.error).toBeNull();
    expect(view().state.lines.map((l) => l.text)).toEqual(['Tell me', 'First sentence. Second sentence.', 'Something else', 'Second answer.']);
  });

  it('tells Desk when the settings of the phone silence the ring, in front and in the background', async () => {
    const ring = { id: 'quiet-ring', title: 'Desk', reason: 'test', ts: 40, project: null, initialPrompt: null };
    alerts.silenced.mockResolvedValue(true);
    try {
      for (const appActive of [true, false]) {
        const told: unknown[] = [];
        const { view, opts } = mount(client({ pendingCalls: async () => [ring], callRinging: async (id: string, blocked: boolean) => void told.push([id, blocked]) }));
        Object.assign(opts, { appActive, notificationsEnabled: true, texts: { ringTitle: () => 'Desk', ringChannel: 'Calls' } });
        view();
        await vi.advanceTimersByTimeAsync(4000);
        await connecting(view);
        expect(told).toEqual([['quiet-ring', true]]);
        expect(alerts.silenced).toHaveBeenLastCalledWith('Calls', appActive);
        rt.unmount();
      }
    } finally {
      alerts.silenced.mockResolvedValue(false);
    }
  });

  it('confirms ringing to Desk when a foreground ring starts and ignores older Desk refusal', async () => {
    const confirmed: string[] = [];
    const { view } = mount(
      client({
        pendingCalls: async () => [{ id: 'ring-confirm-1', title: 'Desk', reason: 'test', ts: 30, project: null, initialPrompt: null }],
        callRinging: async (id: string) => {
          confirmed.push(id);
          throw new DeskRemoteError('bad_request', 'older desk');
        },
      })
    );
    view();
    await flush();
    view();
    await flush();
    expect(view().state.phase).toBe('ringing');
    expect(confirmed).toEqual(['ring-confirm-1']);
  });

  it('ignores acoustic self-echo while speaking and right after, while real speech barges in', async () => {
    const sent: string[] = [];
    let finishSpeech = () => {};
    let stopped = 0;
    const voice = Object.assign(fakeVoice(), {
      speak: (_chunks: string[], onDone: () => void) => { finishSpeech = onDone; },
      stopSpeaking: () => { stopped += 1; },
    });
    const { view } = mount(client({
      callStart: async () => ({ callId: 'c-echo', greeting: 'Wszystkie testy przeszły pomyślnie.' }),
      callSay: async (_: string, text: string) => (sent.push(text), 'Jasne, sprawdzam.'),
    }), voice);
    view().open();
    await connecting(view);
    expect(view().state.phase).toBe('speaking');
    // Echo picked up by phone mic while Desk speaks must NOT cut off speech or send a turn.
    voice.handlers.onInterim('Wszystkie testy przeszły');
    voice.handlers.onFinal('Wszystkie testy przeszły pomyślnie');
    await flush();
    view();
    expect(view().state.phase).toBe('speaking');
    expect(stopped).toBe(0);
    expect(sent).toEqual([]);
    // Real different speech interrupts Desk and sends the turn.
    voice.handlers.onInterim('Czekaj, otwórz serwer');
    view();
    expect(view().state.phase).toBe('listening');
    expect(stopped).toBeGreaterThanOrEqual(1);
    voice.handlers.onFinal('Czekaj, otwórz serwer');
    await flush();
    view();
    expect(sent).toEqual(['Czekaj, otwórz serwer']);
    // Late echo arriving right after TTS finishes is ignored when it matches the tail (>= 3 words),
    // while a short answer ("tak") or mixed tail+answer passes right through.
    finishSpeech();
    await flush();
    view();
    expect(view().state.phase).toBe('listening');
    voice.handlers.onFinal('Jasne, sprawdzam');
    await flush();
    // 2 words after speech without starting while speaking is NOT dropped, whereas 3+ tail words would be.
    expect(sent).toEqual(['Czekaj, otwórz serwer', 'Jasne, sprawdzam']);
  });

  it('passes short user answers ("tak"/"nie") right after Desk finishes a question and strips leading echo tail from mixed speech', async () => {
    const sent: string[] = [];
    let finishSpeech = () => {};
    const voice = Object.assign(fakeVoice(), {
      speak: (_chunks: string[], onDone: () => void) => { finishSpeech = onDone; },
    });
    const { view } = mount(client({
      callStart: async () => ({ callId: 'c-yesno', greeting: 'Mam to zapisać, tak czy nie?' }),
      callSay: async (_: string, text: string) => (sent.push(text), 'Dobrze, zapisałem plik konfiguracyjny.'),
    }), voice);
    view().open();
    await connecting(view);
    expect(view().state.phase).toBe('speaking');

    // Desk finishes asking; user immediately says "tak" within POST_SPEECH_ECHO_MS.
    finishSpeech();
    await flush();
    view();
    expect(view().state.phase).toBe('listening');
    voice.handlers.onFinal('tak');
    await flush();
    view();
    expect(sent).toEqual(['tak']);

    // Desk finishes second reply; recognizer emits mixed tail echo + new user words.
    finishSpeech();
    await flush();
    view();
    voice.handlers.onFinal('Dobrze zapisałem plik konfiguracyjny teraz uruchom testy');
    await flush();
    view();
    expect(sent).toEqual(['tak', 'teraz uruchom testy']);
  });

  it('on loudspeaker never answers garbled/clipped/merged/delayed self-echo across multiple PL and EN turns, while short answers and tap barge-in still work', async () => {
    const sent: string[] = [];
    const replies = [
      'Sprawdziłem wszystkie testy w projekcie. Mam to zapisać, tak czy nie?',
      'Zapisałem konfigurację serwera. Wybierz kolor czerwony albo niebieski.',
      'I finished running the tests and updated the build config. Should I deploy now, yes or no?',
      'Okay, skipping deployment and keeping the local build ready.',
    ];
    let replyIdx = 0;
    let finishSpeech = () => {};
    let speakStops = 0;
    let micOpen = false;
    let staleHandlers: any = null;
    const voice = Object.assign(fakeVoice(), {
      listen: (h: any, o: unknown) => {
        voice.options = o;
        voice.handlers = h;
        staleHandlers = h;
        voice.listens++;
        micOpen = true;
      },
      stopListening: () => {
        micOpen = false;
        voice.handlers = null;
      },
      speak: (_chunks: string[], onDone: () => void) => {
        finishSpeech = onDone;
      },
      stopSpeaking: () => {
        speakStops += 1;
      },
    });
    const { view, opts } = mount(
      client({
        callStart: async () => ({ callId: 'c-spk-echo', greeting: null }),
        callSay: async (_: string, text: string) => {
          sent.push(text);
          return replies[replyIdx++] ?? 'Gotowe.';
        },
      }),
      voice,
    );
    opts.speaker = true;
    view().open();
    await connecting(view);
    expect(micOpen).toBe(true);

    // Turn 1 (PL): user speaks -> Desk thinks & speaks -> mic MUST stay closed; garbled/clipped/delayed echo does nothing.
    const prevHandlers1 = staleHandlers;
    voice.handlers.onFinal('Sprawdź testy');
    await flush();
    view();
    expect(view().state.phase).toBe('speaking');
    expect(micOpen).toBe(false);
    // Simulate OS recognizer leaking garbled Polish echo during TTS & right after TTS ends (before cooldown elapses).
    prevHandlers1.onInterim('Sprawdzilam wszystki test w projekt');
    prevHandlers1.onFinal('Sprawdzilam wszystki test w projekt mam zapis');
    expect(view().state.phase).toBe('speaking');
    expect(speakStops).toBe(0);
    finishSpeech();
    await flush();
    view();
    expect(view().state.cut).toBe(false);
    expect(micOpen).toBe(false); // still inside SPEAKER_REOPEN_DELAY_MS acoustic decay window
    prevHandlers1.onFinal('mam to zapisac tak czy');
    await vi.advanceTimersByTimeAsync(SPEAKER_REOPEN_DELAY_MS - 50);
    view();
    expect(micOpen).toBe(false);
    expect(sent).toEqual(['Sprawdź testy']);

    // Cooldown ends -> mic reopens -> short Polish answer "tak" right after the question passes!
    await vi.advanceTimersByTimeAsync(100);
    view();
    expect(micOpen).toBe(true);
    const prevHandlers2 = staleHandlers;
    voice.handlers.onFinal('tak');
    await flush();
    view();
    expect(sent).toEqual(['Sprawdź testy', 'tak']);
    expect(view().state.phase).toBe('speaking');
    expect(micOpen).toBe(false);

    // Turn 2 (PL): merged two sentences + dropped endings echo ignored; short option answer "czerwony" passes!
    prevHandlers2.onFinal('zapisalem konfiguracje serwer wybierz kolor czerwon niebiesk');
    finishSpeech();
    await flush();
    view();
    await vi.advanceTimersByTimeAsync(SPEAKER_REOPEN_DELAY_MS + 20);
    view();
    expect(micOpen).toBe(true);
    const prevHandlers3 = staleHandlers;
    voice.handlers.onFinal('czerwony');
    await flush();
    view();
    expect(sent).toEqual(['Sprawdź testy', 'tak', 'czerwony']);
    expect(view().state.phase).toBe('speaking');
    expect(micOpen).toBe(false);

    // Turn 3 (EN): garbled/clipped/merged English echo ignored; short English answer "no" passes!
    prevHandlers3.onInterim('finish run test update build conf');
    prevHandlers3.onFinal('update build conf should deploy yes no');
    finishSpeech();
    await flush();
    view();
    await vi.advanceTimersByTimeAsync(SPEAKER_REOPEN_DELAY_MS + 20);
    view();
    expect(micOpen).toBe(true);
    expect(sent).toEqual(['Sprawdź testy', 'tak', 'czerwony']);
    voice.handlers.onFinal('no');
    await flush();
    view();
    expect(sent).toEqual(['Sprawdź testy', 'tak', 'czerwony', 'no']);
    expect(view().state.phase).toBe('speaking');
    expect(micOpen).toBe(false);

    // Turn 4: tap-to-interrupt button (`bargeIn`) stops speech immediately and reopens mic cleanly after short cooldown.
    view().bargeIn();
    view();
    expect(view().state.phase).toBe('listening');
    expect(speakStops).toBeGreaterThanOrEqual(1);
    expect(micOpen).toBe(false);
    await vi.advanceTimersByTimeAsync(300);
    view();
    expect(micOpen).toBe(true);
  });

  it('on earpiece rejects garbled/clipped/merged PL and EN echoes across turns without interrupting TTS, while short answers pass', async () => {
    const sent: string[] = [];
    const replies = [
      'Sprawdziłem wszystkie testy w projekcie. Mam to zapisać, tak czy nie?',
      'I updated the configuration file and saved changes. Deploy now, yes or no?',
    ];
    let idx = 0;
    let finishSpeech = () => {};
    let speakStops = 0;
    const voice = Object.assign(fakeVoice(), {
      speak: (_chunks: string[], onDone: () => void) => { finishSpeech = onDone; },
      stopSpeaking: () => { speakStops += 1; },
    });
    const { view, opts } = mount(
      client({
        callStart: async () => ({ callId: 'c-ear-echo', greeting: null }),
        callSay: async (_: string, text: string) => (sent.push(text), replies[idx++] ?? 'Done.'),
      }),
      voice,
    );
    opts.speaker = false;
    view().open();
    await connecting(view);

    voice.handlers.onFinal('Sprawdź testy');
    await flush();
    view();
    expect(view().state.phase).toBe('speaking');
    voice.handlers.onInterim('Sprawdzilam wszystki test w projekt');
    voice.handlers.onFinal('sprawdzilem test mam to zapisac');
    await flush();
    view();
    expect(view().state.phase).toBe('speaking');
    expect(speakStops).toBe(0);
    expect(sent).toEqual(['Sprawdź testy']);

    finishSpeech();
    await flush();
    view();
    // Delayed garbled echo right after TTS ends is rejected, then short "nie" passes.
    voice.handlers.onFinal('wszystkie test w projekt mam zapisac');
    await flush();
    expect(sent).toEqual(['Sprawdź testy']);
    voice.handlers.onFinal('nie');
    await flush();
    view();
    expect(sent).toEqual(['Sprawdź testy', 'nie']);

    // Second turn (EN): garbled English echo ignored, short "yes" passes.
    const stopsBeforeEn = speakStops;
    voice.handlers.onFinal('update the configur file save chang');
    await flush();
    view();
    expect(view().state.phase).toBe('speaking');
    expect(speakStops).toBe(stopsBeforeEn);
    finishSpeech();
    await flush();
    view();
    expect(view().state.cut).toBe(false);
    voice.handlers.onFinal('yes');
    await flush();
    expect(sent).toEqual(['Sprawdź testy', 'nie', 'yes']);
  });

  it('finalizes speech after a short pause without waiting for the OS 3-second silence timeout', async () => {
    const finishListening = vi.fn();
    const voice = Object.assign(fakeVoice(), { finishListening });
    const { view } = mount(client(), voice);
    view().open();
    await connecting(view);
    voice.handlers.onInterim('Sprawdź status');
    await vi.advanceTimersByTimeAsync(1100);
    expect(finishListening).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(150);
    expect(finishListening).toHaveBeenCalledOnce();
  });

  it('surfaces speech recognition failures and missing voice engine instead of staying silent', async () => {
    // 1) Missing native speech engine switches to typing and explains why.
    const noEngine = mount(client(), null);
    noEngine.opts.texts = { noVoice: 'Brak rozpoznawania mowy w tej wersji.' };
    noEngine.view().open();
    await connecting(noEngine.view);
    expect(noEngine.view().state).toMatchObject({ phase: 'listening', typing: true, error: 'Brak rozpoznawania mowy w tej wersji.' });
    rt.unmount();

    // 2) audio-capture error surfaces micBusy immediately.
    const voice = fakeVoice();
    const { view, opts } = mount(client(), voice);
    opts.texts = {
      noPermission: 'Brak zgody.',
      micBusy: 'Mikrofon jest zajęty.',
      voiceUnsupported: 'Język nieobsługiwany.',
      voiceNetwork: 'Brak sieci dla mowy.',
      voiceError: 'Błąd mowy.',
    };
    view().open();
    await connecting(view);
    voice.handlers.onError('audio-capture', 'Audio recording error.');
    view();
    expect(view().state.error).toBe('Mikrofon jest zajęty.');
    view().dismissProblem();
    voice.handlers.onInterim('ok'); // resets consecutive error count
    view();

    // 3) Repeated network errors surface voiceNetwork.
    voice.handlers.onError('network', 'net');
    view();
    expect(view().state.error).toBeNull();
    voice.handlers.onError('network', 'net');
    view();
    expect(view().state.error).toBe('Brak sieci dla mowy.');

    // 4) language-not-supported switches to typing and stops retrying.
    voice.handlers.onError('language-not-supported', 'unsupported');
    view();
    expect(view().state).toMatchObject({ typing: true, error: 'Język nieobsługiwany.' });
  });

  it('translates desktop lock, account-limit and missing-agent errors into plain words without misclassifying unrelated limits', async () => {
    const cases: [DeskRemoteError, string][] = [
      [new DeskRemoteError('locked', 'desk is locked'), 'Desk zablokowany.'],
      [new DeskRemoteError('call', "You've hit your usage limit"), 'Limit wyczerpany.'],
      [new DeskRemoteError('call', 'Skończył się limit konta Claude na komputerze.'), 'Limit wyczerpany.'],
      [new DeskRemoteError('call', 'HTTP 429 rate limit exceeded'), 'Limit wyczerpany.'],
      [new DeskRemoteError('call', 'time limit exceeded'), 'time limit exceeded'],
      [new DeskRemoteError('call', 'Odpowiedź przekracza limit rozmowy.'), 'Odpowiedź przekracza limit rozmowy.'],
      [new DeskRemoteError('call', 'claude not found'), 'Brak Claude.'],
      [new DeskRemoteError('forbidden', 'terminal access is disabled'), 'Brak dostępu.'],
    ];
    for (const [err, expected] of cases) {
      const { view, opts } = mount(client({ callStart: async () => { throw err; } }));
      opts.texts = {
        locked: 'Desk zablokowany.',
        limit: 'Limit wyczerpany.',
        noEngine: 'Brak Claude.',
        noAccess: 'Brak dostępu.',
      };
      view().open(true);
      await connecting(view);
      expect(view().state).toMatchObject({ phase: 'ended', error: expected });
      rt.unmount();
    }
  });

  it('submits captured interim speech when the recognizer ends without onFinal instead of leaving words stuck on screen', async () => {
    const sent: string[] = [];
    const voice = fakeVoice();
    const { view } = mount(client({ callSay: async (_: string, text: string) => (sent.push(text), 'Gotowe.') }), voice);
    view().open();
    await connecting(view);
    expect(view().state.phase).toBe('listening');

    // Recognizer emits interim words, then terminates with no-speech + onEnd (no onFinal).
    voice.handlers.onInterim('Sprawdź status projektu');
    view();
    expect(view().state.heard).toBe('Sprawdź status projektu');
    voice.handlers.onError('no-speech', 'No speech was detected.');
    voice.handlers.onEnd();
    await flush();
    view();

    expect(sent).toEqual(['Sprawdź status projektu']);
    expect(view().state.lines).toEqual([
      { id: 'cl-1', who: 'u', text: 'Sprawdź status projektu' },
      { id: 'cl-2', who: 'a', text: 'Gotowe.' },
    ]);
    expect(view().state.heard).toBe('');
  });

  it('surfaces plain-language notes on empty desktop reply, TTS playback failure, and missing Polish voice', async () => {
    let speakOpts: { speaker?: boolean; onError?: (reason: 'failed' | 'no-voice' | 'timeout') => void } | undefined;
    const order: string[] = [];
    let pendingReply: ((text: string) => void) | null = null;
    const base = fakeVoice();
    const origListen = base.listen;
    const voice = Object.assign(base, {
      listen: (h: Parameters<typeof base.listen>[0], o: Parameters<typeof base.listen>[1]) => {
        order.push('listen');
        origListen(h, o);
      },
      speak: (
        _chunks: string[],
        onDone: () => void,
        _lang: string,
        opts?: { speaker?: boolean; onError?: (reason: 'failed' | 'no-voice' | 'timeout') => void },
      ) => {
        order.push('speak');
        speakOpts = opts;
        onDone();
      },
    });
    const { view, opts } = mount(
      client({ callSay: () => new Promise<string>((resolve) => { pendingReply = resolve; }) }),
      voice,
    );
    opts.speaker = true;
    opts.texts = {
      emptyReply: 'Komputer nie przysłał odpowiedzi.',
      ttsFailed: 'Telefon nie odtworzył głosu.',
      ttsNoVoice: 'Brak polskiego głosu.',
    };
    view().open();
    await connecting(view);

    // 1) Empty reply from desktop surfaces emptyReply instead of silently going back to listening.
    voice.handlers.onFinal('Halo?');
    view();
    expect(view().state.phase).toBe('thinking');
    pendingReply!('');
    await flush();
    view();
    expect(view().state).toMatchObject({ phase: 'listening', error: 'Komputer nie przysłał odpowiedzi.' });

    // 2) Normal reply keeps one continuous listen session open across thinking -> speaking (no mic restart/beep) and forwards speaker flag.
    const listensBefore = base.listens;
    voice.handlers.onFinal('Jak tam?');
    view();
    expect(view().state.phase).toBe('thinking');
    order.length = 0;
    pendingReply!('Wszystko działa.');
    await flush();
    view();
    expect(base.listens).toBe(listensBefore);
    expect(order).toEqual(['speak']);
    expect(speakOpts?.speaker).toBe(true);

    // 3) TTS missing language voice warns once per call; TTS failure always surfaces ttsFailed.
    speakOpts?.onError?.('no-voice');
    view();
    expect(view().state.error).toBe('Brak polskiego głosu.');
    view().dismissProblem();
    speakOpts?.onError?.('no-voice');
    view();
    expect(view().state.error).toBeNull();
    speakOpts?.onError?.('failed');
    view();
    expect(view().state.error).toBe('Telefon nie odtworzył głosu.');
    view().end();
    view();
  });

  it('uses continuous encrypted audio stream (Reverb-TTS) when Desk advertises audio, forwards mute/speaker/barge-in, and falls back with a short notice on weak link or missing Reverb', async () => {
    let onEvent: ((ev: any) => void) | null = null;
    const handle = {
      setSpeaker: vi.fn(),
      setMuted: vi.fn(),
      bargeIn: vi.fn(),
      stop: vi.fn(async () => {}),
    };
    const openCallAudio = vi.fn(async (_id: string, opts: { speaker: boolean; onEvent: (ev: any) => void }) => {
      onEvent = opts.onEvent;
      return handle;
    });
    const voice = fakeVoice();
    const { view, opts } = mount(
      client({
        callStart: async () => ({ callId: 'c-reverb', greeting: 'Siema, tu bot.', can: ['progress', 'audio', 'reverb'] }),
        openCallAudio,
      }),
      voice,
    );
    opts.speaker = false;
    opts.texts = {
      fallbackNoReverb: 'Komputer nie ma głosu Reverb — używam głosu z telefonu.',
      fallbackWeakLink: 'Słabe połączenie — przełączono na głos z telefonu.',
    };
    view().open();
    await connecting(view);
    expect(openCallAudio).toHaveBeenCalledWith('c-reverb', expect.objectContaining({ speaker: false }));
    // Neither OS STT nor OS TTS runs while the Reverb audio stream is active.
    expect(voice.listens).toBe(0);

    // Mute and speaker changes propagate to the native audio engine.
    view().toggleMute();
    view();
    expect(handle.setMuted).toHaveBeenCalledWith(true);
    opts.speaker = true;
    view();
    expect(handle.setSpeaker).toHaveBeenCalledWith(true);
    view().toggleMute();
    view();
    expect(handle.setMuted).toHaveBeenLastCalledWith(false);

    // Incoming events drive transcript and barge-in cleanly.
    onEvent!({ kind: 'listening' });
    view();
    expect(view().state.phase).toBe('listening');
    // What a newer Desk says to the recognition of the phone is nothing to an app that does not know it.
    const before = view().state;
    for (const kind of ['ears_offer', 'ears_open', 'ears_close']) onEvent!({ kind, id: 1 });
    expect(view().state).toEqual(before);
    onEvent!({ kind: 'final', text: 'Sprawdź logi' });
    view();
    expect(view().state.phase).toBe('thinking');
    onEvent!({ kind: 'reply', text: 'Wszystko czysto.', final: true });
    view();
    expect(view().state.phase).toBe('speaking');
    view().bargeIn();
    expect(handle.bargeIn).toHaveBeenCalledOnce();

    // Weak link triggers fallback to phone voice with a short notice.
    onEvent!({ kind: 'fallback', reason: 'weak_link' });
    view();
    expect(handle.stop).toHaveBeenCalledOnce();
    expect(view().state.error).toBe('Słabe połączenie — przełączono na głos z telefonu.');
    expect(voice.listens).toBeGreaterThanOrEqual(1);
    rt.unmount();

    // When a modern Desk reports missing Reverb (`reverb_missing`), phone uses its own voice and shows the short Reverb notice.
    const noReverbVoice = fakeVoice();
    const noReverb = mount(
      client({ callStart: async () => ({ callId: 'c-noreverb', greeting: null, can: ['progress', 'reverb_missing'] }) }),
      noReverbVoice,
    );
    noReverb.opts.texts = { fallbackNoReverb: 'Komputer nie ma głosu Reverb — używam głosu z telefonu.' };
    noReverb.view().open();
    await connecting(noReverb.view);
    expect(noReverb.view().state.error).toBe('Komputer nie ma głosu Reverb — używam głosu z telefonu.');
    expect(noReverb.view().state.voiceNotice).toBeNull();
    expect(noReverbVoice.listens).toBe(1);
    rt.unmount();

    // When the computer's Desk is too old for live audio (released 2.0.14 `['progress']` or 2.0.12 `[]`),
    // the call shows the quiet `old_desk` hint instead of an error card.
    for (const oldCan of [['progress'], []]) {
      const oldVoice = fakeVoice();
      const oldDesk = mount(
        client({ callStart: async () => ({ callId: 'c-old', greeting: null, can: oldCan }) }),
        oldVoice,
      );
      oldDesk.opts.texts = { fallbackNoReverb: 'Komputer nie ma głosu Reverb — używam głosu z telefonu.' };
      oldDesk.view().open();
      await connecting(oldDesk.view);
      expect(oldDesk.view().state.error).toBeNull();
      expect(oldDesk.view().state.voiceNotice).toBe('old_desk');
      rt.unmount();
    }
  });

  describe('with the recognition of the phone switched off', () => {
    const off = 'Speech recognition on the phone is off.';
    const streams = () => {
      const opened: { id: string; opts: any; stop: ReturnType<typeof vi.fn> }[] = [];
      const openCallAudio = vi.fn(async (id: string, opts: any) => {
        const stop = vi.fn(async () => {});
        opened.push({ id, opts, stop });
        return { setSpeaker: noop, setMuted: noop, bargeIn: noop, stop };
      });
      return { opened, openCallAudio };
    };
    const call = (cfg: Record<string, unknown>, may = async () => false) => {
      const voice = Object.assign(fakeVoice(), { requestPermissions: vi.fn(async () => true) });
      const mounted = mount(client(cfg), voice);
      mounted.opts.phoneEars = may;
      mounted.opts.texts = { phoneEarsOff: off, fallbackNoReverb: 'phone voice', fallbackWeakLink: 'phone voice' };
      return { ...mounted, voice };
    };
    const audio = async () => ({ callId: 'c', greeting: null, can: ['progress', 'audio', 'reverb'] });

    it('only the computer listens, also again after writing', async () => {
      const { opened, openCallAudio } = streams();
      const { view, voice } = call({ callStart: audio, openCallAudio });
      view().open();
      await connecting(view);
      expect(opened.map((s) => s.opts.phoneEars)).toEqual([false]);
      expect(voice.requestPermissions).toHaveBeenLastCalledWith(false);
      view().setTyping(true);
      view();
      expect(opened[0].stop).toHaveBeenCalledOnce();
      view().setTyping(false);
      await connecting(view);
      expect(opened.map((s) => [s.id, s.opts.phoneEars])).toEqual([['c', false], ['c', false]]);
      expect(view().state).toMatchObject({ typing: false, error: null, phase: 'listening' });
      // The first stream is over: what it still says is nothing to the call.
      opened[0].opts.onEvent({ kind: 'final', text: 'old words' });
      expect(view().state.phase).toBe('listening');
      opened[1].opts.onEvent({ kind: 'final', text: 'new words' });
      expect(view().state.lines.map((l) => l.text)).toEqual(['new words']);
      expect(voice.listens).toBe(0);
    });

    it('after a written question the computer listens again only when the answer has come', async () => {
      const { opened, openCallAudio } = streams();
      const answer = deferred<string>();
      const { view, voice } = call({ callStart: audio, openCallAudio, callSay: () => answer.promise });
      voice.speak = (_: string[], done: () => void) => done();
      view().open(true);
      await connecting(view);
      view().submitText('question');
      view().setTyping(false);
      await connecting(view);
      expect(view().state.phase).toBe('thinking');
      expect(opened).toHaveLength(0);
      answer.resolve('answer');
      await connecting(view);
      await connecting(view);
      expect(view().state.phase).toBe('listening');
      expect(opened).toHaveLength(1);
      expect(voice.listens).toBe(0);
    });

    it.each([
      ['an old Desk', ['progress']], ['a computer without Reverb', ['progress', 'reverb_missing']],
    ])('%s cannot listen, so the call goes on in writing', async (_, can) => {
      const { view, voice } = call({ callStart: async () => ({ callId: 'c', greeting: null, can }) });
      view().open();
      await connecting(view);
      expect(view().state).toMatchObject({ typing: true, error: off, phase: 'listening' });
      view().dismissProblem();
      view().setTyping(false);
      await connecting(view);
      expect(view().state).toMatchObject({ typing: true, error: off });
      expect(voice.listens).toBe(0);
    });

    it('a weak link and a stream that does not open lead to writing too', async () => {
      const { opened, openCallAudio } = streams();
      const { view, voice } = call({ callStart: audio, openCallAudio });
      view().open();
      await connecting(view);
      opened[0].opts.onEvent({ kind: 'fallback', reason: 'weak_link' });
      await connecting(view);
      expect(view().state).toMatchObject({ typing: true, error: off });
      expect(opened[0].stop).toHaveBeenCalledOnce();
      openCallAudio.mockRejectedValue(new Error('busy'));
      view().dismissProblem();
      view().setTyping(false);
      await connecting(view);
      expect(view().state).toMatchObject({ typing: true, error: off });
      expect(openCallAudio).toHaveBeenCalledTimes(2);
      expect(voice.listens).toBe(0);
    });

    it('a change waits for the next call', async () => {
      const { opened, openCallAudio } = streams();
      let may = true;
      const { view, voice } = call({ callStart: audio, openCallAudio }, async () => may);
      view().open();
      await connecting(view);
      may = false;
      opened[0].opts.onEvent({ kind: 'fallback', reason: 'weak_link' });
      await connecting(view);
      expect(voice.listens).toBe(1);
      view().end();
      view();
      view().open();
      await connecting(view);
      expect(opened.map((s) => s.opts.phoneEars)).toEqual([true, false]);
      expect(voice.listens).toBe(1);
    });
  });

  it('on Android keeps mic open only when native confirms earpiece/headset, falls back to loudspeaker rules if route fails or changes, and never drops audio mode mid-call', async () => {
    platform.OS = 'android';
    alerts.clearListeners();
    alerts.route.mockReset();
    try {
      // 1) When native cannot confirm earpiece (returns loudspeaker: true / route: 'unknown'),
      //    the hook uses loudspeaker rules (closes mic while speaking + cooldown) even though speaker === false.
      alerts.route.mockResolvedValue({ active: true, route: 'unknown', loudspeaker: true });
      let finishSpeech = () => {};
      let micOpen = false;
      const voice = Object.assign(fakeVoice(), {
        listen: (h: any, o: unknown) => { voice.options = o; voice.handlers = h; voice.listens++; micOpen = true; },
        stopListening: () => { micOpen = false; voice.handlers = null; },
        speak: (_chunks: string[], onDone: () => void) => { finishSpeech = onDone; },
      });
      const { view, opts } = mount(
        client({
          callStart: async () => ({ callId: 'c-and-fb', greeting: null, can: ['progress'] }),
          callSay: async () => 'Odpowiedź z telefonu.',
        }),
        voice,
      );
      opts.speaker = false;
      view().open();
      await connecting(view);
      expect(micOpen).toBe(true);
      voice.handlers.onFinal('Cześć');
      await flush();
      view();
      expect(view().state.phase).toBe('speaking');
      expect(micOpen).toBe(false); // loudspeaker rules applied because native route was 'unknown'
      finishSpeech();
      await flush();
      view();
      await vi.advanceTimersByTimeAsync(SPEAKER_REOPEN_DELAY_MS + 20);
      view();
      expect(micOpen).toBe(true);
      // Audio mode was NEVER released (active=false) mid-call across listening -> thinking -> speaking -> listening.
      expect(alerts.route).not.toHaveBeenCalledWith(false, false);

      // 2) When native confirms real earpiece route (loudspeaker: false), mic stays open while Desk speaks.
      alerts.emit('onCallAudioRouteChanged', { active: true, route: 'earpiece', loudspeaker: false });
      view();
      voice.handlers.onFinal('Drugie pytanie');
      await flush();
      view();
      expect(view().state.phase).toBe('speaking');
      expect(micOpen).toBe(true);

      // 3) If route drops back to speaker mid-call, mic immediately switches to loudspeaker rules on next turn.
      alerts.emit('onCallAudioRouteChanged', { active: true, route: 'speaker', loudspeaker: true });
      view();
      expect(micOpen).toBe(false);
      finishSpeech();
      await flush();
      view();
      expect(alerts.route).not.toHaveBeenCalledWith(false, false);

      // Only ending the call releases the audio route.
      view().end();
      view();
      expect(alerts.route).toHaveBeenLastCalledWith(false, false);
    } finally {
      platform.OS = 'ios';
      alerts.clearListeners();
      alerts.route.mockImplementation(async (_active: boolean, speaker: boolean) => ({
        active: _active,
        route: speaker ? 'speaker' : 'earpiece',
        loudspeaker: speaker,
      }));
    }
  });
});

describe('single-accept incoming call, double-tap safety, cleanup, and voice levels', () => {
  afterEach(() => {
    alerts.clearListeners();
    alerts.dismissed.mockClear();
  });

  it('answering from a notification or full-screen ring goes straight to the call without a second ringing screen', async () => {
    const startGate = deferred<{ callId: string; greeting: string | null }>();
    const callStart = vi.fn(() => startGate.promise);
    const pendingRing = { id: 'ring-1', agent: 'claude', title: 'Claude dzwoni', reason: 'Gotowe', project: null, initialPrompt: null, ts: 10 };
    alerts.setPendingAction({ action: 'answer', id: 'ring-1' });
    const { view } = mount(client({
      pendingCalls: async () => [pendingRing],
      callStart,
    }));

    view();
    await flush();
    // Never paused on a second 'ringing' screen: immediately connecting and calling callStart once.
    expect(view().state.phase).toBe('connecting');
    expect(callStart).toHaveBeenCalledTimes(1);
    expect(callStart).toHaveBeenCalledWith({ incomingId: 'ring-1' });
    expect(alerts.dismissed).toHaveBeenCalledWith('ring-1');

    startGate.resolve({ callId: 'ring-1', greeting: 'Cześć!' });
    await flush();
    expect(view().state.phase).toBe('speaking');
  });

  it('double-tapping Answer or receiving a duplicate/late Decline never starts two calls or hangs up the first', async () => {
    const startGate = deferred<{ callId: string; greeting: string | null }>();
    const callStart = vi.fn(() => startGate.promise);
    const callEnd = vi.fn(async () => {});
    const pendingRing = { id: 'ring-dup', agent: 'claude', title: 'Claude dzwoni', reason: 'Hej', project: null, initialPrompt: null, ts: 11 };
    const { view } = mount(client({
      pendingCalls: async () => [pendingRing],
      callStart,
      callEnd,
    }));

    view();
    await flush();
    expect(view().state.phase).toBe('ringing');

    // Rapid double-tap on Answer + duplicate native Answer + stray native Decline.
    view().answer();
    view().answer();
    alerts.emit('onCallAction', { action: 'answer', id: 'ring-dup' });
    alerts.emit('onCallAction', { action: 'decline', id: 'ring-dup' });
    view().decline();
    await flush();

    expect(callStart).toHaveBeenCalledTimes(1);
    expect(callEnd).not.toHaveBeenCalled();
    expect(view().state.phase).toBe('connecting');

    startGate.resolve({ callId: 'ring-dup', greeting: null });
    await flush();
    expect(view().state.phase).toBe('listening');
    expect(callEnd).not.toHaveBeenCalled();
  });

  it('a tap on the ring of another computer neither answers nor ends the same ring here', async () => {
    const [callStart, callEnd] = [vi.fn(async () => ({ callId: 'ring-1', greeting: null })), vi.fn(async () => {})];
    const { view, opts } = mount(client({ pushHostId: 'mac', pendingCalls: async () => [{ id: 'ring-1', agent: 'claude', title: 'Claude', reason: '', project: null, initialPrompt: null, ts: 13 }], callStart, callEnd }));
    opts.elsewhere = vi.fn((_: string, id: string) => id.startsWith('pc/'));
    view();
    await flush();
    expect(view().state.phase).toBe('ringing');
    alerts.emit('onCallAction', { action: 'decline', id: 'pc/ring-1' });
    alerts.emit('onCallAction', { action: 'answer', id: 'pc/ring-1' });
    await flush();
    expect(opts.elsewhere.mock.calls).toEqual([['decline', 'pc/ring-1'], ['answer', 'pc/ring-1']]);
    expect(callStart).not.toHaveBeenCalled();
    expect(callEnd).not.toHaveBeenCalled();
    alerts.emit('onCallAction', { action: 'answer', id: 'mac/ring-1' });
    await flush();
    expect(callStart).toHaveBeenCalledWith({ incomingId: 'ring-1' });
  });

  it('dismisses any call notification when ringing in foreground and when the call ends from either side', async () => {
    const stopAudio = vi.fn(async () => {});
    let audioEvent!: (ev: any) => void;
    const pendingRing = { id: 'ring-clean', agent: 'claude', title: 'Claude dzwoni', reason: 'Sprawdź', project: null, initialPrompt: null, ts: 12 };
    const { view } = mount(client({
      pendingCalls: async () => [pendingRing],
      callStart: async () => ({ callId: 'ring-clean', greeting: null, can: ['audio'] }),
      openCallAudio: async (_id: string, cfg: any) => {
        audioEvent = cfg.onEvent;
        return { setSpeaker: noop, setMuted: noop, bargeIn: noop, stop: stopAudio };
      },
    }));

    // Foreground ring immediately dismisses any leftover system notification / DeskRingActivity.
    view();
    await flush();
    expect(view().state.phase).toBe('ringing');
    expect(alerts.dismissed).toHaveBeenCalledWith('ring-clean');

    alerts.dismissed.mockClear();
    view().answer();
    await flush();
    expect(view().state.phase).toBe('listening');

    // Desktop ends the call remotely (fatal error): audio stops and notification/CallKit is dismissed.
    alerts.dismissed.mockClear();
    audioEvent({ kind: 'error', message: 'Rozmowa została zakończona na komputerze.', fatal: true });
    await flush();
    expect(view().state.phase).toBe('ended');
    expect(stopAudio).toHaveBeenCalled();
    expect(alerts.dismissed).toHaveBeenCalledWith('ring-clean');
  });

  it('routes both user uplink and agent downlink voice levels to CallGlow during continuous audio calls', async () => {
    let audioEvent!: (ev: any) => void;
    let audioLevel!: (lvl: number, source?: 'user' | 'agent') => void;
    const { view } = mount(client({
      callStart: async () => ({ callId: 'call-lvl', greeting: null, can: ['audio'] }),
      openCallAudio: async (_id: string, cfg: any) => {
        audioEvent = cfg.onEvent;
        audioLevel = cfg.onLevel;
        return { setSpeaker: noop, setMuted: noop, bargeIn: noop, stop: ok };
      },
    }));

    const seen: number[] = [];
    const off = view().onLevel((lvl) => seen.push(lvl));
    view().open();
    await flush();
    expect(view().state.phase).toBe('listening');

    // While listening: user voice passes through, stray agent level is ignored.
    audioLevel(0.65, 'user');
    audioLevel(0.9, 'agent');
    expect(seen).toEqual([0.65]);

    // Desk begins speaking directly from listening: transitions to speaking and forwards agent voice level.
    seen.length = 0;
    audioEvent({ kind: 'speaking', gen: 1 });
    await flush();
    expect(view().state.phase).toBe('speaking');
    audioLevel(0.82, 'agent');
    audioLevel(0.4, 'user');
    expect(seen).toEqual([0.82]);
    off();
  });

  it('asks explicitly for OpenAI bot consent only when desktop requires it, then connects the same ring once granted', async () => {
    let consented = false;
    const callStart = vi.fn(async ({ incomingId }: { incomingId?: string | null }) => {
      if (!consented) {
        throw new DeskRemoteError('call', 'Ten model może wysłać słowa rozmowy do OpenAI i wymaga Twojej zgody.');
      }
      return { callId: incomingId ?? 'bot-call-1', greeting: 'Cześć!' };
    });
    const botRing = { id: 'bot-call-1', agent: 'codex', title: 'Bot dzwoni', reason: 'Wynik', project: null, initialPrompt: null, ts: 20 };
    const { view } = mount(client({
      pendingCalls: async () => [botRing],
      callStart,
    }));

    view();
    await flush();
    view().answer();
    await flush();
    expect(view().state.phase).toBe('ended');
    expect(view().state.failure).toBe('openai_consent');
    expect(view().state.ring?.id).toBe('bot-call-1');

    // Once consent is remembered on Desk, retrying connects the exact bot ring with no further prompt.
    consented = true;
    view().answer();
    await flush();
    expect(callStart).toHaveBeenLastCalledWith({ incomingId: 'bot-call-1' });
    expect(view().state.phase).toBe('speaking');
  });

  it('grants per-bot OpenAI consent in one tap on the ringing screen and preserves Codex WebRTC speaking state when final transcript arrives late', async () => {
    const callAllowBotOpenai = vi.fn(async () => {});
    let audioEvent!: (ev: any) => void;
    let audioLevel!: (lvl: number, source?: 'user' | 'agent') => void;
    const botRing = {
      id: 'bot-call-live',
      agent: 'claude',
      title: 'Asystent dzwoni',
      reason: 'Gotowe',
      project: null,
      initialPrompt: null,
      ts: 30,
      botOpenaiConsentNeeded: true,
      botWordsNeedOpenai: false,
    };
    const { view } = mount(client({
      pendingCalls: async () => [botRing],
      callAllowBotOpenai,
      callStart: async ({ incomingId }: { incomingId?: string | null }) => ({ callId: incomingId ?? 'bot-call-live', greeting: null, can: ['audio', 'codex'] }),
      openCallAudio: async (_id: string, cfg: any) => {
        audioEvent = cfg.onEvent;
        audioLevel = cfg.onLevel;
        return { setSpeaker: noop, setMuted: noop, bargeIn: noop, stop: ok };
      },
    }));

    const seen: number[] = [];
    const off = view().onLevel((lvl) => seen.push(lvl));
    view();
    await flush();
    expect(view().state.phase).toBe('ringing');
    expect(view().state.ring?.botOpenaiConsentNeeded).toBe(true);

    // One tap on "Answer & allow": saves bot consent and starts the call immediately.
    view().answer(false, { allowBotOpenai: true });
    await flush();
    expect(callAllowBotOpenai).toHaveBeenCalledWith('bot-call-live');
    expect(view().state.phase).toBe('listening');

    audioEvent({ kind: 'voice', engine: 'codex', reason: 'codex_active' });
    await flush();
    expect(view().state.voiceRoute).toEqual({ engine: 'codex', reason: 'codex_active', resetAt: null });

    // In ChatGPT WebRTC, assistant audio/speaking can start before UserTurnDone (`final`) arrives.
    audioEvent({ kind: 'speaking', gen: 1 });
    audioEvent({ kind: 'final', text: 'Sprawdź status' });
    await flush();
    expect(view().state.phase).toBe('speaking');
    expect(view().state.lines.at(-1)).toMatchObject({ who: 'u', text: 'Sprawdź status' });
    audioLevel(0.77, 'agent');
    expect(seen).toEqual([0.77]);
    off();
  });

  it('does not carry an old Codex rate-limit fallback reason into the next call once limit returns', async () => {
    let audioEvent!: (ev: any) => void;
    let callSeq = 0;
    const { view } = mount(client({
      callStart: async () => ({ callId: `c-${++callSeq}`, greeting: null, can: ['progress', 'audio', 'codex'] }),
      openCallAudio: async (_callId: string, cfg: any) => {
        audioEvent = cfg.onEvent;
        return { setSpeaker: noop, setMuted: noop, bargeIn: noop, stop: ok };
      },
    }));

    // Call 1: Codex limit exhausted -> shows local + rate_limited + resetAt.
    view().open();
    await flush();
    audioEvent({ kind: 'voice', engine: 'local', reason: 'rate_limited', resetAt: 1700000600 });
    await flush();
    expect(view().state.voiceRoute).toEqual({ engine: 'local', reason: 'rate_limited', resetAt: 1700000600 });

    view().end();
    view().close();
    await flush();
    expect(view().state.voiceRoute).toBeNull();

    // Call 2: limit returned -> starts with no stale reason and switches cleanly to codex_active.
    view().open();
    await flush();
    expect(view().state.voiceRoute).toBeNull();
    audioEvent({ kind: 'voice', engine: 'codex', reason: 'codex_active' });
    await flush();
    expect(view().state.voiceRoute).toEqual({ engine: 'codex', reason: 'codex_active', resetAt: null });

    // After a brief spoken "Checking" cue, a stream activity event switches the UI to thinking ("Myślę").
    audioEvent({ kind: 'speaking', gen: 1 });
    await flush();
    expect(view().state.phase).toBe('speaking');
    audioEvent({ kind: 'activity', text: 'Sprawdzam pliki…' });
    await flush();
    expect(view().state.phase).toBe('thinking');
    expect(view().state.activity).toBe('Sprawdzam pliki…');
  });
});
