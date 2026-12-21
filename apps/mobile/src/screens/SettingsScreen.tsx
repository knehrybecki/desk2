import type { useNtfy } from '../useNtfy';
import { NtfySettings } from '../components/NtfySettings';
import type { RemoteDevice, RemoteSettings } from '@desk2/protocol';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronRightIcon, MonitorIcon, QrIcon } from '../components/Icons';
import { EmptyData } from '../components/EmptyData';
import { liveTexts } from '../liveTexts';
import { ScreenHeader } from '../components/ScreenHeader';
import { SwitchToggle } from '../components/SwitchToggle';
import { useI18n } from '../i18n';
import { FONTS, RADII, THEME_ORDER, THEMES, useTheme } from '../theme';
import type { HostDescriptor, HostRouteDisplay, NetMode } from '../types';

interface SettingsScreenProps {
  real?: boolean;
  ntfy?: ReturnType<typeof useNtfy>;
  activeHost: HostDescriptor;
  route: HostRouteDisplay;
  netMode: NetMode;
  devices: RemoteDevice[];
  remoteSettings: RemoteSettings;
  approvalNotificationsEnabled: boolean;
  onBack: () => void;
  onSwitchNet: (next: NetMode) => void;
  onOpenHostSheet: () => void;
  onSaveRemoteSettings: (next: RemoteSettings) => void;
  onToggleApprovalNotifications: () => void;
  onOpenPairing: () => void;
  onTriggerBanner: () => void;
  onTriggerCall: () => void;
  onOpenPermissions: () => void;
  onResetDemo: () => void;
}

export function SettingsScreen({
  real = false,
  ntfy,
  activeHost,
  route,
  netMode,
  devices,
  remoteSettings,
  approvalNotificationsEnabled,
  onBack,
  onSwitchNet,
  onOpenHostSheet,
  onSaveRemoteSettings,
  onToggleApprovalNotifications,
  onOpenPairing,
  onTriggerBanner,
  onTriggerCall,
  onOpenPermissions,
  onResetDemo,
}: SettingsScreenProps) {
  const { theme, themeId, setThemeId, platformStyle, setPlatformStyle } = useTheme();
  const { t, locale, setLocale } = useI18n();
  const insets = useSafeAreaInsets();
  const live = liveTexts(locale);
  const [relayDraft, setRelayDraft] = useState(remoteSettings.relayUrl ?? '');
  const [tunnelDraft, setTunnelDraft] = useState(remoteSettings.cloudflareTunnel ?? '');
  const btnRadius = platformStyle === 'android' ? RADII.pill : RADII.xl;

  useEffect(() => {
    setRelayDraft(remoteSettings.relayUrl ?? '');
    setTunnelDraft(remoteSettings.cloudflareTunnel ?? '');
  }, [remoteSettings.cloudflareTunnel, remoteSettings.relayUrl]);

  const handleSave = () => {
    onSaveRemoteSettings({
      relayUrl: relayDraft.trim() || null,
      cloudflareTunnel: tunnelDraft.trim() || null,
    });
  };

  return (
    <View style={[styles.root, { backgroundColor: theme.canvas }]}>
      <ScreenHeader
        title={t.settingsTitle}
        onBack={onBack}
        backLabel={t.backToStart}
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
        {real && ntfy && <NtfySettings {...ntfy} onToggle={()=>void ntfy.toggle()} onRefresh={ntfy.refresh}/>}
        {/* General */}
        <View style={styles.group}>
          <Text style={[styles.secLbl, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
            {t.settingsGeneral}
          </Text>

          <View
            style={[
              styles.card,
              { backgroundColor: theme.elevated, borderColor: theme.hairline },
            ]}
          >
            <Text style={[styles.rowLbl, { color: theme.fg, fontFamily: FONTS.sans }]}>
              {t.settingsLanguage}
            </Text>
            <View
              style={[
                styles.seg,
                { backgroundColor: theme.canvas, borderColor: theme.hairline },
              ]}
            >
              {(
                [
                  { id: 'pl', label: 'Polski' },
                  { id: 'en', label: 'English' },
                ] as const
              ).map((opt) => {
                const on = locale === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    onPress={() => setLocale(opt.id)}
                    style={[styles.segBtn, on && { backgroundColor: theme.ctaBg }]}
                  >
                    <Text
                      style={[
                        styles.segTxt,
                        {
                          color: on ? theme.ctaFg : theme.fgMuted,
                          fontWeight: on ? '600' : '500',
                          fontFamily: FONTS.sans,
                        },
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={[styles.hr, { backgroundColor: theme.hairline }]} />

            <Text style={[styles.rowLbl, { color: theme.fg, fontFamily: FONTS.sans }]}>
              {t.settingsPlatform}
            </Text>
            <View
              style={[
                styles.seg,
                { backgroundColor: theme.canvas, borderColor: theme.hairline },
              ]}
            >
              {(
                [
                  { id: 'ios', label: 'iPhone' },
                  { id: 'android', label: 'Android' },
                ] as const
              ).map((opt) => {
                const on = platformStyle === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    onPress={() => setPlatformStyle(opt.id)}
                    style={[styles.segBtn, on && { backgroundColor: theme.ctaBg }]}
                  >
                    <Text
                      style={[
                        styles.segTxt,
                        {
                          color: on ? theme.ctaFg : theme.fgMuted,
                          fontWeight: on ? '600' : '500',
                          fontFamily: FONTS.sans,
                        },
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={[styles.hr, { backgroundColor: theme.hairline }]} />

            <Text style={[styles.rowLbl, { color: theme.fg, fontFamily: FONTS.sans }]}>
              {t.settingsTheme}
            </Text>
            <View style={styles.themeGrid}>
              {THEME_ORDER.map((id) => {
                const tk = THEMES[id];
                const on = id === themeId;
                return (
                  <Pressable
                    key={id}
                    onPress={() => setThemeId(id)}
                    style={[
                      styles.themeChip,
                      {
                        backgroundColor: on ? theme.elevated2 : theme.canvas,
                        borderColor: on ? theme.fgMuted : theme.hairline,
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.themeDot,
                        {
                          backgroundColor: tk.canvas,
                          borderColor: tk.accent,
                        },
                      ]}
                    />
                    <Text
                      style={[
                        styles.themeTxt,
                        { color: on ? theme.fg : theme.fgMuted, fontFamily: FONTS.sans },
                      ]}
                    >
                      {locale === 'en' ? tk.labelEn : tk.labelPl}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={[styles.hr, { backgroundColor: theme.hairline }]} />

            <View style={styles.switchRow}>
              <View style={styles.switchCopy}>
                <Text style={[styles.rowLbl, { color: theme.fg, fontFamily: FONTS.sans }]}>
                  {t.settingsApprovalNotifs}
                </Text>
                <Text style={[styles.hintTxt, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
                  {t.settingsApprovalNotifsDesc}
                </Text>
              </View>
              <SwitchToggle
                value={approvalNotificationsEnabled}
                onToggle={onToggleApprovalNotifications}
                accessibilityLabel={t.settingsApprovalNotifs}
              />
            </View>
          </View>
        </View>

        {/* Remote connection */}
        <View style={styles.group}>
          <Text style={[styles.secLbl, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
            {t.settingsNetwork}
          </Text>

          {real ? <EmptyData text={activeHost.name + ' · ' + route.short + ' · ' + route.lat + '\n' + live.network} /> : (
          <View
            style={[
              styles.card,
              { backgroundColor: theme.elevated, borderColor: theme.hairline },
            ]}
          >
            <Text style={[styles.rowLbl, { color: theme.fg, fontFamily: FONTS.sans }]}>
              {t.settingsNetMode}
            </Text>
            <View
              style={[
                styles.seg,
                { backgroundColor: theme.canvas, borderColor: theme.hairline },
              ]}
            >
              {(
                [
                  { id: 'lan', label: t.settingsNetLan },
                  { id: 'internet', label: t.settingsNetInternet },
                ] as const
              ).map((opt) => {
                const on = netMode === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    onPress={() => onSwitchNet(opt.id)}
                    style={[styles.segBtn, on && { backgroundColor: theme.ctaBg }]}
                  >
                    <Text
                      style={[
                        styles.segTxt,
                        {
                          color: on ? theme.ctaFg : theme.fgMuted,
                          fontWeight: on ? '600' : '500',
                          fontFamily: FONTS.sans,
                        },
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={[styles.hr, { backgroundColor: theme.hairline }]} />

            <Pressable onPress={onOpenHostSheet} style={styles.linkRow}>
              <View style={styles.linkRowLeft}>
                <MonitorIcon size={17} color={theme.fgMuted} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[styles.rowLbl, { color: theme.fg, fontFamily: FONTS.sans }]}>
                    {t.settingsActiveHost}: {activeHost.name}
                  </Text>
                  <Text
                    style={[styles.metaMono, { color: theme.fgSubtle, fontFamily: FONTS.mono }]}
                    numberOfLines={1}
                  >
                    {route.short}
                  </Text>
                </View>
              </View>
              <ChevronRightIcon size={16} color={theme.fgSubtle} />
            </Pressable>

            <View style={[styles.hr, { backgroundColor: theme.hairline }]} />

            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldLbl, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                {t.settingsRelayLabel}
              </Text>
              <TextInput
                value={relayDraft}
                onChangeText={setRelayDraft}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder={t.settingsRelayPlaceholder}
                placeholderTextColor={theme.fgSubtle}
                style={[
                  styles.input,
                  {
                    backgroundColor: theme.canvas,
                    borderColor: theme.hairlineStrong,
                    color: theme.fg,
                    fontFamily: FONTS.mono,
                  },
                ]}
              />
            </View>

            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldLbl, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
                {t.settingsTunnelLabel}
              </Text>
              <TextInput
                value={tunnelDraft}
                onChangeText={setTunnelDraft}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder={t.settingsTunnelPlaceholder}
                placeholderTextColor={theme.fgSubtle}
                style={[
                  styles.input,
                  {
                    backgroundColor: theme.canvas,
                    borderColor: theme.hairlineStrong,
                    color: theme.fg,
                    fontFamily: FONTS.mono,
                  },
                ]}
              />
            </View>

            <Pressable
              onPress={handleSave}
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
                {t.save}
              </Text>
            </Pressable>

            <View style={[styles.hr, { backgroundColor: theme.hairline }]} />

            <View style={styles.transportNote}>
              <Text style={[styles.fieldLbl, { color: theme.fg, fontFamily: FONTS.sans }]}>
                {t.settingsTransportLbl}: {t.settingsTransportMock}
              </Text>
              <Text style={[styles.hintTxt, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
                {t.settingsTransportIrohHint}
              </Text>
            </View>
          </View>
          )}
        </View>

        {/* Paired devices */}
        <View style={styles.group}>
          <Text style={[styles.secLbl, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
            {t.settingsPairedDevices}
          </Text>
          <View
            style={[
              styles.card,
              { backgroundColor: theme.elevated, borderColor: theme.hairline, gap: 10 },
            ]}
          >
            {real && devices.length === 0 ? <EmptyData text={live.devices} /> : null}
            {devices.map((dev, idx) => (
              <View
                key={dev.nodeId}
                style={[
                  styles.deviceRow,
                  idx < devices.length - 1 && {
                    paddingBottom: 10,
                    borderBottomWidth: 1,
                    borderBottomColor: theme.hairline,
                  },
                ]}
              >
                <View
                  style={[
                    styles.dot,
                    { backgroundColor: dev.route ? theme.emerald : theme.fgSubtle },
                  ]}
                />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text
                    style={[styles.rowLbl, { color: theme.fg, fontFamily: FONTS.sans }]}
                    numberOfLines={1}
                  >
                    {dev.name}
                  </Text>
                  <Text
                    style={[styles.metaMono, { color: theme.fgSubtle, fontFamily: FONTS.mono }]}
                    numberOfLines={1}
                  >
                    {dev.nodeId}
                  </Text>
                </View>
                <Text style={[styles.metaMono, { color: theme.fgMuted, fontFamily: FONTS.mono }]}>
                  {dev.route ? `${dev.route.kind.toUpperCase()} · ${dev.route.latencyMs} ms` : '—'}
                </Text>
              </View>
            ))}

            <Pressable
              onPress={onOpenPairing}
              style={({ pressed }) => [
                styles.secondaryBtn,
                {
                  backgroundColor: pressed ? theme.elevated2 : theme.canvas,
                  borderColor: theme.hairlineStrong,
                  borderRadius: btnRadius,
                },
              ]}
            >
              <QrIcon size={15} color={theme.fg} />
              <Text style={[styles.secondaryTxt, { color: theme.fg, fontFamily: FONTS.sans }]}>
                {t.settingsPairing}
              </Text>
            </Pressable>
          </View>
        </View>

        {/* Demo simulation triggers (mirrors Telefon.dc.html left sidebar) */}
        <View style={[styles.group, { paddingBottom: 12 }]}>
          <Text style={[styles.secLbl, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
            {real ? live.actions : t.settingsDemo}
          </Text>
          <View
            style={[
              styles.listCard,
              { backgroundColor: theme.elevated, borderColor: theme.hairline },
            ]}
          >
            {(real ? [
              { label: live.call, dot: theme.emerald, onPress: onTriggerCall },
              { label: live.permissions, dot: theme.fgMuted, onPress: onOpenPermissions },
            ] : [
              { label: t.settingsShowBanner, dot: theme.amber, onPress: onTriggerBanner },
              { label: t.settingsTriggerCall, dot: theme.emerald, onPress: onTriggerCall },
              { label: t.settingsOpenPermissions, dot: theme.fgMuted, onPress: onOpenPermissions },
              { label: t.settingsResetDemo, dot: theme.rose, onPress: onResetDemo },
            ]).map((item, idx, arr) => (
              <Pressable
                key={item.label}
                onPress={item.onPress}
                style={({ pressed }) => [
                  styles.simRow,
                  idx < arr.length - 1 && {
                    borderBottomWidth: 1,
                    borderBottomColor: theme.hairline,
                  },
                  pressed && { backgroundColor: theme.elevated2 },
                ]}
              >
                <Text style={[styles.rowLbl, { color: theme.fg, fontFamily: FONTS.sans }]}>
                  {item.label}
                </Text>
                <View style={[styles.dot, { backgroundColor: item.dot }]} />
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
  scroll: {
    flex: 1,
  },
  body: {
    padding: 14,
    gap: 18,
    paddingBottom: 28,
  },
  group: {
    gap: 8,
  },
  secLbl: {
    fontSize: 11.5,
    fontWeight: '600',
    letterSpacing: 0.9,
    textTransform: 'uppercase',
    paddingHorizontal: 2,
  },
  card: {
    padding: 14,
    borderRadius: RADII.card,
    borderWidth: 1,
    gap: 12,
  },
  listCard: {
    borderRadius: RADII.card,
    borderWidth: 1,
    overflow: 'hidden',
  },
  rowLbl: {
    fontSize: 14,
    fontWeight: '500',
  },
  hr: {
    height: 1,
  },
  seg: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: RADII.lg,
    borderWidth: 1,
  },
  segBtn: {
    flex: 1,
    paddingVertical: 7,
    paddingHorizontal: 8,
    borderRadius: RADII.key,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segTxt: {
    fontSize: 13,
  },
  themeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  themeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingVertical: 7,
    paddingHorizontal: 10,
    borderRadius: RADII.lg,
    borderWidth: 1,
  },
  themeDot: {
    width: 14,
    height: 14,
    borderRadius: RADII.pill,
    borderWidth: 2,
  },
  themeTxt: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  linkRowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
    minWidth: 0,
  },
  metaMono: {
    fontSize: 11,
    marginTop: 1,
  },
  fieldGroup: {
    gap: 5,
  },
  fieldLbl: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  input: {
    height: 40,
    paddingHorizontal: 12,
    borderRadius: RADII.lg,
    borderWidth: 1,
    fontSize: 12.5,
  },
  primaryBtn: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryTxt: {
    fontSize: 14.5,
    fontWeight: '600',
  },
  secondaryBtn: {
    minHeight: 42,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  secondaryTxt: {
    fontSize: 14,
    fontWeight: '600',
  },
  transportNote: {
    gap: 3,
  },
  hintTxt: {
    fontSize: 12,
    lineHeight: 17,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  switchCopy: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  deviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: RADII.pill,
  },
  simRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 13,
    paddingHorizontal: 14,
  },
});
