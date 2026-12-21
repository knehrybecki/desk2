// Framework-agnostic call engine connecting `callModel`, `ChatStore`, and voice/TTS commands.
import type {
  ChatEvent,
  ChatPermission,
  IncomingCallEvent,
  VoiceEvents,
  VoiceFinalEvent,
  VoiceLevelEvent,
  VoiceSpeakingEvent,
  VoiceStartOptions,
} from "@desk2/protocol";
import {
  callReducer,
  emptySentenceBuffer,
  evaluateBargeIn,
  extractReplySignal,
  flushSentenceBuffer,
  initialCallState,
  isValidCallCwd,
  pushSentenceChunk,
  splitSentences,
  type CallAction,
  type CallState,
  type SentenceBuffer,
} from "./callModel";
import { micLease, type MicGrant, type MicLease } from "./micLease";

export interface CallChatHandle {
  create(opts: {
    cwd: string;
    projectPath: string | null;
    projectName: string;
    perm: ChatPermission;
    title?: string;
  }): string;
  send(chatId: string, text: string): Promise<void>;
  interrupt(chatId: string): Promise<void>;
  flush(): void;
  isBusy(chatId: string): boolean;
}

export interface CallBackend {
  homeDir(): Promise<string>;
  voiceStart(opts?: VoiceStartOptions): Promise<void>;
  voiceStop(): Promise<void>;
  voiceSpeak(text: string): Promise<void>;
  voiceSpeakStop(): Promise<void>;
  voiceCallStart(call: IncomingCallEvent): Promise<void>;
  /** Stops the paired phone ringing for this call (answered, declined or ignored here). */
  callPendingDismiss?(id: string): Promise<boolean>;
  agentCallAnswer?(id: string): Promise<string>;
  agentCallSay?(id: string, text: string): Promise<string>;
  agentCallEnd?(id: string): Promise<void>;
  agentCallFinish?(id: string, status: "declined" | "later" | "ended"): Promise<void>;
  onError?: (message: string) => void;
}

const IDLE_POLL_MS = 25;
const IDLE_POLLS = 200;

export class CallEngine {
  private state: CallState = initialCallState();
  private sentenceBuf: SentenceBuffer = emptySentenceBuffer();
  private listeners = new Set<() => void>();
  private locked = false;
  /** After a barge-in the rest of the interrupted reply is not spoken; cleared by the next user message. */
  private dropReply = false;
  private micGrant: MicGrant | null = null;
  private micCaptureId: number | null = null;

  constructor(
    private chat: CallChatHandle,
    private backend: CallBackend,
    private now: () => number = Date.now,
    private mic: MicLease = micLease,
  ) {}

  /** Starts the mic as the call's. */
  private micStart(opts: VoiceStartOptions): void {
    this.micGrant = this.mic.acquire("call");
    this.micCaptureId = null;
    void this.backend.voiceStart({ ...opts, owner: "call" }).catch((e) => this.reportError(e));
  }

  /** Stops the mic only when the call still owns it (a live session may have taken it over). */
  private micStop(): void {
    const grant = this.micGrant;
    this.micGrant = null;
    this.micCaptureId = null;
    if (grant && this.mic.release("call", grant.token)) void this.backend.voiceStop().catch(() => {});
  }

  private stopTurn(): void {
    const chatId = this.state.chatId;
    if (chatId && this.chat.isBusy(chatId)) void this.chat.interrupt(chatId).catch(() => {});
  }

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };

  getSnapshot = (): CallState => this.state;

  private dispatch(action: CallAction): void {
    const next = callReducer(this.state, action);
    if (next !== this.state) {
      this.state = next;
      this.listeners.forEach((cb) => cb());
    }
  }

  private reportError(e: unknown): void {
    this.dispatch({ type: "error", message: String(e) });
    this.backend.onError?.(String(e));
  }

  private speakSentences(text: string): void {
    for (const sentence of splitSentences(text)) {
      void this.backend.voiceSpeak(sentence).catch((e) => this.reportError(e));
    }
  }

  setLocked(locked: boolean): void {
    this.locked = locked;
    if (locked && (this.state.phase === "ringing" || this.state.phase === "active")) {
      this.end();
    }
  }

  setBargeIn(enabled: boolean): void {
    this.dispatch({ type: "set_barge_in", enabled });
  }

  tick(): void {
    this.dispatch({ type: "tick", at: this.now() });
  }

  /** Agent-side (or test button) entry point: emits `call://incoming`. */
  async triggerIncoming(call: IncomingCallEvent): Promise<void> {
    if (this.locked) return;
    try {
      await this.backend.voiceCallStart(call);
    } catch (e) {
      this.reportError(e);
    }
  }

  handleIncoming = (call: IncomingCallEvent): void => {
    if (this.locked) return;
    const busy = this.state.phase === "ringing" || this.state.phase === "active";
    if (busy && this.state.call?.id !== call.id) void this.backend.callPendingDismiss?.(call.id)?.catch(() => {});
    this.dispatch({ type: "incoming", call, at: this.now() });
  };

  /** Another device answered, declined, or the backend expired this ring. Never echo a decline. */
  remoteHandled(id: string): void {
    if (this.state.phase === "ringing" && this.state.call?.id === id) {
      this.dispatch({type:"decline",at:this.now()});
    }
  }

  private async resolveCwd(call: IncomingCallEvent): Promise<{
    cwd: string;
    projectPath: string | null;
    projectName: string;
    perm: ChatPermission;
  } | null> {
    if (isValidCallCwd(call.cwd)) {
      const cwd = call.cwd.trim();
      const name = cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;
      return { cwd, projectPath: cwd, projectName: name, perm: "ask" };
    }
    let home = "";
    try {
      home = (await this.backend.homeDir()).trim();
    } catch (e) {
      this.reportError(e);
      return null;
    }
    if (!isValidCallCwd(home)) {
      this.reportError("Nie można ustalić katalogu domowego użytkownika.");
      return null;
    }
    return { cwd: home, projectPath: null, projectName: "", perm: "read" };
  }

  private isPhase(phase: CallState["phase"]): boolean {
    return this.state.phase === phase;
  }

  async answer(reply?: string): Promise<void> {
    const call = this.state.call;
    if (this.locked || !this.isPhase("ringing") || !call) return;
    const writtenReply = reply?.trim();
    if (reply !== undefined && (!writtenReply || !call.sessionSlug)) return;
    if (call.sessionSlug) {
      this.dispatch({ type: "error", message: null });
      if (!this.backend.agentCallAnswer) { this.reportError("Brak obsługi połączenia z sesją."); return; }
      try {
        const chatId = await this.backend.agentCallAnswer(call.id);
        if (this.locked || !this.isPhase("ringing") || this.state.call !== call) {
          void this.backend.agentCallEnd?.(call.id); return;
        }
        if (writtenReply) this.dispatch({ type: "set_muted", muted: true });
        this.dispatch({type:"answer",chatId,at:this.now()});
        this.dispatch({type:"append_line",role:"a",text:call.reason,at:this.now()});
        if (writtenReply) {
          await this.sendUserMessage(writtenReply, false);
        } else {
          if (!this.state.muted) this.micStart({language:"pl-PL"});
          this.speakSentences(call.reason);
        }
      } catch (e) { this.reportError(e); }
      return;
    }
    const resolved = await this.resolveCwd(call);
    if (!resolved || this.locked || !this.isPhase("ringing") || this.state.call !== call) return;
    // One atomic claim decides who has the call: a phone that picked up first wins, and then
    // nothing happens here (no chat, no microphone, no first prompt).
    if (this.backend.callPendingDismiss) {
      let won = false;
      try {
        won = await this.backend.callPendingDismiss(call.id);
      } catch {
        won = false;
      }
      if (!this.isPhase("ringing") || this.state.call !== call) return;
      if (!won) {
        this.dispatch({ type: "decline", at: this.now() });
        return;
      }
    }
    const chatId = this.chat.create({
      cwd: resolved.cwd,
      projectPath: resolved.projectPath,
      projectName: resolved.projectName,
      perm: resolved.perm,
      title: call.title || "Rozmowa głosowa",
    });
    this.sentenceBuf = emptySentenceBuffer();
    this.dropReply = false;
    this.dispatch({ type: "answer", chatId, at: this.now() });
    if (!this.state.muted) this.micStart({ language: "pl-PL" });
    const initialPrompt = call.initialPrompt?.trim() ?? "";
    if (initialPrompt) {
      this.dispatch({ type: "append_line", role: "u", text: initialPrompt, at: this.now() });
    }
    if (call.reason.trim()) {
      this.dispatch({ type: "append_line", role: "a", text: call.reason, at: this.now() });
      this.speakSentences(call.reason);
    }
    if (initialPrompt) {
      void this.chat.send(chatId, initialPrompt).catch((e) => this.reportError(e));
    }
  }

  async startLive(call: IncomingCallEvent, wakeWord?: string): Promise<void> {
    if (this.locked || this.isPhase("active")) return;
    const resolved = await this.resolveCwd(call);
    if (!resolved || this.locked || this.isPhase("active")) return;
    const chatId = this.chat.create({
      cwd: resolved.cwd,
      projectPath: resolved.projectPath,
      projectName: resolved.projectName,
      perm: resolved.perm,
      title: call.title || "Rozmowa na żywo",
    });
    this.sentenceBuf = emptySentenceBuffer();
    this.dropReply = false;
    this.dispatch({ type: "start_live", call, chatId, at: this.now() });
    if (!this.state.muted) this.micStart({ language: "pl-PL", wakeWord });
    const initialPrompt = call.initialPrompt?.trim() ?? "";
    if (initialPrompt) {
      this.dispatch({ type: "append_line", role: "u", text: initialPrompt, at: this.now() });
      void this.chat.send(chatId, initialPrompt).catch((e) => this.reportError(e));
    }
  }

  decline(): void {
    const ringing = this.state.phase === "ringing" ? this.state.call : null;
    if (ringing?.sessionSlug) void this.backend.agentCallFinish?.(ringing.id, "declined").catch(e=>this.reportError(e));
    else if (ringing) void this.backend.callPendingDismiss?.(ringing.id)?.catch(() => {});
    this.stopTurn();
    this.sentenceBuf = emptySentenceBuffer();
    void this.backend.voiceSpeakStop().catch(() => {});
    this.dispatch({ type: "decline", at: this.now() });
  }

  later(): void {
    const call=this.state.call;
    if (this.state.phase!=="ringing" || !call) return;
    if (call.sessionSlug) void this.backend.agentCallFinish?.(call.id,"later").catch(e=>this.reportError(e));
    else void this.backend.callPendingDismiss?.(call.id)?.catch(()=>{});
    this.dispatch({type:"decline",at:this.now()});
  }

  end(): void {
    if (this.state.call?.sessionSlug) void this.backend.agentCallEnd?.(this.state.call.id).catch(e=>this.reportError(e));
    this.stopTurn();
    this.sentenceBuf = emptySentenceBuffer();
    void this.backend.voiceSpeakStop().catch(() => {});
    this.micStop();
    this.dispatch({ type: "end", at: this.now() });
  }

  reset(): void {
    this.dispatch({ type: "reset" });
  }

  toggleMute(): void {
    this.dispatch({ type: "toggle_mute" });
    if (this.state.phase !== "active") return;
    if (this.state.muted) this.micStop();
    else this.micStart({ language: "pl-PL" });
  }

  async sendUserMessage(rawText: string, speakReply = true): Promise<void> {
    const text = rawText.trim();
    const chatId = this.state.chatId;
    if (!text || this.state.phase !== "active" || !chatId) return;
    this.dispatch({ type: "error", message: null });
    this.sentenceBuf = emptySentenceBuffer();
    void this.backend.voiceSpeakStop().catch(() => {});
    this.dispatch({ type: "append_line", role: "u", text, at: this.now() });
    if (this.state.call?.sessionSlug) {
      try {
        if (!this.backend.agentCallSay) throw new Error("Brak obsługi połączenia z sesją.");
        let reply = "";
        let words = text;
        for (let wait = 0; ; wait++) {
          try { reply = await this.backend.agentCallSay(chatId, words); break; }
          catch (e) {
            if (String(e) !== "timeout" || wait >= 5 ||
                this.state.phase !== "active" || this.state.chatId !== chatId) throw e;
            words = ""; // collect the same running turn, never resend the user's words
          }
        }
        if (reply && this.state.phase === "active" && this.state.chatId === chatId) {
          this.dispatch({type:"append_line",role:"a",text:reply,at:this.now()});
          if (speakReply) this.speakSentences(reply);
        }
      } catch (e) { this.reportError(e); }
      return;
    }
    this.chat.flush();
    if (this.chat.isBusy(chatId)) {
      await this.chat.interrupt(chatId).catch(() => {});
      // The chat ignores a send while the interrupted turn is still closing: wait for it, or the words are lost.
      if (!(await this.waitIdle(chatId))) {
        this.reportError("Agent jeszcze kończy poprzednią odpowiedź. Powiedz to jeszcze raz.");
        return;
      }
      if (this.state.phase !== "active" || this.state.chatId !== chatId) return;
    }
    this.dropReply = false;
    await this.chat.send(chatId, text).catch((e) => this.reportError(e));
  }

  private async waitIdle(chatId: string): Promise<boolean> {
    for (let i = 0; i < IDLE_POLLS; i++) {
      this.chat.flush();
      if (!this.chat.isBusy(chatId)) return true;
      await new Promise<void>((r) => setTimeout(r, IDLE_POLL_MS));
    }
    this.chat.flush();
    return !this.chat.isBusy(chatId);
  }

  handleVoiceState = (ev: VoiceEvents["voice://state"]): void => {
    if (ev.held) return;
    if (ev.owner === "call" && ev.captureId !== undefined) {
      if (ev.listening) {
        if (this.mic.bindCapture("call", ev.captureId, this.micGrant?.token)) {
          this.micCaptureId = ev.captureId;
        }
      } else if (this.micCaptureId === ev.captureId) {
        this.micCaptureId = null;
      }
    }
  };

  handleVoiceFinal = (ev: VoiceFinalEvent): void => {
    if (this.state.phase !== "active" || this.state.muted) return;
    if (ev.holdId != null || !this.mic.holds("call", this.micGrant?.token)) return;
    if (!this.mic.accepts("call", ev, this.micCaptureId)) return;
    void this.sendUserMessage(ev.text);
  };

  handleVoiceLevel = (ev: VoiceLevelEvent): void => {
    if (!this.mic.holds("call", this.micGrant?.token)) return;
    const decision = evaluateBargeIn({
      phase: this.state.phase,
      bargeInEnabled: this.state.bargeInEnabled,
      speaking: this.state.speaking,
      muted: this.state.muted || ev.muted,
      level: ev.level,
      hotFrames: this.state.hotFrames,
    });
    this.dispatch({ type: "set_hot_frames", hotFrames: decision.hotFrames });
    if (decision.trigger) {
      // Stop the agent's turn too, or its next deltas queue new sentences right after the one that was cut.
      this.dropReply = true;
      this.stopTurn();
      this.sentenceBuf = emptySentenceBuffer();
      this.dispatch({ type: "finish_reply_stream" });
      this.dispatch({ type: "set_speaking", speaking: false });
      this.dispatch({ type: "set_listening", listening: true });
      void this.backend.voiceSpeakStop().catch(() => {});
      if (this.mic.holds("call", this.micGrant?.token)) {
        void this.backend.voiceStart({ language: "pl-PL", owner: "call" }).catch((e) => this.reportError(e));
      }
    }
  };

  handleVoiceSpeaking = (ev: VoiceSpeakingEvent): void => {
    this.dispatch({ type: "set_speaking", speaking: ev.state === "start" });
  };

  handleChatEvent = (ev: ChatEvent): void => {
    if (this.state.phase !== "active") return;
    const signal = extractReplySignal(ev, this.state.chatId);
    if (signal.kind === "none") return;
    if (signal.kind === "delta") {
      if (this.dropReply) return;
      this.dispatch({ type: "stream_reply_delta", text: signal.text, at: this.now() });
      const pushed = pushSentenceChunk(this.sentenceBuf, signal.text);
      this.sentenceBuf = pushed.rest;
      for (const sentence of pushed.sentences) {
        void this.backend.voiceSpeak(sentence).catch((e) => this.reportError(e));
      }
      return;
    }
    if (signal.kind === "end") {
      const flushed = flushSentenceBuffer(this.sentenceBuf);
      this.sentenceBuf = flushed.rest;
      if (flushed.sentence) {
        void this.backend.voiceSpeak(flushed.sentence).catch((e) => this.reportError(e));
      }
      this.dispatch({ type: "finish_reply_stream" });
      return;
    }
    this.sentenceBuf = emptySentenceBuffer();
    void this.backend.voiceSpeakStop().catch(() => {});
    this.dispatch({ type: "append_line", role: "a", text: signal.message, at: this.now() });
  };
}
