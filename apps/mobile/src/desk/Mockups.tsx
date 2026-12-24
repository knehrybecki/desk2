import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { WebView } from 'react-native-webview';
import type { PhoneMockup } from '@desk2/protocol';
import { Txt } from './chatKit';
import { ago } from './logic';
import { CARD_BYTES, framed, NO_CALLS, pageOf, PAGE_BYTES, staysInside, TooLarge, type ReadPart } from './mockupPage';
import { Badge, Button, C, Choice, Empty, FIELD, Icon, IconButton, ICON, Keyboard, Mark, Page, Spinner, STRONG, T, themed, Top, type Tone } from './ui';
import type { Words } from './words';

type Verdict = PhoneMockup['verdict'];
const badge = (verdict: Verdict, w: Words): [string, Tone] =>
  (verdict === 'accepted' ? [w.mockups.acceptedOne, 'done'] : verdict === 'changes' ? [w.mockups.changes, 'bad'] : [w.mockups.open, 'waiting']);
const newest = (m: PhoneMockup) => m.versions.reduce((n, v) => Math.max(n, v.n), 0);
const lineOf = (m: PhoneMockup, version: number, at: number, now: number, w: Words, locale: string) =>
  [m.project, w.mockups.version(version), ago(at, now, w, locale)].filter(Boolean).join(' · ');

/** What an agent drew. It runs like in the panel on the computer: no network, no way out of its own page, nothing kept. */
/** A list: Android closes the whole app when it gets a plain text here. */
const NO_DETECTORS: 'none'[] = ['none'];

const Drawing = memo(function Drawing({ html, still }: { html: string; still?: boolean }) {
  const source = useMemo(() => ({ html: framed(html) }), [html]);
  return (
    <WebView
      source={source} originWhitelist={['*']} onShouldStartLoadWithRequest={({ url }) => staysInside(url)} setSupportMultipleWindows={false}
      injectedJavaScriptBeforeContentLoaded={NO_CALLS} injectedJavaScriptBeforeContentLoadedForMainFrameOnly={false} incognito cacheEnabled={false} domStorageEnabled={false} allowFileAccess={false} thirdPartyCookiesEnabled={false} mixedContentMode="never"
      geolocationEnabled={false} allowsLinkPreview={false} dataDetectorTypes={NO_DETECTORS} mediaPlaybackRequiresUserAction scrollEnabled={!still} setBuiltInZoomControls={!still} setDisplayZoomControls={false}
      pointerEvents={still ? 'none' : 'auto'} importantForAccessibility={still ? 'no-hide-descendants' : 'auto'} accessibilityElementsHidden={still}
      // Not quite opaque: otherwise Android draws it over the round corners of its frame.
      style={{ flex: 1, backgroundColor: '#F7F7F8', opacity: 0.99 }}
    />
  );
});

/** Null: still on its way. */
function usePage(read: ReadPart, id: string, version: number, most: number) {
  const [got, setGot] = useState<{ key: string; html?: string; large?: boolean; error?: unknown } | null>(null);
  const key = `${id}:${version}`;
  useEffect(() => {
    let alive = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      pageOf(read, id, version, most, () => alive)
        .then((html) => { if (alive) setGot({ key, html }); })
        .catch((error: unknown) => {
          if (!alive) return;
          const large = error instanceof TooLarge;
          setGot({ key, large, error });
          if (!large) again = setTimeout(load, 6000);
        });
    };
    load();
    return () => { alive = false; clearTimeout(again); };
  }, [id, key, most, read, version]);
  return got?.key === key ? got : null;
}

function Card({ w, locale, now, mockup: m, read, onOpen }: { w: Words; locale: string; now: number; mockup: PhoneMockup; read: ReadPart; onOpen: () => void }) {
  const page = usePage(read, m.id, newest(m), CARD_BYTES);
  const [text, tone] = badge(m.verdict, w);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={[m.title, text, lineOf(m, newest(m), m.at, now, w, locale), m.verdict === 'changes' ? m.note : ''].filter(Boolean).join(', ')} onPress={onOpen} style={({ pressed }) => [s.card, pressed && { backgroundColor: C.raised }]}>
      <View style={s.picture}>{page?.html ? <Drawing still html={page.html} /> : <View style={s.middle}>{page ? <Icon d={ICON.mockups} size={28} color={C.subtle} /> : <Spinner />}</View>}</View>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingTop: 2, paddingHorizontal: 6 }}>
        <T numberOfLines={2} style={{ flex: 1, fontSize: 16, lineHeight: 23, letterSpacing: -0.24, ...STRONG }}>{m.title}</T>
        <Badge text={text} tone={tone} />
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 6 }}>
        <Mark agent={m.agent} />
        <T look="sm" muted one style={{ flex: 1 }}>{lineOf(m, newest(m), m.at, now, w, locale)}</T>
      </View>
      {m.verdict === 'changes' && m.note ? <T numberOfLines={3} style={{ paddingHorizontal: 6, fontSize: 14, lineHeight: 19 }}>{m.note}</T> : null}
    </Pressable>
  );
}

/** In the conversation that made it: a small picture and the way to the decision. */
export function MockupRow({ w, mockup: m, read, onOpen }: { w: Words; mockup: PhoneMockup; read: ReadPart; onOpen: () => void }) {
  const page = usePage(read, m.id, newest(m), CARD_BYTES);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${m.title}, ${w.conv.mockupWaits}`} onPress={onOpen} style={({ pressed }) => [s.made, { backgroundColor: pressed ? C.p2 : C.p1 }]}>
      {/* The page is drawn as wide as on a phone and made smaller. */}
      <View style={s.small}>{page?.html ? <View style={s.shrunk}><Drawing still html={page.html} /></View> : <View style={s.middle}><Icon d={ICON.mockups} size={24} color={C.muted} /></View>}</View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Txt strong numberOfLines={2}>{m.title}</Txt>
        <Txt size="sm" muted>{w.conv.mockupWaits}</Txt>
      </View>
      <Icon d={ICON.right} color={C.muted} />
    </Pressable>
  );
}

const FILTERS = ['all', 'open', 'changes', 'accepted'] as const;
type Filter = (typeof FILTERS)[number];
const fits = (m: PhoneMockup, filter: Filter) => filter === 'all' || (m.verdict ?? 'open') === filter;

export function MockupsScreen({ w, locale, now, mockups, message, banner, read, onOpen }: {
  w: Words; locale: string; now: number; mockups: PhoneMockup[] | null; message: string | null; banner: ReactNode; read: ReadPart; onOpen: (id: string) => void;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const all = mockups ?? [];
  const open = all.filter((m) => fits(m, 'open')).length;
  const shown = all.filter((m) => fits(m, filter));
  return (
    <Page>
      <FlatList
        data={shown} keyExtractor={(m) => m.id} style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, paddingBottom: 20 }} initialNumToRender={2} maxToRenderPerBatch={2} windowSize={3}
        ItemSeparatorComponent={Gap} renderItem={({ item }) => <Card w={w} locale={locale} now={now} mockup={item} read={read} onOpen={() => onOpen(item.id)} />}
        ListHeaderComponent={(
          <>
            {banner}
            <Top title={w.tabMockups} note={all.length ? (open ? w.toReview(open) : w.mockups.done) : undefined} />
            {all.length ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityRole="radiogroup" style={{ marginTop: 2, marginBottom: 14 }} contentContainerStyle={{ gap: 4, paddingHorizontal: 16 }}>
                {FILTERS.map((f) => <Choice key={f} label={w.mockups[f]} count={f === 'all' ? undefined : all.filter((m) => fits(m, f)).length} on={f === filter} onPress={() => setFilter(f)} />)}
              </ScrollView>
            ) : null}
          </>
        )}
        ListEmptyComponent={all.length ? <Empty text={w.mockups.nothing} /> : message || !mockups ? <Empty text={message ?? w.loading} /> : <Empty d={ICON.mockups} title={w.mockups.none} text={w.mockups.noneText} />}
      />
    </Page>
  );
}
const Gap = () => <View style={{ height: 14 }} />;

/** One mockup over the whole screen, and the decision about it. */
export function MockupScreen({ w, locale, now, mockup: m, read, busy, offline, explain, onDecide, onChat, onBack }: {
  w: Words; locale: string; now: number; mockup: PhoneMockup; read: ReadPart; busy: boolean;
  /** Stands in place of the decision while the computer does not answer. */
  offline?: ReactNode; explain: (e: unknown) => string;
  /** Resolves to false when it did not arrive: the note stays. */
  onDecide: (version: number, verdict: Verdict, note?: string) => Promise<boolean>;
  /** Missing when the conversation that made it is gone. */
  onChat?: () => void; onBack: () => void;
}) {
  const last = newest(m);
  // A newer version may come while this one is open: the decision always belongs to what is shown.
  const [picked, setPicked] = useState(last);
  const version = m.versions.some((v) => v.n === picked) ? picked : last;
  const [note, setNote] = useState<string | null>(null);
  const page = usePage(read, m.id, version, PAGE_BYTES);
  const [text, tone] = badge(m.verdict, w);
  const save = async () => { if (note?.trim() && await onDecide(version, 'changes', note.trim())) setNote(null); };
  const decide = () => {
    if (offline) return offline;
    if (version !== last) return <T muted style={{ fontSize: 14 }}>{w.mockups.old}</T>;
    if (note !== null) {
      return (
        <>
          <View style={{ gap: 7 }}>
            <T style={{ fontSize: 14, ...STRONG }}>{w.mockups.what}</T>
            <TextInput autoFocus autoCorrect multiline value={note} onChangeText={setNote} editable={!busy} accessibilityLabel={w.mockups.what} placeholder={w.mockups.hint} placeholderTextColor={C.subtle} style={[FIELD.one, { minHeight: 88, maxHeight: 180, lineHeight: 22, textAlignVertical: 'top' }]} />
          </View>
          <View style={s.two}>
            <Button label={w.cancel} disabled={busy} onPress={() => setNote(null)} style={s.half} />
            <Button kind="main" label={w.mockups.saveNote} disabled={busy || !note.trim()} onPress={() => { void save(); }} style={s.half} />
          </View>
        </>
      );
    }
    if (!m.verdict) {
      return (
        <>
          <T muted style={{ fontSize: 14 }}>{w.mockups.waits}</T>
          <View style={s.two}>
            <Button label={w.mockups.fix} disabled={busy} onPress={() => setNote('')} style={s.half} />
            {/* What was not shown cannot be accepted. */}
            <Button kind="main" d={ICON.check} label={w.mockups.accept} disabled={busy || !page?.html} onPress={() => { void onDecide(version, 'accepted'); }} style={s.half} />
          </View>
        </>
      );
    }
    return (
      <>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <Badge text={text} tone={tone} />
          <Button kind="quiet" label={w.mockups.undo} disabled={busy} onPress={() => { void onDecide(version, null); }} />
        </View>
        <T numberOfLines={6} style={{ fontSize: 14, lineHeight: 19 }}>{m.verdict === 'accepted' ? w.mockups.mayBuild : m.note}</T>
      </>
    );
  };
  const at = m.versions.find((v) => v.n === version)?.at ?? m.at;
  return (
    <Page bottom>
      <View style={s.top}>
        <IconButton d={ICON.back} label={w.back} onPress={onBack} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <T accessibilityRole="header" one style={{ lineHeight: 19, ...STRONG }}>{m.title}</T>
          <T mono look="xs" muted one>{lineOf(m, version, at, now, w, locale)}</T>
        </View>
        {onChat ? <IconButton d={ICON.chat} label={w.mockups.openChat} onPress={onChat} /> : null}
      </View>
      {m.versions.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityRole="tablist" style={s.versions} contentContainerStyle={{ gap: 6, paddingHorizontal: 12 }}>
          {[...m.versions].sort((a, b) => b.n - a.n).map(({ n }) => (
            <Pressable key={n} accessibilityRole="tab" accessibilityState={{ selected: n === version }} onPress={() => { setPicked(n); setNote(null); }} style={[s.version, n === version && { borderBottomColor: C.text }]}>
              <T color={n === version ? C.text : C.muted} style={{ fontSize: 13.5, fontWeight: '500' }}>{w.mockups.versionTab(n)}{n === last ? <T color={C.subtle} style={{ fontSize: 13.5 }}>{` ${w.mockups.newest}`}</T> : null}</T>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      <Keyboard>
        <View style={{ flex: 1, backgroundColor: C.stage }}>
          {page?.html ? (
            <>
              <Drawing key={version} html={page.html} />
              <T look="sm" color={C.subtle} style={{ padding: 8, textAlign: 'center' }}>{w.mockups.zoom}</T>
            </>
          ) : <View style={s.middle}>{page ? <Empty text={page.large ? w.mockups.large : `${w.mockups.failed} ${explain(page.error)}`} /> : <Spinner />}</View>}
        </View>
        <View style={s.foot}>{decide()}</View>
      </Keyboard>
    </Page>
  );
}

const s = themed(() => StyleSheet.create({
  card: { marginHorizontal: 16, gap: 9, paddingTop: 8, paddingHorizontal: 8, paddingBottom: 13, borderWidth: 1, borderColor: C.line, borderRadius: 16, backgroundColor: C.card },
  picture: { height: 168, overflow: 'hidden', borderWidth: 1, borderColor: C.line, borderRadius: 11, backgroundColor: C.stage },
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  made: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 8, paddingRight: 12, borderRadius: 24 },
  small: { width: 96, height: 64, borderRadius: 16, overflow: 'hidden', backgroundColor: C.p2 },
  shrunk: { width: 384, height: 256, transform: [{ scale: 0.25 }], transformOrigin: 'top left' },
  top: { minHeight: 52, flexDirection: 'row', alignItems: 'center', padding: 4, borderBottomWidth: 1, borderBottomColor: C.line },
  versions: { flexGrow: 0, borderBottomWidth: 1, borderBottomColor: C.line, backgroundColor: C.canvas },
  version: { height: 44, justifyContent: 'center', paddingHorizontal: 10, borderBottomWidth: 2, borderBottomColor: 'transparent' },
  foot: { gap: 10, paddingTop: 12, paddingHorizontal: 16, paddingBottom: 14, borderTopWidth: 1, borderTopColor: C.line, backgroundColor: C.bg },
  two: { flexDirection: 'row', gap: 8 },
  half: { flex: 1, minHeight: 50 },
}));
