import { describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "@desk2/protocol";
import { ChatStore, type ChatBackend } from "./chatStore";
import { LooseChats, looseRows } from "./looseChats";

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
  const loose = new LooseChats(store, storage);
  loose.connect();
  const talk = async (id: string, question: string, answer: string, sessionId: string, at: number) => {
    now = at;
    await store.send(id, question);
    for (const e of [{ type: "turn_start" }, { type: "text_delta", text: answer }, { type: "turn_end", sessionId, interrupted: false }]) store.handleEvent({ chatId: id, ...e } as ChatEvent);
    store.flush();
  };
  const create = (id: string, over: Partial<Parameters<ChatStore["create"]>[0]> = {}) => store.create({ id, cwd: "/chat", projectPath: null, projectName: "", ...over });
  return { store, loose, b, storage, talk, create, at: (t: number) => { now = t; } };
};

describe("LooseChats", () => {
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
    const { store, loose, create, talk, storage } = mk();
    create("c1");
    await talk("c1", "Pierwsza", "ok", "s1", 2000);
    create("c2");
    await talk("c2", "Druga", "ok", "s2", 3000);
    await store.close("c1");
    expect(loose.list().map((r) => r.title)).toEqual(["Druga", "Pierwsza"]);

    const again = mk(storage);
    expect(again.store.getSnapshot().map((t) => t.meta.id)).toEqual(["c2"]);
    expect(again.loose.open("c1")).toBe(true);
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

  it("never writes tiles, bots and temporary conversations", async () => {
    const { create, talk, storage, loose } = mk();
    create("tile:a", { tile: "a", mirror: false });
    create("bot:b");
    create("tmp", { temporary: true });
    for (const id of ["tile:a", "bot:b", "tmp"]) await talk(id, "tajne", "ok", id, 2000);
    expect(loose.list()).toEqual([]);
    expect([...storage.data.values()].join()).not.toContain("tajne");
  });

  it("keeps a temporary conversation once the owner decides to", async () => {
    const { store, create, talk, loose } = mk();
    create("tmp", { temporary: true });
    await talk("tmp", "Pomysł", "ok", "s", 2000);
    store.keep("tmp");
    expect(loose.list().map((r) => r.title)).toEqual(["Pomysł"]);
  });

  it("removes a conversation and can take that back", async () => {
    const { store, create, talk, loose, storage } = mk();
    create("c1");
    await talk("c1", "Stara", "ok", "s1", 2000);
    const undo = loose.remove("c1");
    expect(store.get("c1")).toBeUndefined();
    expect(loose.list()).toEqual([]);
    expect(mk(storage).loose.list()).toEqual([]);
    undo();
    expect(loose.list().map((r) => r.title)).toEqual(["Stara"]);
    expect(loose.open("c1")).toBe(true);
  });

  it("gives up the shown history of the oldest conversation when the storage is full", async () => {
    const { store, create, talk, loose } = mk(memory(2600));
    for (const [i, id] of ["c1", "c2", "c3"].entries()) {
      create(id);
      await talk(id, "Pytanie " + id, "x".repeat(500), "s-" + id, 2000 + i);
      await store.close(id);
    }
    expect(loose.list().map((r) => r.title)).toEqual(["Pytanie c3", "Pytanie c2", "Pytanie c1"]);
    loose.open("c3");
    expect(store.get("c3")!.chat.turns).toHaveLength(2);
    loose.open("c1");
    expect(store.get("c1")!.chat).toMatchObject({ turns: [], sessionId: "s-c1" });
  });
});

describe("looseRows", () => {
  it("lists every conversation once, newest first", async () => {
    const { store, create, talk, loose, at } = mk();
    create("c1");
    await talk("c1", "Otwarta", "ok", "s1", 5000);
    create("c2");
    await talk("c2", "Zamknięta", "ok", "s2", 3000);
    await store.close("c2");
    at(9000);
    create("c3");
    const rows = looseRows(store.getSnapshot(), loose.list(), [
      { id: "s2", title: "Zamknięta", at: 3000 },
      { id: "s9", title: "Z terminala", at: 4000 },
    ]);
    expect(rows.map((r) => [r.id, r.title, r.open])).toEqual([
      ["c3", "", true], ["c1", "Otwarta", true], ["session:s9", "Z terminala", false], ["c2", "Zamknięta", false],
    ]);
  });
});
