// The made-up computers of the mockup. The first one answers with ../telefon-2/computer.ts, the others with the short lists here.
import * as one from '../telefon-2/computer';
import { fleet } from './fleet';

export { emit, asked } from '../telefon-2/computer';
export const state: any = one.state;
const MIN = 60_000, start = Date.now(), sec = (min: number) => Math.floor((start - min * MIN) / 1000);
const text = (value: string) => ({ kind: 'text', text: value });
const project = (name: string, color: string) => ({ path: `/demo/${name}`, name, color, group: null });

function other(id: string) {
  const main = id === 'pc';
  const A = project(main ? 'magazyn' : 'notatki', '#7FA7C9'), B = project(main ? 'faktury' : 'zdjecia', '#C99A7F');
  const session = (slug: string, agent: string, p: typeof A, title: string, s: string, ago: number, more = {}) => ({ slug, agent, path: p.path, instance: 0, state: s, title, said: '', project: p, branch: 'main', uses: agent === 'codex' ? 'GPT-6.3-Astra' : 'Opus 5.6', lastActiveTs: sec(ago), ...more });
  const code = 'pnpm import:stany --zapisz';
  const ask = { id: 'pc-ask', title: 'Uruchomić polecenie?', text: code, cut: false, always: null, questions: [] };
  let sessions: any[] = main ? [
    session('stany', 'claude', A, 'Import stanów magazynu', 'waiting', 3, { said: 'Plik jest sprawdzony. Chcę zapisać stany.', ask }),
    session('raport', 'codex', B, 'Raport miesięczny', 'working', 1, { said: 'Liczę sumy.' }),
    session('kopia', 'claude', A, 'Kopia zapasowa bazy', 'idle', 70, { said: 'Kopia gotowa.' }),
  ] : [session('lista', 'claude', A, 'Porządki w notatkach', id === 'mini' ? 'working' : 'idle', 40)];
  const chats: any = {};
  const chat = (slug: string) => (chats[slug] ??= {
    rev: `${slug}-1`, state: sessions.find((s) => s.slug === slug)?.state ?? 'idle', agent: 'claude', title: null, found: true, cut: false, model: 'claude-opus-5-6', effort: 'high', permission: 'ask', window: true, queue: [], context: 21, pending: slug === 'stany' ? ask : null,
    turns: [{ user: slug === 'stany' ? 'Wczytaj stany magazynu z pliku od dostawcy.' : 'Zrób to, co wczoraj.', started: start - 6 * MIN, ended: slug === 'stany' ? 0 : start - 4 * MIN, files: [], blocks: [text(slug === 'stany' ? 'Sprawdziłem plik: 412 pozycji, bez błędów. Chcę zapisać stany w bazie.' : 'Gotowe.')] }],
  });
  const answered = (allow: boolean) => {
    const c = chat('stany');
    chats.stany = { ...c, rev: 'stany-2', pending: null, state: allow ? 'working' : 'idle', turns: [{ ...c.turns[0], blocks: [...c.turns[0].blocks, allow ? { kind: 'step', name: 'Bash', detail: code, command: true, state: 'running' } : text('Dobrze, niczego nie zapisuję.')], ended: allow ? 0 : Date.now() }] };
    sessions = sessions.map((s) => (s.slug === 'stany' ? { ...s, ask: undefined, state: allow ? 'working' : 'idle' } : s));
  };
  fleet.onAnswer(id, answered);
  return (a: any): unknown => {
    switch (a.kind) {
      case 'computer': return { name: fleet.get(id)?.name, os: fleet.get(id)?.os, locked: false, screenLocked: false, battery: null, celsius: null, awake: true, evening: { night: null, lid: false, lidAsks: false }, seesScreen: false, controls: false, network: [], rights: fleet.get(id)?.rights };
      case 'overview': return { sessions, places: [A, B].map((p) => ({ ...p, branches: [{ name: 'main', main: true }] })), permission: 'ask', accounts: true };
      case 'chat': { const c = chat(a.slug); return a.after === c.rev ? { rev: c.rev, same: true, state: c.state } : c; }
      case 'answer': answered(a.allow); fleet.settled(id); return {};
      case 'say': { const c = chat(a.slug); chats[a.slug] = { ...c, rev: `${Date.now()}`, state: 'working', turns: [...c.turns, { user: a.text, started: Date.now(), ended: 0, blocks: [], files: [] }] }; return {}; }
      case 'inbox': return { locked: false, dots: [], muted: [], off: [], rows: [] };
      case 'talks': return { talks: main ? [{ id: 'talk:cennik', title: 'Pytania do nowego cennika', agent: 'claude', at: start - 50 * MIN, state: 'idle', said: 'Trzy rzeczy do sprawdzenia przed drukiem.', project: '', canDelete: true }] : [] };
      case 'bots': return { dot: null, bots: [] };
      case 'swarms': return { runs: [], plans: [] };
      case 'mockups': return { mockups: [] };
      case 'choices': return { projects: [A, B].map((p) => ({ path: p.path, name: p.name, git: true, active: 1, account: 'claude-1' })), agents: [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }] };
      case 'usage': case 'models': case 'chatAccount': return undefined;
      default: return {};
    }
  };
}
const others: Record<string, ReturnType<typeof other>> = {};
const handles: string[] = [''];
fleet.onAnswer('demo', (allow) => { void one.iroh.request(1, JSON.stringify({ type: 'do', action: { kind: 'answer', slug: 'koszyk', allow } })); });

/** The first computer with one thing to decide, so that a second one is seen too. */
function calmer(kind: string, data: any) {
  if (kind === 'computer') return { ...data, name: fleet.get('demo')?.name ?? data.name, rights: fleet.get('demo')?.rights ?? data.rights };
  const few = state.quietMac ? ['koszyk', 'kolory'] : ['kolory'];
  if (kind === 'overview') return { ...data, sessions: data.sessions.map((s: any) => (few.includes(s.slug) ? { ...s, state: 'idle', ask: undefined } : s)) };
  if (kind === 'inbox') return { ...data, rows: data.rows.filter((r: any) => !few.includes(r.chat)) };
  return data;
}

export const iroh = {
  ...one.iroh,
  connect: async (_secret: string, node: string) => {
    if (state.offline || !fleet.isOn(node)) throw new Error('connect failed');
    return handles.push(node) - 1;
  },
  request: async (handle: number, raw: string) => {
    const node = handles[handle];
    if (state.offline || !fleet.isOn(node)) throw new Error('connection closed');
    const r = JSON.parse(raw);
    if (r.type === 'do' && ['say', 'answer'].includes(r.action.kind)) ((window as any).__sent ??= []).push([node, r.action.kind, r.action.slug, r.action.text ?? r.action.allow]);
    if (node === 'demo' && r.action?.kind === 'answer' && r.action.slug === 'koszyk') setTimeout(() => fleet.settled('demo'));
    if (node !== 'demo' && r.type === 'do') {
      const data = (others[node] ??= other(node))(r.action);
      if (data !== undefined) return JSON.stringify({ type: 'done', data });
    }
    // The app pairs for real: the code is good, and from now on this computer answers.
    if (r.type === 'connect') { fleet.join(node); return JSON.stringify({ type: 'paired' }); }
    if (r.type === 'keepRights') fleet.keepRights(node, r.rights);
    const got = JSON.parse(await one.iroh.request(1, raw));
    return JSON.stringify(node === 'demo' && r.type === 'do' && got.data ? { ...got, data: calmer(r.action.kind, got.data) } : got);
  },
};
