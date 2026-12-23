import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, type Runtime } from '../testing/hookRuntime';

vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({
  PanResponder: { create: (c: unknown) => ({ panHandlers: c }) }, StyleSheet: { create: (s: unknown) => s, absoluteFill: {} }, View: 'View',
}));
vi.mock('react-native-svg', () => ({ default: 'Svg', Defs: 'Defs', LinearGradient: 'LinearGradient', Rect: 'Rect', Stop: 'Stop' }));
vi.mock('./ui', () => ({ C: {}, ICON: {}, Icon: 'Icon', T: 'T', STRONG: {} }));

import { EffortSlider } from './EffortSlider';
import { words } from './words';

let rt: Runtime;
beforeEach(() => { rt = createRuntime(); });
afterEach(() => rt.unmount());

function slider(value = 'medium', efforts = ['low', 'medium', 'high']) {
  const onPick = vi.fn();
  const view = () => rt.render(() => EffortSlider({ w: words('pl'), efforts, value, onPick })) as any;
  const find = (node: any, ok: (p: any) => boolean): any => {
    if (!node || typeof node !== 'object') return undefined;
    if (Array.isArray(node)) { for (const n of node) { const hit = find(n, ok); if (hit) return hit; } return undefined; }
    return node.props && ok(node.props) ? node.props : find(node.props?.children, ok);
  };
  const track = () => find(view(), (p) => p.accessibilityRole === 'adjustable');
  track().onLayout({ nativeEvent: { layout: { width: 240 } } });
  return { onPick, track, colours: () => find(view(), (p) => p.fill === 'url(#effort)'), name: () => track().accessibilityValue.text };
}
const at = (locationX: number) => ({ nativeEvent: { locationX } });

describe('the effort slider', () => {
  it('follows the finger and changes the effort only when it is lifted', () => {
    const s = slider();
    s.track().onPanResponderGrant(at(20));
    expect(s.name()).toBe('Niski');
    s.track().onPanResponderMove(at(0), { dx: 210 });
    expect(s.name()).toBe('Wysoki');
    expect(s.onPick).not.toHaveBeenCalled();
    s.track().onPanResponderRelease();
    expect(s.onPick.mock.calls).toEqual([['high']]);
  });

  it('changes nothing when the finger comes back, or the system takes the gesture', () => {
    const s = slider();
    s.track().onPanResponderGrant(at(20));
    s.track().onPanResponderMove(at(0), { dx: 100 });
    s.track().onPanResponderRelease();
    s.track().onPanResponderGrant(at(230));
    s.track().onPanResponderTerminate();
    expect(s.name()).toBe('Średni');
    expect(s.onPick).not.toHaveBeenCalled();
  });

  it('works with a screen reader, one level at a time', () => {
    const s = slider('high');
    const act = (actionName: string) => s.track().onAccessibilityAction({ nativeEvent: { actionName } });
    act('increment');
    expect(s.onPick).not.toHaveBeenCalled();
    act('decrement');
    expect(s.onPick).toHaveBeenCalledWith('medium');
  });

  it('paints the highest levels up to the knob, also after a move from one to the other', () => {
    const s = slider('xhigh', ['low', 'medium', 'high', 'xhigh', 'max']);
    const before = s.colours().width;
    s.track().onPanResponderGrant(at(235));
    expect(before).toBeGreaterThan(0);
    expect(s.colours().width).toBeGreaterThan(before);
  });

  it('does not pretend to know an effort that nobody told', () => {
    const s = slider('');
    expect(s.name()).toBe('Wybierz');
    s.track().onAccessibilityAction({ nativeEvent: { actionName: 'increment' } });
    expect(s.onPick).toHaveBeenCalledWith('low');
  });
});
