import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EmptyData } from '../components/EmptyData';
import { CheckIcon, RefreshIcon } from '../components/Icons';
import { HeaderIconButton, ScreenHeader } from '../components/ScreenHeader';
import { formatString, useI18n } from '../i18n';
import { FONTS, RADII, useTheme } from '../theme';
import type { DiffFile, GitStage } from '../types';

interface ChangesScreenProps {
  unavailable?: string;
  files: DiffFile[];
  commitMsg: string;
  gitStage: GitStage;
  pushPct: number;
  onBack: () => void;
  onRefresh: () => void;
  onToggleAllStage: () => void;
  onToggleFileStage: (index: number) => void;
  onToggleFileOpen: (index: number) => void;
  onChangeCommitMsg: (text: string) => void;
  onCommit: () => void;
  onPush: () => void;
  onResetGit: () => void;
}

/** Git source control screen matching `isZmiany` in Telefon.dc.html. */
export function ChangesScreen({
  unavailable,
  files,
  commitMsg,
  gitStage,
  pushPct,
  onBack,
  onRefresh,
  onToggleAllStage,
  onToggleFileStage,
  onToggleFileOpen,
  onChangeCommitMsg,
  onCommit,
  onPush,
  onResetGit,
}: ChangesScreenProps) {
  const { theme, platformStyle } = useTheme();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const btnRadius = platformStyle === 'android' ? RADII.pill : RADII.xl;

  const stagedCount = files.filter((f) => f.staged).length;
  const allStaged = stagedCount === files.length;
  if (unavailable) return <View style={[styles.root, { backgroundColor: theme.canvas }]}>
    <ScreenHeader title={t.changesTitle} onBack={onBack} backLabel={t.backToSession} />
    <View style={[styles.body, { paddingLeft: 14 + insets.left, paddingRight: 14 + insets.right }]}><EmptyData text={unavailable} /></View>
  </View>;


  return (
    <View style={[styles.root, { backgroundColor: theme.canvas }]}>
      <ScreenHeader
        title={t.changesTitle}
        onBack={onBack}
        backLabel={t.backToSession}
        subtitle={
          <Text style={[styles.subBranch, { color: theme.fgMuted, fontFamily: FONTS.mono }]}>
            fix/webhook-retry
          </Text>
        }
        right={
          <HeaderIconButton onPress={onRefresh} accessibilityLabel={t.refresh}>
            <RefreshIcon size={16} color={theme.fg} />
          </HeaderIconButton>
        }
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
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.secHead}>
          <Text style={[styles.secTitle, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
            {formatString(t.toCommit, { n: stagedCount, total: files.length })}
          </Text>
          <Pressable onPress={onToggleAllStage} hitSlop={6}>
            <Text style={[styles.toggleAll, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
              {allStaged ? t.deselectAll : t.selectAll}
            </Text>
          </Pressable>
        </View>

        <View
          style={[
            styles.gitList,
            { backgroundColor: theme.elevated, borderColor: theme.hairline },
          ]}
        >
          {files.map((file, idx) => (
            <View
              key={file.path}
              style={[
                idx < files.length - 1 && {
                  borderBottomWidth: 1,
                  borderBottomColor: theme.hairline,
                },
              ]}
            >
              <View style={styles.gitRow}>
                <Pressable
                  onPress={() => onToggleFileStage(idx)}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: file.staged }}
                  style={[
                    styles.chk,
                    {
                      backgroundColor: file.staged ? theme.emerald : theme.canvas,
                      borderColor: file.staged ? theme.emerald : theme.hairlineStrong,
                    },
                  ]}
                >
                  {file.staged ? (
                    <CheckIcon size={12} color={theme.stage} strokeWidth={2.5} />
                  ) : null}
                </Pressable>
                <Pressable
                  onPress={() => onToggleFileOpen(idx)}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: file.open }}
                  style={styles.pathBtn}
                >
                  <Text
                    style={[styles.path, { color: theme.fg, fontFamily: FONTS.mono }]}
                    numberOfLines={1}
                  >
                    {file.path}
                  </Text>
                  <View style={styles.statRow}>
                    <Text style={[styles.statTxt, { color: theme.emerald, fontFamily: FONTS.mono }]}>
                      +{file.add}
                    </Text>
                    <Text style={[styles.statTxt, { color: theme.rose, fontFamily: FONTS.mono }]}>
                      −{file.del}
                    </Text>
                  </View>
                </Pressable>
              </View>

              {file.open ? (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  style={[
                    styles.diffBox,
                    {
                      backgroundColor: theme.terminalBg,
                      borderTopColor: theme.hairline,
                    },
                  ]}
                >
                  <View style={styles.diffInner}>
                    {file.lines.map((ln, lineIdx) => (
                      <Text
                        key={`${file.path}-${lineIdx}`}
                        style={[
                          styles.diffLn,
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
              ) : null}
            </View>
          ))}
        </View>

        <View
          style={[
            styles.commitBox,
            { backgroundColor: theme.elevated, borderColor: theme.hairline },
          ]}
        >
          <Text style={[styles.commitLbl, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
            {t.commitMsgLabel}
          </Text>
          <TextInput
            value={commitMsg}
            onChangeText={onChangeCommitMsg}
            multiline
            placeholder={t.commitMsgPlaceholder}
            placeholderTextColor={theme.fgSubtle}
            style={[
              styles.msgInput,
              {
                backgroundColor: theme.canvas,
                borderColor: theme.hairlineStrong,
                color: theme.fg,
                fontFamily: FONTS.sans,
              },
            ]}
          />

          {gitStage === 'edit' ? (
            <Pressable
              onPress={onCommit}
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
                {formatString(t.commitBtn, { n: stagedCount })}
              </Text>
            </Pressable>
          ) : null}

          {gitStage === 'committed' ? (
            <>
              <View style={styles.rowBetween}>
                <Text style={[styles.statusTxt, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                  {t.commitCreated}
                </Text>
                <Text style={[styles.shaTxt, { color: theme.emerald, fontFamily: FONTS.mono }]}>
                  a4f8c21
                </Text>
              </View>
              <Pressable
                onPress={onPush}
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
                  {t.pushOriginBtn}
                </Text>
              </Pressable>
            </>
          ) : null}

          {gitStage === 'pushing' ? (
            <>
              <View style={styles.rowBetween}>
                <Text style={[styles.statusTxt, { color: theme.fg, fontFamily: FONTS.sans }]}>
                  {t.pushing}
                </Text>
                <Text style={[styles.shaTxt, { color: theme.fgMuted, fontFamily: FONTS.mono }]}>
                  {pushPct}%
                </Text>
              </View>
              <View style={[styles.progTrack, { backgroundColor: theme.elevated2 }]}>
                <View
                  style={[
                    styles.progFill,
                    { width: `${pushPct}%`, backgroundColor: theme.emerald },
                  ]}
                />
              </View>
            </>
          ) : null}

          {gitStage === 'pushed' ? (
            <>
              <View style={styles.pushedRow}>
                <CheckIcon size={16} color={theme.emerald} strokeWidth={2.2} />
                <Text style={[styles.pushedTxt, { color: theme.emerald, fontFamily: FONTS.sans }]}>
                  {t.pushedCommit}
                </Text>
              </View>
              <View style={[styles.progTrack, { backgroundColor: theme.elevated2 }]}>
                <View
                  style={[
                    styles.progFill,
                    { width: '100%', backgroundColor: theme.emerald },
                  ]}
                />
              </View>
              <View style={styles.pushedActs}>
                <Pressable
                  onPress={onBack}
                  style={({ pressed }) => [
                    styles.secondaryBtn,
                    {
                      flex: 1,
                      backgroundColor: pressed ? theme.elevated2 : theme.elevated,
                      borderColor: theme.hairlineStrong,
                      borderRadius: btnRadius,
                    },
                  ]}
                >
                  <Text style={[styles.secondaryTxt, { color: theme.fg, fontFamily: FONTS.sans }]}>
                    {t.backToPr}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={onResetGit}
                  style={({ pressed }) => [
                    styles.secondaryBtn,
                    {
                      paddingHorizontal: 18,
                      backgroundColor: pressed ? theme.elevated2 : theme.elevated,
                      borderColor: theme.hairlineStrong,
                      borderRadius: btnRadius,
                    },
                  ]}
                >
                  <Text style={[styles.secondaryTxt, { color: theme.fg, fontFamily: FONTS.sans }]}>
                    {t.reset}
                  </Text>
                </Pressable>
              </View>
            </>
          ) : null}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  subBranch: {
    fontSize: 12,
  },
  scroll: {
    flex: 1,
  },
  body: {
    padding: 14,
    gap: 14,
    paddingBottom: 28,
  },
  secHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
  },
  secTitle: {
    fontSize: 13,
    fontWeight: '600',
  },
  toggleAll: {
    fontSize: 13,
    fontWeight: '500',
  },
  gitList: {
    borderRadius: RADII.card,
    borderWidth: 1,
    overflow: 'hidden',
  },
  gitRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 11,
    paddingHorizontal: 12,
  },
  chk: {
    width: 22,
    height: 22,
    borderRadius: RADII.sm,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pathBtn: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  path: {
    flex: 1,
    fontSize: 12.5,
  },
  statRow: {
    flexDirection: 'row',
    gap: 6,
  },
  statTxt: {
    fontSize: 12,
  },
  diffBox: {
    borderTopWidth: 1,
    paddingVertical: 8,
  },
  diffInner: {
    minWidth: '100%',
  },
  diffLn: {
    fontSize: 11.5,
    lineHeight: 19,
    paddingHorizontal: 12,
    paddingVertical: 1,
  },
  commitBox: {
    padding: 14,
    borderRadius: RADII.card,
    borderWidth: 1,
    gap: 10,
  },
  commitLbl: {
    fontSize: 13,
    fontWeight: '600',
  },
  msgInput: {
    minHeight: 68,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: RADII.lg,
    borderWidth: 1,
    fontSize: 14,
    lineHeight: 20,
    textAlignVertical: 'top',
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
  secondaryBtn: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryTxt: {
    fontSize: 15,
    fontWeight: '500',
  },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  statusTxt: {
    fontSize: 13,
  },
  shaTxt: {
    fontSize: 13,
  },
  progTrack: {
    height: 6,
    borderRadius: RADII.pill,
    overflow: 'hidden',
  },
  progFill: {
    height: '100%',
    borderRadius: RADII.pill,
  },
  pushedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pushedTxt: {
    fontSize: 14,
    fontWeight: '600',
  },
  pushedActs: {
    flexDirection: 'row',
    gap: 8,
  },
});
