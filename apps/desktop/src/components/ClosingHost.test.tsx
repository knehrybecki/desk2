// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Layout, SessionInfo } from "@desk2/protocol";
import { api } from "@/lib/api";
import { ChatStore, type ChatBackend } from "@/lib/chatStore";
import { ChildReports, isReport, SETTLE_MS } from "@/lib/childReports";
import { askClose, clearClose, restoreClosed, type CloseRequest } from "@/lib/closing";
import { ClosedRecords, closedRecords } from "@/lib/closedProjects";
import { forgetTileChat, KeptChats } from "@/lib/keptChats";
import { MessageQueue } from "@/lib/messageQueue";
import { tileChatId } from "@/lib/tileChat";
import { setPrefs } from "@/state/prefs";

const fake = vi.hoisted(() => ({ desk: {} as Record<string, any>, chats: {} as Record<string, any>, toast: vi.fn() }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => fake.desk }));
vi.mock("@/state/chats", () => ({ useChats: () => fake.chats }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => fake.toast }));

import { ClosingHost } from "./ClosingHost";

const LEAD = "11111111-1111-4111-8111-111111111111";
const session = (slug: string, more: Partial<SessionInfo> = {}): SessionInfo => ({ slug, path: "/p/crm", agent: "claude", instance: 0, ...more });
const backend = () => ({
  start: vi.fn(async () => {}), send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), answer: vi.fn(async () => {}), close: vi.fn(async () => {}),
}) satisfies ChatBackend;

let root: Root;
let host: HTMLDivElement;
let before: HTMLButtonElement;
let agents: ReturnType<typeof backend>;
let live: SessionInfo[];
let onRestored: ReturnType<typeof vi.fn>;
let stops: (() => void)[] = [];

/** A window of Desk: new stores over the same storage are a restart. */
const startDesk = () => {
  stops.forEach((stop) => stop());
  agents = backend();
  const store = new ChatStore(agents);
  const kept = new KeptChats(store, localStorage);
  const queue = new MessageQueue(store, agents, localStorage);
  stops = [kept.connect(), queue.connect()];
  fake.chats = { store, kept, queue };
};
const draw = () => act(async () => root.render(<QueryClientProvider client={new QueryClient()}><ClosingHost locked={false} onRestored={onRestored} /></QueryClientProvider>));
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
const ask = async (req: CloseRequest) => { await act(async () => askClose(req)); await settle(); };
const dialog = () => host.querySelector<HTMLElement>("[role='alertdialog']");
const button = (name: string) => [...dialog()!.querySelectorAll("button")].find((b) => b.textContent === name)!;
const click = async (name: string) => { await act(async () => button(name).click()); await settle(); };
const key = (init: KeyboardEventInit) => act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })));
const chat = (slug: string, more = {}, busy = false) => {
  const { store } = fake.chats;
  store.create({ id: tileChatId(slug), tile: slug, cwd: "/p/crm", projectPath: "/p/crm", projectName: "crm", mirror: false, title: `Temat ${slug}`, sessionId: slug === "lead" ? LEAD : null, turns: [{ id: `u-${slug}`, role: "user", text: "Zrób to", attachments: [], at: 1 }], ...more });
  if (busy) return store.send(tileChatId(slug), "Pracuj");
};
/** The store takes events once per frame. */
const emit = (slug: string, e: Record<string, unknown>) => {
  fake.chats.store.handleEvent({ chatId: tileChatId(slug), ...e });
  fake.chats.store.flush();
};
const PROJECT = { kind: "project", path: "/p/crm", name: "crm" } as const;

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setPrefs({ lang: "pl" });
  localStorage.clear();
  for (const r of closedRecords.list()) closedRecords.drop(r.id);
  fake.toast.mockClear();
  onRestored = vi.fn();
  live = [session("lead", { sessionId: "22222222-2222-4222-8222-222222222222", account: "claude-work" }), session("kid", { instance: 1, parent: "lead", depth: 1, path: "/p/crm-wt" }), session("idle", { instance: 2 }), session("shop", { path: "/p/shop" })];
  startDesk();
  vi.spyOn(api, "listSessions").mockImplementation(async () => [...live]);
  vi.spyOn(api, "reopenSession").mockImplementation(async (s, depth) => {
    live.push({ ...(s as SessionInfo), depth, parent: undefined });
    return s.slug;
  });
  vi.spyOn(api, "placeSession").mockImplementation(async (slug, parent, depth) => {
    live = live.map((s) => (s.slug === slug ? { ...s, parent: parent?.slug, depth } : s));
  });
  vi.spyOn(api, "conversationTile").mockResolvedValue(null);
  const layout = { titles: { idle: "Porządki" }, colors: {}, runs: {}, lanes: [["/p/crm"]], autostart: [], extraFolders: [], sessionOrder: ["lead", "kid", "idle"], slept: [] } as unknown as Layout;
  fake.desk = {
    layout,
    projects: [{ path: "/p/crm", name: "crm", worktreeOf: null }, { path: "/p/crm-wt", name: "crm-wt", worktreeOf: "/p/crm" }, { path: "/p/shop", name: "shop", worktreeOf: null }],
    get sessions() { return live; }, hiddenSessions: [], states: [], activeSlug: "kid",
    killSession: vi.fn(async (slug: string) => { live = live.filter((s) => s.slug !== slug); forgetTileChat(slug); }),
    hideSessions: vi.fn(async () => {}),
    restoreSessionTiles: vi.fn(async () => {}),
    updateLayout: vi.fn(async (patch: any) => { fake.desk.layout = { ...fake.desk.layout, ...(typeof patch === "function" ? patch(fake.desk.layout) : patch) }; }),
  };
  before = document.createElement("button");
  host = document.createElement("div");
  document.body.append(before, host);
  root = createRoot(host);
  await draw();
});
afterEach(async () => {
  await act(async () => clearClose());
  await act(async () => root.unmount());
  stops.forEach((stop) => stop());
  stops = [];
  host.remove();
  before.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the question before closing", () => {
  it("tells how many sessions there are, which work, whose Manager is among them and what waits unsent", async () => {
    await act(async () => { chat("lead", { managerMode: true }); await chat("kid", {}, true); });
    fake.chats.queue.add(tileChatId("kid"), "Jeszcze to", [], "after");
    before.focus();
    await ask(PROJECT);
    const text = dialog()!.textContent;
    expect(text).toContain("Zamknąć projekt crm?");
    expect(text).toContain("Sesje w projekcie: 3.");
    expect(text).toContain("Teraz pracują: Temat kid.");
    expect(text).toContain("Kierownik „Temat lead”. Jego otwarte podsesje: 1.");
    expect(text).toContain("Niewysłane wiadomości w kolejce: 1.");
    expect([...dialog()!.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Anuluj", "Schowaj projekt", "Zakończ sesje"]);
    expect(fake.desk.killSession).not.toHaveBeenCalled();
  });

  it("starts at „Zakończ”, so that Enter ends, keeps the focus inside, closes with Esc and gives the focus back", async () => {
    before.focus();
    await ask(PROJECT);
    const box = dialog()!;
    expect(box.getAttribute("aria-modal")).toBe("true");
    for (const by of ["aria-labelledby", "aria-describedby"]) expect(document.getElementById(box.getAttribute(by)!)!.textContent).toBeTruthy();
    expect(document.activeElement).toBe(button("Zakończ sesje"));
    await key({ key: "Tab" });
    expect(document.activeElement).toBe(button("Anuluj"));
    await key({ key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(button("Zakończ sesje"));
    await key({ key: "Escape" });
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(before);
    expect(fake.desk.killSession).not.toHaveBeenCalled();
    expect(closedRecords.list()).toEqual([]);
  });

  it("closes a plain idle session at once, and asks about one that works", async () => {
    await act(async () => { await chat("kid", {}, true); });
    await ask({ kind: "session", slug: "idle" });
    expect(dialog()).toBeNull();
    expect(fake.desk.killSession.mock.calls).toEqual([["idle"]]);
    expect(fake.toast).toHaveBeenLastCalledWith("Zakończono sesję Porządki.", "Cofnij", expect.any(Function));
    await ask({ kind: "session", slug: "kid" });
    expect(dialog()!.textContent).toContain("Ta sesja teraz pracuje.");
    expect(document.activeElement).toBe(button("Zakończ sesję"));
  });

  it("starts at „Anuluj” when the project would go off the list", async () => {
    await ask({ ...PROJECT, remove: true });
    expect(document.activeElement).toBe(button("Anuluj"));
  });

  it("asks about the project when its last session is closed", async () => {
    await ask({ kind: "session", slug: "shop" });
    expect(dialog()!.textContent).toContain("Zamknąć projekt shop?");
  });

  it("removes a project without sessions with no question, and can bring it back", async () => {
    live = live.filter((s) => s.slug !== "shop");
    await ask({ kind: "project", path: "/p/shop", name: "shop", remove: true });
    expect(dialog()).toBeNull();
    expect(fake.desk.layout.hiddenProjects).toEqual(["/p/shop"]);
    await act(async () => restoreClosed());
    await settle();
    expect(fake.desk.layout.hiddenProjects).toEqual([]);
  });

  it("hides a project without ending anything, and shows it again", async () => {
    await ask(PROJECT);
    await click("Schowaj projekt");
    expect(fake.desk.hideSessions).toHaveBeenCalledWith(["lead", "kid", "idle"]);
    expect(fake.desk.killSession).not.toHaveBeenCalled();
    fake.desk.hiddenSessions = live.filter((s) => s.slug !== "shop");
    await draw();
    await act(async () => fake.toast.mock.calls.at(-1)![2]());
    await settle();
    expect(fake.desk.restoreSessionTiles).toHaveBeenCalledWith(["kid", "lead", "idle"]);
    expect(api.reopenSession).not.toHaveBeenCalled();
    expect(closedRecords.list()).toEqual([]);
  });

  it("says it in English", async () => {
    setPrefs({ lang: "en" });
    await ask(PROJECT);
    expect(dialog()!.textContent).toContain("Close project crm?");
    expect(button("Hide project")).toBeTruthy();
  });

  it("does not take a session for closed when it could not be ended", async () => {
    fake.desk.killSession.mockImplementationOnce(async () => { throw new Error("tmux"); });
    await ask(PROJECT);
    await click("Zakończ sesje");
    expect(fake.toast.mock.calls.at(-1)![0]).toContain("Nie udało się zakończyć");
    expect(closedRecords.list()[0].sessions).toHaveLength(2);
  });
});

describe("bringing a project back", () => {
  it("opens all of it after a restart: the conversation, crown, model, account, queue and the tree, and the Manager still hears from its sessions", async () => {
    vi.useFakeTimers();
    const model = { agent: "claude" as const, id: "claude-opus-5-6", name: "Opus 5.6", efforts: ["low", "high"], effort: "high" };
    localStorage.setItem("desk.chat-queue", JSON.stringify({ [LEAD]: [{ id: "q1", text: "Potem sprawdź testy", attachments: [], mode: "later" }] }));
    await act(async () => { chat("lead", { managerMode: true, selectedModel: model, effort: 2, account: "claude-work" }); chat("kid"); });
    await ask(PROJECT);
    await click("Zakończ sesje");
    expect(live.map((s) => s.slug)).toEqual(["shop"]);
    // Every agent of a chat ends, not only the terminals.
    expect(fake.chats.store.getSnapshot()).toEqual([]);

    startDesk();
    // What the module read when Desk started is what is on the disk.
    expect(new ClosedRecords(localStorage).list()).toHaveLength(1);
    await draw();
    await act(async () => restoreClosed());
    await settle();

    expect(live.map((s) => s.slug).toSorted()).toEqual(["idle", "kid", "lead", "shop"]);
    expect(live.find((s) => s.slug === "kid")).toMatchObject({ parent: "lead", depth: 1, path: "/p/crm-wt" });
    expect(live.find((s) => s.slug === "lead")).toMatchObject({ account: "claude-work" });
    const { store, queue } = fake.chats as { store: ChatStore; queue: MessageQueue };
    const lead = store.get(tileChatId("lead"))!;
    expect(lead.meta).toMatchObject({ managerMode: true, selectedModel: model, effort: 2, account: "claude-work", title: "Temat lead", tile: "lead" });
    expect(lead.chat).toMatchObject({ sessionId: LEAD, turns: [{ role: "user", text: "Zrób to" }] });
    expect(queue.list(tileChatId("lead")).map((m) => m.text)).toEqual(["Potem sprawdź testy"]);
    expect(fake.desk.layout.sessionOrder).toEqual(["lead", "kid", "idle"]);
    expect(fake.desk.restoreSessionTiles).toHaveBeenCalledWith(["kid", "lead", "idle"]);
    expect(onRestored).toHaveBeenCalled();
    expect(closedRecords.list()).toEqual([]);

    // The child ends its next turn: its Manager gets the message.
    const reports = new ChildReports(store, queue, async () => "");
    const off = reports.connect();
    reports.desk(live, []);
    const add = vi.spyOn(queue, "add");
    await act(async () => {
      await store.send(tileChatId("kid"), "Dalej");
      emit("kid", { type: "text_delta", text: "Gotowe" });
      emit("kid", { type: "turn_end", sessionId: null, interrupted: false });
      await vi.advanceTimersByTimeAsync(SETTLE_MS + 10);
    });
    expect(add).toHaveBeenCalledWith(tileChatId("lead"), expect.stringContaining("- kid: skończyła"), [], "after");
    expect(isReport(add.mock.calls[0][1])).toBe(true);
    off();
  });

  it("goes on with the conversation of a session closed in its first answer", async () => {
    const KID = "33333333-3333-4333-8333-333333333333";
    vi.spyOn(api, "tileConversations").mockResolvedValue({ kid: KID, lead: "44444444-4444-4444-8444-444444444444" });
    await act(async () => { chat("lead"); await chat("kid", {}, true); });
    fake.chats.queue.add(tileChatId("kid"), "Potem testy", [], "after");
    await ask(PROJECT);
    await click("Zakończ sesje");
    await act(async () => fake.toast.mock.calls.at(-1)![2]());
    await settle();
    const { store, queue } = fake.chats as { store: ChatStore; queue: MessageQueue };
    expect(store.get(tileChatId("kid"))!.chat.sessionId).toBe(KID);
    expect(queue.list(tileChatId("kid")).map((m) => m.text)).toEqual(["Potem testy"]);
    // What the window knew already stays.
    expect(store.get(tileChatId("lead"))!.chat.sessionId).toBe(LEAD);
  });

  it("keeps what could not be opened for another try", async () => {
    await ask(PROJECT);
    await click("Zakończ sesje");
    vi.mocked(api.reopenSession).mockRejectedValueOnce(new Error("brak folderu"));
    await act(async () => fake.toast.mock.calls.at(-1)![2]());
    await settle();
    expect(fake.toast.mock.calls.at(-1)![0]).toBe("Nie udało się przywrócić: Claude Code. brak folderu");
    expect(closedRecords.list()[0].sessions.map((s) => s.info.slug)).toEqual(["lead"]);
    await act(async () => restoreClosed());
    await settle();
    expect(live).toHaveLength(4);
    expect(closedRecords.list()).toEqual([]);
  });

  it("says when there is nothing to bring back", async () => {
    await act(async () => restoreClosed());
    await settle();
    expect(fake.toast).toHaveBeenLastCalledWith("Nie ma czego przywrócić.");
  });
});
