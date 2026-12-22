import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { C, ICON, IconButton, T } from '../desk/ui';

export function Toast({ message, bottom, closeLabel, onDismiss }: { message: string; bottom: number; closeLabel: string; onDismiss: () => void }) {
  const insets = useSafeAreaInsets();
  if (!message) return null;
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 16 + insets.left, right: 16 + insets.right, bottom: bottom + insets.bottom }}>
      <View accessibilityLiveRegion="polite" style={s.toast}>
        <T look="sm" style={{ flex: 1, paddingVertical: 12 }}>{message}</T>
        <IconButton d={ICON.close} size={18} label={closeLabel} onPress={onDismiss} />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  toast: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 16, borderRadius: 16, borderWidth: 1, borderColor: C.edge, backgroundColor: C.button },
});
