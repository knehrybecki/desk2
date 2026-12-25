import { describe, expect, it, vi } from 'vitest';
import type { PhoneBotChoices, PhoneBotForm } from '@desk2/protocol';

// Only the logic of the form is tested here.
vi.mock('react-native', () => ({ StyleSheet: { create: (s: unknown) => s } }));
vi.mock('./ui', () => ({ C: {}, ICON: {}, themed: (make: () => unknown) => make() }));
vi.mock('./BotFace', () => ({}));
vi.mock('./Sheets', () => ({}));
vi.mock('../theme', () => ({ FONTS: {} }));

import { NEW_BOT, botFields, refill, withAgent } from './BotForm';
import { words } from './words';

const w = words('pl');
const choices: PhoneBotChoices = {
  agents: [
    { id: 'auto', name: 'Automatyczny', models: [] },
    { id: 'claude', name: 'Claude Code', models: [{ id: 'opus', name: 'Opus', efforts: ['low', 'high'] }, { id: 'haiku', name: 'Haiku', efforts: [] }] },
    { id: 'codex', name: 'Codex', models: [] },
  ],
  accounts: [{ id: 'work', agent: 'claude', name: 'Praca' }], projects: [{ path: '/p', name: 'sklep' }], avatars: [], templates: [],
};
const form: PhoneBotForm = { ...NEW_BOT, name: 'Raport', model: 'opus', effort: 'high', accountId: 'work', fallback: 'codex' };

describe('the form of a bot', () => {
  it('shows a schedule once, whatever the order of its fields', () => {
    const fields = botFields({ ...form, when: JSON.parse('{"cron":"0 7 * * *","kind":"schedule"}') }, choices, w);
    expect(fields.when.options.filter((o) => o.name === 'Codziennie o 7:00')).toMatchObject([{ on: true }]);
    expect(botFields({ ...form, when: { kind: 'schedule', cron: '5 9 * * 1' } }, choices, w).when.options[0]).toMatchObject({ on: true, next: { when: { cron: '5 9 * * 1' } } });
  });

  it('drops what belongs to the old agent, and an effort that the new model does not have', () => {
    expect(withAgent(form, 'codex')).toMatchObject({ agent: 'codex', model: '', effort: '', accountId: '', fallback: '' });
    expect(withAgent(form, 'claude')).toBe(form);
    const { model } = botFields(form, choices, w);
    expect(model.options.map((o) => [o.name, o.on, o.next.effort])).toEqual([[w.byItself, false, ''], ['Opus', true, 'high'], ['Haiku', false, '']]);
  });

  it('starts with full access, and a template does not change what the person chose', () => {
    expect(NEW_BOT.permission).toBe('yolo');
    // An older Desk still sends some templates as read-only.
    const template: PhoneBotForm = { ...form, name: 'Przegląd', permission: 'read' };
    expect(refill(NEW_BOT, template)).toEqual({ ...template, permission: 'yolo' });
    for (const permission of ['ask', 'read'] as const) {
      const chosen = refill({ ...NEW_BOT, permission }, { ...template, permission: 'yolo' });
      expect(chosen.permission).toBe(permission);
      expect(refill(chosen, NEW_BOT)).toEqual({ ...NEW_BOT, permission });
    }
  });

  it('closes the fields that mean nothing for this agent', () => {
    const { model, effort, accountId, fallback } = botFields({ ...form, agent: 'auto', model: '', effort: '' }, choices, w);
    expect([model.off, effort.off, accountId.off, fallback.off]).toEqual([true, true, true, true]);
    expect(botFields(form, choices, w).fallback.options.map((o) => o.name)).toEqual(['Automatycznie', 'Codex', 'Bez zapasu']);
  });
});
