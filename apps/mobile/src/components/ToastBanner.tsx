import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useI18n } from '../i18n';
import { FONTS, RADII, useTheme } from '../theme';
import { CloseIcon } from './Icons';

interface ToastBannerProps {
  message: string;
  position: 'low' | 'mid' | 'high';
  onDismiss: () => void;
}

export function ToastBanner({ message, position, onDismiss }: ToastBannerProps) {
  const { theme } = useTheme();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  if (!message) return null;

  const baseBottom = position === 'high' ? 132 : position === 'mid' ? 60 : 20;
  const bottom = baseBottom + insets.bottom;

  return (
    <View
      style={[
        styles.wrap,
        {
          bottom,
          left: 14 + insets.left,
          right: 14 + insets.right,
        },
      ]}
      pointerEvents="box-none"
    >
      <View
        accessibilityLiveRegion="polite"
        style={[
          styles.toast,
          {
            backgroundColor: theme.elevated2,
            borderColor: theme.hairlineStrong,
          },
        ]}
      >
        <Text style={[styles.text, { color: theme.fg, fontFamily: FONTS.sans }]}>
          {message}
        </Text>
        <Pressable
          onPress={onDismiss}
          accessibilityRole="button"
          accessibilityLabel={t.closeToast}
          hitSlop={8}
          style={styles.close}
        >
          <CloseIcon size={13} color={theme.fgMuted} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    zIndex: 60,
  },
  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingVertical: 11,
    paddingHorizontal: 13,
    borderRadius: RADII.toast,
    borderWidth: 1,
  },
  text: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  close: {
    padding: 2,
  },
});
