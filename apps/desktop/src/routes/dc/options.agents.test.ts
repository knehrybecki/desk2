import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { compile } from "@/dc/logic";
import { renderTemplate } from "@/dc/render";
import { Component as OptionsLogic } from "./options.logic";
import template from "./options.tpl.html?raw";

// The real app, not the browser preview: settings go to the backend.
vi.mock("@/lib/runtime", () => ({ isBrowserPreview: () => false, isTauriRuntime: () => true }));

const installedClaude = { id: "claude", name: "Claude Code", command: "claude", installed: true, installable: false, builtin: true, acp: false, installHint: "" };
const installedGoose = { id: "goose", name: "Goose", command: "goose", installed: true, installable: false, builtin: true, acp: true, installHint: "" };
const missingCodex = { id: "codex", name: "Codex", command: "codex", installed: false, installable: true, builtin: true, acp: false, installHint: "npm install -g @openai/codex" };

function make(layout: Record<string, unknown> = {}, agents = [installedClaude, installedGoose, missingCodex]) {
  const actions = { patchLayout: vi.fn(async () => {}), setKey: vi.fn(), setAutostart: vi.fn(), copy: vi.fn() };
  const inst = new OptionsLogic({
    tab: "agents", version: "2", isDev: false, supportDir: "/x", tmuxSocket: "desk", layout, agents,
    sessions: [], hiddenSessions: [], actions, toast: vi.fn(), go: vi.fn(), tr: (s: string) => s,
  });
  return { inst, actions };
}

describe("Options agents: auto-detected available agents, Orca view mode, defaults & extras", () => {
  it("shows only installed (available) agents and hides uninstalled ones without manual add form", () => {
    const { inst } = make();
    const v = inst.renderVals() as Record<string, unknown>;
    const rows = v.agents as { id: string; name: string; acp: boolean; ready: boolean }[];
    expect(rows.map((r) => r.id)).toEqual(["claude", "goose"]);
    expect(rows[1]).toMatchObject({ name: "Goose", acp: true, ready: true });
    expect(v.availableCount).toBe(2);
    const html = renderToStaticMarkup(renderTemplate(compile(template), v));
    expect(html).toContain("Claude Code");
    expect(html).toContain("Goose");
    expect(html).not.toContain("Codex");
    expect(html).not.toContain("+ Dodaj agenta");
    expect(html).not.toContain("brak w PATH");
  });

  it("switches default view mode between Chat and Terminal and expands per-agent choices", async () => {
    const { inst, actions } = make({ chatUi: true });
    const v1 = inst.renderVals() as { viewMode: { isChat: boolean; isTerm: boolean; pickTerm: () => Promise<void> }; togglePerAgent: () => void; s: { perAgentOpen: boolean } };
    expect(v1.viewMode.isChat).toBe(true);
    expect(v1.viewMode.isTerm).toBe(false);
    await v1.viewMode.pickTerm();
    expect(actions.patchLayout).toHaveBeenCalledWith({ chatUi: false });
    expect(v1.s.perAgentOpen).toBe(false);
    v1.togglePerAgent();
    expect((inst.renderVals() as { s: { perAgentOpen: boolean } }).s.perAgentOpen).toBe(true);
  });

  it("stores default agent, permission setting, per-agent override, CLI updates and cache timer", async () => {
    const { inst, actions } = make({ permDefault: "ask", agentCliUpdates: "remind", promptCacheTimer: false });
    const vals = inst.renderVals() as {
      permDefaults: { id: string; selected: boolean; pick: () => Promise<void> }[];
      pickLeaderSelect: (e: { target: { value: string } }) => Promise<void>;
      agents: { id: string; pickPerm: (e: { target: { value: string } }) => Promise<void> }[];
      cliUpdateModes: { id: string; selected: boolean; pick: () => Promise<void> }[];
      togglePromptCacheTimer: () => Promise<void>;
    };
    expect(vals.permDefaults.filter((p) => p.selected).map((p) => p.id)).toEqual(["ask"]);
    await vals.permDefaults.find((p) => p.id === "auto")!.pick();
    expect(actions.patchLayout).toHaveBeenCalledWith({ permDefault: "auto" });

    await vals.pickLeaderSelect({ target: { value: "goose" } });
    expect(actions.patchLayout).toHaveBeenCalledWith({ leaderAgent: "goose" });

    await vals.agents[0].pickPerm({ target: { value: "yolo" } });
    expect(actions.patchLayout).toHaveBeenCalledWith({ agentPerms: { claude: "yolo" } });

    expect(vals.cliUpdateModes.find((m) => m.selected)?.id).toBe("remind");
    await vals.cliUpdateModes.find((m) => m.id === "auto")!.pick();
    expect(actions.patchLayout).toHaveBeenCalledWith({ agentCliUpdates: "auto" });

    await vals.togglePromptCacheTimer();
    expect(actions.patchLayout).toHaveBeenCalledWith({ promptCacheTimer: true });
  });
});
