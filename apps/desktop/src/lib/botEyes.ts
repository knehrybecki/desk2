export const BOT_AVATAR_SELECTOR = '.av[class*="av--bot-"], .desk-av[data-has-eyes="true"]';
export const BOT_EYE_RADIUS = 240;
export const BOT_EYE_IDLE_MS = 4000;
/** Cap pointer-tracking layout reads to ~30 Hz so fast mouse sweeps never thrash layout at 60-120 Hz. */
const BOT_EYE_THROTTLE_MS = 32;

export interface BotEyeOffset {
  lx: number;
  ly: number;
}

/**
 * Computes the normalised pupil offset (-1..1) from an avatar's centre
 * toward the pointer, reaching full deflection at `maxDistance` pixels.
 */
export function computeBotEyeOffset(
  pointerX: number,
  pointerY: number,
  centerX: number,
  centerY: number,
  maxDistance: number = BOT_EYE_RADIUS,
): BotEyeOffset {
  const dx = pointerX - centerX;
  const dy = pointerY - centerY;
  const dist = Math.hypot(dx, dy);
  if (!Number.isFinite(dist) || dist === 0 || !Number.isFinite(maxDistance) || maxDistance <= 0) {
    return { lx: 0, ly: 0 };
  }
  const divisor = dist > maxDistance ? dist : maxDistance;
  const lx = dx / divisor;
  const ly = dy / divisor;
  return {
    lx: lx === 0 ? 0 : lx,
    ly: ly === 0 ? 0 : ly,
  };
}

function formatOffset(value: number): string {
  return Math.abs(value) < 0.0005 ? "0" : String(Number(value.toFixed(3)));
}

function isVisibleInViewport(rect: DOMRect, viewWidth: number, viewHeight: number): boolean {
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < viewHeight &&
    rect.left < viewWidth
  );
}

function resetEyes(doc: Document): void {
  for (const el of doc.querySelectorAll(BOT_AVATAR_SELECTOR)) {
    if (!(el instanceof HTMLElement)) continue;
    el.style.setProperty("--lx", "0");
    el.style.setProperty("--ly", "0");
    el.removeAttribute("data-tracking");
  }
}

function updateEyes(doc: Document, win: Window, pointerX: number, pointerY: number): void {
  const viewWidth = win.innerWidth;
  const viewHeight = win.innerHeight;
  const updates: Array<{ el: HTMLElement; lx: string; ly: string }> = [];

  for (const el of doc.querySelectorAll(BOT_AVATAR_SELECTOR)) {
    if (!(el instanceof HTMLElement)) continue;
    const rect = el.getBoundingClientRect();
    if (!isVisibleInViewport(rect, viewWidth, viewHeight)) continue;
    const { lx, ly } = computeBotEyeOffset(
      pointerX,
      pointerY,
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    updates.push({ el, lx: formatOffset(lx), ly: formatOffset(ly) });
  }

  for (const { el, lx, ly } of updates) {
    if (el.style.getPropertyValue("--lx") !== lx) el.style.setProperty("--lx", lx);
    if (el.style.getPropertyValue("--ly") !== ly) el.style.setProperty("--ly", ly);
    if (!el.hasAttribute("data-tracking")) el.setAttribute("data-tracking", "");
  }
}

/**
 * Starts global pointer tracking for visible bot avatars and sets `--lx` / `--ly`
 * CSS custom properties in `-1..1`. Returns a cleanup function that removes
 * listeners, cancels pending frames/timers, and resets eyes to centre.
 */
export function startBotEyes(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }

  const win = window;
  const doc = document;
  const motionQuery =
    typeof win.matchMedia === "function" ? win.matchMedia("(prefers-reduced-motion: reduce)") : null;

  let rafId: number | null = null;
  let idleTimer: number | null = null;
  let pointerX = 0;
  let pointerY = 0;
  let lastUpdateMs = 0;
  let tracking = false;
  let stopped = false;

  const cancelPending = (): void => {
    if (rafId !== null) {
      win.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (idleTimer !== null) {
      win.clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const reset = (): void => {
    cancelPending();
    resetEyes(doc);
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (doc.hidden) return;
    pointerX = event.clientX;
    pointerY = event.clientY;

    if (idleTimer !== null) win.clearTimeout(idleTimer);
    idleTimer = win.setTimeout(() => {
      idleTimer = null;
      if (rafId !== null) {
        win.cancelAnimationFrame(rafId);
        rafId = null;
      }
      resetEyes(doc);
    }, BOT_EYE_IDLE_MS);

    if (rafId !== null) return;
    rafId = win.requestAnimationFrame((ts) => {
      rafId = null;
      if (ts - lastUpdateMs < BOT_EYE_THROTTLE_MS) return;
      lastUpdateMs = ts;
      updateEyes(doc, win, pointerX, pointerY);
    });
  };

  const onBlur = (): void => {
    reset();
  };

  const onVisibilityChange = (): void => {
    if (doc.hidden) reset();
  };

  const startTracking = (): void => {
    if (tracking) return;
    tracking = true;
    win.addEventListener("pointermove", onPointerMove, { passive: true });
    win.addEventListener("blur", onBlur);
    doc.addEventListener("visibilitychange", onVisibilityChange);
  };

  const stopTracking = (): void => {
    if (!tracking) return;
    tracking = false;
    win.removeEventListener("pointermove", onPointerMove);
    win.removeEventListener("blur", onBlur);
    doc.removeEventListener("visibilitychange", onVisibilityChange);
    reset();
  };

  const onMotionChange = (event: MediaQueryListEvent): void => {
    if (event.matches) {
      stopTracking();
    } else {
      startTracking();
    }
  };

  if (!motionQuery?.matches) {
    startTracking();
  }
  motionQuery?.addEventListener("change", onMotionChange);

  return () => {
    if (stopped) return;
    stopped = true;
    motionQuery?.removeEventListener("change", onMotionChange);
    stopTracking();
  };
}
