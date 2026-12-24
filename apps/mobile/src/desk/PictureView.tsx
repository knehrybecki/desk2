import { useMemo, useState } from 'react';
import { Modal, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { Act, Tap, Txt } from './chatKit';
import { staysInside } from './mockupPage';
import { picturePage } from './pictures';
import { C, ICON } from './ui';
import type { Words } from './words';

export interface Seen { jpeg: string; name: string }

/** One picture on the whole screen. */
export function PictureView({ w, picture, onShare, onClose }: { w: Words; picture: Seen; onShare: (jpeg: string, name: string) => Promise<void>; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const source = useMemo(() => ({ html: picturePage(picture.jpeg, C.p0) }), [picture.jpeg]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const share = async () => {
    setBusy(true);
    setError('');
    try {
      await onShare(picture.jpeg, picture.name);
    } catch {
      setError(w.conv.shareFailed);
    }
    setBusy(false);
  };
  return (
    <Modal animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <View accessibilityViewIsModal style={{ flex: 1, backgroundColor: C.p0, paddingTop: insets.top, paddingBottom: insets.bottom + 16, paddingLeft: insets.left, paddingRight: insets.right }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, padding: 4 }}>
          <Tap d={ICON.close} label={w.close} onPress={onClose} />
          <Txt size="lg" strong one accessibilityRole="header" style={{ flex: 1 }}>{picture.name}</Txt>
        </View>
        <View accessible accessibilityRole="image" accessibilityLabel={picture.name} style={{ flex: 1 }}>
          <WebView
            source={source} originWhitelist={['*']} onShouldStartLoadWithRequest={({ url }) => staysInside(url)} javaScriptEnabled={false} incognito cacheEnabled={false} domStorageEnabled={false} allowFileAccess={false} mixedContentMode="never"
            setSupportMultipleWindows={false} setBuiltInZoomControls setDisplayZoomControls={false} style={{ flex: 1, backgroundColor: C.p0, opacity: 0.99 }}
          />
        </View>
        <Txt size="sm" color={error ? C.minusText : C.muted} accessibilityLiveRegion="polite" style={{ padding: 16, textAlign: 'center' }}>{error || w.conv.pinch}</Txt>
        <Act kind="main" d={ICON.download} label={w.conv.share} disabled={busy} onPress={() => { void share(); }} style={{ marginHorizontal: 16 }} />
      </View>
    </Modal>
  );
}
