import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View, useWindowDimensions } from 'react-native';
import type { PhoneAsk, PhoneBlock, PhoneBot, PhoneQueued, PhoneTurn } from '@desk2/protocol';
import { FONTS } from '../theme';
import type { ApprovalBlock, PermissionView } from '../permissionView';
import { BotFace } from './BotFace';
import { agentName, changes, folderName, lasted } from './logic';
import { Markdown } from './Markdown';
import { answerOf } from './reportText';
import { AgentIcon, Badge, Button, C, Empty, FIELD, Icon, IconButton, ICON, Keyboard, Mark, MEDIUM, Page, Send, Spinner, STRONG, T, TERMINAL, themed, type Tone } from './ui';
import type { Words } from './words';

export interface Ask {
  id: string; view: Pick<PermissionView, 'full'>; block: ApprovalBlock | null; reason: string | null;
  /** From a chat of the window: what it asks, and questions with ready answers. */
  title?: string; questions?: PhoneAsk['questions'];
  /** The bot that asks; missing: the agent. */
  who?: string;
  /** The agent can be allowed the same thing from now on: what exactly. */
  always?: string;
}
/** `answers`: by the text of each question. */
type OnAnswer = (allow: boolean, answers?: Record<string, string>, always?: boolean) => void;

/** Back, whose conversation it is and what it does now. A tap on the name opens the tree of sessions. */
function SessionTop({ w, title, note, mark, state, onBack, onMenu, onTabs }: {
  w: Words; title: string; note: string; mark?: ReactNode; state?: [string, Tone]; onBack: () => void; onMenu?: () => void; onTabs?: () => void;
}) {
  return (
    <View style={s.top}>
      <IconButton d={ICON.back} label={onTabs ? w.backToSessions : w.backToList} onPress={onBack} />
      <Pressable accessibilityRole={onTabs ? 'button' : 'header'} accessibilityLabel={title} accessibilityHint={onTabs ? w.showTree : undefined} disabled={!onTabs} onPress={onTabs} style={s.title}>
        {mark}
        <View style={{ flex: 1, minWidth: 0 }}>
          <T one style={{ lineHeight: 19, ...STRONG }}>{title}</T>
          {note ? <T mono look="xs" muted one>{note}</T> : null}
        </View>
      </Pressable>
      {state ? <Badge text={state[0]} tone={state[1]} /> : null}
      {onMenu ? <IconButton d={ICON.more} label={w.more} onPress={onMenu} /> : <View style={{ width: 8 }} />}
    </View>
  );
}

type Step = Extract<PhoneBlock, { kind: 'step' }>;
const stepText = (b: Step) => [b.name, b.detail].filter(Boolean).join(': ');

/** Several steps in a row, folded into one line. */
function Steps({ w, steps }: { w: Words; steps: Step[] }) {
  const [open, setOpen] = useState(false);
  const one = steps.length === 1;
  const text = one ? stepText(steps[0]) : `${[...new Set(steps.map((b) => b.name))].join(', ')} · ${w.stepCount(steps.length)}`;
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={text} onPress={() => setOpen(!open)} style={s.step}>
        <Icon d={ICON.tool} size={16} color={C.muted} />
        <T muted one style={{ flexShrink: 1, fontSize: 14 }}>{text}</T>
        <Icon d={open ? ICON.down : ICON.right} size={16} color={C.muted} />
      </Pressable>
      {open ? (
        <View style={s.steps}>{steps.map((b, i) => <T key={i} selectable mono look="xs" muted numberOfLines={one ? undefined : 3}>{stepText(b)}</T>)}</View>
      ) : null}
    </View>
  );
}

function CommandRow({ w, step }: { w: Words; step: Step }) {
  const [open, setOpen] = useState(false);
  const how = step.state === 'done' && step.ms !== undefined ? lasted(step.ms, w) : step.state ? w.commandStates[step.state] : '';
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={[step.detail, how].filter(Boolean).join(', ')} onPress={() => setOpen(!open)} style={s.command}>
      <Icon d={ICON.terminal} size={16} color={C.subtle} />
      <T mono numberOfLines={open ? undefined : 1} style={{ flex: 1, fontSize: 13, lineHeight: 18 }}>{step.detail || step.name}</T>
      {how ? <T look="sm" color={step.state === 'failed' ? C.minus : C.muted}>{how}</T> : null}
    </Pressable>
  );
}

/** Text and steps in the order in which they came: neighbouring steps make one line, a command has its own. */
export function parts(blocks: PhoneBlock[]): (Exclude<PhoneBlock, Step> | { kind: 'steps'; steps: Step[] } | { kind: 'command'; step: Step })[] {
  const out: ReturnType<typeof parts> = [];
  for (const b of blocks) {
    const last = out[out.length - 1];
    if (b.kind !== 'step') out.push(b);
    else if (b.command) out.push({ kind: 'command', step: b });
    else if (last?.kind === 'steps') last.steps.push(b);
    else out.push({ kind: 'steps', steps: [b] });
  }
  return out;
}

function Files({ w, files, onOpen }: { w: Words; files: PhoneTurn['files']; onOpen: () => void }) {
  const sum = changes(files);
  if (!sum) return null;
  const row = (key: string, name: string, added: number, removed: number, mono: boolean) => (
    <Pressable key={key} accessibilityRole="button" accessibilityLabel={`${name}, +${added} −${removed}`} onPress={onOpen} style={({ pressed }) => [s.command, pressed && { backgroundColor: C.raised }]}>
      <Icon d={ICON.file} size={16} color={C.subtle} />
      <T mono={mono} one style={{ flex: 1, fontSize: 13, lineHeight: 18 }}>{name}</T>
      <T mono look="sm" color={C.done} style={MEDIUM}>{`+${added}`}</T>
      <T mono look="sm" color={C.minus} style={MEDIUM}>{`−${removed}`}</T>
      <Icon d={ICON.right} size={16} color={C.subtle} />
    </Pressable>
  );
  if (sum.count > 3) return row('all', w.changedFiles(sum.count), sum.added, sum.removed, false);
  return <View style={{ gap: 8 }}>{[...new Set(files.map((f) => f.path))].map((path) => { const one = changes(files.filter((f) => f.path === path))!; return row(path, folderName(path), one.added, one.removed, true); })}</View>;
}

const clock = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

function Mine({ text, time, faded }: { text: string; time?: string; faded?: boolean }) {
  return (
    <View style={[s.mine, faded && { opacity: 0.6 }]}>
      <View style={s.bubble}><T selectable style={{ fontSize: 16, lineHeight: 23 }}>{text}</T></View>
      {time ? <T mono look="xs" color={C.subtle}>{time}</T> : null}
    </View>
  );
}

/** At the end of every answer of an AI: Google Play wants a way to report it inside the app. */
function Report({ w, done, onPress }: { w: Words; done: boolean; onPress: () => void }) {
  const r = w.report;
  return (
    <Pressable
      accessibilityRole={done ? 'text' : 'button'} accessibilityLabel={done ? r.done : r.say} disabled={done} onPress={onPress}
      style={({ pressed }) => [s.report, pressed && { opacity: 0.7 }]}
    >
      <Icon d={done ? ICON.check : ICON.flag} size={16} color={C.muted} /><T look="sm" muted style={MEDIUM}>{done ? r.done : r.act}</T>
    </Pressable>
  );
}

function Turn({ w, turn, model, busy, now, reported, onReport, onFiles }: {
  w: Words; turn: PhoneTurn;
  /** What answered, when that is known: only of the last one. */
  model: string; busy: boolean; now: number; reported: boolean; onReport: () => void; onFiles: (files: PhoneTurn['files']) => void;
}) {
  const answers = busy || turn.blocks.length > 0 || turn.files.length > 0;
  const worked = answers && turn.ended > turn.started ? [w.worked(lasted(turn.ended - turn.started, w)), model].filter(Boolean).join(' · ') : '';
  // An answer that came at once has no time of work, but it can be reported too.
  const said = turn.ended > 0 && !!answerOf(turn);
  return (
    <>
      {turn.user ? <Mine text={turn.user} time={turn.started ? clock(turn.started) : undefined} /> : null}
      {turn.by && answers ? <T look="sm" color={C.subtle} style={{ marginBottom: -10 }}>{turn.by}</T> : null}
      {parts(turn.blocks).map((b, i) => (b.kind === 'text' ? <Markdown key={i} text={b.text} /> : b.kind === 'steps' ? <Steps key={i} w={w} steps={b.steps} />
        : b.kind === 'command' ? <CommandRow key={i} w={w} step={b.step} /> : (
          <View key={i} style={s.peer}>
            <T look="xs" muted style={STRONG}>{b.sent ? w.sentTo(b.who) : w.gotFrom(b.who)}</T>
            <Markdown text={b.text} />
          </View>
        )))}
      <Files w={w} files={turn.files} onOpen={() => onFiles(turn.files)} />
      {busy ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><Spinner size={16} /><T muted style={{ fontSize: 14 }}>{`${w.working1} ${lasted(now - turn.started, w)}`}</T></View>
      ) : said ? (
        <View style={s.end}><T one color={C.subtle} style={s.worked}>{worked}</T><Report w={w} done={reported} onPress={onReport} /></View>
      ) : worked ? <T color={C.subtle} style={[s.worked, { marginTop: -4 }]}>{worked}</T> : null}
    </>
  );
}

/** The frame of what waits for the user: amber, like the cards on the computer. */
function Waits({ what, title, children }: { what: string; title: string; children: ReactNode }) {
  return (
    <View style={s.ask}>
      <T look="sm" color={C.waiting} style={MEDIUM}>{what}</T>
      <T accessibilityRole="header" style={{ marginTop: 3, fontSize: 16, letterSpacing: -0.24, ...STRONG }}>{title}</T>
      {children}
    </View>
  );
}

/** One question with ready answers: a tap answers. One's own answer goes where every message is written. */
function QuickQuestion({ w, question: q, busy, onAnswer }: { w: Words; question: PhoneAsk['questions'][number]; busy: boolean; onAnswer: OnAnswer }) {
  return (
    <Waits what={w.asksQuestion} title={q.question}>
      <ScrollView nestedScrollEnabled style={{ maxHeight: 300, flexGrow: 0, marginTop: 10, marginBottom: 8 }} contentContainerStyle={{ gap: 6 }}>
        {q.options.map((option) => (
          <Pressable key={option} accessibilityRole="button" accessibilityLabel={option} disabled={busy} onPress={() => onAnswer(true, { [q.question]: option })} style={({ pressed }) => [s.option, pressed && { backgroundColor: C.raised }]}>
            <T style={{ flex: 1, fontSize: 14, ...MEDIUM }}>{option}</T>
            <Icon d={ICON.right} size={16} color={C.subtle} />
          </Pressable>
        ))}
      </ScrollView>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <T look="sm" color={C.subtle} style={{ flex: 1 }}>{w.orOwn}</T>
        <Button kind="quiet" label={w.reject} disabled={busy} onPress={() => onAnswer(false)} />
      </View>
    </Waits>
  );
}

/** Several questions, or several answers to one: chosen first, then sent together. */
function QuestionCard({ w, who, questions, busy, onAnswer }: { w: Words; who: string; questions: PhoneAsk['questions']; busy: boolean; onAnswer: OnAnswer }) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [own, setOwn] = useState<Record<string, string>>({});
  const answers = Object.fromEntries(questions.map((q) => [q.question, [...(picked[q.question] ?? []), own[q.question]?.trim() ?? ''].filter(Boolean).join(', ')]));
  const pick = (q: PhoneAsk['questions'][number], option: string) => {
    setPicked((all) => {
      const before = all[q.question] ?? [];
      const on = before.includes(option);
      return { ...all, [q.question]: q.multi ? (on ? before.filter((o) => o !== option) : [...before, option]) : on ? [] : [option] };
    });
    if (!q.multi) setOwn((all) => ({ ...all, [q.question]: '' }));
  };
  return (
    <Waits what={w.asksQuestion} title={w.asksYou(who)}>
      <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: 300, flexGrow: 0, marginTop: 8 }} contentContainerStyle={{ gap: 14 }}>
        {questions.map((q) => (
          <View key={q.question} style={{ gap: 6 }}>
            <T style={MEDIUM}>{q.question}</T>
            {q.options.map((option) => {
              const on = !!picked[q.question]?.includes(option);
              return (
                <Pressable
                  key={option} accessibilityRole={q.multi ? 'checkbox' : 'radio'} accessibilityState={{ checked: on }} accessibilityLabel={option} disabled={busy} onPress={() => pick(q, option)}
                  style={[s.option, on && { borderColor: C.accent, backgroundColor: C.tint }]}
                >
                  <T style={{ flex: 1, fontSize: 14, ...MEDIUM }}>{option}</T>
                  {on ? <Icon d={ICON.check} size={18} /> : null}
                </Pressable>
              );
            })}
            <TextInput
              autoCorrect value={own[q.question] ?? ''} editable={!busy} accessibilityLabel={`${w.ownAnswer}: ${q.question}`} placeholder={w.ownAnswer} placeholderTextColor={C.subtle} style={[FIELD.one, { minHeight: 44 }]}
              onChangeText={(text) => { setOwn((all) => ({ ...all, [q.question]: text })); if (!q.multi && text) setPicked((all) => ({ ...all, [q.question]: [] })); }}
            />
          </View>
        ))}
      </ScrollView>
      <View style={s.buttons}>
        <Button kind="main" label={w.reply} disabled={busy || Object.values(answers).some((a) => !a)} onPress={() => onAnswer(true, answers)} />
        <Button label={w.reject} disabled={busy} onPress={() => onAnswer(false)} />
      </View>
    </Waits>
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
  const questions = ask.questions ?? [];
  if (questions.length === 1 && !questions[0].multi && questions[0].options.length) return <QuickQuestion w={w} question={questions[0]} busy={busy || !ready} onAnswer={onAnswer} />;
  if (questions.length) return <QuestionCard w={w} who={ask.who ?? agentName(agent, w)} questions={questions} busy={busy} onAnswer={onAnswer} />;
  const wait = busy || !ready;
  return (
    <Waits what={w.asksApproval} title={ask.title || w.wants(agentName(agent, w))}>
      {ask.view.full ? (
        <ScrollView nestedScrollEnabled style={s.asked} contentContainerStyle={{ paddingVertical: 8, paddingHorizontal: 10 }}>
          <T selectable mono style={{ fontSize: 13, lineHeight: 18 }}>{ask.view.full}</T>
        </ScrollView>
      ) : null}
      {ask.reason ? <T look="sm" color={C.waiting} style={{ marginTop: 6 }}>{ask.reason}</T> : null}
      {ask.always && !ask.block ? <T selectable look="sm" muted style={{ marginTop: 6 }}>{ask.always}</T> : null}
      <View style={s.buttons}>
        <Button kind="main" label={w.allow} disabled={wait || !!ask.block} onPress={() => onAnswer(true)} />
        {ask.always ? <Button label={w.alwaysAllow} disabled={wait || !!ask.block} onPress={() => onAnswer(true, undefined, true)} /> : null}
        <Button label={w.reject} disabled={busy} onPress={() => onAnswer(false)} />
      </View>
    </Waits>
  );
}

/** A message that waits for its moment, or an answer given beside the work. */
export function QueueRow({ w, item, busy, reported, onReport, onOpen, onRemove }: {
  w: Words; item: PhoneQueued; busy: boolean; reported: boolean; onReport: () => void; onOpen: () => void; onRemove: () => void;
}) {
  const beside = item.state === 'running' ? w.besideAnswering : item.state === 'failed' ? w.besideFailed : '';
  return (
    <View style={s.queued}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Pressable accessibilityRole="button" accessibilityLabel={`${item.text}, ${beside || w.queue[item.mode]}`} disabled={busy || !!item.state} onPress={onOpen} style={s.queuedText}>
          <Icon d={ICON.clock} size={16} color={C.subtle} />
          <T one style={{ flex: 1, fontSize: 14 }}>{item.text}</T>
          <T look="sm" color={item.state === 'failed' ? C.minus : C.text} style={STRONG}>{beside || w.queue[item.mode]}</T>
          {item.state ? null : <Icon d={ICON.down} size={16} color={C.subtle} />}
        </Pressable>
        <IconButton d={ICON.close} size={17} label={w.unqueue} disabled={busy} onPress={onRemove} />
      </View>
      {item.answer ? (
        <>
          <ScrollView nestedScrollEnabled style={{ maxHeight: 180, flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 12 }}><Markdown text={item.answer} /></ScrollView>
          {item.state === 'running' ? null : <View style={{ alignItems: 'flex-end', paddingRight: 8 }}><Report w={w} done={reported} onPress={onReport} /></View>}
        </>
      ) : null}
    </View>
  );
}

export interface ChatView {
  agent: string; title: string; note: string;
  /** Its state in words; missing where it has none. */
  state?: [string, Tone];
  /** It leads other sessions: the crown. */
  manager?: boolean;
  /** The bot that answers here. */
  bot?: PhoneBot;
  /** A sign other than the one of the agent. */
  d?: string;
  turns: PhoneTurn[]; busy: boolean; cut: boolean;
  /** Where it began: the project and its branch. `began`: the whole line, when it says something else. */
  from?: string; began?: string; model: string;
  /** Shown instead of an empty conversation. */
  message: string | null;
  /** The same, for a conversation that has not begun. */
  hello?: { title: string; text: string };
  /** What went wrong with the last answer. */
  error?: string | null;
  /** Written here, not yet in the transcript of the agent. */
  waiting: string[];
}

export function ChatScreen({ w, now, chat, ask, answering, terminalHint, onAnswer, onTerminal, onStarter, composer, reported, onReport, onBack, onMenu, onTabs, onFiles }: {
  w: Words; now: number; chat: ChatView; ask: Ask | null; answering: boolean; terminalHint: boolean;
  onAnswer: OnAnswer; onTerminal: () => void; composer: ReactNode;
  /** One of the ready beginnings. */
  onStarter: (text: string) => void;
  /** Answers that were reported, by when they began. `model`: only known of the last one. */
  reported: (started: number) => boolean; onReport: (turn: PhoneTurn, model: string) => void;
  onBack: () => void; onMenu?: () => void; onTabs?: () => void; onFiles: (files: PhoneTurn['files']) => void;
}) {
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const atEnd = useRef(true);
  const [all, setAll] = useState(false);
  const turns = all ? chat.turns : chat.turns.slice(-8);
  const toEnd = () => { if (atEnd.current) list.current?.scrollToEnd({ animated: false }); };
  const mark = chat.bot ? <BotFace bot={chat.bot} row busy={chat.busy} /> : chat.d || chat.agent ? <Mark agent={chat.agent} d={chat.d} crown={chat.manager} /> : null;
  const none = !chat.turns.length && !chat.waiting.length;
  return (
    <Page bottom color={C.canvas}>
      <SessionTop w={w} title={chat.title} note={chat.note} mark={mark} state={chat.state} onBack={onBack} onMenu={onMenu} onTabs={onTabs} />
      <Keyboard>
        <ScrollView
          ref={list} style={{ flex: 1 }} keyboardShouldPersistTaps="handled" scrollEventThrottle={100}
          onScroll={({ nativeEvent: e }) => { atEnd.current = e.contentOffset.y + e.layoutMeasurement.height > e.contentSize.height - 80; }}
          onContentSizeChange={toEnd} onLayout={toEnd}
          contentContainerStyle={{ flexGrow: 1, justifyContent: 'flex-end', gap: 14, paddingTop: 18, paddingHorizontal: 16, paddingBottom: 16 }}
        >
          {turns.length < chat.turns.length ? <Button kind="quiet" label={w.earlier} onPress={() => { atEnd.current = false; setAll(true); }} />
            : chat.cut ? <T look="sm" color={C.subtle} style={{ textAlign: 'center' }}>{w.cut}</T>
              : (chat.began || chat.from) && chat.turns.length ? <T look="sm" color={C.subtle} style={{ textAlign: 'center' }}>{chat.began ?? w.startedIn(chat.from ?? '')}</T> : null}
          {none && chat.bot ? <View style={{ alignItems: 'center', paddingTop: 36 }}><BotFace bot={chat.bot} big busy={chat.busy} /></View> : null}
          {none && chat.hello ? (
            <Empty title={chat.hello.title} text={chat.hello.text}>{w.starters.map((text) => <Button key={text} label={text} onPress={() => onStarter(text)} />)}</Empty>
          ) : null}
          {none && chat.message && !chat.hello ? <View style={{ flex: 1, justifyContent: 'center' }}><Empty text={chat.message} /></View> : null}
          {turns.map((turn, i) => {
            const last = i === turns.length - 1;
            const model = last ? chat.model : '';
            return (
              <Turn
                key={`${turn.started}:${chat.turns.length - turns.length + i}`} w={w} turn={turn} model={model} busy={chat.busy && last && !chat.waiting.length} now={now} onFiles={onFiles}
                reported={reported(turn.started)} onReport={() => onReport(turn, model)}
              />
            );
          })}
          {chat.waiting.map((text, i) => <Mine key={`w${i}`} faded text={text} />)}
          {chat.error ? <T selectable look="sm" color={C.minus}>{chat.error}</T> : null}
        </ScrollView>
        <View style={s.foot}>
          {ask ? <AskCard key={ask.id} w={w} agent={chat.agent} ask={ask} busy={answering} onAnswer={onAnswer} /> : null}
          {!ask && terminalHint ? <Waits what={w.isWaiting} title={w.waitsInTerminal}><View style={s.buttons}><Button kind="main" label={w.showTerminal} onPress={onTerminal} /></View></Waits> : null}
          {composer}
        </View>
      </Keyboard>
    </Page>
  );
}

/** Under the field: the way to the tree of sessions, and where this conversation works. */
function Under({ d, label, note, onPress }: { d: string; label: string; note: string; onPress?: () => void }) {
  return (
    <View style={s.under}>
      {onPress ? <Pressable accessibilityRole="button" onPress={onPress} style={s.underButton}><Icon d={d} size={17} color={C.muted} /><T look="sm" muted style={MEDIUM}>{label}</T></Pressable> : null}
      <T one color={C.subtle} style={{ flex: 1, fontSize: 12.5, lineHeight: 18 }}>{note}</T>
    </View>
  );
}

const PERMISSION_ICON: Record<string, string> = { yolo: ICON.shield, read: ICON.eye };
export const permissionIcon = (permission: string) => PERMISSION_ICON[permission] ?? ICON.shieldCheck;

export function Composer({ w, hint, draft, onDraft, files, onRemoveFile, onAdd, permission, onPermission, agent, model, effort, onModel, dictating, interim, onDictate, onCall, sending, busy, onStop, onSend, queue, where, onSessions }: {
  w: Words; hint: string; draft: string; onDraft: (text: string) => void; files: string[]; onRemoveFile: (index: number) => void;
  /** Missing where a conversation takes no files or has no model to choose. */
  onAdd?: () => void; onModel?: () => void; permission: string; onPermission?: () => void;
  agent: string; model: string; effort: string; dictating: boolean; interim: string; onDictate: () => void; onCall: () => void;
  sending: boolean;
  /** The agent works: with nothing written the button stops it. */
  busy: boolean; onStop: () => void; onSend: () => void;
  /** What waits to be sent, above the field. */
  queue?: ReactNode; where: string; onSessions?: () => void;
}) {
  const { width } = useWindowDimensions();
  const full = !!draft.trim() || files.length > 0;
  const stop = busy && !full && !dictating;
  return (
    <>
      {queue}
      <View style={s.box}>
        {files.length ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, padding: 6 }}>
            {files.map((name, i) => (
              <Pressable key={`${name}${i}`} accessibilityRole="button" accessibilityLabel={w.removeFile(name)} hitSlop={4} onPress={() => onRemoveFile(i)} style={s.chip}>
                <T look="sm" one style={{ maxWidth: 180 }}>{name}</T><Icon d={ICON.close} size={14} color={C.muted} />
              </Pressable>
            ))}
          </View>
        ) : null}
        <TextInput
          autoCorrect multiline value={dictating && interim ? `${draft} ${interim}`.trim() : draft} editable={!dictating} onChangeText={onDraft}
          accessibilityLabel={w.message} placeholder={hint} placeholderTextColor={C.subtle} style={s.input}
        />
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          {onAdd ? <IconButton d={ICON.plus} label={w.addFile} onPress={onAdd} /> : null}
          {onPermission ? <IconButton d={permissionIcon(permission)} color={permission === 'yolo' ? C.waiting : undefined} label={w.permissionOf(w.permissionLong[permission] ?? permission)} onPress={onPermission} /> : null}
          {onModel ? (
            <Pressable accessibilityRole="button" accessibilityLabel={[w.model, model, effort].filter(Boolean).join(', ')} onPress={onModel} style={({ pressed }) => [s.model, pressed && { opacity: 0.7 }]}>
              {agent ? <AgentIcon agent={agent} size={16} /> : null}
              <T look="sm" one style={{ flexShrink: 1, ...MEDIUM }}>{model || w.modelUnknown}</T>
              {effort && width >= 370 ? <T look="sm" one color={C.accent} style={MEDIUM}>{effort}</T> : null}
            </Pressable>
          ) : null}
          <View style={{ flexGrow: 1 }} />
          <IconButton d={dictating ? ICON.stop : ICON.mic} label={dictating ? w.stopDictation : w.dictate} onPress={onDictate} />
          {full ? null : <IconButton d={ICON.wave} label={w.talk} onPress={onCall} />}
          <Send d={stop ? ICON.stop : ICON.up} label={stop ? w.stopAgent : sending ? w.sending : w.send} disabled={!stop && (sending || dictating || !full)} onPress={stop ? onStop : onSend} />
        </View>
      </View>
      <Under d={ICON.panel} label={w.tabSessions} note={where} onPress={onSessions} />
    </>
  );
}

const TERM_KEYS: [string, string][] = [['Escape', 'Esc'], ['Tab', 'Tab'], ['Ctrl', 'Ctrl'], ['Up', '↑'], ['Down', '↓'], ['Left', '←'], ['Right', '→'], ['C-c', '^C']];

export function TerminalScreen({ w, title, note, state, text, error, loading, offline, onKey, onRun, onChat, onBack, onMenu, onTabs, ask, agent, manager, answering, onAnswer }: {
  w: Words; title: string; note: string; state?: [string, Tone]; text: string; error: string; loading: boolean;
  /** Stands in place of the field while the computer does not answer. */
  offline?: ReactNode;
  /** A tmux key name: `Escape`, `Up`, `C-c`. */
  onKey: (key: string) => void;
  /** Resolves to false when it was not sent: the text stays. */
  onRun: (text: string) => Promise<boolean>;
  /** Missing for a plain terminal, which has no conversation. */
  onChat?: () => void;
  onBack: () => void; onMenu?: () => void; onTabs?: () => void;
  ask: Ask | null; agent: string; manager?: boolean; answering: boolean; onAnswer: OnAnswer;
}) {
  const [line, setLine] = useState('');
  const [ctrl, setCtrl] = useState(false);
  const [busy, setBusy] = useState(false);
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const atEnd = useRef(true);
  const change = (next: string) => {
    if (!ctrl) { setLine(next); return; }
    const letter = next.slice(line.length).toLowerCase();
    setCtrl(false);
    if (/^[a-z]$/.test(letter)) onKey(`C-${letter}`);
  };
  const run = async () => {
    if (busy) return;
    if (!line.trim()) { onKey('Enter'); return; }
    setBusy(true);
    const sent = await onRun(line);
    setBusy(false);
    if (sent) setLine('');
  };
  const toEnd = () => { if (atEnd.current) list.current?.scrollToEnd({ animated: false }); };
  return (
    <Page bottom color={C.canvas}>
      <SessionTop w={w} title={title} note={note} mark={<Mark agent={agent} crown={manager} />} state={state} onBack={onBack} onMenu={onMenu} onTabs={onTabs} />
      <Keyboard>
        <ScrollView
          ref={list} style={{ flex: 1, backgroundColor: TERMINAL.bg }} contentContainerStyle={{ padding: 14 }} scrollEventThrottle={100}
          onScroll={({ nativeEvent: e }) => { atEnd.current = e.contentOffset.y + e.layoutMeasurement.height > e.contentSize.height - 60; }}
          onContentSizeChange={toEnd} onLayout={toEnd}
        >
          <T selectable mono look="sm" color={TERMINAL.text} style={{ lineHeight: 20 }}>{text.trimEnd() || error || (loading ? w.loading : w.noOutput)}</T>
        </ScrollView>
        <View style={s.foot}>
          {ask ? <AskCard key={ask.id} w={w} agent={agent} ask={ask} busy={answering} onAnswer={onAnswer} /> : null}
          {offline ?? (
            <>
              <View style={{ flexDirection: 'row', gap: 5 }}>
                {TERM_KEYS.map(([key, name]) => (
                  <KeyButton key={key} name={name} label={w.keys[key] ?? 'Control C'} on={key === 'Ctrl' ? ctrl : undefined} onPress={() => (key === 'Ctrl' ? setCtrl(!ctrl) : onKey(key))} />
                ))}
              </View>
              <View style={[s.box, { flexDirection: 'row', alignItems: 'center' }]}>
                <TextInput
                  value={line} onChangeText={change} onSubmitEditing={() => { void run(); }} submitBehavior="submit" autoCapitalize="none" autoCorrect={false}
                  accessibilityLabel={w.commandLabel} placeholder={w.command} placeholderTextColor={C.subtle} style={[FIELD.bare, { height: 44, paddingHorizontal: 10, fontFamily: FONTS.mono, fontSize: 15 }]}
                />
                <Send label={w.run} disabled={busy} onPress={() => { void run(); }} />
              </View>
            </>
          )}
          <Under d={ICON.chat} label={w.chat} note={w.sameTerminal} onPress={onChat} />
        </View>
      </Keyboard>
    </Page>
  );
}

export function KeyButton({ name, label, on, onPress, onPressIn, onPressOut }: {
  name: string; label: string; on?: boolean; onPress?: () => void; onPressIn?: () => void; onPressOut?: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={on === undefined ? undefined : { selected: on }}
      onPress={onPress} onPressIn={onPressIn} onPressOut={onPressOut}
      style={({ pressed }) => [s.key, on ? { backgroundColor: C.cta } : pressed ? { backgroundColor: C.raised } : null]}
    >
      <T mono look="sm" one color={on ? C.ink : C.text}>{name}</T>
    </Pressable>
  );
}

const s = themed(() => StyleSheet.create({
  top: { minHeight: 52, flexDirection: 'row', alignItems: 'center', padding: 4, borderBottomWidth: 1, borderBottomColor: C.line, backgroundColor: C.bg },
  title: { flex: 1, minWidth: 0, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 11, paddingRight: 8 },
  mine: { alignSelf: 'flex-end', maxWidth: '86%', alignItems: 'flex-end', gap: 4 },
  bubble: { paddingVertical: 10, paddingHorizontal: 14, borderWidth: 1, borderColor: C.edge, borderRadius: 14, backgroundColor: C.mine },
  step: { minHeight: 44, marginVertical: -10, flexDirection: 'row', alignItems: 'center', gap: 9 },
  steps: { gap: 6, marginTop: 8, marginLeft: 7, paddingLeft: 17, borderLeftWidth: 1, borderLeftColor: C.edge },
  command: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, paddingHorizontal: 12, borderWidth: 1, borderColor: C.line, borderRadius: 10, backgroundColor: C.card },
  peer: { gap: 6, borderWidth: 1, borderColor: C.line, borderRadius: 12, backgroundColor: C.card, paddingVertical: 10, paddingHorizontal: 12 },
  ask: { borderWidth: 1, borderColor: C.waitingLine, borderRadius: 14, backgroundColor: C.card, paddingTop: 12, paddingHorizontal: 14, paddingBottom: 14 },
  asked: { maxHeight: 190, flexGrow: 0, marginTop: 8, borderRadius: 8, backgroundColor: C.canvas },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  option: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 10, borderWidth: 1, borderColor: C.edge, paddingVertical: 8, paddingHorizontal: 12 },
  queued: { borderWidth: 1, borderColor: C.edge, borderRadius: 12, backgroundColor: C.card },
  queuedText: { flex: 1, minWidth: 0, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 9, paddingLeft: 12 },
  foot: { gap: 8, paddingTop: 8, paddingHorizontal: 10 },
  box: { borderWidth: 1, borderColor: C.edge, borderRadius: 16, backgroundColor: C.field, padding: 4 },
  input: { minHeight: 38, maxHeight: 150, paddingTop: 9, paddingBottom: 5, paddingHorizontal: 10, color: C.text, fontFamily: FONTS.sans, fontSize: 16, textAlignVertical: 'top' },
  model: { flexShrink: 1, minWidth: 0, height: 44, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 6 },
  chip: { height: 36, borderRadius: 9, borderWidth: 1, borderColor: C.edge, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: C.card },
  end: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: -12, marginBottom: -10 },
  worked: { flexGrow: 1, flexShrink: 1, fontSize: 12.5, lineHeight: 17 },
  report: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 4 },
  under: { minHeight: 44, marginTop: -8, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 6 },
  underButton: { height: 44, flexDirection: 'row', alignItems: 'center', gap: 7 },
  key: { flex: 1, height: 44, borderRadius: 8, borderWidth: 1, borderColor: C.line, backgroundColor: C.card, alignItems: 'center', justifyContent: 'center' },
}));
