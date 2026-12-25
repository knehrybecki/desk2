import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, deferred, flush, type Runtime } from './testing/hookRuntime';

const alerts=vi.hoisted(()=>({start:vi.fn(),stop:vi.fn(),shown:vi.fn(),silenced:vi.fn(async(_channel:string,_inFront:boolean)=>false)}));
vi.mock('./callAlerts',()=>({startCallAlert:()=>{alerts.start();return alerts.stop;},isRingSilenced:alerts.silenced}));
vi.mock('react', async () => (await import('./testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, Settings: { get: () => undefined } }));
vi.mock('./callNotifications', () => ({
  dismissIncomingCallNotification: async () => {},
  presentIncomingCallNotification: async (n: { id: string }) => { alerts.shown(n.id); return 'notification'; },
}));
const voiceRef: { current: unknown } = { current: null };
vi.mock('./callVoice', () => ({ CALL_LANG: 'pl-PL', loadCallVoice: () => voiceRef.current }));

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
    await vi.advanceTimersByTimeAsync(600);
    view();
    expect(view().state.phase).toBe('thinking');
    expect(view().state.activity).toBe('Czytam cart.ts');
    expect(spoken).toEqual(['Czytam cart.ts']);

    // Second poll: first complete sentence arrives while callSay is STILL pending!
    await vi.advanceTimersByTimeAsync(600);
    view();
    expect(view().state.phase).toBe('speaking');
    expect(stopped).toBeGreaterThanOrEqual(1); // activity speech stopped immediately
    expect(spoken).toEqual(['Czytam cart.ts', 'Przechodzi 41 z 44.']);
    expect(view().state.lines.at(-1)?.text).toBe('Przechodzi 41 z 44. Nie przechodzą');

    // Finish speaking first sentence, third poll brings second sentence.
    doneQueue.pop()!();
    await vi.advanceTimersByTimeAsync(600);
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
});
