import { StyleSheet } from 'react-native';
import Svg, { Rect } from 'react-native-svg';
import { C } from '../desk/ui';

/** The part of a screen that `DrawnScreen` fills, in points, for the pointer to move on. */
export const DRAWN = { w: 1440, h: 900 };

/** A drawing of Desk on a computer: x, y, width, height and how round it is. */
export function DrawnScreen() {
  const rows = (color: string, all: [number, number, number, number, number][]) => all.map(([x, y, width, height, r]) => <Rect key={`${x} ${y}`} x={x} y={y} width={width} height={height} rx={r} fill={color} />);
  return (
    <Svg style={StyleSheet.absoluteFill} width="100%" height="100%" viewBox="0 0 320 200" preserveAspectRatio="none">
      {rows(C.stage, [[0, 0, 320, 200, 0]])}
      {rows(C.bg, [[0, 0, 82, 200, 0]])}
      {rows(C.subtle, [[5, 20, 6, 6, 1.5], [5, 32, 6, 6, 1.5], [5, 44, 6, 6, 1.5], [24, 32, 40, 3, 1.5], [28, 44, 42, 3, 1.5], [28, 56, 34, 3, 1.5], [28, 80, 44, 3, 1.5]])}
      {rows(C.raised, [[22, 64, 56, 12, 3], [200, 28, 104, 16, 5], [180, 96, 124, 22, 5], [94, 160, 214, 28, 6]])}
      {rows(C.text, [[22, 12, 24, 6, 2]])}
      {rows(C.muted, [[96, 58, 150, 3, 1.5], [96, 66, 120, 3, 1.5], [96, 130, 160, 3, 1.5], [96, 138, 96, 3, 1.5]])}
    </Svg>
  );
}
