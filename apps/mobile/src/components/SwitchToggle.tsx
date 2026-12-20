import { useEffect, useState } from 'react';
import { Animated, Pressable, StyleSheet } from 'react-native';
import { RADII, useTheme, withAlpha } from '../theme';

interface SwitchToggleProps {
  value: boolean;
  onToggle: () => void;
  accessibilityLabel: string;
}

/** Calm flat switch matching `.ph-switch` in Telefon.dc.html. */
export function SwitchToggle({ value, onToggle, accessibilityLabel }: SwitchToggleProps) {
  const { theme, reducedMotion } = useTheme();
  const [anim] = useState(() => new Animated.Value(value ? 1 : 0));

  useEffect(() => {
    if (reducedMotion) {
      anim.setValue(value ? 1 : 0);
      return;
    }
    Animated.timing(anim, {
      toValue: value ? 1 : 0,
      duration: 160,
      useNativeDriver: true,
    }).start();
  }, [anim, reducedMotion, value]);

  const translateX = anim.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 18],
  });

  return (
    <Pressable
      onPress={onToggle}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      accessibilityLabel={accessibilityLabel}
      style={[
        styles.track,
        {
          backgroundColor: value ? withAlpha(theme.emerald, 0.22) : theme.elevated2,
          borderColor: value ? withAlpha(theme.emerald, 0.55) : theme.hairlineStrong,
        },
      ]}
    >
      <Animated.View
        style={[
          styles.thumb,
          {
            backgroundColor: value ? theme.emerald : theme.fgMuted,
            transform: [{ translateX }],
          },
        ]}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  track: {
    width: 44,
    height: 26,
    borderRadius: RADII.pill,
    borderWidth: 1,
    justifyContent: 'center',
    paddingHorizontal: 2,
  },
  thumb: {
    width: 20,
    height: 20,
    borderRadius: RADII.pill,
  },
});
