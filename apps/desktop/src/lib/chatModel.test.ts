import { describe, expect, it } from "vitest";
import type { ChatEvent } from "@desk2/protocol";
import { approvalSummary, chatReducer, contextPercent, describeTool, emptyChat, lastFailedCommand, subagentCards, summarizeTools, turnDiffs, workedLabel, type AgentTurn, type ChatState } from "./chatModel";

type Ev = ChatEvent extends infer E ? (E extends { chatId: string } ? Omit<E, "chatId"> : never) : never;
const run = (events: Ev[], from: ChatState = emptyChat()) =>
  events.reduce((s, e, i) => chatReducer(s, { type: "event", event: { chatId: "c", ...e } as ChatEvent, at: 1000 + i * 100 }), from);
const sent = (text = "hej", at = 900) => chatReducer(emptyChat(), { type: "user_send", id: "u1", text, attachments: [], at });
const agent = (s: ChatState) => s.turns.find((t): t is AgentTurn => t.role === "agent")!;

describe("chat reducer", () => {
  it("shows all files of a rollout patch, command arguments and reported cost", () => {
    const patch = "*** Begin Patch\n*** Update File: a\n@@\n-old\n+new\n*** Add File: b\n+hello\n*** End Patch";
    const state = run([
      { type: "turn_start" },
      { type: "tool_call", id: "t", name: "apply_patch", input: patch },
      { type: "tool_result", id: "t", ok: true, output: "" },
      { type: "usage", inputTokens: 10, outputTokens: 3, contextUsed: 13, contextLimit: null, costUsd: "0.017" },
    ]);
    expect(turnDiffs(agent(state).blocks)).toMatchObject([{ path: "a", add: 1, del: 1 }, { path: "b", add: 1, del: 0 }]);
    expect(describeTool("exec_command", '{"cmd":"pwd"}')).toMatchObject({ kind: "shell", target: "pwd" });
    expect(state.usage?.costUsd).toBe("0.017");
  });
  it("D09 approval displays multiline input accurately", () => {
    const entry = { command: "first line\nsecond line" };
    expect(describeTool("Bash", JSON.stringify(entry)).target).toBe(entry.command);
    expect(approvalSummary("Bash", JSON.stringify(entry))).toBe(entry.command);
    const fullPath = "/tmp/project/src/secret/config.ts";
    expect(approvalSummary("Edit", JSON.stringify({ file_path: fullPath, old_string: "a", new_string: "b" }))).toBe(fullPath);
    expect(approvalSummary("Read", JSON.stringify({ file_path: fullPath }))).toBe(fullPath);
    const marker = "MARKER_AFTER_500";
    const mcpRaw = `{"path":"${fullPath}","id":9007199254740993,"payload":"${"x".repeat(520)}${marker}"}`;
    expect(approvalSummary("mcp__srv__run", mcpRaw)).toBe(mcpRaw);
  });

  it("cancelling one permission keeps the next pending and the turn busy", () => {
    let s = run(
      [
        { type: "turn_start" },
        { type: "permission_request", id: "p1", tool: "Bash", summary: '{"command":"ls"}' },
        { type: "permission_request", id: "p2", tool: "Edit", summary: '{"file_path":"/a/b.ts"}' },
        { type: "permission_cancelled", id: "p1" },
      ],
      sent(),
    );
    expect(agent(s).blocks[0]).toMatchObject({ id: "p1", state: "cancelled" });
    expect(agent(s).blocks[1]).toMatchObject({ id: "p2", state: "pending" });
    expect(s.pending?.id).toBe("p2");
    expect(s.busy).toBe(true);
    s = run([{ type: "permission_cancelled", id: "p2" }], s);
    expect(s.pending).toBeNull();
    expect(s.busy).toBe(true);
  });

  it("appends text and thinking deltas to one block each", () => {
    const s = run([{ type: "turn_start" }, { type: "thinking_delta", text: "hm" }, { type: "thinking_delta", text: "m" }, { type: "text_delta", text: "Cze" }, { type: "text_delta", text: "ść" }], sent());
    expect(agent(s).blocks).toEqual([
      { kind: "thinking", text: "hmm", from: 1000, to: 1200, marked: false },
      { kind: "text", text: "Cześć" },
    ]);
    expect(s.busy).toBe(true);
    expect(agent(s).running).toBe(true);
  });

  it("measures thinking that has no text, and keeps two thoughts apart", () => {
    const thought = (text: string): Ev => ({ type: "thinking_delta", text });
    const s = run([{ type: "turn_start" }, thought(""), thought(""), { type: "tool_call", id: "t", name: "Read", input: "{}" }, thought(""), thought("one"), thought(""), thought("two")]);
    expect(agent(s).blocks).toMatchObject([
      { kind: "thinking", text: "", from: 1000, to: 1200 },
      { kind: "tool" },
      { kind: "thinking", text: "one\n\ntwo", from: 1300, to: 1700 },
    ]);
  });

  it("keeps what a step changed and how long it took, without the wait for the person", () => {
    const changes = [{ path: "a.ts", kind: "update" as const, added: 1, removed: 0, hunks: [{ old: 1, new: 1, lines: ["+x"] }] }];
    const call = (id: string): Ev => ({ type: "tool_call", id, name: "Edit", input: "{}", changes });
    const asked = run([{ type: "turn_start" }, call("a"), call("b"), call("c"), { type: "permission_request", id: "p", tool: "Edit", summary: "{}" }]);
    const allowed = chatReducer(asked, { type: "permission_answered", id: "p", allow: true, at: 60_000 });
    const at = (id: string, ok: boolean, time: number, ms?: number) => (s: ChatState) =>
      chatReducer(s, { type: "event", event: { chatId: "c", type: "tool_result", id, ok, output: "", ms }, at: time });
    const s = [at("a", true, 60_300), at("b", false, 60_400), at("c", true, 60_500, 7)].reduce((state, step) => step(state), allowed);
    expect(agent(s).blocks.slice(0, 3)).toMatchObject([{ id: "a", changes, ms: 300 }, { id: "b", status: "error", ms: 100 }, { id: "c", changes, ms: 7 }]);
    expect(agent(s).blocks[1]).toMatchObject({ changes: undefined });
  });

  it("follows the plan of the agent, also when Claude keeps it with its tools", () => {
    expect(agent(run([{ type: "plan", steps: [{ text: "Read", status: "running" }] }, { type: "plan", steps: [{ text: "Read", status: "done" }] }])).blocks)
      .toEqual([{ kind: "plan", steps: [{ text: "Read", status: "done" }] }]);
    const tool = (id: string, name: string, input: object, output = "ok"): Ev[] => [{ type: "tool_call", id, name, input: JSON.stringify(input) }, { type: "tool_result", id, ok: true, output }];
    const plans = (s: ChatState) => s.turns.flatMap((t) => (t.role === "agent" ? t.blocks.filter((b) => b.kind === "plan") : []));
    const first = run([
      { type: "turn_start" },
      ...tool("1", "TaskCreate", { subject: "Read" }, "Task #1 created successfully: Read"),
      ...tool("2", "TaskCreate", { subject: "Fix" }, "Task #2 created successfully: Fix"),
      ...tool("3", "TaskUpdate", { taskId: "1", status: "completed" }),
      ...tool("4", "TaskUpdate", { taskId: "9", status: "completed" }),
      { type: "turn_end", sessionId: "s", interrupted: false },
    ], sent());
    expect(plans(first)).toEqual([{ kind: "plan", steps: [{ id: "1", text: "Read", status: "done" }, { id: "2", text: "Fix", status: "pending" }] }]);
    const next = run(tool("5", "TaskUpdate", { taskId: "2", status: "in_progress" }), chatReducer(first, { type: "user_send", id: "u2", text: "dalej", attachments: [], at: 5000 }));
    expect(plans(next)[1]).toEqual({ kind: "plan", steps: [{ id: "2", text: "Fix", status: "running" }] });
    expect(plans(run(tool("6", "TodoWrite", { todos: [{ content: "One", status: "in_progress" }] })))).toEqual([{ kind: "plan", steps: [{ text: "One", status: "running" }] }]);
  });

  it("keeps untouched turns and blocks referentially stable while streaming", () => {
    const s1 = run([{ type: "turn_start" }, { type: "text_delta", text: "a" }], sent());
    const s2 = run([{ type: "text_delta", text: "b" }], s1);
    expect(s2.turns[0]).toBe(s1.turns[0]);
    expect(s2.turns[1]).not.toBe(s1.turns[1]);
  });

  it("pairs tool calls with results and marks failures", () => {
    const s = run(
      [
        { type: "turn_start" },
        { type: "tool_call", id: "t1", name: "Read", input: '{"file_path":"/a/queue.ts"}' },
        { type: "tool_call", id: "t2", name: "Edit", input: '{"file_path":"/a/b.ts"}' },
        { type: "tool_result", id: "t1", ok: true, output: "ok" },
        { type: "tool_result", id: "t2", ok: false, output: "denied" },
      ],
      sent(),
    );
    expect(agent(s).blocks).toMatchObject([
      { kind: "tool", id: "t1", status: "ok", output: "ok" },
      { kind: "tool", id: "t2", status: "error", output: "denied" },
    ]);
  });

  it("keeps the steps and words of a sub-agent in its card, and the agent's own beside it", () => {
    const s = run(
      [
        { type: "turn_start" },
        { type: "tool_call", id: "task1", name: "Task", input: "{}" },
        { type: "subagent_start", parentToolId: "task1", agent: "Explore" },
        { type: "tool_call", id: "r1", name: "Read", input: '{"file_path":"x.md"}', parent: "task1" },
        { type: "subagent_text", parentToolId: "task1", text: "found" },
        { type: "tool_result", id: "r1", ok: true, output: "" },
        { type: "subagent_end", parentToolId: "task1", agent: "Explore" },
        { type: "text_delta", text: "done" },
      ],
      sent(),
    );
    const blocks = agent(s).blocks;
    expect(blocks[0]).toMatchObject({ kind: "tool", id: "task1" });
    expect(blocks[1]).toMatchObject({ kind: "subagent", id: "task1", agent: "Explore", status: "done" });
    const sub = blocks[1] as Extract<(typeof blocks)[number], { kind: "subagent" }>;
    expect(sub.children).toMatchObject([{ kind: "tool", id: "r1", status: "ok" }, { kind: "text", text: "found" }]);
    expect(blocks[2]).toEqual({ kind: "text", text: "done" });
  });

  it("nests sub-agents inside sub-agents", () => {
    const s = run(
      [
        { type: "turn_start" },
        { type: "subagent_start", parentToolId: "a", agent: "one" },
        { type: "tool_call", id: "b", name: "Agent", input: "{}", parent: "a" },
        { type: "subagent_start", parentToolId: "b", agent: "two" },
        { type: "tool_call", id: "x", name: "Bash", input: '{"command":"ls"}', parent: "b" },
        { type: "subagent_end", parentToolId: "b", agent: "two" },
      ],
      sent(),
    );
    const one = agent(s).blocks[0] as Extract<ReturnType<typeof agent>["blocks"][number], { kind: "subagent" }>;
    expect(one.status).toBe("running");
    expect(one.children[1]).toMatchObject({ kind: "subagent", id: "b", status: "done", children: [{ id: "x" }] });
  });

  it("does not open an answer for a step of an agent it does not know", () => {
    const step: Ev = { type: "tool_call", id: "x", name: "Bash", input: "ls", parent: "gone" };
    expect(run([step]).turns).toEqual([]);
    expect(agent(run([{ type: "turn_start" }, step])).blocks).toMatchObject([{ id: "x" }]);
  });

  it("tracks the permission flow: pending, allowed, next pending", () => {
    let s = run([{ type: "turn_start" }, { type: "permission_request", id: "p1", tool: "Bash", summary: "rm x" }, { type: "permission_request", id: "p2", tool: "Edit", summary: "a.ts" }], sent());
    expect(s.pending).toEqual({ id: "p1", tool: "Bash", summary: "rm x" });
    s = chatReducer(s, { type: "permission_answered", id: "p1", allow: true, at: 2000 });
    expect(agent(s).blocks[0]).toMatchObject({ id: "p1", state: "allowed" });
    expect(s.pending?.id).toBe("p2");
    s = chatReducer(s, { type: "permission_answered", id: "p2", allow: false, at: 2100 });
    expect(agent(s).blocks[1]).toMatchObject({ id: "p2", state: "denied" });
    expect(s.pending).toBeNull();
  });

  it("stores usage snapshots and computes the context ring", () => {
    const s = run([{ type: "turn_start" }, { type: "usage", inputTokens: 10, outputTokens: 5, contextUsed: 50_000, contextLimit: 200_000 }, { type: "usage", inputTokens: 20, outputTokens: 9, contextUsed: 100_000, contextLimit: 200_000 }], sent());
    expect(s.usage?.contextUsed).toBe(100_000);
    expect(contextPercent(s.usage)).toBe(50);
    expect(contextPercent({ inputTokens: 40_000, outputTokens: 1, contextUsed: null, contextLimit: null })).toBe(20);
    expect(contextPercent(null)).toBe(0);
  });

  it("marks where the conversation was condensed and shows the context after it", () => {
    const before = run([
      { type: "turn_start" },
      { type: "usage", inputTokens: 31_000, outputTokens: 900, contextUsed: 31_900, contextLimit: 400_000, costUsd: "0.42" },
      { type: "turn_end", sessionId: "s", interrupted: false },
    ], sent());
    // "/compact": the command itself uses nothing, and the agent tells no limit with it.
    const asked = chatReducer(before, { type: "user_send", id: "u2", text: "/compact", attachments: [], at: 5000 });
    const working = run([{ type: "compaction", state: "running" }], asked);
    expect(working.turns).toHaveLength(4);
    const done = run([
      { type: "compaction", state: "done", before: 31_900, after: 10_400 },
      { type: "usage", inputTokens: 0, outputTokens: 0, contextUsed: 10_400, contextLimit: null },
      { type: "turn_end", sessionId: "s", interrupted: false },
    ], working);
    expect(done.turns).toHaveLength(4);
    expect(done.turns[3]).toMatchObject({ role: "agent", running: false, blocks: [{ kind: "compaction", state: "done", before: 31_900, after: 10_400 }] });
    expect((done.turns[3] as AgentTurn).usage).toBeUndefined();
    expect(done.usage).toEqual({ inputTokens: 31_000, outputTokens: 900, contextUsed: 10_400, contextLimit: 400_000, costUsd: "0.42" });

    // By itself, in the middle of an answer whose sub-agent still works: the mark is not the sub-agent's.
    const during = run([
      { type: "turn_start" },
      { type: "subagent_start", parentToolId: "a", agent: "one" },
      { type: "compaction", state: "done", before: 900_000, after: 20_000 },
    ], sent());
    expect(agent(during).blocks).toMatchObject([{ kind: "subagent", children: [] }, { kind: "compaction" }]);
    // Between two answers it starts no new one.
    expect(run([{ type: "compaction", state: "done" }], before).turns).toMatchObject([{ role: "user" }, { role: "agent", running: false, blocks: [{ kind: "compaction", state: "done" }] }]);
    expect(run([{ type: "compaction", state: "done" }]).turns).toEqual([]);
    // Stopped before it was ready.
    expect(run([{ type: "turn_end", sessionId: "s", interrupted: true }], working).turns[3]).toMatchObject({ interrupted: true, blocks: [{ state: "failed" }] });
  });

  it("ends a turn, keeps the session id and settles unfinished tools", () => {
    const s = run([{ type: "turn_start" }, { type: "tool_call", id: "t", name: "Bash", input: "{}" }, { type: "turn_end", sessionId: "sess", interrupted: false }], sent());
    expect(s.busy).toBe(false);
    expect(s.sessionId).toBe("sess");
    expect(agent(s).running).toBe(false);
    expect(agent(s).endedAt).not.toBeNull();
    expect(agent(s).blocks[0]).toMatchObject({ status: "error" });
  });

  it("marks an interrupted turn and clears pending permissions", () => {
    const s = run([{ type: "turn_start" }, { type: "text_delta", text: "pa" }, { type: "permission_request", id: "p", tool: "Bash", summary: "" }, { type: "turn_end", sessionId: null, interrupted: true }], sent());
    expect(agent(s).interrupted).toBe(true);
    expect(s.pending).toBeNull();
    expect(s.busy).toBe(false);
    expect(agent(s).blocks[0]).toEqual({ kind: "text", text: "pa" });
  });

  it("shows errors inline on the running turn and survives a following turn_end", () => {
    let s = run([{ type: "turn_start" }, { type: "error", message: "boom" }], sent());
    expect(agent(s).error).toBe("boom");
    s = run([{ type: "turn_end", sessionId: null, interrupted: false }], s);
    expect(agent(s).error).toBe("boom");
    expect(s.busy).toBe(false);
  });

  it("records a start failure (no turn yet) as a chat error and a failed command on the running turn", () => {
    const s = chatReducer(sent(), { type: "failed", message: "claude not found", at: 2000 });
    expect(s.error).toBe("claude not found");
    expect(s.busy).toBe(false);
    const s2 = chatReducer(run([{ type: "turn_start" }, { type: "text_delta", text: "x" }], sent()), { type: "failed", message: "gone", at: 3000 });
    expect(agent(s2)).toMatchObject({ running: false, error: "gone" });
  });

  it("a new user message after an ended turn opens a new agent turn on the first event", () => {
    let s = run([{ type: "turn_start" }, { type: "text_delta", text: "1" }, { type: "turn_end", sessionId: "s", interrupted: false }], sent());
    s = chatReducer(s, { type: "user_send", id: "u2", text: "dalej", attachments: ["/x.png"], at: 5000 });
    s = run([{ type: "turn_start" }, { type: "text_delta", text: "2" }], s);
    expect(s.turns.map((t) => t.role)).toEqual(["user", "agent", "user", "agent"]);
    expect(s.turns[2]).toMatchObject({ attachments: ["/x.png"] });
  });
});

describe("tool description", () => {
  it("classifies tools for the rows and chips", () => {
    expect(describeTool("Read", '{"file_path":"/p/src/queue.ts"}')).toMatchObject({ kind: "read", target: "queue.ts" });
    expect(describeTool("Edit", '{"file_path":"/p/a.ts"}')).toMatchObject({ kind: "edit", target: "a.ts" });
    expect(describeTool("Skill", '{"skill":"crm-db-rules"}')).toMatchObject({ kind: "skill", target: "crm-db-rules" });
    expect(describeTool("mcp__crm__get_task", "{}")).toMatchObject({ kind: "mcp", target: "crm · get_task" });
    expect(describeTool("Bash", '{"command":"pnpm test\\nx"}')).toMatchObject({ kind: "shell", target: "pnpm test\nx" });
    expect(describeTool("Task", '{"description":"Locate docs"}')).toMatchObject({ kind: "task", target: "Locate docs" });
    expect(describeTool("Read", "not json")).toMatchObject({ kind: "read" });
  });

  it("summarizes a turn including sub-agent tools", () => {
    const s = run(
      [
        { type: "turn_start" },
        { type: "tool_call", id: "1", name: "Read", input: '{"file_path":"a"}' },
        { type: "subagent_start", parentToolId: "t", agent: "x" },
        { type: "tool_call", id: "2", name: "Grep", input: '{"pattern":"q"}', parent: "t" },
        { type: "tool_call", id: "3", name: "Edit", input: '{"file_path":"/q.ts"}', parent: "t" },
        { type: "subagent_end", parentToolId: "t", agent: "x" },
      ],
      sent(),
    );
    expect(summarizeTools(agent(s).blocks)).toMatchObject({ read: 2, edited: ["q.ts"] });
  });

  it("formats worked time", () => {
    expect(workedLabel(45_000)).toBe("45 s");
    expect(workedLabel(3 * 60_000)).toBe("3 min");
  });
});

describe("edit diffs", () => {
  it("builds + and - lines from Edit and Write inputs", async () => {
    const { editDiff } = await import("./chatModel");
    const d = editDiff("Edit", JSON.stringify({ file_path: "/p/queue.ts", old_string: "a();", new_string: "b(1,\n  2);" }));
    expect(d).toMatchObject({ path: "/p/queue.ts", add: 2, del: 1 });
    expect(d!.lines.map((l) => l.sign + l.text)).toEqual(["-a();", "+b(1,", "+  2);"]);
    expect(editDiff("Write", JSON.stringify({ file_path: "n.md", content: "x" }))).toMatchObject({ add: 1, del: 0 });
    expect(editDiff("Read", "{}")).toBeNull();
  });
});

describe("subagent card", () => {
  const events: Ev[] = [
    { type: "turn_start" },
    { type: "tool_call", id: "t1", name: "Task", input: JSON.stringify({ description: "Locate docs", prompt: "Find the guide", subagent_type: "Explore" }) },
    { type: "subagent_start", parentToolId: "t1", agent: "Explore" },
    { type: "tool_call", id: "t2", name: "Read", input: JSON.stringify({ file_path: "/a/b/guide.md" }), parent: "t1" },
  ];
  const blocks = (s: ChatState) => agent(s).blocks;

  it("follows a running subagent live: task, current step, no result yet", () => {
    const cards = subagentCards(blocks(run(events)));
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ id: "t1", agent: "Explore", task: "Locate docs", status: "running", step: "guide.md", result: "" });
  });

  it("shows the result and done status once the task returns", () => {
    const s = run([
      ...events,
      { type: "tool_result", id: "t2", ok: true, output: "ok" },
      { type: "tool_result", id: "t1", ok: true, output: "Docs live in docs/guide.md" },
      { type: "subagent_end", parentToolId: "t1", agent: "Explore" },
    ]);
    expect(subagentCards(blocks(s))[0]).toMatchObject({ status: "done", result: "Docs live in docs/guide.md", step: "" });
  });

  it("marks a failed task as failed", () => {
    const s = run([...events, { type: "tool_result", id: "t1", ok: false, output: "boom" }, { type: "subagent_end", parentToolId: "t1", agent: "Explore" }]);
    expect(subagentCards(blocks(s))[0]).toMatchObject({ status: "failed", result: "boom" });
  });

  it("lists nested subagents too", () => {
    const s = run([
      ...events,
      { type: "tool_call", id: "t3", name: "Task", input: JSON.stringify({ description: "Deeper" }), parent: "t1" },
      { type: "subagent_start", parentToolId: "t3", agent: "Explore" },
    ]);
    expect(subagentCards(blocks(s)).map((c) => c.id)).toEqual(["t1", "t3"]);
  });
});

describe("last failed command", () => {
  const cmd = (id: string, ok: boolean): Ev[] => [
    { type: "tool_call", id, name: "Bash", input: JSON.stringify({ command: `cmd-${id}` }) },
    { type: "tool_result", id, ok, output: `out-${id}` },
  ];
  const end: Ev = { type: "turn_end", sessionId: null, interrupted: false };
  it("is the latest shell tool of the last turn that failed", () => {
    const s = run([{ type: "turn_start" }, ...cmd("a", true), ...cmd("b", false), end]);
    expect(lastFailedCommand(s)).toEqual({ id: `${agent(s).id}:b`, command: "cmd-b", output: "out-b" });
  });
  it("ignores failures that were followed by a success, other tools and empty chats", () => {
    expect(lastFailedCommand(run([{ type: "turn_start" }, ...cmd("a", false), ...cmd("b", true), end]))).toBeNull();
    expect(lastFailedCommand(run([{ type: "turn_start" }, { type: "tool_call", id: "r", name: "Read", input: "{}" }, { type: "tool_result", id: "r", ok: false, output: "x" }, end]))).toBeNull();
    expect(lastFailedCommand(emptyChat())).toBeNull();
  });
  it("is only where the agent stopped on it: not while it works, nor after it wrote what happened", () => {
    const failed = run([{ type: "turn_start" }, ...cmd("a", false)]);
    expect(lastFailedCommand(failed)).toBeNull();
    expect(lastFailedCommand(run([end], failed))).toMatchObject({ command: "cmd-a" });
    expect(lastFailedCommand(run([{ type: "text_delta", text: "Nie ma takiego folderu." }, end], failed))).toBeNull();
  });
});

describe("persistent mode status", () => {
  it("keeps the latest status of the run and survives a reset", () => {
    const status = { status: "active", round: 2, maxRounds: 5, elapsedMinutes: 1, maxMinutes: 10 } as const;
    const s = run([{ type: "persistent", status }]);
    expect(s.persistent).toEqual(status);
    expect(run([{ type: "reset" }], s).persistent).toEqual(status);
    expect(emptyChat().persistent).toBeNull();
  });
});
