import { useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import { RADII, useTheme } from '../theme';

interface QrRect {
  x: number;
  y: number;
  w: number;
  h: number;
  bg?: boolean;
}

/** Exact 21x21 QR rectangles from Telefon.dc.html. */
const QR_RECTS: QrRect[] = [
  { x: 0, y: 0, w: 7, h: 7 },
  { x: 1, y: 1, w: 5, h: 5, bg: true },
  { x: 2, y: 2, w: 3, h: 3 },
  { x: 14, y: 0, w: 7, h: 7 },
  { x: 15, y: 1, w: 5, h: 5, bg: true },
  { x: 16, y: 2, w: 3, h: 3 },
  { x: 0, y: 14, w: 7, h: 7 },
  { x: 1, y: 15, w: 5, h: 5, bg: true },
  { x: 2, y: 16, w: 3, h: 3 },
  { x: 9, y: 0, w: 1, h: 2 },
  { x: 11, y: 1, w: 2, h: 2 },
  { x: 9, y: 4, w: 2, h: 2 },
  { x: 12, y: 4, w: 1, h: 3 },
  { x: 8, y: 8, w: 2, h: 2 },
  { x: 11, y: 8, w: 2, h: 1 },
  { x: 15, y: 9, w: 2, h: 2 },
  { x: 18, y: 8, w: 3, h: 2 },
  { x: 0, y: 9, w: 2, h: 2 },
  { x: 3, y: 8, w: 2, h: 2 },
  { x: 6, y: 10, w: 2, h: 2 },
  { x: 9, y: 11, w: 2, h: 3 },
  { x: 12, y: 11, w: 3, h: 2 },
  { x: 16, y: 12, w: 2, h: 2 },
  { x: 19, y: 11, w: 2, h: 3 },
  { x: 8, y: 15, w: 2, h: 2 },
  { x: 11, y: 15, w: 2, h: 3 },
  { x: 14, y: 14, w: 3, h: 3 },
  { x: 18, y: 16, w: 3, h: 2 },
  { x: 9, y: 19, w: 3, h: 2 },
  { x: 14, y: 19, w: 2, h: 2 },
  { x: 18, y: 19, w: 3, h: 2 },
];

const MATRIX_PX = 126;
const CELL = MATRIX_PX / 21;

export function QrMatrix() {
  const { theme, reducedMotion } = useTheme();
  const [scanY] = useState(() => new Animated.Value(-54));

  useEffect(() => {
    if (reducedMotion) return;
    scanY.setValue(-54);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(scanY, {
          toValue: 54,
          duration: 1300,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(scanY, {
          toValue: -54,
          duration: 1300,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [reducedMotion, scanY]);

  const cornerColor = theme.fgMuted;

  return (
    <View style={styles.wrap}>
      {/* Four corner reticle brackets */}
      <View
        style={[
          styles.corner,
          styles.cornerTL,
          { borderTopColor: cornerColor, borderLeftColor: cornerColor },
        ]}
      />
      <View
        style={[
          styles.corner,
          styles.cornerTR,
          { borderTopColor: cornerColor, borderRightColor: cornerColor },
        ]}
      />
      <View
        style={[
          styles.corner,
          styles.cornerBL,
          { borderBottomColor: cornerColor, borderLeftColor: cornerColor },
        ]}
      />
      <View
        style={[
          styles.corner,
          styles.cornerBR,
          { borderBottomColor: cornerColor, borderRightColor: cornerColor },
        ]}
      />

      <View
        style={[
          styles.box,
          {
            backgroundColor: theme.qrBg,
            borderColor: theme.isLight ? theme.hairlineStrong : 'transparent',
            borderWidth: theme.isLight ? 1 : 0,
          },
        ]}
      >
        <View style={{ width: MATRIX_PX, height: MATRIX_PX, position: 'relative' }}>
          {QR_RECTS.map((r, i) => (
            <View
              key={i}
              style={{
                position: 'absolute',
                left: r.x * CELL,
                top: r.y * CELL,
                width: r.w * CELL,
                height: r.h * CELL,
                backgroundColor: r.bg ? theme.qrBg : theme.qrFg,
                borderRadius: r.w === 7 ? 2 : 0,
              }}
            />
          ))}
        </View>
        {!reducedMotion ? (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.scanLine,
              {
                backgroundColor: theme.emerald,
                transform: [{ translateY: scanY }],
              },
            ]}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    width: 196,
    height: 196,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  corner: {
    position: 'absolute',
    width: 30,
    height: 30,
  },
  cornerTL: {
    top: 8,
    left: 8,
    borderTopWidth: 2.5,
    borderLeftWidth: 2.5,
    borderTopLeftRadius: 6,
  },
  cornerTR: {
    top: 8,
    right: 8,
    borderTopWidth: 2.5,
    borderRightWidth: 2.5,
    borderTopRightRadius: 6,
  },
  cornerBL: {
    bottom: 8,
    left: 8,
    borderBottomWidth: 2.5,
    borderLeftWidth: 2.5,
    borderBottomLeftRadius: 6,
  },
  cornerBR: {
    bottom: 8,
    right: 8,
    borderBottomWidth: 2.5,
    borderRightWidth: 2.5,
    borderBottomRightRadius: 6,
  },
  box: {
    width: 152,
    height: 152,
    borderRadius: RADII.xl,
    padding: 12,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    position: 'relative',
  },
  scanLine: {
    position: 'absolute',
    left: 8,
    right: 8,
    top: '50%',
    height: 2,
    borderRadius: 1,
    opacity: 0.9,
  },
});
