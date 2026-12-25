import { View } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Path, RadialGradient, Rect, Stop } from 'react-native-svg';
import { useTheme } from '../theme';
import { C } from './ui';

/**
 * Desk's geometric mark (matching `assets/logo.png`) in its architectural rounded-square tile,
 * coloured with Desk's own steel-blue accent family (`#8EA3C4` → `#3E5C9A`) across Obsidian and Paper.
 */
export function DeskMark({ size = 44, tileSize = 72, dimmed }: { size?: number; tileSize?: number; dimmed?: boolean }) {
  const { look } = useTheme();
  const light = look === 'light';
  const colA = light ? '#1F222A' : '#F4F4F7';
  const colB = light ? '#393E4B' : '#CFCFD8';
  const botA = light ? '#8791A6' : '#636876';
  const botB = light ? '#565D6E' : '#2E313B';
  const eye = light ? C.p1 : '#1B1C22';
  const radius = Math.round(tileSize * 0.3);
  const halo = tileSize + 44;

  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={{ width: tileSize, height: tileSize, alignItems: 'center', justifyContent: 'center', opacity: dimmed ? 0.78 : 1 }}
    >
      <View pointerEvents="none" style={{ position: 'absolute', width: halo, height: halo }}>
        <Svg width={halo} height={halo} viewBox="0 0 100 100">
          <Defs>
            <RadialGradient id="deskMarkHalo" cx="50%" cy="50%" rx="44%" ry="44%">
              <Stop offset="0%" stopColor={light ? '#3E5C9A' : '#8EA3C4'} stopOpacity={light ? 0.14 : 0.24} />
              <Stop offset="55%" stopColor={light ? '#3E5C9A' : '#8EA3C4'} stopOpacity={light ? 0.05 : 0.08} />
              <Stop offset="100%" stopColor={light ? '#3E5C9A' : '#8EA3C4'} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Rect width="100" height="100" fill="url(#deskMarkHalo)" />
        </Svg>
      </View>
      <View
        style={{
          width: tileSize,
          height: tileSize,
          borderRadius: radius,
          backgroundColor: C.p1,
          borderWidth: 1,
          borderColor: C.edge,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Svg width={size} height={size} viewBox="0 0 48 48" fill="none">
          <Defs>
            <LinearGradient id="deskMarkLeft" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0%" stopColor={colA} />
              <Stop offset="100%" stopColor={colB} />
            </LinearGradient>
            <LinearGradient id="deskMarkBlue" x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0%" stopColor="#8EA3C4" />
              <Stop offset="55%" stopColor="#5B7DB3" />
              <Stop offset="100%" stopColor="#3E5C9A" />
            </LinearGradient>
            <LinearGradient id="deskMarkSlate" x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0%" stopColor={botA} />
              <Stop offset="100%" stopColor={botB} />
            </LinearGradient>
          </Defs>
          <Rect x={6} y={6} width={15} height={36} rx={3} fill="url(#deskMarkLeft)" />
          <Path d="M24 6h7.5C37.3 6 42 10.7 42 16.5V22H24V6Z" fill="url(#deskMarkBlue)" />
          <Circle cx={32.2} cy={14.2} r={3} fill={eye} />
          <Path d="M24 25h18v5.5C42 36.3 37.3 41 31.5 41H24V25Z" fill="url(#deskMarkSlate)" />
        </Svg>
      </View>
    </View>
  );
}
