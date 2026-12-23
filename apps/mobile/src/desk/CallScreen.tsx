import { useEffect, useState } from 'react';
import { Animated, Easing, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import type { CallPhase, CallTurnLine } from '../callLogic';
import { useI18n } from '../i18n';
import { liveTexts } from '../liveTexts';
import { useTheme } from '../theme';
import { C, FIELD, Icon, ICON, Keyboard, Page, Send, T, themed } from './ui';

const BARS = [20, 38, 52, 32, 20];

/** The voice of Desk as five bars. They move only while somebody speaks. */
function Voice({ moving }: { moving: boolean }) {
  const { reducedMotion } = useTheme();
  const [bars] = useState(() => BARS.map(() => new Animated.Value(1)));
  useEffect(() => {
    if (!moving || reducedMotion) return;
    const to = (bar: Animated.Value, toValue: number) => Animated.timing(bar, { toValue, duration: 500, easing: Easing.inOut(Easing.ease), useNativeDriver: true });
    const loops = bars.map((bar) => Animated.loop(Animated.sequence([to(bar, 0.5), to(bar, 1)])));
    const timers = loops.map((loop, i) => setTimeout(() => loop.start(), i * 150));
    return () => {
      timers.forEach(clearTimeout);
      loops.forEach((l) => l.stop());
      bars.forEach((bar) => bar.setValue(1));
    };
  }, [bars, moving, reducedMotion]);
  return (
    <View style={{ height: 76, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginBottom: 10 }}>
      {bars.map((bar, i) => <Animated.View key={i} style={{ width: 6, height: BARS[i], borderRadius: 3, backgroundColor: C.text, transform: [{ scaleY: bar }] }} />)}
    </View>
  );
}

function Big({ d, label, tone, on, disabled, onPress, turned }: { d: string; label: string; tone?: 'bad' | 'good'; on?: boolean; disabled?: boolean; onPress: () => void; turned?: boolean }) {
  const back = tone === 'bad' ? C.minus : tone === 'good' ? C.done : on ? C.cta : C.raised;
  return (
    <View style={{ alignItems: 'center', gap: 7, width: 92 }}>
      <Pressable
        accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: on, disabled: !!disabled }} disabled={disabled} onPress={onPress}
        style={({ pressed }) => [s.big, { backgroundColor: back, borderColor: tone || on ? 'transparent' : C.edge, opacity: disabled ? 0.42 : pressed ? 0.8 : 1 }]}
      >
        <View style={turned ? { transform: [{ rotate: '135deg' }] } : undefined}><Icon d={d} size={24} color={tone ? '#FFFFFF' : on ? C.ink : C.text} /></View>
      </Pressable>
      <T look="xs" muted style={{ textAlign: 'center' }}>{label}</T>
    </View>
  );
}

export function CallScreen({ callState, callSec, callLines, callMuted, callSpeaker, title, subtitle, liveTitle, status, phase, error, computer, textReply, onBargeIn, onDecline, onReplyText, onAnswer, onToggleMute, onToggleSpeaker, onEnd }: {
  callState: 'ringing' | 'live'; callSec: number; callLines: CallTurnLine[]; callMuted: boolean; callSpeaker: boolean;
  title: string; subtitle: string; liveTitle: string;
  /** What the agent does now, null for nothing. */
  status: string | null; phase: CallPhase; error: string | null; computer: string;
  textReply?: { value: string; busy: boolean; onChange: (value: string) => void; onSend: () => void };
  onBargeIn: () => void; onDecline: () => void; onReplyText: () => void; onAnswer: () => void; onToggleMute: () => void; onToggleSpeaker: () => void; onEnd: () => void;
}) {
  const { t, locale } = useI18n();
  const copy = liveTexts(locale);
  if (callState === 'ringing') {
    return (
      <Page bottom color={C.canvas}>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 24 }}>
          <Voice moving />
          <T accessibilityRole="header" look="big" style={{ textAlign: 'center' }}>{title}</T>
          <T muted numberOfLines={8} style={{ textAlign: 'center' }}>{subtitle}</T>
          <T look="sm" color={C.subtle}>{computer}</T>
        </View>
        <View style={s.row}>
          <Big turned d={ICON.call} label={t.callDecline} tone="bad" onPress={onDecline} />
          <Big d={ICON.keyboard} label={t.callReplyText} onPress={onReplyText} />
          <Big d={ICON.call} label={t.callAnswer} tone="good" onPress={onAnswer} />
        </View>
      </Page>
    );
  }
  const time = `${Math.floor(callSec / 60)}:${String(callSec % 60).padStart(2, '0')}`;
  return (
    <Page bottom color={C.canvas}>
      <Keyboard>
        <Pressable accessibilityRole="button" accessibilityLabel={t.callTapToInterrupt} onPress={onBargeIn} style={{ alignItems: 'center', paddingHorizontal: 24, paddingTop: 20, paddingBottom: 14 }}>
          <Voice moving={phase === 'speaking' || phase === 'listening'} />
          <T look="big" one>{liveTitle}</T>
          {status ? <T color={error ? C.minus : C.muted} accessibilityLiveRegion="polite" style={{ textAlign: 'center' }}>{status}</T> : null}
          <T look="sm" color={C.subtle}>{time}</T>
        </Pressable>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, justifyContent: 'flex-end', paddingHorizontal: 16, paddingBottom: 14, gap: 12 }}>
          {callLines.map((line) => (line.who === 'u'
            ? <View key={line.id} style={s.mine}><T selectable style={{ fontSize: 16, lineHeight: 23 }}>{line.text}</T></View>
            : <T key={line.id} selectable style={{ fontSize: 16, lineHeight: 24 }}>{line.text}</T>))}
        </ScrollView>
        {textReply ? (
          <View style={s.write}>
            <TextInput accessibilityLabel={copy.callText} placeholder={copy.callText} placeholderTextColor={C.subtle} autoCorrect multiline value={textReply.value} onChangeText={textReply.onChange} style={[FIELD.bare, { maxHeight: 120, paddingVertical: 11, paddingHorizontal: 10 }]} />
            <Send d={ICON.up} label={copy.send} disabled={textReply.busy || !textReply.value.trim()} onPress={textReply.onSend} />
          </View>
        ) : null}
        <View style={s.row}>
          <Big d={ICON.mic} label={callMuted ? t.callMuted : t.callMute} on={callMuted} disabled={!!textReply} onPress={onToggleMute} />
          <Big d={ICON.speaker} label={t.callSpeaker} on={callSpeaker} disabled={!!textReply} onPress={onToggleSpeaker} />
          <Big turned d={ICON.call} label={t.callEnd} tone="bad" onPress={onEnd} />
        </View>
      </Keyboard>
    </Page>
  );
}

const s = themed(() => StyleSheet.create({
  big: { width: 62, height: 62, borderRadius: 31, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', justifyContent: 'center', gap: 4, paddingTop: 14, paddingBottom: 20 },
  mine: { alignSelf: 'flex-end', maxWidth: '86%', paddingVertical: 10, paddingHorizontal: 14, borderRadius: 14, borderWidth: 1, borderColor: C.edge, backgroundColor: C.mine },
  write: { flexDirection: 'row', alignItems: 'flex-end', marginHorizontal: 16, padding: 2, borderWidth: 1, borderColor: C.edge, backgroundColor: C.field, borderRadius: 16 },
}));
