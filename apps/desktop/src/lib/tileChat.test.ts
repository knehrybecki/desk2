import { describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "@desk2/protocol";
import { ChatStore } from "./chatStore";
import { isAcp, launchView, openTileChat, supportsTileChat, threadModel, tileQuestion } from "./tileChat";

describe("tileChat", () => {
  it("asks in the bar of a tile only for the chat of the tile, not for its terminal", async () => {
    const done = vi.fn(async () => {});
    const store = new ChatStore({ start: done, send: done, interrupt: done, answer: done, close: done });
    const ask = async (id: string, question: string) => {
      store.create({ id, tile: "p-1", cwd: "/p", projectPath: "/p", projectName: "p" });
      await store.send(id, "zadanie");
      store.handleEvent({ chatId: id, type: "permission_request", id: question, tool: "Bash", summary: "ls" } as ChatEvent);
      store.flush();
      expect(store.get(id)!.chat.pending).toMatchObject({ id: question });
    };
    await ask("tile:p-1", "terminal");
    expect(tileQuestion(store.getSnapshot(), "p-1")).toBeNull();
    await ask("seschat:p-1", "chat");
    expect(tileQuestion(store.getSnapshot(), "p-1")).toMatchObject({ id: "chat" });
    expect(tileQuestion(store.getSnapshot(), "p-2")).toBeNull();
  });
  it("czat tylko dla agentów z protokołem headless", () => {
    for (const a of ["claude", "codex", "gemini", "opencode"]) expect(supportsTileChat(a)).toBe(true);
    expect(supportsTileChat("shell")).toBe(false);
  });
  it("agent bez czatu dostaje terminal", () => {
    expect(launchView("shell", "chat", undefined, "")).toBe("term");
    expect(launchView("claude", "chat", undefined, "")).toBe("chat");
  });
  it("ACP nie podstawia modelu z katalogu", () => {
    expect(isAcp("gemini")).toBe(true);
    expect(threadModel({ tileAgent: "gemini", modelIdx: 0 }).id).toBe("");
  });
  it("openTileChat respektuje permDefault yolo", () => {
    const done = vi.fn(async () => {});
    const store = new ChatStore({ start: done, send: done, interrupt: done, answer: done, close: done });
    openTileChat(store, { slug: "p-1", path: "/p", agent: "claude", view: "chat" } as any, { permDefault: "yolo", agentPerms: {} });
    expect(store.get("tile:p-1")?.meta.perm).toBe("yolo");
  });
});
