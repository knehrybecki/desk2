import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Settings } from 'react-native';
import {
  callReducer,
  callsBack,
  extractSpokenChunks,
  initialCallState,
  isFatalCallError,
  isNotAdmitted,
  isTurnTimeout,
  MAX_TURN_WAITS,
  nextPollDelay,
  rememberRing,
  ringKey,
  splitSentences,
  type CallEvent,
  type CallState,
  type PendingRing,
} from './callLogic';
import { CALL_LANG, loadCallVoice } from './callVoice';
import {
  dismissIncomingCallNotification,
  presentIncomingCallNotification,
} from './callNotifications';
import { isRingSilenced, startCallAlert } from './callAlerts';
import { DeskRemoteError } from './irohTransport';
import type { DeskTransport } from './transport';

export interface LiveCallTexts {
  ringChannel: string;
  ringTitle: (ring: PendingRing) => string;
  noPermission: string;
  unreachable: string;
  timeout: string;
  /** Said once when a job takes longer. */
  working: string;
}

export interface UseLiveCallOptions {
  transport: DeskTransport;
  /** The app is in the foreground. */
  appActive: boolean;
  speaker: boolean;
  /** What is heard and spoken: the language of the app. */
  lang: string;
  /** Local notifications are allowed (the same switch as approvals). */
  notificationsEnabled: boolean;
  texts: LiveCallTexts;
  /** Words for Desk itself ("Done for today") and what to say to them; null: they are for the agent. */
  evening?: (text: string) => Promise<string | null> | null;
  /** The silence of "Done for today" goes on: no notification then. */
  quiet?: () => Promise<boolean>;
  /** Dev builds: the simulator cannot hear, so a shell command can open the call screen. */
  onDevOpen?: () => void;
}

export interface LiveCall {
  /** The real call is in charge (a paired desktop); otherwise the screen shows the simulated demo. */
  real: boolean;
  state: CallState;
  /** The user starts a call: it connects at once. A ring that is already showing waits to be answered. */
  open(textOnly?: boolean): void;
  /** Answer using text only, without microphone permissions or speech output. */
  answer(textOnly?: boolean): void;
  decline(): void;
  end(): void;
  /** The screen of an ended call was left. */
  close(): void;
  toggleMute(): void;
  /** To write instead of speaking, and back. */
  setTyping(on: boolean): void;
  /** Collects a reply that took too long, or sends refused words again. */
  tryAgain(): void;
  dismissProblem(): void;
  /** How loud the user speaks, 0 to 1, many times a second; returns how to stop listening to it. */
  onLevel(listener: (level: number) => void): () => void;
  /** Tapping the call stops the agent talking and listens. */
  bargeIn(): void;
  /** Speech as text (the dev hook, and anything that already has the words). */
  submitText(text: string): void;
}

function describe(e: unknown, texts: LiveCallTexts): string {
  if (e instanceof DeskRemoteError) {
    switch (e.code) {
      case 'timeout':
        return texts.timeout;
      case 'unreachable':
        return texts.unreachable;
      default:
        return e.message;
    }
  }
  return e instanceof Error ? e.message : String(e);
}

/**
 * A voice call with the desktop's main agent, over the paired transport: the phone listens
 * (platform speech recognition), sends the words as text (`callSay`), speaks the reply, and
 * polls `pendingCalls` for calls the desktop starts. The state machine is `callLogic`.
 */
export function useLiveCall(opts: UseLiveCallOptions): LiveCall {
  const { transport, appActive, speaker, notificationsEnabled, texts, evening, quiet, onDevOpen } = opts;
  const real = transport.kind === 'iroh';
  const voice = useMemo(() => (real ? loadCallVoice() : null), [real]);

  const stateRef = useRef<CallState>(initialCallState());
  const [state, setState] = useState<CallState>(stateRef.current);
  const send = useCallback((e: CallEvent): CallState => {
    const next = callReducer(stateRef.current, e);
    if (next !== stateRef.current) {
      stateRef.current = next;
      setState(next);
    }
    return next;
  }, []);

  // Latest values for callbacks that outlive a render.
  const lang = opts.lang ?? CALL_LANG;
  const live = useRef({ transport, appActive, notificationsEnabled, texts, speaker, lang, evening, quiet, onDevOpen });
  live.current = { transport, appActive, notificationsEnabled, texts, speaker, lang, evening, quiet, onDevOpen };
  const levels = useRef(new Set<(level: number) => void>());
  const turnGen = useRef(0);
  /** Bumped by every new call attempt and every hang-up: a continuation of an older one is void. */
  const attemptGen = useRef(0);
  /** The desktop this call was dialed on; every later step of the call goes to it, never to a newer pairing. */
  const callTransport = useRef<DeskTransport | null>(null);
  const seenRings = useRef<Set<string>>(new Set());
  /** Per-turn streaming TTS state: lets first sentences start speaking while `callSay` still runs. */
  const stream = useRef({
    gen: 0,
    active: false,
    queue: [] as string[],
    spokenCount: 0,
    speakingChunk: false,
    activitySpeaking: false,
    lastActivity: null as string | null,
    lastActivityAt: 0,
    cut: false,
    done: false,
  });

  /** The turn the desktop still answers. It takes one at a time, so words said over it wait for its end. */
  const running = useRef<{ callId: string; lineId: string | null; settled: Promise<void> } | null>(null);

  const resetStream = useCallback((gen = stream.current.gen) => {
    stream.current = {
      gen,
      active: false,
      queue: [],
      spokenCount: 0,
      speakingChunk: false,
      activitySpeaking: false,
      lastActivity: null,
      lastActivityAt: 0,
      cut: false,
      done: false,
    };
  }, []);

  const pumpStream = useCallback((gen: number) => {
    const st = stream.current;
    if (st.gen !== gen || st.cut || !voice || stateRef.current.typing) return;
    if (st.speakingChunk) return;
    const next = st.queue.shift();
    if (next !== undefined) {
      if (st.activitySpeaking) {
        st.activitySpeaking = false;
        voice.stopSpeaking();
      }
      st.speakingChunk = true;
      voice.speak([next], () => {
        if (stream.current.gen !== gen) return;
        stream.current.speakingChunk = false;
        pumpStream(gen);
      }, live.current.lang);
      return;
    }
    if (st.done && st.active) {
      st.active = false;
      send({ type: 'spoken' });
    }
  }, [send, voice]);

  const speakActivity = useCallback((gen: number, activity: string) => {
    const st = stream.current;
    if (st.gen !== gen || st.cut || st.active || st.spokenCount > 0 || !voice || stateRef.current.typing || stateRef.current.working) return;
    const now = Date.now();
    if (st.lastActivity === activity) return;
    if (st.lastActivityAt > 0 && now - st.lastActivityAt < 4000) return;
    st.lastActivity = activity;
    st.lastActivityAt = now;
    if (st.activitySpeaking) voice.stopSpeaking();
    st.activitySpeaking = true;
    voice.speak([activity], () => {
      if (stream.current.gen === gen) stream.current.activitySpeaking = false;
    }, live.current.lang);
  }, [voice]);

  const runTurn = useCallback(
    async (callId: string, text: string) => {
      const gen = ++turnGen.current;
      resetStream(gen);
      const peer = callTransport.current;
      const current = () => turnGen.current === gen && stateRef.current.callId === callId && callTransport.current === peer;
      if (!peer) return;
      // The call of a session is about that session: there every word is for it.
      const own = callsBack(callId) ? null : live.current.evening?.(text);
      if (own) {
        const said = await own.catch(() => null);
        if (!current()) return;
        if (said) {
          send({ type: 'reply', text: said });
          return;
        }
      }
      const older = running.current;
      if (older?.callId === callId) {
        await older.settled;
        if (!current()) return;
      }
      let settle = () => {};
      const turn = { callId, lineId: null as string | null, settled: new Promise<void>((done) => { settle = done; }) };
      running.current = turn;
      /** The call goes on, also when the user has already said something else. */
      const open = () => stateRef.current.callId === callId && stateRef.current.phase !== 'ended' && callTransport.current === peer;
      const canProgress = stateRef.current.can.includes('progress') && typeof peer.callProgress === 'function';
      let pollAlive = canProgress;
      let pollTimer: ReturnType<typeof setTimeout> | undefined;
      const stopPoll = () => {
        pollAlive = false;
        if (pollTimer) clearTimeout(pollTimer);
        pollTimer = undefined;
      };
      const pollProgress = async () => {
        if (!pollAlive || !current()) return;
        try {
          const p = await peer.callProgress!(callId);
          if (!pollAlive || !current()) return;
          const partial = p.text ?? '';
          const ready = partial ? extractSpokenChunks(partial, false) : [];
          const st = stream.current;
          const canSpeak = !!voice && !stateRef.current.typing && !st.cut;
          let startedSpeaking = false;
          if (ready.length > st.spokenCount && canSpeak) {
            st.queue.push(...ready.slice(st.spokenCount));
            st.spokenCount = ready.length;
            st.active = true;
            startedSpeaking = true;
          }
          send({ type: 'progress', activity: p.activity, text: p.text, speaking: startedSpeaking || st.active });
          if (startedSpeaking) {
            pumpStream(gen);
          } else if (p.activity && !st.active && st.spokenCount === 0) {
            speakActivity(gen, p.activity);
          }
        } catch (e) {
          // Older Desk or unsupported progress: stop polling without disturbing the turn.
          if (e instanceof DeskRemoteError && (e.code === 'bad_request' || e.code === 'no_call')) {
            stopPoll();
            return;
          }
        }
        if (pollAlive && current()) {
          pollTimer = setTimeout(() => { void pollProgress(); }, 600);
        }
      };
      if (pollAlive) {
        pollTimer = setTimeout(() => { void pollProgress(); }, 600);
      }
      let say = text;
      try {
        let reply = '';
        for (let wait = 0; ; wait++) {
          try {
            reply = await peer.callSay(callId, say);
            break;
          } catch (e) {
            // Words the desktop refused (`busy`) were never a turn: do not go on to collect one.
            // Empty text only collects, so a `busy` there is the server being briefly full.
            const retry = isTurnTimeout(e) || (say === '' && isNotAdmitted(e));
            const job = callsBack(callId);
            if (!retry || (!job && wait >= MAX_TURN_WAITS) || !open()) throw e;
            if (job && wait === 0 && current()) send({ type: 'working', text: live.current.texts.working });
            say = ''; // the turn is still running: keep waiting for it
          }
        }
        stopPoll();
        if (!current()) {
          if (turn.lineId && open()) send({ type: 'late_reply', lineId: turn.lineId, text: reply });
          return;
        }
        const st = stream.current;
        st.done = true;
        if (st.activitySpeaking) {
          st.activitySpeaking = false;
          voice?.stopSpeaking();
        }
        if (st.active && voice && !stateRef.current.typing && !st.cut) {
          const all = extractSpokenChunks(reply, true);
          if (all.length > st.spokenCount) {
            st.queue.push(...all.slice(st.spokenCount));
            st.spokenCount = all.length;
          }
          send({ type: 'reply', text: reply });
          pumpStream(gen);
        } else {
          st.active = false;
          send({ type: 'reply', text: reply });
        }
      } catch (e) {
        stopPoll();
        if (!current()) return;
        const st = stream.current;
        if (st.activitySpeaking || st.speakingChunk) voice?.stopSpeaking();
        resetStream(gen);
        const again = isTurnTimeout(e) || (say === '' && isNotAdmitted(e)) ? 'collect' : isNotAdmitted(e) ? 'send' : null;
        send({ type: 'fail', message: describe(e, live.current.texts), fatal: isFatalCallError(e), again });
      } finally {
        if (running.current === turn) running.current = null;
        settle();
      }
    },
    [pumpStream, resetStream, send, speakActivity, voice]
  );

  const submit = useCallback(
    (text: string, typed = false) => {
      const before = stateRef.current;
      const next = send({ type: 'heard', text, typed });
      if (next !== before && next.phase === 'thinking' && next.callId) {
        if (running.current?.callId === next.callId) running.current.lineId ??= before.streamLineId;
        runTurn(next.callId, text.trim()).catch(() => {});
      }
    },
    [runTurn, send]
  );

  const bargeIn = useCallback(() => {
    if (stateRef.current.phase !== 'speaking') return;
    stream.current.cut = true;
    stream.current.active = false;
    stream.current.queue = [];
    stream.current.speakingChunk = false;
    stream.current.activitySpeaking = false;
    voice?.stopSpeaking();
    send({ type: 'barge_in' });
  }, [send, voice]);

  const answer = useCallback((textOnly = false) => {
    const ring = stateRef.current.ring;
    if (stateRef.current.phase !== 'ringing') return;
    // This attempt belongs to the desktop it starts on and to no other attempt.
    const peer = live.current.transport;
    const attempt = ++attemptGen.current;
    callTransport.current = peer;
    const mine = () => attemptGen.current === attempt;
    send({ type: 'answer' });
    if (textOnly) send({ type: 'typing', on: true });
    (async () => {
      if (voice && !textOnly) {
        const allowed = await voice.requestPermissions();
        if (!mine()) return; // hung up (or redialed) while the permission dialog was open
        if (!allowed) {
          send({ type: 'fail', message: live.current.texts.noPermission, failure: 'mic' });
          if (ring) peer.callEnd(ring.id).catch(() => {});
          return;
        }
      }
      try {
        const started = await peer.callStart({ incomingId: ring?.id ?? null });
        if (!mine()) {
          // An older attempt came back late: it owns nothing here, give the call back.
          peer.callEnd(started.callId).catch(() => {});
          return;
        }
        if (ring) dismissIncomingCallNotification(ring.id).catch(() => {});
        const next = send({ type: 'connected', callId: started.callId, greeting: started.greeting, can: started.can });
        if (next.callId !== started.callId) peer.callEnd(started.callId).catch(() => {});
      } catch (e) {
        if (!mine()) return;
        const code = e instanceof DeskRemoteError ? e.code : '';
        send({ type: 'fail', message: describe(e, live.current.texts), fatal: isFatalCallError(e), failure: code === 'unreachable' || code === 'timeout' ? 'offline' : null });
      }
    })().catch(() => {});
  }, [send, voice]);

  const open = useCallback((textOnly = false) => {
    const phase = stateRef.current.phase;
    if (phase !== 'idle' && phase !== 'ended') return;
    send({ type: 'reset' });
    send({ type: 'ring', ring: null });
    answer(textOnly);
  }, [answer, send]);

  const decline = useCallback(() => {
    const ring = stateRef.current.ring;
    if (ring) {
      live.current.transport.callEnd(ring.id).catch(() => {});
      dismissIncomingCallNotification(ring.id).catch(() => {});
    }
    send({ type: 'decline' });
  }, [send]);

  const end = useCallback(() => {
    const { callId } = stateRef.current;
    const peer = callTransport.current ?? live.current.transport;
    turnGen.current++;
    attemptGen.current++;
    resetStream(turnGen.current);
    voice?.stopSpeaking();
    voice?.stopListening();
    send({ type: 'end' });
    if (callId) peer.callEnd(callId).catch(() => {});
  }, [resetStream, send, voice]);

  // Another desktop took over (paired again): the call with the old one ends, on the old one,
  // and nothing of it (ring, call id, pending speech) carries over.
  useEffect(() => {
    return () => {
      const { callId, ring, phase: was } = stateRef.current;
      attemptGen.current++;
      turnGen.current++;
      callTransport.current = null;
      seenRings.current.clear();
      if (was === 'idle') return;
      if (callId && was !== 'ended') transport.callEnd(callId).catch(() => {});
      else if (ring && was === 'ringing') dismissIncomingCallNotification(ring.id).catch(() => {});
      voice?.stopSpeaking();
      voice?.stopListening();
      send({ type: 'reset' });
    };
  }, [transport, voice, send]);

  const close = useCallback(() => {
    if (stateRef.current.phase === 'ended') send({ type: 'reset' });
  }, [send]);

  const toggleMute = useCallback(() => send({ type: 'toggle_mute' }), [send]);

  const setTyping = useCallback((on: boolean) => {
    if (on) {
      stream.current.cut = true;
      stream.current.active = false;
      stream.current.queue = [];
      stream.current.speakingChunk = false;
      stream.current.activitySpeaking = false;
      voice?.stopSpeaking();
      voice?.stopListening();
      send({ type: 'typing', on: true });
      return;
    }
    const attempt = attemptGen.current;
    (async () => {
      const allowed = voice ? await voice.requestPermissions() : true;
      if (attemptGen.current !== attempt) return;
      if (allowed) send({ type: 'typing', on: false });
      else send({ type: 'note', message: live.current.texts.noPermission });
    })().catch(() => {});
  }, [send, voice]);

  const tryAgain = useCallback(() => {
    const { again, callId, lines } = stateRef.current;
    if (!again || !callId) return;
    const words = again === 'send' ? lines.filter((l) => l.who === 'u').at(-1)?.text ?? '' : '';
    if (send({ type: 'retry' }).phase === 'thinking') runTurn(callId, words).catch(() => {});
  }, [runTurn, send]);

  const dismissProblem = useCallback(() => send({ type: 'dismiss' }), [send]);

  const onLevel = useCallback((listener: (level: number) => void) => {
    levels.current.add(listener);
    return () => void levels.current.delete(listener);
  }, []);

  const submitText = useCallback(
    (text: string) => {
      bargeIn();
      submit(text, true);
    },
    [bargeIn, submit]
  );

  // Rings from the desktop: poll `pendingCalls` while no call is on; an ended one may still be on the screen.
  const phase = state.phase;
  useEffect(() => {
    if (!real || phase !== 'ringing' || !state.ring || !appActive) return;
    const stop = startCallAlert();
    const { transport: peer, texts: words } = live.current;
    const { id } = state.ring;
    void isRingSilenced(words.ringChannel, true).then((silenced) => peer.callRinging?.(id, silenced)).catch(() => {});
    return stop;
  }, [real, phase, state.ring?.id, state.ring?.ts, appActive]);
  const polling = real && (phase === 'idle' || phase === 'ringing' || phase === 'ended');
  useEffect(() => {
    if (!polling) return;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let alive = true;
    const poll = async () => {
      try {
        const rings = await transport.pendingCalls();
        if (!alive) return;
        failures = 0;
        const cur = stateRef.current;
        if (cur.phase === 'idle' || cur.phase === 'ended') {
          const fresh = rings.find((r) => !seenRings.current.has(ringKey(r)));
          if (fresh) {
            rememberRing(seenRings.current, ringKey(fresh));
            const ring: PendingRing = {
              id: fresh.id,
              agent: fresh.agent,
              title: fresh.title,
              reason: fresh.reason,
              project: fresh.project,
              initialPrompt: fresh.initialPrompt,
              ts: fresh.ts,
            };
            if (cur.phase === 'ended') send({ type: 'reset' });
            send({ type: 'ring', ring });
            const l = live.current;
            if (!l.appActive && l.notificationsEnabled && !(await l.quiet?.())) {
              presentIncomingCallNotification({
                id: ring.id,
                title: l.texts.ringTitle(ring),
                body: ring.reason,
                channelName: l.texts.ringChannel,
              })
                .then(async (shown) => {
                  if (shown === 'full-screen' || shown === 'notification') {
                    await l.transport.callRinging?.(ring.id, await isRingSilenced(l.texts.ringChannel, false));
                  }
                })
                .catch(() => {});
            }
          }
        } else if (cur.phase === 'ringing' && cur.ring && !rings.some((r) => r.id === cur.ring!.id)) {
          dismissIncomingCallNotification(cur.ring.id).catch(() => {});
          send({ type: 'ring_gone', id: cur.ring.id });
        }
      } catch {
        failures += 1;
      }
      if (alive) timer = setTimeout(poll, nextPollDelay(failures, { background: !live.current.appActive }));
    };
    poll().catch(() => {});
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [polling, send, transport]);

  // Call clock.
  const isLive = phase === 'listening' || phase === 'thinking' || phase === 'speaking';
  useEffect(() => {
    if (!isLive) return;
    const id = setInterval(() => send({ type: 'tick' }), 1000);
    return () => clearInterval(id);
  }, [isLive, send]);

  // The agent's reply, spoken sentence by sentence; leaving the phase silences it.
  // When streaming TTS already owns the current turn, it drives `voice.speak` chunk by chunk.
  const lastAgentLine = state.lines.filter((l) => l.who === 'a').at(-1)?.id ?? '';
  useEffect(() => {
    if (phase !== 'speaking') return;
    if (stream.current.active) return;
    const text = stateRef.current.lines.at(-1)?.text ?? '';
    if (!voice || stateRef.current.typing) {
      send({ type: 'spoken' });
      return;
    }
    voice.speak(splitSentences(text), () => send({ type: 'spoken' }), live.current.lang);
    return () => voice.stopSpeaking();
  }, [phase, lastAgentLine, send, voice]);

  // Listening: while the call is live (also while the agent talks, so speaking over it interrupts it).
  const wantListen = real && !!voice && !state.typing && (phase === 'listening' || phase === 'speaking') && !state.muted && appActive;
  useEffect(() => {
    if (!wantListen || !voice) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let errors = 0;
    const begin = () => {
      if (stopped) return;
      voice.listen(
        {
          onInterim: (text) => {
            if (stateRef.current.phase === 'speaking' && text.trim().length >= 4) bargeIn();
            send({ type: 'interim', text });
          },
          onLevel: (level) => levels.current.forEach((listener) => listener(level)),
          onFinal: (text) => {
            errors = 0;
            if (stateRef.current.phase === 'speaking') bargeIn();
            submit(text);
          },
          onError: (code, message) => {
            if (code === 'not-allowed' || code === 'service-not-allowed') {
              stopped = true;
              send({ type: 'typing', on: true });
              send({ type: 'note', message: live.current.texts.noPermission });
              return;
            }
            if (code !== 'no-speech' && code !== 'aborted' && code !== 'busy') errors += 1;
            void message;
          },
          onEnd: () => {
            if (stopped) return;
            timer = setTimeout(begin, Math.min(5000, 250 * 2 ** Math.min(errors, 5)));
          },
        },
        { speaker: live.current.speaker, lang: live.current.lang }
      );
    };
    begin();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      voice.stopListening();
    };
  }, [wantListen, voice, speaker, lang, bargeIn, submit, send]);

  // Dev builds only, iOS simulator: the simulator has no microphone, so a script on the Mac can
  // drive a call. The app polls http://127.0.0.1:8765/ for one command per request:
  // open | answer | say:<text> | end.
  // Opt-in only: `xcrun simctl spawn booted defaults write app.desk2.mobile desk2.devCallHook 1`.
  useEffect(() => {
    if (!__DEV__ || Platform.OS !== 'ios' || !real) return;
    if (String(Settings.get('desk2.devCallHook') ?? '') !== '1') return;
    let busy = false;
    const id = setInterval(() => {
      if (busy) return;
      busy = true;
      fetch('http://127.0.0.1:8765/')
        .then((r) => r.text())
        .then((cmd) => {
          if (cmd === 'open') live.current.onDevOpen?.();
          else if (cmd === 'answer') answer(true);
          else if (cmd === 'end') end();
          else if (cmd.startsWith('say:')) submitText(cmd.slice(4));
        })
        .catch(() => {})
        .finally(() => {
          busy = false;
        });
    }, 1000);
    return () => clearInterval(id);
  }, [real, answer, end, submitText]);

  return { real, state, open, answer, decline, end, close, toggleMute, setTyping, tryAgain, dismissProblem, onLevel, bargeIn, submitText };
}
