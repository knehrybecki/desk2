// @vitest-environment happy-dom
// Shortcuts of the sessions screen with the focus inside a tile. A tile is a portal, so its React events
// do not pass through the screen's own template.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { setPrefs } from "@/state/prefs";
import { SessionsView } from "./sessions";

const desk = vi.hoisted(() => ({}) as Record<string, any>);
vi.mock("@/state/deskContext", () => ({ useDesk: () => desk }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
vi.mock("@/state/chats", () => {
  const store = { get: () => ({ chat: { turns: [] } }), create: vi.fn(), close: vi.fn() };
  const value = { store, threads: [], kept: { open: () => true, carry: () => () => {} } };
  return { useChats: () => value };
});
vi.mock("./flow/flowData", () => ({ useFlowRuns: () => ({ data: undefined }) }));
vi.mock("@/lib/programStatus", () => ({ useProgramStatuses: () => ({}) }));
vi.mock("@/components/file-panel/FilePanel", () => ({ FilePanelLayout: ({ children }: any) => children }));
vi.mock("@/components/chat/ChatPane", () => ({ ChatPane: ({ threadId }: any) => <textarea data-composer={threadId} /> }));
vi.mock("@/components/TerminalTile", () => ({
  TerminalTile: ({ session }: any) => <div className="xterm"><textarea data-term={session.slug} /></div>,
}));

let root: Root;
let host: HTMLDivElement;
const wait = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const field = (selector: string) => host.querySelector<HTMLTextAreaElement>(selector)!;
const press = async (target: Element, key: string, code: string) => {
  const event = new KeyboardEvent("keydown", { key, code, metaKey: true, bubbles: true, cancelable: true });
  await act(async () => void target.dispatchEvent(event));
  await wait();
  return event;
};

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
  setPrefs({ lang: "pl" });
  const boot = await api.bootstrap();
  const session = (slug: string, agent: string, view: string) => ({ slug, path: `/p/${slug}`, agent, instance: 0, view });
  const second = { ...session("two", "claude", "chat"), path: "/p/one" };
  Object.assign(desk, {
    home: "/p", layout: { ...boot.layout, keys: {}, lanes: [[]], slept: [], hiddenProjects: [], unread: [] },
    projects: [], hiddenSessions: [], states: [], branches: new Map(), dirtyCounts: new Map(),
    sessions: [session("one", "claude", "chat"), second, session("term", "shell", "term")],
    accounts: [], agents: [{ id: "claude", installed: true }], accountSwitchSlug: null, accountAsk: null, activeSlug: "one",
    setActiveSlug: vi.fn(), setAccountSwitchSlug: vi.fn(), openProjectSession: vi.fn(async () => ""),
    restoreSessionTiles: vi.fn(), killSession: vi.fn(), updateLayout: vi.fn(async () => {}),
    paletteOpen: false, setPaletteOpen: vi.fn(), runOpen: false, setRunOpen: vi.fn(), newProjectOpen: false,
    setNewProjectOpen: vi.fn(), setNewProjectName: vi.fn(), setWorkflowFocus: vi.fn(), locked: false,
    sessionPreviewRequested: false, setSessionPreviewRequested: vi.fn(),
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
const open = async (activeSlug: string) => {
  desk.activeSlug = activeSlug;
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><SessionsView /></QueryClientProvider>));
  await wait();
};
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("shortcuts inside a tile", () => {
  it.each([["the chat", "one", '[data-composer$="one"]'], ["the terminal", "term", '[data-term="term"]']])("work from %s", async (_, slug, selector) => {
    await open(slug);
    const at = field(selector);
    expect(at).toBeTruthy();
    expect((await press(at, "t", "KeyT")).defaultPrevented).toBe(true);
    expect(desk.openProjectSession).toHaveBeenLastCalledWith(`/p/${slug}`, "shell");
    await press(at, "d", "KeyD");
    expect(desk.openProjectSession).toHaveBeenLastCalledWith(`/p/${slug}`, "claude", expect.objectContaining({ view: "chat" }));
  });

  it("⌘1–9 count the sessions of the shown project, and a number it has not does nothing", async () => {
    await open("one");
    await press(field('[data-composer$="one"]'), "3", "Digit3");
    expect(desk.setActiveSlug).not.toHaveBeenCalled();
    await press(field('[data-composer$="one"]'), "2", "Digit2");
    expect(desk.setActiveSlug).toHaveBeenLastCalledWith("two");
    expect([...host.querySelectorAll(".ftab .se-key")].map((e) => e.textContent)).toEqual(["⌘1", "⌘2"]);
    expect([...host.querySelectorAll<HTMLElement>(".se-item .se-key")].map((e) => [e.textContent, e.dataset.on]))
      .toEqual([["⌘1", "true"], ["⌘2", "true"], ["⌘1", "false"]]);
  });

  it("⌘← / ⌘→ go between projects and come back to the session last used there", async () => {
    await open("two");
    expect([...host.querySelectorAll(".se-project .se-key")].map((e) => e.textContent)).toEqual(["", "⌘→"]);
    await press(field('[data-composer$="two"]'), "ArrowRight", "ArrowRight");
    expect(desk.setActiveSlug).toHaveBeenLastCalledWith("term");
    await open("term");
    await press(field('[data-term="term"]'), "ArrowLeft", "ArrowLeft");
    expect(desk.setActiveSlug).toHaveBeenLastCalledWith("two");
  });

  it("⌘← / ⌘→ wrap round at both ends of the list", async () => {
    desk.sessions = [...desk.sessions, { ...desk.sessions[2], slug: "zeta", path: "/p/zeta" }];
    await open("one");
    expect([...host.querySelectorAll(".se-project .se-key")].map((e) => e.textContent)).toEqual(["", "⌘→", "⌘←"]);
    await press(field('[data-composer$="one"]'), "ArrowLeft", "ArrowLeft");
    expect(desk.setActiveSlug).toHaveBeenLastCalledWith("zeta");
    await open("zeta");
    await press(field('[data-term="zeta"]'), "ArrowRight", "ArrowRight");
    expect(desk.setActiveSlug).toHaveBeenLastCalledWith("one");
  });

  it("the work tree scrolls to the session that becomes active, or to its project when that is folded", async () => {
    const seen: string[] = [];
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
      if (this.closest(".se-tree")) seen.push(`${(this as HTMLElement).dataset.ctxKind} ${(this as HTMLElement).dataset.ctxName}`);
    });
    await open("one");
    seen.length = 0;
    await open("one");
    expect(seen).toEqual([]);
    await press(field('[data-composer$="one"]'), "ArrowRight", "ArrowRight");
    expect(seen.map((x) => x.split(" ")[0])).toEqual(["project", "session"]);
    expect(seen[0]).toBe("project term");
    await act(async () => host.querySelector<HTMLElement>(".se-project")!.click());
    seen.length = 0;
    await press(field('[data-term="term"]'), "ArrowRight", "ArrowRight");
    expect(seen).toEqual(["project one"]);
    // What is folded is kept for the next start, so also for the next test.
    await act(async () => host.querySelector<HTMLElement>(".se-project")!.click());
    scroll.mockRestore();
  });

  it("⌘→ stays in the line while a message is being written", async () => {
    await open("one");
    field('[data-composer$="one"]').value = "napisane";
    expect((await press(field('[data-composer$="one"]'), "ArrowRight", "ArrowRight")).defaultPrevented).toBe(false);
    expect(desk.setActiveSlug).not.toHaveBeenCalled();
  });

  it("⌘S folds and unfolds the sidebar from the chat", async () => {
    await open("one");
    const tree = () => host.querySelector(".se-side");
    expect(tree()).toBeTruthy();
    await press(field('[data-composer$="one"]'), "s", "KeyS");
    expect(tree()).toBeNull();
    await press(field('[data-composer$="one"]'), "s", "KeyS");
    expect(tree()).toBeTruthy();
  });

  it("a chat that gets the focus becomes the active session", async () => {
    await open("one");
    // From one tile to the board, where the other chat is seen too.
    await act(async () => void window.dispatchEvent(new CustomEvent("desk-shortcut", { detail: "full", cancelable: true })));
    await wait();
    await act(async () => field('[data-composer$="two"]').focus());
    expect(desk.setActiveSlug).toHaveBeenLastCalledWith("two");
  });
});

it("the work tree shows conversations without a project as a group of their own, without a branch", async () => {
  desk.sessions = [desk.sessions[0], { ...desk.sessions[0], slug: "talk", path: await api.chatDir() }];
  desk.layout = { ...desk.layout, titles: { "/p/one": "Pierwsza sesja" } };
  await open("one");
  expect([...host.querySelectorAll(".se-project .cut")].map((e) => e.textContent)).toEqual(["one", "Rozmowy"]);
  const icons = [...host.querySelectorAll(".se-project .row path")].map((e) => e.getAttribute("d"));
  expect(icons[0]).not.toBe(icons[1]);
  expect(host.querySelectorAll(".se-work-row")).toHaveLength(1);
  expect(host.querySelectorAll(".se-item")).toHaveLength(2);
});
