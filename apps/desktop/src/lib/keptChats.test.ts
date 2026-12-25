import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatEvent, FileChange } from "@desk2/protocol";
import type { AgentTurn, Block, ToolBlock, Turn } from "./chatModel";
import { ChatStore, type ChatBackend } from "./chatStore";
import { forgetTileChat, keptTurns, KeptChats, looseRows, moveTileChat, reopened, startAfresh, takeLoose } from "./keptChats";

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
  it("brings back open tabs after a restart and continues the same agent session", async () => {
    const first = mk();
    first.create("c1");
    await first.talk("c1", "Plan urlopu", "Najpierw terminy.", "sess-1", 2000);

    const again = mk(first.storage);
    const t = again.store.get("c1")!;
    expect(t.meta).toMatchObject({ title: "Plan urlopu", started: false, tile: null });
    expect(t.chat.turns).toHaveLength(2);
    expect(t.chat).toMatchObject({ busy: false, sessionId: "sess-1" });

    await again.store.send("c1", "A potem?");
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
    expect(keptTurns(Array.from({ length: 70 }, (_, i) => answer(String(i), []))).map((t) => t.id)).toEqual(Array.from({ length: 60 }, (_, i) => String(i + 10)));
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
});
