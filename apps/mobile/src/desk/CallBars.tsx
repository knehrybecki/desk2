import { useEffect, useState } from 'react';
import { Animated, AppState, Easing, View } from 'react-native';
import { useTheme } from '../theme';
import { C } from './ui';

const HEIGHTS = [10, 18, 28, 18, 10];
const COMPACT_HEIGHTS = [7, 13, 18, 13, 7];

/**
 * Five bars. `you`: as loud as the user speaks, so it is plain that the microphone hears.
 * `agent`: the reply is being read. They stand still where the phone asks for less movement
 * or while the app is in the background.
 */
export function CallBars({ kind, onLevel, compact }: { kind: 'you' | 'agent'; onLevel: (listener: (level: number) => void) => () => void; compact?: boolean }) {
  const { reducedMotion } = useTheme();
  const [appActive, setAppActive] = useState(() => (AppState?.currentState ?? 'active') === 'active');
  useEffect(() => {
    const sub = AppState?.addEventListener?.('change', (next) => setAppActive(next === 'active'));
    return () => sub?.remove?.();
  }, []);
  const heights = compact ? COMPACT_HEIGHTS : HEIGHTS;
  const [bars] = useState(() => HEIGHTS.map(() => new Animated.Value(0)));
  useEffect(() => {
    const rest = () => bars.forEach((bar) => bar.setValue(reducedMotion ? 0.6 : 0));
    rest();
    if (reducedMotion || !appActive) return;
    const to = (bar: Animated.Value, toValue: number, duration: number) => Animated.timing(bar, { toValue, duration, easing: Easing.inOut(Easing.ease), useNativeDriver: true });
    if (kind === 'you') return onLevel((level) => bars.forEach((bar) => to(bar, level, 100).start()));
    const loops = bars.map((bar) => Animated.loop(Animated.sequence([to(bar, 1, 450), to(bar, 0, 450)])));
    const timers = loops.map((loop, i) => setTimeout(() => loop.start(), i * 170));
    return () => {
      timers.forEach(clearTimeout);
      loops.forEach((loop) => loop.stop());
      rest();
    };
  }, [appActive, bars, kind, onLevel, reducedMotion]);
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ width: compact ? 28 : 40, height: compact ? 20 : 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: compact ? 3 : 4 }}>
      {bars.map((bar, i) => (
        <Animated.View key={i} style={{ width: compact ? 3 : 4, height: heights[i], borderRadius: 4, backgroundColor: kind === 'you' ? C.accent : C.text, transform: [{ scaleY: bar.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1.35] }) }] }} />
      ))}
    </View>
  );
}
