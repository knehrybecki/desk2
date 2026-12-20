import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EmptyData } from '../components/EmptyData';
import { liveTexts } from '../liveTexts';
import { Avatar } from '../components/Avatar';
import { HeaderTextButton, ScreenHeader } from '../components/ScreenHeader';
import { useI18n } from '../i18n';
import { FONTS, RADII, useTheme } from '../theme';
import type { NotificationItem } from '../types';

interface NotificationsScreenProps {
  notifications: NotificationItem[];
  readIds: Record<string, boolean>;
  onBack: () => void;
  onMarkAllRead: () => void;
  onOpenNotification: (item: NotificationItem) => void;
}

/** Notifications list matching `isPowiadomienia` in Telefon.dc.html. */
export function NotificationsScreen({
  notifications,
  readIds,
  onBack,
  onMarkAllRead,
  onOpenNotification,
}: NotificationsScreenProps) {
  const { theme } = useTheme();
  const { t, locale } = useI18n();
  const insets = useSafeAreaInsets();

  const today = notifications.filter((n) => n.group === 'today');
  const yesterday = notifications.filter((n) => n.group === 'yesterday');
  const other = notifications.filter((n) => n.group === 'other');

  const renderGroup = (label: string, items: NotificationItem[]) => (
    <View style={styles.group}>
      <Text style={[styles.secTitle, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
        {label}
      </Text>
      <View
        style={[
          styles.list,
          { backgroundColor: theme.elevated, borderColor: theme.hairline },
        ]}
      >
        {items.map((nt, idx) => {
          const unread = !readIds[nt.id];
          const dotColor =
            nt.tone === 'amber'
              ? theme.amber
              : nt.tone === 'emerald'
                ? theme.emerald
                : nt.tone === 'rose'
                  ? theme.rose
                  : theme.fgSubtle;

          return (
            <Pressable
              key={nt.id}
              onPress={() => onOpenNotification(nt)}
              style={({ pressed }) => [
                styles.item,
                idx < items.length - 1 && {
                  borderBottomWidth: 1,
                  borderBottomColor: theme.hairline,
                },
                pressed && { backgroundColor: theme.elevated2 },
              ]}
            >
              <View style={{ marginTop: 2 }}>
                <Avatar id={nt.av} size="xs" />
              </View>
              <View style={styles.main}>
                <View style={styles.top}>
                  <Text
                    style={[styles.title, { color: theme.fg, fontFamily: FONTS.sans }]}
                    numberOfLines={1}
                  >
                    {locale === 'en' ? nt.titleEn : nt.titlePl}
                  </Text>
                  <Text
                    style={[styles.time, { color: theme.fgSubtle, fontFamily: FONTS.mono }]}
                  >
                    {locale === 'en' ? nt.timeEn : nt.timePl}
                  </Text>
                </View>
                <Text style={[styles.desc, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                  {locale === 'en' ? nt.descEn : nt.descPl}
                </Text>
              </View>
              {unread ? (
                <View
                  style={[
                    styles.dot,
                    { backgroundColor: dotColor, marginTop: 7 },
                  ]}
                />
              ) : null}
            </Pressable>
          );
        })}
      </View>
    </View>
  );

  return (
    <View style={[styles.root, { backgroundColor: theme.canvas }]}>
      <ScreenHeader
        title={t.notifTitle}
        onBack={onBack}
        backLabel={t.backToStart}
        right={<HeaderTextButton label={t.markAllRead} onPress={onMarkAllRead} />}
      />

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.body,
          {
            paddingBottom: 28 + insets.bottom,
            paddingLeft: 14 + insets.left,
            paddingRight: 14 + insets.right,
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {notifications.length === 0 ? <EmptyData text={liveTexts(locale).notifications} /> : null}
        {today.length ? renderGroup(t.today, today) : null}
        {yesterday.length ? renderGroup(t.yesterday, yesterday) : null}
        {other.length ? renderGroup(liveTexts(locale).otherDays, other) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  scroll: {
    flex: 1,
  },
  body: {
    padding: 14,
    gap: 16,
    paddingBottom: 28,
  },
  group: {
    gap: 8,
  },
  secTitle: {
    fontSize: 13,
    fontWeight: '600',
    paddingHorizontal: 2,
  },
  list: {
    borderRadius: RADII.card,
    borderWidth: 1,
    overflow: 'hidden',
  },
  item: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 13,
  },
  main: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  title: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
  },
  time: {
    fontSize: 11,
  },
  desc: {
    fontSize: 13,
    lineHeight: 18,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: RADII.pill,
  },
});
