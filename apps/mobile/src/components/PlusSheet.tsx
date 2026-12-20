import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useI18n } from '../i18n';
import { FONTS, RADII, useTheme } from '../theme';
import type { QuickInsertItem } from '../types';
import { BottomSheet } from './BottomSheet';

interface PlusSheetProps {
  visible: boolean;
  items: QuickInsertItem[];
  onPick: (token: string) => void;
  onClose: () => void;
}

export function PlusSheet({ visible, items, onPick, onClose }: PlusSheetProps) {
  const { theme } = useTheme();
  const { t, locale } = useI18n();

  return (
    <BottomSheet visible={visible} onClose={onClose} title={t.plusSheetTitle}>
      <View style={styles.list}>
        {items.map((item) => (
          <Pressable
            key={item.token}
            onPress={() => onPick(item.token)}
            style={({ pressed }) => [
              styles.opt,
              {
                backgroundColor: pressed ? theme.elevated2 : theme.canvas,
                borderColor: pressed ? theme.hairlineStrong : theme.hairline,
              },
            ]}
          >
            <Text style={[styles.token, { color: theme.fg, fontFamily: FONTS.mono }]}>
              {item.token}
            </Text>
            <Text style={[styles.desc, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
              {locale === 'en' ? item.descEn : item.descPl}
            </Text>
          </Pressable>
        ))}
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: 6,
  },
  opt: {
    gap: 2,
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderRadius: RADII.xl,
    borderWidth: 1,
  },
  token: {
    fontSize: 13,
    fontWeight: '600',
  },
  desc: {
    fontSize: 12,
  },
});
