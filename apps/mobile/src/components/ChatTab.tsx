import { useEffect, useRef, useState } from 'react';
import {
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useI18n } from '../i18n';
import { FONTS, RADII, useTheme, withAlpha } from '../theme';
import type { ChatMessage, PermModeId, WorkedToolItem } from '../types';
import {
  ArrowUpIcon,
  CheckIcon,
  ChevronRightIcon,
  MicIcon,
  PencilIcon,
  PlusIcon,
  ShieldIcon,
  StopSquareIcon,
  TerminalChevronIcon,
} from './Icons';

interface ChatTabProps {
  mode: 'claude' | 'codex';
  workedOpen: boolean;
  workedTools: WorkedToolItem[];
  onToggleWorked: () => void;
  messages: ChatMessage[];
  draft: string;
  onChangeDraft: (text: string) => void;
  replying: boolean;
  listening: boolean;
  activeModelName: string;
  permId: PermModeId;
  onOpenPlus: () => void;
  onOpenModel: () => void;
  onToggleDictate: () => void;
  onSend: () => void;
}

/**
 * Monochrome chat tab + composer matching `Telefon.dc.html`
 * (`isTabClaude` and `isTabCodex`).
 */
export function ChatTab({
  mode,
  workedOpen,
  workedTools,
  onToggleWorked,
  messages,
  draft,
  onChangeDraft,
  replying,
  listening,
  activeModelName,
  permId,
  onOpenPlus,
  onOpenModel,
  onToggleDictate,
  onSend,
}: ChatTabProps) {
  const { theme, platformStyle } = useTheme();
  const { t, locale } = useI18n();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollViewInstance | null>(null);
  const [keyboardOpen, setKeyboardOpen] = useState(() => Keyboard.isVisible());
  const isAndroid = platformStyle === 'android';

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, () => setKeyboardOpen(true));
    const hideSub = Keyboard.addListener(hideEvent, () => setKeyboardOpen(false));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const cardRadius = isAndroid ? RADII.lg : RADII.card;
  const userRadius = isAndroid
    ? {
        borderTopLeftRadius: 14,
        borderTopRightRadius: 14,
        borderBottomRightRadius: 4,
        borderBottomLeftRadius: 14,
      }
    : { borderRadius: RADII.bubble };
  const compRadius = isAndroid ? RADII.bubble : RADII.composer;

  const shieldColor =
    permId === 'full'
      ? theme.amber
      : permId === 'ask'
        ? theme.emerald
        : theme.fgMuted;

  const sendDisabled = !replying && (listening || !draft.trim());

  useEffect(() => {
    if (messages.length > 0) {
      scrollRef.current?.scrollToEnd({ animated: true });
    }
  }, [messages]);

  return (
    <View style={styles.root}>
      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={[
          styles.body,
          {
            paddingLeft: 14 + insets.left,
            paddingRight: 14 + insets.right,
          },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {mode === 'claude' ? (
          <>
            <View
              style={[
                styles.card,
                {
                  backgroundColor: theme.elevated,
                  borderColor: theme.hairline,
                  borderRadius: cardRadius,
                },
              ]}
            >
              <Text style={[styles.cardHead, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                {t.workerUpdateHead}
                <Text style={{ color: theme.fg, fontWeight: '600' }}>testy</Text>
              </Text>
              <Text style={[styles.cardBody, { color: theme.fg, fontFamily: FONTS.sans }]}>
                {t.workerUpdateBody}
              </Text>
            </View>

            <Text style={[styles.prose, { color: theme.fg, fontFamily: FONTS.sans }]}>
              {t.claudeAfterWorker}
            </Text>

            <View
              style={[
                styles.card,
                {
                  backgroundColor: theme.elevated,
                  borderColor: theme.hairline,
                  borderRadius: cardRadius,
                },
              ]}
            >
              <Text style={[styles.cardHead, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                {t.subagentUpdateHead}
                <Text style={{ color: theme.fg, fontWeight: '600' }}>Explore</Text>
              </Text>
              <Text style={[styles.cardBody, { color: theme.fg, fontFamily: FONTS.sans }]}>
                {t.subagentUpdateBody}
              </Text>
            </View>

            <Text style={[styles.prose, { color: theme.fg, fontFamily: FONTS.sans }]}>
              {t.claudeAskPrPrefix}
              <Text style={styles.bold}>testy</Text>
              {t.claudeAskPrMid}
              <Text style={styles.bold}>Explore</Text>
              {t.claudeAskPrSuffix}
            </Text>
            <Text style={[styles.time, { color: theme.fgSubtle, fontFamily: FONTS.mono }]}>
              21:38
            </Text>

            <View style={styles.userWrap}>
              <View
                style={[
                  styles.userBubble,
                  userRadius,
                  { backgroundColor: theme.elevated2, borderColor: theme.hairline },
                ]}
              >
                <Text style={[styles.userText, { color: theme.fg, fontFamily: FONTS.sans }]}>
                  {t.userShipPr}
                </Text>
              </View>
            </View>

            <Pressable
              onPress={onToggleWorked}
              accessibilityRole="button"
              accessibilityState={{ expanded: workedOpen }}
              style={styles.workedBtn}
            >
              <Text style={[styles.workedTxt, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                {t.workedFor}
              </Text>
              <View
                style={{
                  transform: [{ rotate: workedOpen ? '90deg' : '0deg' }],
                }}
              >
                <ChevronRightIcon size={13} color={theme.fgMuted} strokeWidth={2} />
              </View>
            </Pressable>

            {workedOpen ? (
              <View
                style={[
                  styles.toolsBox,
                  { backgroundColor: theme.elevated, borderColor: theme.hairline },
                ]}
              >
                {workedTools.map((tl) => (
                  <View key={tl.id} style={styles.toolRow}>
                    <View style={styles.toolLeft}>
                      <CheckIcon size={13} color={theme.fgMuted} strokeWidth={1.8} />
                      <Text
                        style={[
                          styles.toolLabel,
                          { color: theme.fgMuted, fontFamily: FONTS.sans },
                        ]}
                        numberOfLines={1}
                      >
                        {locale === 'en' ? tl.labelEn : tl.labelPl}
                      </Text>
                    </View>
                    <Text
                      style={[
                        styles.toolMeta,
                        {
                          color: tl.tone === 'emerald' ? theme.emerald : theme.fgSubtle,
                          fontFamily: FONTS.mono,
                        },
                      ]}
                    >
                      {tl.meta}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}

            <View style={styles.cmdLine}>
              <View style={styles.cmdLeft}>
                <TerminalChevronIcon size={14} color={theme.fgMuted} />
                <Text
                  style={[styles.cmdTxt, { color: theme.fgMuted, fontFamily: FONTS.sans }]}
                  numberOfLines={1}
                >
                  {t.ranPrefix}
                  <Text style={{ color: theme.fg, fontFamily: FONTS.mono, fontSize: 12 }}>
                    gh pr create --fill
                  </Text>
                </Text>
              </View>
              <Text style={[styles.cmdOk, { color: theme.emerald, fontFamily: FONTS.mono }]}>
                ✓ #418
              </Text>
            </View>

            <Text style={[styles.prose, { color: theme.fg, fontFamily: FONTS.sans }]}>
              {t.prOpenedPrefix}
              <Text style={styles.bold}>{t.prOpenedTitle}</Text>
              {t.prOpenedSuffix}
            </Text>
          </>
        ) : (
          <>
            <View
              style={[
                styles.card,
                {
                  backgroundColor: theme.elevated,
                  borderColor: theme.hairline,
                  borderRadius: cardRadius,
                },
              ]}
            >
              <Text style={[styles.cardHead, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                {t.codexTaskHead}
                <Text style={{ color: theme.fg, fontWeight: '600' }}>{t.resumeTitle}</Text>
              </Text>
              <Text style={[styles.cardBody, { color: theme.fg, fontFamily: FONTS.sans }]}>
                {t.codexTaskBody}
              </Text>
            </View>

            <View style={styles.cmdLine}>
              <View style={styles.cmdLeft}>
                <PencilIcon size={13} color={theme.fgMuted} />
                <Text
                  style={[styles.cmdTxt, { color: theme.fgMuted, fontFamily: FONTS.sans }]}
                  numberOfLines={1}
                >
                  {t.editedPrefix}
                  <Text style={{ color: theme.fg, fontFamily: FONTS.mono, fontSize: 12 }}>
                    tests/queue.test.ts
                  </Text>
                </Text>
              </View>
              <Text style={[styles.cmdOk, { color: theme.emerald, fontFamily: FONTS.mono }]}>
                +48
              </Text>
            </View>

            <View style={styles.cmdLine}>
              <View style={styles.cmdLeft}>
                <TerminalChevronIcon size={14} color={theme.fgMuted} />
                <Text
                  style={[styles.cmdTxt, { color: theme.fgMuted, fontFamily: FONTS.sans }]}
                  numberOfLines={1}
                >
                  {t.ranPrefix}
                  <Text style={{ color: theme.fg, fontFamily: FONTS.mono, fontSize: 12 }}>
                    pnpm test -- queue
                  </Text>
                </Text>
              </View>
              <Text style={[styles.cmdOk, { color: theme.emerald, fontFamily: FONTS.mono }]}>
                ✓ 11/11
              </Text>
            </View>

            <Text style={[styles.prose, { color: theme.fg, fontFamily: FONTS.sans }]}>
              {t.codexSummaryPrefix}
              <Text style={styles.bold}>event.id</Text>
              {t.codexSummarySuffix}
            </Text>
            <Text style={[styles.time, { color: theme.fgSubtle, fontFamily: FONTS.mono }]}>
              21:36
            </Text>
          </>
        )}

        {messages.map((m) =>
          m.role === 'user' ? (
            <View key={m.id} style={styles.userWrap}>
              <View
                style={[
                  styles.userBubble,
                  userRadius,
                  { backgroundColor: theme.elevated2, borderColor: theme.hairline },
                ]}
              >
                <Text style={[styles.userText, { color: theme.fg, fontFamily: FONTS.sans }]}>
                  {m.text}
                </Text>
              </View>
            </View>
          ) : (
            <View key={m.id} style={styles.agentTurn}>
              <Text style={[styles.prose, { color: theme.fg, fontFamily: FONTS.sans }]}>
                {m.text}
              </Text>
              <Text
                style={[
                  styles.turnTime,
                  { color: theme.fgSubtle, fontFamily: FONTS.mono },
                ]}
              >
                {m.streaming ? t.typing : m.time}
              </Text>
            </View>
          )
        )}
      </ScrollView>

      {/* Composer */}
      <View
        style={[
          styles.compWrap,
          {
            backgroundColor: theme.canvas,
            borderTopColor: theme.hairline,
            paddingLeft: 12 + insets.left,
            paddingRight: 12 + insets.right,
            paddingBottom: keyboardOpen ? 8 : Math.max(insets.bottom + 4, 8),
          },
        ]}
      >
        <View
          style={[
            styles.comp,
            {
              backgroundColor: theme.elevated,
              borderColor: theme.hairlineStrong,
              borderRadius: compRadius,
            },
          ]}
        >
          <TextInput
            value={draft}
            onChangeText={onChangeDraft}
            multiline
            placeholder={t.composerPlaceholder}
            placeholderTextColor={theme.fgSubtle}
            accessibilityLabel={t.composerPlaceholder}
            style={[
              styles.input,
              { color: theme.fg, fontFamily: FONTS.sans },
            ]}
          />
          <View style={styles.compRow}>
            <Pressable
              onPress={onOpenPlus}
              accessibilityRole="button"
              accessibilityLabel={t.composerAttachAria}
              style={({ pressed }) => [
                styles.compIco,
                {
                  backgroundColor: theme.elevated2,
                  borderColor: pressed ? theme.hairlineStrong : theme.hairline,
                },
              ]}
            >
              <PlusIcon size={17} color={theme.fgMuted} strokeWidth={1.9} />
            </Pressable>

            <Pressable
              onPress={onOpenModel}
              accessibilityRole="button"
              accessibilityLabel={t.composerModelAria}
              style={({ pressed }) => [
                styles.modelChip,
                {
                  backgroundColor: theme.elevated2,
                  borderColor: pressed ? theme.hairlineStrong : theme.hairline,
                },
              ]}
            >
              <ShieldIcon size={14} color={shieldColor} />
              <Text
                style={[styles.modelTxt, { color: theme.fg, fontFamily: FONTS.sans }]}
                numberOfLines={1}
              >
                {activeModelName}
              </Text>
            </Pressable>

            <View style={{ flex: 1 }} />

            <Pressable
              onPress={onToggleDictate}
              accessibilityRole="button"
              accessibilityState={{ selected: listening }}
              accessibilityLabel={t.composerDictateAria}
              style={({ pressed }) => [
                styles.compIco,
                {
                  backgroundColor: pressed ? theme.elevated2 : 'transparent',
                  borderColor: listening ? withAlpha(theme.amber, 0.45) : 'transparent',
                },
              ]}
            >
              <MicIcon size={17} color={listening ? theme.amber : theme.fgMuted} />
            </Pressable>

            <Pressable
              onPress={onSend}
              disabled={sendDisabled}
              accessibilityRole="button"
              accessibilityLabel={replying ? t.composerStopAria : t.composerSendAria}
              style={[
                styles.sendBtn,
                {
                  backgroundColor: theme.ctaBg,
                  opacity: sendDisabled ? 0.38 : 1,
                },
              ]}
            >
              {replying ? (
                <StopSquareIcon size={14} color={theme.ctaFg} />
              ) : (
                <ArrowUpIcon size={17} color={theme.ctaFg} strokeWidth={2} />
              )}
            </Pressable>
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minHeight: 0,
  },
  scroll: {
    flex: 1,
  },
  body: {
    paddingVertical: 10,
    paddingHorizontal: 14,
    gap: 10,
    paddingBottom: 18,
  },
  card: {
    paddingVertical: 10,
    paddingHorizontal: 13,
    borderWidth: 1,
    gap: 4,
  },
  cardHead: {
    fontSize: 13,
    lineHeight: 18,
  },
  cardBody: {
    fontSize: 15,
    lineHeight: 22,
  },
  prose: {
    fontSize: 15,
    lineHeight: 22,
  },
  bold: {
    fontWeight: '600',
  },
  time: {
    fontSize: 12,
    marginTop: -4,
  },
  userWrap: {
    alignItems: 'flex-end',
  },
  userBubble: {
    maxWidth: '82%',
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderWidth: 1,
  },
  userText: {
    fontSize: 15,
    lineHeight: 21,
  },
  workedBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingVertical: 2,
    alignSelf: 'flex-start',
  },
  workedTxt: {
    fontSize: 13,
  },
  toolsBox: {
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: RADII.xl,
    borderWidth: 1,
    gap: 6,
  },
  toolRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  toolLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    flex: 1,
    minWidth: 0,
  },
  toolLabel: {
    fontSize: 13,
    flex: 1,
  },
  toolMeta: {
    fontSize: 11,
  },
  cmdLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingVertical: 2,
  },
  cmdLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    flex: 1,
    minWidth: 0,
  },
  cmdTxt: {
    fontSize: 13,
    flex: 1,
  },
  cmdOk: {
    fontSize: 12,
  },
  agentTurn: {
    gap: 4,
  },
  turnTime: {
    fontSize: 12,
  },
  compWrap: {
    paddingTop: 8,
    borderTopWidth: 1,
  },
  comp: {
    borderWidth: 1,
    paddingTop: 11,
    paddingBottom: 9,
    paddingLeft: 14,
    paddingRight: 10,
    gap: 8,
  },
  input: {
    fontSize: 15,
    lineHeight: 21,
    minHeight: 42,
    maxHeight: 92,
    padding: 0,
    textAlignVertical: 'top',
  },
  compRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  compIco: {
    width: 34,
    height: 34,
    borderRadius: RADII.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modelChip: {
    height: 34,
    paddingLeft: 9,
    paddingRight: 11,
    borderRadius: RADII.pill,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: 165,
  },
  modelTxt: {
    fontSize: 13,
    fontWeight: '600',
  },
  sendBtn: {
    width: 34,
    height: 34,
    borderRadius: RADII.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
