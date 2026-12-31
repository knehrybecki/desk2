// @ts-nocheck -- logic ported from Glos.dc.html (mockup runtime contract); backend actions and voice events come from props (routes/glos.tsx).
import { callTime, callMinutes, defaultCallRules } from "@/lib/agentCalls";
import { callVoiceOptions, callVoiceStatusLine, callVoiceTimingsLine, normalizeCallVoiceChoice, normalizeCallVoiceConsent } from "@/lib/callVoice";
import { isLinux, isMac, isWindows } from "@/lib/platform";
import { tmuxCommand, tmuxText } from "@/lib/tmuxHelp";
import { copyText } from "@/lib/clipboard";
import { mapAvatarState } from "@desk2/protocol";
import { isBrowserPreview } from "@/lib/runtime";
import { nativePl } from "@/i18n/native";
import { WAKE_TEXT } from "@/lib/wakeText";
import { DCLogic } from "@/dc/logic";
import { pl } from "@/i18n/pl";
import { cameraPill, isStopPhrase, FACE_UNLOCK_GESTURE, loadGlosMode, saveGlosMode } from "@/gestures/liveModel";
import { getPrefs, setPrefs } from "@/state/prefs";
import { SHOW_VOICE, wantsVoice } from "@/lib/keptChats";
import { historyMeta } from "@/lib/screenLive";
import { waitingLine } from "@/lib/bar";
import { CHAT_MODELS } from "@/lib/chatCatalog";
import {
  CLICK_MODEL_OPTIONS,
  getClickApprovalMode,
  getClickSpeechMode,
  getDefaultClickModelIdx,
  getDefaultVoiceAgent,
  getLiveScreen,
  setClickSpeechMode,
  setDefaultClickModelIdx,
  setDefaultVoiceAgent,
  VOICE_DEFAULTS_EVENT,
} from "@/lib/voiceDefaults";
import {
  buildPipeline,
  filterGesturesByGroup,
  formatModelSize,
  GROUPS,
  LIVE_HISTORY_SEED,
  localSttStatusLine,
  LOOP,
  matchVoiceReaction,
  ENGINE_CHOICES,
  MODELS,
  normalizeSpeechLanguage,
  RIPPLES,
  skeleton,
  SPEECH_LANGUAGE_OPTIONS,
  speechModelRows,
  voiceCommands,
} from "../glosModel";

const IDLE_LIVE = { phase: "idle", status: "idle", shot: null, labels: [], cursor: null, consent: null, lines: [], waiting: [], source: null, steps: 0, actions: 0, stopReason: null, error: null, options: { model: "", ask: true, takeover: true, draw: true }, trusted: false };

const TALKS_TAB = 5;

export class Component extends DCLogic {
  constructor(props) {
    super(props);
    this.calm =
      typeof window !== "undefined" &&
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.timers = {};
    this.keepPreview = false;
    this.utterance = null;
    this.pushedMode = null;
    this.lastTrHost = null;
    let initialTab = 0;
    try {
      if (typeof window !== "undefined" && window.sessionStorage?.getItem("desk.openTranscriptionTab") === "1") {
        window.sessionStorage.removeItem("desk.openTranscriptionTab");
        initialTab = 4;
      } else if (typeof window !== "undefined" && window.sessionStorage?.getItem("desk.openLiveTab") === "1") {
        window.sessionStorage.removeItem("desk.openLiveTab");
        initialTab = 3;
      }
    } catch {}
    // Desk comes to the front with a question, which stands on this tab.
    if (props.screenLive?.state.consent) initialTab = 3;
    // Somebody asked for one of the conversations held by voice before this screen was open.
    if (wantsVoice()) initialTab = TALKS_TAB;
    const startMode = props.gestureMode?.mode ?? loadGlosMode(typeof localStorage === "undefined" ? null : localStorage);
    this.savedMode = startMode;
    this.state = {
      mode: startMode,
      tab: initialTab,
      group: 2,
      muted: false,
      wake: "desk",
      preview: false,
      loop: 0,
      demo: null,
      frame: 0,
      off: {},
      heard: "",
      reaction: "",
      listening: false,
      command: -1,
      notice: "",
      model: (() => {
        const idx = ["local", "codex", "claude", "gemini"].indexOf(getDefaultVoiceAgent());
        return idx >= 0 ? idx : 3;
      })(),
      voice: "regular",
      speaking: false,
      barge: true,
      liveMuted: false,
      clickModel: getDefaultClickModelIdx(),
      clickSpeech: getClickSpeechMode(),
      liveWithScreen: getLiveScreen(),
      liveAsk: getClickApprovalMode() !== "free",
      liveOrder: "",
      liveTakeover: true,
      liveDraw: true,
      autoDl: true,
    };
  }

  componentDidMount() {
    this.syncLive();
    this.syncTranscriptionHost();
    this.onOpenTr = () => {
      try { window.sessionStorage?.removeItem("desk.openTranscriptionTab"); } catch {}
      this.setState({ tab: 4 });
    };
    this.onShowVoice = () => this.setState({ tab: TALKS_TAB });
    this.onOpenLive = () => {
      try { window.sessionStorage?.removeItem("desk.openLiveTab"); } catch {}
      this.setState({ tab: 3 });
    };
    this.onVoiceDefaults = () => {
      const idx = ["local", "codex", "claude", "gemini"].indexOf(getDefaultVoiceAgent());
      this.setState({
        model: idx >= 0 ? idx : 3,
        clickModel: getDefaultClickModelIdx(),
        clickSpeech: getClickSpeechMode(),
        liveAsk: getClickApprovalMode() !== "free",
      });
    };
    if (typeof window !== "undefined") {
      window.addEventListener("desk-open-transcription", this.onOpenTr);
      window.addEventListener(SHOW_VOICE, this.onShowVoice);
      window.addEventListener("desk-open-live", this.onOpenLive);
      window.addEventListener(VOICE_DEFAULTS_EVENT, this.onVoiceDefaults);
    }
  }

  syncTranscriptionHost() {
    if (this.props.onTranscriptionHost) {
      const host = this.state.tab === 4 ? document.querySelector("[data-transcription-host]") : null;
      if (host !== this.lastTrHost) {
        this.lastTrHost = host;
        this.props.onTranscriptionHost(host);
      }
    }
    if (this.props.onTalksHost) {
      const host = this.state.tab === TALKS_TAB ? document.querySelector("[data-voice-talks-host]") : null;
      if (host !== this.lastTalksHost) {
        this.lastTalksHost = host;
        this.props.onTalksHost(host);
      }
    }
    if (this.props.onWakeHost) {
      const host = this.state.tab === 1 ? document.querySelector("[data-voice-wake-host]") : null;
      if (host !== this.lastWakeHost) {
        this.lastWakeHost = host;
        this.props.onWakeHost(host);
      }
    }
    if (this.props.onEngineHost) {
      const host = this.state.tab === 3 ? document.querySelector("[data-voice-engine-host]") : null;
      if (host !== this.lastEngineHost) {
        this.lastEngineHost = host;
        this.props.onEngineHost(host);
      }
    }
  }

  /** Pushes the selected mode to the live engine and puts the picture into the preview panel (or hides it). */
  syncLive() {
    const live = this.props.live;
    if (!live) return;
    if (this.pushedMode !== this.state.mode) {
      this.pushedMode = this.state.mode;
      live.setMode(this.state.mode);
    }
    const showLive = this.state.preview && !this.state.demo && this.props.camera === "running";
    live.mountPreview(showLive ? document.querySelector("[data-live-host]") : null);
  }

  componentDidUpdate(prevProps) {
    if (this.props.screenLive?.state.consent && !prevProps.screenLive?.state.consent && this.state.tab !== 3 && !(this.props.isMac ?? isMac())) {
      this.setState({ tab: 3 });
    }
    if (this.props.screenLive?.state.consent && this.shownConsent !== this.props.screenLive.state.consent && this.state.tab === 3) {
      this.shownConsent = this.props.screenLive.state.consent;
      if (typeof document !== "undefined") document.querySelector(".sl-consent")?.scrollIntoView?.({ block: "nearest" });
    }
    const gm = this.props.gestureMode;
    if (gm && (gm.seq !== prevProps?.gestureMode?.seq || gm.mode !== prevProps?.gestureMode?.mode) && gm.mode !== this.state.mode) {
      this.setState({ mode: gm.mode });
      // Do not write the previous screen mode back over an app-wide stop.
      return;
    }
    if (typeof this.props.voiceSpeaking === "boolean" && this.props.voiceSpeaking !== (prevProps && prevProps.voiceSpeaking) && this.props.voiceSpeaking !== this.state.speaking) {
      this.setState({ speaking: this.props.voiceSpeaking });
    }
    if (typeof this.props.callBargeIn === "boolean" && this.props.callBargeIn !== (prevProps && prevProps.callBargeIn) && this.props.callBargeIn !== this.state.barge) {
      this.setState({ barge: this.props.callBargeIn });
    }
    if (this.savedMode !== this.state.mode) {
      this.savedMode = this.state.mode;
      saveGlosMode(typeof localStorage === "undefined" ? null : localStorage, this.state.mode);
    }
    this.syncLive();
    this.syncTranscriptionHost();
    const partial = this.props.voicePartial;
    if (partial && partial.seq !== (prevProps && prevProps.voicePartial && prevProps.voicePartial.seq)) {
      if (!isBrowserPreview() || this.state.listening) this.setState({ heard: partial.text });
    }
    const finalEv = this.props.voiceFinal;
    if (finalEv && finalEv.seq !== (prevProps && prevProps.voiceFinal && prevProps.voiceFinal.seq)) {
      const wake = this.state.wake.trim() || "desk";
      if (isBrowserPreview() && isStopPhrase(finalEv.text) && this.state.mode !== 0) this.setState({ mode: 0 });
      this.setState({
        listening: false,
        heard: finalEv.text,
        reaction: isBrowserPreview() ? this.tr(matchVoiceReaction(finalEv.text, wake)) : "",
      });
    }
  }

  componentWillUnmount() {
    this.props.live?.mountPreview(null);
    Object.keys(this.timers).forEach((k) => this.clear(k));
    this.stopSample();
    if (typeof window !== "undefined") window.removeEventListener("desk-open-live", this.onOpenLive);
    if (this.onOpenTr && typeof window !== "undefined") {
      window.removeEventListener("desk-open-transcription", this.onOpenTr);
    }
    if (this.onShowVoice && typeof window !== "undefined") {
      window.removeEventListener(SHOW_VOICE, this.onShowVoice);
    }
    if (this.props.onTalksHost && this.lastTalksHost) {
      this.lastTalksHost = null;
      this.props.onTalksHost(null);
    }
    if (this.onVoiceDefaults && typeof window !== "undefined") {
      window.removeEventListener(VOICE_DEFAULTS_EVENT, this.onVoiceDefaults);
    }
    if (this.props.onTranscriptionHost && this.lastTrHost) {
      this.lastTrHost = null;
      this.props.onTranscriptionHost(null);
    }
    if (this.props.onWakeHost && this.lastWakeHost) {
      this.lastWakeHost = null;
      this.props.onWakeHost(null);
    }
    if (this.props.onEngineHost && this.lastEngineHost) {
      this.lastEngineHost = null;
      this.props.onEngineHost(null);
    }
    if (this.state.listening && this.props.actions && this.props.actions.stopVoice) {
      this.props.actions.stopVoice();
    }
  }

  clear(k) {
    clearTimeout(this.timers[k]);
    delete this.timers[k];
  }

  after(k, ms, fn) {
    this.clear(k);
    this.timers[k] = setTimeout(() => {
      delete this.timers[k];
      fn();
    }, ms);
  }

  notify(text) {
    const toast =
      this.props.toast ||
      ((notice) => {
        this.setState({ notice });
        this.after("notice", 4200, () => this.setState({ notice: "" }));
      });
    toast(text);
  }

  cycle() {
    if (!isBrowserPreview()) return;
    if (this.calm) return;
    this.after("loop", 1500, () => {
      this.setState((s) => ({ loop: (s.loop + 1) % LOOP.length }));
      this.cycle();
    });
  }

  preview(open) {
    this.clear("pose");
    this.clear("loop");
    this.clear("endPose");
    this.setState({ preview: open, loop: 0, demo: null, frame: 0 });
    if (open) this.cycle();
  }

  tryGesture(g) {
    if (!isBrowserPreview()) { this.notify(this.tr(nativePl["native.camera"])); return; }
    const stay = this.state.demo ? this.keepPreview : this.state.preview;
    this.keepPreview = stay;
    this.clear("loop");
    this.clear("pose");
    this.clear("endPose");
    const end = g.frames.length - 1;
    this.setState({ demo: g, frame: this.calm ? end : -1, preview: true });
    const play = (i) => {
      this.setState({ frame: i });
      if (i < end) this.after("pose", 450, () => play(i + 1));
    };
    if (!this.calm) this.after("pose", 120, () => play(0));
    const actions = this.props.actions || {};
    if (g.id === "F1" && actions.toggleCoffee) {
      void actions.toggleCoffee();
    } else {
      this.notify(`${this.tr(g.name)}: ${this.tr(g.result)}`);
    }
    this.after("endPose", 3600, () => {
      this.preview(stay);
    });
  }

  playCommandPreview(index, command) {
    if (!isBrowserPreview()) { this.notify(this.tr(nativePl["native.latency"])); return; }
    this.clear("listen");
    if (this.state.listening && this.props.actions && this.props.actions.stopVoice) {
      this.props.actions.stopVoice();
    }
    const [label, result, example] = command;
    const text = example || label;
    const finish = () => this.setState({ listening: false, command: index, heard: text, reaction: result });
    if (this.calm) return finish();
    this.setState({ listening: true, command: index, heard: "", reaction: "" });
    const type = (n) => {
      this.setState({ heard: text.slice(0, n) });
      if (n === text.length) this.after("listen", 520, finish);
      else this.after("listen", 53, () => type(n + 1));
    };
    this.after("listen", 360, () => type(1));
  }

  stopSample() {
    if (this.props.actions && this.props.actions.stopSpeak && this.state.speaking) {
      void this.props.actions.stopSpeak();
    }
    if (!this.utterance) return;
    this.utterance.onend = null;
    this.utterance.onerror = null;
    this.utterance = null;
    if (typeof window !== "undefined" && window.speechSynthesis && window.speechSynthesis.cancel) {
      window.speechSynthesis.cancel();
    }
  }

  sample() {
    const actions = this.props.actions || {};
    if (this.state.speaking) {
      this.stopSample();
      this.setState({ speaking: false });
      return;
    }
    const sampleText = this.tr("To jest próbka głosu Desk.");
    if (actions.speak) {
      this.setState({ speaking: true });
      void actions.speak(sampleText).catch(() => {
        this.setState({ speaking: false });
      });
      return;
    }
    const fail = () => {
      this.utterance = null;
      this.setState({ speaking: false });
      this.notify(this.tr("Nie można odtworzyć próbki. Sprawdź dostępność polskiego głosu w systemie."));
    };
    try {
      if (typeof window === "undefined" || !window.speechSynthesis || !window.SpeechSynthesisUtterance) {
        return fail();
      }
      const u = new window.SpeechSynthesisUtterance(sampleText);
      u.lang = "pl-PL";
      u.rate = this.state.voice === "slow" ? 0.82 : 1;
      this.utterance = u;
      u.onend = () => {
        this.utterance = null;
        this.setState({ speaking: false });
      };
      u.onerror = fail;
      this.setState({ speaking: true });
      window.speechSynthesis.speak(u);
    } catch {
      fail();
    }
  }

  renderVals() {
    const s = this.state;
    const actions = this.props.actions || {};
    const callRules = this.props.callStatus?.rules || defaultCallRules();
    const saveRules = (patch) => this.props.saveCallRules?.(patch);
    const cloudOutput = this.props.cloudEngine === "openai" || this.props.cloudEngine === "gemini";
    const preview = isBrowserPreview();
    const wakeCopy = this.props.wakeCopy ?? WAKE_TEXT.pl;
    const wakeState = this.props.wakeState;
    const wake = preview ? s.wake.trim() || "desk" : wakeState?.phrase ?? "hej desk";
    const voiceTrialPhase = this.props.voiceTrialPhase ?? "idle";
    const trialActive = !preview && voiceTrialPhase !== "idle";
    const listening = preview ? s.listening : voiceTrialPhase === "listening";
    const nativeMicActive = listening || wakeState?.phase === "listening";
    const unavailable = () => this.notify(this.tr(nativePl["native.unavailable"]));
    const choose = (names, key) => names.map((name, i) => ({ name: this.tr(name), active: s[key] === i, pick: () => this.setState({ [key]: i }) }));
    const toggle = (key) => () => this.setState((prev) => ({ [key]: !prev[key] }));
    const flip = (key, i) => () => !isBrowserPreview() ? unavailable() : this.setState((prev) => ({ [key]: prev[key].map((v, n) => (n === i ? !v : v)) }));
    const tk = (key) => (this.props.t ? this.props.t(key) : pl[key]);
    const camStatus = this.props.camera || "off";
    const camPill = cameraPill(camStatus, s.preview);
    const liveShown = s.preview && !s.demo && camStatus === "running";
    const togglePreview = () => this.preview(!s.preview);
    const toggleMic = preview ? toggle("muted") : () => {
      if (trialActive) void actions.stopVoice?.();
      else if (wakeState?.enabled) this.props.stopWake?.();
    };
    const orbClick = () => this.setState({ mode: s.mode === 2 ? 0 : 2 });
    const orbAction = s.mode === 2 ? this.tr("Wyłącz sterowanie") : this.tr("Włącz tryb desk");

    const tabs = [
      "Biblioteka gestów",
      "Głos",
      "Agent dzwoni do Ciebie",
      "Na żywo",
      "Transkrypcja",
      "Rozmowy głosowe",
    ].map((name, i) => ({
      name: this.tr(name),
      active: s.tab === i,
      pick: () => {
        this.clear("listen");
        if ((s.listening || trialActive) && actions.stopVoice) actions.stopVoice();
        this.stopSample();
        this.preview(false);
        this.setState({ tab: i, speaking: false, listening: false, heard: "", reaction: "", command: -1 });
      },
    }));

    // F3 is the face unlock below: one setting, two places to change it.
    const library = GROUPS.map((_, i) => filterGesturesByGroup(i, !isLinux()));
    const gestureOn = (id) => preview ? !s.off[id] : id === FACE_UNLOCK_GESTURE ? getPrefs().faceUnlock : !getPrefs().gesturesOff.includes(id);
    const toggleGesture = (id) => {
      if (preview) return this.setState((prev) => ({ off: { ...prev.off, [id]: !prev.off[id] } }));
      const { gesturesOff, faceUnlock } = getPrefs();
      if (id === FACE_UNLOCK_GESTURE) setPrefs({ faceUnlock: !faceUnlock });
      else setPrefs({ gesturesOff: gestureOn(id) ? [...gesturesOff, id] : gesturesOff.filter((other) => other !== id) });
      this._flush();
    };
    const gestures = (library[s.group] ?? []).map((g) => {
      const name = this.tr(g.name);
      return {
        ...g,
        name,
        description: this.tr(g.description),
        time: this.tr(g.time),
        result: this.tr(g.result),
        tryAria: this.tr("Wypróbuj gest {name}", { name }),
        on: gestureOn(g.id),
        off: !gestureOn(g.id),
        toggle: () => toggleGesture(g.id),
        tryIt: () => this.tryGesture(g),
      };
    });

    const pose = s.demo ? (s.frame < 0 ? s.demo.frames[0] : s.demo.frames[s.frame]) : LOOP[s.loop][0];
    const hands = [skeleton(pose, "translate(14 0)")];

    const rawCommands = (preview ? voiceCommands(wake) : []).map(([label, reaction, example]) => {
      const translatedLabel =
        label === wake
          ? wake
          : label === `hej ${wake}`
            ? this.tr("hej {wake}", { wake })
            : label === `${wake}, …`
              ? this.tr("{wake}, …", { wake })
              : this.tr(label);
      const translatedExample =
        example === `${wake}, podsumuj ostatnie zmiany`
          ? this.tr("{wake}, podsumuj ostatnie zmiany", { wake })
          : example
            ? this.tr(example)
            : undefined;
      return [translatedLabel, this.tr(reaction), translatedExample];
    });
    const commands = rawCommands.map((cmd, i) => ({
      label: cmd[0],
      active: i === s.command,
      play: () => this.playCommandPreview(i, cmd),
    }));

    const { stages: rawPipeline, latency } = buildPipeline(s.model === 1 || s.model === 0 ? 0 : 2);
    const pipeline = rawPipeline.map((p) => ({
      ...p,
      ms:isBrowserPreview() ? p.ms : "—",
      label: !preview && (p.label === "ZONOS3-Mini" || p.label === "Reverb-TTS") ? this.props.engineLabel || this.tr("Sprawdzanie silnika głosu…") : this.tr(p.label),
      detail: this.tr(p.detail),
    }));

    const sttActiveLine = localSttStatusLine(this.props.voiceStatus, (text) => this.tr(text));
    const speechLang = normalizeSpeechLanguage(this.props.speechLanguage);
    const speechLanguages = SPEECH_LANGUAGE_OPTIONS.map((o) => ({
      name: o.label,
      active: speechLang === o.id,
      pick: () => this.props.setSpeechLanguage?.(o.id),
    }));
    const legacyBytes = this.props.voiceStatus?.legacyModelsBytes ?? 0;
    const hasLegacyModels = legacyBytes > 0;
    const legacyModelsNote = hasLegacyModels
      ? this.tr("Stare modele rozpoznawania mowy zajmują na dysku {size}. Możesz je bezpiecznie usunąć.", {
          size: formatModelSize(legacyBytes),
        })
      : "";

    const speechModels = speechModelRows(this.props.voiceStatus).map((sm) => ({
      ...sm,
      idle: !sm.unavailable && sm.idle && (preview || Boolean(this.props.voiceStatus?.models.some((model) => model.id === sm.id))),
      unavailable: sm.unavailable || (!preview && !this.props.voiceStatus?.models.some((model) => model.id === sm.id)),
      name: this.tr(sm.name),
      kind: this.tr(sm.kind),
      note: this.tr(sm.note),
      get: () => {
        if (actions.downloadModel) void actions.downloadModel(sm.id, this.tr(sm.name));
      },
    }));

    const micStatus = preview ? s.muted ? this.tr("wyciszony") : "pl-PL"
      : listening ? wakeCopy.voiceTestListening : wakeCopy[wakeState?.phase ?? "off"];
    const modeTitle =
      s.mode === 0
        ? this.tr("Śpię")
        : s.mode === 1
          ? !preview || s.muted
            ? this.tr("Czekam na gest")
            : this.tr("Słucham słowa »{wake}«", { wake })
          : preview ? this.tr("Tryb desk: sterujesz rękami i głosem") : wakeCopy.gestureMode;
    const modeHint =
      s.mode === 0
        ? this.tr("Sterowanie kursorem jest wyłączone.")
        : s.mode === 1
          ? !preview ? wakeCopy.gestureHint : s.muted
            ? this.tr("Włącz mikrofon lub pokaż otwartą dłoń.")
            : this.tr("Powiedz „hej {wake}” lub pokaż otwartą dłoń.", { wake })
          : this.tr("Wzrok wybiera cel, a palec prowadzi kursor.");

    const sl = this.props.screenLive;
    const mac = this.props.isMac ?? isMac();
    const sees = mac || (this.props.isMac === undefined && isWindows());
    const liveMuted = sl ? sl.muted : s.liveMuted;
    const live = sl ? sl.state : IDLE_LIVE;
    const liveOpts = live.options || { model: "", ask: s.liveAsk, takeover: s.liveTakeover, draw: s.liveDraw };
    const liveAsk = sl ? (liveOpts.ask && !liveOpts.free && !live.trusted) : s.liveAsk;
    const liveTakeover = sl ? liveOpts.takeover : s.liveTakeover;
    const liveDraw = sl ? liveOpts.draw : s.liveDraw;
    const agentName = CHAT_MODELS[0].short;
    const toast = (text) => this.notify(text);
    const realHistory = sl ? sl.history : [];
    const liveHistory = realHistory.length
      ? realHistory.map((h) => ({
          title: h.title,
          meta: historyMeta(h, Date.now()),
          label: this.tr("Szczegóły"),
          play: () => toast(h.log.length ? h.log.join(" · ") : this.tr("Brak wykonanych akcji.")),
        }))
      : !isBrowserPreview() || (sl && !sl.fixture)
        ? []
        : LIVE_HISTORY_SEED.map((h) => {
            const title = this.tr(h.title);
            return { title, meta: this.tr(h.meta), label: this.tr("Nagranie"), play: () => toast(this.tr("Odtwarzam nagranie: {title}", { title })) };
          });

    return {
      keys: (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          this.cancelCal();
          this.preview(false);
          this.clear("listen");
          if ((s.listening || trialActive) && actions.stopVoice) actions.stopVoice();
          this.stopSample();
          this.setState({
            faceDlg: false,
            mode: 0,
            notice: "",
            speaking: false,
            listening: false,
            heard: "",
            command: -1,
            reaction: "",
          });
          return;
        }
        const mac = this.props.isMac ?? isMac();
        const mod = mac ? e.metaKey : e.ctrlKey;
        if (!e.altKey || !mod || e.repeat) return;
        const act = { KeyK: togglePreview, Space: orbClick, KeyM: toggleMic }[e.code];
        if (act) {
          e.preventDefault();
          act();
        }
      },
      ripples: RIPPLES,
      orbState: ["idle", "listening", "ringing"][s.mode],
      orbAction,
      orbClick,
      modes: choose(["Zwykły Mac", "Nasłuch", "Tryb desk"], "mode"),
      modeTitle,
      modeHint,
      muted: preview ? s.muted : !nativeMicActive,
      showMicControl: preview || trialActive || Boolean(wakeState?.enabled),
      micAction: preview ? s.muted ? this.tr("Włącz mikrofon") : this.tr("Wycisz mikrofon")
        : trialActive ? wakeCopy.voiceTestStop : wakeCopy.stop,
      micChipText: this.tr("Mikrofon: {status}", { status: micStatus }),
      micDot: (preview ? !s.muted : nativeMicActive) ? "dot--emerald" : "",
      toggleMic,
      wakeShortcutText: preview ? this.tr("Otwarta dłoń 0,6 s · „hej {wake}” ·", { wake }) : wakeCopy.gestureShortcut,
      wayland: Boolean(this.props.wayland),
      voiceAgentHint: this.tr("Do agenta trafiają tylko zdania zaczynające się od „{wake}”. Do Claude Code zwróć się po imieniu.", { wake }),
      preview: s.preview,
      previewAction: s.preview ? this.tr("Ukryj podgląd") : this.tr("Pokaż podgląd"),
      togglePreview,
      hands:isBrowserPreview() || liveShown ? hands : [],
      pointCountLabel: `${(liveShown ? this.props.liveHands || 0 : isBrowserPreview() ? hands.length : 0) * 21} ${this.tr("pkt")}`,
      poseTitle: !isBrowserPreview() && !liveShown ? this.tr(nativePl["native.camera"]) : liveShown ? this.tr("Podgląd dłoni") : s.demo ? this.tr(s.demo.name) : this.tr(LOOP[s.loop][1]),
      camChip: tk(camPill.key),
      camDot: camPill.dot ? `dot--${camPill.dot}` : "",
      liveShown,
      sampleShown: isBrowserPreview() && !liveShown,
      previewNote: !isBrowserPreview() && !liveShown ? this.tr(nativePl["native.camera"]) : liveShown ? tk("glos.previewLive") : s.demo || camStatus === "running" ? tk("glos.previewNote") : tk("glos.previewSample"),
      autoDl: s.autoDl,
      toggleAutoDl: () => {
        const on = !s.autoDl;
        this.setState({ autoDl: on });
        if (on && actions.downloadRecommended) void actions.downloadRecommended();
      },
      sttActiveLine,
      speechLanguages,
      hasLegacyModels,
      legacyModelsNote,
      removeLegacyModels: () => {
        if (actions.removeLegacyModels) void actions.removeLegacyModels();
      },
      speechModels,
      liveOn: live.phase !== "idle",
      liveIdle: live.phase === "idle",
      livePaused: live.phase === "paused",
      liveMuted,
      fnHold: sl ? sl.fnHold : false,
      fnOn: sl ? sl.fnOn : isBrowserPreview(),
      liveAsk,
      liveTakeover,
      liveDraw,
      liveTalking: live.phase === "running" && !liveMuted,
      callPreviewState: mapAvatarState({ speaking: s.speaking, waitingForApproval: !!this.props.callActive }),
      callPreviewSpeaking: s.speaking,
      cloudAvatarId: this.props.cloudEngine || "claude",
      showVoiceAvatar: !!this.props.cloudLive || s.speaking,
      voiceAvatarSource: cloudOutput ? "live" : "tts",
      outputAvatarState: mapAvatarState({ speaking: !cloudOutput && s.speaking }),
      liveAvatarState: mapAvatarState({
        error: live.error,
        speaking: s.speaking,
        waitingForApproval: !!live.consent,
        status: live.phase === "paused" ? "idle" : live.status === "connecting" ? "thinking" : live.status,
      }),
      liveStatus:
        live.phase === "paused"
          ? this.tr(live.yielded ? "Pauza, mysz jest Twoja" : "Wstrzymane — przejąłeś sterowanie")
          : this.tr(
              {
                idle: "Gotowy",
                listening: "Słucham i patrzę",
                looking: "Patrzę na ekran",
                connecting: "Łączę z Claude",
                thinking: "Myślę",
                acting: "Działam na ekranie",
              }[live.status],
            ),
      liveMeta:
        live.phase === "idle"
          ? live.error || this.tr("Mikrofon i ekran wyłączone")
          : this.tr("{model} · TinyASR + Reverb · {steps} kroków · {actions} akcji", {
              model: live.source || "Desk",
              steps: live.steps,
              actions: live.actions,
            }),
      showConsent: live.phase === "running" && !!live.consent,
      consentText: live.consent ? live.consent.text : "",
      consentMeta: live.consent ? [live.consent.target?.app, live.consent.target?.window, live.consent.display ? this.tr("zrzut") + " " + live.consent.display : ""].filter(Boolean).join(" · ") : "",
      alwaysLabel: this.tr("Zawsze w tej sesji"),
      // Something that sends, buys or deletes is asked about every time.
      consentForAll: !live.consent?.risk,
      liveImage: live.shot && live.shot.pngBase64 ? `data:image/png;base64,${live.shot.pngBase64}` : "",
      liveSample: false,
      liveLabels: live.labels.map((l) => ({ left: `${l.x}%`, top: `${l.y}%`, text: l.text })),
      liveCursor: !!live.cursor,
      liveCursorLeft: live.cursor ? `${live.cursor.x}%` : "0",
      liveCursorTop: live.cursor ? `${live.cursor.y}%` : "0",
      liveLines: live.lines.map((l) => ({
        cls: l.cls,
        who: l.who === "Ty" ? this.tr("Ty") : l.who === "Desk" ? "Desk" : (l.who && l.who !== "Agent" ? l.who : agentName),
        text: l.text,
      })),
      // Heard while it worked and not taken up yet: one line, which the person may take back.
      // The bar, in which commands are written on macOS, is not there on other systems.
      liveWrites: live.phase !== "idle" && !mac,
      liveOrder: s.liveOrder,
      typeLiveOrder: (e) => this.setState({ liveOrder: e.target.value }),
      liveOrderKey: (e) => {
        if (e.key !== "Enter" || e.nativeEvent?.isComposing || !s.liveOrder.trim()) return;
        e.preventDefault();
        if (sl) sl.say(s.liveOrder);
        this.setState({ liveOrder: "" });
      },
      clicksBySight: sees,
      // Where Desk clicks on a command only, that comes before the talk with an agent, and a running session has the place alone.
      liveClass: sees || live.phase !== "idle" ? "stack sl" : "stack sl sl--words",
      showTalk: sees || live.phase === "idle",
      showSeen: sees || live.phase === "paused",
      liveWaiting: live.phase === "idle" ? "" : waitingLine(live.waiting, (text, vars) => this.tr(text, vars)),
      forgetWaiting: () => {
        if (sl) sl.forget();
      },
      startLive: () => {
        if (sl) sl.start({ ask: liveAsk, takeover: liveTakeover, draw: liveDraw });
      },
      stopLive: () => {
        if (sl) sl.stop();
      },
      resumeLive: () => {
        if (sl) sl.resume();
      },
      toggleLiveMute: () => {
        this.setState({ liveMuted: !liveMuted });
        if (sl) sl.setMuted(!liveMuted);
      },
      liveSpeechMuted: s.clickSpeech === "muted",
      liveSpeechLabel: this.tr(
        s.clickSpeech === "always" ? "Zawsze" : s.clickSpeech === "muted" ? "Cicho" : "Tylko gdy trzeba",
      ),
      liveSpeechAria: this.tr(
        s.clickSpeech === "always"
          ? "Głośnik: zawsze"
          : s.clickSpeech === "muted"
            ? "Głośnik: cicho"
            : "Głośnik: tylko gdy trzeba",
      ),
      cycleLiveSpeech: () => {
        const order = ["needed", "always", "muted"];
        const next = order[(order.indexOf(s.clickSpeech) + 1) % order.length];
        this.setState({ clickSpeech: next });
        setClickSpeechMode(next);
      },
      clickSpeechOptions: [
        { id: "needed", label: this.tr("Tylko gdy trzeba") },
        { id: "always", label: this.tr("Zawsze") },
        { id: "muted", label: this.tr("Cicho") },
      ].map(({ id, label }) => ({
        label,
        active: s.clickSpeech === id,
        pick: () => {
          this.setState({ clickSpeech: id });
          setClickSpeechMode(id);
        },
      })),
      toggleTakeover: () => {
        if (sl) live.phase === "paused" ? sl.resume() : sl.pause();
      },
      allowClick: () => {
        if (sl) sl.allow(false, live.consent ? live.consent.frame : undefined);
      },
      allowApp: () => {
        if (sl) sl.allow(true, live.consent ? live.consent.frame : undefined);
        this.notify(this.tr("Kliknięcia i wpisywanie nie będą już wymagały zgody w tej sesji."));
      },
      denyClick: () => {
        if (sl) sl.deny(live.consent ? live.consent.frame : undefined);
        this.notify(this.tr("Odrzucono. Agent nie kliknie."));
      },
      clickModels: CLICK_MODEL_OPTIONS.map(({ idx, fullName }) => ({
        name: this.tr(fullName),
        active: s.clickModel === idx,
        pick: () => {
          this.setState({ clickModel: idx });
          setDefaultClickModelIdx(idx);
        },
      })),
      grounderMeta: (() => {
        const g = this.props.grounderStatus;
        if (!g) return this.tr("Sprawdzam wbudowany serwer lokalny Desk (Qwen3-VL-2B, ~1.5 GB)…");
        if (g.pulling) return `${g.pullStatus || this.tr("Pobieranie")} (${g.pullPercent}%)`;
        if (g.error) return g.error;
        if (g.available && g.activeModel) {
          return this.tr("✓ Gotowy: wbudowany serwer Desk ({model}) — działa lokalnie 100% offline bez Ollamy.", { model: g.activeModel });
        }
        return this.tr("Wbudowany serwer Desk ({model}, {size}) — kliknij Pobierz, zero Ollamy.", { model: g.recommendedModel, size: g.recommendedSize });
      })(),
      grounderCanPull: Boolean(
        this.props.grounderStatus &&
        !this.props.grounderStatus.available &&
        !this.props.grounderStatus.pulling
      ),
      grounderPullLabel: `${this.tr("Pobierz")} ${this.props.grounderStatus?.recommendedModel ?? "Qwen3-VL-2B (Desk)"} (${this.props.grounderStatus?.recommendedSize ?? "~1.5 GB"})`,
      grounderPulling: Boolean(this.props.grounderStatus?.pulling),
      grounderPct: `${this.props.grounderStatus?.pullPercent ?? 0}%`,
      pullGrounder: () => {
        if (actions.pullGrounder) void actions.pullGrounder(this.props.grounderStatus?.recommendedModel);
      },
      toggleLiveAsk: () => {
        const next = !liveAsk;
        this.setState({ liveAsk: next });
        if (sl && sl.updateOptions) sl.updateOptions({ ask: next });
      },
      toggleLiveTakeoverOpt: () => {
        const next = !liveTakeover;
        this.setState({ liveTakeover: next });
        if (sl && sl.updateOptions) sl.updateOptions({ takeover: next });
      },
      toggleLiveDraw: () => {
        const next = !liveDraw;
        this.setState({ liveDraw: next });
        if (sl && sl.updateOptions) sl.updateOptions({ draw: next });
      },
      toggleFn: () => {
        const mac = this.props.isMac ?? isMac();
        const activeKey = this.props.voiceShortcut?.active;
        const holdKeyLabel = mac
          ? "Fn"
          : activeKey === "RightAlt"
            ? this.tr("Prawy Alt")
            : activeKey && activeKey !== "RightCtrl"
              ? activeKey
              : this.tr("Prawy Ctrl");
        // Only the browser fixture can fake holding the key; the real key is on the keyboard.
        if (sl && sl.fixture) sl.holdFn(!sl.fnHold);
        else this.notify(this.tr("Przytrzymaj klawisz {key} na klawiaturze, żeby zadać pytanie.", { key: holdKeyLabel }));
      },
      ...(() => {
        const mac = this.props.isMac ?? isMac();
        const activeKey = this.props.voiceShortcut?.active;
        const holdKeyLabel = mac
          ? "Fn"
          : activeKey === "RightAlt"
            ? this.tr("Prawy Alt")
            : activeKey && activeKey !== "RightCtrl"
              ? activeKey
              : this.tr("Prawy Ctrl");
        return {
          micKey: mac ? "⌥⌘M" : "Ctrl+Alt+M",
          previewKey: mac ? "⌥⌘K" : "Ctrl+Alt+K",
          wakeKey: mac ? "⌥⌘Space" : "Ctrl+Alt+Space",
          holdKeyTitle: this.tr("Przytrzymaj"),
          holdKeyLabel,
          holdKeyHint: this.tr("Póki trzymasz {key}, Desk widzi ekran i słucha. Puszczasz, a pytanie idzie do głównego agenta razem ze zrzutem.", { key: holdKeyLabel }),
          holdKeyAria: this.tr("Pytania ze zrzutem po przytrzymaniu {key}", { key: holdKeyLabel }),
          holdKeyNote: this.props.voiceShortcut?.note || "",
          fnAction: sl && sl.fnHold
            ? this.tr("Puść {key} (wyślij)", { key: holdKeyLabel })
            : this.tr("Pokaż: trzymam {key}", { key: holdKeyLabel }),
        };
      })(),
      toggleFnOn: () => {
        if (sl) sl.setFnOn(!sl.fnOn);
      },
      liveHistory: liveHistory,
      liveNoHistory: liveHistory.length === 0,
      tabs,
      showGestures: s.tab === 0,
      showVoice: s.tab === 1,
      showMacKeys: this.props.isMac ?? isMac(),
      showCalls: s.tab === 2,
      showLive: s.tab === 3,
      showScreen: false,
      showTranscription: s.tab === 4,
      showTalks: s.tab === TALKS_TAB,
      openTalks: tabs[TALKS_TAB].pick,
      liveWithScreen: s.liveWithScreen,
      toggleLiveWithScreen: () => {
        const next = !s.liveWithScreen;
        this.setState({ liveWithScreen: next });
        if (actions.setLiveScreen) actions.setLiveScreen(next);
      },
      groups: choose(GROUPS, "group").filter((_, i) => library[i].length > 0),
      gestures,
      total: library.flat().length,
      enabledCount: library.flat().filter((g) => gestureOn(g.id)).length,
      // The OS verifies the owner (Touch ID / Windows Hello); the setting only lets a steady look open that prompt.
      canVerifyOwner: !isLinux(),
      learnFace: () => this.setState({ faceDlg: true }),
      faceDlg: !!s.faceDlg,
      closeFace: () => this.setState({ faceDlg: false }),
      stopClick: (e) => e && e.stopPropagation && e.stopPropagation(),
      faceOn: getPrefs().faceUnlock,
      faceDot: getPrefs().faceUnlock ? "dot dot--emerald" : "dot",
      faceState: this.tr(getPrefs().faceUnlock ? "Włączone" : "Wyłączone"),
      faceToggleLabel: this.tr(getPrefs().faceUnlock ? "Wyłącz" : "Włącz"),
      toggleFace: () => {
        setPrefs({ faceUnlock: !getPrefs().faceUnlock });
        this.setState({ faceTick: (s.faceTick || 0) + 1 });
      },
      faceTitle: this.tr("Twarz do odblokowania"),
      faceLead: this.tr("Gdy Desk jest zablokowany, a Ty patrzysz w ekran przez około sekundę, Desk prosi system o potwierdzenie, że to Ty. Desk sam nie rozpoznaje twarzy, a zdjęcie niczego nie odblokuje."),
      faceMac: this.tr("Mac: Touch ID albo hasło do Maca."),
      faceWin: this.tr("Windows: Windows Hello (twarz, jeśli ją skonfigurujesz)."),
      faceLinux: this.tr("Linux: tylko hasło, kamera nie jest używana."),
      faceCam: this.tr("Kamera działa przy zablokowanym Desku tylko wtedy, gdy to ustawienie jest włączone. Po odblokowaniu od razu się wyłącza."),
      faceClose: this.tr("Zamknij"),
      wake,
      wakeField: s.wake,
      showVoiceDemo: preview,
      showVoiceTrial: !preview,
      wakeReadOnly: wakeCopy.wakeReadOnly,
      editWake: (e) => this.setState({ wake: e.target.value }),
      commitWake: () => this.setState({ wake: s.wake }),
      commands,
      heard: s.heard,
      reaction: s.reaction,
      listening,
      hasTranscript: !!s.heard,
      voiceIdle: !listening && !s.heard,
      voiceIdleHint: preview
        ? this.tr("Wybierz polecenie lub wypróbuj przykładową wypowiedź. Mikrofon pozostanie wyłączony podczas próby.")
        : this.props.voiceTrialDisabled && !trialActive ? wakeCopy.voiceTestBusy : wakeCopy.voiceTestHint,
      voiceStatus: preview ? s.listening
        ? this.tr("Słucham…")
        : s.reaction
          ? this.tr("Tak zareaguje desk")
          : this.tr("Próba głosu")
        : trialActive ? wakeCopy[voiceTrialPhase] : s.heard ? wakeCopy.voiceTestDone : wakeCopy.voiceTest,
      listenLabel: preview ? s.listening ? this.tr("Przerwij") : this.tr("Powiedz coś")
        : trialActive ? wakeCopy.voiceTestStop : wakeCopy.voiceTestStart,
      listenDisabled: !preview && !trialActive && Boolean(this.props.voiceTrialDisabled),
      listen: () => {
        const langTag = speechLang === "en" ? "en-US" : "pl-PL";
        if (!preview) {
          if (trialActive) void actions.stopVoice?.();
          else if (!this.props.voiceTrialDisabled) {
            this.setState({ heard: "", command: -1, reaction: "" });
            void actions.startVoice?.({ language: langTag });
          }
          return;
        }
        if (!s.listening) {
          this.clear("listen");
          this.setState({ listening: true, heard: "", command: -1, reaction: "" });
          if (actions.startVoice) {
            void actions.startVoice({ language: langTag, wakeWord: wake });
          } else {
            this.playCommandPreview(commands.length - 1, rawCommands[rawCommands.length - 1]);
          }
          return;
        }
        this.clear("listen");
        if (actions.stopVoice) void actions.stopVoice();
        this.setState({ listening: false, heard: "", command: -1, reaction: "" });
      },
      conditions: [
        ["approval", "Czeka na zgodę dłużej niż"],
        ["tests", "Testy nie przeszły po 3 próbach"],
        ["deploy", "Deploy skończony"],
        ["limit", "Limit konta prawie wyczerpany"],
      ].map(([key,text], i) => ({text:this.tr(text),delay:i===0,on:callRules[key],toggle:()=>saveRules({[key]:!callRules[key]})})),
      minutes: String(callRules.approvalMinutes),
      editMinutes: (e) => { const n=Number(e.target.value); if(n>=1&&n<=60) saveRules({approvalMinutes:n}); },
      commitMinutes: () => {},
      agents: (this.props.callStatus?.agents || []).map(id=>({
        id,name:id,aria:this.tr("Połączenia od {name}",{name:id}),on:callRules.agents.includes(id),
        toggle:()=>saveRules({agents:callRules.agents.includes(id)?callRules.agents.filter(a=>a!==id):[...callRules.agents,id]}),
      })),
      devices: [["mac","Mac"],["phone","Telefon"],["both","Oba"]].map(([id,name])=>({name:this.tr(name),active:callRules.destination===id,pick:()=>saveRules({destination:id})})),
      callVoices: (() => {
        const cur = normalizeCallVoiceChoice(this.props.callVoice);
        const mac = this.props.isMac ?? isMac();
        return callVoiceOptions((text) => this.tr(text), mac).map((o) => ({
          name: o.label,
          active: cur === o.id,
          pick: () => this.props.setCallVoice?.(o.id),
        }));
      })(),
      callVoiceUsesOpenAi: normalizeCallVoiceChoice(this.props.callVoice) !== "local",
      callVoiceHasConsent: normalizeCallVoiceConsent(this.props.callVoiceConsent) === "allow",
      revokeCallVoiceConsent: () => this.props.revokeCallVoiceConsent?.(),
      callVoiceStatusLine: callVoiceStatusLine(
        this.props.callVoiceStatus,
        normalizeCallVoiceChoice(this.props.callVoice),
        normalizeCallVoiceConsent(this.props.callVoiceConsent),
        (text) => this.tr(text),
        this.props.isMac ?? isMac(),
      ),
      callVoiceTimingsLine: callVoiceTimingsLine(
        this.props.callVoiceTimings,
        (text) => this.tr(text),
      ),
      quiet:callRules.quiet, toggleQuiet:()=>saveRules({quiet:!callRules.quiet}),
      quietStart:callTime(callRules.quietStart), quietEnd:callTime(callRules.quietEnd),
      editQuietStart:(e)=>{const n=callMinutes(e.target.value);if(n!==null)saveRules({quietStart:n});},
      editQuietEnd:(e)=>{const n=callMinutes(e.target.value);if(n!==null)saveRules({quietEnd:n});},
      callSessions:(this.props.callStatus?.sessions || []).map(s=>({id:s.slug,name:s.name ?? s.agent+" · "+s.path.split("/").pop()})),
      callSession:s.callSession || this.props.callStatus?.sessions?.[0]?.slug || "",
      chooseCallSession:(e)=>this.setState({callSession:e.target.value}),
      callHistory:(this.props.callStatus?.history || []).map(h=>({id:h.id,title:h.session.agent+" · "+h.session.path.split("/").pop(),
        when:new Date(h.at*1000).toLocaleString(),status:tk("agentCalls."+h.status),reason:tk("agentCalls.reason."+h.reason)})),
      phoneBlocked:callRules.destination!=="mac" && !this.props.callStatus?.phoneReady,
      noAutoCalls:!callRules.agents.length || !(callRules.approval || callRules.tests || callRules.deploy || callRules.limit),
      showTestCall: this.props.persistentSessions === true,
      callsNeedTmux: this.props.tmuxMissing === true,
      callsTmuxText: tmuxText("call", (text) => this.tr(text)),
      tmuxCommand: tmuxCommand(),
      copyTmux: () => void copyText(tmuxCommand()).then(() => this.notify(this.tr("Skopiowano polecenie.")), (e) => this.notify(String(e))),
      noCallSessions:!this.props.callStatus?.sessions?.length,
      noCallHistory:!this.props.callStatus?.history?.length,
      noCallAgents:!this.props.callStatus?.agents?.length,
      callNow:()=>this.props.call?.(s.callSession || this.props.callStatus?.sessions?.[0]?.slug || ""),
      models: (() => {
        const installed = new Set(
          (this.props.installedAgents || [])
            .filter((a) => a.installed)
            .map((a) => String(a.id || "").toLowerCase()),
        );
        const hasInfo = (this.props.installedAgents || []).length > 0;
        const g = this.props.grounderStatus;
        const localReady = Boolean(g?.available);
        const localBusy = Boolean(g?.pulling);
        return [
          {
            id: "local",
            bin: "",
            place: "Lokalny (Serwer Desk)",
            name: "Wbudowany serwer Desk · Qwen3-VL-2B · głos Reverb-TTS",
            ms: 380,
            noteOk: localReady
              ? "✓ Gotowy · 100% offline bez API i bez Ollamy"
              : localBusy
                ? `${g?.pullStatus || this.tr("Pobieranie")} (${g?.pullPercent ?? 0}%)`
                : "Kliknij Rozpocznij lub Pobierz (~1.5 GB) — zero API i Ollamy",
            noteMissing: "Kliknij Pobierz (~1.5 GB), aby pobrać wbudowany serwer Desk",
          },
          {
            id: "codex",
            bin: "codex",
            place: "Codex (OpenAI Voice)",
            name: "Własny głos Codexa · konto ChatGPT",
            ms: 250,
            noteOk: "✓ Natywny głos OpenAI w tle · bez klucza API",
            noteMissing: "Wymaga instalacji Codex CLI (npm i -g @openai/codex)",
          },
          {
            id: "claude",
            bin: "claude",
            place: "Claude CLI",
            name: "Własny głos Claude · Twoje konto Claude (auto-wybór wolnego konta)",
            ms: 600,
            noteOk: "✓ Bez klucza API · automatycznie omija wyczerpane konto",
            noteMissing: (this.props.isMac ?? isMac())
              ? "Wymaga instalacji Claude Code (brew install --cask claude-code)"
              : "Wymaga instalacji Claude Code (npm i -g @anthropic-ai/claude-code)",
          },
          {
            id: "gemini",
            bin: "gemini",
            place: "Antigravity (Gemini Live)",
            name: "Własny głos Antigravity · konto Google",
            ms: 250,
            noteOk: "✓ Natywny głos Google w tle · bez klucza API",
            noteMissing: "Wymaga instalacji Antigravity (agy) lub Gemini CLI",
          },
        ].map((m, i) => {
          const active = s.model === i;
          const ok = !m.bin || !hasInfo || installed.has(m.bin);
          return {
            ...m,
            place: this.tr(m.place),
            name: this.tr(m.name),
            note: this.tr(ok ? m.noteOk : m.noteMissing),
            active,
            check: active ? "✓" : ok ? "" : "!",
            tone: ok ? "t-emerald" : "t-amber",
            pick: () => {
              this.setState({ model: i });
              setDefaultVoiceAgent(m.id);
              if (!ok) {
                this.notify(this.tr(m.noteMissing));
              }
            },
          };
        });
      })(),
      engineCost: this.tr("Koszt płatnych API: {usd} USD", { usd: (this.props.engineStatus?.costUsd ?? 0).toFixed(4) }),
      engineKeys: [
        { id: "openai", label: this.tr("Klucz OpenAI"), present: !!this.props.engineStatus?.openaiKey },
        { id: "gemini", label: this.tr("Klucz Gemini"), present: !!this.props.engineStatus?.geminiKey },
        { id: "claude", label: this.tr("Klucz Claude"), present: !!this.props.engineStatus?.claudeKey },
      ].map((row) => ({
        ...row,
        status: row.present ? this.tr("Klucz zapisany w pęku") : this.tr("Brak klucza"),
        saveLabel: this.tr("Zapisz w pęku kluczy"),
        draft: s["key_" + row.id] || "",
        change: (e) => this.setState({ ["key_" + row.id]: e.target.value }),
        save: () => {
          const value = String(s["key_" + row.id] || "");
          if (actions.setEngineKey) void actions.setEngineKey(row.id, value);
          this.setState({ ["key_" + row.id]: "" });
        },
      })),
      pipeline,
      latencyLabel: isBrowserPreview() ? this.tr("Łącznie ~{ms} ms", { ms: latency }) : this.tr(nativePl["native.latency"]),
      voice: s.voice,
      engineLabel: this.props.engineLabel || this.tr("Sprawdzanie silnika głosu…"),
      voiceChange: (e) => this.setState({ voice: e.target.value }),
      sample: () => this.sample(),
      sampleLabel: s.speaking ? this.tr("Zatrzymaj") : this.tr("Odsłuchaj"),
      barge: s.barge,
      toggleBarge: () => {
        const next = !s.barge;
        this.setState({ barge: next });
        if (actions.setBargeIn) actions.setBargeIn(next);
      },
      liveCallLabel: (this.props.callActive || live.phase !== "idle") ? this.tr("Zakończ") : this.tr("Rozpocznij rozmowę"),
      liveCallToggle: () => {
        if (this.props.callActive || live.phase !== "idle") {
          if (live.phase !== "idle" && sl) sl.stop();
          if (this.props.callActive && actions.endCall) actions.endCall();
          return;
        }
        if (actions.startLiveCall) {
          actions.startLiveCall(preview ? wake : undefined);
        } else if (typeof this.props.call === "function") {
          this.props.call();
        }
      },
      notice: s.notice,
      dismiss: () => this.setState({ notice: "" }),
    };
  }
}
