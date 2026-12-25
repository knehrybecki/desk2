import { useEffect, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import type { PhoneAccount, PhoneAction, PhoneAgent, PhoneBot, PhoneChoices, PhoneModel, PhoneModels, PhonePermission, PhoneQueued, PhoneQueueMode, PhoneUsage } from '@desk2/protocol';
import { accountState } from './accounts';
import { big, branchName, effortFor, modelName } from './logic';
import { BotFace } from './BotFace';
import { botLine, botWorks } from './ListScreens';
import { AskCard, type Ask } from './AskCard';
import { Act as ActButton, LowSheet, Pos, Stack, Txt } from './chatKit';
import { permissionIcon } from './permissionIcon';
import { Button, C, Card, Crown, Empty, FIELD, Icon, ICON, Mark, Option, Row, Segment, Sheet, SwitchRow, T, themed } from './ui';
import type { Words } from './words';

type Act = <R>(action: PhoneAction) => Promise<R>;

export interface Item { name: string; note?: string; d?: string; left?: ReactNode; on?: boolean; bad?: boolean; run?: () => void }

export function ListSheet({ w, title, items, note, search, top, onClose }: {
  w: Words; title: string; items: Item[]; note?: string;
  /** Stands above the list, for example a choice of views. */
  top?: ReactNode;
  /** Lets a long list be searched. */
  search?: boolean; onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const wanted = query.trim().toLocaleLowerCase();
  const shown = wanted ? items.filter((i) => `${i.name} ${i.note ?? ''}`.toLocaleLowerCase().includes(wanted)) : items;
  return (
    <Sheet title={title} closeLabel={w.close} onClose={onClose}>
      {search && items.length > 10 ? <Search w={w} value={query} onChange={setQuery} /> : null}
      {top}
      {shown.length ? null : wanted ? <Empty text={w.nothingFound} /> : null}
      {shown.map((item, i) => <Option key={`${item.name}${i}`} d={item.d} left={item.left} title={item.name} note={item.note} on={item.on} bad={item.bad} onPress={item.run} />)}
      {note ? <T look="sm" muted style={s.note}>{note}</T> : null}
    </Sheet>
  );
}

export const Search = ({ w, value, onChange }: { w: Words; value: string; onChange: (text: string) => void }) => (
  <TextInput value={value} onChangeText={onChange} accessibilityLabel={w.search} placeholder={w.search} placeholderTextColor={C.subtle} style={[FIELD.one, { marginBottom: 8 }]} />
);

/** One thing that cannot be taken back at once. */
export function ConfirmSheet({ w, title, text, yes, bad, onYes, onClose }: { w: Words; title: string; text: string; yes: string; bad?: boolean; onYes: () => void; onClose: () => void }) {
  return (
    <Sheet title={title} closeLabel={w.close} onClose={onClose}>
      <T muted style={{ lineHeight: 22 }}>{text}</T>
      <View style={s.two}>
        <Button label={w.cancel} onPress={onClose} style={{ flex: 1 }} />
        <Button kind={bad ? 'bad' : 'main'} label={yes} onPress={onYes} style={{ flex: 1 }} />
      </View>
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

const PERMISSIONS: PhonePermission[] = ['ask', 'read', 'yolo'];

export function PermissionSheet({ w, value, onPick, onClose }: {
  w: Words; value: string;
  /** Missing: this agent was started with it, and only the computer can start it anew. */
  onPick?: (permission: PhonePermission) => void; onClose: () => void;
}) {
  const other = !PERMISSIONS.includes(value as PhonePermission);
  return (
    <Sheet title={w.permissions} closeLabel={w.close} onClose={onClose}>
      {other && value ? <Option role="radio" d={permissionIcon(value)} title={w.permissionLong[value] ?? value} on /> : null}
      {PERMISSIONS.map((p) => <Option key={p} role="radio" d={permissionIcon(p)} title={w.permissionLong[p]} note={w.permissionNotes[p]} on={p === value} onPress={onPick && (() => onPick(p))} />)}
      {onPick ? null : <T look="sm" muted style={s.note}>{w.permissionNote}</T>}
    </Sheet>
  );
}

const QUEUE: [PhoneQueueMode, string][] = [['during', ICON.bolt], ['after', ICON.clock], ['now', ICON.chat], ['later', ICON.bookmark]];

/** When the agent gets a message that was written while it works. */
export function QueueSheet({ w, item, busy, onPick, onFix, onRemove, onClose }: {
  w: Words; item: PhoneQueued; busy: boolean; onPick: (mode: PhoneQueueMode) => void; onFix: () => void; onRemove: () => void; onClose: () => void;
}) {
  return (
    <LowSheet title={w.queueTitle} note={<Txt size="sm" muted numberOfLines={3}>{item.text}</Txt>} closeLabel={w.close} resizeLabel={w.conv.resize} onClose={onClose}>
      <Stack>
        {QUEUE.map(([mode, d]) => <Pos key={mode} role="radio" d={d} title={w.queue[mode]} note={w.queueNotes[mode]} on={item.mode === mode} right={item.mode === mode ? <Icon d={ICON.check} size={24} /> : null} onPress={busy ? undefined : () => onPick(mode)} />)}
      </Stack>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <ActButton d={ICON.pencil} label={w.fixMessage} disabled={busy} onPress={onFix} style={{ flexGrow: 1 }} />
        <ActButton d={ICON.trash} label={w.unqueue} disabled={busy} onPress={onRemove} style={{ flexGrow: 1 }} />
      </View>
    </LowSheet>
  );
}

/** A list of models this long gets a page of its own. */
const LONG = 8;

/** The model and how hard it thinks, in one place. A tap works at once and the sheet stays open. */
export function ModelSheet({ w, hint, context, load, apply, setManager, account, explain, onClose }: {
  w: Words; hint: string;
  /** The Claude account of the conversation: `read` gives its name, null when there is none to choose. */
  account?: { read: () => Promise<string | null>; open: () => void };
  /** How full the memory of the conversation is, in percent. */
  context?: number | null;
  load: () => Promise<PhoneModels>; explain: (e: unknown) => string;
  /** `before`: what works now. Resolves to what to tell the user. */
  apply: (next: PhoneModels, before: PhoneModels) => Promise<string>;
  /** Resolves to what to tell the user, too. */
  setManager: (on: boolean) => Promise<string>; onClose: () => void;
}) {
  const [data, setData] = useState<PhoneModels | null>(null);
  const [error, setError] = useState('');
  /** The agent whose long list is open. */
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
  /** The account in use; null till it is known, and where there is none to choose. */
  const [who, setWho] = useState<string | null>(null);
  const whose = useRef(account?.read);
  whose.current = account?.read;
  useEffect(() => {
    let alive = true;
    // Without it the sheet is as it was: the account can be chosen from the menu of the conversation too.
    whose.current?.().then((name) => { if (alive) setWho(name); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  if (!data) return <Sheet title={w.model} closeLabel={w.close} onClose={onClose}><Empty text={error || w.loading} /></Sheet>;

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
  const model = agents.find((a) => a.id === data.agent)?.models.find((m) => m.id === data.model);
  const efforts = model?.efforts ?? [];
  const short = efforts.length > 3;
  const wanted = query.trim().toLocaleLowerCase();
  const row = (a: PhoneAgent, m: PhoneModel) => {
    const on = a.id === data.agent && m.id === data.model;
    return (
      <Option
        key={`${a.id}:${m.id}`} role="radio" left={<Mark agent={a.id} />} title={m.name} note={m.rates?.[effortFor(m.efforts, data.effort)] ?? w.models[m.id]} on={on}
        onPress={() => { if (!on) pick(a.id, m.id, effortFor(m.efforts, data.effort)); }}
      />
    );
  };
  const status = note.text || hint;
  const long = agents.find((a) => a.id === open);
  if (long) {
    const found = long.models.filter((m) => m.name.toLocaleLowerCase().includes(wanted));
    return (
      <Sheet title={long.name} closeLabel={w.close} onClose={onClose}>
        <Option d={ICON.back} title={w.allModels} onPress={() => { setOpen(null); setQuery(''); }} />
        <Search w={w} value={query} onChange={setQuery} />
        {found.map((m) => row(long, m))}
        {found.length ? null : <Empty text={w.nothingFound} />}
      </Sheet>
    );
  }
  return (
    <Sheet title={w.model} closeLabel={w.close} onClose={onClose}>
      {efforts.length ? (
        <Segment
          name={w.effortRow} value={data.effort} onPick={(e) => pick(data.agent, data.model, e)}
          items={efforts.map((e) => ({ id: e, label: (short && w.effortShort[e]) || big(w.effort[e] ?? e), say: big(w.effort[e] ?? e) }))}
        />
      ) : null}
      {status ? <T look="sm" muted={!note.wrong} color={note.wrong ? C.minus : undefined} accessibilityLiveRegion="polite" style={{ paddingHorizontal: 10, paddingBottom: 8 }}>{status}</T> : null}
      {auto ? <Option role="radio" d={ICON.spark} title={auto.name} note={w.autoNote} on={data.agent === auto.id} onPress={() => { if (data.agent !== auto.id) pick(auto.id, '', ''); }} /> : null}
      {agents.map((a) => {
        if (!a.models.length) return <Option key={a.id} role="radio" left={<Mark agent={a.id} />} title={a.name} on={a.id === data.agent} onPress={() => { if (a.id !== data.agent) pick(a.id, '', ''); }} />;
        if (a.models.length <= LONG) return a.models.map((m) => row(a, m));
        const mine = a.id === data.agent;
        return (
          <Option
            key={a.id} left={<Mark agent={a.id} />} title={a.name} note={mine ? model?.name ?? modelName(data.model) : undefined} on={mine} onPress={() => setOpen(a.id)}
            right={<Icon d={ICON.right} size={16} color={C.subtle} />}
          />
        );
      })}
      {data.agents.length ? null : <Option title={modelName(data.model) || w.modelUnknown} note={w.modelOther} />}
      {/* No agent chosen yet: a new conversation that the computer starts with Claude. */}
      {account && who && (data.agent === 'claude' || !data.agent) ? <Option d={ICON.user} title={w.accountOne} note={who} onPress={account.open} right={<Icon d={ICON.right} size={16} color={C.subtle} />} /> : null}
      {data.manager === undefined ? null : (
        <SwitchRow left={<View style={{ width: 28, alignItems: 'center' }}><Crown size={18} /></View>} title={w.manager} note={w.managerNote} on={data.manager} onChange={() => lead(!data.manager)} />
      )}
      {typeof context === 'number' ? <T look="sm" muted style={s.note}>{w.contextUsed(Math.round(context))}</T> : null}
    </Sheet>
  );
}

/** The Claude accounts with their limits: which one a conversation works on, and another one for it. */
export function AccountSheet({ w, locale, load, change, explain, onClose }: {
  w: Words; locale: string;
  /** `current` null: this conversation has no account to choose. */
  load: () => Promise<{ accounts: PhoneUsage[]; current: PhoneAccount | null }>;
  /** Resolves when the computer has taken it; who opened the sheet closes it then. */
  change: (account: PhoneUsage) => Promise<void>;
  explain: (e: unknown) => string; onClose: () => void;
}) {
  const [data, setData] = useState<{ accounts: PhoneUsage[]; current: PhoneAccount | null } | null>(null);
  const [error, setError] = useState('');
  /** The one that waits for a yes, because the session starts again with it. */
  const [asked, setAsked] = useState<PhoneUsage | null>(null);
  const [busy, setBusy] = useState(false);
  const read = useRef(load);
  read.current = load;
  useEffect(() => {
    let alive = true;
    read.current().then((d) => { if (alive) setData(d); }).catch((e) => { if (alive) setError(explain(e)); });
    return () => { alive = false; };
  }, [explain]);

  if (!data?.current) return <Sheet title={w.accountTitle} closeLabel={w.close} onClose={onClose}><Empty text={data ? w.noAccount : error || w.loading} /></Sheet>;

  const { accounts, current } = data;
  const name = (a: PhoneUsage) => a.name || w.account;
  const send = async (a: PhoneUsage) => {
    setBusy(true);
    setError('');
    try {
      await change(a);
    } catch (e) {
      setError(explain(e));
      setAsked(null);
      setBusy(false);
      // The computer says which account it is on now.
      read.current().then(setData, () => {});
    }
  };
  const row = (a: PhoneUsage, on: boolean, run?: () => void) => {
    const state = accountState(w, a, Date.now(), locale);
    return <Option key={a.account} role="radio" d={ICON.user} title={name(a)} note={state.note} bad={state.bad} on={on} onPress={run} />;
  };
  if (asked) {
    return (
      <Sheet title={w.accountTitle} closeLabel={w.close} onClose={onClose}>
        {row(asked, false)}
        <T muted style={[s.note, { lineHeight: 22 }]}>{w.accountRestart(name(asked))}</T>
        <View style={s.two}>
          <Button label={w.cancel} disabled={busy} onPress={() => setAsked(null)} style={{ flex: 1 }} />
          <Button kind="main" label={busy ? w.accountSwitching : w.accountSwitch} disabled={busy} onPress={() => { void send(asked); }} style={{ flex: 1 }} />
        </View>
      </Sheet>
    );
  }
  return (
    <Sheet title={w.accountTitle} closeLabel={w.close} onClose={onClose}>
      {error ? <T look="sm" color={C.minus} accessibilityLiveRegion="polite" style={{ paddingHorizontal: 10, paddingBottom: 8 }}>{error}</T> : null}
      {busy ? <T look="sm" muted accessibilityLiveRegion="polite" style={{ paddingHorizontal: 10, paddingBottom: 8 }}>{w.changing}</T> : null}
      {accounts.map((a) => row(a, a.account === current.id, busy ? undefined : () => {
        if (a.account === current.id) onClose();
        else if (current.restarts) setAsked(a);
        else void send(a);
      }))}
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
      <View style={{ gap: 12 }}>
        <TextInput
          autoCorrect={long} multiline={long} autoFocus={!long} value={text ?? ''} editable={text !== null && !busy} onChangeText={setText} onSubmitEditing={long ? undefined : () => { void send(); }}
          accessibilityLabel={hint} placeholder={text === null && !error ? w.loading : hint} placeholderTextColor={C.subtle} style={[FIELD.one, long && { minHeight: 200, maxHeight: 360, textAlignVertical: 'top', lineHeight: 22 }]}
        />
        {error ? <T look="sm" color={C.minus} accessibilityLiveRegion="polite">{error}</T> : null}
        <Button kind="main" label={busy ? w.saving : w.save} disabled={busy || text === null || (!long && !text.trim())} onPress={() => { void send(); }} />
      </View>
    </Sheet>
  );
}

/** Project, agent and branch, then the task. The last choices are remembered while the app runs. */
let last: { project?: string; agent?: string; copy?: boolean } = {};

export function NewSessionSheet({ w, locale, computer, preset, place, act, explain, onDone, onClose }: {
  w: Words; locale: string; computer: string;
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
  const [picking, setPicking] = useState<'project' | 'agent' | 'account' | 'branch' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [accounts, setAccounts] = useState<PhoneUsage[]>([]);
  /** A Claude account chosen here; none: the one of the project. */
  const [account, setAccount] = useState<string | null>(null);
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
  // An older Desk names no account of a project and would not listen to a choice.
  const offered = !!choices?.projects.some((p) => p.account);
  useEffect(() => {
    if (!offered) return;
    let alive = true;
    // Without the list the computer takes the account of the project, as always.
    act<{ accounts: PhoneUsage[] }>({ kind: 'usage' }).then((u) => { if (alive) setAccounts(u.accounts.filter((a) => a.agent === 'claude')); }).catch(() => {});
    return () => { alive = false; };
  }, [offered, act]);
  const here = choices?.projects.find((p) => p.path === project);
  const own = copy && !!here?.git;
  const chooses = agent === 'claude' && !!here?.account && accounts.length > 1;
  const chosen = chooses ? accounts.find((a) => a.account === (account ?? here?.account)) : undefined;
  const state = (a: PhoneUsage) => accountState(w, a, Date.now(), locale);
  const worry = chosen && state(chosen).bad ? state(chosen).note : '';
  const start = async () => {
    if (!project || !agent || busy) return;
    setBusy(true);
    setError('');
    last = { project, agent: preset ? last.agent : agent, copy };
    try {
      const { slug } = await act<{ slug: string }>({ kind: 'newSession', project, agent, branch: own ? branchName(task, new Date()) : null, task: task.trim() || null, ...(chooses && account && { account }) });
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
        // Each project has an account of its own, so a choice made for another one does not carry over.
        .map((p) => ({ name: p.name, d: ICON.folder, note: p.path, on: p.path === project, run: () => { setProject(p.path); setAccount(null); back(); } }))
      : picking === 'agent'
        ? (choices?.agents ?? []).map((a) => ({ name: a.name, left: <Mark agent={a.id} />, on: a.id === agent, run: () => { setAgent(a.id); back(); } }))
        : picking === 'account'
          ? accounts.map((a) => ({ name: a.name || w.account, d: ICON.user, ...state(a), on: a === chosen, run: () => { setAccount(a.account); back(); } }))
          : [
          { name: w.projectFolder, d: ICON.folder, note: w.projectFolderNote, on: !own, run: () => { setCopy(false); back(); } },
          { name: w.newCopy, d: ICON.worktree, note: w.newCopyNote, on: own, run: () => { setCopy(true); back(); } },
        ];
    return (
      <Sheet title={picking === 'project' ? w.project : picking === 'agent' ? w.agent : picking === 'account' ? w.accountTitle : w.branch} closeLabel={w.close} onClose={back}>
        {picking === 'project' && (choices?.projects.length ?? 0) > 8 ? <Search w={w} value={query} onChange={setQuery} /> : null}
        {items.map((item) => <Option key={`${item.name}\n${item.note ?? ''}`} d={item.d} left={item.left} title={item.name} note={item.note} onPress={item.run} on={item.on} bad={item.bad} />)}
        {items.length ? null : <Empty text={w.nothingFound} />}
      </Sheet>
    );
  }
  type Line = ['project' | 'agent' | 'account' | 'branch' | null, string, string, ReactNode];
  const rows: Line[] = [
    ['project', w.project, here?.name ?? (choices ? w.choose : w.loading), <Icon d={ICON.folder} color={C.muted} />],
    ['agent', w.agent, choices?.agents.find((a) => a.id === agent)?.name ?? (choices ? w.choose : w.loading), <Mark agent={agent} />],
    ...(chooses ? [['account', w.accountOne, chosen ? chosen.name || w.account : w.choose, <Icon d={ICON.user} color={C.muted} />] as Line] : []),
    [null, w.computer, computer, <Icon d={ICON.laptop} color={C.muted} />],
    [here?.git ? 'branch' : null, w.branch, own ? w.newCopy : w.projectFolder, <Icon d={ICON.worktree} color={C.muted} />],
  ];
  return (
    <Sheet title={w.newSession} closeLabel={w.close} onClose={onClose}>
      <Card>
        {rows.map(([id, name, value, sign]) => (
          <Row
            key={name} left={<View style={{ width: 28, alignItems: 'center' }}>{sign}</View>} title={name} label={`${name}: ${value}`} onPress={id && choices ? () => setPicking(id) : undefined} style={{ paddingHorizontal: 10 }}
            right={<Value text={value} open={!!id} />}
          />
        ))}
      </Card>
      {worry ? <T look="sm" color={C.minus} accessibilityLiveRegion="polite" style={{ marginTop: 10 }}>{worry}</T> : null}
      <T style={s.label}>{w.task}</T>
      <TextInput autoCorrect multiline value={task} onChangeText={setTask} accessibilityLabel={w.task} placeholder={w.ask} placeholderTextColor={C.subtle} style={[FIELD.one, { minHeight: 88, maxHeight: 180, textAlignVertical: 'top' }]} />
      {error ? <T look="sm" color={C.minus} accessibilityLiveRegion="polite" style={{ marginTop: 10 }}>{error}</T> : null}
      <Button kind="main" label={busy ? w.starting : w.start} disabled={busy || !project || !agent} onPress={() => { void start(); }} style={{ marginTop: 14 }} />
    </Sheet>
  );
}

/** What is chosen now, at the end of a row. */
export function Value({ text, open, off }: { text: string; open: boolean; off?: boolean }) {
  return (
    <View style={{ flexShrink: 1, maxWidth: '64%', flexDirection: 'row', alignItems: 'center', gap: 5 }}>
      <T one muted color={off ? C.subtle : undefined} style={{ flexShrink: 1, fontSize: 14, textAlign: 'right' }}>{text}</T>
      {open ? <Icon d={ICON.down} size={15} color={C.muted} /> : null}
    </View>
  );
}

export function BotSheet({ w, bot, busy, onRun, onClose }: { w: Words; bot: PhoneBot; busy: boolean; onRun: () => void; onClose: () => void }) {
  return (
    <Sheet title={bot.name} closeLabel={w.close} onClose={onClose}>
      <View style={{ gap: 16 }}>
        <View style={{ flexDirection: 'row', gap: 12 }}>
          <BotFace bot={bot} busy={botWorks(bot)} />
          <T selectable muted style={{ flex: 1 }}>{botLine(bot, w)}</T>
        </View>
        <Button kind="main" d={ICON.play} label={w.runNow} disabled={busy || bot.last?.status === 'running'} onPress={onRun} />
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
      <View style={s.quote}>
        <T look="xs" color={C.subtle}>{w.onComputer}</T>
        <T selectable numberOfLines={6} muted={!text} style={{ fontSize: 14.5 }}>{error || (text === null ? w.loading : text || w.emptyClipboard)}</T>
      </View>
      <Option d={ICON.download} title={w.copyToPhone} note={w.copyToPhoneNote} onPress={text ? () => onCopy(text) : undefined} />
      <Option d={ICON.up} title={w.sendClipboard} note={w.sendClipboardNote} onPress={onSend} />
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
      <View style={{ gap: 12 }}>
        <TextInput
          autoFocus secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" textContentType="none" importantForAutofill="no" editable={!busy}
          value={password} onChangeText={setPassword} onSubmitEditing={() => { void send(); }} accessibilityLabel={w.password} placeholder={w.password} placeholderTextColor={C.subtle} style={FIELD.one}
        />
        <T look="sm" muted={!error} color={error ? C.minus : undefined} accessibilityLiveRegion="polite">{error || w.unlockNote}</T>
        <Button kind="main" d={ICON.unlock} label={busy ? w.unlocking : w.unlock} disabled={busy || !password} onPress={() => { void send(); }} />
      </View>
    </Sheet>
  );
}

const s = themed(() => StyleSheet.create({
  note: { paddingVertical: 11, paddingHorizontal: 10 },
  two: { flexDirection: 'row', gap: 8, marginTop: 14 },
  label: { marginTop: 14, marginBottom: 7, fontSize: 14, fontWeight: '600' },
  quote: { gap: 2, marginBottom: 6, paddingVertical: 10, paddingHorizontal: 12, borderWidth: 1, borderColor: C.line, borderRadius: 11, backgroundColor: C.card },
}));
