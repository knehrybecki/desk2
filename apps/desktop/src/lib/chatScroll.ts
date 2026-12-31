/**
 * Keeps the reader's place steady in a `flex-direction: column-reverse` chat log (`.dc-talk .history`)
 * while an answer grows at the bottom, and tracks when the floating "Na dół" control should show.
 *
 * Pure keeper logic (`createScrollKeeper`) is decoupled from the DOM so it can be tested without a browser.
 */

export const SCROLL_BOTTOM_THRESHOLD = 80;
export const SCROLL_AWAY_THRESHOLD = 160;
export const SCROLL_NEAR_TOP_THRESHOLD = 320;

/**
 * True when a `flex-direction: column-reverse` scroll container is scrolled near its visual top
 * (oldest rendered turns), so older history pages can load seamlessly before reaching the edge.
 */
export function isNearHistoryTop(scrollTop: number, scrollHeight: number, clientHeight: number): boolean {
  if (scrollHeight <= clientHeight) return false;
  const distFromTop = scrollHeight - clientHeight + scrollTop;
  return distFromTop <= SCROLL_NEAR_TOP_THRESHOLD;
}

export interface ScrollPort<T> {
  getScrollTop(): number;
  setScrollTop(next: number): void;
  isConnected(el: T): boolean;
  /** Top of `el` relative to the `.history` viewport top. */
  topOf(el: T): number;
  /** Finds the first visible block inside `.turns` (called only on user scroll, never on every streamed letter). */
  findFirstVisible(): T | null;
  onAwayChange?(away: boolean): void;
}

export interface ScrollKeeper<T> {
  onScroll(): void;
  onResize(): void;
  /** Pins a clicked disclosure row so expanding/collapsing steps never shifts the clicked line. */
  pinElement(el: T): void;
  /** Cancels an active smooth glide back to bottom when the user grabs scroll (wheel/touch/pointer). */
  onUserInterrupt(): void;
  /** Starts returning to bottom (`smooth` keeps away hidden during the glide until scrollTop reaches 0). */
  goToBottom(smooth: boolean): void;
  /** Resets anchor and away state when switching conversations. */
  reset(): void;
  isAway(): boolean;
  getAnchor(): T | null;
}

export function createScrollKeeper<T>(port: ScrollPort<T>): ScrollKeeper<T> {
  let anchor: T | null = null;
  let stood = 0;
  let at = 0;
  let away = false;
  let selfTarget: number | null = null;
  let glidingToBottom = false;
  let pinned = false;

  const setAway = (next: boolean) => {
    if (away === next) return;
    away = next;
    port.onAwayChange?.(next);
  };

  const updateAway = (scrollTop: number) => {
    if (scrollTop > -SCROLL_BOTTOM_THRESHOLD) setAway(false);
    else if (scrollTop <= -SCROLL_AWAY_THRESHOLD) setAway(true);
  };

  const pickAnchor = (scrollTop: number) => {
    const row = port.findFirstVisible();
    if (!row) {
      anchor = null;
      return;
    }
    anchor = row;
    stood = port.topOf(row);
    at = scrollTop;
    pinned = false;
  };

  const compensate = (curScroll: number): boolean => {
    if (!anchor || !port.isConnected(anchor)) return false;
    const curTop = port.topOf(anchor);
    const grew = curTop - (stood - (curScroll - at));
    if (Math.abs(grew) < 0.5) return false;
    const next = curScroll + grew;
    selfTarget = next;
    port.setScrollTop(next);
    const actual = port.getScrollTop();
    // Update stored position without a second layout read; accounts for clamping at scrollTop = 0.
    stood = curTop - (actual - curScroll);
    at = actual;
    return true;
  };

  return {
    onResize() {
      if (glidingToBottom) return;
      const curScroll = port.getScrollTop();
      if (anchor && port.isConnected(anchor)) {
        compensate(curScroll);
        // When a temporary click pin collapses back to bottom, release it so bottom auto-follow resumes.
        if (pinned && port.getScrollTop() > -4) {
          anchor = null;
          pinned = false;
          setAway(false);
        }
        return;
      }
      anchor = null;
      pinned = false;
      if (curScroll <= -SCROLL_BOTTOM_THRESHOLD) {
        pickAnchor(curScroll);
      }
    },

    onScroll() {
      const curScroll = port.getScrollTop();
      if (glidingToBottom) {
        if (curScroll > -4) {
          glidingToBottom = false;
          anchor = null;
          pinned = false;
          setAway(false);
        }
        return;
      }
      if (selfTarget !== null && Math.abs(curScroll - selfTarget) < 1) {
        selfTarget = null;
        return;
      }
      selfTarget = null;
      pinned = false;
      // Compensate any growth that happened in the same frame before this scroll event fired.
      compensate(curScroll);
      const afterScroll = port.getScrollTop();
      anchor = null;
      updateAway(afterScroll);
      if (afterScroll > -SCROLL_BOTTOM_THRESHOLD) return;
      pickAnchor(afterScroll);
    },

    pinElement(el: T) {
      if (!port.isConnected(el)) return;
      glidingToBottom = false;
      anchor = el;
      pinned = true;
      stood = port.topOf(el);
      at = port.getScrollTop();
    },

    onUserInterrupt() {
      glidingToBottom = false;
    },

    goToBottom(smooth: boolean) {
      anchor = null;
      pinned = false;
      selfTarget = null;
      setAway(false);
      if (smooth) {
        glidingToBottom = true;
      } else {
        glidingToBottom = false;
        port.setScrollTop(0);
      }
    },

    reset() {
      anchor = null;
      pinned = false;
      selfTarget = null;
      glidingToBottom = false;
      setAway(false);
    },

    isAway: () => away,
    getAnchor: () => anchor,
  };
}

/**
 * Finds the first visible leaf block inside `.turns` relative to `historyTop`,
 * descending into `.agent-turn` -> `.turn-body` -> `.cx-parts` -> `.say > .rich-markdown`
 * so a growing paragraph inside the currently read turn stays anchored to the exact block being read.
 */
export function findFirstVisibleBlock(turns: HTMLElement, historyTop: number): HTMLElement | null {
  const firstVisibleChild = (container: Element): HTMLElement | null => {
    for (let i = 0; i < container.children.length; i++) {
      const child = container.children[i] as HTMLElement;
      const rect = child.getBoundingClientRect();
      if (rect.height <= 0) continue;
      if (rect.bottom > historyTop + 1) return child;
    }
    return null;
  };

  let hit = firstVisibleChild(turns);
  if (!hit) return null;

  // Descend into an agent turn so we anchor to a block inside the answer rather than the whole growing turn.
  if (hit.classList.contains("agent-turn")) {
    const body = hit.querySelector<HTMLElement>(":scope > .turn-body");
    if (body) {
      const bodyHit = firstVisibleChild(body);
      if (bodyHit) {
        hit = bodyHit;
        if (hit.classList.contains("cx-parts")) {
          const partHit = firstVisibleChild(hit);
          if (partHit) hit = partHit;
        }
        if (hit.classList.contains("say")) {
          const md = hit.querySelector<HTMLElement>(":scope > .rich-markdown");
          const blockHit = md ? firstVisibleChild(md) : null;
          if (blockHit) hit = blockHit;
        }
      }
    }
  }
  return hit;
}

/** Attaches the scroll keeper + ResizeObserver to a `.history` / `.turns` pair. */
export function attachChatScroll(
  history: HTMLElement,
  turns: HTMLElement,
  onAwayChange: (away: boolean) => void,
  onNearTop?: () => void,
): { keeper: ScrollKeeper<HTMLElement>; dispose: () => void } {
  const keeper = createScrollKeeper<HTMLElement>({
    getScrollTop: () => history.scrollTop,
    setScrollTop: (next) => { history.scrollTop = next; },
    isConnected: (el) => el.isConnected && turns.contains(el),
    topOf: (el) => el.getBoundingClientRect().top - history.getBoundingClientRect().top,
    findFirstVisible: () => findFirstVisibleBlock(turns, history.getBoundingClientRect().top),
    onAwayChange,
  });

  const onScroll = () => {
    keeper.onScroll();
    if (onNearTop && isNearHistoryTop(history.scrollTop, history.scrollHeight, history.clientHeight)) {
      onNearTop();
    }
  };
  const onInterrupt = () => keeper.onUserInterrupt();
  const onToggleDown = (e: Event) => {
    const target = e.target as HTMLElement | null;
    const toggle = target?.closest<HTMLElement>("button.cx-head, button.cx-over, button.kw-trail-head, button.kw-item, button.kw-early");
    if (!toggle || !turns.contains(toggle)) return;
    // Pin the row header (or card) so opening/closing its fold never shifts the clicked line.
    const row = toggle.closest<HTMLElement>(".cx-card, .kw-trail, .kw-card") ?? toggle;
    keeper.pinElement(row);
  };

  const onToggleKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") onToggleDown(e);
  };

  history.addEventListener("scroll", onScroll, { passive: true });
  history.addEventListener("wheel", onInterrupt, { passive: true });
  history.addEventListener("touchstart", onInterrupt, { passive: true });
  turns.addEventListener("pointerdown", onToggleDown, true);
  turns.addEventListener("keydown", onToggleKey, true);

  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(() => keeper.onResize());
    ro.observe(turns);
  }

  return {
    keeper,
    dispose: () => {
      history.removeEventListener("scroll", onScroll);
      history.removeEventListener("wheel", onInterrupt);
      history.removeEventListener("touchstart", onInterrupt);
      turns.removeEventListener("pointerdown", onToggleDown, true);
      turns.removeEventListener("keydown", onToggleKey, true);
      ro?.disconnect();
    },
  };
}
