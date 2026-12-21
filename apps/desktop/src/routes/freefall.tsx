import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  FlaskConical,
  Lock,
  Mic,
  MicOff,
  MousePointerClick,
  OctagonX,
  RefreshCw,
  Send,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type { ChatEvent } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { cleanForSpeech } from "@/lib/callModel";
import { isLikelySelfEcho } from "@/lib/callEngine";
import { extractPlannerActions, parseFastPolishCommand, type ParsedPlannerAction } from "@/lib/fastCommands";
import {
  getClickApprovalMode,
  getClickGrounderMode,
  getDefaultVoiceAgent,
  getDictationProvider,
  getMicTriggerMode,
  resolveTtsEngineForAgent,
  setDefaultVoiceAgent,
  VOICE_DEFAULTS_EVENT,
} from "@/lib/voiceDefaults";
import {
  isRateLimitError,
  selectBestAvailableAgent,
} from "@/lib/pickAvailableAgent";
import "@/styles/freefall.css";

interface FreefallMsg {
  role: "u" | "a" | "err";
  text: string;
}

interface PendingClickAction {
  action: "click" | "type";
  label: string;
  app: string;
  x?: number;
  y?: number;
  text?: string;
  source?: "ax" | "local-2b";
  ms?: number;
}

interface FreefallModelPick {
  agent: "local" | "claude" | "codex" | "gemini";
  model: string | null;
  accountId: string | null;
  label: string;
  usedPercent: number;
}

const FREEFALL_MODELS: FreefallModelPick[] = [
  { agent: "local", model: null, accountId: null, label: "Lokalny", usedPercent: 0 },
  { agent: "codex", model: "gpt-6.2-sol", accountId: null, label: "Codex", usedPercent: 0 },
  { agent: "claude", model: null, accountId: null, label: "Claude", usedPercent: 0 },
  { agent: "gemini", model: null, accountId: null, label: "Antigravity", usedPercent: 0 },
];

function preferredVoiceAgent(): "local" | "claude" | "codex" | "gemini" {
  return getDefaultVoiceAgent();
}

type FreefallMode = "drive" | "guide" | "dry-run";

export function FreefallView() {
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<FreefallMsg[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [listening, setListening] = useState(false);
  const [muted, setMuted] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [liveCaption, setLiveCaption] = useState<string>("");
  const [mode, setMode] = useState<FreefallMode>("drive");
  const [privateMode, setPrivateMode] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(true);
  const screenVision = true;
  const [picked, setPicked] = useState<FreefallModelPick>(() => {
    const pref = preferredVoiceAgent();
    return FREEFALL_MODELS.find((m) => m.agent === pref) ?? FREEFALL_MODELS[3];
  });
  const [contextLabel, setContextLabel] = useState<string>("");
  const [pendingAction, setPendingAction] = useState<PendingClickAction | null>(null);

  const modeRef = useRef<FreefallMode>(mode);
  modeRef.current = mode;
  const privateModeRef = useRef(privateMode);
  privateModeRef.current = privateMode;
  const lastEscAtRef = useRef(0);

  const pendingActionRef = useRef<PendingClickAction | null>(null);
  pendingActionRef.current = pendingAction;
  const pickedRef = useRef<FreefallModelPick>(picked);
  pickedRef.current = picked;
  const messagesRef = useRef<FreefallMsg[]>(messages);
  messagesRef.current = messages;
  const manualModelRef = useRef(false);
  const exhaustedRef = useRef<Set<string>>(new Set());
  const lastUserPromptRef = useRef<string>("");
  const chatIdRef = useRef<string | null>(null);
  const startedRef = useRef(false);
  const startingPromiseRef = useRef<Promise<string> | null>(null);
  const busyRef = useRef(false);
  busyRef.current = busy;
  const listeningRef = useRef(false);
  listeningRef.current = listening;
  const mutedRef = useRef(false);
  mutedRef.current = muted;
  const speakingRef = useRef(false);
  speakingRef.current = speaking;
  const visibleRef = useRef(true);
  const ownedMicRef = useRef(false);
  const ownCaptureIdRef = useRef<number | null>(null);
  const awaitingFinalUntilRef = useRef(0);
  const lastVoiceRef = useRef<{ text: string; at: number }>({ text: "", at: 0 });
  const lastStartVoiceAtRef = useRef(0);
  const nativePartialCommitTimerRef = useRef<number | null>(null);
  const lastSpokenRef = useRef<{ text: string; at: number }>({ text: "", at: 0 });
  const replyAccRef = useRef("");
  const speakRepliesRef = useRef(speakReplies);
  speakRepliesRef.current = speakReplies;
  const inputRef = useRef<HTMLInputElement>(null);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.documentElement.classList.add("is-freefall");
    return () => document.documentElement.classList.remove("is-freefall");
  }, []);

  // Freefall floating pill resizing (includes top mode bar):
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const height = expanded && messages.length > 0
      ? 380
      : pendingAction
        ? 166
        : liveCaption || messages.length > 0
          ? 142
          : 108;
    void api.freefallResize(height).catch(() => {});
  }, [expanded, messages.length, pendingAction, liveCaption]);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [messages, expanded]);

  const pickBestWithQuota = useCallback(async (exclude?: ReadonlySet<string>): Promise<FreefallModelPick> => {
    if (!isTauriRuntime()) return FREEFALL_MODELS[0];
    const pref = preferredVoiceAgent();
    const blocked = exclude ?? exhaustedRef.current;
    if (!blocked.has(pref) && !blocked.has(`${pref}:`)) {
      const exact = FREEFALL_MODELS.find((m) => m.agent === pref);
      if (exact) {
        setPicked(exact);
        pickedRef.current = exact;
        return exact;
      }
    }
    try {
      const [usage, agents] = await Promise.all([
        api.accountsUsage(["claude", "codex", "gemini"]).catch(() => []),
        api.listAgents().catch(() => []),
      ]);
      const best: FreefallModelPick = selectBestAvailableAgent(
        usage,
        agents,
        blocked,
        pref === "local" ? "codex" : pref,
      );
      setPicked(best);
      pickedRef.current = best;
      return best;
    } catch {
      return pickedRef.current;
    }
  }, []);

  const refreshContext = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const ax = await api.screenAx();
      const label = [ax.app, ax.window].filter(Boolean).join(" — ");
      if (label) setContextLabel(label);
    } catch {
      // Accessibility optional.
    }
  }, []);

  const resetChat = useCallback(() => {
    if (chatIdRef.current && startedRef.current) {
      void api.chatClose(chatIdRef.current).catch(() => {});
    }
    chatIdRef.current = null;
    startedRef.current = false;
    startingPromiseRef.current = null;
  }, []);

  const ensureChat = useCallback(async (): Promise<string> => {
    if (chatIdRef.current && startedRef.current) return chatIdRef.current;
    if (startingPromiseRef.current) return startingPromiseRef.current;
    const p = (async () => {
      const active = manualModelRef.current ? pickedRef.current : await pickBestWithQuota();
      if (active.agent === "local") return "freefall-local";
      const id = chatIdRef.current ?? `freefall-${Date.now().toString(36)}`;
      chatIdRef.current = id;
      const boot = await api.bootstrap();
      try {
        await api.chatStart(
          id,
          active.agent,
          boot.home,
          active.model,
          null,
          "ask",
          null,
          active.accountId ? { account: active.accountId } : undefined,
        );
      } catch (e) {
        if (!String(e).includes("Chat already open")) throw e;
      }
      startedRef.current = true;
      return id;
    })();
    startingPromiseRef.current = p;
    try {
      return await p;
    } finally {
      if (startingPromiseRef.current === p) startingPromiseRef.current = null;
    }
  }, [pickBestWithQuota]);

  const cycleModel = () => {
    if (busyRef.current) return;
    manualModelRef.current = true;
    resetChat();
    const curIdx = FREEFALL_MODELS.findIndex((m) => m.agent === pickedRef.current.agent);
    const next = FREEFALL_MODELS[(curIdx + 1) % FREEFALL_MODELS.length];
    setDefaultVoiceAgent(next.agent);
    setPicked(next);
    pickedRef.current = next;
  };

  /** Start continuous hands-free microphone capture (stays open across turns!). */
  const startContinuousMic = useCallback(async (force = false) => {
    if (!force && (mutedRef.current || listeningRef.current)) return;
    const now = Date.now();
    if (!force && now - lastStartVoiceAtRef.current < 350) return;
    lastStartVoiceAtRef.current = now;
    try {
      mutedRef.current = false;
      setMuted(false);
      ownedMicRef.current = true;
      ownCaptureIdRef.current = null;
      listeningRef.current = true;
      setListening(true);
      await api.voiceStart({ language: "pl-PL", owner: "chat", provider: getDictationProvider() });
    } catch (e) {
      ownedMicRef.current = false;
      ownCaptureIdRef.current = null;
      listeningRef.current = false;
      setListening(false);
      setLiveCaption(String(e));
      setMessages((prev) => [...prev, { role: "err", text: String(e) }]);
    }
  }, []);

  const startContinuousMicRef = useRef(startContinuousMic);
  startContinuousMicRef.current = startContinuousMic;

  const stopMic = useCallback(async (keepAwaitingFinal = false) => {
    if (nativePartialCommitTimerRef.current !== null) {
      window.clearTimeout(nativePartialCommitTimerRef.current);
      nativePartialCommitTimerRef.current = null;
    }
    if (keepAwaitingFinal) {
      awaitingFinalUntilRef.current = Date.now() + 4500;
    } else {
      awaitingFinalUntilRef.current = 0;
      ownedMicRef.current = false;
      ownCaptureIdRef.current = null;
    }
    listeningRef.current = false;
    setListening(false);
    await api.voiceStop().catch(() => {});
  }, []);

  const toggleMute = async () => {
    if (mutedRef.current || !listeningRef.current) {
      await startContinuousMic(true);
      return;
    }
    mutedRef.current = true;
    setMuted(true);
    await stopMic(false);
  };

  const speakFreefall = useCallback((text: string) => {
    const spoken = cleanForSpeech(text);
    const engine = resolveTtsEngineForAgent(pickedRef.current.agent);
    if (speakRepliesRef.current && spoken && engine) {
      lastSpokenRef.current = { text: spoken, at: Date.now() };
      void api.voiceSpeak(spoken, engine).catch(() => {});
    }
  }, []);

  const executePendingAction = useCallback(
    async (act: PendingClickAction) => {
      setPendingAction(null);
      try {
        if (act.x !== undefined && act.y !== undefined) {
          await api.screenClick(act.x, act.y, "left", false);
        }
        if (act.action === "type" && act.text) {
          await new Promise((r) => window.setTimeout(r, 80));
          await api.screenType(act.text);
        }
        const msg =
          act.action === "type"
            ? `Wpisano w „${act.label}”.`
            : `Kliknięto „${act.label}”${act.app ? ` (${act.app})` : ""}.`;
        setLiveCaption(msg);
        setMessages((prev) => [...prev, { role: "a", text: msg }]);
        speakFreefall(msg);
      } catch (e) {
        setLiveCaption(String(e));
        setMessages((prev) => [...prev, { role: "err", text: String(e) }]);
      }
    },
    [speakFreefall],
  );

  const proposeScreenAction = useCallback(
    async (directive: ParsedPlannerAction): Promise<boolean> => {
      if (directive.action === "open_app" && directive.app) {
        try {
          const opened = await api.screenOpenApp(directive.app);
          const msg = `Otwieram ${opened}.`;
          setLiveCaption(msg);
          setMessages((prev) => [...prev, { role: "a", text: msg }]);
          speakFreefall(msg);
          return true;
        } catch (e) {
          setLiveCaption(String(e));
          setMessages((prev) => [...prev, { role: "err", text: String(e) }]);
          return true;
        }
      }
      if (directive.action === "click" || directive.action === "type") {
        const approval = getClickApprovalMode();
        const curMode = modeRef.current;
        const grounder = getClickGrounderMode();
        let hit: Awaited<ReturnType<typeof api.screenGroundTarget>> = null;
        if (directive.target) {
          try {
            hit = await api.screenGroundTarget(directive.target, grounder === "hybrid");
          } catch {
            hit = null;
          }
        }
        if (directive.action === "click" && !hit) {
          return false;
        }
        if (hit && curMode !== "dry-run") {
          void api.screenMove(hit.x, hit.y).catch(() => {});
        }
        const proposed: PendingClickAction = {
          action: directive.action,
          label: hit?.label || directive.target || "aktywne pole",
          app: hit?.app || "",
          x: hit?.x,
          y: hit?.y,
          text: directive.text,
          source: hit?.source,
          ms: hit?.ms,
        };
        if (curMode === "dry-run" || approval === "dry-run") {
          const coords = hit ? ` @ (${hit.x}, ${hit.y})` : "";
          const msg = `Symulacja: „${proposed.label}”${coords}${proposed.source ? ` (${proposed.source}, ${proposed.ms ?? 0} ms)` : ""}.`;
          setLiveCaption(msg);
          setMessages((prev) => [...prev, { role: "a", text: msg }]);
          speakFreefall(msg);
          return true;
        }
        if (curMode === "guide") {
          const guideMsg = `Wskazuję „${proposed.label}”${proposed.app ? ` w ${proposed.app}` : ""} (tryb Prowadź — bez klikania).`;
          setPendingAction(proposed);
          setLiveCaption(guideMsg);
          setMessages((prev) => [...prev, { role: "a", text: guideMsg }]);
          speakFreefall(guideMsg);
          return true;
        }
        if (approval === "safe" && proposed.action === "click") {
          await executePendingAction(proposed);
          return true;
        }
        setPendingAction(proposed);
        const promptMsg =
          proposed.action === "type"
            ? `Wpisać w „${proposed.label}”? Powiedz „tak” lub Enter.`
            : `Kliknąć „${proposed.label}”${proposed.app ? ` (${proposed.app})` : ""}? Powiedz „tak” lub Enter.`;
        setLiveCaption(promptMsg);
        setMessages((prev) => [...prev, { role: "a", text: promptMsg }]);
        speakFreefall(proposed.action === "type" ? `Wpisać w ${proposed.label}?` : `Kliknąć ${proposed.label}?`);
        return true;
      }
      return false;
    },
    [executePendingAction, speakFreefall],
  );

  const proposeScreenActionRef = useRef(proposeScreenAction);
  proposeScreenActionRef.current = proposeScreenAction;

  const sendPrompt = useCallback(
    async (raw: string, isRetry = false) => {
      const text = raw.trim();
      if (!text || (busyRef.current && !isRetry)) return;
      if (!isRetry && pendingActionRef.current) {
        const lower = text.toLocaleLowerCase("pl").replace(/[.!?]+$/u, "");
        if (["tak", "kliknij", "ok", "dawaj", "zrób to", "potwierdź", "potwierdz", "jasne", "wpisz"].includes(lower)) {
          setInput("");
          await executePendingAction(pendingActionRef.current);
          return;
        }
        if (["nie", "anuluj", "odrzuć", "odrzuc", "stop"].includes(lower)) {
          setInput("");
          setPendingAction(null);
          setLiveCaption("Anulowano.");
          setMessages((prev) => [...prev, { role: "a", text: "Anulowano akcję." }]);
          return;
        }
      }
      if (!isRetry) {
        const fast = parseFastPolishCommand(text);
        if (fast) {
          setInput("");
          if (fast.kind === "stop") {
            setPendingAction(null);
            setLiveCaption("Zatrzymano.");
            void api.voiceSpeakStop().catch(() => {});
            return;
          }
          setLiveCaption(`Ty: ${text}`);
          setMessages((prev) => [...prev, { role: "u", text }]);
          const handled = await proposeScreenAction(
            fast.kind === "open_app"
              ? { action: "open_app", app: fast.app }
              : fast.kind === "click"
                ? { action: "click", target: fast.target }
                : { action: "type", target: fast.target, text: fast.text },
          );
          if (handled) return;
        }
      }
      lastUserPromptRef.current = text;
      busyRef.current = true;
      setInput("");
      setBusy(true);
      setLiveCaption(`Ty: ${text}`);
      replyAccRef.current = "";
      const priorHistory = messagesRef.current
        .filter((m) => m.role === "u" || m.role === "a")
        .map((m) => ({ role: (m.role === "a" ? "assistant" : "user") as "user" | "assistant", text: m.text }));
      if (!isRetry) {
        setMessages((prev) => [...prev, { role: "u", text }]);
      }
      try {
        const id = await ensureChat();
        const attachments: string[] = [];
        let ctx = contextLabel;
        if (screenVision && isTauriRuntime()) {
          try {
            const cap = await api.screenCapture();
            if (cap.path) attachments.push(cap.path);
            const capLabel = [cap.targetApp, cap.targetWindow].filter(Boolean).join(" — ");
            if (capLabel) {
              ctx = capLabel;
              setContextLabel(capLabel);
            }
          } catch {
            // Proceed voice-only if Screen Recording isn't enabled yet.
          }
        }
        if (pickedRef.current.agent === "local" || id === "freefall-local") {
          const reply = await api.localLlmChat(priorHistory, text, attachments[0] ?? null);
          busyRef.current = false;
          setBusy(false);
          if (reply) {
            const { cleanText, actions } = extractPlannerActions(reply);
            if (cleanText) {
              setLiveCaption(cleanText);
              setMessages((prev) => [...prev, { role: "a", text: cleanText }]);
              speakFreefall(cleanText);
            }
            for (const act of actions) {
              await proposeScreenAction(act);
            }
          }
          return;
        }
        const modeNote =
          modeRef.current === "guide"
            ? " Tryb Prowadź: tylko wyjaśniaj i wskazuj elementy, nie klikaj sam."
            : modeRef.current === "dry-run"
              ? " Tryb Symulacja: opisz planowane kliknięcia bez wykonywania."
              : " Tryb Steruj: wykonuj polecenia na ekranie.";
        const privNote = privateModeRef.current ? " Tryb prywatny: analizuj wyłącznie aktywne okno." : "";
        const wire = `[Desk Freefall — pływający asystent głosowy nad systemem${ctx ? ` · aktywne okno: ${ctx}` : ""}.${modeNote}${privNote} Odpowiadaj bardzo krótko i naturalnie po polsku (1–2 zdania). Gdy użytkownik prosi o kliknięcie, otwarcie aplikacji lub wpisanie tekstu, dopisz na końcu jedną linię: [AKCJA: click {"target":"<nazwa>"}] lub [AKCJA: type {"target":"<pole>","text":"<tekst>"}] lub [AKCJA: open_app {"app":"<nazwa>"}].]\n${text}`;
        await api.chatSend(id, wire, attachments);
      } catch (e) {
        busyRef.current = false;
        setBusy(false);
        setLiveCaption(String(e));
        setMessages((prev) => [...prev, { role: "err", text: String(e) }]);
      }
    },
    [contextLabel, ensureChat, executePendingAction, proposeScreenAction, screenVision, speakFreefall],
  );

  const sendPromptRef = useRef(sendPrompt);
  sendPromptRef.current = sendPrompt;

  // Register listeners ONCE on mount; keep continuous hands-free mic alive!
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let alive = true;
    const offs: (() => void)[] = [];
    const track = (p: Promise<() => void>) =>
      void p.then((off) => (alive ? offs.push(off) : off())).catch(() => {});

    track(
      api.onChatEvent((ev: ChatEvent) => {
        if (!chatIdRef.current || ev.chatId !== chatIdRef.current) return;
        if (ev.type === "text_delta" && ev.text) {
          replyAccRef.current += ev.text;
          const preview = extractPlannerActions(replyAccRef.current).cleanText;
          if (preview) setLiveCaption(preview);
          setMessages((prev) => {
            const last = prev[prev.length - 1];
            if (last?.role === "a") {
              return [...prev.slice(0, -1), { role: "a", text: last.text + ev.text }];
            }
            return [...prev, { role: "a", text: ev.text }];
          });
        } else if (ev.type === "turn_end") {
          busyRef.current = false;
          setBusy(false);
          const { cleanText, actions } = extractPlannerActions(replyAccRef.current);
          if (cleanText) setLiveCaption(cleanText);
          if (actions.length > 0) {
            setMessages((prev) => {
              const last = prev[prev.length - 1];
              if (last?.role === "a") {
                return [...prev.slice(0, -1), { role: "a", text: cleanText || last.text }];
              }
              return prev;
            });
            for (const act of actions) {
              void proposeScreenActionRef.current(act);
            }
          }
          speakFreefall(cleanText);
        } else if (ev.type === "error") {
          if (isRateLimitError(ev.message) && lastUserPromptRef.current && exhaustedRef.current.size < 4) {
            const failed = pickedRef.current;
            exhaustedRef.current.add(`${failed.agent}:${failed.accountId ?? ""}`);
            manualModelRef.current = false;
            resetChat();
            void pickBestWithQuota(exhaustedRef.current).then((next) => {
              setLiveCaption(`Limit w ${failed.label} — przełączam na ${next.label}…`);
              void sendPromptRef.current(lastUserPromptRef.current, true);
            });
            return;
          }
          busyRef.current = false;
          setBusy(false);
          setLiveCaption(ev.message);
          setMessages((prev) => [...prev, { role: "err", text: ev.message }]);
        }
      }),
    );

    track(
      api.onVoiceLevel((ev) => {
        setMicLevel(ev.muted ? 0 : ev.level);
      }),
    );

    track(
      api.onVoicePartial((ev) => {
        if (!visibleRef.current || !ownedMicRef.current) return;
        if (ev.owner && ev.owner !== "chat") return;
        if (ownCaptureIdRef.current !== null && ev.captureId !== undefined && ev.captureId !== ownCaptureIdRef.current) return;
        if (speakingRef.current || busyRef.current) return;
        const t = ev.text.trim();
        if (t) {
          setLiveCaption(`Słyszę: ${t}`);
          // For native subscription dictation (Claude / Antigravity / Codex), auto-commit
          // after a 1.5s speech pause so hands-free Freefall works smoothly without Whisper.
          if (getDictationProvider() !== "local" && getMicTriggerMode() === "live") {
            if (nativePartialCommitTimerRef.current !== null) {
              window.clearTimeout(nativePartialCommitTimerRef.current);
            }
            nativePartialCommitTimerRef.current = window.setTimeout(() => {
              nativePartialCommitTimerRef.current = null;
              if (visibleRef.current && ownedMicRef.current && listeningRef.current && !busyRef.current) {
                void stopMic(true);
              }
            }, 1500);
          }
        }
      }),
    );

    track(
      api.onVoiceState((ev) => {
        if (!visibleRef.current || !ownedMicRef.current) return;
        if (ev.owner !== "chat") return;
        if (ev.listening) {
          if (ev.captureId !== undefined) {
            if (ownCaptureIdRef.current === null) {
              ownCaptureIdRef.current = ev.captureId;
            } else if (ownCaptureIdRef.current !== ev.captureId) {
              // Another chat dictation session took ownership of the mic — yield cleanly.
              ownedMicRef.current = false;
              ownCaptureIdRef.current = null;
              listeningRef.current = false;
              setListening(false);
              return;
            }
          }
          listeningRef.current = true;
          setListening(true);
        } else if (
          ownCaptureIdRef.current === null ||
          ev.captureId === undefined ||
          ev.captureId === ownCaptureIdRef.current
        ) {
          listeningRef.current = false;
          setListening(false);
        }
      }),
    );

    track(
      api.onVoiceSpeaking((ev) => {
        if (!visibleRef.current) return;
        const isStart = ev.state === "start";
        speakingRef.current = isStart;
        setSpeaking(isStart);
        if (!isStart) {
          lastSpokenRef.current = { text: lastSpokenRef.current.text, at: Date.now() };
          // Only resume Freefall continuous mic when Freefall itself is open & owns the mic!
          if (visibleRef.current && ownedMicRef.current && !mutedRef.current && getMicTriggerMode() === "live" && !listeningRef.current) {
            void startContinuousMicRef.current(true);
          }
        }
      }),
    );

    track(
      api.onVoiceError((ev) => {
        if (!visibleRef.current || !ownedMicRef.current) return;
        if (ev.owner && ev.owner !== "chat") return;
        ownedMicRef.current = false;
        ownCaptureIdRef.current = null;
        listeningRef.current = false;
        setListening(false);
        awaitingFinalUntilRef.current = 0;
        if (ev.message) {
          setLiveCaption(ev.message);
          setMessages((prev) => [...prev, { role: "err", text: ev.message }]);
        }
      }),
    );

    track(
      api.onVoiceFinal((ev) => {
        if (!visibleRef.current || !ownedMicRef.current) return;
        const now = Date.now();
        const awaiting = awaitingFinalUntilRef.current > now;
        if ((!listeningRef.current && !awaiting) || speakingRef.current) return;
        if (ev.owner && ev.owner !== "chat") return;
        if (ownCaptureIdRef.current !== null && ev.captureId !== undefined && ev.captureId !== ownCaptureIdRef.current) return;
        const text = ev.text.trim();
        if (!text) return;
        if (isLikelySelfEcho(text, lastSpokenRef.current.text, now - lastSpokenRef.current.at)) {
          return;
        }
        if (text === lastVoiceRef.current.text && now - lastVoiceRef.current.at < 1500) {
          return;
        }
        lastVoiceRef.current = { text, at: now };
        awaitingFinalUntilRef.current = 0;
        // CRITICAL: in continuous hands-free mode with local VAD, keep listening seamlessly;
        // with native subscription dictation, the capture already finalized on commit and will
        // resume automatically once the reply finishes speaking (or if TTS is off).
        if (getMicTriggerMode() === "ptt") {
          listeningRef.current = false;
          setListening(false);
          void api.voiceStop().catch(() => {});
        }
        void sendPromptRef.current(text);
      }),
    );

    track(
      listen<{ action: "click" | "type"; target: string; text?: string }>(
        "freefall://proposed-action",
        ({ payload }) => {
          if (payload?.target) {
            void proposeScreenActionRef.current({
              action: payload.action,
              target: payload.target,
              text: payload.text,
            });
          }
        },
      ),
    );

    track(
      listen<{ prompt?: string | null; autoListen?: boolean }>("freefall://opened", ({ payload }) => {
        visibleRef.current = true;
        void refreshContext();
        if (!manualModelRef.current) void pickBestWithQuota();
        inputRef.current?.focus();
        if (payload?.prompt) {
          void sendPromptRef.current(payload.prompt);
        }
        // Always start continuous hands-free listening when Freefall opens!
        if (payload?.autoListen !== false && getMicTriggerMode() === "live") {
          void startContinuousMicRef.current(true);
        }
      }),
    );

    track(
      listen("freefall://closed", () => {
        visibleRef.current = false;
        ownedMicRef.current = false;
        ownCaptureIdRef.current = null;
        void stopMic(false);
        void api.voiceSpeakStop().catch(() => {});
      }),
    );

    void refreshContext();
    void pickBestWithQuota();
    inputRef.current?.focus();

    const params = new URLSearchParams(window.location.hash.split("?")[1] ?? "");
    const initial = params.get("prompt");
    if (initial) {
      void sendPromptRef.current(initial);
    }
    // Auto-start continuous hands-free listening immediately on launch (zero clicking!).
    if (getMicTriggerMode() === "live" || params.get("listen") === "1") {
      void startContinuousMicRef.current(true);
    }

    const onDefaultsChanged = () => {
      manualModelRef.current = false;
      resetChat();
      void pickBestWithQuota();
    };
    window.addEventListener(VOICE_DEFAULTS_EVENT, onDefaultsChanged);
    window.addEventListener("storage", onDefaultsChanged);

    return () => {
      alive = false;
      window.removeEventListener(VOICE_DEFAULTS_EVENT, onDefaultsChanged);
      window.removeEventListener("storage", onDefaultsChanged);
      offs.forEach((o) => o());
    };
  }, [pickBestWithQuota, refreshContext, resetChat, speakFreefall, stopMic]);

  // Enter confirms a pending click proposal; Esc cancels proposal first or hides Freefall.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter" && pendingActionRef.current && !inputRef.current?.value.trim()) {
        e.preventDefault();
        void executePendingAction(pendingActionRef.current);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        const now = Date.now();
        const isDoubleEsc = now - lastEscAtRef.current < 650;
        lastEscAtRef.current = now;
        if (isDoubleEsc || busyRef.current || pendingActionRef.current) {
          setPendingAction(null);
          busyRef.current = false;
          setBusy(false);
          if (chatIdRef.current && startedRef.current) {
            void api.chatInterrupt(chatIdRef.current).catch(() => {});
          }
          void api.voiceSpeakStop().catch(() => {});
          setLiveCaption(isDoubleEsc ? "Zatrzymano awaryjnie (Esc×2)." : "Anulowano.");
          if (!isDoubleEsc) return;
          return;
        }
        visibleRef.current = false;
        ownedMicRef.current = false;
        ownCaptureIdRef.current = null;
        void stopMic(false);
        void api.voiceSpeakStop().catch(() => {});
        void api.freefallClose().catch(() => {});
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [executePendingAction, stopMic]);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendPrompt(input);
  };

  const emergencyStop = () => {
    setPendingAction(null);
    busyRef.current = false;
    setBusy(false);
    if (chatIdRef.current && startedRef.current) {
      void api.chatInterrupt(chatIdRef.current).catch(() => {});
    }
    void api.voiceSpeakStop().catch(() => {});
    setLiveCaption("Zatrzymano awaryjnie.");
  };

  const orbState = muted
    ? "muted"
    : busy
      ? "thinking"
      : speaking
        ? "speaking"
        : listening
          ? "listening"
          : "idle";
  const ringScale = listening && !muted ? 1 + Math.min(0.65, micLevel * 0.75) : 1;

  return (
    <div className="ff-root">
      <div className={`ff-shell${expanded ? " is-expanded" : ""}`}>
        {expanded && messages.length > 0 && (
          <div className="ff-reply-area" ref={logRef} aria-live="polite">
            {messages.map((m, i) => (
              <div
                key={i}
                className={`ff-msg ${
                  m.role === "u" ? "is-user" : m.role === "err" ? "is-error" : "is-agent"
                }`}
              >
                {m.text}
              </div>
            ))}
          </div>
        )}

        {pendingAction && (
          <div className="ff-proposal" role="region" aria-label="Propozycja kliknięcia">
            <MousePointerClick size={14} className="ff-proposal-icon" aria-hidden="true" />
            <span className="ff-proposal-text">
              {pendingAction.action === "type" ? "Wpisz" : "Kliknij"} <strong>{pendingAction.label}</strong>
              {pendingAction.app ? ` · ${pendingAction.app}` : ""}
              {pendingAction.source ? ` (${pendingAction.source === "ax" ? "AX" : "2B"} · ${pendingAction.ms ?? 0} ms)` : ""}
            </span>
            <button
              type="button"
              className="ff-prop-btn is-allow"
              onClick={() => void executePendingAction(pendingAction)}
            >
              <Check size={12} /> {pendingAction.action === "type" ? "Wpisz" : "Kliknij"}
            </button>
            <button
              type="button"
              className="ff-prop-btn is-deny"
              onClick={() => setPendingAction(null)}
            >
              Odrzuć
            </button>
          </div>
        )}

        {!expanded && liveCaption && (
          <div className="ff-caption" aria-live="polite" onClick={() => messages.length > 0 && setExpanded(true)}>
            <span className="ff-caption-text">{liveCaption}</span>
          </div>
        )}

        {/* Freefall control bar: Drive / Guide / Dry-Run / Private / Active App / TTS / Emergency Stop */}
        <div className="ff-modebar" data-tauri-drag-region>
          <div className="ff-modes" role="group" aria-label="Tryb Freefall">
            <button
              type="button"
              className={`ff-mode-btn${mode === "drive" ? " is-on" : ""}`}
              onClick={() => setMode("drive")}
              title="Steruj — klika i wpisuje na ekranie (z potwierdzeniem lub automatycznie)"
            >
              <MousePointerClick size={11} /> Steruj
            </button>
            <button
              type="button"
              className={`ff-mode-btn${mode === "guide" ? " is-on" : ""}`}
              onClick={() => setMode("guide")}
              title="Prowadź — wyjaśnia i wskazuje kursorem bez klikania"
            >
              <Eye size={11} /> Prowadź
            </button>
            <button
              type="button"
              className={`ff-mode-btn${mode === "dry-run" ? " is-on" : ""}`}
              onClick={() => setMode("dry-run")}
              title="Symulacja (Dry-Run) — planuje i pokazuje współrzędne bez ruchu myszką"
            >
              <FlaskConical size={11} /> Symulacja
            </button>
          </div>

          <button
            type="button"
            className={`ff-mode-btn ff-priv-btn${privateMode ? " is-on" : ""}`}
            aria-pressed={privateMode}
            onClick={() => setPrivateMode((v) => !v)}
            title="Tryb prywatny — widzi wyłącznie aktywne okno"
          >
            <Lock size={10} /> {privateMode ? "Prywatny" : "Ekran"}
          </button>

          {contextLabel && (
            <button
              type="button"
              className="ff-ctx-chip"
              onClick={() => void refreshContext()}
              title={`Aktywne okno: ${contextLabel} (kliknij, aby odświeżyć)`}
            >
              <span>{contextLabel.split(" — ")[0]}</span>
              <RefreshCw size={9} />
            </button>
          )}

          <div className="ff-modebar-right">
            <button
              type="button"
              className={`ff-mini-btn${!speakReplies ? " is-muted" : ""}`}
              onClick={() => {
                setSpeakReplies((v) => {
                  if (v) void api.voiceSpeakStop().catch(() => {});
                  return !v;
                });
              }}
              title={speakReplies ? "Wycisz głos asystenta" : "Włącz głos asystenta"}
              aria-label={speakReplies ? "Wycisz głos" : "Włącz głos"}
            >
              {speakReplies ? <Volume2 size={11} /> : <VolumeX size={11} />}
            </button>
            {(busy || speaking || pendingAction) && (
              <button
                type="button"
                className="ff-stop-btn"
                onClick={emergencyStop}
                title="Zatrzymaj awaryjnie (Esc×2)"
              >
                <OctagonX size={11} /> STOP
              </button>
            )}
          </div>
        </div>

        <div className="ff-pill" data-tauri-drag-region>
          <button
            type="button"
            className="ff-orb-wrap"
            onClick={() => void toggleMute()}
            title={muted ? "Wznów ciągłe słuchanie" : "Wycisz mikrofon"}
            aria-label={muted ? "Wznów słuchanie" : "Wycisz mikrofon"}
          >
            <span
              className="ff-orb-ring"
              data-state={orbState}
              style={{ transform: `scale(${ringScale.toFixed(3)})` }}
              aria-hidden="true"
            />
            <span className="ff-orb" data-state={orbState}>
              {muted ? <MicOff size={13} /> : <Mic size={13} />}
            </span>
          </button>

          <form className="ff-input-form" onSubmit={onSubmit}>
            <input
              ref={inputRef}
              type="text"
              className="ff-input"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={
                muted
                  ? "Mikrofon wyciszony — kliknij kulę"
                  : busy
                    ? "Myślę…"
                    : speaking
                      ? "Mówię…"
                      : listening
                        ? `Słucham cały czas${contextLabel ? ` · ${contextLabel.split(" — ")[0]}` : ""}…`
                        : "Mów po polsku lub napisz…"
              }
              aria-label="Polecenie głosowe lub tekstowe"
            />
          </form>

          <div className="ff-actions">
            <button
              type="button"
              className="ff-agent-chip"
              onClick={cycleModel}
              title="Kliknij, aby przełączyć model"
            >
              {picked.label}
            </button>
            {messages.length > 0 && (
              <button
                type="button"
                className="ff-icon-btn"
                onClick={() => setExpanded((v) => !v)}
                title={expanded ? "Zwiń historię" : "Pokaż historię"}
                aria-label={expanded ? "Zwiń historię" : "Pokaż historię"}
              >
                {expanded ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
              </button>
            )}
            {input.trim() && (
              <button
                type="button"
                className="ff-icon-btn is-send"
                disabled={busy}
                onClick={() => void sendPrompt(input)}
                aria-label="Wyślij"
              >
                <Send size={13} />
              </button>
            )}
            <button
              type="button"
              className="ff-icon-btn is-close"
              onClick={() => {
                visibleRef.current = false;
                ownedMicRef.current = false;
                ownCaptureIdRef.current = null;
                void stopMic(false);
                void api.voiceSpeakStop().catch(() => {});
                void api.freefallClose();
              }}
              title="Zamknij (Esc)"
              aria-label="Zamknij"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
