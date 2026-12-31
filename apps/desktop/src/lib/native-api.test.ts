import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const native = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke, Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: native.listen }));
import { api } from "./api";

// One read from every screen and every API fixture family. Native rejection must
// propagate: a disconnected service must never turn into a plausible demo.
const reads: [keyof typeof api, unknown[]][] = [
  ["bootstrap", []], ["listProjects", []], ["listSessions", []], ["recentConversations", ["/test"]],
  ["sessionHistoryListing", [false]], ["sessionTranscript", ["claude", "", "test"]],
  ["projectFiles", ["/test"]], ["projectDir", ["/test", "src"]], ["runTargets", ["/test"]],
  ["listAgents", []], ["githubRepos", []], ["tileInfo", [["/test"]]], ["readText", ["/test/a"]],
  ["searchFiles", ["/test", "a"]], ["agentBrowserStatus", []], ["updateCheck", []],
  ["claudeDiscoverAll", []], ["chatDir", []], ["gitBranches", ["/test"]], ["usage", [["claude"]]],
  ["accountsList", []], ["accountsUsage", [["claude"]]], ["remoteStatus", []], ["remotePairing", []],
  ["remoteDevices", []], ["remoteSettings", []], ["cloudflaredStatus", []], ["workflowList", []],
  ["workflowBusMessages", ["test"]], ["automationsList", []], ["automationsRuns", ["test"]],
  ["automationsTemplates", []], ["dockerSnapshot", []], ["dockerSnapshot", ["host"]], ["dockerHostsList", []], ["dockerHostCheck", [null]], ["dockerComposeDirs", [["/test"]]], ["dockerContainerLogs", ["test"]],
  ["reviewStatus", ["/test"]], ["reviewDiff", ["/test", false]], ["reviewListCommits", ["/test"]], ["reviewGraph", ["/test"]], ["reviewCommitDiff", ["/test", "a"]],
  ["reviewListPrs", ["/test"]], ["reviewPrChecks", ["/test"]], ["reviewPrDiff", ["/test", 61]], ["serversLoad", []],
  ["voiceModelStatus", []], ["voiceShortcut", []], ["screenAx", []], ["screenCapture", []],
  ["screenActivity", []], ["mcpStatus", []], ["mcpPendingApprovals", []], ["mcpActionLog", []], ["mcpPlan", []],
];
beforeEach(() => {
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  native.invoke.mockReset().mockRejectedValue(new Error("native offline"));
});
afterEach(() => vi.unstubAllGlobals());
describe("native screen data sources", () => {
  it.each(reads)("%s never falls back to browser fixtures after a native failure", async (method, args) => {
    await expect((api[method] as (...args: unknown[]) => Promise<unknown>)(...args)).rejects.toThrow("native offline");
    expect(native.invoke).toHaveBeenCalled();
  });
  it("returns only the backend project data, not sample projects", async () => {
    const projects = [{ name: "Real local project", path: "/test/project" }];
    native.invoke.mockResolvedValue(projects);
    expect(await api.listProjects()).toBe(projects);
  });
  it("reports the download of an update and stops listening when it ends", async () => {
    const stop = vi.fn();
    native.listen.mockReset().mockResolvedValue(stop);
    const onProgress = vi.fn();
    await expect(api.updateInstall("2.0.7", onProgress)).rejects.toThrow("native offline");
    expect(native.listen).toHaveBeenCalledWith("update://progress", expect.any(Function));
    const progress = { downloaded: 1, total: 2, finished: false };
    native.listen.mock.calls[0][1]({ payload: progress });
    expect(onProgress).toHaveBeenCalledWith(progress);
    expect(stop).toHaveBeenCalledTimes(1);
  });
  it("tells the core which recording to stop", async () => {
    native.invoke.mockResolvedValue(undefined);
    await api.voiceStop({ owner: "live", captureId: 7 });
    expect(native.invoke).toHaveBeenLastCalledWith("voice_stop", { owner: "live", captureId: 7 });
  });
  it("tells the core which window the person has agreed to click", async () => {
    native.invoke.mockResolvedValue(undefined);
    await api.screenClick(300, 200, "left", false, 9);
    expect(native.invoke).toHaveBeenLastCalledWith("screen_click", { x: 300, y: 200, button: "left", double: false, window: 9 });
  });
  it("routes bot creation, editing and controls to native commands without browser fallback", async () => {
    const spec = {
      name: "Notes", avatar: "bot-fix", prompt: "Read local notes", host: "local" as const,
      agent: "claude", projectPath: "/fixture/project", triggers: [{ kind: "manual" as const }],
      permissions: { mode: "ask" as const, allowedTools: [] }, replies: ["inApp" as const],
      dailyLimit: null, paused: false,
    };
    const bot = { ...spec, id: "bot-test", createdMs: 1 };
    native.invoke.mockResolvedValueOnce(bot).mockResolvedValueOnce([bot]);
    expect(await api.automationsCreate(spec)).toEqual(bot);
    expect(native.invoke).toHaveBeenLastCalledWith("automations_create", { spec });
    expect(await api.automationsList()).toEqual([bot]);
    expect(native.invoke).toHaveBeenLastCalledWith("automations_list");
    native.invoke.mockResolvedValue(undefined);
    await api.automationsUpdate(bot.id, { ...spec, name: "Updated notes" });
    expect(native.invoke).toHaveBeenLastCalledWith("automations_update", { id: bot.id, spec: { ...spec, name: "Updated notes" } });
    await api.automationsPause(bot.id, true);
    expect(native.invoke).toHaveBeenLastCalledWith("automations_pause", { id: bot.id, paused: true });
    await api.automationsRunNow(bot.id);
    expect(native.invoke).toHaveBeenLastCalledWith("automations_run_now", { id: bot.id, run: null });
    await api.automationsRunNow(bot.id, "run-1");
    expect(native.invoke).toHaveBeenLastCalledWith("automations_run_now", { id: bot.id, run: "run-1" });
    await api.automationsWake(bot.id);
    expect(native.invoke).toHaveBeenLastCalledWith("automations_wake", { id: bot.id, sample: false });
    await api.automationsLook();
    expect(native.invoke).toHaveBeenLastCalledWith("automations_look");
    await api.automationsWeek("/invoices", "**/*.pdf", true);
    expect(native.invoke).toHaveBeenLastCalledWith("automations_week", { folder: "/invoices", glob: "**/*.pdf", added: true });
    await api.automationsMemory(bot.id);
    expect(native.invoke).toHaveBeenLastCalledWith("automations_memory", { id: bot.id });
    await api.automationsSaveMemory(bot.id, "Remember this");
    expect(native.invoke).toHaveBeenLastCalledWith("automations_save_memory", { id: bot.id, memory: "Remember this" });
    await api.automationsDelete(bot.id);
    expect(native.invoke).toHaveBeenLastCalledWith("automations_delete", { id: bot.id });
    native.invoke.mockRejectedValueOnce(new Error("Disk unavailable"));
    await expect(api.automationsCreate(spec)).rejects.toThrow("Disk unavailable");
  });
  it("retains sample data in the explicit browser preview", async () => {
    vi.stubGlobal("window", {});
    expect((await api.listProjects()).some(project => project.name === "acme-crm")).toBe(true);
    expect(native.invoke).not.toHaveBeenCalled();
  });
  it("lensTry asks the backend and stays empty in the browser preview", async () => {
    native.invoke.mockResolvedValue(null);
    expect(await api.lensTry("git status", "On branch main")).toBeNull();
    expect(native.invoke).toHaveBeenCalledWith("lens_try", { command: "git status", output: "On branch main" });
    vi.stubGlobal("window", {});
    native.invoke.mockClear();
    expect(await api.lensTry("git status", "On branch main")).toBeNull();
    expect(native.invoke).not.toHaveBeenCalled();
  });
});
