import { useEffect, useState } from 'react';
import {
  Animated,
  Platform,
  Pressable,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useI18n } from '../i18n';
import { FONTS, RADII, useTheme, withAlpha } from '../theme';
import { Avatar } from './Avatar';

interface ApprovalBannerProps {
  visible: boolean;
  topOffset?: number;
  onPress: () => void;
}

/** Sliding top notification banner matching `.ph-banner-wrap` in Telefon.dc.html. */
export function ApprovalBanner({
  visible,
  topOffset = 8,
  onPress,
}: ApprovalBannerProps) {
  const { theme, reducedMotion } = useTheme();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const topInset =
    Platform.OS === 'android'
      ? Math.max(insets.top, RNStatusBar.currentHeight ?? 0)
      : insets.top;
  const [translateY] = useState(() => new Animated.Value(-20));
  const [opacity] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (!visible) return;
    if (reducedMotion) {
      translateY.setValue(0);
      opacity.setValue(1);
      return;
    }
    translateY.setValue(-18);
    opacity.setValue(0);
    Animated.parallel([
      Animated.timing(translateY, {
        toValue: 0,
        duration: 200,
        useNativeDriver: true,
      }),
      Animated.timing(opacity, {
        toValue: 1,
        duration: 200,
        useNativeDriver: true,
      }),
    ]).start();
  }, [opacity, reducedMotion, translateY, visible]);

  if (!visible) return null;

  return (
    <Animated.View
      style={[
        styles.wrap,
        {
          top: topInset + topOffset,
          left: 12 + insets.left,
          right: 12 + insets.right,
          opacity,
          transform: [{ translateY }],
        },
      ]}
    >
      <Pressable
        onPress={onPress}
        style={({ pressed }) => [
          styles.banner,
          {
            backgroundColor: pressed ? theme.elevated : theme.elevated2,
            borderColor: withAlpha(theme.amber, 0.45),
          },
        ]}
      >
        <Avatar id="claude" size="xs" waitingForApproval />
        <View style={styles.main}>
          <Text
            style={[styles.title, { color: theme.fg, fontFamily: FONTS.sans }]}
            numberOfLines={1}
          >
            {t.bannerTitle}
          </Text>
          <Text
            style={[styles.sub, { color: theme.fgMuted, fontFamily: FONTS.sans }]}
            numberOfLines={1}
          >
            {t.bannerSub}
          </Text>
        </View>
        <Text style={[styles.open, { color: theme.amber, fontFamily: FONTS.sans }]}>
          {t.open}
        </Text>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    zIndex: 42,
  },
  banner: {
    width: '100%',
    paddingVertical: 12,
    paddingHorizontal: 13,
    borderRadius: RADII.banner,
    borderWidth: 1,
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
    fontSize: 14,
    fontWeight: '600',
  },
  sub: {
    fontSize: 12,
  },
  open: {
    fontSize: 12,
    fontWeight: '600',
  },
});
