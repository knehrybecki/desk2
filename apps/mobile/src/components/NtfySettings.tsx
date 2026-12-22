import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Linking, Platform } from 'react-native';
import { Card, Row, SwitchRow } from '../desk/ui';
import { topicUrl } from '../ntfy';
import type { useNtfy } from '../useNtfy';

const pl = {
  title: 'Powiadomienia przez ntfy',
  note: 'Dla telefonu, który nie dostaje powiadomień w tle. Najpierw włącz ntfy przy tym telefonie w Desku na komputerze.',
  notEnabled: 'Włącz ntfy przy tym telefonie w Desku na komputerze.',
  failed: (code: string) => `Nie działa: ${code}`,
  open: 'Otwórz w aplikacji ntfy', openNote: 'Przekaże jej tajny adres tych powiadomień.',
  copy: 'Kopiuj adres do aplikacji ntfy', copyNote: 'Adres jest tajny: kto go zna, widzi te powiadomienia.',
  copied: 'Skopiowano', noApp: 'Najpierw zainstaluj aplikację ntfy.',
};
const en: typeof pl = {
  title: 'Notifications through ntfy',
  note: 'For a phone that gets no notifications in the background. First turn ntfy on for this phone in Desk on the computer.',
  notEnabled: 'Turn ntfy on for this phone in Desk on the computer.',
  failed: (code) => `Does not work: ${code}`,
  open: 'Open in the ntfy app', openNote: 'Gives it the secret address of these notifications.',
  copy: 'Copy the address for the ntfy app', copyNote: 'The address is secret: whoever knows it sees these notifications.',
  copied: 'Copied', noApp: 'Install the ntfy app first.',
};

export function NtfySettings({ locale, ntfy }: { locale: string; ntfy: ReturnType<typeof useNtfy> }) {
  const w = locale === 'en' ? en : pl;
  const [said, setSaid] = useState('');
  const { subscription, status } = ntfy;
  const note = status === 'NTFY_NOT_ENABLED' ? w.notEnabled : status && status !== 'NTFY_OK' ? w.failed(status) : w.note;
  return (
    <Card>
      <SwitchRow title={w.title} note={note} on={ntfy.enabled} disabled={!ntfy.ready} onChange={() => { void ntfy.toggle(); }} />
      {subscription ? (
        <Row title={w.copy} note={said === w.copied ? said : w.copyNote} onPress={() => { void Clipboard.setStringAsync(topicUrl(subscription)).then(() => setSaid(w.copied)).catch(() => {}); }} />
      ) : null}
      {subscription && Platform.OS === 'android' ? (
        <Row title={w.open} note={said === w.noApp ? said : w.openNote} onPress={() => { Linking.openURL(topicUrl(subscription).replace('https:', 'ntfy:')).catch(() => setSaid(w.noApp)); }} />
      ) : null}
    </Card>
  );
}
