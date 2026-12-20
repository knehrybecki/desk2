import { useEffect, useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { AVATAR_SIZES, DOT_BOT_PALETTES, useTheme } from '../theme';
import type { AvatarId } from '../types';

export type AvatarSizeKey = keyof typeof AVATAR_SIZES;

interface AvatarProps {
  id: AvatarId;
  size?: AvatarSizeKey;
  round?: boolean;
}

const CLAUDE_ANGLES = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];
const CODEX_ANGLES = [0, 60, 120, 180, 240, 300];

/**
 * Shared avatars matching desk-proto.css:
 * - Agents show their maker's mark (Claude sunburst, Codex knot, Gemini star, Grok, Shell).
 * - Bots show the living dot-blob character with blinking oval eyes.
 */
export function Avatar({ id, size = 'sm', round = false }: AvatarProps) {
  const { theme, reducedMotion } = useTheme();
  const dim = AVATAR_SIZES[size];
  const radius = round ? dim.size / 2 : dim.radius;
  const botPalette = DOT_BOT_PALETTES[id];

  const [blink] = useState(() => new Animated.Value(1));

  useEffect(() => {
    if (!botPalette || reducedMotion) {
      blink.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.delay(4600 + (botPalette.blinkDelayMs % 1500)),
        Animated.timing(blink, {
          toValue: 0.14,
          duration: 90,
          useNativeDriver: true,
        }),
        Animated.timing(blink, {
          toValue: 1,
          duration: 120,
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [blink, botPalette, reducedMotion]);

  if (botPalette) {
    const s = dim.size;
    const ear = Math.max(2, s * 0.068);
    const bodyW = s * 0.62;
    const bodyH = s * 0.61;
    const eyeW = Math.max(1.8, s * 0.056);
    const eyeH = Math.max(2.6, s * 0.088);

    return (
      <View
        style={[
          styles.botBase,
          {
            width: s,
            height: s,
            borderRadius: radius,
            backgroundColor: botPalette.bg,
          },
        ]}
      >
        {/* Two small round ears matching desk-proto.css blob SVG */}
        <View
          style={{
            position: 'absolute',
            left: s * 0.34 - ear,
            top: s * 0.215 - ear,
            width: ear * 2,
            height: ear * 2,
            borderRadius: ear,
            backgroundColor: botPalette.body,
          }}
        />
        <View
          style={{
            position: 'absolute',
            left: s * 0.66 - ear,
            top: s * 0.215 - ear,
            width: ear * 2,
            height: ear * 2,
            borderRadius: ear,
            backgroundColor: botPalette.body,
          }}
        />
        {/* Blob body */}
        <View
          style={{
            position: 'absolute',
            left: (s - bodyW) / 2,
            top: s * 0.205,
            width: bodyW,
            height: bodyH,
            borderTopLeftRadius: bodyW * 0.42,
            borderTopRightRadius: bodyW * 0.42,
            borderBottomLeftRadius: bodyW * 0.34,
            borderBottomRightRadius: bodyW * 0.34,
            backgroundColor: botPalette.body,
          }}
        />
        {/* Blinking oval eyes */}
        <Animated.View
          style={{
            position: 'absolute',
            left: s * 0.40 - eyeW / 2,
            top: s * 0.45 - eyeH / 2,
            width: eyeW,
            height: eyeH,
            borderRadius: eyeW,
            backgroundColor: botPalette.eye,
            transform: [{ scaleY: blink }],
          }}
        />
        <Animated.View
          style={{
            position: 'absolute',
            left: s * 0.60 - eyeW / 2,
            top: s * 0.45 - eyeH / 2,
            width: eyeW,
            height: eyeH,
            borderRadius: eyeW,
            backgroundColor: botPalette.eye,
            transform: [{ scaleY: blink }],
          }}
        />
      </View>
    );
  }

  const inner = dim.size * 0.64;

  return (
    <View
      style={[
        styles.agentBase,
        {
          width: dim.size,
          height: dim.size,
          borderRadius: radius,
          backgroundColor: id === 'adam' ? theme.accent : theme.elevated2,
          borderColor: id === 'adam' ? 'transparent' : theme.hairlineStrong,
        },
      ]}
    >
      {id === 'claude' && (
        <View style={[styles.center, { width: inner, height: inner }]}>
          {CLAUDE_ANGLES.map((deg, idx) => {
            const len = idx % 2 === 0 ? inner * 0.88 : inner * 0.72;
            const thick = Math.max(1.2, dim.size * 0.085);
            return (
              <View
                key={deg}
                style={{
                  position: 'absolute',
                  width: thick,
                  height: len,
                  borderRadius: thick,
                  backgroundColor: theme.agentClaudeMark,
                  transform: [{ rotate: `${deg}deg` }],
                }}
              />
            );
          })}
        </View>
      )}

      {id === 'codex' && (
        <View style={[styles.center, { width: inner, height: inner }]}>
          {CODEX_ANGLES.map((deg) => (
            <View
              key={deg}
              style={{
                position: 'absolute',
                width: inner * 0.42,
                height: inner * 0.82,
                borderRadius: inner * 0.21,
                borderWidth: Math.max(1, dim.size * 0.058),
                borderColor: theme.fg,
                transform: [{ rotate: `${deg}deg` }],
              }}
            />
          ))}
        </View>
      )}

      {id === 'gemini' && (
        <View style={[styles.center, { width: inner, height: inner }]}>
          <View
            style={{
              position: 'absolute',
              width: inner * 0.62,
              height: inner * 0.62,
              borderRadius: inner * 0.14,
              backgroundColor: '#4F8CF7',
              transform: [{ rotate: '45deg' }, { scaleX: 0.74 }],
            }}
          />
          <View
            style={{
              position: 'absolute',
              width: inner * 0.62,
              height: inner * 0.62,
              borderRadius: inner * 0.14,
              backgroundColor: '#9B72F2',
              transform: [{ rotate: '45deg' }, { scaleY: 0.74 }],
            }}
          />
          <View
            style={{
              position: 'absolute',
              width: inner * 0.3,
              height: inner * 0.3,
              borderRadius: inner * 0.15,
              backgroundColor: '#D96570',
              opacity: 0.75,
            }}
          />
        </View>
      )}

      {id === 'grok' && (
        <View style={[styles.center, { width: inner, height: inner }]}>
          <View
            style={{
              width: inner * 0.74,
              height: inner * 0.74,
              borderRadius: inner * 0.37,
              borderWidth: Math.max(1.2, dim.size * 0.075),
              borderColor: theme.fg,
              borderTopColor: 'transparent',
              transform: [{ rotate: '45deg' }],
            }}
          />
          <View
            style={{
              position: 'absolute',
              width: Math.max(1.2, dim.size * 0.075),
              height: inner * 0.9,
              backgroundColor: theme.fg,
              borderRadius: 2,
              transform: [{ rotate: '45deg' }],
            }}
          />
        </View>
      )}

      {id === 'shell' && (
        <Text
          style={{
            color: theme.fgMuted,
            fontSize: Math.max(8, dim.size * 0.42),
            fontWeight: '700',
            lineHeight: Math.max(10, dim.size * 0.5),
          }}
        >
          {'>_'}
        </Text>
      )}

      {id === 'aider' && (
        <Text
          style={{
            color: '#34D399',
            fontSize: Math.max(9, dim.size * 0.52),
            fontWeight: '700',
          }}
        >
          A
        </Text>
      )}

      {id === 'opencode' && (
        <View
          style={[
            styles.center,
            {
              width: inner * 0.72,
              height: inner * 0.72,
              borderRadius: 2,
              borderWidth: Math.max(1.2, dim.size * 0.07),
              borderColor: theme.fg,
            },
          ]}
        >
          <View
            style={{
              width: inner * 0.28,
              height: inner * 0.28,
              backgroundColor: theme.fg,
            }}
          />
        </View>
      )}

      {id === 'adam' && (
        <Text
          style={{
            color: '#FFFFFF',
            fontSize: Math.max(9, dim.size * 0.46),
            fontWeight: '600',
          }}
        >
          K
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  botBase: {
    overflow: 'hidden',
    position: 'relative',
  },
  agentBase: {
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  center: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
