import { useState } from 'react';
import { Platform, ScrollView, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';
import build from '../../app.json';
import { MAX_NOTE, REASONS, reportText, type Answer, type Reason } from './reportText';
import { Button, C, FIELD, MEDIUM, Option, Sheet, SwitchRow, T, themed } from './ui';
import type { Words } from './words';

/** Reports one answer of an AI: why, then exactly what will be sent, then that it was sent. Nothing leaves the phone before "Send". */
export function ReportSheet({ w, answer, send, onSent, onClose }: {
  w: Words; answer: Answer;
  /** Rejects when it was not sent. Missing: the demo, which sends nothing and says so. */
  send?: (text: string) => Promise<void>;
  onSent: () => void; onClose: () => void;
}) {
  const r = w.report;
  const [step, setStep] = useState<'why' | 'check' | 'sent'>('why');
  const [reason, setReason] = useState<Reason | null>(null);
  const [note, setNote] = useState('');
  const [include, setInclude] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // Side by side, or one under the other when large letters need the room.
  const half = { flex: 1, minWidth: 110 * useWindowDimensions().fontScale };

  if (step === 'sent') {
    return (
      <Sheet title={send ? r.sent : r.demoSent} closeLabel={w.close} onClose={onClose}>
        <T muted style={{ lineHeight: 22 }}>{send ? r.sentNote : r.demoSentNote}</T>
        <Button kind="main" label={w.done} onPress={onClose} style={s.wide} />
      </Sheet>
    );
  }

  if (step === 'check' && reason) {
    const text = reportText(w, { reason, note, answer, include, app: `Desk ${build.expo.version}, ${Platform.OS === 'ios' ? 'iOS' : 'Android'}` });
    const go = async () => {
      if (busy) return;
      setBusy(true);
      setFailed(false);
      try {
        await send?.(text);
        onSent();
        setStep('sent');
      } catch {
        setFailed(true);
      } finally {
        setBusy(false);
      }
    };
    return (
      <Sheet title={r.check} closeLabel={w.close} onClose={onClose}>
        <ScrollView nestedScrollEnabled style={s.text} contentContainerStyle={{ paddingVertical: 10, paddingHorizontal: 12 }}>
          <T selectable mono style={{ fontSize: 13, lineHeight: 19 }}>{text}</T>
        </ScrollView>
        <T look="sm" muted style={{ marginTop: 10 }}>{r.checkNote}</T>
        {failed ? <T accessibilityRole="alert" color={C.minus} style={{ marginTop: 10, fontSize: 14, lineHeight: 19 }}>{r.failed}</T> : null}
        <View style={s.two}>
          <Button wrap label={r.fix} disabled={busy} onPress={() => { setFailed(false); setStep('why'); }} style={half} />
          <Button wrap kind="main" label={busy ? w.sending : failed ? r.again : r.send} disabled={busy} onPress={() => { void go(); }} style={half} />
        </View>
      </Sheet>
    );
  }

  return (
    <Sheet title={r.title} closeLabel={w.close} onClose={onClose}>
      {REASONS.map((id) => <Option key={id} role="radio" title={r.reasons[id]} on={reason === id} onPress={() => setReason(id)} />)}
      <T look="sm" muted style={{ marginTop: 12, marginBottom: 6, ...MEDIUM }}>{r.about}</T>
      <TextInput
        multiline autoCorrect value={note} onChangeText={setNote} maxLength={MAX_NOTE} accessibilityLabel={r.about} placeholder={r.aboutHint} placeholderTextColor={C.subtle}
        style={[FIELD.one, { minHeight: 72, maxHeight: 150, textAlignVertical: 'top' }]}
      />
      <View style={{ marginHorizontal: -14, marginTop: 6 }}><SwitchRow title={r.include} note={r.includeNote} on={include} onChange={() => setInclude(!include)} /></View>
      <Button kind="main" label={r.next} disabled={!reason} onPress={() => setStep('check')} style={s.wide} />
      <T look="sm" muted style={{ marginTop: 10, textAlign: 'center' }}>{r.nextNote}</T>
    </Sheet>
  );
}

const s = themed(() => StyleSheet.create({
  wide: { marginTop: 14 },
  two: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 },
  text: { maxHeight: 300, flexGrow: 0, borderRadius: 10, borderWidth: 1, borderColor: C.line, backgroundColor: C.canvas },
}));
