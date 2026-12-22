import { describe, expect, it, vi } from 'vitest';
import { blocks, spans } from './blocks';
import { ago, allFiles, branchName, changes, combo, finished, lasted, modelName, pointerStep, sessionRows, squeeze, toBase64, typed } from './logic';
import { upload } from './upload';
import { words } from './words';

const w = words('pl');
const session = (slug: string, state: any, lastActiveTs = 0, more = {}) => ({ slug, state, lastActiveTs, agent: 'claude', path: '/p/' + slug, instance: 0, title: slug, said: '', ...more });

describe('lists', () => {
  it('puts what waits first, newest on top, and searches in titles and texts', () => {
    const all = [session('a', 'idle', 1), session('b', 'working', 2), session('c', 'idle', 3), session('d', 'waiting', 4, { said: 'Szukam błędu' })];
    const ask = [{ id: '1', slug: 'a', tool: 'Bash', input: 'command: ls', message: null, ts: 0 }] as any;
    const rows = sessionRows(all, ask, new Set(['c']), w);
    expect([rows.waiting, rows.working, rows.ready].map((g) => g.map((r) => r.session.slug))).toEqual([['d', 'a'], ['b'], ['c']]);
    expect(rows.waiting[1].line).toBe('Bash · command: ls');
    expect(rows.ready[0].fresh).toBe(true);
    expect(sessionRows(all, [], new Set(), w, 'BŁĘDU').waiting).toHaveLength(1);
    expect(sessionRows(all, [], new Set(), w, 'zzz').ready).toEqual([]);
  });
  it('notices what finished between two readings', () => {
    expect(finished([session('a', 'working'), session('b', 'working'), session('c', 'idle')], [session('a', 'idle'), session('b', 'waiting'), session('c', 'idle')])).toEqual(['a']);
  });
  it('says when, how long and which model', () => {
    const now = new Date(2026, 11, 22, 12).getTime();
    const at = (min: number) => ago(now - min * 60_000, now, w, 'pl');
    expect([at(0), at(5), at(180), at(20 * 60), at(5 * 24 * 60)]).toEqual(['teraz', '5 min', '3 h', 'wczoraj', '17 gru']);
    expect([400, 14_000, 134_000, 3_600_000, 4_000_000].map((ms) => lasted(ms, w))).toEqual(['1 s', '14 s', '2 min 14 s', '1 h', '1 h 6 min']);
    expect(['claude-opus-5-6', 'claude-haiku-4-5-20261001', 'claude-fable-5[1m]', 'gpt-6.3-astra', null].map(modelName)).toEqual(['Opus 5.6', 'Haiku 4.5', 'Fable 5', 'GPT-6.3-astra', '']);
  });
  it('counts a file once and joins its changes', () => {
    const files = [{ path: '/a/x.ts', added: 1, removed: 2, lines: ['+a'] }, { path: '/a/y.ts', added: 1, removed: 0, lines: [] }, { path: '/a/x.ts', added: 3, removed: 0, lines: ['+b'] }];
    expect(changes(files)).toEqual({ count: 2, added: 5, removed: 2, first: 'x.ts' });
    expect(changes([])).toBeNull();
    expect(allFiles([{ user: '', started: 0, ended: 0, blocks: [], files }])[0]).toEqual({ path: '/a/x.ts', added: 4, removed: 2, lines: ['+a', '+b'] });
    expect([w.changedFiles(1), w.changedFiles(3), w.changedFiles(12), w.changedFiles(22)]).toEqual(['Zmienił 1 plik', 'Zmienił 3 pliki', 'Zmienił 12 plików', 'Zmienił 22 pliki']);
  });
  it('makes a branch name from the task', () => {
    expect(branchName('Napraw błąd: łączenie ścieżek!', new Date(2026, 11, 22, 9, 5))).toBe('telefon/napraw-blad-laczenie-sciezek-1222-0905');
    expect(branchName('', new Date(2026, 0, 2, 3, 4))).toBe('telefon/sesja-0102-0304');
  });
});

describe('hand', () => {
  it('turns an edited field into keys: letters back, then new ones', () => {
    expect(typed('ab', 'abc', [])).toEqual([{ kind: 'type', text: 'c' }]);
    expect(typed('kot', 'koń 🙂', [])).toEqual([{ kind: 'keys', combo: 'backspace' }, { kind: 'type', text: 'ń 🙂' }]);
    expect(typed('', 'c', ['Command'])).toEqual([{ kind: 'keys', combo: 'cmd+c' }]);
    expect(typed('', 'a', ['Shift'])).toEqual([{ kind: 'type', text: 'A' }]);
    expect(combo(['Command', 'Shift'], 'Tab')).toBe('cmd+shift+tab');
  });
  it('joins movements but keeps the order of everything else', () => {
    expect(squeeze([{ kind: 'move', dx: 1, dy: 1 }, { kind: 'move', dx: 2, dy: 0 }, { kind: 'click' }, { kind: 'move', dx: 1, dy: 0 }, { kind: 'type', text: 'a' }, { kind: 'type', text: 'b' }]))
      .toEqual([{ kind: 'move', dx: 3, dy: 1 }, { kind: 'click' }, { kind: 'move', dx: 1, dy: 0 }, { kind: 'type', text: 'ab' }]);
    expect(pointerStep(10, 0)).toBeLessThan(pointerStep(10, 1));
    expect(pointerStep(1, 100)).toBe(4);
  });
});

describe('text of an agent', () => {
  it('knows headings, lists, code and tables, and leaves the rest alone', () => {
    expect(blocks('# Tytuł\n\nTekst\ndalej\n- raz\n  - dwa\n1. trzy\n```ts\nconst a = 1;\n\n# nie tytuł\n```\n| a | b |\n|---|---|\n| 1 | 2 |')).toEqual([
      { kind: 'head', text: 'Tytuł' }, { kind: 'text', text: 'Tekst\ndalej' }, { kind: 'item', mark: '•', depth: 0, text: 'raz' }, { kind: 'item', mark: '•', depth: 1, text: 'dwa' },
      { kind: 'item', mark: '1.', depth: 0, text: 'trzy' }, { kind: 'code', text: 'const a = 1;\n\n# nie tytuł' }, { kind: 'table', rows: [['a', 'b'], ['1', '2']] },
    ]);
    expect(blocks('```\nbez końca')).toEqual([{ kind: 'code', text: 'bez końca' }]);
  });
  it('opens only web links', () => {
    expect(spans('**Ważne** `kod` [strona](https://a.pl) [zły](javascript:x) https://b.pl/x.')).toEqual([
      { text: 'Ważne', bold: true }, { text: ' ' }, { text: 'kod', code: true }, { text: ' ' }, { text: 'strona', link: 'https://a.pl' }, { text: ' ' },
      { text: 'zły', code: true }, { text: ' ' }, { text: 'https://b.pl/x', link: 'https://b.pl/x' }, { text: '.' },
    ]);
  });
});

describe('upload', () => {
  const source = (bytes: Uint8Array) => {
    let at = 0;
    return { name: 'a.bin', size: bytes.length, read: async (n: number) => bytes.slice(at, (at += n)), close: vi.fn() };
  };
  it('sends every byte once, in order, in pieces that fit in a request', async () => {
    const bytes = Uint8Array.from({ length: 1_100_000 }, (_, i) => i % 251);
    const got: Uint8Array[] = [];
    const offsets: number[] = [];
    const file = source(bytes);
    const path = await upload(async (a: any) => {
      expect(JSON.stringify(a).length).toBeLessThan(1024 * 1024);
      offsets.push(a.offset);
      got.push(Uint8Array.from(Buffer.from(a.data, 'base64')));
      return { path: '/mac/a.bin' } as any;
    }, 'id', file);
    expect(path).toBe('/mac/a.bin');
    expect(offsets).toEqual([0, 491_520, 983_040]);
    expect(Buffer.concat(got).equals(Buffer.from(bytes))).toBe(true);
    expect(file.close).toHaveBeenCalledOnce();
  });
  it('sends an empty file too and closes the file after a failure', async () => {
    const act = vi.fn(async () => ({ path: '/mac/a.bin' }) as any);
    expect(await upload(act, 'id', source(new Uint8Array()))).toBe('/mac/a.bin');
    expect(act).toHaveBeenCalledOnce();
    const file = source(new Uint8Array(3));
    await expect(upload(async () => { throw new Error('no'); }, 'id', file)).rejects.toThrow('no');
    expect(file.close).toHaveBeenCalledOnce();
    expect(toBase64(new Uint8Array([255, 0, 1]))).toBe('/wAB');
  });
});
