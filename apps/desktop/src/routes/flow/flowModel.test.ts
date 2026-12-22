import type { FlowDef, FlowLink, FlowRun } from "@desk2/protocol";
import { describe, expect, it } from "vitest";
import { makeTr } from "@/i18n/tpl";
import { tplPl } from "@/i18n/tpl.pl";
import { FLOW_NOW, flowDef, flowRunning, flowSaved } from "@/lib/flowFixture";
import { CARD, allFlows, busRows, dayText, layout, layoutIn, limitOf, liveLinks, newer, nextAt, seatOf, roleStatus, rules, runOf, runTitle } from "./flowModel";

const tr = makeTr("pl");
const link = (from: string, to: string, more: Partial<FlowLink> = {}): FlowLink => ({ from, to, on: "ok", label: "", split: false, ...more });
const make = (ids: string[], links: FlowLink[], more: Partial<FlowDef> = {}): FlowDef => ({
  ...flowDef(),
  start: [ids[0]],
  roles: ids.map((id) => ({ ...flowDef().roles[0], id, name: id })),
  links,
  ...more,
});
type Drawn = ReturnType<typeof layout>;
const at = (d: Drawn, id: string) => d.nodes.find((n) => n.id === id)!;
const edge = (d: Drawn, from: string, to: string) => d.edges.find((e) => e.from === from && e.to === to)!;
const bottom = (d: Drawn) => Math.max(...d.nodes.map((n) => n.y + CARD.h));

function expectNoOverlap(d: Drawn) {
  for (const [i, a] of d.nodes.entries()) {
    expect(a.x).toBeGreaterThanOrEqual(0);
    expect(a.y).toBeGreaterThanOrEqual(0);
    expect(a.x + CARD.w).toBeLessThanOrEqual(d.w);
    expect(a.y + CARD.h).toBeLessThanOrEqual(d.h);
    for (const b of d.nodes.slice(i + 1)) {
      const apart = a.x + CARD.w <= b.x || b.x + CARD.w <= a.x || a.y + CARD.h <= b.y || b.y + CARD.h <= a.y;
      expect(apart, `${a.id} covers ${b.id}`).toBe(true);
    }
  }
  for (const e of d.edges) expect(e.d, e.key).not.toMatch(/NaN|Infinity|undefined/);
}

describe("layout", () => {
  it("puts a chain left to right", () => {
    const d = layout(make(["a", "b", "c"], [link("a", "b"), link("b", "c")]));
    expect(d.nodes.map((n) => [n.id, n.no])).toEqual([["a", 1], ["b", 2], ["c", 3]]);
    expect(at(d, "a").x).toBeLessThan(at(d, "b").x);
    expect(at(d, "b").x).toBeLessThan(at(d, "c").x);
    expect(new Set(d.nodes.map((n) => n.y)).size).toBe(1);
    expect(d.edges.every((e) => !e.back)).toBe(true);
    expectNoOverlap(d);
  });

  it("marks a back link and draws it below", () => {
    const d = layout(flowDef());
    expect(d.edges.filter((e) => e.back).map((e) => `${e.from}>${e.to}`).sort()).toEqual(["sprawdza>naprawia", "sprawdza>szuka"]);
    const [short, long] = [edge(d, "sprawdza", "naprawia"), edge(d, "sprawdza", "szuka")];
    expect(short.ly).toBeGreaterThan(bottom(d));
    // The longer loop goes under the shorter one, so their names do not cover each other.
    expect(long.ly).toBeGreaterThan(short.ly + 20);
    expect(long.ly).toBeLessThan(d.h);
    expect(short.label).toBe("nie przeszło");
  });

  it("puts parallel sessions in one column without overlap", () => {
    const d = layout(make(["a", "b", "c", "d", "e"], [link("a", "b"), link("a", "c"), link("a", "d"), link("b", "e"), link("c", "e"), link("d", "e"), link("e", "c", { on: "wroc" })]));
    expect(new Set(["b", "c", "d"].map((id) => at(d, id).x)).size).toBe(1);
    expect(at(d, "a").y).toBe(at(d, "c").y);
    expectNoOverlap(d);
  });

  it("goes around the cards when a link skips a column", () => {
    const d = layout(make(["a", "b", "c"], [link("a", "b"), link("b", "c"), link("a", "c", { on: "od-razu" })]));
    const skip = edge(d, "a", "c");
    expect(skip.back).toBe(false);
    expect(skip.ly).toBeLessThan(at(d, "b").y);
    expect(skip.ly).toBeGreaterThan(0);
    expect(skip.label).toBe("od razu");
  });

  it("gives a self loop a finite path", () => {
    const d = layout(make(["a"], [link("a", "a")]));
    expect(d.edges[0].back).toBe(true);
    expect(d.edges[0].d.length).toBeGreaterThan(20);
    expectNoOverlap(d);
  });

  it("treats every way back to a starting session as the next round", () => {
    const d = layout(make(["a", "b", "c"], [link("a", "c"), link("b", "c"), link("a", "b")], { start: ["a", "b"] }));
    expect(edge(d, "a", "b").back).toBe(true);
    expect(at(d, "a").x).toBe(at(d, "b").x);
  });

  it("keeps the last session last when the next round and a shortcut lead around it", () => {
    const d = layout(make(["plan", "a", "test", "all"], [link("plan", "a"), link("a", "test"), link("test", "a", { on: "zle" }), link("test", "all"), link("plan", "all", { on: "plan" }), link("all", "plan")]));
    expect(d.edges.filter((e) => e.back).map((e) => `${e.from}>${e.to}`).sort()).toEqual(["all>plan", "test>a"]);
    expect(at(d, "test").x).toBeLessThan(at(d, "all").x);
  });

  it("moves closer together to fit, and leaves room for the names once it has to scroll", () => {
    // What a card in a conversation has inside.
    const room = 673;
    const three = layoutIn(flowDef(), room);
    expect(three.w).toBeLessThanOrEqual(room);
    expectNoOverlap(three);
    expect(layoutIn(flowDef(), 2000).w).toBe(layout(flowDef()).w);
    expect(layoutIn(flowDef(), 0).w).toBe(layout(flowDef()).w);
    const ids = ["a", "b", "c", "d", "e"];
    const five = layoutIn(make(ids, ids.slice(1).map((to, i) => link(ids[i], to, { label: "lista błędów" }))), room);
    expect(five.w).toBeGreaterThan(room);
    for (const e of five.edges) expect(e.lw).toBeGreaterThan(80);
  });

  it("never lets 24 sessions overlap", () => {
    const ids = Array.from({ length: 24 }, (_, i) => `s${i}`);
    const every = ids.flatMap((from, i) => ids.filter((_, j) => (i * 7 + j * 3) % 11 === 0).map((to) => link(from, to)));
    const chain = ids.slice(1).map((to, i) => link(ids[i], to));
    const star = ids.slice(1).map((to) => link(ids[0], to));
    for (const links of [chain, star, [...chain, ...every], [...star, ...every]]) expectNoOverlap(layout(make(ids, links)));
  });

  it("keeps the names of the links apart", () => {
    const ids = ["a", "b", "c", "d"];
    const d = layout(make(ids, [link("a", "c", { label: "jedno" }), link("a", "d", { label: "drugie" }), link("b", "c", { label: "trzecie" }), link("b", "d", { label: "czwarte" })], { start: ["a", "b"] }));
    for (const [i, a] of d.edges.entries()) for (const b of d.edges.slice(i + 1)) expect(Math.abs(a.ly - b.ly) >= 22 || Math.abs(a.lx - b.lx) >= 60, `${a.key} ${b.key}`).toBe(true);
  });
});

describe("rules", () => {
  const text = (def: FlowDef, key: string) => rules(def, tr).find((r) => r.key === key)!.text;

  it("say what happens and never name a block", () => {
    expect(rules(flowDef(), tr).map((r) => r.key)).toEqual(["konto", "koniec", "utknie", "main"]);
    expect(text(flowDef(), "koniec")).toBe("O 6:00 albo po 2 rundach bez nowych spraw");
    expect(text({ ...flowDef(), end: { hours: 1.5, rounds: 1 } }, "koniec")).toBe("Po 1,5 godziny albo po 1 rundzie");
    expect(text({ ...flowDef(), end: {} }, "koniec")).toBe("Gdy wszystkie kroki będą zrobione");
    expect(text(flowDef(), "utknie")).toBe("Odkłada sprawę dla Ciebie i bierze następną");
    expect(text(flowDef(), "main")).toBe("Nic tam nie trafia bez Ciebie");
    for (const stuck of ["odloz", "zapytaj", "zdecyduj"] as const) {
      const all = rules({ ...flowDef(), stuck, end: { at: "7:30", hours: 8, rounds: 5, emptyRounds: 1 } }, tr).map((r) => r.text).join(" ");
      expect(all).not.toMatch(/odloz|zapytaj|zdecyduj|emptyRounds|maxTries|stuck|split|workflow_/);
    }
  });

  it("do not promise a safe main where the sessions work right in the folder", () => {
    const code = (git: boolean) => rules(flowDef(), tr, git).find((r) => r.key === "main")!;
    expect(code(true)).toMatchObject({ label: "Main", text: "Nic tam nie trafia bez Ciebie" });
    expect(code(false)).toMatchObject({ label: "Kod", text: "Sesje zmieniają pliki od razu w folderze projektu" });
  });

  it("the limit rule names who takes the work over", () => {
    const relay = [{ agent: "claude", account: "firma2" }, { agent: "codex" }];
    const with_ = (all: (typeof relay | undefined)[], more: Partial<FlowDef> = {}): FlowDef => ({ ...flowDef(), roles: flowDef().roles.map((r, i) => ({ ...r, relay: all[i] })), ...more });
    expect(text(flowDef(), "konto")).toBe("Sprawa czeka na odnowienie limitu i sama rusza dalej");
    expect(text(with_([relay, relay, relay]), "konto")).toBe("Przy 90% pracę kończy następne konto: firma2, Codex, i tak w kółko");
    expect(text(with_([relay, relay, relay], { limitAt: 80 }), "konto")).toContain("Przy 80%");
    // Every session may have its own order, or none at all.
    expect(text(with_([undefined, relay, [{ agent: "gemini" }]]), "konto")).toBe("Przy 90% pracę kończy następne konto. Naprawia: firma2, Codex. Sprawdza: Gemini. Pozostałe sesje czekają na odnowienie limitu");
  });

  it("are translated", () => {
    expect(rules(flowDef(), makeTr("en")).map((r) => r.text)).toEqual([
      "The case waits until the limit is back and goes on by itself",
      "At 6:00 or after 2 rounds without anything new",
      "Sets the case aside for you and takes the next one",
      "Nothing gets there without you",
    ]);
  });
});

describe("a run", () => {
  it("shows the status of every session", () => {
    const run = flowRunning();
    const of = (role: string) => roleStatus(run, role);
    expect(of("szuka")).toEqual({ tone: "done", text: "Gotowe" });
    expect(of("naprawia")).toEqual({ tone: "work", text: "Na żywo" });
    expect(of("sprawdza")).toEqual({ tone: "idle", text: "Czeka" });
    run.roles.naprawia.phase = "approval";
    expect(of("naprawia")).toEqual({ tone: "wait", text: "Pyta o zgodę" });
    run.roles.naprawia = { ...run.roles.naprawia, phase: "opening" };
    expect(of("naprawia")).toEqual({ tone: "work", text: "Otwiera się" });
    run.roles.naprawia = { ...run.roles.naprawia, phase: "idle", job: null };
    expect(of("naprawia")).toEqual({ tone: "idle", text: "W kolejce" });
    run.state = "done";
    expect(of("naprawia")).toEqual({ tone: "done", text: "Gotowe" });
    // A run stopped halfway did not finish anything.
    run.state = "stopped";
    expect(of("naprawia")).toEqual({ tone: "idle", text: "Zatrzymana" });
    run.roles.naprawia.done = 0;
    expect(of("naprawia")).toEqual({ tone: "idle", text: "Bez pracy" });
    expect(of("nie-ma-takiej")).toEqual({ tone: "idle", text: "Bez pracy" });
  });

  it("has a title that says how it stands", () => {
    const run = flowRunning();
    expect(runTitle(run, tr)).toBe("Na żywo, runda 3");
    expect(runTitle({ ...run, state: "paused" }, tr)).toBe("Wstrzymany");
    expect(runTitle({ ...run, state: "waiting" }, tr)).toBe("Czeka na Ciebie");
    const endedMs = new Date(2026, 11, 23, 4, 5).getTime();
    expect(runTitle({ ...run, state: "done", endedMs }, tr)).toBe("Skończony o 4:05");
    expect(runTitle({ ...run, state: "stopped", endedMs }, makeTr("en"))).toBe("Stopped at 4:05");
  });

  const wakeMs = new Date(2026, 11, 23, 3, 10).getTime();

  it("tells handing over and waiting for a limit from work", () => {
    const run = flowRunning();
    run.roles.naprawia = { ...run.roles.naprawia, phase: "handing" };
    expect(roleStatus(run, "naprawia")).toEqual({ tone: "work", text: "Przekazuje pracę" });
    expect(runTitle(run, tr)).toBe("Na żywo, runda 3");
    run.roles.naprawia = { ...run.roles.naprawia, phase: "idle", job: null, wakeMs };
    expect(roleStatus(run, "naprawia")).toEqual({ tone: "wait", text: "Czeka na limit" });
    expect(runTitle(run, tr)).toBe("Śpi do 3:10");
    // One session still works: the workflow does not sleep.
    run.roles.szuka = { ...run.roles.szuka, phase: "working" };
    expect(runTitle(run, tr)).toBe("Na żywo, runda 3");
    expect(runTitle({ ...run, state: "paused" }, tr)).toBe("Wstrzymany");
  });

  it("knows who sits at the work now and how much of the limit is gone", () => {
    const run = flowRunning();
    run.def.roles[1].relay = [{ agent: "codex", account: "firma2", model: "gpt" }];
    expect(seatOf(run.def.roles[1], run)).toMatchObject({ agent: "claude" });
    expect(limitOf(run, "naprawia", FLOW_NOW)).toBeNull();
    run.roles.naprawia = { ...run.roles.naprawia, seat: 1, account: "codex/firma2" };
    run.accounts["codex/firma2"] = { limit: { used: 91.4, resetsMs: wakeMs }, outUntilMs: 0 };
    expect(seatOf(run.def.roles[1], run)).toEqual({ agent: "codex", account: "firma2", model: "gpt" });
    expect(limitOf(run, "naprawia", FLOW_NOW)).toEqual({ name: "firma2", percent: 91, near: true });
    // Its window has ended since: the number says nothing any more.
    expect(limitOf(run, "naprawia", wakeMs + 1)).toBeNull();
    run.accounts["codex/firma2"].limit!.used = 22;
    expect(limitOf(run, "naprawia", FLOW_NOW)).toMatchObject({ percent: 22, near: false });
  });

  it("names the day of a planned start", () => {
    const at = (day: number, h: number) => new Date(2026, 11, day, h).getTime();
    expect(dayText(at(23, 23), FLOW_NOW, tr)).toBe("dziś o 23:00");
    expect(dayText(at(24, 1), at(23, 22), tr)).toBe("jutro o 1:00");
    expect(dayText(at(27, 7), FLOW_NOW, tr)).toBe("27.12 o 7:00");
    expect(nextAt("23:00", FLOW_NOW)).toBe(at(23, 23));
    expect(nextAt("02:00", FLOW_NOW)).toBe(at(24, 2));
  });

  it("lights up the link the work came by", () => {
    const run = flowRunning();
    expect([...liveLinks(run)]).toEqual(["szuka>naprawia>ok"]);
    run.jobs.find((j) => j.state === "active")!.from = [{ role: "sprawdza", result: "nie-przeszlo", text: "", items: [] }];
    expect([...liveLinks(run)]).toEqual(["sprawdza>naprawia>nie-przeszlo"]);
    expect([...liveLinks({ ...run, state: "paused" })]).toEqual([]);
  });
});

describe("which workflow and which run", () => {
  const now = flowRunning().startedMs;
  const run = (id: string, more: Partial<FlowRun>): FlowRun => ({ ...flowRunning(), id, ...more });

  it("keeps the newest snapshot of a run", () => {
    const [old, late] = [run("r", { seq: 4 }), run("r", { seq: 9 })];
    expect(newer([late, run("x", {})], old).find((r) => r.id === "r")!.seq).toBe(9);
    expect(newer([old], late)).toEqual([late]);
    expect(newer(undefined, old)).toEqual([old]);
  });

  it("shows the run that goes on, else the last one, and never one of another project", () => {
    const view = flowSaved();
    const [first, last] = [run("first", { state: "done", startedMs: now - 5 }), run("last", { state: "stopped", startedMs: now })];
    expect(runOf({ ...view, run: null }, [first, last])!.id).toBe("last");
    expect(runOf(view, [last, run("live", { startedMs: now - 9 })])!.id).toBe("live");
    expect(runOf(view, [run("live", { project: "/inny" })])).toBeUndefined();
  });

  it("puts what goes on first", () => {
    const [night, tidy] = [{ ...flowSaved(), updatedMs: 1 }, { ...flowSaved(), id: "porzadki", updatedMs: 9 }];
    expect(allFlows([tidy, night], [flowRunning()], tr).map((f) => f.id)).toEqual(["nocne-bledy", "porzadki"]);
    expect(allFlows([night, tidy], [], tr).map((f) => f.id)).toEqual(["porzadki", "nocne-bledy"]);
  });

  it("does not lose a run whose file is gone from the project", () => {
    const [orphan] = allFlows([], [flowRunning()], tr);
    expect(orphan).toMatchObject({ id: "nocne-bledy", project: flowRunning().project, projectName: "sklep", def: null, error: "nie ma już jego pliku w projekcie." });
    expect(allFlows([], [run("old", { state: "done" })], tr)).toEqual([]);
  });
});

describe("busRows", () => {
  it("lists unanswered questions first", () => {
    const run = flowRunning();
    run.questions.push({ ...run.questions[0], id: 2, answer: "Tak" }, { ...run.questions[0], id: 3 });
    const ask = (seq: number, question: number) => ({ ...run.bus[0], seq, question });
    run.bus = [ask(50, 2), ask(51, 1), ask(52, 3)];
    expect(busRows(run, "question").map((r) => [r.question?.id, r.question?.answer ?? null])).toEqual([[1, null], [3, null], [2, "Tak"]]);
  });

  it("names both sides and keeps the order of time", () => {
    const run = flowRunning();
    run.bus.push({ ...run.bus[0], seq: 60, kind: "answer", from: null, to: "naprawia", question: 1, text: "200 MB" });
    const rows = busRows(run, "all");
    // The answer stands under its question, not as a message of its own.
    expect(rows.map((r) => r.kind)).toEqual(["question", "round", "handover", "handover", "handover"]);
    expect(rows[0]).toMatchObject({ from: { name: "Naprawia", agent: "claude" }, to: null, question: { options: ["200 MB", "Bez limitu"] } });
    expect(rows[2]).toMatchObject({ from: { name: "Szuka" }, to: { name: "Naprawia" } });
    expect(rows[2].items).toHaveLength(5);
    expect(busRows(run, "handover").map((r) => r.seq)).toEqual([42, 43, 44]);
  });
});

it("every text of the workflow screens has a translation", () => {
  const files = import.meta.glob("./*.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
  const known = new Set<string>(Object.values(tplPl));
  const said = Object.entries(files)
    .filter(([name]) => !name.includes(".test."))
    .flatMap(([, source]) => [...source.matchAll(/\b(?:tr|say)\(\s*"([^"]+)"/g)].map((m) => m[1]));
  expect(said.length).toBeGreaterThan(20);
  expect(said.filter((text) => !known.has(text))).toEqual([]);
});
