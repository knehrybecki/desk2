import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import type { PhoneAction, PhoneChoices, PhoneFile, PhoneFolder } from '@desk2/protocol';
import { folderName } from './logic';
import { Button, C, Empty, Icon, ICON, Page, Row, T, Top } from './ui';
import type { Words } from './words';

type Act = <R>(action: PhoneAction) => Promise<R>;

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Projects first, then their folders and files. Only what Desk knows; nothing is changed here. */
export function FilesScreen({ w, act, explain, trail, onTrail, onCopy, onClose }: {
  w: Words; act: Act; explain: (e: unknown) => string;
  /** The folders that were opened, and at the end maybe a file. */
  trail: { path: string; file?: boolean }[]; onTrail: (next: { path: string; file?: boolean }[]) => void;
  onCopy: (text: string) => void; onClose: () => void;
}) {
  const [shown, setShown] = useState<{ key: string; projects?: PhoneChoices['projects']; folder?: PhoneFolder; file?: PhoneFile; error?: string } | null>(null);
  const here = trail[trail.length - 1];
  const key = here ? `${here.file ? 'f' : 'd'}:${here.path}` : '';
  useEffect(() => {
    let alive = true;
    const read = async () => {
      try {
        if (!here) return { projects: (await act<PhoneChoices>({ kind: 'choices' })).projects };
        if (here.file) return { file: await act<PhoneFile>({ kind: 'readFile', path: here.path }) };
        return { folder: await act<PhoneFolder>({ kind: 'files', path: here.path }) };
      } catch (e) {
        return { error: explain(e) };
      }
    };
    void read().then((next) => { if (alive) setShown({ key, ...next }); });
    return () => { alive = false; };
  }, [act, explain, key]); // eslint-disable-line react-hooks/exhaustive-deps -- `key` says what `here` is
  const now = shown?.key === key ? shown : null;
  const file = now?.file;
  return (
    <Page bottom>
      <Top title={here ? folderName(here.path) : w.filesTile} backLabel={w.back} onBack={() => (here ? onTrail(trail.slice(0, -1)) : onClose())} />
      {!now ? <Empty text={w.loading} /> : null}
      {now?.error ? <Empty text={now.error} /> : null}
      {now?.projects || now?.folder ? (
        <ScrollView style={{ flex: 1 }}>
          {now.projects?.map((p) => (
            <Row key={p.path} min={56} left={<Icon d={ICON.folder} color={C.muted} />} title={p.name} note={p.path} onPress={() => onTrail([{ path: p.path }])} />
          ))}
          {now.folder && !now.folder.entries.length ? <Empty text={w.noFiles} /> : null}
          {now.folder?.entries.map((e) => (
            <Row
              key={e.name} min={52} left={<Icon d={e.folder ? ICON.folder : ICON.file} color={C.muted} />} title={e.name}
              right={e.folder ? <Icon d={ICON.right} size={16} width={2} color={C.muted} /> : <T look="xs" muted>{size(e.size)}</T>}
              onPress={() => onTrail([...trail, { path: `${now.folder!.path.replace(/\/$/, '')}/${e.name}`, file: !e.folder }])}
            />
          ))}
          {now.folder?.cut ? <T look="sm" muted style={{ padding: 16 }}>{w.cutFiles}</T> : null}
        </ScrollView>
      ) : null}
      {file ? (
        file.binary ? <Empty text={w.binary} /> : (
          <>
            {file.cut ? <T look="sm" muted style={{ paddingHorizontal: 16, paddingBottom: 8 }}>{w.cutFile}</T> : null}
            <ScrollView style={{ flex: 1, backgroundColor: C.terminal }}>
              <ScrollView horizontal contentContainerStyle={{ padding: 16 }}><T selectable mono look="xs" color="#D4D4D8">{file.text}</T></ScrollView>
            </ScrollView>
            <View style={{ paddingHorizontal: 16, paddingVertical: 12 }}><Button label={w.copy} onPress={() => onCopy(file.text)} /></View>
          </>
        )
      ) : null}
    </Page>
  );
}
