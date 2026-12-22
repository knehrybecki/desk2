import { useEffect, useState } from 'react';
import { Animated, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import type { CallPhase, CallTurnLine } from '../callLogic';
import { useI18n } from '../i18n';
import { liveTexts } from '../liveTexts';
import { FONTS, useTheme } from '../theme';
import { C, Dot, Icon, ICON, Page, Round, T } from './ui';

const SPEAKER = 'M4 10v4h4l5 4V6L8 10ZM16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11';

/** The dot of the logo, the voice of Desk. Its rings spread only while something happens. */
function Voice({ moving, size }: { moving: boolean; size: number }) {
  const { reducedMotion } = useTheme();
  const [rings] = useState(() => [new Animated.Value(0), new Animated.Value(0)]);
  useEffect(() => {
    if (!moving || reducedMotion) return;
    const loops = rings.map((ring) => Animated.loop(Animated.timing(ring, { toValue: 1, duration: 2200, useNativeDriver: true })));
    loops[0].start();
    const later = setTimeout(() => loops[1].start(), 1100);
    return () => {
      clearTimeout(later);
      loops.forEach((l) => l.stop());
      rings.forEach((ring) => ring.setValue(0));
    };
  }, [moving, reducedMotion, rings]);
  return (
    <View style={{ width: size * 1.7, height: size * 1.7, alignItems: 'center', justifyContent: 'center' }}>
      {rings.map((ring, i) => (
        <Animated.View
          key={i}
          style={{
            position: 'absolute', width: size, height: size, borderRadius: size / 2, borderWidth: 2, borderColor: C.brand,
            opacity: ring.interpolate({ inputRange: [0, 0.1, 1], outputRange: [0, 0.5, 0] }), transform: [{ scale: ring.interpolate({ inputRange: [0, 1], outputRange: [1, 1.7] }) }],
          }}
        />
      ))}
      <Dot size={size} />
    </View>
  );
}

function Big({ d, label, color, ink, on, disabled, onPress }: { d: string; label: string; color: string; ink: string; on?: boolean; disabled?: boolean; onPress: () => void }) {
  return (
    <View style={{ alignItems: 'center', gap: 8, width: 96 }}>
      <Pressable
        accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: on, disabled: !!disabled }} disabled={disabled} onPress={onPress}
        style={({ pressed }) => [s.big, { backgroundColor: color, opacity: disabled ? 0.4 : pressed ? 0.8 : 1 }]}
      >
        <Icon d={d} size={26} color={ink} width={2} />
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
      <Page bottom>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, paddingHorizontal: 24 }}>
          <Voice moving size={132} />
          <T accessibilityRole="header" look="big" style={{ textAlign: 'center', paddingTop: 12 }}>{title}</T>
          <T muted style={{ textAlign: 'center' }}>{subtitle}</T>
          <T look="sm" muted>{computer}</T>
        </View>
        <View style={s.row}>
          <Big d={ICON.close} label={t.callDecline} color={C.badge} ink="#fff" onPress={onDecline} />
          <Big d={ICON.sessions} label={t.callReplyText} color={C.button} ink={C.text} onPress={onReplyText} />
          <Big d={ICON.phone} label={t.callAnswer} color={C.on} ink="#fff" onPress={onAnswer} />
        </View>
      </Page>
    );
  }
  const two = (n: number) => String(n).padStart(2, '0');
  return (
    <Page bottom>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={t.callTapToInterrupt} onPress={onBargeIn} style={{ alignItems: 'center', gap: 6, paddingHorizontal: 24, paddingVertical: 12 }}>
          <Voice moving={phase === 'speaking' || phase === 'listening'} size={88} />
          <T look="h2" one style={{ paddingTop: 8 }}>{liveTitle}</T>
          {status ? <T look="sm" color={error ? C.minus : C.muted} accessibilityLiveRegion="polite" style={{ textAlign: 'center' }}>{status}</T> : null}
          <T look="sm" muted>{`${two(Math.floor(callSec / 60))}:${two(callSec % 60)}`}</T>
        </Pressable>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 16, gap: 18 }}>
          {callLines.map((line) => (line.who === 'u'
            ? <View key={line.id} style={s.mine}><T selectable>{line.text}</T></View>
            : <T key={line.id} selectable style={{ lineHeight: 25 }}>{line.text}</T>))}
        </ScrollView>
        {textReply ? (
          <View style={s.pill}>
            <TextInput accessibilityLabel={copy.callText} placeholder={copy.callText} placeholderTextColor={C.muted} autoCorrect multiline value={textReply.value} onChangeText={textReply.onChange} style={s.input} />
            <Round light d={ICON.up} label={copy.send} disabled={textReply.busy || !textReply.value.trim()} onPress={textReply.onSend} />
          </View>
        ) : null}
        <View style={s.row}>
          <Big d={ICON.mic} label={callMuted ? t.callMuted : t.callMute} on={callMuted} disabled={!!textReply} color={callMuted ? C.text : C.button} ink={callMuted ? C.bg : C.text} onPress={onToggleMute} />
          <Big d={SPEAKER} label={t.callSpeaker} on={callSpeaker} disabled={!!textReply} color={callSpeaker ? C.text : C.button} ink={callSpeaker ? C.bg : C.text} onPress={onToggleSpeaker} />
          <Big d={ICON.close} label={t.callEnd} color={C.badge} ink="#fff" onPress={onEnd} />
        </View>
      </KeyboardAvoidingView>
    </Page>
  );
}

const s = StyleSheet.create({
  big: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', justifyContent: 'space-evenly', paddingTop: 12, paddingBottom: 20 },
  mine: { alignSelf: 'flex-end', maxWidth: '82%', paddingVertical: 10, paddingHorizontal: 16, borderRadius: 20, borderBottomRightRadius: 6, backgroundColor: C.mine },
  pill: { flexDirection: 'row', alignItems: 'flex-end', gap: 7, marginHorizontal: 16, borderWidth: 1, borderColor: C.edge, backgroundColor: C.field, borderRadius: 27, padding: 7 },
  input: { flex: 1, minHeight: 38, maxHeight: 120, paddingHorizontal: 10, paddingVertical: 8, color: C.text, fontFamily: FONTS.sans, fontSize: 16 },
});
