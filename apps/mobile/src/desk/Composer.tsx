import type { ReactNode } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, TextInput, View, useWindowDimensions } from 'react-native';
import type { PhoneQueued } from '@desk2/protocol';
import { FONTS } from '../theme';
import { Act, CopyAct, NARROW, Tap, TOUCH, Txt } from './chatKit';
import { Markdown } from './Markdown';
import { C, Icon, ICON, MEDIUM, Spinner, STRONG, themed } from './ui';
import type { Words } from './words';

export interface Added {
  name: string;
  /** Still on its way to the computer. */
  busy: boolean;
  /** Where the picture lies on the phone; missing: not a picture. */
  image?: string;
}

/** What to add, the text, dictation and "send". Everything else is behind the plus. It grows when there is something to send. */
export function Composer({ w, hint, draft, onDraft, files, onRemoveFile, quote, onDropQuote, onAdd, when, dictating, interim, onDictate, sending, onSend, queue }: {
  w: Words; hint: string; draft: string; onDraft: (text: string) => void; files: Added[]; onRemoveFile: (index: number) => void;
  /** A piece of an answer that goes with the message. */
  quote?: string; onDropQuote: () => void; onAdd: () => void;
  /** While the agent works: when it gets this message. */
  when?: { label: string; onPress: () => void };
  dictating: boolean; interim: string; onDictate: () => void; sending: boolean; onSend: () => void;
  /** What waits to be sent, above the field. */
  queue?: ReactNode;
}) {
  const { width, fontScale } = useWindowDimensions();
  const text = dictating && interim ? `${draft} ${interim}`.trim() : draft;
  const large = !!text || files.length > 0 || !!quote;
  const ready = (!!draft.trim() || files.length > 0) && !sending && !dictating;
  const plus = <Tap d={ICON.plus} label={w.conv.optionsLabel} onPress={onAdd} />;
  const end = (
    <>
      <Tap d={dictating ? ICON.stop : ICON.mic} size={dictating ? 16 : 24} tone={dictating} label={dictating ? w.stopDictation : w.dictate} onPress={onDictate} />
      <Pressable
        accessibilityRole="button" accessibilityLabel={sending ? w.sending : w.send} accessibilityState={{ disabled: !ready }} disabled={!ready} onPress={onSend}
        style={({ pressed }) => [s.send, { backgroundColor: ready ? C.cta : C.p3, opacity: pressed ? 0.8 : 1 }]}
      >
        <Icon d={ICON.up} size={24} width={2} color={ready ? C.ink : C.muted} />
      </Pressable>
    </>
  );
  return (
    <>
      {queue}
      <View style={[s.box, large && s.large]}>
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
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          {large ? null : plus}
          <TextInput
            key="field" autoCorrect multiline value={text} editable={!dictating} onChangeText={onDraft} accessibilityLabel={w.message}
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
    </>
  );
}

/** A message that waits for its moment, or an answer given beside the work. */
export function QueueRow({ w, item, busy, reported, onReport, onOpen, onRemove, onCopy }: {
  w: Words; item: PhoneQueued; busy: boolean; reported: boolean; onReport: () => void; onOpen: () => void; onRemove: () => void; onCopy: (text: string) => Promise<boolean>;
}) {
  const { height } = useWindowDimensions();
  const beside = item.state === 'running' ? w.besideAnswering : item.state === 'failed' ? w.besideFailed : '';
  const moment = beside || w.queue[item.mode];
  return (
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
  );
}

/** At the end of every answer of an AI: Google Play wants a way to report it inside the app. */
export const ReportAct = ({ w, done, onPress }: { w: Words; done: boolean; onPress: () => void }) => (
  <Act kind="text" d={done ? ICON.check : ICON.flag} label={done ? w.report.done : w.report.act} say={done ? w.report.done : w.report.say} disabled={done} onPress={onPress} />
);

const s = themed(() => StyleSheet.create({
  box: { minHeight: 56, justifyContent: 'center', padding: 4, borderRadius: 28, backgroundColor: C.p2 },
  large: { gap: 4, paddingTop: 8 },
  extras: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 8, paddingTop: 4 },
  few: { flexGrow: 0, flexShrink: 1, maxWidth: '56%' },
  photo: { width: 88, height: 56, borderRadius: 16, overflow: 'hidden', backgroundColor: C.p3 },
  file: { height: 56, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, borderRadius: 16, backgroundColor: C.p3 },
  fill: { width: '100%', height: '100%' },
  wait: { position: 'absolute', left: 8, bottom: 8 },
  drop: { width: TOUCH, height: TOUCH, alignItems: 'center', justifyContent: 'center' },
  dropPhoto: { position: 'absolute', top: 0, right: 0, width: TOUCH, height: TOUCH, padding: 4, alignItems: 'flex-end' },
  cross: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: C.p0 },
  quote: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', paddingLeft: 12, borderLeftWidth: 4, borderLeftColor: C.p3 },
  input: { flex: 1, minWidth: 0, minHeight: TOUCH, maxHeight: 168, paddingVertical: 12, paddingHorizontal: 4, color: C.text, fontFamily: FONTS.sans, fontSize: 16, textAlignVertical: 'center' },
  inputLarge: { paddingHorizontal: 12, paddingVertical: 8, textAlignVertical: 'top' },
  send: { width: TOUCH, height: TOUCH, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  when: { flexShrink: 1, minWidth: 0, minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8 },
  queued: { borderRadius: 24, backgroundColor: C.p1 },
  queuedText: { flex: 1, minWidth: 0, minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 16 },
}));
