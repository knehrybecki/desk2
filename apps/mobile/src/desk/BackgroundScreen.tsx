import { useEffect, useRef, useState, type ReactNode } from 'react';
import { View } from 'react-native';
import type { PhoneBackground, PhoneBackgroundTask } from '@desk2/protocol';
import type { IrohTransport } from '../irohTransport';
import { ConfirmSheet } from './Sheets';
import { Button, C, Empty, Group, IconButton, ICON, MEDIUM, Page, Scroll, T, Top } from './ui';
import { usePoll } from './usePoll';
import type { Words } from './words';

/** The list and the confirmation live only for this computer. Nothing is kept on disk. */
export function BackgroundScreen({ w, locale, node, computer, transport, active, banner, message, explain, onBack }: {
  w: Words; locale: string; node: string; computer: string; transport: Pick<IrohTransport, 'host' | 'act'>;
  active: boolean; banner?: ReactNode; message: string | null; explain: (error: unknown) => string; onBack: () => void;
}) {
  const b = w.background;
  const [snapshot, setSnapshot] = useState<{ node: string; data: PhoneBackground } | null>(null);
  const [error, setError] = useState('');
  const [ask, setAsk] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const reading = useRef(0);
  const available = active && !message && transport.host?.node === node;
  const confirming = useRef<string | null>(null);
  useEffect(() => {
    setSnapshot(null);
    setAsk(null);
    setError('');
    setFailed(null);
    return () => { confirming.current = null; reading.current++; };
  }, [node, transport, available]);

  const refresh = usePoll(async () => {
    if (transport.host?.node !== node) return;
    const request = ++reading.current;
    try {
      const next = await transport.act<PhoneBackground>({ kind: 'background' });
      if (request !== reading.current) return;
      if (!Array.isArray(next?.tasks)) {
        setSnapshot(null);
        setAsk(null);
        setError(w.oldDesk);
        return;
      }
      setSnapshot({ node, data: next });
      setError('');
      setFailed((token) => next.tasks.some((task) => task.token === token) ? token : null);
      setAsk((token) => next.tasks.some((task) => task.token === token && task.canStop) ? token : null);
    } catch (e) {
      if (request !== reading.current) return;
      setSnapshot(null);
      setAsk(null);
      setError(explain(e));
    }
  }, 3000, available && !busy, node);

  const data = available && snapshot?.node === node ? snapshot.data : null;
  const tasks = data?.tasks ?? [];
  const selected = tasks.find((task) => task.token === ask && task.canStop);
  confirming.current = selected?.token ?? null;
  const stop = async (token: string) => {
    if (confirming.current !== token || transport.host?.node !== node || busy) return;
    confirming.current = null;
    reading.current++;
    setAsk(null);
    setBusy(token);
    setFailed(null);
    try {
      await transport.act({ kind: 'stopBackground', token });
    } catch {
      setFailed(token);
    } finally {
      setBusy(null);
      refresh();
    }
  };
  const title = (task: PhoneBackgroundTask) => task.program || b[task.kind];
  const detail = (task: PhoneBackgroundTask) => {
    const time = task.since > 0 && new Date(task.since).toLocaleTimeString(locale === 'en' ? 'en-GB' : 'pl-PL');
    return [task.session, time && w.conv.since(time)].filter(Boolean).join(' · ');
  };
  const complete = data?.complete === true;
  const count = tasks.length || (complete ? 0 : '?');
  const note = message || error || (!data ? w.loading : complete ? b.empty : b.partial);
  return (
    <Page>
      <Scroll middle={!tasks.length}>
        {banner}
        <Top title={b.title} note={`${b.count}: ${count}`} onBack={onBack} backLabel={w.back}>
          <IconButton d={ICON.refresh} label={b.refresh} onPress={refresh} disabled={!available || !!busy} />
        </Top>
        {tasks.length ? (
          <Group name={banner ? undefined : computer}>
            {tasks.map((task) => {
              const stopping = task.stage === 'stopping' || busy === task.token;
              const refused = task.stage === 'refused' || task.token === failed;
              const status = stopping ? b.stopping : !task.canStop ? b.unsure : refused ? b.refused : '';
              return (
                <View key={task.token} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12 }}>
                  <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <T style={MEDIUM}>{title(task)}</T>
                    <T look="sm" muted>{detail(task)}</T>
                    {status ? <T look="sm" color={refused ? C.minus : C.muted}>{status}</T> : null}
                  </View>
                  {task.canStop && !stopping ? <Button kind="bad" label={w.conv.stop} disabled={!!busy} onPress={() => setAsk(task.token)} /> : null}
                </View>
              );
            })}
          </Group>
        ) : null}
        {!tasks.length || !complete ? <Empty text={note} /> : null}
      </Scroll>
      {selected ? <ConfirmSheet w={w} title={b.ask} text={[`${w.computer}: ${computer}`, title(selected), detail(selected)].filter(Boolean).join('\n')}
        yes={w.conv.stop} bad onClose={() => setAsk(null)} onYes={() => void stop(selected.token)} /> : null}
    </Page>
  );
}
