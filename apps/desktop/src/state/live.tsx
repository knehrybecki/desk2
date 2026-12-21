import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { computerPolicy, syncComputerPolicy } from "@/lib/computerPolicy";
import { useNavigate } from "@tanstack/react-router";
import type { ScreenCapture } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { CHAT_MODELS, DEFAULT_CHAT } from "@/lib/chatCatalog";
import { computer, ComputerVoice } from "@/lib/computer";
import { FnQuestion } from "@/lib/fnQuestion";
import { micLease } from "@/lib/micLease";
import { LiveSession, type LiveDeps, type LiveOptions, type LiveState, type StopReason } from "@/lib/liveSession";
import { liveFixtureAsk } from "@/lib/liveFixture";
import { addHistory, fnThreadOptions, isInDisplay, liveThreadOptions, LIVE_PERMISSION, loadHistory, newAgentReply, toScreenPoint, type LiveAction, type LiveHistoryEntry } from "@/lib/screenLive";
import { SCREEN_ROUTE } from "@/lib/nav";
import { useDeskLocked } from "@/components/lockContext";
import { useToast } from "@/components/ui/toast";
import { useChats } from "./chats";
import { useDesk } from "./deskContext";
import { CLICK_MODELS } from "@/routes/glosModel";
import {
  getDefaultClickModelIdx,
  getDictationProvider,
  getGlobalDictationEnabled,
} from "@/lib/voiceDefaults";

function insertIntoActiveDeskInput(text: string): boolean {
  const active = document.activeElement as HTMLElement | null;
  if (!active) return false;
  if (active instanceof HTMLTextAreaElement && active.classList.contains("xterm-helper-textarea")) {
    document.execCommand("insertText", false, text);
    return true;
  }
  if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
    if (active.disabled || active.readOnly) return false;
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
    return true;
  }
  if (active.isContentEditable) {
    document.execCommand("insertText", false, text);
    return true;
  }
  return false;
}

function previewSnippet(text: string, max = 72): string {
  const t = text.trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Which chat model drives each CLICK_MODELS entry (Claude, GPT-6.3-Astra, GPT-6.1 Terra, Gemini, Local fallback). */
export const CLICK_CHAT_MODEL: readonly number[] = [0, 2, 3, 5, 0];

const FN_KEY = "desk2.live.fnOn";
const store = () => (typeof localStorage === "undefined" ? null : localStorage);

export interface LiveStartOptions extends Omit<LiveOptions, "model"> {
  clickModel: number;
}

export interface ScreenLiveValue {
  state: LiveState;
  history: LiveHistoryEntry[];
  /** True in the browser: scripted agent, nothing touches the screen. */
  fixture: boolean;
  fnOn: boolean;
  /** Fn (or the shortcut) is held and Desk is looking and listening. */
  fnHold: boolean;
  /** The person muted the microphone for this session. */
  muted: boolean;
  setFnOn(on: boolean): void;
  setMuted(muted: boolean): void;
  updateOptions(patch: Partial<Pick<LiveOptions, "ask" | "takeover" | "draw">>): void;
  start(o: LiveStartOptions): void;
  stop(): void;
  pause(): void;
  resume(): void;
  allow(always: boolean, frame?: string): void;
  deny(frame?: string): void;
  /** Browser fixtures only. */
  holdFn(down: boolean): void;
}

const Ctx = createContext<ScreenLiveValue | null>(null);

/** Ekran na żywo and the hold-Fn question, app-wide: they must keep running when the person leaves Głos. */
export function LiveProvider({ children }: { children: React.ReactNode }) {
  const { store: chats } = useChats();
  const { layout } = useDesk();
  const toast = useToast();
  const computerVoice = useMemo(() => new ComputerVoice(computer.request), []);
  const navigate = useNavigate();
  const locked = useDeskLocked();
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const threadRef = useRef<string | null>(null);
  const sessionGenRef = useRef(0);
  const liveMicTokenRef = useRef<number | null>(null);
  const liveCaptureIdRef = useRef<number | null>(null);
  const mutedRef = useRef(false);
  const [muted, setMutedState] = React.useState(false);
  const fixture = !isTauriRuntime();
  const qc = useQueryClient();
  const shortcut = useQuery({ queryKey: ["voice-shortcut"], queryFn: api.voiceShortcut, retry: false, enabled: !fixture });
  const [previewFnOn, setFnOnState] = React.useState(() => store()?.getItem(FN_KEY) !== "0");
  const fnOn = fixture ? previewFnOn : shortcut.data?.active === "Fn";
  const [fnHold, setFnHold] = React.useState(false);
  const [history, setHistory] = React.useState<LiveHistoryEntry[]>(() => loadHistory(store()));
  const fnOnRef = useRef(fnOn);
  fnOnRef.current = fnOn;
  const fnQuestion = useRef<FnQuestion | null>(null);
  const globalToggleActiveRef = useRef(false);
  const globalToggleCountRef = useRef(0);
  const chatDir = useRef("/tmp/desk-chat");
  useEffect(() => {
    void api.chatDir().then((d) => (chatDir.current = d)).catch(() => {});
  }, []);
  useEffect(() => {
    if (!fnOn) {
      fnQuestion.current?.drop();
      setFnHold(false);
    }
  }, [fnOn]);

  const session = useMemo(() => {
    const ask = async (prompt: string, imagePath: string, shouldProceed?: () => boolean): Promise<string> => {
      if (fixture) return liveFixtureAsk(prompt);
      const id = threadRef.current;
      const myGen = sessionGenRef.current;
      const alive = () => sessionGenRef.current === myGen && threadRef.current === id && !lockedRef.current;
      if (!id || !alive()) throw new Error("Sesja została zatrzymana");
      if (shouldProceed && !shouldProceed()) return "";
      // Rozmowy lets the person change a thread's mode: the live chat never runs stronger than read.
      if (chats.get(id)?.meta.perm !== LIVE_PERMISSION) chats.configure(id, { perm: LIVE_PERMISSION });
      if (chats.get(id)?.meta.perm !== LIVE_PERMISSION) throw new Error("Rozmowa na żywo musi działać w trybie tylko do odczytu");
      if (!alive()) throw new Error("Sesja została zatrzymana");
      if (shouldProceed && !shouldProceed()) return "";
      const before = chats.get(id)?.chat;
      if (!before) throw new Error("Rozmowa z agentem została zamknięta");
      if (before.busy) throw new Error("Agent jeszcze odpowiada na poprzednią wiadomość");
      const turnsBefore = before.turns.length;
      await chats.send(id, prompt, [imagePath]);
      if (!alive()) {
        void chats.interrupt(id);
        throw new Error("Sesja została zatrzymana");
      }
      if (shouldProceed && !shouldProceed()) {
        void chats.interrupt(id);
        return "";
      }
      // The turn ends when the thread is no longer busy.
      await new Promise<void>((resolve) => {
        const check = () => {
          const t = chats.get(id);
          if (!t || !t.chat.busy || !alive() || (shouldProceed && !shouldProceed())) {
            off();
            resolve();
          }
        };
        const off = chats.subscribe(check);
        check();
      });
      if (!alive()) throw new Error("Sesja została zatrzymana");
      if (shouldProceed && !shouldProceed()) {
        void chats.interrupt(id);
        return "";
      }
      const t = chats.get(id);
      if (!t) throw new Error("Rozmowa z agentem została zamknięta");
      return newAgentReply(t.chat, turnsBefore);
    };
    const exec = async (a: LiveAction, shot: ScreenCapture, shouldProceed?: () => boolean) => {
      if (lockedRef.current || (shouldProceed && !shouldProceed())) throw new Error("Akcja przerwana");
      if (a.type === "click") {
        let clickTarget = a;
        const hybridOn = (() => {
          try { return localStorage.getItem("desk2.hybrid.grounder") !== "0"; } catch { return true; }
        })();
        if (!fixture && hybridOn && shot.path && a.why) {
          try {
            const refined = await api.localGrounderRefine(shot.path, a.why, shot.width, shot.height);
            if (refined) {
              const candidate = toScreenPoint({ ...a, x: refined.x, y: refined.y }, shot);
              if (isInDisplay(candidate, shot)) {
                clickTarget = { ...a, x: refined.x, y: refined.y };
              }
            }
          } catch {
            // Seamless fallback to the brain's original coordinates when local 2B grounder is absent.
          }
        }
        const p = toScreenPoint(clickTarget, shot);
        if (!isInDisplay(p, shot)) throw new Error("Punkt poza ekranem");
        await api.screenClick(p.x, p.y, a.button, a.double);
      } else if (a.type === "move") {
        const p = toScreenPoint(a, shot);
        if (!isInDisplay(p, shot)) throw new Error("Punkt poza ekranem");
        await api.screenMove(p.x, p.y);
      } else if (a.type === "type") await api.screenType(a.text);
      else if (a.type === "key") await api.screenKey(a.key);
    };
    const deps: LiveDeps = {
      capture: api.screenCapture,
      exec,
      activity: api.screenActivity,
      target:
        typeof api.screenAx === "function"
          ? async () => {
              try {
                const snap = await api.screenAx();
                return { app: snap.app, window: snap.window };
              } catch {
                return null;
              }
            }
          : undefined,
      ask,
      interrupt: () => {
        const id = threadRef.current;
        if (id) void chats.interrupt(id);
      },
      guard: api.liveGuard,
      every: (ms, fn) => {
        const t = window.setInterval(fn, ms);
        return () => window.clearInterval(t);
      },
      now: Date.now,
      settle: () => new Promise((r) => setTimeout(r, 600)),
      save: (entry) => setHistory(addHistory(store(), entry)),
    };
    return new LiveSession(deps);
  }, [chats, fixture]);

  const state = useSyncExternalStore(session.subscribe, session.getState);

  const releaseLiveMic = useCallback(() => {
    const token = liveMicTokenRef.current;
    liveMicTokenRef.current = null;
    liveCaptureIdRef.current = null;
    if (!fixture && micLease.release("live", token ?? undefined)) void api.voiceStop().catch(() => {});
  }, [fixture]);

  const finish = useCallback(
    (reason: StopReason) => {
      sessionGenRef.current++;
      session.stop(reason);
      if (reason === "locked") {
        fnQuestion.current?.drop();
        setFnHold(false);
      }
      const id = threadRef.current;
      threadRef.current = null;
      if (id) void chats.close(id);
      releaseLiveMic();
      toast(reason === "locked" ? "Desk zablokowany. Sesja na żywo zatrzymana." : "Agent zatrzymany. Nie ma już dostępu do ekranu ani mikrofonu.");
    },
    [chats, releaseLiveMic, session, toast],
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
      releaseLiveMic();
      toast(state.stopReason === "limit" ? "Agent zatrzymany: limit 200 akcji w jednej sesji." : (state.error ?? "Sesja na żywo zatrzymana przez błąd."));
    }
    if (state.phase !== "idle") reported.current = null;
  }, [state.phase, state.stopReason, state.error, chats, releaseLiveMic, toast]);

  useEffect(() => {
    if (locked) {
      fnQuestion.current?.drop();
      setFnHold(false);
      if (session.active) finish("locked");
    }
  }, [locked, session, finish]);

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
        const id = chats.create(fnThreadOptions(chatDir.current, DEFAULT_CHAT.modelIdx, text));
        void chats.send(id, text, shot ? [shot.path] : []);
        void navigate({ to: SCREEN_ROUTE.rozmowa });
      },
    });
    fnQuestion.current = question;

    const deliverGlobalDictation = async (rawText: string, continuousToggle: boolean) => {
      const cleaned = rawText.trim();
      if (!cleaned || !alive || lockedRef.current) return;
      const prefix = continuousToggle && globalToggleCountRef.current > 0 ? " " : "";
      if (continuousToggle) globalToggleCountRef.current += 1;
      const toInsert = prefix + cleaned;
      try {
        const typedExternally = await api.screenDictateInsert(toInsert);
        if (typedExternally) {
          toast(`Wpisano: „${previewSnippet(cleaned)}”`);
          return;
        }
        if (insertIntoActiveDeskInput(toInsert)) {
          toast(`Wpisano: „${previewSnippet(cleaned)}”`);
          return;
        }
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(cleaned).catch(() => {});
          toast(`Skopiowano dyktowanie: „${previewSnippet(cleaned)}”`);
        }
      } catch {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(cleaned).catch(() => {});
        }
        toast("Skopiowano do schowka — włącz Dostępność w macOS, aby wpisywać w inne aplikacje.");
      }
    };

    track(
      api.onGlobalDictateToggle(() => {
        if (!alive || lockedRef.current || session.active) return;
        if (!getGlobalDictationEnabled()) {
          toast("Globalne dyktowanie jest wyłączone. Włącz je w Opcjach → Czat i głos.");
          return;
        }
        if (globalToggleActiveRef.current) {
          globalToggleActiveRef.current = false;
          setFnHold(false);
          void api.voiceStop().catch(() => {});
          toast("Zakończono globalne dyktowanie.");
          return;
        }
        globalToggleActiveRef.current = true;
        globalToggleCountRef.current = 0;
        setFnHold(true);
        void Promise.allSettled([api.voiceLiveStop(), api.voiceSpeakStop()])
          .finally(() => {
            if (!alive || !globalToggleActiveRef.current) return;
            void api
              .voiceStart({ language: "pl-PL", owner: "hold", provider: getDictationProvider() })
              .then(() => {
                if (alive && globalToggleActiveRef.current) {
                  toast("Dyktuję globalnie (⌥⇧D aby zatrzymać)…");
                }
              })
              .catch((e) => {
                globalToggleActiveRef.current = false;
                setFnHold(false);
                toast(String(e));
              });
          });
      }),
    );

    track(
      api.onVoiceState((ev) => {
        if (!alive) return;
        if (!ev.held) {
          if (ev.owner === "hold" && !ev.listening) {
            globalToggleActiveRef.current = false;
            setFnHold(false);
            return;
          }
          if (ev.owner === "live" && ev.captureId !== undefined) {
            if (ev.listening) {
              if (micLease.bindCapture("live", ev.captureId, liveMicTokenRef.current ?? undefined)) {
                liveCaptureIdRef.current = ev.captureId;
              }
            } else if (liveCaptureIdRef.current === ev.captureId) {
              liveCaptureIdRef.current = null;
            }
          }
          return;
        }
        const holdKey = ev.holdId ?? ev.captureId ?? undefined;
        if (getGlobalDictationEnabled()) {
          if (ev.listening) {
            if (session.active || lockedRef.current) return;
            setFnHold(true);
          } else {
            setFnHold(false);
          }
          return;
        }
        if (ev.listening) {
          if (!fnOnRef.current || session.active || lockedRef.current) return;
          setFnHold(true);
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
          if (question.release(holdKey) || !question.pending) {
            setFnHold(false);
          }
        }
      }),
    );
    track(
      api.onVoiceFinal((ev) => {
        if (!alive || lockedRef.current) return;
        if (ev.owner === "chat") return;
        if (!session.active && ev.owner !== "call" && ev.owner !== "hold" && computerVoice.accepts(ev.text)) {
          void computerVoice.run(ev.text).catch(e => toast(String(e)));
          return;
        }
        const holdKey = ev.holdId ?? undefined;
        if (ev.owner === "hold" || holdKey !== undefined) {
          if (session.active) return;
          if (getGlobalDictationEnabled()) {
            const continuous = holdKey === undefined && globalToggleActiveRef.current;
            void deliverGlobalDictation(ev.text, continuous);
            return;
          }
          if (!fnOnRef.current) return;
          question.final(ev.text, holdKey);
          return;
        }
        if (ev.owner === "call" || ev.owner === "live") {
          if (ev.owner !== "live" || !micLease.accepts("live", ev, liveCaptureIdRef.current)) return;
          const text = ev.text.trim();
          if (session.active && !mutedRef.current && text) session.say(text);
          return;
        }
        // Untagged final (e.g. fixture): while Fn is held (and for a moment after) it belongs to the question.
        if (question.final(ev.text)) return;
        if (!micLease.accepts("live", ev, liveCaptureIdRef.current)) return;
        const text = ev.text.trim();
        if (session.active && !mutedRef.current && text) session.say(text);
      }),
    );
    return () => {
      alive = false;
      globalToggleActiveRef.current = false;
      question.drop();
      fnQuestion.current = null;
      offs.forEach((o) => o());
    };
  }, [chats, navigate, session, toast, computerVoice]);

  const start = useCallback(
    (o: LiveStartOptions) => {
      if (session.active || lockedRef.current) return;
      if (!fixture && !computerPolicy(layout).enabled) {
        toast("Sterowanie komputerem jest wyłączone. Włącz je w Opcjach → Przeglądarka i komputer.");
        return;
      }
      // Mode change: discard any pending held-Fn question so it cannot leak into Live.
      fnQuestion.current?.drop();
      setFnHold(false);
      sessionGenRef.current++;
      const requestedIdx = Number.isInteger(o.clickModel) ? o.clickModel : getDefaultClickModelIdx();
      const safeIdx = CLICK_CHAT_MODEL[requestedIdx] !== undefined ? requestedIdx : getDefaultClickModelIdx();
      const modelIdx = CLICK_CHAT_MODEL[safeIdx];
      o = {
        ...o,
        clickModel: safeIdx,
        ask: !fixture ? computerPolicy(layout).ask : o.ask,
        takeover: !fixture ? computerPolicy(layout).takeover : o.takeover,
      };
      if (!fixture) {
        threadRef.current = chats.create(liveThreadOptions(chatDir.current, CHAT_MODELS[modelIdx] ? modelIdx : 0));
        const grant = micLease.acquire("live");
        liveMicTokenRef.current = grant.token;
        liveCaptureIdRef.current = null;
        void api.voiceStart({ language: "pl-PL", owner: "live" }).catch((e) => toast(String(e)));
      }
      mutedRef.current = false;
      setMutedState(false);
      void session.start({ model: CLICK_MODELS[o.clickModel], ask: o.ask, takeover: o.takeover, draw: o.draw }).then(() => {
        // The browser has no microphone: the fixture person says the scripted request.
        if (fixture) window.setTimeout(() => session.say("Puść migrację webhooków na stagingu i pokaż mi, gdzie to klikasz."), 400);
      });
    },
    [chats, fixture, layout, session, toast],
  );

  useEffect(() => {
    if (!fixture) syncComputerPolicy(session, layout, () => finish("user"));
  }, [fixture, session, layout?.computerUse, layout?.computerAsk, layout?.computerPause, finish]);

  const value = useMemo<ScreenLiveValue>(
    () => ({
      state,
      history,
      fixture,
      fnOn,
      fnHold,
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
                setFnHold(false);
              }
              setFnOnState(active);
            })
            .catch((e) => toast(String(e)));
          return;
        }
        fnOnRef.current = on;
        if (!on) {
          fnQuestion.current?.drop();
          setFnHold(false);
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
      updateOptions: (patch) => session.updateOptions(patch),
      start,
      stop: () => finish("user"),
      pause: () => session.pause(),
      resume: () => session.resume(),
      allow: (always, frame) => session.allow(always, frame),
      deny: (frame) => session.deny(frame),
      holdFn: (down) => api.fixtureHoldFn(down),
    }),
    [state, history, fixture, fnOn, fnHold, muted, start, finish, session, qc, toast],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useScreenLive(): ScreenLiveValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useScreenLive outside LiveProvider");
  return v;
}
