import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import type { PhoneAsk, PhoneBot, PhoneTurn } from '@desk2/protocol';
import { FONTS } from '../theme';
import type { ApprovalBlock, PermissionView } from '../permissionView';
import { BotFace } from './BotFace';
import { agentName, allFiles, changes, folderName, isShell, lasted } from './logic';
import { Markdown } from './Markdown';
import { Action, AgentIcon, Button, C, Crown, Dot, Empty, Icon, IconButton, ICON, MEDIUM, Page, Round, Row, STRONG, T, Top } from './ui';
import type { Words } from './words';

export interface Ask {
  id: string; view: Pick<PermissionView, 'full'>; block: ApprovalBlock | null; reason: string | null;
  /** From a chat of the window: what it asks, and questions with ready answers. */
  title?: string; questions?: PhoneAsk['questions'];
  /** The bot that asks; missing: the agent. */
  who?: string;
}
/** `answers`: by the text of each question. */
type OnAnswer = (allow: boolean, answers?: Record<string, string>) => void;

/** Back, the title in the middle, the menu and the number of open sessions. */
function SessionTop({ w, title, note, agent, manager, tabs, onBack, onMenu, onTabs }: {
  w: Words; title: string; note: string; agent?: string; manager?: boolean; tabs: number; onBack: () => void; onMenu?: () => void; onTabs?: () => void;
}) {
  return (
    <Top onBack={onBack} backLabel={onTabs ? w.backToSessions : w.backToList} middle={(
      <Pressable accessibilityRole={onMenu ? 'button' : 'header'} accessibilityLabel={[title, manager && w.manager, onMenu && w.more].filter(Boolean).join(', ')} disabled={!onMenu} onPress={onMenu} style={s.title}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, maxWidth: '100%' }}>
          {agent ? <AgentIcon agent={agent} /> : null}
          {manager ? <Crown size={15} /> : null}
          <T bold one style={{ flexShrink: 1 }}>{title}</T>
        </View>
        <T look="xs" muted one>{note}</T>
      </Pressable>
    )}>
      {onMenu ? <IconButton d={ICON.more} width={2.6} label={w.more} onPress={onMenu} /> : <View style={{ width: 44 }} />}
      {onTabs ? (
        <IconButton label={`${w.openTabs}: ${tabs}`} onPress={onTabs}>
          <View style={s.tabs}><T style={{ fontSize: 13, lineHeight: 20, ...STRONG }}>{String(tabs)}</T></View>
        </IconButton>
      ) : null}
    </Top>
  );
}

function Steps({ w, turn, busy, now }: { w: Words; turn: PhoneTurn; busy: boolean; now: number }) {
  const [open, setOpen] = useState(false);
  const steps = turn.blocks.filter((b) => b.kind === 'step');
  if (!steps.length && !busy) return null;
  const time = lasted((busy ? now : turn.ended) - turn.started, w);
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} disabled={!steps.length} onPress={() => setOpen(!open)} style={s.fold}>
        <Dot size={16} off={!busy} />
        <T look="sm" color={busy ? C.brand : C.muted}>{busy ? `${w.working1} ${time}` : w.worked(time)}</T>
        {steps.length ? <Icon d={open ? ICON.down : ICON.right} size={16} width={2} color={C.muted} /> : null}
      </Pressable>
      {open ? (
        <View style={s.steps}>
          <View style={s.axis} />
          {steps.map((b, i) => (b.kind === 'step' ? (
            <View key={i} style={{ flexDirection: 'row', gap: 12 }}>
              <View style={s.step} />
              <T look="sm" muted numberOfLines={2} style={{ flex: 1 }}>{[b.name, b.detail].filter(Boolean).join(': ')}</T>
            </View>
          ) : null))}
        </View>
      ) : null}
    </View>
  );
}

/** Who answers: a bot by its face, an agent by its sign. */
function Speaker({ name, agent, bot, busy }: { name: string; agent: string; bot?: PhoneBot; busy: boolean }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
      {bot ? <BotFace bot={bot} small busy={busy} /> : <View style={s.speaker}>{agent ? <AgentIcon agent={agent} size={16} /> : <Dot size={18} />}</View>}
      <T look="sm" bold one style={{ flexShrink: 1 }}>{name}</T>
    </View>
  );
}

function Turn({ w, turn, agent, bots, busy, now, onFiles }: {
  w: Words; turn: PhoneTurn; agent: string; bots: PhoneBot[]; busy: boolean; now: number; onFiles: (files: PhoneTurn['files']) => void;
}) {
  const sum = changes(turn.files);
  // In the channel of the team each answer says whose it is.
  const bot = turn.by ? bots.find((b) => b.name === turn.by) : bots.length === 1 ? bots[0] : undefined;
  const name = turn.by || bot?.name || (agent && !isShell(agent) ? agentName(agent, w) : '');
  const answers = busy || turn.blocks.length > 0 || !!sum;
  return (
    <>
      {turn.user ? <View style={s.mine}><T selectable style={{ lineHeight: 23 }}>{turn.user}</T></View> : null}
      <View style={{ gap: 12 }}>
        {name && answers ? <Speaker name={name} agent={agent} bot={bot} busy={busy} /> : null}
        <Steps w={w} turn={turn} busy={busy} now={now} />
        {turn.blocks.map((b, i) => (b.kind === 'text' ? <Markdown key={i} text={b.text} /> : b.kind === 'peer' ? (
          <View key={i} style={s.peer}>
            <T look="xs" muted style={STRONG}>{b.sent ? w.sentTo(b.who) : w.gotFrom(b.who)}</T>
            <Markdown text={b.text} />
          </View>
        ) : null))}
        {sum ? (
          <Pressable
            accessibilityRole="button" accessibilityLabel={`${w.changedFiles(sum.count)}, +${sum.added} −${sum.removed}`}
            onPress={() => onFiles(turn.files)} style={({ pressed }) => [s.files, pressed && { opacity: 0.7 }]}
          >
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
              <T style={{ fontSize: 15, ...MEDIUM }}>{w.changedFiles(sum.count)}</T>
              <T look="xs" muted one>{w.andOthers(sum.first, sum.count - 1)}</T>
            </View>
            <T mono look="sm" color={C.done}>{`+${sum.added}`}</T>
            <T mono look="sm" color={C.minus}>{`−${sum.removed}`}</T>
          </Pressable>
        ) : null}
      </View>
    </>
  );
}

/** Questions with ready answers and a place for one's own. */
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
    <View style={s.ask}>
      <T bold>{w.asksYou(who)}</T>
      <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: 340, flexGrow: 0 }} contentContainerStyle={{ gap: 14 }}>
        {questions.map((q) => (
          <View key={q.question} style={{ gap: 8 }}>
            <T>{q.question}</T>
            {q.options.map((option) => {
              const on = !!picked[q.question]?.includes(option);
              return (
                <Pressable
                  key={option} accessibilityRole={q.multi ? 'checkbox' : 'radio'} accessibilityState={{ checked: on }} accessibilityLabel={option} disabled={busy} onPress={() => pick(q, option)}
                  style={[s.option, on && { borderColor: C.brand, backgroundColor: C.tint }]}
                >
                  <T style={{ flex: 1, fontSize: 15 }}>{option}</T>
                  {on ? <Icon d={ICON.check} size={18} width={2.2} /> : null}
                </Pressable>
              );
            })}
            <TextInput
              autoCorrect value={own[q.question] ?? ''} editable={!busy} accessibilityLabel={`${w.ownAnswer}: ${q.question}`} placeholder={w.ownAnswer} placeholderTextColor={C.muted} style={s.own}
              onChangeText={(text) => { setOwn((all) => ({ ...all, [q.question]: text })); if (!q.multi && text) setPicked((all) => ({ ...all, [q.question]: [] })); }}
            />
          </View>
        ))}
      </ScrollView>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button kind="soft" label={w.reject} disabled={busy} onPress={() => onAnswer(false)} style={{ flex: 1 }} />
        <Button kind="main" label={w.reply} disabled={busy || Object.values(answers).some((a) => !a)} onPress={() => onAnswer(true, answers)} style={{ flex: 1 }} />
      </View>
    </View>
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
  if (ask.questions?.length) return <QuestionCard w={w} who={ask.who ?? agentName(agent, w)} questions={ask.questions} busy={busy} onAnswer={onAnswer} />;
  return (
    <View style={s.ask}>
      <View style={{ gap: 6 }}>
        <T bold>{ask.title || w.wants(agentName(agent, w))}</T>
        {ask.view.full ? (
          <ScrollView nestedScrollEnabled style={s.command} contentContainerStyle={{ paddingVertical: 8, paddingHorizontal: 10 }}>
            <T selectable mono style={{ fontSize: 13, lineHeight: 19 }}>{ask.view.full}</T>
          </ScrollView>
        ) : null}
        {ask.reason ? <T look="sm" color={C.waiting}>{ask.reason}</T> : null}
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button kind="soft" label={w.reject} disabled={busy} onPress={() => onAnswer(false)} style={{ flex: 1 }} />
        <Button kind="main" label={w.allow} disabled={busy || !ready || !!ask.block} onPress={() => onAnswer(true)} style={{ flex: 1 }} />
      </View>
    </View>
  );
}

export interface ChatView {
  agent: string; title: string; note: string; tabs: number;
  /** It leads other sessions: the crown. */
  manager?: boolean;
  /** The bots that answer here: one, or the whole team. */
  bots: PhoneBot[];
  turns: PhoneTurn[]; busy: boolean; cut: boolean;
  /** Shown instead of an empty conversation. */
  message: string | null;
  /** The same, for a conversation that has not begun. */
  hello?: { title: string; text: string };
  /** What went wrong with the last answer. */
  error?: string | null;
  /** Written here, not yet in the transcript of the agent. */
  waiting: string[];
}

export function ChatScreen({ w, now, chat, ask, answering, terminalHint, onAnswer, onTerminal, composer, onBack, onMenu, onTabs, onFiles }: {
  w: Words; now: number; chat: ChatView; ask: Ask | null; answering: boolean; terminalHint: boolean;
  onAnswer: OnAnswer; onTerminal: () => void; composer: ReactNode;
  onBack: () => void; onMenu?: () => void; onTabs?: () => void; onFiles: (files: PhoneTurn['files']) => void;
}) {
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const atEnd = useRef(true);
  const [all, setAll] = useState(false);
  const turns = all ? chat.turns : chat.turns.slice(-8);
  return (
    <Page bottom>
      <SessionTop w={w} title={chat.title} note={chat.note} agent={chat.agent} manager={chat.manager} tabs={chat.tabs} onBack={onBack} onMenu={onMenu} onTabs={onTabs} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView
          ref={list} style={{ flex: 1 }} keyboardShouldPersistTaps="handled" scrollEventThrottle={100}
          onScroll={({ nativeEvent: e }) => { atEnd.current = e.contentOffset.y + e.layoutMeasurement.height > e.contentSize.height - 80; }}
          onContentSizeChange={() => { if (atEnd.current) list.current?.scrollToEnd({ animated: false }); }}
          onLayout={() => { if (atEnd.current) list.current?.scrollToEnd({ animated: false }); }}
          contentContainerStyle={{ flexGrow: 1, justifyContent: 'flex-end', paddingTop: 8, paddingHorizontal: 16, paddingBottom: 20, gap: 18 }}
        >
          {turns.length < chat.turns.length
            ? <Button kind="line" label={w.earlier} onPress={() => { atEnd.current = false; setAll(true); }} />
            : chat.cut ? <T look="sm" muted style={{ textAlign: 'center' }}>{w.cut}</T> : null}
          {chat.hello ? (
            <View style={{ flex: 1, justifyContent: 'center', gap: 8, paddingHorizontal: 8, paddingBottom: 40 }}>
              <T accessibilityRole="header" look="big">{chat.hello.title}</T><T muted>{chat.hello.text}</T>
            </View>
          ) : null}
          {chat.message && !chat.hello && !chat.turns.length && !chat.waiting.length ? <View style={{ flex: 1, justifyContent: 'center' }}><Empty text={chat.message} /></View> : null}
          {turns.map((turn, i) => (
            <Turn key={`${turn.started}:${chat.turns.length - turns.length + i}`} w={w} turn={turn} agent={chat.agent} bots={chat.bots} busy={chat.busy && i === turns.length - 1 && !chat.waiting.length} now={now} onFiles={onFiles} />
          ))}
          {chat.waiting.map((text, i) => <View key={`w${i}`} style={[s.mine, { opacity: 0.6 }]}><T style={{ lineHeight: 23 }}>{text}</T></View>)}
          {chat.error ? <T selectable look="sm" color={C.minus}>{chat.error}</T> : null}
        </ScrollView>
        {ask ? <AskCard key={ask.id} w={w} agent={chat.agent} ask={ask} busy={answering} onAnswer={onAnswer} /> : null}
        {!ask && terminalHint ? (
          <View style={s.ask}>
            <T look="sm">{w.waitsInTerminal}</T>
            <Button kind="soft" label={w.showTerminal} onPress={onTerminal} />
          </View>
        ) : null}
        {composer}
      </KeyboardAvoidingView>
    </Page>
  );
}

export function Composer({ w, hint, draft, onDraft, files, onRemoveFile, onAdd, agent, model, effort, onModel, dictating, interim, onDictate, onCall, sending, busy, onStop, onSend }: {
  w: Words; hint: string; draft: string; onDraft: (text: string) => void; files: string[]; onRemoveFile: (index: number) => void;
  /** Missing where a conversation takes no files or has no model to choose. */
  onAdd?: () => void; onModel?: () => void;
  agent: string; model: string; effort: string; dictating: boolean; interim: string; onDictate: () => void; onCall: () => void;
  sending: boolean;
  /** The agent works: with nothing written the button stops it. */
  busy: boolean; onStop: () => void; onSend: () => void;
}) {
  const full = !!draft || files.length > 0;
  return (
    <View style={[s.composer, { gap: 8 }]}>
      {files.length || onModel ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 7 }}>
          {files.map((name, i) => (
            <Pressable key={`${name}${i}`} accessibilityRole="button" accessibilityLabel={w.removeFile(name)} onPress={() => onRemoveFile(i)} style={s.chip}>
              <T look="sm" one style={{ maxWidth: 180 }}>{name}</T><Icon d={ICON.close} size={14} width={2} color={C.muted} />
            </Pressable>
          ))}
          {onModel ? (
            <Pressable accessibilityRole="button" accessibilityLabel={[w.model, model, effort].filter(Boolean).join(', ')} hitSlop={4} onPress={onModel} style={({ pressed }) => [s.chip, { flexShrink: 1, opacity: pressed ? 0.7 : 1 }]}>
              {agent ? <AgentIcon agent={agent} /> : null}
              <T look="sm" one style={{ flexShrink: 1 }}>{model || w.modelUnknown}</T>
              {effort ? <T look="sm" one muted>{effort}</T> : null}
              <Icon d={ICON.down} size={14} width={2} color={C.muted} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <View style={s.write}>
        <View style={[s.pill, s.write, { flex: 1, gap: 4 }]}>
          {onAdd ? <Round plain d={ICON.plus} label={w.addFile} onPress={onAdd} /> : null}
          <TextInput
            autoCorrect multiline value={dictating && interim ? `${draft} ${interim}`.trim() : draft} editable={!dictating} onChangeText={onDraft}
            accessibilityLabel={w.message} placeholder={hint} placeholderTextColor={C.muted} style={s.input}
          />
          <Round plain d={dictating ? ICON.stop : ICON.mic} width={1.8} label={dictating ? w.stopDictation : w.dictate} onPress={onDictate} />
        </View>
        {full || dictating
          ? <Action d={ICON.up} label={sending ? w.sending : w.send} disabled={sending || dictating || !full} onPress={onSend} />
          : busy ? <Action quiet d={ICON.stop} label={w.stopAgent} onPress={onStop} />
            : <Action d={ICON.phone} label={w.talk} onPress={onCall} />}
      </View>
    </View>
  );
}

const TERM_KEYS: [string, string][] = [['Escape', 'Esc'], ['Tab', 'Tab'], ['Ctrl', 'Ctrl'], ['Up', '↑'], ['Down', '↓'], ['Left', '←'], ['Right', '→']];

export function TerminalScreen({ w, title, note, tabs, text, error, loading, onKey, onRun, onBack, onMenu, onTabs, ask, agent, answering, onAnswer }: {
  w: Words; title: string; note: string; tabs: number; text: string; error: string; loading: boolean;
  /** A tmux key name: `Escape`, `Up`, `C-c`. */
  onKey: (key: string) => void;
  /** Resolves to false when it was not sent: the text stays. */
  onRun: (text: string) => Promise<boolean>;
  onBack: () => void; onMenu?: () => void; onTabs?: () => void;
  ask: Ask | null; agent: string; answering: boolean; onAnswer: OnAnswer;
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
  return (
    <Page bottom>
      <SessionTop w={w} title={title} note={note} tabs={tabs} onBack={onBack} onMenu={onMenu} onTabs={onTabs} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView
          ref={list} style={{ flex: 1, backgroundColor: C.terminal }} contentContainerStyle={{ paddingVertical: 14, paddingHorizontal: 16 }} scrollEventThrottle={100}
          onScroll={({ nativeEvent: e }) => { atEnd.current = e.contentOffset.y + e.layoutMeasurement.height > e.contentSize.height - 60; }}
          onContentSizeChange={() => { if (atEnd.current) list.current?.scrollToEnd({ animated: false }); }}
          onLayout={() => { if (atEnd.current) list.current?.scrollToEnd({ animated: false }); }}
        >
          <T selectable mono look="xs" color="#D4D4D8" style={{ lineHeight: 20 }}>{text.trimEnd() || error || (loading ? w.loading : w.noOutput)}</T>
        </ScrollView>
        {ask ? <View style={{ paddingTop: 10 }}><AskCard key={ask.id} w={w} agent={agent} ask={ask} busy={answering} onAnswer={onAnswer} /></View> : null}
        <View style={{ flexDirection: 'row', gap: 6, paddingTop: 10, paddingHorizontal: 12, paddingBottom: 2 }}>
          {TERM_KEYS.map(([key, name]) => (
            <KeyButton key={key} name={name} label={w.keys[key]} on={key === 'Ctrl' ? ctrl : undefined} onPress={() => (key === 'Ctrl' ? setCtrl(!ctrl) : onKey(key))} />
          ))}
        </View>
        <View style={s.composer}>
          <View style={[s.pill, { flexDirection: 'row', alignItems: 'center', gap: 7 }]}>
            <TextInput
              value={line} onChangeText={change} onSubmitEditing={() => { void run(); }} submitBehavior="submit" autoCapitalize="none" autoCorrect={false}
              accessibilityLabel={w.commandLabel} placeholder={w.command} placeholderTextColor={C.muted} style={s.command1}
            />
            <Round light d={ICON.up} label={w.run} disabled={busy} onPress={() => { void run(); }} />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Page>
  );
}

export function KeyButton({ name, label, on, onPress, onPressIn, onPressOut, min = 44 }: {
  name: string; label: string; on?: boolean; onPress?: () => void; onPressIn?: () => void; onPressOut?: () => void; min?: number;
}) {
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={on === undefined ? undefined : { selected: on }}
      onPress={onPress} onPressIn={onPressIn} onPressOut={onPressOut}
      style={({ pressed }) => [s.key, { minHeight: min }, on ? { backgroundColor: C.brand } : pressed ? { backgroundColor: C.off } : null]}
    >
      <T look="sm" color={on ? C.ink : C.text} style={MEDIUM}>{name}</T>
    </Pressable>
  );
}

export function ChangesScreen({ w, files, onBack }: { w: Words; files: PhoneTurn['files']; onBack: () => void }) {
  const [open, setOpen] = useState<string | null>(files.length === 1 ? files[0].path : null);
  const list = allFiles([{ user: '', started: 0, ended: 0, blocks: [], files }]);
  return (
    <Page bottom>
      <Top title={w.fileChanges} onBack={onBack} backLabel={w.back} />
      <ScrollView style={{ flex: 1 }}>
        {list.length ? null : <Empty text={w.noChanges} />}
        {list.map((f) => (
          <View key={f.path}>
            <Row
              title={folderName(f.path)} note={f.path} label={`${f.path}, +${f.added} −${f.removed}`} onPress={() => setOpen(open === f.path ? null : f.path)}
              right={<View style={{ flexDirection: 'row', gap: 8 }}><T mono look="sm" color={C.done}>{`+${f.added}`}</T><T mono look="sm" color={C.minus}>{`−${f.removed}`}</T></View>}
            />
            {open === f.path ? (
              <ScrollView horizontal style={{ backgroundColor: C.terminal }} contentContainerStyle={{ paddingVertical: 10 }}>
                <View>
                  {f.lines.map((l, i) => (
                    <T
                      key={i} mono style={{ fontSize: 13, lineHeight: 20, paddingHorizontal: 16, backgroundColor: l.startsWith('+') ? 'rgba(140,203,168,0.10)' : l.startsWith('-') ? 'rgba(229,154,146,0.10)' : undefined }}
                      color={l.startsWith('+') ? C.done : l.startsWith('-') ? C.minus : C.muted}
                    >{l || ' '}</T>
                  ))}
                </View>
              </ScrollView>
            ) : null}
          </View>
        ))}
      </ScrollView>
    </Page>
  );
}

const s = StyleSheet.create({
  title: { flex: 1, minWidth: 0, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  tabs: { width: 24, height: 24, borderRadius: 7, borderWidth: 2, borderColor: C.text, alignItems: 'center' },
  mine: { alignSelf: 'flex-end', maxWidth: '82%', paddingVertical: 10, paddingHorizontal: 16, borderRadius: 20, borderBottomRightRadius: 6, backgroundColor: C.mine },
  speaker: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: C.raised },
  fold: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 44, marginVertical: -10, paddingLeft: 6 },
  steps: { gap: 10, paddingTop: 10, paddingBottom: 4, paddingLeft: 10 },
  axis: { position: 'absolute', left: 13, top: 0, bottom: 14, width: 2, borderRadius: 1, backgroundColor: C.edge },
  step: { width: 8, height: 8, borderRadius: 4, marginTop: 6, backgroundColor: C.brand },
  peer: { gap: 6, backgroundColor: C.card, borderRadius: 18, paddingVertical: 10, paddingHorizontal: 14 },
  files: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: C.card, borderRadius: 18, paddingVertical: 10, paddingHorizontal: 14 },
  ask: { marginHorizontal: 16, marginBottom: 4, borderRadius: 22, backgroundColor: C.raised, borderWidth: 1, borderColor: 'rgba(240,180,91,0.5)', padding: 14, gap: 12 },
  option: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 14, borderWidth: 1, borderColor: C.edge, paddingVertical: 10, paddingHorizontal: 14 },
  own: { minHeight: 44, borderRadius: 14, backgroundColor: C.card, color: C.text, fontFamily: FONTS.sans, fontSize: 15, paddingHorizontal: 14, paddingVertical: 10 },
  command: { maxHeight: 190, backgroundColor: C.card, borderRadius: 10, flexGrow: 0 },
  composer: { paddingTop: 6, paddingHorizontal: 16, paddingBottom: 12 },
  pill: { borderWidth: 1, borderColor: C.edge, backgroundColor: C.field, borderRadius: 27, padding: 7 },
  write: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: { flex: 1, minHeight: 38, maxHeight: 150, paddingHorizontal: 8, paddingTop: 8, paddingBottom: 8, color: C.text, fontFamily: FONTS.sans, fontSize: 16, textAlignVertical: 'top' },
  command1: { flex: 1, height: 38, paddingVertical: 0, paddingHorizontal: 12, color: C.text, fontFamily: FONTS.mono, fontSize: 15 },
  chip: { height: 36, borderRadius: 18, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: C.round },
  key: { flex: 1, borderRadius: 12, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' },
});
