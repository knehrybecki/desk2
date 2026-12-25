import { describe, expect, it, vi } from "vitest";
import type { ChatEvent, Notice } from "@desk2/protocol";
import { ChatStore, type ChatBackend } from "./chatStore";
import { askedBy, sendAnswer } from "./noticeAnswer";

const QUESTION = JSON.stringify({ questions: [{ question: "Jaki kolor?", options: ["Zielony", "Czerwony"] }] });
const notice = (over: Partial<Notice> = {}): Notice => ({
  id: "n", chat: "s1", kind: "question", name: "", project: "", agent: "claude", child: false, at: 1, text: "Jaki kolor?", command: "", answers: [], request: "r1",
  via: "chat", cut: false, fresh: true, done: null, part: "waiting", card: true, muted: false, ...over,
});

async function asks(tool = "AskUserQuestion", summary = QUESTION) {
  const answerQuestion = vi.fn(async () => {});
  const answer = vi.fn(async () => {});
  const backend: ChatBackend = { start: vi.fn(async () => null), send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), answer, answerQuestion, close: vi.fn(async () => {}) };
  const store = new ChatStore(backend, () => 1000);
  const id = store.create({ id: "seschat:s1", cwd: "/p", projectPath: "/p", projectName: "p", tile: "s1" });
  await store.send(id, "zrób to");
  const event = (e: Record<string, unknown>) => { store.handleEvent({ chatId: id, ...e } as ChatEvent); store.flush(); };
  event({ type: "permission_request", id: "r1", tool, summary });
  return { store, answer, answerQuestion, event };
}
const tool = vi.fn(async () => {});

describe("an answer to a request", () => {
  it("reaches the agent once", async () => {
    const { store, answerQuestion } = await asks();
    expect(askedBy(store, notice())?.summary).toBe(QUESTION);
    expect(await sendAnswer(notice(), { text: "Zielony" }, store, tool)).toBe("sent");
    expect(answerQuestion).toHaveBeenCalledExactlyOnceWith("seschat:s1", "r1", { "Jaki kolor?": "Zielony" });
    expect(await sendAnswer(notice(), { text: "Czerwony" }, store, tool)).toBe("old");
    expect(answerQuestion).toHaveBeenCalledOnce();
  });
  it("is not sent when somebody has answered elsewhere, or another request waits now", async () => {
    const { store, answerQuestion, event } = await asks();
    expect(await sendAnswer(notice({ request: "r0" }), { text: "Zielony" }, store, tool)).toBe("old");
    event({ type: "permission_cancelled", id: "r1" });
    expect(await sendAnswer(notice(), { text: "Zielony" }, store, tool)).toBe("old");
    expect(answerQuestion).not.toHaveBeenCalled();
  });
  it("says why it was not taken, and the request still waits", async () => {
    const { store, answerQuestion } = await asks();
    answerQuestion.mockRejectedValueOnce("brak połączenia");
    expect(await sendAnswer(notice(), { text: "Zielony" }, store, tool)).toEqual({ failed: "brak połączenia" });
    expect(await sendAnswer(notice(), { text: "Zielony" }, store, tool)).toBe("sent");
  });
  it("is old when the agent does not wait for it any more", async () => {
    const { store, answer } = await asks("Bash", "ls");
    answer.mockRejectedValueOnce("unknown permission request");
    expect(await sendAnswer(notice({ kind: "approval" }), { allow: true }, store, tool)).toBe("old");
  });
  it("to one of Desk's own tools is told apart in the same way", async () => {
    const { store } = await asks();
    const n = notice({ kind: "approval", via: "tool", request: "t1" });
    expect(await sendAnswer(n, { allow: false }, store, tool)).toBe("sent");
    expect(tool).toHaveBeenCalledWith("t1", false);
    tool.mockRejectedValueOnce("no such pending MCP approval");
    expect(await sendAnswer(n, { allow: true }, store, tool)).toBe("old");
    tool.mockRejectedValueOnce("desk is locked");
    expect(await sendAnswer(n, { allow: true }, store, tool)).toEqual({ failed: "desk is locked" });
  });
});
