// @vitest-environment happy-dom
// End-to-end UI tests for Cloud Agents with a stubbed provider (no live network/cloud calls).
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThermalStatus } from "@/lib/thermal";
import type { WorkStatus } from "@/lib/work";
import type { CloudAssessment, CloudRun, CloudStatus } from "@/lib/cloud";
import { setPrefs } from "@/state/prefs";

const mock = vi.hoisted(() => ({
  invoke: vi.fn(),
  navigate: vi.fn(),
  toast: vi.fn(),
  desk: {} as Record<string, any>,
  tauri: true,
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mock.invoke }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mock.navigate }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => mock.toast }));
vi.mock("@/lib/runtime", () => ({ isTauriRuntime: () => mock.tauri, isBrowserPreview: () => !mock.tauri }));
vi.mock("@/lib/api", async (orig) => {
  const actual = await orig<typeof import("@/lib/api")>();
  return { ...actual, isTauriRuntime: () => mock.tauri };
});
vi.mock("@/state/deskContext", () => ({ useDesk: () => mock.desk }));
vi.mock("@/state/chats", () => {
  const store = { get: () => ({ chat: { turns: [] } }), create: vi.fn(), close: vi.fn() };
  const kept = { open: () => true, carry: () => () => {} };
  return { useChats: () => ({ store, threads: [], kept }) };
});
vi.mock("@/routes/flow/flowData", () => ({ useFlowRuns: () => ({ data: undefined }) }));
vi.mock("@/lib/programStatus", () => ({ useProgramStatuses: () => ({}) }));
vi.mock("@/components/file-panel/FilePanel", () => ({ FilePanelLayout: ({ children }: any) => children }));
vi.mock("@/components/chat/ChatPane", () => ({ ChatPane: () => null }));
vi.mock("@/components/TerminalTile", () => ({ TerminalTile: () => null }));

import { WorkChip } from "./WorkPanel";
import { SessionsView } from "@/routes/sessions";
import { api } from "@/lib/api";

const heat: ThermalStatus = {
  celsius: 68, limit: 75, fanSteps: [], fanStep: null, fanMargin: 7, slowed: false, processes: 0, cannotSlow: null, fans: null,
  emergency: 0, halted: false, frozen: 0, jobs: 0, hottest: null, cores: null, haltedBy: null, sees: "cores", standby: false,
};
const busyWork: WorkStatus = {
  on: true, queue: true, compilers: { running: 6, limit: 8 },
  running: [{ kind: "build", owner: "local-1", secs: 240 }],
  waiting: [], full: ["build", "test"], power: null, slowed: 0, you: false, lowered: false, seesPerson: true, cpu: 84, memory: { used: 22, total: 32 }, shared: null,
};

function makeRun(over: Partial<CloudRun> = {}): CloudRun {
  return {
    id: "cloud-1",
    slug: "cloud:cloud-1",
    projectRoot: "/work/shop",
    workDir: "/work/shop",
    service: "claude",
    model: "sonnet",
    account: null,
    task: "Testy koszyka",
    baseBranch: "main",
    targetBranch: "chmura/testy-koszyka",
    why: "relief",
    startedAt: 1_700_000_000,
    elapsedSecs: 360,
    attempts: 1,
    usedPercent: 6,
    state: { kind: "running" },
    url: "https://claude.ai/code/session_1",
    trouble: null,
    logs: ["Desk: wysłano do chmury (claude)."],
    ...over,
  };
}

let root: Root;
let host: HTMLDivElement;
let qc: QueryClient;
let statusData: CloudStatus;
let runsData: CloudRun[];
let assessmentData: CloudAssessment;
const actionsCalled: { id: string; action: string }[] = [];

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 15))));
const render = async (node: React.ReactNode) => {
  await act(async () => root.render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>));
  await settle();
};
const typeInput = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
};
const click = async (el: Element | null | undefined) => {
  await act(async () => (el as HTMLElement).click());
  await settle();
};
const changeSelect = async (el: HTMLSelectElement, value: string) => {
  await act(async () => {
    el.value = value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
};
const buttonByText = (text: string, within: ParentNode = document) =>
  [...within.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setPrefs({ lang: "pl" });
  mock.tauri = true;
  actionsCalled.length = 0;
  statusData = { auto: true, reserve: 20, atOnce: 2, available: [], projects: [[]] };
  runsData = [];
  assessmentData = {
    project: "/work/shop",
    service: "claude",
    wish: "auto",
    busy: true,
    allowed: true,
    available: true,
    place: "cloud",
    why: "relief",
    refused: false,
    budgets: [{ label: "5h", used: 42, here: 10, cloud: 11, resetsAt: 1_900_000_000 }],
  };
  mock.invoke.mockImplementation(async (cmd: string, args: any) => {
    if (cmd === "cloud_status") return statusData;
    if (cmd === "cloud_runs") return runsData;
    if (cmd === "cloud_decide") return { ...assessmentData, wish: args.wish };
    if (cmd === "cloud_run_action") {
      actionsCalled.push({ id: args.id, action: args.action });
      return runsData.find((r) => r.id === args.id) ?? makeRun();
    }
    if (cmd === "work_status") return busyWork;
    if (cmd === "thermal_status") return heat;
    if (cmd === "workflow_list" || cmd === "automations_list") return [];
    if (cmd === "chat_dir") return "/work/.chats";
    if (cmd === "worktree_disk_state") return { disks: [], waiting: [] };
    if (cmd === "inbox_view") return { locked: false, rows: [], dots: [] };
    return undefined;
  });
  Object.assign(mock.desk, {
    home: "/work",
    layout: {
      titles: {}, colors: {}, keys: {}, lanes: [[]], autostart: [], slept: [], hiddenProjects: [], unread: [],
      fontSize: 12, tileLayout: "stack", smooth: { on: true, mode: "balanced", builds: null, tests: null },
    },
    projects: [
      { path: "/work/shop", name: "Sklep", lastActiveMs: 0, isGit: true, worktreeOf: null, claudeSessions: 0 },
      { path: "/work/firm", name: "Firmowa", lastActiveMs: 0, isGit: true, worktreeOf: null, claudeSessions: 0 },
    ],
    sessions: [{ slug: "local-1", path: "/work/shop", agent: "claude", instance: 0, view: "term" }],
    hiddenSessions: [],
    states: [],
    branches: new Map([["/work/shop", "main"], ["/work/firm", "main"]]),
    dirtyCounts: new Map(),
    accounts: [],
    agents: [{ id: "claude", installed: true }, { id: "codex", installed: true }],
    accountSwitchSlug: null,
    accountAsk: null,
    activeSlug: "local-1",
    setActiveSlug: vi.fn(),
    setAccountSwitchSlug: vi.fn(),
    openProjectSession: vi.fn(async () => "cloud:cloud-1"),
    restoreSessionTiles: vi.fn(),
    killSession: vi.fn(),
    updateLayout: vi.fn(async () => {}),
    paletteOpen: false, setPaletteOpen: vi.fn(),
    runOpen: false, setRunOpen: vi.fn(),
    newProjectOpen: false, setNewProjectOpen: vi.fn(), setNewProjectName: vi.fn(),
    setWorkflowFocus: vi.fn(), locked: false,
    sessionPreviewRequested: false, setSessionPreviewRequested: vi.fn(),
  });
  host = document.createElement("div");
  document.body.append(host);
  qc = new QueryClient();
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

describe("safe visibility gate when no live cloud provider is ready", () => {
  it("hides cloud launch options in New Worktree and hides the cloud section in Smooth Work", async () => {
    await render(<SessionsView />);
    await click(buttonByText("Nowy worktree", host));
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Uruchom na"]')!;
    expect([...select.options].map((o) => o.value)).toEqual(["local"]);
    expect(host.querySelector(".ch-nota")).toBeNull();

    await render(<WorkChip work={busyWork} heat={heat} />);
    expect(host.querySelector(".pp-chip")!.textContent).not.toContain("w chmurze");
    await click(host.querySelector(".pp-chip"));
    expect(document.querySelector(".ch-sec")).toBeNull();
  });
});

describe("New Worktree place picker with a stubbed provider", () => {
  it("shows decision note, blocks cloud without consent, and passes place to open_session", async () => {
    statusData = { auto: true, reserve: 20, atOnce: 2, available: ["claude"], projects: [["claude"], []] };
    await render(<SessionsView />);
    await click(buttonByText("Nowy worktree", host));

    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Uruchom na"]')!;
    expect([...select.options].map((o) => o.value)).toEqual(["auto", "here", "cloud"]);
    // Nobody is in the cloud to say what to do: without a task Desk keeps the session here.
    const task = () => host.querySelector<HTMLTextAreaElement>(".se-modal textarea")!;
    expect(host.querySelector(".ch-nota")!.textContent).toContain("tylko sesje z zadaniem");
    await typeInput(task(), "Popraw rabaty");
    expect(host.querySelector(".ch-nota")!.textContent).toContain("Desk wybrał: chmura");
    expect(host.querySelector(".ch-nota")!.textContent).toContain("ostatni commit gałęzi main");
    expect(host.querySelector(".ch-szac")!.textContent).toContain("ok. 11%");
    await typeInput(task(), "");

    // Refused cloud choice without consent blocks submit and offers "Otwórz zgody".
    assessmentData = { ...assessmentData, project: "/work/firm", allowed: false, place: null, why: "noConsent", refused: true };
    await changeSelect(select, "cloud");
    expect(host.querySelector(".ch-nota")!.textContent).toContain("brak zgody na Claude");
    const submit = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Wyślij do chmury")) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(buttonByText("Otwórz zgody", host)).toBeTruthy();

    // Allowed cloud choice submits with `place: "cloud"` without creating a local worktree.
    assessmentData = { ...assessmentData, project: "/work/shop", allowed: true, place: "cloud", why: "chosen", refused: false };
    await changeSelect(select, "auto");
    await changeSelect(select, "cloud");
    const input = host.querySelector<HTMLInputElement>(".se-modal input.field")!;
    await typeInput(input, "testy-koszyka");
    expect(submit.disabled).toBe(true);
    await typeInput(task(), "Popraw rabaty\nI dodaj testy");
    expect(submit.disabled).toBe(false);
    await click(submit);
    expect(mock.desk.openProjectSession).toHaveBeenCalledWith("/work/shop", "claude", { place: "cloud", task: "Popraw rabaty\nI dodaj testy", branch: "testy-koszyka" });
    expect(host.querySelector(".se-modal")).toBeNull();
  });

  it("refuses an agent without a cloud", async () => {
    statusData = { auto: true, reserve: 20, atOnce: 2, available: ["claude"], projects: [["claude"], []] };
    await render(<SessionsView />);
    await click(buttonByText("Nowy worktree", host));
    await changeSelect(host.querySelector<HTMLSelectElement>('select[aria-label="Uruchom na"]')!, "cloud");
    await changeSelect(host.querySelector<HTMLSelectElement>('select[aria-label="Agent"]')!, "gemini");
    expect(host.querySelector(".ch-nota")!.textContent).toContain("Gemini nie działa teraz w chmurze");
    expect(([...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Wyślij do chmury")) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("cloud runs in tree, tile, and Smooth Work panel", () => {
  it("renders cloud mark, badge, why-bar, ready-to-merge, failed, and limit-exhausted states", async () => {
    statusData = { auto: true, reserve: 20, atOnce: 2, available: ["claude", "codex"], projects: [["claude", "codex"]] };
    runsData = [makeRun()];
    mock.desk.activeSlug = "cloud:cloud-1";
    await render(<SessionsView />);

    // Tree cloud mark & tile cloud badge
    expect(host.querySelector(".se-item .ch-mark")).not.toBeNull();
    const badge = host.querySelector<HTMLButtonElement>("button.ch-badge")!;
    expect(badge.textContent).toContain("chmura");
    expect(host.querySelector(".ch-bar")).toBeNull();

    // Clicking "chmura" toggles "Dlaczego w chmurze?" bar and MoveLocal action
    await click(badge);
    expect(host.querySelector(".ch-bar")!.textContent).toContain("Dlaczego w chmurze?");
    await click(buttonByText("Przenieś na tego Maca", host));
    expect(actionsCalled).toContainEqual({ id: "cloud-1", action: "moveLocal" });
    // The task goes along as a message, never as a command of the terminal.
    expect(mock.desk.openProjectSession).toHaveBeenCalledWith("/work/shop", "claude", { place: "here", task: "Testy koszyka" });

    // Ready to merge state
    runsData = [makeRun({ state: { kind: "readyToMerge", branch: "chmura/testy-koszyka", files: 3, insertions: 48, deletions: 12, summary: "Gotowe" } })];
    await act(async () => void (await qc.invalidateQueries({ queryKey: ["cloud-runs"] })));
    await settle();
    expect(host.textContent).toContain("Wynik czeka na scalenie");
    expect(host.querySelector(".ch-bar")!.textContent).toContain("3 pliki, +48 −12");
    await click(buttonByText("Pokaż zmiany", host));
    expect(mock.navigate).toHaveBeenCalledWith({ to: "/przeglad", search: { cloud: "cloud-1" } });
    await click(buttonByText("Scal do main", host));
    expect(actionsCalled).toContainEqual({ id: "cloud-1", action: "merge" });

    // Failed state
    runsData = [makeRun({ state: { kind: "failed", message: "Brak odpowiedzi serwera", usedPercent: 2, attempts: 2, canRetry: true, canFetch: true } })];
    await act(async () => void (await qc.invalidateQueries({ queryKey: ["cloud-runs"] })));
    await settle();
    expect(host.textContent).toContain("Chmura przerwała zadanie");
    expect(host.querySelector(".ch-bar")!.textContent).toContain("Zadanie w chmurze się nie udało");
    await click(buttonByText("Spróbuj ponownie", host));
    expect(actionsCalled).toContainEqual({ id: "cloud-1", action: "retry" });

    // Limit exhausted state
    runsData = [makeRun({ state: { kind: "limitExhausted", resetsAt: 1_900_000_000, message: "limit wyczerpany", waitingResume: false } })];
    await act(async () => void (await qc.invalidateQueries({ queryKey: ["cloud-runs"] })));
    await settle();
    expect(host.textContent).toContain("Brak limitu");
    expect(host.querySelector(".ch-bar")!.textContent).toContain("Claude nie ma już limitu");
    await click(buttonByText("Poczekaj i wznów", host));
    expect(actionsCalled).toContainEqual({ id: "cloud-1", action: "waitResume" });
  });

  it("says when the agent asks, ended without changes, or cannot be reached", async () => {
    const open = vi.spyOn(api, "openExternal").mockResolvedValue();
    mock.desk.activeSlug = "cloud:cloud-1";
    const show = async (over: Partial<CloudRun>) => {
      runsData = [makeRun(over)];
      await act(async () => void (await qc.invalidateQueries({ queryKey: ["cloud-runs"] })));
      await settle();
    };
    runsData = [makeRun({ state: { kind: "starting" }, url: null })];
    await render(<SessionsView />);
    expect(host.textContent).toContain("Wysyłam kod do chmury");

    await show({ state: { kind: "waiting", question: "Która baza?" } });
    expect(host.textContent).toContain("Agent pyta i czeka");
    expect(host.querySelector(".ch-bar")!.textContent).toContain("Która baza?");
    await click(buttonByText("Odpowiedz w Claude", host));
    expect(open).toHaveBeenCalledWith("https://claude.ai/code/session_1");

    await show({ trouble: "Nie ma połączenia z chmurą Claude" });
    expect(host.querySelector(".ch-bar")!.textContent).toContain("Agent pracuje dalej");
    await click(buttonByText("Sprawdź teraz", host));
    expect(actionsCalled).toContainEqual({ id: "cloud-1", action: "fetch" });

    await show({ state: { kind: "empty", summary: "Wszystko już działa." } });
    expect(host.querySelector(".ch-bar")!.textContent).toContain("Wszystko już działa.");

    await show({ state: { kind: "failed", message: "Zmiany są za duże", usedPercent: null, attempts: 1, canRetry: false, canFetch: true } });
    expect(buttonByText("Spróbuj ponownie", host)).toBeUndefined();
    expect(buttonByText("Pobierz ponownie", host)).toBeTruthy();
    expect(host.querySelector(".ch-bar")!.textContent).toContain("Praca agenta jest nadal w jego sesji");
  });

  it("closes a finished task at once and one that runs only from its bar", async () => {
    mock.desk.sessions = [];
    mock.desk.activeSlug = "cloud:cloud-1";
    runsData = [makeRun()];
    await render(<SessionsView />);
    const close = () => host.querySelector('button[aria-label="Zamknij projekt"]');
    await click(close());
    expect(actionsCalled).toEqual([]);
    await click(buttonByText("Zatrzymaj i zamknij", host));
    expect(actionsCalled).toEqual([{ id: "cloud-1", action: "close" }]);

    runsData = [makeRun({ state: { kind: "merged", branch: "chmura/testy-koszyka" } })];
    await act(async () => void (await qc.invalidateQueries({ queryKey: ["cloud-runs"] })));
    await settle();
    await click(close());
    expect(actionsCalled).toHaveLength(2);
  });

  it("shows running cloud tasks in the Smooth Work status chip and panel", async () => {
    runsData = [
      makeRun({ id: "c1", slug: "cloud:c1", service: "claude", task: "Testy koszyka", elapsedSecs: 360 }),
      makeRun({ id: "c2", slug: "cloud:c2", service: "codex", task: "Przegląd płatności", elapsedSecs: 180 }),
    ];
    await render(<WorkChip work={busyWork} heat={heat} />);
    expect(host.querySelector(".pp-chip")!.textContent).toContain("w chmurze 2");
    await click(host.querySelector(".pp-chip"));
    const sec = document.querySelector(".ch-sec")!;
    expect(sec.textContent).toContain("W chmurze: 2");
    expect(sec.textContent).toContain("Claude");
    expect(sec.textContent).toContain("Codex");
    expect(sec.textContent).toContain("Testy koszyka");
    expect(sec.textContent).toContain("Przegląd płatności");
  });
});
