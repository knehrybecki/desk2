import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useI18n } from '../i18n';
import { liveTexts } from '../liveTexts';
import { FONTS, RADII, useTheme } from '../theme';
import { BottomSheet } from './BottomSheet';

interface MoreSheetProps {
  realTitle?: string;
  visible: boolean;
  onClose: () => void;
  onGoChanges: () => void;
  onGoSessions: () => void;
  onTriggerBanner: () => void;
  onTriggerCall: () => void;
  onGoSettings: () => void;
  onGoStart: () => void;
}

export function MoreSheet({
  realTitle,
  visible,
  onClose,
  onGoChanges,
  onGoSessions,
  onTriggerBanner,
  onTriggerCall,
  onGoSettings,
  onGoStart,
}: MoreSheetProps) {
  const { theme } = useTheme();
  const { t, locale } = useI18n();

  const actions = [
    { id: 'changes', label: t.moreChanges, onPress: onGoChanges },
    { id: 'sessions', label: t.moreSessions, onPress: onGoSessions },
    ...(realTitle === undefined ? [{ id: 'banner', label: t.moreBanner, onPress: onTriggerBanner }] : []),
    { id: 'call', label: realTitle === undefined ? t.moreCall : liveTexts(locale).call, onPress: onTriggerCall },
    { id: 'settings', label: t.moreSettings, onPress: onGoSettings },
    { id: 'start', label: t.moreStart, onPress: onGoStart },
  ];

  return (
    <BottomSheet visible={visible} onClose={onClose} title={realTitle ?? "webhook-retry"}>
      <View style={styles.list}>
        {actions.map((action) => (
          <Pressable
            key={action.id}
            onPress={action.onPress}
            style={({ pressed }) => [
              styles.opt,
              {
                backgroundColor: pressed ? theme.elevated2 : theme.canvas,
                borderColor: pressed ? theme.hairlineStrong : theme.hairline,
              },
            ]}
          >
            <Text style={[styles.name, { color: theme.fg, fontFamily: FONTS.sans }]}>
              {action.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: 6,
  },
  opt: {
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderRadius: RADII.xl,
    borderWidth: 1,
  },
  name: {
    fontSize: 14,
    fontWeight: '600',
  },
});
