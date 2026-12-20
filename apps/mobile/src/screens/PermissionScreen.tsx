import type { RemotePermissionRequest } from '@desk2/protocol';
import { useCallback, useEffect, useRef } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Avatar } from '../components/Avatar';
import { ScreenHeader } from '../components/ScreenHeader';
import { useI18n } from '../i18n';
import { describePermission, type ApprovalBlock } from '../permissionView';
import { FONTS, RADII, useTheme, withAlpha } from '../theme';
import type { PermissionCardMeta } from '../types';

interface PermissionScreenProps {
  requests: RemotePermissionRequest[];
  permissionMeta: Record<string, PermissionCardMeta>;
  /** Real requests that must not be approved from the phone, and why. */
  approvalBlocked?: Record<string, ApprovalBlock>;
  focusedRequestId?: string | null;
  onBack: () => void;
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
  onOpenSession: (slug: string) => void;
}

export function PermissionScreen({
  requests,
  permissionMeta,
  approvalBlocked,
  focusedRequestId,
  onBack,
  onApprove,
  onReject,
  onOpenSession,
}: PermissionScreenProps) {
  const { theme, platformStyle, reducedMotion } = useTheme();
  const { t, locale } = useI18n();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollViewInstance | null>(null);
  const cardOffsetsRef = useRef<Record<string, number>>({});
  const btnRadius = platformStyle === 'android' ? RADII.pill : RADII.xl;

  const scrollToFocused = useCallback(
    (id: string) => {
      const y = cardOffsetsRef.current[id];
      if (typeof y === 'number') {
        scrollRef.current?.scrollTo({
          y: Math.max(0, y - 14),
          animated: !reducedMotion,
        });
      }
    },
    [reducedMotion]
  );

  useEffect(() => {
    if (focusedRequestId) {
      scrollToFocused(focusedRequestId);
    }
  }, [focusedRequestId, scrollToFocused]);

  return (
    <View style={[styles.root, { backgroundColor: theme.canvas }]}>
      <ScreenHeader
        title={t.approvalScreenTitle}
        onBack={onBack}
        backLabel={t.backToStart}
      />

      <ScrollView
        ref={scrollRef}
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
        {requests.length === 0 ? (
          <View
            style={[
              styles.emptyCard,
              { backgroundColor: theme.elevated, borderColor: theme.hairline },
            ]}
          >
            <Text style={[styles.emptyTxt, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
              {t.approvalEmpty}
            </Text>
          </View>
        ) : (
          requests.map((req) => {
            const meta = permissionMeta[req.id];
            const title = meta
              ? locale === 'en'
                ? meta.titleEn
                : meta.titlePl
              : req.slug;
            const detail = meta
              ? locale === 'en'
                ? meta.detailEn
                : meta.detailPl
              : describePermission(req).full;
            const av = meta?.av ?? 'claude';
            const blocked = approvalBlocked?.[req.id] ?? null;
            const isFocused = focusedRequestId === req.id;

            return (
              <View
                key={req.id}
                onLayout={(event) => {
                  cardOffsetsRef.current[req.id] = event.nativeEvent.layout.y;
                  if (focusedRequestId === req.id) {
                    scrollToFocused(req.id);
                  }
                }}
                style={[
                  styles.card,
                  {
                    backgroundColor: theme.elevated,
                    borderColor: isFocused
                      ? theme.amber
                      : withAlpha(theme.amber, 0.38),
                    borderWidth: isFocused ? 1.5 : 1,
                  },
                ]}
              >
                <View style={styles.headRow}>
                  <Avatar id={av} size="sm" />
                  <View style={styles.headCol}>
                    <Text style={[styles.title, { color: theme.fg, fontFamily: FONTS.sans }]}>
                      {title}
                    </Text>
                    {meta ? (
                      <Text style={[styles.env, { color: theme.amber, fontFamily: FONTS.sans }]}>
                        {meta.envLabel}
                      </Text>
                    ) : null}
                  </View>
                </View>

                <Text style={[styles.desc, { color: theme.fg, fontFamily: meta ? FONTS.sans : FONTS.mono }]}>
                  {detail}
                </Text>
                {blocked ? (
                  <Text style={[styles.desc, { color: theme.amber, fontFamily: FONTS.sans }]}>
                    {blocked === 'missing' ? t.approvalDetailsMissing : blocked === 'truncated' ? t.approvalTruncated : t.approvalStale}
                  </Text>
                ) : null}

                {meta ? (
                  <View
                    style={[
                      styles.diffCard,
                      {
                        backgroundColor: theme.terminalBg,
                        borderColor: theme.hairline,
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.diffHead,
                        {
                          backgroundColor: theme.elevated2,
                          borderBottomColor: theme.hairline,
                        },
                      ]}
                    >
                      <Text
                        style={[styles.diffPath, { color: theme.fgMuted, fontFamily: FONTS.mono }]}
                      >
                        {meta.diffPath}
                      </Text>
                      <View style={styles.diffStats}>
                        <Text
                          style={[
                            styles.diffStat,
                            { color: theme.emerald, fontFamily: FONTS.mono },
                          ]}
                        >
                          +{meta.diffAdd}
                        </Text>
                        <Text
                          style={[styles.diffStat, { color: theme.rose, fontFamily: FONTS.mono }]}
                        >
                          −{meta.diffDel}
                        </Text>
                      </View>
                    </View>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                      <View style={styles.diffBody}>
                        {meta.diffLines.map((ln, idx) => (
                          <Text
                            key={`${req.id}-${idx}`}
                            style={[
                              styles.diffLine,
                              {
                                fontFamily: FONTS.mono,
                                color:
                                  ln.kind === 'add'
                                    ? theme.emerald
                                    : ln.kind === 'del'
                                      ? theme.rose
                                      : theme.fgMuted,
                                backgroundColor:
                                  ln.kind === 'add'
                                    ? theme.diffAddBg
                                    : ln.kind === 'del'
                                      ? theme.diffRemoveBg
                                      : 'transparent',
                              },
                            ]}
                          >
                            {ln.text}
                          </Text>
                        ))}
                      </View>
                    </ScrollView>
                  </View>
                ) : null}

                <View style={styles.actions}>
                  <Pressable
                    disabled={!!blocked}
                    onPress={() => onApprove(req.id)}
                    style={({ pressed }) => [
                      styles.primaryBtn,
                      {
                        backgroundColor: theme.ctaBg,
                        borderRadius: btnRadius,
                        opacity: blocked ? 0.4 : pressed ? 0.9 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[styles.primaryTxt, { color: theme.ctaFg, fontFamily: FONTS.sans }]}
                    >
                      {t.approve}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => onReject(req.id)}
                    style={({ pressed }) => [
                      styles.secondaryBtn,
                      {
                        backgroundColor: pressed ? theme.elevated2 : theme.elevated,
                        borderColor: theme.hairlineStrong,
                        borderRadius: btnRadius,
                      },
                    ]}
                  >
                    <Text
                      style={[styles.secondaryTxt, { color: theme.fg, fontFamily: FONTS.sans }]}
                    >
                      {t.reject}
                    </Text>
                  </Pressable>
                </View>

                <Pressable onPress={() => onOpenSession(req.slug)} style={styles.linkBtn}>
                  <Text
                    style={[styles.linkTxt, { color: theme.fgMuted, fontFamily: FONTS.sans }]}
                  >
                    {t.approvalOpenSession}
                  </Text>
                </Pressable>
              </View>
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
  scroll: {
    flex: 1,
  },
  body: {
    padding: 14,
    gap: 14,
    paddingBottom: 28,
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
    padding: 14,
    borderRadius: RADII.card,
    borderWidth: 1,
    gap: 12,
  },
  headRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  headCol: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontSize: 15,
    fontWeight: '600',
  },
  env: {
    fontSize: 12,
  },
  desc: {
    fontSize: 14,
    lineHeight: 20,
  },
  diffCard: {
    borderRadius: RADII.xl,
    borderWidth: 1,
    overflow: 'hidden',
  },
  diffHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
  },
  diffPath: {
    fontSize: 11,
  },
  diffStats: {
    flexDirection: 'row',
    gap: 6,
  },
  diffStat: {
    fontSize: 11,
  },
  diffBody: {
    paddingVertical: 8,
    minWidth: '100%',
  },
  diffLine: {
    fontSize: 11.5,
    lineHeight: 19,
    paddingHorizontal: 12,
    paddingVertical: 1,
  },
  actions: {
    flexDirection: 'row',
    gap: 8,
  },
  primaryBtn: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryTxt: {
    fontSize: 14.5,
    fontWeight: '600',
  },
  secondaryBtn: {
    flex: 1,
    minHeight: 44,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryTxt: {
    fontSize: 14.5,
    fontWeight: '500',
  },
  linkBtn: {
    alignSelf: 'center',
    paddingVertical: 4,
    paddingHorizontal: 10,
  },
  linkTxt: {
    fontSize: 13.5,
    fontWeight: '500',
  },
});
