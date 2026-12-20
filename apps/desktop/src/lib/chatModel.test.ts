import { describe, expect, it } from "vitest";
import type { ChatEvent } from "@desk2/protocol";
import { approvalSummary, chatReducer, contextPercent, describeTool, emptyChat, summarizeTools, workedLabel, type AgentTurn, type ChatState } from "./chatModel";

type Ev = ChatEvent extends infer E ? (E extends { chatId: string } ? Omit<E, "chatId"> : never) : never;
const run = (events: Ev[], from: ChatState = emptyChat()) =>
  events.reduce((s, e, i) => chatReducer(s, { type: "event", event: { chatId: "c", ...e } as ChatEvent, at: 1000 + i * 100 }), from);
const sent = (text = "hej", at = 900) => chatReducer(emptyChat(), { type: "user_send", id: "u1", text, attachments: [], at });
const agent = (s: ChatState) => s.turns.find((t): t is AgentTurn => t.role === "agent")!;

describe("chat reducer", () => {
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
      { kind: "thinking", text: "hmm" },
      { kind: "text", text: "Cześć" },
    ]);
    expect(s.busy).toBe(true);
    expect(agent(s).running).toBe(true);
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

  it("nests everything between subagent_start and subagent_end under the sub-agent", () => {
    const s = run(
      [
        { type: "turn_start" },
        { type: "tool_call", id: "task1", name: "Task", input: "{}" },
        { type: "subagent_start", parentToolId: "task1", agent: "Explore" },
        { type: "tool_call", id: "r1", name: "Read", input: '{"file_path":"x.md"}' },
        { type: "text_delta", text: "found" },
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
        { type: "subagent_start", parentToolId: "b", agent: "two" },
        { type: "tool_call", id: "x", name: "Bash", input: '{"command":"ls"}' },
        { type: "subagent_end", parentToolId: "b", agent: "two" },
      ],
      sent(),
    );
    const one = agent(s).blocks[0] as Extract<ReturnType<typeof agent>["blocks"][number], { kind: "subagent" }>;
    expect(one.status).toBe("running");
    expect(one.children[0]).toMatchObject({ kind: "subagent", id: "b", status: "done" });
  });

  it("tracks the permission flow: pending, allowed, next pending", () => {
    let s = run([{ type: "turn_start" }, { type: "permission_request", id: "p1", tool: "Bash", summary: "rm x" }, { type: "permission_request", id: "p2", tool: "Edit", summary: "a.ts" }], sent());
    expect(s.pending).toEqual({ id: "p1", tool: "Bash", summary: "rm x" });
    s = chatReducer(s, { type: "permission_answered", id: "p1", allow: true });
    expect(agent(s).blocks[0]).toMatchObject({ id: "p1", state: "allowed" });
    expect(s.pending?.id).toBe("p2");
    s = chatReducer(s, { type: "permission_answered", id: "p2", allow: false });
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
        { type: "tool_call", id: "2", name: "Grep", input: '{"pattern":"q"}' },
        { type: "tool_call", id: "3", name: "Edit", input: '{"file_path":"/q.ts"}' },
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
