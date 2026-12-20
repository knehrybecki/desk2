// @ts-nocheck -- logic ported from Glos.dc.html (mockup runtime contract); backend actions and voice events come from props (routes/glos.tsx).
import { isBrowserPreview } from "@/lib/runtime";
import { nativePl } from "@/i18n/native";
import { DCLogic } from "@/dc/logic";
import { pl } from "@/i18n/pl";
import { cameraPill, isStopPhrase, loadGlosMode, saveGlosMode } from "@/gestures/liveModel";
import { getPrefs, setPrefs } from "@/state/prefs";
import { historyMeta } from "@/lib/screenLive";
import { CHAT_MODELS } from "@/lib/chatCatalog";
import {
  buildPipeline,
  CLICK_MODELS,
  filterGesturesByGroup,
  FOCUS_POINTS,
  GESTURES,
  GROUPS,
  HAND_STEPS,
  ICONS,
  LIVE_HISTORY_SEED,
  LOOP,
  matchVoiceReaction,
  MODELS,
  RIPPLES,
  skeleton,
  speechModelRows,
  voiceCommands,
} from "../glosModel";

const IDLE_LIVE = { phase: "idle", status: "idle", shot: null, labels: [], cursor: null, consent: null, lines: [], steps: 0, actions: 0, stopReason: null, error: null, options: { model: "", ask: true, takeover: true, draw: true }, trusted: false };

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
    const startMode = loadGlosMode(typeof localStorage === "undefined" ? null : localStorage);
    this.savedMode = startMode;
    this.state = {
      mode: startMode,
      tab: 0,
      group: 0,
      muted: false,
      wake: "desk",
      preview: false,
      loop: 0,
      demo: null,
      frame: 0,
      off: {},
      calibration: "",
      ticks: 0,
      heard: "",
      reaction: "",
      listening: false,
      command: -1,
      notice: "",
      calls: isBrowserPreview() ? [true, true, false, true] : [false, false, false, false],
      agents: isBrowserPreview() ? [true, true, false, false] : [false, false, false, false],
      minutes: "2",
      device: 2,
      quiet: isBrowserPreview(),
      model: 0,
      voice: "regular",
      speaking: false,
      barge: true,
      liveMuted: false,
      clickModel: 0,
      liveAsk: true,
      liveTakeover: true,
      liveDraw: true,
      autoDl: true,
    };
  }

  componentDidMount() {
    this.syncLive();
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
    const gm = this.props.gestureMode;
    if (gm && gm.seq !== (prevProps && prevProps.gestureMode && prevProps.gestureMode.seq) && gm.mode !== this.state.mode) {
      this.setState({ mode: gm.mode });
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
    const partial = this.props.voicePartial;
    if (partial && partial.seq !== (prevProps && prevProps.voicePartial && prevProps.voicePartial.seq)) {
      if (this.state.listening) this.setState({ heard: partial.text });
    }
    const finalEv = this.props.voiceFinal;
    if (finalEv && finalEv.seq !== (prevProps && prevProps.voiceFinal && prevProps.voiceFinal.seq)) {
      const wake = this.state.wake.trim() || "desk";
      if (isStopPhrase(finalEv.text) && this.state.mode !== 0) this.setState({ mode: 0 });
      this.setState({
        listening: false,
        heard: finalEv.text,
        reaction: this.tr(matchVoiceReaction(finalEv.text, wake)),
      });
    }
  }

  componentWillUnmount() {
    Object.keys(this.timers).forEach((k) => this.clear(k));
    this.stopSample();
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
      if (g.id === "D4") this.calibrate("eyes");
    });
  }

  calibrate(kind) {
    if (!isBrowserPreview()) { this.notify(this.tr(nativePl["native.unavailable"])); return; }
    this.preview(false);
    this.clear("cal");
    const finish = () => {
      this.setState({ calibration: "", ticks: 0 });
      this.notify(
        kind === "eyes"
          ? this.tr("Wzrok skalibrowany.")
          : this.tr("Dłoń rozpoznana. Dopasowano progi gestów."),
      );
    };
    if (this.calm) return finish();
    this.setState({ calibration: kind, ticks: 0 });
    const tick = (n) => {
      if (n === 50) return finish();
      this.setState({ ticks: n });
      this.after("cal", 200, () => tick(n + 1));
    };
    this.after("cal", 200, () => tick(1));
  }

  cancelCal() {
    this.clear("cal");
    this.setState({ calibration: "", ticks: 0 });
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
    const wake = s.wake.trim() || "desk";
    const cal = s.calibration;
    const eyeCal = cal === "eyes";
    const unavailable = () => this.notify(this.tr(nativePl["native.unavailable"]));
    const choose = (names, key) => names.map((name, i) => ({ name: this.tr(name), active: s[key] === i, pick: () => !isBrowserPreview() && key === "device" ? unavailable() : this.setState({ [key]: i }) }));
    const toggle = (key) => () => this.setState((prev) => ({ [key]: !prev[key] }));
    const flip = (key, i) => () => !isBrowserPreview() ? unavailable() : this.setState((prev) => ({ [key]: prev[key].map((v, n) => (n === i ? !v : v)) }));
    const tk = (key) => (this.props.t ? this.props.t(key) : pl[key]);
    const camStatus = this.props.camera || "off";
    const camPill = cameraPill(camStatus, s.preview);
    const liveShown = s.preview && !s.demo && camStatus === "running";
    const togglePreview = () => this.preview(!s.preview);
    const toggleMic = toggle("muted");
    const orbClick = () => this.setState({ mode: s.mode === 2 ? 0 : 2 });
    const orbAction = s.mode === 2 ? this.tr("Wyłącz sterowanie") : this.tr("Włącz tryb desk");

    const tabs = [
      "Biblioteka gestów",
      "Głos",
      "Agent dzwoni do Ciebie",
      "Rozmowa na żywo",
      "Ekran na żywo",
    ].map((name, i) => ({
      name: this.tr(name),
      active: s.tab === i,
      pick: () => {
        this.clear("listen");
        if (s.listening && actions.stopVoice) actions.stopVoice();
        this.stopSample();
        this.preview(false);
        this.setState({ tab: i, speaking: false, listening: false, heard: "", reaction: "", command: -1 });
      },
    }));

    const gestures = filterGesturesByGroup(s.group).map((g) => {
      const name = this.tr(g.name);
      return {
        ...g,
        name,
        description: this.tr(g.description),
        time: this.tr(g.time),
        result: this.tr(g.result),
        tryAria: this.tr("Wypróbuj gest {name}", { name }),
        off: !!s.off[g.id],
        on: !s.off[g.id],
        toggle: () => !isBrowserPreview() ? unavailable() : this.setState((prev) => ({ off: { ...prev.off, [g.id]: !prev.off[g.id] } })),
        tryIt: () => this.tryGesture(g),
      };
    });

    const two = s.demo && (s.demo.id === "B5" || s.demo.id === "B6");
    const pose = s.demo ? (s.frame < 0 ? "open" : s.demo.frames[s.frame]) : LOOP[s.loop][0];
    const space = s.frame > 0 ? 12 : 0;
    const hands = two
      ? [
          skeleton(pose, `translate(${72 - space} 26) scale(-.56 .56)`),
          skeleton(pose, `translate(${76 + space} 26) scale(.56)`),
        ]
      : [skeleton(pose, "translate(14 0)")];
    const idx = Math.floor(s.ticks / 10);
    const progress = (s.ticks + 1) * 2;

    const rawCommands = voiceCommands(wake).map(([label, reaction, example]) => {
      const translatedLabel =
        label === wake
          ? wake
          : label === `hej ${wake}`
            ? this.tr("hej {wake}", { wake })
            : label === `${wake}, …`
              ? this.tr("{wake}, …", { wake })
              : this.tr(label);
      const translatedExample =
        example === `${wake}, napisz nowego maila do Ani`
          ? this.tr("{wake}, napisz nowego maila do Ani", { wake })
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

    const { stages: rawPipeline, latency } = buildPipeline(s.model);
    const pipeline = rawPipeline.map((p) => ({
      ...p,
      ms:isBrowserPreview() ? p.ms : "—",
      label: this.tr(p.label),
      detail: this.tr(p.detail),
    }));

    const speechModels = speechModelRows(this.props.voiceStatus).map((sm) => ({
      ...sm,
      name: this.tr(sm.name),
      kind: this.tr(sm.kind),
      note: this.tr(sm.note),
      get: () => {
        if (actions.downloadModel) void actions.downloadModel(sm.id, this.tr(sm.name));
      },
    }));

    const micStatus = s.muted ? this.tr("wyciszony") : "pl-PL";
    const modeTitle =
      s.mode === 0
        ? this.tr("Śpię")
        : s.mode === 1
          ? s.muted
            ? this.tr("Czekam na gest")
            : this.tr("Słucham słowa »{wake}«", { wake })
          : this.tr("Tryb desk: sterujesz rękami i głosem");
    const modeHint =
      s.mode === 0
        ? this.tr("Sterowanie kursorem jest wyłączone.")
        : s.mode === 1
          ? s.muted
            ? this.tr("Włącz mikrofon lub pokaż otwartą dłoń.")
            : this.tr("Powiedz „hej {wake}” lub pokaż otwartą dłoń.", { wake })
          : this.tr("Wzrok wybiera cel, a palec prowadzi kursor.");

    const sl = this.props.screenLive;
    const liveMuted = sl ? sl.muted : s.liveMuted;
    const live = sl ? sl.state : IDLE_LIVE;
    const liveOpts = live.options || { model: "", ask: s.liveAsk, takeover: s.liveTakeover, draw: s.liveDraw };
    const liveAsk = sl ? (liveOpts.ask && !live.trusted) : s.liveAsk;
    const liveTakeover = sl ? liveOpts.takeover : s.liveTakeover;
    const liveDraw = sl ? liveOpts.draw : s.liveDraw;
    const activeModelName = live.phase !== "idle" && liveOpts.model ? liveOpts.model : CLICK_MODELS[s.clickModel];
    const agentName = CHAT_MODELS[[0, 2, 0][s.clickModel]].short;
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
          if (s.listening && actions.stopVoice) actions.stopVoice();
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
        if (!e.altKey || !e.metaKey || e.repeat || cal) return;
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
      muted: s.muted,
      micAction: s.muted ? this.tr("Włącz mikrofon") : this.tr("Wycisz mikrofon"),
      micChipText: this.tr("Mikrofon: {status}", { status: micStatus }),
      micDot: s.muted ? "" : "dot--emerald",
      toggleMic,
      wakeShortcutText: this.tr("Otwarta dłoń 0,6 s · „hej {wake}” ·", { wake }),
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
      liveStatus:
        live.phase === "paused"
          ? this.tr("Wstrzymane — przejąłeś sterowanie")
          : this.tr(
              {
                idle: "Gotowy",
                listening: "Słucham i patrzę",
                looking: "Patrzę na ekran",
                thinking: "Myślę",
                acting: "Działam na ekranie",
              }[live.status],
            ),
      liveMeta:
        live.phase === "idle"
          ? live.error || this.tr("Mikrofon i ekran wyłączone")
          : this.tr("{model} · Parakeet + Reverb · {steps} kroków · {actions} akcji", {
              model: activeModelName,
              steps: live.steps,
              actions: live.actions,
            }),
      showConsent: live.phase === "running" && !!live.consent,
      consentText: live.consent ? live.consent.text : "",
      consentMeta: live.consent ? [live.consent.target, live.consent.display ? this.tr("zrzut") + " " + live.consent.display : ""].filter(Boolean).join(" · ") : "",
      alwaysLabel: this.tr("Zawsze w tej sesji"),
      liveImage: live.shot && live.shot.pngBase64 ? `data:image/png;base64,${live.shot.pngBase64}` : "",
      liveSample: isBrowserPreview() && !(live.shot && live.shot.pngBase64),
      liveLabels: live.labels.map((l) => ({ left: `${l.x}%`, top: `${l.y}%`, text: l.text })),
      liveCursor: !!live.cursor,
      liveCursorLeft: live.cursor ? `${live.cursor.x}%` : "0",
      liveCursorTop: live.cursor ? `${live.cursor.y}%` : "0",
      liveLines: live.lines.map((l) => ({
        cls: l.cls,
        who: l.who === "Ty" ? this.tr("Ty") : agentName,
        text: l.text,
      })),
      startLive: () => {
        if (sl) sl.start({ clickModel: s.clickModel, ask: liveAsk, takeover: liveTakeover, draw: liveDraw });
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
      clickModels: choose(CLICK_MODELS, "clickModel"),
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
        // Only the browser fixture can fake holding Fn; the real key is on the keyboard.
        if (sl && sl.fixture) sl.holdFn(!sl.fnHold);
        else this.notify(this.tr("Przytrzymaj klawisz Fn na klawiaturze, żeby zadać pytanie."));
      },
      fnAction: sl && sl.fnHold ? this.tr("Puść Fn (wyślij)") : this.tr("Pokaż: trzymam Fn"),
      toggleFnOn: () => {
        if (sl) sl.setFnOn(!sl.fnOn);
      },
      liveHistory: liveHistory,
      liveNoHistory: liveHistory.length === 0,
      tabs,
      showGestures: s.tab === 0,
      showVoice: s.tab === 1,
      showCalls: s.tab === 2,
      showLive: s.tab === 3,
      showScreen: s.tab === 4,
      groups: choose(GROUPS, "group"),
      gestures,
      total: GESTURES.length,
      enabledCount: GESTURES.filter((g) => !s.off[g.id]).length,
      learnHand: () => {
        if (!(this.props.live && this.props.live.startTuning())) this.calibrate("hand");
      },
      // The OS verifies the owner (Touch ID / Windows Hello); the setting only lets a steady look open that prompt.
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
      learnEyes: () => this.calibrate("eyes"),
      calibrating: !!cal,
      eyeCal,
      handCal: cal === "hand",
      calTitle: eyeCal ? this.tr("Kalibracja wzroku") : this.tr("Naucz dłoń"),
      calIcon: ICONS[HAND_STEPS[idx][0]],
      instruction: eyeCal
        ? this.tr("Spójrz na punkt {pos}.", { pos: this.tr(FOCUS_POINTS[idx][2]) })
        : this.tr(HAND_STEPS[idx][1]),
      calHint: eyeCal
        ? this.tr("Trzymaj głowę nieruchomo. Zmieniaj punkt co 2 s.")
        : this.tr("Utrzymaj gest, aż pojawi się kolejny krok."),
      targets: FOCUS_POINTS.map(([x, y], i) => ({ x, y, active: i === idx })),
      step: idx + 1,
      progress,
      dash: 150.8 * (1 - progress / 100),
      cancelCal: () => this.cancelCal(),
      wake,
      wakeField: s.wake,
      editWake: (e) => this.setState({ wake: e.target.value }),
      commitWake: () => this.setState({ wake: s.wake }),
      commands,
      heard: s.heard,
      reaction: s.reaction,
      listening: s.listening,
      hasTranscript: !!s.heard,
      voiceIdle: !s.listening && !s.heard,
      voiceStatus: s.listening
        ? this.tr("Słucham…")
        : s.reaction
          ? this.tr("Tak zareaguje desk")
          : this.tr("Próba głosu"),
      listenLabel: s.listening ? this.tr("Przerwij") : this.tr("Powiedz coś"),
      listen: () => {
        if (!s.listening) {
          this.clear("listen");
          this.setState({ listening: true, heard: "", command: -1, reaction: "" });
          if (actions.startVoice) {
            void actions.startVoice({ language: "pl-PL", wakeWord: wake });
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
        "Czeka na zgodę dłużej niż",
        "Testy nie przeszły po 3 próbach",
        "Deploy skończony",
        "Limit konta prawie wyczerpany",
      ].map((text, i) => ({
        text: this.tr(text),
        delay: i === 0,
        on: s.calls[i],
        toggle: flip("calls", i),
      })),
      minutes: s.minutes,
      editMinutes: (e) => this.setState({ minutes: e.target.value }),
      commitMinutes: () =>
        this.setState({ minutes: String(Math.max(1, Math.min(60, parseInt(s.minutes, 10) || 2))) }),
      agents: [
        ["claude", "Claude Code"],
        ["codex", "Codex"],
        ["gemini", "Gemini"],
        ["grok", "Grok 4"],
      ].map(([id, name], i) => ({
        id,
        name,
        aria: this.tr("Połączenia od {name}", { name }),
        on: s.agents[i],
        toggle: flip("agents", i),
      })),
      devices: choose(["Mac", "iPhone", "Oba"], "device"),
      quiet: s.quiet,
      toggleQuiet: isBrowserPreview() ? toggle("quiet") : unavailable,
      callNow: () => {
        if (!isBrowserPreview()) { unavailable(); return; }
        if (typeof this.props.call === "function") this.props.call();
        else this.notify(this.tr("Claude Code dzwoni do Ciebie. Odbieranie połączeń jest dostępne w aplikacji desk."));
      },
      models: MODELS.map((m, i) => ({
        ...m,
        ms:isBrowserPreview() ? m.ms : "—",
        place: this.tr(m.place),
        name: this.tr(m.name),
        note: this.tr(m.note),
        active: s.model === i,
        check: s.model === i ? "✓" : "",
        tone: m.cloud ? "t-amber" : "muted",
        pick: () => isBrowserPreview() ? this.setState({ model: i }) : unavailable(),
      })),
      pipeline,
      latencyLabel: isBrowserPreview() ? this.tr("Łącznie ~{ms} ms", { ms: latency }) : this.tr(nativePl["native.latency"]),
      voice: s.voice,
      voiceChange: (e) => this.setState({ voice: e.target.value }),
      sample: () => this.sample(),
      sampleLabel: s.speaking ? this.tr("Zatrzymaj") : this.tr("Odsłuchaj"),
      barge: s.barge,
      toggleBarge: () => {
        const next = !s.barge;
        this.setState({ barge: next });
        if (actions.setBargeIn) actions.setBargeIn(next);
      },
      liveCallLabel: this.props.callActive ? this.tr("Zakończ rozmowę") : this.tr("Rozpocznij rozmowę"),
      liveCallToggle: () => {
        if (this.props.callActive) {
          if (actions.endCall) actions.endCall();
        } else if (actions.startLiveCall) {
          actions.startLiveCall(wake);
        } else if (typeof this.props.call === "function") {
          this.props.call();
        }
      },
      notice: s.notice,
      dismiss: () => this.setState({ notice: "" }),
    };
  }
}
