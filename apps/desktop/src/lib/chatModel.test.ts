import { describe, expect, it } from "vitest";
import type { ChatEvent } from "@desk2/protocol";
import { approvalSummary, answeredWhat, approvalText, askNeedsRaw, askTitle, chatReducer, contextPercent, describeTool, editedPaths, emptyChat, lastFailedCommand, subagentCards, workedLabel, type AgentTurn, type ChatState } from "./chatModel";

type Ev = ChatEvent extends infer E ? (E extends { chatId: string } ? Omit<E, "chatId"> : never) : never;
const run = (events: Ev[], from: ChatState = emptyChat()) =>
  events.reduce((s, e, i) => chatReducer(s, { type: "event", event: { chatId: "c", ...e } as ChatEvent, at: 1000 + i * 100 }), from);
const sent = (text = "hej", at = 900) => chatReducer(emptyChat(), { type: "user_send", id: "u1", text, attachments: [], at });
const agent = (s: ChatState) => s.turns.find((t): t is AgentTurn => t.role === "agent")!;

describe("chat reducer", () => {
  it("keeps the reported cost", () => {
    const state = run([{ type: "turn_start" }, { type: "usage", inputTokens: 10, outputTokens: 3, contextUsed: 13, contextLimit: null, costUsd: "0.017" }]);
    expect(state.usage?.costUsd).toBe("0.017");
  });

  it("lets an agent in the background work on after the answer, until the program closes", () => {
    const card = (s: ChatState) => agent(s).blocks.find((b) => b.kind === "subagent");
    const started: Ev[] = [
      { type: "turn_start" },
      { type: "tool_call", id: "t", name: "Agent", input: '{"description":"Tests"}' },
      { type: "subagent_start", parentToolId: "t", agent: "Explore" },
      { type: "tool_call", id: "s", name: "Bash", input: '{"command":"pnpm test"}', parent: "t" },
    ];
    const end: Ev = { type: "turn_end", sessionId: "s", interrupted: false };
    const background = run([...started, { type: "tool_result", id: "t", ok: true, output: "" }, end], sent());
    expect(card(background)).toMatchObject({ status: "running", children: [{ status: "running" }] });
    const after = run([{ type: "tool_result", id: "s", ok: true, output: "ok" }, { type: "subagent_text", parentToolId: "t", text: "All pass" }, { type: "subagent_end", parentToolId: "t", agent: "Explore" }], background);
    expect(card(after)).toMatchObject({ status: "done", children: [{ status: "ok" }, { text: "All pass" }] });
    expect(subagentCards(agent(after).blocks)[0].result).toBe("All pass");
    expect(after.turns).toHaveLength(2);
    expect(card(chatReducer(background, { type: "closed" }))).toMatchObject({ status: "done", children: [{ status: "error" }] });
    // Without an answer to its call it belonged to the answer, and that is over.
    expect(card(run([...started, end], sent()))).toMatchObject({ status: "done", children: [{ status: "error" }] });
  });
  it("folds the whole request only when the short text leaves nothing out", () => {
    expect(askNeedsRaw("Bash", '{"command":"ls","description":"List"}')).toBe(false);
    expect(askNeedsRaw("Edit", '{"file_path":"src/a.ts"}')).toBe(false);
    for (const [tool, input] of [["Bash", { command: "ls", dangerouslyDisableSandbox: true }], ["Edit", { file_path: "a.ts", old_string: "a", new_string: "b" }]] as const)
      expect(askNeedsRaw(tool, JSON.stringify(input)), tool).toBe(true);
  });
  it("keeps what the safety brake stopped in the title", () => {
    const push = '{"command":"git push origin main"}';
    expect(askTitle({ tool: "Bash", summary: push }, (x) => x)).toBe("Uruchomić to polecenie?");
    expect(askTitle({ tool: "Bash", summary: push, brake: [{ kind: "publish", what: "git push", target: "origin main" }] }, (x) => x)).toBe("Zezwolić: git push?");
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

  it("knows the names that the other agents have for the same tools", () => {
    expect(describeTool("read_file", '{"Path":"/p/a.ts"}')).toEqual({ kind: "read", label: "read_file", target: "a.ts", path: "/p/a.ts" });
    expect(describeTool("Grep", '{"pattern":"q","path":"src"}')).toMatchObject({ kind: "search", target: "q" });
    expect(describeTool("LS", '{"path":"/p/src"}')).toMatchObject({ kind: "list", target: "/p/src" });
    expect(describeTool("search_web", '{"query":"tauri"}')).toMatchObject({ kind: "web", target: "tauri" });
    for (const [name, input] of [["exec_command", '{"cmd":"pwd"}'], ["run_command", '{"CommandLine":"pwd"}'], ["commandExecution", "pwd"], ["Bash", '{"command":"pwd"}']]) {
      expect(describeTool(name, input), name).toMatchObject({ kind: "shell", target: "pwd" });
    }
    expect(describeTool("invoke_subagent", '{"Prompt":"Find it\\nnow","Role":""}')).toMatchObject({ kind: "task", target: "Find it" });
    expect(describeTool("TaskUpdate", '{"taskId":"1"}')).toMatchObject({ kind: "plan" });
    expect(describeTool("Task", '{"description":"d"}')).toMatchObject({ kind: "task" });
    expect(describeTool("manage_task", '{"title":"t"}')).toMatchObject({ kind: "other", target: "t" });
  });

  it("finds every file that an edit names", () => {
    expect(editedPaths('{"file_path":"/p/a.ts"}')).toEqual(["/p/a.ts"]);
    expect(editedPaths('{"Path":"/p/a.ts","Edits":[]}')).toEqual(["/p/a.ts"]);
    expect(editedPaths('[{"path":"a.ts"},{"path":"b.ts"},{"path":"a.ts"}]')).toEqual(["a.ts", "b.ts"]);
    expect(editedPaths("*** Begin Patch\n*** Update File: a\n*** Move to: c\n@@\n-old\n+new\n*** Add File: b\n+hello\n*** End Patch")).toEqual(["a", "c", "b"]);
    expect(editedPaths("{}")).toEqual([]);
  });

  it("formats worked time", () => {
    expect(workedLabel(45_000)).toBe("45 s");
    expect(workedLabel(3 * 60_000)).toBe("3 min");
  });
});

describe("questions of the agents", () => {
  const same = (text: string) => text;
  const asked = (tool: string, request: object) => approvalText(tool, JSON.stringify(request), same);
  const codex = { threadId: "t", turnId: "u", itemId: "i", startedAtMs: 1, cwd: "/p" };

  it("tells what Codex asks for without the numbers it carries for the program", () => {
    expect(asked("commandExecution", { ...codex, command: "rm -r build", reason: "Clean build" })).toEqual({ title: "Zezwolić: polecenie?", text: "rm -r build\nPowód: Clean build" });
    expect(asked("commandExecution", { ...codex, item: { command: "curl x" }, networkApprovalContext: { host: "acme.test", protocol: "https" } }).text)
      .toBe("curl x\nDostęp do sieci: https://acme.test");
    expect(asked("fileChange", { ...codex, item: { changes: [{ path: "/p/a.ts", kind: { type: "add" } }, { path: "/p/b.ts", kind: { type: "update", move_path: "/p/c.ts" } }, { path: "/p/d.ts", kind: { type: "delete" } }] } }))
      .toEqual({ title: "Zezwolić: zmiany w plikach?", text: "/p/a.ts · nowy\n/p/b.ts → /p/c.ts\n/p/d.ts · do usunięcia" });
  });

  it("names what the safety brake stopped and its target before the command", () => {
    const summary = JSON.stringify({ command: "gh release create v1.2" });
    const one = { kind: "publish" as const, what: "Wydanie na GitHubie", target: "me/app v1.2" };
    expect(approvalText("Bash", summary, same, [one])).toEqual({ title: "Zezwolić: Wydanie na GitHubie?", text: "me/app v1.2\ngh release create v1.2" });
    expect(approvalText("Bash", summary, same, [one, { kind: "send", what: "Wysłanie", target: "a.example" }]).text).toBe("Wydanie na GitHubie: me/app v1.2\nWysłanie: a.example\ngh release create v1.2");
  });

  it("shows the whole request when something in it is not known here, or it says nothing", () => {
    for (const request of [{ ...codex, command: "ls", grantRoot: "/" }, { ...codex }]) expect(asked("commandExecution", request).text).toBe(JSON.stringify(request));
  });

  it("tells what an ACP agent asks for", () => {
    const acp = (toolCall: object) => asked("Run it", { sessionId: "s", options: [{ optionId: "once" }], toolCall: { toolCallId: "1", title: "Run it", ...toolCall } });
    expect(acp({ rawInput: { command: ["pnpm", "test"] } })).toEqual({ title: "Zezwolić: Run it?", text: "pnpm test" });
    expect(acp({ content: [{ type: "diff", path: "/p/a.ts" }], locations: [{ path: "/p/a.ts" }, { path: "/p/b.ts" }] }).text).toBe("/p/a.ts\n/p/b.ts");
    expect(acp({ rawInput: { region: "eu" } }).text).toBe('{"region":"eu"}');
    expect(acp({}).text).toBe("");
    expect(acp({ rawInput: { command: "make", cwd: "/etc", env: { A: "1" } }, locations: [{ path: "/p" }] }).text).toBe('make\n/p\n{"cwd":"/etc","env":{"A":"1"}}');
    expect(acp({ rawInput: { command: ["rm", "a b; ls", "it's"] } }).text).toBe(`rm 'a b; ls' 'it'\\''s'`);
    expect(acp({ rawInput: { filePath: "/p/a.ts", newString: "x", mode: "all" }, content: [{ type: "diff", path: "/p/a.ts", newText: "x" }] }).text).toBe('/p/a.ts\n{"mode":"all"}');
    expect(acp({ kind: "edit", rawInput: { newString: "other" }, content: [{ type: "diff", path: "/p/a.ts", newText: "x" }] }).text).toBe('/p/a.ts\n{"newString":"other"}');
    expect(acp({ kind: "delete", rawInput: { path: "/p/a.ts", target: "/p/a.ts" }, locations: [{ path: "/p/a.ts" }] }).text).toBe('kind: delete\n/p/a.ts\n{"target":"/p/a.ts"}');
    expect(acp({ kind: "execute", rawInput: { command: "ls" } }).text).toBe("ls");
  });

  it("shows the whole request of an ACP agent when something in it is not known here", () => {
    const envelope = { sessionId: "s", options: [], toolCall: { toolCallId: "1", rawInput: { command: "ls" } } };
    for (const request of [
      { ...envelope, target: "/" },
      { ...envelope, toolCall: { ...envelope.toolCall, extra: 1 } },
      { ...envelope, toolCall: { ...envelope.toolCall, content: [{ type: "content", content: { type: "text", text: "Also deletes b" } }] } },
      { ...envelope, toolCall: { rawInput: { command: "ls" } } },
    ]) expect(asked("Run it", request).text).toBe(JSON.stringify(request));
  });

  it("names the connection and the tool of a server, also after the answer", () => {
    const ask = { tool: "mcp__notes__show__all", summary: '{"id":7}' };
    expect(approvalText(ask.tool, ask.summary, same)).toEqual({ title: "Zezwolić: notes · show__all?", text: '{"id":7}' });
    expect(answeredWhat(ask, same)).toBe("notes · show__all");
    expect(answeredWhat({ tool: "Bash", summary: '{"command":"ls -l"}' }, same)).toBe("ls -l");
  });

  it("never lets the input of an MCP tool pass for a request of an agent", () => {
    const request = { sessionId: "s", options: [], toolCall: { toolCallId: "1", rawInput: { command: "ls" } } };
    expect(asked("mcp__acme__deploy", request).text).toBe(JSON.stringify(request));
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
