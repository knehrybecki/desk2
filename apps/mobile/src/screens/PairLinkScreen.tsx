import { useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QrScanner } from '../components/QrScanner';
import { ScreenHeader } from '../components/ScreenHeader';
import { useI18n } from '../i18n';
import { liveTexts } from '../liveTexts';
import { FONTS, RADII, useTheme } from '../theme';

export function PairLinkScreen({ value, onChange, onSubmit, onScan, onBack }: {
  value: string; onChange: (value: string) => void; onSubmit: () => void | Promise<void>;
  onScan: (code: string) => void | Promise<void>; onBack: () => void;
}) {
  const { theme } = useTheme();
  const { locale } = useI18n();
  const t = liveTexts(locale);
  const insets = useSafeAreaInsets();
  const [busy, setBusy] = useState(false);
  const run = async (job: () => void | Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await job(); } finally { setBusy(false); }
  };
  return <View style={{ flex: 1, backgroundColor: theme.canvas }}>
    <ScreenHeader title={t.pairTitle} onBack={onBack} />
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 14, paddingBottom: 28 + insets.bottom, paddingLeft: 14 + insets.left, paddingRight: 14 + insets.right, gap: 16 }}>
      <Text style={{ color: theme.fgMuted, fontFamily: FONTS.sans, fontSize: 16, lineHeight: 24 }}>{t.pairHint}</Text>
      <QrScanner busy={busy} onCode={(code) => { void run(() => onScan(code)); }} />
      <TextInput accessibilityLabel={t.pairLabel} value={value} onChangeText={onChange}
        autoCapitalize="none" autoCorrect={false} secureTextEntry
        placeholder="desk://pair/…" placeholderTextColor={theme.fgSubtle}
        style={{ color: theme.fg, backgroundColor: theme.elevated, fontFamily: FONTS.mono, fontSize: 16, padding: 14, borderWidth: 1, borderColor: theme.hairline, borderRadius: RADII.xl }} />
      <Pressable accessibilityRole="button" disabled={busy || !value.trim()} onPress={() => run(onSubmit)}
        style={{ minHeight: 48, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.elevated, borderWidth: 1, borderColor: theme.hairline, borderRadius: RADII.xl, opacity: busy || !value.trim() ? 0.4 : 1 }}>
        <Text style={{ color: theme.fg, fontFamily: FONTS.sans, fontSize: 16 }}>{busy ? t.pairing : t.pairButton}</Text>
      </Pressable>
    </ScrollView>
  </View>;
}
