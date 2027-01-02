import { useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, TextInput, View, useWindowDimensions } from 'react-native';
import { detectPastedSecret, type ChatSecretMeta, type DetectedSecret, type PhoneQueued } from '@desk2/protocol';
import { MobileSecretDetectBar, MobileSecretPill, MobileSecretSheet } from './SecretSheet';
import { FONTS } from '../theme';
import { Act, CopyAct, NARROW, Tap, TOUCH, Txt } from './chatKit';
import { Markdown } from './Markdown';
import { MotionEnter, motionTokens, useChatMotion } from './motion';
import { C, Icon, ICON, MEDIUM, Press, Spinner, STRONG, themed } from './ui';
import type { Words } from './words';

export interface Added {
  name: string;
  /** Still on its way to the computer. */
  busy: boolean;
  /** Where the picture lies on the phone; missing: not a picture. */
  image?: string;
}

/** What to add, the text, dictation and "send". Everything else is behind the plus. It grows when there is something to send. */
export function Composer({ w, hint, draft, onDraft, files, onRemoveFile, secrets = [], onAddSecret, onRemoveSecret, quote, onDropQuote, onAdd, when, dictating, interim, dictationSource, onDictate, sending, offline = false, editing, onSend }: {
  w: Words; hint: string; draft: string; onDraft: (text: string) => void; files: Added[]; onRemoveFile: (index: number) => void;
  secrets?: ChatSecretMeta[]; onAddSecret?: (label: string, value: string) => void | Promise<void>; onRemoveSecret?: (id: string) => void;
  /** A piece of an answer that goes with the message. */
  quote?: string; onDropQuote: () => void; onAdd: () => void;
  /** While the agent works: when it gets this message. */
  when?: { label: string; onPress: () => void };
  dictating: boolean; interim: string; dictationSource?: 'desk' | 'phone' | null; onDictate: () => void; sending: boolean;
  /** True when queuing into the phone's offline queue instead of sending live. */
  offline?: boolean;
  /** Present when editing an existing queued message. */
  editing?: { onCancel: () => void };
  onSend: () => void;
}) {
  const { width, fontScale } = useWindowDimensions();
  const [detected, setDetected] = useState<DetectedSecret | null>(null);
  const [secretSheet, setSecretSheet] = useState<{ open: boolean; name: string; value: string; fromPaste: boolean }>({ open: false, name: '', value: '', fromPaste: false });
  const text = dictating && interim ? `${draft} ${interim}`.trim() : draft;
  const large = !!text || files.length > 0 || secrets.length > 0 || !!quote;
  const ready = (!!draft.trim() || files.length > 0 || secrets.length > 0) && !sending && !dictating;
  const handleDraft = (next: string) => {
    onDraft(next);
    const found = detectPastedSecret(next);
    if (found) setDetected(found);
    else if (detected) setDetected(null);
  };
  const plus = <Tap d={ICON.plus} label={w.conv.optionsLabel} onPress={onAdd} />;
  const sendLabel = sending ? w.sending : editing ? w.offlineQueue.saveEdit : offline ? w.offlineQueue.queueSend : w.send;
  const end = (
    <>
      <Tap d={dictating ? ICON.stop : ICON.mic} size={dictating ? 16 : 24} tone={dictating} label={dictating ? w.stopDictation : w.dictate} onPress={onDictate} />
      <Press
        accessibilityRole="button" accessibilityLabel={sendLabel} accessibilityState={{ disabled: !ready }} disabled={!ready} onPress={onSend}
        look={(pressed) => [s.send, { backgroundColor: ready ? (offline ? C.waitingTint : C.cta) : C.p2, borderWidth: ready && offline ? 1 : 0, borderColor: C.waitingEdge, opacity: pressed ? 0.8 : 1 }]}
      >
        <Icon d={offline && !editing ? ICON.clock : ICON.up} size={22} width={2} color={ready ? (offline ? C.waiting : C.ink) : C.muted} />
      </Press>
    </>
  );
  return (
    <View style={[s.box, large && s.large, editing && { borderColor: C.waiting }]}>
      {editing ? (
        <View style={s.editBar}>
          <Txt size="xs" color={C.waiting} style={STRONG}>{w.offlineQueue.editingBanner}</Txt>
          <Pressable accessibilityRole="button" accessibilityLabel={w.cancel} onPress={editing.onCancel} hitSlop={8}>
            <Txt size="xs" style={STRONG}>{w.cancel}</Txt>
          </Pressable>
        </View>
      ) : null}
      <MobileSecretDetectBar
        detected={detected}
        onDismiss={() => setDetected(null)}
        onSavePrivately={(d) => setSecretSheet({ open: true, name: d.suggestedName, value: d.raw, fromPaste: true })}
      />
      {secrets.length ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 8, paddingHorizontal: 10, paddingTop: 6 }}>
          {secrets.map((sec) => (
            <MobileSecretPill key={sec.id} secret={sec} mode="draft" onRemove={onRemoveSecret} />
          ))}
        </ScrollView>
      ) : null}
      <MobileSecretSheet
        open={secretSheet.open}
        initialName={secretSheet.name}
        initialValue={secretSheet.value}
        onClose={() => setSecretSheet({ open: false, name: '', value: '', fromPaste: false })}
        onSubmit={async (label, value) => {
          await onAddSecret?.(label, value);
          if (secretSheet.fromPaste && detected) {
            onDraft(draft.replace(detected.raw, '').replace(/\s{2,}/g, ' ').trim());
            setDetected(null);
          }
          setSecretSheet({ open: false, name: '', value: '', fromPaste: false });
        }}
      />
      {files.length || quote ? (
        <View style={s.extras}>
          {files.length ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={quote ? s.few : { flexGrow: 1 }} contentContainerStyle={{ gap: 8 }}>
              {files.map((f, i) => (
                <View key={`${f.name}${i}`} accessible={false} style={f.image ? s.photo : s.file}>
                  {f.image ? <Image source={{ uri: f.image }} accessibilityLabel={f.name} style={s.fill} /> : (
                    <><Icon d={ICON.file} color={C.muted} /><Txt size="sm" one style={{ maxWidth: 160 }}>{f.name}</Txt></>
                  )}
                  {f.busy ? <View accessibilityLabel={w.conv.uploading} style={f.image ? s.wait : null}><Spinner color={C.accent} /></View> : null}
                  <Pressable accessibilityRole="button" accessibilityLabel={w.removeFile(f.name)} onPress={() => onRemoveFile(i)} style={f.image ? s.dropPhoto : s.drop}><View style={s.cross}><Icon d={ICON.close} size={16} /></View></Pressable>
                </View>
              ))}
            </ScrollView>
          ) : null}
          {quote ? (
            <View style={s.quote}>
              <Txt size="sm" muted one style={{ flex: 1 }}>{quote}</Txt>
              <Tap d={ICON.close} size={20} label={w.conv.dropQuote} onPress={onDropQuote} />
            </View>
          ) : null}
        </View>
      ) : null}
      {/* The field keeps its place in the tree while the box grows: otherwise the keyboard would go away. */}
      {dictating && dictationSource ? (
        <View style={{ paddingHorizontal: 14, paddingTop: 6 }}>
          <Txt size="sm" muted one>{dictationSource === 'desk' ? w.dictationDesk : w.dictationPhone}</Txt>
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        {large ? null : plus}
        <TextInput
          key="field" autoCorrect multiline value={text} editable={!dictating} onChangeText={handleDraft} accessibilityLabel={w.message}
          placeholder={fontScale > 1.2 && width < NARROW ? w.conv.write : hint} placeholderTextColor={C.muted} style={[s.input, large && s.inputLarge]}
        />
        {large ? null : end}
      </View>
      {large ? (
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          {plus}
          {when ? (
            <Pressable accessibilityRole="button" accessibilityLabel={`${w.queueTitle} ${when.label}`} onPress={when.onPress} style={({ pressed }) => [s.when, pressed && { opacity: 0.7 }]}>
              <Txt size="sm" muted one style={[MEDIUM, { flexShrink: 1 }]}>{when.label}</Txt><Icon d={ICON.down} size={16} color={C.muted} />
            </Pressable>
          ) : null}
          <View style={{ flex: 1 }} />
          {end}
        </View>
      ) : null}
    </View>
  );
}

/** A message that waits for its moment, or an answer given beside the work. */
export function QueueRow({ w, item, busy, reported, onReport, onOpen, onRemove, onCopy }: {
  w: Words; item: PhoneQueued; busy: boolean; reported: boolean; onReport: () => void; onOpen: () => void; onRemove: () => void; onCopy: (text: string) => Promise<boolean>;
}) {
  const motion = useChatMotion();
  const { height } = useWindowDimensions();
  const beside = item.state === 'running' ? w.besideAnswering : item.state === 'failed' ? w.besideFailed : '';
  const moment = beside || w.queue[item.mode];
  return (
    <MotionEnter active={motion} fromY={8} duration={motionTokens().base}>
    <View style={s.queued}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Pressable accessibilityRole="button" accessibilityLabel={`${item.text}, ${moment}`} disabled={busy || !!item.state} onPress={onOpen} style={s.queuedText}>
          <Icon d={ICON.clock} color={C.muted} />
          <Txt size="sm" one style={{ flex: 1 }}>{item.text}</Txt>
          <Txt size="sm" one color={item.state === 'failed' ? C.minusText : C.text} style={STRONG}>{moment}</Txt>
          {item.state ? null : <Icon d={ICON.down} size={16} color={C.muted} />}
        </Pressable>
        <Tap d={ICON.close} size={20} label={w.unqueue} disabled={busy} onPress={onRemove} />
      </View>
      {item.answer ? (
        <>
          <ScrollView nestedScrollEnabled style={{ maxHeight: height * 0.24, flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 8 }}><Markdown w={w} text={item.answer} onCopy={onCopy} /></ScrollView>
          {item.state === 'running' ? null : (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 4 }}>
              <CopyAct icon label={w.copy} done={w.copied} text={item.answer} onCopy={onCopy} />
              <ReportAct w={w} done={reported} onPress={onReport} />
            </View>
          )}
        </>
      ) : null}
    </View>
    </MotionEnter>
  );
}

/** At the end of every answer of an AI: Google Play wants a way to report it inside the app. */
export const ReportAct = ({ w, done, onPress }: { w: Words; done: boolean; onPress: () => void }) => (
  <Act kind="text" d={done ? ICON.check : ICON.flag} label={done ? w.report.done : w.report.act} say={done ? w.report.done : w.report.say} disabled={done} onPress={onPress} />
);

const s = themed(() => StyleSheet.create({
  box: { minHeight: 56, justifyContent: 'center', padding: 4, borderRadius: 16, borderWidth: 1, borderColor: C.edge, backgroundColor: C.field },
  editBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: C.waitingTint },
  large: { gap: 4, paddingTop: 8 },
  extras: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 8, paddingTop: 4 },
  few: { flexGrow: 0, flexShrink: 1, maxWidth: '56%' },
  photo: { width: 88, height: 56, borderRadius: 12, overflow: 'hidden', backgroundColor: C.p2 },
  file: { height: 56, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, borderRadius: 12, backgroundColor: C.p2 },
  fill: { width: '100%', height: '100%' },
  wait: { position: 'absolute', left: 8, bottom: 8 },
  drop: { width: TOUCH, height: TOUCH, alignItems: 'center', justifyContent: 'center' },
  dropPhoto: { position: 'absolute', top: 0, right: 0, width: TOUCH, height: TOUCH, padding: 4, alignItems: 'flex-end' },
  cross: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: C.p0 },
  quote: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', paddingLeft: 12, borderLeftWidth: 4, borderLeftColor: C.p3 },
  input: { flex: 1, minWidth: 0, minHeight: TOUCH, maxHeight: 168, paddingVertical: 12, paddingHorizontal: 4, color: C.text, fontFamily: FONTS.sans, fontSize: 16, textAlignVertical: 'center' },
  inputLarge: { paddingHorizontal: 12, paddingVertical: 8, textAlignVertical: 'top' },
  send: { width: TOUCH, height: TOUCH, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  when: { flexShrink: 1, minWidth: 0, minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8 },
  queued: { borderRadius: 12, borderWidth: 1, borderColor: C.line, backgroundColor: C.p1 },
  queuedText: { flex: 1, minWidth: 0, minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 16 },
}));
