import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { isMac } from "@/lib/platform";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { computerPolicy, syncComputerPolicy } from "@/lib/computerPolicy";
import { useNavigate } from "@tanstack/react-router";
import type { ScreenCapture } from "@desk2/protocol";
import type { DictationAct } from "@desk2/ui";
import { api, isTauriRuntime } from "@/lib/api";
import { computer, ComputerVoice } from "@/lib/computer";
import { FnQuestion } from "@/lib/fnQuestion";
import { Dictation, holdState, type HoldState } from "@/lib/dictation";
import { copyText } from "@/lib/clipboard";
import { LiveMic } from "@/lib/liveMic";
import { micLease } from "@/lib/micLease";
import { isPasswordInput } from "@/lib/passwords";
import { LiveAsk } from "@/lib/liveAsk";
import { spokenAnswer } from "@/lib/spokenAnswer";
import { LiveBlocked, LiveSession, LiveTaken, type LiveDeps, type LiveOptions, type LiveState, type StopReason } from "@/lib/liveSession";
import { liveFixtureAsk } from "@/lib/liveFixture";
import { addHistory, fnThreadOptions, isInDisplay, liveThreadOptions, LIVE_PERMISSION, loadHistory, exactPoint, toScreenPoint, type LiveAction, type LiveHistoryEntry } from "@/lib/screenLive";
import { showVoice } from "@/lib/keptChats";
import { SCREEN_ROUTE } from "@/lib/nav";
import { useDeskLocked } from "@/components/lockContext";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { consumeDictatedEdit, rememberDictatedField } from "@/lib/dictationWords";
import { parseOwnerShell } from "@/lib/ownerShell";
import { useChatsCore } from "./chats";
import { useDesk } from "./deskContext";
import {
  CLICK_MODEL_OPTIONS,
  clickApprovalToSave,
  getClickApprovalMode,
  adoptDictationProvider,
  getAfterDictation,
  getDictationProvider,
  rememberAsking,
  rememberInstalledAgents,
  rememberLocalClickModel,
  getGlobalDictationEnabled,
  ttsEngineToSave,
  useVoiceDefaults,
} from "@/lib/voiceDefaults";

function insertIntoActiveDeskInput(text: string): boolean {
  const active = document.activeElement as HTMLElement | null;
  if (!active) return false;
  if (active instanceof HTMLTextAreaElement && active.classList.contains("xterm-helper-textarea")) {
    document.execCommand("insertText", false, text);
    return true;
  }
  if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
    if (active.disabled || active.readOnly || isPasswordInput(active)) return false;
    const start = active.selectionStart ?? active.value.length;
    const end = active.selectionEnd ?? active.value.length;
    const before = active.value.slice(0, start);
    const after = active.value.slice(end);
    const needsSpace = before.length > 0 && !/\s$/.test(before) && !/^\s/.test(text);
    const inserted = (needsSpace ? " " : "") + text.trimStart();
    const next = before + inserted + after;
    const proto = active instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(active, next);
    else active.value = next;
    const cursor = before.length + inserted.length;
    try {
      active.setSelectionRange(cursor, cursor);
    } catch {
      /* ignore non-text input types */
    }
    active.dispatchEvent(new Event("input", { bubbles: true }));
    rememberDictatedField(active, text, next);
    return true;
  }
  if (active.isContentEditable) {
    document.execCommand("insertText", false, text);
    rememberDictatedField(active, text);
    return true;
  }
  return false;
}

/** Where the words of a dictation go while Desk itself is in front. */
function dictateIntoDesk(text: string): "typed" | "password" | "none" {
  // On Linux with Wayland Desk cannot tell that another window is in front.
  if (!isMac() && !document.hasFocus()) return "none";
  if (isPasswordInput(document.activeElement)) return "password";
  return insertIntoActiveDeskInput(text) ? "typed" : "none";
}

/** Enter in the field of Desk, as if the person had pressed it. */
function enterInDesk(): void {
  // The field is drawn with the new words first.
  window.setTimeout(() => {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement) || isPasswordInput(el)) return;
    const key = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true });
    if (el.dispatchEvent(key) && el instanceof HTMLInputElement) el.form?.requestSubmit();
  }, 60);
}

/** The core did not click because the pointer moved under it (`taken` in screen/input.rs, in both languages). */
const isMouseMoved = (e: unknown) => /Mysz się poruszyła|The mouse moved/.test(String(e instanceof Error ? e.message : e));

const FN_KEY = "desk2.live.fnOn";
const store = () => (typeof localStorage === "undefined" ? null : localStorage);

export interface LiveStartOptions extends Pick<LiveOptions, "ask" | "takeover" | "draw"> {
  /** Listens from the start (the default). The bar opens the microphone itself, when the person wants it. */
  mic?: boolean;
}

export type FnHoldState = HoldState;

export interface ScreenLiveValue {
  state: LiveState;
  history: LiveHistoryEntry[];
  /** True in the browser: scripted agent, nothing touches the screen. */
  fixture: boolean;
  fnOn: boolean;
  /** Fn (or the shortcut) is held and Desk is looking and listening. */
  fnHold: boolean;
  /** Active held-Fn / global dictation state (listening or recognizing), shown across the system and window. */
  fnState: FnHoldState | null;
  /** The person muted the microphone for this session. */
  muted: boolean;
  setFnOn(on: boolean): void;
  setMuted(muted: boolean): void;
  updateOptions(patch: Partial<Pick<LiveOptions, "ask" | "takeover" | "draw">>): void;
  start(o: LiveStartOptions): void;
  /** `quiet`: without a message, when the person has just ended it in another place. */
  stop(quiet?: boolean): void;
  /** What the person wrote or said. */
  say(text: string): void;
  /** For the bar, which shows and steers the same session outside of React; `start` and `stop` above are the only ones. */
  session: Omit<LiveSession, "start" | "stop">;
  mic: LiveMic;
  /** `muted` as it is now; the one above changes only with the next drawing. */
  isMuted(): boolean;
  pause(): void;
  resume(): void;
  allow(always: boolean, frame?: string): void;
  deny(frame?: string): void;
  /** A button of the overlay of the dictation. */
  dictationAct(act: DictationAct): void;
  /** Takes back what was heard and waits for its turn. */
  forget(): void;
  /** Browser fixtures only. */
  holdFn(down: boolean): void;
}

const Ctx = createContext<ScreenLiveValue | null>(null);

/** Ekran na żywo and the hold-Fn question, app-wide: they must keep running when the person leaves Głos. */
export function LiveProvider({ children }: { children: React.ReactNode }) {
  const { store: chats } = useChatsCore();
  const { layout, agents, updateLayout } = useDesk();
  const toast = useToast();
  const tr = useTr();
  const computerVoice = useMemo(() => new ComputerVoice(computer.request), []);
  const navigate = useNavigate();
  const locked = useDeskLocked();
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const threadRef = useRef<string | null>(null);
  const sessionGenRef = useRef(0);
  const mutedRef = useRef(false);
  const [muted, setMutedState] = React.useState(false);
  const fixture = !isTauriRuntime();
  const qc = useQueryClient();
  const shortcut = useQuery({ queryKey: ["voice-shortcut"], queryFn: api.voiceShortcut, retry: false, enabled: !fixture });
  const grounderStatus = useQuery({
    queryKey: ["local-grounder"],
    queryFn: () => api.localGrounderStatus(),
    staleTime: 12_000,
    retry: false,
    enabled: !fixture && typeof api.localGrounderStatus === "function",
  });
  useEffect(() => rememberLocalClickModel(grounderStatus.data), [grounderStatus.data]);

  // Stage 2: observe user corrections of dictated text inside Desk fields and offer a discreet Undo toast.
  useEffect(() => {
    const checkTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement) || isPasswordInput(target)) return;
      const edit = consumeDictatedEdit(target);
      if (!edit) return;
      const isShell = parseOwnerShell(edit.edited).kind === "shell";
      void api
        .dictationWordsObserveEdit(edit.dictated, edit.edited, false, isShell)
        .then((outcome) => {
          for (const entry of outcome.learned) {
            const from = entry.heard || entry.word;
            const label = tr("Zapamiętano: {heard} → {word}")
              .replace("{heard}", from)
              .replace("{word}", entry.word);
            toast(label, tr("Cofnij"), () => {
              void api
                .dictationWordsDelete(entry.id, true)
                .then(() => {
                  toast(
                    tr("Cofnięto i zablokowano: {heard} → {word}")
                      .replace("{heard}", from)
                      .replace("{word}", entry.word),
                  );
                })
                .catch(() => {});
            });
          }
        })
        .catch(() => {});
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        checkTarget(e.target);
      }
    };
    const onFocusOut = (e: FocusEvent) => {
      checkTarget(e.target);
    };

    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focusout", onFocusOut, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("focusout", onFocusOut, true);
    };
  }, [toast, tr]);
  const [previewFnOn, setFnOnState] = React.useState(() => store()?.getItem(FN_KEY) !== "0");
  const fnOn = fixture ? previewFnOn : shortcut.data?.active === "Fn";
  const [fnHold, setFnHold] = React.useState(false);
  const [fnState, setFnStateRaw] = React.useState<FnHoldState | null>(null);
  const fnStateRef = useRef<FnHoldState | null>(null);
  const activeHoldIdRef = useRef<number | null>(null);
  /** The held key, as the core names it. */
  const holdKeyRef = useRef("Fn");
  holdKeyRef.current = shortcut.data?.active ?? "Fn";
  const setFnState = useCallback((next: FnHoldState | null) => {
    fnStateRef.current = next;
    setFnStateRaw(next);
  }, []);
  const dictation = useMemo(
    () =>
      new Dictation({
        insert: (text, enter) => api.screenDictateInsert(text, enter),
        deskField: dictateIntoDesk,
        deskEnter: enterInDesk,
        copy: copyText,
        options: getAfterDictation,
        typesWhileHeld: isMac,
        show: (next) => {
          setFnState(next);
          setFnHold(next?.phase === "starting" || next?.phase === "listening");
        },
        now: Date.now,
        setTimer: (fn, ms) => window.setTimeout(fn, ms),
        clearTimer: (timer) => window.clearTimeout(timer as number),
      }),
    [setFnState],
  );
  const dictationAct = useCallback(
    (act: DictationAct) => {
      if (act === "close") return dictation.hide();
      if (act !== "retry") return void api.voiceOpenMicSettings(act === "sound").catch((e) => dictation.error(String(e)));
      dictation.retry();
      void api.voiceRetryLast().catch((e) => dictation.error(String(e)));
    },
    [dictation],
  );
  const clearFnHoldState = useCallback(
    (dropHoldFlag = true) => {
      dictation.drop();
      activeHoldIdRef.current = null;
      setFnState(null);
      if (dropHoldFlag) setFnHold(false);
    },
    [dictation, setFnState],
  );
  const [history, setHistory] = React.useState<LiveHistoryEntry[]>(() => loadHistory(store()));
  const fnOnRef = useRef(fnOn);
  fnOnRef.current = fnOn;
  const fnQuestion = useRef<FnQuestion | null>(null);
  const chatDir = useRef("/tmp/desk-chat");
  useEffect(() => {
    void api.chatDir().then((d) => (chatDir.current = d)).catch(() => {});
  }, []);
  useEffect(() => {
    if (!fnOn) {
      fnQuestion.current?.drop();
      if (fnStateRef.current?.kind === "question") clearFnHoldState(true);
      else if (!dictation.toggled) setFnHold(false);
    }
  }, [fnOn, clearFnHoldState, dictation]);

  const session = useMemo(() => {
    const talk = new LiveAsk(chats);
    const ask: LiveDeps["ask"] = async (prompt, imagePath, shouldProceed, heard) => {
      if (fixture) return liveFixtureAsk(prompt);
      if (lockedRef.current) throw new Error("Sesja została zatrzymana");
      if (shouldProceed && !shouldProceed()) return "";
      // Made when the session started; anew after somebody has closed it.
      if (!threadRef.current || !chats.get(threadRef.current)) threadRef.current = chats.create(liveThreadOptions(chatDir.current));
      const id = threadRef.current;
      const myGen = sessionGenRef.current;
      const alive = () => sessionGenRef.current === myGen && threadRef.current === id && !lockedRef.current;
      // A thread's mode can be changed elsewhere: the live chat never runs stronger than read.
      if (chats.get(id)?.meta.perm !== LIVE_PERMISSION) chats.configure(id, { perm: LIVE_PERMISSION });
      if (chats.get(id)?.meta.perm !== LIVE_PERMISSION) throw new Error("Rozmowa na żywo musi działać w trybie tylko do odczytu");
      if (!alive()) throw new Error("Sesja została zatrzymana");
      if (shouldProceed && !shouldProceed()) return "";
      return talk.ask(id, { prompt, images: imagePath ? [imagePath] : [], alive, wanted: () => !shouldProceed || shouldProceed(), heard });
    };
    const touch = async (a: LiveAction, shot: ScreenCapture, window: number | null) => {
      if (a.type === "click" || a.type === "move") {
        const p = toScreenPoint(a, shot);
        if (!isInDisplay(p, shot)) throw new Error("Punkt poza ekranem");
        if (a.type === "click") await api.screenClick(p.x, p.y, a.button, a.double, window);
        else await api.screenMove(p.x, p.y);
      } else if (a.type === "type") await api.screenType(a.text);
      else if (a.type === "key") await api.screenKey(a.key);
      else if (a.type === "open") return api.screenOpenApp(a.app);
      else if (a.type === "scroll") {
        const at = a.at && toScreenPoint(a.at, shot);
        const by = a.way === "down" || a.way === "right" ? a.pages : -a.pages;
        const halt = await api.screenScroll(at, a.way === "down" || a.way === "up" ? { right: 0, down: by } : { right: by, down: 0 });
        if (halt === "taken") throw new LiveTaken("Mysz się poruszyła, więc przewijanie stanęło.");
        if (halt) throw new Error("Przewijanie przerwano.");
      }
    };
    /** Without its permission the same thing would only fail again and again. */
    const because = async (e: unknown, needs: "screenRecording" | "accessibility") => {
      const allowed = await api.screenPermissions().then((p) => p[needs], () => true);
      return allowed ? e : new LiveBlocked(String(e instanceof Error ? e.message : e));
    };
    const exec: LiveDeps["exec"] = async (a, shot, shouldProceed, agreed) => {
      if (lockedRef.current || (shouldProceed && !shouldProceed())) throw new Error("Akcja przerwana");
      try {
        return await touch(a, shot, agreed?.id ?? null);
      } catch (e) {
        if (e instanceof LiveTaken) throw e;
        if (a.type === "click" && isMouseMoved(e)) throw new LiveTaken(String(e instanceof Error ? e.message : e));
        // Opening an application needs no permission.
        throw a.type === "open" ? e : await because(e, "accessibility");
      }
    };
    const capture: LiveDeps["capture"] = async () => {
      try {
        return await api.screenCapture();
      } catch (e) {
        throw await because(e, "screenRecording");
      }
    };
    const risk: LiveDeps["risk"] = async (a, shot) => {
      if (fixture) return null;
      if (a.type === "click") {
        const p = toScreenPoint(a, shot);
        return api.screenRisk({ type: "click", x: p.x, y: p.y, button: a.button, double: a.double });
      }
      if (a.type === "type") return api.screenRisk({ type: "type", text: a.text });
      return a.type === "key" ? api.screenRisk({ type: "key", key: a.key }) : null;
    };
    const deps: LiveDeps = {
      capture,
      blind: async () => {
        if (isMac()) return false;
        const { platform = "macos", screenRecording } = await api.screenPermissions();
        return platform !== "macos" && !screenRecording;
      },
      exec,
      activity: api.screenActivity,
      target: () => api.screenFront().catch(() => null),
      under: async (click, shot) => {
        const { x, y } = toScreenPoint(click, shot);
        return api.screenWindowAt(x, y);
      },
      rules: fixture ? undefined : { plan: api.screenQuickPlan, run: api.screenQuickRun },
      look: fixture ? undefined : api.screenQuickLook,
      pageMatches: fixture ? undefined : api.screenQuickPageMatches,
      risk,
      ask,
      hand: {
        place: api.screenWindowBox,
        under: (points, shot, window) => api.screenUnder(points.map((p) => exactPoint(p, shot)), window),
        stroke: async (points, shot, from, window, place) => {
          try {
            return await api.screenDraw(points.map((p) => exactPoint(p, shot)), from, window, place);
          } catch (e) {
            throw await because(e, "accessibility");
          }
        },
      },
      interrupt: () => talk.interrupt(),
      guard: api.liveGuard,
      every: (ms, fn) => {
        const t = window.setInterval(fn, ms);
        return () => window.clearInterval(t);
      },
      now: Date.now,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      settle: () => new Promise((r) => setTimeout(r, 600)),
      save: (entry) => setHistory(addHistory(store(), entry)),
    };
    return new LiveSession(deps);
  }, [chats, fixture]);

  const state = useSyncExternalStore(session.subscribe, session.getState);

  // Without the bar of macOS a question stands only in Desk's window, which may lie under the program it is about.
  const asking = !fixture && !isMac() && !!state.consent;
  useEffect(() => {
    if (!asking) return;
    void navigate({ to: SCREEN_ROUTE.glos });
    void api.showDesk().catch(() => {});
  }, [asking, navigate]);

  const mic = useMemo(
    () =>
      new LiveMic({
        start: (local) => api.voiceStart({ language: "pl-PL", owner: "live", provider: local ? "local" : getDictationProvider() }),
        stop: (captureId) => api.voiceStop({ owner: "live", captureId: captureId ?? undefined }),
        lease: micLease,
        endsOnStop: () => getDictationProvider() !== "local",
      }),
    [],
  );
  const hear = useCallback(
    (text: string, from: number | null = Date.now()) => {
      if (!session.active || mutedRef.current) return;
      // Here a question is answered with its buttons; a spoken no still holds, and a no with something to do instead
      // goes to the agent. An answer begun before the question (or with unknown start) is ignored; a new command goes to the queue.
      const { consent } = session.getState();
      const answer = consent ? spokenAnswer(text, consent.text, "Kliknij", "Odrzuć") : null;
      const late = consent?.at !== undefined && (from === null || from < consent.at);
      if (consent && answer) {
        if (late) return answer === "instead" ? session.say(text) : undefined; // "nie, w Brave" approves nothing and must not get lost
        if (answer === "no" || answer === "instead") session.deny(consent.frame);
        if (answer === "instead") session.say(text);
        return;
      }
      session.say(text);
    },
    [session],
  );

  const finish = useCallback(
    (reason: StopReason, quiet = false) => {
      sessionGenRef.current++;
      session.stop(reason);
      if (reason === "locked") {
        fnQuestion.current?.drop();
        clearFnHoldState(true);
      }
      const id = threadRef.current;
      threadRef.current = null;
      if (id) void chats.close(id);
      mic.close();
      if (quiet) return;
      toast(reason === "locked" ? "Desk zablokowany. Sesja na żywo zatrzymana." : "Agent zatrzymany. Nie ma już dostępu do ekranu ani mikrofonu.");
    },
    [chats, mic, session, toast, clearFnHoldState],
  );

  // A session that stops by itself (error, 200 actions) cleans up like Stop does.
  const reported = useRef<LiveState["stopReason"]>(null);
  useEffect(() => {
    if (state.phase === "idle" && state.stopReason && (state.stopReason === "limit" || state.stopReason === "error") && state.stopReason !== reported.current) {
      reported.current = state.stopReason;
      sessionGenRef.current++;
      const id = threadRef.current;
      threadRef.current = null;
      if (id) void chats.close(id);
      mic.close();
      toast(state.stopReason === "limit" ? "Agent zatrzymany: limit 200 akcji w jednej sesji." : (state.error ?? "Sesja na żywo zatrzymana przez błąd."));
    }
    if (state.phase !== "idle") reported.current = null;
  }, [state.phase, state.stopReason, state.error, chats, mic, toast]);

  useEffect(() => {
    if (locked) {
      fnQuestion.current?.drop();
      clearFnHoldState(true);
      if (session.active) finish("locked");
    }
  }, [locked, session, finish, clearFnHoldState]);

  // Esc Esc (native guard) stops at once.
  useEffect(() => {
    let off: (() => void) | undefined;
    let dead = false;
    void api.onLiveStop(() => session.active && finish("esc")).then((fn) => (dead ? fn() : (off = fn)));
    return () => {
      dead = true;
      off?.();
    };
  }, [session, finish]);

  // Esc Esc inside the window (the native guard covers every other app).
  useEffect(() => {
    let last = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.repeat || !session.active) return;
      const at = Date.now();
      if (at - last <= 600) finish("esc");
      last = at;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [session, finish]);

  /** Hold Fn & global ⌥⇧D dictation: Quick Write anywhere on macOS (or legacy Fn screenshot chat when disabled). */
  useEffect(() => {
    let alive = true;
    const offs: (() => void)[] = [];
    const track = (p: Promise<() => void>) => void p.then((o) => (alive ? offs.push(o) : o())).catch(() => {});
    const question = new FnQuestion({
      setTimer: (fn, ms) => window.setTimeout(fn, ms),
      clearTimer: (t) => window.clearTimeout(t as number),
      send: (text, shot) => {
        if (!alive || !fnOnRef.current || session.active || lockedRef.current) return;
        const id = chats.create(fnThreadOptions(chatDir.current, text));
        void chats.send(id, text, shot ? [shot.path] : []);
        showVoice(id);
        void navigate({ to: SCREEN_ROUTE.glos });
      },
      onDone: () => {
        if (alive && fnStateRef.current?.kind === "question") clearFnHoldState(false);
      },
    });
    fnQuestion.current = question;

    const toggleKey = isMac() ? "⌥⇧D" : "Alt+Shift+D";
    track(
      api.onGlobalDictateToggle(() => {
        if (!alive || lockedRef.current || session.active) return;
        if (!getGlobalDictationEnabled()) {
          toast("Globalne dyktowanie jest wyłączone. Włącz je w Ustawieniach → Czat i głos.");
          return;
        }
        if (dictation.toggled) {
          dictation.release();
          void api.voiceStop({ owner: "hold" }).catch(() => {});
          return;
        }
        dictation.begin(toggleKey, true);
        void Promise.allSettled([api.voiceLiveStop(), api.voiceSpeakStop()]).then(() => {
          if (!alive || !dictation.toggled) return;
          api
            .voiceStart({ language: "pl-PL", owner: "hold", provider: getDictationProvider() })
            .catch((e) => dictation.error(String(e instanceof Error ? e.message : e)));
        });
      }),
    );

    track(
      api.onVoiceStarting((ev) => {
        if (!alive || !ev.held || !getGlobalDictationEnabled() || session.active || lockedRef.current) return;
        dictation.begin(holdKeyRef.current, false, ev.captureId);
      }),
    );
    track(
      api.onVoiceState((ev) => {
        if (!alive) return;
        if (!ev.held) {
          if (ev.owner === "hold") {
            if (!ev.listening) dictation.release(ev.captureId);
            else if (dictation.toggled) dictation.listening(toggleKey, true, ev.captureId);
            return;
          }
          mic.handleState(ev);
          return;
        }
        const holdKey = ev.holdId ?? ev.captureId ?? undefined;
        if (getGlobalDictationEnabled()) {
          if (!ev.listening) dictation.release(ev.captureId);
          else if (!session.active && !lockedRef.current) dictation.listening(holdKeyRef.current, false, ev.captureId);
          return;
        }
        if (ev.listening) {
          if (!fnOnRef.current || session.active || lockedRef.current) return;
          activeHoldIdRef.current = holdKey ?? null;
          setFnHold(true);
          setFnState(holdState("question", holdKeyRef.current, { phase: "listening", since: Date.now() }));
          const token = question.press(holdKey);
          api
            .screenCapture()
            .then((s) => {
              if (alive && fnOnRef.current && !session.active && !lockedRef.current) {
                question.setShot(token, s);
              }
            })
            .catch((e) => toast(String(e)));
        } else {
          // Always process a matching release even if Fn was turned off, Desk locked, or Live started.
          const released = question.release(holdKey);
          if (released || !question.pending) {
            setFnHold(false);
            const cur = fnStateRef.current;
            if (released && cur) setFnState({ ...cur, phase: "recognizing", took: Date.now() - (cur.since ?? Date.now()) });
            else if (!question.pending) clearFnHoldState(false);
          }
        }
      }),
    );
    track(
      api.onVoicePartial((ev) => {
        if (!alive) return;
        if (ev.owner === "hold" && getGlobalDictationEnabled()) return dictation.partial(ev.text, ev.captureId);
        if (ev.owner === "hold" || (ev.owner == null && fnStateRef.current?.phase === "listening")) {
          const holdKey = ev.holdId ?? ev.captureId ?? undefined;
          const matches = holdKey === undefined || activeHoldIdRef.current === null || holdKey === activeHoldIdRef.current;
          const text = ev.text.trim();
          if (matches && text && fnStateRef.current) {
            setFnState({ ...fnStateRef.current, heard: text });
          }
          if (ev.owner === "hold") return;
        }
        mic.handlePartial(ev);
      }),
    );
    track(
      api.onVoiceError((ev) => {
        if (!alive) return;
        if (ev.owner === "hold") {
          if (getGlobalDictationEnabled()) {
            return dictation.error(ev.message, { id: ev.captureId, kind: ev.kind, retryable: ev.retryable });
          }
          if (ev.message) toast(ev.message);
          if (fnStateRef.current) clearFnHoldState(true);
          return;
        }
        mic.handleError(ev);
      }),
    );
    track(
      api.onVoiceFinal((ev) => {
        if (!alive || lockedRef.current) return;
        if (ev.owner === "live") return mic.handleFinal(ev);
        if (ev.owner === "chat") return;
        if (!session.active && ev.owner !== "call" && ev.owner !== "hold" && computerVoice.accepts(ev.text)) {
          void computerVoice.run(ev.text).catch(e => toast(String(e)));
          return;
        }
        const holdKey = ev.holdId ?? undefined;
        if (ev.owner === "hold" || holdKey !== undefined) {
          if (session.active) return;
          const matches = holdKey === undefined || activeHoldIdRef.current === null || holdKey === activeHoldIdRef.current;
          if (getGlobalDictationEnabled()) return dictation.final(ev.text, !!ev.last, ev.captureId);
          if (!fnOnRef.current) return;
          const cleaned = ev.text.trim();
          if (cleaned && matches && fnStateRef.current) {
            setFnState({ ...fnStateRef.current, heard: cleaned });
          }
          question.final(ev.text, holdKey);
          return;
        }
        if (ev.owner === "call") return;
        // Untagged final (e.g. fixture): while Fn is held (and for a moment after) it belongs to the question.
        if (!question.final(ev.text)) mic.handleFinal(ev);
      }),
    );
    return () => {
      alive = false;
      dictation.drop();
      activeHoldIdRef.current = null;
      fnStateRef.current = null;
      question.drop();
      fnQuestion.current = null;
      offs.forEach((o) => o());
    };
  }, [chats, mic, navigate, session, toast, computerVoice, clearFnHoldState, dictation, setFnState]);

  const start = useCallback(
    ({ mic: listen = true, ...options }: LiveStartOptions) => {
      if (session.active || lockedRef.current) return;
      const { enabled, free, freeClicks, preview } = computerPolicy(layout, getClickApprovalMode());
      if (!fixture && !enabled) {
        toast("Sterowanie komputerem jest wyłączone. Włącz je w Ustawieniach → Przeglądarka i komputer.");
        return;
      }
      // Mode change: discard any pending held-Fn question so it cannot leak into Live.
      fnQuestion.current?.drop();
      clearFnHoldState(true);
      sessionGenRef.current++;
      if (!fixture && listen) mic.open(hear, toast);
      mutedRef.current = false;
      setMutedState(false);
      // The agent starts with the session, so that the first question does not wait for the program.
      // Where Desk takes no pictures, short commands work without any agent.
      if (!fixture) {
        const gen = sessionGenRef.current;
        const warm = () => {
          if (sessionGenRef.current !== gen || threadRef.current) return;
          threadRef.current = chats.create(liveThreadOptions(chatDir.current));
          void chats.warm(threadRef.current);
        };
        if (isMac()) {
          warm();
        } else {
          void api.screenPermissions().then((p) => { if (p.screenRecording) warm(); }).catch(() => {});
        }
      }
      void session.start({ model: CLICK_MODEL_OPTIONS[0].fullName, ...options, free, freeClicks, preview }).then(() => {
        // The browser has no microphone: the fixture person says the scripted request.
        if (fixture) window.setTimeout(() => session.say("Puść migrację webhooków na stagingu i pokaż mi, gdzie to klikasz."), 400);
      });
    },
    [chats, fixture, hear, layout, mic, session, toast, clearFnHoldState],
  );

  useEffect(() => rememberInstalledAgents(agents), [agents]);
  const settingsRead = !!layout;
  useEffect(() => {
    if (settingsRead && adoptDictationProvider(layout?.dictationProvider)) void updateLayout({ dictationProvider: "local" });
  }, [settingsRead, layout?.dictationProvider, updateLayout]);
  const { clickApproval, ttsMode } = useVoiceDefaults();
  // One try per choice: a failed save puts the old layout back, which would start this again.
  const triedTts = useRef<string | null>(null);
  useEffect(() => {
    const engine = settingsRead ? ttsEngineToSave(layout?.ttsEngine) : null;
    if (!engine || triedTts.current === engine) return;
    triedTts.current = engine;
    void updateLayout({ ttsEngine: engine }).catch(console.warn);
  }, [settingsRead, layout?.ttsEngine, ttsMode, updateLayout]);
  const triedApproval = useRef<string | null>(null);
  useEffect(() => {
    const mode = settingsRead ? clickApprovalToSave(layout?.clickApproval) : null;
    if (!mode || triedApproval.current === mode) return;
    triedApproval.current = mode;
    void updateLayout?.({ clickApproval: mode })?.catch(console.warn);
  }, [settingsRead, layout?.clickApproval, clickApproval, updateLayout]);
  useEffect(() => {
    if (!fixture) syncComputerPolicy(session, layout, clickApproval, () => finish("user"));
  }, [fixture, session, layout?.computerUse, layout?.computerPause, clickApproval, finish]);

  const value = useMemo<ScreenLiveValue>(
    () => ({
      state,
      history,
      fixture,
      fnOn,
      fnHold,
      fnState,
      muted,
      setFnOn: (on) => {
        if (!fixture) {
          void api
            .voiceSetShortcut(on ? "Fn" : "off")
            .then((res) => {
              qc.setQueryData(["voice-shortcut"], res);
              const active = res.active === "Fn";
              fnOnRef.current = active;
              if (!active) {
                fnQuestion.current?.drop();
                if (fnStateRef.current?.kind === "question") clearFnHoldState(true);
                else if (!dictation.toggled) setFnHold(false);
              }
              setFnOnState(active);
            })
            .catch((e) => toast(String(e)));
          return;
        }
        fnOnRef.current = on;
        if (!on) {
          fnQuestion.current?.drop();
          if (fnStateRef.current?.kind === "question") clearFnHoldState(true);
          else if (!dictation.toggled) setFnHold(false);
        }
        setFnOnState(on);
        try {
          store()?.setItem(FN_KEY, on ? "1" : "0");
        } catch {
          /* not remembered */
        }
      },
      setMuted: (m) => {
        mutedRef.current = m;
        setMutedState(m);
      },
      updateOptions: (patch) => {
        session.updateOptions(patch);
        if (patch.ask !== undefined) rememberAsking(patch.ask);
      },
      start,
      stop: (quiet) => finish("user", quiet),
      say: (text) => session.say(text),
      session,
      mic,
      isMuted: () => mutedRef.current,
      pause: () => session.pause(),
      resume: () => session.resume(),
      allow: (always, frame) => session.allow(always, frame),
      deny: (frame) => session.deny(frame),
      dictationAct,
      forget: () => session.forget(),
      holdFn: (down) => api.fixtureHoldFn(down),
    }),
    [state, history, fixture, fnOn, fnHold, fnState, muted, start, finish, session, mic, qc, toast, clearFnHoldState, dictation, dictationAct],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useScreenLive(): ScreenLiveValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useScreenLive outside LiveProvider");
  return v;
}
