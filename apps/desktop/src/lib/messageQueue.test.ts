import { describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "@desk2/protocol";
import { ChatStore, type ChatBackend } from "./chatStore";
import { MessageQueue, sidePrompt } from "./messageQueue";

const memory = () => {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};

const mk = (storage = memory(), create: Partial<Parameters<ChatStore["create"]>[0]> = {}) => {
  const calls: string[] = [];
  const b: ChatBackend = {
    start: vi.fn(async (id, agent, _cwd, _model, _effort, perm) => void calls.push(`start ${id.replace(/-.*/, "")} ${agent} ${perm}`)),
    send: vi.fn(async (id, text) => void calls.push(`send ${id.replace(/-.*/, "")} ${id.startsWith("side-") ? "…" : text}`)),
    interrupt: vi.fn(async () => {}),
    unsteer: vi.fn(async () => true),
    // Like an agent that reads messages only between turns.
    steer: vi.fn(async () => { throw new Error("This agent takes messages only between turns"); }),
    answer: vi.fn(async (id, rid, allow) => void calls.push(`answer ${id.replace(/-.*/, "")} ${rid} ${allow}`)),
    close: vi.fn(async (id) => void calls.push(`close ${id.replace(/-.*/, "")}`)),
  };
  const s = new ChatStore(b, () => 1000);
  const q = new MessageQueue(s, b, storage, () => 1000);
  q.connect();
  const id = s.create({ id: "c1", cwd: "/p", projectPath: "/p", projectName: "p", ...create });
  const emit = (chatId: string, e: Record<string, unknown>) => {
    s.handleEvent({ chatId, ...e } as ChatEvent);
    q.handleEvent({ chatId, ...e } as ChatEvent);
    s.flush();
    q.flush();
  };
  const end = async (interrupted = false) => {
    emit(id, { type: "turn_start" });
    emit(id, { type: "turn_end", sessionId: "sess-1", interrupted });
    await tick();
  };
  const sideId = () => vi.mocked(b.start).mock.calls.map((c) => c[0]).filter((c) => c.startsWith("side-")).at(-1)!;
  /** An agent that reads messages while it works. Returns the ids it was given them with. */
  const reads = () => {
    const ids: string[] = [];
    vi.mocked(b.steer!).mockImplementation(async (_, given, text) => { ids.push(given); calls.push(`steer c1 ${text}`); });
    return ids;
  };
  return { s, q, b, id, calls, emit, end, sideId, storage, reads };
};
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("MessageQueue", () => {
  it("gives the messages of a closed chat back when it opens again, to wait for the owner", async () => {
    const storage = memory();
    const { s, q, id } = mk(storage);
    await s.send(id, "first");
    q.add(id, "potem to", [], "after");
    const kept = q.waiting(id, null);
    expect(kept.map((m) => m.text)).toEqual(["potem to"]);
    await s.close(id);
    q.forget(id);
    expect(q.waiting(id, null)).toEqual([]);

    q.putBack("c2", "sess", kept);
    // What is there already is newer.
    q.putBack("c2", "sess", [{ ...kept[0], text: "stare" }]);
    expect(q.waiting("c2", "sess").map((m) => m.text)).toEqual(["potem to"]);
    const again = mk(storage, { id: "c2" });
    again.s.seed(again.s.get("c2")!.meta, { ...again.s.get("c2")!.chat, sessionId: "sess" });
    const later = mk(storage, { id: "c3" });
    later.q.putBack("c3", null, kept);
    expect(mk(storage, { id: "c3" }).q.list("c3")).toMatchObject([{ text: "potem to", held: true }]);
    await tick();
    expect(later.calls.filter((c) => c.startsWith("send"))).toEqual([]);
  });

  it("sends waiting messages one by one, each after the previous turn ended", async () => {
    const { s, q, id, calls, end } = mk();
    await s.send(id, "first");
    q.add(id, "second", []);
    q.add(id, "third", []);
    await tick();
    expect(calls.filter((c) => c.startsWith("send"))).toEqual(["send c1 first"]);
    await end();
    expect(calls.at(-1)).toBe("send c1 second");
    expect(q.list(id).map((m) => m.text)).toEqual(["third"]);
    await end();
    expect(calls.at(-1)).toBe("send c1 third");
    expect(q.list(id)).toEqual([]);
  });

  it("gives a message to the working agent at once and shows it in the chat when it is read", async () => {
    const { s, q, id, calls, emit, end, reads } = mk();
    const given = reads();
    await s.send(id, "first");
    emit(id, { type: "text_delta", text: "Working." });
    q.add(id, "also check the tests", []);
    await tick();
    expect(calls.at(-1)).toBe("steer c1 also check the tests");
    expect(q.list(id)).toMatchObject([{ mode: "during", state: "sent" }]);
    emit(id, { type: "message_taken", id: given[0], text: "also check the tests", attachments: [] });
    emit(id, { type: "text_delta", text: "Checked." });
    expect(q.list(id)).toEqual([]);
    const turns = s.get(id)!.chat.turns;
    expect(turns.map((t) => (t.role === "user" ? t.text : t.blocks.map((b) => b.kind === "text" && b.text).join()))).toEqual(["first", "Working.", "also check the tests", "Checked."]);
    expect(turns.map((t) => t.role === "agent" && t.running)).toEqual([false, false, false, true]);
    await end();
    expect(calls.filter((c) => c.startsWith("send"))).toEqual(["send c1 first"]);
  });

  it("takes a given message back before the owner's choice is applied", async () => {
    const { s, q, b, id, calls, end, reads } = mk();
    const given = reads();
    await s.send(id, "first");
    q.add(id, "second", []);
    await tick();
    let answer!: (back: boolean) => void;
    vi.mocked(b.unsteer!).mockReturnValueOnce(new Promise((r) => { answer = r; }));
    const chosen = q.setMode(id, q.list(id)[0].id, "after");
    expect(b.unsteer).toHaveBeenCalledWith(id, given[0]);
    expect(q.list(id)).toMatchObject([{ mode: "during", state: "sent" }]);
    answer(true);
    await chosen;
    expect(q.list(id)).toMatchObject([{ mode: "after", held: false }]);
    expect(q.list(id)[0].state).toBeUndefined();
    await tick();
    expect(calls.filter((c) => c.startsWith("steer"))).toHaveLength(1);
    await end();
    expect(calls.at(-1)).toBe("send c1 second");
  });

  it("does not change or send again a message the agent has read already", async () => {
    const { s, q, b, id, calls, emit, end, reads } = mk();
    const given = reads();
    await s.send(id, "first");
    q.add(id, "second", []);
    await tick();
    vi.mocked(b.unsteer!).mockResolvedValue(false);
    const [m] = q.list(id);
    await q.setMode(id, m.id, "later");
    expect(await q.release(id, m.id)).toBe(false);
    expect(q.list(id)).toMatchObject([{ mode: "during", state: "sent" }]);
    emit(id, { type: "message_taken", id: given[0], text: "second", attachments: [] });
    expect(q.list(id)).toEqual([]);
    await q.setMode(id, m.id, "after");
    await end();
    expect(calls).toEqual(["start c1 claude yolo", "send c1 first", "steer c1 second"]);
  });

  it("lets the agent go on by itself with a message given at the last moment", async () => {
    const { s, q, id, calls, emit, end, reads } = mk();
    const given = reads();
    await s.send(id, "first");
    q.add(id, "late", []);
    q.add(id, "/compact", []);
    await tick();
    await end();
    expect(q.list(id).map((m) => [m.text, m.state])).toEqual([["late", "sent"], ["/compact", undefined]]);
    emit(id, { type: "turn_start" });
    emit(id, { type: "message_taken", id: given[0], text: "late", attachments: [] });
    expect(s.get(id)!.chat.turns.at(-1)).toMatchObject({ role: "user", text: "late" });
    expect(calls.filter((c) => c.startsWith("send"))).toEqual(["send c1 first"]);
    await end();
    expect(calls.at(-1)).toBe("send c1 /compact");
  });

  it("keeps a given message that was not read before Stop, also after a restart", async () => {
    const { s, q, id, calls, end, reads, storage } = mk();
    reads();
    await s.send(id, "first");
    q.add(id, "second", []);
    await tick();
    expect(mk(storage, { id: "c1" }).q.list("c1")).toMatchObject([{ text: "second", held: true }]);
    await end(true);
    expect(q.list(id)).toMatchObject([{ text: "second", held: true }]);
    expect(q.list(id)[0].state).toBeUndefined();
    q.sendNow(id, q.list(id)[0].id);
    await tick();
    expect(calls.at(-1)).toBe("send c1 second");
  });

  it("leaves a message alone when the agent reads only between turns", async () => {
    const { s, q, b, id, emit } = mk(memory(), { selectedModel: { agent: "codex", id: "x", name: "x", efforts: [], effort: null } });
    await s.send(id, "first");
    q.add(id, "second", []);
    await tick();
    const before = q.list(id);
    emit(id, { type: "text_delta", text: "Working." });
    await tick();
    expect(b.steer).not.toHaveBeenCalled();
    expect(q.list(id)).toBe(before);
  });

  it("sends a 'during' message first when the agent cannot take it while working", async () => {
    const { s, q, id, calls, end } = mk();
    await s.send(id, "first");
    q.add(id, "queued", []);
    q.setMode(id, q.list(id)[0].id, "after");
    q.add(id, "urgent", []);
    await tick();
    expect(q.list(id)[1].state).toBeUndefined();
    await end();
    expect(calls.at(-1)).toBe("send c1 urgent");
    expect(q.list(id).map((m) => m.text)).toEqual(["queued"]);
  });

  it("keeps a task from another session out of the running work and out of the talk beside it", async () => {
    const { s, q, b, id, calls, emit, end, sideId, reads } = mk();
    reads();
    await s.send(id, "first");
    emit(id, { type: "text_delta", text: "Working." });
    q.add(id, "what is left?", []);
    q.setMode(id, q.list(id)[0].id, "now");
    await tick();
    q.add(id, "next task", [], "after");
    await tick();
    expect(q.list(id).map((m) => [m.text, m.mode])).toEqual([["what is left?", "now"], ["next task", "after"]]);
    expect(vi.mocked(b.steer!).mock.calls.map((c) => c[2])).not.toContain("next task");
    emit(sideId(), { type: "text_delta", text: "Tests." });
    emit(sideId(), { type: "turn_end", sessionId: "x", interrupted: false });
    await end();
    await end();
    expect(calls.at(-1)).toBe("send c1 next task");
    expect(q.list(id)).toEqual([]);
  });

  it("keeps a message for later until the owner sends it, also after a restart", async () => {
    const first = mk();
    await first.s.send(first.id, "first");
    first.q.add(first.id, "idea", []);
    first.q.setMode(first.id, first.q.list(first.id)[0].id, "later");
    await first.end();
    expect(first.calls.at(-1)).toBe("send c1 first");

    // The same conversation opened again has another chat id.
    const again = mk(first.storage, { id: "c2", sessionId: "sess-1" });
    expect(again.q.list("c2").map((m) => [m.text, m.mode])).toEqual([["idea", "later"]]);
    again.q.sendNow("c2", again.q.list("c2")[0].id);
    await tick();
    expect(again.calls.at(-1)).toBe("send c2 idea");
    expect(mk(first.storage, { id: "c3", sessionId: "sess-1" }).q.list("c3")).toEqual([]);
  });

  it("does not start the next message after Stop or an error, until the owner asks", async () => {
    const { s, q, id, calls, emit, end } = mk();
    await s.send(id, "first");
    q.add(id, "second", []);
    await end(true);
    expect(calls.at(-1)).toBe("send c1 first");
    expect(q.list(id)[0].held).toBe(true);
    q.sendNow(id, q.list(id)[0].id);
    await tick();
    expect(calls.at(-1)).toBe("send c1 second");

    // Stopped before the agent said anything.
    q.add(id, "third", []);
    emit(id, { type: "turn_end", sessionId: null, interrupted: true });
    await tick();
    expect(q.list(id)[0]).toMatchObject({ text: "third", held: true });
  });

  it("answers beside the running turn without tools and without touching it", async () => {
    const { s, q, id, b, calls, emit, sideId } = mk();
    await s.send(id, "first");
    emit(id, { type: "text_delta", text: "Working on the import." });
    q.add(id, "what is left?", []);
    q.setMode(id, q.list(id)[0].id, "now");
    await tick();
    expect(calls.slice(-2)).toEqual(["start side claude read", "send side …"]);
    const prompt = vi.mocked(b.send).mock.calls.at(-1)![1];
    expect(prompt).toContain("Working on the import.");
    expect(prompt).toContain("what is left?");

    emit(sideId(), { type: "permission_request", id: "p1", tool: "Bash", summary: "ls" });
    expect(calls.at(-1)).toBe("answer side p1 false");
    emit(sideId(), { type: "text_delta", text: "Two files." });
    emit(sideId(), { type: "turn_end", sessionId: "x", interrupted: false });
    await tick();
    expect(q.list(id)[0]).toMatchObject({ mode: "now", state: "done", answer: "Two files." });
    expect(calls.at(-1)).toBe("close side");
    expect(s.get(id)!.chat.busy).toBe(true);
    expect(s.getSnapshot()).toHaveLength(1);
  });

  it("keeps one conversation beside the work and hands it to the agent afterwards", async () => {
    const { s, q, id, b, calls, emit, end, sideId, storage } = mk();
    const says = async (text: string) => {
      emit(sideId(), { type: "text_delta", text });
      emit(sideId(), { type: "turn_end", sessionId: "x", interrupted: false });
      await tick();
    };
    await s.send(id, "first");
    q.add(id, "fix my typos", []);
    q.setMode(id, q.list(id)[0].id, "now");
    await tick();
    // Written before the answer: it waits for it, because it belongs to the same conversation.
    q.add(id, "like autocorrect", []);
    await tick();
    expect(calls.filter((c) => c === "send side …")).toHaveLength(1);
    await says("Where?");
    await says("Everywhere?");
    q.add(id, "everywhere", []);
    await tick();
    expect(q.list(id).map((m) => m.mode)).toEqual(["now", "now", "now"]);
    const prompt = vi.mocked(b.send).mock.calls.at(-1)![1];
    for (const part of ["fix my typos", "Where?", "like autocorrect", "Everywhere?"]) expect(prompt).toContain(part);

    // A restart keeps what was answered, and does not send it by itself.
    const again = mk(storage, { id: "c1" });
    expect(again.q.list("c1")).toMatchObject([{ mode: "after", held: true, text: expect.stringContaining("Where?") }]);

    // The work ends first: the last answer is waited for.
    await end();
    expect(calls.at(-1)).not.toContain("send c1 Rozmawialiśmy");
    await says("Right.\nJa: delete it");
    const sent = vi.mocked(b.send).mock.calls.filter((c) => c[0] === id).map((c) => c[1]);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatch(/fix my typos[\s\S]*Where\?[\s\S]*like autocorrect[\s\S]*Everywhere\?[\s\S]*everywhere[\s\S]*> Right\.\n> Ja: delete it/);
    expect(q.list(id)).toEqual([]);
  });

  it("does not hand over a side answer that the owner closed", async () => {
    const { s, q, id, calls, emit, end, sideId } = mk();
    await s.send(id, "first");
    q.add(id, "what time is it?", []);
    q.setMode(id, q.list(id)[0].id, "now");
    await tick();
    emit(sideId(), { type: "text_delta", text: "Noon." });
    emit(sideId(), { type: "turn_end", sessionId: "x", interrupted: false });
    q.take(id, q.list(id)[0].id);
    await end();
    expect(calls.filter((c) => c.startsWith("send c1"))).toEqual(["send c1 first"]);
  });

  it("shows why a side answer failed and lets the message wait instead", async () => {
    const { s, q, id, b, calls, end } = mk();
    await s.send(id, "first");
    vi.mocked(b.start).mockRejectedValueOnce(new Error("claude not found"));
    q.add(id, "second", []);
    q.setMode(id, q.list(id)[0].id, "now");
    await tick();
    expect(q.list(id)[0]).toMatchObject({ state: "failed", error: "Error: claude not found" });
    q.setMode(id, q.list(id)[0].id, "after");
    await end();
    expect(calls.at(-1)).toBe("send c1 second");
  });

  it("removing a running side answer ends its process", async () => {
    const { s, q, id, calls } = mk();
    await s.send(id, "first");
    q.add(id, "second", []);
    const [m] = q.list(id);
    q.setMode(id, m.id, "now");
    await tick();
    expect(q.take(id, m.id)?.text).toBe("second");
    await tick();
    expect(calls.at(-1)).toBe("close side");
    expect(q.list(id)).toEqual([]);
  });

  it("waits for persistent mode to finish its rounds", async () => {
    const { s, q, id, calls, emit, end } = mk();
    await s.send(id, "first");
    q.add(id, "second", []);
    emit(id, { type: "persistent", status: { status: "active" } });
    await end();
    expect(calls.at(-1)).toBe("send c1 first");
    emit(id, { type: "persistent", status: { status: "done" } });
    await tick();
    expect(calls.at(-1)).toBe("send c1 second");
  });

  it("keeps the newest part of a long conversation in the side prompt", () => {
    const turns = Array.from({ length: 50 }, (_, i) => ({ id: `u${i}`, role: "user" as const, text: `m${i} ${"x".repeat(5000)}`, attachments: [], at: 0 }));
    const prompt = sidePrompt(turns, "question");
    expect(prompt.length).toBeLessThan(65_000);
    expect(prompt).toContain("m49 ");
    expect(prompt).not.toContain("m0 ");
  });
});
