import type { PhoneModels } from '@desk2/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, deferred, findProps, flush, type Runtime } from '../testing/hookRuntime';

vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({ StyleSheet: { create: (s: unknown) => s }, TextInput: 'TextInput', View: 'View' }));
vi.mock('../theme', () => ({ FONTS: {} }));
vi.mock('./ListScreens', () => ({}));
vi.mock('./SessionScreens', () => ({ AskCard: 'AskCard' }));
vi.mock('./BotFace', () => ({ BotFace: 'BotFace' }));
vi.mock('./EffortSlider', () => ({ EffortSlider: 'EffortSlider' }));
vi.mock('./ui', () => ({ C: {}, ICON: {}, ...Object.fromEntries(['Button', 'Card', 'Choice', 'Crown', 'Empty', 'Icon', 'Mark', 'Row', 'Section', 'Sheet', 'SwitchRow', 'T'].map((n) => [n, n])) }));

import { ModelSheet } from './Sheets';
import { words } from './words';

const w = words('pl');
const models: PhoneModels = {
  agent: 'claude', model: 'opus', effort: 'high',
  agents: [
    { id: 'claude', name: 'Claude', models: [{ id: 'opus', name: 'Opus 5.6', efforts: ['low', 'high', 'max'], rates: { low: 'IQ 50', high: 'IQ 57 · $0.42/task' } }, { id: 'haiku', name: 'Haiku 5.5', efforts: [] }] },
    { id: 'codex', name: 'Codex', models: [{ id: 'gpt', name: 'GPT', efforts: ['low', 'medium'] }, { id: 'mini', name: 'Mini', efforts: ['low'] }] },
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
  const props = { w, hint: 'hint', permission: 'ask', load, apply, setManager, explain: (e: unknown) => String(e), onClose: vi.fn() };
  const view = () => rt.render(() => ModelSheet(props)) as any;
  view();
  await flush();
  const slider = () => findProps(findProps(view(), 'Sheet').footer, 'EffortSlider');
  return {
    props, setManager, slider,
    tap: (type: 'Choice' | 'Row', name: string) => all(view(), type).find((p) => (p.label ?? p.title) === name).onPress(),
    effort: (level: string) => slider().onPick(level),
    on: () => [...all(view(), 'Choice').filter((p) => p.on).map((p) => p.label), slider()?.value].filter(Boolean),
    rows: () => all(view(), 'Row').map((p) => p.title),
    row: (name: string) => all(view(), 'Row').find((p) => p.title === name),
    lead: () => all(view(), 'SwitchRow')[0],
    note: () => all(view(), 'T').map((p) => p.children)[0],
  };
}

describe('the model sheet', () => {
  it('shows the agent, its models and the effort together', async () => {
    const s = await sheet(async () => 'ok');
    expect(s.on()).toEqual(['Claude', 'high']);
    expect(s.rows()).toEqual(['Auto', 'Opus 5.6', 'Haiku 5.5', 'Pytaj o zgodę']);
    expect(s.slider().efforts).toEqual(['low', 'high', 'max']);
    expect(s.note()).toBe('hint');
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
    expect([s.on(), s.note()]).toEqual([['Claude', 'low'], w.changing]);
    answer.resolve(w.changeWaits);
    await flush();
    expect(s.note()).toBe(w.changeWaits);
    expect(apply).toHaveBeenCalledWith({ ...models, effort: 'low' }, models);
    expect(s.props.onClose).not.toHaveBeenCalled();
    s.tap('Row', 'Haiku 5.5');
    await flush();
    expect(apply).toHaveBeenLastCalledWith({ ...models, model: 'haiku', effort: '' }, { ...models, effort: 'low' });
    expect(s.slider()).toBeUndefined();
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
    expect(s.on()).toEqual(['Claude', 'max']);
  });

  it('goes back to what the computer has when a change is refused', async () => {
    const s = await sheet(async () => { throw new Error('busy'); });
    s.effort('max');
    await flush();
    expect(s.on()).toEqual(['Claude', 'high']);
    expect(s.note()).toBe('Error: busy');
  });

  it('only shows the models of another agent until one is chosen', async () => {
    const apply = vi.fn(async () => 'ok');
    const s = await sheet(apply);
    s.tap('Choice', 'Codex');
    expect([s.on(), s.rows().slice(1, 3), s.slider(), s.note()]).toEqual([['Codex'], ['GPT', 'Mini'], undefined, w.modelMove('Codex')]);
    await flush();
    expect(apply).not.toHaveBeenCalled();
    s.tap('Row', 'GPT');
    await flush();
    expect(apply).toHaveBeenCalledWith({ ...models, agent: 'codex', model: 'gpt', effort: 'medium' }, models);
  });

  it('lets Auto choose, and a model of an agent ends that', async () => {
    const apply = vi.fn(async () => 'ok');
    const s = await sheet(apply);
    expect(s.row('Auto').note).toBe(w.autoNote);
    s.tap('Row', 'Auto');
    await flush();
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ agent: 'auto', model: '', effort: '' }), expect.anything());
    expect([s.on(), s.rows()]).toEqual([[], ['Auto', 'Pytaj o zgodę']]);
    s.tap('Row', 'Auto');
    await flush();
    expect(apply).toHaveBeenCalledTimes(1);
    s.tap('Choice', 'Claude');
    s.tap('Row', 'Opus 5.6');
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
    expect(s.rows()).toEqual(['GPT-6.3', 'Pytaj o zgodę']);
  });
});
