import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const native = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke, Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: native.listen }));
import { api } from "./api";

// One read from every screen and every API fixture family. Native rejection must
// propagate: a disconnected service must never turn into a plausible demo.
const reads: [keyof typeof api, unknown[]][] = [
  ["bootstrap", []], ["listProjects", []], ["listSessions", []], ["recentConversations", ["/test"]],
  ["projectFiles", ["/test"]], ["projectDir", ["/test", "src"]], ["runTargets", ["/test"]],
  ["listAgents", []], ["githubRepos", []], ["tileInfo", [["/test"]]], ["readText", ["/test/a"]],
  ["searchFiles", ["/test", "a"]], ["agentBrowserStatus", []], ["updateCheck", []],
  ["claudeDiscoverAll", []], ["chatDir", []], ["gitBranches", ["/test"]], ["usage", [["claude"]]],
  ["accountsList", []], ["accountsUsage", [["claude"]]], ["remoteStatus", []], ["remotePairing", []],
  ["remoteDevices", []], ["remoteSettings", []], ["cloudflaredStatus", []], ["workflowList", []],
  ["workflowBusMessages", ["test"]], ["automationsList", []], ["automationsRuns", ["test"]],
  ["automationsTemplates", []], ["dockerSnapshot", []], ["dockerContainerLogs", ["test"]],
  ["reviewStatus", ["/test"]], ["reviewDiff", ["/test", false]], ["reviewListCommits", ["/test"]],
  ["reviewListPrs", ["/test"]], ["reviewPrChecks", ["/test"]], ["serversLoad", []],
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
  it("retains sample data in the explicit browser preview", async () => {
    vi.stubGlobal("window", {});
    expect((await api.listProjects()).some(project => project.name === "acme-crm")).toBe(true);
    expect(native.invoke).not.toHaveBeenCalled();
  });
});
