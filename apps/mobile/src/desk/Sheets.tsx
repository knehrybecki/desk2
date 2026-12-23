import { useEffect, useRef, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import type { PhoneAction, PhoneBot, PhoneChoices, PhoneModels } from '@desk2/protocol';
import { FONTS } from '../theme';
import { branchName, effortFor, modelName } from './logic';
import { BotFace } from './BotFace';
import { EffortSlider } from './EffortSlider';
import { botLine, botWorks } from './ListScreens';
import { AskCard, type Ask } from './SessionScreens';
import { Button, C, Card, Choice, Crown, Empty, Icon, ICON, Mark, Row, Section, Sheet, SwitchRow, T } from './ui';
import type { Words } from './words';

type Act = <R>(action: PhoneAction) => Promise<R>;

export interface Item { name: string; note?: string; on?: boolean; run?: () => void }

export function ListSheet({ w, title, items, note, search, onClose }: {
  w: Words; title: string; items: Item[]; note?: string;
  /** Lets a long list be searched. */
  search?: boolean; onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const wanted = query.trim().toLocaleLowerCase();
  const shown = wanted ? items.filter((i) => `${i.name} ${i.note ?? ''}`.toLocaleLowerCase().includes(wanted)) : items;
  return (
    <Sheet title={title} closeLabel={w.close} onClose={onClose}>
      {search && items.length > 10 ? (
        <TextInput value={query} onChangeText={setQuery} accessibilityLabel={w.search} placeholder={w.search} placeholderTextColor={C.muted} style={[s.field, { marginHorizontal: 16, marginBottom: 8 }]} />
      ) : null}
      {note ? <T look="sm" muted style={{ paddingHorizontal: 20, paddingBottom: 8 }}>{note}</T> : null}
      {shown.length ? null : wanted ? <Empty text={w.nothingFound} /> : null}
      {shown.map((item, i) => (
        <Row
          key={`${item.name}${i}`} min={54} title={item.name} note={item.note} onPress={item.run}
          right={item.on ? <Icon d={ICON.check} size={20} width={2.2} /> : null}
        />
      ))}
    </Sheet>
  );
}

/** A question that has no session of its own to stand in. */
export function AskSheet({ w, agent, ask, busy, onAnswer, onClose }: { w: Words; agent: string; ask: Ask; busy: boolean; onAnswer: (allow: boolean) => void; onClose: () => void }) {
  return (
    <Sheet title={w.isWaiting} closeLabel={w.close} onClose={onClose}>
      <AskCard key={ask.id} w={w} agent={agent} ask={ask} busy={busy} onAnswer={onAnswer} />
    </Sheet>
  );
}

/** The agent, its model and how hard it thinks, in one place. A tap works at once and the sheet stays open. */
export function ModelSheet({ w, hint, permission, load, apply, setManager, explain, onClose }: {
  w: Words; hint: string; permission: string; load: () => Promise<PhoneModels>; explain: (e: unknown) => string;
  /** `before`: what works now. Resolves to what to tell the user. */
  apply: (next: PhoneModels, before: PhoneModels) => Promise<string>;
  /** Resolves to what to tell the user, too. */
  setManager: (on: boolean) => Promise<string>; onClose: () => void;
}) {
  const [data, setData] = useState<PhoneModels | null>(null);
  const [error, setError] = useState('');
  /** The agent whose models are shown, when it is not the one of the conversation. */
  const [open, setOpen] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [note, setNote] = useState({ text: '', wrong: false });
  const read = useRef(load);
  read.current = load;
  const works = useRef<PhoneModels | null>(null);
  const taps = useRef(0);
  const line = useRef(Promise.resolve());
  useEffect(() => {
    let alive = true;
    read.current().then((d) => { if (alive) { works.current = d; setData(d); } }).catch((e) => { if (alive) setError(explain(e)); });
    return () => { alive = false; };
  }, [explain]);

  const done = <Button kind="soft" label={w.done} onPress={onClose} style={s.done} />;
  if (!data) return <Sheet title={w.model} closeLabel={w.close} onClose={onClose} action={done}><Empty text={error || w.loading} /></Sheet>;

  const pick = (agent: string, model: string, effort: string) => {
    const next = { ...data, agent, model, effort };
    const tap = ++taps.current;
    setData(next);
    setOpen(null);
    setQuery('');
    setNote({ text: w.changing, wrong: false });
    // One after another; of several quick taps only the last one is sent.
    line.current = line.current.then(async () => {
      if (tap !== taps.current) return;
      try {
        const text = await apply(next, works.current ?? data);
        works.current = next;
        if (tap === taps.current) setNote({ text, wrong: false });
      } catch (e) {
        const now = await read.current().catch(() => works.current);
        if (tap !== taps.current) return;
        works.current = now;
        setData(now);
        setNote({ text: explain(e), wrong: true });
      }
    });
  };
  /** In the same line as the models, but it never takes the place of one. */
  const lead = (on: boolean) => {
    const turn = (manager: boolean) => {
      if (works.current) works.current = { ...works.current, manager };
      setData((d) => d && { ...d, manager });
    };
    turn(on);
    setNote({ text: w.changing, wrong: false });
    line.current = line.current.then(async () => {
      try {
        const text = await setManager(on);
        setNote({ text, wrong: false });
      } catch (e) {
        turn(!on);
        setNote({ text: explain(e), wrong: true });
      }
    });
  };
  const auto = data.agents.find((a) => a.id === 'auto');
  const agents = data.agents.filter((a) => a !== auto);
  const byItself = !!auto && data.agent === auto.id;
  const shown = agents.find((a) => a.id === (open ?? data.agent)) ?? (byItself ? undefined : agents[0]);
  const mine = !!shown && shown.id === data.agent;
  const model = mine ? shown.models.find((m) => m.id === data.model) : undefined;
  const wanted = query.trim().toLocaleLowerCase();
  const models = shown?.models.filter((m) => m.name.toLocaleLowerCase().includes(wanted)) ?? [];
  const footer = model?.efforts.length ? <EffortSlider w={w} efforts={model.efforts} value={data.effort} onPick={(e) => pick(data.agent, data.model, e)} /> : null;
  return (
    <Sheet title={w.model} closeLabel={w.close} onClose={onClose} action={done} footer={footer}>
      <T look="sm" muted={!note.wrong} color={note.wrong ? C.minus : undefined} accessibilityLiveRegion="polite" style={{ paddingHorizontal: 20, paddingBottom: 12 }}>
        {shown && !mine && data.agent ? w.modelMove(shown.name) : note.text || hint}
      </T>
      {auto ? (
        <Row
          min={54} left={<View style={s.mode}><Icon d={ICON.spark} size={18} color={C.brand} /></View>} title={auto.name} note={w.autoNote} bold={byItself}
          onPress={() => { if (byItself) setOpen(null); else pick(auto.id, '', ''); }} right={byItself ? <Icon d={ICON.check} size={20} width={2.2} /> : null}
        />
      ) : null}
      {data.manager === undefined ? null : (
        <SwitchRow left={<View style={s.mode}><Crown size={18} /></View>} title={w.manager} note={w.managerNote} on={data.manager} onChange={() => lead(!data.manager)} />
      )}
      {agents.length > 1 ? (
        <View accessibilityRole="radiogroup" accessibilityLabel={w.agent} style={[s.choices, { paddingHorizontal: 16, paddingVertical: 8 }]}>
          {agents.map((a) => (
            <Choice
              key={a.id} label={a.name} on={a.id === shown?.id} left={<Mark agent={a.id} />} style={{ paddingLeft: 10 }}
              onPress={() => {
                setQuery('');
                // An agent without a choice of models starts at once; the others when the model is chosen.
                if (a.models.length > 1 || a.id === data.agent) setOpen(a.id);
                else pick(a.id, a.models[0]?.id ?? '', effortFor(a.models[0]?.efforts ?? [], data.effort));
              }}
            />
          ))}
        </View>
      ) : null}
      {(shown?.models.length ?? 0) > 10 ? (
        <TextInput value={query} onChangeText={setQuery} accessibilityLabel={w.search} placeholder={w.search} placeholderTextColor={C.muted} style={[s.field, { marginHorizontal: 16, marginVertical: 8 }]} />
      ) : null}
      {models.map((m) => (
        <Row
          key={m.id} min={54} title={m.name} note={m.rates?.[effortFor(m.efforts, data.effort)] ?? w.models[m.id]} bold={m === model} onPress={() => { if (shown && m !== model) pick(shown.id, m.id, effortFor(m.efforts, data.effort)); }}
          right={m === model ? <Icon d={ICON.check} size={20} width={2.2} /> : null}
        />
      ))}
      {wanted && !models.length ? <Empty text={w.nothingFound} /> : null}
      {shown || byItself ? null : <Row min={54} title={modelName(data.model) || w.modelUnknown} note={w.modelOther} />}
      {permission ? <><Section name={w.permissionRow} /><Row min={54} title={w.permissionLong[permission] ?? permission} note={w.permissionNote} /></> : null}
    </Sheet>
  );
}

/** One text to change: the name of a conversation, or what a bot remembers. */
export function TextSheet({ w, title, hint, long, load, save, onClose }: {
  w: Words; title: string; hint: string; long?: boolean; load: () => Promise<string>;
  /** What went wrong, or nothing. */
  save: (text: string) => Promise<string>; onClose: () => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const start = useRef(load);
  useEffect(() => {
    let alive = true;
    start.current().then((t) => { if (alive) setText(t); }).catch((e) => { if (alive) setError(w.failed(e instanceof Error ? e.message : String(e))); });
    return () => { alive = false; };
  }, [w]);
  const send = async () => {
    if (busy || text === null || (!long && !text.trim())) return;
    setBusy(true);
    const wrong = await save(text);
    // Without a mistake the sheet is gone.
    if (wrong) { setError(wrong); setBusy(false); }
  };
  return (
    <Sheet title={title} closeLabel={w.close} onClose={onClose}>
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <TextInput
          autoCorrect={long} multiline={long} autoFocus={!long} value={text ?? ''} editable={text !== null && !busy} onChangeText={setText} onSubmitEditing={long ? undefined : () => { void send(); }}
          accessibilityLabel={hint} placeholder={text === null && !error ? w.loading : hint} placeholderTextColor={C.muted} style={[s.field, long && { minHeight: 200, maxHeight: 360, textAlignVertical: 'top', lineHeight: 23 }]}
        />
        {error ? <T look="sm" color={C.minus} accessibilityLiveRegion="polite">{error}</T> : null}
        <Button kind="main" label={busy ? w.saving : w.save} disabled={busy || text === null || (!long && !text.trim())} onPress={() => { void send(); }} />
      </View>
    </Sheet>
  );
}

/** Project, agent and branch, then the task. The last choices are remembered while the app runs. */
let last: { project?: string; agent?: string; copy?: boolean } = {};

export function NewSessionSheet({ w, computer, preset, place, act, explain, onDone, onClose }: {
  w: Words; computer: string;
  /** The project whose plus was pressed. */
  place?: string;
  /** The agent to start with, for example the plain terminal. */
  preset?: string;
  act: Act; explain: (e: unknown) => string; onDone: (slug: string) => void; onClose: () => void;
}) {
  const [choices, setChoices] = useState<PhoneChoices | null>(null);
  const [project, setProject] = useState(place ?? last.project);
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
        <TextInput autoCorrect multiline value={task} onChangeText={setTask} accessibilityLabel={w.task} placeholder={w.task} placeholderTextColor={C.muted} style={[s.field, s.task]} />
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
          <BotFace bot={bot} busy={botWorks(bot)} />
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
  done: { minHeight: 36, paddingHorizontal: 16, marginBottom: 6 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  mode: { width: 24, alignItems: 'center' },
  clip: { gap: 4, borderRadius: 16, backgroundColor: C.raised, padding: 14 },
});
