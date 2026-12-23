import { describe, expect, it } from "vitest";
import type { Layout, Project, SessionInfo } from "@desk2/protocol";
import { buildSesModel, orderedSessions } from "@/routes/sessionsModel";
import { arrange, moveNext, withColumns, type ArrangeDrop } from "./arrange";

const proj = (path: string, worktreeOf: string | null = null): Project => ({ path, name: path.slice(3), lastActiveMs: 0, isGit: true, worktreeOf, claudeSessions: 0 });
const sess = (slug: string, path: string): SessionInfo => ({ slug, path, agent: "claude", instance: 0 }) as SessionInfo;
const base = { lanes: [[]], autostart: [], colors: {}, titles: {} } as unknown as Layout;
const build = (layout: Layout = base) => buildSesModel({
  projects: [proj("/p/a"), proj("/p/a-wt", "/p/a"), proj("/p/b"), proj("/p/c")],
  sessions: [sess("a1", "/p/a"), sess("a2", "/p/a"), sess("w1", "/p/a-wt"), sess("b1", "/p/b"), sess("c1", "/p/c")],
  hidden: [], states: [], branches: new Map([["/p/a", "main"], ["/p/a-wt", "feat"]]), layout, now: 0,
});
const drop = (d: Partial<ArrangeDrop>): ArrangeDrop => ({ kind: "session", id: "", target: null, after: false, lane: null, ...d });
const after = (d: Partial<ArrangeDrop>, layout = base) => {
  const patch = arrange(layout, build(layout), drop(d));
  return patch && { patch, model: build({ ...layout, ...patch }) };
};
const slugs = (model: ReturnType<typeof build>, id = "/p/a") => orderedSessions(model.projects.find((p) => p.id === id)!, model.sessions).map((s) => s.id);

describe("arranging sessions and projects", () => {
  it("moves an item before or after another one", () => {
    expect(moveNext(["a", "b", "c"], ["a"], "c", true)).toEqual(["b", "c", "a"]);
    expect(moveNext(["a", "b", "c"], ["c"], "a", false)).toEqual(["c", "a", "b"]);
    expect(moveNext(["a", "b"], ["a"], "a", true)).toEqual(["a", "b"]);
  });
  it("puts a session where it was dropped", () => {
    expect(slugs(build())).toEqual(["a1", "a2", "w1"]);
    expect(slugs(after({ id: "a2", target: "a1" })!.model)).toEqual(["a2", "a1", "w1"]);
  });
  it("moves the whole branch over another branch", () => {
    const { model } = after({ id: "w1", target: "a2" })!;
    expect(slugs(model)).toEqual(["w1", "a1", "a2"]);
    expect(model.projects.find((p) => p.id === "/p/a")!.worktrees.map((w) => w.branch)).toEqual(["feat", "main"]);
  });
  it("keeps a session in its project and ignores a drop that changes nothing", () => {
    expect(after({ id: "a1", target: "b1" })).toBeNull();
    expect(after({ id: "a1", target: "a2" })).toBeNull();
  });
  it("orders projects, also over a pin, and keeps their columns in the grid", () => {
    const pinned = { ...base, pinned: ["/p/c"] } as Layout;
    expect(build(pinned).projects.map((p) => p.name)).toEqual(["c", "a", "b"]);
    const { patch, model } = after({ kind: "project", id: "/p/b", target: "/p/c" }, pinned)!;
    expect(model.projects.map((p) => p.name)).toEqual(["b", "c", "a"]);
    expect(patch.projectLanes).toBeUndefined();
  });
  it("spreads projects over the chosen number of columns", () => {
    const layout = { ...base, ...withColumns(build(), 3) } as Layout;
    expect(build(layout).projects.map((p) => p.lane)).toEqual([0, 1, 2]);
    expect(build({ ...layout, ...withColumns(build(layout), 1) }).projects.map((p) => p.lane)).toEqual([0, 0, 0]);
  });
  it("moves a project to another column; the others stay in theirs", () => {
    const lanes = Object.fromEntries(build().projects.map((p) => [p.id, p.lane]));
    const { model } = after({ kind: "project", id: "/p/a", lane: 1 - lanes["/p/a"] })!;
    expect(Object.fromEntries(model.projects.map((p) => [p.id, p.lane]))).toEqual({ ...lanes, "/p/a": 1 - lanes["/p/a"] });
  });
});
