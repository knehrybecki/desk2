import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { PhoneBot, PhoneBots, PhoneUsage } from '@desk2/protocol';
import { BotFace } from './BotFace';
import type { News } from './inboxLogic';
import { agentName, lasted } from './logic';
import { Button, C, Empty, Group, Icon, IconButton, ICON, Mark, MEDIUM, NewsDot, Page, Row, Scroll, STRONG, T, themed, Top } from './ui';
import type { Words } from './words';

export type Tab = 'start' | 'sessions' | 'talks' | 'mockups' | 'more';

/** The left bar of the computer, laid at the bottom. */
export function Tabs({ w, tab, waiting, toReview, onOpen }: { w: Words; tab: Tab | null; waiting: number; toReview: number; onOpen: (tab: Tab) => void }) {
  const insets = useSafeAreaInsets();
  const all: [Tab, string, string][] = [
    ['start', w.tabStart, ICON.home], ['sessions', w.tabSessions, ICON.sessions], ['talks', w.talks, ICON.chat], ['mockups', w.tabMockups, ICON.mockups], ['more', w.tabMore, ICON.grid],
  ];
  return (
    <View accessibilityRole="tablist" accessibilityLabel={w.mainScreens} style={[s.tabs, { paddingBottom: insets.bottom, paddingLeft: 4 + insets.left, paddingRight: 4 + insets.right }]}>
      {all.map(([id, name, icon]) => {
        const on = id === tab;
        const count = id === 'start' ? waiting : id === 'mockups' ? toReview : 0;
        const say = id === 'start' ? w.waitCount(count) : w.toReview(count);
        return (
          <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={count ? `${name}, ${say}` : name} onPress={() => onOpen(id)} style={s.tab}>
            {on ? <View style={s.line} /> : null}
            <View style={[s.tabIcon, on && { backgroundColor: C.raised, borderColor: C.edge }]}>
              <Icon d={icon} color={on ? C.text : C.muted} />
              {count ? <View style={[s.count, { backgroundColor: id === 'start' ? C.waiting : C.muted }]}><T color={C.bg} style={{ fontSize: 11, lineHeight: 17, ...STRONG }}>{count > 99 ? '99+' : String(count)}</T></View> : null}
            </View>
            <T one color={on ? C.text : C.muted} maxFontSizeMultiplier={1.2} style={{ fontSize: 11.5, lineHeight: 14, ...MEDIUM }}>{name}</T>
          </Pressable>
        );
      })}
    </View>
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

export function BotsScreen({ w, data, news, banner, online, message, busy, onOpen, onTeam, onDot, onNew, onRun, onMenu, onBack }: {
  w: Words; data: PhoneBots | null; news?: News; banner: ReactNode; online: boolean; message: string | null; busy: boolean;
  onOpen: (bot: PhoneBot) => void; onTeam: () => void; onDot: () => void; onNew: () => void; onRun: (bot: PhoneBot) => void; onMenu: (bot: PhoneBot) => void; onBack: () => void;
}) {
  const bots = data?.bots ?? [];
  // An older Desk only lists and runs them.
  const writes = !!data && data.dot !== undefined;
  const add = () => <Button kind="main" d={ICON.plus} label={w.newBot} disabled={!online} onPress={onNew} />;
  return (
    <Page>
      <Scroll middle={!bots.length && !data?.dot}>
        {banner}
        <Top title={w.tabBots} count={data ? bots.length : undefined} onBack={onBack} backLabel={w.back}>
          {writes ? <IconButton d={ICON.plus} label={w.newBot} disabled={!online} onPress={onNew} /> : null}
        </Top>
        {data?.dot || (writes && bots.length) ? (
          <Group>
            {writes && bots.length ? <Row d={ICON.team} title={w.team} note={w.teamNote(bots.length)} onPress={onTeam} /> : null}
            {data?.dot ? <Row left={<Mark agent="dot" />} title={data.dot.name} note={data.dot.connected ? 'ChatGPT' : w.dotOff} onPress={data.dot.connected ? onDot : undefined} /> : null}
          </Group>
        ) : null}
        {bots.length ? (
          <Group>
            {bots.map((bot) => (
              <View key={bot.id} style={{ flexDirection: 'row', alignItems: 'center', paddingRight: 4 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  {news?.has(`bot:${bot.id}`) ? <NewsDot /> : null}
                  <Row
                    bold={news?.has(`bot:${bot.id}`)} after={news?.muted(`bot:${bot.id}`) ? news.words.mutedBot : undefined}
                    label={news?.has(`bot:${bot.id}`) ? [bot.name, news.words.news, news.muted(`bot:${bot.id}`) ? news.words.mutedBot : '', botLine(bot, w)].filter(Boolean).join(', ') : undefined}
                    tight right={null} left={<BotFace bot={bot} row busy={botWorks(bot)} dot={bot.paused ? C.subtle : bot.state === 'waiting' ? C.waiting : C.done} />} title={bot.name} note={botLine(bot, w)}
                    noteColor={bot.state === 'waiting' ? C.waiting : !bot.paused && bot.last?.status === 'failed' ? C.minus : undefined} onPress={() => onOpen(bot)}
                  />
                </View>
                <IconButton d={ICON.play} label={`${w.runNow}: ${bot.name}`} disabled={!online || busy || bot.last?.status === 'running'} onPress={() => onRun(bot)} />
                {writes ? <IconButton d={ICON.more} label={w.moreFor(bot.name)} onPress={() => onMenu(bot)} /> : null}
              </View>
            ))}
          </Group>
        ) : message || !data ? <Empty text={message ?? w.loading} /> : <Empty d={ICON.bot} title={w.noBotsTitle} text={w.noBots}>{writes ? add() : null}</Empty>}
      </Scroll>
    </Page>
  );
}

const DAY = 86_400_000;

/** In how long, and from a day on: when. */
function renewed(then: number, now: number, w: Words, locale: string): string {
  if (then <= now) return '';
  if (then - now < DAY) return w.resetsIn(lasted(Math.max(60_000, Math.ceil((then - now) / 60_000) * 60_000), w));
  return w.resets(new Date(then).toLocaleString(locale === 'en' ? 'en-GB' : 'pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }));
}

/** How much of each account is used. `short`: only the first limit of each, for the first screen. */
export function Limits({ w, now, accounts, short, locale = 'pl' }: { w: Words; now: number; accounts: PhoneUsage[]; short?: boolean; locale?: string }) {
  const shown = accounts.filter((a) => a.windows.length);
  return (
    <>
      {shown.map((a, i) => {
        const same = shown.filter((b) => b.agent === a.agent);
        const name = same.length > 1 ? `${agentName(a.agent, w)} · ${a.name || w.account}` : agentName(a.agent, w);
        const all = short ? a.windows.slice(0, 1) : a.windows;
        return (
          <View key={`${a.agent}:${a.account}`} style={[s.limit, i > 0 && { borderTopWidth: 1, borderTopColor: C.line }]}>
            <Mark agent={a.agent} />
            <View style={{ flex: 1, minWidth: 0, gap: short ? 0 : 8 }}>
              {all.map((v, j) => {
                const used = Math.min(100, Math.max(0, Math.round(v.usedPercent)));
                const when = [v.label === '5h' ? w.hours5 : v.label === '7d' ? w.week : v.label, renewed(v.resetsAt * 1000, now, w, locale)].filter(Boolean).join(' · ');
                return (
                  <View key={v.label} accessible accessibilityLabel={[j ? '' : name, `${used}%`, when].filter(Boolean).join(', ')}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
                      {j ? <T look="sm" muted one style={{ flexShrink: 1 }}>{when}</T> : <T one style={{ flexShrink: 1, lineHeight: 20, ...MEDIUM }}>{name}</T>}
                      <T mono look="sm" style={{ lineHeight: 20, ...MEDIUM }}>{`${used}%`}</T>
                    </View>
                    <View style={s.track}><View style={{ height: 4, borderRadius: 2, width: `${used}%`, backgroundColor: used > 70 ? C.waiting : C.muted }} /></View>
                    {j ? null : <T look="sm" muted one>{when}</T>}
                  </View>
                );
              })}
            </View>
          </View>
        );
      })}
    </>
  );
}

export function UsageScreen({ w, locale, now, accounts, banner, message, onBack }: { w: Words; locale: string; now: number; accounts: PhoneUsage[] | null; banner: ReactNode; message: string | null; onBack: () => void }) {
  const some = accounts?.some((a) => a.windows.length);
  return (
    <Page>
      <Scroll middle={!some}>
        {banner}
        <Top title={w.tabUsage} onBack={onBack} backLabel={w.back} />
        {some ? <Group><Limits w={w} now={now} locale={locale} accounts={accounts!} /></Group> : accounts && !message ? <Empty d={ICON.user} title={w.noAccountsTitle} text={w.noUsage} /> : <Empty text={message ?? w.loading} />}
      </Scroll>
    </Page>
  );
}

const s = themed(() => StyleSheet.create({
  tabs: { flexDirection: 'row', borderTopWidth: 1, borderTopColor: C.line, backgroundColor: C.bg },
  tab: { flex: 1, height: 57, alignItems: 'center', justifyContent: 'center', gap: 3 },
  line: { position: 'absolute', top: -1, width: 26, height: 2, borderRadius: 2, backgroundColor: C.text },
  tabIcon: { width: 52, height: 28, borderRadius: 9, borderWidth: 1, borderColor: 'transparent', alignItems: 'center', justifyContent: 'center' },
  count: { position: 'absolute', top: -4, right: 3, minWidth: 17, height: 17, borderRadius: 9, paddingHorizontal: 4, alignItems: 'center' },
  limit: { flexDirection: 'row', gap: 12, paddingVertical: 12, paddingHorizontal: 14 },
  track: { height: 4, borderRadius: 2, marginTop: 6, marginBottom: 5, backgroundColor: C.track, overflow: 'hidden' },
}));
