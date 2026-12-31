import { describe, expect, it, vi } from 'vitest';
import {
  NO_LAYERS, ago, allFiles, branchName, changes, combo, effortFor, finished, frameReady, greeting, kindOf, lasted, liveProjects, look, metaOf, modelName, nextFrame, places, pointerStep, readCron, sessionRows, squeeze, terminalModels, toBase64, twoFingers, typed,
  voiceDays, waits, whenText, whyNoScreen, writeCron, type Layers,
} from './logic';
import { upload } from './upload';
import { words } from './words';

const w = words('pl');
const session = (slug: string, state: any, lastActiveTs = 0, more = {}) => ({ slug, state, lastActiveTs, agent: 'claude', path: '/p/' + slug, instance: 0, title: slug, said: '', ...more });

describe('the screen of the computer', () => {
  it('promises only what the system of the computer lets a phone do', () => {
    const why = (more: object) => whyNoScreen({ os: 'linux', locked: false, seesScreen: true, controls: true, rights: { screen: true }, ...more } as any, w);
    expect(why({})).toBeNull();
    expect(why({ screenLocked: true, unlocks: true })).toBe(w.macLocked);
    expect(why({ os: 'windows', screenLocked: true, unlocks: false })).toBe(w.lockedNoUnlock);
    expect(why({ seesScreen: false, controls: false, screenLimit: 'wayland' })).toBe(w.waylandScreen);
    expect(why({ controls: false })).toBe(w.noScreenSystem);
    expect(why({ os: 'macos', controls: false })).toBe(w.noScreenPermission);
  });
});

describe('lists', () => {
  it('puts conversations held by voice under their days, says how they went and finds their last words', () => {
    const now = new Date(2026, 11, 30, 0, 20).getTime();
    const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
    const talk = (id: string, when: number, more = {}) => ({ id, title: id, agent: 'claude', at: when, state: 'idle' as const, said: '', byMe: false, ...more });
    const all = [
      talk('fn', at(30, 0, 5), { said: 'A teraz?', byMe: true }), talk('live', at(29, 23, 50), { title: '', screen: true, ms: 360_000, actions: 1, said: 'Gotowe' }),
      talk('short', at(24, 9), { screen: true, ms: 4_000, actions: 0 }), talk('call', at(23, 9), { said: 'Otwieram.' }),
    ];
    expect(voiceDays(all, now, w).map((d) => [d.day, ...d.rows.map((r) => [r.title, r.line, r.time])])).toEqual([
      ['today', ['fn', 'Ty: A teraz?', '00:05']], ['yesterday', ['Bez polecenia', 'Ekran na żywo · 6 min · 1 czynność', '23:50']],
      ['week', ['short', 'Ekran na żywo · zakończona od razu', '24.12']], ['older', ['call', 'Otwieram.', '23.12']],
    ]);
    expect(voiceDays(all, now, w, 'otwieram').map((d) => d.day)).toEqual(['older']);
    expect(voiceDays(all, now, w, 'zzz')).toEqual([]);
  });
  it('says which agent does what, and searches in titles, texts and projects', () => {
    const all = [session('a', 'idle'), session('b', 'working', 0, { agent: 'codex' }), session('c', 'idle'), session('d', 'waiting', 0, { said: 'Szukam błędu' })];
    const ask = [{ id: '1', slug: 'a', tool: 'Bash', input: 'command: ls', message: null, ts: 0 }] as any;
    const rows = sessionRows(all, ask, new Set(['c']), w);
    expect(rows.map((r) => [r.group, r.line, r.fresh])).toEqual([
      ['waiting', 'Claude, Bash · command: ls', false], ['working', 'Codex, Pracuje', false], ['ready', 'Claude, Gotowe', true], ['waiting', 'Claude, Szukam błędu', false],
    ]);
    expect(sessionRows(all, [], new Set(), w, 'BŁĘDU')).toHaveLength(1);
    expect(sessionRows(all, [], new Set(), w, 'zzz')).toEqual([]);
  });
  it('puts sessions under their project and branch, and folders of an older Desk by themselves', () => {
    const project = { path: '/sklep', name: 'sklep', color: '#fff', group: null };
    const all = [
      session('a', 'idle', 0, { project, branch: 'main' }), session('b', 'waiting', 0, { project, branch: 'nowe', path: '/sklep-wt' }),
      session('c', 'idle', 0, { project, branch: 'main' }), session('d', 'idle', 0, { path: '/x/stary' }),
    ];
    expect(places(sessionRows(all, [], new Set(), w)).map((p) => [p.name, p.waiting, p.branches.map((b) => [b.name, b.rows.map((r) => r.session.slug)])])).toEqual([
      ['sklep', 1, [['main', ['a', 'c']], ['nowe', ['b']]]], ['stary', 0, [['', ['d']]]],
    ]);
  });
  it('puts the sessions that a lead opened under it, also those in another copy of the project', () => {
    const project = { path: '/sklep', name: 'sklep', color: '#fff', group: null };
    const all = [
      session('kid', 'waiting', 0, { project, branch: 'nowe', parent: 'lead', uses: 'Opus 5.6 · Wysoki', said: 'Pytam' }), session('lead', 'idle', 0, { project, branch: 'main', manager: true }),
      session('grandkid', 'idle', 0, { project, branch: 'main', parent: 'kid' }), session('other', 'idle', 0, { project, branch: 'main', parent: 'gone' }),
      session('x', 'idle', 0, { project, branch: 'main', parent: 'y' }), session('y', 'idle', 0, { project, branch: 'main', parent: 'x' }),
    ];
    const tree = (rows: any[]) => places(rows).map((p) => [p.waiting, p.branches.map((b) => [b.name, b.rows.map((r) => [r.session.slug, r.depth])])]);
    const rows = sessionRows(all, [], new Set(), w);
    expect(tree(rows)).toEqual([[1, [['main', [['lead', 0], ['kid', 1], ['grandkid', 2], ['other', 0], ['x', 0], ['y', 0]]]]]]);
    // What it asks matters more than the model, and both do not fit.
    expect(rows[0].line).toBe('Claude, Pytam');
    expect(sessionRows([{ ...all[0], state: 'working' }], [], new Set(), w)[0].line).toBe('Opus 5.6 · Wysoki, Pytam');
    // The lead is not among what was found: its session stands by itself.
    expect(tree(sessionRows(all, [], new Set(), w, 'pytam'))).toEqual([[1, [['nowe', [['kid', 0]]]]]]);
  });
  it('keeps the projects and branches of the computer that have no session', () => {
    const project = { path: '/sklep', name: 'sklep', color: '#fff', group: null };
    const known = [{ ...project, branches: [{ name: 'main', main: true }, { name: 'nowe', main: false }] }, { path: '/crm', name: 'crm', color: '#000', group: null, branches: [{ name: 'main', main: true }] }];
    const all = [session('a', 'idle', 0, { project, branch: 'nowe' }), session('b', 'idle', 0, { path: '/obcy' })];
    const tree = places(sessionRows(all, [], new Set(), w), known);
    expect(tree.map((p) => [p.name, p.branches.map((b) => [b.name, !!b.main, b.rows.length])])).toEqual([
      ['sklep', [['main', true, 0], ['nowe', false, 1]]], ['crm', [['main', true, 0]]], ['obcy', [['', false, 1]]],
    ]);
    expect(known[0].branches[1], 'the list of the computer is not changed').toEqual({ name: 'nowe', main: false });
  });
  it('shows one session of each project on the first screen: the one that needs the user', () => {
    const project = { path: '/sklep', name: 'sklep', color: '#fff', group: null };
    const other = { ...project, path: '/crm', name: 'crm' };
    const all = [
      session('works', 'working', 9, { project, branch: 'main' }), session('asks', 'waiting', 1, { project, branch: 'nowe' }), session('old', 'idle', 1, { project: other, branch: 'main' }), session('new', 'idle', 5, { project: other, branch: 'main' }),
    ];
    expect(liveProjects(places(sessionRows(all, [], new Set(), w))).map((x) => [x.place.name, x.branch, x.row.session.slug])).toEqual([['sklep', 'nowe', 'asks'], ['crm', 'main', 'new']]);
  });
  it('allows from the first screen only what is shown there whole', () => {
    const chat = (id: string, more = {}) => ({ id, title: 'Zgoda', text: 'rm x', cut: false, questions: [], ...more });
    const all = [
      session('chat', 'waiting', 0, { ask: chat('p1') }), session('cut', 'waiting', 0, { ask: chat('p2', { cut: true }) }), session('long', 'waiting', 0, { ask: chat('p3', { text: 'x'.repeat(421) }) }),
      session('question', 'waiting', 0, { ask: chat('p4', { questions: [{ question: 'Który kolor?', header: '', options: ['a'], multi: false }] }) }), session('hook', 'waiting'), session('terminal', 'waiting', 0, { said: 'Wybierz' }), session('ready', 'idle'),
    ];
    const hook = (id: string, slug: string) => ({ id, slug, tool: 'Bash', input: 'command: ls', message: null, ts: 0, agent: 'codex' }) as any;
    const requests = [hook('r1', 'hook'), hook('r2', 'talk:9'), hook('r3', 'talk:8')];
    const got = waits(sessionRows(all, requests, new Set(), w), requests, (r) => r.id === 'r3', w);
    expect(got.map((x) => [x.id, x.kind, x.whole, x.request, !!x.window, x.slug])).toEqual([
      ['chat', 'approval', true, 'p1', true, 'chat'], ['cut', 'approval', false, 'p2', true, 'cut'], ['long', 'approval', false, 'p3', true, 'long'], ['question', 'question', false, 'p4', true, 'question'],
      ['hook', 'approval', true, 'r1', false, 'hook'], ['terminal', 'question', false, undefined, false, 'terminal'], ['r2', 'approval', true, 'r2', false, undefined], ['r3', 'approval', false, 'r3', false, undefined],
    ]);
    expect([got[0].code, got[3].text, got[5].text, got[6].title]).toEqual(['rm x', 'Który kolor?', 'Wybierz', 'Codex prosi o zgodę']);
  });
  it('greets by the hour, with the name when it is known', () => {
    const at = (hour: number, owner = 'Ala') => greeting(new Date(2026, 11, 23, hour), owner, w);
    expect([at(5), at(10), at(11), at(17), at(18), at(4), at(12, '')]).toEqual(['Dzień dobry, Ala', 'Dzień dobry, Ala', 'Cześć, Ala', 'Cześć, Ala', 'Dobry wieczór, Ala', 'Dobry wieczór, Ala', 'Cześć']);
  });
  it('says under a session what works in it and since when', () => {
    const now = 1_000_000_000;
    const [a, b] = sessionRows([session('a', 'idle', now / 1000 - 300, { uses: 'Opus 5.6, Wysoki', manager: true }), session('b', 'idle')], [], new Set(), w);
    expect([metaOf(a, now, w, 'pl'), metaOf(b, now, w, 'pl')]).toEqual([['Opus 5.6 · Wysoki · Kierownik', '5 min'], ['Claude', '']]);
  });
  it('knows a session from a chat, a bot, the team and Dot', () => {
    expect(['desk-claude-1', 'talk:session:1', 'bot:b', 'team:', 'dot:d'].map(kindOf)).toEqual(['session', 'talk', 'bot', 'team', 'dot']);
  });
  it('reads and writes the hour and days of a bot', () => {
    const say = (cron: string) => whenText({ kind: 'schedule', cron }, w);
    expect(['0 7 * * *', '5 18 * * 1-5', '0 * * * *', '30 8 * * 1,3,0', '*/5 * * * *'].map(say))
      .toEqual(['Codziennie o 7:00', 'W dni robocze o 18:05', 'Co godzinę', 'pon., śr., niedz., 8:30', '*/5 * * * *']);
    expect([writeCron('7:30', [1, 2, 3, 4, 5, 6, 7]), writeCron('18.05', [5, 4, 3, 2, 1]), writeCron('8:00', [1, 7]), writeCron('25:00', [1]), writeCron('7:00', [])])
      .toEqual(['30 7 * * *', '5 18 * * 1-5', '0 8 * * 0,1', null, null]);
    expect(readCron('0 8 * * 0,1')).toEqual({ time: '8:00', days: [1, 7] });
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
  it('offers what a terminal can change to, with the current model by its full name', () => {
    const names = (agent: string, model: string) => { const m = terminalModels(agent, model, 'high', 'Domyślny'); return [m.model, ...(m.agents[0]?.models.map((x) => x.name) ?? [])]; };
    expect(names('claude', 'claude-opus-5-6')).toEqual(['opus', 'Opus 5.6', 'Sonnet', 'Haiku']);
    expect(names('claude', 'claude-fable-5[1m]')).toEqual(['claude-fable-5[1m]', 'Fable 5', 'Opus', 'Sonnet', 'Haiku']);
    expect(names('claude', '')).toEqual(['default', 'Domyślny', 'Opus', 'Sonnet', 'Haiku']);
    expect(names('codex', 'gpt-6.3-astra')).toEqual(['gpt-6.3-astra']);
    expect([effortFor(['low', 'high'], 'low'), effortFor(['low', 'high'], 'max'), effortFor(['low', 'medium'], 'max'), effortFor([], 'max')]).toEqual(['low', 'high', 'medium', '']);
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
  it('tells a pinch from a scroll, and waits while it could be either', () => {
    expect(twoFingers(3, 3)).toBeNull();
    expect(twoFingers(20, 9)).toBe('zoom');
    expect(twoFingers(4, 12)).toBe('scroll');
    expect(twoFingers(15, 40)).toBe('scroll');
  });
});

describe('zoomed picture', () => {
  const whole = { zoom: 1, x: 0, y: 0 };
  it('shows everything at 1 and never leaves the screen', () => {
    expect(look(whole, 1, { x: 0.9, y: 0.9 })).toEqual(whole);
    const corner = look(whole, 4, { x: 1, y: 0 });
    expect(corner).toEqual({ zoom: 4, x: 0.75, y: 0 });
    expect(look(corner, 1, { x: 1, y: 0 })).toEqual(whole);
  });
  it('keeps what is under the pointer in its place while zooming', () => {
    const before = look(whole, 2, { x: 0.5, y: 0.5 });
    const after = look(before, 4, { x: 0.5, y: 0.5 });
    expect((0.5 - after.x) * 4).toBeCloseTo((0.5 - before.x) * 2);
  });
  it('stays still while the pointer is in the middle and follows it to the edge', () => {
    const view = look(whole, 2, { x: 0.5, y: 0.5 });
    expect(look(view, 2, { x: 0.55, y: 0.45 })).toEqual(view);
    const moved = look(view, 2, { x: 0.8, y: 0.5 });
    expect(moved.x).toBeGreaterThan(view.x);
    expect((0.8 - moved.x) * 2).toBeLessThanOrEqual(1);
    expect(look(view, 2, null)).toEqual(view);
  });
});

describe('live picture', () => {
  const f = (n: number) => ({ n });
  it('keeps the old picture until the new one is ready', () => {
    let l = nextFrame(NO_LAYERS as Layers<{ n: number }>, f(1));
    l = frameReady(l, 1, true);
    l = nextFrame(l, f(2));
    expect([l.shown?.n, l.coming?.n]).toEqual([1, 2]);
    expect(frameReady(l, 2, true)).toMatchObject({ shown: f(2), coming: null });
  });
  it('does not start over with every picture that comes meanwhile, and shows the newest next', () => {
    let l = [1, 2, 3].reduce((all, n) => nextFrame(all, f(n)), NO_LAYERS as Layers<{ n: number }>);
    expect(l).toEqual({ shown: null, coming: f(1), after: f(3) });
    l = frameReady(l, 1, true);
    expect(l).toEqual({ shown: f(1), coming: f(3), after: null });
    // A late word about an older picture changes nothing.
    expect(frameReady(l, 1, true)).toBe(l);
  });
  it('drops a picture that cannot be read', () => {
    const l = nextFrame(frameReady(nextFrame(NO_LAYERS as Layers<{ n: number }>, f(1)), 1, true), f(2));
    expect(frameReady(l, 2, false)).toEqual({ shown: f(1), coming: null, after: null });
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
