import { useEffect, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import type { PhoneAction, PhoneBot, PhoneChoices } from '@desk2/protocol';
import { FONTS } from '../theme';
import { branchName } from './logic';
import { BotFace, botLine } from './ListScreens';
import { Button, C, Card, Empty, Icon, ICON, Row, Sheet, T } from './ui';
import type { Words } from './words';

type Act = <R>(action: PhoneAction) => Promise<R>;

export interface Item { name: string; note?: string; on?: boolean; run?: () => void }

export function ListSheet({ w, title, items, onClose }: { w: Words; title: string; items: Item[]; onClose: () => void }) {
  return (
    <Sheet title={title} closeLabel={w.close} onClose={onClose}>
      {items.map((item, i) => (
        <Row
          key={`${item.name}${i}`} min={54} title={item.name} note={item.note} onPress={item.run}
          right={item.on ? <Icon d={ICON.check} size={20} width={2.2} /> : null}
        />
      ))}
    </Sheet>
  );
}

export function ModelSheet({ w, agent, model, permission, onModel, onClose }: {
  w: Words; agent: string; model: string; permission: string; onModel: (id: string) => void; onClose: () => void;
}) {
  const claude = agent === 'claude';
  return (
    <Sheet title={w.model} closeLabel={w.close} onClose={onClose}>
      {claude ? Object.entries(w.models).map(([id, note]) => {
        const on = model.toLowerCase().includes(id);
        return (
          <Row
            key={id} min={54} title={on ? model : id[0].toUpperCase() + id.slice(1)} note={note} onPress={() => onModel(id)}
            right={on ? <Icon d={ICON.check} size={20} width={2.2} /> : null}
          />
        );
      }) : <Row min={54} title={model || w.modelUnknown} note={w.modelOther} />}
      {permission ? <Row min={54} title={w.permissionLong[permission] ?? permission} note={w.permissionNote} /> : null}
    </Sheet>
  );
}

/** Project, agent and branch, then the task. The last choices are remembered while the app runs. */
let last: { project?: string; agent?: string; copy?: boolean } = {};

export function NewSessionSheet({ w, computer, preset, act, explain, onDone, onClose }: {
  w: Words; computer: string;
  /** The agent to start with, for example the plain terminal. */
  preset?: string;
  act: Act; explain: (e: unknown) => string; onDone: (slug: string) => void; onClose: () => void;
}) {
  const [choices, setChoices] = useState<PhoneChoices | null>(null);
  const [project, setProject] = useState(last.project);
  const [agent, setAgent] = useState(preset ?? last.agent);
  const [copy, setCopy] = useState(last.copy ?? false);
  const [task, setTask] = useState('');
  const [query, setQuery] = useState('');
  const [picking, setPicking] = useState<'project' | 'agent' | 'branch' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    // Asked again until it works: the connection may come back while the task is being written.
    const load = () => act<PhoneChoices>({ kind: 'choices' }).then((c) => {
      if (!alive) return;
      setError('');
      setChoices(c);
      const newest = [...c.projects].sort((a, b) => b.active - a.active)[0];
      setProject((p) => (c.projects.some((x) => x.path === p) ? p : newest?.path));
      setAgent((a) => (c.agents.some((x) => x.id === a) ? a : (c.agents.find((x) => x.id === 'claude') ?? c.agents[0])?.id));
    }).catch((e) => {
      if (!alive) return;
      setError(explain(e));
      again = setTimeout(load, 3000);
    });
    void load();
    return () => { alive = false; clearTimeout(again); };
  }, [act, explain]);
  const here = choices?.projects.find((p) => p.path === project);
  const own = copy && !!here?.git;
  const start = async () => {
    if (!project || !agent || busy) return;
    setBusy(true);
    setError('');
    last = { project, agent: preset ? last.agent : agent, copy };
    try {
      const { slug } = await act<{ slug: string }>({ kind: 'newSession', project, agent, branch: own ? branchName(task, new Date()) : null, task: task.trim() || null });
      onDone(slug);
    } catch (e) {
      setError(explain(e));
      setBusy(false);
    }
  };
  const back = () => { setPicking(null); setQuery(''); };

  if (picking) {
    const items: Item[] = picking === 'project'
      ? (choices?.projects ?? [])
        .filter((p) => `${p.name} ${p.path}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
        .map((p) => ({ name: p.name, note: p.path, on: p.path === project, run: () => { setProject(p.path); back(); } }))
      : picking === 'agent'
        ? (choices?.agents ?? []).map((a) => ({ name: a.name, on: a.id === agent, run: () => { setAgent(a.id); back(); } }))
        : [
          { name: w.projectFolder, note: w.projectFolderNote, on: !own, run: () => { setCopy(false); back(); } },
          { name: w.newCopy, note: w.newCopyNote, on: own, run: () => { setCopy(true); back(); } },
        ];
    return (
      <Sheet title={picking === 'project' ? w.project : picking === 'agent' ? w.agent : w.branch} closeLabel={w.close} onClose={back}>
        {picking === 'project' && (choices?.projects.length ?? 0) > 8 ? (
          <TextInput value={query} onChangeText={setQuery} accessibilityLabel={w.search} placeholder={w.search} placeholderTextColor={C.muted} style={[s.field, { marginHorizontal: 16, marginBottom: 8 }]} />
        ) : null}
        {items.map((item) => <Row key={item.note ?? item.name} min={54} title={item.name} note={item.note} onPress={item.run} right={item.on ? <Icon d={ICON.check} size={20} width={2.2} /> : null} />)}
        {items.length ? null : <Empty text={w.nothingFound} />}
      </Sheet>
    );
  }
  const rows: ['project' | 'agent' | 'branch' | null, string, string][] = [
    ['project', w.project, here?.name ?? (choices ? w.choose : w.loading)],
    ['agent', w.agent, choices?.agents.find((a) => a.id === agent)?.name ?? (choices ? w.choose : w.loading)],
    [null, w.computer, computer],
    [here?.git ? 'branch' : null, w.branch, own ? w.newCopy : w.projectFolder],
  ];
  return (
    <Sheet title={w.newSession} closeLabel={w.close} onClose={onClose}>
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <Card style={{ marginHorizontal: 0, backgroundColor: C.raised }}>
          {rows.map(([id, name, value]) => (
            <Row
              key={name} min={54} left={<T muted style={{ width: 92 }}>{name}</T>} title="" label={`${name}: ${value}`} onPress={id && choices ? () => setPicking(id) : undefined}
              right={(
                <View style={s.value}>
                  <T one style={{ flexShrink: 1, textAlign: 'right' }}>{value}</T>
                  {id ? <Icon d={ICON.right} size={16} width={2} color={C.muted} /> : null}
                </View>
              )}
            />
          ))}
        </Card>
        <TextInput multiline value={task} onChangeText={setTask} accessibilityLabel={w.task} placeholder={w.task} placeholderTextColor={C.muted} style={[s.field, s.task]} />
        {error ? <T look="sm" color={C.minus} accessibilityLiveRegion="polite">{error}</T> : null}
        <Button kind="main" label={busy ? w.starting : w.start} disabled={busy || !project || !agent} onPress={() => { void start(); }} />
      </View>
    </Sheet>
  );
}

export function BotSheet({ w, bot, busy, onRun, onClose }: { w: Words; bot: PhoneBot; busy: boolean; onRun: () => void; onClose: () => void }) {
  return (
    <Sheet title={bot.name} closeLabel={w.close} onClose={onClose}>
      <View style={{ paddingHorizontal: 20, gap: 16 }}>
        <View style={{ flexDirection: 'row', gap: 12 }}>
          <BotFace bot={bot} />
          <T selectable muted style={{ flex: 1 }}>{botLine(bot, w)}</T>
        </View>
        <Button kind="main" label={w.runNow} disabled={busy || bot.last?.status === 'running'} onPress={onRun} />
      </View>
    </Sheet>
  );
}

export function ClipboardSheet({ w, act, explain, onCopy, onSend, onClose }: {
  w: Words; act: Act; explain: (e: unknown) => string; onCopy: (text: string) => void; onSend: () => void; onClose: () => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    act<{ text: string }>({ kind: 'clipboard' }).then((r) => { if (alive) setText(r.text); }).catch((e) => { if (alive) setError(explain(e)); });
    return () => { alive = false; };
  }, [act, explain]);
  return (
    <Sheet title={w.clipboard} closeLabel={w.close} onClose={onClose}>
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <View style={s.clip}>
          <T look="xs" muted>{w.onComputer}</T>
          <T selectable numberOfLines={8} muted={!text}>{error || (text === null ? w.loading : text || w.emptyClipboard)}</T>
        </View>
        <Button kind="main" label={w.copyToPhone} disabled={!text} onPress={() => onCopy(text ?? '')} />
        <Button label={w.sendClipboard} onPress={onSend} />
      </View>
    </Sheet>
  );
}

/** The password of the computer. It lives only in this field: neither the phone nor the computer keeps it. */
export function UnlockSheet({ w, name, onUnlock, onClose }: {
  w: Words; name: string;
  /** What went wrong, or nothing. */
  onUnlock: (password: string) => Promise<string>; onClose: () => void;
}) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const send = async () => {
    if (!password || busy) return;
    setBusy(true);
    setError('');
    const wrong = await onUnlock(password);
    setPassword('');
    setError(wrong);
    setBusy(false);
  };
  return (
    <Sheet title={w.unlockTitle(name)} closeLabel={w.close} onClose={onClose}>
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <TextInput
          autoFocus secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" textContentType="none" importantForAutofill="no" editable={!busy}
          value={password} onChangeText={setPassword} onSubmitEditing={() => { void send(); }} accessibilityLabel={w.password} placeholder={w.password} placeholderTextColor={C.muted} style={s.field}
        />
        <T look="sm" muted={!error} color={error ? C.minus : undefined} accessibilityLiveRegion="polite">{error || w.unlockNote}</T>
        <Button kind="main" label={busy ? w.unlocking : w.unlock} disabled={busy || !password} onPress={() => { void send(); }} />
      </View>
    </Sheet>
  );
}

const s = StyleSheet.create({
  value: { flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
  field: { minHeight: 48, borderRadius: 22, borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)', backgroundColor: C.field, color: C.text, fontFamily: FONTS.sans, fontSize: 16, paddingHorizontal: 16, paddingVertical: 12 },
  task: { minHeight: 76, maxHeight: 180, textAlignVertical: 'top' },
  clip: { gap: 4, borderRadius: 16, backgroundColor: C.raised, padding: 14 },
});
