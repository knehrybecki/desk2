import type { PhoneAccount, PhoneChoices, PhoneUsage } from '@desk2/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, flush, type Runtime } from '../testing/hookRuntime';

vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({ StyleSheet: { create: (s: unknown) => s }, TextInput: 'TextInput', View: 'View' }));
vi.mock('../theme', () => ({ FONTS: {} }));
vi.mock('./ListScreens', () => ({ renewed: () => 'resets later', readAt: () => '12:00' }));
vi.mock('./AskCard', () => ({ AskCard: 'AskCard' }));
vi.mock('./chatKit', () => Object.fromEntries(['Act', 'LowSheet', 'Pos', 'Stack', 'Txt'].map((n) => [n, n])));
vi.mock('./BotFace', () => ({ BotFace: 'BotFace' }));
vi.mock('./ui', () => ({
  C: {}, ICON: {}, FIELD: {}, themed: (make: () => unknown) => make(),
  ...Object.fromEntries(['Button', 'Card', 'Crown', 'Empty', 'Icon', 'Mark', 'Option', 'Row', 'Segment', 'Sheet', 'SwitchRow', 'T'].map((n) => [n, n])),
}));

import { accountState } from './accounts';
import { AccountSheet, NewSessionSheet } from './Sheets';
import { words } from './words';

const w = words('en');
const now = Date.now();
const win = (label: string, usedPercent: number, group?: string) => ({ label, usedPercent, resetsAt: now / 1000 + 3600, ...(group && { group }) });
const account = (more: Partial<PhoneUsage>): PhoneUsage => ({ agent: 'claude', account: 'a', name: 'Work', windows: [], checkedAt: now / 1000, ...more });
const work = account({ account: 'work', windows: [win('5h', 3), win('7d', 54)], all: [win('5h', 3), win('7d', 54), win('7d', 95, 'Fable')] });
const spare = account({ account: 'spare', name: 'Spare', windows: [win('5h', 100), win('7d', 40)] });
const home = account({ account: 'home', name: 'Home', problem: 'signedOut' });
const codex = account({ agent: 'codex', account: 'codex-default', name: 'Codex' });

function all(node: any, type: string): any[] {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap((n) => all(n, type));
  return [...(node.type === type ? [node.props] : []), ...all(node.props?.children, type), ...all(node.props?.footer, type)];
}

let rt: Runtime;
beforeEach(() => { rt = createRuntime(); });
afterEach(() => rt.unmount());

describe('what an account has left, where one is chosen', () => {
  it('names every limit, and only a full general one or a missing sign-in marks it', () => {
    expect(accountState(w, work, now, 'en')).toEqual({ note: '5 hours 3% · Week 54% · Fable Week 95%', bad: false });
    expect(accountState(w, spare, now, 'en')).toEqual({ note: 'Limit used up, resets later\n5 hours 100% · Week 40%', bad: true });
    expect(accountState(w, home, now, 'en')).toEqual({ note: 'The account is not signed in.', bad: true });
    expect(accountState(w, account({ problem: 'expired' }), now, 'en').bad).toBe(false);
    expect(accountState(w, account({}), now, 'en')).toEqual({ note: 'No reading', bad: false });
    // A limit that is renewed already stops nobody.
    expect(accountState(w, account({ windows: [{ label: '5h', usedPercent: 100, resetsAt: now / 1000 - 60 }] }), now, 'en').bad).toBe(false);
  });
});

async function sheet(current: PhoneAccount | null, change: (a: PhoneUsage) => Promise<void> = async () => {}) {
  const load = vi.fn(async () => ({ accounts: [work, spare, home], current }));
  const props = { w, locale: 'en', load, change: vi.fn(change), explain: (e: unknown) => (e as Error).message, onClose: vi.fn() };
  const view = () => rt.render(() => AccountSheet(props)) as any;
  view();
  await flush();
  return {
    props,
    rows: () => all(view(), 'Option'),
    row: (name: string) => all(view(), 'Option').find((p) => p.title === name),
    button: (label: string) => all(view(), 'Button').find((p) => p.label === label),
    texts: () => all(view(), 'T').map((p) => p.children),
    empty: () => all(view(), 'Empty')[0]?.text,
  };
}

describe('the account of a conversation on the phone', () => {
  it('lists the accounts with their limits and marks the one in use', async () => {
    const s = await sheet({ id: 'work' });
    expect(s.rows().map((r) => [r.title, r.on, r.bad])).toEqual([['Work', true, false], ['Spare', false, true], ['Home', false, true]]);
  });

  it('changes at once where nothing starts again, and does nothing for the one in use', async () => {
    const s = await sheet({ id: 'work' });
    s.row('Work')!.onPress();
    expect(s.props.change).not.toHaveBeenCalled();
    expect(s.props.onClose).toHaveBeenCalledOnce();
    s.row('Spare')!.onPress();
    expect(s.props.change).toHaveBeenCalledExactlyOnceWith(spare);
  });

  it('asks before a session is started again', async () => {
    const s = await sheet({ id: 'work', restarts: true });
    s.row('Spare')!.onPress();
    expect(s.props.change).not.toHaveBeenCalled();
    expect(s.texts()).toContain(w.accountRestart('Spare'));
    s.button(w.cancel)!.onPress();
    expect(s.rows()).toHaveLength(3);
    s.row('Spare')!.onPress();
    s.button(w.accountSwitch)!.onPress();
    expect(s.props.change).toHaveBeenCalledExactlyOnceWith(spare);
    await flush();
  });

  it('says why a change failed and keeps the account the computer has', async () => {
    const s = await sheet({ id: 'work', restarts: true }, async () => { throw new Error('The agent is still working.'); });
    s.row('Spare')!.onPress();
    s.button(w.accountSwitch)!.onPress();
    await flush();
    expect(s.texts()).toContain('The agent is still working.');
    expect(s.row('Work')!.on).toBe(true);
    expect(s.props.load).toHaveBeenCalledTimes(2);
  });

  it('says that a conversation of another agent has no account to choose', async () => {
    const s = await sheet(null);
    expect([s.rows().length, s.empty()]).toEqual([0, w.noAccount]);
  });
});

const projects = (accounts: boolean): PhoneChoices => ({
  projects: [{ path: '/a', name: 'a', git: false, active: 2, ...(accounts && { account: 'work' }) }, { path: '/b', name: 'b', git: false, active: 1, ...(accounts && { account: 'spare' }) }],
  agents: [{ id: 'claude', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }],
});

async function fresh(accounts = true, preset?: string) {
  const act = vi.fn(async (a: any): Promise<any> => (a.kind === 'choices' ? projects(accounts) : a.kind === 'usage' ? { accounts: [work, spare, codex] } : { slug: 'new' }));
  const props = { w, locale: 'en', computer: 'Mac', preset, act: act as never, explain: String, onDone: vi.fn(), onClose: vi.fn() };
  const view = () => rt.render(() => NewSessionSheet(props)) as any;
  view();
  await flush();
  view();
  await flush();
  const rows = () => all(view(), 'Row');
  return {
    act,
    row: (name: string) => rows().find((r) => r.title === name),
    value: (name: string) => rows().find((r) => r.title === name)?.right.props.text,
    pick: (title: string) => all(view(), 'Option').find((p) => p.title === title)!.onPress(),
    options: () => all(view(), 'Option'),
    texts: () => all(view(), 'T').map((p) => p.children),
    start: async () => { all(view(), 'Button').at(-1)!.onPress(); await flush(); return act.mock.calls.map((c) => c[0]).find((a: any) => a.kind === 'newSession') as any; },
  };
}

describe('the account of a new session', () => {
  it('shows the one of the project and sends none that was not chosen', async () => {
    const s = await fresh();
    expect(s.value(w.accountOne)).toBe('Work');
    expect(await s.start()).not.toHaveProperty('account');
  });

  it('sends the chosen one, and warns about a full one', async () => {
    const s = await fresh();
    s.row(w.accountOne)!.onPress!();
    expect(s.options().map((o) => [o.title, o.on, o.bad])).toEqual([['Work', true, false], ['Spare', false, true]]);
    s.pick('Spare');
    expect(s.value(w.accountOne)).toBe('Spare');
    expect(s.texts()).toContain('Limit used up, resets later\n5 hours 100% · Week 40%');
    expect(await s.start()).toMatchObject({ agent: 'claude', account: 'spare' });
  });

  it('has no account for another agent or with an older Desk', async () => {
    expect((await fresh(true, 'codex')).row(w.accountOne)).toBeUndefined();
    rt.unmount();
    rt = createRuntime();
    const old = await fresh(false);
    expect(old.row(w.accountOne)).toBeUndefined();
    expect(old.act).not.toHaveBeenCalledWith({ kind: 'usage' });
  });
});
