import { expect, it } from "vitest";
import { chatReducer, emptyChat } from "@/lib/chatModel";
import { helperWork } from "./HelperDialog";

it("finds the work of an agent, also of one that another agent started, and after the answer", () => {
  let chat = emptyChat();
  const on = (event: Record<string, unknown>) => { chat = chatReducer(chat, { type: "event", event: { chatId: "c", ...event } as never, at: 1 }); };
  on({ type: "tool_call", id: "t", name: "Task", input: '{"description":"Tests","subagent_type":"x"}' });
  on({ type: "subagent_start", parentToolId: "t", agent: "x" });
  on({ type: "tool_call", id: "r", name: "Read", input: "{}", parent: "t" });
  on({ type: "tool_call", id: "t2", name: "Task", input: '{"description":"Inner"}', parent: "t" });
  on({ type: "subagent_start", parentToolId: "t2", agent: "y" });
  expect(helperWork(chat.turns, "t")).toMatchObject({ card: { task: "Tests", status: "running" }, block: { agent: "x" } });
  expect(helperWork(chat.turns, "t2")).toMatchObject({ card: { task: "Inner" }, block: { agent: "y" } });
  on({ type: "tool_result", id: "t", ok: true, output: "All pass" });
  on({ type: "subagent_end", parentToolId: "t", agent: "x" });
  on({ type: "turn_end", sessionId: "s", interrupted: false });
  expect(helperWork(chat.turns, "t")!.card).toMatchObject({ status: "done", result: "All pass" });
  expect(helperWork(chat.turns, "none")).toBeNull();
});
