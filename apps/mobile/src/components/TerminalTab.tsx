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
import { FONTS, RADII, useTheme } from '../theme';
import type { TermLine } from '../types';

interface TerminalTabProps {
  lines: TermLine[];
  input: string;
  ctrlActive: boolean;
  onChangeInput: (text: string) => void;
  onSubmitCommand: () => void;
  onPressKey: (label: string) => void;
  onPressLocalhost: () => void;
}

const KEY_LABELS = ['Esc', 'Tab', 'Ctrl', '↑', '↓', '←', '→', '|', '~'];

/** Terminal tab matching `.ph-term` and `.ph-keybar` in Telefon.dc.html. */
export function TerminalTab({
  lines,
  input,
  ctrlActive,
  onChangeInput,
  onSubmitCommand,
  onPressKey,
  onPressLocalhost,
}: TerminalTabProps) {
  const { theme } = useTheme();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollViewInstance | null>(null);
  const [keyboardOpen, setKeyboardOpen] = useState(() => Keyboard.isVisible());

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

  useEffect(() => {
    scrollRef.current?.scrollToEnd({ animated: true });
  }, [lines]);

  return (
    <View style={[styles.root, { backgroundColor: theme.terminalBg }]}>
      <ScrollView
        ref={scrollRef}
        style={styles.out}
        contentContainerStyle={[
          styles.outContent,
          {
            paddingLeft: 14 + insets.left,
            paddingRight: 14 + insets.right,
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {lines.map((line) => {
          if (line.kind === 'link') {
            return (
              <Pressable key={line.id} onPress={onPressLocalhost} style={styles.linkBtn}>
                <Text
                  style={[
                    styles.linkTxt,
                    { color: theme.emerald, fontFamily: FONTS.mono },
                  ]}
                >
                  {line.text}
                </Text>
              </Pressable>
            );
          }

          const color =
            line.kind === 'cmd'
              ? theme.fg
              : line.kind === 'ok'
                ? theme.emerald
                : line.kind === 'err'
                  ? theme.rose
                  : line.kind === 'muted'
                    ? theme.fgMuted
                    : theme.terminalFg;

          return (
            <Text
              key={line.id}
              style={[
                styles.line,
                line.kind === 'cmd' && styles.lineCmd,
                { color, fontFamily: FONTS.mono },
              ]}
            >
              {line.text}
            </Text>
          );
        })}
      </ScrollView>

      <View
        style={[
          styles.prompt,
          {
            backgroundColor: theme.terminalBg,
            borderTopColor: theme.hairline,
            paddingLeft: 14 + insets.left,
            paddingRight: 14 + insets.right,
          },
        ]}
      >
        <Text style={[styles.dollar, { color: theme.emerald, fontFamily: FONTS.mono }]}>
          $
        </Text>
        <TextInput
          value={input}
          onChangeText={onChangeInput}
          onSubmitEditing={onSubmitCommand}
          returnKeyType="send"
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel={t.termInputAria}
          placeholder={t.termPlaceholder}
          placeholderTextColor={theme.fgSubtle}
          style={[styles.input, { color: theme.fg, fontFamily: FONTS.mono }]}
        />
      </View>

      <View
        style={[
          styles.keybarWrap,
          {
            backgroundColor: theme.elevated,
            borderTopColor: theme.hairline,
            paddingBottom: keyboardOpen ? 0 : insets.bottom,
          },
        ]}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={[
            styles.keybar,
            {
              paddingLeft: 8 + insets.left,
              paddingRight: 8 + insets.right,
            },
          ]}
        >
          {KEY_LABELS.map((label) => {
            const on = label === 'Ctrl' && ctrlActive;
            return (
              <Pressable
                key={label}
                onPress={() => onPressKey(label)}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                style={({ pressed }) => [
                  styles.key,
                  {
                    backgroundColor: on ? theme.ctaBg : theme.elevated2,
                    borderColor: on
                      ? 'transparent'
                      : pressed
                        ? theme.hairlineStrong
                        : theme.hairline,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.keyTxt,
                    {
                      color: on ? theme.ctaFg : theme.fg,
                      fontFamily: FONTS.mono,
                    },
                  ]}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minHeight: 0,
  },
  out: {
    flex: 1,
  },
  outContent: {
    paddingVertical: 12,
    paddingHorizontal: 14,
    gap: 3,
  },
  line: {
    fontSize: 12.5,
    lineHeight: 19.5,
  },
  lineCmd: {
    fontWeight: '500',
    marginTop: 4,
  },
  linkBtn: {
    paddingVertical: 1,
    alignSelf: 'flex-start',
  },
  linkTxt: {
    fontSize: 12.5,
    lineHeight: 19.5,
    textDecorationLine: 'underline',
  },
  prompt: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 8,
    borderTopWidth: 1,
  },
  dollar: {
    fontSize: 12.5,
  },
  input: {
    flex: 1,
    minWidth: 0,
    fontSize: 13,
    paddingVertical: 2,
  },
  keybarWrap: {
    borderTopWidth: 1,
  },
  keybar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 7,
    paddingHorizontal: 8,
  },
  key: {
    minWidth: 38,
    height: 34,
    paddingHorizontal: 9,
    borderRadius: RADII.key,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyTxt: {
    fontSize: 12,
    fontWeight: '500',
  },
});
