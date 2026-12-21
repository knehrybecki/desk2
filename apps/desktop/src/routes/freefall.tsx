import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import { Check, MousePointerClick, Send, X } from "lucide-react";
import type { ChatEvent } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { cleanForSpeech } from "@/lib/callModel";
import { isLikelySelfEcho } from "@/lib/callEngine";
import { extractPlannerActions, parseFastPolishCommand, type ParsedPlannerAction } from "@/lib/fastCommands";
import {
  getClickApprovalMode,
  getClickGrounderMode,
  getDefaultVoiceAgent,
  resolveTtsEngineForAgent,
  setDefaultVoiceAgent,
  VOICE_DEFAULTS_EVENT,
} from "@/lib/voiceDefaults";
import {
  isRateLimitError,
  selectBestAvailableAgent,
  type AvailableAgentPick,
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
  { agent: "local", model: null, accountId: null, label: "Lokalny (Desk)", usedPercent: 0 },
  { agent: "codex", model: "gpt-6.2-sol", accountId: null, label: "Codex", usedPercent: 0 },
  { agent: "claude", model: null, accountId: null, label: "Claude", usedPercent: 0 },
  { agent: "gemini", model: null, accountId: null, label: "Gemini", usedPercent: 0 },
];

function preferredVoiceAgent(): "local" | "claude" | "codex" | "gemini" {
  return getDefaultVoiceAgent();
}

export function FreefallView() {
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<FreefallMsg[]>([]);
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const screenVision = true;
  const speakReplies = true;
  const [picked, setPicked] = useState<FreefallModelPick>(() => {
    const pref = preferredVoiceAgent();
    return FREEFALL_MODELS.find((m) => m.agent === pref) ?? FREEFALL_MODELS[1];
  });
  const [contextLabel, setContextLabel] = useState<string>("Ekran gotowy");
  const [pendingAction, setPendingAction] = useState<PendingClickAction | null>(null);
  const pendingActionRef = useRef<PendingClickAction | null>(null);
  pendingActionRef.current = pendingAction;
  const orbDownAtRef = useRef<number>(0);
  const setLastShot = (_shot: unknown) => {};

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
  const lastVoiceRef = useRef<{ text: string; at: number }>({ text: "", at: 0 });
  const lastStartVoiceAtRef = useRef(0);
  const lastSpokenRef = useRef<{ text: string; at: number }>({ text: "", at: 0 });
  const speakingRef = useRef(false);
  const replyAccRef = useRef("");
  const speakRepliesRef = useRef(speakReplies);
  speakRepliesRef.current = speakReplies;
  const inputRef = useRef<HTMLInputElement>(null);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.documentElement.classList.add("is-freefall");
    return () => document.documentElement.classList.remove("is-freefall");
  }, []);

  // Dynamically resize the floating macOS window so it stays sleek and compact until replying.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const height = messages.length > 0 ? 390 : pendingAction ? 148 : 86;
    void api.freefallResize(height).catch(() => {});
  }, [messages.length, pendingAction]);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [messages]);

  const pickBestWithQuota = useCallback(async (exclude?: ReadonlySet<string>): Promise<FreefallModelPick> => {
    if (!isTauriRuntime()) return FREEFALL_MODELS[0];
    const pref = preferredVoiceAgent();
    const blocked = exclude ?? exhaustedRef.current;
    // Strictly honour the user's chosen voice provider unless it was just rate-limited.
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
      // Accessibility optional; fallback to screen capture label when sending.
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

  const startVoice = useCallback(async (delayMs = 0) => {
    const now = Date.now();
    if (now - lastStartVoiceAtRef.current < 450) return;
    lastStartVoiceAtRef.current = now;
    if (delayMs > 0) {
      listeningRef.current = true;
      setListening(true);
      await new Promise((r) => window.setTimeout(r, delayMs));
      if (!listeningRef.current) return;
    }
    try {
      await api.voiceSpeakStop().catch(() => {});
      listeningRef.current = true;
      setListening(true);
      await api.voiceStart({ language: "pl-PL", owner: "chat" });
    } catch (e) {
      listeningRef.current = false;
      setListening(false);
      setMessages((prev) => [...prev, { role: "err", text: String(e) }]);
    }
  }, []);

  const startVoiceRef = useRef(startVoice);
  startVoiceRef.current = startVoice;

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
            ? `Wpisano tekst w „${act.label}”.`
            : `Kliknięto „${act.label}”${act.app ? ` (${act.app})` : ""}.`;
        setMessages((prev) => [...prev, { role: "a", text: msg }]);
        speakFreefall(msg);
      } catch (e) {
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
          setMessages((prev) => [...prev, { role: "a", text: msg }]);
          speakFreefall(msg);
          return true;
        } catch (e) {
          setMessages((prev) => [...prev, { role: "err", text: String(e) }]);
          return true;
        }
      }
      if (directive.action === "click" || directive.action === "type") {
        const approval = getClickApprovalMode();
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
        if (hit) {
          // Point the cursor at the target so the user sees exactly what Desk proposes.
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
        if (approval === "dry-run") {
          const msg = `Podgląd (bez klikania): wskazałem „${proposed.label}”${proposed.source ? ` (${proposed.source}, ${proposed.ms ?? 0} ms)` : ""}.`;
          setMessages((prev) => [...prev, { role: "a", text: msg }]);
          speakFreefall(msg);
          return true;
        }
        if (approval === "safe" && proposed.action === "click") {
          await executePendingAction(proposed);
          return true;
        }
        setPendingAction(proposed);
        const promptMsg =
          proposed.action === "type"
            ? `Wskazałem „${proposed.label}”. Wpisać tekst? (Enter = tak, Esc = nie)`
            : `Wskazałem „${proposed.label}”${proposed.app ? ` w ${proposed.app}` : ""}. Kliknąć? (Enter = tak, Esc = nie)`;
        setMessages((prev) => [...prev, { role: "a", text: promptMsg }]);
        speakFreefall(proposed.action === "type" ? `Wpisać tekst w ${proposed.label}?` : `Kliknąć ${proposed.label}?`);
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
      // Voice confirmation when a click/type proposal is waiting!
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
          setMessages((prev) => [...prev, { role: "a", text: "Anulowano akcję." }]);
          return;
        }
      }
      // OpenSky-style 0 ms deterministic Polish fast path (zero LLM round-trip!).
      if (!isRetry) {
        const fast = parseFastPolishCommand(text);
        if (fast) {
          setInput("");
          if (fast.kind === "stop") {
            setPendingAction(null);
            void api.voiceSpeakStop().catch(() => {});
            void api.voiceStop().catch(() => {});
            return;
          }
          setMessages((prev) => [...prev, { role: "u", text }]);
          const handled = await proposeScreenAction(
            fast.kind === "open_app"
              ? { action: "open_app", app: fast.app }
              : fast.kind === "click"
                ? { action: "click", target: fast.target }
                : { action: "type", target: fast.target, text: fast.text },
          );
          if (handled) return;
          // If AX/2B couldn't ground the target directly, fall through to the Planner with full vision!
        }
      }
      lastUserPromptRef.current = text;
      busyRef.current = true;
      setInput("");
      setBusy(true);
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
            setLastShot(cap);
            if (cap.path) attachments.push(cap.path);
            const capLabel = [cap.targetApp, cap.targetWindow].filter(Boolean).join(" — ");
            if (capLabel) {
              ctx = capLabel;
              setContextLabel(capLabel);
            }
          } catch {
            // Proceed without image if Screen Recording isn't enabled yet.
          }
        }
        if (pickedRef.current.agent === "local" || id === "freefall-local") {
          const reply = await api.localLlmChat(priorHistory, text, attachments[0] ?? null);
          busyRef.current = false;
          setBusy(false);
          if (reply) {
            const { cleanText, actions } = extractPlannerActions(reply);
            if (cleanText) {
              setMessages((prev) => [...prev, { role: "a", text: cleanText }]);
              speakFreefall(cleanText);
            }
            for (const act of actions) {
              await proposeScreenAction(act);
            }
          }
          return;
        }
        const wire = `[Desk Freefall — pływający asystent nad systemem${ctx ? ` · aktywne okno: ${ctx}` : ""}. Odpowiadaj krótko i konkretnie po polsku. Jeśli użytkownik prosi o kliknięcie, otwarcie aplikacji lub wpisanie tekstu, dopisz na samym końcu jedną linię: [AKCJA: click {"target":"<nazwa>"}] lub [AKCJA: type {"target":"<pole>","text":"<tekst>"}] lub [AKCJA: open_app {"app":"<nazwa>"}].]\n${text}`;
        await api.chatSend(id, wire, attachments);
      } catch (e) {
        busyRef.current = false;
        setBusy(false);
        setMessages((prev) => [...prev, { role: "err", text: String(e) }]);
      }
    },
    [contextLabel, ensureChat, executePendingAction, proposeScreenAction, screenVision, speakFreefall],
  );

  const sendPromptRef = useRef(sendPrompt);
  sendPromptRef.current = sendPrompt;

  // Register Tauri listeners ONCE on mount (zero duplicate listeners!).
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
          const spoken = cleanForSpeech(cleanText);
          const engine = resolveTtsEngineForAgent(pickedRef.current.agent);
          if (speakRepliesRef.current && spoken && engine) {
            lastSpokenRef.current = { text: spoken, at: Date.now() };
            void api.voiceSpeak(spoken, engine).catch(() => {});
          }
        } else if (ev.type === "error") {
          // Automatic failover when the chosen model/account hits its usage limit!
          if (isRateLimitError(ev.message) && lastUserPromptRef.current && exhaustedRef.current.size < 4) {
            const failed = pickedRef.current;
            exhaustedRef.current.add(`${failed.agent}:${failed.accountId ?? ""}`);
            manualModelRef.current = false;
            resetChat();
            void pickBestWithQuota(exhaustedRef.current).then((next) => {
              setMessages((prev) => [
                ...prev,
                { role: "a", text: `Limit w ${failed.label} — przełączam na ${next.label}…` },
              ]);
              void sendPromptRef.current(lastUserPromptRef.current, true);
            });
            return;
          }
          busyRef.current = false;
          setBusy(false);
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
      api.onVoiceState((ev) => {
        if (ev.owner === "chat") {
          listeningRef.current = Boolean(ev.listening);
          setListening(Boolean(ev.listening));
        }
      }),
    );

    track(
      api.onVoiceSpeaking((ev) => {
        speakingRef.current = ev.state === "start";
        if (ev.state === "end") {
          lastSpokenRef.current = { text: lastSpokenRef.current.text, at: Date.now() };
        }
      }),
    );

    track(
      api.onVoiceFinal((ev) => {
        if (!listeningRef.current || speakingRef.current) return;
        if (ev.owner && ev.owner !== "chat") return;
        const text = ev.text.trim();
        if (!text) return;
        const now = Date.now();
        if (isLikelySelfEcho(text, lastSpokenRef.current.text, now - lastSpokenRef.current.at)) {
          return;
        }
        if (text === lastVoiceRef.current.text && now - lastVoiceRef.current.at < 1500) {
          return;
        }
        lastVoiceRef.current = { text, at: now };
        listeningRef.current = false;
        setListening(false);
        void api.voiceStop().catch(() => {});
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
        void refreshContext();
        if (!manualModelRef.current) void pickBestWithQuota();
        inputRef.current?.focus();
        if (payload?.prompt) {
          void sendPromptRef.current(payload.prompt);
        } else if (payload?.autoListen) {
          void startVoiceRef.current(0);
        }
      }),
    );

    void refreshContext();
    void pickBestWithQuota();
    inputRef.current?.focus();

    const params = new URLSearchParams(window.location.hash.split("?")[1] ?? "");
    const initial = params.get("prompt");
    const autoListen = params.get("listen") === "1";
    if (initial) {
      void sendPromptRef.current(initial);
    } else if (autoListen) {
      void startVoiceRef.current(0);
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
  }, [pickBestWithQuota, refreshContext, resetChat]);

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
        if (pendingActionRef.current) {
          setPendingAction(null);
          return;
        }
        if (listeningRef.current) {
          listeningRef.current = false;
          setListening(false);
          void api.voiceStop().catch(() => {});
        }
        void api.voiceSpeakStop().catch(() => {});
        void api.freefallClose().catch(() => {});
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [executePendingAction]);

  const toggleVoice = async () => {
    if (listeningRef.current) {
      listeningRef.current = false;
      setListening(false);
      await api.voiceStop().catch(() => {});
      return;
    }
    await startVoice(0);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendPrompt(input);
  };

  const orbState = busy ? "thinking" : listening ? "listening" : "idle";
  const orbScale = listening ? 1 + micLevel * 0.28 : 1;

  return (
    <div className="ff-root">
      <div className="ff-card">
        {messages.length > 0 && (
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

        <div className="ff-bar" data-tauri-drag-region>
          <button
            type="button"
            className="ff-orb"
            data-state={orbState}
            style={{ transform: `scale(${orbScale.toFixed(3)})` }}
            onPointerDown={() => {
              orbDownAtRef.current = Date.now();
              if (!listeningRef.current) void startVoice(0);
            }}
            onPointerUp={() => {
              const heldMs = Date.now() - orbDownAtRef.current;
              // Hold > 350 ms acts as Push-to-Talk (release to send immediately); short tap toggles.
              if (heldMs >= 350 && listeningRef.current) {
                listeningRef.current = false;
                setListening(false);
                void api.voiceStop().catch(() => {});
              }
            }}
            onClick={() => {
              const heldMs = Date.now() - orbDownAtRef.current;
              if (heldMs < 350 && listeningRef.current && Date.now() - lastStartVoiceAtRef.current > 450) {
                void toggleVoice();
              }
            }}
            title={listening ? "Zwolnij lub kliknij, aby wysłać" : "Kliknij lub przytrzymaj, aby mówić po polsku"}
            aria-label={listening ? "Zatrzymaj słuchanie" : "Mów po polsku"}
          />

          <form className="ff-input-form" onSubmit={onSubmit}>
            <input
              ref={inputRef}
              type="text"
              className="ff-input"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={
                listening
                  ? "Słucham po polsku…"
                  : busy
                    ? "Myślę…"
                    : "Powiedz lub napisz po polsku…"
              }
              aria-label="Polecenie głosowe lub tekstowe"
            />
          </form>

          <div className="ff-actions">
            <button
              type="button"
              className="ff-agent-chip"
              onClick={cycleModel}
              title="Kliknij, aby przełączyć agenta"
            >
              {picked.label}
            </button>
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
                void api.voiceStop().catch(() => {});
                void api.voiceSpeakStop().catch(() => {});
                void api.freefallClose();
              }}
              title="Wyłącz"
              aria-label="Wyłącz"
            >
              <X size={15} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
