import { Pressable, StyleSheet, Text, View } from 'react-native';
import { liveTexts } from '../liveTexts';
import { useI18n } from '../i18n';
import { FONTS, RADII, useTheme } from '../theme';
import type { HostDescriptor, HostRouteDisplay } from '../types';
import { BottomSheet } from './BottomSheet';
import { CloudIcon } from './Icons';

interface HostSheetProps {
  real?: boolean;
  visible: boolean;
  hosts: HostDescriptor[];
  activeHostId: string;
  getRoute: (host: HostDescriptor) => HostRouteDisplay;
  onSelect: (host: HostDescriptor) => void;
  onClose: () => void;
}

export function HostSheet({
  real = false,
  visible,
  hosts,
  activeHostId,
  getRoute,
  onSelect,
  onClose,
}: HostSheetProps) {
  const { theme } = useTheme();
  const { t, locale } = useI18n();

  return (
    <BottomSheet visible={visible} onClose={onClose} title={t.hostsTitle}>
      <View style={styles.list}>
        {hosts.map((host) => {
          const route = getRoute(host);
          const selected = host.id === activeHostId;
          return (
            <Pressable
              key={host.id}
              onPress={() => onSelect(host)}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              style={({ pressed }) => [
                styles.opt,
                {
                  backgroundColor: selected || pressed ? theme.elevated2 : theme.canvas,
                  borderColor: selected ? theme.fgMuted : theme.hairline,
                },
              ]}
            >
              <View style={styles.main}>
                {route.isLan ? (
                  <View style={[styles.dot, { backgroundColor: theme.emerald }]} />
                ) : (
                  <CloudIcon size={15} color={theme.fgMuted} />
                )}
                <View style={styles.col}>
                  <Text style={[styles.name, { color: theme.fg, fontFamily: FONTS.sans }]}>
                    {host.name}
                  </Text>
                  <Text
                    style={[styles.sub, { color: theme.fgMuted, fontFamily: FONTS.sans }]}
                    numberOfLines={1}
                  >
                    {route.sheetDesc}
                  </Text>
                </View>
              </View>
              <Text style={[styles.lat, { color: theme.fgSubtle, fontFamily: FONTS.mono }]}>
                {route.lat}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={[styles.note, { color: theme.fgSubtle, fontFamily: FONTS.sans }]}>
        {real ? liveTexts(locale).hostHint : t.hostsNote}
      </Text>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: 6,
  },
  opt: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderRadius: RADII.xl,
    borderWidth: 1,
  },
  main: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minWidth: 0,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: RADII.pill,
  },
  col: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  name: {
    fontSize: 14,
    fontWeight: '600',
  },
  sub: {
    fontSize: 12,
  },
  lat: {
    fontSize: 12,
  },
  note: {
    fontSize: 12,
    lineHeight: 17,
  },
});
