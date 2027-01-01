import type { ReactNode } from 'react';
import { Platform, View } from 'react-native';
import type { PhoneRights } from '@desk2/protocol';
import { NtfySettings } from '../components/NtfySettings';
import { UpdateRow } from '../components/UpdateRow';
import type { useNtfy } from '../useNtfy';
import type { LookId } from './colors';
import { RIGHT_NAMES } from './logic';
import { Button, C, Count, Empty, Group, Icon, IconButton, ICON, Page, Row, Scroll, SwitchRow, T, Top } from './ui';
import type { Words } from './words';

const COMPUTER_SCREENS = [ICON.globe, ICON.workflow, ICON.bolt, ICON.skills, ICON.server, ICON.box];
const Next = ({ n, waiting }: { n: number; waiting?: boolean }) => (
  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>{n ? <Count n={n} waiting={waiting} /> : null}<Icon d={ICON.right} size={16} color={C.subtle} /></View>
);

export type MorePlace = 'computer' | 'background' | 'files' | 'review' | 'bots' | 'swarms' | 'voice' | 'notifications' | 'usage' | 'access' | 'theme' | 'settings' | 'remote' | 'search';

/** Everything that has no place of its own in the bar. */
export function MoreScreen({ banner, w, computer, state, bots, swarms, unread, look, awake, onAwake, onOpen }: {
  /** Which computer it is, when there are more. */
  banner?: ReactNode; w: Words; computer: string; state: string; bots: number;
  /** The name of the screen of swarms, and how many there are. */
  swarms: { name: string; count: number }; unread: number; look: LookId;
  /** Null: the computer does not say, or does not answer. */
  awake: boolean | null; onAwake: () => void; onOpen: (place: MorePlace) => void;
}) {
  return (
    <Page>
      <Scroll>
        {banner}
        <Top title={w.tabMore}><IconButton d={ICON.search} label={w.search} onPress={() => onOpen('search')} /></Top>
        <Group>
          <Row d={ICON.laptop} title={computer} note={state} onPress={() => onOpen('computer')} />
          <Row d={ICON.terminal} title={w.background.title} onPress={() => onOpen('background')} />
        </Group>
        <Group>
          <Row d={ICON.folder} title={w.filesLong} onPress={() => onOpen('files')} />
          <Row d={ICON.git} title={w.reviewLong} onPress={() => onOpen('review')} />
          <Row d={ICON.bot} title={w.tabBots} onPress={() => onOpen('bots')} right={<Next n={bots} />} />
          <Row d={ICON.swarm} title={swarms.name} onPress={() => onOpen('swarms')} right={<Next n={swarms.count} />} />
        </Group>
        <Group>
          <Row d={ICON.wave} title={w.speak} onPress={() => onOpen('voice')} />
          <Row d={ICON.bell} title={w.notifications} label={`${w.notifications}, ${w.newCount(unread)}`} onPress={() => onOpen('notifications')} right={<Next n={unread} waiting />} />
        </Group>
        <Group>
          <Row d={ICON.user} title={w.tabUsage} onPress={() => onOpen('usage')} />
          <Row d={ICON.phone} title={w.remote} onPress={() => onOpen('access')} />
          <Row d={ICON.palette} title={w.theme} note={w.looks[look][0]} onPress={() => onOpen('theme')} />
          <SwitchRow d={ICON.coffee} title={w.always} note={w.alwaysShort} on={!!awake} disabled={awake === null} onChange={onAwake} />
          <Row d={ICON.sliders} title={w.settings} onPress={() => onOpen('settings')} />
        </Group>
        <Group name={w.onlyComputer}>
          <T look="sm" muted style={{ paddingVertical: 11, paddingHorizontal: 14 }}>{w.onlyComputerNote}</T>
          {w.computerScreens.map((name, i) => <Row key={name} d={COMPUTER_SCREENS[i]} title={name} onPress={() => onOpen('remote')} right={<Icon d={ICON.monitor} size={16} color={C.subtle} />} />)}
        </Group>
      </Scroll>
    </Page>
  );
}

export interface Notice { id: string; title: string; text: string; when: string; failed: boolean; read: boolean }

export function NotificationsScreen({ w, computer, items, onOpen, onBack }: { w: Words; computer?: string; items: Notice[]; onOpen: (id: string) => void; onBack: () => void }) {
  return (
    <Page>
      <Scroll middle={!items.length}>
        <Top title={w.notifications} note={computer} count={items.filter((n) => !n.read).length} onBack={onBack} backLabel={w.back} />
        {items.length ? (
          <Group>
            {items.map((n) => (
              <Row
                key={n.id} d={ICON.bell} title={n.title} bold={!n.read} onPress={() => onOpen(n.id)} label={[n.title, n.text, n.when].join(', ')}
                note={<T look="sm" color={n.failed ? C.minus : C.muted} numberOfLines={n.read ? undefined : 3}>{n.text}</T>} right={<T look="sm" color={C.subtle}>{n.when}</T>}
              />
            ))}
          </Group>
        ) : <Empty d={ICON.bell} title={w.nothingNew} text={w.nothingNewText} />}
      </Scroll>
    </Page>
  );
}

export function SettingsScreen({ w, locale, onLocale, look, onTheme, notices, noticesNote, onNotices, onAllowNotices, callReadiness, phoneEars, onPhoneEars, ntfy, computer, androidPackage, onRemote, noticeOptions, onUpdate, onPolicy, onBack }: {
  w: Words; locale: string; onLocale: (next: 'pl' | 'en') => void; look: LookId; onTheme: () => void; notices: boolean; noticesNote?: string; onNotices: () => void;
  /** The phone blocks them: the way to its settings. */
  onAllowNotices?: () => void;
  /** Single place showing whether this phone can ring and offering a delayed test ring. */
  callReadiness?: ReactNode;
  /** The phone may recognize speech in calls. */
  phoneEars: boolean; onPhoneEars: () => void;
  /** Instead of looking for a newer version. */
  onUpdate?: () => void; onPolicy: () => void;
  /** Null when notifications come from Apple: a second way would only confuse. */
  ntfy: ReturnType<typeof useNtfy> | null; computer: string; androidPackage?: string | null; onRemote: () => void;
  /** What the phone is told about, one switch each. */
  noticeOptions?: ReactNode; onBack: () => void;
}) {
  return (
    <Page>
      <Scroll>
        <Top title={w.settings} onBack={onBack} backLabel={w.back} />
        <Group name={w.general}><Row d={ICON.palette} title={w.theme} note={w.looks[look][0]} onPress={onTheme} /></Group>
        <Group name={w.language}>
          {([['pl', 'Polski'], ['en', 'English']] as const).map(([id, name]) => (
            <Row key={id} d={ICON.globe} title={name} onPress={() => onLocale(id)} right={locale === id ? <Icon d={ICON.check} size={18} /> : null} />
          ))}
        </Group>
        <Group name={w.notifications}>
          <SwitchRow d={ICON.bell} title={w.phoneNotifications} note={noticesNote ?? w.phoneNotificationsNote} on={notices} onChange={onNotices} />
          {onAllowNotices ? <View style={{ flexDirection: 'row', paddingVertical: 8, paddingHorizontal: 14 }}><Button wrap label={w.openPhoneSettings} onPress={onAllowNotices} /></View> : null}
        </Group>
        {callReadiness}
        <Group name={w.callWords}><SwitchRow d={ICON.mic} title={w.callEars} note={w.callWordsNote(Platform.OS === 'ios' ? 'Apple' : 'Google', phoneEars)} on={phoneEars} onChange={onPhoneEars} /></Group>
        {noticeOptions}
        {ntfy ? <View style={{ paddingTop: 10, paddingHorizontal: 16 }}><NtfySettings locale={locale} ntfy={ntfy} /></View> : null}
        <Group name={w.remote}><Row d={ICON.laptop} title={w.connectedComputer} note={computer} onPress={onRemote} /></Group>
        <UpdateRow w={w} group={w.updates} androidPackage={androidPackage} onPress={onUpdate} />
        <Group name={w.privacy}><Row d={ICON.shield} title={w.policy} note={w.policyNote} onPress={onPolicy} right={<Icon d={ICON.external} size={16} color={C.subtle} />} /></Group>
      </Scroll>
    </Page>
  );
}

/** What this phone may do, and to which computer it belongs. Rights can only be given up here. */
export function RemoteAccessScreen({ w, computer, rights, busy, banner, onChange, onPair, onDisconnect, onBack }: {
  w: Words; computer: string; rights: PhoneRights | null; busy: boolean; banner: ReactNode;
  onChange: (next: PhoneRights) => void; onPair: () => void; onDisconnect: () => void; onBack: () => void;
}) {
  return (
    <Page>
      <Scroll>
        {banner}
        <Top title={w.remote} note={w.connectedTo(computer)} onBack={onBack} backLabel={w.back} />
        <Group name={w.phoneMay}>
          {RIGHT_NAMES.map((name) => (
            <SwitchRow key={name} title={w.rights[name][0]} note={w.rights[name][1]} on={!!rights?.[name]} disabled={busy || !rights?.[name]} onChange={() => { if (rights) onChange({ ...rights, [name]: !rights[name] }); }} />
          ))}
        </Group>
        <T look="sm" muted style={{ paddingTop: 10, paddingHorizontal: 18 }}>{w.accessText}</T>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 14, paddingHorizontal: 16 }}>
          <Button label={w.changeComputer} onPress={onPair} />
          <Button kind="bad" label={w.disconnect} onPress={onDisconnect} />
        </View>
      </Scroll>
    </Page>
  );
}
