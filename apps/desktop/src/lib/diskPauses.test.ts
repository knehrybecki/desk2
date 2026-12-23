import { describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "@desk2/protocol";
import { ChatStore, type ChatBackend } from "./chatStore";
import { DiskPauses, isDiskNote, pausedBy } from "./diskPauses";
import { MessageQueue } from "./messageQueue";
import { tileChatId } from "./tileChat";
import { diskSize, newWorktreesOnDisk, projectOnDisk, type DiskView, type KnownDisk } from "./worktreeDisk";

const disk = (over: Partial<KnownDisk> = {}): KnownDisk => ({ id: "A", name: "agents", mount: "/Volumes/agents", present: true, was: [], folders: { "/p/crm": "/Volumes/agents/crm-worktrees" }, ...over });
const view = (d: KnownDisk, over: Partial<DiskView> = {}): DiskView => ({
  chosen: { id: d.id, name: d.name, mount: d.mount, present: d.present, encrypted: false, space: { free: 9e11, total: 1e12, low: false } },
  mac: { free: 5e10, total: 1e12, low: false }, tasks: [], paused: [], disks: [d], locked: false, ...over,
});
const COPY = "/Volumes/agents/crm-worktrees/session/_/x";
const paused = { slug: "a", path: COPY, busy: true, disk: "A" };

const mk = () => {
  const backend: ChatBackend = {
    start: vi.fn(async () => {}), send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), answer: vi.fn(async () => {}), close: vi.fn(async () => {}),
  };
  const store = new ChatStore(backend, () => 1000);
  const queue = new MessageQueue(store, backend, null, () => 1000);
  queue.connect();
  const pauses = new DiskPauses(store, queue);
  pauses.connect();
  const emit = (id: string, e: Record<string, unknown>) => { store.handleEvent({ chatId: id, ...e } as ChatEvent); store.flush(); };
  const settle = () => new Promise((done) => setTimeout(done, 5));
  const cwds = () => vi.mocked(backend.start).mock.calls.map((c) => JSON.stringify(c));
  return { backend, store, queue, pauses, emit, settle, cwds };
};

describe("chats on the disk of the worktrees", () => {
  it("stops the chat of a tile without an error and goes on with the same conversation under the new path", async () => {
    const { backend, store, queue, pauses, emit, settle, cwds } = mk();
    const id = tileChatId("a");
    store.create({ id, tile: "a", cwd: COPY, projectPath: COPY, projectName: "x" });
    pauses.show(view(disk()));
    await store.send(id, "zadanie");
    emit(id, { type: "turn_start" });
    emit(id, { type: "turn_end", sessionId: "s1", interrupted: false });
    await store.send(id, "dalej");
    emit(id, { type: "turn_start" });
    expect(store.get(id)!.chat.busy).toBe(true);

    pauses.show(view(disk({ present: false }), { paused: [paused] }));
    await settle();
    expect(store.isSuspended(id)).toBe(true);
    expect(backend.close).toHaveBeenCalledWith(id);
    // What the closed process still says is not an error of the conversation.
    emit(id, { type: "error", message: "ENOENT" });
    const { chat } = store.get(id)!;
    expect([chat.busy, chat.error, chat.sessionId, chat.turns.filter((t) => t.role === "user").length]).toEqual([false, null, "s1", 2]);
    queue.add(id, "napisane w przerwie", []);
    await settle();
    expect(backend.send).toHaveBeenCalledTimes(2);

    // Back under another path, but Desk is locked: nothing starts.
    const back = disk({ mount: "/Volumes/agents 1", was: ["/Volumes/agents"], folders: { "/p/crm": "/Volumes/agents 1/crm-worktrees" } });
    pauses.show(view(back, { locked: true }));
    await settle();
    expect(store.isSuspended(id)).toBe(true);

    pauses.show(view(back));
    await settle();
    expect(store.isSuspended(id)).toBe(false);
    const { meta } = store.get(id)!;
    expect([meta.cwd, meta.projectPath]).toEqual(["/Volumes/agents 1/crm-worktrees/session/_/x", "/Volumes/agents 1/crm-worktrees/session/_/x"]);
    // The message written meanwhile starts the agent there, in the same conversation.
    expect(backend.send).toHaveBeenCalledTimes(3);
    expect(cwds().at(-1)).toContain("/Volumes/agents 1/crm-worktrees/session/_/x");
    expect(cwds().at(-1)).toContain("s1");
  });

  it("goes on with the conversation that was stopped in its first answer", async () => {
    const { backend, store, pauses, emit, settle, cwds } = mk();
    const id = tileChatId("a");
    store.create({ id, tile: "a", cwd: COPY, projectPath: COPY, projectName: "x" });
    await store.send(id, "zadanie");
    emit(id, { type: "turn_start" });
    // The core names the conversation only while it closes the process.
    vi.mocked(backend.close).mockImplementation(async () => emit(id, { type: "turn_end", sessionId: "s1", interrupted: true }));
    pauses.show(view(disk({ present: false }), { paused: [paused] }));
    await settle();
    pauses.show(view(disk()));
    await store.send(id, "dalej");
    expect(cwds().at(-1)).toContain("s1");
  });

  it("does not name a conversation after what Desk says about the disk", async () => {
    const { store } = mk();
    store.create({ id: "lead", cwd: "/p/crm", projectPath: null, projectName: "" });
    await store.send("lead", "[Desk: automatyczna wiadomość o dysku, nie od właściciela]\nDysk „agents” jest odłączony");
    expect(store.get("lead")!.meta.title).toBe("");
  });

  it("tells a conversation without a tile to go on, and leaves the others alone", async () => {
    const { backend, store, pauses, emit, settle } = mk();
    store.create({ id: "loose", cwd: COPY, projectPath: COPY, projectName: "x" });
    store.create({ id: "idle", cwd: COPY, projectPath: COPY, projectName: "x" });
    store.create({ id: "mac", cwd: "/Volumes/agents2/x", projectPath: null, projectName: "" });
    await store.send("loose", "zadanie");
    emit("loose", { type: "turn_start" });
    pauses.show(view(disk({ present: false })));
    await settle();
    expect(["loose", "idle", "mac"].map(store.isSuspended)).toEqual([true, true, false]);
    pauses.show(view(disk()));
    await settle();
    expect(["loose", "idle"].map(store.isSuspended)).toEqual([false, false]);
    const sent = vi.mocked(backend.send).mock.calls;
    expect(sent).toHaveLength(2);
    expect(isDiskNote(sent[1][1])).toBe(true);
    expect(sent[1][1]).toContain("git status");
  });

  it("keeps a conversation where it is when only the old path of the disk fits", () => {
    const { store, pauses } = mk();
    store.create({ id: "other", cwd: "/Volumes/agents/inny-projekt", projectPath: null, projectName: "" });
    store.create({ id: "ours", cwd: COPY, projectPath: null, projectName: "" });
    pauses.show(view(disk({ mount: "/Volumes/agents 1", was: ["/Volumes/agents"], folders: { "/p/crm": "/Volumes/agents 1/crm-worktrees" } })));
    expect(store.get("other")!.meta.cwd).toBe("/Volumes/agents/inny-projekt");
    expect(store.get("ours")!.meta.cwd).toBe("/Volumes/agents 1/crm-worktrees/session/_/x");
  });

  it("names the disk a chat waits for", () => {
    const away = view(disk({ present: false }));
    expect(pausedBy(away, { cwd: COPY })?.name).toBe("agents");
    expect(pausedBy(away, { cwd: "/p/crm" })).toBeUndefined();
    expect(pausedBy(view(disk()), { cwd: COPY, tile: "a" })).toBeUndefined();
    // Let go by the owner: the disk is still there for a moment.
    expect(pausedBy(view(disk(), { paused: [paused] }), { cwd: COPY, tile: "a" })?.name).toBe("agents");
  });
});

it("knows the projects of the disk and where a new worktree goes", () => {
  const v = view(disk());
  expect(projectOnDisk(COPY, v.disks)).toBe("/p/crm");
  expect(projectOnDisk("/Volumes/agents/crm-worktrees-2/x", v.disks)).toBeUndefined();
  expect(newWorktreesOnDisk("/p/crm", v)).toBe("/Volumes/agents/crm-worktrees");
  expect(newWorktreesOnDisk("/q/shop", v)).toBe("/Volumes/agents/shop-worktrees");
  expect(newWorktreesOnDisk("/q/crm", v)).toBe("/Volumes/agents/crm-2-worktrees");
  expect(newWorktreesOnDisk("/p/crm", { ...v, chosen: null })).toBeNull();
  expect([diskSize(927e9), diskSize(1.5e12), diskSize(1.5e12, "en"), diskSize(4.8e9), diskSize(3e8)]).toEqual(["927 GB", "1,5 TB", "1.5 TB", "4,8 GB", "300 MB"]);
});
