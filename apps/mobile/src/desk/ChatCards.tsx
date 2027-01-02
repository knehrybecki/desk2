import { useMemo, useRef, useState } from 'react';
import {
  Image,
  PanResponder,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import Svg, {
  Circle,
  Line,
  Path,
  Polyline,
  Rect,
  Text as SvgText,
} from 'react-native-svg';
import {
  cardCopyText,
  cardDisplayText,
  computeWykresScale,
  formatCardDecimal1,
  formatDuration,
  formatMinutesClock,
  formatPlanReply,
  formatSprawyReply,
  isPlanSchemat,
  osRatio,
  parseChatCard,
  pracaStatusLabel,
  rysunekStrokePath,
  schematChangeLabel,
  summarizeOs,
  summarizePrace,
  userSketchPath,
  type ChatCard,
  type OsCard,
  type PraceCard,
  type PorownanieCard,
  type RysunekCard,
  type SchematCard,
  type SprawyCard,
  type UserSketchStroke,
  type WykresCard,
} from '@desk2/protocol';
import { CopyAct, NUMBERS, TOUCH, Txt } from './chatKit';
import type { Pictures } from './Markdown';
import { asImage } from './pictures';
import { C, STRONG, themed } from './ui';
import type { Words } from './words';

type OnCopy = (text: string) => Promise<boolean>;

export interface MobileCardActions {
  onSendText?: (text: string) => void;
  pictures?: Pictures;
  stale?: boolean;
  streaming?: boolean;
  locale?: 'pl' | 'en';
}

function emptyText(card: ChatCard, pl: boolean): string {
  if (card.brak) return card.brak;
  if (pl) {
    switch (card.karta) {
      case 'sprawy': return 'Nic na Ciebie nie czeka.';
      case 'prace': return 'Żadna praca nie jest teraz w toku.';
      case 'wykres': return 'Nie ma jeszcze pomiarów.';
      case 'os': return 'Ta praca jeszcze się nie zaczęła.';
      case 'porownanie': return 'Nie ma obrazu do porównania.';
      case 'schemat': return 'Nie znaleziono żadnych połączeń.';
      case 'rysunek': return 'Nie ma jeszcze kresek do pokazania.';
    }
  }
  return 'No data yet.';
}

function SprawyMobile({
  card,
  stale,
  pl,
  onSendText,
}: {
  card: SprawyCard;
  stale: boolean;
  pl: boolean;
  onSendText?: (text: string) => void;
}) {
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [history, setHistory] = useState<[string, string | undefined][]>([]);
  const [sent, setSent] = useState(false);
  const lockRef = useRef(false);

  const lines = formatSprawyReply(card, choices);
  const locked = stale || sent;

  const pick = (id: string, opt: string) => {
    if (locked) return;
    setHistory((h) => [...h.slice(-20), [id, choices[id]]]);
    setChoices((c) => ({ ...c, [id]: c[id] === opt ? '' : opt }));
  };

  const undo = () => {
    if (locked || !history.length) return;
    const [id, prev] = history[history.length - 1]!;
    setHistory((h) => h.slice(0, -1));
    setChoices((c) => {
      const next = { ...c };
      if (prev) next[id] = prev;
      else delete next[id];
      return next;
    });
  };

  const send = () => {
    if (locked || lockRef.current || !lines.length || !onSendText) return;
    lockRef.current = true;
    setSent(true);
    try {
      onSendText(lines.join('\n'));
    } catch (err) {
      lockRef.current = false;
      setSent(false);
      throw err;
    }
  };

  return (
    <View style={s.stack}>
      {card.pozycje.map((item, idx) => (
        <View key={item.id} style={[s.row, idx > 0 && s.divider]}>
          <Txt size="xs" muted>{item.gdzie}</Txt>
          <Txt size="sm">{item.pytanie}</Txt>
          <View style={s.chips}>
            {item.opcje.map((opt) => {
              const active = choices[item.id] === opt;
              return (
                <Pressable
                  key={opt}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active, disabled: locked }}
                  disabled={locked}
                  onPress={() => pick(item.id, opt)}
                  style={[s.chip, active && s.chipActive, locked && s.disabled]}
                >
                  <Txt size="xs" color={active ? C.ink : C.text}>{opt}</Txt>
                </Pressable>
              );
            })}
          </View>
        </View>
      ))}
      {stale ? (
        <Txt size="xs" muted>{pl ? 'Te sprawy są już zamknięte.' : 'These decisions are closed.'}</Txt>
      ) : sent ? (
        <Txt size="xs" muted>{pl ? 'Wiadomość gotowa do wysłania.' : 'Reply prepared.'}</Txt>
      ) : lines.length > 0 ? (
        <View style={s.previewBox}>
          <Txt size="xs" muted>{pl ? 'Wyślesz' : 'Reply preview'}</Txt>
          <Txt size="sm">{lines.join('\n')}</Txt>
          <View style={s.chips}>
            <Pressable
              accessibilityRole="button"
              disabled={!onSendText}
              onPress={send}
              style={[s.chip, s.chipPrimary, !onSendText && s.disabled]}
            >
              <Txt size="xs" strong color={C.ink}>{pl ? 'Wyślij odpowiedź' : 'Send reply'}</Txt>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={undo} style={s.chip}>
              <Txt size="xs">{pl ? 'Cofnij' : 'Undo'}</Txt>
            </Pressable>
          </View>
        </View>
      ) : (
        <Txt size="xs" muted>{pl ? 'Dotknij opcji, aby ułożyć odpowiedź.' : 'Tap options to compose your reply.'}</Txt>
      )}
    </View>
  );
}

function PraceMobile({ card, pl }: { card: PraceCard; pl: boolean }) {
  const locale = pl ? 'pl' : 'en';
  return (
    <View style={s.stack}>
      {card.pozycje.map((p, idx) => {
        const tone = p.stan === 'gotowe' ? C.done : p.stan === 'stoi' ? C.minus : C.muted;
        const bars = Math.min(10, Math.max(1, p.kroki[1]));
        const lit = Math.round((p.kroki[0] / Math.max(1, p.kroki[1])) * bars);
        return (
          <View key={`${p.nazwa}-${idx}`} style={[s.row, idx > 0 && s.divider]}>
            <View style={s.between}>
              <Txt size="sm" strong style={{ flex: 1 }}>{p.nazwa}</Txt>
              <Txt size="xs" color={tone} style={NUMBERS}>
                {pracaStatusLabel(p.stan, locale)} · {p.kroki[0]}/{p.kroki[1]}
              </Txt>
            </View>
            {p.teraz ? <Txt size="xs" muted>{p.teraz}</Txt> : null}
            <View style={s.bars}>
              {Array.from({ length: bars }, (_, i) => (
                <View key={i} style={[s.barSeg, i < lit && { backgroundColor: tone }]} />
              ))}
            </View>
          </View>
        );
      })}
    </View>
  );
}

function WykresMobile({ card, pl }: { card: WykresCard; pl: boolean }) {
  const locale = pl ? 'pl' : 'en';
  const [selected, setSelected] = useState<number>(Math.max(0, card.os.length - 1));
  const scale = useMemo(() => computeWykresScale(card), [card]);
  const n = card.os.length;
  const width = 320;
  const height = 160;
  const padL = 28;
  const padR = 16;
  const padT = 12;
  const padB = 24;
  const plotW = width - padL - padR;
  const xAt = (i: number) => (n <= 1 ? padL + plotW / 2 : padL + (i * plotW) / (n - 1));
  const yAt = (v: number) => padT + ((scale.max - v) / Math.max(0.001, scale.max - scale.min)) * (height - padT - padB);
  const colors = [C.accent, C.waiting, C.done, C.minus, C.muted, C.accent];
  const idx = Math.max(0, Math.min(n - 1, selected));
  const unit = card.jednostka ?? '';

  return (
    <View style={s.stack}>
      <Txt size="xs" muted style={NUMBERS}>
        {card.os[idx]}: {card.serie.map((sr) => `${sr.nazwa} ${formatCardDecimal1(sr.v[idx] ?? 0, locale)}${unit ? ` ${unit}` : ''}`).join(' · ')}
      </Txt>
      <Svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height}>
        {scale.ticks.map((v) => (
          <Line key={v} x1={padL} x2={width - padR} y1={yAt(v)} y2={yAt(v)} stroke={C.p2} strokeWidth={1} />
        ))}
        {card.uwaga ? (
          <Line
            x1={xAt(card.uwaga[0])}
            x2={xAt(card.uwaga[0])}
            y1={padT}
            y2={yAt(scale.min)}
            stroke={C.muted}
            strokeDasharray="4,4"
            strokeWidth={1.2}
          />
        ) : null}
        {card.serie.map((sr, si) => {
          const stroke = colors[si % colors.length]!;
          const pts = sr.v.map((v, j) => `${xAt(j)},${yAt(v)}`).join(' ');
          return (
            <Polyline
              key={sr.nazwa}
              points={pts}
              fill="none"
              stroke={stroke}
              strokeWidth={2}
            />
          );
        })}
        {card.serie.map((sr, si) => {
          const fill = colors[si % colors.length]!;
          const cx = xAt(idx);
          const cy = yAt(sr.v[idx] ?? 0);
          return si % 2 === 1 ? (
            <Rect key={`${sr.nazwa}-m`} x={cx - 4} y={cy - 4} width={8} height={8} fill={fill} />
          ) : (
            <Circle key={`${sr.nazwa}-m`} cx={cx} cy={cy} r={4} fill={fill} />
          );
        })}
        {scale.ticks.map((v) => (
          <SvgText key={`t-${v}`} x={padL - 4} y={yAt(v) + 4} fill={C.muted} fontSize={10} textAnchor="end">
            {Number.isInteger(v) ? String(v) : formatCardDecimal1(v, locale)}
          </SvgText>
        ))}
      </Svg>
      <View style={s.chips}>
        <Pressable
          accessibilityRole="button"
          onPress={() => setSelected((i) => Math.max(0, i - 1))}
          style={s.chip}
        >
          <Txt size="xs">←</Txt>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => setSelected((i) => Math.min(n - 1, i + 1))}
          style={s.chip}
        >
          <Txt size="xs">→</Txt>
        </Pressable>
        {card.serie.map((sr, si) => (
          <Txt key={sr.nazwa} size="xs" color={colors[si % colors.length]}>{sr.nazwa}</Txt>
        ))}
      </View>
    </View>
  );
}

function OsMobile({ card, pl }: { card: OsCard; pl: boolean }) {
  const locale = pl ? 'pl' : 'en';
  const [selected, setSelected] = useState<number | null>(null);
  const summary = useMemo(() => summarizeOs(card), [card]);
  const current = selected === null ? null : card.pozycje[selected] ?? null;

  return (
    <View style={s.stack}>
      <Txt size="xs" muted style={NUMBERS}>
        {current
          ? `${current.nazwa}: ${formatMinutesClock(current.od)}–${formatMinutesClock(current.do)} (${formatDuration(current.do - current.od, locale)})`
          : `${pl ? 'Praca' : 'Work'}: ${formatDuration(summary.totalWorkMin, locale)} · ${pl ? 'Czekanie' : 'Wait'}: ${formatDuration(summary.totalWaitMin, locale)}`}
      </Txt>
      {card.pozycje.map((p, idx) => {
        const left = osRatio(p.od, summary.rangeStart, summary.rangeEnd) * 100;
        const w = Math.max(4, (osRatio(p.do, summary.rangeStart, summary.rangeEnd) * 100) - left);
        return (
          <Pressable key={`${p.nazwa}-${idx}`} onPress={() => setSelected(idx)} style={s.osRow}>
            <Txt size="xs" style={{ width: 88 }} one>{p.nazwa}</Txt>
            <View style={s.osTrack}>
              <View
                style={[
                  s.osBar,
                  {
                    left: `${left}%`,
                    width: `${w}%`,
                    backgroundColor: p.rodzaj === 'czeka' ? C.muted : C.accent,
                    opacity: p.rodzaj === 'czeka' ? 0.65 : 1,
                  },
                ]}
              />
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

function PorownanieMobile({
  card,
  pictures,
  pl,
}: {
  card: PorownanieCard;
  pictures?: Pictures;
  pl: boolean;
}) {
  const [beforeUri, setBeforeUri] = useState('');
  const [afterUri, setAfterUri] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    if (!pictures || busy) return;
    setBusy(true);
    try {
      const [b, a] = await Promise.all([
        pictures.read(card.przed).catch(() => ''),
        pictures.read(card.po).catch(() => ''),
      ]);
      if (b) setBeforeUri(asImage(b));
      if (a) setAfterUri(asImage(a));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={s.stack}>
      {beforeUri || afterUri ? (
        <View style={s.compareRow}>
          <View style={{ flex: 1, gap: 4 }}>
            <Txt size="xs" strong>{pl ? 'Przed' : 'Before'}</Txt>
            {beforeUri ? <Image source={{ uri: beforeUri }} style={s.compareImg} resizeMode="cover" /> : <Txt size="xs" muted>{card.przed}</Txt>}
          </View>
          <View style={{ flex: 1, gap: 4 }}>
            <Txt size="xs" strong>{pl ? 'Po' : 'After'}</Txt>
            {afterUri ? <Image source={{ uri: afterUri }} style={s.compareImg} resizeMode="cover" /> : <Txt size="xs" muted>{card.po}</Txt>}
          </View>
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          disabled={!pictures || busy}
          onPress={() => { void load(); }}
          style={[s.chip, (!pictures || busy) && s.disabled]}
        >
          <Txt size="xs">{busy ? (pl ? 'Wczytywanie…' : 'Loading…') : (pl ? 'Pokaż zdjęcia przed i po' : 'Show before and after')}</Txt>
        </Pressable>
      )}
      {card.zmiany.map((z, i) => (
        <Txt key={i} size="xs" muted>• {z}</Txt>
      ))}
    </View>
  );
}

function SchematMobile({
  card,
  stale,
  pl,
  onSendText,
}: {
  card: SchematCard;
  stale: boolean;
  pl: boolean;
  onSendText?: (text: string) => void;
}) {
  const locale = pl ? 'pl' : 'en';
  const [activeId, setActiveId] = useState<string>(card.wezly[Math.min(1, Math.max(0, card.wezly.length - 1))]?.id ?? '');
  const [tab, setTab] = useState<'elements' | 'questions'>('elements');
  const [comments, setComments] = useState<Record<string, string>>({});
  const [draftNote, setDraftNote] = useState('');
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [sent, setSent] = useState(false);

  if (!isPlanSchemat(card)) {
    const active = card.wezly.find((n) => n.id === activeId) ?? card.wezly[0];
    return (
      <View style={s.stack}>
        <View style={s.chips}>
          {card.wezly.map((n) => {
            const on = n.id === active?.id;
            return (
              <Pressable
                key={n.id}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                onPress={() => setActiveId(n.id)}
                style={[s.chip, on && s.chipActive]}
              >
                <Txt size="xs" strong color={on ? C.ink : C.text}>{n.nazwa}</Txt>
              </Pressable>
            );
          })}
        </View>
        {active ? (
          <Txt size="sm" muted>
            <Txt size="sm" strong>{active.nazwa}. </Txt>
            {active.opis}
          </Txt>
        ) : null}
      </View>
    );
  }

  const active = card.wezly.find((n) => n.id === activeId) ?? card.wezly[0];
  const activeKey = active ? `node:${active.id}` : '';
  const questions = card.pytania ?? [];
  const commentCount = Object.values(comments).filter((v) => v.trim().length > 0).length;
  const locked = stale || sent;

  const selectNode = (id: string) => {
    setActiveId(id);
    setDraftNote(comments[`node:${id}`] ?? '');
  };

  const saveNote = () => {
    if (locked || !activeKey) return;
    const trimmed = draftNote.trim();
    setComments((prev) => {
      const next = { ...prev };
      if (trimmed) next[activeKey] = trimmed;
      else delete next[activeKey];
      return next;
    });
  };

  const submit = () => {
    if (locked || !onSendText) return;
    const text = formatPlanReply(card, comments, choices, locale);
    setSent(true);
    onSendText(text);
  };

  return (
    <View style={s.stack}>
      {questions.length > 0 ? (
        <View style={s.chips}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: tab === 'elements' }}
            onPress={() => setTab('elements')}
            style={[s.chip, { minHeight: 44, justifyContent: 'center' }, tab === 'elements' && s.chipActive]}
          >
            <Txt size="xs" strong color={tab === 'elements' ? C.ink : C.text}>
              {pl ? `Elementy (${card.wezly.length})` : `Elements (${card.wezly.length})`}
            </Txt>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: tab === 'questions' }}
            onPress={() => setTab('questions')}
            style={[s.chip, { minHeight: 44, justifyContent: 'center' }, tab === 'questions' && s.chipActive]}
          >
            <Txt size="xs" strong color={tab === 'questions' ? C.ink : C.text}>
              {pl ? `Pytania (${questions.length})` : `Questions (${questions.length})`}
            </Txt>
          </Pressable>
        </View>
      ) : null}

      {tab === 'elements' ? (
        <View style={s.stack}>
          {card.wezly.map((n) => {
            const on = n.id === active?.id;
            const hasNote = Boolean(comments[`node:${n.id}`]?.trim());
            const tone = n.zmiana === 'nowy' ? C.done : n.zmiana === 'usuniety' ? C.minus : C.muted;
            return (
              <Pressable
                key={n.id}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                onPress={() => selectNode(n.id)}
                style={[s.row, { minHeight: 48, paddingVertical: 8 }, on && s.previewBox]}
              >
                <View style={s.between}>
                  <Txt size="sm" strong style={{ flex: 1 }}>{n.nazwa}</Txt>
                  <Txt size="xs" color={tone}>{schematChangeLabel(n.zmiana, locale)}</Txt>
                </View>
                <Txt size="xs" muted>{n.opis}</Txt>
                {hasNote ? <Txt size="xs" strong>{pl ? 'Uwaga przypięta' : 'Comment pinned'}</Txt> : null}
              </Pressable>
            );
          })}
          {active && !locked ? (
            <View style={s.commentRow}>
              <TextInput
                value={draftNote}
                onChangeText={setDraftNote}
                placeholder={pl ? `Uwaga do: ${active.nazwa}…` : `Comment on ${active.nazwa}…`}
                placeholderTextColor={C.muted}
                style={[s.input, { minHeight: 44 }]}
              />
              <Pressable
                accessibilityRole="button"
                onPress={saveNote}
                style={[s.chip, { minHeight: 44, justifyContent: 'center' }]}
              >
                <Txt size="xs" strong>{pl ? 'Zapisz' : 'Save'}</Txt>
              </Pressable>
            </View>
          ) : null}
        </View>
      ) : (
        <View style={s.stack}>
          {questions.map((q) => (
            <View key={q.id} style={s.row}>
              <Txt size="xs" muted>{q.gdzie}</Txt>
              <Txt size="sm">{q.pytanie}</Txt>
              <View style={s.chips}>
                {q.opcje.map((opt) => {
                  const on = choices[q.id] === opt;
                  return (
                    <Pressable
                      key={opt}
                      accessibilityRole="button"
                      accessibilityState={{ selected: on, disabled: locked }}
                      disabled={locked}
                      onPress={() => setChoices((prev) => ({ ...prev, [q.id]: prev[q.id] === opt ? '' : opt }))}
                      style={[s.chip, { minHeight: 44, justifyContent: 'center' }, on && s.chipActive, locked && s.disabled]}
                    >
                      <Txt size="xs" color={on ? C.ink : C.text}>
                        {opt}{q.polecane === opt ? (pl ? ' · Polecane' : ' · Recommended') : ''}
                      </Txt>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ))}
        </View>
      )}

      {stale ? (
        <Txt size="xs" muted>{pl ? 'Ten plan jest już zamknięty.' : 'This plan is closed.'}</Txt>
      ) : sent ? (
        <Txt size="xs" muted>{pl ? 'Wysłane do agenta.' : 'Sent to the agent.'}</Txt>
      ) : (
        <View style={s.stack}>
          <Pressable
            accessibilityRole="button"
            disabled={!onSendText}
            onPress={submit}
            style={[s.chip, s.chipPrimary, { minHeight: 44, justifyContent: 'center', alignItems: 'center' }, !onSendText && s.disabled]}
          >
            <Txt size="xs" strong color={C.ink}>
              {commentCount > 0
                ? (pl ? 'Wyślij uwagi do planu' : 'Send plan feedback')
                : (pl ? 'Zatwierdź plan' : 'Approve plan')}
            </Txt>
          </Pressable>
          <Txt size="xs" muted>
            {pl
              ? 'Zatwierdzenie planu nie daje zgody na narzędzia. Hamulec bezpieczeństwa działa jak dotąd.'
              : 'Approving the plan does not grant tool permission. Safety checks still apply.'}
          </Txt>
        </View>
      )}
    </View>
  );
}

function RysunekMobile({
  card,
  stale,
  pl,
  onSendText,
}: {
  card: RysunekCard;
  stale: boolean;
  pl: boolean;
  onSendText?: (text: string) => void;
}) {
  const [tool, setTool] = useState<'pioro' | 'strzalka' | null>(null);
  const [strokes, setStrokes] = useState<UserSketchStroke[]>([]);
  const [live, setLive] = useState<UserSketchStroke | null>(null);
  const [comment, setComment] = useState('');
  const [box, setBox] = useState({ w: 300, h: 180 });
  const toolRef = useRef(tool);
  toolRef.current = tool;

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => Boolean(toolRef.current) && !stale,
        onMoveShouldSetPanResponder: () => Boolean(toolRef.current) && !stale,
        onPanResponderGrant: (e) => {
          const t = toolRef.current;
          if (!t || stale) return;
          const pt: [number, number] = [
            Math.round((e.nativeEvent.locationX / Math.max(1, box.w)) * card.w),
            Math.round((e.nativeEvent.locationY / Math.max(1, box.h)) * card.h),
          ];
          setLive({ t, p: [pt] });
        },
        onPanResponderMove: (e) => {
          const pt: [number, number] = [
            Math.round((e.nativeEvent.locationX / Math.max(1, box.w)) * card.w),
            Math.round((e.nativeEvent.locationY / Math.max(1, box.h)) * card.h),
          ];
          setLive((prev) => {
            if (!prev) return null;
            return prev.t === 'strzalka' ? { t: 'strzalka', p: [prev.p[0]!, pt] } : { t: 'pioro', p: [...prev.p, pt] };
          });
        },
        onPanResponderRelease: () => {
          setLive((prev) => {
            if (prev && prev.p.length >= 2) {
              setStrokes((all) => [...all, prev]);
            }
            return null;
          });
        },
      }),
    [box.h, box.w, card.h, card.w, stale],
  );

  const allUser = live ? [...strokes, live] : strokes;
  const aspect = card.h / Math.max(1, card.w);

  return (
    <View style={s.stack}>
      <Txt size="xs" muted>{card.opis}</Txt>
      <View
        onLayout={({ nativeEvent: { layout } }) => {
          const nextW = Math.max(120, Math.round(layout.width));
          setBox({ w: nextW, h: Math.round(nextW * aspect) });
        }}
        style={{ width: '100%', aspectRatio: card.w / Math.max(1, card.h), borderRadius: 12, backgroundColor: C.bg }}
        {...responder.panHandlers}
      >
        <Svg viewBox={`0 0 ${card.w} ${card.h}`} width="100%" height="100%">
          {card.kreski.map((k, idx) => {
            if (k[0] === 't') {
              return (
                <SvgText
                  key={idx}
                  x={k[1]}
                  y={k[2]}
                  textAnchor={k[4] ?? 'start'}
                  fill={C.text}
                  fontSize={14}
                  fontWeight="500"
                >
                  {k[3]}
                </SvgText>
              );
            }
            const dim = k[0] === 's' || k[0] === 'm';
            return (
              <Path
                key={idx}
                d={rysunekStrokePath(k, idx)}
                fill="none"
                stroke={dim ? C.muted : C.text}
                strokeWidth={dim ? 1.5 : 1.75}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            );
          })}
          {allUser.map((u, idx) => {
            const d = userSketchPath(u);
            return d ? (
              <Path
                key={`u-${idx}`}
                d={d}
                fill="none"
                stroke={C.waiting}
                strokeWidth={3.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ) : null;
          })}
        </Svg>
      </View>
      {stale ? (
        <Txt size="xs" muted>{pl ? 'To starszy szkic.' : 'Older sketch.'}</Txt>
      ) : (
        <View style={s.stack}>
          <View style={s.chips}>
            <Pressable accessibilityRole="button" onPress={() => setTool(tool === 'pioro' ? null : 'pioro')} style={[s.chip, tool === 'pioro' && s.chipActive]}>
              <Txt size="xs" color={tool === 'pioro' ? C.ink : C.text}>{pl ? 'Pióro' : 'Pen'}</Txt>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => setTool(tool === 'strzalka' ? null : 'strzalka')} style={[s.chip, tool === 'strzalka' && s.chipActive]}>
              <Txt size="xs" color={tool === 'strzalka' ? C.ink : C.text}>{pl ? 'Strzałka' : 'Arrow'}</Txt>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={!strokes.length} onPress={() => setStrokes((all) => all.slice(0, -1))} style={[s.chip, !strokes.length && s.disabled]}>
              <Txt size="xs">{pl ? 'Cofnij' : 'Undo'}</Txt>
            </Pressable>
          </View>
          {tool ? (
            <View style={s.commentRow}>
              <TextInput
                value={comment}
                onChangeText={setComment}
                placeholder={pl ? 'Co zmienić?' : 'What to change?'}
                placeholderTextColor={C.muted}
                style={s.input}
              />
              <Pressable
                accessibilityRole="button"
                disabled={!onSendText || (!comment.trim() && !strokes.length)}
                onPress={() => {
                  const text = comment.trim() || (pl ? `Poprawki do szkicu: ${card.tytul} (${strokes.length} kresek)` : `Sketch feedback: ${card.tytul} (${strokes.length} strokes)`);
                  onSendText?.(text);
                  setTool(null);
                }}
                style={[s.chip, s.chipPrimary, (!onSendText || (!comment.trim() && !strokes.length)) && s.disabled]}
              >
                <Txt size="xs" strong color={C.ink}>{pl ? 'Odeślij' : 'Send'}</Txt>
              </Pressable>
            </View>
          ) : null}
        </View>
      )}
    </View>
  );
}

export function MobileChatCard({
  w,
  raw,
  onCopy,
  actions,
}: {
  w: Words;
  raw: string;
  onCopy: OnCopy;
  actions?: MobileCardActions;
}) {
  const [showText, setShowText] = useState(false);
  const parsed = useMemo(() => parseChatCard(raw), [raw]);
  const pl = (actions?.locale ?? 'pl') === 'pl';
  const stale = Boolean(actions?.stale);

  if (actions?.streaming && parsed.status === 'invalid') {
    return (
      <View style={s.card} accessibilityLabel={pl ? 'Agent jeszcze rysuje' : 'Drawing card'}>
        <Txt size="sm" strong>{parsed.title || (pl ? 'Przygotowuję kartę' : 'Preparing card')}</Txt>
        <Txt size="xs" muted>{pl ? 'Agent jeszcze rysuje…' : 'Still drawing…'}</Txt>
      </View>
    );
  }

  if (parsed.status === 'invalid') {
    return (
      <View style={s.card}>
        <Txt size="sm">{parsed.fallbackText || parsed.summaryLines.join('\n') || raw}</Txt>
        <Txt size="xs" muted>{pl ? 'Karta miała błędne dane, więc widzisz tekst.' : 'Invalid card data; showing text fallback.'}</Txt>
      </View>
    );
  }

  const card = parsed.card;
  const copyValue = cardCopyText(card, pl ? 'pl' : 'en');
  const subtitle = card.karta === 'prace' ? summarizePrace(card, pl ? 'pl' : 'en').text : card.karta === 'os' ? (card.data ?? '') : '';

  return (
    <View style={s.card} accessibilityLabel={card.tytul}>
      <View style={s.header}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Txt size="sm" strong style={STRONG}>{card.tytul}</Txt>
          {subtitle && !parsed.empty ? <Txt size="xs" muted>{subtitle}</Txt> : null}
        </View>
        {!parsed.empty ? (
          <View style={s.headerActs}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={showText ? (pl ? 'Pokaż kartę' : 'Show card') : (pl ? 'Pokaż jako tekst' : 'Show as text')}
              onPress={() => setShowText((v) => !v)}
              style={s.miniBtn}
            >
              <Txt size="xs" muted>{showText ? (pl ? 'Karta' : 'Card') : (pl ? 'Tekst' : 'Text')}</Txt>
            </Pressable>
            <CopyAct label={w.copy} done={w.copied} text={copyValue} onCopy={onCopy} />
          </View>
        ) : null}
      </View>
      {parsed.empty ? (
        <Txt size="sm" muted>{emptyText(card, pl)}</Txt>
      ) : showText ? (
        <Txt selectable size="sm">{cardDisplayText(card, pl ? 'pl' : 'en')}</Txt>
      ) : card.karta === 'sprawy' ? (
        <SprawyMobile card={card} stale={stale} pl={pl} onSendText={actions?.onSendText} />
      ) : card.karta === 'prace' ? (
        <PraceMobile card={card} pl={pl} />
      ) : card.karta === 'wykres' ? (
        <WykresMobile card={card} pl={pl} />
      ) : card.karta === 'os' ? (
        <OsMobile card={card} pl={pl} />
      ) : card.karta === 'porownanie' ? (
        <PorownanieMobile card={card} pictures={actions?.pictures} pl={pl} />
      ) : card.karta === 'schemat' ? (
        <SchematMobile card={card} stale={stale} pl={pl} onSendText={actions?.onSendText} />
      ) : (
        <RysunekMobile card={card} stale={stale} pl={pl} onSendText={actions?.onSendText} />
      )}
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  card: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.p1,
    padding: 12,
    gap: 12,
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  headerActs: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  miniBtn: { minHeight: TOUCH, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 8 },
  stack: { gap: 8 },
  row: { gap: 6, paddingTop: 8 },
  divider: { borderTopWidth: 1, borderTopColor: C.p2 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  chip: {
    minHeight: TOUCH,
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: C.p3,
    backgroundColor: C.bg,
  },
  chipActive: { backgroundColor: C.cta, borderColor: C.cta },
  chipPrimary: { backgroundColor: C.cta, borderColor: C.cta },
  disabled: { opacity: 0.45 },
  previewBox: {
    gap: 6,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: C.p2,
  },
  bars: { flexDirection: 'row', gap: 2, height: 4 },
  barSeg: { flex: 1, borderRadius: 4, backgroundColor: C.p3 },
  osRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  osTrack: { flex: 1, height: 18, borderRadius: 4, backgroundColor: C.p2, position: 'relative', overflow: 'hidden' },
  osBar: { position: 'absolute', top: 0, bottom: 0, borderRadius: 4 },
  compareRow: { flexDirection: 'row', gap: 8 },
  compareImg: { width: '100%', aspectRatio: 1.6, borderRadius: 8, backgroundColor: C.p2 },
  commentRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  input: {
    flex: 1,
    minHeight: TOUCH,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: C.p3,
    paddingHorizontal: 10,
    color: C.text,
    backgroundColor: C.bg,
  },
}));
