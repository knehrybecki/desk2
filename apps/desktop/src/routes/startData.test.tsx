import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Bot, BotRun, SessionState } from "@desk2/protocol";
import type { SesModel } from "./sessionsModel";
import { botsToday, buildStartSnapshot, emptyStartInput, limitsOf, workRows } from "./startModel";
import { agoText, called, durationText, headline, summary, whenText } from "./startText";
import { NativeStartContent } from "./start";
import { keepSince, workSince } from "@/lib/workSince";
import type { Thread } from "@/lib/chatStore";
import type { MessageKey } from "@/i18n";
import { translate } from "@/i18n";
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/state/prefs", () => ({
  useT: () => (key: MessageKey, vars?: Record<string, string | number>) => translate("pl", key, vars),
  usePrefs: () => ({ lang: "pl" }), getPrefs: () => ({}), setPrefs: vi.fn(),
}));
afterEach(() => vi.unstubAllGlobals());

const pl = (text: string) => text;
const MIN = 60_000;
const NOON = new Date(2026, 11, 24, 12, 0).getTime();

describe("real Start data", () => {
  it("uses current sessions, projects, limits and saved tasks", () => {
    const input = emptyStartInput();
    input.projects = [{ path: "/fixture/project", name: "Synthetic workspace", lastActiveMs: 1, isGit: true, worktreeOf: null, claudeSessions: 1 }];
    input.sessions = [{ slug: "s1", path: "/fixture/project", agent: "claude", instance: 0 }];
    input.states = [{ slug: "s1", state: "working", event: "tool", ts: 20, message: "Reading fixture", sessionId: "c1" }];
    input.tasks = [{ id: "t1", title: "Real task from backend", notes: "", status: "todo", createdBy: "claude", projectPath: "/fixture/project", createdMs: 2 }];
    input.usage = [{ accountId: "account-1", agent: "claude", windows: [{ label: "5h", usedPercent: 37, resetsAt: 100 }] }];
    const snapshot = buildStartSnapshot(input);
    expect(snapshot.projects[0]).toMatchObject({ name: "Synthetic workspace", state: "working", sessions: 1, detail: "Reading fixture" });
    expect(snapshot.limits).toEqual([{ id: "account-1", agent: "claude", name: "account-1", label: "5h", left: 63, resetsAt: 100 }]);
    expect(snapshot.tasks[0].title).toBe("Real task from backend");
    expect(snapshot.runs).toEqual([]);
  });
  it("drops states of terminated sessions and never invents measured history", () => {
    const input = emptyStartInput();
    input.states = [{ slug: "old", state: "waiting", event: "", ts: 1, message: "old", sessionId: null }];
    input.usage = [{ accountId: "a", agent: "claude", windows: [] }];
    expect(buildStartSnapshot(input)).toMatchObject({ projects: [], limits: [], tasks: [], bots: [], runs: [], totalSessions: 0 });
  });
  it("puts the account that runs out first at the top, with its tightest window", () => {
    const list = limitsOf([
      { accountId: "a", agent: "claude", windows: [{ label: "5h", usedPercent: 10, resetsAt: 1 }, { label: "7d", usedPercent: 29.4, resetsAt: 2 }] },
      { accountId: "b", agent: "codex", windows: [{ label: "7d", usedPercent: 104, resetsAt: 3 }] },
      { accountId: "c", agent: "gemini", windows: [] },
    ], []);
    expect(list.map((l) => [l.id, l.label, l.left, l.other])).toEqual([["b", "7d", 0, undefined], ["a", "7d", 71, { label: "5h", left: 90 }]]);
  });
  it("shows the last run of today of every bot, what went wrong first", () => {
    const bots = ["a", "b", "c"].map((id) => ({ id, name: id }) as Bot);
    const run = (botId: string, status: BotRun["status"], ago: number) => ({ id: `${botId}${ago}`, botId, status, startedMs: NOON - ago * MIN, summary: "" }) as BotRun;
    const list = botsToday(bots, [run("a", "failed", 300), run("a", "ok", 10), run("b", "failed", 200), run("c", "ok", 24 * 60)], NOON);
    expect(list.map((x) => [x.bot.id, x.run.status])).toEqual([["b", "failed"], ["a", "ok"]]);
  });
  it("lists who works, the longest first and the helpers last", () => {
    const s = (slug: string, status: string, parent?: string, more?: Partial<{ openWork: boolean; thinking: boolean }>) => ({ slug, status, parent, agent: "claude", title: slug, projId: "p", ...more });
    const model = { projects: [{ id: "p", name: "sklep" }], sessions: [s("a", "working"), s("b", "working", undefined, { thinking: true }), s("h", "working", "a"), s("w", "waiting"), s("lone", "working", "w", { openWork: true })] } as unknown as SesModel;
    const rows = workRows(model, new Map([["a", 500], ["b", 100], ["h", 10], ["lone", 300]]), 1000);
    expect(rows.map((r) => [r.slug, r.helper, r.helpers, r.state])).toEqual([["b", false, 0, "thinking"], ["lone", false, 0, "background"], ["a", false, 1, "working"], ["h", true, 0, "working"]]);
    expect(rows[0]).toMatchObject({ place: "sklep", since: 100 });
    expect(workRows(null, new Map(), 1)).toEqual([]);
  });
  it("counts work from its start, not from the last tool", () => {
    const at = (state: SessionState["state"], ts: number): SessionState => ({ slug: "s", state, event: "", ts, message: "", sessionId: null });
    const first = keepSince(at("idle", 5), at("working", 10));
    const later = keepSince(first, at("working", 90));
    expect(later).toMatchObject({ ts: 90, since: 10 });
    expect(keepSince(later, at("idle", 95)).since).toBeUndefined();
    const thread = (tile: string, busy: boolean) => ({ meta: { tile }, chat: { busy, turns: [{ role: "user", at: 7000 }, { role: "agent", at: 8000 }] } }) as unknown as Thread;
    expect([...workSince([later], [thread("chat", true), thread("still", false)])]).toEqual([["s", 10_000], ["chat", 7000]]);
  });
});

describe("the words of Start", () => {
  it("says time and numbers the way Polish does", () => {
    expect([1, 3, 12, 22, 118].map((m) => durationText(m * MIN, pl))).toEqual(["1 min", "3 minuty", "12 minut", "22 minuty", "1 h 58 min"]);
    expect([0, 1, 25, 180, 26 * 60, 72 * 60].map((m) => agoText(m * MIN, pl))).toEqual(["przed chwilą", "1 minutę temu", "25 minut temu", "3 godziny temu", "wczoraj", "3 dni temu"]);
    expect(headline(2, 1, pl)).toBe("2 sprawy czekają na Ciebie");
    expect(headline(0, 5, pl)).toBe("5 prac stanęło");
    expect(headline(0, 0, pl)).toBeNull();
    expect(summary(4, 1, 3, pl)).toBe("4 sesje pracują, 1 praca stanęła, 3 prace są skończone.");
    expect([called("Ola", "nic nie czeka"), called(" ", "nic nie czeka")]).toEqual(["Ola, nic nie czeka", "Nic nie czeka"]);
  });
  it("names the day a limit renews", () => {
    const at = (day: number) => new Date(2026, 11, day, 10, 5).getTime();
    expect([24, 25, 28, 31].map((d) => whenText(at(d), NOON, pl))).toEqual(["dzisiaj o 10:05", "jutro o 10:05", "w poniedziałek o 10:05", "31.12 o 10:05"]);
  });
});

describe("Start without a window", () => {
  it("renders native backend values with no browser fixture text", () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    const input = emptyStartInput();
    input.projects = [{ path: "/fixture", name: "Actual project record", lastActiveMs: 1, isGit: true, worktreeOf: null, claudeSessions: 0 }];
    input.tasks = [{ id: "t1", title: "Saved plan item", notes: "", status: "todo", createdBy: "codex", projectPath: "/fixture", createdMs: 2 }];
    const html = renderToStaticMarkup(<NativeStartContent onNewProject={vi.fn()} snapshot={buildStartSnapshot(input)} />);
    expect(html).toContain("Saved plan item");
    expect(html).toContain("Nic na Ciebie nie czeka</h1>");
    expect(html).not.toMatch(/acme-crm|shop-frontend|Adam|oauth-fix|21:38|74%|4,20/);
    expect(html).toContain("desk-landing");
  });
  it("opens the bar over the system where there is one, with the keys the person has", () => {
    const html = (bar?: { keys: string; open: () => void }) => renderToStaticMarkup(<NativeStartContent onNewProject={vi.fn()} bar={bar} />);
    expect(html({ keys: "⌘⌥J", open: vi.fn() })).toMatch(/title="[^"]+ \(⌘⌥J\)"[^>]*>.*<span>Pasek Desk<\/span><\/button>/);
    expect(html({ keys: "", open: vi.fn() })).toContain("<span>Pasek Desk</span></button>");
    expect(html()).not.toContain("Pasek Desk");
  });
});
