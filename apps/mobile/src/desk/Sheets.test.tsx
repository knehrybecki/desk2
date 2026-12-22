import type { PhoneModels } from '@desk2/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, deferred, findProps, flush, type Runtime } from '../testing/hookRuntime';

vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({ StyleSheet: { create: (s: unknown) => s }, TextInput: 'TextInput', View: 'View' }));
vi.mock('../theme', () => ({ FONTS: {} }));
vi.mock('./ListScreens', () => ({}));
vi.mock('./SessionScreens', () => ({ AskCard: 'AskCard' }));
vi.mock('./BotFace', () => ({ BotFace: 'BotFace' }));
vi.mock('./ui', () => ({ C: {}, ICON: {}, ...Object.fromEntries(['Button', 'Card', 'Choice', 'Empty', 'Icon', 'Mark', 'Row', 'Section', 'Sheet', 'T'].map((n) => [n, n])) }));

import { ModelSheet } from './Sheets';
import { words } from './words';

const w = words('pl');
const models: PhoneModels = {
  agent: 'claude', model: 'opus', effort: 'high',
  agents: [
    { id: 'claude', name: 'Claude', models: [{ id: 'opus', name: 'Opus 5.6', efforts: ['low', 'high', 'max'] }, { id: 'haiku', name: 'Haiku 5.5', efforts: [] }] },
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

async function sheet(apply: (next: PhoneModels, before: PhoneModels) => Promise<string>, load = async () => models) {
  const props = { w, hint: 'hint', permission: 'ask', load, apply, explain: (e: unknown) => String(e), onClose: vi.fn() };
  const view = () => rt.render(() => ModelSheet(props)) as any;
  view();
  await flush();
  const tap = (type: 'Choice' | 'Row', name: string) => all(view(), type).find((p) => (p.label ?? p.title) === name).onPress();
  return {
    tap, props,
    on: () => all(view(), 'Choice').filter((p) => p.on).map((p) => p.label),
    rows: () => all(view(), 'Row').map((p) => p.title),
    efforts: () => all(findProps(view(), 'Sheet').footer, 'Choice').map((p) => p.label),
    note: () => all(view(), 'T').map((p) => p.children)[0],
  };
}

describe('the model sheet', () => {
  it('shows the agent, its models and the effort together', async () => {
    const s = await sheet(async () => 'ok');
    expect(s.on()).toEqual(['Claude', 'Wysoki']);
    expect(s.rows()).toEqual(['Opus 5.6', 'Haiku 5.5', 'Pytaj o zgodę']);
    expect(s.efforts()).toEqual(['Niski', 'Wysoki', 'Maks.']);
    expect(s.note()).toBe('hint');
  });

  it('changes at once, stays open and says what happened', async () => {
    const answer = deferred<string>();
    const apply = vi.fn(() => answer.promise);
    const s = await sheet(apply);
    s.tap('Choice', 'Niski');
    expect([s.on(), s.note()]).toEqual([['Claude', 'Niski'], w.changing]);
    answer.resolve(w.changeWaits);
    await flush();
    expect(s.note()).toBe(w.changeWaits);
    expect(apply).toHaveBeenCalledWith({ ...models, effort: 'low' }, models);
    expect(s.props.onClose).not.toHaveBeenCalled();
    s.tap('Row', 'Haiku 5.5');
    await flush();
    expect(apply).toHaveBeenLastCalledWith({ ...models, model: 'haiku', effort: '' }, { ...models, effort: 'low' });
    expect(s.efforts()).toEqual([]);
  });

  it('sends only the last of several quick taps, compared with what works', async () => {
    const first = deferred<string>();
    const apply = vi.fn((_: PhoneModels, __: PhoneModels) => (apply.mock.calls.length === 1 ? first.promise : Promise.resolve('ok')));
    const s = await sheet(apply);
    s.tap('Choice', 'Niski');
    await flush();
    s.tap('Choice', 'Wysoki');
    s.tap('Choice', 'Maks.');
    first.resolve('ok');
    await flush();
    expect(apply.mock.calls.map(([next, before]) => [before.effort, next.effort])).toEqual([['high', 'low'], ['low', 'max']]);
    expect(s.on()).toEqual(['Claude', 'Maks.']);
  });

  it('goes back to what the computer has when a change is refused', async () => {
    const s = await sheet(async () => { throw new Error('busy'); });
    s.tap('Choice', 'Maks.');
    await flush();
    expect(s.on()).toEqual(['Claude', 'Wysoki']);
    expect(s.note()).toBe('Error: busy');
  });

  it('only shows the models of another agent until one is chosen', async () => {
    const apply = vi.fn(async () => 'ok');
    const s = await sheet(apply);
    s.tap('Choice', 'Codex');
    expect([s.on(), s.rows().slice(0, 2), s.efforts(), s.note()]).toEqual([['Codex'], ['GPT', 'Mini'], [], w.modelMove('Codex')]);
    await flush();
    expect(apply).not.toHaveBeenCalled();
    s.tap('Row', 'GPT');
    await flush();
    expect(apply).toHaveBeenCalledWith({ ...models, agent: 'codex', model: 'gpt', effort: 'medium' }, models);
    s.tap('Choice', 'Auto');
    await flush();
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ agent: 'auto', model: '', effort: '' }), expect.anything());
    expect(s.rows()[0]).toBe(w.byItself);
  });

  it('says where to change an agent that takes no commands', async () => {
    const s = await sheet(async () => 'ok', async () => ({ agent: 'codex', model: 'gpt-6.3', effort: '', agents: [] }));
    expect(s.rows()).toEqual(['GPT-6.3', 'Pytaj o zgodę']);
  });
});
