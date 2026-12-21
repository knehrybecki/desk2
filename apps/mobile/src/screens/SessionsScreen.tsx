import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Avatar } from '../components/Avatar';
import { ChevronRightIcon } from '../components/Icons';
import { ScreenHeader } from '../components/ScreenHeader';
import { useI18n } from '../i18n';
import { FONTS, RADII, useTheme } from '../theme';
import type { AvatarId, EnrichedSession } from '../types';

type SessionFilter = 'all' | 'working' | 'waiting' | 'idle';

interface SessionsScreenProps {
  sessions: EnrichedSession[];
  previewsBySlug: Record<string, string>;
  onBack: () => void;
  onOpenSession: (session: EnrichedSession) => void;
}

function agentToAvatar(agent: string): AvatarId {
  if (agent === 'codex') return 'codex';
  if (agent === 'gemini') return 'gemini';
  if (agent === 'grok') return 'grok';
  if (agent === 'shell') return 'shell';
  return 'claude';
}

export function SessionsScreen({
  sessions,
  previewsBySlug,
  onBack,
  onOpenSession,
}: SessionsScreenProps) {
  const { theme } = useTheme();
  const { t, locale } = useI18n();
  const insets = useSafeAreaInsets();
  const [filter, setFilter] = useState<SessionFilter>('all');

  const tabs: { id: SessionFilter; label: string }[] = [
    { id: 'all', label: t.sessionsFilterAll },
    { id: 'working', label: t.sessionsFilterWorking },
    { id: 'waiting', label: t.sessionsFilterWaiting },
    { id: 'idle', label: t.sessionsFilterIdle },
  ];

  const filtered = useMemo(() => {
    if (filter === 'all') return sessions;
    return sessions.filter((s) => s.state === filter);
  }, [filter, sessions]);

  return (
    <View style={[styles.root, { backgroundColor: theme.canvas }]}>
      <ScreenHeader
        title={t.sessionsTitle}
        onBack={onBack}
        backLabel={t.backToStart}
        right={
          <Text style={[styles.countMeta, { color: theme.fgSubtle, fontFamily: FONTS.mono }]}>
            {filtered.length}
          </Text>
        }
      />

      {/* Filter tabs */}
      <View
        style={[
          styles.tabsBar,
          { backgroundColor: theme.rail, borderBottomColor: theme.hairline },
        ]}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{
            paddingLeft: insets.left,
            paddingRight: insets.right,
          }}
        >
          {tabs.map((tab) => {
            const on = filter === tab.id;
            return (
              <Pressable
                key={tab.id}
                onPress={() => setFilter(tab.id)}
                style={[
                  styles.tab,
                  {
                    borderBottomColor: on ? theme.fg : 'transparent',
                  },
                ]}
              >
                <Text
                  style={[
                    styles.tabTxt,
                    {
                      color: on ? theme.fg : theme.fgMuted,
                      fontWeight: on ? '600' : '500',
                      fontFamily: FONTS.sans,
                    },
                  ]}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.body,
          {
            paddingBottom: 24 + insets.bottom,
            paddingLeft: 14 + insets.left,
            paddingRight: 14 + insets.right,
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {filtered.length === 0 ? (
          <View
            style={[
              styles.emptyCard,
              { backgroundColor: theme.elevated, borderColor: theme.hairline },
            ]}
          >
            <Text style={[styles.emptyTxt, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
              {t.sessionsEmpty}
            </Text>
          </View>
        ) : (
          filtered.map((session) => {
            const stateColor =
              session.state === 'waiting'
                ? theme.amber
                : session.state === 'working'
                  ? theme.emerald
                  : theme.fgSubtle;
            const stateLabel =
              session.state === 'waiting'
                ? t.stateWaiting
                : session.state === 'working'
                  ? t.stateWorking
                  : session.state === 'exited'
                    ? t.stateExited
                    : t.stateIdle;
            const preview = previewsBySlug[session.slug] ?? '';

            return (
              <Pressable
                key={session.slug}
                onPress={() => onOpenSession(session)}
                style={({ pressed }) => [
                  styles.card,
                  {
                    backgroundColor: theme.elevated,
                    borderColor: pressed ? theme.hairlineStrong : theme.hairline,
                  },
                ]}
              >
                <View style={styles.cardTop}>
                  <Avatar id={agentToAvatar(session.agent)} size="sm" status={session.state} />
                  <View style={styles.main}>
                    <Text
                      style={[styles.title, { color: theme.fg, fontFamily: FONTS.sans }]}
                      numberOfLines={1}
                    >
                      {locale === 'en' ? session.titleEn : session.titlePl}
                    </Text>
                    <Text
                      style={[styles.branch, { color: theme.fgSubtle, fontFamily: FONTS.mono }]}
                      numberOfLines={1}
                    >
                      {[session.project, session.branch].filter(Boolean).join(' · ')}
                    </Text>
                  </View>
                  <ChevronRightIcon size={15} color={theme.fgSubtle} />
                </View>

                {preview ? (
                  <View
                    style={[
                      styles.previewBox,
                      {
                        backgroundColor: theme.terminalBg,
                        borderColor: theme.hairline,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.previewTxt,
                        { color: theme.terminalFg, fontFamily: FONTS.mono },
                      ]}
                      numberOfLines={2}
                    >
                      {preview}
                    </Text>
                  </View>
                ) : null}

                <View style={styles.metaRow}>
                  <View style={styles.stateChip}>
                    <View style={[styles.dot, { backgroundColor: stateColor }]} />
                    <Text
                      style={[styles.metaTxt, { color: theme.fgMuted, fontFamily: FONTS.sans }]}
                    >
                      {stateLabel}
                    </Text>
                  </View>
                  <Text style={[styles.metaMono, { color: theme.fgSubtle, fontFamily: FONTS.mono }]}>
                    {[session.model, locale === 'en' ? session.ageEn : session.agePl].filter(Boolean).join(' · ')}
                  </Text>
                </View>
              </Pressable>
            );
          })
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  countMeta: {
    fontSize: 12,
    paddingHorizontal: 6,
  },
  tabsBar: {
    height: 38,
    borderBottomWidth: 1,
  },
  tab: {
    height: 38,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomWidth: 2,
  },
  tabTxt: {
    fontSize: 14,
  },
  scroll: {
    flex: 1,
  },
  body: {
    padding: 14,
    gap: 10,
    paddingBottom: 24,
  },
  emptyCard: {
    padding: 14,
    borderRadius: RADII.card,
    borderWidth: 1,
  },
  emptyTxt: {
    fontSize: 13,
  },
  card: {
    padding: 12,
    borderRadius: RADII.card,
    borderWidth: 1,
    gap: 9,
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  main: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  title: {
    fontSize: 15,
    fontWeight: '600',
  },
  branch: {
    fontSize: 11,
  },
  previewBox: {
    paddingVertical: 7,
    paddingHorizontal: 9,
    borderRadius: RADII.md,
    borderWidth: 1,
  },
  previewTxt: {
    fontSize: 11.5,
    lineHeight: 16,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  stateChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: RADII.pill,
  },
  metaTxt: {
    fontSize: 12,
  },
  metaMono: {
    fontSize: 11,
  },
});
