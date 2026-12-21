import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, type Runtime } from './testing/hookRuntime';

const native = vi.hoisted(() => ({
  reduced: false,
  active: 'active',
  listener: null as null | ((state: string) => void),
  starts: vi.fn(),
  stops: vi.fn(),
  timing: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('react', async () => (await import('./testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({
  View: 'View', Text: 'Text',
  StyleSheet: { create: (s: unknown) => s },
  AppState: {
    get currentState() { return native.active; },
    addEventListener: (_: string, cb: (state: string) => void) => {
      native.listener = cb;
      return { remove: native.remove };
    },
  },
  Easing: { sin: 'sin', inOut: (v: unknown) => v },
  Animated: {
    Value: class {
      v: number;
      constructor(v: number) { this.v = v; }
      setValue(v: number) { this.v = v; }
      interpolate({ outputRange }: { outputRange: number[] }) { return outputRange[0]; }
    },
    View: 'AnimatedView',
    loop: () => ({ start: native.starts, stop: native.stops }),
    sequence: () => ({}), delay: () => ({}), timing: native.timing,
  },
}));
vi.mock('./theme', () => ({
  AVATAR_SIZES: { sm: { size: 24, radius: 7 } },
  useTheme: () => ({ reducedMotion: native.reduced, theme: {
    isLight: false, accent: '#abc', amber: '#def', rose: '#987',
    agentClaude: '#d77', agentCodex: '#8cf', agentGrok: '#78f', fgMuted: '#777',
  } }),
  withAlpha: (color: string) => color,
}));

import { Avatar, type AvatarProps } from './components/Avatar';
let rt: Runtime;
function expand(node: any): any {
  if (Array.isArray(node)) return node.map(expand);
  if (!node || typeof node !== 'object') return node;
  if (typeof node.type === 'function') return expand(node.type(node.props));
  return { ...node, props: { ...node.props, children: expand(node.props?.children) } };
}
function all(node: any): any[] {
  if (Array.isArray(node)) return node.flatMap(all);
  if (!node || typeof node !== 'object') return [];
  return [node, ...all(node.props?.children)];
}
function bodyTransform(tree: any) {
  const body = all(tree).find((n) => n.type === 'AnimatedView' && Array.isArray(n.props?.style) && n.props.style.some((s: any) => s?.transform));
  return body.props.style.find((s: any) => s?.transform).transform;
}
const view = (props: AvatarProps) => rt.render(() => expand(<Avatar {...props} />));

beforeEach(() => {
  vi.clearAllMocks(); native.active = 'active'; native.reduced = false; native.listener = null;
  rt = createRuntime();
});
afterEach(() => rt.unmount());

describe('native avatar motion', () => {
  it('does not follow a changing TTS amplitude when reduced motion is enabled', () => {
    native.reduced = true;
    expect(bodyTransform(view({ id: 'claude', speaking: true, audioLevel: 0.2 }))).toEqual([{ scale: 1 }, { translateY: 0 }]);
    expect(bodyTransform(view({ id: 'claude', speaking: true, audioLevel: 1 }))).toEqual([{ scale: 1 }, { translateY: 0 }]);
    expect(native.starts).not.toHaveBeenCalled();
  });

  it('stops every animation in the background and cleans up its listener', () => {
    view({ id: 'codex', speaking: true, audioLevel: 0.8 });
    expect(native.starts).toHaveBeenCalled();
    native.listener?.('background');
    expect(bodyTransform(view({ id: 'codex', speaking: true, audioLevel: 0.8 }))).toEqual([{ scale: 1 }, { translateY: 0 }]);
    expect(native.stops.mock.calls.length).toBe(native.starts.mock.calls.length);
    rt.unmount();
    expect(native.remove).toHaveBeenCalled();
  });

  it('uses native non-interaction animations so lists can keep rendering', () => {
    view({ id: 'grok', state: 'thinking' });
    expect(native.timing).toHaveBeenCalled();
    for (const [, config] of native.timing.mock.calls) {
      expect(config).toMatchObject({ useNativeDriver: true, isInteraction: false });
    }
  });

  it('keeps the existing human initial static', () => {
    const tree = view({ id: 'adam' });
    expect(all(tree).find((n) => n.type === 'Text')?.props.children).toBe('K');
    expect(native.starts).not.toHaveBeenCalled();
  });
});
