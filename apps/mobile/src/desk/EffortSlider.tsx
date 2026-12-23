import { useMemo, useRef, useState } from 'react';
import { PanResponder, StyleSheet, View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { big, effortAt, effortTier, SLIDER_EDGE } from './logic';
import { C, Icon, ICON, STRONG, T } from './ui';
import type { Words } from './words';

const HEIGHT = 40;
const KNOB = 32;
const NAME = { low: C.muted, mid: C.text, high: C.brand, max: C.waiting };
const FILL = { low: '#4A536B', mid: '#C9CEDA', high: C.brand, max: 'transparent' };

/** The effort of a model, as on the computer. It changes when the finger is lifted, not on the way. */
export function EffortSlider({ w, efforts, value, onPick }: { w: Words; efforts: string[]; value: string; onPick: (effort: string) => void }) {
  const [width, setWidth] = useState(0);
  /** The level under the finger. */
  const [drag, setDrag] = useState<number | null>(null);
  const now = useRef({ width, value, efforts, onPick });
  now.current = { width, value, efforts, onPick };
  const finger = useRef<{ from: number; at: number } | null>(null);
  const pan = useMemo(() => {
    const move = (x: number) => {
      const at = effortAt(x, now.current.width, now.current.efforts.length);
      if (finger.current) finger.current.at = at;
      setDrag(at);
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        finger.current = { from: e.nativeEvent.locationX, at: 0 };
        move(finger.current.from);
      },
      onPanResponderMove: (_, g) => { if (finger.current) move(finger.current.from + g.dx); },
      onPanResponderRelease: () => {
        const level = finger.current && now.current.efforts[finger.current.at];
        finger.current = null;
        setDrag(null);
        if (level && level !== now.current.value) now.current.onPick(level);
      },
      onPanResponderTerminate: () => { finger.current = null; setDrag(null); },
    });
  }, []);

  // -1: the computer did not say which effort is on.
  const at = drag ?? efforts.indexOf(value);
  const level = efforts[at] ?? '';
  const tier = effortTier(level, efforts);
  const name = level ? big(w.effort[level] ?? level) : w.choose;
  const last = efforts.length - 1;
  const spot = (i: number) => SLIDER_EDGE + (last > 0 ? (Math.max(0, width - 2 * SLIDER_EDGE) * i) / last : 0);
  const step = (by: number) => {
    const next = efforts[Math.max(0, Math.min(last, at + by))];
    if (next && next !== value) onPick(next);
  };
  return (
    <View style={{ gap: 10 }}>
      <View style={{ paddingHorizontal: 4 }}>
        {/* The name of the level has a line without the note, which would wrap and move the slider under the finger. */}
        <View style={s.top}>
          <T look="sm" bold style={{ flex: 1 }}>{w.effortRow}</T>
          {tier === 'max' ? <Icon d={ICON.flame} size={18} width={2} color="#FF7A18" /> : null}
          <T color={NAME[tier]} style={STRONG}>{name}</T>
        </View>
        <T look="xs" muted>{w.effortNote}</T>
      </View>
      <View
        accessible accessibilityRole="adjustable" accessibilityLabel={w.pickEffort} accessibilityValue={{ text: name }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]} onAccessibilityAction={(e) => step(e.nativeEvent.actionName === 'increment' ? 1 : -1)}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={[s.track, { borderColor: tier === 'max' ? 'rgba(255,122,68,0.55)' : tier === 'high' ? 'rgba(143,193,255,0.42)' : C.edge }]} {...pan.panHandlers}
      >
        {/* The place of the finger is read from the track, so nothing in it may take the touch. */}
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          {at >= 0 && width ? (
            <View style={[s.fill, { width: spot(at) + KNOB / 2, backgroundColor: FILL[tier] }]}>
              {tier === 'max' ? (
                // In points: with "100%" Android keeps the picture at the width that it had first.
                <Svg width={spot(at) + KNOB / 2} height={HEIGHT}>
                  <Defs>
                    <LinearGradient id="effort" x1="0" y1="0" x2="1" y2="0">
                      <Stop offset="0" stopColor="#FF7A18" /><Stop offset="0.35" stopColor="#FF3D71" /><Stop offset="0.7" stopColor="#A855F7" /><Stop offset="1" stopColor="#38BDF8" />
                    </LinearGradient>
                  </Defs>
                  <Rect width={spot(at) + KNOB / 2} height={HEIGHT} fill="url(#effort)" />
                </Svg>
              ) : null}
            </View>
          ) : null}
          {width ? efforts.map((e, i) => (i === at ? null : <View key={e} style={[s.dot, { left: spot(i) - 3, backgroundColor: i < at ? 'rgba(10,14,26,0.5)' : C.muted }]} />)) : null}
          {at >= 0 && width ? <View style={[s.knob, { left: spot(at) - KNOB / 2 }]} /> : null}
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  track: { height: HEIGHT, borderRadius: HEIGHT / 2, backgroundColor: C.bg, borderWidth: 1, overflow: 'hidden' },
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0, borderTopRightRadius: KNOB / 2, borderBottomRightRadius: KNOB / 2, overflow: 'hidden' },
  dot: { position: 'absolute', top: HEIGHT / 2 - 4, width: 6, height: 6, borderRadius: 3 },
  knob: { position: 'absolute', top: (HEIGHT - KNOB) / 2 - 1, width: KNOB, height: KNOB, borderRadius: KNOB / 2, backgroundColor: C.text, borderWidth: 3, borderColor: C.bg },
});
