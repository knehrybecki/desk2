// Which computers the phone of the mockup knows. Only for the drawing: the real app would keep them in its keychain.
export type Os = 'macos' | 'windows' | 'linux';
const ALL = { sessions: true, approvals: true, screen: true, power: true, unlock: false, files: true };
export interface Pc { id: string; name: string; os: Os; on: boolean; seen?: string; works: number; waits: any[]; rights: any }
const S = (window as any).__scene;
export const EN = () => (window as any).__lang === 'en';
(window as any).__lang = S.kept?.['desk2.locale'] ?? 'pl';
const en = EN(), say = (pl: string, eng: string) => (en ? eng : pl);
const ASK = { id: 'pc:stany', kind: 'approval', slug: 'stany', request: 'pc-ask', window: true, title: 'Import stanów magazynu', text: 'Uruchomić polecenie?', code: 'pnpm import:stany --zapisz', whole: true, place: say('magazyn, gałąź main', 'magazyn, branch main'), pc: 'pc' };
const ASK_MAC = { ...ASK, id: 'demo:koszyk', slug: 'koszyk', request: 'ask-1', title: 'Koszyk na telefonie', code: 'npm run deploy:preview', place: say('kwiaciarnia, gałąź main', 'kwiaciarnia, branch main'), pc: 'demo' };
const PCS: Record<string, Pc> = {
  demo: { id: 'demo', name: say('Mac w biurze', 'Office Mac'), os: 'macos', on: true, works: 2, waits: [ASK_MAC], rights: ALL },
  pc: { id: 'pc', name: say('Windows w domu', 'Home Windows'), os: 'windows', on: true, works: 1, waits: [ASK], rights: { ...ALL, screen: false, power: false } },
  laptop: { id: 'laptop', name: say('Laptop w salonie', 'Living room laptop'), os: 'windows', on: false, seen: say('wczoraj o 18:20', 'yesterday at 18:20'), works: 0, waits: [], rights: ALL },
  linux: { id: 'linux', name: say('Linux do testów', 'Test Linux'), os: 'linux', on: true, works: 0, waits: [], rights: ALL },
  mini: { id: 'mini', name: say('Mac mini w warsztacie na pierwszym piętrze', 'Mac mini in the workshop on the first floor'), os: 'macos', on: true, works: 1, waits: [], rights: ALL },
};
const SETS: Record<string, string[]> = { one: ['demo'], two: ['demo', 'pc'], five: ['demo', 'pc', 'mini', 'linux', 'laptop'] };

type Start = { fleet?: string; at?: string; off?: string[]; quiet?: boolean; sheet?: string; chips?: boolean; ring?: boolean; strip?: boolean };
const first: Start = S.state ?? {};
let list = SETS[first.fleet ?? 'one'].map((id) => ({ ...PCS[id], ...(first.off?.includes(id) && { on: false, seen: say('dziś o 9:12', 'today at 9:12') }), ...(first.quiet && id !== 'demo' && { waits: [] }) }));
let at = first.at ?? 'demo';
let sheet = first.sheet ?? '';
let wish: { k: 'access' } | { k: 'session'; slug: string } | null = null;
let notice: { text: string; id: number } | null = null;
let shut = false, version = 0;
const watch = new Set<() => void>();
const tell = () => { version += 1; watch.forEach((run) => run()); };
const settlers: Record<string, (allow: boolean) => void> = {};
const patch = (id: string, more: Partial<Pc>) => { list = list.map((p) => (p.id === id ? { ...p, ...more } : p)); tell(); };

export const fleet = {
  subscribe: (run: () => void) => { watch.add(run); return () => void watch.delete(run); }, version: () => version,
  chips: !!first.chips, ring: !!first.ring,
  all: () => list, at: () => at, get: (id: string) => list.find((p) => p.id === id) ?? PCS[id], many: () => list.length > 1,
  /** While it is being paired the phone does not know it yet. */
  isOn: (id: string) => (list.find((p) => p.id === id) ?? PCS[id])?.on ? !first.off?.includes(id) : false,
  join: (id: string) => { if (!list.some((p) => p.id === id)) list = [...list, { ...PCS[id], waits: [] }]; },
  noneOn: () => list.length > 1 && (!!(S.state?.offline) || list.every((p) => !p.on)),
  sheet: () => sheet, show: (next: string) => { sheet = next; tell(); },
  go: (id: string, then: typeof wish = null) => { sheet = ''; wish = then; at = id; tell(); },
  take: () => { const got = wish; wish = null; return got; },
  add: () => { list = [...list, { ...PCS.pc, waits: [] }]; at = 'pc'; notice = { text: say('Połączono: Windows w domu', 'Connected: Home Windows'), id: Date.now() }; tell(); },
  remove: (id: string) => { const gone = list.find((p) => p.id === id); list = list.filter((p) => p.id !== id); sheet = ''; if (at === id) at = list[0]?.id ?? ''; notice = { text: say(`Rozłączono: ${gone?.name}`, `Disconnected: ${gone?.name}`), id: Date.now() }; tell(); },
  rename: (id: string, name: string) => patch(id, { name }),
  keepRights: (id: string, rights: any) => patch(id, { rights }),
  onAnswer: (id: string, run: (allow: boolean) => void) => { settlers[id] = run; },
  settled: (id: string) => { sheet = ''; if (fleet.get(id)?.waits.length) patch(id, { waits: [] }); else tell(); },
  notice: () => notice,
  foreign: (wait: any) => !!wait.pc && wait.pc !== at,
  answer: (wait: any, allow: boolean) => { (window as any).__sentTo = wait.pc; settlers[wait.pc]?.(allow); if (!settlers[wait.pc]) early[wait.pc] = allow; fleet.settled(wait.pc); },
  elsewhere: () => (S.state?.offline ? [] : list.filter((p) => p.id !== at && p.on).flatMap((p) => p.waits)),
  worksElsewhere: () => (S.state?.offline ? 0 : list.filter((p) => p.id !== at && p.on).reduce((n, p) => n + p.works, 0)),
  /** One list for all computers: the one on the screen first. */
  merge: (mine: any[]) => (list.length < 2 ? mine : [...mine.map((x) => ({ ...x, pc: at })), ...fleet.elsewhere()]),
  nameNow: () => list.find((p) => p.id === at)?.name, prefix: () => (list.length > 1 ? fleet.nameNow() : ''),
  where: (place: string) => [fleet.prefix(), place].filter(Boolean).join(', ') || undefined,
  strip: () => !shut && list.length > 1, closeStrip: () => { shut = true; tell(); },
  addText: (was: string) => (list.length && at ? `${was} ${say(`${fleet.nameNow()} zostaje połączony.`, `${fleet.nameNow()} stays connected.`)}` : was),
};
/** Answered before that computer was opened here. */
const early: Record<string, boolean> = {};
const plain = fleet.onAnswer;
fleet.onAnswer = (id, run) => { plain(id, run); if (id in early) run(early[id]); };
