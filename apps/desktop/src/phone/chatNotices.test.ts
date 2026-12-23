import { describe, expect, it, vi } from "vitest";
import { ChatStore } from "@/lib/chatStore";
import { chatNotices } from "./chatNotices";

const CHAT = "seschat:a";

function setup() {
  const backend = { start: vi.fn(async () => null), send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), answer: vi.fn(async () => {}), answerQuestion: vi.fn(async () => {}), close: vi.fn(async () => {}) };
  const store = new ChatStore(backend);
  store.create({ id: CHAT, cwd: "/b", projectPath: "/b", projectName: "b", perm: "ask", tile: "a" });
  const notices = chatNotices();
  const look = () => {
    store.flush();
    return notices(store.getSnapshot());
  };
  const event = (e: object) => store.handleEvent({ chatId: CHAT, ...e } as never);
  const ends = (interrupted = false) => event({ type: "turn_end", sessionId: "x", interrupted });
  return { store, look, event, ends };
}

describe("chatNotices", () => {
  it("tells once that an agent asks and once that it has finished", async () => {
    const { store, look, event, ends } = setup();
    expect(look()).toEqual([]);
    await store.send(CHAT, "Usuń");
    expect(look()).toEqual([]);
    event({ type: "permission_request", id: "p1", tool: "Bash", summary: "{}", cwd: "/b" });
    expect(look().map((n) => n.kind)).toEqual(["waiting"]);
    expect(look()).toEqual([]);
    await store.answerPending(CHAT, "p1", true);
    event({ type: "permission_request", id: "p2", tool: "Bash", summary: "{}", cwd: "/b" });
    expect(look().map((n) => n.kind)).toEqual(["waiting"]);
    await store.answerPending(CHAT, "p2", true);
    event({ type: "text_delta", text: "Gotowe" });
    ends();
    expect(look().map((n) => n.kind)).toEqual(["finished"]);
    expect(look()).toEqual([]);
  });

  it("does not miss an answer that came between two looks", async () => {
    const { store, look, event, ends } = setup();
    look();
    await store.send(CHAT, "Cześć");
    event({ type: "text_delta", text: "Hej" });
    ends();
    expect(look().map((n) => n.kind)).toEqual(["finished"]);
  });

  it("is silent about an old conversation, a stopped agent and the view of a terminal", async () => {
    const old = setup();
    await old.store.send(CHAT, "Cześć");
    old.event({ type: "text_delta", text: "Hej" });
    old.ends();
    expect(old.look()).toEqual([]);

    const stopped = setup();
    stopped.look();
    await stopped.store.send(CHAT, "Pracuj");
    stopped.event({ type: "text_delta", text: "Już" });
    stopped.ends(true);
    expect(stopped.look()).toEqual([]);

    const { store, event } = setup();
    await store.send(CHAT, "Cześć");
    event({ type: "permission_request", id: "p1", tool: "Bash", summary: "{}", cwd: "/b" });
    store.flush();
    const [thread] = store.getSnapshot();
    expect(chatNotices()([thread])).toHaveLength(1);
    for (const over of [{ mirror: true }, { temporary: true }, { id: "bot-team:b1" }]) {
      expect(chatNotices()([{ ...thread, meta: { ...thread.meta, ...over } }])).toEqual([]);
    }
  });
});
