import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, Linking, View } from 'react-native';
import type { FrontStoreState, PhoneEvening, PhoneTurn } from '@desk2/protocol';
import { applyFrontEvents, hydrateFrontSnapshot, setProblemKept } from '@desk2/protocol';
import { Toast } from '../components/Toast';
import { ComputerScreen, computerState, RemoteScreen } from '../desk/ComputerScreens';
import { EveningCard, EveningRow, EveningSheet } from '../desk/Evening';
import { nightOf, planOf } from '../desk/eveningPlan';
import { FrontMobileFlow } from '../desk/FrontScreens';
import { HomeScreen } from '../desk/Home';
import { BotsScreen, Tabs, UsageScreen, type Tab } from '../desk/ListScreens';
import { agentName, greeting, places, sessionRows, talkRows, voiceDays, waits, type Wait } from '../desk/logic';
import { MockupsScreen } from '../desk/Mockups';
import { MoreScreen, SettingsScreen, type MorePlace } from '../desk/MoreScreens';
import { ReportSheet } from '../desk/ReportSheet';
import { answerOf, type Answer } from '../desk/reportText';
import { SessionsScreen, type TreeProps } from '../desk/Sessions';
import type { Ask } from '../desk/AskCard';
import { quoteOf, withQuote, type Trace } from '../desk/chatLogic';
import { ChatScreen } from '../desk/ChatScreen';
import { OptionsSheet } from '../desk/ChatSheets';
import { Composer } from '../desk/Composer';
import { ListSheet } from '../desk/Sheets';
import { swarmTr } from '../desk/swarmLogic';
import { TalksScreen, type TalkView } from '../desk/Talks';
import { C, ICON, IconButton } from '../desk/ui';
import type { Frame } from '../desk/useRemote';
import { useClock } from '../desk/usePoll';
import { words } from '../desk/words';
import { useI18n } from '../i18n';
import { policyUrl } from '../privacyPolicy';
import { useTheme } from '../theme';
import { ASK, CART, DEMO_MODEL, demoData, demoReply, MORNING, type Decision } from './data';
import { demoFrontSnapshot, getDemoMobileShot } from './frontDemo';
import { DemoBar } from './DemoBar';
import { DRAWN, DrawnScreen } from './DrawnScreen';

type Screen = { k: 'chat'; id: string } | { k: 'front'; path: string; name: string } | { k: 'computer' | 'bots' | 'usage' | 'settings' | 'remote' };
/** These fill the phone, as in the real app. */
const WHOLE: Screen['k'][] = ['chat', 'remote'];
const HERE: MorePlace[] = ['computer', 'bots', 'usage', 'settings'];
const NONE: never[] = [];
const NOTHING: ReadonlySet<string> = new Set();
const FRAME: Frame = { n: 0, uri: '', width: DRAWN.w, height: DRAWN.h, screen: DRAWN };

/**
 * The app without a computer, for a look around and for the reviewers of Google Play: the real screens with made-up
 * data. It lives only in memory and knows nothing of a pairing, the network, notifications or the store of the phone;
 * `demo.test.tsx` guards that. What needs a computer says so.
 */
export function DemoShell({ onExit }: { onExit: () => void }) {
  const { locale, setLocale } = useI18n();
  const { look, setLook } = useTheme();
  const w = words(locale);
  const [start] = useState(() => Date.now());
  const [tab, setTab] = useState<Tab>('start');
  const [stack, setStack] = useState<Screen[]>([]);
  const [themes, setThemes] = useState(false);
  const [toast, setToast] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [decision, setDecision] = useState<Decision>(null);
  const [decidedAt, setDecidedAt] = useState(0);
  const [written, setWritten] = useState<Record<string, PhoneTurn[]>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [quotes, setQuotes] = useState<Record<string, string>>({});
  /** The sheet with what can be added to a message. */
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [talkView, setTalkView] = useState<TalkView>('talks');
  const [report, setReport] = useState<{ id: string; answer: Answer } | null>(null);
  const [reported, setReported] = useState<ReadonlySet<string>>(NOTHING);
  const [pointer, setPointer] = useState({ x: DRAWN.w * 0.62, y: DRAWN.h * 0.45 });

  const top = (stack[stack.length - 1] ?? null) as Screen | null;
  const now = useClock(top?.k === 'chat');
  const data = useMemo(() => demoData(locale, start, decision, decidedAt), [decidedAt, decision, locale, start]);
  const rows = sessionRows(data.sessions, NONE, NOTHING, w);
  const placed = places(rows);
  const waiting = waits(rows, NONE, () => false, w);
  const talks = talkRows(data.talks, w);
  const [evening, setEvening] = useState<PhoneEvening | null>(null);
  const [asking, setAsking] = useState(false);
  const [frontState, setFrontState] = useState<FrontStoreState>(() => hydrateFrontSnapshot(demoFrontSnapshot(locale)));
  const frontByProject = useMemo(() => ({ [frontState.project.root]: frontState }), [frontState]);
  const demoFrontLoader = useMemo(
    () => ({ loadShot: async (opts: { name?: string }) => getDemoMobileShot(opts.name ?? '') }),
    [],
  );
  const demoFrontActions = useMemo(
    () => ({
      onFixAll: async (ids: string[]) => {
        setFrontState((cur) => {
          const updated = ids
            .map((id) => cur.problems[id])
            .filter(Boolean)
            .map((p) => ({ ...p, status: 'fixed' as const }));
          return applyFrontEvents(cur, [{ type: 'problems', run: cur.run?.id ?? 'demo-run-1', problems: updated }]);
        });
      },
      onFixOne: async (id: string) => {
        setFrontState((cur) => {
          const p = cur.problems[id];
          if (!p) return cur;
          const vId = p.places[0]?.view;
          const v = vId ? cur.views[vId] : undefined;
          return applyFrontEvents(cur, [
            { type: 'problems', run: cur.run?.id ?? 'demo-run-1', problems: [{ ...p, status: 'fixed' }] },
            ...(v
              ? [
                  {
                    type: 'views' as const,
                    run: cur.run?.id ?? 'demo-run-1',
                    views: [{ ...v, status: 'ok' as const, changed: true, shot: { name: 'demo-cart-after', width: 390, height: 844 } }],
                  },
                ]
              : []),
          ]);
        });
      },
      onKeep: async (id: string) => setFrontState((cur) => setProblemKept(cur, id, true)),
      onUndoKeep: async (id: string) => setFrontState((cur) => setProblemKept(cur, id, false)),
      onOpenOnComputer: () => notHere(),
    }),
    [],
  );
  const computer = { ...data.computer, evening: evening ?? data.computer.evening };
  const night = nightOf(computer, now);
  const working = rows.filter((r) => r.group === 'working').length;
  /** The next time when a clock shows that hour. */
  const silence = async (hour: number, lid?: boolean) => {
    const until = new Date();
    until.setHours(hour, 0, 0, 0);
    if (until.getTime() <= Date.now()) until.setDate(until.getDate() + 1);
    setEvening({ night: { since: Math.floor(Date.now() / 1000), until: until.getTime() / 1000, hour }, lid: lid ?? evening?.lid ?? false, lidAsks: false });
    return '';
  };

  const say = useCallback((text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 4000);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  const notHere = () => say(w.demo.notHere);

  const open = (next: Screen) => { setToast(''); setStack((s) => [...s, next]); };
  const openChat = (id: string) => (data.chats[id] ? open({ k: 'chat', id }) : notHere());
  const back = () => setStack((s) => s.slice(0, -1));
  const toTab = (next: Tab) => { setToast(''); setStack([]); setTab(next); };
  const decide = (allow: boolean) => { setDecidedAt(Date.now()); setDecision(allow ? 'allow' : 'reject'); };
  const go = (place: MorePlace) => {
    if (place === 'theme') setThemes(true);
    else if (HERE.includes(place)) open({ k: place as 'computer' });
    else notHere();
  };

  const goBack = useRef((): boolean => false);
  goBack.current = () => {
    if (report) { setReport(null); return true; }
    if (asking) { setAsking(false); return true; }
    if (adding) { setAdding(false); return true; }
    if (themes) { setThemes(false); return true; }
    if (top) { back(); return true; }
    if (tab !== 'start') { setTab('start'); return true; }
    return false;
  };
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => goBack.current());
    return () => sub.remove();
  }, []);

  const send = (id: string) => {
    const text = drafts[id]?.trim();
    if (!text) return;
    setDrafts((all) => ({ ...all, [id]: '' }));
    setQuotes((all) => ({ ...all, [id]: '' }));
    setWritten((all) => ({ ...all, [id]: [...(all[id] ?? []), demoReply(locale, withQuote(quotes[id], text), Date.now())] }));
  };

  /** Who answers in a conversation and where it runs. */
  const factsOf = (id: string) => {
    const row = rows.find((r) => r.session.slug === id);
    const bot = id === MORNING ? data.bots.bots[0] : undefined;
    return { row, bot, agent: row?.session.agent ?? 'claude', where: row ? `${row.session.project?.name}, ${w.conv.branch('main')}` : bot ? data.shop : w.noProjectSmall };
  };
  const options = (id: string) => {
    const { agent, bot, where } = factsOf(id);
    const later = () => { setAdding(false); notHere(); };
    return (
      <OptionsSheet
        w={w} onClose={() => setAdding(false)} onAttach={later} onCall={later} model={{ agent, name: DEMO_MODEL[agent], effort: w.effort.high, onPress: later }} permission={{ value: 'ask', onPress: later }}
        schedule={bot?.schedule ?? undefined} computer={data.computer.name} where={where}
      />
    );
  };

  const chatView = (id: string) => {
    const chat = data.chats[id];
    const { row, bot, agent, where } = factsOf(id);
    const mine = written[id] ?? NONE;
    const ask: Ask | null = id === CART && !decision ? { id: 'demo-ask', view: { full: ASK }, block: null, reason: null, where } : null;
    const traces: Trace[] = id === CART && decision ? [{ allow: decision === 'allow', what: ASK, at: decidedAt }] : NONE;
    return (
      <ChatScreen
        key={`${id}:${look}`} w={w} locale={locale} now={now} ask={ask} answering={false} terminalHint={false} onAnswer={decide} onTerminal={notHere} onStarter={notHere} onBack={back} onMenu={notHere} onTabs={() => toTab('sessions')}
        // The clipboard of the phone is not touched here either.
        onCopy={async () => { notHere(); return false; }} onQuote={(text) => setQuotes((all) => ({ ...all, [id]: quoteOf(text) }))} onStop={notHere} onRetry={notHere} onModel={notHere}
        reported={(started) => reported.has(`${id}:${started}`)} onReport={(turn, model) => setReport({ id: `${id}:${turn.started}`, answer: { text: answerOf(turn), agent: agentName(agent, w), model } })}
        chat={{
          agent: bot ? '' : agent, bot, title: row?.title ?? bot?.name ?? talks.find((t) => t.talk.id === id)?.title ?? data.voice.find((t) => t.id === id)?.title ?? '',
          turns: [...chat.turns, ...mine], busy: chat.busy && !mine.length, cut: false, from: row ? where : undefined, began: chat.began, model: DEMO_MODEL[agent], effort: w.effort.high, message: null, waiting: NONE, traces,
        }}
        composer={(
          <Composer
            w={w} hint={bot ? w.botHint : w.conv.writeTo(agentName(agent, w))} draft={drafts[id] ?? ''} onDraft={(text) => setDrafts((all) => ({ ...all, [id]: text }))} files={NONE} onRemoveFile={notHere} onAdd={() => setAdding(true)}
            quote={quotes[id] || undefined} onDropQuote={() => setQuotes((all) => ({ ...all, [id]: '' }))} dictating={false} interim="" onDictate={notHere} sending={false} onSend={() => send(id)}
          />
        )}
      />
    );
  };

  const screen = () => {
    switch (top?.k) {
      case 'chat': return chatView(top.id);
      case 'front': return (
        <FrontMobileFlow
          projectName={top.name}
          state={frontState}
          loader={demoFrontLoader}
          actions={demoFrontActions}
          locale={locale}
          onBack={back}
        />
      );
      case 'computer': return (
        <ComputerScreen w={w} computer={data.computer} frame={null} drawn={<DrawnScreen />} screenNote={null} onControl={() => open({ k: 'remote' })} onAct={notHere} onAwake={notHere} onAccess={notHere} onBack={back} />
      );
      case 'remote': return (
        <RemoteScreen
          w={w} frame={FRAME} drawn={<DrawnScreen />} note={w.demo.screenNote} pointer={pointer} error="" onClipboard={notHere} onFull={notHere} onClose={back} onSharp={() => {}} dictating={false} onDictate={notHere} dictated={null}
          onMove={(dx, dy) => setPointer((p) => ({ x: Math.min(DRAWN.w, Math.max(0, p.x + dx)), y: Math.min(DRAWN.h, Math.max(0, p.y + dy)) }))}
          // The pointer moves, but there is nothing on the drawing to click or to write in.
          onSend={(...events) => { if (events.some((e) => e.kind === 'keys' || e.kind === 'type')) notHere(); }}
        />
      );
      case 'bots': return (
        <BotsScreen w={w} locale={locale} now={now} data={data.bots} banner={null} online message={null} busy={false} onOpen={(b) => openChat(`bot:${b.id}`)} onTeam={notHere} onDot={notHere} onNew={notHere} onRun={notHere} onMenu={notHere} onBack={back} />
      );
      case 'usage': return <UsageScreen w={w} locale={locale} now={now} accounts={data.usage} banner={null} message={null} onBack={back} />;
      case 'settings': return (
        <SettingsScreen
          w={w} locale={locale} onLocale={setLocale} look={look} onTheme={() => setThemes(true)} notices={false} noticesNote={w.demo.noNotices} onNotices={notHere} phoneEars onPhoneEars={notHere} ntfy={null} computer={data.computer.name} onRemote={notHere}
          onUpdate={notHere} onPolicy={() => { void Linking.openURL(policyUrl(locale)).catch(() => say(w.policyFailed)); }} onBack={back}
        />
      );
    }
    const tree: TreeProps = {
      w, locale, now, places: placed, computer: data.computer.name, online: true, message: null,
      waits: waiting, onWait: (x) => openChat(x.id),
      onComputer: () => open({ k: 'computer' }), onOpen: openChat, onNew: notHere, onProject: notHere,
      frontByProject,
      onOpenFront: (place) => open({ k: 'front', path: place.path, name: place.name }),
    };
    switch (tab) {
      case 'sessions': return <SessionsScreen {...tree} banner={null} onSearch={notHere} />;
      case 'talks': return (
        <TalksScreen w={w} locale={locale} now={now} banner={null} view={talkView} onView={setTalkView} talks={talkRows(data.talks, w, query)} days={voiceDays(data.voice, now, w, query)} count={talkView === 'voice' ? data.voice.length : talks.length} query={query} onQuery={setQuery} message={null} online onOpen={openChat} onMore={notHere} onNew={notHere} />
      );
      case 'mockups': return <MockupsScreen w={w} locale={locale} now={now} mockups={NONE} message={null} banner={null} read={() => Promise.reject(new Error('demo'))} onOpen={notHere} />;
      case 'more': return <MoreScreen w={w} computer={data.computer.name} state={computerState(data.computer, w)} bots={data.bots.bots.length} swarms={{ name: swarmTr(locale)('Roje'), count: 0 }} unread={0} look={look} awake onAwake={notHere} onOpen={go} />;
      default: return (
        <HomeScreen
          w={w} locale={locale} now={now} greeting={night ? w.evening.until(night.hour) : greeting(new Date(now), '', w)} note={night ? w.evening.silent(working) : w.nowRuns(working, waiting.length)} silent={!!night} online loading={false} message={null} banner={null}
          evening={night ? (
            <EveningCard
              w={w} busy={false} gathered={{ finished: rows.filter((r) => r.group === 'ready').length, decide: waiting.length, stopped: 0 }}
              onBack={() => setEvening((e) => e && { ...e, night: null })} onHour={() => setAsking(true)}
            />
          ) : <EveningRow w={w} onPress={() => setAsking(true)} />}
          bell={<IconButton d={ICON.bell} label={w.notifications} onPress={notHere} />} listed={0} onList={notHere} waits={waiting} busy={false} onAllow={() => decide(true)} onReject={() => decide(false)} onWait={(x: Wait) => openChat(x.id)}
          places={placed} talks={NONE} usage={data.usage} toReview={0} onNew={notHere} onTalks={() => toTab('talks')} onTalk={openChat} onVoice={notHere} onOpen={openChat} onSessions={() => toTab('sessions')} onAccounts={() => open({ k: 'usage' })}
          onMockups={() => toTab('mockups')} onSearch={notHere}
        />
      );
    }
  };

  const whole = !!top && WHOLE.includes(top.k);
  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <StatusBar style={look === 'light' ? 'dark' : 'light'} />
      <DemoBar w={w} onExit={onExit}>
        <View style={{ flex: 1 }}>{screen()}</View>
        {whole ? null : <Tabs w={w} tab={tab} waiting={waiting.length} toReview={0} onOpen={toTab} />}
        {themes ? (
          <ListSheet
            w={w} title={w.theme} note={w.themeNote} onClose={() => setThemes(false)}
            items={([['obsidian', ICON.moon], ['light', ICON.sun]] as const).map(([id, d]) => ({ d, name: w.looks[id][0], note: w.looks[id][1], on: look === id, run: () => { setLook(id); setThemes(false); } }))}
          />
        ) : null}
        {asking ? <EveningSheet w={w} computer={computer} night={night} plan={planOf(rows, waiting, data.bots.bots, w)} onStart={silence} onClose={() => setAsking(false)} /> : null}
        {adding && top?.k === 'chat' ? options(top.id) : null}
        {report ? <ReportSheet w={w} answer={report.answer} onSent={() => setReported((all) => new Set([...all, report.id]))} onClose={() => setReport(null)} /> : null}
        <Toast message={toast} bottom={top?.k === 'chat' ? 100 : whole ? 20 : 76} closeLabel={w.close} onDismiss={() => setToast('')} />
      </DemoBar>
    </View>
  );
}
