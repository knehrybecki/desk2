import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useI18n } from '../i18n';
import { liveTexts } from '../liveTexts';
import { FONTS, RADII, useTheme } from '../theme';
import { EmptyData } from './EmptyData';

export interface LiveSessionState {
  title: string;
  text: string;
  error: string;
  loading: boolean;
  selected: boolean;
  sending: boolean;
  refresh: () => void;
  dictation?: { recording: boolean; interim: string; error: string; toggle: () => Promise<void> };
}

/** desk/1 returns terminal snapshots, not structured conversation turns. */
export function LiveSessionContent({ session, draft, onChangeDraft, onSend }: {
  session: LiveSessionState;
  draft: string;
  onChangeDraft: (value: string) => void;
  onSend: () => void;
}) {
  const { theme } = useTheme();
  const { locale } = useI18n();
  const t = liveTexts(locale);
  const insets = useSafeAreaInsets();
  return <View style={styles.root}>
    <ScrollView style={styles.root} contentContainerStyle={[styles.output, { paddingLeft: 14 + insets.left, paddingRight: 14 + insets.right }]}>
      <Text style={{ color: theme.fgMuted, fontFamily: FONTS.sans, fontSize: 12 }}>{t.outputHint}</Text>
      {!session.selected ? <EmptyData text={t.session} /> :
        session.error ? <EmptyData text={session.error} /> :
          session.loading ? <EmptyData text={t.loading} /> :
            session.text ? <Text testID="live-output" selectable style={{ color: theme.fg, fontFamily: FONTS.mono, fontSize: 13, lineHeight: 19 }}>{session.text}</Text> :
              <EmptyData text={t.emptyOutput} />}
      <Pressable accessibilityRole="button" onPress={session.refresh} style={styles.button}>
        <Text style={{ color: theme.fgMuted, fontFamily: FONTS.sans }}>{t.refresh}</Text>
      </Pressable>
    </ScrollView>
    <View style={[styles.composer, { backgroundColor: theme.canvas, borderColor: theme.hairline, paddingBottom: 10 + insets.bottom, paddingLeft: 14 + insets.left, paddingRight: 14 + insets.right }]}>
      {session.dictation?.error ? <EmptyData text={session.dictation.error === 'permission' ? t.voicePermission : session.dictation.error === 'unavailable' ? t.voiceUnavailable : t.voiceError} /> : null}
      {session.dictation?.interim ? <Text style={{ color: theme.fgMuted, fontFamily: FONTS.sans }}>{session.dictation.interim}</Text> : null}
      <TextInput
        testID="live-message" accessibilityLabel={t.message} value={draft} onChangeText={onChangeDraft}
        placeholder={t.message} placeholderTextColor={theme.fgSubtle} multiline
        editable={session.selected && !session.sending}
        style={[styles.input, { color: theme.fg, backgroundColor: theme.elevated, borderColor: theme.hairlineStrong, fontFamily: FONTS.sans }]}
      />
      {session.dictation ? <Pressable accessibilityRole="button"
        disabled={!session.selected || session.sending} onPress={() => { void session.dictation?.toggle(); }} style={styles.button}>
        <Text style={{ color: theme.fgMuted, fontFamily: FONTS.sans }}>{session.dictation.recording ? t.stopDictation : t.dictate}</Text>
      </Pressable> : null}
      <Pressable accessibilityRole="button" disabled={!session.selected || session.sending || !draft.trim()}
        onPress={onSend} style={[styles.button, { backgroundColor: theme.ctaBg, opacity: !session.selected || session.sending || !draft.trim() ? 0.4 : 1 }]}>
        <Text style={{ color: theme.ctaFg, fontFamily: FONTS.sans }}>{session.sending ? t.sending : t.send}</Text>
      </Pressable>
    </View>
  </View>;
}
const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
  output: { padding: 14, gap: 12 },
  composer: { gap: 8, paddingTop: 10, borderTopWidth: 1 },
  input: { fontSize: 16, minHeight: 48, maxHeight: 160, padding: 12, borderWidth: 1, borderRadius: RADII.xl },
  button: { minHeight: 44, padding: 12, borderRadius: RADII.xl, alignItems: 'center', justifyContent: 'center' },
});
