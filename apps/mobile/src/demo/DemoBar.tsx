import { useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Above, Button, C, Icon, ICON, STRONG, T, themed } from '../desk/ui';
import type { Words } from '../desk/words';

const HEIGHT = 44;

/** Stands above every screen of the demo, so nobody takes it for their own computer. The screens begin under it. */
export function DemoBar({ w, onExit, children }: { w: Words; onExit: () => void; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const [height, setHeight] = useState(HEIGHT);
  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <View style={{ height: insets.top }} />
      <View onLayout={({ nativeEvent }) => setHeight(nativeEvent.layout.height)} style={[s.bar, { paddingLeft: 18 + insets.left, paddingRight: 8 + insets.right }]}>
        <Icon d={ICON.eye} size={17} color={C.accent} />
        <T style={{ flex: 1, marginVertical: 6, fontSize: 14 }}><T style={{ fontSize: 14, ...STRONG }}>{w.demo.name}</T>{` · ${w.demo.made}`}</T>
        <Button kind="quiet" label={w.demo.exit} color={C.text} onPress={onExit} />
      </View>
      <Above.Provider value={insets.top + height}>
        <SafeAreaInsetsContext.Provider value={{ ...insets, top: 0 }}>{children}</SafeAreaInsetsContext.Provider>
      </Above.Provider>
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  bar: { minHeight: HEIGHT, flexDirection: 'row', alignItems: 'center', gap: 9, borderBottomWidth: 1, borderBottomColor: C.line, backgroundColor: C.demo },
}));
