// The new parts of the phone, drawn with the parts of the app. A drawing to look at, not code to move into the app.
import React, { useEffect, useMemo, useSyncExternalStore } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { AskCard } from '@mobile/src/desk/AskCard';
import { ConfirmSheet, ListSheet, TextSheet } from '@mobile/src/desk/Sheets';
import { Button, C, Icon, IconButton, ICON, MEDIUM, Sheet, STRONG, T, themed, TOUCH } from '@mobile/src/desk/ui';
import { IrohTransport } from '@mobile/src/irohTransport';
import { iroh } from './computers';
import { EN, fleet, type Pc } from './fleet';

export const useFleet = () => { useSyncExternalStore(fleet.subscribe, fleet.version); return fleet; };
const say = (pl: string, en: string) => (EN() ? en : pl);
const few = (n: number) => n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14);
const waitsText = (n: number) => say(`${n} ${few(n) ? 'czekają' : 'czeka'}`, `${n} waiting`);
const worksText = (n: number) => say(`${n} ${few(n) ? 'pracują' : 'pracuje'}`, `${n} working`);
const icon = (pc: Pc) => (pc.os === 'macos' ? ICON.laptop : pc.os === 'windows' ? ICON.monitor : ICON.server);
const isOn = (pc: Pc) => pc.on && !fleet.noneOn();
const Dot = ({ on }: { on: boolean }) => <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: on ? C.done : C.subtle }} />;

/** The transport of the chosen computer; every other hook of the app gets it as it gets the only one today. */
export function useFleetTransport(base: any, locale: string) {
  const f = useFleet();
  (window as any).__lang = locale;
  const real = !!base.transport.host && !!f.at();
  const at = f.at();
  const transport = useMemo(() => (real ? new IrohTransport(iroh as any, '0'.repeat(64), { node: at, relay: null, addrs: [] }) : base.transport), [real, at, base.transport]);
  return {
    ...base, transport, epoch: `${base.epoch}:${at}`, notice: f.notice() ?? base.notice,
    pairFromUrl: !base.transport.host ? base.pairFromUrl : async () => { fleet.add(); base.cancelAsk(); return true; },
  };
}

/** Which computer is on the screen, above the title of each main screen. With one computer it is not there. */
export function Switcher({ flat }: { flat?: boolean }) {
  const f = useFleet();
  if (!f.many()) return null;
  const now = f.get(f.at()), others = f.elsewhere();
  if (f.chips) {
    return (
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 8, paddingTop: 4, paddingBottom: 4, paddingHorizontal: 16 }}>
        {f.all().map((pc) => {
          const on = pc.id === f.at(), n = pc.waits.length;
          return (
            <Pressable key={pc.id} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={[pc.name, isOn(pc) ? (n ? waitsText(n) : '') : say('nie odpowiada', 'not answering')].filter(Boolean).join(', ')} onPress={() => f.go(pc.id)} style={[s.chip, on && { backgroundColor: C.cta, borderColor: 'transparent' }]}>
              <T one color={on ? C.ink : isOn(pc) ? C.text : C.subtle} style={{ fontSize: 14, lineHeight: 20, maxWidth: 180, ...MEDIUM }}>{pc.name}</T>
              {isOn(pc) && n ? <T look="xs" color={on ? C.ink : C.waiting} style={STRONG}>{String(n)}</T> : null}
            </Pressable>
          );
        })}
        <IconButton d={ICON.plus} label={say('Dodaj komputer', 'Add a computer')} onPress={() => f.show('list')} />
      </ScrollView>
    );
  }
  const from = [...new Set(others.map((x: any) => x.pc))];
  const news = !others.length ? '' : from.length === 1 ? `${f.get(from[0] as string)?.name}: ${waitsText(others.length)}` : say(`Na innych: ${waitsText(others.length)}`, `On the others: ${waitsText(others.length)}`);
  const state = isOn(now) ? say('Połączony', 'Connected') : say('Nie odpowiada', 'Not answering');
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={`${say('Komputer', 'Computer')}: ${now.name}, ${state}${news ? `. ${news}` : ''}`} accessibilityHint={say('Pokazuje listę komputerów', 'Shows the list of computers')}
      onPress={() => f.show('list')} style={({ pressed }) => [s.now, flat && { marginTop: 0 }, pressed && { backgroundColor: C.raised }]}
    >
      <Icon d={icon(now)} size={20} color={C.muted} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <T numberOfLines={2} style={STRONG}>{now.name}</T>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {news ? <View style={{ alignSelf: 'flex-start', marginTop: 7, width: 7, height: 7, borderRadius: 4, backgroundColor: C.waiting }} /> : <Dot on={isOn(now)} />}
          <T look="sm" numberOfLines={3} color={news ? C.waiting : C.muted} style={{ flexShrink: 1, ...(news && MEDIUM) }}>{news || state}</T>
        </View>
      </View>
      <Icon d={ICON.down} size={18} color={C.muted} />
    </Pressable>
  );
}

/** No computer answers: then it is the phone, not five computers. */
export function NoneOn() {
  return (
    <View accessibilityLiveRegion="polite" style={[s.now, { borderColor: C.edge }]}>
      <Icon d={ICON.globe} color={C.muted} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <T look="sm" style={STRONG}>{say('Żaden komputer nie odpowiada', 'No computer answers')}</T>
        <T look="sm" muted>{say('Sprawdź internet w telefonie. Desk połączy się sam.', 'Check the internet on the phone. Desk will connect by itself.')}</T>
      </View>
    </View>
  );
}

/** From which computer a request comes. Always above what is asked, and only when there are two or more. */
export function From({ wait }: { wait: any }) {
  const f = useFleet();
  if (!wait.pc || !f.many()) return null;
  const pc = f.get(wait.pc);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
      <Icon d={icon(pc)} size={16} color={C.muted} />
      <T look="sm" muted numberOfLines={2} style={{ flexShrink: 1, ...STRONG }}>{pc.name}</T>
    </View>
  );
}

/** Under the title of a conversation: where a message goes. */
export function ChatPlace() {
  const f = useFleet();
  return f.many() ? <T look="xs" one muted maxFontSizeMultiplier={1.2}>{f.nameNow()}</T> : null;
}

/** Over an open conversation, when another computer asks. It covers nothing and answers nothing by itself. */
export function Strip() {
  const f = useFleet();
  const wait = f.elsewhere()[0];
  if (!f.strip() || !wait) return null;
  const pc = f.get(wait.pc);
  return (
    <View accessibilityLiveRegion="polite" style={s.strip}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${pc.name} ${say('prosi o zgodę', 'asks for approval')}: ${wait.title}`} onPress={() => f.show(`ask:${pc.id}`)} style={({ pressed }) => [s.stripMain, pressed && { opacity: 0.7 }]}>
        <Icon d={icon(pc)} size={18} color={C.waiting} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <T look="sm" one color={C.waiting} style={STRONG}>{pc.name}</T>
          <T look="sm" numberOfLines={2}>{say('Prosi o zgodę', 'Asks for approval')}: {wait.title}</T>
        </View>
      </Pressable>
      <IconButton d={ICON.close} size={18} label={say('Schowaj', 'Hide')} onPress={f.closeStrip} />
    </View>
  );
}

function PcRow({ pc }: { pc: Pc }) {
  const f = useFleet();
  const at = pc.id === f.at(), n = pc.waits.length, on = isOn(pc);
  const note = !on ? `${say('Nie odpowiada', 'Not answering')}${pc.seen ? `, ${say('ostatnio', 'last seen')} ${pc.seen}` : ''}` : pc.works ? worksText(pc.works) : say('Nic nie pracuje', 'Nothing is working');
  return (
    <View style={[s.pc, at && { backgroundColor: C.raised }]}>
      <Pressable accessibilityRole="radio" accessibilityState={{ checked: at }} accessibilityLabel={[pc.name, on && n ? waitsText(n) : '', note].filter(Boolean).join(', ')} onPress={() => f.go(pc.id)} style={({ pressed }) => [s.pcMain, pressed && { opacity: 0.7 }]}>
        <Icon d={icon(pc)} color={on ? C.text : C.subtle} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <T numberOfLines={2} color={on ? C.text : C.muted} style={MEDIUM}>{pc.name}</T>
          <T look="sm" muted>{on && n ? <T look="sm" color={C.waiting} style={MEDIUM}>{`${waitsText(n)} ${say('na Ciebie', 'for you')}`}</T> : null}{on && n ? ' · ' : ''}{note}</T>
        </View>
        {at ? <Icon d={ICON.check} size={18} /> : null}
      </Pressable>
      <IconButton d={ICON.more} label={say(`Więcej: ${pc.name}`, `More: ${pc.name}`)} onPress={() => f.show(`menu:${pc.id}`)} />
    </View>
  );
}

/** The sheets of the computers. One of them at a time. */
export function FleetSheets({ w, onAdd }: { w: any; onAdd: () => void }) {
  const f = useFleet();
  const [k, id] = f.sheet().split(':');
  const pc = f.get(id), close = () => f.show('');
  if (!k) return null;
  const stay = f.all().filter((p) => p.id !== id).map((p) => p.name);
  switch (k) {
    case 'list': return (
      <Sheet title={say('Komputery', 'Computers')} closeLabel={w.close} onClose={close} footer={<Button d={ICON.plus} label={say('Dodaj komputer', 'Add a computer')} onPress={() => { close(); onAdd(); }} />}>
        <View accessibilityRole="radiogroup" style={{ gap: 4 }}>{f.all().map((p) => <PcRow key={p.id} pc={p} />)}</View>
      </Sheet>
    );
    case 'menu': return (
      <ListSheet
        w={w} title={pc.name} onClose={close}
        items={[
          ...(isOn(pc) || pc.os !== 'macos' ? [] : [{ d: ICON.power, name: w.wake, note: say('Działa w tej samej sieci Wi-Fi', 'Works in the same Wi-Fi network'), run: close }]),
          { d: ICON.pencil, name: w.rename, note: say('Nowa nazwa będzie tylko w tym telefonie', 'The new name stays in this phone'), run: () => f.show(`rename:${id}`) },
          { d: ICON.shield, name: say('Co może ten telefon', 'What this phone may do'), run: () => f.go(id, { k: 'access' }) },
          { d: ICON.close, name: w.disconnect, bad: true, run: () => f.show(`remove:${id}`) },
        ]}
      />
    );
    case 'rename': return <TextSheet w={w} title={say('Nazwa komputera', 'Name of the computer')} hint={say('Nazwa w tym telefonie', 'Name in this phone')} load={async () => pc.name} save={async (text) => { f.rename(id, text.trim()); close(); return ''; }} onClose={close} />;
    case 'remove': return (
      <ConfirmSheet
        w={w} title={say('Rozłączyć?', 'Disconnect?')} yes={w.disconnect} bad onClose={close} onYes={() => f.remove(id)}
        text={[
          say(`Ten telefon przestanie widzieć ${pc.name} i dostawać z niego powiadomienia. Agenci pracują tam dalej.`, `This phone will no longer see ${pc.name} or get its notifications. The agents there go on working.`),
          stay.length === 1 ? say(`${stay[0]} zostaje połączony.`, `${stay[0]} stays connected.`) : say('Pozostałe komputery zostają połączone.', 'The other computers stay connected.'),
          say('Żeby wrócić, zeskanuj nowy kod.', 'To come back, scan a new code.'),
        ].join(' ')}
      />
    );
    case 'ask': {
      const wait = pc.waits[0];
      return wait ? (
        <Sheet title={w.isWaiting} closeLabel={w.close} onClose={close}>
          <From wait={wait} />
          <T style={{ marginBottom: 12, ...STRONG }}>{wait.title}</T>
          <AskCard w={w} agent="claude" busy={false} ask={{ id: wait.id, title: wait.text, view: { full: wait.code }, block: null, reason: null, where: `${pc.name}, ${wait.place}` }} onAnswer={(allow: boolean) => f.answer(wait, allow)} />
          <Button kind="quiet" label={say('Otwórz rozmowę', 'Open the conversation')} onPress={() => f.go(pc.id, { k: 'session', slug: wait.slug })} style={{ marginTop: 8 }} />
        </Sheet>
      ) : null;
    }
    default: return null;
  }
}

/** What was wanted before this computer came on the screen: its access, its conversation. */
export function useWish(open: (screen: any) => void, openSession: (slug: string) => void) {
  const f = useFleet(), v = f.version();
  useEffect(() => {
    const wish = f.take();
    if (wish?.k === 'access') open({ k: 'access' });
    if (wish?.k === 'session') openSession(wish.slug);
  }, [v]); // eslint-disable-line react-hooks/exhaustive-deps
}

const s = themed(() => StyleSheet.create({
  now: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, marginTop: 4, marginHorizontal: 16, marginBottom: 4, paddingVertical: 8, paddingHorizontal: 12, borderWidth: 1, borderColor: C.line, borderRadius: 12, backgroundColor: C.card },
  chip: { minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, borderRadius: 24, borderWidth: 1, borderColor: C.edge },
  strip: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 12, marginBottom: 4, borderRadius: 12, borderWidth: 1, borderColor: C.waitingLine, backgroundColor: C.card },
  stripMain: { flex: 1, minWidth: 0, minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, paddingLeft: 12 },
  pc: { flexDirection: 'row', alignItems: 'center', borderRadius: 8 },
  pcMain: { flex: 1, minWidth: 0, minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, paddingLeft: 12 },
}));
