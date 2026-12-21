import { describe, expect, it } from "vitest";
import { isAcp, launchView, supportsTileChat, threadModel } from "./tileChat";

describe("tileChat", () => {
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
});
