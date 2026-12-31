import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Animated, PanResponder, Pressable, StyleSheet, View, useWindowDimensions,
  type GestureResponderEvent, type LayoutChangeEvent, type PanResponderGestureState,
} from 'react-native';
import { MOTION, useTheme } from '../theme';
import { C, Icon, STRONG, T } from './ui';

/** Pixels from either screen edge reserved for iOS interactive pop and Android system back. */
export const EDGE_GUARD = 28;
/** Resting width of the revealed destructive button at 1x text scale. */
export const ACTION_WIDTH = 88;

/** Distance past which releasing a leftward drag triggers the destructive action directly. */
export function fullSwipeDistance(rowWidth: number, actionWidth = ACTION_WIDTH): number {
  if (rowWidth <= 0) return Math.round(actionWidth * 2.2);
  return Math.max(Math.round(actionWidth * 1.9), Math.round(rowWidth * 0.55));
}

/**
 * Decides whether a move gesture should claim the horizontal swipe rather than letting vertical scroll,
 * taps, long-presses, or iOS/Android edge-back gestures handle it.
 */
export function shouldClaimSwipe({
  enabled,
  isOpen,
  dx,
  dy,
  x0,
  screenWidth,
}: {
  enabled: boolean;
  isOpen: boolean;
  dx: number;
  dy: number;
  x0: number;
  screenWidth: number;
}): boolean {
  if (!enabled) return false;
  if (x0 < EDGE_GUARD) return false;
  if (screenWidth > 0 && x0 > screenWidth - EDGE_GUARD) return false;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax < 10 || ax <= ay * 1.5) return false;
  // A closed row only opens to the left; an open row can be dragged either way.
  return isOpen || dx < 0;
}

/** Maps a raw horizontal offset to a 1:1 finger position with gentle rubber-band resistance past full-swipe. */
export function clampSwipe(raw: number, rowWidth: number, actionWidth = ACTION_WIDTH): number {
  if (raw >= 0) return 0;
  const limit = fullSwipeDistance(rowWidth, actionWidth);
  if (-raw <= limit) return raw;
  return -(limit + (-raw - limit) * 0.25);
}

/** Decides on finger release whether to fire the action, settle open, or snap closed. */
export function resolveSwipeEnd({
  offset,
  vx,
  rowWidth,
  actionWidth = ACTION_WIDTH,
}: {
  offset: number;
  vx: number;
  rowWidth: number;
  actionWidth?: number;
}): 'trigger' | 'open' | 'close' {
  const full = fullSwipeDistance(rowWidth, actionWidth);
  // A flick back to the right cancels even if past the threshold.
  if (offset <= -full && vx <= 0.2) return 'trigger';
  if (offset <= -actionWidth * 1.4 && vx <= -1.2) return 'trigger';
  if (vx >= 0.35) return 'close';
  if (vx <= -0.35 && offset < -16) return 'open';
  return offset <= -actionWidth * 0.45 ? 'open' : 'close';
}

export interface SwipeController {
  register: (id: string, close: () => void) => () => void;
  opened: (id: string) => void;
  closed: (id: string) => void;
  closeAll: (except?: string) => void;
  openId: () => string | null;
  /** Marks a touch inside `id` so the enclosing list does not close the row whose button is being tapped. */
  markTouch: (id: string) => void;
  onListTouchStart: () => void;
}

export function createSwipeController(): SwipeController {
  const closers = new Map<string, () => void>();
  let open: string | null = null;
  let touched: string | null = null;
  return {
    register(id, close) {
      closers.set(id, close);
      return () => {
        if (closers.get(id) === close) closers.delete(id);
        if (open === id) open = null;
      };
    },
    opened(id) {
      if (open && open !== id) closers.get(open)?.();
      open = id;
    },
    closed(id) {
      if (open === id) open = null;
    },
    closeAll(except) {
      if (!open || open === except) return;
      const target = open;
      open = null;
      closers.get(target)?.();
    },
    openId: () => open,
    markTouch(id) {
      touched = id;
    },
    onListTouchStart() {
      const inside = touched;
      touched = null;
      if (open && inside !== open) {
        const target = open;
        open = null;
        closers.get(target)?.();
      }
    },
  };
}

const SwipeContext = createContext<SwipeController | null>(null);

/** Coordinates a list of swipeable rows so only one stays open and scrolling/switching closes it. */
export function useSwipeGroup(resetKey?: string): SwipeController {
  const controller = useMemo(() => createSwipeController(), []);
  useEffect(() => {
    controller.closeAll();
  }, [controller, resetKey]);
  return controller;
}

export function SwipeGroup({ controller, children }: { controller: SwipeController; children: ReactNode }) {
  return <SwipeContext.Provider value={controller}>{children}</SwipeContext.Provider>;
}

function useReducedMotionSafe(): boolean {
  try {
    return useTheme().reducedMotion;
  } catch {
    return false;
  }
}

/**
 * iOS-style left-swipe row revealing a single red destructive button (Delete / Close).
 * Tracks the finger 1:1 via `Animated.Value` + `useNativeDriver`, supports full-swipe trigger,
 * yields to vertical scroll and iOS/Android edge-back gestures, and respects Reduced Motion.
 */
export function SwipeRow({
  id,
  enabled = true,
  label,
  actionLabel,
  closeLabel,
  d,
  surface,
  radius = 0,
  onAction,
  children,
}: {
  id: string;
  /** False for rows that cannot be deleted/closed (e.g. `canDelete: false`): renders children unchanged. */
  enabled?: boolean;
  /** Short visible text on the revealed red button ("Usuń" / "Zamknij"). */
  label: string;
  /** Full screen-reader label for the action button ("Usuń rozmowę" / "Zamknij i zakończ sesję"). */
  actionLabel?: string;
  /** Accessibility label for tapping an open row to close it. */
  closeLabel: string;
  /** Icon path from `ICON`. */
  d: string;
  /** Opaque background color of the sliding foreground so nothing red bleeds through at rest. */
  surface: string;
  /** Corner radius matching the row container (0 inside `Card`, 8 in `Sessions`). */
  radius?: number;
  /** Called on red button tap or full swipe; `reset` snaps the row back (e.g. after Cancel). */
  onAction?: (reset: () => void) => void;
  children: ReactNode;
}) {
  const group = useContext(SwipeContext);
  const reducedMotion = useReducedMotionSafe();
  const dims = typeof useWindowDimensions === 'function' ? useWindowDimensions() : { width: 390, fontScale: 1 };
  const actionWidth = Math.round(ACTION_WIDTH * Math.min(Math.max(dims.fontScale || 1, 1), 1.35));

  const [isOpen, setIsOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [x] = useState(() => new Animated.Value(0));
  const rowWidthRef = useRef(0);
  const offsetRef = useRef(0);
  const startOffsetRef = useRef(0);
  const touchStartXRef = useRef(0);
  const live = useRef({ enabled, isOpen, actionWidth, screenWidth: dims.width, reducedMotion, onAction, group, id });
  live.current = { enabled, isOpen, actionWidth, screenWidth: dims.width, reducedMotion, onAction, group, id };

  const settleTo = useCallback((target: number, dragVelocity?: number) => {
    offsetRef.current = target;
    const openNow = target < 0;
    setIsOpen(openNow);
    if (openNow) live.current.group?.opened(live.current.id);
    else live.current.group?.closed(live.current.id);

    if (live.current.reducedMotion || typeof Animated.timing !== 'function') {
      x.setValue(target);
      return;
    }
    if (dragVelocity !== undefined && typeof Animated.spring === 'function') {
      Animated.spring(x, {
        toValue: target,
        velocity: dragVelocity,
        damping: 24,
        stiffness: 260,
        mass: 1,
        overshootClamping: true,
        useNativeDriver: true,
      }).start();
    } else {
      Animated.timing(x, {
        toValue: target,
        duration: MOTION.base,
        easing: MOTION.easeOut,
        useNativeDriver: true,
      }).start();
    }
  }, [x]);

  const close = useCallback(() => settleTo(0), [settleTo]);

  useEffect(() => {
    if (!group) return;
    return group.register(id, close);
  }, [group, id, close]);

  // If the row loses its ability to be deleted/closed while open, return cleanly to rest.
  useEffect(() => {
    if (!enabled && offsetRef.current !== 0) close();
  }, [enabled, close]);

  const trigger = useCallback(() => {
    live.current.onAction?.(close);
  }, [close]);

  const pan = useMemo(() => {
    if (!PanResponder?.create) return { panHandlers: {} };
    const finish = (_e: GestureResponderEvent, g: PanResponderGestureState, cancelled: boolean) => {
      // Clear dragging on the next tick so a synthetic click after mouseup on web never opens the row.
      setTimeout(() => setDragging(false), 0);
      const cur = live.current;
      if (cancelled) {
        settleTo(cur.isOpen ? -cur.actionWidth : 0);
        return;
      }
      const next = clampSwipe(startOffsetRef.current + g.dx, rowWidthRef.current, cur.actionWidth);
      const outcome = resolveSwipeEnd({ offset: next, vx: g.vx, rowWidth: rowWidthRef.current, actionWidth: cur.actionWidth });
      if (outcome === 'trigger') {
        settleTo(-cur.actionWidth, g.vx);
        cur.onAction?.(close);
      } else if (outcome === 'open') {
        settleTo(-cur.actionWidth, g.vx);
      } else {
        settleTo(0, g.vx);
      }
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onStartShouldSetPanResponderCapture: () => false,
      // Capture horizontal drags over child Pressables (Row, SessionRowView, close overlay) so tapping/scrolling
      // stays native while horizontal swipes cancel child press state and follow the finger 1:1.
      onMoveShouldSetPanResponderCapture: (e, g) => {
        // React Native's PanResponder leaves g.x0 === 0 until grant; derive the real touch start X from nativeEvent.pageX.
        const pageX = e?.nativeEvent?.pageX;
        const x0 = g.x0 > 0 ? g.x0 : typeof pageX === 'number' && Number.isFinite(pageX) ? pageX - g.dx : touchStartXRef.current;
        return shouldClaimSwipe({
          enabled: live.current.enabled,
          isOpen: live.current.isOpen,
          dx: g.dx,
          dy: g.dy,
          x0,
          screenWidth: live.current.screenWidth,
        });
      },
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        setDragging(true);
        live.current.group?.closeAll(live.current.id);
        startOffsetRef.current = offsetRef.current;
        // Catch mid-flight animations seamlessly where the row visually is right now.
        x.stopAnimation?.((val) => {
          if (typeof val === 'number' && Number.isFinite(val)) {
            startOffsetRef.current = val;
            offsetRef.current = val;
          }
        });
      },
      onPanResponderMove: (_e, g) => {
        const next = clampSwipe(startOffsetRef.current + g.dx, rowWidthRef.current, live.current.actionWidth);
        offsetRef.current = next;
        x.setValue(next);
      },
      onPanResponderRelease: (e, g) => finish(e, g, false),
      onPanResponderTerminate: (e, g) => finish(e, g, true),
    });
  }, [close, settleTo, x]);

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    rowWidthRef.current = e.nativeEvent.layout.width;
  }, []);

  if (!enabled || !onAction) return <>{children}</>;

  const revealOpacity = typeof x.interpolate === 'function'
    ? x.interpolate({ inputRange: [-8, 0], outputRange: [1, 0], extrapolate: 'clamp' })
    : isOpen ? 1 : 0;

  return (
    <View
      onLayout={onLayout}
      onTouchStart={(e) => {
        const px = e?.nativeEvent?.pageX;
        if (typeof px === 'number' && Number.isFinite(px)) touchStartXRef.current = px;
        group?.markTouch(id);
      }}
      style={[s.box, radius ? { borderRadius: radius } : undefined]}
    >
      <Animated.View
        style={[s.behind, { backgroundColor: C.minus, opacity: revealOpacity }]}
        pointerEvents={isOpen ? 'auto' : 'none'}
        accessibilityElementsHidden={!isOpen}
        importantForAccessibility={isOpen ? 'yes' : 'no-hide-descendants'}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={actionLabel ?? label}
          onPress={trigger}
          style={({ pressed }) => [s.actionFill, pressed && { opacity: 0.82 }]}
        >
          <View style={[s.actionSlot, { width: actionWidth }]}>
            <Icon d={d} size={18} color={C.ink} />
            <T look="xs" one color={C.ink} style={STRONG}>{label}</T>
          </View>
        </Pressable>
      </Animated.View>
      <Animated.View
        {...pan.panHandlers}
        style={{ backgroundColor: surface, transform: [{ translateX: x }] }}
      >
        <View pointerEvents={dragging || isOpen ? 'none' : 'auto'}>{children}</View>
        {isOpen ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={closeLabel}
            onPress={close}
            style={StyleSheet.absoluteFill}
          />
        ) : null}
      </Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  box: { overflow: 'hidden', position: 'relative' },
  // Inset slightly from the left edge so anti-aliasing around rounded left corners never shows a 1px red sliver.
  behind: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 12, flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'stretch' },
  actionFill: { flex: 1, flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'stretch' },
  actionSlot: { alignItems: 'center', justifyContent: 'center', gap: 4, paddingHorizontal: 8 },
});
