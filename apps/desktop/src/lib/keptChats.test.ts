import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatEvent, FileChange } from "@desk2/protocol";
import type { AgentTurn, Block, ToolBlock, Turn } from "./chatModel";
import { ChatStore, type ChatBackend } from "./chatStore";
import { conversationPreview, forgetTileChat, keptTurns, KeptChats, looseRows, moveTileChat, pastTiles, reopened, startAfresh, takeLoose, voiceRows } from "./keptChats";
import { fnThreadOptions, liveThreadOptions } from "./screenLive";
import type { ChatHistoryBackend, ChatHistoryIndexEntry } from "./chatHistory";
import { tileChatId } from "./tileChat";

const memory = (limit = Infinity) => {
  const data = new Map<string, string>();
  return {
    data,
    get length() { return data.size; },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    removeItem: (k: string) => void data.delete(k),
    setItem: (k: string, v: string) => {
      const size = [...data].reduce((n, [key, value]) => n + (key === k ? 0 : value.length), v.length);
      if (size > limit) throw new Error("QuotaExceededError");
      data.set(k, v);
    },
  };
};

const mk = (storage = memory()) => {
  let now = 1000;
  const b = {
    start: vi.fn(async () => {}), send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), answer: vi.fn(async () => {}), close: vi.fn(async () => {}),
  } satisfies ChatBackend;
  const store = new ChatStore(b, () => now);
  const kept = new KeptChats(store, storage);
  kept.connect();
  const talk = async (id: string, question: string, answer: string, sessionId: string, at: number) => {
    now = at;
    await store.send(id, question);
    for (const e of [{ type: "turn_start" }, { type: "text_delta", text: answer }, { type: "turn_end", sessionId, interrupted: false }]) store.handleEvent({ chatId: id, ...e } as ChatEvent);
    store.flush();
  };
  const create = (id: string, over: Partial<Parameters<ChatStore["create"]>[0]> = {}) => store.create({ id, cwd: "/chat", projectPath: null, projectName: "", ...over });
  const createTile = (slug: string) => create(`seschat:${slug}`, { tile: slug, cwd: "/p", projectPath: "/p", projectName: "p", account: "claude-work", mirror: false });
  return { store, kept, b, storage, talk, create, createTile, at: (t: number) => { now = t; } };
};

afterEach(() => vi.unstubAllGlobals());

describe("KeptChats", () => {
  it("knows after a restart the name of a tile's chat that nobody opened yet, until the tile is forgotten", async () => {
    const first = mk();
    first.createTile("p1");
    await first.talk("seschat:p1", "Napraw koszyk", "Dobrze.", "s1", 2000);
    await first.talk("seschat:p1", "Włącz logowanie przez Google", "Gotowe.", "s1", 3000);
    const again = mk(first.storage);
    expect(again.store.get("seschat:p1")).toBeUndefined();
    expect([...again.kept.tileNames()]).toEqual([["p1", "Włącz logowanie przez Google"]]);
    again.storage.removeItem("desk2.loose.seschat:p1");
    expect(again.kept.tileNames().size).toBe(0);
  });

  it("brings back open tabs after a restart and continues the same agent session", async () => {
    const first = mk();
    first.create("c1");
    await first.talk("c1", "Plan urlopu", "Najpierw terminy.", "sess-1", 2000);
    first.store.rename("c1", "Plan urlopu");

    const again = mk(first.storage);
    const t = again.store.get("c1")!;
    expect(t.meta).toMatchObject({ title: "Plan urlopu", started: false, tile: null });
    expect(t.chat.turns).toHaveLength(2);
    expect(t.chat).toMatchObject({ busy: false, sessionId: "sess-1" });

    await again.talk("c1", "Skonfiguruj serwer pocztowy", "Gotowe", "sess-1", 3000);
    expect(again.store.get("c1")!.meta).toMatchObject({ title: "Plan urlopu", titleSource: "manual" });
    expect(again.b.start).toHaveBeenCalledWith("c1", "claude", "/chat", expect.anything(), expect.anything(), expect.anything(), "sess-1");
  });

  it("keeps a closed conversation on the list and opens it with its messages", async () => {
    const { store, kept, create, talk, storage } = mk();
    create("c1");
    await talk("c1", "Pierwsza", "ok", "s1", 2000);
    create("c2");
    await talk("c2", "Druga", "ok", "s2", 3000);
    await store.close("c1");
    expect(kept.loose().map((r) => r.title)).toEqual(["Druga", "Pierwsza"]);

    const again = mk(storage);
    expect(again.store.getSnapshot().map((t) => t.meta.id)).toEqual(["c2"]);
    expect(again.kept.open("c1")).toBe(true);
    expect(again.store.get("c1")!.chat.turns).toHaveLength(2);
  });

  it("stops an answer that was running when the app ended", async () => {
    const first = mk();
    first.create("c1");
    await first.store.send("c1", "Długie zadanie");
    first.store.handleEvent({ chatId: "c1", type: "turn_start" } as ChatEvent);
    first.store.flush();

    const t = mk(first.storage).store.get("c1")!;
    expect(t.chat.busy).toBe(false);
    expect(t.chat.turns.at(-1)).toMatchObject({ role: "agent", running: false, interrupted: true });
  });

  it("keeps the chat of a tile for when the tile is shown again, outside Rozmowy", async () => {
    const first = mk();
    first.createTile("p-1");
    await first.talk("seschat:p-1", "Popraw koszyk", "Gotowe.", "sess-1", 2000);
    expect(first.kept.loose()).toEqual([]);

    const again = mk(first.storage);
    expect(again.store.getSnapshot()).toEqual([]);
    expect(again.kept.find("sess-1")).toMatchObject({ id: "seschat:p-1", tile: "p-1", title: "Popraw koszyk" });
    expect(again.kept.open("seschat:p-1")).toBe(true);
    expect(again.store.get("seschat:p-1")!).toMatchObject({ meta: { tile: "p-1", mirror: false, account: "claude-work", started: false }, chat: { sessionId: "sess-1" } });
    expect(again.store.get("seschat:p-1")!.chat.turns).toHaveLength(2);
    expect(again.kept.open("seschat:p-2")).toBe(false);
  });

  it("moves the chat of a tile that wakes up under another slug, over the empty chat of the new tile", async () => {
    const { store, kept, createTile, talk } = mk();
    createTile("p-1");
    await talk("seschat:p-1", "Popraw koszyk", "Gotowe.", "sess-1", 2000);
    await store.close("seschat:p-1");
    const put = kept.carry("p-1");
    createTile("p-2");
    put("p-2");
    expect(store.getSnapshot().map((t) => t.meta.id)).toEqual(["seschat:p-2"]);
    expect(store.get("seschat:p-2")!).toMatchObject({ meta: { tile: "p-2", title: "Popraw koszyk" }, chat: { sessionId: "sess-1", turns: [{ text: "Popraw koszyk" }, { role: "agent" }] } });
    kept.carry("nothing")("p-3");
    expect(store.get("seschat:p-3")).toBeUndefined();
  });

  it("follows a session to another account: the words stay, the old tile's chat does not", async () => {
    const { store, createTile, talk, storage } = mk();
    createTile("p-1");
    await talk("seschat:p-1", "Popraw koszyk", "Gotowe.", "sess-1", 2000);
    // The new tile may be on the screen already, with an empty chat.
    createTile("p-1-b");
    moveTileChat("p-1", "p-1-b", "claude-biuro");
    expect(store.get("seschat:p-1")).toBeUndefined();
    expect(store.get("seschat:p-1-b")!).toMatchObject({
      meta: { tile: "p-1-b", account: "claude-biuro", title: "Popraw koszyk" },
      chat: { sessionId: "sess-1", turns: [{ text: "Popraw koszyk" }, { role: "agent" }] },
    });
    expect(storage.getItem("desk2.loose.seschat:p-1")).toBeNull();
    expect(storage.getItem("desk2.loose.seschat:p-1-b")).toContain("Popraw koszyk");
  });

  it("waits for the old tile's chat to finish closing before the moved tile resumes the same session id", async () => {
    const open = new Map<string, string | null>();
    let releaseClose!: () => void;
    const b: ChatBackend = {
      start: vi.fn(async (id, _a, _cwd, _m, _e, _p, resume) => {
        if (resume && [...open.values()].includes(resume)) throw new Error("Ta rozmowa jest już otwarta.");
        open.set(id, resume);
      }),
      send: vi.fn(async () => {}),
      interrupt: vi.fn(async () => {}),
      answer: vi.fn(async () => {}),
      close: vi.fn((id) => new Promise<void>((resolve) => {
        releaseClose = () => { open.delete(id); resolve(); };
      })),
    };
    const store = new ChatStore(b);
    const kept = new KeptChats(store, memory());
    const stop = kept.connect();
    try {
      store.create({ id: "seschat:p-1", tile: "p-1", cwd: "/p", projectPath: "/p", projectName: "p", account: "claude-work", mirror: false });
      await store.send("seschat:p-1", "Start");
      store.handleEvent({ chatId: "seschat:p-1", type: "turn_end", sessionId: "sess-move-1", interrupted: false });
      store.flush();
      open.set("seschat:p-1", "sess-move-1");

      moveTileChat("p-1", "p-1-b", "claude-biuro");
      const nextSend = store.send("seschat:p-1-b", "Kontynuuj");
      // The new tile must NOT start while the old tile still holds sess-move-1.
      await Promise.resolve();
      expect(b.start).toHaveBeenCalledTimes(1);
      releaseClose();
      await nextSend;
      expect(b.start).toHaveBeenCalledTimes(2);
      expect(store.get("seschat:p-1-b")!.chat.error).toBeNull();
    } finally {
      stop();
    }
  });

  it("does not duplicate a terminal-resumed session id into the moved tile chat", async () => {
    const { store, createTile, talk } = mk();
    createTile("p-1");
    await talk("seschat:p-1", "Popraw koszyk", "Gotowe.", "sess-term-1", 2000);
    moveTileChat("p-1", "p-1-b", "claude-biuro", { terminalResume: "sess-term-1" });
    expect(store.get("seschat:p-1-b")!.chat.sessionId).toBeNull();
  });

  it("gives a closed chat back whole, under another slug too, and never over a conversation that is there", async () => {
    const first = mk();
    first.createTile("p-1");
    await first.store.configure("seschat:p-1", { managerMode: true });
    await first.talk("seschat:p-1", "Popraw koszyk", "Gotowe.", "sess-1", 2000);
    const raw = first.kept.pack("p-1")!;
    expect(first.kept.all()).toMatchObject([{ id: "seschat:p-1", manager: true }]);
    await first.store.close("seschat:p-1");
    // Not on the screen: what is on the disk.
    expect(JSON.parse(first.kept.pack("p-1")!).sessionId).toBe("sess-1");
    expect(first.kept.pack("nothing")).toBeNull();

    const again = mk();
    again.kept.unpack("p-2", raw);
    again.createTile("p-2");
    again.kept.revive("p-2");
    expect(again.store.get("seschat:p-2")).toMatchObject({ meta: { tile: "p-2", title: "Popraw koszyk", managerMode: true, account: "claude-work" }, chat: { sessionId: "sess-1", turns: [{ role: "user" }, { role: "agent" }] } });
    await again.talk("seschat:p-2", "Dalej", "Już.", "sess-1", 3000);
    again.kept.unpack("p-2", raw);
    again.kept.revive("p-2");
    expect(again.store.get("seschat:p-2")!.chat.turns).toHaveLength(4);
    again.kept.unpack("p-3", "{");
    again.kept.revive("p-3");
    expect(again.store.get("seschat:p-3")).toBeUndefined();
  });

  it("starts empty when a new session takes the slug", async () => {
    const { store, kept, createTile, talk, storage } = mk();
    vi.stubGlobal("localStorage", storage);
    createTile("p-1");
    await talk("seschat:p-1", "Popraw koszyk", "Gotowe.", "sess-1", 2000);
    await store.close("seschat:p-1");
    forgetTileChat("p-1");
    expect(kept.open("seschat:p-1")).toBe(false);
    expect(kept.find("sess-1")).toBeUndefined();
  });

  it("does not bring back what was there before \"/clear\"", async () => {
    const { store, kept, createTile, talk, storage } = mk();
    createTile("p-1");
    await talk("seschat:p-1", "Popraw koszyk", "Gotowe.", "sess-1", 2000);
    expect(store.clear("seschat:p-1")).toBe(true);
    expect(mk(storage).kept.open("seschat:p-1")).toBe(false);
    expect(kept.find("sess-1")).toBeUndefined();

    await talk("seschat:p-1", "Popraw stopkę", "Gotowe.", "sess-2", 3000);
    expect(mk(storage).kept.find("sess-2")).toMatchObject({ title: "Popraw stopkę" });
  });

  it("leaves a conversation whose history had to go, but not its session", async () => {
    const { store, kept, create, talk, storage } = mk();
    create("c1");
    await talk("c1", "Plan", "ok", "s1", 2000);
    await store.close("c1");
    const stored = JSON.parse(storage.getItem("desk2.loose.c1")!);
    storage.setItem("desk2.loose.c1", JSON.stringify({ ...stored, turns: [] }));
    kept.open("c1");
    store.rename("c1", "Plan urlopu");
    expect(mk(storage).kept.open("c1")).toBe(true);
  });

  it("never writes views of a terminal, bots and temporary conversations", async () => {
    const { create, talk, storage, kept } = mk();
    create("tile:a", { tile: "a", mirror: false });
    create("bot:b");
    create("tmp", { temporary: true });
    for (const id of ["tile:a", "bot:b", "tmp"]) await talk(id, "tajne", "ok", id, 2000);
    expect(kept.loose()).toEqual([]);
    expect([...storage.data.values()].join()).not.toContain("tajne");
  });

  it("keeps a temporary conversation once the owner decides to", async () => {
    const { store, create, talk, kept } = mk();
    create("tmp", { temporary: true });
    await talk("tmp", "Pomysł", "ok", "s", 2000);
    store.keep("tmp");
    expect(kept.loose().map((r) => r.title)).toEqual(["Pomysł"]);
  });

  it("removes a conversation and can take that back", async () => {
    const { store, create, talk, kept, storage } = mk();
    create("c1");
    await talk("c1", "Stara", "ok", "s1", 2000);
    const undo = kept.remove("c1");
    expect(store.get("c1")).toBeUndefined();
    expect(kept.loose()).toEqual([]);
    expect(mk(storage).kept.loose()).toEqual([]);
    undo();
    expect(kept.loose().map((r) => r.title)).toEqual(["Stara"]);
    expect(kept.open("c1")).toBe(true);
  });

  // 2026-12-23: the storage of the owner was full, every later write was lost, and the Manager started anew.
  it("keeps the session of an open conversation although the storage is full of open ones", async () => {
    const first = mk(memory(9_000));
    first.createTile("lead");
    first.createTile("other");
    await first.talk("seschat:other", "Długa praca", "x".repeat(3_000), "sess-other", 2000);
    for (let i = 0; i < 8; i++) await first.talk("seschat:lead", `Zadanie ${i}`, "y".repeat(1_000), "sess-old", 3000 + i);
    // Another account: a new conversation, whose id comes with its first answer.
    first.store.configure("seschat:lead", { account: "firma2" });
    await first.talk("seschat:lead", "Kontynuuj", "z".repeat(2_000), "sess-new", 4000);

    const again = mk(first.storage);
    again.kept.revive("lead");
    again.kept.revive("other");
    expect(again.store.get("seschat:lead")!.chat.sessionId).toBe("sess-new");
    expect(again.store.get("seschat:lead")!.chat.turns.at(-1)).toMatchObject({ role: "agent", blocks: [{ text: "z".repeat(2_000) }] });
    expect(again.store.get("seschat:other")!.chat.sessionId).toBe("sess-other");
  });

  it("knows the session in the middle of the first answer", async () => {
    const first = mk();
    first.create("c1");
    await first.store.send("c1", "Długie zadanie");
    first.store.handleEvent({ chatId: "c1", type: "turn_start" });
    first.store.handleEvent({ chatId: "c1", type: "session", sessionId: "sess-1" });
    first.store.flush();

    const again = mk(first.storage);
    expect(again.store.get("c1")!.chat).toMatchObject({ sessionId: "sess-1", busy: false });
  });

  describe("without a known session after a restart", () => {
    const lost = async (known?: ChatBackend["known"]) => {
      const first = mk();
      first.create("c1", { account: "claude-default" });
      await first.talk("c1", "Plan", "Mam plan.", "sess-1", 2000);
      const raw = JSON.parse(first.storage.getItem("desk2.loose.c1")!);
      first.storage.setItem("desk2.loose.c1", JSON.stringify({ ...raw, sessionId: null }));
      const again = mk(first.storage);
      if (known) Object.assign(again.b, { known });
      return again;
    };
    const resumed = (b: { start: { mock: { calls: unknown[][] } } }) => b.start.mock.calls.map((c) => c[6]);

    it("goes on with the one the core remembers", async () => {
      const known = vi.fn(async () => "sess-1");
      const { store, b } = await lost(known);
      await store.send("c1", "Dalej");
      expect(known).toHaveBeenCalledWith("c1", "claude", "claude-default");
      expect(resumed(b)).toEqual(["sess-1"]);
      expect(b.send).toHaveBeenCalledWith("c1", "Dalej", []);
      expect(store.get("c1")!.chat.turns).toHaveLength(3);
    });

    it("says so in the conversation when there is none, and hands over what was said", async () => {
      const { store, b } = await lost(async () => null);
      await store.send("c1", "Dalej");
      expect(resumed(b)).toEqual([null]);
      const { turns } = store.get("c1")!.chat;
      expect(turns.map((t) => t.role)).toEqual(["user", "agent", "agent", "user"]);
      expect(turns[2]).toMatchObject({ running: false, blocks: [{ kind: "text", text: expect.stringContaining("nie mógł wznowić") }] });
      const sent = (b.send.mock.calls as unknown[][])[0][1];
      expect(sent).toContain("Assistant: Mam plan.");
      expect(sent).not.toContain("nie mógł wznowić");
    });

    it("does not try a conversation again that the agent does not have", async () => {
      const { store, b } = await lost(vi.fn(async () => "sess-1"));
      await store.send("c1", "Dalej");
      const events = (...list: object[]) => {
        for (const e of list) store.handleEvent({ chatId: "c1", ...e } as ChatEvent);
        store.flush();
      };
      events({ type: "turn_start" }, { type: "error", message: "No conversation found with session ID: sess-1" }, { type: "turn_end", sessionId: "sess-1", interrupted: false });
      await new Promise((r) => setTimeout(r, 0));
      // The same message goes to a new conversation by itself.
      expect(resumed(b)).toEqual(["sess-1", null]);
      events({ type: "turn_start" }, { type: "text_delta", text: "Jestem." }, { type: "turn_end", sessionId: "sess-2", interrupted: false });
      expect(store.get("c1")!.chat.sessionId).toBe("sess-2");
      expect(store.get("c1")!.chat.turns.filter((t) => t.role === "user")).toHaveLength(2);
    });
  });

  it("gives up the shown history of the oldest conversation when the storage is full", async () => {
    const { store, create, talk, kept } = mk(memory(2650));
    for (const [i, id] of ["c1", "c2", "c3"].entries()) {
      create(id);
      await talk(id, "Pytanie " + id, "x".repeat(500), "s-" + id, 2000 + i);
      await store.close(id);
    }
    expect(kept.loose().map((r) => r.title)).toEqual(["Pytanie c3", "Pytanie c2", "Pytanie c1"]);
    kept.open("c3");
    expect(store.get("c3")!.chat.turns).toHaveLength(2);
    kept.open("c1");
    expect(store.get("c1")!.chat).toMatchObject({ turns: [], sessionId: "s-c1" });
  });
});

describe("\"/clear\" in Rozmowy", () => {
  it("keeps the conversation on the list and asks for the card of the new, empty one", async () => {
    vi.stubGlobal("window", new EventTarget());
    const { store, kept, create, talk } = mk();
    create("c1", { title: "" });
    await talk("c1", "Plan", "ok", "s1", 2000);
    takeLoose();
    startAfresh(store, store.get("c1")!);
    expect(store.get("c1")).toBeUndefined();
    const [next] = store.getSnapshot();
    expect(next.chat.turns).toEqual([]);
    expect(takeLoose()).toBe(next.meta.id);
    expect(kept.loose().map((r) => r.title)).toEqual(["Plan"]);
  });
});

describe("what is kept of a conversation", () => {
  const change = (path: string, size: number): FileChange => ({ path, kind: "update", added: 1, removed: 0, hunks: [{ old: 1, new: 1, lines: ["+" + "x".repeat(size - 1)] }] });
  const edit = (id: string, size: number, more: Partial<ToolBlock> = {}): ToolBlock => ({ kind: "tool", id, name: "Edit", input: "{}", status: "ok", changes: [change(`${id}.ts`, size)], ...more });
  const answer = (id: string, blocks: Block[], more: Partial<AgentTurn> = {}): AgentTurn => ({ id, role: "agent", blocks, running: false, interrupted: false, at: 1, endedAt: 2, error: null, ...more });
  const lines = (turns: Turn[]) => turns.flatMap((t) => (t.role === "agent" ? t.blocks : [])).flatMap((b) => (b.kind === "subagent" ? b.children : [b]))
    .flatMap((b) => (b.kind === "tool" ? b.changes ?? [] : [])).map((c) => [c.path, c.hunks.length, !!c.cut]);

  it("is the last turns, with the changed lines of the newest answers and the counts of all", () => {
    const turns = [answer("1", [edit("old", 60_000)]), answer("2", [edit("first", 30_000), { kind: "subagent", id: "s", agent: "a", status: "done", children: [edit("inner", 30_000)] }, edit("last", 30_000)])];
    const kept = keptTurns(turns);
    expect(lines(kept)).toEqual([["old.ts", 0, true], ["first.ts", 1, false], ["inner.ts", 1, false], ["last.ts", 1, false]]);
    expect((kept[0] as AgentTurn).blocks[0]).toMatchObject({ changes: [{ added: 1 }] });
    expect(lines(turns)[0]).toEqual(["old.ts", 1, false]);

    const [long] = keptTurns([answer("1", [edit("a", 10, { output: "y".repeat(5_000) })])]) as AgentTurn[];
    expect((long.blocks[0] as ToolBlock).output).toHaveLength(4_002);
    expect(keptTurns(Array.from({ length: 70 }, (_, i) => answer(String(i), []))).map((t) => t.id)).toEqual(Array.from({ length: 70 }, (_, i) => String(i)));
  });

  it("opens again with nothing at work", () => {
    const card: Block = { kind: "subagent", id: "t", agent: "Explore", status: "running", children: [edit("b", 5, { status: "running" })] };
    const call: Block = { kind: "tool", id: "t", name: "Agent", input: "{}", status: "ok" };
    expect(reopened("c", [answer("1", [call, card])]).turns[0]).toMatchObject({ blocks: [{}, { status: "done", children: [{ status: "error" }] }] });
    expect(reopened("c", [answer("1", [call, card], { running: true, endedAt: null })])).toMatchObject({ busy: false, turns: [{ running: false, interrupted: true, blocks: [{}, { status: "done" }] }] });
    expect(reopened("c", [])).toMatchObject({ busy: false, turns: [] });
  });
});

describe("looseRows", () => {
  it("lists every conversation once, newest first", async () => {
    const { store, create, talk, kept, at } = mk();
    create("c1");
    await talk("c1", "Otwarta", "ok", "s1", 5000);
    create("c2");
    await talk("c2", "Zamknięta", "ok", "s2", 3000);
    await store.close("c2");
    at(9000);
    create("c3");
    const rows = looseRows(store.getSnapshot(), kept.loose(), [
      { id: "s2", title: "Zamknięta", modifiedMs: 3000 },
      { id: "s9", title: "Z terminala", modifiedMs: 4000 },
    ]);
    expect(rows.map((r) => [r.id, r.title, r.open])).toEqual([
      ["c3", "", true], ["c1", "Otwarta", true], ["session:s9", "Z terminala", false], ["c2", "Zamknięta", false],
    ]);
  });

  it("persists preview/byMe and live screen command, duration and actions across close", async () => {
    const { store, create, talk, kept, at } = mk();
    create("c1");
    await talk("c1", "Czym różni się faktura od paragonu", "Paragon bez NIP nie wystarczy.", "s1", 2_000);
    await store.close("c1");

    at(10_000);
    create("live-1", { title: "Ekran na żywo", screen: true });
    await store.send("live-1", "Zegar komputera: dziś.\n\nUżytkownik: Otwórz Brave i znajdź lot do Rzymu");
    at(190_000);
    for (const e of [
      { type: "turn_start" },
      { type: "text_delta", text: '{"actions":[{"type":"open","app":"Brave","why":"lot"},{"type":"click","x":10,"y":20,"why":"Szukaj"}],"done":true,"say":"Gotowe."}' },
      { type: "turn_end", sessionId: "s-live", interrupted: false },
    ]) store.handleEvent({ chatId: "live-1", ...e } as ChatEvent);
    store.flush();
    await store.close("live-1");

    const transcripts = [{ id: "s-live", title: "Ekran", modifiedMs: 190_000 }];
    const rows = looseRows(store.getSnapshot(), kept.loose(), transcripts);
    expect(rows.map((r) => r.id)).toEqual(["c1"]);
    expect(rows[0]).toMatchObject({ preview: "Paragon bez NIP nie wystarczy.", byMe: false });
    expect(voiceRows(store.getSnapshot(), kept.loose(), transcripts)).toHaveLength(1);
    expect(voiceRows(store.getSnapshot(), kept.loose(), transcripts)[0]).toMatchObject({
      id: "live-1",
      screenLive: true,
      liveCommand: "Otwórz Brave i znajdź lot do Rzymu",
      liveDurationMs: 180_000,
      liveActions: 2,
      preview: "Gotowe.",
      byMe: false,
    });
  });

  it("shows a conversation held by voice only on the voice list, however it is known", async () => {
    const first = mk();
    first.create("c1");
    await first.talk("c1", "Plan urlopu", "ok", "s1", 1_000);
    first.create("fn", fnThreadOptions("/chat", "Co to za błąd?"));
    await first.talk("fn", "Co to za błąd?", "Brak uprawnień.", "s-fn", 2_000);
    first.create("live", liveThreadOptions("/chat"));
    await first.talk("live", "Użytkownik: Otwórz pocztę", "{}", "s-live", 3_000);
    const transcripts = [
      { id: "s-fn", title: "Co to za błąd?", modifiedMs: 2_000 },
      { id: "s-live", title: "Jesteś agentem", modifiedMs: 3_000 },
      { id: "s-call", title: "Otwórz przeglądarkę", modifiedMs: 4_000, voice: true },
      { id: "s-old", title: "mRozmawiamy wyłącznie po polsku, od pierwszego słowa, także wtedy, gdy…", modifiedMs: 5_000 },
      { id: "s9", title: "Z terminala", modifiedMs: 6_000 },
    ];
    const lists = ({ store, kept }: ReturnType<typeof mk>) =>
      [looseRows, voiceRows].map((of) => of(store.getSnapshot(), kept.loose(), transcripts).map((r) => r.id));
    const apart = [["session:s9", "c1"], ["session:s-old", "session:s-call", "live", "fn"]];
    expect(lists(first)).toEqual(apart);
    // Closed, and after a restart.
    await first.store.close("live");
    expect(lists(first)).toEqual(apart);
    const again = mk(first.storage);
    expect(lists(again)).toEqual(apart);
    // More rights given to it later do not bring it to Rozmowy.
    again.kept.open("fn");
    await again.store.configure("fn", { perm: "ask", cwd: "/chat" });
    expect(looseRows(again.store.getSnapshot(), again.kept.loose(), []).map((r) => r.id)).toEqual(["c1"]);
  });

  it("finds the held-Fn questions kept from before they had a mark, but not a read-only talk begun on the phone", async () => {
    const entry = (id: string): ChatHistoryIndexEntry => ({
      id, kind: "loose", meta: { title: id, projectName: "", projectPath: null, cwd: "", perm: "read", createdAt: 1 },
      sessionId: `s-${id}`, usage: null, at: 2, turnCount: 1, byteSize: 1, updatedAt: 2,
    });
    const shot = { fn: ["/support/desk/live/live-17.png"], phone: ["/support/desk/files/zdjecie.png"] };
    const all = { fn: entry("fn"), phone: entry("phone") };
    const history = {
      list: async () => Object.values(all),
      read: async (id: "fn" | "phone") => ({
        ...all[id], startOffset: 0, totalTurns: 1, hasMore: false, hasMoreInTranscript: false, recoveredComplete: true,
        turns: [{ id: "u1", role: "user", text: "Co to?", attachments: shot[id], at: 1 }] as Turn[],
      }),
      patchMeta: vi.fn(async () => null),
    } as unknown as ChatHistoryBackend;
    const store = new ChatStore({ start: async () => {}, send: async () => {}, interrupt: async () => {}, answer: async () => {}, close: async () => {} }, () => 10);
    const kept = new KeptChats(store, memory(), history);
    const stop = kept.connect();
    try {
      await kept.syncFromDisk();
      await kept.backfillLiveMetadata();
      expect(looseRows([], kept.loose(), []).map((r) => r.id)).toEqual(["phone"]);
      expect(voiceRows([], kept.loose(), []).map((r) => r.id)).toEqual(["fn"]);
      expect(history.patchMeta).toHaveBeenCalledWith("fn", { meta: expect.objectContaining({ title: "fn", voice: true }) });
    } finally {
      stop();
    }
  });

  it("gives no card in Rozmowy to one held by voice that was looked at last before the update", async () => {
    const first = mk();
    first.create("live", { title: "Ekran na żywo", screen: true });
    await first.talk("live", "Użytkownik: Otwórz pocztę", "{}", "s-live", 3_000);
    first.kept.tabs.show("live");
    expect(mk(first.storage).kept.tabs.get()).toEqual({ ids: [], active: "" });
  });

  it("preserves filenames and math in preview while stripping paired Markdown", () => {
    const turns: Turn[] = [{
      id: "a1", role: "agent", at: 1, endedAt: 2, running: false, interrupted: false, error: null,
      blocks: [{ kind: "text", text: "Sprawdź **ważny** plik `raport_sprzedazy_2026.xlsx`, wynik 2*3*4 i _kursywę_ oraz ~~stare~~ (~100 zł)." }],
    }];
    expect(conversationPreview(turns)).toEqual({
      preview: "Sprawdź ważny plik raport_sprzedazy_2026.xlsx, wynik 2*3*4 i kursywę oraz stare (~100 zł).",
      byMe: false,
    });
  });

  it("lazily backfills first command, duration and action count for legacy Ekran na żywo index entries", async () => {
    const entry: ChatHistoryIndexEntry = {
      id: "live-old", kind: "loose", meta: { title: "Ekran na żywo", projectName: "", createdAt: 10_000 },
      sessionId: "s-old", usage: null, at: 70_000, turnCount: 2, byteSize: 500, updatedAt: 70_000,
    };
    const patchMeta = vi.fn(async () => entry);
    const historyBackend: ChatHistoryBackend = {
      list: vi.fn(async () => [entry]),
      read: vi.fn(async () => ({
        ...entry,
        startOffset: 0,
        totalTurns: 2,
        hasMore: false,
        hasMoreInTranscript: false,
        recoveredComplete: true,
        turns: [
          { id: "u1", role: "user", text: "Zegar.\n\nUżytkownik: Zmień tapetę na ciemną", attachments: [], at: 10_000 },
          { id: "a1", role: "agent", at: 12_000, endedAt: 70_000, running: false, interrupted: false, error: null, blocks: [{ kind: "text", text: '{"actions":[{"type":"click","x":1,"y":2,"why":"OK"}],"done":true,"say":"Zmienione."}' }] },
        ] as Turn[],
      })),
      write: vi.fn(async () => entry),
      patchMeta,
      copy: vi.fn(async () => entry),
      delete: vi.fn(async () => true),
      stats: vi.fn(async () => null),
    };
    const storage = memory();
    const b = { start: vi.fn(async () => {}), send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), answer: vi.fn(async () => {}), close: vi.fn(async () => {}) } satisfies ChatBackend;
    const store = new ChatStore(b, () => 80_000);
    const kept = new KeptChats(store, storage, historyBackend);
    const stop = kept.connect();
    try {
      await kept.syncFromDisk();
      const n = await kept.backfillLiveMetadata();
      expect(n).toBe(1);
      expect(kept.loose()[0]).toMatchObject({
        id: "live-old",
        screenLive: true,
        liveCommand: "Zmień tapetę na ciemną",
        liveDurationMs: 60_000,
        liveActions: 1,
        preview: "Zmienione.",
      });
      expect(patchMeta).toHaveBeenCalledWith("live-old", expect.objectContaining({ meta: expect.objectContaining({ _liveCommand: "Zmień tapetę na ciemną", _liveActions: 1, _liveBackfilled: true }) }));
    } finally {
      stop();
    }
  });
});

describe("forgetTileChat", () => {
  it("stores the earliest timestamp across meta.createdAt and turns[0].at", () => {
    const store = memory();
    vi.stubGlobal("localStorage", store);
    try {
      store.setItem(
        `desk2.loose.${tileChatId("demo-claude-1")}`,
        JSON.stringify({ meta: { title: "Surowy", createdAt: 500 }, sessionId: "s-1", turns: [{ at: 900 }] }),
      );
      forgetTileChat("demo-claude-1");
      expect(pastTiles()).toEqual([{ slug: "demo-claude-1", conversation: "s-1", title: "Surowy", since: 500 }]);

      store.setItem(
        `desk2.loose.${tileChatId("demo-claude-2")}`,
        JSON.stringify({ meta: { title: "Wznowiona", createdAt: 900 }, sessionId: "s-2", turns: [{ at: 300 }] }),
      );
      forgetTileChat("demo-claude-2");
      expect(pastTiles().find((p) => p.slug === "demo-claude-2")?.since).toBe(300);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("owner shell card persistence", () => {
  it("persists completed shell output and exit code across reopening even without agent turns", async () => {
    const storage = memory();
    const { store, create, kept } = mk(storage);
    create("c1");
    store.handleEvent({ chatId: "c1", type: "shell_start", id: "sh-1", command: "echo ok", cwd: "/p" });
    store.flush();
    store.handleEvent({ chatId: "c1", type: "shell_end", id: "sh-1", ok: true, exitCode: 0, stopped: false, output: "ok\n", ms: 25 });
    store.flush();
    await store.close("c1");

    const { store: reopenedStore, kept: reopenedKept } = mk(storage);
    expect(reopenedKept.open("c1")).toBe(true);
    expect(reopenedStore.get("c1")!.chat.turns).toMatchObject([
      { role: "shell", id: "sh-1", command: "echo ok", status: "ok", exitCode: 0, output: "ok\n", delivered: false },
    ]);
  });

  it("marks a running shell command as stopped when reopened after exit", () => {
    const state = reopened("c1", [
      { id: "sh-1", role: "shell", command: "sleep 60", cwd: "/p", status: "running", output: "", exitCode: null, at: 1, endedAt: null },
    ]);
    expect(state.turns[0]).toMatchObject({ role: "shell", status: "error", stopped: true });
  });
});
