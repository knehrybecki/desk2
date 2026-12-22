import { useState } from 'react';
import { Image, KeyboardAvoidingView, ScrollView, TextInput, View } from 'react-native';
import type { PhoneRights } from '@desk2/protocol';
import logo from '../../assets/logo.png';
import { QrScanner } from '../components/QrScanner';
import { FONTS } from '../theme';
import { RIGHT_NAMES } from './logic';
import { Button, C, Card, Page, SwitchRow, T, Top } from './ui';
import type { Words } from './words';

/** Before the first computer, and when another one is to be connected. */
export function HelloScreen({ w, onCode, onBack }: { w: Words; onCode: (code: string) => void; onBack?: () => void }) {
  const [link, setLink] = useState<string | null>(null);
  return (
    <Page bottom>
      {onBack ? <Top onBack={onBack} backLabel={w.back} /> : null}
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1, justifyContent: 'space-between', gap: 32, paddingHorizontal: 24, paddingTop: onBack ? 24 : 76, paddingBottom: 28 }}>
          <View style={{ gap: 18 }}>
            <Image source={logo} accessibilityLabel="Desk" style={{ width: 72, height: 72, borderRadius: 18 }} />
            <T accessibilityRole="header" style={{ fontSize: 34, lineHeight: 40, fontWeight: '700', letterSpacing: -0.85 }}>{w.helloTitle}</T>
            <T muted style={{ fontSize: 17, lineHeight: 26 }}>{w.helloText}</T>
          </View>
          <View style={{ gap: 10 }}>
            <T look="sm" muted style={{ paddingBottom: 6 }}>{w.helloHint}</T>
            {link === null ? (
              <>
                <QrScanner busy={false} onCode={onCode} />
                <Button kind="line" label={w.pasteLink} onPress={() => setLink('')} />
              </>
            ) : (
              <>
                <TextInput
                  autoFocus autoCapitalize="none" autoCorrect={false} multiline value={link} onChangeText={setLink}
                  accessibilityLabel={w.linkField} placeholder="desk://pair/" placeholderTextColor={C.muted}
                  style={{ minHeight: 48, maxHeight: 120, borderRadius: 24, borderWidth: 1, borderColor: C.edge, backgroundColor: C.field, color: C.text, fontFamily: FONTS.sans, fontSize: 16, paddingHorizontal: 18, paddingVertical: 12 }}
                />
                <Button kind="main" label={w.connect} disabled={!link.trim()} onPress={() => onCode(link.trim())} />
                <Button kind="line" label={w.back} onPress={() => setLink(null)} />
              </>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Page>
  );
}

/** The five rights: chosen before connecting, or taken away later. */
export function AccessScreen({ w, title, text, button, rights, locked, busy, onChange, onConfirm, onBack }: {
  w: Words; title: string; text: string; button?: string; rights: PhoneRights;
  /** Rights that only the computer can turn on. */
  locked?: boolean;
  busy: boolean; onChange: (next: PhoneRights) => void; onConfirm?: () => void; onBack: () => void;
}) {
  return (
    <Page bottom>
      <Top onBack={onBack} backLabel={w.back} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingTop: 8, paddingBottom: 16 }}>
        <View style={{ paddingHorizontal: 24, paddingBottom: 22, gap: 10 }}>
          <T accessibilityRole="header" look="big">{title}</T>
          <T muted>{text}</T>
        </View>
        <Card>
          {RIGHT_NAMES.map((name) => (
            <SwitchRow
              key={name} title={w.rights[name][0]} note={w.rights[name][1]} on={rights[name]}
              disabled={busy || (locked && !rights[name])} onChange={() => onChange({ ...rights, [name]: !rights[name] })}
            />
          ))}
        </Card>
      </ScrollView>
      {button && onConfirm ? (
        <View style={{ paddingHorizontal: 24, paddingTop: 12, paddingBottom: 28 }}>
          <Button kind="main" label={button} disabled={busy} onPress={onConfirm} />
        </View>
      ) : null}
    </Page>
  );
}
