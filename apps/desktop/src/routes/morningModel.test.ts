import { describe, expect, it } from "vitest";
import type { EveningStep, Notice } from "@desk2/protocol";
import { noticeFixture, noticeFixtureAsked } from "@/lib/noticeFixture";
import { answersOf } from "@/lib/notices";
import { bestMeasureRounds, countOf, decisionsOf, doneOf, keepSent, measureCounts, measureDeltaPercent, measureOutcomeLabel, minutesOf, readSent, stoppedOf, wentOn, withSent, type Result, type Sent } from "./morningModel";

const many = noticeFixture("#/?notices=morning-many").rows;
const waits = (rows: Notice[]) => rows.filter((n) => n.kind !== "failed");
const notice = (over: Partial<Notice>): Notice => ({ ...many[0], ...over });

describe("the page of the morning", () => {
  it("sorts what waits by how it is answered, and never puts a consent among the ordinary ones", () => {
    const d = decisionsOf(waits(many), noticeFixtureAsked);
    expect([d.usual.map((u) => u.card.id), d.apart.map((a) => a.n.id), d.open.map((c) => c.id), d.inside.map((n) => n.id)])
      .toEqual([["q1", "q2", "q3", "q4", "q5", "q6"], ["c1", "c2"], ["o1"], ["t1"]]);
    expect(d.usual.every(({ card, pick }) => card.options[pick].rec)).toBe(true);
    expect([countOf(d), minutesOf(d, 2)]).toEqual([10, 1 + 2 + 1 + 1 + 1]);
    expect(minutesOf(decisionsOf([], noticeFixtureAsked), 0)).toBe(0);
  });

  it("leaves to the conversation what Desk cannot see whole: a terminal, a request it does not know, several questions", () => {
    const inside = (n: Notice, asked = noticeFixtureAsked) => decisionsOf([n], asked).inside.length;
    expect(inside(notice({ via: "terminal" }))).toBe(1);
    expect(inside(notice({}), () => null)).toBe(1);
    expect(inside(notice({ kind: "mockup" }))).toBe(1);
    const two = JSON.stringify({ questions: [{ question: "A?", options: ["x"] }, { question: "B?", options: ["y"] }] });
    expect(inside(notice({}), (n) => ({ id: n.request, tool: "AskUserQuestion", summary: two }))).toBe(1);
    // A question that came as a request for a consent is no "Allow".
    expect(inside(notice({ kind: "approval" }), (n) => ({ id: n.request, tool: "AskUserQuestion", summary: two }))).toBe(1);
    expect(decisionsOf([notice({ kind: "approval", via: "tool", command: "x" })], () => null).apart).toHaveLength(1);
  });

  it("answers what the safety brake holds alone, and only opens what it refused at night", () => {
    const held = notice({ kind: "approval", via: "chat", request: "r", text: "A release on GitHub: me/app v1.0" });
    const d = decisionsOf([held], () => ({ id: "r", tool: "Bash", summary: JSON.stringify({ command: "gh release create v1.0" }) }));
    expect([d.apart.length, countOf(d)]).toEqual([1, 1]);
    expect(answersOf(held)).toEqual({ allow: true, deny: true, ready: [], cut: false });
    const refused = notice({ id: "brake:1", kind: "approval", via: "terminal", request: "", text: "Not done, waits for your approval. A release on GitHub: me/app v1.0" });
    expect(decisionsOf([refused], () => null).inside).toEqual([refused]);
    expect(answersOf(refused)).toEqual({ allow: false, deny: false, ready: [], cut: false });
  });

  it("keeps what was read this morning and still stands, and drops what stood before that night", () => {
    const bad = (id: string, over: Partial<Notice>) => notice({ id, kind: "failed", part: "earlier", done: "", ...over });
    const rows = [bad("new", { part: "waiting", done: null, at: 300 }), bad("read", { stands: true, at: 200 }), bad("old", { stands: true, at: 50 }), bad("over", { at: 250 })];
    expect(stoppedOf(rows, 100).map((n) => n.id)).toEqual(["read", "new"]);
  });

  it("shows each conversation once among what has finished, with its newest result", () => {
    const r = (id: string, chat: string, at: number) => ({ id, chat, at }) as Result;
    expect(doneOf([r("1", "a", 10), r("2", "b", 20)], [notice({ id: "3", chat: "a", at: 30 }), notice({ id: "2", chat: "b", at: 20 })]).map((n) => n.id)).toEqual(["3", "2"]);
    expect(doneOf([], [])).toEqual([]);
  });

  it("gathers the steps of a conversation, without tests that stand among what has stopped", () => {
    const of = { name: "A", agent: "claude", project: "/p" };
    const steps: EveningStep[] = [
      { is: "moved", at: 1, chat: "a", from: "x", to: "y", ...of },
      { is: "said", at: 2, battery: true },
      { is: "tests", at: 3, chat: "a", root: "/p", branch: "feat", attempt: 3, tests: [], now: "tried", ...of },
    ];
    expect(wentOn(steps, []).map((w) => w.steps.map((s) => s.is))).toEqual([["moved", "tests"]]);
    const stands = notice({ kind: "failed", chat: "a", request: "/p\nfeat" });
    expect(wentOn(steps, [stands]).map((w) => w.steps.map((s) => s.is))).toEqual([["moved"]]);
  });

  it("keeps the answers of one morning over a restart, and forgets them with the next night", () => {
    const kept = new Map<string, string>();
    const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    const sent = (id: string, undone?: boolean): Sent => ({ id, chat: id, name: id, question: "?", answer: "!", ...(undone !== undefined && { undone }) });
    let batches = withSent([], true, [sent("a"), sent("b")]);
    batches = withSent(withSent(batches, false, [sent("c")]), false, [sent("d")]);
    expect(batches.map((b) => b.items.map((s) => s.id))).toEqual([["a", "b"], ["c", "d"]]);
    expect(withSent([{ all: false, items: [sent("c", true)] }], false, [sent("d")])).toHaveLength(2);
    expect(withSent(batches, true, [])).toEqual(batches);
    keepSent(100, batches, store);
    expect(readSent(100, store)).toEqual(batches);
    expect(readSent(200, store)).toEqual([]);
    store.setItem("desk2.morning.sent", "{");
    expect(readSent(100, store)).toEqual([]);
    expect(readSent(100, null)).toEqual([]);
  });

  it("summarizes nightly measured improvement reports for the morning page", () => {
    const report = {
      id: "m1",
      name: "Przyspiesz start",
      project: "/p",
      branch: "wf/noc/wspolna",
      chat: "flow:m1",
      command: "pnpm bench:startup",
      direction: "less" as const,
      unit: "ms",
      repeats: 5,
      thresholdLabel: "30 ms",
      base: 1420,
      final: 980,
      rounds: [
        { round: 1, title: "A", before: 1420, after: 1475, delta: -55, outcome: "worse" as const },
        { round: 2, title: "B", before: 1420, after: 1230, delta: 190, outcome: "kept" as const },
        { round: 3, title: "C", before: 1230, after: 1212, delta: 18, outcome: "noise" as const },
        { round: 4, title: "D", before: 1230, outcome: "tests_failed" as const },
        { round: 5, title: "E", before: 1230, outcome: "touched_measure_file" as const },
        { round: 6, title: "F", before: 1230, after: 1085, delta: 145, outcome: "kept" as const },
        { round: 7, title: "G", before: 1085, after: 980, delta: 105, outcome: "kept" as const },
      ],
    };
    expect(bestMeasureRounds(report, 2).map((r) => r.title)).toEqual(["B", "F"]);
    expect(measureCounts(report)).toEqual({ total: 7, kept: 3, rejected: 4 });
    expect(measureDeltaPercent(report)).toBeCloseTo(30.9859, 3);
    expect(measureOutcomeLabel("touched_measure_file")).toBe("agent dotknął pliku pomiaru");
  });
});
