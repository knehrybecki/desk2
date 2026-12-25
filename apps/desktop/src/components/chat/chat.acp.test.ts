import { afterEach, describe, expect, it, vi } from "vitest";
import {createElement} from "react";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { compile } from "@/dc/logic";
import { renderTemplate } from "@/dc/render";
import { makeTr } from "@/i18n/tpl";
import type { ChatPermission } from "@desk2/protocol";
import type { SelectedModel } from "@/lib/chatChoices";
import { ChatStore, type ChatBackend } from "@/lib/chatStore";
import { setAcpAgents } from "@/lib/tileChat";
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
afterEach(() => { vi.unstubAllGlobals(); setAcpAgents([]); });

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

  it("offers the permissions an agent has, and asks when it gets a chat that only reads", async () => {
    setAcpAgents([{ id: "goose", acp: true, installed: true }, { id: "mistral-vibe", acp: true, acpModes: true, installed: true }]);
    const pick = async (agent: string, perm: ChatPermission) => {
      const logic = pane();
      Object.assign(logic.props.thread.meta, { tile: null, tileAgent: undefined, modelIdx: 0, perm });
      logic.setState({ menu: "model" });
      const picker = logic.renderVals().picker as { props: { onPick: (m: SelectedModel) => Promise<void> } };
      await picker.props.onPick({ agent, id: "", name: agent, efforts: [], effort: null });
      return vi.mocked(logic.props.actions.configure).mock.lastCall![0].perm;
    };
    expect(await pick("mistral-vibe", "yolo")).toBeUndefined();
    expect(await pick("mistral-vibe", "read")).toBe("ask");
    expect(await pick("goose", "yolo")).toBe("ask");
    const vals = (agent: string) => {
      const logic = pane();
      logic.props.thread.meta.selectedModel = { agent, id: "", name: agent, efforts: [], effort: null };
      return logic.renderVals() as { canConfigure: boolean; perms: unknown[] };
    };
    expect(vals("goose").canConfigure).toBe(false);
    expect(vals("mistral-vibe")).toMatchObject({ canConfigure: true, perms: { length: 2 } });
  });

  it("says at full access whether the safety brake looks at this agent", () => {
    const note = (agent: string, meta = {}) => {
      const logic = pane();
      logic.props.brakedAgents = ["claude", "mistral-vibe"];
      Object.assign(logic.props.thread.meta, { selectedModel: { agent, id: "", name: agent, efforts: [], effort: null }, ...meta });
      return (logic.renderVals().perms as { note: string }[]).at(-1)!.note;
    };
    expect(note("mistral-vibe")).toContain("Asks only before");
    expect(note("codex")).toContain("No safety brake");
    expect(note("claude", { autoModel: true })).toContain("No safety brake");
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
