import { useEffect, useState, type ReactNode } from 'react';
import { Animated, Easing, Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { PhoneHelper } from '@desk2/protocol';
import { useTheme } from '../theme';
import { metaOf, type Place, type TreeRow } from './logic';
import type { News } from './inboxLogic';
import { After, Button, C, Empty, Icon, IconButton, ICON, Mark, MEDIUM, NewsDot, Page, Scroll, StateIcon, STRONG, T, themed, Top } from './ui';
import type { Words } from './words';

export interface TreeProps {
  w: Words; locale: string; now: number; places: Place[]; computer: string; online: boolean;
  /** The session that is open: its row and its branch stand out. */
  current?: string | null;
  /** What is new and what is muted; an older Desk does not tell. */
  news?: News;
  /** Why there is nothing to show (no right, Desk locked, still loading). */
  message: string | null;
  onComputer: () => void; onOpen: (slug: string) => void;
  /** `project`: the folder of the project whose plus was pressed. */
  onNew: (project?: string) => void; onProject: (place: Place) => void;
}

/** A sub-agent inside a session: only to be seen, it has no conversation of its own. */
function HelperRow({ w, helper, indent }: { w: Words; helper: PhoneHelper; indent: number }) {
  const state = w.helperStates[helper.status];
  return (
    <View accessible accessibilityLabel={[w.helper, helper.name, helper.task, state].filter(Boolean).join(', ')} style={[s.helper, { paddingLeft: indent }]}>
      <View style={s.elbow} />
      <T look="xs" one style={{ flex: 1 }}><T look="xs" style={MEDIUM}>{helper.name}</T>{helper.task ? <T look="xs" muted>{`  ${helper.task}`}</T> : null}</T>
      <T look="xs" color={helper.status === 'failed' ? C.minus : C.muted}>{state}</T>
    </View>
  );
}

function SessionRowView({ w, locale, now, row, news, online, current, onOpen }: {
  w: Words; locale: string; now: number; row: TreeRow; news?: News; online: boolean; current: boolean; onOpen: () => void;
}) {
  const { session, group } = row;
  const fresh = news ? !current && news.has(session.slug) : row.fresh;
  const muted = news?.muted(session.slug, session.project?.path ?? session.path) ? news.words.mutedSession : '';
  const state = group === 'waiting' ? w.isWaiting : group === 'working' ? w.isWorking : w.isReady;
  const [what, time] = metaOf(row, now, w, locale);
  const crown = !!session.manager;
  const deeper = Math.max(0, Math.min(row.depth, 3) - 1) * 16;
  return (
    <>
      <View style={[s.session, current && { backgroundColor: C.tint }]}>
        {row.depth ? <View style={[s.elbow, { marginLeft: 14 + deeper, marginRight: 4, marginTop: -8 }]} /> : null}
        <Pressable
          accessibilityRole="button" accessibilityState={{ selected: current }} onPress={onOpen}
          accessibilityLabel={[row.title, news && fresh ? news.words.news : '', muted, crown ? w.manager : '', row.depth ? w.subsession : '', what, time, online ? state : ''].filter(Boolean).join(', ')}
          style={({ pressed }) => [s.sessionButton, crown && { minHeight: 66, paddingTop: 14 }, row.depth ? { paddingLeft: 6 } : null, pressed && { backgroundColor: C.raised }]}
        >
          {fresh ? <NewsDot /> : null}
          <Mark agent={session.agent} crown={crown} busy={online && group === 'working'} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <T one style={{ lineHeight: 20, ...(fresh ? STRONG : MEDIUM) }}>{row.title}{muted ? <After text={muted} /> : null}</T>
            <View style={{ flexDirection: 'row', gap: 5 }}>
              <T mono muted one style={s.meta}>{what}</T>
              {time ? <T mono muted style={[s.meta, { flexShrink: 0 }]}>{`· ${time}`}</T> : null}
            </View>
          </View>
          {online ? <StateIcon state={group} label={state} /> : null}
        </Pressable>
      </View>
      {session.helpers?.map((h) => <HelperRow key={h.id} w={w} helper={h} indent={26 + deeper + (row.depth ? 16 : 0)} />)}
    </>
  );
}

function ProjectBlock({ p, place }: { p: TreeProps; place: Place }) {
  const { w, online, current } = p;
  const [open, setOpen] = useState(true);
  return (
    <View style={{ marginBottom: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Pressable
          accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={[place.name, place.waiting ? w.waits(place.waiting) : ''].filter(Boolean).join(', ')}
          onPress={() => setOpen(!open)} style={s.project}
        >
          <Icon d={open ? ICON.down : ICON.right} size={16} color={C.subtle} />
          <Icon d={ICON.folder} size={18} color={place.color} />
          <T one style={{ flexShrink: 1, fontSize: 16, letterSpacing: -0.24, ...STRONG }}>{place.name}</T>
        </Pressable>
        <IconButton d={ICON.more} label={w.moreFor(place.name)} onPress={() => p.onProject(place)} />
        <View style={{ marginLeft: -4 }}><IconButton d={ICON.plus} label={w.newIn(place.name)} disabled={!online} onPress={() => p.onNew(place.path)} /></View>
      </View>
      {open ? (
        <View style={s.inside}>
          {place.branches.map((b) => (
            <View key={b.name} style={[s.branch, b.rows.some((r) => r.session.slug === current) && { backgroundColor: C.card }]}>
              {b.name ? (
                <View style={[s.branchTop, !b.rows.length && { height: 28 }]}>
                  <View style={[s.dot, b.rows.some((r) => r.group !== 'ready') && { backgroundColor: C.waiting, opacity: 1 }]} />
                  <T mono one color={b.rows.length ? C.muted : C.subtle} style={{ flexShrink: 1, fontSize: 13, lineHeight: 18 }}>{b.name}</T>
                  {b.main ? <View style={s.main}><T look="xs" muted>{w.mainBranch}</T></View> : null}
                </View>
              ) : null}
              {b.rows.map((row) => (
                <SessionRowView key={row.session.slug} w={w} locale={p.locale} now={p.now} row={row} news={p.news} online={online} current={row.session.slug === current} onOpen={() => p.onOpen(row.session.slug)} />
              ))}
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** The same tree as in the panel on the computer: computer, project, branch, sessions and the ones they opened. */
export function SessionTree(p: TreeProps) {
  const { w, online } = p;
  if (!p.places.length) {
    return p.message ? <Empty text={p.message} /> : (
      <Empty d={ICON.sessions} title={w.noSessionsTitle} text={w.noSessions}><Button kind="main" d={ICON.plus} label={w.newSession} disabled={!online} onPress={() => p.onNew()} /></Empty>
    );
  }
  return (
    <>
      <Pressable accessibilityRole="button" onPress={p.onComputer} style={({ pressed }) => [s.host, pressed && { backgroundColor: C.raised }]}>
        <Icon d={ICON.laptop} size={18} />
        <T one style={{ flex: 1, ...STRONG }}>{p.computer}</T>
        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: online ? C.done : C.subtle }} />
        <T look="xs" muted style={{ marginLeft: -4, ...MEDIUM }}>{online ? w.isConnected : w.notAnswering}</T>
        <Icon d={ICON.right} size={16} color={C.subtle} />
      </Pressable>
      <View style={{ paddingLeft: 12, paddingRight: 6 }}>{p.places.map((place) => <ProjectBlock key={place.path} p={p} place={place} />)}</View>
      <Pressable accessibilityRole="button" accessibilityState={{ disabled: !online }} disabled={!online} onPress={() => p.onNew()} style={[s.end, !online && { opacity: 0.42 }]}>
        <Icon d={ICON.plus} size={17} color={C.muted} /><T muted style={{ fontSize: 14, ...MEDIUM }}>{w.newCopyLong}</T>
      </Pressable>
    </>
  );
}

const countOf = (all: Place[]) => all.reduce((n, p) => n + p.branches.reduce((m, b) => m + b.rows.length, 0), 0);

export function SessionsScreen({ banner, onSearch, ...p }: TreeProps & { banner: ReactNode; onSearch: () => void }) {
  const { w } = p;
  return (
    <Page>
      <Scroll middle={!p.places.length}>
        {banner}
        <Top title={w.tabSessions} count={countOf(p.places)}>
          <IconButton d={ICON.search} label={w.search} onPress={onSearch} />
          <IconButton d={ICON.plus} label={w.newSession} disabled={!p.online} onPress={() => p.onNew()} />
        </Top>
        {!p.online && p.places.length ? <T muted style={{ fontSize: 13.5, lineHeight: 19, paddingHorizontal: 18, paddingBottom: 10 }}>{w.lastSessionsNote}</T> : null}
        <SessionTree {...p} />
      </Scroll>
    </Page>
  );
}

/** The tree over a conversation, from the left. */
export function SessionDrawer({ onClose, ...p }: TreeProps & { onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const { reducedMotion } = useTheme();
  const { w } = p;
  const [at] = useState(() => new Animated.Value(reducedMotion ? 1 : 0));
  useEffect(() => { Animated.timing(at, { toValue: 1, duration: reducedMotion ? 0 : 220, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start(); }, [at, reducedMotion]);
  return (
    <Modal transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: at, backgroundColor: C.scrim }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={w.close} onPress={onClose} style={{ flex: 1 }} />
      </Animated.View>
      <Animated.View
        accessibilityViewIsModal
        style={[s.drawer, { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, transform: [{ translateX: at.interpolate({ inputRange: [0, 1], outputRange: [-420, 0] }) }] }]}
      >
        <Scroll>
          <Top title={w.tabSessions} count={countOf(p.places)}>
            <IconButton d={ICON.plus} label={w.newSession} disabled={!p.online} onPress={() => p.onNew()} />
            <IconButton d={ICON.panel} label={w.hideTree} onPress={onClose} />
          </Top>
          <SessionTree {...p} />
        </Scroll>
      </Animated.View>
    </Modal>
  );
}

const s = themed(() => StyleSheet.create({
  host: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 46, marginTop: 2, marginHorizontal: 12, marginBottom: 8, paddingHorizontal: 12, borderWidth: 1, borderColor: C.line, borderRadius: 10, backgroundColor: C.card },
  project: { flex: 1, minWidth: 0, height: 44, flexDirection: 'row', alignItems: 'center', gap: 9, paddingLeft: 6 },
  inside: { marginLeft: 13, paddingLeft: 8, borderLeftWidth: 1, borderLeftColor: C.line },
  branch: { paddingBottom: 4, borderRadius: 12 },
  branchTop: { height: 32, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 10 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: C.subtle, opacity: 0.6 },
  main: { paddingHorizontal: 8, paddingVertical: 1, borderWidth: 1, borderColor: C.edge, borderRadius: 10 },
  session: { flexDirection: 'row', alignItems: 'center', borderRadius: 10 },
  sessionButton: { flex: 1, minWidth: 0, minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6, paddingHorizontal: 10, borderRadius: 10 },
  meta: { flexShrink: 1, fontSize: 12.5, lineHeight: 18 },
  elbow: { width: 12, height: 12, borderLeftWidth: 1, borderBottomWidth: 1, borderColor: C.subtle, borderBottomLeftRadius: 3, opacity: 0.7 },
  helper: { minHeight: 30, flexDirection: 'row', alignItems: 'center', gap: 8, paddingRight: 10 },
  end: { height: 46, marginTop: 14, marginHorizontal: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderTopWidth: 1, borderTopColor: C.line },
  drawer: { position: 'absolute', left: 0, top: 0, bottom: 0, width: '86%', maxWidth: 420, backgroundColor: C.bg, borderRightWidth: 1, borderRightColor: C.edge },
}));
