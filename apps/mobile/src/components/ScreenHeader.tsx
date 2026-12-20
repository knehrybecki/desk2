import type { ReactNode } from 'react';
import {
  Platform,
  Pressable,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FONTS, RADII, useTheme } from '../theme';
import { ArrowLeftIcon, ChevronLeftIcon } from './Icons';

interface ScreenHeaderProps {
  title?: string;
  subtitle?: ReactNode;
  onSubtitlePress?: () => void;
  left?: ReactNode;
  right?: ReactNode;
  onBack?: () => void;
  backLabel?: string;
}

export function ScreenHeader({
  title,
  subtitle,
  onSubtitlePress,
  left,
  right,
  onBack,
  backLabel,
}: ScreenHeaderProps) {
  const { theme, platformStyle } = useTheme();
  const insets = useSafeAreaInsets();
  const isAndroid = platformStyle === 'android';
  const topInset =
    Platform.OS === 'android'
      ? Math.max(insets.top, RNStatusBar.currentHeight ?? 0)
      : insets.top;

  const leftContent =
    left ??
    (onBack ? (
      <HeaderIconButton onPress={onBack} accessibilityLabel={backLabel ?? 'Back'}>
        {isAndroid ? (
          <ArrowLeftIcon size={18} color={theme.fg} />
        ) : (
          <ChevronLeftIcon size={18} color={theme.fg} />
        )}
      </HeaderIconButton>
    ) : null);

  return (
    <View
      style={[
        styles.headerOuter,
        {
          backgroundColor: theme.canvas,
          borderBottomColor: theme.hairline,
          paddingTop: topInset,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        },
      ]}
    >
      <View
        style={[
          styles.header,
          {
            paddingHorizontal: isAndroid ? 10 : 12,
          },
        ]}
      >
        <View style={[styles.leftZone, !isAndroid && styles.sideIos]}>{leftContent}</View>

        <View style={[styles.centerZone, isAndroid && styles.centerAndroid]}>
          {title ? (
            <Text
              style={[styles.title, { color: theme.fg, fontFamily: FONTS.sans }]}
              numberOfLines={1}
            >
              {title}
            </Text>
          ) : null}
          {subtitle ? (
            onSubtitlePress ? (
              <Pressable
                onPress={onSubtitlePress}
                style={({ pressed }) => [
                  styles.subBtn,
                  pressed && { backgroundColor: theme.elevated },
                ]}
              >
                {subtitle}
              </Pressable>
            ) : (
              <View style={styles.subWrap}>{subtitle}</View>
            )
          ) : null}
        </View>

        <View style={[styles.rightZone, !isAndroid && styles.sideIos]}>{right}</View>
      </View>
    </View>
  );
}

interface HeaderIconButtonProps {
  onPress: () => void;
  accessibilityLabel: string;
  children: ReactNode;
  dot?: boolean;
  count?: number;
}

export function HeaderIconButton({
  onPress,
  accessibilityLabel,
  children,
  dot,
  count,
}: HeaderIconButtonProps) {
  const { theme, platformStyle } = useTheme();
  const isAndroid = platformStyle === 'android';

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [
        styles.hbtn,
        isAndroid
          ? {
              width: 36,
              height: 36,
              borderRadius: RADII.lg,
              borderColor: 'transparent',
              backgroundColor: pressed ? theme.elevated : 'transparent',
            }
          : {
              width: 34,
              height: 34,
              borderRadius: RADII.pill,
              borderColor: pressed ? theme.hairlineStrong : theme.hairline,
              backgroundColor: pressed ? theme.elevated2 : theme.elevated,
            },
      ]}
    >
      {children}
      {dot ? (
        <View
          style={[
            styles.dot,
            { backgroundColor: theme.amber, borderColor: theme.canvas },
          ]}
        />
      ) : null}
      {typeof count === 'number' && count > 0 ? (
        <View
          style={[
            styles.countBadge,
            {
              backgroundColor: theme.elevated2,
              borderColor: theme.hairlineStrong,
            },
          ]}
        >
          <Text style={[styles.countText, { color: theme.fg, fontFamily: FONTS.mono }]}>
            {count}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}

interface HeaderTextButtonProps {
  label: string;
  onPress: () => void;
}

export function HeaderTextButton({ label, onPress }: HeaderTextButtonProps) {
  const { theme } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.textBtn,
        pressed && { backgroundColor: theme.elevated },
      ]}
    >
      <Text style={[styles.textBtnLabel, { color: theme.fgMuted, fontFamily: FONTS.sans }]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  headerOuter: {
    borderBottomWidth: 1,
  },
  header: {
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sideIos: {
    minWidth: 84,
  },
  leftZone: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  centerZone: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 0,
  },
  centerAndroid: {
    alignItems: 'flex-start',
    paddingLeft: 4,
  },
  rightZone: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 6,
  },
  title: {
    fontSize: 17,
    lineHeight: 21,
    fontWeight: '600',
    letterSpacing: -0.25,
  },
  subBtn: {
    borderRadius: 6,
    paddingHorizontal: 4,
    paddingVertical: 1,
    marginTop: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  subWrap: {
    marginTop: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  hbtn: {
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  dot: {
    position: 'absolute',
    top: 5,
    right: 5,
    width: 8,
    height: 8,
    borderRadius: RADII.pill,
    borderWidth: 1.5,
  },
  countBadge: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 4,
    borderRadius: RADII.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  countText: {
    fontSize: 10,
    lineHeight: 12,
    fontWeight: '600',
  },
  textBtn: {
    paddingHorizontal: 6,
    paddingVertical: 6,
    borderRadius: RADII.md,
  },
  textBtnLabel: {
    fontSize: 13,
    fontWeight: '500',
  },
});
