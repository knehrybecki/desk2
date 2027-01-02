import { missingRequiredTests } from "@desk2/protocol";
import { baseRole, type FlowBusMsg, type FlowDef, type FlowItem, type FlowLink, type FlowQuestion, type FlowRole, type FlowRun, type FlowSeat, type FlowView } from "@desk2/protocol";
import { agentName } from "@/lib/projectView";

export type Tr = (text: string) => string;

// ── The diagram ──────────────────────────────────────────────────────────────

/** Size of a session's card on the diagram. */
export const CARD = { w: 196, h: 112 };
/** Space between two columns: with enough room, at least, and in a diagram too wide to be seen whole. */
export const GAP = { screen: 150, least: 30, scroll: 112 };
const ROW = 32;
const EDGE = 8;
/** Distance between two lines that run beside each other. */
const LANE = 30;

export interface FlowNodeBox {
  id: string;
  x: number;
  y: number;
  /** Its number, in the order the work goes. */
  no: number;
}
export interface FlowEdge {
  key: string;
  d: string;
  back: boolean;
  label: string;
  /** Middle of the label and the room it has. */
  lx: number;
  ly: number;
  lw: number;
  from: string;
  to: string;
  /** Where the line starts and ends; `turn` says which way the end points. */
  start: [number, number];
  end: [number, number];
  turn: "right" | "up";
}

export const linkKey = (l: Pick<FlowLink, "from" | "to" | "on">): string => `${l.from}>${l.to}>${l.on}`;

/** Links that lead back: to a starting session (the next round) or to one the work has already been to. */
function backLinks(def: FlowDef): Set<string> {
  // The next round leads everywhere: only the circles inside one round tell what is a way back.
  const round = def.links.filter((l) => !def.start.includes(l.to));
  /** Steps from `from` to every session the work can reach within a round. */
  const steps = (from: string[]) => {
    const far = new Map(from.map((id) => [id, 0]));
    for (const id of far.keys()) for (const l of round) if (l.from === id && !far.has(l.to)) far.set(l.to, far.get(id)! + 1);
    return far;
  };
  const far = steps(def.start);
  const reach = new Map(def.roles.map((r) => [r.id, steps([r.id])]));
  // In a circle the link that does not lead further from the start is the one that goes back.
  const isBack = (l: FlowLink) => def.start.includes(l.to) || (reach.get(l.to)?.has(l.from) && (far.get(l.to) ?? 0) <= (far.get(l.from) ?? 0));
  return new Set(def.links.filter(isBack).map(linkKey));
}

/** Sessions by column: how far each is from the start, by the longest way without going back. */
function columnsOf(def: FlowDef, ahead: FlowLink[]): string[][] {
  const memo = new Map<string, number>();
  const far = (id: string): number => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    const n = Math.max(0, ...ahead.filter((l) => l.to === id).map((l) => far(l.from) + 1));
    memo.set(id, n);
    return n;
  };
  const cols: string[][] = [];
  for (const r of def.roles) (cols[far(r.id)] ??= []).push(r.id);
  const row = new Map<string, number>();
  for (const [i, col] of cols.entries()) {
    // Next to the sessions the work comes from, so that fewer lines cross.
    const near = (id: string) => {
      const from = ahead.filter((l) => l.to === id).map((l) => row.get(l.from) ?? 0);
      return from.length ? from.reduce((a, b) => a + b, 0) / from.length : 0;
    };
    if (i > 0) col.sort((a, b) => near(a) - near(b));
    col.forEach((id, n) => row.set(id, n - (col.length - 1) / 2));
  }
  return cols;
}

/** A line along straight stretches with round corners. */
function bent(points: [number, number][], r = 16): string {
  let d = `M ${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [[ax, ay], [x, y], [bx, by]] = [points[i - 1], points[i], points[i + 1]];
    const cut = (px: number, py: number) => {
      const len = Math.hypot(px - x, py - y) || 1;
      const k = Math.min(r, len / 2) / len;
      return `${+(x + (px - x) * k).toFixed(1)} ${+(y + (py - y) * k).toFixed(1)}`;
    };
    d += ` L ${cut(ax, ay)} Q ${x} ${y} ${cut(bx, by)}`;
  }
  const [x, y] = points[points.length - 1];
  return `${d} L ${x} ${y}`;
}

const nameOf = (l: FlowLink) => l.label || (l.on === "ok" ? "" : l.on.replaceAll("-", " "));

/** Where everything goes: columns from left to right, links that skip a column above, links back below. */
export function layout(def: FlowDef, gap: number = GAP.screen): { nodes: FlowNodeBox[]; edges: FlowEdge[]; w: number; h: number } {
  const back = backLinks(def);
  const ahead = def.links.filter((l) => !back.has(linkKey(l)));
  const cols = columnsOf(def, ahead);
  const colOf = new Map(cols.flatMap((ids, c) => ids.map((id) => [id, c] as const)));
  const isLast = (id: string) => cols[colOf.get(id)!].at(-1) === id;
  const col = (id: string) => colOf.get(id)!;
  const known = def.links.filter((l) => colOf.has(l.from) && colOf.has(l.to));

  const under = known.filter((l) => back.has(linkKey(l)));
  const over = known.filter((l) => !back.has(linkKey(l)) && col(l.to) - col(l.from) > 1);
  // A line back into the first column may have to come in from its left side.
  const left = EDGE + (under.some((l) => col(l.to) === 0 && !isLast(l.to)) ? 28 : 0);
  const x = (c: number) => left + c * (CARD.w + gap);
  const tallest = Math.max(1, ...cols.map((ids) => ids.length));
  const high = tallest * CARD.h + (tallest - 1) * ROW;

  /** Shorter lines run closer to the cards, so nothing crosses that does not have to. */
  const lanes = (links: FlowLink[]) => {
    const placed: { a: number; b: number; lane: number }[] = [];
    const out = new Map<string, number>();
    const span = (l: FlowLink) => Math.abs(col(l.to) - col(l.from));
    for (const l of [...links].sort((p, q) => span(p) - span(q))) {
      const [a, b] = [col(l.from), col(l.to)].sort((p, q) => p - q);
      const lane = 1 + Math.max(-1, ...placed.filter((p) => p.a <= b && a <= p.b).map((p) => p.lane));
      placed.push({ a, b, lane });
      out.set(linkKey(l), lane);
    }
    return out;
  };
  const [below, above] = [lanes(under), lanes(over)];
  const count = (m: Map<string, number>) => (m.size ? Math.max(...m.values()) + 1 : 0);
  const top = EDGE + count(above) * LANE;

  const no = new Map([...cols.flat()].map((id, i) => [id, i + 1]));
  const nodes = cols.flatMap((ids, c) => {
    const y0 = top + (high - (ids.length * CARD.h + (ids.length - 1) * ROW)) / 2;
    return ids.map((id, i) => ({ id, x: x(c), y: y0 + i * (CARD.h + ROW), no: no.get(id)! }));
  });
  const box = new Map(nodes.map((n) => [n.id, n]));

  /** Places on the lower edge of a card: lines out on the left, lines in on the right, the shortest outermost. */
  const port = (id: string, key: string, out: boolean) => {
    const outs = under.filter((l) => l.from === id).sort((p, q) => below.get(linkKey(p))! - below.get(linkKey(q))!);
    const ins = under.filter((l) => l.to === id).sort((p, q) => below.get(linkKey(q))! - below.get(linkKey(p))!);
    const all = [...outs.map((l) => `out ${linkKey(l)}`), ...ins.map((l) => `in ${linkKey(l)}`)];
    return Math.round(box.get(id)!.x + (CARD.w * (all.indexOf(`${out ? "out" : "in"} ${key}`) + 1)) / (all.length + 1));
  };

  const labels: { x: number; y: number; w: number }[] = [];
  const width = (text: string, room: number) => Math.min(room, text.length * 6.2 + 20);
  const free = (lx: number, ly: number, w: number) => labels.every((p) => Math.abs(p.y - ly) >= 24 || Math.abs(p.x - lx) >= (p.w + w) / 2 + 4);

  const edges = known.map((l): FlowEdge => {
    const key = linkKey(l);
    const [a, b] = [box.get(l.from)!, box.get(l.to)!];
    const base = { key, label: nameOf(l), from: l.from, to: l.to };
    const isBack = back.has(key);
    if (isBack || above.has(key)) {
      const lane = (isBack ? below : above).get(key)!;
      const y = isBack ? top + high + LANE * (lane + 1) : top - LANE * (lane + 0.5);
      const down = isBack && isLast(l.from);
      const up = isBack && isLast(l.to);
      const nudge = 12 + (lane % 4) * 7;
      const ax = down ? port(l.from, key, true) : a.x + CARD.w + nudge;
      const bx = up ? port(l.to, key, false) : b.x - nudge;
      const begin: [number, number][] = down ? [[ax, a.y + CARD.h]] : [[a.x + CARD.w, a.y + CARD.h * (isBack ? 0.7 : 0.3)], [ax, a.y + CARD.h * (isBack ? 0.7 : 0.3)]];
      const finish: [number, number][] = up ? [[bx, b.y + CARD.h + 2]] : [[bx, b.y + CARD.h * (isBack ? 0.7 : 0.3)], [b.x - 2, b.y + CARD.h * (isBack ? 0.7 : 0.3)]];
      const d = bent([...begin, [ax, y], [bx, y], ...finish]);
      return { ...base, d, back: isBack, lx: (ax + bx) / 2, ly: y, lw: Math.max(90, Math.abs(ax - bx) - 44), start: begin[0], end: finish.at(-1)!, turn: up ? "up" : "right" };
    }
    // Two results that lead to the same session run beside each other.
    const twins = known.filter((x) => x.from === l.from && x.to === l.to);
    const shift = (twins.indexOf(l) - (twins.length - 1) / 2) * 26;
    const [x1, y1, x2, y2] = [a.x + CARD.w, a.y + CARD.h / 2 + shift, b.x, b.y + CARD.h / 2 + shift];
    const mid = (x1 + x2) / 2;
    const lw = gap - 26;
    const w = width(base.label, lw);
    const point = (t: number): [number, number] => {
      const [p, q] = [1 - t, t];
      return [p ** 3 * x1 + 3 * p * p * q * mid + 3 * p * q * q * mid + q ** 3 * x2, p ** 3 * y1 + 3 * p * p * q * y1 + 3 * p * q * q * y2 + q ** 3 * y2];
    };
    const spots = [0.5, 0.38, 0.62, 0.3, 0.7, 0.24, 0.76].map(point);
    const [lx, ly] = spots.find(([px, py]) => free(px, py, w)) ?? spots[0];
    if (base.label) labels.push({ x: lx, y: ly, w });
    return { ...base, d: `M ${x1} ${y1} C ${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`, back: false, lx, ly, lw, start: [x1, y1], end: [x2, y2], turn: "right" };
  });

  return { nodes, edges, w: x(Math.max(0, cols.length - 1)) + CARD.w + EDGE, h: top + high + count(below) * LANE + EDGE };
}

/** The same diagram with its columns closer together, when that makes it fit. */
export function layoutIn(def: FlowDef, room: number): ReturnType<typeof layout> {
  const wide = layout(def);
  const gaps = new Set(wide.nodes.map((n) => n.x)).size - 1;
  if (!room || wide.w <= room || gaps < 1) return wide;
  const gap = Math.floor(GAP.screen - (wide.w - room) / gaps);
  return layout(def, gap >= GAP.least ? gap : GAP.scroll);
}

// ── The rules ────────────────────────────────────────────────────────────────

export const fill = (text: string, n: string | number): string => text.replace("{n}", () => String(n));
export const clockText = (at: string) => at.replace(/^0(?=\d)/, "");

/** How the owner knows an account: by its name, else by the agent. */
const seatName = (s: FlowSeat): string => s.account || agentName(s.agent);
export const relayNames = (role: FlowRole): string => (role.relay ?? []).map(seatName).join(", ");

/** Who finishes the work when an account runs out. */
function relayText(def: FlowDef, tr: Tr): string {
  const all = def.roles.filter((r) => r.relay?.length);
  if (!all.length) return tr("Sprawa czeka na odnowienie limitu i sama rusza dalej");
  const takes = fill(tr("Przy {n}% pracę kończy następne konto"), def.limitAt ?? 90);
  if (all.length === def.roles.length && new Set(all.map(relayNames)).size === 1) return `${takes}: ${relayNames(all[0])}${tr(", i tak w kółko")}`;
  return [takes, ...all.map((r) => `${r.name}: ${relayNames(r)}`), ...(all.length < def.roles.length ? [tr("Pozostałe sesje czekają na odnowienie limitu")] : [])].join(". ");
}

/** What Desk will do with this workflow, in the owner's words. `git`: the sessions work in copies of the code. */
export function rules(def: FlowDef, tr: Tr, git = true): { key: "konto" | "koniec" | "utknie" | "main" | "pomiar"; label: string; text: string }[] {
  const { at, hours, rounds, emptyRounds } = def.end;
  const ends = [
    at && fill(tr("o {n}"), clockText(at)),
    hours && fill(hours === 1 ? tr("po {n} godzinie") : Number.isInteger(hours) ? tr("po {n} godzinach") : tr("po {n} godziny"), String(hours).replace(".", tr(","))),
    rounds && fill(rounds === 1 ? tr("po {n} rundzie") : tr("po {n} rundach"), rounds),
    emptyRounds && fill(emptyRounds === 1 ? tr("po {n} rundzie bez nowych spraw") : tr("po {n} rundach bez nowych spraw"), emptyRounds),
  ].filter(Boolean);
  const end = ends.join(tr(" albo ")) || tr("gdy wszystkie kroki będą zrobione");
  const stuck = {
    odloz: tr("Odkłada sprawę dla Ciebie i bierze następną"),
    zapytaj: tr("Wysyła Ci powiadomienie i bierze następną sprawę"),
    zdecyduj: tr("Raz decyduje sama, potem odkłada sprawę dla Ciebie"),
  }[def.stuck];
  const m = def.measure;
  const measureRow = m ? [{
    key: "pomiar" as const,
    label: tr("Pomiar Deska"),
    text: `${m.command} · ${m.direction === "less" ? tr("mniej lepiej") : tr("więcej lepiej")} · ${tr("próg")} ${m.minImprovement.value}${m.minImprovement.kind === "percent" ? "%" : m.unit ? ` ${m.unit}` : ""} · ${tr("mediana z")} ${m.repeats ?? 5}`,
  }] : [];
  return [
    ...measureRow,
    { key: "konto", label: tr("Limit konta"), text: relayText(def, tr) },
    { key: "koniec", label: tr("Koniec"), text: end[0].toUpperCase() + end.slice(1) },
    { key: "utknie", label: tr("Gdy sesja utknie"), text: stuck },
    git
      ? { key: "main", label: "Main", text: tr("Nic tam nie trafia bez Ciebie") }
      : { key: "main", label: tr("Kod"), text: tr("Sesje zmieniają pliki od razu w folderze projektu") },
  ];
}

// ── A run ────────────────────────────────────────────────────────────────────

export type Tone = "work" | "wait" | "idle" | "done";

export const isOver = (run: FlowRun): boolean => run.state === "done" || run.state === "stopped";

/** Classes of the badge and of its dot. */
export const RUN_LOOK: Record<FlowRun["state"], [string, string]> = {
  running: ["badge--accent", "dot--accent is-work"],
  paused: ["badge--amber", "dot--amber"],
  waiting: ["badge--amber", "dot--amber is-ask"],
  done: ["badge--emerald", "dot--emerald"],
  stopped: ["", ""],
};

export function runLook(run: FlowRun): [string, string] {
  return run.state === "done" && missingRequiredTests(run) ? ["", ""] : RUN_LOOK[run.state];
}

/** `text` is a Polish literal: pass it through `tr`. */
export function roleStatus(run: FlowRun, role: string): { tone: Tone; text: string } {
  const say = (text: string) => text;
  const r = run.roles[role];
  if (!r) return { tone: "idle", text: say("Bez pracy") };
  if (isOver(run) && !r.done) return { tone: "idle", text: say("Bez pracy") };
  if (run.state === "stopped") return { tone: "idle", text: say("Zatrzymana") };
  if (run.state === "done") return { tone: "done", text: say("Gotowe") };
  if (r.phase === "approval") return { tone: "wait", text: say("Pyta o zgodę") };
  if (r.phase === "opening") return { tone: "work", text: say("Otwiera się") };
  if (r.phase === "sending") return { tone: "work", text: say("Dostaje zadanie") };
  if (r.phase === "working") return { tone: "work", text: say("Na żywo") };
  if (r.phase === "handing") return { tone: "work", text: say("Przekazuje pracę") };
  if (r.wakeMs) return { tone: "wait", text: say("Czeka na limit") };
  if (run.jobs.some((j) => j.role === role && j.state === "queued")) return { tone: "idle", text: say("W kolejce") };
  // A starting session is through with its part once it has handed the round in.
  if (r.done > 0 && run.def.start.includes(role)) return { tone: "done", text: say("Gotowe") };
  return { tone: "idle", text: say("Czeka") };
}

export const clock = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** The next time the clock shows `at` ("23:00"). */
export function nextAt(at: string, now: number): number {
  const [h, m] = at.split(":").map(Number);
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** `dziś o 23:00`, `jutro o 1:00`, `27.12 o 7:00`. */
export function dayText(ms: number, now: number, tr: Tr): string {
  const [day, today] = [new Date(ms), new Date(now)];
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const time = clock(ms);
  if (day.toDateString() === today.toDateString()) return fill(tr("dziś o {n}"), time);
  if (day.toDateString() === tomorrow.toDateString()) return fill(tr("jutro o {n}"), time);
  return `${day.getDate()}.${day.getMonth() + 1} ${fill(tr("o {n}"), time)}`;
}

/** The agent and the account that do the work of a session now. */
export function seatOf(role: FlowRole, run?: FlowRun): FlowSeat {
  const { agent, account, model } = role;
  return role.relay?.[(run?.roles[role.id]?.seat ?? 0) - 1] ?? { agent, account, model };
}

/** How much of the limit of that account is gone; null when Desk does not know it. */
export function limitOf(run: FlowRun, id: string, now: number): { name: string; percent: number; near: boolean } | null {
  const role = run.def.roles.find((r) => r.id === id);
  const limit = run.accounts[run.roles[id]?.account ?? ""]?.limit;
  if (!role || !limit || limit.resetsMs <= now) return null;
  return { name: seatName(seatOf(role, run)), percent: Math.min(100, Math.round(limit.used)), near: limit.used >= (run.def.limitAt ?? 90) };
}

export function runTitle(run: FlowRun, tr: Tr): string {
  const roles = Object.values(run.roles);
  const wakes = roles.flatMap((r) => r.wakeMs ?? []);
  switch (run.state) {
    case "running":
      if (wakes.length && roles.every((r) => r.phase === "idle")) return fill(tr("Śpi do {n}"), clock(Math.min(...wakes)));
      return run.round > 0 ? fill(tr("Na żywo, runda {n}"), run.round) : tr("Na żywo");
    case "paused":
      return tr("Wstrzymany");
    case "waiting":
      return tr("Czeka na Ciebie");
    case "done":
      if (missingRequiredTests(run)) return tr("Bez wyniku testów");
      return fill(tr("Skończony o {n}"), clock(run.endedMs ?? run.startedMs));
    case "stopped":
      return fill(tr("Zatrzymany o {n}"), clock(run.endedMs ?? run.startedMs));
  }
}

/** Links the work now being done came by. */
export function liveLinks(run: FlowRun): Set<string> {
  if (run.state !== "running") return new Set();
  return new Set(run.jobs.filter((j) => j.state === "active").flatMap((j) => j.from.map((h) => linkKey({ from: h.role, to: j.role, on: h.result }))));
}

export interface BusSide {
  id: string;
  name: string;
  agent: string;
}
export interface BusRow {
  seq: number;
  at: number;
  kind: FlowBusMsg["kind"];
  /** `null`: the owner, or Desk itself in notes. */
  from: BusSide | null;
  to: BusSide | null;
  text: string;
  items: string[];
  question: FlowQuestion | null;
}

export function busRows(run: FlowRun, filter: "all" | "handover" | "question"): BusRow[] {
  const side = (id: string | null): BusSide | null => {
    if (!id) return null;
    const role = run.def.roles.find((r) => r.id === id);
    return { id, name: role?.name ?? id, agent: role?.agent ?? "" };
  };
  const rows = run.bus
    // The owner's answer is shown under its question.
    .filter((m) => !(m.kind === "answer" && m.question != null) && (filter === "all" || m.kind === filter))
    .map((m) => ({ seq: m.seq, at: m.at, kind: m.kind, from: side(m.from), to: side(m.to), text: m.text, items: m.items, question: run.questions.find((q) => q.id === m.question) ?? null }));
  if (filter !== "question") return rows;
  const answered = (r: BusRow) => Number(r.question?.answer != null);
  return rows.sort((a, b) => answered(a) - answered(b) || a.seq - b.seq);
}

export const openQuestions = (run: FlowRun): FlowQuestion[] => run.questions.filter((q) => q.answer == null);

/** The cases of the current round, or of the last one that found anything. */
export function roundItems(run: FlowRun): { round: number; items: FlowItem[] } {
  const round = Math.max(0, ...run.items.map((i) => i.round));
  return { round, items: run.items.filter((i) => i.round === round) };
}

/** `text` is a Polish literal: pass it through `tr`. */
export function itemStatus(run: FlowRun, item: FlowItem): { tone: Tone; text: string } {
  const say = (text: string) => text;
  if (item.state === "done") return { tone: "done", text: say("Zrobiona") };
  const jobs = run.jobs.filter((j) => j.item === item.id);
  if (item.state === "aside") {
    const asked = openQuestions(run).some((q) => jobs.some((j) => j.id === q.job));
    return { tone: "wait", text: asked ? say("Czeka na Ciebie") : say("Odłożona") };
  }
  if (isOver(run)) return { tone: "idle", text: say("Niezrobiona") };
  if (jobs.some((j) => j.state === "active" || j.state === "split" || j.state === "saving")) return { tone: "work", text: say("Na żywo") };
  return { tone: "idle", text: say("W kolejce") };
}

/** What a session has in hand, in a few words. */
export function doing(run: FlowRun, role: string, tr: Tr): string {
  const r = run.roles[role];
  const job = r?.job != null && !isOver(run) ? run.jobs.find((j) => j.id === r.job) : undefined;
  if (job) return run.items.find((i) => i.id === job.item)?.title ?? fill(tr("Runda {n}"), job.round);
  const queued = isOver(run) ? 0 : run.jobs.filter((j) => j.role === role && j.state === "queued").length;
  if (queued > 0) return fill(tr("czekają sprawy: {n}"), queued);
  return r && r.done > 0 ? fill(tr("oddane wyniki: {n}"), r.done) : tr("jeszcze nic nie dostała");
}

/** `pracuje od 6 min`, or how the session stands when it does not work. */
export function workingFor(run: FlowRun, role: string, now: number, tr: Tr): string {
  const status = roleStatus(run, role);
  const minutes = Math.floor((now - (run.roles[role]?.sinceMs ?? now)) / 60_000);
  if (status.tone !== "work" || run.roles[role].phase !== "working") return tr(status.text).toLowerCase();
  if (minutes < 1) return tr("pracuje od chwili");
  return minutes < 60 ? fill(tr("pracuje od {n} min"), minutes) : fill(tr("pracuje od {n} godz."), Math.floor(minutes / 60));
}

/** The session worth looking at first: one that works, else one that waits for the owner. */
export function roleToShow(run: FlowRun | undefined, def: FlowDef): string {
  const by = (tone: Tone) => run && def.roles.find((r) => roleStatus(run, r.id).tone === tone);
  return (by("work") ?? by("wait") ?? def.roles[0])?.id ?? "";
}

/** Snapshots may come out of order: the one with the higher `seq` stays. */
export function newer(runs: FlowRun[] | undefined, run: FlowRun): FlowRun[] {
  const rest = (runs ?? []).filter((r) => r.id !== run.id);
  const known = runs?.find((r) => r.id === run.id);
  return [...rest, known && known.seq > run.seq ? known : run];
}

export const flowKey = (f: { project: string; id: string }): string => `${f.project}\n${f.id}`;

export function runOf(view: FlowView, runs: FlowRun[]): FlowRun | undefined {
  const own = runs.filter((r) => r.flowId === view.id && r.project === view.project);
  return own.find((r) => !isOver(r)) ?? own.find((r) => r.id === view.run) ?? own.sort((a, b) => b.startedMs - a.startedMs)[0];
}

/** The sessions that runs opened, by slug: how each is called, the project it works for, and whether it waits for approval. */
export const flowSessions = (runs: FlowRun[]): Map<string, { title: string; project: string; waiting?: boolean }> =>
  new Map(
    runs.flatMap((run) => {
      const live = !isOver(run);
      // A role that works on parts has a session for each of them, `role~number`; a finished one is known by its slug only.
      const entries: [string, string | null, boolean][] = [
        ...Object.entries(run.sessions ?? {}).map(([slug, s]): [string, string | null, boolean] => [s.role, slug, false]),
        ...Object.entries(run.roles).map(([key, r]): [string, string | null, boolean] => [
          key,
          r.slug,
          live && (r.phase === "approval" || (r.phase === "opening" && r.turn === "approval")),
        ]),
      ];
      return entries.flatMap(([key, slug, waiting]) => {
        const role = run.def.roles.find((r) => r.id === baseRole(key));
        return slug && role ? [[slug, { title: `${role.name} · ${run.name}`, project: run.project, ...(waiting ? { waiting: true } : {}) }] as const] : [];
      });
    }),
  );

/** What goes on now comes first, also when its file is gone from the project; then the one changed last. */
export function allFlows(flows: FlowView[], runs: FlowRun[], tr: Tr): FlowView[] {
  const known = new Set(flows.map(flowKey));
  const going = runs.filter((r) => !isOver(r));
  const lost = going
    .filter((r) => !known.has(flowKey({ project: r.project, id: r.flowId })))
    .map((r): FlowView => ({
      project: r.project,
      projectName: r.project.split(/[\\/]/).filter(Boolean).pop() ?? r.project,
      id: r.flowId,
      def: null,
      hash: "",
      author: null,
      updatedMs: r.startedMs,
      git: r.git,
      warnings: [],
      error: tr("nie ma już jego pliku w projekcie."),
      run: r.id,
      plan: null,
    }));
  const active = (f: FlowView) => Number(going.some((r) => r.flowId === f.id && r.project === f.project));
  return [...flows, ...lost].sort((a, b) => active(b) - active(a) || b.updatedMs - a.updatedMs);
}
