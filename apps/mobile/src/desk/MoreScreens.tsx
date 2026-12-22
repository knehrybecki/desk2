import { ScrollView, View } from 'react-native';
import { NtfySettings } from '../components/NtfySettings';
import { UpdateRow } from '../components/UpdateRow';
import type { useNtfy } from '../useNtfy';
import { Button, C, Card, Empty, Icon, ICON, Page, Row, Section, SwitchRow, T, Top } from './ui';
import type { Words } from './words';

export interface Notice { id: string; title: string; text: string; when: string; failed: boolean; read: boolean }

export function NotificationsScreen({ w, items, onOpen, onBack }: { w: Words; items: Notice[]; onOpen: (id: string) => void; onBack: () => void }) {
  return (
    <Page bottom>
      <Top title={w.notifications} onBack={onBack} backLabel={w.back} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 12, paddingVertical: 8 }}>
        {items.length ? null : <Empty text={w.newCount(0)} />}
        {items.map((n) => (
          <Card key={n.id} style={{ padding: 16, gap: 6, opacity: n.read ? 0.7 : 1 }}>
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <T bold={!n.read} color={n.failed ? C.minus : undefined} style={{ flex: 1 }} onPress={() => onOpen(n.id)}>{n.title}</T>
              <T look="xs" muted>{n.when}</T>
            </View>
            <T look="sm" muted selectable>{n.text}</T>
          </Card>
        ))}
      </ScrollView>
    </Page>
  );
}

export function SettingsScreen({ w, locale, onLocale, notices, onNotices, ntfy, computer, onDisconnect, onBack }: {
  w: Words; locale: string; onLocale: (next: 'pl' | 'en') => void; notices: boolean; onNotices: () => void;
  /** Null when notifications come from Apple: a second way would only confuse. */
  ntfy: ReturnType<typeof useNtfy> | null; computer: string; onDisconnect: () => void; onBack: () => void;
}) {
  return (
    <Page bottom>
      <Top title={w.settings} onBack={onBack} backLabel={w.back} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 12, paddingTop: 8, paddingBottom: 24 }}>
        <Card><SwitchRow title={w.phoneNotifications} note={w.phoneNotificationsNote} on={notices} onChange={onNotices} /></Card>
        {ntfy ? <NtfySettings locale={locale} ntfy={ntfy} /> : null}
        <Section name={w.language} />
        <Card>
          {([['pl', 'Polski'], ['en', 'English']] as const).map(([id, name]) => (
            <Row key={id} min={52} title={name} onPress={() => onLocale(id)} right={locale === id ? <Icon d={ICON.check} size={20} width={2.2} /> : null} />
          ))}
        </Card>
        <Section name={w.connectedComputer} />
        <View style={{ paddingHorizontal: 16, gap: 12 }}>
          <T>{computer}</T>
          <Button kind="line" label={w.disconnect} onPress={onDisconnect} />
        </View>
        <Section name={w.appSection} />
        <UpdateRow w={w} />
      </ScrollView>
    </Page>
  );
}
