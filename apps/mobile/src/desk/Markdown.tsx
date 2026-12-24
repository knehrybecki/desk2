import { memo, useMemo, useState } from 'react';
import { Image, Linking, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type TextStyle } from 'react-native';
import { FONTS } from '../theme';
import { blocks, isWeb, spans, type Block, type Span } from './blocks';
import { CopyAct, NUMBERS, Txt } from './chatKit';
import { languageName, tokens, type Ink } from './highlight';
import { folderName } from './logic';
import { asImage } from './pictures';
import { C, Icon, ICON, Spinner, STRONG, themed } from './ui';
import type { Words } from './words';

type OnCopy = (text: string) => Promise<boolean>;

const spanStyle = (p: Span): TextStyle[] => [
  ...(p.code ? [s.inline] : []), ...(p.bold ? [STRONG] : []), ...(p.italic ? [s.italic] : []),
  ...(p.link || p.strike ? [{ textDecorationLine: p.link && p.strike ? 'underline line-through' as const : p.link ? 'underline' as const : 'line-through' as const }] : []), ...(p.link ? [s.link] : []),
];

function Inline({ text }: { text: string }) {
  return (
    <>
      {spans(text).map((p, i) => (
        <Text key={i} accessibilityRole={p.link ? 'link' : undefined} onPress={p.link ? () => { Linking.openURL(p.link!).catch(() => {}); } : undefined} style={spanStyle(p)}>
          {p.text}
        </Text>
      ))}
    </>
  );
}

/** How far a part stands from the one above: a title keeps its text close, points of a list stand together. */
function above(part: Block, before: Block | undefined): number {
  if (!before) return 0;
  if (before.kind === 'head') return 8;
  return part.kind === 'item' && before.kind === 'item' ? 12 : 24;
}

/** Pictures from the computer: `read` answers base64 of a JPEG, `onOpen` shows one on the whole screen. */
export interface Pictures { read: (path: string) => Promise<string>; onOpen: (picture: { jpeg: string; name: string }) => void }

export const Markdown = memo(function Markdown({ w, text, onCopy, pictures }: { w: Words; text: string; onCopy: OnCopy; pictures?: Pictures }) {
  const parts = useMemo(() => blocks(text), [text]);
  return (
    <View>
      {parts.map((b, i) => (
        <View key={i} style={{ marginTop: above(b, parts[i - 1]) }}>
          {b.kind === 'code' ? <Code w={w} lang={b.lang} text={b.text} onCopy={onCopy} />
            : b.kind === 'table' ? <Table rows={b.rows} />
              : b.kind === 'image' ? <Picture w={w} alt={b.alt} src={b.src} pictures={pictures} />
                : b.kind === 'quote' ? <View style={s.quote}><Txt selectable muted><Inline text={b.text} /></Txt></View>
                  : b.kind === 'item' ? (
                    <View style={{ flexDirection: 'row', gap: 12, paddingLeft: b.depth * 16 }}>
                      <Txt muted style={NUMBERS}>{b.mark}</Txt>
                      <Txt selectable style={{ flex: 1 }}><Inline text={b.text} /></Txt>
                    </View>
                  ) : b.kind === 'head' ? <Txt selectable strong size={b.level < 3 ? 'xl' : b.level === 3 ? 'lg' : 'md'} accessibilityRole="header"><Inline text={b.text} /></Txt>
                    : <Txt selectable><Inline text={b.text} /></Txt>}
        </View>
      ))}
    </View>
  );
});

const INK: Record<Ink, () => string> = { key: () => C.accentText, string: () => C.plusText, comment: () => C.muted, plus: () => C.plusText, minus: () => C.minusText };

/** Code in colours, as pieces of one text. */
export function Coloured({ code, lang }: { code: string; lang: string }) {
  const parts = useMemo(() => tokens(code, lang), [code, lang]);
  return <>{parts.map((t, i) => (t.ink ? <Text key={i} style={{ color: INK[t.ink]() }}>{t.text}</Text> : t.text))}</>;
}

function Code({ w, lang, text, onCopy }: { w: Words; lang: string; text: string; onCopy: OnCopy }) {
  const name = lang ? languageName(lang) : w.conv.code;
  return (
    <View style={s.code}>
      <View style={s.codeTop}>
        <Txt size="xs" muted one style={{ flexShrink: 1 }}>{name}</Txt>
        <CopyAct label={w.copy} done={w.copied} say={w.conv.copyLabel(name)} text={text} onCopy={onCopy} />
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 16 }}>
        <Txt selectable mono size="sm"><Coloured code={text} lang={lang} /></Txt>
      </ScrollView>
    </View>
  );
}

/** The first column stands still, the others scroll sideways. A row is as high as its highest cell, wherever that is. */
function Table({ rows }: { rows: string[][] }) {
  const { fontScale } = useWindowDimensions();
  const [heights, setHeights] = useState<Record<string, number>>({});
  const columns = Math.max(...rows.map((r) => r.length));
  const tallest = (r: number) => Math.max(0, ...Array.from({ length: columns }, (_, c) => heights[`${r}:${c}`] ?? 0));
  const cell = (r: number, c: number) => {
    const head = r === 0;
    const key = `${r}:${c}`;
    const text = rows[r][c] ?? '';
    return (
      <View key={r} style={[{ minHeight: tallest(r) + (head ? 0 : 1) }, !head && s.line]}>
        <View
          onLayout={({ nativeEvent: { layout } }) => { const h = Math.ceil(layout.height); setHeights((all) => (all[key] === h ? all : { ...all, [key]: h })); }}
          style={[s.cell, head && { paddingTop: 0, paddingBottom: 8 }]}
        >
          <Txt
            selectable size={head ? 'xs' : 'sm'} muted={head} strong={!head && c === 0} style={[NUMBERS, { maxWidth: (c ? 240 : 128) * Math.min(fontScale, 1.3) }]}
            // Read aloud by rows: the first cell says the whole one.
            accessibilityLabel={c ? undefined : rows[r].map((v, i) => (!head && i && rows[0][i] ? `${rows[0][i]}: ${v}` : v)).filter(Boolean).join(', ')}
          ><Inline text={text} /></Txt>
        </View>
      </View>
    );
  };
  const column = (c: number) => <View key={c} style={{ flexGrow: 1 }}>{rows.map((_, r) => cell(r, c))}</View>;
  return (
    <View style={{ flexDirection: 'row' }}>
      <View>{column(0)}</View>
      {columns > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" contentContainerStyle={{ flexGrow: 1 }}>
          {Array.from({ length: columns - 1 }, (_, c) => column(c + 1))}
        </ScrollView>
      ) : null}
    </View>
  );
}

/**
 * A picture comes only after a tap: the address of one from the web would tell the owner of that place that it was read,
 * and one from the computer takes time and data.
 */
function Picture({ w, alt, src, pictures }: { w: Words; alt: string; src: string; pictures?: Pictures }) {
  const [uri, setUri] = useState('');
  const [jpeg, setJpeg] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [shape, setShape] = useState(5 / 3);
  const name = alt || folderName(src.split(/[?#]/)[0]) || w.conv.picture;
  const web = isWeb(src);
  const show = async () => {
    if (web) return setUri(src);
    setBusy(true);
    setError('');
    try {
      const got = await pictures!.read(src);
      setJpeg(got);
      setUri(asImage(got));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  };
  if (uri) {
    return (
      <Pressable accessibilityRole="imagebutton" accessibilityLabel={name} accessibilityHint={web ? undefined : w.conv.enlarge} onPress={() => { if (web) Linking.openURL(src).catch(() => {}); else pictures?.onOpen({ jpeg, name }); }}>
        <View>
          <Image
            source={{ uri }} resizeMode="contain" onError={() => { setUri(''); setError(web ? '' : w.conv.pictureBroken); }}
            onLoad={({ nativeEvent: { source } }) => { if (source?.width && source.height) setShape(source.width / source.height); }}
            // A long page would push everything else away: the whole of it is one tap further.
            style={{ width: '100%', aspectRatio: Math.max(shape, 0.7), borderRadius: 16, backgroundColor: C.p1 }}
          />
          {/* On a picture, not on the page: the same in both themes. */}
          {web ? null : <View style={s.enlarge}><Icon d={ICON.full} size={20} color="#fff" /></View>}
        </View>
        {alt ? <Txt size="xs" muted style={{ marginTop: 8 }}>{alt}</Txt> : null}
      </Pressable>
    );
  }
  const can = web || !!pictures;
  const note = error || (can ? w.conv.showPicture : w.conv.pictureThere);
  return (
    <Pressable accessibilityRole={can ? 'button' : 'text'} accessibilityLabel={`${name}, ${note}`} accessibilityState={{ busy, disabled: !can }} disabled={!can || busy} onPress={() => { void show(); }} style={s.picture}>
      {busy ? <Spinner size={24} color={C.accent} /> : <Icon d={ICON.picture} size={24} color={C.muted} />}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Txt strong one>{name}</Txt>
        <Txt size="sm" color={error ? C.minusText : C.muted}>{note}</Txt>
      </View>
    </Pressable>
  );
}

const s = themed(() => StyleSheet.create({
  link: { color: C.accent },
  italic: { fontStyle: 'italic' },
  inline: { fontFamily: FONTS.mono, fontSize: 14, backgroundColor: C.p1 },
  quote: { paddingLeft: 12, borderLeftWidth: 4, borderLeftColor: C.p3 },
  code: { borderRadius: 16, backgroundColor: C.p1, overflow: 'hidden' },
  codeTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingLeft: 16, paddingRight: 4 },
  cell: { alignItems: 'flex-start', paddingVertical: 12, paddingRight: 16 },
  line: { borderTopWidth: 1, borderTopColor: C.p2 },
  enlarge: { position: 'absolute', right: 8, bottom: 8, width: 32, height: 32, borderRadius: 16, backgroundColor: '#121214cc', alignItems: 'center', justifyContent: 'center' },
  picture: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 8, paddingHorizontal: 16, borderRadius: 16, backgroundColor: C.p1 },
}));
