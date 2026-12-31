import type { ReactNode } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import type { PhoneUsage } from '@desk2/protocol';
import { Limits } from './ListScreens';
import { FromLine } from './FromLine';
import { liveProjects, type Place, type SessionRow, type TalkRow, type Wait } from './logic';
import { useSettled } from './settled';
import { TalkLine } from './Talks';
import { Badge, Button, C, Count, Empty, Group, Icon, IconButton, ICON, Link, Mark, MEDIUM, NARROW, Page, Row, Scroll, SearchField, STRONG, T, themed, Top, type Tone } from './ui';
import type { Words } from './words';

/** The computer does not answer: what is shown is old, and here is how to wake it. */
export function Offline({ w, name, note, waking, canWake, onWake, flat }: { w: Words; name: string; note: string; waking: boolean; canWake: boolean; onWake: () => void; flat?: boolean }) {
  return (
    <View accessibilityLiveRegion="polite" style={[s.offline, flat && { marginHorizontal: 0, marginTop: 0, marginBottom: 0 }]}>
      <Icon d={ICON.moon} color={C.muted} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <T look="sm" style={STRONG}>{w.silent(name)}</T>
        <T look="sm" muted>{note}</T>
      </View>
      {canWake ? <Button kind="main" label={waking ? w.wakingShort : w.wake} disabled={waking} onPress={onWake} /> : null}
    </View>
  );
}

/** After "Stop" in the notification of Android: what does not come now, and the way back. */
export function StoppedCard({ w, onResume, onLeave }: { w: Words; onResume: () => void; onLeave: () => void }) {
  return (
    <Group>
      <View style={{ paddingTop: 14, paddingHorizontal: 16, paddingBottom: 12 }}>
        <T accessibilityRole="header" style={STRONG}>{w.stoppedTitle}</T>
        <T muted style={{ marginTop: 4, fontSize: 14, lineHeight: 20 }}>{w.stoppedText}</T>
        <View style={s.buttons}>
          <Button wrap kind="main" label={w.resumeNotices} onPress={onResume} />
          <Button wrap label={w.leaveOff} onPress={onLeave} />
        </View>
      </View>
    </Group>
  );
}

export const badgeOf = (row: SessionRow, w: Words): [string, Tone] =>
  (row.group === 'waiting' ? [w.badges.waiting, 'waiting'] : row.group === 'working' ? [w.badges.working, 'busy'] : [w.badges.ready, 'done']);

/** One row of the box of decisions: what only the user can move on. What is allowed here is shown here whole; anything longer opens its conversation. */
function WaitRow({ w, wait, busy, onAllow, onReject, onOpen }: { w: Words; wait: Wait; busy: boolean; onAllow: () => void; onReject: () => void; onOpen: () => void }) {
  return (
    <View style={s.wait}>
      <FromLine from={wait.from} />
      <T accessibilityRole="header" numberOfLines={2} style={STRONG}>{wait.title}</T>
      <T look="sm" color={C.waiting} style={MEDIUM}>{wait.ring ? w.fleet.rings : wait.kind === 'approval' ? w.asksApproval : w.asksQuestion}</T>
      {wait.text ? <T look="sm" muted numberOfLines={wait.whole ? undefined : 4} style={{ marginTop: 4 }}>{wait.text}</T> : null}
      {wait.code ? <View style={s.code}><T mono look="sm" numberOfLines={wait.whole ? undefined : 4}>{wait.code}</T></View> : null}
      <View style={s.buttons}>
        {wait.kind === 'approval' ? (
          <>
            {wait.whole ? <Button kind="main" label={w.allow} disabled={busy} onPress={onAllow} style={s.answer} /> : null}
            <Button label={w.reject} disabled={busy} onPress={onReject} />
            <Button kind={wait.whole ? 'quiet' : 'main'} label={w.openIt} onPress={onOpen} />
          </>
        ) : <Button kind="main" label={wait.ring ? w.openIt : w.reply} onPress={onOpen} />}
      </View>
    </View>
  );
}

export function HomeScreen({ w, locale, now, greeting, note, online, loading, message, banner, evening, silent, stopped, bell, listed, onList, waits, busy, onAllow, onReject, onWait, places, talks, usage, usageLost, toReview, onNew, onTalks, onTalk, onVoice, onOpen, onSessions, onAccounts, onMockups, onSearch }: {
  w: Words; locale: string; now: number; greeting: string; note: string; online: boolean; loading: boolean; message: string | null; banner: ReactNode;
  /** "Done for today", or the silence. */
  evening?: ReactNode;
  /** While it is silent the first screen asks for nothing: what waits is only counted. */
  silent?: boolean;
  /** The card about stopped notifications. */
  stopped?: ReactNode;
  /** The way to the inbox, next to the search. */
  bell?: ReactNode;
  /** How much waits only in the inbox, when no card here says it. */
  listed: number; onList: () => void;
  waits: Wait[]; busy: boolean; onAllow: (wait: Wait) => void; onReject: (wait: Wait) => void; onWait: (wait: Wait) => void;
  places: Place[]; talks: TalkRow[]; usage: PhoneUsage[]; toReview: number;
  /** Why the limits of the accounts did not come with the last question. */
  usageLost?: string | null;
  onNew: () => void; onTalks: () => void; onTalk: (id: string) => void; onVoice: () => void; onOpen: (slug: string) => void;
  onSessions: () => void; onAccounts: () => void; onMockups: () => void; onSearch: () => void;
}) {
  const live = liveProjects(places, !silent && waits.length > 0);
  const limits = usage.some((a) => a.windows.length);
  const { width } = useWindowDimensions();
  /** By day the silence is far from the finger; in the evening, and while it lasts, it comes first. */
  const late = !!silent || new Date(now).getHours() >= 17 || new Date(now).getHours() < 5;
  const still = useSettled([late, !!stopped, !!banner, ...waits.map((x) => `${x.id}:${x.request ?? ''}:${x.text}:${x.code}`)].join('\n'));
  const empty = !silent && !waits.length && !listed && !live.length && !talks.length && !limits && !toReview;
  return (
    <Page>
      <Scroll middle={empty}>
        {banner}
        <Top title={greeting} note={empty && !message && !loading ? w.startNote : note}>{bell}<IconButton d={ICON.search} label={w.search} onPress={onSearch} /></Top>
        {stopped ? <View style={{ marginTop: -4, marginBottom: 14 }}>{stopped}</View> : null}
        {late ? evening : null}
        <View style={[s.actions, width < NARROW && { gap: 4 }]}>
          <Button kind="main" d={ICON.plus} label={w.newSession} disabled={!online} onPress={onNew} style={s.action} />
          <Button d={ICON.chat} label={w.talk1} onPress={onTalks} style={s.action} />
          <Button d={ICON.wave} label={w.speak} disabled={!online} onPress={onVoice} style={s.action} />
        </View>
        {waits.length && !silent ? (
          <Group plain name={w.isWaiting} right={<Count n={waits.length} waiting />}>
            <View style={s.box}>
              {waits.map((wait, i) => <View key={`${wait.from?.node ?? ''}:${wait.id}:${wait.request ?? ''}`} style={i ? s.ruled : null}><WaitRow w={w} wait={wait} busy={busy || !still} onAllow={() => onAllow(wait)} onReject={() => onReject(wait)} onOpen={() => onWait(wait)} /></View>)}
            </View>
          </Group>
        ) : null}
        {listed && !silent ? <Group><Row d={ICON.bell} title={w.isWaiting} label={`${w.isWaiting}: ${listed}`} right={<Count n={listed} waiting />} onPress={onList} /></Group> : null}
        {live.length ? (
          <Group name={w.liveProjects} right={<Link label={w.allSessions} onPress={onSessions} />}>
            {live.map(({ place, branch, row }) => {
              const [text, tone] = badgeOf(row, w);
              return (
                <Row
                  key={place.path} left={<View style={{ width: 28, alignItems: 'center' }}><Icon d={ICON.folder} color={place.color} /></View>} title={place.name} label={[place.name, branch, row.title, text].filter(Boolean).join(', ')} onPress={() => onOpen(row.session.slug)}
                  note={<T look="sm" one muted>{[row.title, branch].filter(Boolean).join(' · ')}</T>}
                  right={online ? <Badge text={text} tone={tone} /> : undefined}
                />
              );
            })}
          </Group>
        ) : null}
        {toReview && !silent ? <Group><Row d={ICON.mockups} title={w.tabMockups} note={w.toReview(toReview)} onPress={onMockups} /></Group> : null}
        {limits ? <Group name={w.limits} right={<Link label={w.manageAccounts} onPress={onAccounts} />}><Limits short w={w} locale={locale} now={now} lost={!online || !!usageLost} accounts={usage} /></Group>
          // Without a word the lack of an answer would look like the lack of limits.
          : usageLost && !empty ? <Group name={w.limits}><T look="sm" muted style={{ paddingVertical: 12, paddingHorizontal: 14 }}>{usageLost}</T></Group> : null}
        {talks.length ? <Group name={w.recentTalks}>{talks.slice(0, 3).map((row) => <TalkLine key={row.talk.id} w={w} locale={locale} now={now} row={row} onPress={() => onTalk(row.talk.id)} />)}</Group> : null}
        {late ? null : evening}
        {empty ? message || loading ? <Empty text={message ?? w.loading} /> : <Empty d={ICON.home} title={w.nothingWaitsTitle} text={w.nothingWaitsText} /> : null}
      </Scroll>
    </Page>
  );
}

/** One place to find a session, a project or a conversation, or to start something. */
export function SearchScreen({ w, query, onQuery, sessions, places, talks, now, locale, onOpen, onProject, onTalk, actions, onBack }: {
  w: Words; locale: string; now: number; query: string; onQuery: (text: string) => void; sessions: SessionRow[]; places: Place[]; talks: TalkRow[];
  onOpen: (slug: string) => void; onProject: (place: Place) => void; onTalk: (id: string) => void; actions: { d: string; name: string; run: () => void }[]; onBack: () => void;
}) {
  const wanted = query.trim().toLocaleLowerCase();
  const found = actions.filter((a) => a.name.toLocaleLowerCase().includes(wanted));
  return (
    <Page>
      <Scroll>
        <Top title={w.search} onBack={onBack} backLabel={w.back} />
        <SearchField autoFocus label={w.searchAll} value={query} onChange={onQuery} />
        {sessions.length ? (
          <Group name={w.tabSessions}>
            {sessions.slice(0, wanted ? 30 : 5).map((row) => {
              const [text, tone] = badgeOf(row, w);
              return <Row key={row.session.slug} left={<Mark agent={row.session.agent} crown={row.session.manager} />} title={row.title} note={row.session.project?.name ?? row.line} onPress={() => onOpen(row.session.slug)} right={<Badge text={text} tone={tone} />} />;
            })}
          </Group>
        ) : null}
        {wanted && places.length ? <Group name={w.projects}>{places.map((p) => <Row key={p.path} d={ICON.folder} title={p.name} note={p.path} onPress={() => onProject(p)} />)}</Group> : null}
        {wanted && talks.length ? <Group name={w.talks}>{talks.map((row) => <TalkLine key={row.talk.id} w={w} locale={locale} now={now} row={row} onPress={() => onTalk(row.talk.id)} />)}</Group> : null}
        {found.length ? <Group name={w.actions}>{found.map((a) => <Row key={a.name} d={a.d} title={a.name} onPress={a.run} />)}</Group> : null}
        {wanted && !sessions.length && !places.length && !talks.length && !found.length ? <Empty text={w.nothingFound} /> : null}
      </Scroll>
    </Page>
  );
}

const s = themed(() => StyleSheet.create({
  offline: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 4, marginHorizontal: 12, marginBottom: 8, paddingVertical: 12, paddingHorizontal: 12, borderWidth: 1, borderColor: C.edge, borderRadius: 12, backgroundColor: C.card },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 4, paddingHorizontal: 16 },
  action: { flexGrow: 1, paddingHorizontal: 4, gap: 4 },
  box: { borderWidth: 1, borderColor: C.waitingLine, borderRadius: 12, backgroundColor: C.card, overflow: 'hidden' },
  ruled: { borderTopWidth: 1, borderTopColor: C.line },
  wait: { padding: 12 },
  answer: { flexGrow: 1 },
  code: { marginTop: 8, paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, backgroundColor: C.raised },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
}));
