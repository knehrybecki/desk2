import { useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { EVENING_HOURS, EVENING_USUAL, type PhoneComputer } from '@desk2/protocol';
import { BotFace } from './BotFace';
import type { Gathered, Night, PlanRow } from './eveningPlan';
import { Button, C, Card, Group, Icon, ICON, Mark, MEDIUM, Row, Segment, Sheet, STRONG, SwitchRow, T, themed } from './ui';
import type { Words } from './words';

/** "Done for today", right under the greeting. */
export function EveningRow({ w, onPress }: { w: Words; onPress: () => void }) {
  return <View style={s.first}><Group><Row d={ICON.moon} title={w.evening.finish} right={null} onPress={onPress} /></Group></View>;
}

/** The silence on the first screen, in the place of what waits. Without `onBack` this phone may not end it. */
export function EveningCard({ w, gathered, busy, onBack, onHour }: { w: Words; gathered: Gathered | null; busy: boolean; onBack?: () => void; onHour?: () => void }) {
  const e = w.evening;
  return (
    <View style={s.first}>
      <Group>
        <View style={s.card}>
          <View style={s.top}>
            <View style={s.moon}><Icon d={ICON.moon} /></View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <T accessibilityRole="header" style={s.title}>{gathered ? e.gathered(gathered.finished) : e.gathersThere}</T>
              {gathered ? <T muted style={s.note}>{e.counts(gathered.decide, gathered.stopped)}</T> : null}
            </View>
          </View>
          {gathered ? <T>{e.gathers}</T> : null}
          {onBack && onHour ? (
            <View style={s.buttons}>
              <Button wrap kind="main" label={e.back} disabled={busy} onPress={onBack} style={s.button} />
              <Button wrap label={e.change} disabled={busy} onPress={onHour} style={s.button} />
            </View>
          ) : null}
        </View>
      </Group>
    </View>
  );
}

function Plan({ w, row }: { w: Words; row: PlanRow }) {
  const says = w.evening.states[row.state];
  return (
    <View accessible accessibilityLabel={[row.title, row.note, says].filter(Boolean).join(', ')} style={s.plan}>
      {row.bot ? <View style={s.face}><BotFace row bot={row.bot} busy={row.state === 'works'} /></View> : <Mark agent={row.agent} d={row.agent ? undefined : ICON.chat} />}
      <View style={{ flex: 1, minWidth: 0 }}>
        <T numberOfLines={2} style={MEDIUM}>{row.title}</T>
        {row.note ? <T look="sm" one muted>{row.note}</T> : null}
      </View>
      <View style={s.state}>
        <View style={[s.dot, { backgroundColor: row.state === 'works' ? C.done : C.waiting }]} />
        <T look="sm" muted style={{ flexShrink: 1 }}>{says}</T>
      </View>
    </View>
  );
}

/** What goes on until the morning, and the hour until which everything is silent. `onStart` answers what went wrong, or nothing. */
export function EveningSheet({ w, computer, night, plan, onStart, onClose }: {
  w: Words; computer: PhoneComputer; night: Night | null; plan: PlanRow[]; onStart: (hour: number, lid?: boolean) => Promise<string>; onClose: () => void;
}) {
  const e = w.evening;
  const { fontScale } = useWindowDimensions();
  const [hour, setHour] = useState<number>(night?.hour ?? EVENING_USUAL);
  /** Null: as it is on the computer. */
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const { battery, evening } = computer;
  const was = evening?.lid ?? false;
  const lid = chosen ?? was;
  // Nobody at the computer would see the question for its password.
  const asks = !was && !!evening?.lidAsks;
  const works = plan.some((r) => r.state === 'works');
  const stands = plan.filter((r) => r.state !== 'works').length;
  const start = async () => {
    setBusy(true);
    setFailed('');
    const wrong = await onStart(hour, lid === was ? undefined : lid);
    setBusy(false);
    if (wrong) setFailed(wrong);
    else onClose();
  };
  return (
    <Sheet
      title={e.finish} closeLabel={w.close} onClose={onClose}
      footer={(
        <>
          {failed || stands ? <T look="sm" muted={!failed} color={failed ? C.minusText : undefined} accessibilityLiveRegion="polite">{failed || e.stay(stands)}</T> : null}
          <View style={s.end}>
            <Button wrap label={w.cancel} disabled={busy} onPress={onClose} style={{ flexGrow: 1, flexBasis: 90 * fontScale }} />
            <Button wrap kind="main" label={e.finish} disabled={busy} onPress={() => { void start(); }} style={{ flexGrow: 2, flexBasis: 150 * fontScale }} />
          </View>
        </>
      )}
    >
      <View style={{ gap: 14 }}>
        <View style={{ marginHorizontal: -10, marginBottom: -10 }}>
          <Segment name={e.pick} value={String(hour)} items={EVENING_HOURS.map((h) => ({ id: String(h), label: `${h}:00` }))} onPick={(id) => setHour(Number(id))} />
        </View>
        {works && battery && !battery.charging ? (
          <Card style={{ borderColor: C.waitingLine }}>
            <View style={s.warn}>
              <T accessibilityRole="header" color={C.waiting} style={STRONG}>{e.battery(battery.percent)}</T>
              <T look="sm" muted>{e.batteryNote}</T>
            </View>
            <SwitchRow title={e.lid} note={asks ? e.lidAsks : lid ? e.lidOn : e.lidOff} on={lid} disabled={busy || asks} onChange={() => setChosen(!lid)} />
          </Card>
        ) : null}
        <View>
          <T accessibilityRole="header" look="h3" style={{ paddingBottom: 4 }}>{e.morning}</T>
          {plan.length ? plan.map((row) => <Plan key={row.key} w={w} row={row} />) : <T muted>{e.nothing}</T>}
        </View>
        <View style={s.line}><Icon d={ICON.moon} size={16} color={C.muted} /><T look="sm" muted style={{ flex: 1 }}>{e.calls}</T></View>
      </View>
    </Sheet>
  );
}

const s = themed(() => StyleSheet.create({
  // `Group` keeps room for a name above it, and the greeting has its own.
  first: { marginTop: -10, marginBottom: 10 },
  card: { gap: 12, padding: 16 },
  top: { flexDirection: 'row', gap: 12 },
  moon: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: C.raised },
  title: { fontSize: 17, lineHeight: 23, letterSpacing: -0.3, ...STRONG },
  note: { fontSize: 14, lineHeight: 20 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { flexGrow: 1 },
  plan: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6 },
  face: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  state: { maxWidth: '42%', flexDirection: 'row', alignItems: 'center', gap: 7 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  warn: { gap: 2, paddingVertical: 12, paddingHorizontal: 14 },
  line: { flexDirection: 'row', gap: 8 },
  end: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
}));
