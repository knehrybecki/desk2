import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { parseTemplate } from "@/dc/parse";
import { renderTemplate } from "@/dc/render";
import { makeTr } from "@/i18n/tpl";
import { emptyChat } from "@/lib/chatModel";
import type { ThreadMeta } from "@/lib/chatStore";
import { Component, type ChatPaneProps } from "./chat.logic";
import template from "./chat.tpl.html?raw";

function screen(mirror = true, patch: Partial<ThreadMeta> = {}) {
  const tr = makeTr("pl");
  const actions: ChatPaneProps["actions"] = { send: vi.fn(), interrupt: vi.fn(), answer: vi.fn(), configure: vi.fn(() => true), setFolder: vi.fn(), pickFiles: vi.fn(async () => []), openFolder: vi.fn(), workflow: vi.fn() };
  const toast = vi.fn();
  const logic = new Component({ thread: { meta: { id: "tile:p-claude-0", title: "", modelIdx: 0, effort: 2, perm: "ask", cwd: "/p", projectPath: "/p", projectName: "p", started: true, createdAt: 0, tile: "p-claude-0", mirror, ...patch }, chat: emptyChat() }, files: [], skills: [], mcp: [], projects: [], cleanDir: "/empty", branch: null, tile: true, actions, tr, toast });
  const view = () => logic.renderVals() as { models: { id: string; on: boolean; use: () => Promise<void> }[]; efforts: { on: boolean }[]; model: string; effortName: string; canConfigure: boolean };
  const html = () => renderToStaticMarkup(createElement("div", null, renderTemplate(parseTemplate(template), view(), tr)));
  return { logic, view, html, actions, toast };
}

describe("Claude terminal model picker", () => {
  it("shows the regular composer controls for a mirror, but never permissions or Codex", () => {
    const s = screen();
    expect(s.html()).toContain("class=\"model-pick\"");
    expect(s.html()).not.toContain("aria-label=\"Uprawnienia:");
    expect(s.view().models.map((m: { id: string }) => m.id)).toEqual(["opus", "sonnet"]);
    expect(s.view().models.every((m: { on: boolean }) => !m.on)).toBe(true);
    expect(s.view().efforts.every((e: { on: boolean }) => !e.on)).toBe(true);
    expect(s.view().model).toBe("Model z terminala");
    expect(s.view().effortName).toBe("Wysiłek z terminala");
  });
  it("uses terminal evidence, including values not offered by the catalog, without guessing", () => {
    const s = screen(true, { mirrorModel: "claude-opus-4-6", mirrorEffort: "xhigh" });
    expect(s.view().model).toBe("claude-opus-4-6");
    expect(s.view().effortName).toBe("Bardzo wysoki");
    expect(s.view().efforts.every((e: { on: boolean }) => !e.on)).toBe(true);
    expect(screen(true, { mirrorModel: "sonnet", mirrorEffort: "max" }).view().model).toBe("Sonnet 5.5");
  });
  it("uses the existing refusal toast on a busy turn", async () => {
    const s = screen();
    vi.mocked(s.actions.configure).mockReturnValue(false);
    await s.view().models[1].use();
    expect(s.toast).toHaveBeenCalledWith("Poczekaj, aż agent skończy odpowiedź");
  });
  it("leaves headless model, effort and permission controls unchanged", () => {
    const s = screen(false, { modelIdx: 2 });
    expect(s.view().model).toBe("gpt-6.3 astra");
    expect(s.view().canConfigure).toBe(true);
    expect(s.view().models).toHaveLength(3);
    expect(s.view().effortName).toBe("Wysoki");
  });
});
