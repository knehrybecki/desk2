// App-owned hands-only camera + recognizer. Route changes and hidden windows do not stop it.
import { Gestures } from "./gestures";
import { cameraWanted, engineMode, handSegments, uiModeAfter, type CameraStatus } from "./liveModel";
import { initSfx, resumeSfx, sfx } from "./sfx";
import { errorText, viewport } from "./shared";
import { Tuning } from "./tuning";
import { Vision } from "./vision";
import type { HandDetection } from "./hands";
import type { Mode } from "./types";

export type LiveHooks = {
  /** Camera/engine state changed. */
  status: (status: CameraStatus) => void;
  /** The engine ended control (fist 1 s, Esc) or woke it (open palm); value is a Głos mode index. */
  mode: (uiMode: number) => void;
  /** Gesture "Kawa". */
  coffee: () => void;
  /** Gesture "Blokada". Gestures never unlock. */
  lock: () => void;
  /** Number of hands currently seen (for the point counter). */
  hands: (count: number) => void;
  /** User-facing message (tuning result, model errors). */
  notice: (text: string) => void;
};

const STASH_STYLE = "position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none;overflow:hidden";

export class LiveGestures {
  private uiMode = 0;
  private want = false;
  private locked = false;
  private sleeping = false;
  private vision?: Vision;
  private timer = 0;
  private status: CameraStatus = "off";
  private seen: readonly HandDetection[] = [];
  private seenCount = 0;
  private attached = false;
  private readonly stash = document.createElement("div");
  private readonly video = document.createElement("video");
  private readonly overlay = document.createElement("canvas");
  private readonly frame = document.createElement("div");
  private host: HTMLElement | null = null;
  private readonly tuning: Tuning;
  private gestures?: Gestures;

  constructor(private readonly hooks: LiveHooks) {
    this.stash.setAttribute("style", STASH_STYLE);
    this.stash.setAttribute("aria-hidden", "true");
    this.video.muted = true;
    this.video.playsInline = true;
    this.frame.className = "dv-live-frame";
    this.frame.append(this.video, this.overlay);
    this.stash.append(this.frame);
    this.tuning = new Tuning((msg) => this.hooks.notice(msg));
  }

  get cameraStatus(): CameraStatus {
    return this.status;
  }

  attach() {
    if (this.attached) return;
    this.attached = true;
    document.body.append(this.stash);
    addEventListener("keydown", this.onKey, true);
    initSfx(() => undefined);
    this.sync();
  }

  /** Stops everything and removes the listeners (also used by React StrictMode's cleanup). */
  detach() {
    if (!this.attached) return;
    this.attached = false;
    removeEventListener("keydown", this.onKey, true);
    this.want = false;
    this.stop();
    this.host = null;
    this.stash.remove();
    this.frame.remove();
    this.stash.append(this.frame);
  }

  setMode(uiMode: number) {
    this.uiMode = uiMode;
    this.sync();
  }

  /** While Desk is locked the camera and the gestures stop; they restart after unlock if the mode still wants them. */
  setLocked(locked: boolean) {
    this.locked = locked;
    this.sync();
  }

  setSleeping(sleeping: boolean) {
    this.sleeping = sleeping;
    this.sync();
  }

  /** A failed request is retried only after the person asks, never on a route change. */
  retry() {
    if (this.want && !this.vision) void this.start();
  }

  /** Moves the live picture into `host` (preview shown) or hides it again (null). */
  mountPreview(host: HTMLElement | null) {
    if (host === this.host) return;
    this.host = host;
    (host ?? this.stash).append(this.frame);
    // Re-inserting after React removed the old host pauses the element.
    if (this.video.srcObject && this.video.paused) void this.video.play().catch(() => undefined);
    this.drawOverlay();
  }

  startTuning(): boolean {
    if (!this.vision || this.status !== "running") return false;
    this.tuning.start(performance.now());
    resumeSfx();
    sfx("listenOn");
    return true;
  }

  private readonly onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !e.repeat && this.vision) this.endControl();
  };

  private endControl() {
    this.uiMode = 0;
    this.hooks.mode(0);
    this.sync();
  }

  private sync() {
    const want = this.attached && cameraWanted(this.uiMode, document.hidden, this.locked, this.sleeping);
    if (want === this.want) return;
    this.want = want;
    if (want) void this.start();
    else this.stop();
  }

  private setStatus(status: CameraStatus) {
    if (status === this.status) return;
    this.status = status;
    this.hooks.status(status);
  }

  private async start() {
    if (this.vision) return;
    this.setStatus("starting");
    resumeSfx();
    const vision = new Vision(this.video, {
      hands: (hands, video, now, dt) => this.onHands(hands, video, now, dt),
      face: () => undefined,
      event: () => undefined,
      error: (message) => this.onVisionError(message),
      cameraLost: status => { if (this.vision === vision) this.fail(status); },
    }, false, true);
    this.vision = vision;
    this.gestures = new Gestures(
      { cardAt: () => undefined, focus: () => undefined, place: () => undefined },
      { active: false, down: () => undefined, move: () => undefined, up: () => undefined },
      {
        mode: (): Mode => engineMode(this.uiMode),
        change: (mode) => this.onEngineMode(mode),
        gaze: () => null,
        error: (e) => this.hooks.notice(errorText(e)),
        thumb: () => undefined,
        paused: () => this.tuning.active,
        pointer: () => false,
        coffee: () => this.hooks.coffee(),
        lock: () => this.hooks.lock(),
        sfx,
        resumeSfx,
      },
    );
    const cameraP = vision.startCamera().then(camera => {
      // Permission or hardware failure must be visible even if model loading is slow.
      if (this.vision === vision && camera !== "running") this.fail(camera);
      return camera;
    });
    // Models first: a bad model must not wait for a pending camera permission prompt.
    if (!(await vision.loadModels())) {
      if (this.vision === vision) this.fail("error");
      return;
    }
    const camera = await cameraP;
    if (this.vision !== vision) return;
    if (camera !== "running") return this.fail(camera);
    this.setStatus("running");
    this.schedule();
  }

  private fail(status: CameraStatus) {
    this.stop();
    this.setStatus(status);
  }

  private onVisionError(message: string) {
    // Camera and model failures are reported through the pill; per-frame errors reach the user once.
    if (!message.startsWith("Kamera:") && !message.startsWith("MediaPipe:")) this.hooks.notice(message);
  }

  private onEngineMode(mode: Mode) {
    const next = uiModeAfter(mode, this.uiMode);
    if (next === this.uiMode) return;
    this.uiMode = next;
    this.hooks.mode(next);
    this.sync();
  }

  private onHands(hands: HandDetection[], video: { width: number; height: number }, now: number, dt: number) {
    this.seen = hands;
    if (this.tuning.active) {
      const d = hands[0];
      this.tuning.feed(d?.landmarks ?? null, video, d?.scores, now, d?.side);
    }
    this.gestures?.update(hands, video, viewport(), now, dt);
    if (hands.length !== this.seenCount) {
      this.seenCount = hands.length;
      this.hooks.hands(hands.length);
    }
    this.drawOverlay();
  }

  // rAF is suspended when the dropdown is hidden. Native main-window background scheduling
  // keeps this bounded timer alive; no frame backlog accumulates while the machine sleeps.
  private schedule() {
    this.timer = window.setTimeout(this.loop, document.hidden ? 100 : 1000 / 30);
  }

  private readonly loop = () => {
    if (!this.vision) return;
    const now = performance.now();
    this.vision.detect(now);
    this.gestures?.expire(now);
    if (this.tuning.active) this.tuning.render(now);
    if (this.vision) this.schedule();
  };

  private drawOverlay() {
    if (!this.host) return;
    const { videoWidth: w, videoHeight: h } = this.video;
    if (!w || !h) return;
    if (this.overlay.width !== w) this.overlay.width = w;
    if (this.overlay.height !== h) this.overlay.height = h;
    const ctx = this.overlay.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    const accent = getComputedStyle(this.host).getPropertyValue("--accent").trim() || "#5ac8fa";
    ctx.strokeStyle = accent;
    ctx.fillStyle = accent;
    ctx.lineWidth = Math.max(2, w / 360);
    ctx.lineCap = "round";
    for (const hand of this.seen) {
      ctx.beginPath();
      for (const [a, b] of handSegments(hand.landmarks, w, h)) {
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
      for (const p of hand.landmarks) {
        ctx.beginPath();
        ctx.arc(p.x * w, p.y * h, ctx.lineWidth * 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  private stop() {
    window.clearTimeout(this.timer);
    this.vision?.stop();
    this.vision = undefined;
    this.tuning.cancel();
    this.gestures?.suspend();
    this.gestures = undefined;
    this.seen = [];
    if (this.seenCount) {
      this.seenCount = 0;
      this.hooks.hands(0);
    }
    this.overlay.getContext("2d")?.clearRect(0, 0, this.overlay.width, this.overlay.height);
    this.setStatus("off");
  }
}
