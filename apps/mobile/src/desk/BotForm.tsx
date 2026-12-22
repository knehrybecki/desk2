import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import type { BotTrigger, PhoneAction, PhoneBotChoices, PhoneBotForm } from '@desk2/protocol';
import { FONTS } from '../theme';
import { BotFace } from './ListScreens';
import { readCron, whenText, writeCron } from './logic';
import { ListSheet, type Item } from './Sheets';
import { Button, C, Card, Icon, IconButton, ICON, Page, Row, Sheet, T, Top } from './ui';
import type { Words } from './words';

type Act = <R>(action: PhoneAction) => Promise<R>;
type Field = 'agent' | 'model' | 'permission' | 'projectPath' | 'when' | 'time' | 'replies' | 'effort' | 'accountId' | 'fallback' | 'templates';

export const NEW_BOT: PhoneBotForm = {
  name: '', prompt: '', avatar: 'bot-blob-yellow', agent: 'claude', model: '', effort: '', accountId: '', permission: 'yolo',
  projectPath: '', when: { kind: 'manual' }, replies: 'phone', emailTo: '', fallback: '',
};

/** The computer sends the fields of a trigger in its own order. */
const sorted = (v: unknown) => JSON.stringify(v && typeof v === 'object' ? Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)) : v);
const same = (a: unknown, b: unknown) => sorted(a) === sorted(b);
const big = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1);

/** When a bot works. Triggers with a branch, a path or a pattern get the ones that the form on the computer starts with. */
const WHENS: BotTrigger[] = [
  { kind: 'manual' }, { kind: 'schedule', cron: '0 7 * * *' }, { kind: 'schedule', cron: '0 7 * * 1-5' }, { kind: 'schedule', cron: '0 * * * *' },
  { kind: 'gitPush', branch: null }, { kind: 'gitPr' }, { kind: 'fileChange', glob: 'src/**/*' }, { kind: 'webhook', path: '/webhook' },
];

/** Changing the agent takes back what belongs to the old one. */
export function withAgent(form: PhoneBotForm, agent: string): PhoneBotForm {
  return agent === form.agent ? form : { ...form, agent, model: '', effort: '', accountId: '', fallback: form.fallback === agent ? '' : form.fallback };
}

/** What each field shows and what can be chosen in it. */
export function botFields(form: PhoneBotForm, choices: PhoneBotChoices | null, w: Words) {
  const agent = choices?.agents.find((a) => a.id === form.agent);
  const model = agent?.models.find((m) => m.id === form.model);
  const accounts = (choices?.accounts ?? []).filter((a) => a.agent === form.agent);
  const auto = form.agent === 'auto';
  const option = (name: string, change: Partial<PhoneBotForm>, note?: string) => {
    const on = Object.entries(change).every(([k, v]) => same(form[k as keyof PhoneBotForm], v));
    return { name, note, on, next: { ...form, ...change } };
  };
  const whens = WHENS.some((x) => same(x, form.when)) ? WHENS : [form.when, ...WHENS];
  return {
    agent: { value: agent?.name ?? form.agent, options: (choices?.agents ?? []).map((a) => ({ name: a.name, note: undefined, on: a.id === form.agent, next: withAgent(form, a.id) })) },
    model: {
      value: model?.name ?? (form.model || w.byItself), off: auto,
      options: [option(w.byItself, { model: '', effort: '' }), ...(agent?.models ?? []).filter((m) => m.id).map((m) => ({ ...option(m.name, { model: m.id }), next: { ...form, model: m.id, effort: m.efforts.includes(form.effort) ? form.effort : '' } }))],
    },
    permission: { value: w.botPermissions[form.permission][0], options: (['read', 'ask', 'yolo'] as const).map((p) => option(w.botPermissions[p][0], { permission: p }, w.botPermissions[p][1])) },
    projectPath: {
      value: form.projectPath ? choices?.projects.find((p) => p.path === form.projectPath)?.name ?? form.projectPath : w.ownFolder,
      options: [option(w.ownFolder, { projectPath: '' }), ...(choices?.projects ?? []).map((p) => option(p.name, { projectPath: p.path }, p.path))],
    },
    when: { value: whenText(form.when, w), options: whens.map((t) => option(whenText(t, w), { when: t })) },
    replies: { value: w.repliesTo[form.replies], options: (['phone', 'call', 'desk', 'email'] as const).map((r) => option(w.repliesTo[r], { replies: r })) },
    effort: {
      value: form.effort ? big(w.effort[form.effort] ?? form.effort) : w.autoEffort, off: auto || !model?.efforts.length,
      options: [option(w.autoEffort, { effort: '' }), ...(model?.efforts ?? []).map((e) => option(big(w.effort[e] ?? e), { effort: e }))],
    },
    accountId: {
      value: accounts.find((a) => a.id === form.accountId)?.name ?? w.defaultAccount, off: auto || !accounts.length,
      options: [option(w.defaultAccount, { accountId: '' }), ...accounts.map((a) => option(a.name, { accountId: a.id }))],
    },
    fallback: {
      value: form.fallback === 'off' ? w.noFallback : choices?.agents.find((a) => a.id === form.fallback)?.name ?? w.autoFallback, off: auto,
      options: [
        option(w.autoFallback, { fallback: '' }), ...(choices?.agents ?? []).filter((a) => a.id !== 'auto' && a.id !== form.agent).map((a) => option(a.name, { fallback: a.id })),
        option(w.noFallback, { fallback: 'off' }),
      ],
    },
  };
}

function TimeSheet({ w, when, onDone, onClose }: { w: Words; when: BotTrigger; onDone: (when: BotTrigger) => void; onClose: () => void }) {
  const before = when.kind === 'schedule' ? readCron(when.cron) : null;
  const [time, setTime] = useState(before?.time ?? '');
  const [days, setDays] = useState(before?.days ?? [1, 2, 3, 4, 5]);
  const [wrong, setWrong] = useState(false);
  const done = () => {
    const cron = writeCron(time, days);
    if (cron) onDone({ kind: 'schedule', cron });
    else setWrong(true);
  };
  return (
    <Sheet title={w.ownTime} closeLabel={w.close} onClose={onClose}>
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <TextInput autoFocus value={time} onChangeText={(v) => { setTime(v); setWrong(false); }} keyboardType="numbers-and-punctuation" accessibilityLabel={w.time} placeholder={w.time} placeholderTextColor={C.muted} style={s.field} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {w.days.map((name, i) => {
            const on = days.includes(i + 1);
            return (
              <Pressable
                key={name} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={name} style={[s.day, on && { backgroundColor: C.text }]}
                onPress={() => { setDays(on ? days.filter((d) => d !== i + 1) : [...days, i + 1]); setWrong(false); }}
              >
                <T look="sm" color={on ? C.bg : C.text}>{name}</T>
              </Pressable>
            );
          })}
        </View>
        {wrong ? <T look="sm" color={C.minus} accessibilityLiveRegion="polite">{w.wrongTime}</T> : null}
        <Button kind="main" label={w.done} onPress={done} />
      </View>
    </Sheet>
  );
}

export function BotFormScreen({ w, id, start, act, explain, onSaved, onBack }: {
  w: Words;
  /** Missing: a new bot. */
  id?: string; start: PhoneBotForm; act: Act; explain: (e: unknown) => string; onSaved: (id: string, form: PhoneBotForm) => void; onBack: () => void;
}) {
  const [form, setForm] = useState(start);
  const [choices, setChoices] = useState<PhoneBotChoices | null>(null);
  const [picking, setPicking] = useState<Field | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    const load = () => act<PhoneBotChoices>({ kind: 'botChoices' }).then((c) => {
      if (!alive) return;
      setError('');
      setChoices(c);
      // A new bot starts with an agent that this computer has.
      if (!id) setForm((f) => (c.agents.some((a) => a.id === f.agent) ? f : withAgent(f, c.agents[0]?.id ?? 'auto')));
    }).catch((e) => {
      if (!alive) return;
      setError(explain(e));
      again = setTimeout(load, 3000);
    });
    void load();
    return () => { alive = false; clearTimeout(again); };
  }, [act, explain, id]);

  const fields = botFields(form, choices, w);
  const save = async () => {
    if (busy || !form.name.trim()) return;
    setBusy(true);
    setError('');
    try {
      const saved = await act<{ id: string; form: PhoneBotForm }>({ kind: 'saveBot', ...(id && { id }), bot: form });
      onSaved(saved.id, saved.form);
    } catch (e) {
      setError(explain(e));
      setBusy(false);
    }
  };
  // Only the looks that the phone can draw.
  const looks = (choices?.avatars ?? []).filter((a) => a.startsWith('bot-blob-'));
  const cards: [keyof typeof fields, string][][] = [
    [['agent', w.agent], ['model', w.modelRow], ['permission', w.permissionRow], ['projectPath', w.folderRow]],
    [['when', w.whenRow], ['replies', w.repliesRow]],
    [['effort', w.effortRow], ['accountId', w.accountRow], ['fallback', w.fallbackRow]],
  ];
  const close = () => setPicking(null);
  const sheet = () => {
    if (!picking) return null;
    if (picking === 'time') return <TimeSheet w={w} when={form.when} onClose={close} onDone={(when) => { setForm({ ...form, when }); close(); }} />;
    if (picking === 'templates') {
      return (
        <ListSheet
          w={w} title={w.templates} onClose={close}
          items={(choices?.templates ?? []).map((t) => ({ name: t.form.name, note: t.note, run: () => { setForm(t.form); close(); } }))}
        />
      );
    }
    const items: Item[] = fields[picking].options.map(({ next, ...o }) => ({ ...o, run: () => { setForm(next); close(); } }));
    if (picking === 'when') items.push({ name: w.ownTime, run: () => setPicking('time') });
    return <ListSheet w={w} title={cards.flat().find(([f]) => f === picking)?.[1] ?? ''} items={items} search onClose={close} />;
  };

  return (
    <Page bottom>
      <Top onBack={onBack} backLabel={w.back} middle={<View accessibilityRole="header" style={{ flex: 1, alignItems: 'center' }}><T bold one>{id ? w.editTitle : w.newBot}</T></View>}>
        {id ? <View style={{ width: 44 }} /> : <IconButton d={ICON.templates} label={w.templates} onPress={() => setPicking('templates')} />}
      </Top>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 14, paddingTop: 8, paddingBottom: 16 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16 }}>
            <Pressable
              accessibilityRole="button" accessibilityLabel={w.otherLook} disabled={!looks.length}
              onPress={() => setForm({ ...form, avatar: looks[(looks.indexOf(form.avatar) + 1) % looks.length] })}
            >
              <BotFace bot={form} big />
            </Pressable>
            <TextInput value={form.name} onChangeText={(name) => setForm({ ...form, name })} maxLength={60} accessibilityLabel={w.botName} placeholder={w.botName} placeholderTextColor={C.muted} style={[s.field, { flex: 1 }]} />
          </View>
          <TextInput
            autoCorrect multiline value={form.prompt} onChangeText={(prompt) => setForm({ ...form, prompt })} accessibilityLabel={w.botJob} placeholder={w.botJobHint} placeholderTextColor={C.muted}
            style={[s.field, s.job]}
          />
          {cards.map((rows, i) => (
            <View key={rows[0][0]} style={{ gap: 10 }}>
              <Card>
                {rows.map(([field, name]) => {
                  const { value, off } = { off: false, ...fields[field] };
                  return (
                    <Row
                      key={field} min={54} left={<T muted>{name}</T>} title="" label={`${name}: ${value}`} onPress={off || !choices ? undefined : () => setPicking(field)}
                      right={(
                        <View style={s.value}>
                          <T one muted={off} style={{ flexShrink: 1, textAlign: 'right' }}>{value}</T>
                          <Icon d={ICON.right} size={16} width={2} color={off ? 'transparent' : C.muted} />
                        </View>
                      )}
                    />
                  );
                })}
              </Card>
              {i === 1 && form.replies === 'email' ? (
                <TextInput
                  value={form.emailTo} onChangeText={(emailTo) => setForm({ ...form, emailTo })} keyboardType="email-address" autoCapitalize="none" autoCorrect={false}
                  accessibilityLabel={w.email} placeholder={w.email} placeholderTextColor={C.muted} style={[s.field, { marginHorizontal: 16 }]}
                />
              ) : null}
            </View>
          ))}
        </ScrollView>
        <View style={{ gap: 10, paddingTop: 12, paddingHorizontal: 16, paddingBottom: 12 }}>
          {error ? <T look="sm" color={C.minus} accessibilityLiveRegion="polite">{error}</T> : null}
          <Button kind="main" label={busy ? w.saving : id ? w.save : w.createBot} disabled={busy || !form.name.trim() || (form.replies === 'email' && !form.emailTo.trim())} onPress={() => { void save(); }} />
        </View>
      </KeyboardAvoidingView>
      {sheet()}
    </Page>
  );
}

const s = StyleSheet.create({
  field: { minHeight: 48, borderRadius: 22, borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)', backgroundColor: C.field, color: C.text, fontFamily: FONTS.sans, fontSize: 16, paddingHorizontal: 16, paddingVertical: 12 },
  job: { marginHorizontal: 16, minHeight: 116, maxHeight: 220, borderRadius: 20, lineHeight: 23, textAlignVertical: 'top' },
  value: { flexShrink: 1, maxWidth: '68%', flexDirection: 'row', alignItems: 'center', gap: 12 },
  day: { minWidth: 44, height: 44, borderRadius: 22, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: C.round },
});
