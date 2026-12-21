import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useI18n } from '../i18n';
import { FONTS, RADII, useTheme } from '../theme';
import type { ApprovalBlock, PermissionView } from '../permissionView';
import type { PermissionCardMeta } from '../types';
import { Avatar } from './Avatar';
import { BottomSheet } from './BottomSheet';

/** A real request from the desktop: shown as it is, never as a demo card. */
export interface RealApproval {
  slug: string;
  view: PermissionView;
  /** Approving is refused (details missing, or the request is out of date). */
  block: ApprovalBlock | null;
}

interface ApprovalSheetProps {
  visible: boolean;
  meta: PermissionCardMeta | null;
  /** When set, the sheet shows this request instead of `meta`. */
  real?: RealApproval | null;
  onApprove: () => void;
  onReject: () => void;
  onOpenSession: () => void;
  onClose: () => void;
}

/** Approval bottom sheet matching the Zgoda sheet in Telefon.dc.html. */
export function ApprovalSheet({
  visible,
  meta,
  real,
  onApprove,
  onReject,
  onOpenSession,
  onClose,
}: ApprovalSheetProps) {
  const { theme, platformStyle } = useTheme();
  const { t, locale } = useI18n();
  if (!meta && !real) return null;

  const btnRadius = platformStyle === 'android' ? RADII.pill : RADII.xl;
  const detailText = meta ? (locale === 'en' ? meta.detailEn : meta.detailPl) : '';
  const blocked = real?.block ?? null;

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      titleNode={
        <View style={styles.headRow}>
          <Avatar id={meta?.av ?? 'claude'} size="sm" waitingForApproval />
          <View style={styles.headCol}>
            <Text
              style={[styles.headTitle, { color: theme.fg, fontFamily: FONTS.sans }]}
              numberOfLines={1}
            >
              {t.approvalTitle}
            </Text>
            <Text style={[styles.headEnv, { color: theme.amber, fontFamily: FONTS.sans }]}>
              {meta ? meta.envLabel : real!.slug}
            </Text>
          </View>
        </View>
      }
    >
      {real ? (
        <>
          <View
            style={[
              styles.diffCard,
              { backgroundColor: theme.terminalBg, borderColor: theme.hairline },
            ]}
          >
            <View
              style={[
                styles.diffHead,
                { backgroundColor: theme.elevated2, borderBottomColor: theme.hairline },
              ]}
            >
              <Text style={[styles.diffPath, { color: theme.fgMuted, fontFamily: FONTS.mono }]}>
                {real.view.tool ?? t.approvalToolLabel}
              </Text>
            </View>
            <View style={styles.diffBody}>
              {(real.view.inputLines.length > 0
                ? real.view.inputLines
                : real.view.message
                  ? [real.view.message]
                  : []
              ).map((line, idx) => (
                <Text
                  key={`real-${idx}`}
                  style={[styles.diffLine, { fontFamily: FONTS.mono, color: theme.fg }]}
                >
                  {line}
                </Text>
              ))}
            </View>
          </View>
          {blocked ? (
            <Text style={[styles.desc, { color: theme.amber, fontFamily: FONTS.sans }]}>
              {blocked === 'missing' ? t.approvalDetailsMissing : blocked === 'truncated' ? t.approvalTruncated : t.approvalStale}
            </Text>
          ) : null}
        </>
      ) : null}
      {meta ? (
        <>
      <Text style={[styles.desc, { color: theme.fg, fontFamily: FONTS.sans }]}>
        {detailText}
      </Text>

      <View
        style={[
          styles.diffCard,
          { backgroundColor: theme.terminalBg, borderColor: theme.hairline },
        ]}
      >
        <View
          style={[
            styles.diffHead,
            { backgroundColor: theme.elevated2, borderBottomColor: theme.hairline },
          ]}
        >
          <Text style={[styles.diffPath, { color: theme.fgMuted, fontFamily: FONTS.mono }]}>
            {meta.diffPath}
          </Text>
          <View style={styles.diffStats}>
            <Text style={[styles.diffStat, { color: theme.emerald, fontFamily: FONTS.mono }]}>
              +{meta.diffAdd}
            </Text>
            <Text style={[styles.diffStat, { color: theme.rose, fontFamily: FONTS.mono }]}>
              −{meta.diffDel}
            </Text>
          </View>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View style={styles.diffBody}>
            {meta.diffLines.map((line, idx) => (
              <Text
                key={`${meta.id}-${idx}`}
                style={[
                  styles.diffLine,
                  {
                    fontFamily: FONTS.mono,
                    color:
                      line.kind === 'add'
                        ? theme.emerald
                        : line.kind === 'del'
                          ? theme.rose
                          : theme.fgMuted,
                    backgroundColor:
                      line.kind === 'add'
                        ? theme.diffAddBg
                        : line.kind === 'del'
                          ? theme.diffRemoveBg
                          : 'transparent',
                  },
                ]}
              >
                {line.text}
              </Text>
            ))}
          </View>
        </ScrollView>
      </View>
        </>
      ) : null}

      <View style={styles.actions}>
        <Pressable
          disabled={!!blocked}
          onPress={onApprove}
          style={({ pressed }) => [
            styles.primaryBtn,
            {
              backgroundColor: theme.ctaBg,
              borderRadius: btnRadius,
              opacity: blocked ? 0.4 : pressed ? 0.9 : 1,
            },
          ]}
        >
          <Text style={[styles.primaryTxt, { color: theme.ctaFg, fontFamily: FONTS.sans }]}>
            {t.approve}
          </Text>
        </Pressable>
        <Pressable
          onPress={onReject}
          style={({ pressed }) => [
            styles.secondaryBtn,
            {
              backgroundColor: pressed ? theme.elevated2 : theme.elevated,
              borderColor: theme.hairlineStrong,
              borderRadius: btnRadius,
            },
          ]}
        >
          <Text style={[styles.secondaryTxt, { color: theme.fg, fontFamily: FONTS.sans }]}>
            {t.reject}
          </Text>
        </Pressable>
      </View>

      <Pressable onPress={onOpenSession} style={styles.textLink}>
        <Text style={[styles.textLinkLbl, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
          {t.approvalOpenSession}
        </Text>
      </Pressable>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  headRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  headCol: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  headTitle: {
    fontSize: 16,
    fontWeight: '600',
  },
  headEnv: {
    fontSize: 12,
  },
  desc: {
    fontSize: 14.5,
    lineHeight: 21,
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
    minHeight: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryTxt: {
    fontSize: 15,
    fontWeight: '600',
  },
  secondaryBtn: {
    flex: 1,
    minHeight: 46,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryTxt: {
    fontSize: 15,
    fontWeight: '500',
  },
  textLink: {
    alignSelf: 'center',
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  textLinkLbl: {
    fontSize: 14,
    fontWeight: '500',
  },
});
