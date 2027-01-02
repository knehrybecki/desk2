import { memo, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Keyboard as Keys, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import type { PhoneBot, PhoneTurn } from '@desk2/protocol';
import { AskCard, type Ask, type OnAnswer } from './AskCard';
import { BotFace } from './BotFace';
import { Act, CopyAct, Fade, Kard, Meter, Minus, NARROW, NUMBERS, Pair, Plus, Tap, TOUCH, Txt } from './chatKit';
import { apart, clock, doingNow, failures, planStep, stepsOf, tracesOf, whenBack, type Limit, type Trace } from './chatLogic';
import { ChangesSheet, StepsSheet } from './ChatSheets';
import { ReportAct } from './Composer';
import { agentName, changes, folderName, lasted } from './logic';
import { MadePicture, type PictureActs } from './MadePicture';
import { Markdown, type Pictures } from './Markdown';
import { MotionEnter, MotionPulse, motionTokens, useChatMotion } from './motion';
import type { OnDemand } from './pictures';
import { PictureView, type Seen } from './PictureView';
import { answerOf } from './reportText';
import { AgentIcon, C, Icon, ICON, Keyboard, Page, Spinner, STRONG, themed, T } from './ui';
import type { Words } from './words';

type OnCopy = (text: string) => Promise<boolean>;

export interface ChatView {
  agent: string; title: string;
  /** The bot that answers here. */
  bot?: PhoneBot;
  /** A sign other than the one of the agent. */
  d?: string;
  turns: PhoneTurn[]; busy: boolean; cut: boolean;
  /** Where it began: the project and its branch. `began`: the whole line, when it says something else. */
  from?: string; began?: string; model: string; effort: string;
  /** Shown instead of an empty conversation. */
  message: string | null;
  /** The same, for a conversation that has not begun. */
  hello?: { title: string; text: string };
  /** What went wrong with the last answer. `limit`: the account has nothing left. */
  error?: string | null; limit?: Limit | null;
  /** Written here, not yet in the transcript of the agent. */
  waiting: string[];
  /** Answered here to the requests of the agent. */
  traces: Trace[];
}

/** Whose conversation it is. What it does now stands at the bottom, where the finger is. */
function ChatTop({ w, title, computer, bot, busy, onBack, onMenu, onTabs }: { w: Words; title: string; computer?: string; bot?: PhoneBot; busy: boolean; onBack: () => void; onMenu?: () => void; onTabs: () => void }) {
  return (
    <View style={s.top}>
      <Tap d={ICON.back} label={w.backToSessions} color={C.text} onPress={onBack} />
      <Pressable accessibilityRole="button" accessibilityLabel={[title, computer].filter(Boolean).join(', ')} accessibilityHint={w.conv.switchTo} onPress={onTabs} style={s.title}>
        {bot ? <BotFace bot={bot} row busy={busy} /> : null}
        {computer ? (
          <View style={{ flexShrink: 1, minWidth: 0 }}>
            <Txt strong one>{title}</Txt>
            <T look="xs" one muted maxFontSizeMultiplier={1.2}>{computer}</T>
          </View>
        ) : <Txt strong one style={{ flexShrink: 1 }}>{title}</Txt>}
        <Icon d={ICON.down} size={16} color={C.muted} />
      </Pressable>
      {onMenu ? <Tap d={ICON.more} label={w.more} color={C.text} onPress={onMenu} /> : <View style={{ width: TOUCH }} />}
    </View>
  );
}

/** What the user wrote. A tap shows when. */
function Mine({ text, time, faded, fresh = false }: { text: string; time?: string; faded?: boolean; fresh?: boolean }) {
  const [open, setOpen] = useState(false);
  const motion = useChatMotion();
  // Lock wrapper presence at mount so backgrounding/reduced motion never swaps MotionEnter <-> Pressable.
  const [enteredFresh] = useState(() => fresh && motion);
  const said = useMemo(() => apart(text), [text]);
  const bubble = (
    <Pressable accessibilityRole={time ? 'button' : 'text'} accessibilityLabel={[text, open && time].filter(Boolean).join(', ')} disabled={!time} onPress={() => setOpen(!open)} style={[s.mine, faded && { opacity: 0.6 }]}>
      {said.quote ? <View style={s.quoted}><Txt size="sm" color={C.text} numberOfLines={3}>{said.quote}</Txt></View> : null}
      {/* On Android a text that can be selected takes the tap for itself: first the tap, then the selection. */}
      {said.text ? <Txt selectable={open || !time}>{said.text}</Txt> : null}
      {open && time ? <Txt size="xs" style={[NUMBERS, { alignSelf: 'flex-end' }]}>{time}</Txt> : null}
    </Pressable>
  );
  return enteredFresh ? <MotionEnter active={motion} fromY={16} fromScale={0.96} duration={motionTokens().enter}>{bubble}</MotionEnter> : bubble;
}

/** One quiet line above an answer: who, how many steps and how long. The rest is one tap away. */
function Quiet({ w, turn, agent, bot, model, busy, onSteps }: { w: Words; turn: PhoneTurn; agent: string; bot?: PhoneBot; model: string; busy: boolean; onSteps: () => void }) {
  const steps = stepsOf(turn);
  const wrong = failures(steps);
  // The card at the bottom counts the time of the one that still works.
  const time = !busy && turn.ended > turn.started ? lasted(turn.ended - turn.started, w) : '';
  // Without steps there is nothing to open, so the model is told here.
  const text = [turn.by, steps.length ? w.stepCount(steps.length) : '', time, steps.length || !time ? '' : model].filter(Boolean).join(', ');
  if (!text) return null;
  return (
    <Pressable
      accessibilityRole={steps.length ? 'button' : 'text'} accessibilityLabel={[text, wrong ? w.conv.errors(wrong) : '', steps.length ? w.conv.steps : ''].filter(Boolean).join(', ')}
      disabled={!steps.length} onPress={onSteps} style={({ pressed }) => [s.quiet, pressed && { opacity: 0.7 }]}
    >
      {bot ? <View style={{ width: 20, height: 20, transform: [{ scale: 20 / 28 }], alignItems: 'center', justifyContent: 'center' }}><BotFace bot={bot} small /></View> : agent ? <AgentIcon agent={agent} size={20} /> : null}
      <Txt size="sm" muted one style={[NUMBERS, { flexShrink: 1 }]}>{text}</Txt>
      {wrong ? <Txt size="sm" color={C.minus} style={NUMBERS}>{w.conv.errors(wrong)}</Txt> : null}
      {steps.length ? <Icon d={ICON.right} size={16} color={C.muted} /> : null}
    </Pressable>
  );
}

/** What was written and answered, in the order in which it came. */
const Turn = memo(function Turn({ w, turn, agent, bot, model, busy, fresh = false, stale = false, onSteps, onCopy, onSendCard, pictures, acts }: {
  w: Words; turn: PhoneTurn; agent: string; bot?: PhoneBot; model: string; busy: boolean; fresh?: boolean; stale?: boolean; onSteps: (turn: PhoneTurn) => void; onCopy: OnCopy; onSendCard?: (text: string) => void; pictures?: Pictures; acts?: PictureActs;
}) {
  let lastText = -1;
  if (busy) {
    for (let i = turn.blocks.length - 1; i >= 0; i--) {
      if (turn.blocks[i]?.kind === 'text') { lastText = i; break; }
    }
  }
  return (
    <>
      {turn.user ? <Mine text={turn.user} time={turn.started ? clock(turn.started) : undefined} fresh={fresh} /> : null}
      {turn.blocks.length || turn.files.length ? <Quiet w={w} turn={turn} agent={turn.by ? '' : agent} bot={turn.by ? undefined : bot} model={model} busy={busy} onSteps={() => onSteps(turn)} /> : null}
      {turn.blocks.map((b, i) => (b.kind === 'text' ? <Markdown key={i} w={w} text={b.text} onCopy={onCopy} pictures={pictures} streaming={busy && i === lastText} stale={stale} onSendCard={onSendCard} /> : b.kind === 'peer' ? (
        <View key={i} style={s.peer}>
          <Txt size="xs" muted style={STRONG}>{b.sent ? w.sentTo(b.who) : w.gotFrom(b.who)}</Txt>
          <Markdown w={w} text={b.text} onCopy={onCopy} pictures={pictures} />
        </View>
      ) : b.kind === 'picture' ? <MadePicture key={i} w={w} block={b} pictures={pictures} acts={acts} /> : null))}
    </>
  );
});

/** Under an answer: what changed in the files, and what can be done with the answer. */
function TurnEnd({ w, turn, reported, fresh = false, onReport, onChanges, onCopy, onQuote }: { w: Words; turn: PhoneTurn; reported: boolean; fresh?: boolean; onReport: () => void; onChanges: () => void; onCopy: OnCopy; onQuote?: (text: string) => void }) {
  const motion = useChatMotion();
  const animate = fresh && motion;
  const tokens = motionTokens();
  const sum = changes(turn.files);
  const said = answerOf(turn);
  return (
    <>
      {sum ? (
        <MotionEnter active={animate} fromY={10} duration={tokens.enter}>
          <Kard
            d={ICON.check} tone="done" title={w.conv.changed(sum.count)} footer={<Act kind="main" label={w.conv.seeChanges} onPress={onChanges} />}
            note={(
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8 }}>
                <Txt size="sm" muted numberOfLines={2} style={{ flexShrink: 1 }}>{[...new Set(turn.files.map((f) => folderName(f.path)))].join(', ')}</Txt><Plus n={sum.added} animate={animate} /><Minus n={sum.removed} animate={animate} />
              </View>
            )}
          />
        </MotionEnter>
      ) : null}
      {/* An answer that came at once has no time of work, but it can be reported too. */}
      {said && turn.ended > 0 ? (
        <MotionEnter active={animate} fromY={4} duration={tokens.base}>
          <View style={s.acts}>
            <CopyAct icon label={w.copy} done={w.copied} text={said} onCopy={onCopy} />
            {onQuote ? <Act kind="text" d={ICON.enter} label={w.conv.quote} onPress={() => onQuote(said)} /> : null}
            <ReportAct w={w} done={reported} onPress={onReport} />
          </View>
        </MotionEnter>
      ) : null}
    </>
  );
}

function PlanRow({ w, text, status }: { w: Words; text: string; status: 'pending' | 'running' | 'done' | 'failed' }) {
  const motion = useChatMotion();
  const prevStatusRef = useRef(status);
  const doneEnteredRef = useRef(false);
  if (prevStatusRef.current === 'running' && status === 'done' && motion) doneEnteredRef.current = true;
  if (status !== 'done') doneEnteredRef.current = false;
  prevStatusRef.current = status;
  const on = status === 'running';
  const mark = on
    ? <Spinner size={20} color={C.done} />
    : <Icon d={status === 'done' ? ICON.check : status === 'failed' ? ICON.close : ICON.clock} color={status === 'done' ? C.done : status === 'failed' ? C.minusText : C.muted} />;
  return (
    <View accessible accessibilityLabel={`${text}, ${w.conv.planStates[status]}`} style={{ flexDirection: 'row', gap: 12 }}>
      {doneEnteredRef.current ? <MotionEnter active={motion} fromY={0} fromScale={0.75} duration={motionTokens().base}>{mark}</MotionEnter> : mark}
      <Txt size="sm" muted={!on} strong={on} style={{ flex: 1 }}>{text}</Txt>
    </View>
  );
}

/** One line for each step of the plan; more than these do not fit beside each other. */
const BARS = 12;

/**
 * What the agent does now and since when. It never hides while a message is being written, so the work can always be stopped.
 * With a plan a tap shows its steps and the sub-agents; without one, what has been done so far.
 */
function Work({ w, turn, now, typing, fresh = false, onSteps, onStop }: { w: Words; turn?: PhoneTurn; now: number; typing: boolean; fresh?: boolean; onSteps: () => void; onStop?: () => void }) {
  const motion = useChatMotion();
  const tokens = motionTokens();
  const { width, height, fontScale } = useWindowDimensions();
  const [wanted, setWanted] = useState(false);
  // Very large letters on a small phone: "Stop" goes under the text, so the text is not cut.
  const under = !typing && width < 256 * fontScale;
  const steps = turn ? stepsOf(turn).length : 0;
  const [plan, helpers] = [turn?.plan ?? [], turn?.helpers ?? []];
  const at = planStep(plan);
  const more = plan.length + helpers.length > 0;
  const open = more && wanted && !typing;
  const note = turn ? [turn.started ? lasted(now - turn.started, w) : '', at ? w.conv.planStep(at, plan.length) : steps ? w.stepCount(steps) : ''].filter(Boolean).join(', ') : '';
  const title = doingNow(turn, w);
  const press = () => {
    if (!more) return onSteps();
    // The keyboard takes the place of the plan.
    if (typing) Keys.dismiss();
    setWanted(!open);
  };
  return (
    <MotionEnter active={fresh && motion} fromY={10} duration={tokens.enter}>
    <View style={s.work}>
      <View style={[s.workTop, under && { flexDirection: 'column', alignItems: 'flex-start' }]}>
        <Pressable
          accessibilityRole={more || steps ? 'button' : 'text'} accessibilityLabel={[title, note, more ? w.conv.plan : steps ? w.conv.steps : ''].filter(Boolean).join(', ')} accessibilityState={more ? { expanded: open } : undefined}
          disabled={!more && !steps} onPress={press} style={[s.workText, under ? { alignSelf: 'stretch' } : { flex: 1 }]}
        >
          <Spinner size={24} color={C.done} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <MotionPulse active={motion}><Txt strong one>{title}</Txt></MotionPulse>
            {note ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Txt size="sm" muted one style={[NUMBERS, { flexShrink: 1 }]}>{note}</Txt>
                {more || steps ? <Icon d={open ? ICON.down : ICON.right} size={16} color={C.muted} /> : null}
              </View>
            ) : null}
          </View>
        </Pressable>
        {!onStop ? null : typing && fontScale > 1.2 && width < NARROW ? <Tap tone d={ICON.stop} size={16} label={w.stopAgent} onPress={onStop} /> : <Act label={w.conv.stop} say={w.stopAgent} onPress={onStop} />}
      </View>
      {!at || typing ? null : plan.length > BARS ? <Meter live percent={((at - 0.5) / plan.length) * 100} style={{ width: '100%' }} /> : (
        <View style={{ flexDirection: 'row', gap: 4, paddingHorizontal: 4 }}>
          {plan.map((p, i) => <Meter live key={i} percent={p.status === 'done' ? 100 : p.status === 'running' ? 50 : 0} style={{ flex: 1 }} />)}
        </View>
      )}
      {open ? (
        <MotionEnter active={motion} fromY={-4} duration={tokens.base}>
          <ScrollView nestedScrollEnabled style={{ maxHeight: Math.min(264, height * 0.33), flexGrow: 0 }} contentContainerStyle={{ gap: 8, paddingHorizontal: 4, paddingBottom: 4 }}>
            {plan.map((p, i) => <PlanRow key={i} w={w} text={p.text} status={p.status} />)}
            {helpers.length ? <Txt size="xs" muted accessibilityRole="header" style={{ marginTop: plan.length ? 8 : 0 }}>{w.conv.helpers}</Txt> : null}
            {helpers.map((h) => <PlanRow key={h.id} w={w} text={h.task || h.name} status={h.status} />)}
          </ScrollView>
        </MotionEnter>
      ) : null}
    </View>
    </MotionEnter>
  );
}

function LimitCard({ w, locale, now, limit, onRetry, onModel }: { w: Words; locale: string; now: number; limit: Limit; onRetry: () => void; onModel?: () => void }) {
  const who = agentName(limit.agent, w);
  const left = limit.until && limit.until > now ? lasted(Math.ceil((limit.until - now) / 60_000) * 60_000, w) : '';
  return (
    <Kard
      d={ICON.clock} tone="waiting" title={left ? w.conv.limitBack(who, whenBack(limit.until!, now, w, locale)) : w.conv.limit(who)} note={left ? w.conv.limitNote(left) : w.conv.limitStays}
      footer={onModel ? <Pair side={{ label: w.conv.retry, onPress: onRetry }} main={{ label: w.conv.otherModel, onPress: onModel }} /> : <Act kind="main" label={w.conv.retry} onPress={onRetry} />}
    >
      {limit.windows.length ? (
        <View style={{ flexDirection: 'row', gap: 16, paddingHorizontal: 4 }}>
          {limit.windows.slice(0, 2).map((v) => {
            const used = Math.min(100, Math.round(v.usedPercent));
            return (
              <View key={v.label} accessible style={{ flex: 1, gap: 4 }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 4 }}>
                  <Txt size="sm">{v.label === '5h' ? w.hours5 : v.label === '7d' ? w.week : v.label}</Txt><Txt size="sm" strong style={NUMBERS}>{`${used}%`}</Txt>
                </View>
                <Meter percent={used} full={used >= 99} style={{ width: '100%' }} />
              </View>
            );
          })}
        </View>
      ) : null}
    </Kard>
  );
}

function useTyping(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const subs = [Keys.addListener('keyboardDidShow', () => setOn(true)), Keys.addListener('keyboardDidHide', () => setOn(false))];
    return () => subs.forEach((sub) => sub.remove());
  }, []);
  return on;
}

/** Android keeps it until the list has its height and stops at the end. iOS would show the empty room below. */
const FROM_END = Platform.OS === 'android' ? { x: 0, y: 1_000_000 } : undefined;

export function ChatScreen({ computer, strip, w, locale, now, chat, run, made, ask, answering, terminalHint, onAnswer, onTerminal, onStarter, composer, queue, offlineItems, offlineBanner, reported, load, onReport, onCopy, onQuote, onAnother, onStop, onRetry, onModel, onBack, onMenu, onTabs }: {
  /** Where a message goes, once the phone has more than one computer. */
  computer?: string;
  /** Another computer asks for something. */
  strip?: ReactNode;
  w: Words; locale: string; now: number; chat: ChatView; ask: Ask | null; answering: boolean; terminalHint: boolean;
  /** Missing where there is no computer to ask. */
  load?: OnDemand;
  /** The last run of the bot of this conversation, shown where it happened. */
  run?: { at: number; card: ReactNode };
  /** Mockups of this conversation that wait for a decision, under the last answer. */
  made?: ReactNode;
  onAnswer: OnAnswer; onTerminal: () => void; composer: ReactNode;
  /** What waits to be sent, above the field. */
  queue?: ReactNode;
  /** Messages persisted in the phone's offline queue for this conversation. */
  offlineItems?: ReactNode;
  /** Compact offline connection strip / safety notice shown above the composer. */
  offlineBanner?: ReactNode;
  /** One of the ready beginnings. */
  onStarter: (text: string) => void;
  /** Answers that were reported, by when they began. `model`: only known of the last one. */
  reported: (started: number) => boolean; onReport: (turn: PhoneTurn, model: string) => void;
  /** Resolves to whether it is in the clipboard. */
  onCopy: OnCopy;
  /** Missing where nothing can be written. */
  onQuote?: (answer: string) => void;
  /** The user wants another picture in place of the one with this name. */
  onAnother?: (name: string) => void;
  /** Missing where nothing can stop it. */
  onStop?: () => void; onRetry: () => void; onModel?: () => void;
  onBack: () => void; onMenu?: () => void; onTabs: () => void;
}) {
  const motion = useChatMotion();
  const tokens = motionTokens();
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const atEnd = useRef(true);
  // A request is read from its beginning, also when what stood here before was scrolled.
  const cards = useRef<ComponentRef<typeof ScrollView>>(null);
  useEffect(() => { if (ask?.id) cards.current?.scrollTo({ y: 0, animated: false }); }, [ask?.id]);
  // Track human gestures, upward non-drag scrolls (iOS status-bar tap), and missed momentum-end events.
  const dragging = useRef(false);
  const momentum = useRef(false);
  const glidingDown = useRef(false);
  const lastScroll = useRef<{ y: number; contentH: number } | null>(null);
  const momentumTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(momentumTimer.current), []);
  // Snapshot what was already in this conversation on mount so opening an old thread never replays entrances.
  const seenRef = useRef<{ turns: Set<number>; traces: Set<number>; waiting: number; busy: boolean } | null>(null);
  if (!seenRef.current) {
    seenRef.current = {
      turns: new Set(chat.turns.map((t) => t.started)),
      traces: new Set(chat.traces.map((t) => t.at)),
      waiting: chat.waiting.length,
      busy: chat.busy,
    };
  }
  const [away, setAway] = useState(false);
  const [all, setAll] = useState(false);
  /** Of the turn that began then: it still changes while the sheet is open. */
  const [sheet, setSheet] = useState<{ k: 'steps' | 'changes'; started: number } | null>(null);
  const typing = useTyping();
  // The same functions every time, so an answer that did not change is not drawn again each second.
  const live = useRef({ onCopy, load, onAnother });
  live.current = { onCopy, load, onAnother };
  const [seen, setSeen] = useState<Seen | null>(null);
  const canPicture = !!load?.picture;
  const pictures = useMemo<Pictures | undefined>(() => (canPicture ? { read: (path) => live.current.load!.picture!(path), onOpen: setSeen } : undefined), [canPicture]);
  const [canSave, canAsk] = [!!load?.save, !!onAnother];
  const acts = useMemo<PictureActs>(() => ({
    save: canSave ? (id) => live.current.load!.save!(id) : undefined, another: canAsk ? (name) => live.current.onAnother!(name) : undefined,
  }), [canSave, canAsk]);
  const copy = useMemo<OnCopy>(() => (text) => live.current.onCopy(text), []);
  const steps = useMemo(() => (turn: PhoneTurn) => setSheet({ k: 'steps', started: turn.started }), []);

  const turns = all ? chat.turns : chat.turns.slice(-8);
  const last = turns[turns.length - 1] as PhoneTurn | undefined;
  const opened = sheet ? chat.turns.find((t) => t.started === sheet.started) : undefined;
  const readScroll = (e?: { contentSize?: { height: number }; contentOffset?: { y: number }; layoutMeasurement?: { height: number } }) => {
    if (!e?.contentSize || !e.contentOffset || !e.layoutMeasurement) return;
    const below = e.contentSize.height - e.contentOffset.y - e.layoutMeasurement.height;
    atEnd.current = below < 80;
    setAway(below > 240);
  };
  // Always follow without animation (initial load, tab return, growing reply); only tapping "To the bottom" animates.
  const toEnd = (_w?: number, contentH?: number) => {
    if (typeof contentH === 'number' && contentH > 0) {
      lastScroll.current = { y: lastScroll.current?.y ?? 0, contentH };
    }
    if (atEnd.current && !dragging.current && !momentum.current) list.current?.scrollToEnd({ animated: false });
  };
  const clearMomentumTimer = () => {
    clearTimeout(momentumTimer.current);
    momentumTimer.current = undefined;
  };
  const armMomentumSettle = () => {
    clearMomentumTimer();
    momentumTimer.current = setTimeout(() => {
      momentumTimer.current = undefined;
      if (!momentum.current) return;
      momentum.current = false;
      if (atEnd.current && !dragging.current) list.current?.scrollToEnd({ animated: false });
    }, 250);
  };
  const none = !chat.turns.length && !chat.waiting.length;
  const working = chat.busy && !ask;
  const current = chat.waiting.length ? undefined : last;
  // The turn that the run stands above; after all of them when it is the newest.
  const later = run ? turns.findIndex((turn) => turn.started > run.at) : -1;
  return (
    <Page bottom color={C.p0} edge={C.p0}>
      <ChatTop w={w} title={chat.title} computer={computer} bot={chat.bot} busy={chat.busy} onBack={onBack} onMenu={onMenu} onTabs={onTabs} />
      {strip}
      <Keyboard>
        <View style={{ flex: 1 }}>
          <Fade height={16} style={{ top: 0 }} />
          <ScrollView
            // `toEnd` waits for JS, which draws the whole conversation just then: for up to a few seconds its beginning was seen.
            key={none ? 'none' : 'turns'} contentOffset={FROM_END}
            ref={list} style={{ flex: 1 }} keyboardShouldPersistTaps="handled" scrollEventThrottle={100}
            onScrollBeginDrag={() => { dragging.current = true; glidingDown.current = false; clearMomentumTimer(); }}
            onScrollEndDrag={({ nativeEvent: e }) => { readScroll(e); dragging.current = false; }}
            onMomentumScrollBegin={() => { momentum.current = true; glidingDown.current = false; armMomentumSettle(); }}
            onMomentumScrollEnd={({ nativeEvent: e }) => { clearMomentumTimer(); readScroll(e); momentum.current = false; }}
            onScroll={({ nativeEvent: e }) => {
              if (!e?.contentSize || !e.contentOffset || !e.layoutMeasurement) return;
              const below = e.contentSize.height - e.contentOffset.y - e.layoutMeasurement.height;
              if (dragging.current || momentum.current) {
                if (momentum.current) armMomentumSettle();
                readScroll(e);
              } else if (glidingDown.current) {
                if (below < 80) glidingDown.current = false;
              } else {
                // Detect non-drag upward jumps (e.g. iOS status-bar tap -> scrollsToTop) while ignoring bottom growth.
                const prev = lastScroll.current;
                const contentGrew = prev !== null && e.contentSize.height > prev.contentH + 1;
                const movedUp = prev !== null && e.contentOffset.y < prev.y - 20;
                const hitTop = e.contentOffset.y <= 2 && below >= 80 && !contentGrew;
                if ((movedUp || hitTop) && below >= 80 && !contentGrew) readScroll(e);
              }
              lastScroll.current = { y: e.contentOffset.y, contentH: e.contentSize.height };
            }}
            onContentSizeChange={toEnd} onLayout={() => toEnd()} contentContainerStyle={s.list}
          >
            {turns.length < chat.turns.length ? <Act label={w.earlier} style={{ alignSelf: 'center' }} onPress={() => { atEnd.current = false; setAll(true); }} />
              : chat.cut ? <Txt size="xs" muted style={{ textAlign: 'center' }}>{w.cut}</Txt>
                : (chat.began || chat.from) && chat.turns.length ? <Txt size="xs" muted style={{ textAlign: 'center' }}>{chat.began ?? w.startedIn(chat.from ?? '')}</Txt> : null}
            {none && chat.hello && !run ? (
              <View>
                <Txt size="xl" strong accessibilityRole="header">{chat.hello.title}</Txt>
                {chat.hello.text ? <Txt muted style={{ marginTop: 8 }}>{chat.hello.text}</Txt> : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 24 }}>{w.starters.map((text) => <Act key={text} label={text} onPress={() => onStarter(text)} />)}</View>
              </View>
            ) : none && !run && chat.message ? <Txt muted>{chat.message}</Txt> : null}
            {turns.map((turn, i) => {
              const end = turn === last;
              const model = end ? chat.model : '';
              const busy = chat.busy && end && !chat.waiting.length;
              const freshTurn = !seenRef.current!.turns.has(turn.started);
              return (
                <View key={`${turn.started}:${chat.turns.length - turns.length + i}`} style={{ gap: 16 }}>
                  {i === later ? run?.card : null}
                  <Turn w={w} turn={turn} agent={chat.agent} bot={chat.bot} model={model} busy={busy} fresh={freshTurn} stale={!end} onSteps={steps} onCopy={copy} onSendCard={onQuote} pictures={pictures} acts={acts} />
                  {tracesOf(chat.traces, turns, i).map((t) => (
                    <MotionEnter key={t.at} active={motion && !seenRef.current!.traces.has(t.at)} fromY={4} duration={tokens.base}>
                      <View style={{ flexDirection: 'row', gap: 8 }}>
                        <Icon d={t.allow ? ICON.check : ICON.close} color={C.muted} />
                        <Txt size="sm" muted numberOfLines={2} style={[NUMBERS, { flex: 1 }]}>{(t.allow ? w.conv.allowedAt : w.conv.rejectedAt)(clock(t.at), t.what)}</Txt>
                      </View>
                    </MotionEnter>
                  ))}
                  {end ? made : null}
                  {busy ? null : <TurnEnd w={w} turn={turn} reported={reported(turn.started)} fresh={freshTurn || (end && seenRef.current!.busy)} onReport={() => onReport(turn, model)} onChanges={() => setSheet({ k: 'changes', started: turn.started })} onCopy={copy} onQuote={onQuote} />}
                </View>
              );
            })}
            {later === -1 ? run?.card : null}
            {chat.waiting.map((text, i) => <Mine key={`w${i}`} faded text={text} fresh={i >= seenRef.current!.waiting} />)}
            {offlineItems}
            {chat.error && !chat.limit ? <Txt selectable size="sm" color={C.minusText}>{chat.error}</Txt> : null}
          </ScrollView>
          {away ? (
            <MotionEnter active={motion} fromY={10} duration={tokens.base} style={s.toEnd}>
              <Tap
                tone d={ICON.down} label={w.conv.toEnd}
                onPress={() => {
                  clearMomentumTimer();
                  dragging.current = false;
                  momentum.current = false;
                  glidingDown.current = motion;
                  atEnd.current = true;
                  setAway(false);
                  list.current?.scrollToEnd({ animated: motion });
                }}
              />
            </MotionEnter>
          ) : null}
        </View>
        <View style={s.dock}>
          <Fade up height={24} style={{ bottom: '100%' }} />
          {/* With the keyboard on a small phone these do not all fit: they scroll, and the field with "send" stays. */}
          {ask || terminalHint || working || chat.limit || queue ? (
            <ScrollView ref={cards} nestedScrollEnabled keyboardShouldPersistTaps="handled" style={s.cards} contentContainerStyle={{ gap: 8 }}>
              {ask ? <AskCard key={ask.id} w={w} agent={chat.agent} ask={ask} busy={answering} onAnswer={onAnswer} /> : null}
              {!ask && terminalHint ? <Kard d={ICON.terminal} tone="waiting" title={w.isWaiting} note={w.waitsInTerminal} footer={<Act kind="main" label={w.showTerminal} onPress={onTerminal} />} /> : null}
              {working ? <Work w={w} turn={current} now={now} typing={typing} fresh={!seenRef.current!.busy} onSteps={() => { if (current) steps(current); }} onStop={onStop} /> : null}
              {chat.limit && !working && !ask ? (
                <MotionEnter active={motion} fromY={10} duration={tokens.enter}>
                  <LimitCard w={w} locale={locale} now={now} limit={chat.limit} onRetry={onRetry} onModel={onModel} />
                </MotionEnter>
              ) : null}
              {queue}
            </ScrollView>
          ) : null}
          {offlineBanner}
          {composer}
        </View>
      </Keyboard>
      {opened && sheet?.k === 'steps' ? <StepsSheet w={w} turn={opened} model={opened === last ? chat.model : ''} effort={chat.effort} output={load && ((step) => load.output(opened.started, step))} onCopy={copy} onFiles={() => setSheet({ k: 'changes', started: opened.started })} onClose={() => setSheet(null)} /> : null}
      {opened && sheet?.k === 'changes' ? <ChangesSheet w={w} files={opened.files} onClose={() => setSheet(null)} /> : null}
      {seen && load ? <PictureView w={w} picture={seen} onShare={load.share} onClose={() => setSeen(null)} /> : null}
    </Page>
  );
}

const s = themed(() => StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', padding: 4 },
  title: { flex: 1, minWidth: 0, minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', justifyContent: Platform.OS === 'ios' ? 'center' : 'flex-start', gap: 8 },
  list: { flexGrow: 1, justifyContent: 'flex-end', gap: 16, paddingTop: 16, paddingHorizontal: 16, paddingBottom: 24 },
  mine: { alignSelf: 'flex-end', maxWidth: '84%', gap: 4, paddingVertical: 12, paddingHorizontal: 16, borderRadius: 12, backgroundColor: C.said },
  quoted: { paddingLeft: 12, borderLeftWidth: 4, borderLeftColor: C.p3 },
  quiet: { alignSelf: 'flex-start', maxWidth: '100%', minHeight: TOUCH, marginBottom: -12, flexDirection: 'row', alignItems: 'center', gap: 8 },
  peer: { gap: 8, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: C.line, backgroundColor: C.p1 },
  acts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', marginHorizontal: -12, marginBottom: -8 },
  work: { gap: 8, padding: 8, paddingLeft: 12, borderRadius: 12, borderWidth: 1, borderColor: C.line, backgroundColor: C.p1 },
  workTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  workText: { minWidth: 0, minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', gap: 12 },
  toEnd: { position: 'absolute', bottom: 16, alignSelf: 'center', zIndex: 2 },
  cards: { flexGrow: 0, flexShrink: 1, borderRadius: 12 },
  dock: { flexShrink: 1, gap: 8, paddingTop: 8, paddingHorizontal: 12, paddingBottom: 8 },
}));
