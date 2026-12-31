import { useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { FONTS } from '../theme';
import { AskCard, type Ask, type OnAnswer } from './AskCard';
import { Badge, C, FIELD, Icon, IconButton, ICON, Keyboard, Mark, MEDIUM, Page, Send, STRONG, T, TERMINAL, themed, type Tone, TOUCH } from './ui';
import type { Words } from './words';

/** Back, whose session it is and what it does now. A tap on the name opens the tree of sessions. */
function SessionTop({ w, title, note, mark, state, onBack, onMenu, onTabs }: {
  w: Words; title: string; note: string; mark?: ReactNode; state?: [string, Tone]; onBack: () => void; onMenu?: () => void; onTabs?: () => void;
}) {
  return (
    <View style={s.top}>
      <IconButton d={ICON.back} label={onTabs ? w.backToSessions : w.backToList} onPress={onBack} />
      <Pressable accessibilityRole={onTabs ? 'button' : 'header'} accessibilityLabel={title} accessibilityHint={onTabs ? w.showTree : undefined} disabled={!onTabs} onPress={onTabs} style={s.title}>
        {mark}
        <View style={{ flex: 1, minWidth: 0 }}>
          <T one style={{ lineHeight: 19, ...STRONG }}>{title}</T>
          {note ? <T mono look="xs" muted one>{note}</T> : null}
        </View>
      </Pressable>
      {state ? <Badge text={state[0]} tone={state[1]} /> : null}
      {onMenu ? <IconButton d={ICON.more} label={w.more} onPress={onMenu} /> : <View style={{ width: 8 }} />}
    </View>
  );
}

const TERM_KEYS: [string, string][] = [['Escape', 'Esc'], ['Tab', 'Tab'], ['Ctrl', 'Ctrl'], ['Up', '↑'], ['Down', '↓'], ['Left', '←'], ['Right', '→'], ['C-c', '^C']];

export function TerminalScreen({ strip, w, title, note, state, text, error, loading, offline, onKey, onRun, onChat, onBack, onMenu, onTabs, ask, agent, manager, answering, onAnswer }: {
  /** Another computer asks for something. */
  strip?: ReactNode;
  w: Words; title: string; note: string; state?: [string, Tone]; text: string; error: string; loading: boolean;
  /** Stands in place of the field while the computer does not answer. */
  offline?: ReactNode;
  /** A tmux key name: `Escape`, `Up`, `C-c`. */
  onKey: (key: string) => void;
  /** Resolves to false when it was not sent: the text stays. */
  onRun: (text: string) => Promise<boolean>;
  /** Missing for a plain terminal, which has no conversation. */
  onChat?: () => void;
  onBack: () => void; onMenu?: () => void; onTabs?: () => void;
  ask: Ask | null; agent: string; manager?: boolean; answering: boolean; onAnswer: OnAnswer;
}) {
  const [line, setLine] = useState('');
  const [ctrl, setCtrl] = useState(false);
  const [busy, setBusy] = useState(false);
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const atEnd = useRef(true);
  const change = (next: string) => {
    if (!ctrl) { setLine(next); return; }
    const letter = next.slice(line.length).toLowerCase();
    setCtrl(false);
    if (/^[a-z]$/.test(letter)) onKey(`C-${letter}`);
  };
  const run = async () => {
    if (busy) return;
    if (!line.trim()) { onKey('Enter'); return; }
    setBusy(true);
    const sent = await onRun(line);
    setBusy(false);
    if (sent) setLine('');
  };
  const toEnd = () => { if (atEnd.current) list.current?.scrollToEnd({ animated: false }); };
  return (
    <Page bottom color={C.canvas}>
      <SessionTop w={w} title={title} note={note} mark={<Mark agent={agent} crown={manager} />} state={state} onBack={onBack} onMenu={onMenu} onTabs={onTabs} />
      {strip}
      <Keyboard>
        <ScrollView
          ref={list} style={{ flex: 1, backgroundColor: TERMINAL.bg }} contentContainerStyle={{ padding: 14 }} scrollEventThrottle={100}
          onScroll={({ nativeEvent: e }) => { atEnd.current = e.contentOffset.y + e.layoutMeasurement.height > e.contentSize.height - 60; }}
          onContentSizeChange={toEnd} onLayout={toEnd}
        >
          <T selectable mono look="sm" color={TERMINAL.text} style={{ lineHeight: 20 }}>{text.trimEnd() || error || (loading ? w.loading : w.noOutput)}</T>
        </ScrollView>
        <View style={s.foot}>
          {ask ? <AskCard key={ask.id} w={w} agent={agent} ask={ask} busy={answering} onAnswer={onAnswer} /> : null}
          {offline ?? (
            <>
              <View style={{ flexDirection: 'row', gap: 5 }}>
                {TERM_KEYS.map(([key, name]) => (
                  <KeyButton key={key} name={name} label={w.keys[key] ?? 'Control C'} on={key === 'Ctrl' ? ctrl : undefined} onPress={() => (key === 'Ctrl' ? setCtrl(!ctrl) : onKey(key))} />
                ))}
              </View>
              <View style={s.box}>
                <TextInput
                  value={line} onChangeText={change} onSubmitEditing={() => { void run(); }} submitBehavior="submit" autoCapitalize="none" autoCorrect={false}
                  accessibilityLabel={w.commandLabel} placeholder={w.command} placeholderTextColor={C.subtle} style={[FIELD.bare, { height: TOUCH, paddingHorizontal: 12, fontFamily: FONTS.mono, fontSize: 16 }]}
                />
                <Send label={w.run} disabled={busy} onPress={() => { void run(); }} />
              </View>
            </>
          )}
          <View style={s.under}>
            {onChat ? <Pressable accessibilityRole="button" onPress={onChat} style={s.underButton}><Icon d={ICON.chat} size={17} color={C.muted} /><T look="sm" muted style={MEDIUM}>{w.chat}</T></Pressable> : null}
            <T one color={C.subtle} style={{ flex: 1, fontSize: 12, lineHeight: 16 }}>{w.sameTerminal}</T>
          </View>
        </View>
      </Keyboard>
    </Page>
  );
}

export function KeyButton({ name, label, on, onPress, onPressIn, onPressOut }: {
  name: string; label: string; on?: boolean; onPress?: () => void; onPressIn?: () => void; onPressOut?: () => void;
}) {
  return (
    <Pressable hitSlop={{ left: 2, right: 2 }}
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={on === undefined ? undefined : { selected: on }}
      onPress={onPress} onPressIn={onPressIn} onPressOut={onPressOut}
      style={({ pressed }) => [s.key, on ? { backgroundColor: C.cta } : pressed ? { backgroundColor: C.raised } : null]}
    >
      {/* Eight in a row: larger letters would leave only "E…" of "Esc". The screen reader says the whole name. */}
      <T mono look="sm" one maxFontSizeMultiplier={1.1} color={on ? C.ink : C.text}>{name}</T>
    </Pressable>
  );
}

const s = themed(() => StyleSheet.create({
  top: { minHeight: 52, flexDirection: 'row', alignItems: 'center', padding: 4, borderBottomWidth: 1, borderBottomColor: C.line, backgroundColor: C.bg },
  title: { flex: 1, minWidth: 0, minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', gap: 11, paddingRight: 8 },
  foot: { gap: 8, paddingTop: 8, paddingHorizontal: 10 },
  box: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: C.edge, borderRadius: 16, backgroundColor: C.field, padding: 4 },
  under: { minHeight: TOUCH, marginTop: -8, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 6 },
  underButton: { height: TOUCH, flexDirection: 'row', alignItems: 'center', gap: 7 },
  key: { flex: 1, height: TOUCH, borderRadius: 8, borderWidth: 1, borderColor: C.line, backgroundColor: C.card, alignItems: 'center', justifyContent: 'center' },
}));
