import { Pressable, StyleSheet, View } from 'react-native';
import { AskCard } from './AskCard';
import { FromLine, iconOf } from './FromLine';
import type { Wait } from './logic';
import type { Os } from './useOthers';
import { Button, C, Icon, IconButton, ICON, MEDIUM, Sheet, STRONG, T, themed } from './ui';
import type { Words } from './words';

/** A computer as the list shows it. */
export interface PcView {
  node: string; name: string; os?: Os;
  /** Null: not known yet. */
  online: boolean | null;
  working: number; waiting: number;
  /** Messages waiting in the phone's offline queue for this computer. */
  queued?: number;
  /** When it last answered, in words. */
  seen?: string;
}

/** When a computer last answered: an hour of today or yesterday, before that only the day. */
export function seenAt(ms: number, now: number, w: Words, locale: string): string {
  const [then, today] = [new Date(ms), new Date(now)];
  const lang = locale === 'en' ? 'en-GB' : 'pl-PL';
  const time = `${then.getHours()}:${String(then.getMinutes()).padStart(2, '0')}`;
  if (then.toDateString() === today.toDateString()) return w.fleet.today(time);
  const before = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  return then.toDateString() === before.toDateString() ? w.fleet.yesterday(time) : then.toLocaleDateString(lang, { day: 'numeric', month: 'long' });
}

const Dot = ({ color }: { color: string }) => <View style={{ width: 7, height: 7, marginTop: 7, borderRadius: 4, backgroundColor: color }} />;

/** Which computer is on the screen, above the title of each main screen. Only with two or more. */
export function Switcher({ w, now, others, onPress }: { w: Words; now: PcView; others: PcView[]; onPress: () => void }) {
  const f = w.fleet;
  const asking = others.filter((o) => o.waiting);
  const n = asking.reduce((sum, o) => sum + o.waiting, 0);
  const news = !n ? '' : asking.length === 1 ? `${asking[0].name}: ${w.waits(n)}` : f.onOthers(w.waits(n));
  const state = now.online === null ? w.loading : now.online ? w.connectedState : w.silentState;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={[`${w.computer}: ${now.name}`, state, news].filter(Boolean).join(', ')} accessibilityHint={f.showList} onPress={onPress} style={({ pressed }) => [s.now, pressed && { backgroundColor: C.raised }]}>
      <Icon d={iconOf(now.os)} color={C.muted} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <T numberOfLines={2} style={STRONG}>{now.name}</T>
        <View style={{ flexDirection: 'row', gap: 6 }}>
          <Dot color={news ? C.waiting : now.online ? C.done : C.subtle} />
          <T look="sm" numberOfLines={3} color={news ? C.waiting : C.muted} style={{ flexShrink: 1, ...(news && MEDIUM) }}>{news || state}</T>
        </View>
      </View>
      <Icon d={ICON.down} size={18} color={C.muted} />
    </Pressable>
  );
}

/** No computer answers: then it is rather the phone than all of them. */
export const NoneOn = ({ w }: { w: Words }) => (
  <View accessibilityLiveRegion="polite" style={[s.now, { borderColor: C.edge }]}>
    <Icon d={ICON.globe} color={C.muted} />
    <View style={{ flex: 1, minWidth: 0 }}>
      <T look="sm" style={STRONG}>{w.fleet.noneOn}</T>
      <T look="sm" muted>{w.fleet.noneOnText}</T>
    </View>
  </View>
);

/** Over an open conversation, when another computer asks. It answers nothing by itself. */
export function AskStrip({ w, wait, onOpen, onHide }: { w: Words; wait: Wait; onOpen: () => void; onHide: () => void }) {
  const what = `${wait.ring ? w.fleet.rings : wait.kind === 'approval' ? w.asksApproval : w.asksQuestion}: ${wait.title}`;
  return (
    <View accessibilityLiveRegion="polite" style={s.strip}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${wait.from?.name}. ${what}`} onPress={onOpen} style={({ pressed }) => [s.stripMain, pressed && { opacity: 0.7 }]}>
        <Icon d={iconOf(wait.from?.os)} size={18} color={C.waiting} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <T look="sm" one color={C.waiting} style={STRONG}>{wait.from?.name}</T>
          <T look="sm" numberOfLines={2}>{what}</T>
        </View>
      </Pressable>
      <IconButton d={ICON.close} size={18} label={w.fleet.hide} onPress={onHide} />
    </View>
  );
}

/** The computers of this phone. A tap brings one on the screen, the dots open what can be done with it. */
export function ComputersSheet({ w, list, at, onPick, onMore, onAdd, onClose }: {
  w: Words; list: PcView[]; at: string; onPick: (node: string) => void; onMore: (node: string) => void; onAdd: () => void; onClose: () => void;
}) {
  return (
    <Sheet title={w.fleet.title} closeLabel={w.close} onClose={onClose} footer={<Button d={ICON.plus} label={w.changeComputer} onPress={onAdd} />}>
      <View accessibilityRole="radiogroup" style={{ gap: 4 }}>
        {list.map((pc) => {
          const [here, on] = [pc.node === at, !!pc.online];
          const asks = on && pc.waiting ? w.fleet.forYou(w.waits(pc.waiting)) : '';
          const queuedNote = pc.queued ? w.offlineQueue.queuedCount(pc.queued) : '';
          const note = pc.online === null ? w.loading : !on ? [w.silentState, pc.seen && w.fleet.last(pc.seen)].filter(Boolean).join(', ') : w.fleet.works(pc.working);
          return (
            <View key={pc.node} style={[s.pc, here && { backgroundColor: C.raised }]}>
              <Pressable accessibilityRole="radio" accessibilityState={{ checked: here }} accessibilityLabel={[pc.name, asks, queuedNote, note].filter(Boolean).join(', ')} onPress={() => onPick(pc.node)} style={({ pressed }) => [s.pcMain, pressed && { opacity: 0.7 }]}>
                <Icon d={iconOf(pc.os)} color={on ? C.text : C.subtle} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <T numberOfLines={2} color={on ? C.text : C.muted} style={MEDIUM}>{pc.name}</T>
                  <T look="sm" muted>{asks ? <T look="sm" color={C.waiting} style={MEDIUM}>{asks}</T> : null}{asks ? ' · ' : ''}{queuedNote ? <T look="sm" color={C.waiting} style={MEDIUM}>{queuedNote}</T> : null}{queuedNote ? ' · ' : ''}{note}</T>
                </View>
                {here ? <Icon d={ICON.check} size={18} /> : null}
              </Pressable>
              <IconButton d={ICON.more} label={w.moreFor(pc.name)} onPress={() => onMore(pc.node)} />
            </View>
          );
        })}
      </View>
    </Sheet>
  );
}

/** What another computer asks, over what is on the screen. What is not here whole can only be opened there. */
export function OtherAskSheet({ w, wait, busy, onAnswer, onOpen, onClose }: { w: Words; wait: Wait; busy: boolean; onAnswer: (allow: boolean) => void; onOpen?: () => void; onClose: () => void }) {
  const here = wait.kind === 'approval' && wait.whole;
  return (
    <Sheet title={w.isWaiting} closeLabel={w.close} onClose={onClose}>
      <FromLine from={wait.from} />
      <T style={{ marginBottom: 12, ...STRONG }}>{wait.title}</T>
      {here ? (
        <AskCard w={w} agent={wait.agent ?? 'desk'} busy={busy} ask={{ id: wait.request ?? wait.id, title: wait.text || undefined, view: { full: wait.code }, block: null, reason: null, computer: wait.from?.name, where: wait.place }} onAnswer={(allow) => onAnswer(allow)} />
      ) : <T muted numberOfLines={8}>{wait.text || wait.code}</T>}
      {onOpen ? <Button kind={here ? 'quiet' : 'main'} label={w.fleet.openThere} onPress={onOpen} style={{ marginTop: here ? 8 : 16 }} /> : null}
    </Sheet>
  );
}

const s = themed(() => StyleSheet.create({
  now: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, marginTop: 4, marginHorizontal: 16, marginBottom: 4, paddingVertical: 8, paddingHorizontal: 12, borderWidth: 1, borderColor: C.line, borderRadius: 12, backgroundColor: C.card },
  strip: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 12, marginBottom: 4, borderRadius: 12, borderWidth: 1, borderColor: C.waitingLine, backgroundColor: C.card },
  stripMain: { flex: 1, minWidth: 0, minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, paddingLeft: 12 },
  pc: { flexDirection: 'row', alignItems: 'center', borderRadius: 8 },
  pcMain: { flex: 1, minWidth: 0, minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, paddingLeft: 12 },
}));
