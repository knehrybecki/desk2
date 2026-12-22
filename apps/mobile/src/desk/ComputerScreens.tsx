import { useEffect, useMemo, useRef, useState } from 'react';
import { Image, KeyboardAvoidingView, PanResponder, Pressable, ScrollView, StyleSheet, TextInput, View, useWindowDimensions, type GestureResponderEvent } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import type { PhoneComputer, PhoneInput } from '@desk2/protocol';
import { FONTS } from '../theme';
import { ago, combo, pointerStep, typed } from './logic';
import { KeyButton } from './SessionScreens';
import { Button, C, Card, Icon, IconButton, ICON, MEDIUM, Page, Round, SwitchRow, T, Top } from './ui';
import type { Frame } from './useRemote';
import type { Words } from './words';

export type Act = 'screenOn' | 'lock' | 'sleep' | 'files' | 'terminal' | 'clipboard';

export function ComputerScreen({ w, computer, frame, screenNote, onControl, onAct, onAwake }: {
  w: Words; computer: PhoneComputer; frame: Frame | null;
  /** Why there is no picture. */
  screenNote: string | null;
  onControl: () => void; onAct: (act: Act) => void; onAwake: () => void;
}) {
  const power: [Act, string, string][] = [['screenOn', w.screenOn, ICON.sun], ['lock', w.lock, ICON.lock], ['sleep', w.sleep, ICON.moon]];
  const more: [Act, string, string][] = [['files', w.filesTile, ICON.folder], ['terminal', w.terminal, ICON.terminal], ['clipboard', w.clipboard, ICON.clipboard]];
  const battery = computer.battery && (computer.battery.charging ? w.charging : w.battery)(Math.round(computer.battery.percent));
  const facts = [w.on, battery, computer.celsius === null ? null : `${Math.round(computer.celsius)}°C`].filter(Boolean).join(', ');
  const tiles = (row: typeof power) => (
    <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 16 }}>
      {row.map(([act, name, icon]) => (
        <Pressable key={act} accessibilityRole="button" accessibilityLabel={name} onPress={() => onAct(act)} style={({ pressed }) => [s.tile, pressed && { backgroundColor: C.raised }]}>
          <Icon d={icon} /><T look="sm" one style={MEDIUM}>{name}</T>
        </Pressable>
      ))}
    </View>
  );
  return (
    <Page>
      <Top title={w.tabComputer} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 20 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={w.openScreen} disabled={!!screenNote} onPress={onControl} style={s.preview}>
          {frame && !screenNote ? <Image source={{ uri: frame.uri }} resizeMode="cover" fadeDuration={0} style={StyleSheet.absoluteFill} /> : null}
          {screenNote
            ? <T look="sm" muted style={{ padding: 24, textAlign: 'center' }}>{screenNote}</T>
            : <View style={s.control}><T bold color={C.bg}>{w.control}</T></View>}
        </Pressable>
        <View style={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom: 4, gap: 2 }}>
          <T look="h2" one>{computer.name}</T>
          <T look="sm" muted>{`${facts}.`}</T>
        </View>
        <View style={{ gap: 10, paddingTop: 12 }}>{tiles(power)}{tiles(more)}</View>
        <Card style={{ marginTop: 14 }}><SwitchRow title={w.always} note={w.alwaysNote} on={computer.awake} onChange={onAwake} /></Card>
      </ScrollView>
    </Page>
  );
}

export function AsleepScreen({ w, locale, now, name, slept, seen, waking, failed, canWake, onWake, onSessions }: {
  w: Words; locale: string; now: number; name: string;
  /** This phone put it to sleep. Otherwise it only does not answer. */
  slept: boolean; seen: number | null; waking: boolean; failed: boolean; canWake: boolean; onWake: () => void; onSessions?: () => void;
}) {
  const last = seen ? w.seen(ago(seen, now, w, locale)) : '';
  const text = waking ? w.wakingText : failed ? w.wakeFailed : [slept ? '' : w.silentText, last].filter(Boolean).join(' ');
  return (
    <Page>
      <Top title={w.tabComputer} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', gap: 26, paddingHorizontal: 24, paddingBottom: 40 }}>
        <Icon d={ICON.moon} size={72} width={1.2} color={C.muted} />
        <View style={{ gap: 8 }}>
          <T accessibilityRole="header" look="big">{slept ? w.sleeps(name) : w.silent(name)}</T>
          <T muted accessibilityLiveRegion="polite">{text}</T>
        </View>
        <View style={{ gap: 10 }}>
          <Button kind="main" label={waking ? w.waking : w.wake} disabled={waking || !canWake} onPress={onWake} />
          {onSessions ? <Button kind="line" label={w.lastSessions} onPress={onSessions} /> : null}
        </View>
        <T look="sm" muted>{canWake ? w.wakeNote : w.noAddress}</T>
      </ScrollView>
    </Page>
  );
}

const MODS: [string, string][] = [['Command', '⌘'], ['Option', '⌥'], ['Control', '⌃'], ['Shift', '⇧']];

function Pointer({ x, y }: { x: number; y: number }) {
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: x - 2, top: y - 1 }}>
      <Svg width={20} height={24} viewBox="0 0 20 24"><Path d="M2 1v18l5-4.5 3 7 3-1.4-3-6.6h7Z" fill="#0E0E10" stroke="#fff" strokeWidth={1.5} /></Svg>
    </View>
  );
}

const middle = (e: GestureResponderEvent) => {
  const all = e.nativeEvent.touches;
  return { n: all.length, x: all.reduce((v, t) => v + t.pageX, 0) / (all.length || 1), y: all.reduce((v, t) => v + t.pageY, 0) / (all.length || 1) };
};

/** Fingers on a touchpad: move, tap, double tap, two fingers scroll or click right, a long press drags. */
export function usePad({ turned, onMove, onSend }: {
  /** The picture lies on its side, and so do the movements. */
  turned: boolean; onMove: (dx: number, dy: number) => void; onSend: (...events: PhoneInput[]) => void;
}) {
  const live = useRef({ turned, onMove, onSend });
  live.current = { turned, onMove, onSend };
  const f = useRef({ x: 0, y: 0, at: 0, start: 0, n: 0, most: 0, far: 0, held: false, tap: 0, timer: undefined as ReturnType<typeof setTimeout> | undefined });
  useEffect(() => () => clearTimeout(f.current.timer), []);
  return useMemo(() => {
    const drop = () => {
      clearTimeout(f.current.timer);
      if (f.current.held) live.current.onSend({ kind: 'hold', down: false });
      f.current.held = false;
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        const m = middle(e);
        const now = Date.now();
        clearTimeout(f.current.timer);
        f.current = { x: m.x, y: m.y, at: now, start: now, n: m.n, most: m.n, far: 0, held: false, tap: f.current.tap, timer: setTimeout(() => {
          if (f.current.far > 8 || f.current.most > 1) return;
          f.current.held = true;
          live.current.onSend({ kind: 'hold', down: true });
        }, 450) };
      },
      onPanResponderMove: (e) => {
        const m = middle(e);
        const now = Date.now();
        const p = f.current;
        // Another finger moves the middle: start again from there.
        if (m.n !== p.n) { Object.assign(p, { ...m, at: now, most: Math.max(p.most, m.n) }); return; }
        const [rx, ry] = [m.x - p.x, m.y - p.y];
        const [dx, dy] = live.current.turned ? [ry, -rx] : [rx, ry];
        const way = Math.hypot(rx, ry);
        const speed = way / Math.max(8, now - p.at);
        Object.assign(p, { x: m.x, y: m.y, at: now, far: p.far + way });
        if (p.far <= 4) return;
        if (m.n > 1) live.current.onSend({ kind: 'scroll', dx: dx * 2, dy: dy * 2 });
        else live.current.onMove(pointerStep(dx, speed), pointerStep(dy, speed));
      },
      onPanResponderRelease: () => {
        const p = f.current;
        const now = Date.now();
        const tapped = !p.held && p.far <= 8 && now - p.start < 450;
        drop();
        if (!tapped) return;
        if (p.most > 1) live.current.onSend({ kind: 'click', right: true });
        // The first tap clicked at once; the second one clicks twice, as a mouse would.
        else live.current.onSend({ kind: 'click', double: now - p.tap < 350 });
        p.tap = p.most > 1 ? 0 : now;
      },
      onPanResponderTerminate: drop,
    });
  }, []);
}

export function RemoteScreen({ w, name, frame, pointer, error, onMove, onSend, onClose, dictating, onDictate, dictated }: {
  w: Words; name: string; frame: Frame | null; pointer: { x: number; y: number } | null; error: string;
  onMove: (dx: number, dy: number) => void; onSend: (...events: PhoneInput[]) => void; onClose: () => void;
  dictating: boolean; onDictate: () => void;
  /** What was just said, with a number so that the same words can come twice. */
  dictated: { text: string; id: number } | null;
}) {
  const window = useWindowDimensions();
  const [held, setHeld] = useState<string[]>([]);
  const [text, setText] = useState('');
  const [full, setFull] = useState(false);
  const pad = usePad({ turned: full, onMove, onSend });
  const said = useRef(dictated?.id);
  useEffect(() => {
    if (!dictated || dictated.id === said.current) return;
    said.current = dictated.id;
    onSend({ kind: 'type', text: dictated.text });
  }, [dictated, onSend]);

  const ratio = frame ? frame.height / frame.width : 0.625;
  const area = full
    ? (() => { const long = Math.min(window.height, window.width / ratio); return { w: long, h: long * ratio }; })()
    : { w: window.width, h: window.width * ratio };
  const picture = (
    <View style={{ width: area.w, height: area.h, backgroundColor: '#26303B', overflow: 'hidden' }}>
      {frame ? <Image source={{ uri: frame.uri }} fadeDuration={0} style={{ width: area.w, height: area.h }} /> : null}
      {frame && pointer ? <Pointer x={(pointer.x / frame.screen.w) * area.w} y={(pointer.y / frame.screen.h) * area.h} /> : null}
      {error ? <View style={s.error}><T look="sm" style={{ textAlign: 'center' }}>{error}</T></View> : null}
    </View>
  );

  if (full) {
    return (
      <View style={{ flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center' }}>
        <View accessibilityLabel={w.pad} {...pad.panHandlers} style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
          <View pointerEvents="none" style={{ transform: [{ rotate: '90deg' }] }}>{picture}</View>
        </View>
        <View style={{ position: 'absolute', right: 12, bottom: 28, borderRadius: 22, backgroundColor: 'rgba(0,0,0,0.6)' }}>
          <IconButton d={ICON.close} width={2} label={w.leaveFull} onPress={() => setFull(false)} />
        </View>
      </View>
    );
  }

  const key = (name1: string) => { onSend({ kind: 'keys', combo: combo(held, name1) }); setHeld([]); };
  const change = (next: string) => {
    onSend(...typed(text, next, held));
    // A shortcut leaves nothing in the field.
    if (held.some((k) => k !== 'Shift')) { setHeld([]); setText(text); } else { setHeld([]); setText(next); }
  };
  return (
    <Page bottom color="#060607">
      <Top middle={(
        <>
          <IconButton d={ICON.close} width={2} label={w.endControl} onPress={onClose} />
          <View style={{ flex: 1, alignItems: 'center' }}><T bold one>{name}</T><T look="xs" muted>{w.controlling}</T></View>
        </>
      )}>
        <IconButton d={ICON.full} label={w.fullScreen} onPress={() => setFull(true)} />
      </Top>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        {picture}
        <View accessible accessibilityLabel={w.pad} {...pad.panHandlers} style={s.pad}>
          <T look="sm" muted style={{ textAlign: 'center', width: 250 }}>{w.padText}</T>
        </View>
        <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingBottom: 8 }}>
          <KeyButton min={52} name={w.leftButton} label={w.leftButton} onPressIn={() => onSend({ kind: 'hold', down: true })} onPressOut={() => onSend({ kind: 'hold', down: false })} />
          <KeyButton min={52} name={w.rightButton} label={w.rightButton} onPress={() => onSend({ kind: 'click', right: true })} />
        </View>
        <View style={{ flexDirection: 'row', gap: 6, paddingHorizontal: 12, paddingBottom: 8 }}>
          <KeyButton name="Esc" label="Escape" onPress={() => key('Escape')} />
          <KeyButton name="Tab" label="Tab" onPress={() => key('Tab')} />
          {MODS.map(([id, sign]) => (
            <KeyButton key={id} name={sign} label={id} on={held.includes(id)} onPress={() => setHeld((h) => (h.includes(id) ? h.filter((k) => k !== id) : [...h, id]))} />
          ))}
        </View>
        <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
          <View style={s.pill}>
            <TextInput
              value={text} onChangeText={change} autoCapitalize="none" autoCorrect={false} submitBehavior="submit"
              onKeyPress={({ nativeEvent }) => { if (nativeEvent.key === 'Backspace' && !text) key('backspace'); }}
              onSubmitEditing={() => { key('return'); setText(''); }}
              accessibilityLabel={w.typeLabel} placeholder={w.typeThere} placeholderTextColor={C.muted} style={s.input}
            />
            <Round plain d={dictating ? ICON.stop : ICON.mic} width={1.8} label={dictating ? w.stopDictation : w.dictate} onPress={onDictate} />
            <Round light d={ICON.enter} label="Enter" onPress={() => { key('return'); setText(''); }} />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Page>
  );
}

const s = StyleSheet.create({
  preview: { height: 236, marginTop: 4, marginHorizontal: 16, borderRadius: 20, overflow: 'hidden', backgroundColor: '#26303B', borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'center' },
  control: { position: 'absolute', left: 14, bottom: 14, minHeight: 44, borderRadius: 24, paddingHorizontal: 20, justifyContent: 'center', backgroundColor: C.text },
  tile: { flex: 1, minWidth: 0, minHeight: 88, borderRadius: 20, backgroundColor: C.card, borderWidth: 1, borderColor: C.line, padding: 14, justifyContent: 'space-between' },
  pad: { flex: 1, minHeight: 90, marginTop: 12, marginHorizontal: 12, marginBottom: 8, borderRadius: 24, backgroundColor: C.card, borderWidth: 1, borderColor: C.line, alignItems: 'center', justifyContent: 'center' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 7, borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)', backgroundColor: C.field, borderRadius: 27, padding: 7 },
  input: { flex: 1, height: 38, paddingVertical: 0, paddingHorizontal: 12, color: C.text, fontFamily: FONTS.sans, fontSize: 16 },
  error: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: 'rgba(6,6,7,0.7)' },
});
