import { describe, expect, it } from "vitest";
import type { Account, Bot, BotRun, FlowView, Notice } from "@desk2/protocol";
import type { PermissionDetails } from "@/lib/chatModel";
import type { WorkRow } from "./startModel";
import { cardOf, limitCards, limitEnds, nextHour, nightStarts, picksOf, requestText, shownCards, type Card } from "./startQuestions";

const NOW = new Date(2027, 0, 10, 22).getTime();
const at = (hour: number, day = 11) => new Date(2027, 0, day, hour).getTime();
const notice = (over: Partial<Notice> = {}): Notice => ({
  id: "n", chat: "s", kind: "question", name: "Koszyk", project: "/p", agent: "claude", child: false, at: 100, text: "Pytanie?", command: "", answers: [], request: "r",
  via: "chat", cut: false, fresh: true, done: null, part: "waiting", card: true, muted: false, ...over,
});
const question = (options: (string | { label: string; description: string })[], over: Record<string, unknown> = {}, more: unknown[] = []): PermissionDetails =>
  ({ id: "r", tool: "AskUserQuestion", summary: JSON.stringify({ questions: [{ question: "Jaki kolor?", options, ...over }, ...more] }) });
const card = (n: Notice, asked: PermissionDetails | null = null) => cardOf(n, () => asked);

describe("which requests the window can answer", () => {
  it("shows the answers of an agent with what it recommends", () => {
    expect(card(notice(), question([{ label: "Zielony (zalecane)", description: "Pasuje." }, "Czerwony"]))).toMatchObject({
      kind: "question", consent: false, text: "Jaki kolor?", options: [{ text: "Zielony (zalecane)", name: "Zielony", rec: true, detail: "Pasuje." }, { text: "Czerwony", rec: false }],
    });
  });
  it("takes a question that goes outside for a consent, whatever its notice says", () => {
    expect(card(notice(), question(["Tak", "Nie"], { question: "Opublikować stronę?" }))).toMatchObject({ consent: true });
    expect(card(notice(), question([{ label: "Tak", description: "Wyśle maile do klientów." }, "Nie"]))).toMatchObject({ consent: true });
    expect(card(notice({ kind: "approval" }), question(["Tak"], { header: "Zgoda" }))).toMatchObject({ kind: "question", consent: true });
  });
  it("leaves to the conversation what cannot be answered with one press", () => {
    const more = { question: "Który font?", options: ["A", "B"] };
    expect(card(notice(), question(["A", "B"], {}, [more]))).toBeNull();
    expect(card(notice(), question(["A", "B"], { multiSelect: true }))).toBeNull();
    expect(card(notice(), question([]))).toBeNull();
    expect(card(notice(), null), "not this request any more").toBeNull();
    expect(card(notice({ via: "terminal" }), question(["A"]))).toBeNull();
    expect(card(notice({ kind: "failed" }), question(["A"]))).toBeNull();
    expect(card(notice({ part: "earlier" }), question(["A"]))).toBeNull();
  });
  it("shows a command whole, and says when it is not all here", () => {
    const long = "x ".repeat(3000);
    const n = notice({ kind: "approval", command: "x x", cut: true });
    expect(card(n, { id: "r", tool: "Bash", summary: long })).toMatchObject({ kind: "approval", command: long, whole: true });
    expect(card(notice({ kind: "approval", via: "tool", command: "x" }))).toMatchObject({ whole: true });
    expect(card(notice({ kind: "approval", via: "tool", command: "x", cut: true }))).toMatchObject({ whole: false });
  });
});

describe("the content of a request", () => {
  it("is the command as it is, then every other field by its name", () => {
    expect(requestText('{"command":"cd app\\npnpm test","description":"Testy","timeout":5000}')).toBe("cd app\npnpm test\ndescription: Testy\ntimeout: 5000");
    expect(requestText('{"file_path":"/p/a.txt","edits":[{"old":"a"}]}')).toBe('file_path: /p/a.txt\nedits: [{"old":"a"}]');
    expect(requestText("pnpm test")).toBe("pnpm test");
    expect(requestText("{}")).toBe("{}");
  });
  it("writes out signs that would hide or turn a part of it", () => {
    expect(requestText(JSON.stringify({ command: "ls \u202e\u200b\r# x" }))).toBe("ls \\u{202e}\\u{200b}\\u{d}# x");
  });
});

describe("which of them are shown", () => {
  const q = (id: string, since: number, consent = false): Card => ({ kind: "question", id, at: since, n: notice({ id }), text: id, consent, options: [{ text: "A (zalecane)", name: "A", rec: true, detail: "" }, { text: "B", name: "B", rec: false, detail: "" }] });
  const limit: Card = { kind: "limit", id: "limit:a", at: 9999, from: "a", to: { id: "b", left: 70 }, out: { at: at(2), renews: at(5) }, slugs: ["s"] };
  const ids = (cards: Card[]) => cards.map((c) => c.id);

  it("puts consents first, then a limit, then what has waited longest, three at most", () => {
    const all = [q("new", 90), q("old", 10), limit, q("yes", 95, true), q("mid", 50)];
    expect(ids(shownCards(all, []))).toEqual(["yes", "limit:a", "old"]);
    expect(ids(shownCards(all.slice(0, 2), []))).toEqual(["old", "new"]);
    expect(shownCards([], [])).toEqual([]);
  });
  it("does not push away a question that is being read", () => {
    const before = ["old", "mid", "new"];
    const all = [q("new", 90), q("old", 10), q("mid", 50), q("yes", 95, true)];
    expect(ids(shownCards(all, before))).toEqual(before);
    expect(ids(shownCards(all.filter((c) => c.id !== "mid"), before))).toEqual(["yes", "old", "new"]);
  });
  it("takes the recommended answer of ordinary questions alone", () => {
    const two: Card = { ...(q("two", 1) as Extract<Card, { kind: "question" }>), options: [{ text: "A", name: "A", rec: true, detail: "" }, { text: "B", name: "B", rec: true, detail: "" }] };
    const none: Card = { ...(q("none", 1) as Extract<Card, { kind: "question" }>), options: [{ text: "A", name: "A", rec: false, detail: "" }] };
    const command: Card = { kind: "approval", id: "cmd", at: 1, n: notice(), text: "", command: "ls", whole: true };
    expect(picksOf([q("plain", 1), q("yes", 1, true), limit, two, none, command])).toEqual({ plain: "0" });
  });
});

describe("an account that runs out this night", () => {
  const account = (id: string, over: Partial<Account> = {}): Account => ({ id, agent: "claude", name: id, dir: "", builtin: false, isDefault: false, ...over });
  const work = (slug: string, on: string): WorkRow => ({ slug, agent: "claude", title: slug, place: "", since: 1, helper: false, helpers: 0, account: on });
  const samples = (accountId: string, renews = at(5)) => [[120, 20], [60, 40], [0, 60]].map(([ago, usedPercent]) => ({ accountId, agent: "claude", label: "5h", recordedAt: NOW / 1000 - ago * 60, usedPercent, resetsAt: renews / 1000 }));
  const base = {
    work: [work("s1", "a"), work("s2", "a"), work("s3", "b")], accounts: [account("a"), account("b"), account("x", { agent: "codex" })],
    limits: [{ id: "a", left: 40 }, { id: "b", left: 71 }], samples: samples("a"), moves: [], auto: false, now: NOW, until: at(7),
  };

  it("asks about its sessions, with the other account and both hours", () => {
    const ends = limitEnds(base);
    expect(ends).toEqual([{ from: "a", out: { at: at(24, 10), renews: at(5) }, slugs: ["s1", "s2"], then: { is: "ask", to: { id: "b", left: 71 } } }]);
    expect(limitCards(ends)).toMatchObject([{ id: "limit:a", from: "a", to: { id: "b" } }]);
  });
  it("does not ask when it lasts until the end, or nobody works on it", () => {
    expect(limitEnds({ ...base, until: at(23, 10) })).toEqual([]);
    expect(limitEnds({ ...base, work: [work("s3", "b")] })).toEqual([]);
    expect(limitEnds({ ...base, samples: base.samples.slice(1) })).toEqual([]);
  });
  it("only says so when Desk goes over by itself, it was agreed to or there is no other account", () => {
    const then = (over: Partial<typeof base>) => limitEnds({ ...base, ...over }).map((e) => e.then.is);
    expect(then({ auto: true })).toEqual(["auto"]);
    expect(then({ moves: [{ from: "a", to: "b" }] as never })).toEqual(["agreed"]);
    expect(then({ limits: [{ id: "a", left: 40 }] })).toEqual(["none"]);
    expect(then({ limits: [{ id: "a", left: 40 }], auto: true })).toEqual(["none"]);
    expect(limitEnds({ ...base, work: [work("c", "x")], samples: samples("x") }).map((e) => e.then.is)).toEqual(["none"]);
    expect(limitCards(limitEnds({ ...base, auto: true }))).toEqual([]);
  });
  it("offers no account that runs out this night too", () => {
    expect(limitEnds({ ...base, samples: [...samples("a"), ...samples("b")] }).map((e) => e.then.is)).toEqual(["none", "none"]);
  });
});

describe("what starts by itself this night", () => {
  const bot = (id: string, cron: string, over: Partial<Bot> = {}) => ({ id, name: id, paused: false, triggers: [{ kind: "schedule", cron }], ...over }) as Bot;
  const flow = (id: string, nextMs: number | null, stale = false) => ({ project: "/p", id, def: { name: id }, plan: { at: "", daily: true, nextMs, stale, why: null } }) as unknown as FlowView;

  it("is in the order of the hours, until the silence ends", () => {
    const bots = [bot("late", "0 9 * * *"), bot("three", "0 3 * * *"), bot("off", "0 2 * * *", { paused: true }), bot("push", "", { triggers: [{ kind: "gitPr" }] }), bot("now", "0 4 * * *")];
    const runs = [{ botId: "now", status: "running" } as BotRun];
    expect(nightStarts(bots, runs, [flow("one", at(1)), flow("old", at(1), true), flow("never", null), flow("day", at(12))], NOW, at(7)).map((s) => [s.name, new Date(s.at).getHours()])).toEqual([["one", 1], ["three", 3]]);
    expect(nightStarts([bot("late", "0 9 * * *")], [], [], NOW, at(10))).toHaveLength(1);
  });
  it("counts to the same hour as the silence", () => {
    expect(nextHour(7, NOW)).toBe(at(7));
    expect(nextHour(7, at(1))).toBe(at(7));
    expect(nextHour(7, at(7))).toBe(at(7, 12));
  });
});
