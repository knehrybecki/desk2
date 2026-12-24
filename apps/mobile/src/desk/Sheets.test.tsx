import type { PhoneModels, PhoneQueued } from '@desk2/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, deferred, flush, type Runtime } from '../testing/hookRuntime';

vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({ StyleSheet: { create: (s: unknown) => s }, TextInput: 'TextInput', View: 'View' }));
vi.mock('../theme', () => ({ FONTS: {} }));
vi.mock('./ListScreens', () => ({}));
vi.mock('./AskCard', () => ({ AskCard: 'AskCard' }));
vi.mock('./chatKit', () => Object.fromEntries(['Act', 'LowSheet', 'Pos', 'Stack', 'Txt'].map((n) => [n, n])));
vi.mock('./BotFace',() => ({ BotFace: 'BotFace' }));
vi.mock('./ui', () => ({
  C: {}, ICON: {}, FIELD: {}, themed: (make: () => unknown) => make(),
  ...Object.fromEntries(['Button', 'Card', 'Crown', 'Empty', 'Icon', 'Mark', 'Option', 'Row', 'Segment', 'Sheet', 'SwitchRow', 'T'].map((n) => [n, n])),
}));

import { ModelSheet, PermissionSheet, QueueSheet } from './Sheets';
import { words } from './words';

const w = words('pl');
const models: PhoneModels = {
  agent: 'claude', model: 'opus', effort: 'high',
  agents: [
    { id: 'claude', name: 'Claude', models: [{ id: 'opus', name: 'Opus 5.6', efforts: ['low', 'high', 'max'], rates: { low: 'IQ 50', high: 'IQ 57 · $0.42/task' } }, { id: 'haiku', name: 'Haiku 5.5', efforts: [] }] },
    { id: 'codex', name: 'Codex', models: [{ id: 'gpt', name: 'GPT', efforts: ['low', 'medium'] }] },
    { id: 'auto', name: 'Auto', models: [] },
  ],
};

function all(node: any, type: string): any[] {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap((n) => all(n, type));
  return [...(node.type === type ? [node.props] : []), ...all(node.props?.children, type), ...all(node.props?.footer, type)];
}

let rt: Runtime;
beforeEach(() => { rt = createRuntime(); });
afterEach(() => rt.unmount());

async function sheet(apply: (next: PhoneModels, before: PhoneModels) => Promise<string>, load = async () => models, setManager = vi.fn(async (_: boolean) => 'lead')) {
  const props = { w, hint: 'hint', context: 19.4, load, apply, setManager, explain: (e: unknown) => String(e), onClose: vi.fn() };
  const view = () => rt.render(() => ModelSheet(props)) as any;
  view();
  await flush();
  const efforts = () => all(view(), 'Segment')[0];
  const row = (name: string) => all(view(), 'Option').find((p) => p.title === name);
  return {
    props, setManager, efforts, row,
    tap: (name: string) => row(name).onPress(),
    effort: (level: string) => efforts().onPick(level),
    on: () => [...all(view(), 'Option').filter((p) => p.on).map((p) => p.title), efforts()?.value].filter(Boolean),
    rows: () => all(view(), 'Option').map((p) => p.title),
    lead: () => all(view(), 'SwitchRow')[0],
    note: () => all(view(), 'T').map((p) => p.children)[0],
    end: () => all(view(), 'T').map((p) => p.children).at(-1),
  };
}

describe('the model sheet', () => {
  it('shows every model and the effort of the chosen one together, and how full the conversation is', async () => {
    const s = await sheet(async () => 'ok');
    expect(s.on()).toEqual(['Opus 5.6', 'high']);
    expect(s.rows()).toEqual(['Auto', 'Opus 5.6', 'Haiku 5.5', 'GPT']);
    expect(s.efforts().items).toEqual([{ id: 'low', label: 'Niski', say: 'Niski' }, { id: 'high', label: 'Wysoki', say: 'Wysoki' }, { id: 'max', label: 'Maksymalny', say: 'Maksymalny' }]);
    expect([s.note(), s.end()]).toEqual(['hint', 'Kontekst: 19% zajęte']);
  });

  it('shows what a model scores and costs at the effort it would work with', async () => {
    const s = await sheet(async () => 'ok');
    expect([s.row('Opus 5.6').note, s.row('Haiku 5.5').note]).toEqual(['IQ 57 · $0.42/task', w.models.haiku]);
    s.effort('low');
    expect(s.row('Opus 5.6').note).toBe('IQ 50');
    // Nothing is known for this one: what the model is good for.
    s.effort('max');
    expect(s.row('Opus 5.6').note).toBe(w.models.opus);
  });

  it('changes at once, stays open and says what happened', async () => {
    const answer = deferred<string>();
    const apply = vi.fn(() => answer.promise);
    const s = await sheet(apply);
    s.effort('low');
    expect([s.on(), s.note()]).toEqual([['Opus 5.6', 'low'], w.changing]);
    answer.resolve(w.changeWaits);
    await flush();
    expect(s.note()).toBe(w.changeWaits);
    expect(apply).toHaveBeenCalledWith({ ...models, effort: 'low' }, models);
    expect(s.props.onClose).not.toHaveBeenCalled();
    s.tap('Haiku 5.5');
    await flush();
    expect(apply).toHaveBeenLastCalledWith({ ...models, model: 'haiku', effort: '' }, { ...models, effort: 'low' });
    expect(s.efforts()).toBeUndefined();
  });

  it('sends only the last of several quick taps, compared with what works', async () => {
    const first = deferred<string>();
    const apply = vi.fn((_: PhoneModels, __: PhoneModels) => (apply.mock.calls.length === 1 ? first.promise : Promise.resolve('ok')));
    const s = await sheet(apply);
    s.effort('low');
    await flush();
    s.effort('high');
    s.effort('max');
    first.resolve('ok');
    await flush();
    expect(apply.mock.calls.map(([next, before]) => [before.effort, next.effort])).toEqual([['high', 'low'], ['low', 'max']]);
    expect(s.on()).toEqual(['Opus 5.6', 'max']);
  });

  it('goes back to what the computer has when a change is refused', async () => {
    const s = await sheet(async () => { throw new Error('busy'); });
    s.effort('max');
    await flush();
    expect(s.on()).toEqual(['Opus 5.6', 'high']);
    expect(s.note()).toBe('Error: busy');
  });

  it('moves to another agent with its model, at an effort that this model has', async () => {
    const apply = vi.fn(async () => 'ok');
    const s = await sheet(apply);
    s.tap('GPT');
    await flush();
    expect(apply).toHaveBeenCalledWith({ ...models, agent: 'codex', model: 'gpt', effort: 'medium' }, models);
    expect(s.on()).toEqual(['GPT', 'medium']);
  });

  it('opens a long list on its own page and changes nothing before a model is chosen', async () => {
    const apply = vi.fn(async () => 'ok');
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, name: `Model ${i}`, efforts: [] }));
    const s = await sheet(apply, async () => ({ ...models, agents: [...models.agents, { id: 'opencode', name: 'OpenCode', models: many }] }));
    expect(s.rows()).toContain('OpenCode');
    s.tap('OpenCode');
    expect(s.rows()).toEqual([w.allModels, ...many.map((m) => m.name)]);
    s.tap(w.allModels);
    expect(s.rows()).toContain('Opus 5.6');
    s.tap('OpenCode');
    await flush();
    expect(apply).not.toHaveBeenCalled();
    s.tap('Model 7');
    await flush();
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ agent: 'opencode', model: 'm7' }), expect.anything());
    expect(s.row('OpenCode')).toMatchObject({ on: true, note: 'Model 7' });
  });

  it('lets Auto choose, and a model of an agent ends that', async () => {
    const apply = vi.fn(async () => 'ok');
    const s = await sheet(apply);
    expect(s.row('Auto').note).toBe(w.autoNote);
    s.tap('Auto');
    await flush();
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ agent: 'auto', model: '', effort: '' }), expect.anything());
    expect(s.on()).toEqual(['Auto']);
    s.tap('Auto');
    await flush();
    expect(apply).toHaveBeenCalledTimes(1);
    s.tap('Opus 5.6');
    await flush();
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ agent: 'claude', model: 'opus', effort: 'high' }), expect.anything());
  });

  it('turns the lead on and off apart from the model, and only where the computer can', async () => {
    const apply = vi.fn(async () => 'ok');
    const s = await sheet(apply, async () => ({ ...models, manager: false }));
    expect(s.lead().on).toBe(false);
    s.lead().onChange();
    expect(s.lead().on).toBe(true);
    await flush();
    expect(s.setManager).toHaveBeenCalledWith(true);
    expect(s.note()).toBe('lead');
    expect(apply).not.toHaveBeenCalled();
    s.setManager.mockRejectedValueOnce(new Error('busy'));
    s.lead().onChange();
    await flush();
    // Refused: it is on, as before.
    expect([s.lead().on, s.note()]).toEqual([true, 'Error: busy']);
  });

  it('has no lead with an older Desk', async () => {
    expect((await sheet(async () => 'ok')).lead()).toBeUndefined();
  });

  it('says where to change an agent that takes no commands', async () => {
    const s = await sheet(async () => 'ok', async () => ({ agent: 'codex', model: 'gpt-6.3', effort: '', agents: [] }));
    expect([s.rows(), s.row('GPT-6.3').note]).toEqual([['GPT-6.3'], w.modelOther]);
  });
});

describe('permissions and the queue', () => {
  const options = (node: unknown) => all(node, 'Option');
  it('gives three permissions to choose, or only shows the one of a terminal', () => {
    const onPick = vi.fn();
    const mine = options(PermissionSheet({ w, value: 'yolo', onPick, onClose: vi.fn() }));
    expect(mine.map((o) => [o.title, o.on])).toEqual([['Pytaj o zgodę', false], ['Tylko odczyt', false], ['YOLO', true]]);
    mine[1].onPress();
    expect(onPick).toHaveBeenCalledWith('read');
    const terminal = PermissionSheet({ w, value: 'auto', onClose: vi.fn() });
    expect(options(terminal).map((o) => [o.title, !!o.on, o.onPress])).toEqual([['Automatycznie', true, undefined], ['Pytaj o zgodę', false, undefined], ['Tylko odczyt', false, undefined], ['YOLO', false, undefined]]);
    expect(all(terminal, 'T').map((t) => t.children)).toEqual([w.permissionNote]);
  });

  it('gives a waiting message four moments, and nothing while one is being changed', () => {
    const item: PhoneQueued = { id: 'q', text: 'Potem testy', mode: 'after' };
    const onPick = vi.fn();
    const on = { onPick, onFix: vi.fn(), onRemove: vi.fn(), onClose: vi.fn() };
    const moments = (busy: boolean) => all(QueueSheet({ w, item, busy, ...on }), 'Pos');
    expect(moments(false).map((o) => [o.title, o.on])).toEqual([['W trakcie', false], ['Po skończeniu', true], ['Odpowiedz teraz', false], ['Na później', false]]);
    moments(false)[2].onPress();
    expect(onPick).toHaveBeenCalledWith('now');
    expect(moments(true).every((o) => !o.onPress)).toBe(true);
    expect(all(QueueSheet({ w, item, busy: false, ...on }), 'Act').map((a) => a.label)).toEqual([w.fixMessage, w.unqueue]);
  });
});
