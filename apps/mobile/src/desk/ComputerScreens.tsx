import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Image, PanResponder, Pressable, StyleSheet, TextInput, View, useWindowDimensions, type GestureResponderEvent } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import type { PhoneComputer, PhoneInput } from '@desk2/protocol';
import { MAX_ZOOM, NO_LAYERS, ago, combo, frameReady, look, nextFrame, pointerStep, twoFingers, typed, type Layers } from './logic';
import { KeyButton } from './SessionScreens';
import { Button, C, Empty, FIELD, Group, Icon, IconButton, ICON, Keyboard, MEDIUM, Page, Row, Scroll, Send, STRONG, SwitchRow, T, themed, Top, TOUCH } from './ui';
import type { Frame } from './useRemote';
import type { Words } from './words';

export type Act = 'screenOn' | 'lock' | 'unlock' | 'sleep' | 'files' | 'terminal' | 'clipboard';

/** The live picture. A new one lies on top of the old one until it is drawn, otherwise the screen would blink. */
function Picture({ frame, cover }: { frame: Frame | null; cover?: boolean }) {
  const [layers, setLayers] = useState<Layers<Frame>>(NO_LAYERS);
  useEffect(() => { if (frame) setLayers((l) => nextFrame(l, frame)); }, [frame]);
  const coming = layers.coming?.n;
  useEffect(() => {
    if (coming === undefined) return;
    // The phone may never say that a picture is ready; the next ones must not wait for it.
    const timer = setTimeout(() => setLayers((l) => frameReady(l, coming, true)), 1000);
    return () => clearTimeout(timer);
  }, [coming]);
  return [layers.shown, layers.coming].map((f) => f && (
    <Image
      key={f.n} source={{ uri: f.uri }} resizeMode={cover ? 'cover' : 'stretch'} fadeDuration={0} style={StyleSheet.absoluteFill}
      onLoad={() => setLayers((l) => frameReady(l, f.n, true))} onError={() => setLayers((l) => frameReady(l, f.n, false))}
    />
  ));
}

/** "Połączony · 82% baterii · 52°C" */
export function computerState(computer: PhoneComputer, w: Words): string {
  const battery = computer.battery && (computer.battery.charging ? w.charging : w.battery)(Math.round(computer.battery.percent));
  return [w.connectedState, battery, computer.celsius === null ? null : `${Math.round(computer.celsius)}°C`].filter(Boolean).join(' · ');
}

export function ComputerScreen({ w, computer, name, frame, drawn, screenNote, onControl, onAct, onAwake, onAccess, onBack }: {
  w: Words; computer: PhoneComputer;
  /** The computer's name in this phone; missing: as the computer calls itself. */
  name?: string; frame: Frame | null;
  /** Stands in place of the live picture: the demo has no computer to look at. */
  drawn?: ReactNode;
  /** Why there is no picture. */
  screenNote: string | null;
  onControl: () => void; onAct: (act: Act) => void; onAwake: () => void; onAccess: () => void; onBack: () => void;
}) {
  // No "Unlock" where the system would refuse it.
  const shut = computer.screenLocked && computer.unlocks !== false;
  const tiles: [Act, string, string][] = [
    ['files', w.filesTile, ICON.folder], ['terminal', w.terminal, ICON.terminal], ['clipboard', w.clipboard, ICON.clipboard],
    shut ? ['unlock', w.unlock, ICON.unlock] : ['lock', w.lock, ICON.lock], ['screenOn', w.screenOn, ICON.monitor], ['sleep', w.sleep, ICON.moon],
  ];
  const off = !!screenNote && !shut;
  return (
    <Page>
      <Scroll>
        <Top title={name || computer.name} note={computerState(computer, w)} onBack={onBack} backLabel={w.back} />
        <Pressable accessibilityRole="button" accessibilityLabel={shut ? w.unlock : w.openScreen} disabled={off} onPress={shut ? () => onAct('unlock') : onControl} style={({ pressed }) => [s.preview, pressed && { opacity: 0.8 }]}>
          <View style={s.picture}>{screenNote ? <T look="sm" muted style={{ padding: 24, textAlign: 'center' }}>{screenNote}</T> : drawn ?? <Picture frame={frame} cover />}</View>
          {off ? null : <View style={s.control}><Icon d={shut ? ICON.unlock : ICON.monitor} /><T style={STRONG}>{shut ? w.unlock : w.control}</T></View>}
        </Pressable>
        <View style={s.tiles}>
          {tiles.map(([act, name, icon]) => (
            <Pressable key={act} accessibilityRole="button" accessibilityLabel={name} onPress={() => onAct(act)} style={({ pressed }) => [s.tile, pressed && { backgroundColor: C.raised }]}>
              <Icon d={icon} color={C.muted} /><T look="sm" one style={MEDIUM}>{name}</T>
            </Pressable>
          ))}
        </View>
        <Group>
          <SwitchRow d={ICON.coffee} title={w.always} note={w.alwaysNote} on={computer.awake} onChange={onAwake} />
          <Row d={ICON.phone} title={w.remote} note={w.thisPhone} onPress={onAccess} />
        </Group>
      </Scroll>
    </Page>
  );
}

export function AsleepScreen({ w, locale, now, name, slept, seen, waking, failed, canWake, onWake, onSessions, onAccess, onBack }: {
  w: Words; locale: string; now: number; name: string;
  /** This phone put it to sleep. Otherwise it only does not answer. */
  slept: boolean; seen: number | null; waking: boolean; failed: boolean; canWake: boolean; onWake: () => void; onSessions?: () => void; onAccess: () => void; onBack: () => void;
}) {
  const why = waking ? w.wakingText : failed ? w.wakeFailed : slept ? '' : w.silentText;
  return (
    <Page>
      <Scroll middle>
        <Top title={name} note={seen ? w.seen(ago(seen, now, w, locale)) : undefined} onBack={onBack} backLabel={w.back} />
        <Empty d={ICON.moon} title={slept ? w.sleeps(name) : w.silent(name)} text={[why, waking ? '' : canWake ? w.wakeNote : w.noAddress].filter(Boolean).join(' ')}>
          <Button kind="main" d={ICON.power} label={waking ? w.wakingShort : w.wake} disabled={waking || !canWake} onPress={onWake} />
          {onSessions ? <Button label={w.lastSessions} onPress={onSessions} /> : null}
          <Button kind="quiet" label={w.remote} onPress={onAccess} />
        </Empty>
      </Scroll>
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
  return {
    n: all.length, x: all.reduce((v, t) => v + t.pageX, 0) / (all.length || 1), y: all.reduce((v, t) => v + t.pageY, 0) / (all.length || 1),
    /** Between two fingers. */
    gap: all.length === 2 ? Math.hypot(all[0].pageX - all[1].pageX, all[0].pageY - all[1].pageY) : 0,
  };
};

/** Fingers on a touchpad: move, tap, double tap, two fingers scroll, zoom or click right, a long press drags. */
export function usePad({ turned, onMove, onSend, onPinch }: {
  /** The picture lies on its side, and so do the movements. */
  turned: boolean; onMove: (dx: number, dy: number) => void; onSend: (...events: PhoneInput[]) => void;
  /** How many times the fingers went apart since the last call. */
  onPinch: (times: number) => void;
}) {
  const live = useRef({ turned, onMove, onSend, onPinch });
  live.current = { turned, onMove, onSend, onPinch };
  const f = useRef({
    x: 0, y: 0, at: 0, start: 0, n: 0, most: 0, far: 0, held: false, tap: 0, timer: undefined as ReturnType<typeof setTimeout> | undefined,
    // Two fingers: where they began, the last distance, and what they turned out to do.
    fromX: 0, fromY: 0, fromGap: 0, gap: 0, pair: null as 'zoom' | 'scroll' | null, zoomed: false,
  });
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
        f.current = { x: m.x, y: m.y, at: now, start: now, n: m.n, most: m.n, far: 0, held: false, tap: f.current.tap, fromX: m.x, fromY: m.y, fromGap: m.gap, gap: m.gap, pair: null, zoomed: false, timer: setTimeout(() => {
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
        if (m.n !== p.n) { Object.assign(p, { ...m, at: now, most: Math.max(p.most, m.n), fromX: m.x, fromY: m.y, fromGap: m.gap, pair: null }); return; }
        if (m.n === 2) {
          p.pair ??= twoFingers(Math.abs(m.gap - p.fromGap), Math.hypot(m.x - p.fromX, m.y - p.fromY));
          if (p.pair === 'zoom') {
            if (p.gap > 0 && m.gap > 0) live.current.onPinch(m.gap / p.gap);
            // Neither a tap nor a movement of the finger that stays longer.
            Object.assign(p, { x: m.x, y: m.y, at: now, gap: m.gap, far: 99, zoomed: true });
            return;
          }
          p.gap = m.gap;
        } else if (p.zoomed) return;
        const [rx, ry] = [m.x - p.x, m.y - p.y];
        const [dx, dy] = live.current.turned ? [ry, -rx] : [rx, ry];
        const way = Math.hypot(rx, ry);
        const speed = way / Math.max(8, now - p.at);
        Object.assign(p, { x: m.x, y: m.y, at: now, far: p.far + way });
        if (p.far <= 4) return;
        if (m.n > 1) { if (m.n > 2 || p.pair) live.current.onSend({ kind: 'scroll', dx: dx * 2, dy: dy * 2 }); }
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

export function RemoteScreen({ w, computer, frame, drawn, note, pointer, error, onMove, onSend, onSharp, onClipboard, onFull, onClose, dictating, dictationSource, onDictate, dictated }: {
  w: Words;
  /** The computer whose screen this is. */
  computer?: string; frame: Frame | null; pointer: { x: number; y: number } | null; error: string;
  /** In place of the live picture, and what is said about it. */
  drawn?: ReactNode; note?: string;
  /** Instead of filling the phone with the picture. */
  onFull?: () => void;
  onMove: (dx: number, dy: number) => void; onSend: (...events: PhoneInput[]) => void; onClipboard: () => void; onClose: () => void;
  /** Zoomed in, the picture needs more detail. */
  onSharp: (on: boolean) => void;
  dictating: boolean; dictationSource?: 'desk' | 'phone' | null; onDictate: () => void;
  /** What was just said, with a number so that the same words can come twice. */
  dictated: { text: string; id: number } | null;
}) {
  const window = useWindowDimensions();
  const [held, setHeld] = useState<string[]>([]);
  const [text, setText] = useState('');
  const [full, setFull] = useState(false);
  const [typing, setTyping] = useState(false);
  const [zoom, setZoom] = useState(1);
  const view = useRef({ zoom: 1, x: 0, y: 0 });
  view.current = look(view.current, zoom, frame && pointer && { x: pointer.x / frame.screen.w, y: pointer.y / frame.screen.h });
  const sharp = zoom > 1.4;
  const askSharp = useRef(onSharp);
  askSharp.current = onSharp;
  useEffect(() => { askSharp.current(sharp); }, [sharp]);
  useEffect(() => () => askSharp.current(false), []);
  const pad = usePad({
    turned: full, onSend,
    // The pointer goes as far under the finger as without the zoom, so small things are easier to hit.
    onMove: (dx, dy) => onMove(dx / zoom, dy / zoom),
    onPinch: (times) => setZoom((z) => { const next = Math.min(MAX_ZOOM, Math.max(1, z * times)); return next < 1.03 ? 1 : next; }),
  });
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
  const all = { w: area.w * zoom, h: area.h * zoom };
  const reset = zoom > 1 ? (
    <Pressable accessibilityRole="button" accessibilityLabel={w.wholeScreen} hitSlop={8} onPress={() => setZoom(1)} style={s.zoom}>
      <T look="xs" bold color="#FFFFFF">{`${zoom.toFixed(1)}×`}</T>
    </Pressable>
  ) : null;
  const picture = (
    <View style={{ width: area.w, height: area.h, backgroundColor: C.stage, overflow: 'hidden' }}>
      <View style={{ position: 'absolute', left: -view.current.x * all.w, top: -view.current.y * all.h, width: all.w, height: all.h }}>
        {drawn ?? <Picture frame={frame} />}
        {frame && pointer ? <Pointer x={(pointer.x / frame.screen.w) * all.w} y={(pointer.y / frame.screen.h) * all.h} /> : null}
      </View>
      {error ? <View style={s.error}><T look="sm" color="#FFFFFF" style={{ textAlign: 'center' }}>{error}</T></View> : null}
    </View>
  );

  if (full) {
    return (
      <View style={{ flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center' }}>
        <View accessibilityLabel={w.pad} {...pad.panHandlers} style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
          <View pointerEvents="none" style={{ transform: [{ rotate: '90deg' }] }}>{picture}</View>
        </View>
        {reset ? <View style={{ position: 'absolute', right: 12, bottom: 84 }}>{reset}</View> : null}
        <View style={{ position: 'absolute', right: 12, bottom: 28, borderRadius: 22, backgroundColor: 'rgba(0,0,0,0.6)' }}>
          <IconButton d={ICON.close} color="#FFFFFF" label={w.leaveFull} onPress={() => setFull(false)} />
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
    <Page bottom color={C.canvas}>
      <View style={s.top}>
        <IconButton d={ICON.back} label={w.endControl} onPress={onClose} />
        <View style={{ flex: 1, minWidth: 0 }}><T accessibilityRole="header" one style={{ lineHeight: 19, ...STRONG }}>{computer || w.computerScreen}</T><T look="xs" muted one>{note ?? w.dragHint}</T></View>
        <IconButton d={ICON.full} label={w.fullScreen} onPress={onFull ?? (() => setFull(true))} />
      </View>
      <Keyboard>
        <View style={{ borderBottomWidth: 1, borderBottomColor: C.line }}>
          {/* Fingers on the picture do the same as on the pad: people pinch what they want to see. */}
          <View {...pad.panHandlers}>{picture}</View>
          {reset ? <View style={{ position: 'absolute', right: 10, bottom: 10 }}>{reset}</View> : null}
        </View>
        <View accessible accessibilityLabel={w.pad} {...pad.panHandlers} style={s.pad}>
          <T muted style={{ textAlign: 'center', ...MEDIUM }}>{w.touchpad}</T>
          <T look="sm" color={C.subtle} style={{ textAlign: 'center' }}>{w.touchpadHint}</T>
        </View>
        <View style={s.foot}>
          <View style={{ flexDirection: 'row', gap: 5 }}>
            <KeyButton name={w.leftButton} label={w.leftButton} onPressIn={() => onSend({ kind: 'hold', down: true })} onPressOut={() => onSend({ kind: 'hold', down: false })} />
            <KeyButton name={w.rightButton} label={w.rightButton} onPress={() => onSend({ kind: 'click', right: true })} />
          </View>
          <View style={{ flexDirection: 'row', gap: 5 }}>
            <KeyButton name="Esc" label="Escape" onPress={() => key('Escape')} />
            <KeyButton name="Tab" label="Tab" onPress={() => key('Tab')} />
            {MODS.map(([id, sign]) => (
              <KeyButton key={id} name={sign} label={id} on={held.includes(id)} onPress={() => setHeld((h) => (h.includes(id) ? h.filter((k) => k !== id) : [...h, id]))} />
            ))}
            <KeyButton name="←" label={w.keys.Left} onPress={() => key('left')} />
            <KeyButton name="→" label={w.keys.Right} onPress={() => key('right')} />
          </View>
          {typing ? (
            <View style={{ gap: 4 }}>
              {dictating && dictationSource ? (
                <T look="sm" color={C.subtle} style={{ paddingHorizontal: 6 }}>
                  {dictationSource === 'desk' ? w.dictationDesk : w.dictationPhone}
                </T>
              ) : null}
              <View style={s.box}>
                <TextInput
                  autoFocus value={text} onChangeText={change} autoCapitalize="none" autoCorrect={false} submitBehavior="submit"
                  onKeyPress={({ nativeEvent }) => { if (nativeEvent.key === 'Backspace' && !text) key('backspace'); }}
                  onSubmitEditing={() => { key('return'); setText(''); }}
                  accessibilityLabel={w.typeLabel} placeholder={w.typeThere} placeholderTextColor={C.subtle} style={[FIELD.bare, { height: TOUCH, paddingHorizontal: 12 }]}
                />
                <IconButton d={dictating ? ICON.stop : ICON.mic} label={dictating ? w.stopDictation : w.dictate} onPress={onDictate} />
                <IconButton d={ICON.close} label={w.close} onPress={() => setTyping(false)} />
                <Send d={ICON.enter} label="Enter" onPress={() => { key('return'); setText(''); }} />
              </View>
            </View>
          ) : (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button d={ICON.keyboard} label={w.keyboard} onPress={() => setTyping(true)} style={{ flex: 1 }} />
              <Button d={ICON.clipboard} label={w.clipboard} onPress={onClipboard} style={{ flex: 1 }} />
            </View>
          )}
        </View>
      </Keyboard>
    </Page>
  );
}

const s = themed(() => StyleSheet.create({
  preview: { marginTop: 4, marginHorizontal: 16, borderRadius: 12, overflow: 'hidden', backgroundColor: C.card, borderWidth: 1, borderColor: C.edge },
  picture: { aspectRatio: 1.6, overflow: 'hidden', backgroundColor: C.stage, alignItems: 'center', justifyContent: 'center' },
  control: { height: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderTopWidth: 1, borderTopColor: C.line },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 12, paddingHorizontal: 16 },
  tile: { flexGrow: 1, flexBasis: '30%', height: 74, borderRadius: 12, backgroundColor: C.card, borderWidth: 1, borderColor: C.line, gap: 7, alignItems: 'center', justifyContent: 'center' },
  top: { minHeight: 52, flexDirection: 'row', alignItems: 'center', padding: 4, borderBottomWidth: 1, borderBottomColor: C.line, backgroundColor: C.bg },
  pad: { flex: 1, minHeight: 60, margin: 10, padding: 8, borderRadius: 16, borderWidth: 1, borderStyle: 'dashed', borderColor: C.edge, alignItems: 'center', justifyContent: 'center' },
  foot: { gap: 8, paddingHorizontal: 10, paddingBottom: 6 },
  box: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: C.edge, backgroundColor: C.field, borderRadius: 16 },
  zoom: { minWidth: 44, height: 32, borderRadius: 16, paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.6)' },
  error: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: 'rgba(6,6,7,0.7)' },
}));
