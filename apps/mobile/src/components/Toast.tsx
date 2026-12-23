import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { C, Icon, ICON, IconButton, MEDIUM, T, themed } from '../desk/ui';

export function Toast({ message, bottom, closeLabel, onDismiss }: { message: string; bottom: number; closeLabel: string; onDismiss: () => void }) {
  const insets = useSafeAreaInsets();
  if (!message) return null;
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 16 + insets.left, right: 16 + insets.right, bottom: bottom + insets.bottom, alignItems: 'center' }}>
      <View accessibilityLiveRegion="polite" style={s.toast}>
        <T color={C.ink} style={{ flexShrink: 1, paddingVertical: 11, fontSize: 14, lineHeight: 19, ...MEDIUM }}>{message}</T>
        <IconButton label={closeLabel} onPress={onDismiss}><Icon d={ICON.close} size={16} color={C.ink} /></IconButton>
      </View>
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  toast: { flexDirection: 'row', alignItems: 'center', paddingLeft: 15, borderRadius: 12, backgroundColor: C.cta },
}));
