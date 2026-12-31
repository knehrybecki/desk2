import { useState, type ReactNode } from 'react';
import { ScrollView, View, type AccessibilityActionEvent, type AccessibilityActionInfo } from 'react-native';
import { ago, type TalkRow, type VoiceDay } from './logic';
import { SwipeGroup, SwipeRow, useSwipeGroup } from './SwipeRow';
import { Button, C, Choice, Empty, Group, Icon, IconButton, ICON, Mark, Page, Row, Scroll, SearchField, T, Top, TOUCH } from './ui';
import type { Words } from './words';

/** The two lists of this screen. No conversation is on both. */
export type TalkView = 'talks' | 'voice';

/** So many voice conversations at first: a year of them would make the screen slow. */
const FIRST = 60;

export function TalkLine({ w, locale, now, row: { talk, title }, onPress, tight, accessibilityActions, onAccessibilityAction }: {
  w: Words; locale: string; now: number; row: TalkRow; onPress: () => void; tight?: boolean;
  accessibilityActions?: readonly AccessibilityActionInfo[];
  onAccessibilityAction?: (e: AccessibilityActionEvent) => void;
}) {
  const waiting = talk.state === 'waiting';
  return (
    <Row
      tight={tight} left={<Mark agent={talk.agent} busy={talk.state === 'working'} />} title={title} note={waiting ? w.isWaiting : talk.project || w.noProjectSmall} noteColor={waiting ? C.waiting : undefined}
      accessibilityActions={accessibilityActions} onAccessibilityAction={onAccessibilityAction}
      onPress={onPress} right={<T look="sm" color={C.subtle}>{ago(talk.at, now, w, locale)}</T>}
    />
  );
}

/** A row and the button with everything else that can be done with it. */
const Beside = ({ children, label, onMore }: { children: ReactNode; label: string; onMore: () => void }) => (
  <View style={{ flexDirection: 'row', alignItems: 'center', paddingRight: 4 }}>
    <View style={{ flex: 1, minWidth: 0 }}>{children}</View>
    <IconButton d={ICON.more} label={label} onPress={onMore} />
  </View>
);

function VoiceList({ w, days, onOpen, onMore, onDelete }: { w: Words; days: VoiceDay[]; onOpen: (id: string) => void; onMore: (id: string) => void; onDelete?: (id: string, reset?: () => void) => void }) {
  const [all, setAll] = useState(false);
  const total = days.reduce((n, d) => n + d.rows.length, 0);
  let left = all ? total : FIRST;
  const actions = onDelete ? [{ name: 'delete', label: w.deleteTalk }] : undefined;
  return (
    <>
      {days.map(({ day, rows }) => {
        const shown = rows.slice(0, left);
        left -= shown.length;
        return shown.length ? (
          <Group key={day} name={w.voice.days[day]}>
            {shown.map(({ talk, title, line, time }) => (
              <SwipeRow
                key={talk.id} id={talk.id} enabled={!!onDelete} label={w.remove} actionLabel={w.deleteTalk} closeLabel={w.close} d={ICON.trash} surface={C.card}
                onAction={onDelete ? (reset) => onDelete(talk.id, reset) : undefined}
              >
                <Beside label={w.moreFor(title)} onMore={() => onMore(talk.id)}>
                  <Row
                    tight left={<Mark agent={talk.agent} busy={talk.state === 'working'} />} title={title} note={line} noteColor={talk.state === 'waiting' ? C.waiting : undefined}
                    accessibilityActions={actions} onAccessibilityAction={onDelete ? (e) => { if (e.nativeEvent.actionName === 'delete') onDelete(talk.id); } : undefined}
                    onPress={() => onOpen(talk.id)} right={<T look="sm" color={C.subtle}>{time}</T>}
                  />
                </Beside>
              </SwipeRow>
            ))}
          </Group>
        ) : null;
      })}
      {!all && total > FIRST ? <View style={{ alignItems: 'center', paddingTop: 16 }}><Button label={w.earlier} onPress={() => setAll(true)} /></View> : null}
    </>
  );
}

/** In place of the message field, where nothing can be written. */
export function OnlyRead({ text }: { text: string }) {
  return (
    <View style={{ minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 12 }}>
      <Icon d={ICON.wave} size={17} color={C.muted} />
      <T look="sm" muted style={{ flexShrink: 1 }}>{text}</T>
    </View>
  );
}

export function TalksScreen({ w, locale, now, banner, view, onView, talks, days, count, query, onQuery, message, online, onOpen, onMore, onDelete, onNew }: {
  w: Words; locale: string; now: number; banner: ReactNode; view: TalkView; onView: (view: TalkView) => void;
  talks: TalkRow[];
  /** The conversations held by voice, for their own view. */
  days: VoiceDay[];
  /** All of the open list, also when only some match the query. */
  count: number; query: string; onQuery: (text: string) => void; message: string | null; online: boolean;
  onOpen: (id: string) => void; onMore: (id: string) => void; onDelete?: (id: string, reset?: () => void) => void; onNew: () => void;
}) {
  const voice = view === 'voice';
  const swipe = useSwipeGroup(view);
  const start = <Button kind="main" d={ICON.plus} label={w.newTalk} disabled={!online} onPress={onNew} />;
  return (
    <Page>
      <SwipeGroup controller={swipe}>
        <Scroll middle={!count} onScrollBeginDrag={swipe.closeAll} onTouchStart={swipe.onListTouchStart}>
          {banner}
          <Top title={w.talks} count={count}>{voice ? null : <IconButton d={ICON.plus} label={w.newTalk} disabled={!online} onPress={onNew} />}</Top>
          {/* Large letters: the two scroll instead of being cut. */}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityRole="radiogroup" style={{ flexGrow: 0, marginTop: 2, marginBottom: 8 }} contentContainerStyle={{ gap: 4, paddingHorizontal: 16 }}>
            <Choice label={w.talks} on={!voice} onPress={() => onView('talks')} />
            <Choice label={w.voice.tab} on={voice} onPress={() => onView('voice')} />
          </ScrollView>
          {count ? <SearchField label={w.searchTalks} value={query} onChange={onQuery} /> : null}
          {voice && days.length ? <VoiceList w={w} days={days} onOpen={onOpen} onMore={onMore} onDelete={onDelete} /> : !voice && talks.length ? (
            <Group name={w.recent}>
              {talks.map((row) => {
                const canDelete = row.talk.canDelete && !!onDelete;
                return (
                  <SwipeRow
                    key={row.talk.id} id={row.talk.id} enabled={canDelete} label={w.remove} actionLabel={w.deleteTalk} closeLabel={w.close} d={ICON.trash} surface={C.card}
                    onAction={canDelete ? (reset) => onDelete(row.talk.id, reset) : undefined}
                  >
                    <Beside label={w.moreFor(row.title)} onMore={() => onMore(row.talk.id)}>
                      <TalkLine
                        tight w={w} locale={locale} now={now} row={row} onPress={() => onOpen(row.talk.id)}
                        accessibilityActions={canDelete ? [{ name: 'delete', label: w.deleteTalk }] : undefined}
                        onAccessibilityAction={canDelete ? (e) => { if (e.nativeEvent.actionName === 'delete') onDelete(row.talk.id); } : undefined}
                      />
                    </Beside>
                  </SwipeRow>
                );
              })}
            </Group>
          ) : count ? <Empty text={w.nothingFound} /> : message ? <Empty text={message} />
            : voice ? <Empty d={ICON.wave} title={w.voice.noneTitle} text={w.voice.noneText} />
              : <Empty d={ICON.chat} title={w.talkTitle} text={w.talkText}>{start}</Empty>}
        </Scroll>
      </SwipeGroup>
    </Page>
  );
}
