import { useRef, useState, type ComponentRef } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { caseText, clipText, plainLine, readRun, type PhoneBotRun, type ReportCase, type RunState, type RunView } from '@desk2/protocol';
import { Act, CopyAct, NUMBERS, Tap, TOUCH, Txt } from './chatKit';
import { ago } from './logic';
import { Markdown } from './Markdown';
import { C, Icon, ICON, Spinner, themed } from './ui';
import type { Words } from './words';

/** A run of a bot, as on the computer (`components/bots/RunCard.tsx`): its report to read, or why there is none. */

type Group = 'urgent' | 'important' | 'info';
const GROUPS: Group[] = ['urgent', 'important', 'info'];

interface Acts {
  w: Words;
  busy: boolean;
  onRun: () => void;
  /** Sends the bot a question about a case or about the report. */
  onDiscuss: (what: string) => void;
  onCopy: (text: string) => Promise<boolean>;
}

const signs = (): Record<Exclude<RunState, 'running'>, [string, string]> => ({
  urgent: [ICON.warning, C.waiting], important: [ICON.alert, C.text], calm: [ICON.done, C.done], quiet: [ICON.done, C.done],
  denied: [ICON.lock, C.waiting], failed: [ICON.failed, C.minus], skipped: [ICON.skipped, C.muted], report: [ICON.file, C.muted],
});

export function RunSign({ state, size = 24 }: { state: RunState; size?: number }) {
  if (state === 'running') return <Spinner size={size - 4} />;
  // A newer Desk may name a state that this phone does not know.
  const [d, color] = signs()[state] ?? signs().report;
  return <Icon d={d} size={size} color={color} />;
}

const noReport = (state: RunState) => state === 'running' || state === 'skipped' || state === 'denied' || state === 'failed';

/** A message of at most 8 KB is what the computer takes from the phone. */
const asked = (what: string) => clipText(what, 3500, 8000);

function Case({ w, item, onDiscuss, onCopy }: Pick<Acts, 'w' | 'onDiscuss' | 'onCopy'> & { item: ReportCase }) {
  const name = item.title || plainLine(item.text);
  return (
    <View style={s.case}>
      {item.title ? <Txt strong selectable>{plainLine(item.title)}</Txt> : null}
      {item.text ? <Markdown w={w} text={item.text} onCopy={onCopy} /> : null}
      {item.action ? <Markdown w={w} text={`**${w.runs.action}** ${item.action}`} onCopy={onCopy} /> : null}
      {item.command ? (
        <View style={s.command}>
          <Txt selectable mono size="sm" style={{ flex: 1 }}>{item.command}</Txt>
          <CopyAct icon label={w.copy} done={w.copied} say={w.runs.copyCommand} text={item.command} onCopy={onCopy} />
        </View>
      ) : null}
      {item.source ? <Markdown w={w} text={item.source} onCopy={onCopy} /> : null}
      <Act kind="text" d={ICON.chat} label={w.runs.discuss} say={`${w.runs.discuss}: ${name}`} style={{ alignSelf: 'flex-end' }}
        onPress={() => onDiscuss(asked(`${w.runs.about} ${caseText(item, w.runs.action)}`))} />
    </View>
  );
}

function GroupHead({ group, w, count }: { group: Group; w: Words; count: number }) {
  const [d, color] = group === 'urgent' ? [ICON.warning, C.waiting] : group === 'important' ? [ICON.alert, C.text] : [ICON.info, C.muted];
  return (
    <View style={s.groupHead}>
      <Icon d={d} size={18} color={color} />
      <Txt strong accessibilityRole="header">{w.runs[group]}</Txt>
      <Txt muted style={NUMBERS}>{String(count)}</Txt>
    </View>
  );
}

function Cases({ w, view, onRead, onDiscuss, onCopy }: Pick<Acts, 'w' | 'onDiscuss' | 'onCopy'> & { view: RunView; onRead: (section: string) => void }) {
  const [open, setOpen] = useState(false);
  const { lead, urgent, important, info } = view.report;
  const whole = urgent.length ? urgent : important;
  const first: Group = urgent.length ? 'urgent' : 'important';
  return (
    <View style={{ gap: 16 }}>
      {lead ? <Markdown w={w} text={lead} onCopy={onCopy} /> : null}
      {whole.length ? (
        <View>
          <GroupHead group={first} w={w} count={whole.length} />
          {whole.map((c, i) => <Case key={i} w={w} item={c} onDiscuss={onDiscuss} onCopy={onCopy} />)}
        </View>
      ) : null}
      {urgent.length && important.length ? (
        <View>
          <GroupHead group="important" w={w} count={important.length} />
          {important.map((c, i) => (
            <Pressable key={i} accessibilityRole="button" accessibilityLabel={plainLine(c.title || c.text)} onPress={() => onRead('important')} style={s.row}>
              <Txt style={{ flex: 1 }}>{plainLine(c.title || c.text)}</Txt>
              <Icon d={ICON.right} size={16} color={C.subtle} />
            </Pressable>
          ))}
        </View>
      ) : null}
      {info.length ? (
        <View>
          <Pressable accessibilityRole="button" accessibilityLabel={`${w.runs.info}, ${info.length}`} accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={s.row}>
            <View style={{ flex: 1 }}><GroupHead group="info" w={w} count={info.length} /></View>
            <Icon d={ICON.down} size={16} color={C.subtle} />
          </Pressable>
          {open ? info.map((c, i) => <Case key={i} w={w} item={c} onDiscuss={onDiscuss} onCopy={onCopy} />) : null}
        </View>
      ) : null}
    </View>
  );
}

/** What the card says when there is no finished report, and also the reader then. */
function Trouble({ w, run, view, busy, onRun, onCopy, full }: Omit<Acts, 'onDiscuss'> & { run: PhoneBotRun; view: RunView; full?: boolean }) {
  const [raw, setRaw] = useState(false);
  const { state, text } = view;
  const answer = text.answer ? <Markdown w={w} text={text.answer} onCopy={onCopy} /> : null;
  const done = view.outOfTime?.done;
  const partial = state === 'denied' ? answer : done ? <Markdown w={w} text={done} onCopy={onCopy} /> : null;
  if (state === 'running') return full ? answer ?? <Txt>{w.runs.soon}</Txt> : <View style={s.clamp}>{answer ?? <Txt>{w.runs.soon}</Txt>}</View>;
  if (state === 'skipped') {
    return (
      <View style={{ gap: 12 }}>
        <Txt>{w.runs.notWorked}</Txt>
        <Act label={w.runNow} disabled={busy} onPress={onRun} />
      </View>
    );
  }
  return (
    <View style={{ gap: 12 }}>
      {state === 'denied' ? <Txt>{w.runs.denied(text.denied)}</Txt> : (
        <>
          {run.what ? <Txt selectable>{run.what}</Txt> : null}
          {run.advice ? <Txt><Txt strong>{w.runs.todo}</Txt>{` ${run.advice}`}</Txt> : null}
        </>
      )}
      <Act kind="main" label={w.runs.again} disabled={busy} onPress={onRun} />
      {partial ? (
        <View style={{ gap: 8 }}>
          <Txt strong accessibilityRole="header">{w.runs.partial}</Txt>
          {full ? partial : <View style={s.clamp}>{partial}</View>}
        </View>
      ) : null}
      {state === 'failed' && text.answer ? (
        <>
          <Act kind="text" d={ICON.down} label={w.runs.details} onPress={() => setRaw(!raw)} />
          {raw ? <Txt selectable mono size="sm" muted>{text.answer}</Txt> : null}
        </>
      ) : null}
    </View>
  );
}

function Reader({ w, now, locale, run, view, section, busy, onRun, onDiscuss, onCopy, onClose }: Acts & { now: number; locale: string; run: PhoneBotRun; view: RunView; section: string; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const spots = useRef<Record<string, number>>({});
  const reached = useRef(false);
  const [contents, setContents] = useState(false);
  const { report, text, state } = view;
  const bare = noReport(state);
  // The contents stay open: closing them would move every part, and the places are measured with them open.
  const goTo = (id: string) => scroll.current?.scrollTo({ y: spots.current[id] ?? 0, animated: true });
  /** Remembers where a part is; the one the reader was opened at is scrolled to once it is drawn. */
  const spot = (id: string) => (e: { nativeEvent: { layout: { y: number } } }) => {
    spots.current[id] = e.nativeEvent.layout.y;
    if (id === section && !reached.current) { reached.current = true; scroll.current?.scrollTo({ y: e.nativeEvent.layout.y, animated: false }); }
  };
  const toc = [
    ...GROUPS.filter((g) => report[g].length).map((g) => ({ id: g as string, name: `${w.runs[g]}, ${report[g].length}` })),
    ...report.sections.filter((part) => part.id).map((part) => ({ id: part.id, name: part.name })),
  ];
  return (
    <Modal animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <View accessibilityViewIsModal style={{ flex: 1, backgroundColor: C.p0, paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }}>
        <View style={s.bar}>
          <Tap d={ICON.back} label={w.back} onPress={onClose} />
          <Txt size="sm" muted one style={[{ flex: 1 }, NUMBERS]}>{bare ? ago(run.started, now, w, locale) : `${ago(run.started, now, w, locale)} · ${w.runs.minutes(report.minutes)}`}</Txt>
          <Tap d={ICON.chat} label={w.runs.discussAll} onPress={() => { onClose(); onDiscuss(asked(`${w.runs.aboutAll}\n\n${text.answer}`)); }} />
          <CopyAct icon label={w.copy} done={w.copied} say={w.runs.copy} text={text.answer} onCopy={onCopy} />
        </View>
        <ScrollView ref={scroll} style={{ flex: 1 }} contentContainerStyle={s.page}>
          {!bare && toc.length > 1 ? (
            <View>
              <Act kind="text" d={ICON.down} label={w.runs.contents} onPress={() => setContents(!contents)} style={{ alignSelf: 'flex-start' }} />
              {contents ? toc.map((part) => <Act key={part.id} kind="text" label={part.name} onPress={() => goTo(part.id)} style={{ alignSelf: 'flex-start' }} />) : null}
            </View>
          ) : null}
          <View style={{ gap: 4 }}>
            <Txt size="xl" strong accessibilityRole="header">{run.title}</Txt>
            <Txt size="sm" muted>{run.trigger}</Txt>
            {run.notes.map((note) => <Txt key={note} size="sm" color={C.waiting}>{note}</Txt>)}
          </View>
          {bare ? <Trouble w={w} run={run} view={view} busy={busy} onRun={onRun} onCopy={onCopy} full /> : (
            <>
              {report.lead ? <Markdown w={w} text={report.lead} onCopy={onCopy} /> : null}
              {GROUPS.filter((g) => report[g].length).map((g) => (
                <View key={g} onLayout={spot(g)}>
                  <GroupHead group={g} w={w} count={report[g].length} />
                  {report[g].map((c, i) => <Case key={i} w={w} item={c} onDiscuss={(what) => { onClose(); onDiscuss(what); }} onCopy={onCopy} />)}
                </View>
              ))}
              {report.sections.map((part, i) => (
                <View key={part.id || `loose-${i}`} onLayout={part.id ? spot(part.id) : undefined}>
                  <Markdown w={w} text={part.markdown} onCopy={onCopy} />
                </View>
              ))}
            </>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

export function RunCard({ w, locale, now, run, busy, onRun, onDiscuss, onCopy }: Acts & { locale: string; now: number; run: PhoneBotRun }) {
  /** The section the reader is open at, "" for its top; null when it is closed. */
  const [reading, setReading] = useState<string | null>(null);
  const view = readRun(run);
  const { state, report } = view;
  const cases = state === 'urgent' || state === 'important' || state === 'calm';
  const written = !noReport(state);
  const others = state === 'urgent' ? report.count - report.urgent.length : 0;
  const document = [report.lead, ...report.sections.map((part) => part.markdown)].join('\n\n').trim();
  return (
    <View style={s.card} accessibilityLabel={`${w.runs.label}: ${run.title}`}>
      <View style={s.head}>
        <RunSign state={state} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Txt size="lg" strong accessibilityRole="header">{run.title}</Txt>
          <Txt size="sm" muted>{others > 0 ? `${run.trigger} · ${w.runs.others(others)}` : run.trigger}</Txt>
        </View>
        <Txt size="sm" muted style={NUMBERS}>{ago(run.started, now, w, locale)}</Txt>
      </View>
      {run.notes.map((note) => <Txt key={note} size="sm" color={C.waiting}>{note}</Txt>)}
      {cases ? <Cases w={w} view={view} onRead={setReading} onDiscuss={onDiscuss} onCopy={onCopy} />
        : written ? <View style={s.clamp}><Markdown w={w} text={document} onCopy={onCopy} /></View>
          : <Trouble w={w} run={run} view={view} busy={busy} onRun={onRun} onCopy={onCopy} />}
      {written ? (
        <View style={s.foot}>
          <Act d={ICON.file} label={w.runs.read} onPress={() => setReading('')} style={{ flexGrow: 1 }} />
          <Tap d={ICON.refresh} label={w.runs.again} disabled={busy} onPress={onRun} />
        </View>
      ) : (state === 'denied' || state === 'running') && view.text.answer ? (
        // What the bot managed to write is cut short on the card.
        <Act d={ICON.file} label={w.runs.read} onPress={() => setReading('')} />
      ) : null}
      {reading === null ? null : <Reader w={w} now={now} locale={locale} run={run} view={view} section={reading} busy={busy} onRun={onRun} onDiscuss={onDiscuss} onCopy={onCopy} onClose={() => setReading(null)} />}
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  card: { gap: 16, padding: 16, borderRadius: 24, backgroundColor: C.p1 },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  groupHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 },
  case: { gap: 8, paddingTop: 12, paddingBottom: 4, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.edge },
  command: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, borderRadius: 16, backgroundColor: C.p3 },
  row: { minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', gap: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.edge },
  // A beginning to read; the rest is in the reader.
  clamp: { maxHeight: 240, overflow: 'hidden' },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 4, padding: 4 },
  page: { gap: 24, padding: 16, paddingBottom: 48 },
}));
