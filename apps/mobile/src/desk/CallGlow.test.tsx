import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '../testing/hookRuntime';

const env = vi.hoisted(() => {
  const listeners = new Set<(state: string) => void>();
  const loops: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }[] = [];
  const timings: { config: Record<string, unknown>; start: ReturnType<typeof vi.fn> }[] = [];

  class FakeValue {
    value: number;
    constructor(v: number) { this.value = v; }
    setValue(v: number) { this.value = v; }
    interpolate() { return this; }
  }

  return {
    look: 'obsidian' as 'obsidian' | 'light',
    reducedMotion: false,
    appState: 'active',
    listeners,
    loops,
    timings,
    FakeValue,
    emitAppState(next: string) {
      env.appState = next;
      listeners.forEach((fn) => fn(next));
    },
    reset() {
      env.look = 'obsidian';
      env.reducedMotion = false;
      env.appState = 'active';
      listeners.clear();
      loops.length = 0;
      timings.length = 0;
    },
  };
});

vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({
  View: 'View',
  StyleSheet: { create: (s: unknown) => s, absoluteFill: {} },
  Easing: { ease: (t: number) => t, quad: (t: number) => t, inOut: (f: unknown) => f, out: (f: unknown) => f },
  AppState: {
    get currentState() { return env.appState; },
    addEventListener: (_: string, fn: (s: string) => void) => {
      env.listeners.add(fn);
      return { remove: () => { env.listeners.delete(fn); } };
    },
  },
  Animated: {
    View: 'AnimatedView',
    Value: env.FakeValue,
    add: (a: unknown) => a,
    sequence: (items: unknown[]) => ({ items }),
    timing: (_v: unknown, config: Record<string, unknown>) => {
      const t = { config, start: vi.fn() };
      env.timings.push(t);
      return t;
    },
    loop: () => {
      const l = { start: vi.fn(), stop: vi.fn() };
      env.loops.push(l);
      return l;
    },
  },
}));
vi.mock('react-native-svg', () => ({
  default: 'Svg',
  Defs: 'Defs',
  Ellipse: 'Ellipse',
  LinearGradient: 'LinearGradient',
  RadialGradient: 'RadialGradient',
  Rect: 'Rect',
  Stop: 'Stop',
}));
vi.mock('../theme', () => ({ useTheme: () => ({ look: env.look, reducedMotion: env.reducedMotion }) }));

import { CallAura, PillGlowInner, PillHalo } from './CallGlow';

let shown: ReturnType<typeof mount>;
beforeEach(() => env.reset());
afterEach(() => shown?.unmount());

describe('CallGlow', () => {
  it('uses only the native driver and reacts to voice levels while active', () => {
    let emitLevel: ((n: number) => void) | undefined;
    const onLevel = vi.fn((fn: (n: number) => void) => { emitLevel = fn; return () => { emitLevel = undefined; }; });
    shown = mount(() => <PillGlowInner mode="hear" onLevel={onLevel} />);
    expect(shown.all('Svg').length).toBeGreaterThan(0);

    expect(env.loops.length).toBeGreaterThan(0);
    expect(env.loops.every((l) => l.start.mock.calls.length === 1)).toBe(true);
    expect(env.timings.every((t) => t.config.useNativeDriver === true)).toBe(true);
    expect(onLevel).toHaveBeenCalledOnce();

    const before = env.timings.length;
    emitLevel?.(0.8);
    expect(env.timings.length).toBe(before + 1);
    expect(env.timings.at(-1)!.config.useNativeDriver).toBe(true);
  });

  it('runs zero animations when muted, typing, ended, backgrounded, or with reduced motion', () => {
    for (const mode of ['muted', 'type', 'off'] as const) {
      env.reset();
      const onLevel = vi.fn(() => () => {});
      shown = mount(() => <PillGlowInner mode={mode} onLevel={onLevel} />);
      shown.all('Svg');
      expect(env.loops).toHaveLength(0);
      expect(onLevel).not.toHaveBeenCalled();
      shown.unmount();
    }

    env.reset();
    env.reducedMotion = true;
    const onLevel = vi.fn(() => () => {});
    shown = mount(() => <CallAura mode="hear" onLevel={onLevel} />);
    expect(shown.all('Svg')).toHaveLength(1);
    expect(env.loops).toHaveLength(0);
    expect(onLevel).not.toHaveBeenCalled();
    shown.unmount();

    env.reset();
    env.appState = 'background';
    shown = mount(() => <PillHalo mode="listen" onLevel={onLevel} />);
    expect(shown.all('Svg')).toHaveLength(1);
    expect(env.loops).toHaveLength(0);
    expect(onLevel).not.toHaveBeenCalled();
  });

  it('stops running loops immediately when the app moves to the background', () => {
    shown = mount(() => <CallAura mode="listen" />);
    expect(shown.all('Svg')).toHaveLength(1);
    expect(env.loops.length).toBeGreaterThan(0);
    const activeLoops = [...env.loops];
    env.emitAppState('background');
    shown.all('Svg');
    expect(activeLoops.every((l) => l.stop.mock.calls.length >= 1)).toBe(true);
  });
});
