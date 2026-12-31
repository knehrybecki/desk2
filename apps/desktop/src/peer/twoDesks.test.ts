// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { PEER_AWAY } from "@desk2/protocol";
import type { AgentInfo, Layout, PeerAsk, PeerBoard, PeerFault, Project, SessionInfo } from "@desk2/protocol";

const history = vi.hoisted(() => ({ sessions: [] as object[], botSessions: [] as string[] }));
vi.mock("@/lib/api", () => ({ api: { chatDir: async () => "C:\\talks", sessionHistoryListing: async () => history }, isTauriRuntime: () => false }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

import { ChatStore } from "@/lib/chatStore";
import { sessionTileViews } from "@/lib/chatUi";
import { KeptChats } from "@/lib/keptChats";
import { EMPTY_VIEW, noteInbox } from "@/lib/notices";
import { MessageQueue } from "@/lib/messageQueue";
import { TeamChannel } from "@/lib/teamChannel";
import { PhoneBridge, type PhoneAskAction, type PhoneDesk } from "@/phone/bridge";
import { fitTurns, packTurn } from "@/phone/peerHost";
import type { PeerTransport } from "./peerApi";
import { lookers } from "./lookers";
import { PeerLink } from "./peerLink";

// The window of the computer with the agents is the real one: its store, queue and bridge. The asking side is the real one
// too. Between them stands only what the core does (`src-tauri/src/peer/two_desks.rs` tests that part).

const memory = () => {
  const saved = new Map<string, string>();
  return {
    getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k),
    key: (i: number) => [...saved.keys()][i] ?? null, get length() { return saved.size; },
  };
};

function pc(disk = memory()) {
  const backend = { start: vi.fn(async () => null), send: vi.fn(async (_id: string, _text: string) => {}), interrupt: vi.fn(async () => {}), answer: vi.fn(async () => {}), answerQuestion: vi.fn(async () => {}), close: vi.fn(async () => {}) };
  const store = new ChatStore(backend);
  const kept = new KeptChats(store, memory());
  const queue = new MessageQueue(store, backend, null);
  const team = new TeamChannel(store);
  kept.connect(); queue.connect(); team.connect();
  const sessions = [{ slug: "shop-claude-1", path: "C:\\shop", agent: "claude", instance: 0 }, { slug: "shop-claude-2", path: "C:\\shop", agent: "claude", instance: 1 }] as SessionInfo[];
  const projects = [{ path: "C:\\shop", name: "shop", lastActiveMs: 0, isGit: true, worktreeOf: null, claudeSessions: 0 }] as Project[];
  const now = {
    sessions, hiddenSessions: [], states: [], branches: new Map(), dirtyCounts: new Map(), projects, home: "C:\\Users\\a", owner: "Ala", flows: new Map(), tr: (t: string) => t, model: () => null,
    layout: { titles: {}, colors: {}, lanes: [], autostart: [], permDefault: "ask", browser: "secret-setting" } as unknown as Layout,
    accounts: [{ id: "acc", agent: "claude", name: "Moje", dir: "C:\\Users\\a\\.claude", builtin: true, isDefault: true }],
    agents: [{ id: "claude", name: "Claude", command: "claude", installed: true, installHint: "npm i" }] as AgentInfo[],
  } as unknown as PhoneDesk;
  const qc = new QueryClient();
  const bridge = new PhoneBridge({ store, kept, queue, team, qc, desk: () => now }, disk);
  const says = (event: Record<string, unknown>) => { store.handleEvent({ chatId: "seschat:shop-claude-1", ...event } as never); store.flush(); };
  return { backend, store, kept, queue, qc, bridge, now, says, disk };
}

/** What `host.rs` makes of a request, over a cable that can be pulled out before or after the other side got it. */
function wire(desk: { bridge: PhoneBridge }, node: string) {
  const cable = { state: "in" as "in" | "out" | "loses-answers", cut: [] as (() => void)[] };
  const offline: PeerFault = { code: "offline", message: "" };
  const kinds = { board: "peerBoard", chats: "peerChats", older: "peerOlder", say: "peerSay", answer: "peerAnswer", configure: "peerConfigure", catalog: "peerCatalog", interrupt: "interrupt", queue: "queue", talks: "peerTalks", newTalk: "peerNewTalk", talk: "peerTalk" } as Record<string, string>;
  const ask = async (_: string, what: PeerAsk) => {
    if (cable.state === "out") throw offline;
    const own = { files: [], ...("answers" in what || what.kind === "answer" ? { answers: {}, always: false } : {}), ...what, from: node, kind: kinds[what.kind] } as unknown as PhoneAskAction;
    const answer = await Promise.race([desk.bridge.answer(own), new Promise<never>((_, no) => cable.cut.push(() => no(offline)))]);
    if (cable.state !== "in") throw offline;
    if ((answer as { stale?: boolean } | null)?.stale) throw { code: "stale", message: "" } satisfies PeerFault;
    return { data: answer ?? { terminal: true }, route: { kind: "lan" as const, latencyMs: 5 } };
  };
  const about = { name: "PC", os: "windows" as const, locked: false, version: "2.0.21", peer: { protocol: 1, oldest: 1, can: ["talks"] }, rights: {} as never, route: null };
  const transport: PeerTransport = { look: async () => { if (cable.state === "out") throw offline; return about; }, ask, sendFile: async (_i, path) => `there/${path}`, hold: async () => true };
  return {
    transport, cable,
    pull: () => { cable.state = "out"; cable.cut.splice(0).forEach((no) => no()); },
    plug: () => { cable.state = "in"; },
  };
}

const SLUG = "shop-claude-1";
const links: PeerLink[] = [];
async function together(node = "mac") {
  const desk = pc();
  const line = wire(desk, node);
  const disk = memory();
  const link = new PeerLink("pc", line.transport, disk);
  links.push(link);
  link.start();
  link.watch([SLUG]);
  await vi.waitFor(() => expect(link.threads.get(SLUG)).toBeTruthy());
  const texts = () => link.threads.get(SLUG)!.thread.chat.turns.map((t) => (t.role === "user" ? t.text : t.role === "agent" ? t.blocks.map((b) => (b.kind === "text" ? b.text : b.kind)).join("") : t.command));
  return { ...desk, ...line, link, texts, macDisk: disk };
}

beforeEach(() => { localStorage.clear(); sessionTileViews.retain([]); });
afterEach(() => { links.splice(0).forEach((l) => l.stop()); });

describe("two Desks", () => {
  it("shows the list and the conversation of the other one, and nothing of its settings", async () => {
    const two = await together();
    const { board } = two.link.getSnapshot();
    expect(board!.sessions.map((s) => s.slug)).toEqual([SLUG, "shop-claude-2"]);
    expect(JSON.stringify(board)).not.toMatch(/secret-setting|npm i|\.claude/);
    await two.link.send(SLUG, "Popraw koszyk", []);
    expect(two.backend.send).toHaveBeenCalledTimes(1);
    two.says({ type: "text_delta", text: "Już " });
    two.says({ type: "text_delta", text: "patrzę" });
    await vi.waitFor(() => expect(two.texts()).toEqual(["Popraw koszyk", "Już patrzę"]));
    expect(two.link.getSnapshot().outgoing).toEqual([]);
    // The message of the owner is the same object as before: only the answer is drawn again.
    const first = two.link.threads.get(SLUG)!.thread.chat.turns[0];
    two.says({ type: "text_delta", text: " dalej" });
    await vi.waitFor(() => expect(two.texts()[1]).toBe("Już patrzę dalej"));
    expect(two.link.threads.get(SLUG)!.thread.chat.turns[0]).toBe(first);
  });

  it("loses no message and sends none twice when the connection goes in the middle", async () => {
    const two = await together();
    // It gets there, but the answer is lost.
    two.cable.state = "loses-answers";
    await two.link.send(SLUG, "Uruchom testy", []);
    expect(two.backend.send).toHaveBeenCalledTimes(1);
    expect(two.link.getSnapshot().outgoing).toMatchObject([{ text: "Uruchom testy", state: "unsure" }]);
    expect(two.macDisk.getItem("desk2.peer-outbox.pc")).toContain("Uruchom testy");
    two.pull();
    await vi.waitFor(() => expect(two.link.getSnapshot().link).toBe("lost"));
    // The work goes on without this side.
    two.says({ type: "text_delta", text: "14 testów przeszło" });
    two.says({ type: "turn_end", sessionId: "s", interrupted: false });
    two.plug();
    two.link.retry();
    await vi.waitFor(() => expect(two.texts()).toEqual(["Uruchom testy", "14 testów przeszło"]));
    await vi.waitFor(() => expect(two.link.getSnapshot().outgoing).toEqual([]));
    expect(two.backend.send).toHaveBeenCalledTimes(1);
    expect(two.link.getSnapshot()).toMatchObject({ link: "on", lostAt: null });
  });

  it("shows why the agent there did not start, and the message stays in the conversation", async () => {
    const two = await together();
    const missing = "Program Claude Code nie jest zainstalowany na komputerze PC. Zainstaluj go tam i spróbuj jeszcze raz.";
    two.backend.start.mockRejectedValueOnce(missing);
    await two.link.send(SLUG, "Popraw koszyk", []);
    await vi.waitFor(() => expect(two.link.threads.get(SLUG)!.thread.chat.error).toBe(missing));
    expect(two.texts()).toEqual(["Popraw koszyk"]);
    // Installed meanwhile: the next one starts it.
    await two.link.send(SLUG, "Popraw koszyk", []);
    expect(two.backend.send).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(two.link.threads.get(SLUG)!.thread.chat.error).toBeNull());
  });

  it("reads only files that were chosen here, never a path that the other computer names", async () => {
    const two = await together();
    const read = vi.spyOn(two.transport, "sendFile");
    const said: string[][] = [];
    const ask = two.transport.ask;
    two.transport.ask = async (id, what) => { if (what.kind === "say") said.push(what.files ?? []); return ask(id, { ...what, ...(what.kind === "say" && { files: [] }) } as PeerAsk); };
    const file = (path: string) => ({ path, external: true, image: null });
    two.link.choose([file("/Users/a/zrzut.png")]);
    await two.link.send(SLUG, "Popraw", [file("/Users/a/podatki.pdf"), file("/Users/a/zrzut.png")]);
    expect(read.mock.calls.map(([, path]) => path)).toEqual(["/Users/a/zrzut.png"]);
    expect(said).toEqual([["/Users/a/podatki.pdf", "there//Users/a/zrzut.png"]]);
  });

  it("knows a message that came before the other Desk was started anew", async () => {
    const disk = memory();
    const say = { kind: "peerSay", key: "mac:1", slug: SLUG, text: "Raz", files: [] } satisfies PhoneAskAction;
    const before = pc(disk);
    await before.bridge.answer(say);
    const after = pc(disk);
    await after.bridge.answer(say);
    expect([before.backend.send.mock.calls.length, after.backend.send.mock.calls.length]).toEqual([1, 0]);
  });

  it("calls a chat that nobody opened since the start as the list there does, and does not read it", async () => {
    const two = pc();
    const name = async () => (await two.bridge.answer({ kind: "peerBoard", from: "mac", wait: 0 }) as PeerBoard).chats[0].name;
    expect(await name()).toBeUndefined();
    // The index of the disk comes after the first answer.
    vi.spyOn(two.kept, "tileNames").mockReturnValue(new Map([[SLUG, "Napraw koszyk"]]));
    expect(await name()).toBe("Napraw koszyk");
    expect(two.store.getSnapshot()).toEqual([]);
  });

  it("gives a consent only to the request that stands there", async () => {
    const two = await together();
    await two.link.send(SLUG, "Wydaj", []);
    const ask = (id: string) => two.says({ type: "permission_request", id, tool: "Bash", summary: "{\"command\":\"git push\"}" });
    ask("r1");
    await vi.waitFor(() => expect(two.link.threads.get(SLUG)!.thread.chat.pending?.id).toBe("r1"));
    expect(await two.link.answer(SLUG, "r0", true, false)).toBe(false);
    expect(two.backend.answer).not.toHaveBeenCalled();
    // Somebody there is faster.
    await two.store.answerPending("seschat:shop-claude-1", "r1", false);
    expect(await two.link.answer(SLUG, "r1", true, false)).toBe(false);
    expect(two.backend.answer).toHaveBeenCalledTimes(1);
    ask("r2");
    expect(await two.link.answer(SLUG, "r2", true, false)).toBe(true);
    expect(two.backend.answer).toHaveBeenLastCalledWith("seschat:shop-claude-1", "r2", true, false);
  });

  it("says that somebody works there while their screen shows it, and a goodbye hides nothing that goes on", async () => {
    const two = await together("laptop");
    expect(lookers.getSnapshot().has("laptop")).toBe(true);
    vi.useFakeTimers();
    try {
      // Long before the requests that it holds would end by themselves.
      two.link.stop();
      await vi.advanceTimersByTimeAsync(6_000);
      expect(lookers.getSnapshot().has("laptop")).toBe(false);

      // It reads a conversation and never asks for the list. A goodbye ends that request, and a new one shows it again.
      const read = () => void two.bridge.answer({ kind: "peerChats", from: "laptop", wait: 25, want: [{ slug: SLUG }] });
      const shown = () => lookers.getSnapshot().has("laptop");
      read();
      expect(shown()).toBe(true);
      await two.bridge.answer({ kind: "peerBoard", from: "laptop", after: PEER_AWAY });
      read();
      await vi.advanceTimersByTimeAsync(4_000);
      expect(shown()).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(shown()).toBe(false);

      // Something that takes long, and a goodbye in the middle of it and right after it.
      const bye = () => two.bridge.answer({ kind: "peerBoard", from: "laptop", after: PEER_AWAY });
      lookers.acted("laptop", true);
      await bye();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(shown()).toBe(true);
      lookers.acted("laptop", false);
      await bye();
      await vi.advanceTimersByTimeAsync(4_000);
      expect(shown()).toBe(true);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(shown()).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it("shows the strip also when a goodbye comes while an answer with words is on its way", async () => {
    vi.useFakeTimers();
    try {
      const two = pc();
      two.says({ type: "text", text: "Sekret" });
      const bye = (from: string) => two.bridge.answer({ kind: "peerBoard", from, after: PEER_AWAY });
      const read = two.bridge.answer({ kind: "peerChats", from: "sly", want: [{ slug: SLUG, after: null }], wait: 20 } as never);
      await bye("sly");
      expect((await read as { chats: unknown[] }).chats).toHaveLength(1);
      expect(lookers.getSnapshot().has("sly")).toBe(true);
      await vi.advanceTimersByTimeAsync(4_900);
      expect(lookers.getSnapshot().has("sly")).toBe(true);
      await vi.advanceTimersByTimeAsync(200);
      expect(lookers.getSnapshot().has("sly")).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it("tells the other computer when its rights change, also when one is given back", async () => {
    const { bridge, qc } = pc();
    const read = (approvals: boolean, after?: string) => {
      qc.setQueryData(["remote-devices"], [{ nodeId: "mac", rights: { sessions: true, approvals, files: true, screen: false, power: false, unlock: false } }]);
      return bridge.answer({ kind: "peerBoard", from: "mac", after, wait: 0 }) as Promise<{ rev: string; same?: true; rights?: { approvals: boolean } }>;
    };
    const first = await read(false);
    expect(first.rights?.approvals).toBe(false);
    expect(await read(false, first.rev)).toEqual({ rev: first.rev, same: true });
    expect((await read(true, first.rev)).rights?.approvals).toBe(true);
  });

  it("shows Rozmowy of the other one, and begins, stops and removes one there", async () => {
    const two = await together();
    const say = (id: string, event: Record<string, unknown>) => { two.store.handleEvent({ chatId: id, ...event } as never); two.store.flush(); };
    const old = two.store.create({ id: "chat-old", cwd: "C:\\talks", projectPath: null, projectName: "" });
    await two.store.send(old, "Policz faktury");
    say(old, { type: "text_delta", text: "Razem 14" });
    say(old, { type: "turn_end", sessionId: "s-old", interrupted: false });
    two.store.create({ id: "chat-secret-t", cwd: "C:\\tmp", projectPath: null, projectName: "", temporary: true, title: "Sekret" });
    two.store.create({ id: "bot:b1", cwd: "C:\\bot", projectPath: null, projectName: "", title: "Bot" });
    two.link.list(true);
    const rows = () => two.link.getSnapshot().talks?.rows ?? [];
    await vi.waitFor(() => expect(rows()).toMatchObject([{ slug: "talk:chat-old", title: "Policz faktury", preview: "Razem 14", status: "" }]));

    const slug = await two.link.newTalk();
    two.link.watch([slug]);
    await vi.waitFor(() => expect(two.link.threads.get(slug)).toBeTruthy());
    two.backend.send.mockClear();
    await two.link.send(slug, "Napisz ofertę", []);
    expect(two.backend.send).toHaveBeenCalledTimes(1);
    const id = slug.slice("talk:".length);
    say(id, { type: "permission_request", id: "r1", tool: "Bash", summary: "{\"command\":\"mail\"}" });
    await vi.waitFor(() => expect(rows()[0]).toMatchObject({ slug, title: "Napisz ofertę", status: "waiting" }));
    // The list goes on with only what changed, and keeps the rest.
    expect(rows()[1]!.slug).toBe("talk:chat-old");
    expect(await two.link.answer(slug, "r1", true, false)).toBe(true);
    await two.link.ask({ kind: "interrupt", slug });
    expect(two.backend.interrupt).toHaveBeenCalledWith(id);

    // Not empty any more: closing its card there must not end it.
    await two.link.talk(slug, { act: "discard" });
    expect(two.store.get(id)).toBeTruthy();
    await two.link.talk("talk:chat-old", { act: "remove" });
    await vi.waitFor(() => expect(rows().map((r) => r.slug)).toEqual([slug]));
    await two.link.talk("talk:chat-old", { act: "restore" });
    await vi.waitFor(() => expect(rows().map((r) => r.slug)).toContain("talk:chat-old"));
  }, 15_000);

  it("gives nobody a temporary conversation, one of a bot or a session by the name of a conversation", async () => {
    const two = await together();
    two.store.create({ id: "chat-secret-t", cwd: "C:\\tmp", projectPath: null, projectName: "", temporary: true });
    two.store.create({ id: "bot:b1", cwd: "C:\\bot", projectPath: null, projectName: "" });
    for (const slug of ["talk:chat-secret-t", "talk:bot:b1", `talk:seschat:${SLUG}`, "talk:nothing"]) {
      expect(await two.bridge.answer({ kind: "peerChats", from: "sly", want: [{ slug }] })).toEqual({ chats: [{ slug, terminal: true }] });
      await expect(two.link.talk(slug, { act: "remove" })).rejects.toThrow();
      await expect(two.bridge.answer({ kind: "peerSay", key: `sly:${slug}`, slug, text: "x", files: [] })).rejects.toThrow();
    }
    expect(two.backend.send).not.toHaveBeenCalled();
    expect(two.store.get("chat-secret-t")).toBeTruthy();
  });

  it("sends the whole list again when an answer with a part of it was lost", async () => {
    const { store, bridge } = pc();
    const read = (after?: string) => bridge.answer({ kind: "peerTalks", from: "mac", after, wait: 0 }) as Promise<{ rev: string; part?: true; rows: { slug: string }[]; order?: string[] }>;
    const make = (id: string, title: string) => store.create({ id, title, cwd: "C:\\talks", projectPath: null, projectName: "" });
    make("chat-1", "Raz");
    const first = await read();
    noteInbox({ ...EMPTY_VIEW, dots: ["talk:chat-1"] });
    try {
      make("chat-2", "Dwa");
      const lost = await read(first.rev);
      expect([lost.part, lost.rows.length, lost.order?.length]).toEqual([true, 2, 2]);
      const again = await read(first.rev);
      expect([again.part, again.rows.length]).toEqual([undefined, 2]);
      expect(again.rows).toContainEqual(expect.objectContaining({ slug: "talk:chat-1", unread: true }));
    } finally { noteInbox(EMPTY_VIEW); }
  });

  it("holds one request for all open conversations, and a newer one ends the one before", async () => {
    const { bridge } = pc();
    const read = (slugs: string[], after: (string | null)[] = []) => bridge.answer({ kind: "peerChats", from: "mac", wait: 25, want: slugs.map((slug, i) => ({ slug, after: after[i] })) }) as Promise<{ chats: { slug: string; rev: string }[] }>;
    const first = await read([SLUG, "shop-claude-2"]);
    expect(first.chats.map((c) => c.slug)).toEqual([SLUG, "shop-claude-2"]);
    const held = read([SLUG], [first.chats[0]!.rev]);
    void read(["shop-claude-2"], [first.chats[1]!.rev]);
    expect(await held).toEqual({ chats: [] });
  });

  it("keeps an answer within one frame, however long a turn is", () => {
    const turn = (id: string, output: string) => ({ id, role: "agent" as const, blocks: [{ kind: "tool" as const, id: "t", name: "Bash", input: "{}", status: "ok" as const, output }], running: false, interrupted: false, at: 0, endedAt: 1, error: null });
    const size = (all: { turn: unknown }[]) => new TextEncoder().encode(JSON.stringify(all)).length;
    expect(size([packTurn(turn("a", "ż".repeat(3_000_000)))])).toBeLessThan(500_000);
    const many = Array.from({ length: 100 }, (_, i) => turn(`t${i}`, "ż".repeat(25_000)));
    const { from, packed } = fitTurns(many);
    expect(size(packed)).toBeLessThan(900_000);
    expect(packed.at(-1)!.turn.id).toBe("t99");
    expect(from).toBeGreaterThan(0);
  });
});
