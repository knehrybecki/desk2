import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, TextInput, View, useWindowDimensions } from 'react-native';
import { isConsent, type PhoneAsk } from '@desk2/protocol';
import type { ApprovalBlock, PermissionView } from '../permissionView';
import { FONTS } from '../theme';
import { Act, Kard, NARROW, Pair, Pos, Radio, Stack, TOUCH, Txt } from './chatKit';
import { agentName } from './logic';
import { C, ICON, themed } from './ui';
import type { Words } from './words';

export interface Ask {
  id: string; view: Pick<PermissionView, 'full'>; block: ApprovalBlock | null; reason: string | null;
  /** From a chat of the window: what it asks, and questions with ready answers. */
  title?: string; questions?: PhoneAsk['questions'];
  /** The bot that asks; missing: the agent. */
  who?: string;
  /** The project and the branch in which it would happen. */
  where?: string;
  /** The agent can be allowed the same thing from now on: what exactly. */
  always?: string;
}
/** `answers`: by the text of each question. */
export type OnAnswer = (allow: boolean, answers?: Record<string, string>, always?: boolean) => void;
type Question = PhoneAsk['questions'][number];

/** The only question with one ready answer to choose: one's own answer goes where every message is written. */
const quick = (questions: Question[]) => questions.length === 1 && !questions[0].multi && questions[0].options.length > 0;

/** Nothing is sent by a tap on an answer: "Answer" sends. The first answer is chosen, as the agent puts its best one first; for a consent the owner chooses. */
function Questions({ w, who, questions, busy, ready, onAnswer }: { w: Words; who: string; questions: Question[]; busy: boolean; ready: boolean; onAnswer: OnAnswer }) {
  const { width, height } = useWindowDimensions();
  const one = quick(questions);
  const [picked, setPicked] = useState<Record<string, string[]>>(() => (one && !questions[0].consent && !isConsent(questions[0]) ? { [questions[0].question]: [questions[0].options[0]] } : {}));
  const [own, setOwn] = useState<Record<string, string>>({});
  const answers = Object.fromEntries(questions.map((q) => [q.question, [...(picked[q.question] ?? []), own[q.question]?.trim() ?? ''].filter(Boolean).join(', ')]));
  const pick = (q: Question, option: string) => {
    setPicked((all) => {
      const before = all[q.question] ?? [];
      return { ...all, [q.question]: !q.multi ? [option] : before.includes(option) ? before.filter((o) => o !== option) : [...before, option] };
    });
    if (!q.multi) setOwn((all) => ({ ...all, [q.question]: '' }));
  };
  return (
    <Kard
      d={ICON.chat} tone="waiting" title={questions.length === 1 ? questions[0].question : w.asksYou(who)}
      footer={(
        <Pair
          side={{ label: w.reject, disabled: busy, onPress: () => onAnswer(false) }}
          main={{ label: w.reply, disabled: busy || !ready || Object.values(answers).some((a) => !a), onPress: () => onAnswer(true, answers) }}
        />
      )}
    >
      <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: height * (width < NARROW ? 0.28 : 0.33), flexGrow: 0 }} contentContainerStyle={{ gap: 16 }}>
        {questions.map((q) => (
          <View key={q.question} accessibilityRole={q.multi ? undefined : 'radiogroup'} accessibilityLabel={q.question} style={{ gap: 8 }}>
            {questions.length > 1 ? <Txt strong size="sm" style={{ paddingHorizontal: 4 }}>{q.question}</Txt> : null}
            {q.brake ? <Txt size="sm" muted style={{ paddingHorizontal: 4 }}>{q.brake}</Txt> : null}
            {q.options.length ? (
              <Stack>
                {q.options.map((option, i) => {
                  const on = !!picked[q.question]?.includes(option);
                  return <Pos key={option} role={q.multi ? 'checkbox' : 'radio'} on={on} left={<Radio on={on} square={q.multi} />} title={option} note={q.details?.[i]} disabled={busy} onPress={() => pick(q, option)} />;
                })}
              </Stack>
            ) : null}
            {one ? null : (
              <TextInput
                autoCorrect value={own[q.question] ?? ''} editable={!busy} accessibilityLabel={`${w.ownAnswer}: ${q.question}`} placeholder={w.ownAnswer} placeholderTextColor={C.muted} style={s.field}
                onChangeText={(text) => { setOwn((all) => ({ ...all, [q.question]: text })); if (!q.multi && text) setPicked((all) => ({ ...all, [q.question]: [] })); }}
              />
            )}
          </View>
        ))}
      </ScrollView>
    </Kard>
  );
}

/** What is approved must be what is shown: the whole request, or no "Allow". */
export function AskCard({ w, agent, ask, busy, onAnswer }: { w: Words; agent: string; ask: Ask; busy: boolean; onAnswer: OnAnswer }) {
  // The card may have just taken the place of another one, under a finger already on its way.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), 700);
    return () => clearTimeout(timer);
  }, []);
  const { height } = useWindowDimensions();
  const who = ask.who ?? agentName(agent, w);
  if (ask.questions?.length) return <Questions w={w} who={who} questions={ask.questions} busy={busy} ready={ready} onAnswer={onAnswer} />;
  const wait = busy || !ready;
  const note = [ask.title && w.wants(who), ask.where].filter(Boolean).join(', ');
  return (
    <Kard
      d={ICON.shieldCheck} tone="waiting" title={ask.title || w.wants(who)} note={note}
      footer={(
        <>
          {ask.block ? <Act label={w.reject} disabled={busy} onPress={() => onAnswer(false)} />
            : <Pair side={{ label: w.reject, disabled: busy, onPress: () => onAnswer(false) }} main={{ label: w.allow, disabled: wait, onPress: () => onAnswer(true) }} />}
          {ask.always && !ask.block ? (
            <>
              <Act kind="text" label={w.conv.allowAlways} say={`${w.conv.allowAlways}. ${ask.always}`} disabled={wait} onPress={() => onAnswer(true, undefined, true)} />
              <Txt selectable size="xs" muted style={{ paddingHorizontal: 12, textAlign: 'center' }}>{ask.always}</Txt>
            </>
          ) : null}
        </>
      )}
    >
      {ask.view.full ? (
        <ScrollView nestedScrollEnabled style={[s.asked, { maxHeight: height * 0.28 }]} contentContainerStyle={{ paddingVertical: 12, paddingHorizontal: 16 }}>
          <Txt selectable mono size="sm">{ask.view.full}</Txt>
        </ScrollView>
      ) : null}
      {ask.reason ? <Txt size="sm" color={C.waiting} style={{ paddingHorizontal: 4 }}>{ask.reason}</Txt> : null}
    </Kard>
  );
}

const s = themed(() => StyleSheet.create({
  asked: { flexGrow: 0, borderRadius: 16, backgroundColor: C.p2 },
  field: { minHeight: TOUCH, borderRadius: 16, backgroundColor: C.p2, color: C.text, fontFamily: FONTS.sans, fontSize: 16, paddingHorizontal: 16, paddingVertical: 8 },
}));
