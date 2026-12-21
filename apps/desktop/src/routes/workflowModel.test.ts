import { describe, expect, it } from "vitest";
import type { AgentBusMessage, Workflow } from "@desk2/protocol";
import { emptyChat } from "@/lib/chatModel";
import type { Thread } from "@/lib/chatStore";
import { addStep, applyStatus, buildRealSubagentSets, mergeList, columns, fromTemplate, graphLayout, inFilter, nodePath, nodeState, overallState, party, patchNode, removeStep, TEMPLATES } from "./workflowModel";

const wf = () => fromTemplate(TEMPLATES[0], "/work/acme-crm", "acme-crm");
const SAFE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

describe("workflow templates", () => {
  it("are acyclic, connected and use backend-safe ids and runnable agents", () => {
    for (const t of TEMPLATES) {
      const w = fromTemplate(t, "/p/app", "My App!");
      expect(w.id).toMatch(SAFE);
      const ids = new Set(w.nodes.map((n) => n.id));
      expect(ids.size).toBe(w.nodes.length);
      for (const n of w.nodes) {
        expect(n.id).toMatch(SAFE);
        expect(["claude", "codex"]).toContain(n.agent);
        expect(n.task).not.toBe("");
      }
      for (const e of w.edges) expect(ids.has(e.from) && ids.has(e.to)).toBe(true);
      // Longest-path columns exist only for a DAG (a cycle would give every node 0).
      expect(Math.max(...columns(w.nodes, w.edges))).toBeGreaterThan(1);
      expect(w.nodes.filter((n) => n.requireApproval)).toHaveLength(1);
    }
  });
  it("uses the saved leader for new templates without rewriting workers or saved nodes", () => {
    const original = wf();
    const next = fromTemplate(TEMPLATES[0], "/work/project", "project", "codex");
    expect(next.nodes[0].agent).toBe("codex");
    expect(next.nodes.slice(1)).toEqual(original.nodes.slice(1));
    expect(original.nodes[0].agent).toBe("claude");
    expect(TEMPLATES[0].nodes[0].agent).toBe("claude");
  });
  it("copy their nodes, so editing a workflow never edits the template", () => {
    const a = wf();
    a.nodes[0].role = "X";
    expect(TEMPLATES[0].nodes[0].role).toBe("Lider");
  });
});

describe("graph layout", () => {
  it("puts the lead, the workers and the gate in three columns like the mockup", () => {
    const w = wf();
    const g = graphLayout(w.nodes, w.edges);
    expect(g.boxes.map((b) => b.x)).toEqual([16, 286, 286, 556]);
    expect(g.height).toBe(300);
    expect(g.boxes[3].height).toBe(132); // the approval card has room for its buttons
    expect(g.boxes[1].y).toBeLessThan(g.boxes[2].y);
    expect(g.edges).toHaveLength(4);
    const e = g.edges[0];
    expect([e.x1, e.x2]).toEqual([212, 286]);
    expect(e.d.startsWith("M 212 ")).toBe(true);
  });
  it("colours edges by state and animates those touching a running node", () => {
    const w = wf();
    w.nodes[0].status = "completed";
    w.nodes[1].status = "running";
    const g = graphLayout(w.nodes, w.edges);
    expect(g.edges[0]).toMatchObject({ stroke: "var(--accent)", cls: "edge edge-flow" });
    expect(g.edges[1]).toMatchObject({ stroke: "var(--emerald)", cls: "edge" });
    expect(g.edges[3].stroke).toBe("var(--hairline-strong)");
  });
  it("spreads more columns over the plane and tolerates a single node", () => {
    const w = wf();
    const chain = addStep(addStep(w, 1).wf, 1).wf; // gate -> gate2 -> gate3 after the first gate
    expect(Math.max(...graphLayout(chain.nodes, chain.edges).boxes.map((b) => b.x))).toBeLessThanOrEqual(768 - 16 - 196);
    const one: Workflow = { ...w, nodes: [w.nodes[0]], edges: [] };
    expect(graphLayout(one.nodes, one.edges).boxes[0].x).toBe(16);
  });
});

describe("states", () => {
  it("maps node and run states to the mockup statuses", () => {
    expect(nodeState("pending")).toBe("queued");
    expect(nodeState("running")).toBe("live");
    expect(nodeState("waiting")).toBe("wait");
    const w = wf();
    expect(overallState("idle", w.nodes)).toBe("ready");
    expect(overallState("running", w.nodes)).toBe("live");
    w.nodes[3].status = "waiting";
    expect(overallState("running", w.nodes)).toBe("wait");
    w.nodes[3].status = "rejected";
    expect(overallState("stopped", w.nodes)).toBe("rejected");
    expect(overallState("paused", w.nodes)).toBe("paused");
    expect(overallState("failed", w.nodes)).toBe("failed");
  });
});

describe("step editing", () => {
  it("adds a worker below the lead that feeds the gate", () => {
    const { wf: w, index } = addStep(wf(), 0);
    expect(w.nodes[index].mode).toBe("worktree");
    expect(w.nodes.findIndex((n) => n.requireApproval)).toBeGreaterThan(index);
    expect(w.edges).toContainEqual({ from: "lead", to: w.nodes[index].id });
    expect(w.edges).toContainEqual({ from: w.nodes[index].id, to: "gate" });
    expect(new Set(w.nodes.map((n) => n.id)).size).toBe(w.nodes.length);
  });
  it("adds a gate after the current ends and removes steps without breaking the path", () => {
    const { wf: w, index } = addStep(wf(), 1);
    expect(w.nodes[index].requireApproval).toBe(true);
    expect(w.edges).toContainEqual({ from: "gate", to: w.nodes[index].id });
    const r = removeStep(w, "tests");
    expect(r.nodes.map((n) => n.id)).not.toContain("tests");
    expect(r.edges.some((e) => e.from === "tests" || e.to === "tests")).toBe(false);
    expect(r.edges).toContainEqual({ from: "lead", to: "gate" });
    const mid = removeStep(wf(), "gate");
    expect(mid.edges).toHaveLength(2);
  });
  it("patches one node", () => {
    expect(patchNode(wf(), "audit", { task: "x" }).nodes[2].task).toBe("x");
    expect(wf().nodes[2].task).not.toBe("x");
  });
});

describe("bus", () => {
  const m = (kind: AgentBusMessage["kind"]): AgentBusMessage => ({ id: "1", from: "lead", to: "tests", ts: "2026-12-20T20:41:02Z", kind, content: "c" });
  it("filters by kind", () => {
    expect([0, 1, 2, 3].map((f) => (["handoff", "finding", "approval", "human"] as const).map((k) => inFilter(m(k), f as 0)))).toEqual([
      [true, true, true, true],
      [true, false, false, false],
      [false, false, true, true],
      [false, true, false, false],
    ]);
  });
  it("names the parties of a message", () => {
    const w = wf();
    expect(party("lead", w.nodes)).toMatchObject({ avatar: "claude", name: "Lider", hasAvatar: true });
    expect(party("human", w.nodes).name).toBe("Ty");
    expect(party("all", w.nodes).hasAvatar).toBe(false);
    expect(party("gone", w.nodes).name).toBe("gone");
  });
  it("runs the planning node of every template read-only", () => {
    for (const t of TEMPLATES) {
      const lead = t.nodes.find((n) => n.id === "lead");
      expect(lead?.mode).toBe("read-only");
    }
  });
  it("shows the worktree folder like the backend creates it", () => {
    const w = wf();
    expect(nodePath(w, w.nodes[1])).toBe(`/work/acme-crm-worktrees/${w.id}/tests`);
    expect(nodePath(w, w.nodes[0])).toBe("/work/acme-crm");
  });
});

describe("workflow ids per project", () => {
  it("differ for projects with the same folder name and stay stable for one path", () => {
    const a = fromTemplate(TEMPLATES[0], "/work/a/app", "app");
    const b = fromTemplate(TEMPLATES[0], "/work/b/app", "app");
    expect(a.id).not.toBe(b.id);
    expect(a.id).toBe(fromTemplate(TEMPLATES[0], "/work/a/app", "app").id);
    expect(a.id).toMatch(SAFE);
    expect(a.id.length).toBeLessThanOrEqual(64);
  });
});

describe("applyStatus", () => {
  const node = (status: string) => ({ ...fromTemplate(TEMPLATES[0], "/p", "p").nodes[0], status }) as never;
  const list = [{ id: "w1", runState: "idle", nodes: [node("pending")] }];
  it("ignores a snapshot older than one already applied", () => {
    const seen = new Map<string, number>();
    const newer = applyStatus(list, { seq: 5, workflowId: "w1", runState: "running", nodes: [node("running")] }, seen)!;
    expect(newer[0].runState).toBe("running");
    const stale = applyStatus(newer, { seq: 4, workflowId: "w1", runState: "paused", nodes: [node("paused")] }, seen)!;
    expect(stale).toBe(newer);
    expect(applyStatus(newer, { seq: 6, workflowId: "w1", runState: "done", nodes: [node("completed")] }, seen)![0].runState).toBe("done");
  });
  it("tracks every workflow on its own", () => {
    const seen = new Map<string, number>();
    applyStatus(list, { seq: 9, workflowId: "w1", runState: "running", nodes: [] }, seen);
    const other = [{ id: "w2", runState: "idle", nodes: [] as never[] }];
    expect(applyStatus(other, { seq: 2, workflowId: "w2", runState: "running", nodes: [] }, seen)![0].runState).toBe("running");
  });
});

describe("mergeList", () => {
  const node = (status: string) => ({ ...fromTemplate(TEMPLATES[0], "/p", "p").nodes[0], status }) as never;
  it("keeps a cached snapshot that is newer than the fetched list", () => {
    const seen = new Map([["w1", 7]]);
    const cached = [{ id: "w1", runState: "done", nodes: [node("completed")], seq: 7 }];
    const fresh = [{ id: "w1", runState: "running", nodes: [node("running")], seq: 5 }];
    const merged = mergeList(fresh, cached, seen);
    expect(merged[0].runState).toBe("done");
    expect(merged[0].seq).toBe(7);
  });
  it("takes the fetched list when it is as new, and remembers its seq", () => {
    const seen = new Map<string, number>();
    const fresh = [{ id: "w1", runState: "idle", nodes: [node("pending")], seq: 3 }];
    expect(mergeList(fresh, undefined, seen)[0].runState).toBe("idle");
    expect(seen.get("w1")).toBe(3);
  });
  it("forgets a deleted workflow so a re-created id is not mistaken for an older snapshot", () => {
    const seen = new Map([["w1", 9]]);
    mergeList([], undefined, seen);
    expect(seen.has("w1")).toBe(false);
    const fresh = [{ id: "w1", runState: "idle", nodes: [node("pending")], seq: 1 }];
    expect(mergeList(fresh, [{ id: "w1", runState: "done", nodes: [node("completed")], seq: 9 }], seen)[0].runState).toBe("idle");
  });
});

describe("buildRealSubagentSets", () => {
  it("returns empty sub-agent lists when neither chat sub-agents nor active workflow nodes exist", () => {
    const idleWf = fromTemplate(TEMPLATES[0], "/p/app", "app");
    const sets = buildRealSubagentSets([], idleWf, [], "app");
    expect(sets.claude.subs).toEqual([]);
    expect(sets.codex.subs).toEqual([]);
    expect(sets.gemini.subs).toEqual([]);
  });

  it("extracts nested real sub-agents from chat threads", () => {
    const thread: Thread = {
      meta: {
        id: "t1",
        title: "Audit auth",
        modelIdx: 0,
        effort: 0,
        perm: "ask",
        cwd: "/p/app",
        projectPath: "/p/app",
        projectName: "app",
        started: true,
        createdAt: 1000,
        tile: null,
        mirror: false,
      },
      chat: {
        ...emptyChat(),
        usage: { inputTokens: 1500, outputTokens: 500, contextUsed: null, contextLimit: null },
        turns: [
          {
            id: "a1",
            role: "agent",
            running: false,
            interrupted: false,
            at: 1000,
            endedAt: 11_000,
            error: null,
            blocks: [
              {
                kind: "subagent",
                id: "sa1",
                agent: "reviewer",
                status: "done",
                children: [
                  { kind: "tool", id: "tool1", name: "Read", input: "src/auth.ts", status: "ok" },
                  {
                    kind: "subagent",
                    id: "sa2",
                    agent: "Explore",
                    status: "running",
                    children: [],
                  },
                  { kind: "text", text: "No blocking issues found." },
                ],
              },
            ],
          },
        ],
      },
    };
    const sets = buildRealSubagentSets([thread], null, [], "app");
    expect(sets.claude.root.baseTokensK).toBe(2);
    expect(sets.claude.root.baseElapsed).toBe(10);
    expect(sets.claude.subs.map((s) => [s.type, s.depth, s.status])).toEqual([
      ["reviewer", 1, "done"],
      ["Explore", 2, "running"],
    ]);
    expect(sets.claude.subs[0].tools).toEqual([{ name: "Read", count: 1 }]);
    expect(sets.claude.bus).toEqual([]);
    expect(sets.claude.subs[0]).toMatchObject({ readOnly: false, elapsed: null, tokensK: null, model: "" });
    const another = { ...thread, meta: { ...thread.meta, id: "other", projectPath: "/p/other", createdAt: 9000 } };
    const filtered = buildRealSubagentSets([thread, another], null, [], "app", "/p/app");
    expect(filtered.claude.subs.every((s) => s.id.startsWith("t1:"))).toBe(true);
    expect(filtered.claude.root.baseTokensK).toBe(2);
    const latest = { ...thread, meta: { ...thread.meta, id: "new", createdAt: 8000 } };
    const latestSets = buildRealSubagentSets([thread, latest], null, [], "app", "/p/app");
    expect(latestSets.claude.root.baseTokensK).toBe(2);
    expect(latestSets.claude.subs.every((s) => s.id.startsWith("new:"))).toBe(true);
  });

  it("falls back to active workflow worker nodes when chat has no sub-agents", () => {
    const activeWf = wf();
    activeWf.nodes[1].status = "running";
    const bus: AgentBusMessage[] = [
      { id: "m1", from: "lead", to: "tests", ts: "2026-12-20T12:00:00Z", kind: "handoff", content: "Run tests" },
    ];
    const sets = buildRealSubagentSets([], activeWf, bus, "acme-crm");
    expect(sets.claude.subs.map((s) => [s.id, s.status])).toEqual([
      ["tests", "running"],
      ["audit", "queued"],
      ["gate", "queued"],
    ]);
    expect(sets.claude.bus[0].text).toBe("Run tests");
  });
});
