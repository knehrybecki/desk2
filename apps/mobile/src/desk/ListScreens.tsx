import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { PhoneBot, PhoneBots, PhoneHelper, PhoneUsage } from '@desk2/protocol';
import { FONTS } from '../theme';
import { BotFace } from './BotFace';
import { ago, agentName, type AskRow, type Place, type SessionRow, type TalkRow } from './logic';
import { Action, C, Card, Empty, Glow, Icon, IconButton, ICON, Mark, MEDIUM, Page, Row, Section, STRONG, T, Top } from './ui';
import type { Words } from './words';

export type Tab = 'home' | 'bots' | 'computer' | 'usage';

export function Tabs({ w, tab, waiting, onOpen, onMore }: {
  w: Words; tab: Tab; waiting: number; onOpen: (tab: Tab) => void; onMore: () => void;
}) {
  const insets = useSafeAreaInsets();
  const all: [Tab | 'more', string, string][] = [
    ['home', w.tabSessions, ICON.sessions], ['bots', w.tabBots, ICON.bots], ['computer', w.tabComputer, ICON.computer],
    ['usage', w.tabUsage, ICON.usage], ['more', w.tabMore, ICON.menu],
  ];
  return (
    <View accessibilityRole="tablist" accessibilityLabel={w.mainScreens} style={[s.tabs, { paddingBottom: Math.max(8, insets.bottom), paddingLeft: 4 + insets.left, paddingRight: 4 + insets.right }]}>
      {all.map(([id, name, icon]) => {
        const on = id === tab;
        const count = id === 'home' ? waiting : 0;
        return (
          <Pressable
            key={id} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={count ? `${name}, ${w.waitCount(count)}` : name}
            onPress={() => (id === 'more' ? onMore() : onOpen(id))} style={s.tab}
          >
            <View style={[s.tabIcon, on && { backgroundColor: C.tint }]}><Icon d={icon} size={23} width={on ? 2.1 : 1.7} color={on ? C.brand : C.muted} /></View>
            {count ? <View style={s.count}><T style={s.countText}>{String(count)}</T></View> : null}
            <T one color={on ? C.text : C.muted} style={{ fontSize: 12, lineHeight: 16, ...MEDIUM }}>{name}</T>
          </Pressable>
        );
      })}
    </View>
  );
}

export type Part = 'projects' | 'talks';

const Under = () => <Icon d={ICON.under} size={16} width={2} color={C.muted} />;

/** The agent of a session: with a crown when it leads others, with an arrow when another one opened it. */
function Sign({ row }: { row: SessionRow & { depth?: number } }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      {row.depth ? <Under /> : null}
      <Mark agent={row.session.agent} crown={row.session.manager} />
    </View>
  );
}

const spoken = (row: SessionRow & { depth?: number }, w: Words) =>
  [row.title, row.session.manager ? w.manager : '', row.depth ? w.subsession : '', row.line].filter(Boolean).join(', ');

/** A sub-agent inside a session: only to be seen, it has no conversation of its own. */
function HelperRow({ w, helper, indent }: { w: Words; helper: PhoneHelper; indent: number }) {
  const state = w.helperStates[helper.status];
  return (
    <View accessible accessibilityLabel={[w.helper, helper.name, helper.task, state].filter(Boolean).join(', ')} style={[s.helper, { paddingLeft: indent }]}>
      <Under />
      <T look="xs" one style={{ flex: 1 }}><T look="xs" style={MEDIUM}>{helper.name}</T>{helper.task ? <T look="xs" muted>{`  ${helper.task}`}</T> : null}</T>
      <T look="xs" color={helper.status === 'failed' ? C.minus : helper.status === 'running' ? C.brand : C.muted}>{state}</T>
    </View>
  );
}

function PlaceBlock({ w, locale, now, place, onOpen, onNew }: {
  w: Words; locale: string; now: number; place: Place; onOpen: (slug: string) => void; onNew: () => void;
}) {
  const [open, setOpen] = useState(true);
  return (
    <View>
      <View style={s.place}>
        <Pressable
          accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={[place.name, place.waiting ? w.waits(place.waiting) : ''].filter(Boolean).join(', ')}
          onPress={() => setOpen(!open)} style={s.placeName}
        >
          <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: place.color }} />
          <T one style={{ flexShrink: 1, fontSize: 17, ...STRONG }}>{place.name}</T>
          {place.waiting ? <T look="xs" color={C.waiting} style={STRONG}>{w.waits(place.waiting)}</T> : null}
          <View style={{ flex: 1 }} />
          <Icon d={open ? ICON.down : ICON.right} size={16} width={2} color={C.muted} />
        </Pressable>
        <IconButton label={w.newIn(place.name)} onPress={onNew}><Icon d={ICON.plus} size={20} width={2} color={C.muted} /></IconButton>
      </View>
      {open ? place.branches.map((b) => (
        <View key={b.name}>
          {b.name ? <View style={s.branch}><Icon d={ICON.branch} size={14} width={2} color={C.muted} /><T look="xs" mono muted one style={{ flexShrink: 1 }}>{b.name}</T></View> : null}
          {b.rows.map((row) => {
            const indent = 36 + Math.min(row.depth, 3) * 16;
            return (
              <View key={row.session.slug}>
                <Row
                  min={60} indent={indent} left={<Sign row={row} />} title={row.title} note={row.line} label={spoken(row, w)} bold={row.group === 'waiting' || row.fresh}
                  noteColor={row.group === 'waiting' ? C.waiting : row.fresh ? C.done : undefined} onPress={() => onOpen(row.session.slug)}
                  right={row.session.lastActiveTs ? <T look="xs" muted style={s.when}>{ago(row.session.lastActiveTs * 1000, now, w, locale)}</T> : null}
                />
                {row.session.helpers?.map((h) => <HelperRow key={h.id} w={w} helper={h} indent={indent + 16} />)}
              </View>
            );
          })}
        </View>
      )) : null}
    </View>
  );
}

function Fab({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [s.fab, pressed && { opacity: 0.8 }]}>
      <Glow radius={20} />
      <Icon d={ICON.plus} size={26} width={2} color={C.ink} />
    </Pressable>
  );
}

/** The way to talk instead of writing. The main agent on the computer answers. */
function CallCard({ w, onCall }: { w: Words; onCall: () => void }) {
  return (
    <View style={s.call}>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <T style={{ fontSize: 18, lineHeight: 24, ...STRONG }}>{w.talk}</T>
        <T look="sm" muted>{w.callNote}</T>
      </View>
      <Action d={ICON.phone} label={w.talk} size={56} onPress={onCall} />
    </View>
  );
}

/** The bots in one line, by their faces. */
function BotStrip({ w, bots, onBot }: { w: Words; bots: PhoneBot[]; onBot: (bot: PhoneBot) => void }) {
  return (
    <>
      <Section name={w.yourBots} />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 4, paddingHorizontal: 10 }}>
        {bots.map((bot) => (
          <Pressable key={bot.id} accessibilityRole="button" accessibilityLabel={`${bot.name}, ${botLine(bot, w)}`} onPress={() => onBot(bot)} style={({ pressed }) => [s.stripBot, pressed && { opacity: 0.7 }]}>
            <View style={[s.ring, { borderColor: bot.state === 'waiting' ? C.waiting : bot.state === 'working' ? C.brand : 'transparent' }]}><BotFace bot={bot} busy={botWorks(bot)} /></View>
            <T look="xs" muted one style={{ textAlign: 'center' }}>{bot.name}</T>
          </Pressable>
        ))}
      </ScrollView>
    </>
  );
}

export function HomeScreen({ w, locale, now, status, online, part, onPart, loading, message, places, talks, waiting, asks, onAsk, bots, query, onQuery, onOpen, onBot, onCall, onNew, onNewTalk, onComputer }: {
  w: Words; locale: string; now: number; status: string; online: boolean; part: Part; onPart: (part: Part) => void; loading: boolean;
  /** Why there is nothing to show (no right, Desk locked, no connection). */
  message: string | null;
  places: Place[]; talks: TalkRow[]; query: string | null; onQuery: (q: string | null) => void;
  /** The sessions that ask for something, from every project. */
  waiting: SessionRow[];
  /** Questions that belong to none of the sessions. */
  asks: AskRow[]; onAsk: (id: string) => void;
  bots: PhoneBot[]; onBot: (bot: PhoneBot) => void; onCall: () => void;
  onOpen: (slug: string) => void;
  /** `project`: the folder of the project whose plus was pressed. */
  onNew: (project?: string) => void; onNewTalk: () => void; onComputer: () => void;
}) {
  const inTalks = part === 'talks';
  const count = inTalks ? talks.length : places.length;
  return (
    <Page>
      {query === null ? (
        <Top title={w.tabSessions}><IconButton d={ICON.search} label={w.search} onPress={() => onQuery('')} /></Top>
      ) : (
        <Top middle={(
          <TextInput
            autoFocus value={query} onChangeText={onQuery} accessibilityLabel={w.searchField} placeholder={w.searchField} placeholderTextColor={C.muted}
            style={s.search} returnKeyType="search"
          />
        )}>
          <IconButton d={ICON.close} label={w.close} onPress={() => onQuery(null)} />
        </Top>
      )}
      <Pressable accessibilityRole="button" onPress={onComputer} style={s.status}>
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: online ? C.online : '#6A7083' }} />
        <T look="sm" muted one style={{ flex: 1 }}>{status}</T>
      </Pressable>
      <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 84 }}>
        {query === null ? (
          <>
            {online ? <CallCard w={w} onCall={onCall} /> : null}
            {waiting.length + asks.length ? (
              <>
                <Section name={w.isWaiting} count={waiting.length + asks.length} />
                <Card style={{ borderColor: 'rgba(240,180,91,0.4)' }}>
                  {asks.map((row) => (
                    <Row key={row.id} left={<Mark agent={row.agent} />} title={row.title} note={row.line} noteColor={C.waiting} bold onPress={() => onAsk(row.id)} right={<Icon d={ICON.right} size={16} width={2} color={C.muted} />} />
                  ))}
                  {waiting.map((row) => (
                    <Row key={row.session.slug} left={<Sign row={row} />} title={row.title} note={row.line} label={spoken(row, w)} noteColor={C.waiting} bold onPress={() => onOpen(row.session.slug)} right={<Icon d={ICON.right} size={16} width={2} color={C.muted} />} />
                  ))}
                </Card>
              </>
            ) : null}
            {bots.length ? <BotStrip w={w} bots={bots} onBot={onBot} /> : null}
          </>
        ) : null}
        <View accessibilityRole="tablist" accessibilityLabel={w.kinds} style={s.seg}>
          {([['projects', w.projects], ['talks', w.talks]] as const).map(([id, name]) => (
            <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: id === part }} accessibilityLabel={name} onPress={() => onPart(id)} style={[s.segButton, id === part && { backgroundColor: C.tint }]}>
              <T color={id === part ? C.brand : C.muted} style={{ fontSize: 15, ...MEDIUM }}>{name}</T>
            </Pressable>
          ))}
        </View>
        {message && !count ? <Empty text={message} /> : null}
        {!message && !count ? <Empty text={loading ? w.loading : query ? w.nothingFound : inTalks ? w.noTalks : w.noSessions} /> : null}
        {inTalks ? talks.map(({ talk, title, line }) => (
          <Row
            key={talk.id} left={<Mark agent={talk.agent} />} title={title} note={line} bold={talk.state === 'waiting'} noteColor={talk.state === 'waiting' ? C.waiting : undefined}
            onPress={() => onOpen(talk.id)} right={<T look="xs" muted style={s.when}>{ago(talk.at, now, w, locale)}</T>}
          />
        )) : places.map((place) => <PlaceBlock key={place.path} w={w} locale={locale} now={now} place={place} onOpen={onOpen} onNew={() => onNew(place.path)} />)}
      </ScrollView>
      <Fab label={inTalks ? w.newTalk : w.newSession} onPress={() => (inTalks ? onNewTalk() : onNew())} />
    </Page>
  );
}

export const botWorks = (bot: PhoneBot) => bot.state === 'working' || bot.last?.status === 'running';

export function botLine(bot: PhoneBot, w: Words): string {
  if (bot.state === 'waiting') return w.isWaiting;
  if (bot.state === 'working') return w.botRunning;
  if (bot.paused) return w.paused;
  if (!bot.last) return bot.schedule || w.botNever;
  if (bot.last.status === 'running') return w.botRunning;
  const plain = bot.last.status === 'failed' ? w.botFailed : bot.last.status === 'skipped' ? w.botSkipped : w.isReady;
  return bot.last.summary || plain;
}

export function BotsScreen({ w, locale, now, data, message, onOpen, onTeam, onDot, onNew }: {
  w: Words; locale: string; now: number; data: PhoneBots | null; message: string | null;
  onOpen: (bot: PhoneBot) => void; onTeam: () => void; onDot: () => void; onNew: () => void;
}) {
  const bots = data?.bots ?? [];
  // An older Desk only lists and runs them.
  const writes = !!data && data.dot !== undefined;
  return (
    <Page>
      <Top title={w.tabBots} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 84 }}>
        {data?.dot ? (
          <Row
            min={76} left={<View style={[s.face, { backgroundColor: C.text }]}><Icon d={ICON.dot} size={22} color={C.bg} /></View>} title={`${data.dot.name} (ChatGPT)`}
            note={data.dot.connected ? w.dotNote : w.dotOff} onPress={data.dot.connected ? onDot : undefined}
          />
        ) : null}
        {writes && bots.length ? (
          <Row min={76} left={<View style={[s.face, { backgroundColor: C.button }]}><Icon d={ICON.team} size={22} /></View>} title={w.team} note={w.teamNote(bots.length)} onPress={onTeam} />
        ) : null}
        {bots.length ? <Section name={w.yourBots} count={bots.length} /> : <Empty text={message ?? (data ? w.noBots : w.loading)} />}
        {bots.map((bot) => (
          <Row
            key={bot.id} min={76} left={<BotFace bot={bot} busy={botWorks(bot)} />} title={bot.name} note={botLine(bot, w)}
            noteColor={bot.state === 'waiting' ? C.waiting : !bot.paused && bot.last?.status === 'failed' ? C.minus : undefined} onPress={() => onOpen(bot)}
            right={bot.last ? <T look="xs" muted>{bot.last.status === 'running' ? w.now : ago(bot.last.ended ?? bot.last.started, now, w, locale)}</T> : null}
          />
        ))}
      </ScrollView>
      {writes ? <Fab label={w.newBot} onPress={onNew} /> : null}
    </Page>
  );
}

/** The hour, and the day when it is not today. */
function clock(then: number, now: number, locale: string): string {
  const lang = locale === 'en' ? 'en-GB' : 'pl-PL';
  const when = new Date(then);
  const hour = when.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' });
  return when.toDateString() === new Date(now).toDateString() ? hour : `${when.toLocaleDateString(lang, { day: 'numeric', month: 'short' })}, ${hour}`;
}

export function UsageScreen({ w, locale, now, accounts, message }: {
  w: Words; locale: string; now: number; accounts: PhoneUsage[] | null; message: string | null;
}) {
  const shown = accounts?.filter((a) => a.windows.length) ?? [];
  return (
    <Page>
      <Top title={w.tabUsage} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 12, paddingTop: 8, paddingBottom: 20 }}>
        {!shown.length ? <Empty text={message ?? (accounts ? w.noUsage : w.loading)} /> : null}
        {shown.map((a) => (
          <Card key={`${a.agent}:${a.account}`} style={{ padding: 16, gap: 14 }}>
            <View style={{ gap: 1 }}>
              <T bold>{agentName(a.agent, w)}</T>
              {shown.filter((b) => b.agent === a.agent).length > 1 ? <T look="xs" muted one>{a.name || w.account}</T> : null}
            </View>
            {a.windows.map((v) => {
              const used = Math.min(100, Math.max(0, Math.round(v.usedPercent)));
              return (
                <View key={v.label} style={{ gap: 7 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
                    <T look="sm">{v.label === '5h' ? w.hours5 : v.label === '7d' ? w.week : v.label}</T>
                    <T look="sm" muted one style={{ flexShrink: 1 }}>{w.left(100 - used)}{v.resetsAt * 1000 > now ? `, ${w.resets(clock(v.resetsAt * 1000, now, locale))}` : ''}</T>
                  </View>
                  <View style={{ height: 6, borderRadius: 3, backgroundColor: C.round }}>
                    <View style={{ height: 6, borderRadius: 3, width: `${used}%`, backgroundColor: used > 60 ? C.waiting : C.brand }} />
                  </View>
                </View>
              );
            })}
          </Card>
        ))}
      </ScrollView>
    </Page>
  );
}

const s = StyleSheet.create({
  tabs: { flexDirection: 'row', paddingTop: 6, borderTopWidth: 1, borderTopColor: C.line, backgroundColor: C.bg },
  tab: { flex: 1, minHeight: 48, alignItems: 'center', gap: 3 },
  tabIcon: { width: 52, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  count: { position: 'absolute', top: -3, left: '50%', marginLeft: 6, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5, backgroundColor: C.badge, alignItems: 'center' },
  countText: { color: '#fff', fontSize: 11, lineHeight: 18 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 32, paddingHorizontal: 16, marginTop: -6 },
  search: { flex: 1, height: 44, marginLeft: 8, borderRadius: 22, paddingHorizontal: 16, backgroundColor: C.raised, color: C.text, fontFamily: FONTS.sans, fontSize: 16 },
  call: { flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 8, marginHorizontal: 16, padding: 16, borderRadius: 24, backgroundColor: C.card, borderWidth: 1, borderColor: C.edge },
  stripBot: { width: 80, alignItems: 'center', gap: 4 },
  ring: { padding: 3, borderRadius: 28, borderWidth: 2 },
  seg: { flexDirection: 'row', gap: 4, marginTop: 18, marginHorizontal: 16, marginBottom: 4, padding: 4, borderRadius: 22, backgroundColor: C.card },
  segButton: { flex: 1, minHeight: 40, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  place: { flexDirection: 'row', alignItems: 'center', paddingTop: 12, paddingLeft: 16, paddingRight: 8 },
  placeName: { flex: 1, minWidth: 0, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 },
  branch: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingTop: 4, paddingBottom: 2, paddingLeft: 36, paddingRight: 16 },
  helper: { minHeight: 32, flexDirection: 'row', alignItems: 'center', gap: 8, paddingRight: 16 },
  when: { alignSelf: 'flex-start', paddingTop: 3 },
  fab: { position: 'absolute', right: 16, bottom: 16, width: 56, height: 56, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  face: { width: 44, height: 44, borderRadius: 22, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
});
