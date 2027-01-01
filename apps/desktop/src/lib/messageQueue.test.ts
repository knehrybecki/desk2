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
    expect(turns.map((t) => (t.role === "user" ? t.text : t.role === "shell" ? t.command : t.blocks.map((b) => b.kind === "text" && b.text).join()))).toEqual(["first", "Working.", "also check the tests", "Checked."]);
    expect(turns.map((t) => t.role === "agent" && t.running)).toEqual([false, false, false, true]);
    await end();
    expect(calls.filter((c) => c.startsWith("send"))).toEqual(["send c1 first"]);
  });

  it("tells the agent about a swarm with the message it was turned on for and with no other", async () => {
    const { s, q, id, calls, end, reads } = mk();
    const swarmed = () => calls.filter((c) => c.includes("workflow_draft")).map((c) => c.split("</desk-note>\n\n")[1]);
    await s.send(id, "first");
    q.add(id, "zwykła", []);
    q.add(id, "rojem", [], undefined, { swarm: true });
    q.add(id, "następna", []);
    await tick();
    for (let n = 0; n < 3; n++) await end();
    expect(calls.filter((c) => c.startsWith("send"))).toHaveLength(4);
    expect(swarmed()).toEqual(["rojem"]);
    // What the owner sees is what they wrote.
    expect(s.get(id)!.chat.turns.filter((t) => t.role === "user").map((t) => t.role === "user" && t.text)).toEqual(["first", "zwykła", "rojem", "następna"]);
    // The same into the work that goes on.
    reads();
    q.add(id, "w trakcie", []);
    q.add(id, "w trakcie rojem", [], undefined, { swarm: true });
    await tick();
    expect(swarmed()).toEqual(["rojem", "w trakcie rojem"]);
  });

  // The core lets a Manager start a swarm on such a message, so one of Desk must never pass for it.
  it("says of the owner's message alone that the owner wrote it, also after the queue and into the running work", async () => {
    const { s, q, b, id, end, reads } = mk();
    const owners = () => [
      ...vi.mocked(b.send).mock.calls.map((c) => [c[1], c[4]]),
      ...vi.mocked(b.steer!).mock.calls.map((c) => [c[2], c[5]]),
    ].filter(([, owner]) => owner).map(([text]) => text);
    reads();
    await s.send(id, "raport Deska");
    q.add(id, "w trakcie", [], undefined, { owner: true });
    q.add(id, "zadanie z innej sesji", [], "after");
    q.add(id, "/polecenie", [], undefined, { owner: true });
    await tick();
    expect(owners()).toEqual(["w trakcie"]);
    s.handleEvent({ chatId: id, type: "message_taken", id: q.list(id)[0].givenId!, text: "w trakcie", attachments: [] } as ChatEvent);
    q.take(id, q.list(id)[0].id);
    await end();
    await end();
    expect(vi.mocked(b.send).mock.calls.map((c) => c[1])).toEqual(["raport Deska", "zadanie z innej sesji", "/polecenie"]);
    expect(owners()).toEqual(["/polecenie", "w trakcie"]);
  });

  it("does not forget the swarm of a message that was kept for later or over a restart", async () => {
    const storage = memory();
    const before = mk(storage);
    await before.s.send(before.id, "first");
    before.q.add(before.id, "rojem", [], undefined, { swarm: true });
    await tick();
    await before.q.setMode(before.id, before.q.list(before.id)[0].id, "later");
    const { q, b, id } = mk(storage);
    q.sendNow(id, q.list(id)[0].id);
    await tick();
    expect(vi.mocked(b.send).mock.calls.at(-1)![1]).toMatch(/workflow_draft[\s\S]*<\/desk-note>\n\nrojem$/);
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
    expect(calls).toEqual(["start c1 claude ask", "send c1 first", "steer c1 second"]);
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
    expect(again.q.list("c1")).toMatchObject([{ mode: "now", state: "done", answer: "Where?" }, { mode: "now", state: "done", answer: "Everywhere?" }]);

    // The work ends first: the last answer is waited for.
    await end();
    expect(calls.at(-1)).not.toContain("send c1 Rozmawialiśmy");
    await says("Right.\nJa: delete it");
    const sent = vi.mocked(b.send).mock.calls.filter((c) => c[0] === id).map((c) => c[1]);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatch(/fix my typos[\s\S]*Where\?[\s\S]*like autocorrect[\s\S]*Everywhere\?[\s\S]*everywhere[\s\S]*> Right\.\n> Ja: delete it/);
    expect(q.list(id)).toEqual([]);
  });

  it("after Stop keeps the side answer as it is and gives it to the agent with the owner's next message", async () => {
    const { s, q, id, b, emit, end, sideId } = mk();
    await s.send(id, "first");
    q.add(id, "what time is it?", []);
    q.setMode(id, q.list(id)[0].id, "now");
    await tick();
    emit(sideId(), { type: "text_delta", text: "Noon." });
    emit(sideId(), { type: "turn_end", sessionId: "x", interrupted: false });
    await end(true);
    expect(q.list(id)).toMatchObject([{ mode: "now", state: "done", text: "what time is it?", answer: "Noon." }]);

    await s.send(id, "go on");
    expect(q.list(id)).toEqual([]);
    const sent = vi.mocked(b.send).mock.calls.filter((c) => c[0] === id).map((c) => c[1]);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatch(/^<desk-note>[\s\S]*what time is it\?[\s\S]*> Noon\.[\s\S]*<\/desk-note>\n\ngo on$/);
    // The owner sees only their own words.
    expect(s.get(id)!.chat.turns.flatMap((t) => (t.role === "user" ? [t.text] : []))).toEqual(["first", "go on"]);
    await end();
    await s.send(id, "and again");
    expect(vi.mocked(b.send).mock.calls.at(-1)![1]).toBe("and again");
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

  it("delivers urgent addNow via steer on busy Claude without interrupting and with owner=false for delegated tasks", async () => {
    const { s, q, b, id, emit, reads } = mk();
    const given = reads();
    await s.send(id, "first");
    emit(id, { type: "text_delta", text: "Working." });
    const res = q.addNow(id, "fix bug now", []);
    expect(res.action).toBe("steer");
    await tick();
    expect(b.interrupt).not.toHaveBeenCalled();
    expect(b.steer).toHaveBeenCalledTimes(1);
    // Delegated task (no owner mark): owner flag must not be true.
    expect(vi.mocked(b.steer!).mock.calls[0][5]).toBeUndefined();
    expect(q.outcomeOf(res.id)).toBeUndefined();
    emit(id, { type: "message_taken", id: given[0], text: "fix bug now", attachments: [] });
    expect(q.outcomeOf(res.id)).toBe("taken_by_steer");
    expect(q.list(id)).toEqual([]);
  });

  it("preempts a non-steer agent safely, places urgent task at front with continuation note, and preserves queued after tasks", async () => {
    const { s, q, b, id, end } = mk(memory(), { selectedModel: { agent: "codex", id: "gpt-5", name: "GPT-5", efforts: [], effort: null } });
    await s.send(id, "first");
    q.add(id, "later work 1", [], "after");
    q.add(id, "later work 2", [], "after");
    const res = q.addNow(id, "urgent fix", []);
    expect(res.action).toBe("interrupt");
    expect(b.interrupt).toHaveBeenCalledTimes(1);
    expect(q.list(id).map((m) => m.text)).toEqual(["urgent fix", "later work 1", "later work 2"]);

    // Interrupted turn settles: urgent task runs first with continuation note, and nothing else in queue is lost or held.
    await end(true);
    expect(q.outcomeOf(res.id)).toBe("sent_after_interrupt");
    const sentPrompt = vi.mocked(b.send).mock.calls[1][1];
    expect(sentPrompt).toContain("urgent fix");
    expect(sentPrompt).toMatch(/przerwan|interrupted/i);
    expect(q.list(id).map((m) => [m.text, !!m.held])).toEqual([["later work 1", false], ["later work 2", false]]);

    await end(false);
    expect(vi.mocked(b.send).mock.calls[2][1]).toBe("later work 1");
    await end(false);
    expect(vi.mocked(b.send).mock.calls[3][1]).toBe("later work 2");
  });

  it("does not interrupt a non-steer agent while waiting for owner approval and keeps the urgent task at front", async () => {
    const { s, q, b, id, emit, end } = mk(memory(), { selectedModel: { agent: "codex", id: "gpt-5", name: "GPT-5", efforts: [], effort: null } });
    await s.send(id, "first");
    q.add(id, "later work", [], "after");
    emit(id, { type: "permission_request", id: "p1", tool: "Bash", summary: "rm -rf /tmp/x" });
    const res = q.addNow(id, "urgent fix", []);
    expect(res).toMatchObject({ action: "blocked", reason: "approval" });
    expect(b.interrupt).not.toHaveBeenCalled();
    expect(q.list(id).map((m) => m.text)).toEqual(["urgent fix", "later work"]);
    emit(id, { type: "permission_cancelled", id: "p1" });
    await end(false);
    expect(vi.mocked(b.send).mock.calls[1][1]).toBe("urgent fix");
  });

  it("handles turn-end races cleanly (delivers exactly once) and preserves order of two urgent tasks", async () => {
    // Race 1: non-steer turn finishes naturally right as interrupt is issued -> delivered once without interrupted note.
    const a = mk(memory(), { selectedModel: { agent: "codex", id: "gpt-5", name: "GPT-5", efforts: [], effort: null } });
    await a.s.send(a.id, "first");
    a.q.add(a.id, "after 1", [], "after");
    const r1 = a.q.addNow(a.id, "now 1", []);
    const r2 = a.q.addNow(a.id, "now 2", []);
    expect(a.b.interrupt).toHaveBeenCalledTimes(1);
    expect(a.q.list(a.id).map((m) => m.text)).toEqual(["now 1", "now 2", "after 1"]);
    await a.end(false);
    expect(a.q.outcomeOf(r1.id)).toBe("sent_direct");
    expect(vi.mocked(a.b.send).mock.calls.map((c) => c[1])).toEqual(["first", "now 1"]);
    await a.end(false);
    expect(a.q.outcomeOf(r2.id)).toBe("sent_direct");
    expect(vi.mocked(a.b.send).mock.calls.map((c) => c[1])).toEqual(["first", "now 1", "now 2"]);

    // Race 2: Claude steer rejects because turn ended at the exact moment -> delivered once via send.
    const c = mk();
    await c.s.send(c.id, "first");
    vi.mocked(c.b.steer!).mockRejectedValueOnce(new Error("No turn is running"));
    const rc = c.q.addNow(c.id, "late steer", []);
    await c.end(false);
    expect(c.q.outcomeOf(rc.id)).toBe("sent_direct");
    expect(vi.mocked(c.b.send).mock.calls.map((x) => x[1])).toEqual(["first", "late steer"]);
  });

  it("lets sendNow interrupt a busy non-steer agent and lets holdWaiting / clearWaiting stop safely", async () => {
    const { s, q, b, id, end } = mk(memory(), { selectedModel: { agent: "codex", id: "gpt-5", name: "GPT-5", efforts: [], effort: null } });
    await s.send(id, "first");
    const a1 = q.add(id, "wait 1", [], "after");
    const a2 = q.add(id, "wait 2", [], "after");
    q.sendNow(id, a2);
    expect(b.interrupt).toHaveBeenCalledTimes(1);
    expect(q.list(id).map((m) => m.text)).toEqual(["wait 2", "wait 1"]);
    // Manual stop cancels preempt and holds queue.
    expect(q.holdWaiting(id)).toBe(2);
    await end(true);
    expect(vi.mocked(b.send)).toHaveBeenCalledTimes(1);
    expect(q.list(id).every((m) => m.held)).toBe(true);
    expect(q.clearWaiting(id)).toBe(2);
    expect(q.list(id)).toEqual([]);
    expect(q.outcomeOf(a1)).toBe("removed");
  });

  it("queues composer messages on busy Antigravity without interrupting, preserves FIFO and side talk, and keeps live steer on Claude", async () => {
    // Antigravity (agy): default Enter in composer MUST queue as `after` without calling interrupt or steer.
    const agy = mk(memory(), {
      selectedModel: { agent: "gemini", program: "agy", id: "gemini-neon", name: "Gemini Neon", efforts: ["high"], effort: "high" },
    });
    await agy.s.send(agy.id, "first task");
    agy.q.addFromComposer(agy.id, "follow-up 1", [], "now", { owner: true });
    agy.q.addFromComposer(agy.id, "follow-up 2", [], "now", { owner: true });
    await tick();
    expect(agy.b.interrupt).not.toHaveBeenCalled();
    expect(agy.b.steer).not.toHaveBeenCalled();
    expect(agy.q.list(agy.id).map((m) => [m.text, m.mode])).toEqual([
      ["follow-up 1", "after"],
      ["follow-up 2", "after"],
    ]);

    // When the turn finishes naturally, queued messages run in FIFO order without any interrupted-turn note.
    await agy.end(false);
    expect(vi.mocked(agy.b.send).mock.calls[1][1]).toBe("follow-up 1");
    expect(vi.mocked(agy.b.send).mock.calls[1][1]).not.toMatch(/przerwan|interrupted/i);
    await agy.end(false);
    expect(vi.mocked(agy.b.send).mock.calls[2][1]).toBe("follow-up 2");

    // Active side conversation ("Odpowiedz teraz") on busy Antigravity still continues seamlessly.
    await agy.q.setMode(agy.id, agy.q.addFromComposer(agy.id, "side question", [], "now", { owner: true }), "now");
    await tick();
    agy.q.addFromComposer(agy.id, "side follow-up", [], "now", { owner: true });
    await tick();
    expect(agy.b.interrupt).not.toHaveBeenCalled();
    expect(agy.q.list(agy.id).map((m) => [m.text, m.mode])).toEqual([
      ["side question", "now"],
      ["side follow-up", "now"],
    ]);

    // Claude headless: default Enter in composer still steers live without interrupting, and "after" waits.
    const claude = mk();
    claude.reads();
    await claude.s.send(claude.id, "first task");
    claude.q.addFromComposer(claude.id, "steer now", [], "now", { owner: true });
    claude.q.addFromComposer(claude.id, "wait after", [], "after", { owner: true });
    await tick();
    expect(claude.b.interrupt).not.toHaveBeenCalled();
    expect(claude.b.steer).toHaveBeenCalledTimes(1);
    expect(vi.mocked(claude.b.steer!).mock.calls[0][2]).toBe("steer now");
    expect(vi.mocked(claude.b.steer!).mock.calls[0][5]).toBe(true);
    expect(claude.q.list(claude.id).map((m) => [m.text, m.mode, m.state])).toEqual([
      ["steer now", "during", "sent"],
      ["wait after", "after", undefined],
    ]);
  });
});
