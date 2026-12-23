import { describe, expect, it } from "vitest";
import type { SessionState } from "@desk2/protocol";
import { AttentionTracker, attentionCards, buildAnswers, detailTooLong, parseQuestions, type AttentionThread } from "./attention";
import type { ProgramStatus } from "./programStatus";

const thread = (over: Partial<AttentionThread> = {}): AttentionThread => ({ id: "tile:a", tile: "a", title: "Agent A", pending: null, failed: null, ...over });
const hook = (slug: string, state: SessionState["state"]): SessionState => ({ slug, state, event: "", ts: 1, message: null, sessionId: null });
const prog = (status: ProgramStatus["status"], kind?: string): ProgramStatus => ({ status, report: { state: "blocked", ...(kind ? { kind } : {}) }, ts: 1 });
const titles = (slug: string) => `Sesja ${slug}`;

describe("agent needs you cards", () => {
  it("makes a permission card that answers the agent", () => {
    const cards = attentionCards({ threads: [thread({ pending: { id: "p1", tool: "Bash", text: "ls -la" } })], states: [], programs: {}, titleOf: titles });
    expect(cards).toEqual([expect.objectContaining({ id: "perm:tile:a:p1", kind: "permission", slug: "a", threadId: "tile:a", requestId: "p1", detail: "ls -la" })]);
  });
  it("tells a question from a permission", () => {
    const [c] = attentionCards({ threads: [thread({ pending: { id: "q", tool: "AskUserQuestion", text: "Which db?" } })], states: [], programs: {}, titleOf: titles });
    expect(c.kind).toBe("question");
  });
  it("makes a card for a failed command", () => {
    const [c] = attentionCards({ threads: [thread({ failed: { id: "t9", command: "pnpm test", output: "1 failed" } })], states: [], programs: {}, titleOf: titles });
    expect(c).toMatchObject({ id: "fail:tile:a:t9", kind: "failed", detail: "pnpm test" });
  });
  it("covers terminal sessions that wait, by hook or by program report, once per session", () => {
    const cards = attentionCards({
      threads: [],
      states: [hook("x", "waiting"), hook("y", "working"), hook("z", "idle")],
      programs: { z: prog("waiting", "question"), x: prog("waiting") },
      titleOf: titles,
    });
    expect(cards.map((c) => [c.slug, c.kind])).toEqual([["x", "waiting"], ["z", "question"]]);
  });
  it("does not repeat a session whose chat already shows a permission card", () => {
    const cards = attentionCards({ threads: [thread({ pending: { id: "p", tool: "Edit", text: "f" } })], states: [hook("a", "waiting")], programs: {}, titleOf: titles });
    expect(cards.map((c) => c.kind)).toEqual(["permission"]);
  });
});

describe("attention tracker", () => {
  const base = { threads: [thread({ pending: { id: "p1", tool: "Bash", text: "a" } }), thread({ id: "tile:b", tile: "b", pending: { id: "p2", tool: "Bash", text: "b" } })], states: [], programs: {}, titleOf: titles };
  it("orders by how long a card has waited and jumps to the oldest", () => {
    const t = new AttentionTracker();
    t.update(attentionCards({ ...base, threads: [base.threads[1]] }), 100);
    const cards = t.update(attentionCards(base), 200);
    expect(cards.map((c) => c.slug)).toEqual(["b", "a"]);
    expect(t.longest()?.slug).toBe("b");
  });
  it("keeps the first-seen time across updates and forgets cards that went away", () => {
    const t = new AttentionTracker();
    t.update(attentionCards(base), 100);
    expect(t.update(attentionCards(base), 500).every((c) => c.since === 100)).toBe(true);
    expect(t.update([], 600)).toEqual([]);
    expect(t.longest()).toBeNull();
  });
  it("an opened session asks again only after it has stopped waiting", () => {
    const t = new AttentionTracker();
    const waits = attentionCards({ threads: [], states: [hook("a", "waiting")], programs: {}, titleOf: titles });
    t.open(t.update(waits, 1)[0]);
    expect(t.longest()).toBeNull();
    expect(t.update(waits, 2)).toEqual([]);
    expect(t.update([], 3)).toEqual([]);
    expect(t.update(waits, 4)).toHaveLength(1);
  });
  it("opening a chat does not lose its request", () => {
    const t = new AttentionTracker();
    t.open(t.update(attentionCards(base), 1)[0]);
    expect(t.update(attentionCards(base), 2)).toHaveLength(2);
  });
  it("a dismissed failure stays gone", () => {
    const t = new AttentionTracker();
    const failed = attentionCards({ threads: [thread({ failed: { id: "t", command: "x", output: "" } })], states: [], programs: {}, titleOf: titles });
    expect(t.update(failed, 1)).toHaveLength(1);
    t.dismiss(failed[0].id);
    expect(t.update(failed, 2)).toEqual([]);
  });
});

describe("question cards", () => {
  const raw = JSON.stringify({ questions: [
    { question: "Which db?", header: "DB", multiSelect: false, options: [{ label: "pg", description: "x" }, { label: "sqlite" }] },
    { question: "Which flags?", multiSelect: true, options: [{ label: "a" }, { label: "b" }] },
  ] });
  it("lists the questions with their options from the tool input", () => {
    expect(parseQuestions(raw)).toEqual([
      { question: "Which db?", header: "DB", options: ["pg", "sqlite"], details: ["x", ""], multi: false },
      { question: "Which flags?", header: "", options: ["a", "b"], details: ["", ""], multi: true },
    ]);
    expect(parseQuestions("not json")).toEqual([]);
    expect(parseQuestions('{"a":1}')).toEqual([]);
  });
  it("a question card carries them", () => {
    const [c] = attentionCards({ threads: [thread({ pending: { id: "q", tool: "AskUserQuestion", text: "t", raw } })], states: [], programs: {}, titleOf: titles });
    expect(c.kind).toBe("question");
    expect(c.questions).toHaveLength(2);
  });
  it("builds answers from chosen options and typed text, without the skipped ones, null while there is none", () => {
    const qs = parseQuestions(raw);
    expect(buildAnswers(qs, { "Which db?": [] }, { "Which flags?": " " })).toBeNull();
    expect(buildAnswers(qs, { "Which db?": ["sqlite"] }, {})).toEqual({ "Which db?": "sqlite" });
    expect(buildAnswers(qs, { "Which db?": ["sqlite"], "Which flags?": ["a", "b"] }, {})).toEqual({ "Which db?": "sqlite", "Which flags?": "a, b" });
    expect(buildAnswers(qs, {}, { "Which db?": " mysql ", "Which flags?": "none" })).toEqual({ "Which db?": "mysql", "Which flags?": "none" });
  });
  it("a question without options takes a typed answer", () => {
    const qs = parseQuestions(JSON.stringify({ questions: [{ question: "Name?" }] }));
    expect(buildAnswers(qs, {}, { "Name?": "Ada" })).toEqual({ "Name?": "Ada" });
  });
});

describe("long approval detail", () => {
  it("is cut when over 400 characters or 6 lines, never for a short command", () => {
    expect(detailTooLong("ls -la")).toBe(false);
    expect(detailTooLong("x".repeat(400))).toBe(false);
    expect(detailTooLong("x".repeat(401))).toBe(true);
    expect(detailTooLong(["a", "b", "c", "d", "e", "f"].join("\n"))).toBe(false);
    expect(detailTooLong(["a", "b", "c", "d", "e", "f", "g"].join("\n"))).toBe(true);
  });
});
