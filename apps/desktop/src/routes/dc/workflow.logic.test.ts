import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentBusMessage, Workflow } from "@desk2/protocol";
import { parseTemplate } from "@/dc/parse";
import { renderTemplate } from "@/dc/render";
import { makeTr } from "@/i18n/tpl";
import { fromTemplate, TEMPLATES } from "../workflowModel";
import { Component } from "./workflow.logic";
import template from "./workflow.tpl.html?raw";

afterEach(() => vi.unstubAllGlobals());

function screen(over: Record<string, unknown> = {}, lang: "pl" | "en" = "pl") {
  const wf: Workflow & { runState?: string } = fromTemplate(TEMPLATES[0], "/work/acme-crm", "acme-crm");
  const actions = { pick: vi.fn(), run: vi.fn(), pause: vi.fn(), stop: vi.fn(), approve: vi.fn(), busSend: vi.fn(), patch: vi.fn(), addStep: vi.fn(async () => "step5"), removeStep: vi.fn() };
  const tr = makeTr(lang);
  const props = { workflow: wf, runState: "idle", plans: [wf], bus: [] as AgentBusMessage[], accounts: [], projectName: "acme-crm", actions, go: vi.fn(), toast: vi.fn(), tr, ...over };
  const logic = new Component(props);
  const vals = logic.renderVals() as Record<string, any>;
  const html = renderToStaticMarkup(createElement("div", null, renderTemplate(parseTemplate(template), vals, tr)));
  return { vals, html, actions, props, logic };
}

describe("Workflow screen (team view on real data)", () => {
  it("draws the graph from the workflow and the header from the project", () => {
    const { vals, html } = screen();
    expect(vals.nodes).toHaveLength(4);
    expect(vals.edges).toHaveLength(4);
    expect(html).toContain("Workflow · acme-crm");
    expect(html).toContain("Lider");
    expect(html).toContain("Uruchom workflow");
    expect(html).toContain("Ukończone kroki");
    expect(vals.overall.text).toBe("Gotowy");
  });

  it("shows run state, approval buttons on the waiting node and routes them to the backend", () => {
    const wf = fromTemplate(TEMPLATES[0], "/work/acme-crm", "acme-crm");
    wf.nodes[0].status = "completed";
    wf.nodes[1].status = "running";
    wf.nodes[2].status = "completed";
    wf.nodes[3].status = "waiting";
    wf.nodes[3].decisionId = "a";
    const { vals, html, actions } = screen({ workflow: wf, runState: "running" });
    expect(vals.overall.text).toBe("Na żywo");
    expect(vals.completed).toBe(2);
    expect(vals.runLabel).toBe("Trwa workflow…");
    expect(vals.cannotStart).toBe(true);
    expect(vals.canPause).toBe(true);
    expect(html).toContain("Zatwierdź");
    const gate = vals.nodes[3];
    wf.nodes[3].decisionId = "new-run"; // An old handler must still carry the rendered id.
    gate.approve();
    expect(actions.approve).toHaveBeenCalledWith("gate", "a", true);
    gate.reject();
    expect(actions.approve).toHaveBeenCalledWith("gate", "a", false);
    vals.stop();
    expect(actions.stop).toHaveBeenCalled();
    vals.pause();
    expect(actions.pause).toHaveBeenCalled();
  });

  it("answers the gate that is shown, not the first waiting one", () => {
    const wf = fromTemplate(TEMPLATES[0], "/work/acme-crm", "acme-crm");
    wf.nodes.forEach((n) => (n.status = "completed"));
    wf.nodes.push({ ...wf.nodes[3], id: "gate2", role: "Bramka 2", status: "waiting", decisionId: "b" });
    wf.nodes[3].status = "waiting";
    wf.nodes[3].decisionId = "a";
    const { vals, actions } = screen({ workflow: wf, runState: "running" });
    vals.nodes[4].approve();
    expect(actions.approve).toHaveBeenLastCalledWith("gate2", "b", true);
    vals.nodes[4].reject();
    expect(actions.approve).toHaveBeenLastCalledWith("gate2", "b", false);
    vals.nodes[3].approve();
    expect(actions.approve).toHaveBeenLastCalledWith("gate", "a", true);
    expect(actions.approve).toHaveBeenCalledTimes(3);
  });

  it("lets a paused workflow be resumed", () => {
    const { vals } = screen({ runState: "paused" });
    expect(vals.runLabel).toBe("Wznów workflow");
    expect(vals.cannotStart).toBe(false);
    vals.start();
    expect(vals.canPause).toBe(false);
  });

  it("renders bus messages with the nodes' names, filters them and sends human messages", () => {
    const bus: AgentBusMessage[] = [
      { id: "1", from: "lead", to: "tests", ts: "2020-01-01T10:00:00Z", kind: "handoff", content: "Plan: zmień a.rs" },
      { id: "2", from: "tests", to: "all", ts: "2020-01-01T10:00:05Z", kind: "finding", content: "Brak testu" },
      { id: "3", from: "human", to: "all", ts: "2020-01-01T10:00:09Z", kind: "human", content: "Użyj starego API" },
    ];
    const { vals, html, actions, logic } = screen({ bus });
    expect(html).toContain("Plan: zmień a.rs");
    expect(html).toContain("Lider");
    expect(html).toContain("wszyscy");
    expect(vals.messages.map((m: any) => m.hasNote)).toEqual([false, true, false]);
    vals.messages[1].apply();
    expect(actions.busSend).toHaveBeenCalledWith("Zastosuj poprawkę: Brak testu");
    vals.filters[1].pick();
    const again = logic.renderVals() as Record<string, any>;
    expect(again.messages).toHaveLength(1);
    vals.typeDraft({ target: { value: "  hej  " } });
    (logic.renderVals() as any).send();
    expect(actions.busSend).toHaveBeenCalledWith("hej");
  });

  it("edits the selected step through the backend and adds steps", async () => {
    const { vals, actions } = screen();
    vals.nodes[1].pick();
    const logic2 = screen().logic;
    logic2.setState({ selected: "audit", editing: true });
    const v = logic2.renderVals() as Record<string, any>;
    v.setTask({ target: { value: "Nowe zadanie" } });
    expect(logic2.props.actions.patch).toHaveBeenCalledWith("audit", { task: "Nowe zadanie" });
    v.setAgent({ target: { value: "codex" } });
    expect(logic2.props.actions.patch).toHaveBeenCalledWith("audit", { agent: "codex", accountId: "" });
    v.toggleApproval();
    expect(logic2.props.actions.patch).toHaveBeenCalledWith("audit", { requireApproval: true });
    v.targets[2].pick();
    expect(logic2.props.actions.patch).toHaveBeenCalledWith("audit", { mode: "full" });
    v.kinds[2].add();
    expect(logic2.props.actions.addStep).toHaveBeenCalledWith(2);
    v.removeNode();
    expect(logic2.props.actions.removeStep).toHaveBeenCalledWith("audit");
    expect(actions.patch).not.toHaveBeenCalled();
  });

  it("translates the screen to English", () => {
    const { html } = screen({}, "en");
    expect(html).toContain("Run workflow");
    expect(html).toContain("Completed steps");
    expect(html).toContain("Agent Bus");
    expect(html).not.toContain("Uruchom workflow");
  });
});


describe("native workflow option persistence", () => {
  it("uses agent names rather than demonstration model versions in the picker", () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    const { vals } = screen();
    expect(vals.saAgents.map((a: { label: string }) => a.label)).toEqual(["Claude Code", "Codex", "Gemini"]);
  });

  it("does not claim a saved policy before persistence or after a failed save", async () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    let finish!: () => void;
    const patchLayout = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const toast = vi.fn();
    const { vals } = screen({ layout: { autoCloseWorkers: false, nestLimit: 4 }, actions: { patchLayout }, toast });
    const saving = vals.saToggleAutoClose();
    expect(toast).not.toHaveBeenCalled();
    finish();
    await saving;
    expect(patchLayout).toHaveBeenLastCalledWith({ autoCloseWorkers: true });
    expect(toast).toHaveBeenCalledTimes(1);
    toast.mockClear();
    patchLayout.mockRejectedValueOnce(new Error("fixture save failure"));
    await vals.saIncMax();
    expect(toast).toHaveBeenCalledExactlyOnceWith("Error: fixture save failure");
  });
});
