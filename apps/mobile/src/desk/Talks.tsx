import type { ReactNode } from 'react';
import { View } from 'react-native';
import { ago, type TalkRow } from './logic';
import { Button, C, Empty, Group, IconButton, ICON, Mark, Page, Row, Scroll, SearchField, T, Top } from './ui';
import type { Words } from './words';

export function TalkLine({ w, locale, now, row: { talk, title }, onPress, tight }: { w: Words; locale: string; now: number; row: TalkRow; onPress: () => void; tight?: boolean }) {
  const waiting = talk.state === 'waiting';
  return (
    <Row
      tight={tight} left={<Mark agent={talk.agent} busy={talk.state === 'working'} />} title={title} note={waiting ? w.isWaiting : talk.project || w.noProjectSmall} noteColor={waiting ? C.waiting : undefined}
      onPress={onPress} right={<T look="sm" color={C.subtle}>{ago(talk.at, now, w, locale)}</T>}
    />
  );
}

export function TalksScreen({ w, locale, now, banner, talks, count, query, onQuery, message, online, onOpen, onMore, onNew }: {
  w: Words; locale: string; now: number; banner: ReactNode; talks: TalkRow[];
  /** All of them, also when only some match the query. */
  count: number; query: string; onQuery: (text: string) => void; message: string | null; online: boolean;
  onOpen: (id: string) => void; onMore: (id: string) => void; onNew: () => void;
}) {
  return (
    <Page>
      <Scroll middle={!count}>
        {banner}
        <Top title={w.talks} count={count}><IconButton d={ICON.plus} label={w.newTalk} disabled={!online} onPress={onNew} /></Top>
        {count ? <SearchField label={w.searchTalks} value={query} onChange={onQuery} /> : null}
        {talks.length ? (
          <Group name={w.recent}>
            {talks.map((row) => (
              <View key={row.talk.id} style={{ flexDirection: 'row', alignItems: 'center', paddingRight: 4 }}>
                <View style={{ flex: 1, minWidth: 0 }}><TalkLine tight w={w} locale={locale} now={now} row={row} onPress={() => onOpen(row.talk.id)} /></View>
                <IconButton d={ICON.more} label={w.moreFor(row.title)} onPress={() => onMore(row.talk.id)} />
              </View>
            ))}
          </Group>
        ) : count ? <Empty text={w.nothingFound} /> : message ? <Empty text={message} /> : (
          <Empty d={ICON.chat} title={w.talkTitle} text={w.talkText}><Button kind="main" d={ICON.plus} label={w.newTalk} disabled={!online} onPress={onNew} /></Empty>
        )}
      </Scroll>
    </Page>
  );
}
