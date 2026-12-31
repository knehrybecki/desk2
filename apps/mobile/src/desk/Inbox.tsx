import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import type { Notice, NoticeKind, PhoneBot, PhoneInbox } from '@desk2/protocol';
import { BotFace } from './BotFace';
import { FromLine } from './FromLine';
import { answersOf, bellOf, KINDS, nameOf, noConversation, partsOf } from './inboxLogic';
import type { InboxWords } from './inboxWords';
import { ago } from './logic';
import { useSettled } from './settled';
import { Button, C, Count, Empty, Group, Icon, IconButton, ICON, Link, Mark, MEDIUM, Page, Row, Scroll, STRONG, SwitchRow, T, themed, Top } from './ui';
import type { From } from './useOthers';
import type { Words } from './words';

/** The way to the list, with how much is there. */
export function Bell({ i, inbox, onPress }: { i: InboxWords; inbox: PhoneInbox; onPress: () => void }) {
  const { n, all, waits } = bellOf(inbox);
  return (
    <IconButton label={i.bell(all)} onPress={onPress}>
      <Icon d={ICON.bell} color={C.muted} />
      {n ? <View style={[s.number, { backgroundColor: waits ? C.waiting : C.muted }]}><T color={C.bg} allowFontScaling={false} style={{ fontSize: 11, lineHeight: 18, ...STRONG }}>{n > 99 ? '99+' : String(n)}</T></View> : null}
    </IconButton>
  );
}

/** Eight switches in the settings: what this and the other phones are told about. */
export function NoticeSwitches({ i, off, disabled, onChange }: { i: InboxWords; off: readonly string[]; disabled: boolean; onChange: (kind: NoticeKind, on: boolean) => void }) {
  return (
    <Group>
      {KINDS.map((kind) => {
        const on = !off.includes(kind);
        return <SwitchRow key={kind} title={kind === 'finished' ? i.sessionDone : i.kinds[kind]} on={on} disabled={disabled} onChange={() => onChange(kind, !on)} />;
      })}
    </Group>
  );
}

function Face({ n, bots }: { n: Notice; bots: readonly PhoneBot[] }) {
  if (n.chat.startsWith('mockup:')) return <Mark d={ICON.mockups} />;
  if (n.chat.startsWith('flow:')) return <Mark d={ICON.workflow} />;
  if (n.chat.startsWith('disk:')) return <Mark d={ICON.server} />;
  if (n.chat.startsWith('guardian:')) return <Mark d={ICON.bell} />;
  if (!n.chat.startsWith('bot:')) return <Mark agent={n.agent || 'claude'} />;
  const bot = bots.find((b) => `bot:${b.id}` === n.chat);
  return <BotFace bot={bot ?? { avatar: n.agent.startsWith('bot-') ? n.agent : '' }} row />;
}

function KindLine({ i, n }: { i: InboxWords; n: Notice }) {
  const bad = n.kind === 'failed';
  const waits = n.part === 'waiting';
  return (
    <View style={s.kind}>
      {waits ? <View style={[s.kindDot, { backgroundColor: bad ? C.minus : C.waiting }]} /> : <Icon d={ICON.check} size={14} color={C.subtle} />}
      <T look="sm" color={bad ? C.minus : waits ? C.waiting : C.muted} style={MEDIUM}>{[i.kinds[n.kind], n.kind === 'mockup' && n.project.split(/[\\/]/).filter(Boolean).at(-1)].filter(Boolean).join(' · ')}</T>
    </View>
  );
}

export type Say = { allow: boolean } | { text: string };

function WaitingCard({ w, i, n, from, when, rights, busy, bots, onAnswer, onOpen }: {
  w: Words; i: InboxWords; n: Notice; from?: From; when: string; rights: boolean; busy: boolean; bots: readonly PhoneBot[]; onAnswer: (how: Say) => void; onOpen: () => void;
}) {
  const can = answersOf(n, rights);
  const asks = n.kind === 'approval' || n.kind === 'question';
  return (
    <View style={s.card}>
      <Face n={n} bots={bots} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <FromLine from={from} />
        <View style={s.head}>
          <T numberOfLines={2} accessibilityRole="header" style={{ flex: 1, ...STRONG }}>{nameOf(n, i)}</T>
          <T look="sm" color={C.subtle}>{when}</T>
        </View>
        <KindLine i={i} n={n} />
        {n.text ? <T look="sm" muted style={{ marginTop: 4 }}>{n.text}</T> : null}
        {n.command ? <View style={s.code}><T mono look="sm" numberOfLines={can.allow ? undefined : 6}>{n.command}</T></View> : null}
        {can.cut ? <T look="sm" color={C.waiting} style={{ marginTop: 6 }}>{i.cut}</T> : null}
        <View style={s.buttons}>
          {can.allow ? <Button kind="main" label={w.allow} disabled={busy} onPress={() => onAnswer({ allow: true })} /> : null}
          {can.deny ? <Button label={w.reject} disabled={busy} onPress={() => onAnswer({ allow: false })} /> : null}
          {/* A long answer takes a second line: what would be cut could not be agreed to. */}
          {can.ready.map((text) => <Button key={text} wrap label={text} style={{ flexShrink: 1, maxWidth: '100%' }} disabled={busy} onPress={() => onAnswer({ text })} />)}
          {/* The question of a workflow is answered on the computer, and waits there until then. */}
          {asks && noConversation(n.chat) ? null : <Button kind={asks ? 'quiet' : 'main'} label={noConversation(n.chat) ? i.markRead : n.kind === 'mockup' ? i.review : asks ? w.openIt : i.openSession} onPress={onOpen} />}
        </View>
      </View>
    </View>
  );
}

/** The same list as under the bell on the computer. */
export function InboxScreen({ w, i, locale, now, inbox, from, message, banner, bots, rights, online, busy, onAnswer, onOpen, onRead, onSettings, onBack }: {
  w: Words; i: InboxWords; locale: string; now: number; inbox: PhoneInbox;
  /** Which computer this inbox belongs to, once the phone has several. */
  from?: From; bots: readonly PhoneBot[]; banner: ReactNode;
  /** Why there is nothing to show (still loading, Desk locked). */
  message: string | null;
  /** This phone may answer the agents. */
  rights: boolean; online: boolean; busy: boolean;
  onAnswer: (n: Notice, how: Say) => void; onOpen: (n: Notice) => void; onRead: () => void; onSettings: () => void; onBack: () => void;
}) {
  const { waiting, finished, earlier } = partsOf(inbox);
  const still = useSettled([!!banner, ...waiting.map((n) => `${n.id}:${n.request}:${n.text}:${n.command}`)].join('\n'));
  const when = (n: Notice) => ago(n.at * 1000, now, w, locale);
  const row = (n: Notice, old: boolean) => {
    const text = old ? n.done || n.text : n.text;
    return (
      <Row
        key={n.id} left={<Face n={n} bots={bots} />} title={nameOf(n, i)} bold={!old} onPress={() => onOpen(n)} label={[nameOf(n, i), i.kinds[n.kind], text, when(n)].filter(Boolean).join(', ')}
        style={s.row} right={<T look="sm" color={C.subtle}>{when(n)}</T>}
        note={<>{old ? null : <KindLine i={i} n={n} />}{text ? <T look="sm" muted numberOfLines={old ? 2 : 3}>{text}</T> : null}</>}
      />
    );
  };
  const quiet = !waiting.length && !finished.length;
  return (
    <Page>
      <Scroll middle={quiet && !earlier.length}>
        {banner}
        <Top title={w.notifications} note={from?.name} onBack={onBack} backLabel={w.back}><IconButton d={ICON.sliders} label={i.settings} onPress={onSettings} /></Top>
        {message ? <Empty text={message} /> : quiet ? <Empty d={ICON.bell} title={i.empty} text={i.emptyText} /> : null}
        {waiting.length ? (
          <Group plain name={i.waiting} right={<Count n={waiting.length} waiting />}>
            <View style={s.box}>
              {waiting.map((n, at) => (
                <View key={n.id} style={at ? s.ruled : null}><WaitingCard w={w} i={i} n={n} from={from} when={when(n)} rights={rights} busy={busy || !online || !still} bots={bots} onAnswer={(how) => onAnswer(n, how)} onOpen={() => onOpen(n)} /></View>
              ))}
            </View>
          </Group>
        ) : null}
        {finished.length ? <Group name={i.finished} right={<Link label={i.markRead} onPress={onRead} />}>{finished.map((n) => row(n, false))}</Group> : null}
        {earlier.length ? <Group name={i.earlier}>{earlier.map((n) => row(n, true))}</Group> : null}
      </Scroll>
    </Page>
  );
}

const s = themed(() => StyleSheet.create({
  number: { position: 'absolute', top: 4, right: 2, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, alignItems: 'center' },
  box: { borderWidth: 1, borderColor: C.waitingLine, borderRadius: 12, backgroundColor: C.card, overflow: 'hidden' },
  ruled: { borderTopWidth: 1, borderTopColor: C.line },
  card: { flexDirection: 'row', gap: 12, padding: 12 },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  kind: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  kindDot: { width: 7, height: 7, borderRadius: 4 },
  code: { marginTop: 8, paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, backgroundColor: C.raised },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  row: { alignItems: 'flex-start', paddingVertical: 12 },
}));
