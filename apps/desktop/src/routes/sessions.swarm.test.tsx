// @vitest-environment happy-dom
// A swarm on the sessions screen: one row in place of the sessions of its agents, and its screen in place of the tiles.
import { swarmDemoRun, swarmDemoView, type FlowRun } from "@desk2/protocol";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { showSwarm } from "@/lib/shownSwarm";
import { setPrefs } from "@/state/prefs";
import { SwarmPlan } from "./flow/SwarmPlan";
import { SessionsView } from "./sessions";

const desk = vi.hoisted(() => ({}) as Record<string, any>);
const flows = vi.hoisted(() => ({ runs: [] as unknown[], card: null as (() => unknown) | null }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => desk }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
vi.mock("@/state/chats", () => {
  const store = { get: () => ({ chat: { turns: [] } }), create: vi.fn(), close: vi.fn() };
  const value = { store, threads: [], kept: { open: () => true, carry: () => () => {}, tileNames: () => new Map() } };
  return { useChats: () => value, useQuietChats: () => value, useChatThread: () => undefined };
});
vi.mock("./flow/flowData", async (load) => ({ ...(await load<object>()), useFlowRuns: () => ({ data: flows.runs }) }));
vi.mock("@/lib/programStatus", () => {
  const none = {};
  return { useProgramStatuses: () => none };
});
vi.mock("@/components/file-panel/FilePanel", () => ({ FilePanelLayout: ({ children }: any) => children }));
vi.mock("@/components/chat/ChatPane", () => ({ ChatPane: ({ threadId }: any) => <><textarea data-composer={threadId} />{flows.card?.() as any}</> }));
vi.mock("@/components/TerminalTile", () => ({ TerminalTile: ({ session }: any) => <textarea data-term={session.slug} /> }));

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
let run: FlowRun;
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const render = async () => {
  await act(async () => root.render(<QueryClientProvider client={client}><SessionsView /></QueryClientProvider>));
  await settle();
};
const click = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await render();
};
const press = async (key: string, code: string) => {
  const target = host.querySelector(".se")!;
  await act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key, code, metaKey: true, bubbles: true, cancelable: true })));
  await render();
};
const rows = () => [...host.querySelectorAll<HTMLElement>(".se-item-row")].map((e) => e.dataset.ctxSlug ?? `rój ${e.dataset.swarmRow}`);
const swarmRow = () => host.querySelector("[data-swarm-row] .se-item");
const board = () => host.querySelector("[data-swarm]");

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
  localStorage.clear();
  setPrefs({ lang: "pl" });
  run = swarmDemoRun("large", "work", Date.now());
  flows.runs = [run];
  flows.card = null;
  const boot = await api.bootstrap();
  const session = (slug: string, path = run.project) => ({ slug, path, agent: "claude", instance: 0, view: "chat" });
  const theirs = Object.values(run.roles).flatMap((r) => (r.slug ? [session(r.slug, `${run.project}-worktrees/${r.copy}`)] : []));
  Object.assign(desk, {
    home: "/p", layout: { ...boot.layout, keys: {}, lanes: [[]], slept: [], hiddenProjects: [], unread: [] },
    projects: [{ path: run.project, name: "kino-bilety", lastActiveMs: 0, isGit: true, worktreeOf: null, claudeSessions: 0 }],
    missingFolders: new Map(), hiddenSessions: [], states: [], branches: new Map(), dirtyCounts: new Map(),
    sessions: [session("kino-1"), session("kino-2"), ...theirs],
    accounts: [], agents: [{ id: "claude", installed: true }], accountSwitchSlug: null, accountAsk: null, activeSlug: "kino-1",
    setActiveSlug: vi.fn((slug: string) => (showSwarm(null), (desk.activeSlug = slug))),
    setAccountSwitchSlug: vi.fn(), openProjectSession: vi.fn(async () => ""), closeSessionTile: vi.fn(),
    restoreSessionTiles: vi.fn(), restoreLatestSessionTile: vi.fn(), killSession: vi.fn(), updateLayout: vi.fn(async () => {}),
    paletteOpen: false, setPaletteOpen: vi.fn(), runOpen: false, setRunOpen: vi.fn(), newProjectOpen: false,
    setNewProjectOpen: vi.fn(), setNewProjectName: vi.fn(), setWorkflowFocus: vi.fn(), locked: false,
    sessionPreviewRequested: false, setSessionPreviewRequested: vi.fn(),
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  act(() => showSwarm(null));
  host.remove();
});

it("is one row, and the sessions of its agents do not stand next to it", async () => {
  expect(desk.sessions.length).toBeGreaterThan(5);
  await render();
  expect([...rows()].sort()).toEqual(["kino-1", "kino-2", `rój ${run.id}`]);
  // A swarm under Manager keeps rail 0 beside its unfolded agents while kino-2 follows below.
  flows.runs = [{ ...run, manager: "kino-1" }];
  await render();
  const sw = host.querySelector<HTMLElement>(`[data-swarm-row="${run.id}"]`)!;
  expect([sw.dataset.depth, sw.dataset.rails]).toEqual(["1", "0"]);
  await click(sw.querySelector(".se-fold"));
  const agents = [...host.querySelectorAll<HTMLElement>(".rj-pomocnik")];
  expect(agents.length).toBeGreaterThan(1);
  expect(agents[0].dataset.rails).toBe("0 1");
  expect(agents.at(-1)!.dataset.rails).toBe("0");
  // Without the swarm they are ordinary sessions again.
  flows.runs = [];
  await render();
  expect(rows()).toHaveLength(desk.sessions.length);
});

it("shows its screen in place of the tiles, and a session brings the tiles back", async () => {
  await render();
  expect(board()).toBeNull();
  await click(swarmRow());
  expect(board()!.getAttribute("data-swarm")).toBe(run.id);
  expect(host.querySelector("[data-composer]")).toBeNull();
  await click(host.querySelector('.se-item-row[data-ctx-slug="kino-1"] .se-item'));
  expect(board()).toBeNull();
  expect(host.querySelector('[data-composer$="kino-1"]')).toBeTruthy();
});

it.each([["work", "Zobacz na żywo"], ["done", "Zobacz przebieg"]] as const)("opens from its card in a chat (%s), and a click in the chat still chooses the tile", async (moment, label) => {
  const view = swarmDemoView("large", Date.now());
  const shown = { ...swarmDemoRun("large", moment, Date.now()), hash: view.hash };
  flows.runs = [shown];
  flows.card = () => <SwarmPlan view={view} def={view.def!} run={shown} />;
  await render();
  await click([...host.querySelectorAll(".chat-tile button")].find((b) => b.textContent?.trim() === label));
  expect(board()?.getAttribute("data-swarm")).toBe(shown.id);
  await click(host.querySelector('.se-item-row[data-ctx-slug="kino-1"] .se-item'));
  expect(board()).toBeNull();
  desk.setActiveSlug.mockClear();
  await click(host.querySelector(".chat-tile header"));
  expect(desk.setActiveSlug).toHaveBeenCalledWith("kino-1");
});

it("has a number like a session, and the shortcuts of a tile do nothing while it is shown", async () => {
  await render();
  const numbers = [...host.querySelectorAll(".se-item .se-key")].map((e) => e.textContent);
  expect([...numbers].sort()).toEqual(["⌘1", "⌘2", "⌘3"]);
  await press("1", "Digit1");
  expect(board()).toBeTruthy();
  await press("w", "KeyW");
  expect(desk.closeSessionTile).not.toHaveBeenCalled();
  expect(desk.killSession).not.toHaveBeenCalled();
  await press("2", "Digit2");
  expect(board()).toBeNull();
  expect(desk.setActiveSlug).toHaveBeenCalled();
});

it("shows a session of an agent when it was opened, and only that one", async () => {
  const slug = Object.values(run.roles).find((r) => r.slug)!.slug!;
  desk.activeSlug = slug;
  await render();
  expect(rows()).toContain(slug);
  expect(rows()).toHaveLength(4);
  await click(swarmRow());
  expect(rows()).not.toContain(slug);
});

it("goes away when its run does", async () => {
  await render();
  await click(swarmRow());
  flows.runs = [];
  await render();
  expect(board()).toBeNull();
  expect(host.querySelector('[data-composer$="kino-1"]')).toBeTruthy();
});

it("a swarm that asks stands over the tree once, and a click opens its screen", async () => {
  flows.runs = [swarmDemoRun("large", "trouble", Date.now())];
  await render();
  const rows = [...host.querySelectorAll(".kw-waiting .kw-row")];
  expect(rows).toHaveLength(1);
  expect(rows[0].textContent).toContain("Rój");
  await click(rows[0]);
  expect(board()!.getAttribute("data-swarm")).toBe((flows.runs[0] as FlowRun).id);
});
