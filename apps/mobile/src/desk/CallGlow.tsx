import { useEffect, useState } from 'react';
import { Animated, AppState, Easing, StyleSheet, View } from 'react-native';
import Svg, { Defs, LinearGradient, RadialGradient, Rect, Stop } from 'react-native-svg';
import { useTheme } from '../theme';

export type GlowMode =
  | 'connect'
  | 'listen'
  | 'hear'
  | 'think'
  | 'speak'
  | 'muted'
  | 'type'
  | 'warn'
  | 'ring'
  | 'off';

type OnLevel = (listener: (level: number) => void) => () => void;

/** Eleven symmetric vertical acoustic bar weights echoing Desk's modular mark. */
const BAR_WEIGHTS = [0.22, 0.42, 0.62, 0.82, 0.94, 1.0, 0.94, 0.82, 0.62, 0.42, 0.22];

/** Tracks whether the app is in the foreground so glow animations never run in the background. */
function useAppActive(): boolean {
  const [active, setActive] = useState(() => (AppState?.currentState ?? 'active') === 'active');
  useEffect(() => {
    const sub = AppState?.addEventListener?.('change', (next) => setActive(next === 'active'));
    return () => sub?.remove?.();
  }, []);
  return active;
}

const STATIC_MODES: ReadonlySet<GlowMode> = new Set(['muted', 'type', 'warn', 'off']);

/**
 * Drives lightweight native-only (`useNativeDriver: true`) opacity and scaleY motion for Desk's
 * steel-blue voice aura and 11 vertical light bars. Stops completely when backgrounded, muted,
 * typing, ended, or with reduced motion.
 */
function useGlowMotion(mode: GlowMode, onLevel?: OnLevel) {
  const { reducedMotion } = useTheme();
  const appActive = useAppActive();
  const [breath] = useState(() => new Animated.Value(0.5));
  const [voice] = useState(() => new Animated.Value(0));

  const animate = appActive && !reducedMotion && !STATIC_MODES.has(mode);

  useEffect(() => {
    breath.setValue(0.5);
    if (!animate) return;
    const period = mode === 'hear' ? 520 : mode === 'speak' ? 1100 : mode === 'think' ? 2000 : mode === 'ring' ? 2000 : 3200;
    const to = (toValue: number, duration: number) =>
      Animated.timing(breath, { toValue, duration, easing: Easing.inOut(Easing.ease), useNativeDriver: true });
    const loop = Animated.loop(Animated.sequence([to(1, period / 2), to(0, period / 2)]));
    loop.start();
    return () => {
      loop.stop();
      breath.setValue(0.5);
    };
  }, [animate, breath, mode]);

  useEffect(() => {
    voice.setValue(0);
    if (!animate || !onLevel || (mode !== 'listen' && mode !== 'hear')) return;
    return onLevel((level) => {
      Animated.timing(voice, {
        toValue: Math.min(1, Math.max(0, level)),
        duration: 110,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }).start();
    });
  }, [animate, mode, onLevel, voice]);

  return { breath, voice, animate };
}

/** Desk palette tokens (`colors.ts`: steel-blue `accent`, sage `done`, amber `waiting`). */
function palette(mode: GlowMode, light: boolean) {
  if (mode === 'ring') {
    return light
      ? { hi: '#2F855A', mid: '#4CA478', deep: '#2F855A', aura1: '#2F855A', aura2: '#5E7CBA', auraOp: 0.24 }
      : { hi: '#94E0BA', mid: '#5BB98C', deep: '#2B6248', aura1: '#5BB98C', aura2: '#526EA2', auraOp: 0.42 };
  }
  if (mode === 'muted' || mode === 'warn') {
    return light
      ? { hi: '#A16207', mid: '#C48A2C', deep: '#A16207', aura1: '#A16207', aura2: '#C48A2C', auraOp: mode === 'warn' ? 0.2 : 0.08 }
      : { hi: '#EAC06C', mid: '#D6A54A', deep: '#8C6822', aura1: '#D6A54A', aura2: '#8C6822', auraOp: mode === 'warn' ? 0.3 : 0.12 };
  }
  if (light) {
    return {
      hi: '#3E5C9A',
      mid: '#5E7CBA',
      deep: '#8EA3C4',
      aura1: '#3E5C9A',
      aura2: '#5E7CBA',
      auraOp: mode === 'hear' ? 0.34 : mode === 'speak' ? 0.3 : mode === 'type' ? 0.1 : mode === 'connect' ? 0.16 : 0.25,
    };
  }
  return {
    hi: '#CEDCF2',
    mid: '#8EA3C4',
    deep: '#5C78A8',
    aura1: '#8EA3C4',
    aura2: '#526EA2',
    auraOp: mode === 'hear' ? 0.54 : mode === 'speak' ? 0.48 : mode === 'type' ? 0.12 : mode === 'connect' ? 0.26 : 0.42,
  };
}

/**
 * Wide atmospheric Desk steel-blue aura rising smoothly behind the bottom dock into the canvas.
 * One static rasterized SVG gradient animated strictly on the native driver.
 */
export function CallAura({ mode, onLevel }: { mode: GlowMode; onLevel?: OnLevel }) {
  const { look } = useTheme();
  const { breath, voice } = useGlowMotion(mode, onLevel);
  if (mode === 'off') return null;

  const light = look === 'light';
  const p = palette(mode, light);
  const scaleY = mode === 'hear' || mode === 'listen'
    ? Animated.add(
      breath.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1.06] }),
      voice.interpolate({ inputRange: [0, 1], outputRange: [0, 0.18] }),
    )
    : breath.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1.06] });

  const opacity = STATIC_MODES.has(mode)
    ? 1
    : breath.interpolate({ inputRange: [0, 1], outputRange: [0.76, 1] });

  return (
    <Animated.View
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      renderToHardwareTextureAndroid
      shouldRasterizeIOS
      style={[s.aura, mode === 'hear' && s.auraTall, { opacity, transform: [{ scaleY }] }]}
    >
      <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
        <Defs>
          <RadialGradient id="deskAuraGrad" cx="50%" cy="100%" rx="44%" ry="88%">
            <Stop offset="0%" stopColor={p.aura1} stopOpacity={p.auraOp} />
            <Stop offset="32%" stopColor={p.aura2} stopOpacity={p.auraOp * 0.62} />
            <Stop offset="62%" stopColor={p.deep} stopOpacity={p.auraOp * 0.28} />
            <Stop offset="86%" stopColor={p.deep} stopOpacity={p.auraOp * 0.06} />
            <Stop offset="100%" stopColor={p.deep} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect x={0} y={0} width={100} height={100} fill="url(#deskAuraGrad)" />
      </Svg>
    </Animated.View>
  );
}

/**
 * Soft steel-blue (or sage-green for incoming calls) glow surrounding Desk's bottom dock and
 * bleeding into the background without touching the contrast of the buttons inside the dock.
 */
export function DockAura({ mode, onLevel }: { mode: GlowMode; onLevel?: OnLevel }) {
  const { look } = useTheme();
  const { breath, voice } = useGlowMotion(mode, onLevel);
  if (mode === 'off') return null;

  const light = look === 'light';
  const p = palette(mode, light);
  const scaleY = mode === 'hear' || mode === 'listen'
    ? Animated.add(
      breath.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1.06] }),
      voice.interpolate({ inputRange: [0, 1], outputRange: [0, 0.2] }),
    )
    : breath.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1.08] });

  const opacity = mode === 'muted' ? 0.28 : mode === 'type' ? 0.22 : mode === 'connect' ? 0.48
    : mode === 'warn' ? 0.72
      : breath.interpolate({ inputRange: [0, 1], outputRange: [0.76, 1] });

  return (
    <Animated.View
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      renderToHardwareTextureAndroid
      shouldRasterizeIOS
      style={[s.dockAura, { opacity, transform: [{ scaleY }] }]}
    >
      <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
        <Defs>
          <RadialGradient id="dockAuraGrad" cx="50%" cy="52%" rx="42%" ry="42%">
            <Stop offset="0%" stopColor={p.mid} stopOpacity={light ? 0.34 : 0.62} />
            <Stop offset="36%" stopColor={p.deep} stopOpacity={light ? 0.16 : 0.34} />
            <Stop offset="68%" stopColor={p.deep} stopOpacity={light ? 0.05 : 0.12} />
            <Stop offset="90%" stopColor={p.deep} stopOpacity={0} />
            <Stop offset="100%" stopColor={p.deep} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect x={0} y={0} width={100} height={100} fill="url(#dockAuraGrad)" />
      </Svg>
    </Animated.View>
  );
}

/**
 * Desk's signature voice light: 11 slender luminous vertical acoustic bars sitting in their own
 * dedicated stage between the status word and the bottom dock. Never overlaps status text or
 * buttons, scales smoothly with live voice level (`onLevel`) strictly on the native driver.
 */
export function DeskLightBars({ mode, onLevel, compact }: { mode: GlowMode; onLevel?: OnLevel; compact?: boolean }) {
  const { look, reducedMotion } = useTheme();
  const appActive = useAppActive();
  const [bars] = useState(() => BAR_WEIGHTS.map(() => new Animated.Value(0.5)));

  const animate = appActive && !reducedMotion && !STATIC_MODES.has(mode);

  useEffect(() => {
    const rest = () => bars.forEach((b, idx) => b.setValue(reducedMotion ? 0.62 : mode === 'muted' ? 0 : 0.45 + (idx % 2) * 0.15));
    rest();
    if (!animate) return;

    const to = (bar: Animated.Value, toValue: number, duration: number) =>
      Animated.timing(bar, { toValue, duration, easing: Easing.inOut(Easing.ease), useNativeDriver: true });

    if ((mode === 'listen' || mode === 'hear') && onLevel) {
      let heard = false;
      const idleLoops = bars.map((bar) =>
        Animated.loop(Animated.sequence([to(bar, 0.85, 1350), to(bar, 0.25, 1350)])),
      );
      const timers = idleLoops.map((loop, idx) => setTimeout(() => { if (!heard) loop.start(); }, idx * 140));
      const off = onLevel((level) => {
        if (!heard && level > 0.04) {
          heard = true;
          timers.forEach(clearTimeout);
          idleLoops.forEach((loop) => loop.stop());
        }
        if (!heard) return;
        const clamped = Math.min(1, Math.max(0, level));
        bars.forEach((bar, idx) => {
          const variance = 0.72 + ((idx * 37) % 10) * 0.04;
          to(bar, Math.min(1, clamped * variance), 110).start();
        });
      });
      return () => {
        off();
        timers.forEach(clearTimeout);
        idleLoops.forEach((loop) => loop.stop());
        rest();
      };
    }

    const dur = mode === 'speak' ? 440 : mode === 'think' ? 680 : mode === 'ring' ? 900 : 1200;
    const step = mode === 'think' ? 110 : 130;
    const loops = bars.map((bar) =>
      Animated.loop(
        mode === 'think'
          ? Animated.sequence([to(bar, 1, dur * 0.45), to(bar, 0.18, dur * 0.55), Animated.delay(step * 4)])
          : Animated.sequence([to(bar, 1, dur), to(bar, 0.22, dur)]),
      ),
    );
    const timers = loops.map((loop, idx) => setTimeout(() => loop.start(), idx * step));
    return () => {
      timers.forEach(clearTimeout);
      loops.forEach((loop) => loop.stop());
      rest();
    };
  }, [animate, bars, mode, onLevel, reducedMotion]);

  if (mode === 'off' || mode === 'type') return null;

  const light = look === 'light';
  const p = palette(mode, light);
  const muted = mode === 'muted';
  const stageHeight = muted ? 10 : compact ? (mode === 'hear' ? 32 : 24) : mode === 'hear' ? 48 : mode === 'speak' ? 42 : mode === 'ring' ? 38 : mode === 'think' ? 28 : mode === 'connect' || mode === 'warn' ? 22 : 36;
  const maxBar = muted ? 4 : stageHeight - 8;
  const barWidth = mode === 'hear' && !compact ? 7 : 6;

  return (
    <View
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[s.barsStage, { height: stageHeight }]}
    >
      <View renderToHardwareTextureAndroid shouldRasterizeIOS style={s.barsBackGlow}>
        <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
          <Defs>
            <RadialGradient id="barsBackGrad" cx="50%" cy="50%" rx="40%" ry="42%">
              <Stop offset="0%" stopColor={p.mid} stopOpacity={muted ? 0.16 : light ? 0.38 : 0.68} />
              <Stop offset="36%" stopColor={p.deep} stopOpacity={muted ? 0.06 : light ? 0.16 : 0.32} />
              <Stop offset="70%" stopColor={p.deep} stopOpacity={muted ? 0.01 : light ? 0.04 : 0.08} />
              <Stop offset="92%" stopColor={p.deep} stopOpacity={0} />
              <Stop offset="100%" stopColor={p.deep} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Rect x={0} y={0} width={100} height={100} fill="url(#barsBackGrad)" />
        </Svg>
      </View>

      <View style={s.barsRow}>
        {BAR_WEIGHTS.map((weight, idx) => {
          const h = muted ? 4 : Math.max(6, Math.round(5 + weight * maxBar));
          const scaleY = muted
            ? 1
            : bars[idx].interpolate({
              inputRange: [0, 1],
              outputRange: mode === 'hear' ? [0.46, 1.18] : mode === 'think' ? [0.58, 1.2] : [0.56, 1.08],
            });
          const opacity = muted
            ? 0.58
            : mode === 'think'
              ? bars[idx].interpolate({ inputRange: [0, 1], outputRange: [0.34, 1] })
              : mode === 'connect'
                ? 0.58
                : mode === 'warn'
                  ? 0.86
                  : bars[idx].interpolate({ inputRange: [0, 1], outputRange: [0.7, 1] });
          return (
            <Animated.View
              key={idx}
              renderToHardwareTextureAndroid
              shouldRasterizeIOS
              style={{
                width: barWidth,
                height: h,
                borderRadius: 999,
                overflow: 'hidden',
                opacity,
                transform: [{ translateY: h / 2 }, { scaleY }, { translateY: -h / 2 }],
              }}
            >
              <Svg width={barWidth} height={h} viewBox={`0 0 ${barWidth} ${h}`}>
                <Defs>
                  <LinearGradient id={`deskBar${idx}`} x1="0" y1="1" x2="0" y2="0">
                    <Stop offset="0%" stopColor={p.deep} stopOpacity={muted ? 0.8 : 0.9} />
                    <Stop offset="48%" stopColor={p.mid} stopOpacity={1} />
                    <Stop offset="100%" stopColor={p.hi} stopOpacity={1} />
                  </LinearGradient>
                </Defs>
                <Rect x={0} y={0} width={barWidth} height={h} rx={barWidth / 2} fill={`url(#deskBar${idx})`} />
              </Svg>
            </Animated.View>
          );
        })}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  aura: { position: 'absolute', left: -80, right: -80, bottom: 0, height: 480 },
  auraTall: { height: 540 },
  dockAura: { position: 'absolute', left: -64, right: -64, top: -64, bottom: -88 },
  barsStage: { position: 'relative', alignItems: 'center', justifyContent: 'flex-end', paddingHorizontal: 16 },
  barsBackGlow: { position: 'absolute', left: -64, right: -64, top: -48, bottom: -56 },
  barsRow: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center', gap: 8 },
});
