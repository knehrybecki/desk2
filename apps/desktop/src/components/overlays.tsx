import { UnsavedFiles } from "@/components/UnsavedFiles";
import { useFileDrafts } from "@/lib/fileDrafts";
import { useEffect, useRef, useState } from "react";
import { MessageSquareText, Mic, MicOff, Monitor, Send, X } from "lucide-react";
import { mapAvatarState, type SessionInfo, type Update } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { updateProgressView, type UpdateProgress } from "@/lib/updateProgress";
import { AgentAvatar } from "@/components/AgentAvatar";
import { VoiceAvatar } from "@/components/VoiceAvatar";
import { useT, usePrefs } from "@/state/prefs";
import { isLinux, isWindows } from "@/lib/platform";
import { FaceUnlockTrigger, faceUnlockCameraWanted } from "@/gestures/faceUnlockModel";
import { FaceUnlockWatch } from "@/lib/faceUnlockWatch";
import { startCallRingtone } from "@/lib/callRingtone";
import { Dialog, DialogFoot } from "@/components/ui/dialog";
import { ButtonSpinner } from "@/components/ui/button";
import { LiveStage } from "@/components/LiveStage";
import { ScreenBlindNotice } from "@/components/ScreenBlindNotice";
import { useTr } from "@/dc/useTr";
import { nextCaption, type LiveCaption, type LiveMode } from "@/lib/liveStage";
import "@/styles/live-voice.css";

/**
 * Lock screen (Artboard-k8x5 `.lock`). lock_desk / unlock_desk are real. With "Twarz do odblokowania" on, a face looking at
 * the screen for ~1 s only opens the system prompt (Touch ID / Windows Hello); the OS verifies who it is, never Desk.
 */
export function LockOverlay({ onUnlocked, toast }: { onUnlocked: () => void; toast: (text: string) => void }) {
  const t = useT();
  const { faceUnlock } = usePrefs();
  const linux = isLinux();
  const windows = isWindows();
  const [busy, setBusy] = useState(false);
  const [pwd, setPwd] = useState(linux);
  const [password, setPassword] = useState("");
  const trigger = useRef(new FaceUnlockTrigger()).current;
  const pwdInput = useRef<HTMLInputElement>(null);
  const unlockBtn = useRef<HTMLButtonElement>(null);

  const unlock = (password?: string) => {
    if (!trigger.begin()) return;
    setBusy(true);
    api
      .unlockDesk(password)
      .then(() => {
        trigger.finish(performance.now(), true);
        onUnlocked();
        toast(t("lock.unlocked"));
      })
      .catch((e) => {
        trigger.finish(performance.now(), false);
        toast(t("lock.failed", { e: String(e) }));
      })
      .finally(() => setBusy(false));
  };
  const unlockRef = useRef(unlock);
  unlockRef.current = unlock;

  // Move focus into the lock screen on mount so it never stays inside a background terminal or input.
  useEffect(() => {
    if (linux) pwdInput.current?.focus();
    else unlockBtn.current?.focus();
  }, [linux]);

  // The camera runs only while this screen is up and the setting is on; closing the screen or turning it off stops it.
  useEffect(() => {
    if (!faceUnlockCameraWanted(faceUnlock, true, !linux)) return;
    trigger.reset();
    const watch = new FaceUnlockWatch((now, looking) => {
      if (trigger.update(now, looking) === "unlock") {
        trigger.finish(now, true); // release: unlock() claims the slot itself
        unlockRef.current();
      }
    });
    void watch.start();
    return () => watch.stop();
  }, [faceUnlock, linux, trigger]);
  const link = (color: string) => ({ color, textDecoration: "underline" }) as const;

  return (
    <div className="lock" role="dialog" aria-modal="true" aria-label={t("lock.title")}>
      <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
      <div className="title" style={{ color: "#F4F4F5" }}>{t("lock.title")}</div>
      <div style={{ color: "#A1A1AA", maxWidth: 360, textAlign: "center" }}>{t("lock.sub")}</div>
      {!linux && (
        <button ref={unlockBtn} type="button" className="btn-primary" disabled={busy} onClick={() => unlock()} style={{ background: "#F4F4F5", color: "#09090B", padding: "10px 20px", borderRadius: 9999, fontWeight: 600 }}>
          {busy ? t("lock.unlocking") : t(windows ? "lock.hello" : "lock.unlock")}
        </button>
      )}
      {faceUnlock && !linux && <div className="lock-face"><span className="lock-face-ring" aria-hidden="true" /><span>{t("lock.faceHint")}</span></div>}
      {pwd && (
        <form className="row" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); unlock(password); }}>
          <input className="field" type="password" ref={pwdInput} autoFocus aria-label={t("lock.pwdLabel")} placeholder={t("lock.pwdLabel")} value={password} onChange={(e) => setPassword(e.target.value)} />
          <button type="submit" className="btn-primary">{t("lock.pwdGo")}</button>
        </form>
      )}
      {!linux && !windows && !pwd && (
        <div className="row" style={{ gap: 12}}>
          <button type="button" onClick={() => setPwd(true)} style={link("#A1A1AA")}>{t("lock.pwd")}</button>
        </div>
      )}
    </div>
  );
}

function dedupeSessions(list: SessionInfo[]): SessionInfo[] {
  const seen = new Set<string>();
  return list.filter((s) => {
    if (!s.slug || seen.has(s.slug)) return false;
    seen.add(s.slug);
    return true;
  });
}

/** "Nowa wersja" dialog (dlg.isUpd). Never automatic; confirms running sessions before restarting. */
export function UpdateDialog({
  update: newest,
  persistent,
  sessions = [],
  onClose,
  onSkip,
  toast,
}: {
  update: Update;
  /** Terminals live in tmux and outlive Desk; on Windows they never do. */
  persistent: boolean;
  sessions?: SessionInfo[];
  onClose: () => void;
  /** The person does not want this version: nothing shows it any more, until a newer one. */
  onSkip: (version: string) => void;
  toast: (text: string) => void;
}) {
  const t = useT();
  // From the first click on: a newer version found meanwhile must not take the place of the one agreed to.
  const [agreed, setAgreed] = useState<Update | null>(null);
  const update = agreed ?? newest;
  const [busy, setBusy] = useState(false);
  const [checkingSessions, setCheckingSessions] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmSessions, setConfirmSessions] = useState<SessionInfo[] | null>(null);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const bar = updateProgressView(progress);
  const unsaved = useFileDrafts().length;
  const runInstall = () => {
    setBusy(true);
    setProgress(null);
    setConfirming(false);
    setConfirmSessions(null);
    api.updateInstall(update.version, setProgress).catch((e) => {
      setBusy(false);
      setAgreed(null);
      toast(t("toast.failed", { e: String(e) }));
    });
  };
  const go = async () => {
    if (busy || checkingSessions) return;
    if (!update.installable) {
      void api.openExternal(update.url);
      return;
    }
    setAgreed(update);
    if (!confirming) {
      let running = dedupeSessions(sessions);
      if (isTauriRuntime()) {
        setCheckingSessions(true);
        try {
          const backend = await api.listSessions();
          if (Array.isArray(backend)) running = dedupeSessions(backend);
        } catch {
          // Fall back to visible + hidden sessions passed via props.
        } finally {
          setCheckingSessions(false);
        }
      }
      if (running.length > 0 || unsaved > 0) {
        setConfirmSessions(running);
        setConfirming(true);
        return;
      }
    }
    runInstall();
  };
  const displayedSessions = confirmSessions ?? dedupeSessions(sessions);
  const noteLines = update.notes?.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => ({ head: /^#+ /.test(line), text: line.replace(/^(#+|[-*]) /, "") })) ?? [];
  return (
    <Dialog onClose={onClose} label={t("upd.title", { v: update.version })}>
      <div className="subheading">{t("upd.title", { v: update.version })}</div>
      <div className="muted" style={{ fontSize: 11 }}>
        {update.installable ? t(persistent ? "upd.note" : "upd.noteEnds") : (update.manualReason || t("upd.manual"))}
      </div>
      {noteLines.length > 0 ? (
        <ul className="muted" tabIndex={0} style={{ margin: 0, paddingLeft: 16, lineHeight: "20px", maxHeight: "44vh", overflow: "hidden auto" }}>
          {noteLines.map((line, i) => line.head
            ? <li key={i} className="ui-strong" style={{ listStyle: "none", marginLeft: -16, marginTop: i ? 8 : 0 }}>{line.text}</li>
            : <li key={i} style={{ listStyle: "disc" }}>{line.text}</li>)}
        </ul>
      ) : (
        <div className="muted" style={{ fontSize: 11 }}>{t("upd.noNotes")}</div>
      )}
      {confirming && displayedSessions.length > 0 && (
        <div className="surface card stack" role="alertdialog" aria-label={t("upd.confirmSessions")} style={{ gap: 6, border: "1px solid var(--amber)" }}>
          <div style={{ fontWeight: 600 }}>{t("upd.confirmSessions")}</div>
          <ul className="mono muted" style={{ margin: 0, paddingLeft: 16, fontSize: 11 }}>
            {displayedSessions.map((s) => (
              <li key={s.slug}>{s.agent} · {s.path.split(/[\\/]/).filter(Boolean).pop() ?? s.path} ({s.slug})</li>
            ))}
          </ul>
        </div>
      )}
      {confirming && <UnsavedFiles />}
      {busy && (
        <div className="row" style={{ gap: 12, alignItems: "center" }}>
          <AgentAvatar id="bot-blob-teal" size="md" state={bar.finished ? "done" : "background"} />
          <div className="stack" style={{ gap: 6, flex: 1, minWidth: 0 }}>
            <div className="bar" role="progressbar" aria-label={t("upd.progress")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={bar.percent}>
              <i style={{ width: bar.width, background: "var(--accent)", transition: "width 0.2s linear" }} />
            </div>
            <span className="mono subtle caption">{bar.size}</span>
          </div>
        </div>
      )}
      <DialogFoot>
        {!agreed && <button type="button" className="btn-quiet" style={{ marginRight: "auto" }} title={t("upd.skipTip")} onClick={() => onSkip(update.version)}>{t("upd.skip")}</button>}
        <button type="button" className="btn-quiet" onClick={confirming ? () => { setConfirming(false); setConfirmSessions(null); setAgreed(null); } : onClose}>{t("upd.later")}</button>
        <button type="button" className="btn-primary" disabled={busy || checkingSessions} data-busy={(busy || checkingSessions) ? "true" : undefined} onClick={() => void go()}>
          {(busy || checkingSessions) && <ButtonSpinner />}
          {busy ? (bar.finished ? t("upd.installing") : t("upd.busy")) : checkingSessions ? t("upd.checking") : !update.installable ? t(update.url.endsWith(".deb") ? "upd.file" : "upd.open") : confirming ? t("upd.installAnyway") : t("upd.go")}
        </button>
      </DialogFoot>
    </Dialog>
  );
}

/** "Zamknąć Desk?" dialog (dlg.isQuit), reachable from the Więcej menu while the dropdown is on. */
export function QuitDialog({
  onClose,
  persistent = false,
  tmuxMissing = false,
}: {
  onClose: () => void;
  persistent?: boolean;
  tmuxMissing?: boolean;
}) {
  const t = useT();
  const cancel = () => {
    void api.cancelSystemQuit().catch(() => {});
    onClose();
  };
  return (
    <Dialog onClose={cancel} label={t("quit.title")} small>
      <div className="subheading">{t("quit.title")}</div>
      <div className="muted">{t(persistent ? "quit.sub" : "quit.subNoTmux")}</div>
      {!persistent && tmuxMissing && (
        <div className="muted caption">{t("quit.tmuxHint")}</div>
      )}
      <UnsavedFiles />
      <DialogFoot>
        <button type="button" className="btn-quiet" onClick={cancel}>{t("common.cancel")}</button>
        <button type="button" className="btn-primary" onClick={() => void api.quitDesk()}>{t("quit.go")}</button>
      </DialogFoot>
    </Dialog>
  );
}

import { describeCallFolder, formatCallDuration } from "@/lib/callModel";
import { useCall } from "@/state/call";
import { useOptionalRemarks } from "@/state/remarks";
import { useDesk } from "@/state/deskContext";

/** Incoming and active agent call overlay (`.call`), backed by `CallEngine` + Reverb-TTS / system voice. */
export function CallOverlay({ onReply, onBus, toast }: { onReply: (bot?: { id: string; runId?: string }) => void; onBus: () => void; toast: (text: string) => void }) {
  const t = useT();
  const tr = useTr();
  const { engine, state } = useCall();
  const { home, projects, layout, updateLayout } = useDesk();
  const [approved, setApproved] = useState(false);
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [nativeLive, setNativeLive] = useState<{
    engine: string;
    mode: LiveMode;
    caption: LiveCaption | null;
    stage?: string;
    /** It has listened once: from then on "thinking" is about the answer, not about connecting. */
    ready: boolean;
    startedAt: number;
    muted: boolean;
  } | null>(null);
  const [nativeElapsed, setNativeElapsed] = useState(0);
  const [blind, setBlind] = useState<string | null>(null);
  const [inlineNativeLive, setInlineNativeLive] = useState(false);
  const remarks = useOptionalRemarks();
  const logRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onInline = (e: Event) => setInlineNativeLive(Boolean((e as CustomEvent<boolean>).detail));
    window.addEventListener("desk2:inline-native-live", onInline);
    return () => window.removeEventListener("desk2:inline-native-live", onInline);
  }, []);

  useEffect(() => {
    let alive = true;
    let off: (() => void) | null = null;
    void api
      .onVoiceLive((ev) => {
        if (!alive) return;
        const raw = ev as unknown as { kind: string; engine?: string; mode?: string; text?: string };
        const isNativeEngine = raw.engine === "gemini" || raw.engine === "openai" || raw.engine === "claude";
        if (raw.kind === "start" && isNativeEngine && raw.engine) {
          setNativeLive({
            engine: raw.engine,
            mode: (raw.mode as LiveMode) || "thinking",
            caption: null,
            stage: raw.engine === "claude" ? raw.text : undefined,
            ready: false,
            startedAt: Date.now(),
            muted: false,
          });
          setNativeElapsed(0);
          setBlind(null);
        } else if (raw.kind === "blind") {
          setBlind(raw.text ?? null);
        } else if (raw.kind === "status" && isNativeEngine) {
          setNativeLive((prev) => ({
            engine: raw.engine || prev?.engine || "gemini",
            mode: (raw.mode as LiveMode) || prev?.mode || "listening",
            caption: nextCaption(prev?.caption ?? null, raw),
            stage: raw.engine === "claude" && !prev?.ready && raw.mode === "thinking" && !nextCaption(null, raw) ? raw.text : undefined,
            ready: prev?.ready || raw.mode === "listening",
            startedAt: prev?.startedAt ?? Date.now(),
            muted:
              raw.mode === "muted"
                ? true
                : raw.mode === "listening" || raw.mode === "speaking"
                  ? false
                  : (prev?.muted ?? false),
          }));
        } else if (raw.kind === "stop" || raw.kind === "fallback") {
          setNativeLive(null);
          setInlineNativeLive(false);
          setTyping(false);
          if (raw.kind === "fallback" && raw.text) {
            toast(raw.text);
          }
        }
      })
      .then((fn) => {
        if (alive) off = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      alive = false;
      off?.();
    };
  }, []);

  useEffect(() => {
    if (!nativeLive) return;
    const id = window.setInterval(() => {
      setNativeElapsed(Math.max(0, Math.floor((Date.now() - nativeLive.startedAt) / 1000)));
    }, 1000);
    return () => window.clearInterval(id);
  }, [nativeLive]);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [state.lines.length, state.lines[state.lines.length - 1]?.text]);

  useEffect(() => state.phase === "ringing" ? startCallRingtone() : undefined, [state.phase]);
  const call = state.call;

  if (nativeLive && !inlineNativeLive && (!call || (state.phase !== "ringing" && state.phase !== "active"))) {
    const title = nativeLive.engine === "gemini" ? "Antigravity" : nativeLive.engine === "claude" ? "Claude" : "Codex";
    const modeLabel =
      nativeLive.mode === "muted"
        ? t("call.mutedStatus")
        : nativeLive.mode === "speaking"
          ? title
          : nativeLive.mode === "thinking"
            ? nativeLive.stage || tr(nativeLive.ready ? "Myślę…" : "Łączę…")
            : t("call.listeningStatus");
    const sendNative = async () => {
      const text = draft.trim();
      if (!text || submitting) return;
      setSubmitting(true);
      try {
        await api.voiceLiveText(text);
        setDraft("");
      } catch (e) {
        toast(String(e));
      } finally {
        setSubmitting(false);
      }
    };
    const toggleNativeMute = () => {
      setNativeLive((prev) =>
        prev ? { ...prev, muted: !prev.muted, mode: !prev.muted ? "muted" : "listening" } : prev,
      );
      void api.voiceLiveText("__MUTE__").catch(() => {});
    };
    const endNative = () => {
      setNativeLive(null);
      setTyping(false);
      const chat = remarks ? api.voiceLiveChat() : null;
      void api.voiceLiveStop().catch(() => {}).then(() => (chat ? remarks?.send(chat) : undefined));
      toast(t("call.ended"));
    };
    return (
      <LiveStage
        label={title}
        mode={nativeLive.mode}
        status={modeLabel}
        caption={nativeLive.caption}
        time={formatCallDuration(nativeElapsed)}
        onEnd={endNative}
        above={
          <>
            {typing && (
              <div className="live-voice-drawer">
                <form
                  className="row"
                  style={{ width: "100%", gap: 8 }}
                  onSubmit={(event) => {
                    event.preventDefault();
                    void sendNative();
                  }}
                >
                  <input
                    autoFocus
                    className="field grow"
                    placeholder={tr("Wpisz wiadomość do asystenta…")}
                    aria-label={tr("Wpisz wiadomość do asystenta…")}
                    value={draft}
                    disabled={submitting}
                    onChange={(event) => setDraft(event.target.value)}
                  />
                  <button type="submit" className="btn-primary btn-sm" disabled={submitting || !draft.trim()} aria-label={t("agentCalls.sendReply")}>
                    <Send size={14} />
                  </button>
                </form>
              </div>
            )}
            <ScreenBlindNotice text={blind} />
          </>
        }
        actions={
          <>
            <button
              type="button"
              className="live-pill-btn"
              data-muted={nativeLive.muted}
              aria-pressed={nativeLive.muted}
              title={nativeLive.muted ? t("call.unmute") : t("call.mute")}
              aria-label={nativeLive.muted ? t("call.unmute") : t("call.mute")}
              onClick={toggleNativeMute}
            >
              {nativeLive.muted ? <MicOff size={16} /> : <Mic size={16} />}
            </button>
            <button
              type="button"
              className="live-pill-btn"
              data-active={typing}
              aria-pressed={typing}
              title={tr("Wpisz wiadomość")}
              aria-label={tr("Wpisz wiadomość")}
              onClick={() => setTyping((v) => !v)}
            >
              <MessageSquareText size={15} />
            </button>
            <button type="button" className="live-stage-end" onClick={endNative} title={`${t("call.end")} (Esc)`} aria-label={t("call.end")}>
              {tr("Zakończ")}
            </button>
          </>
        }
      />
    );
  }

  if (!call || (state.phase !== "ringing" && state.phase !== "active")) return null;
  if (state.phase === "active" && state.inline) return null;

  const isActive = state.phase === "active";
  const time = formatCallDuration(state.elapsedSec);
  const botConsentNeeded = Boolean(call.botId && call.botWordsNeedOpenai !== false && !layout?.botCallOpenai?.includes(call.botId));
  const answerBotCall = async (grant: boolean) => {
    setSubmitting(true);
    try {
      if (grant && botConsentNeeded && call.botId) {
        const id = call.botId;
        await updateLayout((current) => ({ botCallOpenai: [...new Set([...(current.botCallOpenai ?? []), id])] }));
      }
      if (engine.getSnapshot().call === call) await engine.answer();
    } catch (e) {
      toast(String(e));
    } finally {
      setSubmitting(false);
    }
  };

  const avatarAgent = call.agent || "claude";
  const who = call.title || t("call.who");
  const sub = call.subtitle || t("call.sub");
  const why = call.reason || t("call.why");
  const folder = describeCallFolder(call, home, projects);
  const initialPrompt = call.initialPrompt?.trim() ? call.initialPrompt : "";
  const statusLabel = state.muted
    ? t("call.mutedStatus")
    : state.speaking
      ? t("call.speakingStatus")
      : t("call.listeningStatus");
  const x = <path d="M18 6 6 18M6 6l12 12" />;

  const decline = () => {
    engine.decline();
    toast(t("call.declined"));
  };
  const end = () => {
    engine.end();
    toast(t("call.ended"));
  };
  const approve = () => {
    setApproved(true);
    void engine.sendUserMessage(t("call.y1"));
    toast(t("call.approved"));
  };
  const sendReply = async () => {
    if (!draft.trim() || submitting) return;
    setSubmitting(true);
    try {
      if (isActive) await engine.sendUserMessage(draft, false);
      else await engine.answer(draft);
      if (!engine.getSnapshot().error) setDraft("");
    } finally {
      setSubmitting(false);
    }
  };

  const callAvatarState = mapAvatarState({
    speaking: state.speaking,
    waitingForApproval: state.phase === "ringing",
    busy: state.streamingReply || state.thinking,
  });

  if (isActive) {
    const liveMode = state.muted
      ? "muted"
      : state.speaking
        ? "speaking"
        : state.thinking || state.streamingReply
          ? "thinking"
          : "listening";
    const modeLabel =
      liveMode === "muted"
        ? t("call.mutedStatus")
        : liveMode === "speaking"
          ? t("call.speakingStatus")
          : liveMode === "thinking"
            ? tr("Myślę…")
            : t("call.listeningStatus");
    const lastLine = state.lines[state.lines.length - 1] ?? null;
    return (
      <LiveStage
        label={who}
        mode={liveMode}
        status={modeLabel}
        caption={lastLine && { role: lastLine.role === "u" ? "u" : "a", text: lastLine.text }}
        time={time}
        onEnd={end}
        above={
          <>
            {typing && (
              <div className="live-voice-drawer">
                {state.lines.length > 0 && (
                  <div className="live-voice-log" ref={logRef}>
                    {state.lines.map((l, i) => (
                      <div key={i} className={l.role === "u" ? "ln-u" : "ln-a"}>
                        {l.text}
                      </div>
                    ))}
                  </div>
                )}
                <form
                  className="row"
                  style={{ width: "100%", gap: 8 }}
                  onSubmit={(event) => {
                    event.preventDefault();
                    void sendReply();
                  }}
                >
                  <input
                    autoFocus
                    className="field grow"
                    placeholder="Napisz wiadomość…"
                    aria-label={t("call.reply")}
                    value={draft}
                    disabled={submitting}
                    onChange={(event) => setDraft(event.currentTarget.value)}
                  />
                  <button
                    type="submit"
                    className="btn-primary btn-sm"
                    disabled={submitting || !draft.trim()}
                    aria-label={t("agentCalls.sendReply")}
                  >
                    <Send size={14} />
                  </button>
                </form>
              </div>
            )}

            <ScreenBlindNotice text={state.screenProblem} wanted={state.screenVision} />

            {state.error && (
              <div className="live-voice-error" role="alert">
                <span>{state.error}</span>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 20, height: 20, color: "#fecaca" }}
                  aria-label="Zamknij błąd"
                  onClick={() => engine.clearError()}
                >
                  <X size={12} />
                </button>
              </div>
            )}
          </>
        }
        actions={
          <>
            <button
              type="button"
              className="live-pill-btn"
              data-muted={state.muted}
              aria-pressed={state.muted}
              title={state.muted ? t("call.unmute") : t("call.mute")}
              aria-label={state.muted ? t("call.unmute") : t("call.mute")}
              onClick={() => engine.toggleMute()}
            >
              {state.muted ? <MicOff size={16} /> : <Mic size={16} />}
            </button>

            <button
              type="button"
              className="live-pill-btn"
              data-active={state.screenVision}
              aria-pressed={state.screenVision}
              title="Udostępnij widok ekranu"
              aria-label="Udostępnij widok ekranu"
              onClick={() => engine.toggleScreenVision()}
            >
              <Monitor size={15} />
            </button>

            <button
              type="button"
              className="live-pill-btn"
              data-active={typing}
              aria-pressed={typing}
              title="Transkrypcja i wpisywanie"
              aria-label="Transkrypcja i wpisywanie"
              onClick={() => setTyping((v) => !v)}
            >
              <MessageSquareText size={15} />
            </button>

            {!call.sessionSlug && !approved && call.workflowId && (
              <button type="button" className="btn-primary btn-sm" onClick={approve}>
                {t("call.approve")}
              </button>
            )}

            <button type="button" className="live-stage-end" onClick={end} title={`${t("call.end")} (Esc)`} aria-label={t("call.end")}>
              {tr("Zakończ")}
            </button>
          </>
        }
      />
    );
  }

  return (
    <div className="call" role="dialog" aria-modal="true" aria-label={who}>
      <div className="call-card glass" style={{ maxHeight: "100%", overflowY: "auto" }}>
        <div className="call-av" data-speaking={state.speaking ? "true" : "false"} data-phase={state.phase}>
          <span className="ring" />
          <span className="ring" />
          <span className="ring" />
          <VoiceAvatar id={avatarAgent} size="xl" state={callAvatarState} source="tts" />
        </div>
        <div>
          <div className="title">{who}</div>
          <div className="muted" style={{ marginTop: 4 }}>{sub}</div>
        </div>
        {state.error && <p role="alert" className="t-rose">{state.error}</p>}
        {!isActive ? (
          <>
            <div className="muted" style={{ maxWidth: 360 }}>{why}</div>
            <div
              className="stack"
              style={{
                width: "100%",
                gap: 4,
                padding: "10px 12px",
                borderRadius: 12,
                background: "var(--elevated-2)",
                border: "1px solid var(--hairline-strong)",
                textAlign: "left",
              }}
            >
              <div className="between" style={{ gap: 8, flexWrap: "wrap" }}>
                <span className="subtle" style={{ fontSize: 11 }}>{t("call.folderLabel")}</span>
                <span className="subtle" style={{ fontSize: 11 }}>
                  {folder.readOnly ? t("call.permRead") : t("call.permAsk")}
                </span>
              </div>
              <div style={{ fontSize: 13, fontWeight: 600 }}>
                {folder.name || t("call.noProject")}
              </div>
              <div className="mono muted" style={{ fontSize: 11, overflowWrap: "anywhere" }}>
                {folder.path || t("call.isolatedFolder")}
              </div>
            </div>
            {initialPrompt && (
              <div
                className="stack"
                style={{
                  width: "100%",
                  gap: 4,
                  padding: "10px 12px",
                  borderRadius: 12,
                  background: "var(--elevated-2)",
                  border: "1px solid var(--hairline-strong)",
                  textAlign: "left",
                }}
              >
                <div className="subtle" style={{ fontSize: 11 }}>{t("call.initialPromptLabel")}</div>
                <div
                  style={{
                    fontSize: 12,
                    lineHeight: "18px",
                    whiteSpace: "pre-wrap",
                    overflowWrap: "anywhere",
                  }}
                >
                  {initialPrompt}
                </div>
              </div>
            )}
            {botConsentNeeded && (
              <div className="stack" style={{ gap: 8 }}>
                <span className="muted">{tr("Model tego bota może wysyłać słowa z rozmowy do OpenAI.")}</span>
                <button type="button" className="btn-primary btn-sm" disabled={submitting} onClick={() => void answerBotCall(true)}>
                  {tr("Zezwól i odbierz")}
                </button>
              </div>
            )}
            <div className="row" style={{ gap: 20, marginTop: 6 }}>
              <span className="stack" style={{ alignItems: "center", gap: 6 }}>
                <button type="button" className="call-btn call-btn--no" onClick={decline} aria-label={t("call.decline")}>
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">{x}</svg>
                </button>
                <span className="subtle" style={{ fontSize: 11 }}>{t("call.decline")}</span>
              </span>
              <span className="stack" style={{ alignItems: "center", gap: 6 }}>
                <button type="button" className="call-btn call-btn--mid" onClick={() => {
                  if (call.sessionSlug) setTyping((open) => !open);
                  else {
                    engine.decline();
                    if (call.botId) onReply({ id: call.botId, runId: call.botRunId ?? undefined });
                    else onReply();
                  }
                }} aria-label={t("call.reply")} aria-expanded={call.sessionSlug ? typing : undefined}>
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>
                </button>
                <span className="subtle" style={{ fontSize: 11 }}>{t("call.reply")}</span>
              </span>
              <span className="stack" style={{ alignItems: "center", gap: 6 }}>
                <button type="button" className="call-btn call-btn--ok" disabled={submitting} onClick={() => void answerBotCall(false)} aria-label={t("call.answer")}>
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z" /></svg>
                </button>
                <span className="subtle" style={{ fontSize: 11 }}>{t("call.answer")}</span>
              </span>
            </div>
            <button type="button" className="btn-ghost" onClick={()=>engine.later()}>{t("agentCalls.later")}</button>
          </>
        ) : (
          <>
            <div className="row" style={{ gap: 10 }}>
              <span className={`wave wave--big${state.muted ? " is-muted" : ""}`} aria-hidden="true"><i /><i /><i /><i /><i /><i /><i /></span>
              <div className="stack" style={{ gap: 2, textAlign: "left" }}>
                <div className="row" style={{ gap: 6 }}>
                  <span className="mono muted">{time}</span>
                  {state.screenVision && <span className="badge badge--emerald">Freefall · widzi ekran</span>}
                </div>
                <span className="subtle" style={{ fontSize: 11 }}>{statusLabel}</span>
              </div>
            </div>
            <div className="transcript" ref={logRef} aria-live="polite">
              {state.lines.map((l, i) => (
                <div key={i} className={l.role === "u" ? "ln-u" : "ln-a"}>{l.text}</div>
              ))}
            </div>
            <div className="row" style={{ gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
              <button type="button" className="btn-ghost btn-sm" aria-pressed={state.muted} onClick={() => engine.toggleMute()}>
                {state.muted ? t("call.unmute") : t("call.mute")}
              </button>
              <button
                type="button"
                className="btn-ghost btn-sm"
                aria-pressed={state.screenVision}
                title="Tryb Freefall — wysyła bieżący zrzut ekranu przy każdej wypowiedzi"
                onClick={() => engine.toggleScreenVision()}
              >
                {state.screenVision ? "● Widzi ekran" : "Freefall · ekran"}
              </button>
              <button type="button" className="btn-ghost btn-sm" aria-pressed={typing} onClick={() => setTyping((v) => !v)}>
                {t("call.reply")}
              </button>
              {!call.sessionSlug && !approved && call.workflowId && (
                <button type="button" className="btn-primary btn-sm" onClick={approve}>{t("call.approve")}</button>
              )}
              <button type="button" className="call-btn call-btn--no" style={{ width: 44, height: 44, flex: "none" }} onClick={end} aria-label={t("call.end")}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">{x}</svg>
              </button>
            </div>
            <div className="subtle mono" style={{ fontSize: 11 }}>{state.screenVision ? "Freefall · Głos + Ekran" : call.sessionSlug ? t("agentCalls.liveSession") : t("call.model")}</div>
          </>
        )}
        {(call.sessionSlug || isActive) && typing && (
          <form className="row" style={{ width: "100%" }} onSubmit={(event) => {
            event.preventDefault();
            void sendReply();
          }}>
            <input autoFocus className="field grow" aria-label={t("call.reply")} value={draft}
              disabled={submitting} onChange={(event) => setDraft(event.currentTarget.value)} />
            <button type="submit" className="btn-primary" disabled={submitting || !draft.trim()}>
              {t("agentCalls.sendReply")}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
