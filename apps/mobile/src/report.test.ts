import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyReportServer } from '../../../scripts/verify-report-server.mjs';
import { createRuntime, flush, type Runtime } from './testing/hookRuntime';

const env = vi.hoisted(() => ({ ids: 0, url: 'https://push.example' }));
vi.mock('react', async () => (await import('./testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({ Platform: { OS: 'android' }, StyleSheet: { create: (s: unknown) => s }, ScrollView: 'ScrollView', TextInput: 'TextInput', View: 'View', useWindowDimensions: () => ({ fontScale: 1.5 }) }));
vi.mock('expo-crypto', () => ({ randomUUID: () => `id-${(env.ids += 1)}` }));
vi.mock('@desk2/protocol/push-server.json', () => ({ default: { get url() { return env.url; } } }));
vi.mock('./desk/ui', () => ({ C: {}, FIELD: {}, MEDIUM: {}, Button: 'Button', Option: 'Option', Sheet: 'Sheet', SwitchRow: 'SwitchRow', T: 'T', themed: (f: () => unknown) => f() }));

import app from '../app.json';
import { ReportSheet } from './desk/ReportSheet';
import { answerOf, MAX_ANSWER, MAX_NOTE, reportText } from './desk/reportText';
import { words } from './desk/words';
import { reporter } from './report';

const root = resolve(import.meta.dirname, '../../..');
const read = (file: string) => readFileSync(resolve(root, file), 'utf8');
const pl = words('pl');
const answer = { text: 'Zła odpowiedź', agent: 'Claude Code', model: 'Opus 5.6' };
const base = { reason: 'hate' as const, note: '', answer, include: true, app: 'Desk 2.0.10, Android' };

describe('the text of a report', () => {
  it('says why, what answered and what it said, and nothing about the user or the computer', () => {
    expect(reportText(pl, base)).toBe([
      'Zgłoszenie odpowiedzi AI w Desk', 'Powód: Obraźliwa lub pełna nienawiści', 'Opis: brak', 'Agent: Claude Code, Opus 5.6', 'Aplikacja: Desk 2.0.10, Android', 'Treść odpowiedzi:', 'Zła odpowiedź',
    ].join('\n'));
    expect(reportText(words('en'), { ...base, note: ' It lies. ', include: false, answer: { ...answer, model: '' } })).toBe([
      'Report of an AI answer in Desk', 'Reason: Offensive or hateful', 'Description: It lies.', 'Agent: Claude Code', 'App: Desk 2.0.10, Android', 'Text of the answer: not included',
    ].join('\n'));
  });

  it('takes only what the agent said', () => {
    const turn = { user: 'my secret', started: 1, ended: 2, files: [{ path: 'a.ts' }], blocks: [{ kind: 'text', text: ' One ' }, { kind: 'tool', name: 'Bash', detail: 'rm x' }, { kind: 'text', text: '' }, { kind: 'text', text: 'Two' }] };
    expect(answerOf(turn as never)).toBe('One\n\nTwo');
  });

  it('is shortened in the open, never in the middle of a letter, and always fits on the server', () => {
    const long = reportText(pl, { ...base, answer: { ...answer, text: `${'a'.repeat(MAX_ANSWER - 1)}😀 koniec` } });
    expect(long).toContain(`${'a'.repeat(MAX_ANSWER - 1)}…\n[skrócono, cała odpowiedź ma ${MAX_ANSWER + 8} znaków]`);
    const server = read('push-server/src/index.js');
    const limit = (name: string) => Function(`return ${new RegExp(`const ${name} = ([\\d *]+);`).exec(server)![1]}`)() as number;
    for (const letter of ['ż', '\u0001']) {
      const text = reportText(pl, { ...base, note: letter.repeat(9999), answer: { text: letter.repeat(99999), agent: letter.repeat(999), model: letter.repeat(999) } });
      expect(text).toContain(`Opis: ${letter.repeat(MAX_NOTE)}\n`);
      expect(text.length).toBeLessThanOrEqual(limit('MAX_REPORT'));
      expect(new TextEncoder().encode(JSON.stringify({ id: 'x'.repeat(36), text })).length).toBeLessThanOrEqual(limit('MAX_REPORT_BODY'));
    }
  });
});

describe('the sheet', () => {
  let rt: Runtime;
  beforeEach(() => { rt = createRuntime(); });
  /** Every element of a type, in the order of the screen. */
  const all = (node: any, type: string): any[] => (!node || typeof node !== 'object' ? [] : [...(node.type === type ? [node.props] : []), ...[node.props?.children ?? []].flat(Infinity).flatMap((c) => all(c, type))]);
  function sheet(send?: (text: string) => Promise<void>) {
    const [onSent, onClose] = [vi.fn(), vi.fn()];
    const view = () => rt.render(() => ReportSheet({ w: pl, answer, send, onSent, onClose }));
    const button = (label: string) => all(view(), 'Button').find((b) => b.label === label);
    const title = () => all(view(), 'Sheet')[0].title;
    const said = () => all(view(), 'T').map((t) => t.children);
    const toCheck = () => { all(view(), 'Option')[0].onPress(); button(pl.report.next).onPress(); };
    return { onSent, onClose, view, button, title, said, toCheck };
  }

  it('asks why, shows exactly what goes out, and sends that', async () => {
    const send = vi.fn(async () => {});
    const { view, button, title, said, onSent, onClose } = sheet(send);
    expect(title()).toBe('Co jest nie tak z odpowiedzią?');
    expect(all(view(), 'Option').map((o) => [o.role, o.title, o.on])).toEqual(Object.values(pl.report.reasons).map((r) => ['radio', r, false]));
    expect(button('Dalej').disabled).toBe(true);
    all(view(), 'Option')[3].onPress();
    all(view(), 'TextInput')[0].onChangeText('Zmyśla');
    expect(all(view(), 'TextInput')[0].maxLength).toBe(MAX_NOTE);
    button('Dalej').onPress();
    expect(title()).toBe('To zostanie wysłane');
    // Large letters take a second line and a wider button instead of being cut.
    expect(button('Wyślij zgłoszenie')).toMatchObject({ wrap: true, style: { minWidth: 165 } });
    const shown = said()[0];
    expect(shown).toBe(reportText(pl, { ...base, reason: 'false', note: 'Zmyśla', app: `Desk ${app.expo.version}, Android` }));
    expect(send).not.toHaveBeenCalled();
    button('Wyślij zgłoszenie').onPress();
    await flush();
    expect(send.mock.calls).toEqual([[shown]]);
    expect(onSent).toHaveBeenCalledOnce();
    expect([title(), said()[0]]).toEqual(['Zgłoszenie wysłane', pl.report.sentNote]);
    button(pl.done).onPress();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps what was written on the way back, and leaves the answer out when asked', () => {
    const { view, button, said, toCheck } = sheet(async () => {});
    all(view(), 'TextInput')[0].onChangeText('Opis');
    all(view(), 'SwitchRow')[0].onChange();
    toCheck();
    expect(said()[0]).toContain('Treść odpowiedzi: nie dołączono');
    expect(said()[0]).not.toContain(answer.text);
    button('Popraw').onPress();
    expect(all(view(), 'TextInput')[0].value).toBe('Opis');
    expect([all(view(), 'Option')[0].on, all(view(), 'SwitchRow')[0].on]).toEqual([true, false]);
  });

  it('sends once for two taps, says when it failed and tries again', async () => {
    let fail = true;
    const send = vi.fn(async () => { if (fail) throw new Error('offline'); });
    const { view, button, title, toCheck, onSent } = sheet(send);
    toCheck();
    const { onPress } = button('Wyślij zgłoszenie');
    onPress();
    expect(button(pl.sending).disabled).toBe(true);
    button(pl.sending).onPress();
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(all(view(), 'T').find((t) => t.accessibilityRole === 'alert').children).toBe(pl.report.failed);
    expect([title(), onSent.mock.calls.length]).toEqual(['To zostanie wysłane', 0]);
    fail = false;
    button('Spróbuj ponownie').onPress();
    await flush();
    expect(title()).toBe('Zgłoszenie wysłane');
  });

  it('says in the demo that nothing was sent', async () => {
    const { button, title, said, toCheck } = sheet();
    toCheck();
    button('Wyślij zgłoszenie').onPress();
    await flush();
    expect([title(), said()[0]]).toEqual([pl.report.demoSent, pl.report.demoSentNote]);
  });
});

describe('sending', () => {
  const net = vi.fn();
  beforeEach(() => { env.url = 'https://push.example'; net.mockReset(); vi.stubGlobal('fetch', net); });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
  const says = (code: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => ({ code }) });

  it('sends the text and a number of the report, the same one when tried again', async () => {
    const send = reporter();
    net.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(says('OK'));
    await expect(send('text')).rejects.toThrow('offline');
    await send('text');
    await reporter()('other');
    expect(net.mock.calls[1][0]).toBe('https://push.example/v1/report');
    const bodies = net.mock.calls.map(([, init]) => JSON.parse(init.body));
    expect(bodies.map((b) => b.text)).toEqual(['text', 'text', 'other']);
    expect(Object.keys(bodies[0]).sort()).toEqual(['id', 'text']);
    expect([bodies[0].id === bodies[1].id, bodies[1].id === bodies[2].id]).toEqual([true, false]);
  });

  it('believes only the server itself', async () => {
    const send = reporter();
    for (const reply of [says('LIMIT', false), says(undefined), { ok: true, status: 200, json: async () => { throw new SyntaxError('<html>'); } }]) {
      net.mockResolvedValueOnce(reply);
      await expect(send('x')).rejects.toThrow();
    }
    env.url = '';
    await expect(send('x')).rejects.toThrow('no server');
  });

  it('gives up on a silent server', async () => {
    vi.useFakeTimers();
    net.mockImplementation((_, { signal }) => new Promise((_ok, no) => { signal.addEventListener('abort', () => no(new Error('aborted'))); }));
    const sent = expect(reporter()('x')).rejects.toThrow('aborted');
    await vi.advanceTimersByTimeAsync(15_000);
    await sent;
  });
});

describe('a build for Google Play', () => {
  const server = (status: number, code?: string) => async () => ({ status, json: async () => (code ? { code } : Promise.reject(new Error('html'))) });
  it('waits for a server that takes reports, and checks it before Gradle and before the private key', async () => {
    await expect(verifyReportServer('https://x', server(400, 'BAD_REQUEST'))).resolves.toBeUndefined();
    await expect(verifyReportServer('https://x', server(404, 'NOT_FOUND'))).rejects.toThrow('Deploy push-server first');
    await expect(verifyReportServer('https://x', server(200))).rejects.toThrow('does not take them');
    await expect(verifyReportServer('')).rejects.toThrow('no address');
    const script = read('scripts/release-mobile.sh');
    const step = (name: string) => script.slice(script.indexOf(`\n${name}() {`)).split('\n}')[0];
    expect(step('check_reports')).toContain('node scripts/verify-report-server.mjs');
    // Every build that people get: the APK, Google Play and TestFlight.
    for (const [name, long] of [['android', './gradlew'], ['play', './gradlew'], ['archive_ios', 'build-ios.sh']]) {
      expect(step(name), name).toMatch(/^ {2}check_reports$/m);
      for (const later of ['expo prebuild', long]) expect(step(name).indexOf('check_reports'), name).toBeLessThan(step(name).indexOf(later));
    }
    expect(step('testflight')).toMatch(/^ {2}archive_ios$/m);
    expect(step('testflight_upload')).toContain('archive_ios');
  });
});
