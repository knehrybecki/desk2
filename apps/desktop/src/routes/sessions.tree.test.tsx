// @vitest-environment happy-dom
// The work tree of the sessions screen: folding, its marks, the menu of a row and the keys.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { PROJECT_ICONS } from "@/lib/projectIcons";
import { setPrefs } from "@/state/prefs";
import { SessionsView } from "./sessions";

const desk = vi.hoisted(() => ({}) as Record<string, any>);
const chats = vi.hoisted(() => ({ threads: [] as any[], put: [] as string[] }));
const toast = vi.hoisted(() => vi.fn());
const background = vi.hoisted(() => ({ rows: {} as Record<string, any>, wakes: {} as Record<string, number> }));
vi.mock("@/components/BackgroundPanel", () => ({ useSessionBackground: () => ({ rows: background.rows, wakes: background.wakes, panel: null }) }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => desk }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => toast }));
vi.mock("@/state/chats", () => {
  const store = { get: () => ({ chat: { turns: [] } }), create: vi.fn(), close: vi.fn() };
  const kept = { open: () => true, tileNames: () => new Map(), revive: () => {}, carry: (from: string) => (to: string) => void chats.put.push(`${from}>${to}`) };
  const useQuietChats = () => ({ store, threads: chats.threads.map((t) => ({ meta: {}, ...t })), kept });
  return { useChats: useQuietChats, useQuietChats, useChatThread: () => undefined };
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
  chats.put = [];
  toast.mockClear();
  background.rows = {};
  Object.assign(desk, {
    home: "/p", layout: { ...boot.layout, keys: {}, lanes: [[]], slept: [], hiddenProjects: [], unread: [] },
    projects: [{ path: "/p/one", name: "one", lastActiveMs: 0, isGit: true, worktreeOf: null, claudeSessions: 0 },
      { path: "/p/one-wt", name: "one-wt", lastActiveMs: 0, isGit: true, worktreeOf: "/p/one", claudeSessions: 0 }],
    missingFolders: new Map(),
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

it("changes the icon and the color of a project in \"Edytuj szczegóły\" and shows them in the tree", async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const icon = () => $('.se-proj[data-ctx-id="/p/one"] .se-project .row');
  const shape = (id: string) => PROJECT_ICONS.find((i) => i.id === id)!.path;
  expect(icon().querySelector("path")!.getAttribute("d")).toBe(shape("folder"));
  await act(async () => { $('.se-proj[data-ctx-id="/p/one"]').dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
  const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name)!;
  await click(button("Edytuj szczegóły"));
  await click(button("Rakieta"));
  const hex = document.querySelector<HTMLInputElement>(".se-ctx-hex")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(hex, "#12ab34");
    hex.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(button("Zapisz"));
  const saved = desk.updateLayout.mock.lastCall![0];
  expect(saved).toMatchObject({ projectIcons: { "/p/one": "rocket" }, projectColors: { "/p/one": "#12AB34" } });
  desk.layout = saved;
  await render();
  expect(icon().querySelector("path")!.getAttribute("d")).toBe(shape("rocket"));
  expect(icon().getAttribute("style")).toMatch(/#12AB34|rgb\(18, 171, 52\)/i);
});

describe("what works in the background", () => {
  const works = (over = {}) => ({ text: "W tle: 1", label: "W tle: 1", tip: "", alert: false, open: false, toggle: vi.fn(), works: true, models: {}, row: { text: "W tle: 1", names: "Fable 5.2 · Czyta", model: "claude-fable-5-2", time: "4 min", tip: "", status: "", toggle: vi.fn() }, ...over });
  const state = (slug: string) => item(slug).querySelector<HTMLElement>(".se-state")!;
  const headers = () => [...host.querySelectorAll<HTMLElement>(".frame-head .se-status")].map((e) => e.textContent);

  it("a terminal says so by what its hook left, and a chat also after its terminal has ended", async () => {
    desk.sessions = desk.sessions.filter((s: any) => ["lead", "two"].includes(s.slug)).map((s: any) => (s.slug === "two" ? { ...s, orphan: true } : s));
    const hook = (slug: string, over: object) => ({ slug, state: "idle", event: "Stop", ts: 1, message: null, sessionId: null, ...over });
    desk.states = [hook("lead", { background: [{ id: "b1", name: "Build" }] }), hook("two", { state: "exited", event: "SessionEnd" })];
    await render();
    expect([state("lead").dataset.status, state("two").dataset.status]).toEqual(["background", "finished"]);
    background.rows = { two: works() };
    await render();
    expect(state("two").getAttribute("aria-label")).toBe("pracuje w tle");
  });

  it("an ended answer with work beside it says so in the tree and in the header, and nothing else changes", async () => {
    desk.sessions = desk.sessions.filter((s: any) => ["lead", "two"].includes(s.slug));
    await render();
    expect([state("lead").getAttribute("aria-label"), state("two").getAttribute("aria-label")]).toEqual(["gotowe", "gotowe"]);
    expect(headers()).toContain("bezczynny");
    background.rows = { lead: works(), two: works() };
    desk.states = [{ slug: "two", state: "waiting", event: "", ts: 1, message: null, sessionId: null }];
    await render();
    expect([state("lead").getAttribute("aria-label"), state("lead").title, state("lead").dataset.status]).toEqual(["pracuje w tle", "pracuje w tle", "background"]);
    expect(state("two").getAttribute("aria-label")).toBe("czeka na Ciebie");
    expect(headers()).toContain("pracuje w tle");
    expect(headers()).not.toContain("bezczynny");
    await act(async () => setPrefs({ lang: "en" }));
    await render();
    expect(state("lead").getAttribute("aria-label")).toBe("works in background");
    expect(headers()).toContain("works in background");
  });

  it("a session that wakes by itself says when, in the tree and in the header, until that time has come", async () => {
    desk.sessions = desk.sessions.filter((s: any) => ["lead", "two"].includes(s.slug));
    const at = new Date();
    at.setHours(23, 59, 59, 999);
    const hook = (wakesAt: number) => [{ slug: "lead", state: "idle", event: "Stop", ts: 1, message: null, sessionId: null, wakesAt }];
    // A terminal tells it by its hook, a chat by its background.
    desk.states = hook(at.getTime());
    background.wakes = { two: at.getTime() };
    await render();
    for (const slug of ["lead", "two"]) expect([state(slug).getAttribute("aria-label"), state(slug).title, state(slug).dataset.status]).toEqual(["obudzi się o 23:59", "obudzi się o 23:59", "wakes"]);
    expect(headers()).toContain("obudzi się o 23:59");
    // What works now comes first.
    background.rows = { two: works() };
    await render();
    expect(state("two").getAttribute("aria-label")).toBe("pracuje w tle");
    await act(async () => setPrefs({ lang: "en" }));
    await render();
    expect(state("lead").getAttribute("aria-label")).toBe("wakes at 23:59");
    await act(async () => setPrefs({ lang: "pl" }));
    background.rows = {};
    background.wakes = {};
    desk.states = hook(Date.now() - 1);
    await render();
    expect(state("lead").getAttribute("aria-label")).toBe("gotowe");
  });

  it("a pricier model is marked at the session, at its background and at its helper", async () => {
    chats.threads = [
      { slug: "lead", modelLabel: "Fable 5.2", priced: { agent: "claude", id: "claude-fable-5-2" }, helpers: [{ id: "call-1", name: "Explore", task: "Czyta", status: "running" }, { id: "call-2", name: "Plan", task: "Planuje", status: "running" }] },
      { slug: "two", modelLabel: "Opus 5.6", priced: { agent: "claude", id: "claude-opus-5-6" } },
    ];
    background.rows = { lead: works({ models: { "call-1": "claude-fable-5-2" } }) };
    await agentEvent();
    const mark = (el: Element | null) => el?.querySelector<HTMLElement>(".price-mark")?.firstChild?.textContent;
    expect([mark(item("lead")), mark(item("two")), mark($(".pp-queue"))]).toEqual(["droższy", undefined, "droższy"]);
    const helpers = [...host.querySelectorAll<HTMLElement>(".se-helper:not(.pp-queue):not(.se-under)")];
    expect(helpers.map((e) => [e.querySelector(".muted")!.textContent, mark(e)])).toEqual([["Fable 5.2 · Czyta", "droższy"], ["Planuje", undefined]]);
  });

  it("has a row under its session and a button in the header; an agent Desk does not follow says so and has no row", async () => {
    const { rows } = background;
    const toggle = vi.fn();
    const row = { text: "W tle: 2", names: "Podgląd sklepu i inne", time: "4 h", tip: "", status: "", toggle };
    rows.lead = { text: "W tle: 2", label: "W tle: 2", tip: "", alert: false, open: false, toggle, row };
    rows.two = { text: "W tle: ?", label: "Desk nie wie, co działa w tle", tip: "", alert: false, open: false, toggle, row: null };
    await agentEvent();
    const helpers = [...host.querySelectorAll<HTMLElement>(".pp-queue")];
    expect(helpers.map((e) => e.textContent!.replace(/\s+/g, " ").trim())).toEqual(["W tle: 2 Podgląd sklepu i inne4 h"]);
    expect(helpers[0].querySelector(".se-knot")).toBeTruthy();
    await click(helpers[0]);
    const chips = [...host.querySelectorAll<HTMLElement>(".bt-chip")];
    expect(chips.map((e) => e.textContent)).toContain("W tle: 2");
    expect(chips.map((e) => e.getAttribute("aria-haspopup"))).toEqual(chips.map(() => "dialog"));
    expect(new Set(chips.map((e) => e.textContent)).size).toBe(chips.length);
    await click(chips[0]);
    expect(toggle).toHaveBeenCalledTimes(2);
  });
});

it("names a removed folder and offers to close just that worktree", async () => {
  desk.missingFolders = new Map([["/p/one-wt", "/p/one"]]);
  await render();
  const row = $('.se-work-row[data-ctx-id="/p/one-wt"]');
  expect(row.textContent).toContain("feat · folder usunięty");
  expect(row.querySelector(".icon-btn")).toBeTruthy();
});

describe("folding", () => {
  it("one click folds a branch and a project, and the events of working agents do not open them again", async () => {
    expect(shown()).toEqual(["lead", "kid", "grandkid", "other", "two"]);
    // Nothing follows kid's subtree on this branch: rail 0 ends on kid, while kid starts rail 1 for grandkid.
    expect([item("kid").dataset.rails, item("kid").dataset.kids, item("grandkid").dataset.rails]).toEqual(["", "true", ""]);
    await click($(".se-work"));
    expect($(".se-work").getAttribute("aria-expanded")).toBe("false");
    expect($(".se-work .se-sum")?.textContent).toBe("3");
    for (let i = 0; i < 5; i++) await agentEvent();
    expect(shown()).toEqual(["other", "two"]);
    expect($(".se-work .se-sum")?.querySelectorAll(".se-state")).toHaveLength(1);
    await click($(".se-work"));
    expect(shown()).toHaveLength(5);
    expect($(".se-work .se-sum")).toBeNull();

    // When another top-level session sits below kid's subtree on the same branch, rail 0 runs beside kid and grandkid.
    desk.sessions = [...desk.sessions, { slug: "after", path: "/p/one", agent: "claude", instance: 0, view: "chat" }];
    await render();
    expect([item("kid").dataset.rails, item("grandkid").dataset.rails]).toEqual(["0", "0"]);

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

  it.each(Object.entries(rows))("of a %s is the same with the right button, Shift+F10 and the menu key", async (kind, row) => {
    const button = $(`${row} button`);
    await act(async () => void button.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    const whole = labels();
    expect(whole).toEqual(expect.arrayContaining(["Uśpij", "Oznacz jako nieprzeczytane", "Wycisz powiadomienia", "Edytuj szczegóły", "Przypnij",
      "Przenieś do statusu", "Otwórz w nowym oknie", "Otwórz w", "Kopiuj"]));
    // The project is not removed or grouped from the menu of one of its sessions.
    const own = ["Grupa projektu", "Usuń projekt", "Zakończ sesję"].filter((label) => whole.includes(label));
    expect(own).toEqual(kind === "session" ? ["Zakończ sesję"] : ["Grupa projektu", "Usuń projekt"]);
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
  const choices = () => [...ask()!.querySelectorAll("[data-view]")].map((b) => b.textContent);

  it("offers a chat, the agent's own CLI and a plain shell, and remembers the shell too", async () => {
    await plus();
    expect(choices()).toEqual(["Czat", "Czat CLI", "Terminal (CLI)"]);
    await keep();
    await pick("shell");
    expect(desk.openProjectSession).toHaveBeenLastCalledWith("/p/one", "shell", { view: "term" });
    await plus();
    expect(ask()).toBeNull();
    expect(desk.openProjectSession.mock.calls.map((c: any[]) => c[1])).toEqual(["shell", "shell"]);
  });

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

  it("offers no chat when chats are turned off, also when it was remembered", async () => {
    localStorage.setItem("desk-new-session-view", "chat");
    desk.layout = { ...desk.layout, chatUi: false };
    await render();
    await plus();
    expect(choices()).toEqual(["Czat CLI", "Terminal (CLI)"]);
    expect((document.activeElement as HTMLElement).dataset.view).toBe("term");
    await pick("term");
    expect(opened()).toEqual([["/p/one", "term"]]);
  });
});

describe("waking up", () => {
  const slept = (slug: string, instance: number, more = {}) => ({ slug, path: "/p/two", agent: "claude", instance, account: "claude-default", sessionId: null, ...more });
  const left = () => desk.layout.slept.map((s: any) => s.slug);
  const start = async (list: any[]) => {
    desk.layout = { ...desk.layout, slept: list };
    desk.sessions = desk.sessions.filter((s: any) => s.slug !== "two");
    desk.updateLayout = vi.fn(async (patch: any) => { desk.layout = { ...desk.layout, ...(typeof patch === "function" ? patch(desk.layout) : patch) }; });
    vi.spyOn(api, "listSessions").mockResolvedValue([]);
    await render();
  };
  const wake = async (row: string, clicks = 1) => {
    await act(async () => { $(row).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Obudź")!;
    await act(async () => { for (let i = 0; i < clicks; i++) button.click(); });
    await settle();
  };
  const ONE = '.se-item-row[data-ctx-slug="s1"]';
  const PROJECT = '.se-proj[data-ctx-id="/p/two"]';

  it("a session leaves the sleeping ones only after it opened and its chat is back", async () => {
    await start([slept("s1", 1)]);
    const seen: unknown[] = [];
    desk.openProjectSession = vi.fn(async () => { seen.push(left()); return "s1"; });
    await wake(ONE);
    expect(seen).toEqual([["s1"]]);
    expect(chats.put).toEqual(["s1>s1"]);
    expect(left()).toEqual([]);
    expect(toast.mock.calls).toEqual([["Obudzono"]]);
  });

  it("the account question closed without an answer leaves the session asleep and does not say it woke up", async () => {
    await start([slept("s1", 1, { account: null })]);
    desk.openProjectSession = vi.fn(async () => "");
    await wake(ONE);
    expect(left()).toEqual(["s1"]);
    expect(toast).not.toHaveBeenCalled();
  });

  it("one session of a project that fails stays asleep, the others wake up, and the person hears which one", async () => {
    await start([slept("s1", 1), slept("s2", 2), slept("s3", 3)]);
    desk.layout = { ...desk.layout, titles: { s1: "Koszyk" } };
    await render();
    desk.openProjectSession = vi.fn(async (_path: string, _agent: string, opts: any) => {
      if (desk.openProjectSession.mock.calls.length === 1) throw new Error("tmux");
      return opts.wake?.slug ?? "x";
    });
    await wake(PROJECT);
    expect(desk.openProjectSession).toHaveBeenCalledTimes(3);
    expect(left()).toEqual(["s1"]);
    const said = toast.mock.calls.map(([text]) => text).join("\n");
    expect(said).toContain("Koszyk");
    expect(said).toContain("tmux");
    expect(said).not.toMatch(/^Obudzono$/m);
  });

  it("two quick clicks open it once", async () => {
    await start([slept("s1", 1)]);
    let done = () => {};
    desk.openProjectSession = vi.fn(() => new Promise((r) => { done = () => r("s1"); }));
    await wake(ONE, 2);
    await wake(PROJECT);
    expect(desk.openProjectSession).toHaveBeenCalledTimes(1);
    await act(async () => done());
    await settle();
    expect(left()).toEqual([]);
  });

  it("a run gets its command back, and one that an older Desk put to sleep without it stays with an explanation", async () => {
    await start([slept("s1", 1, { agent: "run", command: "pnpm dev" }), slept("s2", 2, { agent: "run" })]);
    desk.openProjectSession = vi.fn(async () => "s1");
    await wake(PROJECT);
    expect(desk.openProjectSession.mock.calls).toHaveLength(1);
    expect(desk.openProjectSession.mock.calls[0]).toMatchObject(["/p/two", "run", { command: "pnpm dev" }]);
    expect(left()).toEqual(["s2"]);
    expect(toast.mock.calls.map(([text]) => text).join("\n")).toContain("nie zapisała jej polecenia");
  });

  it("the tile of a sleeping session says that it sleeps and wakes it", async () => {
    desk.openProjectSession = vi.fn(async () => "s1");
    // Beside a session that is awake: a project where all sleep has no tile, only its own bar.
    await start([slept("s1", 1, { path: "/p/one" })]);
    await click($(ONE).querySelector(".se-item")!);
    const tile = $('[data-asleep="s1"]');
    expect(tile.textContent).toContain("Ta sesja śpi.");
    expect($('[data-chat="s1"], [data-xterm="s1"]')).toBeNull();
    await click(tile.querySelector("button")!);
    expect(desk.openProjectSession).toHaveBeenCalledTimes(1);
    expect(left()).toEqual([]);
  });
});

it("whoever waits stands over the tree, also from a folded project; a click opens the session and answers nothing", async () => {
  const waiting = () => [...host.querySelectorAll<HTMLElement>(".kw-waiting .kw-row")];
  expect(host.querySelector(".kw-waiting")).toBeNull();
  await click($('.se-proj[data-ctx-id="/p/two"] .se-project'));
  expect(shown()).not.toContain("two");
  const pending = { id: "r1", tool: "Bash", summary: JSON.stringify({ command: "pnpm migrate" }) };
  chats.threads = [{ slug: "two", waiting: true, meta: { id: "seschat:two", tile: "two" }, chat: { pending } }];
  desk.states = [{ slug: "lead", state: "waiting", event: "", ts: Date.now() / 1000 - 300, message: "Który cennik?", sessionId: null }];
  await render();
  expect(waiting().map((row) => row.textContent)).toEqual([expect.stringMatching(/5 minone · Który cennik\?$/), expect.stringMatching(/two · Uruchomić to polecenie\? pnpm migrate$/)]);
  expect(shown()).toContain("lead");
  await click(waiting()[1]);
  expect(desk.setActiveSlug).toHaveBeenLastCalledWith("two");
  expect(waiting()).toHaveLength(2);
  chats.threads = [];
  desk.states = [];
  await render();
  expect(host.querySelector(".kw-waiting")).toBeNull();
});
