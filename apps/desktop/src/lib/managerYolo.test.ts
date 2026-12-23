import { describe, expect, it, vi } from "vitest";
import { ChatStore, type ChatBackend } from "./chatStore";
import { watchManagers } from "./managerYolo";

const setup = () => {
  const done = vi.fn(async () => {});
  const store = new ChatStore({ start: done, send: done, interrupt: done, answer: done, close: done } as ChatBackend, () => 1000);
  const tell = vi.fn(async () => {});
  const open = (slug: string | null, more = {}) => store.create({ id: slug ? `seschat:${slug}` : undefined, tile: slug, mirror: false, cwd: "/p", projectPath: "/p", projectName: "p", ...more });
  return { store, tell, open };
};

describe("watchManagers", () => {
  it("starts anew and names a conversation only with Manager mode and YOLO together", () => {
    const { store, tell, open } = setup();
    watchManagers(store, tell);
    expect(tell).toHaveBeenLastCalledWith([], [], true);
    const id = open("a", { perm: "yolo" });
    open("b", { perm: "ask", managerMode: true });
    open(null, { perm: "yolo", managerMode: true });
    expect(tell).toHaveBeenCalledTimes(1);
    void store.configure(id, { managerMode: true });
    expect(tell).toHaveBeenLastCalledWith([id], [], false);
  });

  it("tells at once when YOLO or Manager mode goes off, also while the agent works", async () => {
    const { store, tell, open } = setup();
    const id = open("a", { perm: "yolo", managerMode: true });
    watchManagers(store, tell);
    expect(tell).toHaveBeenLastCalledWith([id], [], true);
    await store.send(id, "pracuj");
    store.handleEvent({ chatId: id, type: "turn_start" });
    expect(store.get(id)!.chat.busy).toBe(true);
    void store.configure(id, { perm: "ask" });
    expect(tell).toHaveBeenLastCalledWith([], [id], false);
    void store.configure(id, { perm: "yolo" });
    expect(tell).toHaveBeenLastCalledWith([id], [], false);
    void store.configure(id, { managerMode: false });
    expect(tell).toHaveBeenLastCalledWith([], [id], false);
  });

  it("forgets a closed conversation, and a fork of a Manager is none", async () => {
    const { store, tell, open } = setup();
    const id = open("a", { perm: "yolo", managerMode: true, turns: [{ id: "u", role: "user", text: "x", at: 1 }] });
    watchManagers(store, tell);
    expect(store.fork(id, "u")).toBeTruthy();
    expect(tell).toHaveBeenCalledTimes(1);
    await store.close(id);
    expect(tell).toHaveBeenLastCalledWith([], [id], false);
  });
});
