import type { ReactNode } from 'react';
import {
  KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View,
  type StyleProp, type TextProps, type TextStyle, type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { FONTS } from '../theme';

/**
 * The night blue of Desk and the light of its logo. The light (`brand`, `Glow`) marks what the user does: calls, sends, chooses.
 * Every other colour means a state.
 */
export const C = {
  bg: '#0B0D14', card: '#131722', raised: '#1A1F2D', button: '#222839', round: '#252C3F', field: '#151A26',
  text: '#F4F5F7', muted: '#A3AABC', line: 'rgba(160,180,255,0.11)', edge: 'rgba(165,185,255,0.22)',
  brand: '#8FC1FF', ink: '#0A0E1A', mine: '#28386F', tint: 'rgba(120,165,255,0.16)',
  waiting: '#F0B45B', done: '#8CCBA8', minus: '#E59A92', online: '#5BB98C', on: '#3E8E68', chosen: '#4C69D6', off: '#363D52',
  badge: '#C7362F', terminal: '#070910',
};

export const ICON = {
  back: Platform.OS === 'ios' ? 'M15 5l-7 7 7 7' : 'M20 12H5M11 6l-6 6 6 6',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM16.2 16.2 20 20',
  plus: 'M12 5v14M5 12h14',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  right: 'M9 6l6 6-6 6',
  down: 'M6 9l6 6 6-6',
  up: 'M12 19V5M6 11l6-6 6 6',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  close: 'M6 6l12 12M18 6 6 18',
  stop: 'M8 8h8v8H8Z',
  mic: 'M12 4a2.5 2.5 0 0 0-2.5 2.5v5a2.5 2.5 0 0 0 5 0v-5A2.5 2.5 0 0 0 12 4ZM6 11.5a6 6 0 0 0 12 0M12 17.5V21',
  phone: 'M6.5 4h3l1.5 4-2 1.5a11 11 0 0 0 5.5 5.5l1.5-2 4 1.5v3a2 2 0 0 1-2.2 2A16 16 0 0 1 4.5 6.2 2 2 0 0 1 6.5 4Z',
  enter: 'M20 6v6H5M10 7l-5 5 5 5',
  full: 'M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5',
  sessions: 'M4 6h16v10H9l-5 4Z',
  bots: 'M5 9h14v10H5ZM12 9V5M9 13v2M15 13v2',
  computer: 'M4 5h16v11H4ZM9 20h6M12 16v4',
  usage: 'M5 20v-7M12 20V5M19 20v-10',
  menu: 'M5 7h14M5 12h14M5 17h14',
  sun: 'M12 4v2M12 18v2M4 12h2M18 12h2M6.3 6.3l1.4 1.4M16.3 16.3l1.4 1.4M17.7 6.3l-1.4 1.4M7.7 16.3l-1.4 1.4M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  lock: 'M6 11h12v9H6ZM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  unlock: 'M6 11h12v9H6ZM8.5 11V8a3.5 3.5 0 0 1 6.8-1.2',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z',
  folder: 'M4 6h6l2 2h8v11H4Z',
  file: 'M7 3h7l4 4v14H7ZM14 3v4h4',
  terminal: 'M4 5h16v14H4ZM8 10l2.5 2L8 14M13 15h3',
  clipboard: 'M8 5H6v15h12V5h-2M9 3h6v4H9Z',
  branch: 'M7 4v11M7 15a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5ZM17 4a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5ZM17 9c0 4-4 4-10 6',
  dot: 'M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9ZM12 8.5l3 1.75v3.5L12 15.5l-3-1.75v-3.5Z',
  team: 'M9 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM3.5 19a5.5 5.5 0 0 1 11 0M16 5.5a3 3 0 0 1 0 5.5M17 14a5 5 0 0 1 3.5 5',
  flame: 'M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5s3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5Z',
  spark: 'M11 4c.8 4.2 2.8 6.2 7 7-4.2.8-6.2 2.8-7 7-.8-4.2-2.8-6.2-7-7 4.2-.8 6.2-2.8 7-7ZM19 3v4M17 5h4',
  under: 'M7 5v7a3 3 0 0 0 3 3h8M14.5 11.5 18 15l-3.5 3.5',
  templates: 'M4 4h7v7H4ZM13 4h7v7h-7ZM4 13h7v7H4ZM13 13h7v7h-7Z',
};

const MARKS: Record<string, [string, string]> = {
  claude: ['M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4', '#D97757'],
  codex: ['M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9ZM12 8.5l3 1.75v3.5L12 15.5l-3-1.75v-3.5Z', '#F4F4F5'],
  gemini: ['M12 3c1 5 4 8 9 9-5 1-8 4-9 9-1-5-4-8-9-9 5-1 8-4 9-9Z', '#8AB4F8'],
};
MARKS.agy = MARKS.gemini;
MARKS.antigravity = MARKS.gemini;
MARKS.dot = MARKS.codex;
const PROMPT: [string, string] = ['M5 7l5 5-5 5M12 17h7', '#A1A1AA'];

export function Icon({ d, size = 22, color = C.text, width = 1.8 }: { d: string; size?: number; color?: string; width?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d={d} stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

/** The light of the logo, behind the content of the view that it lies in. */
export function Glow({ radius }: { radius: number }) {
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: radius, overflow: 'hidden' }]}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="desk" x1="0" y1="0" x2="1" y2="1"><Stop offset="0" stopColor="#6BDCFA" /><Stop offset="1" stopColor="#9C9BFF" /></LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#desk)" />
      </Svg>
    </View>
  );
}

/** The dot of the logo. */
export function Dot({ size, off }: { size: number; off?: boolean }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: C.off }}>
      {off ? null : <Glow radius={size / 2} />}
      <View style={{ width: size * 0.3, height: size * 0.3, borderRadius: size * 0.15, backgroundColor: C.bg }} />
    </View>
  );
}

export function AgentIcon({ agent, size = 15 }: { agent: string; size?: number }) {
  const [d, color] = MARKS[agent] ?? PROMPT;
  return <Icon d={d} size={size} color={color} width={2.2} />;
}

const CROWN = 'M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294ZM5 21h14';

/** Manager mode: this one gives work to others. */
export function Crown({ size = 14 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d={CROWN} fill={C.waiting} stroke={C.waiting} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function Mark({ agent, crown }: { agent: string; crown?: boolean }) {
  return (
    <View style={s.mark}>
      <AgentIcon agent={agent} />
      {crown ? <View style={s.crown}><Crown /></View> : null}
    </View>
  );
}

/** Android's own font has no 600 and shows it as regular text; its 500 is a family of its own. */
export const STRONG: TextStyle = { fontWeight: Platform.OS === 'android' ? '700' : '600' };
export const MEDIUM: TextStyle = Platform.OS === 'android' ? { fontFamily: 'sans-serif-medium' } : { fontWeight: '500' };

type Look = 'body' | 'sm' | 'xs' | 'h1' | 'h2' | 'big';
const LOOKS: Record<Look, TextStyle> = {
  body: { fontSize: 16, lineHeight: 22 },
  sm: { fontSize: 14, lineHeight: 20 },
  xs: { fontSize: 13, lineHeight: 18 },
  h1: { fontSize: 26, lineHeight: 32, fontWeight: '700', letterSpacing: -0.5 },
  h2: { fontSize: 20, lineHeight: 26, ...STRONG },
  big: { fontSize: 28, lineHeight: 34, fontWeight: '700', letterSpacing: -0.55 },
};

export function T({ look = 'body', muted, bold, mono, one, color, style, ...rest }: TextProps & {
  look?: Look; muted?: boolean; bold?: boolean; mono?: boolean; one?: boolean; color?: string;
}) {
  return (
    <Text
      {...rest}
      numberOfLines={one ? 1 : rest.numberOfLines}
      style={[
        { color: color ?? (muted ? C.muted : C.text), fontFamily: mono ? FONTS.mono : FONTS.sans },
        LOOKS[look],
        bold && STRONG,
        style,
      ]}
    />
  );
}

/** 44 px, only an icon. */
export function IconButton({ d, label, onPress, width, size, children }: {
  d?: string; label: string; onPress: () => void; width?: number; size?: number; children?: ReactNode;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [s.icon, pressed && s.pressed]}>
      {children ?? <Icon d={d ?? ''} width={width} size={size} />}
    </Pressable>
  );
}

/** 38 px and round: the buttons of the composer. */
export function Round({ d, label, onPress, light, plain, disabled, width }: {
  d: string; label: string; onPress?: () => void; light?: boolean; plain?: boolean; disabled?: boolean; width?: number;
}) {
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress} hitSlop={4}
      style={({ pressed }) => [
        s.round,
        { backgroundColor: light || plain ? 'transparent' : C.round, opacity: disabled ? 0.4 : pressed ? 0.7 : 1 },
      ]}
    >
      {light ? <Glow radius={19} /> : null}
      <Icon d={d} size={20} width={width ?? (light ? 2.2 : 2)} color={light ? C.ink : C.text} />
    </Pressable>
  );
}

/** The one big thing to do on a screen: to call, to send. `quiet`: without the light, to stop. */
export function Action({ d, label, onPress, disabled, quiet, size = 52 }: {
  d: string; label: string; onPress: () => void; disabled?: boolean; quiet?: boolean; size?: number;
}) {
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [s.round, { width: size, height: size, borderRadius: size / 2, backgroundColor: quiet ? C.off : 'transparent', opacity: disabled ? 0.4 : pressed ? 0.8 : 1 }]}
    >
      {quiet ? null : <Glow radius={size / 2} />}
      <Icon d={d} size={24} width={2.1} color={quiet ? C.text : C.ink} />
    </Pressable>
  );
}

export function Button({ label, onPress, kind, disabled, style }: {
  label: string; onPress: () => void; kind?: 'main' | 'line' | 'soft'; disabled?: boolean; style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [
        s.button,
        kind === 'main' && { backgroundColor: 'transparent' },
        kind === 'line' && { backgroundColor: 'transparent', borderWidth: 1, borderColor: C.edge },
        kind === 'soft' && { backgroundColor: C.off },
        { opacity: disabled ? 0.4 : pressed ? 0.8 : 1 },
        style,
      ]}
    >
      {kind === 'main' ? <Glow radius={24} /> : null}
      <T bold color={kind === 'main' ? C.ink : C.text}>{label}</T>
    </Pressable>
  );
}

/** A row of a list: something on the left, one or two lines, something on the right. */
export function Row({ left, title, note, noteColor, bold, right, onPress, onLongPress, min = 64, label, indent }: {
  left?: ReactNode; title: string; note?: string; noteColor?: string; bold?: boolean; right?: ReactNode;
  /** `true`: under the name of a branch. A number: that far from the edge. */
  indent?: boolean | number;
  onPress?: () => void; onLongPress?: () => void; min?: number; label?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={label ?? [title, note].filter(Boolean).join(', ')}
      disabled={!onPress} onPress={onPress} onLongPress={onLongPress}
      style={({ pressed }) => [s.row, { minHeight: min }, !!indent && { paddingLeft: indent === true ? 36 : indent }, pressed && s.pressed]}
    >
      {left}
      <View style={s.rowText}>
        <T one bold={bold}>{title}</T>
        {note ? <T look="sm" one color={noteColor ?? C.muted}>{note}</T> : null}
      </View>
      {right}
    </Pressable>
  );
}

export function SwitchRow({ left, title, note, on, onChange, disabled }: {
  left?: ReactNode; title: string; note?: string; on: boolean; onChange: () => void; disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="switch" accessibilityLabel={title} accessibilityHint={note} accessibilityState={{ checked: on, disabled: !!disabled }}
      disabled={disabled} onPress={onChange} style={[s.row, disabled && { opacity: 0.5 }]}
    >
      {left}
      <View style={s.rowText}>
        <T>{title}</T>
        {note ? <T look="xs" muted>{note}</T> : null}
      </View>
      <View style={[s.switch, { backgroundColor: on ? C.chosen : C.off, justifyContent: on ? 'flex-end' : 'flex-start' }]}><View style={s.knob} /></View>
    </Pressable>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[s.card, style]}>{children}</View>;
}

export function Section({ name, count }: { name: string; count?: number }) {
  return (
    <View accessibilityRole="header" style={s.section}>
      <T look="sm" muted bold>{name}</T>
      {count === undefined ? null : <T look="sm" muted>{String(count)}</T>}
    </View>
  );
}

/** The page under the status bar. `bottom` keeps the system bar free where there are no tabs. */
export function Page({ children, bottom, color }: { children: ReactNode; bottom?: boolean; color?: string }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: color ?? C.bg, paddingTop: insets.top, paddingBottom: bottom ? insets.bottom : 0, paddingLeft: insets.left, paddingRight: insets.right }}>
      {children}
    </View>
  );
}

/** 56 px on top: a big title of a tab, or a way back and a small title in the middle. */
export function Top({ title, onBack, backLabel, middle, children }: {
  title?: string; onBack?: () => void; backLabel?: string; middle?: ReactNode; children?: ReactNode;
}) {
  return (
    <View style={s.top}>
      {onBack ? <IconButton d={ICON.back} size={24} width={2} label={backLabel ?? ''} onPress={onBack} /> : null}
      {middle ?? (
        <View style={{ flex: 1, paddingLeft: 8 }}>
          {title ? <T accessibilityRole="header" look={onBack ? 'h2' : 'h1'} one>{title}</T> : null}
        </View>
      )}
      {children}
    </View>
  );
}

export function Empty({ text }: { text: string }) {
  return <T muted style={{ padding: 24, textAlign: 'center' }}>{text}</T>;
}

/** One of a few values shown side by side. The chosen one is light. */
export function Choice({ label, say, on, onPress, left, tight, style }: {
  label: string;
  /** Several in one row: smaller letters, which shrink before they are cut. */
  tight?: boolean;
  /** The whole name, when `label` is a short one. */
  say?: string; on: boolean; onPress: () => void; left?: ReactNode; style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      accessibilityRole="radio" accessibilityLabel={say ?? label} accessibilityState={{ checked: on }} onPress={onPress}
      style={({ pressed }) => [s.choice, { backgroundColor: on ? C.brand : C.button, opacity: pressed ? 0.7 : 1 }, style]}
    >
      {left}
      <T one adjustsFontSizeToFit={tight} minimumFontScale={0.8} color={on ? C.ink : C.text} style={{ fontSize: tight ? 13 : 15, ...MEDIUM }}>{label}</T>
    </Pressable>
  );
}

/** `action` stands next to the title; `footer` stays under what scrolls. */
export function Sheet({ title, onClose, closeLabel, action, footer, children }: {
  title: string; onClose: () => void; closeLabel: string; action?: ReactNode; footer?: ReactNode; children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal transparent animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={closeLabel} onPress={onClose} style={s.shade} />
        <View accessibilityViewIsModal style={[s.sheet, { paddingLeft: insets.left, paddingRight: insets.right }]}>
          <View style={s.grab} />
          <View style={s.sheetTop}>
            <T accessibilityRole="header" look="h2" one style={{ flex: 1, paddingTop: 4, paddingBottom: 10 }}>{title}</T>
            {action}
          </View>
          <ScrollView style={{ flexGrow: 0 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: footer ? 12 : 20 + insets.bottom }}>{children}</ScrollView>
          {footer ? <View style={[s.sheetEnd, { paddingBottom: 16 + insets.bottom }]}>{footer}</View> : null}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const s = StyleSheet.create({
  mark: { width: 24, height: 24, borderRadius: 7, alignItems: 'center', justifyContent: 'center', backgroundColor: C.raised },
  crown: { position: 'absolute', top: -10, left: 5 },
  icon: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  round: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  pressed: { backgroundColor: 'rgba(150,175,255,0.08)' },
  button: { minHeight: 48, borderRadius: 24, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: C.button },
  row: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 16 },
  rowText: { flex: 1, minWidth: 0, gap: 1 },
  switch: { width: 48, height: 28, borderRadius: 14, padding: 3, flexDirection: 'row' },
  knob: { width: 22, height: 22, borderRadius: 11, backgroundColor: C.text },
  card: { marginHorizontal: 16, borderRadius: 20, backgroundColor: C.card, borderWidth: 1, borderColor: C.line, overflow: 'hidden' },
  section: { flexDirection: 'row', justifyContent: 'space-between', paddingTop: 18, paddingHorizontal: 16, paddingBottom: 6 },
  top: { height: 56, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8 },
  shade: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)' },
  sheet: { maxHeight: '88%', marginTop: -28, borderTopLeftRadius: 28, borderTopRightRadius: 28, backgroundColor: C.card, paddingTop: 10 },
  sheetTop: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20 },
  sheetEnd: { borderTopWidth: 1, borderTopColor: C.line, paddingHorizontal: 16, paddingTop: 12, gap: 10 },
  choice: { minHeight: 44, borderRadius: 14, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  grab: { width: 36, height: 4, borderRadius: 2, backgroundColor: C.off, alignSelf: 'center', marginBottom: 10 },
});
