import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { buildStartSnapshot, emptyStartInput } from "./startModel";
import { NativeStartContent } from "./start";
import type { MessageKey } from "@/i18n";
import { translate } from "@/i18n";
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/state/prefs", () => ({
  useT: () => (key: MessageKey, vars?: Record<string, string | number>) => translate("pl", key, vars),
  usePrefs: () => ({ lang: "pl" }), getPrefs: () => ({}), setPrefs: vi.fn(),
}));
afterEach(() => vi.unstubAllGlobals());
describe("real Start data", () => {
  it("uses current sessions, projects, limits and saved tasks", () => {
    const input = emptyStartInput();
    input.projects = [{ path: "/fixture/project", name: "Synthetic workspace", lastActiveMs: 1, isGit: true, worktreeOf: null, claudeSessions: 1 }];
    input.sessions = [{ slug: "s1", path: "/fixture/project", agent: "claude", instance: 0 }];
    input.states = [{ slug: "s1", state: "working", event: "tool", ts: 20, message: "Reading fixture", sessionId: "c1" }];
    input.agents = [{ id: "claude", name: "Claude", command: "claude", installed: true, installable: false, builtin: true, acp: false, installHint: "" }];
    input.tasks = [{ id: "t1", title: "Real task from backend", notes: "", status: "todo", createdBy: "claude", projectPath: "/fixture/project", createdMs: 2 }];
    input.usage = [{ accountId: "account-1", agent: "claude", windows: [{ label: "5h", usedPercent: 37, resetsAt: 100 }] }];
    const snapshot = buildStartSnapshot(input);
    expect(snapshot.projects[0]).toMatchObject({ name: "Synthetic workspace", state: "working", sessions: 1, detail: "Reading fixture" });
    expect(snapshot.fleet[0]).toMatchObject({ id: "claude", sessions: 1 });
    expect(snapshot.quotas[0]).toMatchObject({ name: "account-1", value: 37 });
    expect(snapshot.tasks[0].title).toBe("Real task from backend");
    expect(snapshot.runs).toEqual([]);
  });
  it("drops states of terminated sessions and never invents measured history", () => {
    const input = emptyStartInput();
    input.states = [{ slug: "old", state: "waiting", event: "", ts: 1, message: "old", sessionId: null }];
    input.usage = [{ accountId: "a", agent: "claude", windows: [] }];
    expect(buildStartSnapshot(input)).toMatchObject({ projects: [], quotas: [], fleet: [], tasks: [], approvals: [], runs: [] });
  });
  it("renders native backend values with no browser fixture text", () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    const input = emptyStartInput();
    input.projects = [{ path: "/fixture", name: "Actual project record", lastActiveMs: 1, isGit: true, worktreeOf: null, claudeSessions: 0 }];
    input.tasks = [{ id: "t1", title: "Saved plan item", notes: "", status: "todo", createdBy: "codex", projectPath: "/fixture", createdMs: 2 }];
    const html = renderToStaticMarkup(<NativeStartContent onNewProject={vi.fn()} snapshot={buildStartSnapshot(input)} />);
    expect(html).toContain("Actual project record");
    expect(html).toContain("Saved plan item");
    expect(html).not.toMatch(/acme-crm|shop-frontend|Adam|oauth-fix|21:38|74%|4,20/);
    expect(html).toContain("desk-landing");
  });
  it("opens the bar over the system where there is one, with the keys the person has", () => {
    const html = (bar?: { keys: string; open: () => void }) => renderToStaticMarkup(<NativeStartContent onNewProject={vi.fn()} bar={bar} />);
    expect(html({ keys: "⌘⌥J", open: vi.fn() })).toContain('<span>Pasek Desk</span><span class="landing-action-kbd">⌘⌥J</span>');
    expect(html({ keys: "", open: vi.fn() })).toContain("<span>Pasek Desk</span></button>");
    expect(html()).not.toContain("Pasek Desk");
  });
});