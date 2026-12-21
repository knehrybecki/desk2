import { useEffect, useState } from 'react';
import { Animated, AppState, Easing, StyleSheet, Text, View, type AppStateStatus } from 'react-native';
import {
  clampAudioLevel,
  computeSpeakingScale,
  mapAvatarState,
  resolveAvatarSpec,
  type AvatarShape,
  type AvatarState,
} from '@desk2/protocol';
import { AVATAR_SIZES, useTheme, withAlpha } from '../theme';
import type { AvatarId } from '../types';

export type AvatarSizeKey = keyof typeof AVATAR_SIZES;

export interface AvatarProps {
  id: AvatarId | string;
  size?: AvatarSizeKey;
  round?: boolean;
  state?: AvatarState | string | null;
  status?: string | null;
  busy?: boolean | null;
  working?: boolean | null;
  live?: boolean | null;
  error?: boolean | string | null;
  waitingForApproval?: boolean | null;
  speaking?: boolean | null;
  /** Optional normalised TTS output amplitude in 0..1. */
  audioLevel?: number | null;
}

/**
 * Simplified pure React Native animated avatar sharing state mapping,
 * matte colour palettes, and silhouette families with desktop `AgentAvatar`
 * via `@desk2/protocol` (no SVG or Skia dependency required).
 *
 * Respects system reduced motion and pauses loops while the app is backgrounded.
 */
export function Avatar(props: AvatarProps) {
  const { theme } = useTheme();
  if (props.id === 'adam') {
    const dim = AVATAR_SIZES[props.size ?? 'sm'];
    return (
      <View style={{ width: dim.size, height: dim.size, borderRadius: props.round ? dim.size / 2 : dim.radius, backgroundColor: theme.accent, borderWidth: 1, borderColor: "transparent", overflow: "hidden", alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: '#FFFFFF', fontSize: Math.max(9, dim.size * 0.46), fontWeight: '600' }}>K</Text>
      </View>
    );
  }
  return <AnimatedAgentAvatar {...props} />;
}

function AnimatedAgentAvatar({
  id,
  size = 'sm',
  round = false,
  state,
  status,
  busy,
  working,
  live,
  error,
  waitingForApproval,
  speaking,
  audioLevel,
}: AvatarProps) {
  const { theme, reducedMotion } = useTheme();
  const dim = AVATAR_SIZES[size];
  const s = dim.size;
  const spec = resolveAvatarSpec(id);
  const themedColors: Record<string, string> = {
    '--agent-claude': theme.agentClaude,
    '--agent-codex': theme.agentCodex,
    '--agent-grok': theme.agentGrok,
    '--amber': theme.amber,
    '--rose': theme.rose,
    '--fg-muted': theme.fgMuted,
  };
  const bodyColor = spec.colorVar ? themedColors[spec.colorVar] ?? spec.baseColor : spec.baseColor;
  const resolvedState = mapAvatarState({
    state,
    error,
    speaking,
    waitingForApproval,
    status,
    busy,
    working,
    live,
  });
  const hasLevel = typeof audioLevel === 'number' && Number.isFinite(audioLevel);
  const level = hasLevel ? clampAudioLevel(audioLevel) : 0;
  const isRound = round || spec.isRound === true;
  const radius = isRound ? s / 2 : dim.radius;

  const [appActive, setAppActive] = useState(
    () => AppState.currentState === 'active' || AppState.currentState == null
  );
  const [blink] = useState(() => new Animated.Value(1));
  const [breathe] = useState(() => new Animated.Value(0));
  const [shimmer] = useState(() => new Animated.Value(0));
  const [ring] = useState(() => new Animated.Value(0));

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      setAppActive(next === 'active');
    });
    return () => {
      sub.remove();
    };
  }, []);

  const animate = appActive && !reducedMotion && resolvedState !== 'error';

  useEffect(() => {
    if (!animate) {
      blink.setValue(1);
      breathe.setValue(0);
      shimmer.setValue(0);
      ring.setValue(resolvedState === 'error' ? 0.78 : resolvedState === 'waiting-for-approval' ? 0.7 : 0);
      return;
    }

    const blinkLoop = Animated.loop(
      Animated.sequence([
        Animated.delay(4200 + (spec.blinkDelayMs % 1800)),
        Animated.timing(blink, {
          toValue: 0.14,
          duration: 85,
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.timing(blink, {
          toValue: 1,
          duration: 120,
          useNativeDriver: true,
          isInteraction: false,
        }),
      ])
    );

    const breatheMs =
      resolvedState === 'speaking'
        ? 310
        : resolvedState === 'thinking'
          ? 850
          : Math.round(spec.breatheDurationMs / 2);

    const breatheLoop =
      resolvedState === 'speaking' && hasLevel
        ? null
        : Animated.loop(
            Animated.sequence([
              Animated.timing(breathe, {
                toValue: 1,
                duration: breatheMs,
                easing: Easing.inOut(Easing.sin),
                useNativeDriver: true,
                isInteraction: false,
              }),
              Animated.timing(breathe, {
                toValue: 0,
                duration: breatheMs,
                easing: Easing.inOut(Easing.sin),
                useNativeDriver: true,
                isInteraction: false,
              }),
            ])
          );

    const shimmerMs =
      resolvedState === 'thinking' || resolvedState === 'speaking'
        ? 1100
        : resolvedState === 'waiting-for-approval'
          ? 1600
          : Math.round(spec.shimmerDurationMs / 2);

    const shimmerLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(shimmer, {
          toValue: 1,
          duration: shimmerMs,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.timing(shimmer, {
          toValue: 0,
          duration: shimmerMs,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
      ])
    );

    const ringActive =
      resolvedState === 'thinking' ||
      resolvedState === 'speaking' ||
      resolvedState === 'waiting-for-approval';

    const ringLoop = ringActive
      ? Animated.loop(
          Animated.sequence([
            Animated.timing(ring, {
              toValue: 1,
              duration: resolvedState === 'speaking' ? 360 : 950,
              easing: Easing.inOut(Easing.sin),
              useNativeDriver: true,
              isInteraction: false,
            }),
            Animated.timing(ring, {
              toValue: 0.35,
              duration: resolvedState === 'speaking' ? 360 : 950,
              easing: Easing.inOut(Easing.sin),
              useNativeDriver: true,
              isInteraction: false,
            }),
          ])
        )
      : null;

    blinkLoop.start();
    shimmerLoop.start();
    if (breatheLoop) breatheLoop.start();
    if (ringLoop) ringLoop.start();
    else ring.setValue(0);

    return () => {
      blinkLoop.stop();
      shimmerLoop.stop();
      breatheLoop?.stop();
      ringLoop?.stop();
    };
  }, [animate, blink, breathe, hasLevel, resolvedState, ring, shimmer, spec.blinkDelayMs, spec.breatheDurationMs, spec.shimmerDurationMs]);

  const speakingScale = computeSpeakingScale(level, resolvedState);
  const bodyScale = !animate ? 1 :
    resolvedState === 'speaking' && hasLevel
      ? speakingScale
      : breathe.interpolate({
          inputRange: [0, 1],
          outputRange:
            resolvedState === 'thinking'
              ? [0.985, 1.055]
              : resolvedState === 'speaking'
                ? [0.99, 1.07]
                : [1, 1.035],
        });

  const bodyTranslateY = !animate ? 0 :
    resolvedState === 'speaking' && hasLevel
      ? -level * s * 0.025
      : breathe.interpolate({
          inputRange: [0, 1],
          outputRange: [0, resolvedState === 'thinking' ? -s * 0.024 : -s * 0.012],
        });

  const ringColor =
    resolvedState === 'error'
      ? theme.rose
      : resolvedState === 'waiting-for-approval'
        ? theme.amber
        : resolvedState === 'thinking'
          ? theme.accent
          : bodyColor;

  const showRing = resolvedState !== 'idle';
  const bodyRadius = shapeBorderRadius(spec.shape, s);
  const bodyW = spec.shape === 'pill' ? s * 0.72 : s * 0.64;
  const bodyH = spec.shape === 'pill' ? s * 0.56 : spec.shape === 'cloud' ? s * 0.58 : s * 0.64;
  const eyeW = Math.max(1.8, (s * spec.eyeLayout.ew) / 100);
  const eyeH = Math.max(2.6, (s * spec.eyeLayout.eh) / 100);
  const eyeScaleY = resolvedState === 'error' ? 0.54 : blink;

  const shimmerX = shimmer.interpolate({
    inputRange: [0, 1],
    outputRange: [-s * 0.16, s * 0.18],
  });
  const shimmerY = shimmer.interpolate({
    inputRange: [0, 1],
    outputRange: [-s * 0.12, s * 0.14],
  });

  const bgColor = withAlpha(bodyColor, theme.isLight ? 0.14 : 0.18);

  return (
    <View
      style={[
        styles.root,
        {
          width: s,
          height: s,
          borderRadius: radius,
          backgroundColor: bgColor,
          borderColor: withAlpha(bodyColor, 0.28),
          opacity: resolvedState === 'error' ? 0.72 : 1,
        },
      ]}
    >
      {showRing ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.ring,
            {
              borderRadius: radius + 2,
              borderColor: ringColor,
              opacity: resolvedState === 'error' ? 0.78 : ring,
            },
          ]}
        />
      ) : null}

      <View style={[styles.stage, { borderRadius: radius }]}>
        <Animated.View
          style={[
            styles.center,
            {
              width: s,
              height: s,
              transform: [{ scale: bodyScale }, { translateY: bodyTranslateY }],
            },
          ]}
        >
          {/* Matte base silhouette */}
          <View
            style={{
              width: bodyW,
              height: bodyH,
              backgroundColor: bodyColor,
              overflow: 'hidden',
              ...bodyRadius,
              transform: spec.shape === 'star' ? [{ rotate: '45deg' }, { scale: 0.84 }] : undefined,
            }}
          >
            {/* Shimmering upper sheen */}
            <Animated.View
              style={{
                position: 'absolute',
                left: -bodyW * 0.25,
                top: -bodyH * 0.25,
                width: bodyW * 0.9,
                height: bodyH * 0.82,
                borderRadius: bodyW,
                backgroundColor: withAlpha(spec.highlightColor, 0.56),
                transform: [{ translateX: shimmerX }, { translateY: shimmerY }],
              }}
            />
            {/* Soft lower shade */}
            <View
              style={{
                position: 'absolute',
                right: -bodyW * 0.18,
                bottom: -bodyH * 0.24,
                width: bodyW * 0.85,
                height: bodyH * 0.65,
                borderRadius: bodyW,
                backgroundColor: withAlpha(spec.shadowColor, 0.34),
              }}
            />
          </View>

          {/* Character accent lobes for clover, cloud, sprout, bloom */}
          {(spec.shape === 'sprout' || spec.shape === 'clover' || spec.shape === 'bloom') && (
            <>
              <View
                style={{
                  position: 'absolute',
                  left: s * 0.26,
                  top: s * 0.14,
                  width: s * 0.16,
                  height: s * 0.16,
                  borderRadius: s * 0.08,
                  backgroundColor: bodyColor,
                }}
              />
              <View
                style={{
                  position: 'absolute',
                  right: s * 0.26,
                  top: s * 0.14,
                  width: s * 0.16,
                  height: s * 0.16,
                  borderRadius: s * 0.08,
                  backgroundColor: bodyColor,
                }}
              />
            </>
          )}
          {spec.shape === 'cloud' && (
            <View
              style={{
                position: 'absolute',
                left: s * 0.28,
                top: s * 0.17,
                width: s * 0.28,
                height: s * 0.24,
                borderRadius: s * 0.14,
                backgroundColor: bodyColor,
              }}
            />
          )}

          {/* Blinking oval eyes */}
          <Animated.View
            style={{
              position: 'absolute',
              left: (s * spec.eyeLayout.e1x) / 100 - eyeW / 2,
              top: (s * spec.eyeLayout.ey) / 100 - eyeH / 2 + (resolvedState === 'error' ? s * 0.03 : 0),
              width: eyeW,
              height: eyeH,
              borderRadius: eyeW,
              backgroundColor: spec.eyeColor,
              transform: [{ scaleY: eyeScaleY }],
            }}
          />
          <Animated.View
            style={{
              position: 'absolute',
              left: (s * spec.eyeLayout.e2x) / 100 - eyeW / 2,
              top: (s * spec.eyeLayout.ey) / 100 - eyeH / 2 + (resolvedState === 'error' ? s * 0.03 : 0),
              width: eyeW,
              height: eyeH,
              borderRadius: eyeW,
              backgroundColor: spec.eyeColor,
              transform: [{ scaleY: eyeScaleY }],
            }}
          />
        </Animated.View>
      </View>
    </View>
  );
}

function shapeBorderRadius(shape: AvatarShape, size: number) {
  switch (shape) {
    case 'drop':
      return {
        borderTopLeftRadius: size * 0.36,
        borderTopRightRadius: size * 0.36,
        borderBottomLeftRadius: size * 0.28,
        borderBottomRightRadius: size * 0.28,
      };
    case 'cloud':
    case 'pill':
      return {
        borderRadius: size * 0.32,
      };
    case 'shield':
      return {
        borderTopLeftRadius: size * 0.2,
        borderTopRightRadius: size * 0.2,
        borderBottomLeftRadius: size * 0.34,
        borderBottomRightRadius: size * 0.34,
      };
    case 'pebble':
      return {
        borderTopLeftRadius: size * 0.34,
        borderTopRightRadius: size * 0.26,
        borderBottomLeftRadius: size * 0.24,
        borderBottomRightRadius: size * 0.36,
      };
    case 'star':
      return {
        borderRadius: size * 0.16,
      };
    case 'squircle':
      return {
        borderRadius: size * 0.22,
      };
    default:
      return {
        borderRadius: size * 0.3,
      };
  }
}

const styles = StyleSheet.create({
  root: {
    position: 'relative',
    borderWidth: 1,
    overflow: 'visible',
  },
  ring: {
    position: 'absolute',
    top: -3,
    right: -3,
    bottom: -3,
    left: -3,
    borderWidth: 1.5,
  },
  stage: {
    flex: 1,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  center: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
