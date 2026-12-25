import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, TextInput, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { formatString, useI18n } from '../i18n';
import { FONTS } from '../theme';
import { callsBack } from '../callLogic';
import type { LiveCall } from '../useLiveCall';
import { CallBars } from './CallBars';
import { Act, CopyAct, Fade, Kard, NARROW, NUMBERS, Pair, Tap, TOUCH, Txt } from './chatKit';
import { agentName, folderName, lasted } from './logic';
import { Markdown } from './Markdown';
import { AgentIcon, C, Icon, ICON, Keyboard, Page, Spinner, themed } from './ui';
import type { Words } from './words';

/**
 * A talk with the agent by voice. It looks like the chat: what was said stays in order, and at the bottom,
 * under the thumb, what happens now and three things to do, always in the same places.
 */

type Call = Pick<LiveCall, 'state' | 'open' | 'answer' | 'decline' | 'end' | 'toggleMute' | 'setTyping' | 'tryAgain' | 'dismissProblem' | 'bargeIn' | 'submitText' | 'onLevel'>;

interface Props {
  w: Words; call: Call; computer: string;
  /** "Done for today" goes on, and a word ends it. */
  silent?: boolean;
  /** What is known about a computer that does not answer, and whether it can be woken. */
  note: string | null; canWake: boolean; waking: boolean; onWake: () => void;
  /** iPhone only: where the reply is heard. */
  speaker: boolean; onSpeaker: () => void;
  onCopy: (text: string) => Promise<boolean>;
  /** Leave the screen of an ended call. */
  onClose: () => void;
  onSettings: () => void;
}

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

/** The computer titles a ring "<name> dzwoni" (the agent's, or the bot's): the name, to say it in the app's language. */
const calledBy = (title?: string) => /^(.+) dzwoni$/.exec(title ?? '')?.[1];

/** A small phone with large letters: what only decorates or repeats goes away. */
function useTight() {
  const { width, height, fontScale } = useWindowDimensions();
  return fontScale > 1.2 && width < NARROW && height < 700;
}

function Big({ label, d, kind = 'tone', turned, onPress, disabled, style }: {
  label: string; d?: string; kind?: 'main' | 'tone' | 'good' | 'bad'; turned?: boolean; onPress: () => void; disabled?: boolean; style?: StyleProp<ViewStyle>;
}) {
  const back = kind === 'main' ? C.cta : kind === 'good' ? C.done : kind === 'bad' ? C.minus : C.p3;
  const color = kind === 'tone' ? C.text : C.ink;
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [s.big, { backgroundColor: back, opacity: disabled ? 0.42 : pressed ? 0.8 : 1 }, style]}
    >
      {d ? <View style={turned ? { transform: [{ rotate: '135deg' }] } : undefined}><Icon d={d} color={color} /></View> : null}
      <Txt strong color={color} style={{ flexShrink: 1, textAlign: 'center' }}>{label}</Txt>
    </Pressable>
  );
}

/** A sign, a few big words and what they mean, in the middle of the screen. */
function Middle({ sign, title, note }: { sign?: ReactNode; title: string; note?: string }) {
  return (
    <View style={s.middle}>
      {sign}
      <Txt size="xl" strong accessibilityRole="header" style={{ textAlign: 'center' }}>{title}</Txt>
      {note ? <Txt muted style={{ textAlign: 'center' }}>{note}</Txt> : null}
    </View>
  );
}

const Sign = ({ d }: { d: string }) => <View style={[s.sign, { backgroundColor: C.waitingTint }]}><Icon d={d} size={32} color={C.waiting} /></View>;

function Head({ title, note, right }: { title: string; note?: string; right?: ReactNode }) {
  const ios = Platform.OS === 'ios';
  const tight = useTight();
  return (
    <View style={s.head}>
      {ios ? <View style={{ width: right ? TOUCH : 0 }} /> : null}
      <View style={{ flex: 1, minWidth: 0, alignItems: ios ? 'center' : 'flex-start' }}>
        <Txt size="lg" strong one accessibilityRole="header">{title}</Txt>
        {note && !tight ? <Txt size="sm" muted one style={NUMBERS}>{note}</Txt> : null}
      </View>
      {right}
    </View>
  );
}

const Screen = ({ children }: { children: ReactNode }) => <Page bottom color={C.p0} edge={C.p0}>{children}</Page>;

/** Somebody calls the user: who, about what, and what is asked, all before the answer. */
function Incoming({ w, call, computer }: Pick<Props, 'w' | 'call' | 'computer'>) {
  const { t } = useI18n();
  const { fontScale } = useWindowDimensions();
  const tight = useTight();
  const ring = call.state.ring!;
  const agent = ring.agent ?? 'claude';
  const folder = ring.project ? folderName(ring.project) : '';
  const caller = calledBy(ring.title);
  return (
    <Screen>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={s.ring}>
        {tight ? null : <View style={s.caller}><AgentIcon agent={agent} size={40} /></View>}
        <Txt size="lg" strong style={{ textAlign: 'center' }}>{formatString(t.callCalling, { agent: caller ?? agentName(agent, w) })}</Txt>
        {folder ? <View style={s.chip}><Txt size="sm" mono>{folder}</Txt></View> : null}
        {ring.title && !caller && ring.title !== ring.reason && ring.title !== folder ? <Txt size="sm" muted style={{ textAlign: 'center' }}>{ring.title}</Txt> : null}
        <Txt size={tight ? 'lg' : 'xl'} strong accessibilityRole="header" style={{ textAlign: 'center' }}>{ring.reason}</Txt>
        {ring.initialPrompt?.trim() ? <View style={s.asks}><Txt size="sm" selectable>{ring.initialPrompt}</Txt></View> : null}
        <Txt size="sm" muted style={{ textAlign: 'center' }}>{formatString(t.callFrom, { computer })}</Txt>
      </ScrollView>
      <View style={s.dock}>
        <View style={s.pair}>
          <Big turned kind="bad" d={ICON.call} label={t.callDecline} onPress={() => call.decline()} style={{ flexGrow: 1, flexBasis: 128 * fontScale }} />
          <Big kind="good" d={ICON.call} label={t.callAnswer} onPress={() => call.answer()} style={{ flexGrow: 1, flexBasis: 128 * fontScale }} />
        </View>
        <Act kind="text" d={ICON.keyboard} label={t.callReplyText} onPress={() => call.answer(true)} />
      </View>
    </Screen>
  );
}

/** A call that never began, with the way out. */
function Stopped({ w, call, computer, note, canWake, waking, onWake, onClose, onSettings }: Props) {
  const { t } = useI18n();
  const { failure, error } = call.state;
  const again = () => call.open();
  return (
    <Screen>
      <Head title="Desk" note={computer} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}>
        {failure === 'mic' ? <Middle sign={<Sign d={ICON.mic} />} title={t.callMicTitle} note={t.callMicBody} />
          : failure === 'offline' ? <Middle sign={<Sign d={ICON.power} />} title={formatString(t.callOfflineTitle, { computer })} note={[t.callOfflineBody, note].filter(Boolean).join(' ')} />
            : <Middle sign={<Sign d={ICON.alert} />} title={t.callProblemTitle} note={error ?? ''} />}
      </ScrollView>
      <View style={s.dock}>
        {failure === 'mic' ? (
          <>
            <Big kind="main" label={t.callSettings} onPress={onSettings} />
            <Big d={ICON.keyboard} label={t.callInstead} onPress={() => call.open(true)} />
            <Act kind="text" label={t.callClose} onPress={onClose} />
          </>
        ) : failure === 'offline' ? (
          <>
            {canWake ? <Big kind="main" d={ICON.power} label={waking ? w.wakingShort : w.wake} disabled={waking} onPress={onWake} /> : null}
            <Big kind={canWake ? 'tone' : 'main'} label={t.callRetry} onPress={again} />
            <Act kind="text" label={t.callClose} onPress={onClose} />
          </>
        ) : (
          <View style={s.pair}>
            <Big label={t.callClose} onPress={onClose} style={{ flexGrow: 1 }} />
            <Big kind="main" label={t.callRetry} onPress={again} style={{ flexGrow: 1 }} />
          </View>
        )}
      </View>
    </Screen>
  );
}

/** What was said, in order. A new answer is shown from its beginning; everything else from the end. */
function Talk({ w, call, onCopy, onSettings, children }: Pick<Props, 'w' | 'call' | 'onCopy' | 'onSettings'> & { children?: ReactNode }) {
  const { t } = useI18n();
  const { lines, heard, cut, error, again, phase } = call.state;
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const tops = useRef(new Map<string, number>());
  const size = useRef({ content: 0, view: 0 });
  /** The user took over the scrolling. */
  const held = useRef(false);
  const [away, setAway] = useState(false);
  const problem = phase === 'ended' ? null : error;
  const last = lines.at(-1);
  const answer = last?.who === 'a' && !heard && !problem && !cut ? last.id : null;
  const settle = () => {
    if (held.current) return;
    const top = answer ? tops.current.get(answer) : undefined;
    if (top === undefined) list.current?.scrollToEnd({ animated: false });
    else list.current?.scrollTo({ y: Math.max(0, Math.min(top - 16, size.current.content - size.current.view)), animated: false });
  };
  useEffect(() => { held.current = false; }, [lines.length]);
  return (
    <View style={{ flex: 1 }}>
      <Fade height={16} style={{ top: 0 }} />
      <ScrollView
        ref={list} style={{ flex: 1 }} keyboardShouldPersistTaps="handled" scrollEventThrottle={100}
        contentContainerStyle={lines.length || heard || problem ? s.list : { flexGrow: 1, justifyContent: 'center' }}
        onScrollBeginDrag={() => { held.current = true; }}
        onScroll={({ nativeEvent: e }) => setAway(e.contentSize.height - e.contentOffset.y - e.layoutMeasurement.height > 48)}
        onContentSizeChange={(_, height) => { size.current.content = height; settle(); }}
        onLayout={(e) => { size.current.view = e.nativeEvent.layout.height; settle(); }}
      >
        {children}
        {lines.map((line) => (line.who === 'u'
          ? <View key={line.id} style={s.mine}><Txt selectable>{line.text}</Txt></View>
          : (
            <View key={line.id} onLayout={(e) => { tops.current.set(line.id, e.nativeEvent.layout.y); settle(); }}>
              <Markdown w={w} text={line.text} onCopy={onCopy} />
            </View>
          )))}
        {heard ? <View style={[s.mine, { backgroundColor: C.p2 }]}><Txt>{heard}</Txt></View> : null}
        {cut ? (
          <View style={s.mark}><Icon d={ICON.stop} size={16} color={C.muted} /><Txt size="sm" muted>{t.callStoppedMark}</Txt></View>
        ) : null}
        {problem ? (
          <Kard
            d={ICON.alert} tone="waiting"
            title={again === 'collect' ? t.callLateTitle : again === 'send' ? t.callBusyTitle : t.callProblemTitle}
            note={again === 'collect' ? t.callLateBody : again === 'send' ? t.callBusyBody : problem}
            footer={again ? (
              <Pair side={{ label: t.callSkip, onPress: () => call.dismissProblem() }} main={{ label: again === 'collect' ? t.callWait : t.callResend, onPress: () => call.tryAgain() }} />
            ) : problem === t.callNoPermission ? (
              <Pair side={{ label: t.callSkip, onPress: () => call.dismissProblem() }} main={{ label: t.callSettings, onPress: onSettings }} />
            ) : <Act label={t.callSkip} onPress={() => call.dismissProblem()} />}
          />
        ) : null}
      </ScrollView>
      <Fade up height={24} style={{ bottom: 0 }} />
      {away ? <View style={s.toEnd}><Tap tone d={ICON.down} label={w.conv.toEnd} onPress={() => { held.current = true; setAway(false); list.current?.scrollToEnd({ animated: true }); }} /></View> : null}
    </View>
  );
}

/** The talk after its end: to read, to copy, or to go on. */
function Ended({ w, call, computer, onCopy, onClose, onSettings }: Props) {
  const { t } = useI18n();
  const { lines, sec, error } = call.state;
  const written = lines.map((l) => `${l.who === 'u' ? t.callYou : 'Desk'}: ${l.text}`).join('\n\n');
  return (
    <Screen>
      <Head title={t.callEndedTitle} note={`${clock(sec)}, ${computer}`} />
      <Talk w={w} call={call} onCopy={onCopy} onSettings={onSettings} />
      <View style={s.dock}>
        {error ? <Txt size="sm" color={C.minusText} style={{ paddingHorizontal: 8 }}>{error}</Txt> : null}
        <View style={{ alignItems: 'flex-start' }}><CopyAct icon label={t.callCopy} done={w.copied} text={written} onCopy={onCopy} /></View>
        <View style={s.pair}>
          <Big label={t.callClose} onPress={onClose} style={{ flexGrow: 1 }} />
          <Big kind="main" d={ICON.mic} label={t.callAgain} onPress={() => call.open()} style={{ flexGrow: 1 }} />
        </View>
      </View>
    </Screen>
  );
}

/** What happens now, big, right above the thumb. */
function Now({ w, call, silent }: Pick<Props, 'w' | 'call' | 'silent'>) {
  const { t } = useI18n();
  const tight = useTight();
  const { phase, muted, heard, cut, working, activity, sec, since } = call.state;
  const elapsed = lasted((sec - since) * 1000, w);
  const thinkingHint = activity
    ? `${activity}, ${elapsed}. ${t.callAfter}`
    : `${formatString(t.callBusy, { time: elapsed })} ${t.callAfter}`;
  const [title, hint] = phase === 'speaking' ? [t.callSpeaking, muted ? '' : t.callSpeakingHint]
    : phase === 'thinking' ? (working ? [t.callWorkingTitle, t.callWorkingHint] : [t.callThinking, thinkingHint])
      : muted ? [t.callMutedTitle, t.callMutedHint]
        : heard ? [t.callHearing, t.callHearingHint]
          : [t.callListening, cut ? t.callStoppedHint : silent ? w.evening.sayBack : t.callListenHint];
  return (
    <View style={s.now}>
      {tight ? null : phase === 'thinking' ? <View style={s.nowSign}><Spinner size={28} color={C.accent} /></View>
        : phase === 'speaking' ? <CallBars kind="agent" onLevel={call.onLevel} />
          : muted ? <View style={[s.nowSign, { backgroundColor: C.waitingTint }]}><Icon d={ICON.mic} size={24} color={C.waiting} /></View>
            : <CallBars kind="you" onLevel={call.onLevel} />}
      <View accessibilityLiveRegion="polite" style={{ flex: 1, minWidth: 0 }}>
        <Txt size="lg" strong>{title}</Txt>
        {hint && !tight ? <Txt size="sm" muted style={NUMBERS}>{hint}</Txt> : null}
      </View>
      {phase !== 'speaking' ? null : tight ? <Tap tone d={ICON.stop} size={16} label={t.callStopReadSay} onPress={() => call.bargeIn()} />
        : <Act d={ICON.stop} label={t.callStopRead} say={t.callStopReadSay} onPress={() => call.bargeIn()} />}
    </View>
  );
}

export function CallScreen(props: Props) {
  const { w, call, computer, speaker, onSpeaker, onCopy, onSettings } = props;
  const { t } = useI18n();
  const [draft, setDraft] = useState('');
  const { state } = call;
  const { phase, typing, muted, lines, heard } = state;

  if (phase === 'ringing' && state.ring) return <Incoming w={w} call={call} computer={computer} />;
  if (phase === 'ended') {
    if (state.failure || (!lines.length && state.error)) return <Stopped {...props} />;
    return <Ended {...props} />;
  }

  // The user's own call passes through `ringing` on its way to the computer.
  const connecting = phase === 'connecting' || phase === 'idle' || phase === 'ringing';
  const busy = connecting || phase === 'thinking' || !!state.working;
  const agent = agentName(state.ring?.agent ?? 'claude', w);
  const end = () => call.end();
  const send = () => { call.submitText(draft); setDraft(''); };
  return (
    <Screen>
      <Head
        title={calledBy(state.ring?.title) ?? (state.ring?.title || 'Desk')} note={`${computer} · ${clock(state.sec)}`}
        right={typing ? (
          <Pressable accessibilityRole="button" accessibilityLabel={t.callEnd} onPress={end} style={s.headEnd}><Txt size="sm" strong color={C.minusText}>{t.callEnd}</Txt></Pressable>
        ) : Platform.OS === 'ios' ? <Tap tone={speaker} d={ICON.speaker} label={t.callSpeaker} onPress={onSpeaker} /> : null}
      />
      <Keyboard>
        <Talk w={w} call={call} onCopy={onCopy} onSettings={onSettings}>
          {lines.length || heard ? null
            : connecting ? <Middle sign={<Spinner size={32} color={C.accent} />} title={formatString(t.callConnectingTo, { computer })} note={t.callConnectHint} />
              : <Middle title={t.callHello} note={formatString(t.callWho, { agent, computer })} />}
        </Talk>
        <View style={s.dock}>
          {typing ? (
            <>
              <Txt size="sm" muted accessibilityLiveRegion="polite" style={{ paddingHorizontal: 8 }}>
                {busy && !connecting
                  ? (state.activity
                      ? `${state.activity}, ${lasted((state.sec - state.since) * 1000, w)}.`
                      : formatString(t.callBusy, { time: lasted((state.sec - state.since) * 1000, w) }))
                  : t.callTypingHint}
              </Txt>
              <View style={s.write}>
                <Tap d={ICON.mic} label={t.callTalk} onPress={() => call.setTyping(false)} />
                <TextInput accessibilityLabel={t.callField} placeholder={t.callField} placeholderTextColor={C.muted} autoFocus autoCorrect multiline value={draft} onChangeText={setDraft} style={s.field} />
                <Pressable accessibilityRole="button" accessibilityLabel={t.callSend} accessibilityState={{ disabled: busy || !draft.trim() }} disabled={busy || !draft.trim()} onPress={send} style={[s.send, (busy || !draft.trim()) && { opacity: 0.42 }]}>
                  <Icon d={ICON.up} color={C.ink} width={2.2} />
                </Pressable>
              </View>
            </>
          ) : (
            <>
              {connecting ? null : <Now w={w} call={call} silent={props.silent && !callsBack(state.callId ?? '')} />}
              <View style={s.row}>
                <Pressable accessibilityRole="button" accessibilityLabel={t.callType} onPress={() => call.setTyping(true)} style={s.side}><Icon d={ICON.keyboard} size={24} /></Pressable>
                <Pressable
                  accessibilityRole="button" accessibilityLabel={muted ? t.callUnmute : t.callMute} accessibilityState={{ disabled: connecting }} disabled={connecting} onPress={() => call.toggleMute()}
                  style={[s.mic, muted && { backgroundColor: C.cta }, connecting && { backgroundColor: C.p2 }]}
                >
                  <Icon d={ICON.mic} size={24} color={muted ? C.ink : connecting ? C.muted : C.text} />
                  <Txt strong color={muted ? C.ink : connecting ? C.muted : C.text} style={{ flexShrink: 1, textAlign: 'center' }}>{muted ? t.callUnmute : t.callMute}</Txt>
                </Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel={t.callEnd} onPress={end} style={[s.side, { backgroundColor: C.minus }]}>
                  <View style={{ transform: [{ rotate: '135deg' }] }}><Icon d={ICON.call} size={28} color={C.ink} /></View>
                </Pressable>
              </View>
            </>
          )}
        </View>
      </Keyboard>
    </Screen>
  );
}

const s = themed(() => StyleSheet.create({
  head: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4, paddingLeft: 16, paddingRight: 8 },
  headEnd: { minWidth: TOUCH, minHeight: TOUCH, paddingHorizontal: 8, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  list: { flexGrow: 1, justifyContent: 'flex-end', gap: 16, padding: 16 },
  middle: { alignItems: 'center', gap: 12, paddingVertical: 16, paddingHorizontal: 24 },
  sign: { width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center' },
  mine: { alignSelf: 'flex-end', maxWidth: '84%', paddingVertical: 12, paddingHorizontal: 16, borderRadius: 24, borderBottomRightRadius: 4, backgroundColor: C.said },
  mark: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: -8 },
  toEnd: { position: 'absolute', bottom: 8, alignSelf: 'center', zIndex: 2 },
  dock: { gap: 8, paddingTop: 8, paddingHorizontal: 16, paddingBottom: 8 },
  now: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 4 },
  nowSign: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  side: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', backgroundColor: C.p2 },
  mic: { flex: 1, minWidth: 0, minHeight: 64, borderRadius: 32, paddingVertical: 8, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: C.p3 },
  big: { minHeight: 56, borderRadius: 28, paddingVertical: 8, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  pair: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  write: { minHeight: 56, marginHorizontal: -8, padding: 4, flexDirection: 'row', alignItems: 'center', borderRadius: 28, backgroundColor: C.p2 },
  field: { flex: 1, maxHeight: 120, paddingVertical: 8, paddingHorizontal: 8, color: C.text, fontFamily: FONTS.sans, fontSize: 16 },
  send: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: C.cta },
  caller: { width: 96, height: 96, borderRadius: 48, alignItems: 'center', justifyContent: 'center', backgroundColor: C.p2 },
  ring: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  chip: { paddingVertical: 4, paddingHorizontal: 12, borderRadius: 24, backgroundColor: C.p2 },
  asks: { alignSelf: 'stretch', padding: 16, borderRadius: 16, backgroundColor: C.p1 },
}));
