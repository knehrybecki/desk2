import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bot, ChatEvent } from "@desk2/protocol";
import { keepBotThreads, openBotThread } from "./botThread";
import { ChatStore, type ChatBackend } from "./chatStore";

const BOT = {
  id: "bot-reporter", createdMs: 1, name: "Reporter", avatar: "bot-blob-teal", prompt: "Pisz raporty", host: "local",
  agent: "claude", model: "opus", effort: "low", accountId: "claude-default", tokenBudget: 0, autoFailover: true,
  projectPath: "", triggers: [], permissions: { mode: "yolo", allowedTools: [] }, replies: [], paused: false,
} as unknown as Bot;
const WORLD = { bots: [BOT], projects: [], cleanDir: "/clean", home: "/home" };
const ID = `bot:${BOT.id}`;
const KEY = `desk2.bot.chat.${BOT.id}`;
const IDENTITY = "[Tożsamość bota]";
const DEAD = "No conversation found with session ID: agy-1";
const PAST = [
  { id: "u1", role: "user", text: "Zmień rutynę", attachments: [], at: 10 },
  { id: "a1", role: "agent", at: 11, running: false, interrupted: false, error: null, blocks: [{ kind: "text", text: "Ustawiłem na 7:30." }] },
];

const memory = () => {
  const data = new Map<string, string>();
  return {
    data,
    get length() { return data.size; },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    removeItem: (k: string) => void data.delete(k),
    setItem: (k: string, v: string) => void data.set(k, v),
  };
};

/** A Desk started again: the page's storage stays, the store and the agents are new. */
const start = (storage = memory()) => {
  vi.stubGlobal("localStorage", storage);
  const b = {
    start: vi.fn(async () => {}), send: vi.fn(async (_id: string, _text: string) => {}), interrupt: vi.fn(async () => {}),
    answer: vi.fn(async () => {}), close: vi.fn(async () => {}),
  } satisfies ChatBackend;
  const store = new ChatStore(b, () => 1000);
  keepBotThreads(store);
  const open = () => openBotThread(store, BOT, IDENTITY, "/work", WORLD);
  const events = (...list: object[]) => {
    for (const e of list) store.handleEvent({ chatId: ID, ...e } as ChatEvent);
    store.flush();
  };
  const answers = (text: string, sessionId: string) =>
    events({ type: "turn_start" }, { type: "text_delta", text }, { type: "turn_end", sessionId, interrupted: false });
  const lost = (message = DEAD, sessionId = "agy-1") =>
    events({ type: "turn_start" }, { type: "error", message }, { type: "turn_end", sessionId, interrupted: false });
  const resumed = () => (b.start.mock.calls as unknown[][]).map((c) => c[6]);
  const said = () => b.send.mock.calls.map((c) => c[1]);
  const turns = () => store.get(ID)!.chat.turns;
  const texts = () => turns().map((t) => (t.role === "user" ? t.text : t.blocks.map((x) => (x.kind === "text" ? x.text : x.kind)).join(" ")));
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { b, store, storage, open, events, answers, lost, resumed, said, turns, texts, settle };
};

const saved = (over: object = {}) => {
  const storage = memory();
  storage.setItem(KEY, JSON.stringify({ sessionId: "agy-1", turns: PAST, ...over }));
  return storage;
};

afterEach(() => vi.unstubAllGlobals());

describe("a bot whose conversation the agent does not have", () => {
  // 2026-12-23: a limit moved the bot to Antigravity, Desk restarted, and Claude got Antigravity's session.
  it("keeps whose session it saved, and does not give it to another agent after a restart", async () => {
    const first = start();
    first.open();
    first.store.configure(ID, { selectedModel: { agent: "gemini", program: "agy", id: "", name: "Gemini", efforts: [], effort: null }, account: undefined });
    await first.store.send(ID, "Zmień rutynę");
    first.answers("Ustawiłem na 7:30.", "agy-1");

    const again = start(first.storage);
    again.open();
    await again.store.send(ID, "Był raport?");
    expect(again.resumed()).toEqual([null]);
    expect(again.said()).toHaveLength(1);
    expect(again.said()[0]).toContain("Assistant: Ustawiłem na 7:30.");
    expect(again.said()[0]).toContain(IDENTITY);
    expect(again.texts()).toEqual(["Zmień rutynę", "Ustawiłem na 7:30.", expect.stringContaining("nie mógł wznowić"), "Był raport?"]);
  });

  it("goes on with the session of the same agent and account after a restart", async () => {
    const first = start();
    first.open();
    await first.store.send(ID, "Plan");
    first.answers("Mam plan.", "cl-1");

    const again = start(first.storage);
    again.open();
    await again.store.send(ID, "Dalej");
    expect(again.resumed()).toEqual(["cl-1"]);
    expect(again.texts()).toEqual(["Plan", "Mam plan.", "Dalej"]);
  });

  const onAuto = async (storage: ReturnType<typeof memory>, agent: string, question: string) => {
    const s = start(storage);
    Object.assign(s.b, { resolveAuto: vi.fn(async () => ({ agent, accountId: `${agent}-default`, model: "", effort: "", reason: "test", skipped: [] })) });
    openBotThread(s.store, { ...BOT, agent: "auto", model: "", effort: "" } as Bot, IDENTITY, "/work", WORLD);
    await s.store.send(ID, question);
    return s;
  };

  it("keeps the session of a bot on Auto after a restart when Auto picks the same agent", async () => {
    const first = await onAuto(memory(), "claude", "Plan");
    first.answers("Mam plan.", "cl-1");
    const again = await onAuto(first.storage, "claude", "Dalej");
    expect(again.resumed()).toEqual(["cl-1"]);
  });

  it("hands the conversation over when Auto picks another agent after a restart", async () => {
    const first = await onAuto(memory(), "claude", "Plan");
    first.answers("Mam plan.", "cl-1");
    const again = await onAuto(first.storage, "codex", "Dalej");
    expect(again.resumed()).toEqual([null]);
    expect(again.said()[0]).toContain("Assistant: Mam plan.");
  });

  it("sends the message again in a new conversation, once, and it stays in the chat once", async () => {
    const s = start(saved());
    s.open();
    await s.store.send(ID, "Był raport?");
    expect(s.resumed()).toEqual(["agy-1"]);
    s.lost();
    await s.settle();

    expect(s.resumed()).toEqual(["agy-1", null]);
    expect(s.said()).toHaveLength(2);
    expect(s.said()[1]).toContain("Był raport?");
    expect(s.said()[1]).toContain("Assistant: Ustawiłem na 7:30.");
    expect(s.said()[1]).toContain(IDENTITY);
    expect(s.texts()).toEqual(["Zmień rutynę", "Ustawiłem na 7:30.", expect.stringContaining("nie mógł wznowić"), "Był raport?"]);
    expect(s.store.get(ID)!.chat).toMatchObject({ busy: true, error: null });

    s.answers("Rutyna ruszyła o 7:41.", "cl-2");
    expect(s.texts().at(-1)).toBe("Rutyna ruszyła o 7:41.");
    expect(s.store.get(ID)!.chat).toMatchObject({ busy: false, sessionId: "cl-2", error: null });
    expect(s.turns().filter((t) => t.role === "user")).toHaveLength(2);
  });

  it("stays busy while it starts again, so a waiting message does not slip in between", async () => {
    const s = start(saved());
    s.open();
    await s.store.send(ID, "Był raport?");
    const seen: boolean[] = [];
    s.store.subscribe(() => seen.push(s.store.get(ID)!.chat.busy));
    s.lost();
    await s.settle();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(Boolean)).toBe(true);
  });

  it("does not try a third time", async () => {
    const s = start(saved());
    s.open();
    await s.store.send(ID, "Był raport?");
    s.lost();
    await s.settle();
    s.lost();
    await s.settle();
    expect(s.said()).toHaveLength(2);
    expect(s.store.get(ID)!.chat).toMatchObject({ busy: false, error: DEAD });
  });

  it("does not send again a message that the agent already worked on", async () => {
    const s = start(saved());
    s.open();
    await s.store.send(ID, "Zrestartuj usługę");
    s.events(
      { type: "turn_start" }, { type: "tool_call", id: "t1", name: "Bash", input: "{}" }, { type: "error", message: DEAD },
      { type: "turn_end", sessionId: "agy-1", interrupted: false },
    );
    await s.settle();
    expect(s.said()).toHaveLength(1);
    expect(s.store.get(ID)!.chat.busy).toBe(false);
  });

  it("knows what Codex says about it", async () => {
    const s = start(saved());
    s.open();
    await s.store.send(ID, "Był raport?");
    s.lost("no rollout found for thread id agy-1");
    await s.settle();
    expect(s.said()).toHaveLength(2);
  });

  it("gives the new conversation what Desk told about the message", async () => {
    const s = start(saved());
    s.open();
    s.store.note(ID, "[Desk: zmieniono rutynę]");
    await s.store.send(ID, "Zmień rutynę na 8:00");
    s.lost();
    await s.settle();
    expect(s.said()[1]).toContain("[Desk: zmieniono rutynę]");
  });

  it("leaves a stopped answer alone", async () => {
    const s = start(saved());
    s.open();
    await s.store.send(ID, "Był raport?");
    await s.store.interrupt(ID);
    s.lost();
    await s.settle();
    expect(s.said()).toHaveLength(1);
  });
});
