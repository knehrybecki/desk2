import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Component as Options } from "./options.logic";

beforeEach(() => vi.stubGlobal("window", { __TAURI_INTERNALS__: {} }));
afterEach(() => vi.unstubAllGlobals());
function options(layout: Record<string, unknown> = {}) {
  const patchLayout = vi.fn(async (patch) => { inst.props.layout = { ...inst.props.layout, ...patch }; });
  const addFolder = vi.fn(async () => {});
  const toast = vi.fn();
  const inst = new Options({ layout, agents: [{ id: "codex", installed: true }], actions: { patchLayout, addFolder }, toast, tr: (s: string) => s });
  return { inst, patchLayout, addFolder, toast };
}
describe("native Options controls", () => {
  it("defaults to asking and persists each permission choice instead of reporting local success", async () => {
    const { inst, patchLayout } = options();
    expect(inst.renderVals().permDefaults.find((p: any) => p.selected)!.id).toBe("ask");
    await inst.renderVals().permDefaults.find((p: any) => p.id === "edits")!.pick();
    expect(patchLayout).toHaveBeenCalledWith({ permDefault: "edits" });
    expect(inst.renderVals().permDefaults.find((p: any) => p.selected)!.id).toBe("edits");
  });
  it("says which agents have no safety brake in a terminal", () => {
    const { inst } = options();
    inst.props.agents = [{ id: "claude", installed: true, brake: "everywhere" }, { id: "opencode", installed: true, brake: "chat" }, { id: "codex", installed: true }];
    expect(inst.renderVals().agents.map((a: any) => a.yoloName.includes("bez hamulca"))).toEqual([false, true, true]);
  });
  it("persists the leader, depth and worker-close options", async () => {
    const { inst, patchLayout } = options();
    await inst.renderVals().agents[0].pick();
    await inst.renderVals().nest.up();
    await inst.renderVals().toggleAutoClose();
    expect(patchLayout.mock.calls.map(([p]) => p)).toEqual([
      { leaderAgent: "codex" }, { nestLimit: 5 }, { autoCloseWorkers: true },
    ]);
    expect(options(inst.props.layout).inst.renderVals().s).toMatchObject({ autoClose: true });
  });
  it("starts delegated work with low effort until the owner picks another level", async () => {
    const { inst, patchLayout } = options();
    expect(inst.renderVals().delegatedEffort).toBe("low");
    expect(inst.renderVals().delegatedEfforts.map((e: any) => e.id)).toEqual(["low", "medium", "high", ""]);
    await inst.renderVals().pickDelegatedEffort({ target: { value: "medium" } });
    expect(patchLayout).toHaveBeenCalledWith({ delegatedEffort: "medium" });
    expect(inst.renderVals().delegatedEffort).toBe("medium");
    expect(options({ delegatedEffort: "" }).inst.renderVals().delegatedEffort).toBe("");
    // Set by hand in the file: shown as it is, not as something else.
    expect(options({ delegatedEffort: "max" }).inst.renderVals().delegatedEfforts.map((e: any) => e.id)).toContain("max");
  });
  it("lets a Manager with YOLO look after its sessions until the owner turns it off", async () => {
    const { inst, patchLayout } = options();
    expect(inst.renderVals().managerYolo).toBe(true);
    await inst.renderVals().toggleManagerYolo();
    expect(patchLayout).toHaveBeenCalledWith({ managerYolo: false });
    expect(inst.renderVals().managerYolo).toBe(false);
    await inst.renderVals().toggleManagerYolo();
    expect(patchLayout).toHaveBeenLastCalledWith({ managerYolo: true });
  });
  it("lets the owner call free only an agent whose payer Desk does not know", async () => {
    const { inst, patchLayout } = options({ freeAgents: ["gone"] });
    expect(inst.renderVals().freeAgents).toEqual([]);
    inst.props.agents = [
      { id: "claude", installed: true }, { id: "goose", installed: true, acp: true }, { id: "opencode", installed: false },
      { id: "mistral-vibe", name: "Mistral Vibe", installed: true, acpModes: true },
    ];
    const [vibe, ...rest] = inst.renderVals().freeAgents;
    expect([vibe.on, rest]).toEqual([false, []]);
    await vibe.toggle();
    expect(patchLayout).toHaveBeenLastCalledWith({ freeAgents: ["gone", "mistral-vibe"] });
    expect(inst.renderVals().freeAgents[0].on).toBe(true);
    await inst.renderVals().freeAgents[0].toggle();
    expect(patchLayout).toHaveBeenLastCalledWith({ freeAgents: ["gone"] });
  });
  it("does not offer an agent a way to replace owner consent", async () => {
    const { inst, patchLayout, toast } = options({ coordApprove: true });
    expect(inst.renderVals().coordApproveDisabled).toBe(true);
    expect(inst.renderVals().s.coordApprove).toBe(false);
    await inst.renderVals().toggleCoordApprove();
    expect(patchLayout).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalled();
  });
  it("guards folder selection while pending and permits another attempt after failure", async () => {
    const { inst, addFolder, toast } = options();
    let reject!: (e: Error) => void;
    addFolder.mockImplementationOnce(() => new Promise((_resolve, no) => { reject = no; }));
    const first = inst.renderVals().addFolder();
    expect(inst.renderVals().hasExtra).toBe(true);
    await inst.renderVals().addFolder();
    expect(addFolder).toHaveBeenCalledTimes(1);
    reject(new Error("cancelled by fixture"));
    await first;
    expect(inst.renderVals().hasExtra).toBe(false);
    expect(toast).toHaveBeenCalledWith("Error: cancelled by fixture");
    await inst.renderVals().addFolder();
    expect(addFolder).toHaveBeenCalledTimes(2);
  });
});
