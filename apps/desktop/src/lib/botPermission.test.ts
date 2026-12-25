import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot, BotSpec } from "@desk2/protocol";

const desk = vi.hoisted(() => ({ bots: [] as Bot[], changed: [] as (() => void)[], refuse: "" }));
vi.mock("./api", () => ({
  api: {
    automationsList: vi.fn(async () => structuredClone(desk.bots)),
    automationsUpdate: vi.fn(async (id: string, spec: BotSpec) => {
      if (desk.refuse) throw desk.refuse;
      desk.bots = desk.bots.map((b) => (b.id === id ? { ...b, ...spec } : b));
      desk.changed.forEach((cb) => cb());
    }),
    onAutomationsChanged: vi.fn(async (cb: () => void) => {
      desk.changed.push(cb);
      return () => void desk.changed.splice(desk.changed.indexOf(cb), 1);
    }),
  },
  isTauriRuntime: () => false,
}));

import { api } from "./api";
import { configureChat, followBots, openBotThread, withBotPermission } from "./botThread";
import { ChatStore, type ChatBackend, type ThreadMeta } from "./chatStore";
import { setAcpAgents } from "./tileChat";

type Mode = Bot["permissions"]["mode"];
const bot = (id: string, mode: Mode): Bot => ({
  id, createdMs: 1, name: id, avatar: "bot-blob-teal", prompt: "Szukaj", host: "local", agent: "claude", model: "opus", effort: "low",
  accountId: "", tokenBudget: 0, autoFailover: true, projectPath: "", triggers: [], permissions: { mode, allowedTools: ["Zoom"] }, replies: [], paused: false,
}) as unknown as Bot;
const settle = () => new Promise((r) => setTimeout(r, 0));

function start(...bots: Bot[]) {
  desk.bots = bots;
  const backend = {
    start: vi.fn(async (..._a: Parameters<ChatBackend["start"]>) => {}), send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}),
    answer: vi.fn(async () => {}), close: vi.fn(async () => {}),
  };
  const store = new ChatStore(backend, () => 1000);
  for (const b of bots) openBotThread(store, b, "[Bot]", "/work", { bots, projects: [], cleanDir: "/clean", home: "/home" });
  const qc = new QueryClient();
  return { store, qc, backend, stop: followBots(store, qc), perm: (id: string) => store.get(`bot:${id}`)?.meta.perm, saved: (id: string) => desk.bots.find((b) => b.id === id)?.permissions };
}

describe("what a bot may do is one setting", () => {
  beforeEach(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {}, key: () => null, length: 0 }));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    setAcpAgents([]);
    Object.assign(desk, { bots: [], changed: [], refuse: "" });
  });

  it("saves in the bot what the person chooses in the bar of its chat, so its runs start with that", async () => {
    const d = start(bot("a", "ask"), bot("b", "ask"));
    expect(await configureChat(d.store, d.qc, "bot:a", { perm: "yolo" })).toBe(true);
    await settle();
    expect(d.saved("a")).toEqual({ mode: "yolo", allowedTools: ["Zoom"] });
    expect(d.perm("a")).toBe("yolo");
    expect([d.saved("b")?.mode, d.perm("b")]).toEqual(["ask", "ask"]);
    await d.store.send("bot:a", "Szukaj");
    expect(d.backend.start.mock.calls[0][5]).toBe("yolo");
  });

  it("keeps the old choice in the chat when the bot could not be saved", async () => {
    const d = start(bot("a", "ask"));
    desk.refuse = "Desk jest zablokowany";
    await expect(configureChat(d.store, d.qc, "bot:a", { perm: "yolo" })).rejects.toBe("Desk jest zablokowany");
    expect([d.saved("a")?.mode, d.perm("a")]).toEqual(["ask", "ask"]);
    desk.bots = [];
    await expect(configureChat(d.store, d.qc, "bot:a", { perm: "yolo" })).rejects.toThrow("Tego bota już nie ma");
  });

  it("shows in the chat what the bot got elsewhere, without its screen open", async () => {
    const d = start(bot("a", "ask"), bot("b", "read"));
    await api.automationsUpdate("a", { ...bot("a", "yolo") });
    await settle();
    expect([d.perm("a"), d.perm("b")]).toEqual(["yolo", "read"]);
    d.stop();
    await api.automationsUpdate("a", { ...bot("a", "read") });
    await settle();
    expect(d.perm("a")).toBe("yolo");
  });

  it("does not take from the bot what only another agent in its chat cannot do", async () => {
    setAcpAgents([{ id: "sample", acp: true, acpModes: false, installed: true }]);
    const d = start(bot("a", "yolo"));
    const selectedModel = { agent: "sample", id: "x", name: "X", efforts: [], effort: null } as never;
    expect(await configureChat(d.store, d.qc, "bot:a", { selectedModel, perm: "ask" })).toBe(true);
    expect(d.saved("a")?.mode).toBe("yolo");
    await api.automationsUpdate("a", { ...bot("a", "yolo"), name: "Nowa nazwa" });
    await settle();
    expect(d.perm("a")).toBe("ask");
  });

  it("takes full access from the chat with it from the bot, also where its agent cannot only read", async () => {
    setAcpAgents([{ id: "sample", acp: true, acpModes: true, installed: true }]);
    const d = start(bot("a", "yolo"));
    await configureChat(d.store, d.qc, "bot:a", { selectedModel: { agent: "sample", id: "x", name: "X", efforts: [], effort: null } as never });
    expect(d.perm("a")).toBe("yolo");
    await api.automationsUpdate("a", { ...bot("a", "read") });
    await settle();
    expect(d.perm("a")).toBe("ask");
  });

  it("leaves other chats alone", async () => {
    const d = start(bot("a", "yolo"));
    const id = d.store.create({ cwd: "/p", projectPath: null, projectName: "", perm: "ask" });
    expect(await configureChat(d.store, d.qc, id, { perm: "read" })).toBe(true);
    expect(api.automationsUpdate).not.toHaveBeenCalled();
    expect(d.store.get(id)!.meta.perm).toBe("read");
  });

  it("goes on after an update with what the bot may do now", async () => {
    const d = start(bot("a", "yolo"));
    const meta = d.store.get("bot:a")!.meta;
    const before = (id: string): ThreadMeta => ({ ...meta, id, perm: "ask" });
    expect((await withBotPermission(before("bot:a"))).perm).toBe("yolo");
    expect((await withBotPermission(before("bot-team:a"))).perm).toBe("yolo");
    expect((await withBotPermission(before("bot:gone"))).perm).toBe("ask");
    expect((await withBotPermission(before("chat-1"))).perm).toBe("ask");
  });
});
