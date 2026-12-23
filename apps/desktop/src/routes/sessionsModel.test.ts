import { describe, expect, it } from "vitest";
import type { ProgramStatus } from "@/lib/programStatus";
import type { Account, Layout, Project, SessionInfo, SessionState } from "@desk2/protocol";
import { vi } from "vitest";
import { flowRunning } from "@/lib/flowFixture";
import { flowSessions } from "./flow/flowModel";
import {
  ageText,
  answerFrameApproval,
  branchRows, buildSesModel,
  claudeCacheCountdown,
  frameApproval,
  nestSessions,
  pickPreviewFile,
  pickRoleNodeId,
  resolveProjectRoleAccess,
  rootPathOf,
  worktreeBranchInput,
  worktreePathPreview,
} from "./sessionsModel";

const proj = (path: string, over: Partial<Project> = {}): Project => ({ path, name: path.split("/").pop()!, lastActiveMs: 0, isGit: true, worktreeOf: null, claudeSessions: 0, ...over });
const sess = (slug: string, path: string, agent = "claude", instance = 0): SessionInfo => ({ slug, path, agent, instance });
const layout = { lanes: [[], []], autostart: ["/p/crm"], colors: {}, titles: {} } as unknown as Layout;
const state = (slug: string, s: SessionState["state"], ts: number): SessionState => ({ slug, state: s, event: "", ts, message: null, sessionId: null });

describe("sessions model", () => {
  const projects = [proj("/p/crm"), proj("/p/crm-wt", { worktreeOf: "/p/crm" }), proj("/p/shop")];
  const now = 1_000_000;

  it("keeps a session on an external disk in its project, also while the disk is away", () => {
    const path = "/Volumes/agents/crm-worktrees/session/_/x";
    const disks = [{ id: "A", name: "agents", mount: "/Volumes/agents", present: false, was: [], folders: { "/p/crm": "/Volumes/agents/crm-worktrees" } }];
    const m = buildSesModel({ projects, sessions: [sess("a", path)], hidden: [], states: [], branches: new Map(), layout, now, disks });
    expect(m.sessions.map((s) => s.projId)).toEqual(["/p/crm"]);
    expect(worktreePathPreview("/p/crm", "auth-fix", "/Volumes/agents/crm-worktrees")).toBe("/Volumes/agents/crm-worktrees/session/_/auth-fix");
  });

  it("groups worktree sessions under their repository", () => {
    expect(rootPathOf("/p/crm-wt", projects)).toBe("/p/crm");
    const m = buildSesModel({
      projects, sessions: [sess("a", "/p/crm"), sess("b", "/p/crm-wt", "codex")], hidden: [], states: [state("a", "working", now / 1000 - 90)],
      branches: new Map([["/p/crm", "main"], ["/p/crm-wt", "wt/x"]]), layout, now,
    });
    const crm = m.projects.find((p) => p.path === "/p/crm")!;
    expect(crm.worktrees.map((w) => [w.branch, w.main])).toEqual([["main", true], ["wt/x", false]]);
    expect(crm.inGrid).toBe(true);
    expect(crm.auto).toBe(true);
    expect(m.sessions.map((s) => [s.id, s.projId, s.status])).toEqual([["a", "/p/crm", "working"], ["b", "/p/crm", "idle"]]);
    expect(m.sessions[0].elapsed).toBe(90);
  });

  it("puts delegated sessions under the one that gave the work", () => {
    const rows = (own: { id: string; parent?: string }[], all = own) => nestSessions(own, all).map((r) => [r.entry.id, r.depth]);
    const lead = { id: "lead" }, other = { id: "other" }, a = { id: "a", parent: "lead" }, a1 = { id: "a1", parent: "a" };
    expect(rows([a, other, lead, a1])).toEqual([["other", 0], ["lead", 0], ["a", 1], ["a1", 2]]);
    // A child in another worktree follows its parent and is not listed a second time.
    expect(rows([lead], [lead, a])).toEqual([["lead", 0], ["a", 1]]);
    expect(rows([a], [lead, a])).toEqual([]);
    // The parent is closed, or a reused slug makes two name each other: nobody disappears.
    expect(rows([a])).toEqual([["a", 0]]);
    expect(rows([{ id: "x", parent: "y" }, { id: "y", parent: "x" }])).toEqual([["x", 0], ["y", 0]]);
  });

  it("keeps a session in a worktree it was delegated to under the parent's project", () => {
    const m = buildSesModel({
      projects, sessions: [sess("lead", "/p/shop"), { ...sess("kid", "/p/shop-worktrees/mcp/x", "codex"), parent: "lead" }],
      hidden: [], states: [], branches: new Map(), layout, now,
    });
    expect(m.sessions.map((s) => [s.id, s.projId, s.parent])).toEqual([["lead", "/p/shop", undefined], ["kid", "/p/shop", "lead"]]);
  });

  it("shows the effort of a delegated session next to its model", () => {
    const says = (effort: string | null) => ({ brandAvatar: "claude", modelLabel: "Opus 5.6", effort });
    const m = buildSesModel({
      projects, sessions: [sess("lead", "/p/shop"), { ...sess("kid", "/p/shop"), parent: "lead" }, { ...sess("auto", "/p/shop"), parent: "lead" }],
      threadOverrides: new Map([["lead", says("high")], ["kid", says("low")], ["auto", says(null)]]),
      hidden: [], states: [], branches: new Map(), layout, now,
    });
    expect(m.sessions.map((s) => s.model)).toEqual(["Opus 5.6", "Opus 5.6 · Niski", "Opus 5.6"]);
  });

  it("says as much about a session in a terminal as about a chat", () => {
    const chat = { brandAvatar: "claude", modelLabel: "Opus 5.6", title: "Rozmowa z czatu" };
    const input = {
      projects, hidden: [], states: [state("term", "waiting", now / 1000)], branches: new Map(), layout, now,
      sessions: [
        { ...sess("term", "/p/shop"), title: "Naprawa koszyka" }, { ...sess("kid", "/p/shop", "codex"), parent: "term" }, sess("new", "/p/shop", "claude", 1),
        { ...sess("chat", "/p/crm"), title: "Pusty terminal pod czatem" }, { ...sess("kid2", "/p/crm"), parent: "chat" },
      ],
      threadOverrides: new Map([["chat", { ...chat, manager: false }]]),
    };
    const m = buildSesModel(input);
    const row = (id: string) => m.sessions.find((s) => s.id === id)!;
    expect(m.sessions.map((s) => s.title)).toEqual(["Naprawa koszyka", "Codex", "Claude Code #2", "Rozmowa z czatu", "Claude Code"]);
    expect([row("term").status, row("term").named]).toEqual(["waiting", false]);
    // A terminal has no Manager mode to turn on: it leads once it has given work. A chat says it itself.
    expect(["term", "kid", "new", "chat"].map((id) => !!row(id).manager)).toEqual([true, false, false, false]);
    // Moved to its terminal and back, it is the same row with the same sessions under it.
    const asked = buildSesModel({ ...input, threadOverrides: new Map() });
    expect(asked.sessions.map((s) => [s.id, s.parent])).toEqual(m.sessions.map((s) => [s.id, s.parent]));
    const renamed = buildSesModel({ ...input, layout: { ...layout, titles: { term: "Moja" } } });
    expect(renamed.sessions[0].title).toBe("Moja");
  });

  // The hook writes Unix seconds (`hooks.rs`), the clock of the app runs in milliseconds.
  it("counts how long a session works and waits from the time its hook wrote", () => {
    const now = Date.UTC(2026, 11, 22, 4, 0, 0);
    const before = (minutes: number) => now / 1000 - minutes * 60;
    const m = buildSesModel({
      projects, sessions: [sess("a", "/p/crm"), sess("b", "/p/crm")], hidden: [], branches: new Map(), now,
      states: [state("a", "working", before(5)), { ...state("b", "idle", before(2)), cacheExpiresMs: now + 180_000 }], layout: { ...layout, promptCacheTimer: true },
    });
    expect(m.sessions.map((s) => [s.elapsed, s.age, s.cacheCountdown])).toEqual([[300, "5 min", ""], [0, "2 min", "3:00"]]);
  });

  it("keeps a project with only closed tiles as empty and numbers repeated agents", () => {
    const m = buildSesModel({
      projects, sessions: [sess("c", "/p/shop", "claude", 1), sess("d", "/p/shop", "claude", 2)], hidden: [sess("h", "/p/crm")], states: [],
      branches: new Map(), layout: { ...layout, titles: { "project:/p/shop": "Sklep" } }, now,
    });
    expect(m.projects.find((p) => p.path === "/p/crm")).toMatchObject({ empty: true, inGrid: false });
    expect(m.projects.find((p) => p.path === "/p/shop")).toMatchObject({ name: "Sklep", empty: false });
    expect(m.sessions.map((session) => session.title)).toEqual(["Claude Code #2", "Claude Code #3"]);
  });

  it("knows the hidden sessions of a project, and says which agent has no terminal any more", () => {
    const m = buildSesModel({
      projects, sessions: [{ ...sess("lost", "/p/shop"), orphan: true }], hidden: [sess("h", "/p/crm"), sess("w", "/p/crm-wt")], states: [],
      branches: new Map(), layout, now,
    });
    expect(m.projects.find((p) => p.path === "/p/crm")!.hidden).toEqual(["h", "w"]);
    expect(m.projects.find((p) => p.path === "/p/shop")!.hidden).toEqual([]);
    expect(m.sessions.find((s) => s.id === "lost")).toMatchObject({ orphan: true, age: "bez terminala", why: expect.stringContaining("Możesz ją otworzyć albo zakończyć") });
  });

  it("names a project after its folder, not after its first session, and tells conversations apart", () => {
    const m = buildSesModel({
      projects, sessions: [sess("a", "/p/crm"), sess("b", "/support/desk/rozmowa")], hidden: [], states: [], branches: new Map(), now,
      layout: { ...layout, titles: { "/p/crm": "Zadanie #1011", "/support/desk/rozmowa": "Sprzęt" } }, chatDir: "/support/desk/rozmowa",
    });
    expect(m.projects.filter((p) => p.inGrid).map((p) => [p.name, p.talks])).toEqual([["crm", false], ["Rozmowy", true]]);
    expect(m.sessions.map((s) => s.title)).toEqual(["Zadanie #1011", "Sprzęt"]);
  });

  it("shows saved sessions in classic lane order and carries their old tab titles", () => {
    const m = buildSesModel({
      projects, sessions: [sess("second", "/p/shop", "shell"), sess("main", "/p/crm")], hidden: [], states: [],
      branches: new Map(), layout: { ...layout, lanes: [["/p/crm", "shell#0:/p/shop"]], titles: { "shell#0:/p/shop": "Testy" } }, now,
    });
    expect(m.sessions.map((session) => session.id)).toEqual(["main", "second"]);
    expect(m.sessions[1].title).toBe("Testy");
  });

  it("a workflow session carries its role and workflow name", () => {
    const run = flowRunning();
    const copy = run.copies.wspolna.path!;
    const input = {
      projects: [proj(run.project)], sessions: [sess("sklep-codex", copy, "codex"), sess("sklep-claude", copy), sess("moja", run.project)], hidden: [], states: [],
      branches: new Map(), layout, now, flows: flowSessions([run]),
    };
    const m = buildSesModel(input);
    expect(m.sessions.map((s) => s.title)).toEqual(["Szuka · Nocne szukanie błędów", "Naprawia · Nocne szukanie błędów", "Claude Code"]);
    expect(m.sessions.map((s) => s.workflow)).toEqual([true, true, false]);
    // The copy of the code is new, the list of projects does not have it yet.
    expect(m.projects.filter((p) => p.inGrid).map((p) => p.path)).toEqual([run.project]);

    const renamed = buildSesModel({ ...input, layout: { ...layout, titles: { "sklep-codex": "Mój łowca" } } });
    expect(renamed.sessions[0].title).toBe("Mój łowca");
  });

  it("shows a branch once, also when two folders are on it", () => {
    const rows = branchRows([{ id: "/p", branch: "main" }, { id: "/p-a", branch: "feat" }, { id: "/p-b", branch: "main" }, { id: "/p-c", branch: "" }, { id: "/p-d", branch: "" }]);
    expect(rows.map((r) => [r.wt.id, [...r.ids]])).toEqual([["/p", ["/p", "/p-b"]], ["/p-a", ["/p-a"]], ["/p-c", ["/p-c"]], ["/p-d", ["/p-d"]]]);
  });

  it("formats ages", () => {
    expect(ageText(10_000)).toBe("teraz");
    expect(ageText(5 * 60_000)).toBe("5 min");
    expect(ageText(2 * 3_600_000)).toBe("2 godz.");
  });

  it("hides removed projects, keeps slept sessions listed, and sorts pinned projects first", () => {
    const m = buildSesModel({
      projects, sessions: [sess("live", "/p/shop")], hidden: [], states: [],
      branches: new Map(),
      layout: {
        ...layout,
        autostart: ["/p/crm", "/p/shop"],
        hiddenProjects: ["/p/crm"],
        pinned: ["/p/shop"],
        unread: ["live"],
        muted: ["/p/shop"],
        slept: [{ slug: "crm-claude-0", path: "/p/shop", agent: "claude", instance: 0 }],
        statuses: { "/p/shop": "review" },
        projectGroups: [{ id: "ops", name: "Ops" }],
        projectGroupOf: { "/p/shop": "ops" },
      },
      now,
    });
    expect(m.projects.map((p) => p.path)).toEqual(["/p/shop"]);
    expect(m.projects[0]).toMatchObject({ pinned: true, muted: true, status: "review", groupName: "Ops" });
    expect(m.sessions.map((s) => [s.slug, s.slept, s.unread])).toEqual([["live", false, true], ["crm-claude-0", true, false]]);
  });

  it("treats a still-listed slept session as asleep until it is woken", () => {
    const m = buildSesModel({
      projects, sessions: [sess("crm-claude-0", "/p/crm"), sess("live", "/p/shop")], hidden: [], states: [],
      branches: new Map(),
      layout: {
        ...layout,
        autostart: ["/p/crm", "/p/shop"],
        slept: [{ slug: "crm-claude-0", path: "/p/crm", agent: "claude", instance: 0 }],
      },
      now,
    });
    expect(m.sessions.map((s) => [s.slug, s.slept])).toEqual([["live", false], ["crm-claude-0", true]]);
    expect(m.projects.find((p) => p.path === "/p/crm")?.empty).toBe(true);
  });
});

describe("Sesje approval bar", () => {
  const pending = { a: { id: "ra", text: "Zezwolić: Bash?" }, b: { id: "rb", text: "Zezwolić: Edit?" } };

  it("shows the first chat tile of the frame that has a request, with its tile and id", () => {
    const tiles = [{ slug: "t", view: "term" }, { slug: "b", view: "chat" }, { slug: "a", view: "chat" }];
    expect(frameApproval(tiles, pending)).toEqual({ slug: "b", id: "rb", text: "Zezwolić: Edit?" });
    // A terminal tile never shows a chat request, another frame's tile is not in this list.
    expect(frameApproval([{ slug: "a", view: "term" }], pending)).toBeNull();
    expect(frameApproval([{ slug: "zzz", view: "chat" }], pending)).toBeNull();
  });

  it("answers exactly the displayed request of its tile", () => {
    const answer = vi.fn();
    const shown = frameApproval([{ slug: "a", view: "chat" }], pending);
    expect(answerFrameApproval(shown, true, answer)).toBe(true);
    expect(answer).toHaveBeenCalledExactlyOnceWith("a", "ra", true, false);
    expect(answerFrameApproval(null, false, answer)).toBe(false);
    expect(answer).toHaveBeenCalledTimes(1);
    answerFrameApproval(shown, true, answer, true);
    expect(answer).toHaveBeenLastCalledWith("a", "ra", true, true);
  });

  it("preserves full approval metadata without clipping when provided", () => {
    const raw = `{"command":"echo ok\\nrm -rf /tmp/x","id":9007199254740993}`;
    const alwaysRule = JSON.stringify([{ toolName: "Bash", ruleContent: "echo:*" }]);
    const shown = frameApproval([{ slug: "a", view: "chat" }], {
      a: { id: "ra", text: "Zezwolić: Bash? echo ok\nrm -rf /tmp/x", cwd: "/tmp/proj", raw, alwaysRule },
    });
    expect(shown).toEqual({
      slug: "a",
      id: "ra",
      text: "Zezwolić: Bash? echo ok\nrm -rf /tmp/x",
      cwd: "/tmp/proj",
      raw,
      alwaysRule,
    });
  });
});

describe("sessions preview, worktree and role helpers", () => {
  const files = ["docs/guide.md", "README.md", "data/report.csv", "assets/logo.png", "src/main.ts", "node_modules/"];

  it("picks real project files by preview kind and returns null when absent", () => {
    expect(pickPreviewFile(files, "md")).toBe("README.md");
    expect(pickPreviewFile(files, "csv")).toBe("data/report.csv");
    expect(pickPreviewFile(files, "img")).toBe("assets/logo.png");
    expect(pickPreviewFile(files, "code")).toBe("src/main.ts");
    expect(pickPreviewFile(["src/main.ts"], "csv")).toBeNull();
    expect(pickPreviewFile(["node_modules/"], "code")).toBeNull();
  });

  it("normalizes worktree branch input and mirrors orchestrator path layout", () => {
    expect(worktreeBranchInput("  wt/auth-fix  ", "branch")).toBe("wt/auth-fix");
    expect(worktreeBranchInput("Napraw obsługę błędów!", "smart")).toBe("napraw-obsluge-bledow");
    expect(worktreeBranchInput("   ", "branch")).toBe("");
    expect(worktreePathPreview("/Users/adam/projects/acme-crm", "wt/auth-fix")).toBe(
      "/Users/adam/projects/acme-crm-worktrees/session/wt/auth-fix",
    );
    expect(worktreePathPreview("/Users/adam/projects/acme-crm", "auth-fix")).toBe(
      "/Users/adam/projects/acme-crm-worktrees/session/_/auth-fix",
    );
    expect(worktreePathPreview("C:\\work\\acme", "feat/login")).toBe(
      "C:\\work\\acme-worktrees\\session\\feat\\login",
    );
  });

  it("selects lead or worker node in a workflow", () => {
    const nodes = [
      { id: "lead", role: "Lider", mode: "read-only" },
      { id: "tests", role: "Worktree", mode: "worktree" },
      { id: "audit", role: "Krytyk", mode: "read-only" },
    ];
    expect(pickRoleNodeId(nodes, "lead")).toBe("lead");
    expect(pickRoleNodeId(nodes, "worker")).toBe("tests");
    expect(pickRoleNodeId([], "lead")).toBeNull();
  });

  it("enables Lead and Worker only when the project has a workflow with nodes", () => {
    const workflows = [
      {
        id: "wf-crm",
        projectPath: "/p/crm",
        nodes: [
          { id: "lead", role: "Lider", mode: "read-only" },
          { id: "tests", role: "Worktree", mode: "worktree" },
        ],
      },
      {
        id: "wf-empty",
        projectPath: "/p/empty",
        nodes: [],
      },
    ];
    expect(resolveProjectRoleAccess("/p/crm", workflows, "ready")).toEqual({
      hasWorkflow: true,
      lead: { enabled: true, nodeId: "lead", reason: "" },
      worker: { enabled: true, nodeId: "tests", reason: "" },
    });
    expect(resolveProjectRoleAccess("/p/other", workflows, "ready")).toEqual({
      hasWorkflow: false,
      lead: { enabled: false, nodeId: null, reason: "Brak workflow dla tego projektu." },
      worker: { enabled: false, nodeId: null, reason: "Brak workflow dla tego projektu." },
    });
    expect(resolveProjectRoleAccess("/p/empty", workflows, "ready")).toEqual({
      hasWorkflow: true,
      lead: { enabled: false, nodeId: null, reason: "Workflow nie ma żadnych kroków." },
      worker: { enabled: false, nodeId: null, reason: "Workflow nie ma żadnych kroków." },
    });
    expect(resolveProjectRoleAccess("/p/crm", workflows, "loading")).toEqual({
      hasWorkflow: false,
      lead: { enabled: false, nodeId: null, reason: "Sprawdzam workflow projektu…" },
      worker: { enabled: false, nodeId: null, reason: "Sprawdzam workflow projektu…" },
    });
    expect(resolveProjectRoleAccess("/p/crm", workflows, "error")).toEqual({
      hasWorkflow: false,
      lead: { enabled: false, nodeId: null, reason: "Nie udało się wczytać workflow." },
      worker: { enabled: false, nodeId: null, reason: "Nie udało się wczytać workflow." },
    });

    // Windows verbatim disk prefix (`\\?\C:\...`) matches normalized `C:\...` on both sides.
    const winWorkflows = [
      {
        id: "wf-win",
        projectPath: "C:\\work\\acme",
        nodes: [
          { id: "lead", role: "Lider", mode: "read-only" },
          { id: "worker", role: "Worktree", mode: "worktree" },
        ],
      },
    ];
    expect(resolveProjectRoleAccess("\\\\?\\C:\\work\\acme", winWorkflows, "ready")).toEqual({
      hasWorkflow: true,
      lead: { enabled: true, nodeId: "lead", reason: "" },
      worker: { enabled: true, nodeId: "worker", reason: "" },
    });
    expect(
      rootPathOf("\\\\?\\C:\\work\\acme-wt", [
        proj("C:\\work\\acme-wt", { worktreeOf: "C:\\work\\acme" }),
      ]),
    ).toBe("C:\\work\\acme");
  });
});


it("shows the actual Claude account only when at least two Claude accounts exist", () => {
  const accounts: Account[] = [
    { id: "claude-default", agent: "claude", name: "Dom testowy", dir: "/fixture/home/.claude", builtin: true, isDefault: true },
    { id: "studio", agent: "claude", name: "Studio testowe", dir: "/fixture/home/.claude-studio", builtin: false, isDefault: false },
  ];
  const input = { projects: [], sessions: [{ ...sess("s", "/p/app"), account: "studio" }, sess("x", "/p/app", "codex")], hidden: [], states: [], branches: new Map(), layout, now: 0 };
  expect(buildSesModel({ ...input, accounts }).sessions.map((s) => s.accountName)).toEqual(["Studio testowe", null]);
  expect(buildSesModel({ ...input, accounts: accounts.slice(0, 1) }).sessions[0].accountName).toBeNull();
});

it("does not invent a main branch or fake dirty flag when git data is missing", () => {
  const m = buildSesModel({
    projects: [proj("/p/nogit", { isGit: false }), proj("/p/repo")],
    sessions: [sess("a", "/p/nogit"), sess("b", "/p/repo")],
    hidden: [],
    states: [],
    branches: new Map([["/p/nogit", null], ["/p/repo", "feat/real"]]),
    dirtyCounts: new Map([["/p/nogit", null], ["/p/repo", 4]]),
    layout: { ...layout, autoLayout: false, columns: 4, lanes: [[], [], [], ["/p/repo"]] },
    now: 0,
  });
  const nogit = m.projects.find((p) => p.path === "/p/nogit")!;
  const repo = m.projects.find((p) => p.path === "/p/repo")!;
  expect(nogit.branch).toBe("");
  expect(nogit.worktrees[0].branch).toBe("");
  expect(nogit.dirty).toBe(false);
  expect(nogit.dirtyCount).toBeNull();
  expect(repo.branch).toBe("feat/real");
  expect(repo.dirty).toBe(true);
  expect(repo.dirtyCount).toBe(4);
  expect(repo.lane).toBe(3);
});

describe("tab status", () => {
  const projects = [proj("/p/crm")];
  const base = { projects, hidden: [], branches: new Map<string, string | null>(), layout, now: 1_000_000 };
  const status = (states: SessionState[], programs?: Record<string, ProgramStatus>) =>
    buildSesModel({ ...base, sessions: [sess("a", "/p/crm")], states, ...(programs ? { programs } : {}) }).sessions[0].status;
  const prog = (status: ProgramStatus["status"]): ProgramStatus => ({ status, report: { state: "idle" }, ts: 1 });

  it("keeps the hook state of a Claude session", () => {
    expect(status([state("a", "working", 1)])).toBe("working");
    expect(status([state("a", "waiting", 1)])).toBe("waiting");
    expect(status([])).toBe("idle");
  });
  it("a session that exited reads finished", () => {
    expect(status([state("a", "exited", 1)])).toBe("finished");
  });
  it("shows what a program reports through the status escape, also without hooks (ssh)", () => {
    expect(status([], { a: prog("working") })).toBe("working");
    expect(status([], { a: prog("waiting") })).toBe("waiting");
    expect(status([], { a: prog("finished") })).toBe("finished");
    expect(status([], { a: prog("error") })).toBe("error");
  });
  it("computes the 5-minute Claude prompt cache countdown only when enabled and idle", () => {
    const now = 1_000_000;
    const left = (ms: number | null | undefined, on = true, agent = "claude", is: "idle" | "working" = "idle") => claudeCacheCountdown(on, agent, is, ms && now + ms, now);
    expect([left(270_000, false), left(270_000, true, "codex"), left(270_000, true, "claude", "working")]).toEqual(["", "", ""]);
    expect(left(270_000)).toBe("4:30");
    expect(left(600_000)).toBe("10:00");
    // An hour of cache is shown only near its end; an unknown time never.
    expect([left(3_600_000), left(600_001), left(-1), left(null), left(undefined)]).toEqual(["", "", "", "", ""]);
  });
  it("a hook that works or waits wins over a stale program report, idle hook does not hide an error", () => {
    expect(status([state("a", "waiting", 1)], { a: prog("working") })).toBe("waiting");
    expect(status([state("a", "idle", 1)], { a: prog("error") })).toBe("error");
  });
});
