import { Children, createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  Animated, Easing, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
  type AccessibilityActionEvent, type AccessibilityActionInfo, type PressableProps, type StyleProp, type TextProps, type TextStyle, type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Defs, G, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { FONTS, MOTION, useTheme } from '../theme';
import { C, themed } from './colors';
import { ICON } from './icons';

export { C, TERMINAL, themed } from './colors';
export { ICON } from './icons';

/** The smallest thing that a finger hits: Material and Apple say different numbers. */
export const TOUCH = Platform.OS === 'ios' ? 44 : 48;
/** A small phone: more of its height may go to a sheet, less to a list in a card. */
export const NARROW = 400;

const Moving = Animated.createAnimatedComponent?.(Pressable) ?? Pressable;

/** A button that answers the finger: it gets a little smaller, for 140 ms. A wide row answers with its surface instead. */
export function Press({ look, onPressIn, onPressOut, ...rest }: Omit<PressableProps, 'style'> & { look: (pressed: boolean) => StyleProp<ViewStyle> }) {
  const { reducedMotion } = useTheme();
  const [pressed, setPressed] = useState(false);
  const [size] = useState(() => new Animated.Value(1));
  const to = (toValue: number) => { if (!reducedMotion) Animated.timing(size, { toValue, duration: MOTION.fast, easing: MOTION.easeOut, useNativeDriver: true }).start(); };
  return (
    <Moving
      {...rest} style={[look(pressed), { transform: [{ scale: size }] }]}
      onPressIn={(e) => { setPressed(true); to(0.97); onPressIn?.(e); }} onPressOut={(e) => { setPressed(false); to(1); onPressOut?.(e); }}
    />
  );
}

export function Icon({ d, size = 20, color = C.text, width = 1.75, fill }: { d: string; size?: number; color?: string; width?: number; fill?: boolean }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d={d} stroke={color} strokeWidth={d === ICON.more ? 2.6 : width} strokeLinecap="round" strokeLinejoin="round" fill={fill ? color : 'none'} />
    </Svg>
  );
}

/** 0 to 1 again and again; still where the phone asks for less movement or sits in the background. */
function useLoop(duration: number): Animated.Value {
  const { reducedMotion, appActive = true } = useTheme();
  const [value] = useState(() => new Animated.Value(0));
  const runs = !reducedMotion && appActive;
  useEffect(() => {
    if (!runs) return;
    const loop = Animated.loop(Animated.timing(value, { toValue: 1, duration, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => { loop.stop(); value.setValue(0); };
  }, [duration, runs, value]);
  return value;
}

/** For something short: a page that loads, an answer that comes. A list of sessions has none, it uses `StateIcon`. */
export function Spinner({ size = 18, color }: { size?: number; color?: string }) {
  const turn = useLoop(1100);
  return (
    <Animated.View style={{ width: size, height: size, transform: [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }}>
      <Icon d={ICON.spin} size={size} color={color ?? C.muted} />
    </Animated.View>
  );
}

const RAYS = Array.from({ length: 12 }, (_, i) => {
  const [turn, end] = [(i * Math.PI) / 6, i % 2 ? 7.6 : 9.6];
  return `M12 12L${(12 + Math.sin(turn) * end).toFixed(2)} ${(12 - Math.cos(turn) * end).toFixed(2)}`;
}).join('');

const VIBE = [
  ['#FFD800', 'M2 3h4v4H2zM18 3h4v4h-4z'], ['#FFAF00', 'M2 7h8v3.5H2zM14 7h8v3.5h-8z'], ['#FF8205', 'M2 10.5h20V14H2z'],
  ['#FA500F', 'M2 14h4v3.5H2zM10 14h4v3.5h-4zM18 14h4v3.5h-4z'], ['#E10500', 'M2 17.5h4V21H2zM18 17.5h4V21h-4z'],
];

/** The sign of an agent, the same as on the computer (`AgentAvatar`). */
export function AgentIcon({ agent, size = 17 }: { agent: string; size?: number }) {
  const line = { stroke: C.text, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
  const shine = (id: string, stops: [string, string][], d: string) => (
    <>
      <Defs><LinearGradient id={id} x1="0" y1="0" x2="1" y2="1">{stops.map(([offset, color]) => <Stop key={offset} offset={offset} stopColor={color} />)}</LinearGradient></Defs>
      <Path d={d} fill={`url(#${id})`} />
    </>
  );
  const sign = () => {
    switch (agent) {
      case 'claude': return <Path d={RAYS} stroke="#D97757" strokeWidth={2.2} strokeLinecap="round" />;
      case 'codex': case 'dot': return [0, 60, 120, 180, 240, 300].map((turn) => (
        <G key={turn} rotation={turn} origin="12, 12"><Rect x={8.6} y={2.6} width={6.8} height={12.4} rx={3.4} stroke={C.text} strokeWidth={1.55} /></G>
      ));
      case 'gemini': return shine('gemini', [['0', '#4F8CF7'], ['0.6', '#9B72F2'], ['1', '#D96570']], 'M12 1.5C12.6 7 17 11.4 22.5 12 17 12.6 12.6 17 12 22.5 11.4 17 7 12.6 1.5 12 7 11.4 11.4 7 12 1.5Z');
      case 'agy': case 'antigravity': return shine('agy', [['0', '#38BDF8'], ['0.55', '#818CF8'], ['1', '#34D399']], 'M5.5 19.5C8 14.5 10 5 12 5C14 5 16 14.5 18.5 19.5C16.2 16.8 14.2 15.2 12 15.2C9.8 15.2 7.8 16.8 5.5 19.5Z');
      case 'grok': return <Path {...line} strokeWidth={2.1} d="M17.5 6.2A8 8 0 1 0 19.6 15M5 19 19.5 4.5" />;
      case 'mistral': case 'mistral-vibe': case 'vibe': return VIBE.map(([fill, d]) => <Path key={fill} fill={fill} d={d} />);
      case 'opencode': return <><Rect x={4} y={4} width={16} height={16} rx={2.5} stroke={C.text} strokeWidth={2} /><Rect x={9} y={9} width={6} height={6} rx={0.8} fill={C.text} /></>;
      case 'auto': return <>{shine('auto', [['0', '#60A5FA'], ['0.55', '#A78BFA'], ['1', '#F472B6']], 'M12 2.5C12.5 7.4 16.6 11.5 21.5 12 16.6 12.5 12.5 16.6 12 21.5 11.5 16.6 7.4 12.5 2.5 12 7.4 11.5 11.5 7.4 12 2.5Z')}<Circle cx={19} cy={5} r={1.4} fill="#A78BFA" /></>;
      default: return <Path {...line} strokeWidth={2} d={ICON.terminal} />;
    }
  };
  return <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">{sign()}</Svg>;
}

const CROWN = 'M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294ZM5 21h14';

/** Manager mode: this one gives work to others. */
export const Crown = ({ size = 16 }: { size?: number }) => <Icon d={CROWN} size={size} color={C.accent} width={2} />;

/** The agent in its frame: the crown above it, and a still ring while it works. */
export function Mark({ agent, crown, busy, d }: { agent?: string; crown?: boolean; busy?: boolean; d?: string }) {
  const s = styles;
  return (
    <View style={s.mark}>
      {busy ? <Ring /> : null}
      {d ? <Icon d={d} size={17} color={C.muted} /> : <AgentIcon agent={agent ?? ''} />}
      {crown ? <View style={s.crown}><Crown /></View> : null}
    </View>
  );
}

const Ring = () => <View pointerEvents="none" style={styles.ring} />;

export const STRONG: TextStyle = { fontWeight: '600' };
export const MEDIUM: TextStyle = { fontWeight: '500' };

type Look = 'body' | 'sm' | 'xs' | 'h1' | 'h2' | 'h3' | 'big';
const LOOKS: Record<Look, TextStyle> = {
  body: { fontSize: 16, lineHeight: 22, letterSpacing: -0.16 },
  sm: { fontSize: 14, lineHeight: 20 },
  xs: { fontSize: 12, lineHeight: 16 },
  h1: { fontSize: 24, lineHeight: 32, letterSpacing: -0.48, ...STRONG },
  h2: { fontSize: 20, lineHeight: 28, letterSpacing: -0.2, ...STRONG },
  h3: { fontSize: 14, lineHeight: 20, ...STRONG },
  big: { fontSize: 24, lineHeight: 32, letterSpacing: -0.48, ...STRONG },
};

export function T({ look = 'body', muted, bold, mono, one, color, style, ...rest }: TextProps & {
  look?: Look; muted?: boolean; bold?: boolean; mono?: boolean; one?: boolean; color?: string;
}) {
  return (
    <Text
      {...rest}
      numberOfLines={one ? 1 : rest.numberOfLines}
      style={[
        LOOKS[look],
        { color: color ?? (muted ? C.muted : C.text), fontFamily: mono ? FONTS.mono : FONTS.sans },
        mono && { letterSpacing: -0.26 },
        bold && STRONG,
        style,
      ]}
    />
  );
}

/** Only an icon, in the room of a finger. */
export function IconButton({ d, label, onPress, size, color, disabled, children }: {
  d?: string; label: string; onPress: () => void; size?: number; color?: string; disabled?: boolean; children?: ReactNode;
}) {
  return (
    <Press
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress}
      look={(pressed) => [styles.icon, pressed && { backgroundColor: C.raised }, disabled && { opacity: 0.42 }]}
    >
      {children ?? <Icon d={d ?? ''} size={size} color={color ?? C.muted} />}
    </Press>
  );
}

/** In the light of the main button: to send, to stop. */
export function Send({ d = ICON.up, label, onPress, disabled }: { d?: string; label: string; onPress: () => void; disabled?: boolean }) {
  const stop = d === ICON.stop;
  return (
    <Press
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress} hitSlop={4}
      look={(pressed) => [styles.send, { backgroundColor: disabled ? C.p3 : C.cta, opacity: pressed ? 0.8 : 1 }]}
    >
      <Icon d={d} size={stop ? 14 : 18} width={2.2} fill={stop} color={disabled ? C.muted : C.ink} />
    </Press>
  );
}

/** `main`: the one thing to do here. `quiet`: without a frame. `bad`: takes something away. */
export function Button({ label, d, onPress, kind, color: own, disabled, wrap, style }: {
  label: string; d?: string; onPress: () => void; kind?: 'main' | 'quiet' | 'bad'; color?: string; disabled?: boolean;
  /** Long words with large letters: a second line instead of a cut. */
  wrap?: boolean; style?: StyleProp<ViewStyle>;
}) {
  const color = own ?? (kind === 'main' ? C.ink : kind === 'bad' ? C.minus : kind === 'quiet' ? C.muted : C.text);
  return (
    <Press
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress}
      look={(pressed) => [
        styles.button,
        kind === 'main' && { backgroundColor: C.cta, borderColor: 'transparent' },
        kind === 'quiet' && { borderColor: 'transparent', paddingHorizontal: 8 },
        wrap && { paddingVertical: 8 },
        { opacity: disabled ? 0.42 : pressed ? 0.8 : 1 },
        style,
      ]}
    >
      {d ? <Icon d={d} size={17} color={color} /> : null}
      <T one={!wrap} color={color} style={{ flexShrink: 1, fontSize: 14, lineHeight: 20, ...(wrap && { textAlign: 'center' }), ...(kind === 'main' ? STRONG : MEDIUM) }}>{label}</T>
    </Press>
  );
}

export type Tone = 'waiting' | 'busy' | 'done' | 'bad';
/** A state in words; grey without a tone. */
export function Badge({ text, tone }: { text: string; tone?: Tone }) {
  const [color, back, edge] = tone === 'waiting' ? [C.waiting, C.waitingTint, C.waitingEdge]
    : tone === 'busy' ? [C.done, C.doneTint, C.doneEdge] : tone === 'bad' ? [C.minus, C.minusTint, C.minusEdge] : [C.muted, 'transparent', C.edge];
  return (
    <View style={[styles.badge, { backgroundColor: back, borderColor: edge }]}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} />
      <T look="xs" one color={color} style={MEDIUM}>{text}</T>
    </View>
  );
}

/** How many, in a small frame. */
export function Count({ n, waiting }: { n: number; waiting?: boolean }) {
  return (
    <View style={[styles.count, waiting && { borderColor: C.waitingEdge }]}>
      <T mono look="xs" color={waiting ? C.waiting : C.muted} style={{ letterSpacing: 0, ...MEDIUM }}>{String(n)}</T>
    </View>
  );
}

/** The state of a session at the end of its row, like in the tree on the computer: green works, amber waits. Nothing turns. */
export function StateIcon({ state, label }: { state: 'ready' | 'working' | 'waiting'; label: string }) {
  return (
    <View accessible accessibilityLabel={label} style={{ width: 20, alignItems: 'center' }}>
      {state === 'ready' ? <Icon d={ICON.check} size={18} color={C.subtle} /> : state === 'working' ? <Icon d={ICON.spin} size={18} width={2} color={C.done} /> : (
        <View style={styles.halo}><View style={{ width: 11, height: 11, borderRadius: 6, backgroundColor: C.waiting }} /></View>
      )}
    </View>
  );
}

const Next = () => <Icon d={ICON.right} size={16} color={C.subtle} />;

export const After = ({ text }: { text: string }) => <T color={C.subtle} style={{ fontWeight: '400' }}>{` · ${text}`}</T>;

/** Something new in this conversation, at the left edge of its row. */
export const NewsDot = () => <View pointerEvents="none" style={{ position: 'absolute', left: 1, top: '50%', marginTop: -3.5, width: 7, height: 7, borderRadius: 4, backgroundColor: C.text }} />;

/** A row of a list: something on the left, one or two lines, something on the right (an arrow, when it can be opened). */
export function Row({ left, d, title, after, note, noteColor, bold, right, onPress, onLongPress, min = 52, label, tight, accessibilityActions, onAccessibilityAction, style }: {
  left?: ReactNode; d?: string; title: string; note?: ReactNode;
  /** Said quietly behind the title. */
  after?: string; noteColor?: string; bold?: boolean; right?: ReactNode;
  /** Another button stands right after it. */
  tight?: boolean;
  onPress?: () => void; onLongPress?: () => void; min?: number; label?: string;
  accessibilityActions?: readonly AccessibilityActionInfo[];
  onAccessibilityAction?: (e: AccessibilityActionEvent) => void;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : 'text'} accessibilityLabel={label ?? [title, after, typeof note === 'string' && note].filter(Boolean).join(', ')}
      accessibilityActions={accessibilityActions} onAccessibilityAction={onAccessibilityAction}
      disabled={!onPress && !onLongPress} onPress={onPress} onLongPress={onLongPress}
      style={({ pressed }) => [styles.row, { minHeight: min }, tight && { paddingRight: 4 }, pressed && { backgroundColor: C.raised }, style]}
    >
      {left ?? (d ? <View style={styles.sign}><Icon d={d} color={C.muted} /></View> : null)}
      <View style={styles.rowText}>
        {title ? <T numberOfLines={2} style={bold ? STRONG : MEDIUM}>{title}{after ? <After text={after} /> : null}</T> : null}
        {typeof note === 'string' ? (note ? <T look="sm" one color={noteColor ?? C.muted}>{note}</T> : null) : note}
      </View>
      {right === undefined && onPress ? <Next /> : right}
    </Pressable>
  );
}

export function SwitchRow({ left, d, title, note, on, onChange, disabled }: {
  left?: ReactNode; d?: string; title: string; note?: string; on: boolean; onChange: () => void; disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="switch" accessibilityLabel={title} accessibilityHint={note} accessibilityState={{ checked: on, disabled: !!disabled }}
      disabled={disabled} onPress={onChange} style={[styles.row, disabled && { opacity: 0.5 }]}
    >
      {left ?? (d ? <View style={styles.sign}><Icon d={d} color={C.muted} /></View> : null)}
      <View style={styles.rowText}>
        <T style={MEDIUM}>{title}</T>
        {note ? <T look="sm" muted>{note}</T> : null}
      </View>
      <View style={[styles.switch, { backgroundColor: on ? C.done : C.edge, justifyContent: on ? 'flex-end' : 'flex-start' }]}><View style={styles.knob} /></View>
    </Pressable>
  );
}

/** Rows in one frame, with a line between them. */
export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.card, style]}>
      {Children.toArray(children).map((child, i) => <View key={i} style={i ? { borderTopWidth: 1, borderTopColor: C.line } : undefined}>{child}</View>)}
    </View>
  );
}

/** A part of a screen: its name, maybe something next to it, and its rows. */
export function Group({ name, right, children, plain }: { name?: string; right?: ReactNode; children: ReactNode; plain?: boolean }) {
  return (
    <View style={{ paddingTop: 16, paddingHorizontal: 16 }}>
      {name ? <View style={styles.groupTop}><T look="h3" accessibilityRole="header" one style={{ flexShrink: 1 }}>{name}</T>{right}</View> : null}
      {plain ? children : <Card>{children}</Card>}
    </View>
  );
}

/** A way further, in the corner of a group. */
export function Link({ label, onPress }: { label: string; onPress: () => void }) {
  return <Pressable accessibilityRole="button" hitSlop={14} onPress={onPress}><T look="sm" muted style={MEDIUM}>{label}</T></Pressable>;
}

/** The page under the status bar. `bottom` keeps the system bar free where there is no bar of tabs. `edge`: behind both system bars. */
export function Page({ children, bottom, color, edge }: { children: ReactNode; bottom?: boolean; color?: string; edge?: string }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: edge ?? C.bg }}>
      <View style={{ height: insets.top }} />
      <View style={{ flex: 1, backgroundColor: color ?? C.bg, paddingLeft: insets.left, paddingRight: insets.right }}>{children}</View>
      {bottom ? <View style={{ height: insets.bottom }} /> : null}
    </View>
  );
}

/** What scrolls under a header. */
export function Scroll({ children, middle, onScrollBeginDrag, onTouchStart }: { children: ReactNode; middle?: boolean; onScrollBeginDrag?: () => void; onTouchStart?: () => void }) {
  return <ScrollView keyboardShouldPersistTaps="handled" onScrollBeginDrag={onScrollBeginDrag} onTouchStart={onTouchStart} style={{ flex: 1 }} contentContainerStyle={[{ paddingBottom: 20 }, middle && { flexGrow: 1 }]}>{children}</ScrollView>;
}

/** The name of a screen, like the panels on the computer. */
export function Top({ title, count, waiting, note, mono, onBack, backLabel, children }: {
  title: string; count?: number; waiting?: boolean; note?: string; mono?: boolean; onBack?: () => void; backLabel?: string; children?: ReactNode;
}) {
  return (
    <View style={styles.top}>
      {onBack ? <View style={{ marginLeft: -12 }}><IconButton d={ICON.back} color={C.text} label={backLabel ?? ''} onPress={onBack} /></View> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <T accessibilityRole="header" look="h1" numberOfLines={onBack ? 2 : 1} maxFontSizeMultiplier={1.3} style={{ flexShrink: 1 }}>{title}</T>
          {count === undefined ? null : <Count n={count} waiting={waiting} />}
        </View>
        {note ? <T muted mono={mono} numberOfLines={3} style={{ marginTop: 2, fontSize: 14, lineHeight: 20 }}>{note}</T> : null}
      </View>
      {children}
    </View>
  );
}

/** Nothing to show, and why. With a title: what will be here, and how to begin. */
export function Empty({ text, title, d, children }: { text: string; title?: string; d?: string; children?: ReactNode }) {
  if (!title) return <T muted style={{ padding: 24, textAlign: 'center' }}>{text}</T>;
  return (
    <View style={styles.empty}>
      {d ? <View style={styles.emptyIcon}><Icon d={d} size={24} color={C.muted} /></View> : null}
      <T accessibilityRole="header" style={{ fontSize: 20, lineHeight: 28, letterSpacing: -0.2, textAlign: 'center', ...STRONG }}>{title}</T>
      {text ? <T muted style={{ fontSize: 14, lineHeight: 20, maxWidth: 300, textAlign: 'center' }}>{text}</T> : null}
      {children ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginTop: 12 }}>{children}</View> : null}
    </View>
  );
}

/** One of a few values side by side. The chosen one is light. */
export function Choice({ label, say, on, onPress, left, count, tight, style }: {
  label: string;
  /** Several in one row: smaller letters, which shrink before they are cut. */
  tight?: boolean; count?: number;
  /** The whole name, when `label` is a short one. */
  say?: string; on: boolean; onPress: () => void; left?: ReactNode; style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      accessibilityRole="radio" accessibilityLabel={say ?? label} accessibilityState={{ checked: on }} onPress={onPress}
      style={({ pressed }) => [styles.choice, { backgroundColor: on ? C.cta : pressed ? C.raised : 'transparent' }, style]}
    >
      {left}
      <T one adjustsFontSizeToFit={tight} minimumFontScale={0.8} color={on ? C.ink : C.muted} style={{ fontSize: 14, lineHeight: 20, ...MEDIUM }}>{label}</T>
      {count === undefined ? null : <T mono look="xs" color={on ? C.ink : C.muted} style={{ opacity: 0.7 }}>{String(count)}</T>}
    </Pressable>
  );
}

/** A few values of one setting. More than four take a line of their own, so that they fit on a small phone. `say`: the whole name of a short one. */
export function Segment({ name, items, value, onPick }: { name: string; items: { id: string; label: string; say?: string }[]; value: string; onPick: (id: string) => void }) {
  const wide = items.length > 4;
  return (
    <View style={[{ gap: wide ? 6 : 12, paddingTop: 4, paddingHorizontal: 10, paddingBottom: 10 }, !wide && { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }]}>
      <T muted style={{ fontSize: 14 }}>{name}</T>
      <View accessibilityRole="radiogroup" accessibilityLabel={name} style={styles.segment}>
        {items.map(({ id, label, say }) => (
          <Pressable key={id} accessibilityRole="radio" accessibilityLabel={say ?? label} accessibilityState={{ checked: id === value }} onPress={() => onPick(id)} style={[styles.part, wide && { flexGrow: 1, alignItems: 'center', paddingHorizontal: 4 }, id === value && { backgroundColor: C.cta }]}>
            <T look="sm" one color={id === value ? C.ink : C.muted} style={MEDIUM}>{label}</T>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/** A thing to choose in a sheet. */
export function Option({ d, left, title, note, on, onPress, bad, right, role }: {
  d?: string; left?: ReactNode; title: string; note?: string; on?: boolean; onPress?: () => void; bad?: boolean; right?: ReactNode; role?: 'radio';
}) {
  return (
    <Pressable
      accessibilityRole={role ?? 'button'} accessibilityLabel={[title, note].filter(Boolean).join(', ')} accessibilityState={role ? { checked: !!on } : { selected: !!on }} disabled={!onPress} onPress={onPress}
      style={({ pressed }) => [styles.option, (on || pressed) && { backgroundColor: C.raised }]}
    >
      {left ?? (d ? <View style={styles.sign}><Icon d={d} color={bad ? C.minus : C.muted} /></View> : null)}
      <View style={styles.rowText}>
        <T color={bad ? C.minus : C.text} style={MEDIUM}>{title}</T>
        {note ? <T look="sm" muted>{note}</T> : null}
      </View>
      {right ?? (on ? <Icon d={ICON.check} size={18} /> : null)}
    </Pressable>
  );
}

/** From the bottom. `action` stands next to the title; `footer` stays under what scrolls. */
export function Sheet({ title, onClose, closeLabel, action, footer, children }: {
  title: string; onClose: () => void; closeLabel: string; action?: ReactNode; footer?: ReactNode; children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal transparent animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={closeLabel} onPress={onClose} style={{ flex: 1, backgroundColor: C.scrim, marginBottom: -20 }} />
        <View accessibilityViewIsModal style={[styles.sheet, { paddingLeft: insets.left, paddingRight: insets.right }]}>
          <View style={styles.grab} />
          <View style={styles.sheetTop}>
            <T accessibilityRole="header" look="h2" one style={{ flex: 1 }}>{title}</T>
            {action}
            <IconButton d={ICON.close} label={closeLabel} onPress={onClose} />
          </View>
          <ScrollView style={{ flexGrow: 0 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: footer ? 12 : 16 + insets.bottom }}>{children}</ScrollView>
          {footer ? <View style={[styles.sheetEnd, { paddingBottom: 16 + insets.bottom }]}>{footer}</View> : null}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** The look of every field to write in. */
export const FIELD = themed(() => StyleSheet.create({
  one: { minHeight: 48, borderRadius: 8, borderWidth: 1, borderColor: C.edge, backgroundColor: C.field, color: C.text, fontFamily: FONTS.sans, fontSize: 16, paddingHorizontal: 12, paddingVertical: 11 },
  bare: { flex: 1, minWidth: 0, alignSelf: 'stretch', paddingVertical: 0, color: C.text, fontFamily: FONTS.sans, fontSize: 16 },
}));

export function SearchField({ label, value, onChange, autoFocus }: { label: string; value: string; onChange: (text: string) => void; autoFocus?: boolean }) {
  return (
    <View style={styles.search}>
      <Icon d={ICON.search} size={17} color={C.subtle} />
      <TextInput autoFocus={autoFocus} value={value} onChangeText={onChange} accessibilityLabel={label} placeholder={label} placeholderTextColor={C.subtle} returnKeyType="search" style={FIELD.bare} />
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  search: { height: TOUCH + 2, flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4, marginHorizontal: 16, paddingHorizontal: 12, borderWidth: 1, borderColor: C.edge, borderRadius: 8, backgroundColor: C.card },
  mark: { width: 28, height: 28, borderRadius: 8, borderWidth: 1, borderColor: C.edge, alignItems: 'center', justifyContent: 'center', backgroundColor: C.raised },
  crown: { position: 'absolute', top: -15, left: 5 },
  ring: { position: 'absolute', top: -5, left: -5, right: -5, bottom: -5, borderRadius: 12, borderWidth: 1.5, borderColor: C.doneEdge },
  icon: { width: TOUCH, height: TOUCH, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  send: { width: 40, height: 40, margin: 4, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  button: { minHeight: TOUCH, borderRadius: 8, borderWidth: 1, borderColor: C.edge, paddingHorizontal: 16, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center' },
  badge: { minHeight: 24, borderRadius: 999, borderWidth: 1, paddingVertical: 1, paddingHorizontal: 9, flexDirection: 'row', alignItems: 'center', gap: 6 },
  count: { minWidth: 26, minHeight: 22, borderRadius: 999, paddingVertical: 1, borderWidth: 1, borderColor: C.edge, paddingHorizontal: 7, alignItems: 'center', justifyContent: 'center' },
  halo: { width: 19, height: 19, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: C.waitingRing },
  row: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, paddingHorizontal: 12 },
  rowText: { flex: 1, minWidth: 0 },
  sign: { width: 28, alignItems: 'center' },
  switch: { width: 46, height: 28, borderRadius: 14, padding: 3, flexDirection: 'row' },
  knob: { width: 22, height: 22, borderRadius: 11, backgroundColor: '#FFFFFF' },
  card: { borderRadius: 12, backgroundColor: C.card, borderWidth: 1, borderColor: C.line, overflow: 'hidden' },
  groupTop: { minHeight: 22, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingBottom: 8 },
  top: { minHeight: 60, flexDirection: 'row', alignItems: 'center', paddingVertical: 8, paddingLeft: 16, paddingRight: 4 },
  empty: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 8, paddingTop: 56, paddingHorizontal: 30, paddingBottom: 40 },
  emptyIcon: { width: 52, height: 52, borderRadius: 12, borderWidth: 1, borderColor: C.edge, alignItems: 'center', justifyContent: 'center', marginBottom: 6 },
  choice: { minHeight: TOUCH, borderRadius: 8, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  segment: { flexDirection: 'row', padding: 2, borderRadius: 12, borderWidth: 1, borderColor: C.line, backgroundColor: C.card },
  part: { height: TOUCH, borderRadius: 8, paddingHorizontal: 12, justifyContent: 'center' },
  option: { minHeight: 56, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 10 },
  sheet: { maxHeight: '86%', borderTopLeftRadius: 16, borderTopRightRadius: 16, borderTopWidth: 1, borderColor: C.edge, backgroundColor: C.bg },
  sheetTop: { flexDirection: 'row', alignItems: 'center', paddingVertical: 4, paddingLeft: 18, paddingRight: 6 },
  sheetEnd: { borderTopWidth: 1, borderTopColor: C.line, paddingHorizontal: 16, paddingTop: 12, gap: 10 },
  grab: { width: 36, height: 4, borderRadius: 2, backgroundColor: C.edge, alignSelf: 'center', marginTop: 8 },
}));

/** How high something stands above every `Page`, status bar included: the bar of the demo. */
export const Above = createContext(0);

/** Room for the keyboard and what stands above it. Only inside of a `Page`: it measures from under the status bar. */
export function Keyboard({ children }: { children: ReactNode }) {
  const { top } = useSafeAreaInsets();
  const above = useContext(Above);
  return <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={above + top}style={{ flex: 1 }}>{children}</KeyboardAvoidingView>;
}
