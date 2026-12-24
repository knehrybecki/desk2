import { describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "@desk2/protocol";
import { ChatStore } from "@/lib/chatStore";
import { ProgramStatusStore } from "@/lib/programStatus";
import { chatNotices, phoneChat, programNotices } from "./chatNotices";

const CHAT = "seschat:a";

function setup() {
  const backend = { start: vi.fn(async () => null), send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), answer: vi.fn(async () => {}), answerQuestion: vi.fn(async () => {}), close: vi.fn(async () => {}) };
  const store = new ChatStore(backend);
  store.create({ id: CHAT, cwd: "/b", projectPath: "/b", projectName: "b", perm: "ask", tile: "a" });
  const waits = { task: false };
  const notices = chatNotices(() => waits.task);
  const look = () => {
    store.flush();
    return notices(store.getSnapshot());
  };
  const whats = () => look().map((n) => n.what);
  const event = (e: object) => store.handleEvent({ chatId: CHAT, ...e } as never);
  const ends = (interrupted = false) => event({ type: "turn_end", sessionId: "x", interrupted });
  return { store, look, whats, event, ends, waits };
}

describe("chatNotices", () => {
  it("tells once that an agent asks and once that it has finished", async () => {
    const { store, look, whats, event, ends } = setup();
    expect(look()).toEqual([]);
    await store.send(CHAT, "Usuń");
    expect(look()).toEqual([]);
    event({ type: "permission_request", id: "p1", tool: "Bash", summary: "{}", cwd: "/b" });
    const [asks] = look();
    // Only `said` has the words: `owner_events.rs` gives it to the list, never to a push server.
    const { said, ...told } = asks;
    expect(told).toMatchObject({ what: "approval", chat: "a" });
    expect(JSON.stringify(told)).not.toMatch(/Usuń|Bash/);
    expect(said).toMatchObject({ project: "/b", agent: "claude", request: "p1", cut: false });
    expect(look()).toEqual([]);
    await store.answerPending(CHAT, "p1", true);
    event({ type: "permission_request", id: "p2", tool: "Bash", summary: "{}", cwd: "/b" });
    expect(whats()).toEqual(["approval"]);
    await store.answerPending(CHAT, "p2", true);
    event({ type: "text_delta", text: "Gotowe" });
    ends();
    expect(whats()).toEqual(["finished"]);
    expect(look()).toEqual([]);
  });

  it("shows on a card all that a yes covers, without the remark of the agent", async () => {
    const command = async (tool: string, input: object) => {
      const { store, look, event } = setup();
      look();
      await store.send(CHAT, "Zrób");
      event({ type: "permission_request", id: "p1", tool, summary: JSON.stringify(input), cwd: "/b" });
      return look()[0].said?.command;
    };
    expect(await command("Bash", { command: "ls", description: "Lists files" })).toBe("ls");
    expect(await command("Bash", { command: "ls", run_in_background: true })).toBe("ls\nrun_in_background: true");
    expect(await command("Edit", { file_path: "/b/a.ts", old_string: "a", new_string: "rm()" })).toBe("/b/a.ts\nold_string: a\nnew_string: rm()");
  });

  it("tells a question from a request for approval", async () => {
    const { store, whats, event } = setup();
    whats();
    await store.send(CHAT, "Zapytaj");
    event({ type: "permission_request", id: "q1", tool: "AskUserQuestion", summary: "{}", cwd: "/b" });
    expect(whats()).toEqual(["question"]);
  });

  it("gives a card the answers of one plain question only", async () => {
    const said = async (questions: object[]) => {
      const { store, look, event } = setup();
      look();
      await store.send(CHAT, "Zapytaj");
      event({ type: "permission_request", id: "q1", tool: "AskUserQuestion", summary: JSON.stringify({ questions }), cwd: "/b" });
      return look()[0].said!;
    };
    const one = { question: "Która baza?", options: [{ label: "pg" }, { label: "sqlite" }] };
    expect(await said([one])).toMatchObject({ text: "Która baza?", answers: ["pg", "sqlite"], request: "q1" });
    expect((await said([one, { question: "Kiedy?" }])).answers).toEqual([]);
    expect((await said([{ ...one, multiSelect: true }])).answers).toEqual([]);
    expect((await said([{ ...one, question: "x".repeat(281) }])).answers).toEqual([]);
    // A consent is given only by the hold in the conversation, never by one tap on a card.
    expect((await said([{ question: "Czy mam opublikować stronę?", options: [{ label: "Tak" }, { label: "Nie" }] }])).answers).toEqual([]);
  });

  it("settles a request that is gone, wherever it was answered, and a closed conversation", async () => {
    const { store, event } = setup();
    const settled = vi.fn();
    const notices = chatNotices(undefined, undefined, { settled });
    const look = () => { store.flush(); return notices(store.getSnapshot()); };
    look();
    await store.send(CHAT, "Usuń");
    event({ type: "permission_request", id: "p1", tool: "Bash", summary: "{}", cwd: "/b" });
    look();
    expect(settled).not.toHaveBeenCalledWith(expect.objectContaining({ request: "p1" }));
    await store.answerPending(CHAT, "p1", true);
    look();
    expect(settled).toHaveBeenCalledWith({ chat: "a", request: "p1" });
    event({ type: "permission_request", id: "p2", tool: "Bash", summary: "{}", cwd: "/b" });
    look();
    notices([]);
    expect(settled).toHaveBeenLastCalledWith({ chat: "a", request: "p2" });
  });

  it("does not miss an answer that came between two looks", async () => {
    const { store, look, whats, event, ends } = setup();
    look();
    await store.send(CHAT, "Cześć");
    event({ type: "text_delta", text: "Hej" });
    ends();
    expect(whats()).toEqual(["finished"]);
  });

  it("says that an agent failed, not that it has finished", async () => {
    const { store, look, whats, event, ends } = setup();
    look();
    await store.send(CHAT, "Pracuj");
    event({ type: "text_delta", text: "Już" });
    event({ type: "error", message: "You've hit your usage limit" });
    expect(whats()).toEqual([]);
    ends();
    expect(whats()).toEqual(["failed"]);
    expect(look()).toEqual([]);
    // It did not even begin.
    await store.send(CHAT, "Jeszcze raz");
    look();
    event({ type: "error", message: "no such program" });
    expect(whats()).toEqual(["failed"]);
  });

  it("does not call it the end while the agent reads the next message or a task waits", async () => {
    const { store, look, whats, event, ends, waits } = setup();
    look();
    await store.send(CHAT, "Pierwsze");
    event({ type: "text_delta", text: "Robię" });
    event({ type: "message_taken", text: "I drugie", attachments: [] });
    expect(whats()).toEqual([]);
    event({ type: "text_delta", text: "Zrobione oba" });
    waits.task = true;
    ends();
    expect(whats()).toEqual([]);
    // The owner took the task back.
    waits.task = false;
    expect(whats()).toEqual(["finished"]);
  });

  it("tells no end when the disk with its folder stops a chat, nor when it is back", async () => {
    const { store, whats, event, ends } = setup();
    whats();
    await store.send(CHAT, "Pracuj");
    event({ type: "text_delta", text: "Robię" });
    whats();
    await store.suspend(CHAT);
    // What the closed process still says.
    event({ type: "error", message: "ENOENT" });
    expect(whats()).toEqual([]);
    store.resume(CHAT);
    expect(whats()).toEqual([]);
    await store.send(CHAT, "Dokończ");
    event({ type: "text_delta", text: "Gotowe" });
    ends();
    expect(whats()).toEqual(["finished"]);
  });

  it("names the folder of a chat that ran into the missing disk before Desk stopped it", async () => {
    const { store, look, event } = setup();
    look();
    await store.send(CHAT, "Pracuj");
    event({ type: "text_delta", text: "Robię" });
    look();
    event({ type: "error", message: "ENOENT" });
    store.flush();
    await store.suspend(CHAT);
    // `holds` in worktree_disk/mod.rs drops it by this folder.
    expect(look()).toMatchObject([{ what: "failed", path: "/b" }]);
    store.resume(CHAT);
    expect(look()).toEqual([]);
  });

  it("is silent about an old conversation, a stopped agent and the view of a terminal", async () => {
    const old = setup();
    await old.store.send(CHAT, "Cześć");
    old.event({ type: "text_delta", text: "Hej" });
    old.ends();
    expect(old.look()).toEqual([]);

    const stopped = setup();
    stopped.look();
    await stopped.store.send(CHAT, "Pracuj");
    stopped.event({ type: "text_delta", text: "Już" });
    stopped.ends(true);
    expect(stopped.look()).toEqual([]);

    const { store, event } = setup();
    await store.send(CHAT, "Cześć");
    event({ type: "permission_request", id: "p1", tool: "Bash", summary: "{}", cwd: "/b" });
    store.flush();
    const [thread] = store.getSnapshot();
    expect(chatNotices()([thread])).toHaveLength(1);
    for (const over of [{ mirror: true }, { temporary: true }, { id: "bot-team:b1" }]) {
      expect(chatNotices()([{ ...thread, meta: { ...thread.meta, ...over } }])).toEqual([]);
    }
  });

  it("names a conversation as the phone does", () => {
    expect([phoneChat("seschat:app-1"), phoneChat("bot:b1"), phoneChat("c-9")]).toEqual(["app-1", "bot:b1", "talk:c-9"]);
  });
});

describe("programNotices", () => {
  const session = (slug: string, agent: string) => ({ slug, agent, path: "/p", instance: 1 }) as SessionInfo;
  const sessions = [session("g", "gemini"), session("c", "claude")];

  it("tells about a terminal without hooks what its program reports", () => {
    const statuses = new ProgramStatusStore();
    const notices = programNotices();
    let clock = 0;
    const says = (state: string, slug = "g") => {
      statuses.report(slug, `state=${state}`, ++clock);
      return notices(statuses.getSnapshot(), sessions).map((n) => n.what);
    };
    expect(says("idle")).toEqual([]);
    expect(says("working")).toEqual([]);
    expect(says("blocked")).toEqual(["approval"]);
    expect(says("working")).toEqual([]);
    expect(says("done")).toEqual(["finished"]);
    expect(says("idle")).toEqual([]);
    says("working");
    expect(says("error")).toEqual(["failed"]);
    // The hooks of Claude have already told.
    says("working", "c");
    expect(says("done", "c")).toEqual([]);
  });
});
