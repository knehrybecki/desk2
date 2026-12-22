import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { PhoneBot, PhoneUsage } from '@desk2/protocol';
import { FONTS } from '../theme';
import { ago, agentName, type Group, type SessionRow } from './logic';
import { C, Card, Empty, Icon, IconButton, ICON, Mark, MEDIUM, Page, Row, Section, T, Top } from './ui';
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
            <Icon d={icon} size={24} width={on ? 2.1 : 1.7} color={on ? C.text : C.muted} />
            {count ? <View style={s.count}><T style={s.countText}>{String(count)}</T></View> : null}
            <T one color={on ? C.text : C.muted} style={{ fontSize: 12, lineHeight: 16, ...MEDIUM }}>{name}</T>
          </Pressable>
        );
      })}
    </View>
  );
}

export function HomeScreen({ w, locale, now, status, online, loading, message, groups, query, onQuery, onOpen, onNew, onComputer }: {
  w: Words; locale: string; now: number; status: string; online: boolean; loading: boolean;
  /** Why there is nothing to show (no right, Desk locked, no connection). */
  message: string | null;
  groups: Record<Group, SessionRow[]>; query: string | null; onQuery: (q: string | null) => void;
  onOpen: (slug: string) => void; onNew: () => void; onComputer: () => void;
}) {
  const parts: [Group, string][] = [['waiting', w.waiting], ['working', w.working], ['ready', w.ready]];
  const count = parts.reduce((n, [g]) => n + groups[g].length, 0);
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
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: online ? C.online : '#6A6A72' }} />
        <T look="sm" muted one style={{ flex: 1 }}>{status}</T>
      </Pressable>
      <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 84 }}>
        {message && !count ? <Empty text={message} /> : null}
        {!message && !count ? <Empty text={loading ? w.loading : query ? w.nothingFound : w.noSessions} /> : null}
        {parts.map(([group, name]) => (groups[group].length ? (
          <View key={group}>
            <Section name={name} count={groups[group].length} />
            {groups[group].map((row) => (
              <Row
                key={row.session.slug} left={<Mark agent={row.session.agent} />} title={row.title} note={row.line} bold={group === 'waiting' || row.fresh}
                noteColor={group === 'waiting' ? C.waiting : row.fresh ? C.done : undefined} onPress={() => onOpen(row.session.slug)}
                right={row.session.lastActiveTs ? <T look="xs" muted style={s.when}>{ago(row.session.lastActiveTs * 1000, now, w, locale)}</T> : null}
              />
            ))}
          </View>
        ) : null))}
      </ScrollView>
      <Pressable accessibilityRole="button" accessibilityLabel={w.newSession} onPress={onNew} style={({ pressed }) => [s.fab, pressed && { opacity: 0.8 }]}>
        <Icon d={ICON.plus} size={26} width={2} color={C.bg} />
      </Pressable>
    </Page>
  );
}

const BOT_COLORS: Record<string, string> = {
  yellow: '#E8CF9C', blue: '#A9C6E8', green: '#A8D3B8', orange: '#E9BC97', pink: '#E6B4C6', teal: '#9FD0CF', violet: '#C9B8E4', grey: '#B9B9C0',
};

/** The bot's own colour, or always the same one from its name when it has an animal. */
export function botColor(bot: Pick<PhoneBot, 'avatar' | 'name'>): string {
  const named = BOT_COLORS[/^bot-blob-(\w+)$/.exec(bot.avatar)?.[1] ?? ''];
  const all = Object.values(BOT_COLORS);
  return named ?? all[[...bot.name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % all.length];
}

export function BotFace({ bot }: { bot: Pick<PhoneBot, 'avatar' | 'name'> }) {
  return (
    <View style={[s.face, { backgroundColor: botColor(bot) }]}>
      <View style={s.eye} /><View style={s.eye} />
    </View>
  );
}

export function botLine(bot: PhoneBot, w: Words): string {
  if (!bot.last) return w.botNever;
  if (bot.last.status === 'running') return w.botRunning;
  const plain = bot.last.status === 'failed' ? w.botFailed : bot.last.status === 'skipped' ? w.botSkipped : w.isReady;
  return bot.last.summary || plain;
}

export function BotsScreen({ w, locale, now, bots, message, onOpen }: {
  w: Words; locale: string; now: number; bots: PhoneBot[] | null; message: string | null; onOpen: (bot: PhoneBot) => void;
}) {
  return (
    <Page>
      <Top title={w.tabBots} />
      <ScrollView style={{ flex: 1 }}>
        {!bots?.length ? <Empty text={message ?? (bots ? w.noBots : w.loading)} /> : null}
        {bots?.map((bot) => (
          <Row
            key={bot.id} min={76} left={<BotFace bot={bot} />} title={bot.name} note={botLine(bot, w)} noteColor={bot.last?.status === 'failed' ? C.minus : undefined}
            onPress={() => onOpen(bot)}
            right={bot.last ? <T look="xs" muted>{bot.last.status === 'running' ? w.now : ago(bot.last.ended ?? bot.last.started, now, w, locale)}</T> : null}
          />
        ))}
      </ScrollView>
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
                  <View style={{ height: 6, borderRadius: 3, backgroundColor: '#2B2B30' }}>
                    <View style={{ height: 6, borderRadius: 3, width: `${used}%`, backgroundColor: used > 60 ? C.waiting : '#D4D4D8' }} />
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
  tabs: { flexDirection: 'row', paddingTop: 6, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.08)', backgroundColor: C.bg },
  tab: { flex: 1, minHeight: 48, alignItems: 'center', gap: 3 },
  count: { position: 'absolute', top: -4, left: '50%', marginLeft: 4, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5, backgroundColor: C.badge, alignItems: 'center' },
  countText: { color: '#fff', fontSize: 11, lineHeight: 18 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 32, paddingHorizontal: 16, marginTop: -6 },
  search: { flex: 1, height: 44, marginLeft: 8, borderRadius: 22, paddingHorizontal: 16, backgroundColor: C.raised, color: C.text, fontFamily: FONTS.sans, fontSize: 16 },
  when: { alignSelf: 'flex-start', paddingTop: 3 },
  fab: { position: 'absolute', right: 16, bottom: 16, width: 56, height: 56, borderRadius: 20, backgroundColor: C.text, alignItems: 'center', justifyContent: 'center' },
  face: { width: 44, height: 44, borderRadius: 22, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  eye: { width: 5, height: 10, borderRadius: 3, backgroundColor: C.bg },
});
