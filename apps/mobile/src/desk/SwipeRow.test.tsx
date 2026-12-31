import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '../testing/hookRuntime';

const env = vi.hoisted(() => {
  class Value {
    v: number;
    constructor(v: number) { this.v = v; }
    setValue(v: number) { this.v = v; }
    stopAnimation(cb?: (v: number) => void) { cb?.(this.v); }
    interpolate() { return this.v; }
  }
  const names = (...all: string[]) => Object.fromEntries(all.map((n) => [n, n]));
  return {
    Value,
    names,
    reducedMotion: false,
    springs: [] as { value: Value; toValue: number }[],
    timings: [] as { value: Value; toValue: number }[],
    width: 390,
  };
});

vi.mock('react', async () => {
  const { reactMock } = await import('../testing/hookRuntime');
  const contexts = new Map<symbol, unknown>();
  const createContext = <T,>(initial: T) => {
    const key = Symbol('ctx');
    contexts.set(key, initial);
    const Provider = ({ value, children }: { value: T; children: unknown }) => {
      contexts.set(key, value);
      return children;
    };
    return { _key: key, Provider };
  };
  const useContext = <T,>(ctx: { _key: symbol }): T => contexts.get(ctx._key) as T;
  const Children = { toArray: (c: unknown) => (Array.isArray(c) ? c.flat() : c == null ? [] : [c]) };
  const api = { ...reactMock.default, createContext, useContext, Children };
  return { ...reactMock, ...api, default: api };
});
vi.mock('react-native', () => ({
  ...env.names('Pressable', 'ScrollView', 'Text', 'TextInput', 'View', 'Modal'),
  StyleSheet: { create: (s: unknown) => s, absoluteFill: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }, absoluteFillObject: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 } },
  Platform: { OS: 'ios' },
  useWindowDimensions: () => ({ width: env.width, height: 844, fontScale: 1 }),
  PanResponder: { create: (cfg: Record<string, unknown>) => ({ panHandlers: cfg }) },
  Easing: { out: () => () => 0, cubic: () => 0, bezier: () => () => 0, linear: () => 0 },
  Animated: {
    Value: env.Value,
    View: 'Animated.View',
    createAnimatedComponent: (c: unknown) => c,
    spring: (value: InstanceType<typeof env.Value>, cfg: { toValue: number }) => ({
      start: () => { env.springs.push({ value, toValue: cfg.toValue }); value.setValue(cfg.toValue); },
      stop: () => {},
    }),
    timing: (value: InstanceType<typeof env.Value>, cfg: { toValue: number }) => ({
      start: () => { env.timings.push({ value, toValue: cfg.toValue }); value.setValue(cfg.toValue); },
      stop: () => {},
    }),
    loop: () => ({ start: () => {}, stop: () => {} }),
  },
}));
vi.mock('react-native-svg', () => ({ default: 'Svg', ...env.names('Circle', 'Defs', 'G', 'LinearGradient', 'Path', 'Rect', 'Stop') }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('../theme', () => ({
  FONTS: { sans: 'Inter', mono: 'JetBrains Mono' },
  MOTION: { fast: 140, base: 200, enter: 240, count: 260, easeOut: () => 0 },
  useTheme: () => ({ look: 'obsidian', setLook: () => {}, reducedMotion: env.reducedMotion, appActive: true }),
}));

import { ACTION_WIDTH, EDGE_GUARD, SwipeGroup, SwipeRow, clampSwipe, fullSwipeDistance, resolveSwipeEnd, shouldClaimSwipe, useSwipeGroup } from './SwipeRow';
import { TalksScreen } from './Talks';
import { SessionsScreen } from './Sessions';
import { ICON } from './ui';
import { words } from './words';

const w = words('pl');
let shown: ReturnType<typeof mount>;

beforeEach(() => {
  env.reducedMotion = false;
  env.springs.length = 0;
  env.timings.length = 0;
  env.width = 390;
});
afterEach(() => shown?.unmount());

function drag(node: { props: Record<string, any> }, { dx, dy = 0, vx = 0, x0 = 240, cancel = false }: { dx: number; dy?: number; vx?: number; x0?: number; cancel?: boolean }) {
  // Real RN PanResponder has g.x0 === 0 before grant and passes current pageX on nativeEvent.
  const pre = { dx, dy, vx, x0: 0 };
  const ev = { nativeEvent: { pageX: x0 + dx } };
  const claim = node.props.onMoveShouldSetPanResponderCapture?.(ev, pre);
  if (!claim) return false;
  const g = { dx, dy, vx, x0 };
  node.props.onPanResponderGrant?.(ev, g);
  node.props.onPanResponderMove?.(ev, g);
  if (cancel) node.props.onPanResponderTerminate?.(ev, g);
  else node.props.onPanResponderRelease?.(ev, g);
  return true;
}

describe('swipe gesture math', () => {
  it('yields to iOS/Android edge-back gestures, vertical scroll, taps, and rightward swipes when closed', () => {
    expect(shouldClaimSwipe({ enabled: true, isOpen: false, dx: -30, dy: 0, x0: EDGE_GUARD - 2, screenWidth: 390 })).toBe(false);
    expect(shouldClaimSwipe({ enabled: true, isOpen: false, dx: -30, dy: 0, x0: 390 - EDGE_GUARD + 2, screenWidth: 390 })).toBe(false);
    expect(shouldClaimSwipe({ enabled: true, isOpen: false, dx: -20, dy: 25, x0: 200, screenWidth: 390 })).toBe(false);
    expect(shouldClaimSwipe({ enabled: true, isOpen: false, dx: -6, dy: 0, x0: 200, screenWidth: 390 })).toBe(false);
    expect(shouldClaimSwipe({ enabled: true, isOpen: false, dx: 40, dy: 0, x0: 200, screenWidth: 390 })).toBe(false);
    expect(shouldClaimSwipe({ enabled: true, isOpen: false, dx: -30, dy: 4, x0: 200, screenWidth: 390 })).toBe(true);
    expect(shouldClaimSwipe({ enabled: true, isOpen: true, dx: 30, dy: 4, x0: 200, screenWidth: 390 })).toBe(true);
    expect(shouldClaimSwipe({ enabled: false, isOpen: false, dx: -50, dy: 0, x0: 200, screenWidth: 390 })).toBe(false);
  });

  it('tracks 1:1 up to full-swipe threshold, rubber-bands past it, and clamps at 0 on the right', () => {
    const full = fullSwipeDistance(360, ACTION_WIDTH);
    expect(clampSwipe(20, 360, ACTION_WIDTH)).toBe(0);
    expect(clampSwipe(-50, 360, ACTION_WIDTH)).toBe(-50);
    expect(clampSwipe(-full, 360, ACTION_WIDTH)).toBe(-full);
    expect(clampSwipe(-(full + 40), 360, ACTION_WIDTH)).toBe(-(full + 10));
  });

  it('resolves release into close, open, or full-swipe trigger, letting a flick back cancel', () => {
    const full = fullSwipeDistance(360, ACTION_WIDTH);
    expect(resolveSwipeEnd({ offset: -20, vx: 0, rowWidth: 360 })).toBe('close');
    expect(resolveSwipeEnd({ offset: -60, vx: 0, rowWidth: 360 })).toBe('open');
    expect(resolveSwipeEnd({ offset: -60, vx: 0.6, rowWidth: 360 })).toBe('close');
    expect(resolveSwipeEnd({ offset: -full, vx: -0.1, rowWidth: 360 })).toBe('trigger');
    expect(resolveSwipeEnd({ offset: -full - 10, vx: 0.5, rowWidth: 360 })).toBe('close');
  });
});

describe('SwipeRow and SwipeGroup', () => {
  function list(onAction: (id: string, reset: () => void) => void) {
    function Harness() {
      const swipe = useSwipeGroup();
      return (
        <SwipeGroup controller={swipe}>
          <SwipeRow id="a" label="Usuń" actionLabel="Usuń rozmowę" closeLabel="Zamknij" d={ICON.trash} surface="#17171B" onAction={(reset) => onAction('a', reset)}>
            <></>
          </SwipeRow>
          <SwipeRow id="b" label="Usuń" actionLabel="Usuń rozmowę" closeLabel="Zamknij" d={ICON.trash} surface="#17171B" onAction={(reset) => onAction('b', reset)}>
            <></>
          </SwipeRow>
        </SwipeGroup>
      );
    }
    shown = mount(() => <Harness />);
    const fg = () => shown.all('Animated.View').filter((n) => typeof n.props.onMoveShouldSetPanResponderCapture === 'function');
    const behind = () => shown.all('Animated.View').filter((n) => n.props.pointerEvents === 'auto' || n.props.pointerEvents === 'none');
    return { fg, behind };
  }

  it('keeps only one row open at a time, triggers on tap or full swipe, and returns to rest on cancel', () => {
    const calls: { id: string; reset: () => void }[] = [];
    const { fg, behind } = list((id, reset) => calls.push({ id, reset }));

    // Open row A
    expect(drag(fg()[0], { dx: -70 })).toBe(true);
    expect(behind()[0].props.pointerEvents).toBe('auto');
    expect(behind()[1].props.pointerEvents).toBe('none');

    // Open row B -> row A closes automatically
    expect(drag(fg()[1], { dx: -70 })).toBe(true);
    expect(behind()[0].props.pointerEvents).toBe('none');
    expect(behind()[1].props.pointerEvents).toBe('auto');

    // Tap red button on row B (index 1), then cancel via reset() -> returns to rest
    shown.all('Pressable').filter((p) => p.props.accessibilityLabel === 'Usuń rozmowę')[1].props.onPress();
    expect(calls.map((c) => c.id)).toEqual(['b']);
    calls[0].reset();
    expect(behind()[1].props.pointerEvents).toBe('none');

    // Full swipe on row A triggers immediately without tapping the button
    expect(drag(fg()[0], { dx: -240 })).toBe(true);
    expect(calls.map((c) => c.id)).toEqual(['b', 'a']);
    calls[1].reset();
    expect(behind()[0].props.pointerEvents).toBe('none');
  });

  it('skips spring and timing animations when reducedMotion is on', () => {
    env.reducedMotion = true;
    const { fg, behind } = list(() => {});
    expect(drag(fg()[0], { dx: -70 })).toBe(true);
    expect(behind()[0].props.pointerEvents).toBe('auto');
    expect(env.springs).toHaveLength(0);
    expect(env.timings).toHaveLength(0);
  });
});

describe('TalksScreen and SessionsScreen swipe integration', () => {
  const now = Date.now();

  it('reveals Usuń only on deletable talks, always on voice talks, and exposes accessibilityActions', () => {
    const onDelete = vi.fn();
    const onMore = vi.fn();
    const talks = [
      { talk: { id: 'talk:ok', title: 'Moja rozmowa', agent: 'claude', at: now, state: 'idle' as const, said: 'Hej', project: '', canDelete: true }, title: 'Moja rozmowa', line: 'Hej' },
      { talk: { id: 'talk:no', title: 'Tylko zapis', agent: 'claude', at: now, state: 'idle' as const, said: 'Hej', project: '', canDelete: false }, title: 'Tylko zapis', line: 'Hej' },
    ];
    shown = mount(() => (
      <TalksScreen
        w={w} locale="pl" now={now} banner={null} view="talks" onView={() => {}} talks={talks} days={[]} count={2} query="" onQuery={() => {}} message={null} online
        onOpen={() => {}} onMore={onMore} onDelete={onDelete} onNew={() => {}}
      />
    ));

    // Only the deletable row gets a SwipeRow handler; canDelete: false stays menu-only.
    const swipers = shown.all('Animated.View').filter((n) => typeof n.props.onMoveShouldSetPanResponderCapture === 'function');
    expect(swipers).toHaveLength(1);
    const rows = shown.all('Pressable').filter((p) => p.props.accessibilityLabel?.startsWith('Moja rozmowa') || p.props.accessibilityLabel?.startsWith('Tylko zapis'));
    expect(rows[0].props.accessibilityActions).toEqual([{ name: 'delete', label: w.deleteTalk }]);
    expect(rows[1].props.accessibilityActions).toBeUndefined();
    rows[0].props.onAccessibilityAction({ nativeEvent: { actionName: 'delete' } });
    expect(onDelete).toHaveBeenCalledWith('talk:ok');

    // Menu on canDelete: false row still works as before.
    shown.press(w.moreFor('Tylko zapis'))!.onPress();
    expect(onMore).toHaveBeenCalledWith('talk:no');

    // Voice talks also swipe to delete with red Usuń and accessibilityActions.
    shown.unmount();
    onDelete.mockClear();
    const days = [{ day: 'today' as const, rows: [{ talk: { id: 'talk:fn', title: 'Pytanie głosowe', agent: 'claude', at: now, state: 'idle' as const, said: 'OK', byMe: false }, title: 'Pytanie głosowe', line: 'OK', time: '12:00' }] }];
    shown = mount(() => (
      <TalksScreen
        w={w} locale="pl" now={now} banner={null} view="voice" onView={() => {}} talks={[]} days={days} count={1} query="" onQuery={() => {}} message={null} online
        onOpen={() => {}} onMore={onMore} onDelete={onDelete} onNew={() => {}}
      />
    ));
    const voiceSwiper = shown.all('Animated.View').filter((n) => typeof n.props.onMoveShouldSetPanResponderCapture === 'function');
    expect(voiceSwiper).toHaveLength(1);
    expect(shown.texts()).toContain('Usuń');
    expect(drag(voiceSwiper[0], { dx: -240 })).toBe(true);
    expect(onDelete).toHaveBeenCalledWith('talk:fn', expect.any(Function));
  });

  it('reveals Zamknij on SessionsScreen rows and exposes close accessibilityActions', () => {
    const onCloseSession = vi.fn();
    const places = [{
      path: '/work/app', name: 'app', color: '#7FA7C9', waiting: 0,
      branches: [{
        name: 'main', main: true,
        rows: [{
          session: { slug: 's-1', agent: 'claude', path: '/work/app', instance: 0, state: 'idle' as const, title: 'Fix tests', said: '', lastActiveTs: Math.floor(now / 1000) },
          group: 'ready' as const, title: 'Fix tests', line: 'Claude', fresh: false, depth: 0,
        }],
      }],
    }];
    shown = mount(() => (
      <SessionsScreen
        w={w} locale="pl" now={now} banner={null} places={places} computer="Mac" online message={null}
        onComputer={() => {}} onOpen={() => {}} onCloseSession={onCloseSession} onNew={() => {}} onProject={() => {}} onSearch={() => {}}
      />
    ));
    expect(shown.texts()).toContain('Zamknij');
    expect(shown.texts()).not.toContain('Usuń');
    const sessionBtn = shown.all('Pressable').find((p) => p.props.accessibilityActions?.some((a: { name: string }) => a.name === 'close'));
    expect(sessionBtn?.props.accessibilityActions).toEqual([{ name: 'close', label: w.closeSession }]);
    sessionBtn!.props.onAccessibilityAction({ nativeEvent: { actionName: 'close' } });
    expect(onCloseSession).toHaveBeenCalledWith('s-1', undefined);

    const swiper = shown.all('Animated.View').find((n) => typeof n.props.onMoveShouldSetPanResponderCapture === 'function')!;
    expect(drag(swiper, { dx: -240 })).toBe(true);
    expect(onCloseSession).toHaveBeenCalledWith('s-1', expect.any(Function));
  });
});
