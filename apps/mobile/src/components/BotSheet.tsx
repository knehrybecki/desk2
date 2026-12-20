import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatString, useI18n } from '../i18n';
import { FONTS, RADII, useTheme } from '../theme';
import type { BotCard } from '../types';
import { Avatar } from './Avatar';
import { BottomSheet } from './BottomSheet';

interface BotSheetProps {
  visible: boolean;
  bot: BotCard | null;
  onOpenSession: (bot: BotCard) => void;
  onClose: () => void;
}

export function BotSheet({ visible, bot, onOpenSession, onClose }: BotSheetProps) {
  const { theme, platformStyle } = useTheme();
  const { t, locale } = useI18n();
  if (!bot) return null;

  const name = locale === 'en' ? bot.nameEn : bot.namePl;
  const detail = locale === 'en' ? bot.detailEn : bot.detailPl;
  const time = locale === 'en' ? bot.timeEn : bot.timePl;
  const btnRadius = platformStyle === 'android' ? RADII.pill : RADII.xl;

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      titleNode={
        <View style={styles.titleRow}>
          <Avatar id={bot.av} size="sm" />
          <Text
            style={[styles.title, { color: theme.fg, fontFamily: FONTS.sans }]}
            numberOfLines={1}
          >
            {name}
          </Text>
        </View>
      }
    >
      <Text style={[styles.detail, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
        {detail}
      </Text>
      <View
        style={[
          styles.chip,
          { backgroundColor: theme.canvas, borderColor: theme.hairline },
        ]}
      >
        <Text style={[styles.chipText, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
          {formatString(t.botLastRun, { time })}
        </Text>
      </View>
      <Pressable
        onPress={() => onOpenSession(bot)}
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
          {t.botOpenSession}
        </Text>
      </Pressable>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  title: {
    fontSize: 17,
    fontWeight: '600',
    flex: 1,
  },
  detail: {
    fontSize: 14,
    lineHeight: 20,
  },
  chip: {
    alignSelf: 'flex-start',
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  chipText: {
    fontSize: 12,
  },
  primaryBtn: {
    minHeight: 46,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryTxt: {
    fontSize: 15,
    fontWeight: '600',
  },
});
