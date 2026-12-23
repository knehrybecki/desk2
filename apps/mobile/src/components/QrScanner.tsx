import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRef, useState } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';
import { useI18n } from '../i18n';
import { liveTexts } from '../liveTexts';
import { isPairingCode } from '../pairingPayload';
import { C } from '../desk/colors';
import { FONTS } from '../theme';

/** The camera for the pairing code. It opens only after a tap and closes after the first Desk code. */
export function QrScanner({ busy, onCode }: { busy: boolean; onCode: (code: string) => void }) {
  const { locale } = useI18n();
  const t = liveTexts(locale);
  const [permission, requestPermission] = useCameraPermissions();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  // The camera reports the same code many times in a second.
  const taken = useRef(false);

  const start = async () => {
    setMessage('');
    const answer = permission?.granted ? permission : await requestPermission();
    if (!answer.granted) {
      setMessage(t.scanDenied);
      // Android and iOS ask only once or twice; after that only the settings can change it.
      if (!answer.canAskAgain) Linking.openSettings().catch(() => {});
      return;
    }
    taken.current = false;
    setOpen(true);
  };

  const scanned = (data: string) => {
    if (taken.current) return;
    if (!isPairingCode(data)) {
      setMessage(t.scanOther);
      return;
    }
    taken.current = true;
    setOpen(false);
    setMessage('');
    onCode(data);
  };

  return <View style={{ gap: 12 }}>
    {open ? <View style={{ aspectRatio: 1, width: '100%', maxWidth: 420, alignSelf: 'center', overflow: 'hidden', borderRadius: 14, borderWidth: 1, borderColor: C.line }}>
      <CameraView style={{ flex: 1 }} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={({ data }) => scanned(data)} onMountError={() => { setOpen(false); setMessage(t.scanFailed); }} />
    </View> : null}
    <Pressable accessibilityRole="button" disabled={busy} onPress={() => { if (open) setOpen(false); else void start(); }}
      style={{ minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 10, opacity: busy ? 0.4 : 1, backgroundColor: open ? C.card : C.cta }}>
      <Text style={{ color: open ? C.text : C.ink, fontFamily: FONTS.sans, fontSize: 14, lineHeight: 20, fontWeight: '600' }}>{open ? t.scanCancel : t.scanButton}</Text>
    </Pressable>
    {message ? <Text accessibilityLiveRegion="polite" style={{ color: C.muted, fontFamily: FONTS.sans, fontSize: 14, lineHeight: 20 }}>{message}</Text> : null}
  </View>;
}
