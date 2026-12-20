import type { ReactNode } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';
import { useI18n } from '../i18n';
import { FONTS, RADII, useTheme, withAlpha } from '../theme';
import { CloseIcon } from './Icons';

interface BottomSheetProps {
  visible: boolean;
  onClose: () => void;
  title?: string;
  titleNode?: ReactNode;
  children: ReactNode;
}

function BottomSheetContent({
  onClose,
  title,
  titleNode,
  children,
}: Omit<BottomSheetProps, 'visible'>) {
  const { theme, platformStyle } = useTheme();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const topRadius = platformStyle === 'android' ? RADII.sheetAndroid : RADII.sheetIos;
  const topInset =
    Platform.OS === 'android'
      ? Math.max(insets.top, RNStatusBar.currentHeight ?? 0)
      : insets.top;

  return (
    <View style={styles.root}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t.closePanel}
        style={[styles.scrim, { backgroundColor: withAlpha(theme.stage, 0.72) }]}
        onPress={onClose}
      />
      <View
        pointerEvents="box-none"
        style={[styles.sheetContainer, { paddingTop: topInset + 8 }]}
      >
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: theme.elevated,
              borderTopColor: theme.hairlineStrong,
              borderTopLeftRadius: topRadius,
              borderTopRightRadius: topRadius,
              paddingLeft: 16 + insets.left,
              paddingRight: 16 + insets.right,
              paddingBottom: Math.max(insets.bottom + 12, 22),
            },
          ]}
        >
          <View style={[styles.grab, { backgroundColor: theme.hairlineStrong }]} />
          <View style={styles.head}>
            {titleNode ? (
              <View style={styles.titleWrap}>{titleNode}</View>
            ) : (
              <Text
                style={[styles.title, { color: theme.fg, fontFamily: FONTS.sans }]}
                numberOfLines={1}
              >
                {title}
              </Text>
            )}
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={t.close}
              style={({ pressed }) => [
                styles.closeBtn,
                { backgroundColor: pressed ? theme.hairlineStrong : theme.elevated2 },
              ]}
            >
              <CloseIcon size={14} color={theme.fgMuted} />
            </Pressable>
          </View>
          <ScrollView
            bounces={false}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.content}
          >
            {children}
          </ScrollView>
        </View>
      </View>
    </View>
  );
}

/** Shared bottom sheet matching `.ph-scrim` and `.ph-sheet` in Telefon.dc.html. */
export function BottomSheet({
  visible,
  onClose,
  title,
  titleNode,
  children,
}: BottomSheetProps) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <SafeAreaProvider>
        <BottomSheetContent
          onClose={onClose}
          title={title}
          titleNode={titleNode}
        >
          {children}
        </BottomSheetContent>
      </SafeAreaProvider>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  scrim: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  },
  sheetContainer: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    maxHeight: '82%',
    borderTopWidth: 1,
    paddingTop: 10,
    gap: 14,
  },
  grab: {
    width: 38,
    height: 4,
    borderRadius: RADII.pill,
    alignSelf: 'center',
    marginBottom: 2,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  titleWrap: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    flex: 1,
    fontSize: 17,
    fontWeight: '600',
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: RADII.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    gap: 14,
    paddingBottom: 6,
  },
});
