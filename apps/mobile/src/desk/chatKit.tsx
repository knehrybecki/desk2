import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type StyleProp, type TextProps, type TextStyle, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { FONTS } from '../theme';
import { C, Icon, ICON, MEDIUM, STRONG, themed } from './ui';

/**
 * The pieces of a conversation. It has no frames: what belongs together stands on a surface of another brightness.
 * One scale for everything: spaces 4 8 12 16 24 32, letters 12/16 14/20 16/24 20/28 24/32, corners 4 16 24 28.
 * The rest of the app keeps the pieces from `ui.tsx`.
 */

/** The smallest thing that a finger hits: Material and Apple say different numbers. */
export const TOUCH = Platform.OS === 'ios' ? 44 : 48;
/** A small phone: more of its height may go to a sheet, less to a list in a card. */
export const NARROW = 400;

const SIZES = { xs: [12, 16], sm: [14, 20], md: [16, 24], lg: [20, 28], xl: [24, 32] } as const;

export function Txt({ size = 'md', muted, strong, mono, one, color, style, ...rest }: TextProps & {
  size?: keyof typeof SIZES; muted?: boolean; strong?: boolean; mono?: boolean; one?: boolean; color?: string;
}) {
  const [fontSize, lineHeight] = SIZES[size];
  return (
    <Text
      {...rest} numberOfLines={one ? 1 : rest.numberOfLines}
      style={[{ fontSize, lineHeight, letterSpacing: mono ? -0.28 : size === 'xl' ? -0.48 : size === 'lg' ? -0.2 : 0, fontFamily: mono ? FONTS.mono : FONTS.sans, color: color ?? (muted ? C.muted : C.text) }, strong && STRONG, style]}
    />
  );
}

/** Numbers that change or stand under each other keep one width. */
export const NUMBERS: TextStyle = { fontVariant: ['tabular-nums'] };

export function Tap({ d, label, onPress, size = 24, color, tone, disabled, expanded }: {
  d: string; label: string; onPress: () => void; size?: number; color?: string;
  /** On a surface of its own. */
  tone?: boolean; disabled?: boolean; expanded?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled, expanded }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [s.tap, (tone || pressed) && { backgroundColor: C.p3 }, disabled && { opacity: 0.42 }]}
    >
      <Icon d={d} size={size} color={color ?? (tone ? C.text : C.muted)} fill={d === ICON.stop} />
    </Pressable>
  );
}

/** `main`: the one thing to do in a card. `text`: without a surface, for what is rarely needed. */
export function Act({ label, say, d, kind = 'tone', onPress, disabled, style }: {
  label: string; say?: string; d?: string; kind?: 'main' | 'tone' | 'text'; onPress: () => void; disabled?: boolean; style?: StyleProp<ViewStyle>;
}) {
  const color = kind === 'main' ? C.ink : kind === 'text' ? C.muted : C.text;
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={say ?? label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [s.act, kind === 'text' ? { paddingHorizontal: 12 } : { backgroundColor: kind === 'main' ? C.cta : C.p3 }, { opacity: disabled ? 0.42 : pressed ? 0.8 : 1 }, style]}
    >
      {d ? <Icon d={d} color={color} /> : null}
      <Txt size={kind === 'main' ? 'md' : 'sm'} color={color} style={[{ flexShrink: 1, textAlign: 'center' }, kind === 'text' ? MEDIUM : STRONG]}>{label}</Txt>
    </Pressable>
  );
}

/** Says for a moment that it is done. Nothing gets into the clipboard without this tap. */
export function CopyAct({ label, done, say, icon, text, onCopy }: { label: string; done: string; say?: string; icon?: boolean; text: string; onCopy: (text: string) => Promise<boolean> }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    if (!await onCopy(text)) return;
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2000);
  };
  return <Act kind="text" d={icon ? (copied ? ICON.check : ICON.clipboard) : undefined} label={copied ? done : label} say={copied ? done : say} onPress={() => { void copy(); }} />;
}

/** The one card for work, a request, a question, a limit and changes: a sign, a title, a note, what it is about, and one main button. */
export function Kard({ d, tone, title, note, children, footer }: { d: string; tone: 'waiting' | 'done'; title: string; note?: ReactNode; children?: ReactNode; footer?: ReactNode }) {
  const [color, back] = tone === 'done' ? [C.done, C.doneTint] : [C.waiting, C.waitingTint];
  return (
    <View style={s.card}>
      <View style={[s.cardTop, !note && { alignItems: 'center' }]}>
        <View style={[s.sign, { backgroundColor: back }]}><Icon d={d} size={24} color={color} /></View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Txt strong accessibilityRole="header">{title}</Txt>
          {typeof note === 'string' ? <Txt size="sm" muted style={NUMBERS}>{note}</Txt> : note}
        </View>
      </View>
      {children}
      {footer ? <View style={{ gap: 4 }}>{footer}</View> : null}
    </View>
  );
}

/** "No" and "yes" beside each other; with very large letters one goes under the other. */
export function Pair({ side, main }: { side: Omit<Parameters<typeof Act>[0], 'kind' | 'style'>; main: Omit<Parameters<typeof Act>[0], 'kind' | 'style'> }) {
  const { fontScale } = useWindowDimensions();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      <Act {...side} style={{ flexGrow: 1, flexBasis: 96 * fontScale }} />
      <Act {...main} kind="main" style={{ flexGrow: 2, flexBasis: 160 * fontScale }} />
    </View>
  );
}

/** Rows on one surface, a little apart; only the outer corners are round. */
export const Stack = ({ children }: { children: ReactNode }) => <View style={s.stack}>{children}</View>;

export function Pos({ d, left, title, note, noteColor, mono, right, on, role, onPress, disabled, label }: {
  d?: string; left?: ReactNode; title: string; note?: ReactNode; noteColor?: string; mono?: boolean; right?: ReactNode;
  on?: boolean; role?: 'radio' | 'checkbox'; onPress?: () => void; disabled?: boolean; label?: string;
}) {
  return (
    <Pressable
      accessibilityRole={role ?? (onPress ? 'button' : 'text')} accessibilityLabel={label ?? [title, typeof note === 'string' && note].filter(Boolean).join(', ')} accessibilityState={role ? { checked: !!on } : undefined}
      disabled={disabled || !onPress} onPress={onPress} style={({ pressed }) => [s.pos, on ? { backgroundColor: C.said } : pressed ? { backgroundColor: C.p3 } : null]}
    >
      {left ?? (d ? <Icon d={d} size={24} color={C.muted} /> : null)}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Txt strong mono={mono}>{title}</Txt>
        {typeof note === 'string' ? (note ? <Txt size="sm" color={noteColor ?? (on ? C.text : C.muted)}>{note}</Txt> : null) : note}
      </View>
      {right === undefined && onPress && !role ?<Icon d={ICON.right} color={C.muted} /> : right}
    </Pressable>
  );
}

export function Radio({ on, square }: { on: boolean; square?: boolean }) {
  return <View style={{ width: 20, height: 20, borderRadius: square ? 4 : 12, borderWidth: on ? 6 : 2, borderColor: on ? C.text : C.muted }} />;
}

export function Meter({ percent, full, style }: { percent: number; full?: boolean; style?: StyleProp<ViewStyle> }) {
  const used = Math.min(100, Math.max(0, percent));
  return <View style={[s.meter, style]}><View style={{ height: 4, borderRadius: 4, width: `${used}%`, backgroundColor: full ? C.waiting : C.accent }} /></View>;
}

export const Plus = ({ n, size = 'sm' }: { n: number; size?: 'sm' | 'md' }) => <Txt size={size} color={C.plusText} style={NUMBERS}>{`+${n}`}</Txt>;
export const Minus = ({ n, size = 'sm' }: { n: number; size?: 'sm' | 'md' }) => <Txt size={size} color={C.minusText} style={NUMBERS}>{`−${n}`}</Txt>;

/** The page fades away under the top and above the field, instead of a line. */
export function Fade({ up, height, color, style }: { up?: boolean; height: number; color?: string; style?: StyleProp<ViewStyle> }) {
  const id = up ? 'fadeUp' : 'fadeDown';
  const fill = color ?? C.p0;
  return (
    <View pointerEvents="none" style={[{ position: 'absolute', left: 0, right: 0, height, zIndex: 1 }, style]}>
      <Svg width="100%" height={height}>
        <Defs><LinearGradient id={id} x1="0" y1="0" x2="0" y2="1"><Stop offset="0" stopColor={fill} stopOpacity={up ? 0 : 1} /><Stop offset="1" stopColor={fill} stopOpacity={up ? 1 : 0} /></LinearGradient></Defs>
        <Rect width="100%" height={height} fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

/** From the bottom, over the conversation. It takes a part of the screen; the handle makes it tall. `tall`: at once, for what is read. */
export function LowSheet({ title, note, closeLabel, resizeLabel, tall, onClose, children }: {
  title: string; note?: ReactNode; closeLabel: string; resizeLabel: string; tall?: boolean; onClose: () => void; children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [high, setHigh] = useState(!!tall);
  const most = high ? 0.92 : Math.min(width, height) < NARROW ? 0.72 : 0.6;
  return (
    <Modal transparent animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <Pressable accessibilityRole="button" accessibilityLabel={closeLabel} onPress={onClose} style={{ flex: 1, backgroundColor: C.scrim, marginBottom: -28 }} />
      <View accessibilityViewIsModal style={[s.sheet, { maxHeight: (height - insets.top) * most, paddingLeft: insets.left, paddingRight: insets.right }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={resizeLabel} accessibilityState={{ expanded: high }} onPress={() => setHigh(!high)} style={s.handle}><View style={s.grab} /></Pressable>
        <View style={s.sheetTop}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Txt size="lg" strong accessibilityRole="header">{title}</Txt>
            {typeof note === 'string' ? (note ? <Txt size="sm" muted>{note}</Txt> : null) : note}
          </View>
          <Tap d={ICON.close} label={closeLabel} onPress={onClose} />
        </View>
        <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ gap: 12, paddingHorizontal: 16, paddingBottom: 32 + insets.bottom }}>{children}</ScrollView>
      </View>
    </Modal>
  );
}

const s = themed(() => StyleSheet.create({
  tap: { width: TOUCH, height: TOUCH, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  act: { minHeight: TOUCH, borderRadius: 24, paddingVertical: 4, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  card: { borderRadius: 28, backgroundColor: C.p1, padding: 12, gap: 12 },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingTop: 4, paddingHorizontal: 4 },
  sign: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  stack: { gap: 4, borderRadius: 16, overflow: 'hidden' },
  pos: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 8, paddingHorizontal: 16, borderRadius: 4, backgroundColor: C.p2 },
  meter: { width: 72, height: 4, borderRadius: 4, backgroundColor: C.p3, overflow: 'hidden' },
  sheet: { borderTopLeftRadius: 28, borderTopRightRadius: 28, backgroundColor: C.p1 },
  handle: { alignSelf: 'center', width: 72, height: TOUCH, marginBottom: -24, paddingTop: 12, alignItems: 'center' },
  grab: { width: 32, height: 4, borderRadius: 4, backgroundColor: C.muted },
  sheetTop: { flexDirection: 'row', alignItems: 'center', paddingLeft: 24, paddingRight: 8, paddingBottom: 12 },
}));
