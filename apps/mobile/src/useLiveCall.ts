import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Settings } from 'react-native';
import {
  callReducer,
  callsBack,
  extractSpokenChunks,
  initialCallState,
  isBotOpenaiConsentError,
  isFatalCallError,
  isNotAdmitted,
  isTurnTimeout,
  MAX_TURN_WAITS,
  nextPollDelay,
  rememberRing,
  ringKey,
  splitSentences,
  stripSelfEcho,
  type CallEvent,
  type CallState,
  type PendingRing,
} from './callLogic';
import { CALL_LANG, loadCallVoice, type SpeakErrorReason } from './callVoice';
import {
  dismissIncomingCallNotification,
  presentIncomingCallNotification,
  registerIncomingCallNotificationCategory,
  subscribeToCallNotificationResponses,
} from './callNotifications';
import { isRingSilenced, loadCallAlerts, startCallAlert, type CallActionEvent, type CallAudioRouteResult } from './callAlerts';
import { DeskRemoteError } from './irohTransport';
import type { CallAudioEvent, CallAudioHandle, DeskTransport } from './transport';

export interface LiveCallTexts {
  ringChannel: string;
  ringTitle: (ring: PendingRing) => string;
  answerLabel?: string;
  declineLabel?: string;
  noPermission: string;
  noVoice?: string;
  voiceError?: string;
  voiceNetwork?: string;
  voiceUnsupported?: string;
  micBusy?: string;
  locked?: string;
  noAccess?: string;
  limit?: string;
  noEngine?: string;
  callGone?: string;
  emptyReply?: string;
  ttsFailed?: string;
  ttsNoVoice?: string;
  fallbackNoReverb?: string;
  fallbackWeakLink?: string;
  /** The phone may not recognize speech and the computer cannot hear it now. */
  phoneEarsOff?: string;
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
  /** The phone may recognize speech in calls; asked once at the beginning of each. Missing: it may. */
  phoneEars?: () => Promise<boolean>;
  /** Local notifications are allowed (the same switch as approvals). */
  notificationsEnabled: boolean;
  texts: LiveCallTexts;
  /** Words for Desk itself ("Done for today") and what to say to them; null: they are for the agent. */
  evening?: (text: string) => Promise<string | null> | null;
  /** The silence of "Done for today" goes on: no notification then. */
  quiet?: () => Promise<boolean>;
  /** Dev builds: the simulator cannot hear, so a shell command can open the call screen. */
  onDevOpen?: () => void;
  /** The phone has several computers: this one stands over its ring. */
  name?: string;
  /** "Answer" or "Decline" on the ring of another computer. True: it was one, so it is not a ring of this computer. */
  elsewhere?: (action: CallActionEvent['action'] | 'open', id: string) => boolean;
}

export interface LiveCall {
  /** The real call is in charge (a paired desktop); otherwise the screen shows the simulated demo. */
  real: boolean;
  state: CallState;
  /** The user starts a call: it connects at once. A ring that is already showing waits to be answered. */
  open(textOnly?: boolean): void;
  /** Answer using text only, without microphone permissions or speech output. */
  answer(textOnly?: boolean, opts?: { allowBotOpenai?: boolean }): void;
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
  /** Does what was tapped on a ring of this computer while another one was on the screen. */
  act(ev: CallActionEvent): void;
}

/** How often the phone asks Desk for live progress and early sentences while a turn runs. */
export const CALL_PROGRESS_POLL_MS = 300;
/** How long after TTS ends acoustic echo can still arrive as a late recognizer final. */
const POST_SPEECH_ECHO_MS = 1500;
/** Wait after loudspeaker TTS ends before reopening the mic (no hardware AEC in OS TTS path). */
export const SPEAKER_REOPEN_DELAY_MS = 450;
/** Shorter wait after user taps Stop to interrupt loudspeaker TTS. */
const BARGE_IN_REOPEN_DELAY_MS = 250;
/** Pause after the last interim word before asking the recognizer to finalize (avoids iOS's 3 s timer). */
const END_OF_SPEECH_PAUSE_MS = 1200;

const ACCOUNT_LIMIT_RE = /\b(usage limit|rate limit|hit your limit|account limit|plan limit|spending limit|credit limit|quota|credits_required|out of credits|insufficient credits|too many requests|429)\b|limit konta/i;

/** Desk takes the sound of this call and this app can send it. */
const canStream = (call: CallState, peer: DeskTransport | null) => call.can.includes('audio') && typeof peer?.openCallAudio === 'function';

function describe(e: unknown, texts: LiveCallTexts): string {
  if (e instanceof DeskRemoteError) {
    const low = e.message.toLowerCase();
    switch (e.code) {
      case 'timeout':
        return texts.timeout;
      case 'unreachable':
        return texts.unreachable;
      case 'locked':
        return texts.locked || e.message;
      case 'forbidden':
      case 'unauthorized':
      case 'not_paired':
      case 'stopped':
        return texts.noAccess || e.message;
      case 'no_call':
        return texts.callGone || e.message;
      default:
        if (ACCOUNT_LIMIT_RE.test(e.message)) {
          return texts.limit || e.message;
        }
        if (low.includes('not found') || low.includes('nie znaleziono')) {
          return texts.noEngine || e.message;
        }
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
  const { transport, appActive, speaker, notificationsEnabled, texts, evening, quiet, onDevOpen, phoneEars, name, elsewhere } = opts;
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
  const live = useRef({ transport, appActive, notificationsEnabled, texts, speaker, lang, evening, quiet, onDevOpen, phoneEars, name, elsewhere });
  live.current = { transport, appActive, notificationsEnabled, texts, speaker, lang, evening, quiet, onDevOpen, phoneEars, name, elsewhere };
  const own = transport.pushHostId ? `${transport.pushHostId}/` : '';
  /** Takes away the ring of this computer; without an id all of its rings. */
  const dismissRing = useCallback((id: string) => dismissIncomingCallNotification(`${own}${id}`), [own]);
  const levels = useRef(new Set<(level: number) => void>());
  const turnGen = useRef(0);
  /** Bumped by every new call attempt and every hang-up: a continuation of an older one is void. */
  const attemptGen = useRef(0);
  /** The desktop this call was dialed on; every later step of the call goes to it, never to a newer pairing. */
  const callTransport = useRef<DeskTransport | null>(null);
  const seenRings = useRef<Set<string>>(new Set());
  const handledActions = useRef<Map<string, { action: 'answer' | 'decline'; ts?: number }>>(new Map());
  /** Ring ids acted on from a native notification before `pendingCalls` ever returned them (consumed on first match). */
  const preHandledIds = useRef<Set<string>>(new Set());
  const rememberAction = useCallback((ringId: string, action: 'answer' | 'decline', ts?: number) => {
    if (!ringId) return;
    const map = handledActions.current;
    map.delete(ringId);
    map.set(ringId, { action, ts });
    while (map.size > 64) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }, []);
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
  /** Full-duplex encrypted binary audio stream (desktop Reverb-TTS + local STT) when active. */
  const audioHandle = useRef<CallAudioHandle | null>(null);
  /** Bumped when the stream stops: what the older one still opens or says is void. */
  const streamGen = useRef(0);
  /** The setting as it was when this call began. False: no recognition of the phone in it, whatever happens. */
  const phoneMayListen = useRef(true);
  const audioModeRef = useRef<'none' | 'connecting' | 'live' | 'fallback'>('none');
  const [audioMode, setAudioModeState] = useState<'none' | 'connecting' | 'live' | 'fallback'>('none');
  const setAudioMode = useCallback((next: 'none' | 'connecting' | 'live' | 'fallback') => {
    audioModeRef.current = next;
    setAudioModeState(next);
  }, []);
  const stopAudioStream = useCallback(() => {
    streamGen.current++;
    const handle = audioHandle.current;
    audioHandle.current = null;
    if (handle) void handle.stop().catch(() => {});
  }, []);
  /** Text Desk is speaking or just finished speaking, used to reject self-echo. */
  const spokenRef = useRef({ text: '', endedAt: 0 });
  /** Monotonic guard invalidating any delayed OS recognizer callbacks once a session stops. */
  const listenGenRef = useRef(0);
  /** Brief loudspeaker cooldown after TTS finishes so speaker reverb never enters the mic. */
  const [speakerCooldown, setSpeakerCooldown] = useState(false);
  /**
   * True when output is really loudspeaker OR Android could not verify an earpiece/headset/BT route.
   * On Android, defaults conservatively to `true` until native `setCallAudioRoute` confirms earpiece/headset.
   * On iOS, mirrors `speaker` directly (AVAudioSession voiceChat + VPIO AEC).
   */
  const [effectiveLoudspeaker, setEffectiveLoudspeakerState] = useState(() => Platform.OS === 'android' ? true : speaker);
  const effectiveLoudspeakerRef = useRef(effectiveLoudspeaker);
  const setEffectiveLoudspeaker = useCallback((next: boolean) => {
    effectiveLoudspeakerRef.current = next;
    setEffectiveLoudspeakerState(next);
  }, []);
  const reopenTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const clearReopenTimer = useCallback(() => {
    if (reopenTimerRef.current !== undefined) {
      clearTimeout(reopenTimerRef.current);
      reopenTimerRef.current = undefined;
    }
  }, []);
  const silenceSpeakerMic = useCallback(() => {
    if (!effectiveLoudspeakerRef.current) return;
    clearReopenTimer();
    listenGenRef.current++;
    setSpeakerCooldown(true);
    voice?.stopListening();
  }, [clearReopenTimer, voice]);
  const scheduleSpeakerReopen = useCallback((delayMs = SPEAKER_REOPEN_DELAY_MS) => {
    clearReopenTimer();
    if (!effectiveLoudspeakerRef.current) {
      setSpeakerCooldown(false);
      return;
    }
    setSpeakerCooldown(true);
    reopenTimerRef.current = setTimeout(() => {
      reopenTimerRef.current = undefined;
      setSpeakerCooldown(false);
    }, delayMs);
  }, [clearReopenTimer]);
  /** Warn at most once per call when the system has no voice installed for the app language. */
  const warnedNoVoice = useRef(false);
  const handleSpeakError = useCallback((reason: SpeakErrorReason) => {
    const t = live.current.texts;
    if (reason === 'no-voice') {
      if (warnedNoVoice.current) return;
      warnedNoVoice.current = true;
      if (t.ttsNoVoice) send({ type: 'note', message: t.ttsNoVoice });
      return;
    }
    const msg = t.ttsFailed || t.voiceError;
    if (msg) send({ type: 'note', message: msg });
  }, [send]);
  const rememberSpoken = useCallback((chunks: string[]) => {
    const added = chunks.join(' ').trim();
    if (!added) return;
    const prev = spokenRef.current.text;
    spokenRef.current = {
      text: (prev ? `${prev} ${added}` : added).slice(-600),
      endedAt: 0,
    };
  }, []);
  const markSpokenEnd = useCallback(() => {
    if (spokenRef.current.text) spokenRef.current.endedAt = Date.now();
  }, []);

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
      silenceSpeakerMic();
      rememberSpoken([next]);
      voice.speak([next], () => {
        if (stream.current.gen !== gen) return;
        stream.current.speakingChunk = false;
        markSpokenEnd();
        pumpStream(gen);
      }, live.current.lang, { speaker: live.current.speaker, onError: handleSpeakError });
      return;
    }
    if (st.done && st.active) {
      st.active = false;
      markSpokenEnd();
      scheduleSpeakerReopen(SPEAKER_REOPEN_DELAY_MS);
      send({ type: 'spoken' });
    }
  }, [handleSpeakError, markSpokenEnd, rememberSpoken, scheduleSpeakerReopen, send, silenceSpeakerMic, voice]);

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
    silenceSpeakerMic();
    rememberSpoken([activity]);
    voice.speak([activity], () => {
      if (stream.current.gen === gen) {
        stream.current.activitySpeaking = false;
        markSpokenEnd();
        if (stateRef.current.phase === 'listening') scheduleSpeakerReopen(SPEAKER_REOPEN_DELAY_MS);
      }
    }, live.current.lang, { speaker: live.current.speaker, onError: handleSpeakError });
  }, [handleSpeakError, markSpokenEnd, rememberSpoken, scheduleSpeakerReopen, silenceSpeakerMic, voice]);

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
          pollTimer = setTimeout(() => { void pollProgress(); }, CALL_PROGRESS_POLL_MS);
        }
      };
      if (pollAlive) {
        pollTimer = setTimeout(() => { void pollProgress(); }, CALL_PROGRESS_POLL_MS);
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
          const hadStreamLine = stateRef.current.streamLineId !== null;
          send({ type: 'reply', text: reply });
          if (!reply.trim() && !hadStreamLine && live.current.texts.emptyReply) {
            send({ type: 'note', message: live.current.texts.emptyReply });
          }
        }
      } catch (e) {
        stopPoll();
        if (!current()) return;
        const st = stream.current;
        if (st.activitySpeaking || st.speakingChunk) voice?.stopSpeaking();
        resetStream(gen);
        const fatal = isFatalCallError(e);
        if (fatal) {
          stopAudioStream();
          setAudioMode('none');
          dismissRing(callId).catch(() => {});
        }
        const again = isTurnTimeout(e) || (say === '' && isNotAdmitted(e)) ? 'collect' : isNotAdmitted(e) ? 'send' : null;
        send({ type: 'fail', message: describe(e, live.current.texts), fatal, again });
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
        spokenRef.current = { text: '', endedAt: 0 };
        if (running.current?.callId === next.callId) running.current.lineId ??= before.streamLineId;
        runTurn(next.callId, text.trim()).catch(() => {});
      }
    },
    [runTurn, send]
  );

  const bargeIn = useCallback(() => {
    if (stateRef.current.phase !== 'speaking') return;
    if (audioHandle.current) {
      audioHandle.current.bargeIn();
      send({ type: 'barge_in' });
      return;
    }
    stream.current.cut = true;
    stream.current.active = false;
    stream.current.queue = [];
    stream.current.speakingChunk = false;
    stream.current.activitySpeaking = false;
    markSpokenEnd();
    voice?.stopSpeaking();
    scheduleSpeakerReopen(BARGE_IN_REOPEN_DELAY_MS);
    send({ type: 'barge_in' });
  }, [markSpokenEnd, scheduleSpeakerReopen, send, voice]);

  /** Neither side can hear now: the phone may not, and the computer does not get the sound. Writing still works. */
  const cannotHear = useCallback(() => {
    setAudioMode('none');
    send({ type: 'typing', on: true });
    const msg = live.current.texts.phoneEarsOff;
    if (msg) send({ type: 'note', message: msg });
  }, [send, setAudioMode]);

  /** Desk hears and speaks in the call from now on. */
  const openAudio = useCallback(async (callId: string) => {
    const peer = callTransport.current;
    if (!peer?.openCallAudio) return;
    const gen = streamGen.current;
    const mine = () => streamGen.current === gen && stateRef.current.callId === callId;
    setAudioMode('connecting');
    const fallbackToLocal = (reason: 'reverb' | 'link') => {
      if (!mine() || audioModeRef.current === 'fallback') return;
      stopAudioStream();
      send({ type: 'voice_route', route: { engine: 'phone', reason: reason === 'reverb' ? 'reverb_missing' : 'weak_link' } });
      if (!phoneMayListen.current) return cannotHear();
      setAudioMode('fallback');
      const msg = reason === 'reverb'
        ? live.current.texts.fallbackNoReverb
        : live.current.texts.fallbackWeakLink;
      if (msg) send({ type: 'note', message: msg });
    };
    const handleEvent = (ev: CallAudioEvent) => {
      if (!mine()) return;
      switch (ev.kind) {
        case 'interim':
          send({ type: 'interim', text: ev.text });
          break;
        case 'final':
          send({ type: 'heard', text: ev.text, typed: true, fromStream: true });
          break;
        case 'activity':
          send({ type: 'progress', activity: ev.text, thinking: !!ev.text?.trim() });
          break;
        case 'reply':
          if (ev.final) {
            const hadStream = stateRef.current.streamLineId !== null;
            send({ type: 'reply', text: ev.text });
            if (!ev.text.trim() && !hadStream && live.current.texts.emptyReply) {
              send({ type: 'note', message: live.current.texts.emptyReply });
            }
          } else {
            send({ type: 'progress', text: ev.text, speaking: true });
          }
          break;
        case 'speaking':
          send({ type: 'speaking' });
          break;
        case 'listening':
          send({ type: 'spoken' });
          break;
        case 'barge_in':
          send({ type: 'barge_in' });
          break;
        case 'voice':
          send({ type: 'voice_route', route: { engine: ev.engine, reason: ev.reason, resetAt: ev.resetAt ?? null } });
          break;
        case 'error':
          if (ev.fatal) {
            stopAudioStream();
            setAudioMode('none');
            voice?.stopSpeaking();
            voice?.stopListening();
            dismissRing(callId).catch(() => {});
          }
          send({ type: 'fail', message: ev.message, fatal: ev.fatal });
          break;
        case 'fallback':
          fallbackToLocal(ev.reason === 'reverb_unavailable' || ev.reason === 'stt_unavailable' ? 'reverb' : 'link');
          break;
      }
    };
    try {
      const handle = await peer.openCallAudio!(callId, {
        speaker: live.current.speaker,
        phoneEars: phoneMayListen.current,
        onEvent: handleEvent,
        onLevel: (lvl, source) => {
          const curPhase = stateRef.current.phase;
          if (source === 'agent') {
            if (curPhase === 'thinking' && lvl > 0.04) {
              send({ type: 'speaking' });
              levels.current.forEach((l) => l(lvl));
            } else if (curPhase === 'speaking') {
              levels.current.forEach((l) => l(lvl));
            }
          } else if (curPhase === 'listening') {
            levels.current.forEach((l) => l(lvl));
          }
        },
      });
      if (!mine() || stateRef.current.phase === 'ended') {
        void handle.stop().catch(() => {});
        return;
      }
      audioHandle.current = handle;
      setAudioMode('live');
      if (stateRef.current.muted || !live.current.appActive) {
        handle.setMuted(true);
      }
    } catch (e) {
      const low = e instanceof Error ? e.message.toLowerCase() : '';
      fallbackToLocal(low.includes('unavailable') || low.includes('reverb') ? 'reverb' : 'link');
    }
  }, [cannotHear, send, setAudioMode, stopAudioStream]);

  const answer = useCallback((textOnly = false, opts?: { allowBotOpenai?: boolean }) => {
    const cur = stateRef.current;
    const ring = cur.ring;
    const canAnswer = cur.phase === 'ringing' || (cur.phase === 'ended' && cur.failure === 'openai_consent' && !!ring);
    if (!canAnswer) return;
    // This attempt belongs to the desktop it starts on and to no other attempt.
    const peer = live.current.transport;
    const attempt = ++attemptGen.current;
    warnedNoVoice.current = false;
    clearReopenTimer();
    setSpeakerCooldown(false);
    stopAudioStream();
    setAudioMode('none');
    callTransport.current = peer;
    if (ring) {
      rememberAction(ring.id, 'answer', ring.ts);
      dismissRing(ring.id).catch(() => {});
    }
    const mine = () => attemptGen.current === attempt;
    const voiceMissing = !textOnly && real && !voice && typeof peer.openCallAudio !== 'function';
    send({ type: 'answer' });
    if (textOnly || voiceMissing) send({ type: 'typing', on: true });
    (async () => {
      const ask = live.current.phoneEars;
      phoneMayListen.current = true;
      if (ask) {
        // Until the answer is known it may not.
        phoneMayListen.current = false;
        const may = await ask();
        if (!mine()) return;
        phoneMayListen.current = may;
      }
      if (voice && !textOnly) {
        const allowed = await voice.requestPermissions(phoneMayListen.current);
        if (!mine()) return; // hung up (or redialed) while the permission dialog was open
        if (!allowed) {
          send({ type: 'fail', message: live.current.texts.noPermission, failure: 'mic' });
          if (ring) peer.callEnd(ring.id).catch(() => {});
          return;
        }
      }
      try {
        if (opts?.allowBotOpenai && ring && typeof peer.callAllowBotOpenai === 'function') {
          await peer.callAllowBotOpenai(ring.id);
          if (!mine()) return;
        }
        const started = await peer.callStart({ incomingId: ring?.id ?? null });
        if (!mine()) {
          // An older attempt came back late: it owns nothing here, give the call back.
          peer.callEnd(started.callId).catch(() => {});
          return;
        }
        if (ring) dismissRing(ring.id).catch(() => {});
        const caps = started.can ?? [];
        const canStreamAudio = !textOnly && !voiceMissing && caps.includes('audio') && typeof peer.openCallAudio === 'function';
        const oldDeskForAudio = !textOnly && !voiceMissing && !caps.includes('audio') && !caps.includes('reverb_missing');
        if (canStreamAudio) setAudioMode('connecting');
        const next = send({
          type: 'connected',
          callId: started.callId,
          greeting: started.greeting,
          can: started.can,
          voiceNotice: oldDeskForAudio ? 'old_desk' : null,
        });
        if (next.callId !== started.callId) {
          setAudioMode('none');
          peer.callEnd(started.callId).catch(() => {});
          return;
        }
        if (voiceMissing && live.current.texts.noVoice) {
          send({ type: 'note', message: live.current.texts.noVoice });
          return;
        }
        if (canStreamAudio) {
          await openAudio(started.callId);
        } else if (!textOnly && !phoneMayListen.current) {
          cannotHear();
        } else if (!textOnly && !voiceMissing && caps.includes('reverb_missing') && !caps.includes('audio') && live.current.texts.fallbackNoReverb) {
          send({ type: 'note', message: live.current.texts.fallbackNoReverb });
        }
      } catch (e) {
        if (!mine()) return;
        setAudioMode('none');
        const code = e instanceof DeskRemoteError ? e.code : '';
        const openaiConsent = !!ring && isBotOpenaiConsentError(e);
        if (openaiConsent && ring) handledActions.current.delete(ring.id);
        send({
          type: 'fail',
          message: describe(e, live.current.texts),
          fatal: isFatalCallError(e),
          failure: openaiConsent ? 'openai_consent' : code === 'unreachable' || code === 'timeout' ? 'offline' : null,
        });
      }
    })().catch(() => {});
  }, [cannotHear, clearReopenTimer, openAudio, real, rememberAction, send, setAudioMode, stopAudioStream, voice]);

  const open = useCallback((textOnly = false) => {
    const phase = stateRef.current.phase;
    if (phase !== 'idle' && phase !== 'ended') return;
    send({ type: 'reset' });
    send({ type: 'ring', ring: null });
    answer(textOnly);
  }, [answer, send]);

  const decline = useCallback(() => {
    const cur = stateRef.current;
    if (cur.phase !== 'ringing' && !(cur.phase === 'ended' && cur.failure === 'openai_consent')) return;
    const ring = cur.ring;
    if (ring) {
      rememberAction(ring.id, 'decline', ring.ts);
      live.current.transport.callEnd(ring.id).catch(() => {});
      dismissRing(ring.id).catch(() => {});
    }
    send({ type: 'decline' });
  }, [rememberAction, send]);

  const end = useCallback(() => {
    const { callId, ring } = stateRef.current;
    const peer = callTransport.current ?? live.current.transport;
    turnGen.current++;
    attemptGen.current++;
    listenGenRef.current++;
    clearReopenTimer();
    setSpeakerCooldown(false);
    resetStream(turnGen.current);
    stopAudioStream();
    setAudioMode('none');
    voice?.stopSpeaking();
    voice?.stopListening();
    send({ type: 'end' });
    dismissRing(callId ?? ring?.id ?? '').catch(() => {});
    if (callId) peer.callEnd(callId).catch(() => {});
  }, [clearReopenTimer, resetStream, send, setAudioMode, stopAudioStream, voice]);

  // Native notification / DeskRingActivity / CallKit actions: one tap starts or declines the call directly.
  const answerIncomingDirect = useCallback((ringId: string) => {
    const cur = stateRef.current;
    if (cur.phase === 'ringing' && (!ringId || cur.ring?.id === ringId)) {
      if (cur.ring?.botOpenaiConsentNeeded) {
        // Never assume per-bot OpenAI consent from a generic lock-screen button; show the embedded choice once.
        handledActions.current.delete(cur.ring.id);
        return;
      }
      answer(false);
      return;
    }
    if (cur.phase !== 'idle' && cur.phase !== 'ended') return;
    if (ringId && !ringId.startsWith('bot-call-')) {
      const ring: PendingRing = {
        id: ringId,
        title: '',
        reason: '',
        project: null,
        initialPrompt: null,
      };
      if (cur.phase === 'ended') send({ type: 'reset' });
      send({ type: 'ring', ring });
      answer(false);
      return;
    }
    void live.current.transport.pendingCalls().then((rings) => {
      const fresh = ringId
        ? rings.find((r) => r.id === ringId)
        : rings.find((r) => !preHandledIds.current.has(r.id) && !seenRings.current.has(ringKey(r)));
      if (!fresh) {
        if (ringId) {
          // Fallback if pendingCalls already moved on: let callStart confirm or report ring gone.
          const fallbackRing: PendingRing = { id: ringId, title: '', reason: '', project: null, initialPrompt: null };
          if (stateRef.current.phase === 'ended') send({ type: 'reset' });
          send({ type: 'ring', ring: fallbackRing });
          answer(false);
        }
        return;
      }
      const nowState = stateRef.current;
      if (nowState.phase === 'ringing' && nowState.ring?.id === fresh.id) {
        if (!fresh.botOpenaiConsentNeeded) answer(false);
        return;
      }
      if (nowState.phase !== 'idle' && nowState.phase !== 'ended') return;
      rememberRing(seenRings.current, ringKey(fresh));
      if (nowState.phase === 'ended') send({ type: 'reset' });
      send({ type: 'ring', ring: fresh });
      if (fresh.botOpenaiConsentNeeded) {
        // Let the user explicitly pick "Answer & allow" or "Answer with computer voice" once for this bot.
        handledActions.current.delete(fresh.id);
        return;
      }
      answer(false);
    }).catch(() => {});
  }, [answer, send]);

  const handleNativeAction = useCallback((ev: CallActionEvent) => {
    const told = ev.id ?? '';
    if (!(own && told.startsWith(own)) && live.current.elsewhere?.(ev.action, told)) return;
    const ringId = own && told.startsWith(own) ? told.slice(own.length) : told;
    if (ev.action === 'end') {
      const cur = stateRef.current;
      if (cur.phase === 'connecting' || cur.phase === 'listening' || cur.phase === 'thinking' || cur.phase === 'speaking') {
        if (!ringId || cur.callId === ringId || cur.ring?.id === ringId) end();
      }
      return;
    }
    if (ev.action === 'answer') {
      const cur = stateRef.current;
      const curTs = cur.ring?.id === ringId ? cur.ring.ts : undefined;
      const prev = ringId ? handledActions.current.get(ringId) : undefined;
      if (prev?.action === 'answer' && (curTs === undefined || prev.ts === undefined || prev.ts === curTs)) return;
      if (ringId && (cur.callId === ringId || (cur.ring?.id === ringId && cur.phase !== 'ringing' && cur.phase !== 'idle'))) {
        return;
      }
      if (ringId) {
        rememberAction(ringId, 'answer', curTs);
        if (cur.ring?.id !== ringId) rememberRing(preHandledIds.current, ringId);
      }
      dismissRing(ringId).catch(() => {});
      answerIncomingDirect(ringId);
      return;
    }
    if (ev.action === 'decline') {
      const cur = stateRef.current;
      const curTs = cur.ring?.id === ringId ? cur.ring.ts : undefined;
      const prev = ringId ? handledActions.current.get(ringId) : undefined;
      // Never let a stray or duplicate decline hang up an already answered call.
      if (prev?.action === 'answer' && (curTs === undefined || prev.ts === undefined || prev.ts === curTs)) return;
      if (prev?.action === 'decline' && (curTs === undefined || prev.ts === undefined || prev.ts === curTs)) return;
      if (ringId) {
        rememberAction(ringId, 'decline', curTs);
        if (cur.ring?.id !== ringId) rememberRing(preHandledIds.current, ringId);
      }
      dismissRing(ringId).catch(() => {});
      if (cur.phase === 'ringing' && (!ringId || cur.ring?.id === ringId)) {
        decline();
      } else if (ringId) {
        live.current.transport.callEnd(ringId).catch(() => {});
      }
    }
  }, [answerIncomingDirect, decline, dismissRing, end, own, rememberAction]);

  useEffect(() => {
    if (!real) return;
    const answerLabel = texts.answerLabel ?? 'Odbierz';
    const declineLabel = texts.declineLabel ?? 'Odrzuć';
    void registerIncomingCallNotificationCategory({ answer: answerLabel, decline: declineLabel });
  }, [real, texts.answerLabel, texts.declineLabel]);

  useEffect(() => {
    if (!real) return;
    const alerts = loadCallAlerts();
    const subNative = alerts?.addListener?.('onCallAction', (payload: CallActionEvent) => {
      if (payload && typeof payload.action === 'string') {
        void alerts.consumeCallAction?.().catch(() => {});
        handleNativeAction(payload);
      }
    });
    const subNotif = subscribeToCallNotificationResponses((ev) => {
      if (ev.action === 'open') {
        if (!ev.ringId.startsWith(own) && live.current.elsewhere?.('open', ev.ringId)) return;
        dismissIncomingCallNotification(ev.ringId).catch(() => {});
      } else {
        handleNativeAction({ action: ev.action, id: ev.ringId });
      }
    });
    return () => {
      subNative?.remove();
      subNotif();
    };
  }, [real, handleNativeAction]);

  useEffect(() => {
    if (!real || !appActive) return;
    const alerts = loadCallAlerts();
    if (!alerts?.consumeCallAction) return;
    let alive = true;
    void Promise.resolve(alerts.consumeCallAction())
      .then((pending) => {
        if (alive && pending && typeof pending.action === 'string') handleNativeAction(pending);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [real, appActive, handleNativeAction]);

  // Another desktop took over (paired again): the call with the old one ends, on the old one,
  // and nothing of it (ring, call id, pending speech) carries over.
  useEffect(() => {
    return () => {
      const { callId, ring, phase: was } = stateRef.current;
      attemptGen.current++;
      turnGen.current++;
      listenGenRef.current++;
      clearReopenTimer();
      callTransport.current = null;
      seenRings.current.clear();
      handledActions.current.clear();
      preHandledIds.current.clear();
      stopAudioStream();
      setAudioMode('none');
      if (was === 'idle') return;
      if (callId && was !== 'ended') transport.callEnd(callId).catch(() => {});
      if (callId || ring) dismissRing(callId ?? ring?.id ?? '').catch(() => {});
      voice?.stopSpeaking();
      voice?.stopListening();
      send({ type: 'reset' });
    };
  }, [transport, voice, send, setAudioMode, stopAudioStream, clearReopenTimer]);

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
      listenGenRef.current++;
      clearReopenTimer();
      setSpeakerCooldown(false);
      stopAudioStream();
      setAudioMode('none');
      voice?.stopSpeaking();
      voice?.stopListening();
      send({ type: 'typing', on: true });
      return;
    }
    if (!phoneMayListen.current && !canStream(stateRef.current, callTransport.current)) return cannotHear();
    const attempt = attemptGen.current;
    (async () => {
      const allowed = voice ? await voice.requestPermissions(phoneMayListen.current) : true;
      if (attemptGen.current !== attempt) return;
      if (allowed) send({ type: 'typing', on: false });
      else send({ type: 'note', message: live.current.texts.noPermission });
    })().catch(() => {});
  }, [cannotHear, clearReopenTimer, send, setAudioMode, stopAudioStream, voice]);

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
    // App is open and showing the in-app ring screen: dismiss any background notification / full-screen ring prompt.
    dismissRing(state.ring.id).catch(() => {});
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
        if (cur.phase === 'ended' && cur.failure === 'openai_consent' && cur.ring) {
          if (!rings.some((r) => r.id === cur.ring!.id)) {
            dismissRing(cur.ring.id).catch(() => {});
            send({ type: 'ring_gone', id: cur.ring.id });
          }
        } else if (cur.phase === 'idle' || cur.phase === 'ended') {
          for (const r of rings) {
            if (preHandledIds.current.delete(r.id)) {
              rememberRing(seenRings.current, ringKey(r));
            }
          }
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
              botOpenaiConsentNeeded: fresh.botOpenaiConsentNeeded,
              botWordsNeedOpenai: fresh.botWordsNeedOpenai,
            };
            if (cur.phase === 'ended') send({ type: 'reset' });
            send({ type: 'ring', ring });
            const l = live.current;
            if (!l.appActive && l.notificationsEnabled && !(await l.quiet?.())) {
              presentIncomingCallNotification({
                id: `${own}${ring.id}`,
                // The name of the computer stands first: on a locked phone it says who may be answered.
                title: l.name || l.texts.ringTitle(ring),
                body: l.name ? [l.texts.ringTitle(ring), ring.reason].filter(Boolean).join('. ') : ring.reason,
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
          dismissRing(cur.ring.id).catch(() => {});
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

  // Call clock & native call audio routing (earpiece/headset/Bluetooth vs loudspeaker).
  const isLive = phase === 'listening' || phase === 'thinking' || phase === 'speaking';
  useEffect(() => {
    if (!isLive) return;
    const id = setInterval(() => send({ type: 'tick' }), 1000);
    return () => clearInterval(id);
  }, [isLive, send]);
  useEffect(() => {
    if (audioMode !== 'live') return;
    audioHandle.current?.setSpeaker(speaker);
  }, [audioMode, speaker]);
  useEffect(() => {
    if (audioMode !== 'live') return;
    audioHandle.current?.setMuted(state.muted || !appActive);
  }, [audioMode, state.muted, appActive]);
  useEffect(() => {
    if (Platform.OS !== 'android') {
      setEffectiveLoudspeaker(speaker);
      return;
    }
    if (!real || !isLive || audioMode === 'live' || audioMode === 'connecting') return;
    let alive = true;
    // Start conservatively with loudspeaker rules until native confirms earpiece/headset/Bluetooth.
    setEffectiveLoudspeaker(true);
    const alerts = loadCallAlerts();
    if (!alerts?.setCallAudioRoute) return;
    const applyResult = (res: CallAudioRouteResult | void) => {
      if (!alive) return;
      if (res && typeof res === 'object' && typeof res.loudspeaker === 'boolean') {
        setEffectiveLoudspeaker(res.loudspeaker);
      } else {
        setEffectiveLoudspeaker(true);
      }
    };
    const sub = alerts.addListener?.('onCallAudioRouteChanged', (ev: CallAudioRouteResult) => {
      applyResult(ev);
    });
    void Promise.resolve(alerts.setCallAudioRoute(true, speaker))
      .then(applyResult)
      .catch(() => {
        if (alive) setEffectiveLoudspeaker(true);
      });
    return () => {
      alive = false;
      sub?.remove();
    };
  }, [real, isLive, speaker, audioMode, appActive, setEffectiveLoudspeaker]);
  useEffect(() => {
    if (Platform.OS !== 'android' || !real || !isLive) return;
    return () => {
      void loadCallAlerts()?.setCallAudioRoute?.(false, false).catch(() => {});
    };
  }, [real, isLive]);

  // On loudspeaker without hardware AEC (or whenever Android could not verify an earpiece/headset
  // route), close the mic while Desk thinks/speaks and during the brief post-TTS acoustic decay
  // (`speakerCooldown`), so Desk can never hear or answer itself. Interrupting on loudspeaker uses
  // the tap-to-stop button on CallScreen. On a verified earpiece/headset (`!effectiveLoudspeaker`),
  // keep the mic open continuously so Android does not beep between turns.
  // Dormant while the continuous binary audio stream owns the microphone with hardware AEC.
  const audioOwnsVoice = audioMode === 'connecting' || audioMode === 'live';
  const canListenInPhase = effectiveLoudspeaker ? (phase === 'listening' && !speakerCooldown) : isLive;
  // After writing, the phone listens by itself. When it may not, the computer has to get the sound again.
  const wantStream = isLive && phase === 'listening' && !phoneMayListen.current && audioMode === 'none' && !state.typing && canStream(state, callTransport.current);
  useEffect(() => {
    if (wantStream && stateRef.current.callId) void openAudio(stateRef.current.callId);
  }, [wantStream, openAudio]);
  const wantListen = real && !!voice && phoneMayListen.current && !audioOwnsVoice && !state.typing && canListenInPhase && !state.muted && appActive;
  useEffect(() => {
    if (!wantListen || !voice) return;
    let stopped = false;
    const myGen = ++listenGenRef.current;
    const isStale = () => stopped || myGen !== listenGenRef.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pauseTimer: ReturnType<typeof setTimeout> | undefined;
    let errors = 0;
    let lastInterim = '';
    let gotFinal = false;
    let heardWhileSpeaking = false;
    const clearPause = () => {
      if (pauseTimer !== undefined) {
        clearTimeout(pauseTimer);
        pauseTimer = undefined;
      }
    };
    const cleanSpeech = (text: string): string => {
      const spoken = spokenRef.current;
      if (!spoken.text) return text.trim();
      const speaking = stateRef.current.phase === 'speaking';
      const inPostWindow = !speaking && spoken.endedAt > 0 && Date.now() - spoken.endedAt < POST_SPEECH_ECHO_MS;
      if (!speaking && !inPostWindow) return text.trim();
      return stripSelfEcho(text, spoken.text, { speaking, startedWhileSpeaking: heardWhileSpeaking });
    };
    const begin = () => {
      if (isStale()) return;
      clearPause();
      lastInterim = '';
      gotFinal = false;
      heardWhileSpeaking = false;
      voice.listen(
        {
          onInterim: (text) => {
            if (isStale()) return;
            errors = 0;
            if (stateRef.current.phase === 'thinking') return;
            if (effectiveLoudspeakerRef.current && stateRef.current.phase !== 'listening') return;
            if (stateRef.current.phase === 'speaking') heardWhileSpeaking = true;
            const clean = cleanSpeech(text);
            if (!clean) return;
            if (stateRef.current.phase === 'speaking' && clean.length >= 4) bargeIn();
            lastInterim = clean;
            send({ type: 'interim', text: clean });
            clearPause();
            if (voice.finishListening && !voice.continuousListening && lastInterim.length > 0) {
              pauseTimer = setTimeout(() => {
                pauseTimer = undefined;
                if (!isStale()) voice.finishListening?.();
              }, END_OF_SPEECH_PAUSE_MS);
            }
          },
          onLevel: (level) => {
            if (isStale()) return;
            levels.current.forEach((listener) => listener(level));
          },
          onFinal: (text) => {
            if (isStale()) return;
            clearPause();
            errors = 0;
            gotFinal = true;
            lastInterim = '';
            if (stateRef.current.phase === 'thinking') {
              heardWhileSpeaking = false;
              return;
            }
            if (effectiveLoudspeakerRef.current && stateRef.current.phase !== 'listening') {
              heardWhileSpeaking = false;
              return;
            }
            const clean = cleanSpeech(text);
            heardWhileSpeaking = false;
            if (!clean) {
              if (stateRef.current.heard) send({ type: 'interim', text: '' });
              return;
            }
            if (stateRef.current.phase === 'speaking') bargeIn();
            submit(clean);
          },
          onError: (code, message) => {
            if (isStale()) return;
            clearPause();
            const t = live.current.texts;
            if (code === 'not-allowed' || code === 'service-not-allowed') {
              stopped = true;
              lastInterim = '';
              send({ type: 'typing', on: true });
              send({ type: 'note', message: t.noPermission });
              return;
            }
            if (code === 'language-not-supported') {
              stopped = true;
              lastInterim = '';
              send({ type: 'typing', on: true });
              send({ type: 'note', message: t.voiceUnsupported || t.voiceError || message });
              return;
            }
            if (code === 'no-speech' || code === 'aborted' || code === 'busy' || code === 'speech-timeout') return;
            lastInterim = '';
            errors += 1;
            if (code === 'audio-capture') {
              send({ type: 'note', message: t.micBusy || t.voiceError || message });
            } else if (code === 'network' && errors >= 2) {
              send({ type: 'note', message: t.voiceNetwork || t.voiceError || message });
            } else if (errors >= 2) {
              send({ type: 'note', message: t.voiceError || message });
            }
          },
          onEnd: () => {
            clearPause();
            if (isStale()) return;
            const pending = !gotFinal ? lastInterim : '';
            const wasSpeaking = heardWhileSpeaking;
            lastInterim = '';
            gotFinal = false;
            heardWhileSpeaking = false;
            // Some OS recognizers (Android `ERROR_NO_MATCH` / `nomatch`, iOS `stop()` after silence)
            // emit partial text and end without `isFinal`. Submit that text instead of leaving it stuck on screen.
            if (pending && stateRef.current.phase === 'listening' && !stateRef.current.muted && !stateRef.current.typing) {
              const spoken = spokenRef.current;
              const inPostWindow = !!spoken.text && spoken.endedAt > 0 && Date.now() - spoken.endedAt < POST_SPEECH_ECHO_MS;
              const clean = inPostWindow
                ? stripSelfEcho(pending, spoken.text, { speaking: false, startedWhileSpeaking: wasSpeaking })
                : pending.trim();
              if (clean) {
                submit(clean);
                return;
              }
              send({ type: 'interim', text: '' });
            } else if (stateRef.current.heard) {
              send({ type: 'interim', text: '' });
            }
            timer = setTimeout(begin, Math.min(5000, 250 * 2 ** Math.min(errors, 5)));
          },
        },
        { speaker: live.current.speaker, lang: live.current.lang }
      );
    };
    begin();
    return () => {
      stopped = true;
      listenGenRef.current++;
      clearPause();
      if (timer) clearTimeout(timer);
      voice.stopListening();
    };
  }, [wantListen, voice, speaker, lang, bargeIn, submit, send]);

  // The agent's reply, spoken sentence by sentence; leaving the phase silences it.
  // When streaming TTS or the continuous binary audio stream (Reverb-TTS) owns the call, OS TTS stays off.
  const lastAgentLine = state.lines.filter((l) => l.who === 'a').at(-1)?.id ?? '';
  useEffect(() => {
    if (phase !== 'speaking') return;
    if (audioOwnsVoice || stream.current.active) return;
    const text = stateRef.current.lines.at(-1)?.text ?? '';
    if (!voice || stateRef.current.typing) {
      send({ type: 'spoken' });
      return;
    }
    const chunks = splitSentences(text);
    silenceSpeakerMic();
    rememberSpoken(chunks);
    voice.speak(chunks, () => {
      markSpokenEnd();
      scheduleSpeakerReopen(SPEAKER_REOPEN_DELAY_MS);
      send({ type: 'spoken' });
    }, live.current.lang, { speaker: live.current.speaker, onError: handleSpeakError });
    return () => {
      markSpokenEnd();
      voice.stopSpeaking();
    };
  }, [phase, lastAgentLine, audioOwnsVoice, handleSpeakError, markSpokenEnd, rememberSpoken, scheduleSpeakerReopen, send, silenceSpeakerMic, voice]);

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

  return { real, state, open, answer, decline, end, close, toggleMute, setTyping, tryAgain, dismissProblem, onLevel, bargeIn, submitText, act: handleNativeAction };
}
