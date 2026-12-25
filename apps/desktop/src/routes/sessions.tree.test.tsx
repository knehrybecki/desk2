// @vitest-environment happy-dom
// The work tree of the sessions screen: folding, its marks, the menu of a row and the keys.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { setPrefs } from "@/state/prefs";
import { SessionsView } from "./sessions";

const desk = vi.hoisted(() => ({}) as Record<string, any>);
const chats = vi.hoisted(() => ({ threads: [] as any[] }));
const background = vi.hoisted(() => ({ rows: {} as Record<string, any> }));
vi.mock("@/components/BackgroundPanel", () => ({ useSessionBackground: () => ({ rows: background.rows, panel: null }) }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => desk }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
vi.mock("@/state/chats", () => {
  const store = { get: () => ({ chat: { turns: [] } }), create: vi.fn(), close: vi.fn() };
  const kept = { open: () => true, carry: () => () => {} };
  return { useChats: () => ({ store, threads: chats.threads.map((t) => ({ meta: {}, ...t })), kept }) };
});
vi.mock("@/lib/sessionOverrides", () => ({ sessionOverrides: (threads: any[]) => new Map(threads.map((t) => [t.slug, t])) }));
vi.mock("./flow/flowData", () => ({ useFlowRuns: () => ({ data: undefined }) }));
vi.mock("@/lib/programStatus", () => ({ useProgramStatuses: () => ({}) }));
vi.mock("@/components/file-panel/FilePanel", () => ({ FilePanelLayout: ({ children }: any) => children }));
vi.mock("@/components/chat/ChatPane", () => ({ ChatPane: () => null }));
vi.mock("@/components/TerminalTile", () => ({ TerminalTile: () => null }));

let root: Root;
let host: HTMLDivElement;
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const render = async () => {
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><SessionsView /></QueryClientProvider>));
  await settle();
};
const mount = async () => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await render();
};
const unmount = async () => {
  await act(async () => root.unmount());
  host.remove();
};
/** An event of an agent: the desk hands out new data and the model is made again. */
const agentEvent = async () => {
  desk.states = desk.sessions.map((s: any, i: number) => ({ slug: s.slug, state: i % 2 ? "working" : "idle", event: "", ts: i, message: null, sessionId: null }));
  desk.branches = new Map(desk.branches);
  await render();
};
const $ = (selector: string) => host.querySelector<HTMLElement>(selector)!;
const item = (slug: string) => $(`.se-item-row[data-ctx-slug="${slug}"]`);
const arrow = (slug: string) => item(slug).querySelector<HTMLElement>(".se-fold")!;
const shown = () => [...host.querySelectorAll<HTMLElement>(".se-item-row")].map((e) => e.dataset.ctxSlug);
const click = async (el: HTMLElement) => {
  await act(async () => el.click());
  await settle();
};
const key = async (el: HTMLElement, init: KeyboardEventInit) => {
  await act(async () => { el.focus(); el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })); });
  await settle();
};
/** The row in place of what is folded: its text and the states in it. */
const under = () => $(".se-under");
const marks = () => [...under().querySelectorAll<HTMLElement>(".se-state")].map((e) => [e.dataset.status, e.nextElementSibling!.textContent]);

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
  localStorage.clear();
  setPrefs({ lang: "pl" });
  const boot = await api.bootstrap();
  const session = (slug: string, path: string, parent?: string) => ({ slug, path, agent: "claude", instance: 0, view: "chat", parent });
  chats.threads = [];
  background.rows = {};
  Object.assign(desk, {
    home: "/p", layout: { ...boot.layout, keys: {}, lanes: [[]], slept: [], hiddenProjects: [], unread: [] },
    projects: [{ path: "/p/one", name: "one", lastActiveMs: 0, isGit: true, worktreeOf: null, claudeSessions: 0 },
      { path: "/p/one-wt", name: "one-wt", lastActiveMs: 0, isGit: true, worktreeOf: "/p/one", claudeSessions: 0 }],
    hiddenSessions: [], states: [], branches: new Map([["/p/one", "main"], ["/p/one-wt", "feat"], ["/p/two", "main"]]), dirtyCounts: new Map(),
    sessions: [session("lead", "/p/one"), session("kid", "/p/one-wt", "lead"), session("grandkid", "/p/one", "kid"), session("other", "/p/one-wt"), session("two", "/p/two")],
    accounts: [], agents: [{ id: "claude", installed: true }], accountSwitchSlug: null, accountAsk: null, activeSlug: "lead",
    setActiveSlug: vi.fn(), setAccountSwitchSlug: vi.fn(), openProjectSession: vi.fn(async () => ""), closeSessionTile: vi.fn(),
    restoreSessionTiles: vi.fn(), restoreLatestSessionTile: vi.fn(), killSession: vi.fn(), updateLayout: vi.fn(async () => {}),
    paletteOpen: false, setPaletteOpen: vi.fn(), runOpen: false, setRunOpen: vi.fn(), newProjectOpen: false,
    setNewProjectOpen: vi.fn(), setNewProjectName: vi.fn(), setWorkflowFocus: vi.fn(), locked: false,
    sessionPreviewRequested: false, setSessionPreviewRequested: vi.fn(),
  });
  await mount();
});
afterEach(unmount);

describe("what works in the background", () => {
  it("has a row under its session and a button in the header; an agent Desk does not follow says so and has no row", async () => {
    const { rows } = background;
    const toggle = vi.fn();
    const row = { text: "W tle: 2", names: "Podgląd sklepu i inne", time: "4 h", tip: "", status: "", toggle };
    rows.lead = { text: "W tle: 2", label: "W tle: 2", tip: "", alert: false, open: false, toggle, row };
    rows.two = { text: "W tle: ?", label: "Desk nie wie, co działa w tle", tip: "", alert: false, open: false, toggle, row: null };
    await agentEvent();
    const helpers = [...host.querySelectorAll<HTMLElement>(".pp-queue")];
    expect(helpers.map((e) => e.textContent!.replace(/\s+/g, " ").trim())).toEqual(["↳W tle: 2 Podgląd sklepu i inne4 h"]);
    await click(helpers[0]);
    const chips = [...host.querySelectorAll<HTMLElement>(".bt-chip")];
    expect(chips.map((e) => e.textContent)).toContain("W tle: 2");
    expect(chips.map((e) => e.getAttribute("aria-haspopup"))).toEqual(chips.map(() => "dialog"));
    expect(new Set(chips.map((e) => e.textContent)).size).toBe(chips.length);
    await click(chips[0]);
    expect(toggle).toHaveBeenCalledTimes(2);
  });
});

describe("folding", () => {
  it("one click folds a branch and a project, and the events of working agents do not open them again", async () => {
    expect(shown()).toEqual(["lead", "kid", "grandkid", "other", "two"]);
    await click($(".se-work"));
    expect($(".se-work").getAttribute("aria-expanded")).toBe("false");
    for (let i = 0; i < 5; i++) await agentEvent();
    expect(shown()).toEqual(["other", "two"]);
    await click($(".se-work"));
    expect(shown()).toHaveLength(5);

    await click($(".se-project"));
    await agentEvent();
    expect(shown()).toEqual(["two"]);
  });

  it("the arrow of a session folds all under it without opening the session, and a click on the session does not fold", async () => {
    chats.threads = [{ slug: "lead", helpers: [{ id: "h", name: "Explore", task: "", status: "done" }] }];
    await render();
    expect(host.querySelectorAll(".se-helper")).toHaveLength(1);
    expect(item("other").querySelector(".se-fold")).toBeNull();
    await click(arrow("lead"));
    expect(desk.setActiveSlug).not.toHaveBeenCalled();
    expect(shown()).toEqual(["lead", "other", "two"]);
    expect(host.querySelectorAll(".se-helper:not(.se-under)")).toHaveLength(0);
    expect(under().textContent).toContain("Podsesje3");

    await click(item("lead").querySelector<HTMLElement>(".se-item")!);
    expect(desk.setActiveSlug).toHaveBeenLastCalledWith("lead");
    expect(arrow("lead").getAttribute("aria-expanded")).toBe("false");
    await click(under());
    expect(shown()).toHaveLength(5);
    expect(under()).toBeNull();
  });

  it("a folded session tells of a session or a sub-agent that waits, failed or works", async () => {
    await click(arrow("lead"));
    expect(marks()).toEqual([]);
    chats.threads = [
      // A chat that waits for a permission is busy as well.
      { slug: "grandkid", busy: true, waiting: true }, { slug: "kid", failed: true },
      { slug: "lead", helpers: [{ id: "h", name: "x", task: "", status: "running" }, { id: "i", name: "y", task: "", status: "failed" }] },
    ];
    await render();
    expect(marks()).toEqual([["waiting", "1"], ["error", "2"], ["working", "1"]]);
    expect(arrow("lead").getAttribute("aria-label")).toBe("Rozwiń podsesje: 4, czeka na Ciebie: 1, z błędem: 2, pracuje: 1");
  });

  it("is kept after a restart, and a new sub-session does not open it", async () => {
    await click(arrow("lead"));
    await click($('.se-proj[data-ctx-id="/p/two"] .se-project'));
    await unmount();
    desk.sessions = [...desk.sessions, { ...desk.sessions[1], slug: "newkid" }];
    await mount();
    expect(shown()).toEqual(["lead", "other"]);
    expect(under().textContent).toContain("Podsesje3");
  });

  it("a branch stays folded when another of its folders becomes the first", async () => {
    desk.branches = new Map([["/p/one", "main"], ["/p/one-wt", "main"]]);
    await render();
    await click($(".se-work"));
    desk.layout = { ...desk.layout, sessionOrder: ["other", "lead"] };
    await render();
    expect($(".se-work").getAttribute("aria-expanded")).toBe("false");
  });

  it("does not pass to a new session that got the slug of an ended one", async () => {
    await click(arrow("lead"));
    const all = desk.sessions;
    desk.sessions = all.slice(1);
    await render();
    desk.sessions = all;
    await render();
    expect(arrow("lead").getAttribute("aria-expanded")).toBe("true");
  });

  it("marks the folded row that has the open session inside", async () => {
    await click(arrow("lead"));
    expect(under().dataset.holds).toBe("false");
    desk.activeSlug = "grandkid";
    await render();
    expect(shown()).not.toContain("grandkid");
    expect(under().dataset.holds).toBe("true");
    await click($(".se-work"));
    expect($(".se-work").getAttribute("aria-current")).toBe("true");
    await click($(".se-project"));
    expect([...host.querySelectorAll(".se-project")].map((e) => e.getAttribute("aria-current"))).toEqual(["true", "false"]);
  });

  it("works with the left and right arrows and leaves the focus on the row", async () => {
    const button = () => item("lead").querySelector<HTMLElement>(".se-item")!;
    await key(button(), { key: "ArrowRight" });
    expect(shown()).toHaveLength(5);
    await key(button(), { key: "ArrowLeft" });
    expect(shown()).toEqual(["lead", "other", "two"]);
    expect(document.activeElement).toBe(button());
    await key(button(), { key: "ArrowRight" });
    expect(shown()).toHaveLength(5);
    await key($(".se-project"), { key: "ArrowLeft" });
    expect(shown()).toEqual(["two"]);
    expect(desk.setActiveSlug).not.toHaveBeenCalled();
  });

  it("⌘1–9 also reach a session in a folded group", async () => {
    await click($(".se-project"));
    await key($(".se-project"), { key: "2", code: "Digit2", metaKey: true });
    expect(desk.setActiveSlug).toHaveBeenLastCalledWith("kid");
  });
});

describe("the menu of a row", () => {
  const labels = () => [...document.querySelectorAll(".se-ctx-menu:not(.is-sub) .se-ctx-label")].map((e) => e.textContent);
  const rows = { project: ".se-proj", branch: ".se-work-row", session: ".se-item-row" };

  it("has no ••• in the tree", () => {
    expect(host.querySelector(".se-side [data-ctx-more]")).toBeNull();
  });

  it.each(Object.entries(rows))("of a %s is the same with the right button, Shift+F10 and the menu key", async (_, row) => {
    const button = $(`${row} button`);
    await act(async () => void button.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    const whole = labels();
    expect(whole).toEqual(expect.arrayContaining(["Uśpij", "Oznacz jako nieprzeczytane", "Wycisz powiadomienia", "Usuń projekt", "Edytuj szczegóły", "Przypnij",
      "Przenieś do statusu", "Otwórz w nowym oknie", "Otwórz w", "Kopiuj", "Grupa projektu"]));
    for (const init of [{ key: "F10", shiftKey: true }, { key: "ContextMenu" }]) {
      await key(document.querySelector<HTMLElement>(".se-ctx-layer")!, { key: "Escape" });
      expect(labels()).toEqual([]);
      await key(button, init);
      expect(labels()).toEqual(whole);
    }
  });

  it("opens for the open session when the screen itself has the focus", async () => {
    await key($(".scr.se"), { key: "F10", shiftKey: true });
    expect(document.querySelector(".se-ctx-head-name")!.textContent).toBe(item("lead").dataset.ctxName);
  });
});

describe("+ of a project", () => {
  const plus = (shiftKey = false) => act(async () => void $('.se-proj [aria-label="Nowa sesja w one"]').dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey })));
  const ask = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="Nowa sesja"]');
  const pick = (view: string) => act(async () => ask()!.querySelector<HTMLElement>(`[data-view="${view}"]`)!.click());
  const keep = () => act(async () => ask()!.querySelector<HTMLElement>("input")!.click());
  const opened = () => desk.openProjectSession.mock.calls.map((c: any[]) => [c[0], c[2].view]);

  it("asks for a chat or a terminal every time, until the answer is remembered; Shift asks again", async () => {
    await plus();
    expect(opened()).toEqual([]);
    expect((document.activeElement as HTMLElement).dataset.view).toBe("chat");
    await pick("term");
    expect(ask()).toBeNull();
    await plus();
    await keep();
    await pick("term");
    await plus();
    expect(ask()).toBeNull();
    expect(opened()).toEqual([["/p/one", "term"], ["/p/one", "term"], ["/p/one", "term"]]);

    await plus(true);
    expect((document.activeElement as HTMLElement).dataset.view).toBe("term");
    await keep();
    await pick("chat");
    expect(opened().at(-1)).toEqual(["/p/one", "chat"]);
    await plus();
    expect(ask()).toBeTruthy();
  });

  it("closes with Esc or a click beside it, and opens nothing", async () => {
    await plus();
    await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(ask()).toBeNull();
    await plus();
    await act(async () => void document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
    expect(ask()).toBeNull();
    expect(opened()).toEqual([]);
  });

  it("asks nothing when chats are turned off", async () => {
    desk.layout = { ...desk.layout, chatUi: false };
    await render();
    await plus(true);
    expect(ask()).toBeNull();
    expect(opened()).toHaveLength(1);
  });
});
