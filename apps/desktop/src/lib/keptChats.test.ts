import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "@desk2/protocol";
import { ChatStore, type ChatBackend } from "./chatStore";
import { forgetTileChat, KeptChats, looseRows } from "./keptChats";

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
