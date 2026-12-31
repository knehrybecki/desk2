import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatString, useI18n, type Messages } from '../i18n';
import { FONTS, useTheme } from '../theme';
import { callsBack, type CallVoiceRoute, type PendingRing } from '../callLogic';
import type { LiveCall } from '../useLiveCall';
import { CallAura, DeskLightBars, DockAura, type GlowMode } from './CallGlow';
import { Act, CopyAct, Fade, Kard, NARROW, NUMBERS, Pair, Txt } from './chatKit';
import { DeskMark } from './DeskMark';
import { agentName, folderName, lasted } from './logic';
import { Markdown } from './Markdown';
import { AgentIcon, C, Icon, ICON, Keyboard, Spinner, themed } from './ui';
import type { Words } from './words';

/**
 * A talk with Desk by voice: calm dark or paper canvas, Desk's rounded-square mark and two-tone
 * greeting at the start, then the conversation transcript once the first words are spoken, and one
 * ChatScreen-family bottom dock (`p1`, 28→20 radius) crowned by Desk's 11 vertical voice-light bars.
 */

type Call = Pick<LiveCall, 'state' | 'open' | 'answer' | 'decline' | 'end' | 'toggleMute' | 'setTyping' | 'tryAgain' | 'dismissProblem' | 'bargeIn' | 'submitText' | 'onLevel'>;

interface Props {
  w: Words; call: Call; computer: string;
  /** First name of the computer's owner, when known; omitted from the greeting when blank. */
  owner?: string;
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

/** Minimum touch target on both Android and iPhone across every voice control. */
const MIN_TOUCH = 48;

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

/** The computer titles a ring "<name> dzwoni" (the agent's, or the bot's): the name, to say it in the app's language. */
const calledBy = (title?: string) => /^(.+) dzwoni$/.exec(title ?? '')?.[1];

/** Bot calls carry the `bot-call-` id prefix from the desktop (or `agent === 'bot'`). */
const isBotRing = (ring: PendingRing) => ring.id.startsWith('bot-call-') || ring.agent === 'bot';

function formatResetClock(resetAt: number, locale: string): string {
  const d = new Date(resetAt * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return locale === 'en' ? `${hh}:${mm}` : `${hh}:${mm}`;
}

/** Short muted line explaining which voice engine carries the call and why when on fallback. */
export function formatVoiceRoute(route: CallVoiceRoute | null, t: Messages, locale: string): string {
  if (!route) return '';
  if (route.engine === 'codex') return t.callVoiceCodex;
  if (route.engine === 'codex_stt') return t.callVoiceCodexStt;
  const base = route.engine === 'phone' ? t.callVoicePhone : t.callVoiceLocal;
  const reason = (() => {
    switch (route.reason) {
      case null:
      case undefined:
      case '':
      case 'choice_local':
      case 'codex_active':
        return '';
      case 'rate_limited': {
        const at = route.resetAt ? formatResetClock(route.resetAt, locale) : '';
        return at ? formatString(t.callVoiceReasonRateLimitedUntil, { time: at }) : t.callVoiceReasonRateLimited;
      }
      case 'bot_no_consent':
        return t.callVoiceReasonBotNoConsent;
      case 'waiting_consent':
      case 'consent_denied':
        return t.callVoiceReasonNoConsent;
      case 'not_chatgpt_plan':
        return t.callVoiceReasonNotLoggedIn;
      case 'codex_missing':
        return t.callVoiceReasonMissing;
      case 'custom_endpoint':
        return t.callVoiceReasonCustomEndpoint;
      case 'realtime_unsupported':
        return t.callVoiceReasonUnsupported;
      case 'connection_failed':
      case 'disconnected':
      case 'probe_failed':
        return t.callVoiceReasonConnection;
      case 'old_desk':
        return t.callVoiceReasonOldDesk;
      case 'reverb_missing':
        return t.callVoiceReasonNoComputerVoice;
      case 'weak_link':
        return t.callVoiceReasonWeakLink;
      default:
        return '';
    }
  })();
  return reason ? `${base} · ${reason}` : base;
}

/** Surface and high-contrast accents for Desk's Obsidian and Paper voice screen. */
function useVoiceColors() {
  const { look } = useTheme();
  const light = look === 'light';
  return {
    light,
    vbg: light ? C.p0 : C.stage,
    dockWell: light ? '#FFFFFF' : C.p2,
    askFg: light ? '#454754' : '#C6CAD6',
    endBg: light ? 'rgba(172,40,40,0.11)' : 'rgba(229,130,126,0.16)',
    endFg: light ? '#862526' : '#F0ABA8',
  };
}

/** Large text (`fontScale > 1.2`) and tight small phones (`width < 400 && height < 700`). */
function useScale() {
  const { width, height, fontScale } = useWindowDimensions();
  const large = fontScale > 1.2;
  const small = width < NARROW && height < 700;
  return { fontScale, large, small, tight: large && small };
}

function Big({ label, d, kind = 'tone', turned, onPress, disabled, style }: {
  label: string; d?: string; kind?: 'main' | 'tone' | 'good' | 'bad'; turned?: boolean; onPress: () => void; disabled?: boolean; style?: StyleProp<ViewStyle>;
}) {
  const back = kind === 'main' ? C.cta : kind === 'good' ? C.done : kind === 'bad' ? C.minus : C.p2;
  const color = kind === 'tone' ? C.text : C.ink;
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [s.big, { backgroundColor: back, opacity: disabled ? 0.42 : pressed ? 0.82 : 1 }, style]}
    >
      {d ? <View style={turned ? { transform: [{ rotate: '135deg' }] } : undefined}><Icon d={d} size={22} color={color} /></View> : null}
      <Txt strong color={color} style={{ flexShrink: 1, textAlign: 'center' }}>{label}</Txt>
    </Pressable>
  );
}

/** 48x48 icon button with Desk's nested 20px corner radius on both Android and iPhone. */
function IconTap({ d, label, onPress, color, back, selected, disabled }: {
  d: string; label: string; onPress: () => void; color?: string; back?: string; selected?: boolean; disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        s.iconTap,
        back ? { backgroundColor: back } : undefined,
        disabled ? { opacity: 0.45 } : pressed ? { opacity: 0.78 } : undefined,
      ]}
    >
      <Icon d={d} size={22} color={color ?? C.text} />
    </Pressable>
  );
}

/** A sign, a few clear words and what they mean, in the middle of the screen. */
function Middle({ sign, title, note }: { sign?: ReactNode; title: string; note?: string }) {
  return (
    <View style={s.middle}>
      {sign}
      <Txt size="xl" strong accessibilityRole="header" style={{ textAlign: 'center' }}>{title}</Txt>
      {note ? <Txt muted style={{ textAlign: 'center', maxWidth: 300 }}>{note}</Txt> : null}
    </View>
  );
}

const Sign = ({ d }: { d: string }) => (
  <View style={[s.sign, { backgroundColor: C.waitingTint }]}><Icon d={d} size={30} color={C.waiting} /></View>
);

/** Quiet top bar: single muted line on active voice screens (plus optional voice-route caption), titled header on ended calls. */
function Head({ meta, sub, title, note, right }: { meta?: string; sub?: string; title?: string; note?: string; right?: ReactNode }) {
  const ios = Platform.OS === 'ios';
  const { tight } = useScale();
  if (title) {
    return (
      <View style={s.headTitled}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Txt size="lg" strong one accessibilityRole="header">{title}</Txt>
          {note && !tight ? <Txt size="sm" muted one style={NUMBERS}>{note}</Txt> : null}
        </View>
        {right}
      </View>
    );
  }
  return (
    <View style={[s.head, ios && { paddingLeft: 8 }]}>
      {ios ? <View style={{ width: right ? 84 : MIN_TOUCH }} /> : null}
      <View style={{ flex: 1, minWidth: 0, alignItems: ios ? 'center' : 'flex-start' }}>
        {meta ? <Txt size="sm" muted one style={NUMBERS}>{meta}</Txt> : null}
        {sub && !tight ? <Txt size="xs" muted one style={NUMBERS}>{sub}</Txt> : null}
      </View>
      {right ?? (ios ? <View style={{ width: MIN_TOUCH }} /> : null)}
    </View>
  );
}

function Screen({ glow, onLevel, children }: { glow: GlowMode; onLevel?: Call['onLevel']; children: ReactNode }) {
  const { vbg } = useVoiceColors();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: vbg, overflow: 'hidden' }}>
      <CallAura mode={glow} onLevel={onLevel} />
      <View
        style={{
          flex: 1,
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        }}
      >
        {children}
      </View>
    </View>
  );
}

/** Incoming caller details rendered inside the shared voice canvas so answering transitions in-place without unmounting the glow. */
function IncomingBody({ w, ring, computer }: { w: Words; ring: PendingRing; computer: string }) {
  const { t } = useI18n();
  const { large, tight } = useScale();
  const bot = isBotRing(ring);
  const agent = ring.agent ?? 'claude';
  const folder = ring.project ? folderName(ring.project) : '';
  const caller = calledBy(ring.title);
  const callerName = caller ?? agentName(agent, w);

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={[s.ring, large && { gap: 10, paddingVertical: 14 }]}>
      {tight ? null : (
        <View style={[s.caller, large && { width: 64, height: 64, borderRadius: 16 }]}>
          {bot ? <Icon d={ICON.bot} size={large ? 30 : 38} color={C.accentText} /> : <AgentIcon agent={agent} size={large ? 30 : 38} />}
        </View>
      )}
      {bot ? (
        <View style={s.botBadge}><Txt size="xs" strong color={C.accentText}>{t.callBotBadge}</Txt></View>
      ) : null}
      <Text
        accessibilityRole="header"
        style={[s.greetMain, { color: C.text, fontSize: tight ? 20 : 24, lineHeight: tight ? 26 : 32 }]}
      >
        {formatString(t.callCalling, { agent: callerName })}
      </Text>
      {folder ? <View style={s.chip}><Txt size="sm" mono>{folder}</Txt></View> : null}
      {ring.title && !caller && ring.title !== ring.reason && ring.title !== folder ? (
        <Txt size="sm" muted style={{ textAlign: 'center' }}>{ring.title}</Txt>
      ) : null}
      <Txt size={tight ? 'md' : 'lg'} strong style={{ textAlign: 'center', maxWidth: 320 }}>{ring.reason}</Txt>
      {ring.initialPrompt?.trim() ? <View style={s.asks}><Txt size="sm" selectable>{ring.initialPrompt}</Txt></View> : null}
      {tight ? null : <Txt size="sm" muted style={{ textAlign: 'center' }}>{formatString(t.callFrom, { computer })}</Txt>}
    </ScrollView>
  );
}

/** A call that never began, with clear ways out. */
function Stopped({ w, call, computer, note, canWake, waking, onWake, onClose, onSettings }: Props) {
  const { t } = useI18n();
  const { tight } = useScale();
  const { failure, error } = call.state;
  const again = () => call.open();
  return (
    <>
      <Head meta={`Desk · ${computer}`} right={<IconTap d={ICON.close} label={t.callClose} onPress={onClose} />} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}>
        {failure === 'mic' ? <Middle sign={tight ? null : <Sign d={ICON.micOff} />} title={t.callMicTitle} note={t.callMicBody} />
          : failure === 'openai_consent' ? <Middle sign={tight ? null : <Sign d={ICON.bot} />} title={t.callOpenaiConsentTitle} note={formatString(t.callOpenaiConsentBody, { computer })} />
            : failure === 'offline' ? <Middle sign={tight ? null : <Sign d={ICON.power} />} title={formatString(t.callOfflineTitle, { computer })} note={[t.callOfflineBody, note].filter(Boolean).join(' ')} />
              : <Middle sign={tight ? null : <Sign d={ICON.alert} />} title={t.callProblemTitle} note={error ?? ''} />}
      </ScrollView>
      <View style={s.dock}>
        {failure === 'mic' ? (
          <>
            <Big kind="main" label={t.callSettings} onPress={onSettings} />
            <Big d={ICON.keyboard} label={t.callInstead} onPress={() => call.open(true)} />
            <Act kind="text" label={t.callClose} onPress={onClose} style={{ minHeight: MIN_TOUCH }} />
          </>
        ) : failure === 'openai_consent' ? (
          <>
            <Big kind="main" label={t.callOpenaiConsentRetry} onPress={() => call.answer(false, { allowBotOpenai: true })} />
            <Big label={t.callDecline} onPress={() => call.decline()} />
          </>
        ) : failure === 'offline' ? (
          <>
            {canWake ? <Big kind="main" d={ICON.power} label={waking ? w.wakingShort : w.wake} disabled={waking} onPress={onWake} /> : null}
            <Big kind={canWake ? 'tone' : 'main'} label={t.callRetry} onPress={again} />
            <Act kind="text" label={t.callClose} onPress={onClose} style={{ minHeight: MIN_TOUCH }} />
          </>
        ) : (
          <View style={s.pair}>
            <Big label={t.callClose} onPress={onClose} style={{ flexGrow: 1 }} />
            <Big kind="main" label={t.callRetry} onPress={again} style={{ flexGrow: 1 }} />
          </View>
        )}
      </View>
    </>
  );
}

/** What was said, in order. A new answer is shown from its beginning; everything else from the end. */
function Talk({ w, call, onCopy, onSettings, children }: Pick<Props, 'w' | 'call' | 'onCopy' | 'onSettings'> & { children?: ReactNode }) {
  const { t } = useI18n();
  const { vbg } = useVoiceColors();
  const { lines, heard, cut, error, again, phase } = call.state;
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const tops = useRef(new Map<string, number>());
  const size = useRef({ content: 0, view: 0 });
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
  useEffect(() => { held.current = false; setAway(false); }, [lines.length]);
  return (
    <View style={{ flex: 1 }}>
      <Fade height={16} color={vbg} style={{ top: 0 }} />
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
      {away ? <Fade up height={24} color={vbg} style={{ bottom: 0 }} /> : null}
      {away ? (
        <View style={s.toEnd}>
          <IconTap d={ICON.down} label={w.conv.toEnd} back={C.p2} onPress={() => { held.current = true; setAway(false); list.current?.scrollToEnd({ animated: true }); }} />
        </View>
      ) : null}
    </View>
  );
}

/** The talk after its end: to read, to copy, or to go on. */
function Ended({ w, call, computer, onCopy, onClose, onSettings }: Props) {
  const { t } = useI18n();
  const { lines, sec, error } = call.state;
  const written = lines.map((l) => `${l.who === 'u' ? t.callYou : 'Desk'}: ${l.text}`).join('\n\n');
  return (
    <>
      <Head title={t.callEndedTitle} note={`${clock(sec)} · ${computer}`} />
      <Talk w={w} call={call} onCopy={onCopy} onSettings={onSettings} />
      <View style={s.dock}>
        {error ? <Txt size="sm" color={C.minusText} style={{ paddingHorizontal: 8 }}>{error}</Txt> : null}
        <View style={{ alignItems: 'flex-start' }}><CopyAct icon label={t.callCopy} done={w.copied} text={written} onCopy={onCopy} /></View>
        <View style={s.pair}>
          <Big label={t.callClose} onPress={onClose} style={{ flexGrow: 1 }} />
          <Big kind="main" d={ICON.mic} label={t.callAgain} onPress={() => call.open()} style={{ flexGrow: 1 }} />
        </View>
      </View>
    </>
  );
}

/** Calm status word sitting cleanly above Desk's vertical light bars so every state is plain without colour or motion. */
function StatusStrip({ w, call, connecting, silent }: Pick<Props, 'w' | 'call' | 'silent'> & { connecting: boolean }) {
  const { t } = useI18n();
  const { large, tight } = useScale();
  const { phase, muted, heard, cut, working, activity, error, sec, since, voiceNotice } = call.state;
  const elapsed = lasted((sec - since) * 1000, w);
  const thinkingHint = activity
    ? `${activity}, ${elapsed}`
    : formatString(t.callBusy, { time: elapsed });

  const [title, hint] = connecting ? [t.callConnecting, t.callConnectHint]
    : phase === 'speaking' ? [t.callSpeaking, muted ? '' : t.callSpeakingHint]
      : phase === 'thinking' ? (working ? [t.callWorkingTitle, t.callWorkingHint] : [t.callThinking, thinkingHint])
        : muted ? [t.callMutedTitle, t.callMutedHint]
          : heard ? [t.callHearing, t.callHearingHint]
            : [t.callListening, cut ? t.callStoppedHint : silent ? w.evening.sayBack : voiceNotice === 'old_desk' ? t.callOldDeskVoiceHint : t.callListenHint];

  const hasAction = phase === 'speaking';
  const showHint = Boolean(hint) && (!tight || phase === 'thinking');

  const sign = large ? null
    : connecting || phase === 'thinking' ? <Spinner size={18} color={C.accentText} />
      : muted ? <Icon d={ICON.micOff} size={18} color={C.waiting} />
        : error ? <Icon d={ICON.alert} size={18} color={C.waiting} />
          : null;

  return (
    <View style={[s.statusRow, hasAction && { justifyContent: 'space-between' }]}>
      <View style={[s.statusLeft, !hasAction && { justifyContent: 'center' }]}>
        {sign}
        <View accessibilityLiveRegion="polite" style={{ flexShrink: 1, minWidth: 0 }}>
          <Txt strong style={!hasAction ? { textAlign: 'center' } : undefined}>{title}</Txt>
          {showHint ? (
            <Txt size="sm" muted style={[NUMBERS, !hasAction && { textAlign: 'center' }]}>{hint}</Txt>
          ) : null}
        </View>
      </View>
      {hasAction ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t.callStopReadSay}
          onPress={() => call.bargeIn()}
          style={({ pressed }) => [s.stopBtn, tight && { width: MIN_TOUCH, paddingHorizontal: 0 }, pressed && { opacity: 0.78 }]}
        >
          <Icon d={ICON.stop} size={16} color={C.text} fill />
          {tight ? null : <Txt size="sm" strong>{t.callStopRead}</Txt>}
        </Pressable>
      ) : null}
    </View>
  );
}

export function CallScreen(props: Props) {
  const { w, call, computer, owner, speaker, onSpeaker, onCopy, onSettings } = props;
  const { t, locale } = useI18n();
  const { fontScale, large, small, tight } = useScale();
  const vc = useVoiceColors();
  const [draft, setDraft] = useState('');
  const { state } = call;
  const { phase, typing, muted, lines, heard, error } = state;

  const incoming = phase === 'ringing' && !!state.ring;
  const ended = phase === 'ended';
  // The user's own call passes through `ringing` (with ring === null) on its way to the computer.
  const connecting = !incoming && !ended && (phase === 'connecting' || phase === 'idle' || phase === 'ringing');
  const busy = connecting || phase === 'thinking' || !!state.working;
  const empty = !lines.length && !heard && !error;
  const caller = calledBy(state.ring?.title) ?? state.ring?.title;
  const who = caller ? `${caller} · ${computer}` : computer;
  const meta = incoming ? `Desk · ${computer}` : empty ? (caller ? who : `Desk · ${computer}`) : `${who} · ${clock(state.sec)}`;
  const voiceRouteLine = !incoming && !ended ? formatVoiceRoute(state.voiceRoute, t, locale) : '';
  const botConsentOnRing = incoming && !!state.ring?.botOpenaiConsentNeeded;
  const botCanUseLocalVoice = botConsentOnRing && state.ring?.botWordsNeedOpenai === false;

  const glow: GlowMode = ended ? 'off'
    : incoming ? 'ring'
      : typing ? 'type'
        : connecting ? 'connect'
          : muted ? 'muted'
            : error ? 'warn'
              : phase === 'thinking' ? 'think'
                : phase === 'speaking' ? 'speak'
                  : heard ? 'hear'
                    : 'listen';

  const trimmedOwner = owner?.trim() ?? '';
  const greetLine1 = trimmedOwner ? formatString(t.callGreetName, { name: trimmedOwner }) : t.callGreet;
  const end = () => call.end();
  const send = () => { call.submitText(draft); setDraft(''); };
  const canSend = !busy && !!draft.trim();

  // Keep one persistent `<Screen>`, `<CallAura>`, `<DockAura>`, and `<DeskLightBars>` across
  // `ringing -> connecting -> speaking/listening` so answering transitions seamlessly without flicker.
  return (
    <Screen glow={glow} onLevel={call.onLevel}>
      {ended ? (
        state.failure || (!lines.length && state.error) ? <Stopped {...props} /> : <Ended {...props} />
      ) : (
        <>
          <Head
            meta={meta}
            sub={voiceRouteLine || undefined}
            right={incoming ? undefined : typing ? (
              <Pressable accessibilityRole="button" accessibilityLabel={t.callEnd} onPress={end} style={s.headEnd}>
                <Txt size="sm" strong color={vc.endFg}>{t.callEnd}</Txt>
              </Pressable>
            ) : (
              <IconTap
                d={ICON.speaker}
                label={t.callSpeaker}
                selected={speaker}
                back={speaker ? C.tint : undefined}
                color={speaker ? C.accentText : C.text}
                onPress={onSpeaker}
              />
            )}
          />
          <Keyboard>
            {incoming ? (
              <IncomingBody w={w} ring={state.ring!} computer={computer} />
            ) : (
              <Talk w={w} call={call} onCopy={onCopy} onSettings={onSettings}>
                {empty ? (
                  connecting ? (
                    <View style={s.welcome}>
                      <DeskMark size={tight ? 34 : 42} tileSize={tight ? 54 : 72} dimmed />
                      <Text
                        accessibilityRole="header"
                        style={[s.greetMain, { color: C.text, fontSize: tight ? 20 : 24, lineHeight: tight ? 26 : 32 }]}
                      >
                        {formatString(t.callConnectingTo, { computer })}
                      </Text>
                      <Txt muted style={{ textAlign: 'center' }}>{t.callConnectHint}</Txt>
                    </View>
                  ) : (
                    <View style={s.welcome}>
                      <DeskMark size={tight ? 34 : 44} tileSize={tight ? 54 : 72} />
                      <View style={{ alignItems: 'center', gap: 4 }}>
                        <Text
                          accessibilityRole="header"
                          style={[s.greetMain, { color: C.text, fontSize: tight ? 22 : 28, lineHeight: tight ? 28 : 36 }]}
                        >
                          {greetLine1}
                        </Text>
                        <Text
                          style={[s.greetSub, { color: C.muted, fontSize: tight ? 20 : 26, lineHeight: tight ? 26 : 34 }]}
                        >
                          {t.callGreetSub}
                        </Text>
                      </View>
                    </View>
                  )
                ) : null}
              </Talk>
            )}

            <View style={[s.dock, !incoming && typing && { paddingBottom: 6, gap: 6 }]}>
              {!incoming && typing ? (
                <Txt size="sm" muted accessibilityLiveRegion="polite" style={{ paddingHorizontal: 10 }}>
                  {busy && !connecting
                    ? (state.activity
                        ? `${state.activity}, ${lasted((state.sec - state.since) * 1000, w)}`
                        : formatString(t.callBusy, { time: lasted((state.sec - state.since) * 1000, w) }))
                    : t.callTypingHint}
                </Txt>
              ) : !incoming ? (
                <StatusStrip w={w} call={call} connecting={connecting} silent={props.silent && !callsBack(state.callId ?? '')} />
              ) : null}

              <View style={s.dockWrap}>
                <DockAura mode={glow} onLevel={call.onLevel} />
                <DeskLightBars mode={glow} onLevel={call.onLevel} compact={small} />
                {incoming ? (
                  botConsentOnRing ? (
                    <View style={{ gap: 8 }}>
                      <Txt size="sm" muted style={{ textAlign: 'center', paddingHorizontal: 8 }}>{t.callBotOpenaiNote}</Txt>
                      <View style={s.pair}>
                        <Big turned kind="bad" d={ICON.call} label={t.callDecline} onPress={() => call.decline()} style={{ flexGrow: 1, flexBasis: 126 * fontScale }} />
                        <Big kind="good" d={ICON.call} label={t.callAnswerAllow} onPress={() => call.answer(false, { allowBotOpenai: true })} style={{ flexGrow: 1, flexBasis: 126 * fontScale }} />
                      </View>
                      {botCanUseLocalVoice ? (
                        <Big d={ICON.call} label={t.callAnswerLocal} onPress={() => call.answer(false)} />
                      ) : null}
                    </View>
                  ) : (
                    <View style={s.pair}>
                      <Big turned kind="bad" d={ICON.call} label={t.callDecline} onPress={() => call.decline()} style={{ flexGrow: 1, flexBasis: 126 * fontScale }} />
                      <Big kind="good" d={ICON.call} label={t.callAnswer} onPress={() => call.answer()} style={{ flexGrow: 1, flexBasis: 126 * fontScale }} />
                    </View>
                  )
                ) : typing ? (
                  <View style={[s.barType, { borderColor: C.edge }]}>
                    <IconTap d={ICON.mic} label={t.callTalk} back={vc.dockWell} onPress={() => call.setTyping(false)} />
                    <TextInput
                      accessibilityLabel={t.callField}
                      placeholder={t.callField}
                      placeholderTextColor={vc.askFg}
                      autoFocus
                      autoCorrect
                      multiline
                      value={draft}
                      onChangeText={setDraft}
                      style={s.field}
                    />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t.callSend}
                      accessibilityState={{ disabled: !canSend }}
                      disabled={!canSend}
                      onPress={send}
                      style={[s.sendBtn, !canSend && { opacity: 0.42 }]}
                    >
                      <Icon d={ICON.up} size={22} color={C.ink} width={2.2} />
                    </Pressable>
                  </View>
                ) : (
                  <View style={[s.bar, { borderColor: C.edge }]}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t.callType}
                      onPress={() => call.setTyping(true)}
                      style={({ pressed }) => [s.askBtn, { backgroundColor: vc.dockWell }, pressed && { opacity: 0.78 }]}
                    >
                      {large ? null : <Icon d={ICON.keyboard} size={20} color={vc.askFg} />}
                      <Txt one color={vc.askFg} style={{ flexShrink: 1 }}>
                        {large ? t.callAskShort : t.callAsk}
                      </Txt>
                    </Pressable>
                    <IconTap
                      d={muted ? ICON.micOff : ICON.mic}
                      label={muted ? t.callUnmute : t.callMute}
                      selected={muted}
                      disabled={connecting}
                      back={muted ? C.cta : vc.dockWell}
                      color={muted ? C.ink : connecting ? C.muted : C.text}
                      onPress={() => call.toggleMute()}
                    />
                    <IconTap
                      d={ICON.close}
                      label={t.callEnd}
                      back={vc.endBg}
                      color={vc.endFg}
                      onPress={end}
                    />
                  </View>
                )}
              </View>

              {incoming && (!botConsentOnRing || botCanUseLocalVoice) ? (
                <Act kind="text" d={ICON.keyboard} label={t.callReplyText} onPress={() => call.answer(true)} style={{ minHeight: MIN_TOUCH }} />
              ) : null}
            </View>
          </Keyboard>
        </>
      )}
    </Screen>
  );
}

const s = themed(() => StyleSheet.create({
  head: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 2, paddingLeft: 20, paddingRight: 8 },
  headTitled: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, paddingHorizontal: 16 },
  headEnd: { minWidth: MIN_TOUCH, minHeight: MIN_TOUCH, paddingHorizontal: 12, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  iconTap: { width: MIN_TOUCH, height: MIN_TOUCH, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  list: { flexGrow: 1, justifyContent: 'flex-end', gap: 16, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 20 },
  welcome: { alignItems: 'center', justifyContent: 'center', gap: 18, paddingVertical: 16, paddingHorizontal: 28 },
  greetMain: { fontFamily: FONTS.sans, fontWeight: '600', letterSpacing: -0.7, textAlign: 'center' },
  greetSub: { fontFamily: FONTS.sans, fontWeight: '400', letterSpacing: -0.5, textAlign: 'center' },
  middle: { alignItems: 'center', gap: 12, paddingVertical: 16, paddingHorizontal: 24 },
  sign: { width: 68, height: 68, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  mine: { alignSelf: 'flex-end', maxWidth: '84%', paddingVertical: 12, paddingHorizontal: 16, borderRadius: 12, backgroundColor: C.said },
  mark: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: -6 },
  toEnd: { position: 'absolute', bottom: 8, alignSelf: 'center', zIndex: 2 },
  dock: { gap: 10, paddingTop: 6, paddingHorizontal: 16, paddingBottom: 12 },
  dockWrap: { position: 'relative', gap: 8 },
  statusRow: { minHeight: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 4 },
  statusLeft: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10 },
  stopBtn: { minWidth: MIN_TOUCH, minHeight: MIN_TOUCH, borderRadius: 12, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: C.p2, borderWidth: 1, borderColor: C.edge },
  bar: { minHeight: 64, borderRadius: 16, padding: 8, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: C.p1, borderWidth: 1 },
  barType: { minHeight: 60, borderRadius: 16, padding: 6, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: C.p1, borderWidth: 1 },
  askBtn: { flex: 1, minWidth: 0, minHeight: MIN_TOUCH, borderRadius: 12, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 10 },
  field: { flex: 1, maxHeight: 120, paddingVertical: 8, paddingHorizontal: 8, color: C.text, fontFamily: FONTS.sans, fontSize: 16 },
  sendBtn: { width: MIN_TOUCH, height: MIN_TOUCH, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: C.cta },
  big: { minHeight: 56, borderRadius: 12, paddingVertical: 8, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  pair: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  caller: { width: 84, height: 84, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: C.p1, borderWidth: 1, borderColor: C.edge },
  botBadge: { paddingVertical: 2, paddingHorizontal: 10, borderRadius: 999, backgroundColor: C.tint },
  ring: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  chip: { paddingVertical: 4, paddingHorizontal: 12, borderRadius: 4, backgroundColor: C.p1 },
  asks: { alignSelf: 'stretch', padding: 16, borderRadius: 12, backgroundColor: C.p1 },
}));
