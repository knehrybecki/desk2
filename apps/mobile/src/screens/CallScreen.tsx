import { useEffect, useState } from 'react';
import {
  Animated,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { mapAvatarState } from '@desk2/protocol';
import type { CallPhase } from '../callLogic';
import { Avatar } from '../components/Avatar';
import {
  ChatBubbleIcon,
  CloseIcon,
  CloudIcon,
  MicIcon,
  PhoneIcon,
  SpeakerIcon,
} from '../components/Icons';
import { useI18n } from '../i18n';
import { liveTexts } from '../liveTexts';
import { FONTS, RADII, useTheme, withAlpha } from '../theme';
import type { CallLine, HostRouteDisplay } from '../types';

interface CallScreenProps {
  callState: 'ringing' | 'live';
  callSec: number;
  callLines: CallLine[];
  scriptLength: number;
  callMuted: boolean;
  callSpeaker: boolean;
  callApproved: boolean;
  /** A real call replaces the demo texts and hides the demo-only "approve by voice". */
  real?: {
    title: string;
    subtitle: string;
    liveTitle: string;
    /** What the agent is doing now ("Słucham…", "Agent myśli…"), null for nothing. */
    status: string | null;
    /** Machine state is independent of translated status text. */
    phase?: CallPhase;
    error?: string | null;
    onBargeIn: () => void;
    textReply?: { value: string; busy: boolean; onChange: (value: string) => void; onSend: () => void };
  };
  route: HostRouteDisplay;
  onDecline: () => void;
  onReplyText: () => void;
  onAnswer: () => void;
  onToggleMute: () => void;
  onToggleSpeaker: () => void;
  onApproveVoice: () => void;
  onEnd: () => void;
}

const WAVE_DELAYS = [0, 180, 320, 460, 260, 120, 380];

/** Incoming agent call screen matching `isPolaczenie` in Telefon.dc.html. */
export function CallScreen({
  callState,
  callSec,
  callLines,
  scriptLength,
  callMuted,
  callSpeaker,
  callApproved,
  real,
  route,
  onDecline,
  onReplyText,
  onAnswer,
  onToggleMute,
  onToggleSpeaker,
  onApproveVoice,
  onEnd,
}: CallScreenProps) {
  const { theme, platformStyle, reducedMotion } = useTheme();
  const { t, locale } = useI18n();
  const copy = liveTexts(locale);
  const insets = useSafeAreaInsets();
  const btnRadius = platformStyle === 'android' ? RADII.pill : RADII.xl;
  const topInset =
    Platform.OS === 'android'
      ? Math.max(insets.top, RNStatusBar.currentHeight ?? 0)
      : insets.top;

  const [ring1] = useState(() => new Animated.Value(0));
  const [ring2] = useState(() => new Animated.Value(0));
  const [waveBars] = useState(() => WAVE_DELAYS.map(() => new Animated.Value(0.35)));

  useEffect(() => {
    if (callState !== 'ringing' || reducedMotion) {
      ring1.setValue(0.2);
      ring2.setValue(0.5);
      return;
    }

    const startRing = (val: Animated.Value, delayMs: number) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(delayMs),
          Animated.timing(val, {
            toValue: 1,
            duration: 2400,
            useNativeDriver: true,
          }),
          Animated.timing(val, {
            toValue: 0,
            duration: 0,
            useNativeDriver: true,
          }),
        ])
      );

    ring1.setValue(0);
    ring2.setValue(0);
    const a1 = startRing(ring1, 0);
    const a2 = startRing(ring2, 1200);
    a1.start();
    a2.start();
    return () => {
      a1.stop();
      a2.stop();
    };
  }, [callState, reducedMotion, ring1, ring2]);

  useEffect(() => {
    if (callState !== 'live' || reducedMotion) {
      waveBars.forEach((b, i) => b.setValue(0.35 + (i % 3) * 0.22));
      return;
    }

    const loops = waveBars.map((bar, idx) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(WAVE_DELAYS[idx]),
          Animated.timing(bar, {
            toValue: 1,
            duration: 550,
            useNativeDriver: true,
          }),
          Animated.timing(bar, {
            toValue: 0.25,
            duration: 550,
            useNativeDriver: true,
          }),
        ])
      )
    );
    loops.forEach((l) => l.start());
    return () => {
      loops.forEach((l) => l.stop());
    };
  }, [callState, reducedMotion, waveBars]);

  const callMin = String(Math.floor(callSec / 60)).padStart(2, '0');
  const callSecStr = String(callSec % 60).padStart(2, '0');
  const waitingLine = real ? false : callState === 'live' && callLines.length < scriptLength;

  const liveAvatarState = mapAvatarState(real
    ? { status: real.phase, error: real.error }
    : { speaking: waitingLine });
  const ringColor = theme.agentClaudeMark;

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      style={[
        styles.root,
        {
          backgroundColor: theme.canvas,
          paddingTop: topInset + 20,
          paddingBottom: insets.bottom + 20,
          paddingLeft: 22 + insets.left,
          paddingRight: 22 + insets.right,
        },
      ]}
    >
      {real && callState === 'ringing' && <Text style={{color:theme.fgMuted,fontSize:12,textAlign:'center'}}>{copy.callDelivery}</Text>}
      {callState === 'ringing' ? (
        <>
          <View
            style={[
              styles.chip,
              { backgroundColor: theme.elevated, borderColor: theme.hairline },
            ]}
          >
            {route.isLan ? (
              <View style={[styles.dot, { backgroundColor: theme.emerald }]} />
            ) : (
              <CloudIcon size={13} color={theme.fgMuted} />
            )}
            <Text style={[styles.chipTxt, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
              {route.short}
            </Text>
          </View>

          <View style={styles.top}>
            <View
              style={[
                styles.ringFrame,
                { backgroundColor: withAlpha(ringColor, 0.14) },
              ]}
            >
              <Animated.View
                style={[
                  styles.pulseRing,
                  {
                    borderColor: withAlpha(ringColor, 0.55),
                    opacity: ring1.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.9, 0],
                    }),
                    transform: [
                      {
                        scale: ring1.interpolate({
                          inputRange: [0, 1],
                          outputRange: [0.78, 1.28],
                        }),
                      },
                    ],
                  },
                ]}
              />
              <Animated.View
                style={[
                  styles.pulseRing,
                  {
                    borderColor: withAlpha(ringColor, 0.55),
                    opacity: ring2.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.9, 0],
                    }),
                    transform: [
                      {
                        scale: ring2.interpolate({
                          inputRange: [0, 1],
                          outputRange: [0.78, 1.28],
                        }),
                      },
                    ],
                  },
                ]}
              />

              <View
                style={[
                  styles.avRing,
                  { borderColor: withAlpha(ringColor, 0.28) },
                ]}
              >
                <Avatar id="bot-blob-orange" size="xl" round waitingForApproval />
                <View
                  style={[
                    styles.badgeWrap,
                    {
                      backgroundColor: theme.stage,
                      borderColor: theme.stage,
                    },
                  ]}
                >
                  <Avatar id="claude" size="sm" round waitingForApproval />
                </View>
              </View>
            </View>

            <Text style={[styles.title, { color: theme.fg, fontFamily: FONTS.sans }]}>
              {real ? real.title : t.callTitle}
            </Text>
            <Text style={[styles.sub, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
              {real ? real.subtitle : t.callSub}
            </Text>
          </View>

          <View style={[styles.controls, { paddingBottom: 12 }]}>
            <View style={styles.row}>
              <View style={styles.act}>
                <Pressable
                  onPress={onDecline}
                  accessibilityRole="button"
                  accessibilityLabel={t.callDecline}
                  style={({ pressed }) => [
                    styles.circle,
                    { backgroundColor: theme.rose, opacity: pressed ? 0.85 : 1 },
                  ]}
                >
                  <CloseIcon size={24} color={theme.stage} strokeWidth={2.2} />
                </Pressable>
                <Text style={[styles.actLbl, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                  {t.callDecline}
                </Text>
              </View>

              <View style={styles.act}>
                <Pressable
                  onPress={onReplyText}
                  accessibilityRole="button"
                  accessibilityLabel={t.callReplyText}
                  style={({ pressed }) => [
                    styles.circle,
                    {
                      backgroundColor: pressed ? theme.elevated2 : theme.elevated,
                      borderColor: theme.hairlineStrong,
                      borderWidth: 1,
                    },
                  ]}
                >
                  <ChatBubbleIcon size={22} color={theme.fg} />
                </Pressable>
                <Text style={[styles.actLbl, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                  {t.callReplyText}
                </Text>
              </View>

              <View style={styles.act}>
                <Pressable
                  onPress={onAnswer}
                  accessibilityRole="button"
                  accessibilityLabel={t.callAnswer}
                  style={({ pressed }) => [
                    styles.circle,
                    { backgroundColor: theme.emerald, opacity: pressed ? 0.85 : 1 },
                  ]}
                >
                  <PhoneIcon size={22} color={theme.stage} />
                </Pressable>
                <Text style={[styles.actLbl, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                  {t.callAnswer}
                </Text>
              </View>
            </View>
          </View>
        </>
      ) : (
        <>
          <View style={styles.topLive}>
            <View style={styles.avLiveWrap}>
              <Avatar
                id="bot-blob-orange"
                size="lg"
                round
                state={liveAvatarState}
              />
              <View
                style={[
                  styles.badgeWrapLive,
                  {
                    backgroundColor: theme.stage,
                    borderColor: theme.stage,
                  },
                ]}
              >
                <Avatar id="claude" size="xs" round state={liveAvatarState} />
              </View>
            </View>
            <Text style={[styles.titleLive, { color: theme.fg, fontFamily: FONTS.sans }]}>
              {real ? real.liveTitle : t.callLiveTitle}
            </Text>
            <Pressable
              style={styles.wave}
              disabled={!real}
              onPress={real?.onBargeIn}
              accessibilityRole="button"
              accessibilityLabel={real ? t.callTapToInterrupt : undefined}
            >
              {waveBars.map((val, idx) => (
                <Animated.View
                  key={idx}
                  style={[
                    styles.waveBar,
                    {
                      backgroundColor: ringColor,
                      transform: [{ scaleY: val }],
                    },
                  ]}
                />
              ))}
            </Pressable>
            {real?.status ? (
              <Text style={[styles.speakingTxt, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
                {real.status}
              </Text>
            ) : null}
            <Text style={[styles.timer, { color: theme.emerald, fontFamily: FONTS.mono }]}>
              {callMin}:{callSecStr}
            </Text>
          </View>

          <ScrollView
            style={[
              styles.transcript,
              {
                borderTopColor: theme.hairline,
                borderBottomColor: theme.hairline,
              },
            ]}
            contentContainerStyle={styles.transcriptContent}
            showsVerticalScrollIndicator={false}
          >
            {callLines.map((cl) => {
              const isUser = cl.who === 'u';
              return (
                <View
                  key={cl.id}
                  style={[
                    styles.lineBubble,
                    isUser ? styles.lineUser : styles.lineAgent,
                    {
                      backgroundColor: isUser ? theme.elevated2 : theme.elevated,
                      borderColor: isUser ? theme.hairlineStrong : theme.hairline,
                    },
                  ]}
                >
                  <Text style={[styles.lineTxt, { color: theme.fg, fontFamily: FONTS.sans }]}>
                    {cl.text}
                  </Text>
                </View>
              );
            })}
            {waitingLine ? (
              <Text
                style={[
                  styles.speakingTxt,
                  { color: theme.fgSubtle, fontFamily: FONTS.sans },
                ]}
              >
                {t.callSpeaking}
              </Text>
            ) : null}
          </ScrollView>

          {real?.textReply ? (
            <View style={[styles.textReply, {borderColor: theme.hairline}]}>
              <TextInput
                accessibilityLabel={copy.callText}
                placeholder={copy.callText}
                placeholderTextColor={theme.fgMuted}
                multiline
                value={real.textReply.value}
                onChangeText={real.textReply.onChange}
                style={[styles.textInput, {color: theme.fg, backgroundColor: theme.elevated, fontFamily: FONTS.sans}]}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={copy.send}
                disabled={real.textReply.busy || !real.textReply.value.trim()}
                onPress={real.textReply.onSend}
                style={[styles.textSend, {backgroundColor: theme.ctaBg, opacity: real.textReply.busy || !real.textReply.value.trim() ? 0.45 : 1}]}
              >
                <Text style={{color: theme.ctaFg, fontFamily: FONTS.sans}}>{copy.send}</Text>
              </Pressable>
            </View>
          ) : null}
          <View style={styles.controls}>
            {!callApproved && !real ? (
              <Pressable
                onPress={onApproveVoice}
                style={({ pressed }) => [
                  styles.primaryBtn,
                  {
                    backgroundColor: theme.ctaBg,
                    borderRadius: btnRadius,
                    opacity: pressed ? 0.9 : 1,
                  },
                ]}
              >
                <Text style={[styles.primaryTxt, { color: theme.ctaFg, fontFamily: FONTS.sans }]}>
                  {t.callApproveVoice}
                </Text>
              </Pressable>
            ) : null}

            <View style={styles.row}>
              <View style={styles.act}>
                <Pressable
                  onPress={onToggleMute}
                  disabled={!!real?.textReply}
                  accessibilityRole="button"
                  accessibilityState={{ selected: callMuted }}
                  style={[
                    styles.circleSm,
                    {
                      backgroundColor: callMuted ? theme.ctaBg : theme.elevated,
                      borderColor: callMuted ? 'transparent' : theme.hairlineStrong,
                      borderWidth: 1,
                    },
                  ]}
                >
                  <MicIcon size={19} color={callMuted ? theme.ctaFg : theme.fg} />
                </Pressable>
                <Text style={[styles.actLbl, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                  {callMuted ? t.callMuted : t.callMute}
                </Text>
              </View>

              <View style={styles.act}>
                <Pressable
                  onPress={onToggleSpeaker}
                  disabled={!!real?.textReply}
                  accessibilityRole="button"
                  accessibilityState={{ selected: callSpeaker }}
                  style={[
                    styles.circleSm,
                    {
                      backgroundColor: callSpeaker ? theme.ctaBg : theme.elevated,
                      borderColor: callSpeaker ? 'transparent' : theme.hairlineStrong,
                      borderWidth: 1,
                    },
                  ]}
                >
                  <SpeakerIcon size={19} color={callSpeaker ? theme.ctaFg : theme.fg} />
                </Pressable>
                <Text style={[styles.actLbl, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                  {t.callSpeaker}
                </Text>
              </View>

              <View style={styles.act}>
                <Pressable
                  onPress={onEnd}
                  accessibilityRole="button"
                  accessibilityLabel={t.callEnd}
                  style={({ pressed }) => [
                    styles.circleSm,
                    { backgroundColor: theme.rose, opacity: pressed ? 0.85 : 1 },
                  ]}
                >
                  <CloseIcon size={20} color={theme.stage} strokeWidth={2.2} />
                </Pressable>
                <Text style={[styles.actLbl, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                  {t.callEnd}
                </Text>
              </View>
            </View>
          </View>
        </>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  textReply: {width:'100%', flexDirection:'row', gap:10, paddingVertical:12, borderBottomWidth:1},
  textInput: {flex:1, minHeight:44, maxHeight:110, fontSize:16, padding:10, borderRadius:RADII.xl},
  textSend: {minHeight:44, paddingHorizontal:16, borderRadius:RADII.xl, justifyContent:'center'},
  root: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: RADII.pill,
  },
  chipTxt: {
    fontSize: 12,
  },
  top: {
    alignItems: 'center',
    gap: 14,
    marginTop: 12,
  },
  topLive: {
    alignItems: 'center',
    gap: 10,
    marginTop: 4,
  },
  ringFrame: {
    width: 148,
    height: 148,
    borderRadius: RADII.pill,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  pulseRing: {
    position: 'absolute',
    left: 10,
    right: 10,
    top: 10,
    bottom: 10,
    borderRadius: RADII.pill,
    borderWidth: 1.5,
  },
  avRing: {
    borderRadius: RADII.pill,
    borderWidth: 4,
    position: 'relative',
  },
  avLiveWrap: {
    position: 'relative',
  },
  badgeWrap: {
    position: 'absolute',
    right: -6,
    bottom: -6,
    borderRadius: RADII.pill,
    borderWidth: 3,
  },
  badgeWrapLive: {
    position: 'absolute',
    right: -4,
    bottom: -4,
    borderRadius: RADII.pill,
    borderWidth: 2.5,
  },
  title: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '600',
    letterSpacing: -0.44,
    textAlign: 'center',
  },
  titleLive: {
    fontSize: 19,
    fontWeight: '600',
    letterSpacing: -0.3,
    textAlign: 'center',
  },
  sub: {
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
    maxWidth: 290,
  },
  wave: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 22,
  },
  waveBar: {
    width: 4,
    height: 22,
    borderRadius: RADII.pill,
  },
  timer: {
    fontSize: 14,
    fontVariant: ['tabular-nums'],
  },
  transcript: {
    flex: 1,
    width: '100%',
    marginVertical: 12,
    borderTopWidth: 1,
    borderBottomWidth: 1,
  },
  transcriptContent: {
    paddingVertical: 12,
    gap: 10,
  },
  lineBubble: {
    maxWidth: '90%',
    paddingVertical: 10,
    paddingHorizontal: 13,
    borderRadius: RADII.card,
    borderWidth: 1,
  },
  lineAgent: {
    alignSelf: 'flex-start',
  },
  lineUser: {
    alignSelf: 'flex-end',
  },
  lineTxt: {
    fontSize: 14.5,
    lineHeight: 20,
  },
  speakingTxt: {
    fontSize: 12,
    alignSelf: 'flex-start',
    paddingHorizontal: 4,
  },
  controls: {
    width: '100%',
    gap: 12,
  },
  primaryBtn: {
    width: '100%',
    minHeight: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryTxt: {
    fontSize: 15,
    fontWeight: '600',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-around',
    gap: 10,
    width: '100%',
  },
  act: {
    alignItems: 'center',
    gap: 7,
  },
  actLbl: {
    fontSize: 12,
  },
  circle: {
    width: 62,
    height: 62,
    borderRadius: RADII.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  circleSm: {
    width: 52,
    height: 52,
    borderRadius: RADII.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
