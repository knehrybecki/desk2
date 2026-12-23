// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HistorySession, SessionInfo } from "@desk2/protocol";
import { ChatStore, type ChatBackend } from "@/lib/chatStore";
import { sessionTileViews } from "@/lib/chatUi";
import { fixtureHistory, fixtureTranscript } from "@/lib/historyFixture";
import { KeptChats, takeLoose } from "@/lib/keptChats";
import { SCREEN_ROUTE } from "@/lib/nav";
import type { TileView } from "@/lib/tileChat";
import { useResumeSession } from "./resume";

const fake = vi.hoisted(() => ({
  navigate: vi.fn(),
  api: { chatDir: vi.fn(), sessionTranscript: vi.fn(), conversationTile: vi.fn() },
  chats: {} as { store: ChatStore; kept: KeptChats },
  desk: {} as Record<string, unknown>,
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => fake.navigate }));
vi.mock("@/lib/api", () => ({ api: fake.api }));
vi.mock("./chats", () => ({ useChats: () => fake.chats }));
vi.mock("./deskContext", () => ({ useDesk: () => fake.desk }));

const noop = async () => {};
const backend: ChatBackend = { start: noop, send: noop, interrupt: noop, answer: noop, close: noop };
const history = fixtureHistory("/p", true);
const session = (id: string, more: Partial<HistorySession> = {}): HistorySession => ({ ...history.find((s) => s.id === id)!, tile: null, ...more });
const tile = (slug: string): SessionInfo => ({ slug, path: "/p/acme-crm", agent: "claude", instance: 0 });
const resume = (s: HistorySession, view: TileView = "chat") => useResumeSession()(s, view);
const threads = () => fake.chats.store.getSnapshot();
const view = (slug: string) => sessionTileViews.get(slug, "shell");

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionTileViews.retain([]);
  takeLoose();
  const store = new ChatStore(backend);
  const kept = new KeptChats(store, localStorage);
  kept.connect();
  fake.chats = { store, kept };
  fake.api.conversationTile.mockResolvedValue(null);
  fake.api.chatDir.mockResolvedValue("/tmp/desk-chat");
  fake.api.sessionTranscript.mockImplementation(async (_agent: string, _account: string, id: string) => fixtureTranscript(id));
  fake.desk = {
    layout: { permDefault: "yolo" }, agents: [], sessions: [tile("crm-1")], hiddenSessions: [tile("crm-2")],
    setActiveSlug: vi.fn(), restoreSessionTiles: vi.fn(noop),
    openProjectSession: vi.fn(async () => {
      expect(threads()).toEqual([]);
      return "crm-3";
    }),
  };
});

describe("going back to a conversation from the history", () => {
  it("opens it in a new tile with its messages, model and account", async () => {
    await resume(session("hist-6", { account: "claude-work" }));
    expect(fake.desk.openProjectSession).toHaveBeenCalledWith("/p/acme-crm", "claude", { view: "chat", account: "claude-work" });
    expect(threads()).toHaveLength(1);
    expect(threads()[0]).toMatchObject({
      meta: { id: "seschat:crm-3", tile: "crm-3", mirror: false, started: false, cwd: "/p/acme-crm", projectName: "acme-crm", title: history[5].title, account: "claude-work", perm: "yolo" },
      chat: { sessionId: "hist-6", busy: false, turns: [{ role: "user" }, { role: "agent", model: "Opus 5.5" }] },
    });
    expect(view("crm-3")).toBe("chat");
    expect(fake.navigate).toHaveBeenCalledWith({ to: SCREEN_ROUTE.sesje });
  });

  it("opens it in the terminal when asked to", async () => {
    await resume(session("hist-2"), "term");
    expect(fake.desk.openProjectSession).toHaveBeenCalledWith("/p/acme-crm-wt-tests", "codex", { view: "term", account: "codex-default", resume: "hist-2" });
    expect(threads()).toEqual([]);
    expect(view("crm-3")).toBe("term");
    expect(fake.api.sessionTranscript).not.toHaveBeenCalled();
  });

  it("goes to the terminal it runs in, also one whose tile was closed", async () => {
    await resume(session("hist-1", { tile: "crm-1" }));
    expect(fake.desk.setActiveSlug).toHaveBeenCalledWith("crm-1");
    expect(view("crm-1")).toBe("term");
    await resume(session("hist-1", { tile: "crm-2" }));
    expect(fake.desk.restoreSessionTiles).toHaveBeenCalledWith(["crm-2"]);
    expect(fake.desk.openProjectSession).not.toHaveBeenCalled();
  });

  it("goes to the chat that has it, on the screen or kept from before a restart", async () => {
    const { store } = fake.chats;
    const chat = { cwd: "/p/acme-crm", projectPath: "/p/acme-crm", projectName: "acme-crm", turns: [{ id: "u1", role: "user" as const, text: "Hej", attachments: [], at: 1 }] };
    store.create({ ...chat, id: "seschat:crm-1", tile: "crm-1", mirror: false, sessionId: "hist-3" });
    await resume(session("hist-3"), "term");
    expect(fake.desk.setActiveSlug).toHaveBeenCalledWith("crm-1");
    expect(view("crm-1")).toBe("chat");

    store.create({ ...chat, id: "c1", projectPath: null, sessionId: "hist-4" });
    await store.close("c1");
    await resume(session("hist-4"));
    expect(takeLoose()).toBe("c1");
    expect(store.get("c1")!.chat.turns).toHaveLength(1);
    expect(fake.navigate).toHaveBeenLastCalledWith({ to: SCREEN_ROUTE.rozmowa });
    expect(fake.desk.openProjectSession).not.toHaveBeenCalled();
  });

  it("goes to the agent that holds it when only Desk knows of it, instead of being refused", async () => {
    fake.api.conversationTile.mockResolvedValue("crm-1");
    await resume(session("hist-3"));
    expect(fake.api.conversationTile).toHaveBeenCalledWith("hist-3");
    expect(fake.desk.setActiveSlug).toHaveBeenCalledWith("crm-1");
    expect(view("crm-1")).toBe("chat");
    expect(fake.desk.openProjectSession).not.toHaveBeenCalled();
  });

  it("opens a loose one in Rozmowy, never in a tile", async () => {
    await resume(session("hist-4"), "term");
    expect(threads()).toHaveLength(1);
    expect(threads()[0]).toMatchObject({ meta: { tile: null, projectPath: null, cwd: "/tmp/desk-chat", title: "Plan urlopu w sierpniu" }, chat: { sessionId: "hist-4" } });
    expect(takeLoose()).toBe(threads()[0].meta.id);
    expect(fake.desk.openProjectSession).not.toHaveBeenCalled();
  });

  it("opens nothing when the transcript is gone or the person gave up", async () => {
    await expect(resume(session("hist-3", { id: "gone" }))).rejects.toThrow("Nie ma zapisu tej rozmowy.");
    expect(fake.desk.openProjectSession).not.toHaveBeenCalled();
    fake.desk.openProjectSession = vi.fn(async () => "");
    await resume(session("hist-3"));
    expect(threads()).toEqual([]);
    expect(fake.navigate).not.toHaveBeenCalled();
  });
});
