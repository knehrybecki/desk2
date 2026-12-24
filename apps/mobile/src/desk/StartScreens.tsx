import { useState } from 'react';
import { Image, ScrollView, TextInput, View } from 'react-native';
import type { PhoneRights } from '@desk2/protocol';
import logo from '../../assets/logo.png';
import { QrScanner } from '../components/QrScanner';
import { RIGHT_NAMES } from './logic';
import { Button, C, FIELD, Group, Keyboard, Page, Scroll, STRONG, SwitchRow, T, Top } from './ui';
import type { Words } from './words';

/** Before the first computer, and when another one is to be connected. */
export function HelloScreen({ w, onCode, onDemo, onPolicy, onBack }: {
  w: Words; onCode: (code: string) => void;
  /** Both only before the first computer. */
  onDemo?: () => void; onPolicy?: () => void; onBack?: () => void;
}) {
  const [link, setLink] = useState<string | null>(null);
  return (
    <Page bottom>
      {onBack ? <Top title={w.changeComputer} onBack={onBack} backLabel={w.back} /> : null}
      <Keyboard>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1, justifyContent: 'space-between', gap: 32, paddingHorizontal: onBack ? 18 : 24, paddingTop: onBack ? 8 : 64, paddingBottom: 24 }}>
          {onBack ? <T muted style={{ lineHeight: 22 }}>{w.helloHint}</T> : (
            <View style={{ gap: 14 }}>
              <Image source={logo} accessibilityLabel="Desk" style={{ width: 64, height: 64, borderRadius: 16, marginBottom: 6 }} />
              <T accessibilityRole="header" style={{ fontSize: 30, lineHeight: 36, letterSpacing: -1.05, ...STRONG }}>{w.helloTitle}</T>
              <T muted style={{ fontSize: 16, lineHeight: 24 }}>{w.helloText}</T>
            </View>
          )}
          <View style={{ gap: 10 }}>
            {onBack ? null : <T look="sm" muted style={{ paddingBottom: 6 }}>{w.helloHint}</T>}
            {link === null ? (
              <>
                <QrScanner busy={false} onCode={onCode} />
                {onDemo ? <Button wrap label={w.demo.open} onPress={onDemo} /> : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <Button wrap kind="quiet" label={w.pasteLink} onPress={() => setLink('')} style={{ flexGrow: 1, flexShrink: 1 }} />
                  {onPolicy ? <Button wrap kind="quiet" label={w.policy} onPress={onPolicy} style={{ flexGrow: 1, flexShrink: 1 }} /> : null}
                </View>
              </>
            ) : (
              <>
                <TextInput
                  autoFocus autoCapitalize="none" autoCorrect={false} multiline value={link} onChangeText={setLink}
                  accessibilityLabel={w.linkField} placeholder="desk://pair/" placeholderTextColor={C.subtle} style={[FIELD.one, { maxHeight: 120 }]}
                />
                <Button kind="main" label={w.connect} disabled={!link.trim()} onPress={() => onCode(link.trim())} />
                <Button kind="quiet" label={w.back} onPress={() => setLink(null)} />
              </>
            )}
          </View>
        </ScrollView>
      </Keyboard>
    </Page>
  );
}

/** The rights, chosen before connecting. */
export function AccessScreen({ w, title, text, button, rights, busy, onChange, onConfirm, onBack }: {
  w: Words; title: string; text: string; button: string; rights: PhoneRights;
  busy: boolean; onChange: (next: PhoneRights) => void; onConfirm: () => void; onBack: () => void;
}) {
  return (
    <Page bottom>
      <Scroll>
        <Top title={title} onBack={onBack} backLabel={w.back} />
        <T muted style={{ paddingHorizontal: 18 }}>{text}</T>
        <Group>
          {RIGHT_NAMES.map((name) => (
            <SwitchRow key={name} title={w.rights[name][0]} note={w.rights[name][1]} on={!!rights[name]} disabled={busy} onChange={() => onChange({ ...rights, [name]: !rights[name] })} />
          ))}
        </Group>
      </Scroll>
      <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 16, borderTopWidth: 1, borderTopColor: C.line }}>
        <Button kind="main" label={button} disabled={busy} onPress={onConfirm} style={{ minHeight: 50 }} />
      </View>
    </Page>
  );
}
