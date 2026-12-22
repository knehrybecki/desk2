import type { FlowBusMsg, FlowDef, FlowDraftEvent, FlowJob, FlowRole, FlowRoleRun, FlowRun, FlowView } from "@desk2/protocol";
import { assertBrowserPreview } from "./runtime";

/**
 * Browser stand-in for the `flow` module of the app: one workflow in the middle of its night, so the screen can be
 * looked at without Tauri. Also the sample data of the tests. Not used inside Tauri.
 */
const PROJECT = "/Users/demo/projects/sklep";
/** 2:41 in the night, local time. */
export const FLOW_NOW = new Date(2026, 11, 23, 2, 41).getTime();
const min = (n: number) => FLOW_NOW - n * 60_000;

const role = (id: string, name: string, agent: string, access: FlowRole["access"], task: string): FlowRole => ({ id, name, agent, access, task, copy: "wspolna" });

export const flowDef = (): FlowDef => ({
  version: 1,
  id: "nocne-bledy",
  name: "Nocne szukanie błędów",
  goal: "Znaleźć błędy w koszyku i naprawić je do rana",
  start: ["szuka"],
  roles: [
    role("szuka", "Szuka", "codex", "czyta", "Przejrzyj koszyk i testy, spisz błędy od najgroźniejszego."),
    role("naprawia", "Naprawia", "claude", "zmienia", "Napraw podany błąd i dopisz do niego test."),
    role("sprawdza", "Sprawdza", "codex", "czyta", "Uruchom testy i przejrzyj poprawkę."),
  ],
  links: [
    { from: "szuka", to: "naprawia", on: "ok", label: "lista błędów", split: false },
    { from: "naprawia", to: "sprawdza", on: "ok", label: "poprawka", split: false },
    { from: "sprawdza", to: "naprawia", on: "nie-przeszlo", label: "nie przeszło", split: false },
    { from: "sprawdza", to: "szuka", on: "ok", label: "następna runda", split: false },
  ],
  end: { at: "06:00", emptyRounds: 2 },
  stuck: "odloz",
  main: "czeka-na-wlasciciela",
  maxSessions: 3,
  maxTries: 3,
  assumptions: ["Koniec po dwóch pustych rundach dodałem sam, żeby sesje nie zużywały limitu na darmo."],
});

const at = (slug: string, more: Partial<FlowRoleRun>): FlowRoleRun => ({ slug, copy: "wspolna", phase: "idle", turn: "idle", job: null, sinceMs: min(30), done: 0, notes: [], seat: 0, account: "", wakeMs: null, ...more });
const msg = (seq: number, ago: number, kind: FlowBusMsg["kind"], from: string | null, to: string | null, text: string, more: Partial<FlowBusMsg> = {}): FlowBusMsg => ({
  seq,
  at: min(ago),
  kind,
  from,
  to,
  text,
  result: null,
  items: [],
  question: null,
  ...more,
});
const job = (id: number, item: number, state: FlowJob["state"], more: Partial<FlowJob> = {}): FlowJob => ({
  id,
  role: "naprawia",
  state,
  round: 3,
  item,
  parent: null,
  from: [{ role: "szuka", result: "ok", text: "", items: [] }],
  branches: [],
  ...more,
});

export function flowRunning(): FlowRun {
  const titles = ["Podwójny rabat po wznowieniu", "Koszyk ginie po zamknięciu okna", "Kursor skacze przy wklejaniu kodu", "Puste zdjęcie dużego produktu", "Zły licznik sztuk w menu"];
  return {
    id: "run-1",
    flowId: "nocne-bledy",
    name: "Nocne szukanie błędów",
    project: PROJECT,
    hash: "h1",
    def: flowDef(),
    state: "running",
    reason: "",
    startedMs: min(221),
    endedMs: null,
    endAtMs: new Date(2026, 11, 23, 6, 0).getTime(),
    round: 3,
    emptyRounds: 0,
    roles: {
      szuka: at("sklep-codex", { done: 3, sinceMs: min(36) }),
      naprawia: at("sklep-claude", { phase: "working", turn: "working", job: 23, done: 11, sinceMs: min(6) }),
      sprawdza: at("sklep-codex-2", { done: 11, sinceMs: min(7) }),
    },
    jobs: [job(21, 11, "done"), job(22, 12, "done"), job(23, 13, "active"), job(24, 14, "queued"), job(25, 15, "queued"), job(17, 9, "aside", { round: 2 })],
    items: [
      { id: 9, title: "Limit pamięci podglądu zdjęć", detail: "", state: "aside", round: 2, commit: null },
      ...titles.map((title, i) => ({ id: 11 + i, title, detail: "", state: i < 2 ? ("done" as const) : ("new" as const), round: 3, commit: i < 2 ? `c${i}` : null })),
    ],
    copies: { wspolna: { path: `${PROJECT}-worktrees/nocne-bledy-wspolna`, branch: "desk/nocne-bledy/wspolna", heldBy: 23, commits: 10 } },
    bus: [
      msg(40, 53, "question", "naprawia", null, "Jaki limit pamięci ma mieć podgląd zdjęć? Widzę dwa sensowne wyjścia, więc nie zgaduję.", { question: 1 }),
      msg(41, 37, "round", null, null, "Runda 3"),
      msg(42, 36, "handover", "szuka", "naprawia", "Pięć nowych błędów, od najgroźniejszego.", { result: "ok", items: titles }),
      msg(43, 10, "handover", "naprawia", "sprawdza", "Koszyk nie ginie już po zamknięciu okna, jest na to test.", { result: "ok" }),
      msg(44, 7, "handover", "sprawdza", "szuka", "Poprawka przeszła, testy zielone.", { result: "ok" }),
    ],
    questions: [{ id: 1, job: 17, role: "naprawia", slug: "sklep-claude", text: "Jaki limit pamięci ma mieć podgląd zdjęć? Widzę dwa sensowne wyjścia, więc nie zgaduję.", options: ["200 MB", "Bez limitu"], askedMs: min(53), answer: null }],
    accounts: {},
    seq: 44,
    git: true,
  };
}

export const flowSaved = (): FlowView => ({
  project: PROJECT,
  projectName: "sklep",
  id: "nocne-bledy",
  def: flowDef(),
  hash: "h1",
  author: "sklep-claude-3",
  updatedMs: min(230),
  git: true,
  warnings: [],
  error: null,
  run: "run-1",
  plan: null,
});

// ── The commands ─────────────────────────────────────────────────────────────

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const flows: FlowView[] = [flowSaved()];
const runs = new Map<string, FlowRun>([["run-1", flowRunning()]]);
const listeners = new Set<(run: FlowRun) => void>();
const planners = new Set<() => void>();

function change(id: string, edit: (run: FlowRun) => void) {
  assertBrowserPreview();
  const run = runs.get(id);
  if (!run) throw "Nie ma takiego przebiegu.";
  edit(run);
  run.seq += 1;
  listeners.forEach((l) => l(clone(run)));
}
const note = (run: FlowRun, kind: FlowBusMsg["kind"], text: string, to: string | null = null) =>
  run.bus.push(msg((run.bus.at(-1)?.seq ?? 0) + 1, 0, kind, null, to, text, { at: Date.now() }));

export const flowFixture = {
  list: async (): Promise<FlowView[]> => (assertBrowserPreview(), clone(flows)),
  runs: async (): Promise<FlowRun[]> => (assertBrowserPreview(), clone([...runs.values()])),
  start: async (id: string): Promise<string> => {
    assertBrowserPreview();
    const saved = flows.find((f) => f.id === id);
    if (!saved?.def) throw "Nie ma takiego workflow.";
    const run: FlowRun = { ...flowRunning(), id: `run-${runs.size + 1}`, startedMs: Date.now() };
    runs.set(run.id, run);
    saved.run = run.id;
    listeners.forEach((l) => l(clone(run)));
    return run.id;
  },
  pause: async (id: string) => change(id, (r) => ((r.state = "paused"), note(r, "note", "Wstrzymane. Trwające tury się dokończą."))),
  resume: async (id: string) => change(id, (r) => ((r.state = "running"), note(r, "note", "Wznowione."))),
  stop: async (id: string) => change(id, (r) => ((r.state = "stopped"), (r.reason = "Zatrzymane przez Ciebie."), (r.endedMs = Date.now()))),
  say: async (id: string, to: string | null, text: string) => change(id, (r) => void note(r, "owner", text, to)),
  answer: async (id: string, question: number, text: string) =>
    change(id, (r) => {
      const q = r.questions.find((x) => x.id === question);
      if (q) q.answer = text;
      note(r, "answer", text, q?.role ?? null);
    }),
  peek: async (role: string): Promise<string> => {
    assertBrowserPreview();
    return role === "naprawia" ? "$ pnpm test koszyk.test.ts\n\n 3 z 4 przechodzą, poprawiam ostatni" : "› Czekam na następną sprawę.";
  },
  onRun: async (cb: (run: FlowRun) => void) => {
    assertBrowserPreview();
    const own = (run: FlowRun) => cb(run);
    listeners.add(own);
    return () => void listeners.delete(own);
  },
  plan: async (id: string, set: { at: string; daily: boolean } | null) => {
    assertBrowserPreview();
    const saved = flows.find((f) => f.id === id);
    if (!saved) throw "Nie ma takiego workflow.";
    const next = new Date();
    if (set) next.setHours(...(set.at.split(":").map(Number) as [number, number]), 0, 0);
    if (next.getTime() <= Date.now()) next.setDate(next.getDate() + 1);
    saved.plan = set && { ...set, nextMs: next.getTime(), stale: false, why: null };
    planners.forEach((l) => l());
  },
  onPlan: async (cb: () => void) => {
    assertBrowserPreview();
    const own = () => cb();
    planners.add(own);
    return () => void planners.delete(own);
  },
  onDraft: async (_cb: (e: FlowDraftEvent) => void) => (assertBrowserPreview(), () => {}),
};
