import { useMemo } from 'react';
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { FONTS } from '../theme';
import { blocks, spans } from './blocks';
import { C, STRONG, T, themed } from './ui';

function Inline({ text }: { text: string }) {
  return (
    <>
      {spans(text).map((p, i) => (
        <Text
          key={i}
          accessibilityRole={p.link ? 'link' : undefined}
          onPress={p.link ? () => { Linking.openURL(p.link!).catch(() => {}); } : undefined}
          style={p.code ? s.inline : p.bold ? s.bold : p.link ? s.link : undefined}
        >
          {p.text}
        </Text>
      ))}
    </>
  );
}

export function Markdown({ text }: { text: string }) {
  const parts = useMemo(() => blocks(text), [text]);
  return (
    <View style={{ gap: 12 }}>
      {parts.map((b, i) => {
        if (b.kind === 'code') return <Code key={i} text={b.text} />;
        if (b.kind === 'table') {
          const widths = b.rows[0].map((_, c) => Math.min(28, Math.max(...b.rows.map((r) => (r[c] ?? '').length))));
          return <Code key={i} text={b.rows.map((r) => widths.map((w, c) => (r[c] ?? '').padEnd(w)).join('  ').trimEnd()).join('\n')} />;
        }
        if (b.kind === 'item') {
          return (
            <View key={i} style={{ flexDirection: 'row', gap: 8, paddingLeft: b.depth * 16, marginTop: parts[i - 1]?.kind === 'item' ? -6 : 0 }}>
              <T muted style={s.line}>{b.mark}</T>
              <T selectable style={[s.line, { flex: 1 }]}><Inline text={b.text} /></T>
            </View>
          );
        }
        return <T key={i} selectable bold={b.kind === 'head'} accessibilityRole={b.kind === 'head' ? 'header' : undefined} style={s.line}><Inline text={b.text} /></T>;
      })}
    </View>
  );
}

export function Code({ text }: { text: string }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.code} contentContainerStyle={{ padding: 12 }}>
      <T selectable mono look="xs">{text}</T>
    </ScrollView>
  );
}

const s = themed(() => StyleSheet.create({
  line: { fontSize: 16, lineHeight: 24 },
  bold: STRONG,
  link: { color: C.accent },
  inline: { fontFamily: FONTS.mono, fontSize: 14, backgroundColor: C.raised },
  code: { backgroundColor: C.card, borderWidth: 1, borderColor: C.line, borderRadius: 10, flexGrow: 0 },
}));
