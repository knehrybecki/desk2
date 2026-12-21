import { describe, expect, it, vi } from "vitest";
import { Component as OptionsLogic } from "./options.logic";

// The real app, not the browser preview: settings go to the backend.
vi.mock("@/lib/runtime", () => ({ isBrowserPreview: () => false, isTauriRuntime: () => true }));

const known = { id: "goose", name: "Goose", command: "goose", installed: false, installable: false, builtin: true, acp: true, installHint: "https://goose-docs.ai" };

function make(layout: Record<string, unknown> = {}) {
  const actions = { addAgent: vi.fn(), patchLayout: vi.fn(), installAgent: vi.fn(), setKey: vi.fn(), setAutostart: vi.fn(), copy: vi.fn() };
  const inst = new OptionsLogic({
    tab: "agents", version: "2", isDev: false, supportDir: "/x", tmuxSocket: "desk", layout, agents: [known],
    sessions: [], hiddenSessions: [], actions, toast: vi.fn(), go: vi.fn(), tr: (s: string) => s,
  });
  return { inst, actions };
}

describe("Options agents: catalog, custom agent, permission", () => {
  it("shows catalog agents with name, ACP flag and how to install a missing one", () => {
    const rows = (make().inst.renderVals() as { agents: Record<string, unknown>[] }).agents;
    expect(rows[0]).toMatchObject({ name: "Goose", acp: true, how: "https://goose-docs.ai", howLink: true, missing: true, canInstall: false });
  });

  it("adds a custom agent with its ACP flag and refuses a catalog name", async () => {
    const { inst, actions } = make();
    inst.setState({ name: "Goose", command: "x", acp: true });
    await inst.addAgent();
    expect(actions.addAgent).not.toHaveBeenCalled();
    inst.setState({ name: "mine", command: "mine --serve", acp: true });
    await inst.addAgent();
    expect(actions.addAgent).toHaveBeenCalledWith("mine", "mine --serve", true);
  });

  it("stores the permission setting in the layout", async () => {
    const { inst, actions } = make({ permDefault: "ask" });
    const vals = inst.renderVals() as { permDefaults: { id: string; selected: boolean; pick: () => Promise<void> }[] };
    expect(vals.permDefaults.filter((p) => p.selected).map((p) => p.id)).toEqual(["ask"]);
    await vals.permDefaults.find((p) => p.id === "auto")!.pick();
    expect(actions.patchLayout).toHaveBeenCalledWith({ permDefault: "auto" });
  });
});
