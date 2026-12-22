import { PairLinkScreen } from './PairLinkScreen';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CheckIcon, ChevronDownIcon, CloudIcon } from '../components/Icons';
import { QrMatrix } from '../components/QrMatrix';
import { HeaderTextButton, ScreenHeader } from '../components/ScreenHeader';
import { SwitchToggle } from '../components/SwitchToggle';
import { useI18n } from '../i18n';
import { FONTS, RADII, useTheme, withAlpha } from '../theme';
import type { HostRouteDisplay } from '../types';

interface PairingScreenProps {
  real?: boolean;
  pairDone: boolean;
  pairManualOpen: boolean;
  pairCode: string;
  tunnelOn: boolean;
  tunnelStep: number;
  route: HostRouteDisplay;
  onBack: () => void;
  onResetPair: () => void;
  onSimulateScan: () => void;
  onToggleManual: () => void;
  onChangeCode: (raw: string) => void;
  onSubmitCode: () => void;
  onScanCode: (code: string) => void | Promise<void>;
  onToggleTunnel: () => void;
  onGoStart: () => void;
  onGoSession: () => void;
}

export function PairingScreen({
  real = false,
  pairDone,
  pairManualOpen,
  pairCode,
  tunnelOn,
  tunnelStep,
  route,
  onBack,
  onResetPair,
  onSimulateScan,
  onToggleManual,
  onChangeCode,
  onSubmitCode,
  onScanCode,
  onToggleTunnel,
  onGoStart,
  onGoSession,
}: PairingScreenProps) {
  const { theme, platformStyle } = useTheme();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const btnRadius = platformStyle === 'android' ? RADII.pill : RADII.xl;

  if (real) return <PairLinkScreen value={pairCode} onChange={onChangeCode} onSubmit={onSubmitCode} onScan={onScanCode} onBack={onBack} />;

  const steps = [t.pairTunnelStep1, t.pairTunnelStep2, t.pairTunnelStep3];

  return (
    <View style={[styles.root, { backgroundColor: theme.canvas }]}>
      <ScreenHeader
        title={t.pairTitle}
        onBack={onBack}
        backLabel={t.backToStart}
        right={
          pairDone ? <HeaderTextButton label={t.pairNewCode} onPress={onResetPair} /> : null
        }
      />

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.body,
          pairDone && styles.bodySuccess,
          {
            paddingBottom: 28 + insets.bottom,
            paddingLeft: 14 + insets.left,
            paddingRight: 14 + insets.right,
          },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {!pairDone ? (
          <>
            <View style={styles.intro}>
              <Text style={[styles.headline, { color: theme.fg, fontFamily: FONTS.sans }]}>
                {t.pairHeadline}
              </Text>
              <Text style={[styles.sub, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                {t.pairSub}
              </Text>
            </View>

            <View
              style={[
                styles.qrStage,
                { backgroundColor: theme.elevated, borderColor: theme.hairline },
              ]}
            >
              <QrMatrix />
              <Pressable
                onPress={onSimulateScan}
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
                  {t.pairScanBtn}
                </Text>
              </Pressable>
              <Text style={[styles.lanHint, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
                {t.pairLanHint}
              </Text>
            </View>

            <View
              style={[
                styles.card,
                { backgroundColor: theme.elevated, borderColor: theme.hairline },
              ]}
            >
              <Pressable
                onPress={onToggleManual}
                accessibilityRole="button"
                accessibilityState={{ expanded: pairManualOpen }}
                style={styles.accordionHead}
              >
                <Text style={[styles.cardTitle, { color: theme.fg, fontFamily: FONTS.sans }]}>
                  {t.pairManualToggle}
                </Text>
                <View
                  style={{
                    transform: [{ rotate: pairManualOpen ? '180deg' : '0deg' }],
                  }}
                >
                  <ChevronDownIcon size={16} color={theme.fgMuted} />
                </View>
              </Pressable>

              {pairManualOpen ? (
                <View style={styles.manualBody}>
                  <Text style={[styles.manualLbl, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                    {t.pairManualLabel}
                  </Text>
                  <TextInput
                    value={pairCode}
                    onChangeText={onChangeCode}
                    keyboardType="number-pad"
                    maxLength={6}
                    placeholder="482910"
                    placeholderTextColor={theme.fgSubtle}
                    style={[
                      styles.codeInput,
                      {
                        backgroundColor: theme.canvas,
                        borderColor: theme.hairlineStrong,
                        color: theme.fg,
                        fontFamily: FONTS.mono,
                      },
                    ]}
                  />
                  <Pressable
                    onPress={onSubmitCode}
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
                      {t.pairManualSubmit}
                    </Text>
                  </Pressable>
                </View>
              ) : null}
            </View>

            <View
              style={[
                styles.card,
                { backgroundColor: theme.elevated, borderColor: theme.hairline },
              ]}
            >
              <View style={styles.tunnelRow}>
                <View style={styles.tunnelCopy}>
                  <Text style={[styles.cardTitle, { color: theme.fg, fontFamily: FONTS.sans }]}>
                    {t.pairTunnelTitle}
                  </Text>
                  <Text style={[styles.tunnelDesc, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                    {t.pairTunnelDesc}
                  </Text>
                </View>
                <SwitchToggle
                  value={tunnelOn}
                  onToggle={onToggleTunnel}
                  accessibilityLabel={t.pairTunnelTitle}
                />
              </View>

              {tunnelOn ? (
                <View style={[styles.steps, { borderTopColor: theme.hairline }]}>
                  {steps.map((label, i) => {
                    const done = tunnelStep > i;
                    return (
                      <View key={label} style={styles.stepRow}>
                        <View style={styles.stepLeft}>
                          <View
                            style={[
                              styles.dot,
                              { backgroundColor: done ? theme.emerald : theme.amber },
                            ]}
                          />
                          <Text
                            style={[
                              styles.stepLbl,
                              {
                                color: done ? theme.fg : theme.fgMuted,
                                fontFamily: FONTS.sans,
                              },
                            ]}
                          >
                            {label}
                          </Text>
                        </View>
                        <Text
                          style={[
                            styles.stepMark,
                            {
                              color: done ? theme.emerald : theme.fgSubtle,
                              fontFamily: FONTS.mono,
                            },
                          ]}
                        >
                          {done ? '✓' : '…'}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              ) : null}
            </View>
          </>
        ) : (
          <View style={styles.success}>
            <View
              style={[
                styles.okCircle,
                {
                  backgroundColor: withAlpha(theme.emerald, 0.14),
                  borderColor: withAlpha(theme.emerald, 0.45),
                },
              ]}
            >
              <CheckIcon size={30} color={theme.emerald} strokeWidth={2.2} />
            </View>
            <Text style={[styles.headline, { color: theme.fg, fontFamily: FONTS.sans }]}>
              {t.pairDoneTitle}
            </Text>
            <Text style={[styles.successSub, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
              {t.pairDoneSub}
            </Text>

            <View
              style={[
                styles.chip,
                { backgroundColor: theme.elevated, borderColor: theme.hairline },
              ]}
            >
              {route.isLan ? (
                <View style={[styles.dot, { backgroundColor: theme.emerald }]} />
              ) : (
                <CloudIcon size={13} color={theme.fgMuted} />
              )}
              <Text style={[styles.chipTxt, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                {route.short}
              </Text>
            </View>

            <View style={styles.successBtns}>
              <Pressable
                onPress={onGoStart}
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
                  {t.pairGoStart}
                </Text>
              </Pressable>
              <Pressable
                onPress={onGoSession}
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
                  {t.pairOpenSession}
                </Text>
              </Pressable>
            </View>
          </View>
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
  bodySuccess: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  intro: {
    gap: 4,
    alignItems: 'center',
    paddingTop: 4,
  },
  headline: {
    fontSize: 20,
    fontWeight: '600',
    letterSpacing: -0.4,
    textAlign: 'center',
  },
  sub: {
    fontSize: 13,
    textAlign: 'center',
  },
  qrStage: {
    alignItems: 'center',
    gap: 12,
    padding: 16,
    borderRadius: RADII.qrStage,
    borderWidth: 1,
  },
  primaryBtn: {
    width: '100%',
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
    width: '100%',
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
  lanHint: {
    fontSize: 12,
    textAlign: 'center',
  },
  card: {
    padding: 14,
    borderRadius: RADII.card,
    borderWidth: 1,
    gap: 10,
  },
  accordionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardTitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  manualBody: {
    gap: 10,
    paddingTop: 4,
  },
  manualLbl: {
    fontSize: 12,
  },
  codeInput: {
    width: '100%',
    height: 48,
    paddingHorizontal: 14,
    borderRadius: RADII.xl,
    borderWidth: 1,
    fontSize: 20,
    letterSpacing: 7,
    textAlign: 'center',
  },
  tunnelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  tunnelCopy: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  tunnelDesc: {
    fontSize: 12,
    lineHeight: 17,
  },
  steps: {
    gap: 8,
    paddingTop: 10,
    borderTopWidth: 1,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  stepLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  stepLbl: {
    fontSize: 13,
  },
  stepMark: {
    fontSize: 12,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: RADII.pill,
  },
  success: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    paddingVertical: 20,
    paddingHorizontal: 12,
  },
  okCircle: {
    width: 64,
    height: 64,
    borderRadius: RADII.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  successSub: {
    fontSize: 13,
    textAlign: 'center',
    maxWidth: 280,
    lineHeight: 19,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  chipTxt: {
    fontSize: 12,
  },
  successBtns: {
    width: '100%',
    gap: 8,
    marginTop: 12,
  },
});
