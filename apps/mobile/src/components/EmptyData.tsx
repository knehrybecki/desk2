import { StyleSheet, Text, View } from 'react-native';
import { FONTS, RADII, useTheme } from '../theme';

export function EmptyData({ text }: { text: string }) {
  const { theme } = useTheme();
  return <View style={[styles.card, { backgroundColor: theme.elevated, borderColor: theme.hairline }]}>
    <Text style={{ color: theme.fgMuted, fontFamily: FONTS.sans, fontSize: 14, lineHeight: 20 }}>{text}</Text>
  </View>;
}
const styles = StyleSheet.create({ card: { padding: 14, borderWidth: 1, borderRadius: RADII.card } });
