import { useEffect, useId, useState } from 'react';
import { Animated, Easing, View } from 'react-native';
import Svg, { Circle, ClipPath, Defs, Ellipse, G, LinearGradient, Path, RadialGradient, Stop } from 'react-native-svg';
import { AVATAR_PATHS, resolveAvatarSpec, type PhoneBot } from '@desk2/protocol';
import { useTheme } from '../theme';
import { C } from './colors';

/** The room kept around the character, as in `AVATAR_PATHS`: without it the face would look smaller than its neighbours. */
const ROOM = 1.22;
const GRAIN = { '#FFFFFF': [[29, 30, 1.4], [67, 28, 1.1], [24, 58, 1], [74, 54, 1.3], [48, 74, 1.1], [59, 37, 0.9]], '#15120F': [[34, 68, 1.2], [66, 72, 1.3], [78, 40, 0.9], [22, 42, 0.9], [46, 24, 0.9]] };

/**
 * The same character as on the desktop (`AgentAvatar`): its shape, shades and eyes; it breathes and blinks.
 * `small`: next to an answer in a chat, `row`: in a list; there it moves only while it works. `dot`: the colour of its state.
 */
export function BotFace({ bot, big, small, row, busy, dot }: { bot: Pick<PhoneBot, 'avatar'>; big?: boolean; small?: boolean; row?: boolean; busy?: boolean; dot?: string }) {
  const reducedMotion = useTheme().reducedMotion || ((!!small || !!row) && !busy);
  const [breath] = useState(() => new Animated.Value(0));
  const [lids] = useState(() => new Animated.Value(1));
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const look = resolveAvatarSpec(bot.avatar || 'bot-blob-yellow');
  const { blinkDelayMs, breatheDurationMs } = look;

  useEffect(() => {
    if (reducedMotion) return;
    const half = (busy ? 1650 : breatheDurationMs) / 2;
    const to = (toValue: number) => Animated.timing(breath, { toValue, duration: half, easing: Easing.inOut(Easing.ease), useNativeDriver: true });
    const lid = (toValue: number) => Animated.timing(lids, { toValue, duration: 160, useNativeDriver: true });
    const moves = [
      Animated.loop(Animated.sequence([to(1), to(0)])),
      Animated.loop(Animated.sequence([Animated.delay(2800 + blinkDelayMs), lid(0.14), lid(1), Animated.delay(3280 - Math.min(blinkDelayMs, 3280))])),
    ];
    moves.forEach((m) => m.start());
    return () => {
      moves.forEach((m) => m.stop());
      breath.setValue(0);
      lids.setValue(1);
    };
  }, [reducedMotion, busy, blinkDelayMs, breatheDurationMs, breath, lids]);

  const box = big ? 84 : small ? 28 : row ? 32 : 44;
  const size = box * ROOM;
  const { e1x, e2x, ey, ew, eh } = look.eyeLayout;
  const path = AVATAR_PATHS[look.shape];
  const between = (from: number, to: number) => breath.interpolate({ inputRange: [0, 1], outputRange: [from, to] });
  return (
    <View style={{ width: box, height: box, alignItems: 'center', justifyContent: 'center' }}>
      <Animated.View
        style={{
          width: size, height: size, flexShrink: 0,
          transform: [{ translateY: between(0, size * (busy ? -0.024 : -0.012)) }, { scaleX: between(1, busy ? 1.055 : 1.038) }, { scaleY: between(1, busy ? 1.03 : 0.985) }],
        }}
      >
        <Svg width={size} height={size} viewBox="0 0 100 100" fill="none">
          <Defs>
            <ClipPath id={`c${id}`}><Path d={path} /></ClipPath>
            <LinearGradient id={`b${id}`} x1="18%" y1="12%" x2="82%" y2="88%">
              <Stop offset="0" stopColor={look.highlightColor} stopOpacity={0.92} />
              <Stop offset="0.46" stopColor={look.baseColor} />
              <Stop offset="1" stopColor={look.shadowColor} />
            </LinearGradient>
            <RadialGradient id={`h${id}`} cx="34%" cy="28%" r="54%">
              <Stop offset="0" stopColor={look.highlightColor} stopOpacity={0.72} />
              <Stop offset="0.55" stopColor={look.highlightColor} stopOpacity={0.16} />
              <Stop offset="1" stopColor={look.highlightColor} stopOpacity={0} />
            </RadialGradient>
            <RadialGradient id={`l${id}`} cx="72%" cy="74%" r="52%">
              <Stop offset="0" stopColor={look.shadowColor} stopOpacity={0.45} />
              <Stop offset="1" stopColor={look.shadowColor} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Path d={path} fill={`url(#b${id})`} />
          <G clipPath={`url(#c${id})`}>
            <Ellipse cx={38} cy={34} rx={40} ry={34} fill={`url(#h${id})`} opacity={0.75} />
            <Ellipse cx={66} cy={68} rx={42} ry={32} fill={`url(#l${id})`} opacity={0.5} />
            {Object.entries(GRAIN).map(([color, dots]) => dots.map(([cx, cy, r]) => (
              <Circle key={`${cx} ${cy}`} cx={cx} cy={cy} r={r} fill={color} fillOpacity={color === '#FFFFFF' ? 0.11 : 0.09} />
            )))}
            <Path d={path} stroke="#FFFFFF" strokeOpacity={0.22} strokeWidth={3} />
          </G>
        </Svg>
        {[e1x, e2x].map((x) => (
          <Animated.View
            key={x}
            style={{
              position: 'absolute', left: ((x - ew / 2) * size) / 100, top: ((ey - eh / 2) * size) / 100, width: (ew * size) / 100, height: (eh * size) / 100,
              borderRadius: size, backgroundColor: look.eyeColor, transform: [{ scaleY: lids }],
            }}
          />
        ))}
      </Animated.View>
      {dot ? <View style={{ position: 'absolute', right: -1, bottom: 0, width: 11, height: 11, borderRadius: 6, borderWidth: 2, borderColor: C.card, backgroundColor: dot }} /> : null}
    </View>
  );
}
