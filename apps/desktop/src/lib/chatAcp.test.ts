import { describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "@desk2/protocol";
import { ChatStore, type ChatBackend } from "./chatStore";

const catalog = [
  { id: "gemini-4-neon-low", name: "Gemini Neon (Low)" },
  { id: "gemini-4-neon-high", name: "Gemini Neon (High)" },
];
function setup() {
  const b: ChatBackend = {
    start: vi.fn(async () => {}), send: vi.fn(async () => {}),
    close: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), answer: vi.fn(async () => {}),
  };
  const s = new ChatStore(b, () => 1000);
  const id = s.create({ id: "tile:acp", tile: "acp", tileAgent: "gemini", cwd: "/project",
    projectPath: "/project", projectName: "project", perm: "ask", modelIdx: -1 });
  const event = (e: Record<string, unknown>) => {
    s.handleEvent({ chatId: id, ...e } as ChatEvent);
    s.flush();
  };
  return { b, s, id, event };
}

describe("ACP composer catalog", () => {
  it("uses only the session catalog, then resumes with the chosen id and ask permission", async () => {
    const { b, s, id, event } = setup();
    await s.send(id, "first");
    event({ type: "models", models: catalog, current: catalog[0].id });
    event({ type: "turn_end", sessionId: "session-1", interrupted: false });
    expect(s.get(id)!.chat.models).toEqual(catalog);
    expect(s.get(id)!.chat.currentModel).toBe(catalog[0].id);
    expect(s.configure(id, { acpModel: catalog[1].id })).toBe(true);
    await s.send(id, "next");
    expect(b.start).toHaveBeenLastCalledWith(id, "gemini", "/project", catalog[1].id, null, "ask", "session-1");
    expect(b.close).toHaveBeenCalledWith(id);
  });
  it("rejects unknown models and permission changes; a model chosen during a turn starts after it", async () => {
    const { b, s, id, event } = setup();
    await s.send(id, "first");
    event({ type: "models", models: catalog, current: catalog[0].id });
    expect(await s.configure(id, { acpModel: catalog[1].id })).toBe(true);
    expect(s.waits(id)).toBe(true);
    expect(b.close).not.toHaveBeenCalled();
    event({ type: "turn_end", sessionId: "session-1", interrupted: false });
    expect(s.waits(id)).toBe(false);
    expect(b.close).toHaveBeenCalledWith(id);
    await s.send(id, "next");
    expect(b.start).toHaveBeenLastCalledWith(id, "gemini", "/project", catalog[1].id, null, "ask", "session-1");
    event({ type: "turn_end", sessionId: "session-1", interrupted: false });
    expect(s.configure(id, { acpModel: "unlisted" })).toBe(false);
    expect(s.configure(id, { perm: "yolo" })).toBe(false);
  });

  it("allows YOLO permission changes for Antigravity ACP threads", async () => {
    const b: ChatBackend = {
      start: vi.fn(async () => {}), send: vi.fn(async () => {}),
      close: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), answer: vi.fn(async () => {}),
    };
    const s = new ChatStore(b, () => 1000);
    const id = s.create({
      id: "tile:agy", tile: "agy", tileAgent: "gemini", cwd: "/project",
      projectPath: "/project", projectName: "project", perm: "ask", modelIdx: -1,
      selectedModel: { agent: "gemini", program: "agy", id: "gemini-4-neon", name: "Gemini Neon", efforts: ["low", "high"], effort: "high" },
    });
    expect(s.configure(id, { perm: "yolo" })).toBe(true);
    await s.send(id, "run");
    expect(b.start).toHaveBeenLastCalledWith(id, "gemini", "/project", "gemini-4-neon", "high", "yolo", null, { disabledMcp: undefined, account: undefined, provider: "agy" });
  });
});
