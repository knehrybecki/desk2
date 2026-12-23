import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import type { PhoneAction, PhoneChoices, PhoneFile, PhoneFolder, PhoneTurn } from '@desk2/protocol';
import { FileChange } from './Changes';
import { changes, folderName, isShell, type SessionRow } from './logic';
import { Button, C, Empty, Group, ICON, Mark, Page, Row, Scroll, T, TERMINAL, Top } from './ui';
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
  const rows = now?.projects ?? now?.folder?.entries;
  return (
    <Page>
      <Top title={here ? folderName(here.path) : w.filesLong} note={here?.path} mono backLabel={w.back} onBack={() => (here ? onTrail(trail.slice(0, -1)) : onClose())} />
      {!now ? <Empty text={w.loading} /> : null}
      {now?.error ? <Empty text={now.error} /> : null}
      {rows ? (
        <Scroll middle={!rows.length}>
          {rows.length ? (
            <Group>
              {now?.projects?.map((p) => <Row key={p.path} d={ICON.folder} title={p.name} note={p.path} onPress={() => onTrail([{ path: p.path }])} />)}
              {now?.folder?.entries.map((e) => (
                <Row
                  key={e.name} d={e.folder ? ICON.folder : ICON.file} title={e.name} note={e.folder ? undefined : size(e.size)}
                  onPress={() => onTrail([...trail, { path: `${now.folder!.path.replace(/\/$/, '')}/${e.name}`, file: !e.folder }])}
                />
              ))}
            </Group>
          ) : <Empty d={ICON.folder} text={w.noFiles} />}
          {now?.folder?.cut ? <T look="sm" muted style={{ padding: 16 }}>{w.cutFiles}</T> : null}
        </Scroll>
      ) : null}
      {file ? (
        file.binary ? <Empty text={w.binary} /> : (
          <>
            {file.cut ? <T look="sm" muted style={{ paddingHorizontal: 18, paddingBottom: 8 }}>{w.cutFile}</T> : null}
            <ScrollView style={{ flex: 1, backgroundColor: TERMINAL.bg }}>
              <ScrollView horizontal contentContainerStyle={{ padding: 14 }}><T selectable mono look="sm" color={TERMINAL.text} style={{ lineHeight: 20 }}>{file.text}</T></ScrollView>
            </ScrollView>
            <View style={{ paddingHorizontal: 16, paddingVertical: 10, borderTopWidth: 1, borderTopColor: C.line }}><Button label={w.copy} onPress={() => onCopy(file.text)} /></View>
          </>
        )
      ) : null}
    </Page>
  );
}

/** What the agent of one conversation changed. */
export function ChangesScreen({ w, files, title, onBack }: { w: Words; files: PhoneTurn['files']; title: string; onBack: () => void }) {
  const sum = changes(files);
  return (
    <Page>
      <Scroll middle={!sum}>
        <Top title={w.reviewLong} note={title} onBack={onBack} backLabel={w.back} />
        {sum ? (
          <>
            <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 18, paddingBottom: 10 }}>
              <T mono look="sm" muted>{w.files(sum.count)}</T><T mono look="sm" color={C.done}>{`+${sum.added}`}</T><T mono look="sm" color={C.minus}>{`−${sum.removed}`}</T>
            </View>
            {files.map((f) => <FileChange key={f.path} file={f} start={files.length === 1} />)}
          </>
        ) : <Empty d={ICON.git} title={w.noGitTitle} text={w.noChanges} />}
      </Scroll>
    </Page>
  );
}

/** Whose changes to read: every session with an agent. */
export function ReviewScreen({ w, rows, onOpen, onBack }: { w: Words; rows: SessionRow[]; onOpen: (slug: string) => void; onBack: () => void }) {
  const agents = rows.filter((r) => !isShell(r.session.agent));
  return (
    <Page>
      <Scroll middle={!agents.length}>
        <Top title={w.reviewLong} onBack={onBack} backLabel={w.back} />
        {agents.length ? (
          <Group>
            {agents.map((r) => (
              <Row key={r.session.slug} left={<Mark agent={r.session.agent} crown={r.session.manager} />} title={r.title} note={[r.session.project?.name ?? folderName(r.session.path), r.session.branch].filter(Boolean).join(' · ')} onPress={() => onOpen(r.session.slug)} />
            ))}
          </Group>
        ) : <Empty d={ICON.git} title={w.noGitTitle} text={w.noGit} />}
      </Scroll>
    </Page>
  );
}
