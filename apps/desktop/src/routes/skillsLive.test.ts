import { afterEach, describe, expect, it, vi } from "vitest";
import { Component } from "./dc/skills.logic";
import { buildServerRows, buildSkillRows } from "./skillsModel";

const native = () => vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
afterEach(() => vi.unstubAllGlobals());
const server = { id: "local::global", name: "local", access: "00000", transport: "stdio", connected: false, latency: 0, writableAgents: ["codex", "gemini", "opencode"] };

describe("native Skills hub actions", () => {
  it("per-agent switch persists before changing its displayed value", async () => {
    native();
    const onToggle = vi.fn().mockResolvedValue(undefined);
    const view = new Component({ servers: [server], skills: [], plugins: [], onToggle });
    await view.renderVals().servers[0].access[1].toggle();
    expect(onToggle).toHaveBeenCalledWith("mcp", "local::global", "codex", true);
    expect(view.renderVals().servers[0].access[1].on).toBe(true);
  });
  it("failed switch is not shown as saved", async () => {
    native();
    const view = new Component({ servers: [server], skills: [], plugins: [], onToggle: vi.fn().mockRejectedValue(new Error("Brak zapisu")) });
    await view.renderVals().servers[0].access[1].toggle();
    expect(view.renderVals().servers[0].access[1].on).toBe(false);
    expect(view.state.notice).toContain("Brak zapisu");
  });
  it("test result comes from backend initialize, not a local timer", async () => {
    native();
    const onTest = vi.fn().mockResolvedValue({ latencyMs: 42, tools: 7 });
    const view = new Component({ servers: [server], skills: [], plugins: [], onTest });
    await view.renderVals().servers[0].test();
    expect(onTest).toHaveBeenCalledWith("local::global");
    expect(view.renderVals().servers[0]).toMatchObject({ connected: true, latency: 42, count: 7 });
  });
  it("a failed test never claims connection or displays success tick", async () => {
    native();
    const view = new Component({ servers: [server], skills: [], plugins: [], onTest: vi.fn().mockRejectedValue(new Error("Upłynął czas")) });
    await view.renderVals().servers[0].test();
    expect(view.renderVals().servers[0]).toMatchObject({ connected: false, testing: false, testOk: false });
    expect(view.renderVals().servers[0].testError).toContain("Upłynął czas");
  });
  it("adds a native server only after the backend stores it", async () => {
    native();
    const onAdd = vi.fn().mockResolvedValue(undefined);
    const view = new Component({ servers: [], skills: [], plugins: [], onAdd });
    view.renderVals().openAdd();
    expect(view.renderVals().targetAgents).toEqual(expect.arrayContaining([expect.objectContaining({ id: "claude" })]));
    view.renderVals().typeAgent({ target: { value: "claude" } });
    view.renderVals().typeName({ target: { value: "local" } });
    view.renderVals().typeCommand({ target: { value: "node ./fixture.mjs" } });
    await view.renderVals().addServer();
    expect(onAdd).toHaveBeenCalledWith({ name: "local", command: "node ./fixture.mjs", envNames: [], agent: "claude" });
    expect(view.state.adding).toBe(false);
  });
  it("opens each project source in its own project and keeps matching names distinct", async () => {
    native();
    const onEditSource = vi.fn().mockResolvedValue(undefined);
    const skills = buildSkillRows(["first", "second"].map(project => ({
      id: project, name: "docs", description: "", path: `/fixture/${project}/.grok/skills/docs/SKILL.md`,
      source: "grok-project", projectPath: `/fixture/${project}`, hasScripts: false,
      syncedAgents: ["grok"], injectMode: "auto-inject",
    })));
    const servers = buildServerRows([{
      id: "grok::project::docs", name: "docs", transport: "stdio", command: "docs", args: [],
      url: null, envKeys: [], source: "grok", scope: "project", projectPath: "/fixture/first",
      enabled: true, syncedAgents: ["grok"], approvalPolicy: "ask", useWireGuard: false,
    }]);
    const view = new Component({ skills, servers, onEditSource });
    view.renderVals().rows[1].open();
    await view.renderVals().openEditor();
    expect(onEditSource).toHaveBeenNthCalledWith(1, { projectPath: "/fixture/second", file: ".grok/skills/docs/SKILL.md" });
    const card = view.renderVals().servers[0];
    expect(card.access[3]).toMatchObject({ name: "Grok", on: true });
    expect(card.canEditSource).toBe(true);
    await card.editSource();
    expect(onEditSource).toHaveBeenNthCalledWith(2, { projectPath: "/fixture/first", file: ".grok/config.toml" });
  });
  it("shows the read-only backend plugin list without prototype plugins", () => {
    native();
    const view = new Component({ servers: [], skills: [], plugins: [{ id: "plugin-a", name: "Plugin A", agent: "claude", path: "/fixture/plugin-a", enabled: true, version: "1.2" }] });
    expect(view.renderVals().plugins).toHaveLength(1);
    expect(view.renderVals().plugins[0]).toMatchObject({ name: "Plugin A", readonly: true });
    expect(view.renderVals().plugins.some((x: { name: string }) => x.name === "Motyw Nord")).toBe(false);
  });
  it("refresh reports a read and does not invent a sync report", async () => {
    native(); const toast=vi.fn(), onRefresh=vi.fn().mockResolvedValue(undefined), onSync=vi.fn();
    const view=new Component({servers:[],skills:[],plugins:[],onRefresh,onSync,toast});
    await view.renderVals().sync();
    expect(onRefresh).toHaveBeenCalledOnce(); expect(onSync).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith("Odświeżono dane z konfiguracji agentów.");
  });
});
