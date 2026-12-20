import { StyleSheet, View } from 'react-native';

interface IconProps {
  size?: number;
  color: string;
  strokeWidth?: number;
}

/** Pure React Native geometric icons matching the Lucide SVGs in Telefon.dc.html. */

export function ChevronLeftIcon({ size = 18, color, strokeWidth = 2 }: IconProps) {
  const arm = size * 0.44;
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: arm,
          height: arm,
          borderLeftWidth: strokeWidth,
          borderBottomWidth: strokeWidth,
          borderColor: color,
          transform: [{ translateX: arm * 0.18 }, { rotate: '45deg' }],
        }}
      />
    </View>
  );
}

export function ArrowLeftIcon({ size = 18, color, strokeWidth = 2 }: IconProps) {
  const arm = size * 0.36;
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          position: 'absolute',
          width: size * 0.62,
          height: strokeWidth,
          backgroundColor: color,
          borderRadius: strokeWidth,
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: size * 0.2,
          width: arm,
          height: arm,
          borderLeftWidth: strokeWidth,
          borderBottomWidth: strokeWidth,
          borderColor: color,
          transform: [{ rotate: '45deg' }],
        }}
      />
    </View>
  );
}

export function ChevronRightIcon({ size = 16, color, strokeWidth = 1.9 }: IconProps) {
  const arm = size * 0.38;
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: arm,
          height: arm,
          borderRightWidth: strokeWidth,
          borderTopWidth: strokeWidth,
          borderColor: color,
          transform: [{ translateX: -arm * 0.18 }, { rotate: '45deg' }],
        }}
      />
    </View>
  );
}

export function ChevronDownIcon({ size = 16, color, strokeWidth = 1.9 }: IconProps) {
  const arm = size * 0.38;
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: arm,
          height: arm,
          borderRightWidth: strokeWidth,
          borderBottomWidth: strokeWidth,
          borderColor: color,
          transform: [{ translateY: -arm * 0.18 }, { rotate: '45deg' }],
        }}
      />
    </View>
  );
}

export function PlusIcon({ size = 16, color, strokeWidth = 2 }: IconProps) {
  const len = size * 0.62;
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          position: 'absolute',
          width: len,
          height: strokeWidth,
          backgroundColor: color,
          borderRadius: strokeWidth,
        }}
      />
      <View
        style={{
          position: 'absolute',
          width: strokeWidth,
          height: len,
          backgroundColor: color,
          borderRadius: strokeWidth,
        }}
      />
    </View>
  );
}

export function CloseIcon({ size = 15, color, strokeWidth = 2 }: IconProps) {
  const len = size * 0.68;
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          position: 'absolute',
          width: len,
          height: strokeWidth,
          backgroundColor: color,
          borderRadius: strokeWidth,
          transform: [{ rotate: '45deg' }],
        }}
      />
      <View
        style={{
          position: 'absolute',
          width: len,
          height: strokeWidth,
          backgroundColor: color,
          borderRadius: strokeWidth,
          transform: [{ rotate: '-45deg' }],
        }}
      />
    </View>
  );
}

export function CheckIcon({ size = 16, color, strokeWidth = 2.2 }: IconProps) {
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: size * 0.6,
          height: size * 0.34,
          borderLeftWidth: strokeWidth,
          borderBottomWidth: strokeWidth,
          borderColor: color,
          transform: [{ translateY: -size * 0.08 }, { rotate: '-45deg' }],
        }}
      />
    </View>
  );
}

export function DotsIcon({ size = 18, color }: IconProps) {
  const d = Math.max(3, size * 0.19);
  return (
    <View
      style={{
        width: size,
        height: size,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: size * 0.08,
      }}
    >
      <View style={{ width: d, height: d, borderRadius: d, backgroundColor: color }} />
      <View style={{ width: d, height: d, borderRadius: d, backgroundColor: color }} />
      <View style={{ width: d, height: d, borderRadius: d, backgroundColor: color }} />
    </View>
  );
}

export function BellIcon({ size = 18, color, strokeWidth = 1.7 }: IconProps) {
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: size * 0.56,
          height: size * 0.54,
          borderTopLeftRadius: size * 0.3,
          borderTopRightRadius: size * 0.3,
          borderBottomLeftRadius: size * 0.08,
          borderBottomRightRadius: size * 0.08,
          borderWidth: strokeWidth,
          borderBottomWidth: 0,
          borderColor: color,
          marginTop: -size * 0.08,
        }}
      />
      <View
        style={{
          width: size * 0.74,
          height: strokeWidth,
          backgroundColor: color,
          borderRadius: strokeWidth,
        }}
      />
      <View
        style={{
          width: size * 0.24,
          height: size * 0.14,
          borderBottomLeftRadius: size * 0.14,
          borderBottomRightRadius: size * 0.14,
          borderWidth: strokeWidth,
          borderTopWidth: 0,
          borderColor: color,
        }}
      />
    </View>
  );
}

export function SettingsIcon({ size = 18, color, innerBg }: IconProps & { innerBg: string }) {
  const outer = size * 0.64;
  const toothW = size * 0.16;
  const toothH = size * 0.86;
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      {[0, 45, 90, 135].map((deg) => (
        <View
          key={deg}
          style={{
            position: 'absolute',
            width: toothW,
            height: toothH,
            borderRadius: toothW * 0.4,
            backgroundColor: color,
            transform: [{ rotate: `${deg}deg` }],
          }}
        />
      ))}
      <View
        style={{
          position: 'absolute',
          width: outer,
          height: outer,
          borderRadius: outer,
          backgroundColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          width: size * 0.28,
          height: size * 0.28,
          borderRadius: size * 0.28,
          backgroundColor: innerBg,
        }}
      />
    </View>
  );
}

export function GitBranchIcon({ size = 17, color, strokeWidth = 1.7 }: IconProps) {
  const node = size * 0.24;
  return (
    <View style={{ width: size, height: size }}>
      <View
        style={{
          position: 'absolute',
          left: size * 0.26 - strokeWidth / 2,
          top: size * 0.16,
          width: strokeWidth,
          height: size * 0.56,
          backgroundColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: size * 0.26,
          top: size * 0.34,
          width: size * 0.48,
          height: size * 0.32,
          borderBottomRightRadius: size * 0.24,
          borderRightWidth: strokeWidth,
          borderBottomWidth: strokeWidth,
          borderColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: size * 0.26 - node / 2,
          bottom: size * 0.1,
          width: node,
          height: node,
          borderRadius: node,
          borderWidth: strokeWidth,
          borderColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          right: size * 0.26 - node / 2,
          top: size * 0.12,
          width: node,
          height: node,
          borderRadius: node,
          borderWidth: strokeWidth,
          borderColor: color,
        }}
      />
    </View>
  );
}

export function QrIcon({ size = 16, color, strokeWidth = 1.7 }: IconProps) {
  const box = size * 0.34;
  return (
    <View style={{ width: size, height: size }}>
      <View
        style={{
          position: 'absolute',
          left: 1,
          top: 1,
          width: box,
          height: box,
          borderRadius: 1.5,
          borderWidth: strokeWidth,
          borderColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          right: 1,
          top: 1,
          width: box,
          height: box,
          borderRadius: 1.5,
          borderWidth: strokeWidth,
          borderColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: 1,
          bottom: 1,
          width: box,
          height: box,
          borderRadius: 1.5,
          borderWidth: strokeWidth,
          borderColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          right: size * 0.22,
          bottom: size * 0.22,
          width: size * 0.2,
          height: size * 0.2,
          backgroundColor: color,
          borderRadius: 1,
        }}
      />
      <View
        style={{
          position: 'absolute',
          right: 1,
          bottom: 1,
          width: size * 0.14,
          height: size * 0.14,
          backgroundColor: color,
          borderRadius: 1,
        }}
      />
    </View>
  );
}

export function MonitorIcon({ size = 18, color, strokeWidth = 1.7 }: IconProps) {
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          width: size * 0.88,
          height: size * 0.56,
          borderRadius: 3,
          borderWidth: strokeWidth,
          borderColor: color,
        }}
      />
      <View
        style={{
          width: strokeWidth,
          height: size * 0.18,
          backgroundColor: color,
        }}
      />
      <View
        style={{
          width: size * 0.42,
          height: strokeWidth,
          borderRadius: strokeWidth,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

export function FolderIcon({ size = 15, color, strokeWidth = 1.6 }: IconProps) {
  return (
    <View style={{ width: size, height: size, justifyContent: 'center' }}>
      <View
        style={{
          width: size * 0.4,
          height: size * 0.2,
          borderTopLeftRadius: 2,
          borderTopRightRadius: 2,
          borderWidth: strokeWidth,
          borderBottomWidth: 0,
          borderColor: color,
          marginLeft: 0.5,
        }}
      />
      <View
        style={{
          width: size * 0.9,
          height: size * 0.54,
          borderRadius: 2.5,
          borderTopLeftRadius: 0,
          borderWidth: strokeWidth,
          borderColor: color,
        }}
      />
    </View>
  );
}

export function ShieldIcon({ size = 15, color, strokeWidth = 1.8 }: IconProps) {
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: size * 0.68,
          height: size * 0.78,
          borderTopLeftRadius: 2,
          borderTopRightRadius: 2,
          borderBottomLeftRadius: size * 0.42,
          borderBottomRightRadius: size * 0.42,
          borderWidth: strokeWidth,
          borderColor: color,
        }}
      />
    </View>
  );
}

export function MicIcon({ size = 18, color, strokeWidth = 1.7 }: IconProps) {
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: size * 0.34,
          height: size * 0.52,
          borderRadius: size * 0.2,
          borderWidth: strokeWidth,
          borderColor: color,
          marginBottom: -size * 0.14,
        }}
      />
      <View
        style={{
          width: size * 0.62,
          height: size * 0.3,
          borderBottomLeftRadius: size * 0.31,
          borderBottomRightRadius: size * 0.31,
          borderLeftWidth: strokeWidth,
          borderRightWidth: strokeWidth,
          borderBottomWidth: strokeWidth,
          borderColor: color,
        }}
      />
      <View
        style={{
          width: strokeWidth,
          height: size * 0.16,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

export function ArrowUpIcon({ size = 18, color, strokeWidth = 2 }: IconProps) {
  const arm = size * 0.36;
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          position: 'absolute',
          width: strokeWidth,
          height: size * 0.64,
          backgroundColor: color,
          borderRadius: strokeWidth,
        }}
      />
      <View
        style={{
          position: 'absolute',
          top: size * 0.2,
          width: arm,
          height: arm,
          borderTopWidth: strokeWidth,
          borderLeftWidth: strokeWidth,
          borderColor: color,
          transform: [{ rotate: '45deg' }],
        }}
      />
    </View>
  );
}

export function StopSquareIcon({ size = 14, color }: { size?: number; color: string }) {
  return (
    <View
      style={{
        width: size * 0.68,
        height: size * 0.68,
        borderRadius: 2,
        backgroundColor: color,
      }}
    />
  );
}

export function TerminalChevronIcon({ size = 14, color, strokeWidth = 1.7 }: IconProps) {
  const arm = size * 0.36;
  return (
    <View style={{ width: size, height: size, flexDirection: 'row', alignItems: 'center' }}>
      <View
        style={{
          width: arm,
          height: arm,
          borderRightWidth: strokeWidth,
          borderTopWidth: strokeWidth,
          borderColor: color,
          marginLeft: 1,
          transform: [{ rotate: '45deg' }],
        }}
      />
      <View
        style={{
          width: size * 0.4,
          height: strokeWidth,
          backgroundColor: color,
          marginTop: size * 0.34,
          marginLeft: 1,
          borderRadius: strokeWidth,
        }}
      />
    </View>
  );
}

export function PencilIcon({ size = 14, color, strokeWidth = 1.6 }: IconProps) {
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: size * 0.68,
          height: size * 0.26,
          borderWidth: strokeWidth,
          borderColor: color,
          borderRadius: 1.5,
          transform: [{ rotate: '-45deg' }],
        }}
      />
    </View>
  );
}

export function RefreshIcon({ size = 16, color, strokeWidth = 1.8 }: IconProps) {
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: size * 0.72,
          height: size * 0.72,
          borderRadius: size * 0.72,
          borderWidth: strokeWidth,
          borderColor: color,
          borderTopColor: 'transparent',
          transform: [{ rotate: '-40deg' }],
        }}
      />
      <View
        style={{
          position: 'absolute',
          right: size * 0.14,
          top: size * 0.18,
          width: size * 0.22,
          height: size * 0.22,
          borderTopWidth: strokeWidth,
          borderRightWidth: strokeWidth,
          borderColor: color,
          transform: [{ rotate: '20deg' }],
        }}
      />
    </View>
  );
}

export function CloudIcon({ size = 14, color, strokeWidth = 1.7 }: IconProps) {
  return (
    <View style={{ width: size, height: size * 0.8, justifyContent: 'flex-end', alignItems: 'center' }}>
      <View
        style={{
          position: 'absolute',
          top: 0,
          left: size * 0.2,
          width: size * 0.44,
          height: size * 0.44,
          borderRadius: size * 0.22,
          borderWidth: strokeWidth,
          borderBottomColor: 'transparent',
          borderColor: color,
        }}
      />
      <View
        style={{
          width: size * 0.9,
          height: size * 0.4,
          borderRadius: size * 0.2,
          borderWidth: strokeWidth,
          borderColor: color,
        }}
      />
    </View>
  );
}

export function ClockIcon({ size = 14, color, strokeWidth = 1.7 }: IconProps) {
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: size * 0.86,
          height: size * 0.86,
          borderRadius: size * 0.43,
          borderWidth: strokeWidth,
          borderColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          top: size * 0.24,
          width: strokeWidth,
          height: size * 0.28,
          backgroundColor: color,
          borderRadius: strokeWidth,
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: size * 0.48,
          top: size * 0.48,
          width: size * 0.22,
          height: strokeWidth,
          backgroundColor: color,
          borderRadius: strokeWidth,
        }}
      />
    </View>
  );
}

export function BotStatIcon({ size = 14, color, strokeWidth = 1.6 }: IconProps) {
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          width: strokeWidth,
          height: size * 0.2,
          backgroundColor: color,
        }}
      />
      <View
        style={{
          width: size * 0.78,
          height: size * 0.56,
          borderRadius: 3,
          borderWidth: strokeWidth,
          borderColor: color,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-evenly',
        }}
      >
        <View style={{ width: strokeWidth * 1.1, height: size * 0.16, borderRadius: 1, backgroundColor: color }} />
        <View style={{ width: strokeWidth * 1.1, height: size * 0.16, borderRadius: 1, backgroundColor: color }} />
      </View>
    </View>
  );
}

export function PhoneIcon({ size = 22, color, strokeWidth = 2 }: IconProps) {
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: size * 0.76,
          height: size * 0.36,
          borderBottomLeftRadius: size * 0.26,
          borderBottomRightRadius: size * 0.26,
          borderWidth: strokeWidth,
          borderTopWidth: 0,
          borderColor: color,
          transform: [{ rotate: '40deg' }],
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: size * 0.18,
          top: size * 0.2,
          width: size * 0.2,
          height: size * 0.28,
          borderRadius: 4,
          backgroundColor: color,
          transform: [{ rotate: '40deg' }],
        }}
      />
      <View
        style={{
          position: 'absolute',
          right: size * 0.16,
          bottom: size * 0.2,
          width: size * 0.2,
          height: size * 0.28,
          borderRadius: 4,
          backgroundColor: color,
          transform: [{ rotate: '40deg' }],
        }}
      />
    </View>
  );
}

export function ChatBubbleIcon({ size = 20, color, strokeWidth = 1.8 }: IconProps) {
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: size * 0.82,
          height: size * 0.64,
          borderRadius: size * 0.18,
          borderBottomLeftRadius: 2,
          borderWidth: strokeWidth,
          borderColor: color,
        }}
      />
    </View>
  );
}

export function SpeakerIcon({ size = 20, color, strokeWidth = 1.8 }: IconProps) {
  return (
    <View style={{ width: size, height: size, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 2 }}>
      <View style={{ width: size * 0.16, height: size * 0.3, backgroundColor: color, borderRadius: 1 }} />
      <View
        style={{
          width: 0,
          height: 0,
          borderTopWidth: size * 0.24,
          borderBottomWidth: size * 0.24,
          borderRightWidth: size * 0.24,
          borderTopColor: 'transparent',
          borderBottomColor: 'transparent',
          borderRightColor: color,
        }}
      />
      <View
        style={{
          width: size * 0.22,
          height: size * 0.44,
          borderTopRightRadius: size * 0.2,
          borderBottomRightRadius: size * 0.2,
          borderRightWidth: strokeWidth,
          borderColor: color,
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  center: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
