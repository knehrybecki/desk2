import type { RemotePermissionRequest } from '@desk2/protocol';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EmptyData } from '../components/EmptyData';
import { liveTexts } from '../liveTexts';
import { Avatar } from '../components/Avatar';
import {
  BellIcon,
  BotStatIcon,
  ChevronRightIcon,
  ClockIcon,
  FolderIcon,
  GitBranchIcon,
  MonitorIcon,
  PlusIcon,
  QrIcon,
  SettingsIcon,
} from '../components/Icons';
import { HeaderIconButton, ScreenHeader } from '../components/ScreenHeader';
import type { HomeComputerCard, HomeResumeCard } from '../homeMapping';
import { formatString, useI18n } from '../i18n';
import { describePermission, type ApprovalBlock } from '../permissionView';
import { FONTS, RADII, useTheme, withAlpha } from '../theme';
import type {
  BotCard,
  HomeStatItem,
  HostDescriptor,
  HostRouteDisplay,
  PermissionCardMeta,
  ProjectGroup,
  UsageRowItem,
} from '../types';

interface StartScreenProps {
  real?: boolean;
  activeHost: HostDescriptor;
  route: HostRouteDisplay;
  unreadCount: number;
  homeStats: HomeStatItem[];
  computerCard?: HomeComputerCard;
  resumeCard?: HomeResumeCard;
  pendingRequests: RemotePermissionRequest[];
  permissionMeta: Record<string, PermissionCardMeta>;
  /** Real requests that must not be approved from the phone, and why. */
  approvalBlocked?: Record<string, ApprovalBlock>;
  /** The desktop refuses this phone's terminal features: say so instead of "all clear". */
  accessOff?: boolean;
  usageRows: UsageRowItem[];
  projects: ProjectGroup[];
  bots: BotCard[];
  onOpenNotifications: () => void;
  onOpenSettings: () => void;
  onOpenHostSheet: () => void;
  onResumeSession: () => void;
  onOpenSession: (tab: number) => void;
  onOpenAllSessions: () => void;
  onOpenPairing: () => void;
  onNewWorktree: () => void;
  onRefreshUsage: () => void;
  onApprovePermission: (id: string) => void;
  onRejectPermission: (id: string) => void;
  onInspectPermission: (id: string) => void;
  onOpenBot: (bot: BotCard) => void;
}

/** Home screen matching `isStart` in Telefon.dc.html. */
export function StartScreen({
  real = false,
  activeHost,
  route,
  unreadCount,
  homeStats,
  computerCard,
  resumeCard,
  pendingRequests,
  permissionMeta,
  approvalBlocked,
  accessOff,
  usageRows,
  projects,
  bots,
  onOpenNotifications,
  onOpenSettings,
  onOpenHostSheet,
  onResumeSession,
  onOpenSession,
  onOpenAllSessions,
  onOpenPairing,
  onNewWorktree,
  onRefreshUsage,
  onApprovePermission,
  onRejectPermission,
  onInspectPermission,
  onOpenBot,
}: StartScreenProps) {
  const { theme, platformStyle } = useTheme();
  const { t, locale } = useI18n();
  const insets = useSafeAreaInsets();
  const live = liveTexts(locale);
  const isAndroid = platformStyle === 'android';
  const cardRadius = isAndroid ? RADII.xl : RADII.card;
  const smBtnRadius = isAndroid ? RADII.md : RADII.lg;

  const pendingCountLabel =
    pendingRequests.length === 0
      ? t.none
      : pendingRequests.length === 1
        ? t.waitingOne
        : `${pendingRequests.length} ${t.waitingManySuffix}`;

  const computerName = computerCard ? computerCard.name : activeHost.name;
  const computerDotColor =
    !computerCard || computerCard.connected ? theme.emerald : theme.fgSubtle;
  const computerStatus = computerCard
    ? computerCard.statusText
    : formatString(t.connectedMeta, {
        wt: activeHost.worktreesCount,
        act: activeHost.activeCount,
      });
  const computerMeta = computerCard ? computerCard.metaText : route.short;

  const resumeAvatar = resumeCard ? resumeCard.avatar : 'claude';
  const resumeTitle = resumeCard ? resumeCard.title : real ? live.session : t.resumeTitle;
  const resumeSubtitle = resumeCard ? resumeCard.subtitle : real ? '' : t.resumeSub;
  const resumeDotColor = resumeCard
    ? resumeCard.dot === 'emerald'
      ? theme.emerald
      : resumeCard.dot === 'amber'
        ? theme.amber
        : theme.fgSubtle
    : theme.amber;
  const resumeDisabled = resumeCard?.disabled ?? real;

  return (
    <View style={[styles.root, { backgroundColor: theme.canvas }]}>
      <ScreenHeader
        left={
          <View style={styles.brand}>
            <View style={[styles.brandMark, { backgroundColor: theme.fg }]}>
              <View
                style={[
                  styles.brandMarkSlice,
                  { backgroundColor: theme.fgSubtle },
                ]}
              />
            </View>
            <Text style={[styles.brandText, { color: theme.fg, fontFamily: FONTS.sans }]}>
              {t.brand}
            </Text>
          </View>
        }
        right={
          <>
            <HeaderIconButton
              onPress={onOpenSettings}
              accessibilityLabel={t.settingsAria}
            >
              <SettingsIcon
                size={17}
                color={theme.fg}
                innerBg={isAndroid ? theme.canvas : theme.elevated}
              />
            </HeaderIconButton>
            <HeaderIconButton
              onPress={onOpenNotifications}
              accessibilityLabel={t.notifAria}
              dot={unreadCount > 0}
            >
              <BellIcon size={17} color={theme.fg} />
            </HeaderIconButton>
          </>
        }
      />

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
        <Text style={[styles.hello, { color: theme.fg, fontFamily: FONTS.sans }]}>
          {t.homeHello}
        </Text>

        {/* 3 Weekly stats */}
        <View style={styles.statsRow}>
          {homeStats.map((st) => (
            <View
              key={st.id}
              style={[
                styles.statCard,
                { backgroundColor: theme.elevated, borderColor: theme.hairline },
              ]}
            >
              <View style={[styles.statIco, { backgroundColor: theme.elevated2 }]}>
                {st.id === 'agents' ? (
                  <BotStatIcon size={14} color={theme.fgMuted} />
                ) : st.id === 'hours' ? (
                  <ClockIcon size={14} color={theme.fgMuted} />
                ) : (
                  <GitBranchIcon size={14} color={theme.fgMuted} />
                )}
              </View>
              <Text style={[styles.statNum, { color: theme.fg, fontFamily: FONTS.sans }]}>
                {st.num}
              </Text>
              <Text style={[styles.statLbl, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
                {t[st.labelKey]}
              </Text>
            </View>
          ))}
        </View>

        {/* Waiting for you */}
        <View style={styles.group}>
          <View style={styles.secHead}>
            <Text style={[styles.secLbl, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
              {t.waitingForYou}
            </Text>
            <Text style={[styles.secMeta, { color: theme.fgSubtle, fontFamily: FONTS.mono }]}>
              {pendingCountLabel}
            </Text>
          </View>

          {pendingRequests.map((req) => {
            const meta = permissionMeta[req.id];
            const title = meta
              ? locale === 'en'
                ? meta.titleEn
                : meta.titlePl
              : req.slug;
            const desc = meta
              ? locale === 'en'
                ? meta.descEn
                : meta.descPl
              : describePermission(req).headline;
            const av = meta?.av ?? 'claude';
            const blocked = approvalBlocked?.[req.id] ?? null;

            return (
              <View
                key={req.id}
                style={[
                  styles.waitCard,
                  {
                    backgroundColor: theme.elevated,
                    borderColor: withAlpha(theme.amber, 0.38),
                    borderRadius: cardRadius,
                  },
                ]}
              >
                <Pressable
                  onPress={() => onInspectPermission(req.id)}
                  style={styles.waitHead}
                >
                  <View style={{ marginTop: 2 }}>
                    <Avatar id={av} size="xs" waitingForApproval />
                  </View>
                  <View style={styles.waitCopy}>
                    <Text style={[styles.waitTitle, { color: theme.fg, fontFamily: FONTS.sans }]}>
                      {title}
                    </Text>
                    <Text style={[styles.waitDesc, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                      {desc}
                    </Text>
                    {blocked ? (
                      <Text style={[styles.waitDesc, { color: theme.amber, fontFamily: FONTS.sans }]}>
                        {blocked === 'missing' ? t.approvalDetailsMissing : blocked === 'truncated' ? t.approvalTruncated : t.approvalStale}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
                <View style={styles.waitActs}>
                  <Pressable
                    disabled={!!blocked}
                    onPress={() => onApprovePermission(req.id)}
                    style={({ pressed }) => [
                      styles.smBtn,
                      {
                        backgroundColor: theme.ctaBg,
                        borderRadius: smBtnRadius,
                        opacity: blocked ? 0.4 : pressed ? 0.9 : 1,
                      },
                    ]}
                  >
                    <Text style={[styles.smBtnTxt, { color: theme.ctaFg, fontFamily: FONTS.sans }]}>
                      {t.approve}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => onRejectPermission(req.id)}
                    style={({ pressed }) => [
                      styles.smBtn,
                      {
                        backgroundColor: theme.elevated2,
                        borderColor: pressed ? theme.hairlineStrong : theme.hairline,
                        borderWidth: 1,
                        borderRadius: smBtnRadius,
                      },
                    ]}
                  >
                    <Text style={[styles.smBtnTxt, { color: theme.fg, fontFamily: FONTS.sans }]}>
                      {t.reject}
                    </Text>
                  </Pressable>
                </View>
              </View>
            );
          })}

          {pendingRequests.length === 0 ? (
            <View
              style={[
                styles.emptyCard,
                { backgroundColor: theme.elevated, borderColor: theme.hairline },
              ]}
            >
              <Text style={[styles.emptyTxt, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                {accessOff ? t.accessOffToast : t.waitingEmpty}
              </Text>
            </View>
          ) : null}
        </View>

        {/* Computers */}
        <View style={styles.group}>
          <Text style={[styles.secLbl, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
            {t.computers}
          </Text>
          <Pressable
            onPress={onOpenHostSheet}
            style={({ pressed }) => [
              styles.hmCard,
              {
                backgroundColor: theme.elevated,
                borderColor: pressed ? theme.hairlineStrong : theme.hairline,
              },
            ]}
          >
            <View style={[styles.hmIco, { backgroundColor: theme.elevated2 }]}>
              <MonitorIcon size={18} color={theme.fgMuted} />
            </View>
            <View style={styles.hmMain}>
              <Text
                style={[styles.hmTitle, { color: theme.fg, fontFamily: FONTS.sans }]}
                numberOfLines={1}
              >
                {computerName}
              </Text>
              <View style={styles.hmSubRow}>
                <View style={[styles.dot, { backgroundColor: computerDotColor }]} />
                <Text
                  style={[styles.hmSub, { color: theme.fgMuted, fontFamily: FONTS.sans }]}
                  numberOfLines={1}
                >
                  {computerStatus}
                </Text>
              </View>
              <Text
                style={[styles.hmMeta, { color: theme.fgSubtle, fontFamily: FONTS.mono }]}
                numberOfLines={1}
              >
                {computerMeta}
              </Text>
            </View>
            <ChevronRightIcon size={16} color={theme.fgSubtle} />
          </Pressable>
        </View>

        {/* Resume */}
        <View style={styles.group}>
          <Text style={[styles.secLbl, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
            {t.resume}
          </Text>
          <Pressable
            onPress={onResumeSession}
            disabled={resumeDisabled}
            style={({ pressed }) => [
              styles.hmCard,
              {
                backgroundColor: theme.elevated,
                borderColor: pressed ? theme.hairlineStrong : theme.hairline,
              },
            ]}
          >
            <View style={[styles.hmIco, { backgroundColor: theme.elevated2 }]}>
              <Avatar id={resumeAvatar} size="sm" />
            </View>
            <View style={styles.hmMain}>
              <Text
                style={[styles.hmTitle, { color: theme.fg, fontFamily: FONTS.sans }]}
                numberOfLines={1}
              >
                {resumeTitle}
              </Text>
              <View style={styles.hmSubRow}>
                <View style={[styles.dot, { backgroundColor: resumeDotColor }]} />
                <Text
                  style={[styles.hmSub, { color: theme.fgMuted, fontFamily: FONTS.sans }]}
                  numberOfLines={1}
                >
                  {resumeSubtitle}
                </Text>
              </View>
            </View>
            <ChevronRightIcon size={16} color={theme.fgSubtle} />
          </Pressable>
        </View>

        {/* Account usage */}
        <View style={styles.group}>
          <Text style={[styles.secLbl, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
            {t.accountUsage}
          </Text>
          {real && usageRows.length === 0 ? <EmptyData text={live.usage} /> : null}
          {usageRows.map((u) => (
            <Pressable
              key={u.accountId}
              onPress={onRefreshUsage}
              style={({ pressed }) => [
                styles.hmCard,
                {
                  backgroundColor: theme.elevated,
                  borderColor: pressed ? theme.hairlineStrong : theme.hairline,
                },
              ]}
            >
              <View style={[styles.hmIco, { backgroundColor: theme.elevated2 }]}>
                <Avatar id={u.av} size="sm" />
              </View>
              <View style={styles.hmMain}>
                <Text style={[styles.hmTitle, { color: theme.fg, fontFamily: FONTS.sans }]}>
                  {u.name}
                </Text>
                <View style={styles.bars}>
                  <View style={styles.barRow}>
                    <Text style={[styles.barLbl, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
                      {t.usage5h}
                    </Text>
                    <View style={[styles.barTrack, { backgroundColor: theme.elevated2 }]}>
                      <View
                        style={[
                          styles.barFill,
                          { width: `${u.h5}%`, backgroundColor: theme.emerald },
                        ]}
                      />
                    </View>
                    <Text style={[styles.barPct, { color: theme.fgMuted, fontFamily: FONTS.mono }]}>
                      {u.h5}%
                    </Text>
                  </View>
                  <View style={styles.barRow}>
                    <Text style={[styles.barLbl, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
                      {t.usage7d}
                    </Text>
                    <View style={[styles.barTrack, { backgroundColor: theme.elevated2 }]}>
                      <View
                        style={[
                          styles.barFill,
                          { width: `${u.d7}%`, backgroundColor: theme.emerald },
                        ]}
                      />
                    </View>
                    <Text style={[styles.barPct, { color: theme.fgMuted, fontFamily: FONTS.mono }]}>
                      {u.d7}%
                    </Text>
                  </View>
                </View>
              </View>
            </Pressable>
          ))}
        </View>

        {/* Quick actions */}
        <View style={styles.group}>
          <Text style={[styles.secLbl, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
            {t.quickActions}
          </Text>
          <View style={styles.quickRow}>
            <Pressable
              onPress={onOpenPairing}
              style={({ pressed }) => [
                styles.qBtn,
                {
                  backgroundColor: theme.elevated,
                  borderColor: pressed ? theme.hairlineStrong : theme.hairline,
                },
              ]}
            >
              <QrIcon size={15} color={theme.fg} />
              <Text
                style={[styles.qBtnTxt, { color: theme.fg, fontFamily: FONTS.sans }]}
                numberOfLines={1}
              >
                {t.pairComputer}
              </Text>
            </Pressable>
            <Pressable
              onPress={onNewWorktree}
              style={({ pressed }) => [
                styles.qBtn,
                {
                  backgroundColor: theme.elevated,
                  borderColor: pressed ? theme.hairlineStrong : theme.hairline,
                },
              ]}
            >
              <PlusIcon size={15} color={theme.fg} strokeWidth={1.9} />
              <Text
                style={[styles.qBtnTxt, { color: theme.fg, fontFamily: FONTS.sans }]}
                numberOfLines={1}
              >
                {t.newWorktree}
              </Text>
            </Pressable>
          </View>
        </View>

        {/* Projects and worktrees */}
        <View style={[styles.group, { gap: 10 }]}>
          <View style={styles.secHead}>
            <Text style={[styles.secLbl, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
              {t.projectsAndWorktrees}
            </Text>
            <Pressable onPress={onOpenAllSessions} hitSlop={6}>
              <Text style={[styles.secMeta, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                {t.seeAllSessions} ›
              </Text>
            </Pressable>
          </View>

          {real && projects.length === 0 ? <EmptyData text={live.projects} /> : null}
          {projects.map((pr) => (
            <View key={pr.name} style={styles.proj}>
              <View style={styles.projHead}>
                <FolderIcon size={15} color={theme.fgMuted} />
                <Text style={[styles.projName, { color: theme.fg, fontFamily: FONTS.sans }]}>
                  {pr.name}
                </Text>
              </View>

              {pr.worktrees.map((wt) => {
                const wtDot =
                  wt.dot === 'emerald'
                    ? theme.emerald
                    : wt.dot === 'amber'
                      ? theme.amber
                      : theme.fgSubtle;
                const countTxt =
                  wt.tabCount === 1
                    ? t.cardsOne
                    : formatString(t.cardsMany, { n: wt.tabCount });
                return (
                  <View
                    key={wt.name}
                    style={[
                      styles.wt,
                      {
                        borderRadius: cardRadius,
                        backgroundColor: wt.selected ? theme.elevated : 'transparent',
                        borderColor: wt.selected ? theme.hairline : 'transparent',
                      },
                    ]}
                  >
                    <View style={styles.wtHead}>
                      <View style={styles.wtNameRow}>
                        <View style={[styles.dot, { backgroundColor: wtDot }]} />
                        <Text style={[styles.wtName, { color: theme.fg, fontFamily: FONTS.sans }]}>
                          {wt.name}
                        </Text>
                      </View>
                      <Text
                        style={[styles.secMeta, { color: theme.fgSubtle, fontFamily: FONTS.mono }]}
                      >
                        {countTxt}
                      </Text>
                    </View>
                    <Text
                      style={[styles.wtBranch, { color: theme.fgSubtle, fontFamily: FONTS.mono }]}
                    >
                      {wt.branch}
                    </Text>

                    {wt.sessions.map((ss) => {
                      const sDot =
                        ss.dot === 'emerald'
                          ? theme.emerald
                          : ss.dot === 'amber'
                            ? theme.amber
                            : theme.fgSubtle;
                      return (
                        <Pressable
                          key={ss.slug}
                          onPress={() => onOpenSession(ss.tab)}
                          style={({ pressed }) => [
                            styles.sessRow,
                            pressed && { backgroundColor: theme.elevated2 },
                          ]}
                        >
                          <Avatar id={ss.av} size="xs" />
                          <View style={styles.sessMain}>
                            <Text
                              style={[
                                styles.sessTitle,
                                { color: theme.fg, fontFamily: FONTS.sans },
                              ]}
                              numberOfLines={1}
                            >
                              {locale === 'en' ? ss.titleEn : ss.titlePl}
                            </Text>
                            <Text
                              style={[
                                styles.sessMeta,
                                { color: theme.fgSubtle, fontFamily: FONTS.mono },
                              ]}
                            >
                              {ss.model}
                            </Text>
                          </View>
                          <View style={styles.sessRight}>
                            <View style={[styles.dot, { backgroundColor: sDot }]} />
                            <Text
                              style={[
                                styles.sessMeta,
                                { color: theme.fgSubtle, fontFamily: FONTS.mono },
                              ]}
                            >
                              {locale === 'en' ? ss.ageEn : ss.agePl}
                            </Text>
                          </View>
                        </Pressable>
                      );
                    })}
                  </View>
                );
              })}
            </View>
          ))}
        </View>

        {/* Bots */}
        <View style={[styles.group, { paddingBottom: 8 }]}>
          <View style={styles.secHead}>
            <Text style={[styles.secLbl, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
              {t.botsSection}
            </Text>
            <Text style={[styles.secMeta, { color: theme.fgSubtle, fontFamily: FONTS.mono }]}>
              {real ? '-' : t.botsActiveCount}
            </Text>
          </View>
          <View
            style={[
              styles.botsCard,
              { backgroundColor: theme.elevated, borderColor: theme.hairline },
            ]}
          >
            {real && bots.length === 0 ? <EmptyData text={live.bots} /> : null}
            {bots.map((b, idx) => (
              <Pressable
                key={b.id}
                onPress={() => onOpenBot(b)}
                style={({ pressed }) => [
                  styles.botRow,
                  idx < bots.length - 1 && {
                    borderBottomWidth: 1,
                    borderBottomColor: theme.hairline,
                  },
                  pressed && { backgroundColor: theme.elevated2 },
                ]}
              >
                <Avatar id={b.av} size="xs" />
                <View style={styles.sessMain}>
                  <Text
                    style={[styles.sessTitle, { color: theme.fg, fontFamily: FONTS.sans }]}
                    numberOfLines={1}
                  >
                    {locale === 'en' ? b.nameEn : b.namePl}
                  </Text>
                  <Text
                    style={[styles.botLast, { color: theme.fgMuted, fontFamily: FONTS.sans }]}
                    numberOfLines={1}
                  >
                    {locale === 'en' ? b.lastEn : b.lastPl}
                  </Text>
                </View>
                <Text
                  style={[styles.sessMeta, { color: theme.fgSubtle, fontFamily: FONTS.mono }]}
                >
                  {locale === 'en' ? b.timeEn : b.timePl}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  brand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 4,
  },
  brandMark: {
    width: 18,
    height: 18,
    borderRadius: 6,
    overflow: 'hidden',
    position: 'relative',
  },
  brandMarkSlice: {
    position: 'absolute',
    right: -6,
    bottom: -6,
    width: 22,
    height: 22,
    transform: [{ rotate: '45deg' }],
  },
  brandText: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.36,
  },
  scroll: {
    flex: 1,
  },
  body: {
    padding: 14,
    paddingTop: 14,
    gap: 18,
    paddingBottom: 24,
  },
  hello: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: '700',
    letterSpacing: -0.84,
    paddingHorizontal: 2,
  },
  statsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  statCard: {
    flex: 1,
    paddingVertical: 11,
    paddingHorizontal: 10,
    borderRadius: RADII.card,
    borderWidth: 1,
    gap: 4,
  },
  statIco: {
    width: 26,
    height: 26,
    borderRadius: RADII.md,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  statNum: {
    fontSize: 20,
    lineHeight: 24,
    fontWeight: '700',
    letterSpacing: -0.4,
    fontVariant: ['tabular-nums'],
  },
  statLbl: {
    fontSize: 11,
    lineHeight: 14.5,
  },
  group: {
    gap: 8,
  },
  secHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 2,
  },
  secLbl: {
    fontSize: 11.5,
    fontWeight: '600',
    letterSpacing: 0.9,
    textTransform: 'uppercase',
    paddingHorizontal: 2,
  },
  secMeta: {
    fontSize: 11,
  },
  waitCard: {
    padding: 13,
    borderWidth: 1,
    gap: 10,
  },
  waitHead: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 9,
  },
  waitCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  waitTitle: {
    fontSize: 14,
    fontWeight: '600',
    lineHeight: 19,
  },
  waitDesc: {
    fontSize: 13,
    lineHeight: 18,
  },
  waitActs: {
    flexDirection: 'row',
    gap: 8,
  },
  smBtn: {
    flex: 1,
    minHeight: 36,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  smBtnTxt: {
    fontSize: 13,
    fontWeight: '600',
  },
  emptyCard: {
    paddingVertical: 12,
    paddingHorizontal: 13,
    borderRadius: RADII.xl,
    borderWidth: 1,
  },
  emptyTxt: {
    fontSize: 13,
    lineHeight: 19,
  },
  hmCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: RADII.card,
    borderWidth: 1,
  },
  hmIco: {
    width: 40,
    height: 40,
    borderRadius: RADII.iconTile,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hmMain: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  hmTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  hmSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  hmSub: {
    fontSize: 12.5,
    flex: 1,
  },
  hmMeta: {
    fontSize: 11,
  },
  bars: {
    gap: 5,
    marginTop: 3,
  },
  barRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  barLbl: {
    width: 38,
    fontSize: 11.5,
  },
  barTrack: {
    flex: 1,
    height: 5,
    borderRadius: RADII.pill,
    overflow: 'hidden',
  },
  barFill: {
    height: '100%',
    borderRadius: RADII.pill,
  },
  barPct: {
    width: 36,
    fontSize: 11.5,
    textAlign: 'right',
  },
  quickRow: {
    flexDirection: 'row',
    gap: 8,
  },
  qBtn: {
    flex: 1,
    minHeight: 46,
    paddingHorizontal: 10,
    borderRadius: RADII.xl,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  qBtnTxt: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  proj: {
    gap: 6,
  },
  projHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 4,
    paddingVertical: 2,
  },
  projName: {
    fontSize: 14,
    fontWeight: '600',
  },
  wt: {
    borderWidth: 1,
    paddingTop: 8,
    paddingBottom: 6,
    paddingHorizontal: 6,
    gap: 4,
  },
  wtHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  wtNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  wtName: {
    fontSize: 14,
    fontWeight: '600',
  },
  wtBranch: {
    fontSize: 11,
    paddingHorizontal: 6,
    paddingBottom: 2,
  },
  sessRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingVertical: 8,
    paddingHorizontal: 8,
    borderRadius: RADII.lg,
  },
  sessMain: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  sessTitle: {
    fontSize: 14,
    fontWeight: '500',
  },
  sessMeta: {
    fontSize: 11,
  },
  sessRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  botsCard: {
    borderRadius: RADII.card,
    borderWidth: 1,
    overflow: 'hidden',
  },
  botRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 11,
    paddingHorizontal: 12,
  },
  botLast: {
    fontSize: 12,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: RADII.pill,
  },
});
