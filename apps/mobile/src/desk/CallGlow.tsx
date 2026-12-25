import { useEffect, useState } from 'react';
import { Animated, AppState, Easing, StyleSheet, View } from 'react-native';
import Svg, { Defs, Ellipse, LinearGradient, RadialGradient, Rect, Stop } from 'react-native-svg';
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
 * Drives lightweight native-only (`useNativeDriver: true`) opacity, scale and gentle wave motion
 * for the voice glow. Stops completely when backgrounded, muted, typing, ended, or with reduced motion.
 */
function useGlowMotion(mode: GlowMode, onLevel?: OnLevel) {
  const { reducedMotion } = useTheme();
  const appActive = useAppActive();
  const [breath] = useState(() => new Animated.Value(0));
  const [wave] = useState(() => new Animated.Value(0));
  const [voice] = useState(() => new Animated.Value(0));

  const animate = appActive && !reducedMotion && !STATIC_MODES.has(mode);

  useEffect(() => {
    breath.setValue(0.5);
    wave.setValue(0.5);
    if (!animate) return;

    const period = mode === 'hear' ? 540 : mode === 'speak' ? 1200 : mode === 'think' ? 2100 : mode === 'ring' ? 2100 : 3400;
    const to = (v: Animated.Value, toValue: number, duration: number) =>
      Animated.timing(v, { toValue, duration, easing: Easing.inOut(Easing.ease), useNativeDriver: true });

    const loopA = Animated.loop(Animated.sequence([to(breath, 1, period / 2), to(breath, 0, period / 2)]));
    const loopB = Animated.loop(Animated.sequence([to(wave, 1, period * 0.65), to(wave, 0, period * 0.65)]));
    loopA.start();
    loopB.start();
    return () => {
      loopA.stop();
      loopB.stop();
      breath.setValue(0.5);
      wave.setValue(0.5);
    };
  }, [animate, breath, mode, wave]);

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

  return { breath, wave, voice, animate };
}

function palette(mode: GlowMode, light: boolean) {
  if (mode === 'ring') {
    return light
      ? { core: '#2F855A', hi: '#46A476', mid: '#3E74F5', deep: '#3E5C9A', aura: '#2F855A', aura2: '#38BDF8', auraOp: 0.28 }
      : { core: '#C8FCE2', hi: '#5BB98C', mid: '#4D7DF8', deep: '#2B5B4A', aura: '#5BB98C', aura2: '#34BCFF', auraOp: 0.42 };
  }
  if (mode === 'muted' || mode === 'warn') {
    return light
      ? { core: '#A16207', hi: '#C27A14', mid: '#D6A54A', deep: '#A16207', aura: '#A16207', aura2: '#D6A54A', auraOp: mode === 'warn' ? 0.2 : 0.1 }
      : { core: '#F0C772', hi: '#D6A54A', mid: '#A37625', deep: '#6E4F16', aura: '#D6A54A', aura2: '#A37625', auraOp: mode === 'warn' ? 0.3 : 0.14 };
  }
  if (light) {
    return {
      core: '#3466F0',
      hi: '#4E88FF',
      mid: '#487EF8',
      deep: '#3E5C9A',
      aura: '#3E74F5',
      aura2: '#38BDF8',
      auraOp: mode === 'hear' ? 0.36 : mode === 'type' ? 0.12 : mode === 'connect' ? 0.18 : 0.28,
    };
  }
  return {
    core: '#F4FBFF',
    hi: '#A6DCFF',
    mid: '#4A92FF',
    deep: '#3A5CEB',
    aura: '#3E76FF',
    aura2: '#34BCFF',
    auraOp: mode === 'hear' ? 0.62 : mode === 'speak' ? 0.56 : mode === 'type' ? 0.16 : mode === 'connect' ? 0.3 : 0.5,
  };
}

/**
 * Full-width ambient glow rising smoothly from behind the bottom pill into the dark or light canvas.
 * Rendered as one static rasterized SVG gradient animated strictly on the native driver.
 */
export function CallAura({ mode, onLevel }: { mode: GlowMode; onLevel?: OnLevel }) {
  const { look } = useTheme();
  const { breath, voice } = useGlowMotion(mode, onLevel);
  if (mode === 'off') return null;

  const light = look === 'light';
  const p = palette(mode, light);
  const scaleY = mode === 'hear' || mode === 'listen'
    ? Animated.add(
      breath.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1.05] }),
      voice.interpolate({ inputRange: [0, 1], outputRange: [0, 0.18] }),
    )
    : breath.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1.06] });

  const opacity = mode === 'hear'
    ? breath.interpolate({ inputRange: [0, 1], outputRange: [0.88, 1] })
    : mode === 'muted' || mode === 'type' || mode === 'warn'
      ? 1
      : breath.interpolate({ inputRange: [0, 1], outputRange: [0.76, 1] });

  return (
    <Animated.View
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      renderToHardwareTextureAndroid
      shouldRasterizeIOS
      style={[s.aura, { opacity, transform: [{ scaleY }] }]}
    >
      <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
        <Defs>
          <RadialGradient id="callAuraGrad" cx="50%" cy="94%" rx="72%" ry="68%">
            <Stop offset="0%" stopColor={p.aura} stopOpacity={p.auraOp} />
            <Stop offset="34%" stopColor={p.aura2} stopOpacity={p.auraOp * 0.54} />
            <Stop offset="62%" stopColor={p.deep} stopOpacity={p.auraOp * 0.34} />
            <Stop offset="100%" stopColor={p.deep} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect x={0} y={0} width={100} height={100} fill="url(#callAuraGrad)" />
      </Svg>
    </Animated.View>
  );
}

/**
 * Outer halo hugging the bottom and sides of the floating pill (or incoming-call decision bar).
 * Avoids Android shadowColor/elevation discrepancies by using a single rasterized radial SVG.
 */
export function PillHalo({ mode, onLevel }: { mode: GlowMode; onLevel?: OnLevel }) {
  const { look } = useTheme();
  const { breath, voice } = useGlowMotion(mode, onLevel);
  if (mode === 'off') return null;

  const light = look === 'light';
  const p = palette(mode, light);
  const scaleY = mode === 'hear' || mode === 'listen'
    ? Animated.add(
      breath.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1.05] }),
      voice.interpolate({ inputRange: [0, 1], outputRange: [0, 0.22] }),
    )
    : breath.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1.08] });

  const opacity = mode === 'muted' ? 0.35 : mode === 'type' ? 0.32 : mode === 'connect' ? 0.55
    : breath.interpolate({ inputRange: [0, 1], outputRange: [0.8, 1] });

  return (
    <Animated.View
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      renderToHardwareTextureAndroid
      shouldRasterizeIOS
      style={[s.halo, { opacity, transform: [{ scaleY }] }]}
    >
      <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
        <Defs>
          <RadialGradient id="pillHaloGrad" cx="50%" cy="66%" rx="52%" ry="48%">
            <Stop offset="0%" stopColor={p.hi} stopOpacity={light ? 0.45 : 0.78} />
            <Stop offset="42%" stopColor={p.mid} stopOpacity={light ? 0.26 : 0.48} />
            <Stop offset="72%" stopColor={p.deep} stopOpacity={light ? 0.1 : 0.22} />
            <Stop offset="100%" stopColor={p.deep} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect x={0} y={0} width={100} height={100} fill="url(#pillHaloGrad)" />
      </Svg>
    </Animated.View>
  );
}

/**
 * Luminous bottom light pool inside the clipped pill: fills roughly 1/3 to 1/2 of the pill height,
 * brightest along the bottom rim, gently undulating with voice while leaving the upper area clear
 * so icons and text keep AA contrast.
 */
export function PillGlowInner({ mode, onLevel }: { mode: GlowMode; onLevel?: OnLevel }) {
  const { look } = useTheme();
  const { breath, wave, voice, animate } = useGlowMotion(mode, onLevel);
  if (mode === 'off') return null;

  const light = look === 'light';
  const p = palette(mode, light);
  const quiet = mode === 'muted' || mode === 'type';
  const height = quiet ? 12 : mode === 'warn' ? 24 : mode === 'connect' ? 28 : mode === 'hear' ? 42 : mode === 'speak' ? 38 : 36;

  const scaleY = quiet || mode === 'warn'
    ? 1
    : mode === 'hear' || mode === 'listen'
      ? Animated.add(
        breath.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1.06] }),
        voice.interpolate({ inputRange: [0, 1], outputRange: [0, 0.26] }),
      )
      : breath.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1.1] });

  const driftX = mode === 'think' && animate
    ? wave.interpolate({ inputRange: [0, 1], outputRange: [-22, 22] })
    : wave.interpolate({ inputRange: [0, 1], outputRange: [-10, 10] });

  const driftR = wave.interpolate({ inputRange: [0, 1], outputRange: [10, -10] });

  return (
    <View
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[s.innerWrap, { height }]}
    >
      <Animated.View
        renderToHardwareTextureAndroid
        shouldRasterizeIOS
        style={[
          StyleSheet.absoluteFill,
          {
            transform: [{ translateY: height / 2 }, { scaleY }, { translateY: -height / 2 }],
            opacity: mode === 'connect' ? 0.62 : quiet ? 0.52 : 1,
          },
        ]}
      >
        <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
          <Defs>
            <LinearGradient id="pillInnerLin" x1="0" y1="1" x2="0" y2="0">
              <Stop offset="0%" stopColor={p.core} stopOpacity={light ? 0.84 : 1} />
              <Stop offset="26%" stopColor={p.hi} stopOpacity={light ? 0.62 : 0.92} />
              <Stop offset="58%" stopColor={p.mid} stopOpacity={light ? 0.34 : 0.72} />
              <Stop offset="100%" stopColor={p.mid} stopOpacity={0} />
            </LinearGradient>
            <RadialGradient id="pillInnerRad" cx="50%" cy="100%" rx="64%" ry="92%">
              <Stop offset="0%" stopColor={p.core} stopOpacity={light ? 0.78 : 0.98} />
              <Stop offset="52%" stopColor={p.mid} stopOpacity={light ? 0.38 : 0.66} />
              <Stop offset="100%" stopColor={p.mid} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Rect x={0} y={0} width={100} height={100} fill="url(#pillInnerLin)" />
          <Rect x={0} y={0} width={100} height={100} fill="url(#pillInnerRad)" />
        </Svg>
      </Animated.View>

      {!quiet && mode !== 'warn' ? (
        <>
          <Animated.View
            renderToHardwareTextureAndroid
            shouldRasterizeIOS
            style={[s.lobeLeft, { height, transform: [{ translateX: driftX }] }]}
          >
            <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
              <Defs>
                <RadialGradient id="pillLobeL" cx="50%" cy="94%" rx="50%" ry="76%">
                  <Stop offset="0%" stopColor={p.core} stopOpacity={light ? 0.56 : 0.78} />
                  <Stop offset="54%" stopColor={p.mid} stopOpacity={light ? 0.24 : 0.44} />
                  <Stop offset="100%" stopColor={p.mid} stopOpacity={0} />
                </RadialGradient>
              </Defs>
              <Ellipse cx={50} cy={92} rx={50} ry={76} fill="url(#pillLobeL)" />
            </Svg>
          </Animated.View>
          <Animated.View
            renderToHardwareTextureAndroid
            shouldRasterizeIOS
            style={[s.lobeRight, { height, transform: [{ translateX: driftR }] }]}
          >
            <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
              <Defs>
                <RadialGradient id="pillLobeR" cx="50%" cy="94%" rx="50%" ry="76%">
                  <Stop offset="0%" stopColor={p.core} stopOpacity={light ? 0.52 : 0.74} />
                  <Stop offset="54%" stopColor={p.mid} stopOpacity={light ? 0.22 : 0.4} />
                  <Stop offset="100%" stopColor={p.mid} stopOpacity={0} />
                </RadialGradient>
              </Defs>
              <Ellipse cx={50} cy={92} rx={50} ry={76} fill="url(#pillLobeR)" />
            </Svg>
          </Animated.View>
        </>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  aura: { position: 'absolute', left: -48, right: -48, bottom: -24, height: 390 },
  halo: { position: 'absolute', left: -24, right: -24, top: -4, bottom: -32 },
  innerWrap: { position: 'absolute', left: -8, right: -8, bottom: 0 },
  lobeLeft: { position: 'absolute', left: '-12%', width: '70%', bottom: -4 },
  lobeRight: { position: 'absolute', right: '-12%', width: '70%', bottom: -4 },
});
