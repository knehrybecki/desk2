import { afterEach, describe, expect, it, vi } from "vitest";
import {createElement} from "react";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { compile } from "@/dc/logic";
import { renderTemplate } from "@/dc/render";
import { makeTr } from "@/i18n/tpl";
import { ChatStore, type ChatBackend } from "@/lib/chatStore";
import { Component, type ChatPaneProps } from "./chat.logic";
import template from "./chat.tpl.html?raw";

const catalog = [
  { id: "gemini-4-neon-low", name: "Gemini Neon (Low)" },
  { id: "gemini-4-neon-high", name: "Gemini Neon (High)" },
];
const backend: ChatBackend = {
  start: vi.fn(async () => {}), send: vi.fn(async () => {}), close: vi.fn(async () => {}),
  interrupt: vi.fn(async () => {}), answer: vi.fn(async () => {}),
};
function pane() {
  const store = new ChatStore(backend);
  const id = store.create({ id: "acp", tileAgent: "gemini", tile: "acp",
    cwd: "/project", projectPath: "/project", projectName: "project", modelIdx: -1, perm: "ask" });
  const actions: ChatPaneProps["actions"] = {
    send: vi.fn(), interrupt: vi.fn(), answer: vi.fn(), configure: vi.fn(() => true),
    setFolder: vi.fn(), pickFiles: vi.fn(async () => []), openFolder: vi.fn(), workflow: vi.fn(),
  };
  return new Component({ thread: store.get(id)!, actions, files: [], skills: [], mcp: [],
    projects: [], cleanDir: "", branch: null, tile: true, tr: makeTr("en"), lang: "en", toast: vi.fn() });
}
afterEach(() => vi.unstubAllGlobals());

describe("ACP composer rendering", () => {
  it("has a CLI catalog picker but no invented models or ACP effort before discovery", () => {
    const logic = pane();
    const vals = logic.renderVals();
    expect(vals.canConfigureModel).toBe(true);
    expect(vals.canConfigureEffort).toBe(false);
    expect(vals.models).toEqual([]);
    const html = renderToStaticMarkup(createElement(QueryClientProvider,{client:new QueryClient()},renderTemplate(compile(template),vals,makeTr("en"))));
    expect(html).toContain('class="model-pick"');
    expect(html).not.toContain('class="eff"');
  });
  it("renders the reported model names, selection and accessible label without ACP permission or effort switches", () => {
    const logic = pane();
    logic.props.thread.chat.models = catalog;
    logic.props.thread.chat.currentModel = catalog[0].id;
    logic.setState({ menu: "model" });
    const vals = logic.renderVals();
    expect(vals.canConfigure).toBe(false);
    expect(vals.modelLabel).toBe("Model Gemini Neon (Low)");
    const models = vals.models as { name: string; use: () => void }[];
    expect(models.map(m => m.name)).toEqual(catalog.map(m => m.name));
    models[1].use();
    expect(logic.props.actions.configure).toHaveBeenCalledWith({ acpModel: catalog[1].id });
    const html = renderToStaticMarkup(createElement(QueryClientProvider,{client:new QueryClient()},renderTemplate(compile(template),vals,makeTr("en"))));
    expect(html).toContain('aria-label="Model Gemini Neon (Low)"');
    expect(html).toContain("Gemini Neon");
    expect(html).toContain('aria-label="Wysiłek modelu"');
    expect(html).not.toContain('class="eff"');
    expect(html).not.toContain("Uprawnienia agenta");
  });

  it("shows Auto before routing and names the routed agent and CLI-reported model afterward", () => {
    const logic = pane();
    const { meta, chat } = logic.props.thread;
    meta.autoModel = true;
    expect(logic.renderVals().model).toBe("Auto");
    meta.autoDecision = { agent: "agy", accountId: "agy-default", model: "", effort: "",
      reason: "Available provider", skipped: [] };
    meta.selectedModel = { agent: "gemini", program: "agy", id: "", name: "Model domyślny", effort: null, efforts: [] };
    chat.models = catalog;
    chat.currentModel = catalog[0].id;
    const vals = logic.renderVals();
    expect(vals.model).toBe("Auto · Antigravity · Gemini Neon (Low)");
    expect(vals.routeReason).toBe("Available provider");
    expect(vals.canConfigure).toBe(true);
  });
});
