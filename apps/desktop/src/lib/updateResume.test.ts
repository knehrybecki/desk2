import { describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "@desk2/protocol";
import { ChatStore, type ChatBackend, type ThreadMeta } from "./chatStore";
import { KeptChats } from "./keptChats";
import { MessageQueue } from "./messageQueue";
import type { TeamChannel } from "./teamChannel";
import { isUpdateNote } from "./updateNote";
import { GAP_MS, PATIENCE_MS, planOf, reportOf, UpdateResume, type ResumeItem, type ResumePlan } from "./updateResume";

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
type Start = Parameters<ChatBackend["start"]>;

/** One run of Desk. */
function desk(resolveAuto?: ChatBackend["resolveAuto"]) {
  const b = {
    start: vi.fn(async (..._a: Start) => {}), send: vi.fn(async (_id: string, _text: string) => {}), steer: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), answer: vi.fn(async () => {}), close: vi.fn(async () => {}), ...(resolveAuto && { resolveAuto }),
  };
  const store = new ChatStore(b, () => Date.now());
  const queue = new MessageQueue(store, b, null);
  const kept = new KeptChats(store, null);
  kept.connect();
  queue.connect();
  const say = (chatId: string, ...events: object[]) => {
    for (const e of events) store.handleEvent({ chatId, ...e } as ChatEvent);
    store.flush();
  };
  const tile = (slug: string, more: Partial<Parameters<ChatStore["create"]>[0]> = {}) => store.create({
    id: `seschat:${slug}`, tile: slug, title: `Praca ${slug}`, cwd: "/p", projectPath: "/p", projectName: "p", perm: "yolo", account: "firma2", modelIdx: 1, effort: 3, mirror: false, ...more,
  });
  /** The agent is in the middle of an answer. */
  const works = async (id: string, text = "Zrób to") => {
    await store.send(id, text);
    say(id, { type: "turn_start" }, { type: "session", sessionId: `s-${id}` }, { type: "text_delta", text: "Robię." });
  };
  const ends = (id: string, over: object = {}) => say(id, { type: "turn_end", sessionId: `s-${id}`, interrupted: false, ...over });
  return { b, store, queue, kept, say, tile, works, ends };
}
type Desk = ReturnType<typeof desk>;

const planned = (d: Desk, more: object = {}): ResumePlan => JSON.parse(JSON.stringify({ version: "2.0.9", ...planOf({ store: d.store, queue: d.queue, ...more }) }));

/** The next start of Desk with this plan, as the core keeps it. */
function next(plan: ResumePlan | null, { locked = () => false, sessions, parents = {}, resolveAuto, settings }: { locked?: () => boolean; sessions?: () => string[]; parents?: Record<string, string>; resolveAuto?: ChatBackend["resolveAuto"]; settings?: (meta: ThreadMeta) => Promise<ThreadMeta> } = {}) {
  const d = desk(resolveAuto);
  const items = [...plan?.items ?? []];
  const slugs = items.map((i) => i.chatId.replace("seschat:", ""));
  const waits: number[] = [];
  const team = { goOn: vi.fn() } satisfies Pick<TeamChannel, "goOn">;
  const backend = {
    plan: vi.fn(async () => (plan ? { ...plan, items: [...items] } : null)),
    claim: vi.fn(async (id: string): Promise<ResumeItem | null> => {
      const at = items.findIndex((i) => i.chatId === id);
      return at < 0 ? null : items.splice(at, 1)[0];
    }),
    done: vi.fn(async (_version: string, _text: string) => {}),
    sessions: vi.fn(async () => sessions?.() ?? slugs),
    persist: vi.fn(async () => {}),
  };
  const order: string[] = [];
  d.b.start.mockImplementation(async (id: string) => void order.push(id));
  const resume = new UpdateResume({
    store: d.store, queue: d.queue, kept: d.kept, team, backend, locked, settings, parent: (slug) => parents[slug],
    sleep: async (ms) => { waits.push(ms); order.push(`wait ${ms}`); await flush(); },
  });
  return { ...d, resume, backend, team, waits, order };
}
const sent = (d: { b: { send: { mock: { calls: unknown[][] } } } }) => d.b.send.mock.calls.map((c) => String(c[1]));

describe("an update of Desk", () => {
  it("lets every working conversation finish its answer in the same place, with the same settings and queue", async () => {
    const old = desk();
    old.tile("a");
    old.store.create({ id: "chat-1", title: "Rozmowa", cwd: "/chat", projectPath: null, projectName: "", perm: "ask" });
    old.store.create({ id: "bot:b1", title: "Bot", cwd: "/bot", projectPath: null, projectName: "", botContext: "Jesteś botem." });
    // The newest is the first in the store.
    for (const id of ["bot:b1", "chat-1", "seschat:a"]) await old.works(id);
    old.queue.add("seschat:a", "Potem to", [], "after");
    const kept = old.queue.add("seschat:a", "Kiedyś", [], "after");
    await old.queue.setMode("seschat:a", kept, "later");
    const before = old.b.start.mock.calls.map((c) => [...c]);

    const d = next(planned(old));
    await d.resume.run();
    // The arguments are those of the first start, with the conversation to go on with.
    expect(d.b.start.mock.calls).toEqual(before.map((c) => c.with(6, `s-${c[0]}`)));
    expect(sent(d).map((t) => t.includes("Aktualizacja Deska do 2.0.9 przerwała Twoją odpowiedź"))).toEqual([true, true, true]);
    expect(sent(d)[0]).toContain("Twoje procesy w tle mogły zginąć");
    expect(sent(d)[0]).toContain("Jesteś botem.");
    expect(d.store.get("seschat:a")!.chat.turns.map((t) => t.role)).toEqual(["user", "agent", "user"]);
    // What waited for the end of the answer goes out then, and what waits for the owner stays.
    expect(d.queue.list("seschat:a").map((m) => [m.text, m.mode, !!m.held])).toEqual([["Potem to", "after", false], ["Kiedyś", "later", false]]);
    d.say("seschat:a", { type: "turn_start" }, { type: "text_delta", text: "Gotowe." });
    d.ends("seschat:a");
    await flush();
    expect(sent(d).at(-1)).toBe("Potem to");
    expect(d.queue.list("seschat:a").map((m) => m.text)).toEqual(["Kiedyś"]);
  });

  it("starts a bot with what it may do now, not with what it had before the update", async () => {
    const old = desk();
    old.store.create({ id: "bot:b1", title: "Bot", cwd: "/bot", projectPath: null, projectName: "", perm: "ask" });
    await old.works("bot:b1");
    const d = next(planned(old), { settings: async (meta) => ({ ...meta, perm: "yolo" }) });
    await d.resume.run();
    expect(d.b.start.mock.calls.map((c) => c[5])).toEqual(["yolo"]);
  });

  it("keeps the model that Auto chose", async () => {
    const old = desk(vi.fn(async () => ({ agent: "claude", model: "opus", modelName: "Opus", effort: "high", accountId: "firma2", reason: "duże" }) as never));
    old.tile("a", { autoModel: true, account: undefined });
    await old.works("seschat:a");
    const [first] = old.b.start.mock.calls;
    const resolveAuto = vi.fn();
    const d = next(planned(old), { resolveAuto });
    await d.resume.run();
    expect(resolveAuto).not.toHaveBeenCalled();
    expect(d.b.start.mock.calls[0]).toEqual([...first].with(6, "s-seschat:a"));
  });

  it("leaves alone what stood, what the owner stopped and what is out of its limit, and says why", async () => {
    const old = desk();
    for (const slug of ["idle", "stopped", "stopping", "limit"]) old.tile(slug);
    for (const slug of ["idle", "stopped", "stopping", "limit"]) await old.works(`seschat:${slug}`);
    old.ends("seschat:idle");
    await old.store.interrupt("seschat:stopped");
    old.ends("seschat:stopped", { interrupted: true });
    await old.store.interrupt("seschat:stopping");
    old.say("seschat:limit", { type: "error", message: "You've hit your 5-hour limit · resets 6pm" });
    old.ends("seschat:limit");

    const plan = planned(old);
    expect(plan.items).toEqual([]);
    expect(plan.left.map((l) => [l.chatId, l.why])).toEqual(expect.arrayContaining([["seschat:stopped", "stopped"], ["seschat:stopping", "stopped"], ["seschat:limit", "limit"]]));
    expect(plan.left).toHaveLength(3);
    const d = next(plan);
    await d.resume.run();
    expect(d.b.start).not.toHaveBeenCalled();
    expect(d.backend.done).toHaveBeenCalledWith("2.0.9", expect.stringMatching(/^Nie wznowione: .*Praca limit \(limit konta\)/));
  });

  it("asks again for what waited for the owner and takes nothing for granted", async () => {
    const old = desk();
    old.tile("a", { perm: "ask" });
    await old.works("seschat:a");
    old.say("seschat:a", { type: "permission_request", id: "p1", tool: "Bash", summary: "rm -rf build" });
    const d = next(planned(old));
    await d.resume.run();
    expect(d.store.get("seschat:a")!.chat.pending).toBeNull();
    expect(d.b.answer).not.toHaveBeenCalled();
    expect(d.b.start.mock.calls[0][5]).toBe("ask");
    expect(sent(d)[0]).toContain('"rm -rf build". Nie dostałeś jej. Zapytaj jeszcze raz i niczego nie uznawaj za zatwierdzone.');
  });

  it("brings the message that the agent had not answered yet", async () => {
    const old = desk();
    old.tile("a");
    await old.store.send("seschat:a", "Policz wszystko od nowa");
    const d = next(planned(old));
    await d.resume.run();
    expect(sent(d)[0]).toContain("Policz wszystko od nowa");
    // The agent had said nothing that it could have forgotten.
    expect(d.store.get("seschat:a")!.chat.turns.every((t) => t.role === "user" || !t.blocks.length)).toBe(true);
  });

  it("starts them one after another, the lead last, who hears how its sessions came through", async () => {
    const old = desk();
    old.tile("lead", { managerMode: true });
    for (const slug of ["kid1", "kid2", "other"]) old.tile(slug);
    for (const slug of ["lead", "kid1", "kid2", "other"]) await old.works(`seschat:${slug}`);
    const d = next(planned(old), { parents: { kid1: "lead", kid2: "lead" }, sessions: () => ["lead", "kid1", "other"] });
    await d.resume.run();
    expect(d.order.filter((x) => !x.startsWith("wait") || x === `wait ${GAP_MS}`)).toEqual(
      ["seschat:other", `wait ${GAP_MS}`, `wait ${GAP_MS}`, "seschat:kid1", `wait ${GAP_MS}`, "seschat:lead"]);
    const note = sent(d).at(-1)!;
    expect(note).toContain("- kid1 (Praca kid1): pracuje dalej");
    expect(note).toContain("- kid2 (Praca kid2): stoi, jej sesja jest zamknięta");
    expect(note).not.toContain("other");
    expect(note).toContain("nowe adresy");
    expect(d.backend.done).toHaveBeenCalledWith("2.0.9", "Wznowione: Praca other, Praca kid1, Praca lead. Nie wznowione: Praca kid2 (jej sesja jest zamknięta).");
  });

  it("tells a lead that stood about the new addresses with its next message", async () => {
    const old = desk();
    old.tile("lead", { managerMode: true });
    await old.works("seschat:lead");
    old.ends("seschat:lead");
    const plan = planned(old);
    expect(plan).toMatchObject({ items: [], leads: ["seschat:lead"] });
    const d = next(plan);
    await d.resume.run();
    expect(d.b.start).not.toHaveBeenCalled();
    // Its conversation is opened later.
    const { meta, chat } = old.store.get("seschat:lead")!;
    d.store.seed({ ...meta, started: false }, chat);
    await d.store.send("seschat:lead", "Co słychać?");
    expect(sent(d)[0]).toContain("nowe adresy");
  });

  it("waits while Desk is locked", async () => {
    const old = desk();
    old.tile("a");
    await old.works("seschat:a");
    let left = 5;
    const d = next(planned(old), { locked: () => left-- > 0 });
    // The core is still locked when the page is not.
    d.backend.plan.mockRejectedValueOnce("desk jest zablokowany");
    await d.resume.run();
    expect(d.waits.filter((ms) => ms === 500).length).toBeGreaterThanOrEqual(6);
    expect(d.order.at(-1)).toBe("seschat:a");
    expect(d.b.start).toHaveBeenCalledTimes(1);
  });

  it("never starts a conversation twice, and gives way to the owner", async () => {
    const old = desk();
    for (const slug of ["a", "b"]) {
      old.tile(slug);
      await old.works(`seschat:${slug}`);
    }
    const d = next(planned(old));
    d.tile("b");
    await d.store.send("seschat:b", "Już piszę");
    await Promise.all([d.resume.run(), d.resume.run()]);
    await d.resume.run();
    expect(d.b.start.mock.calls.map((c) => c[0]).sort()).toEqual(["seschat:a", "seschat:b"]);
    expect(sent(d).filter(isUpdateNote)).toHaveLength(1);
  });

  it("says what could not be started, and goes on with the rest", async () => {
    const old = desk();
    for (const slug of ["a", "b"]) {
      old.tile(slug);
      await old.works(`seschat:${slug}`);
    }
    const d = next(planned(old));
    d.b.start.mockImplementation(async (id: string) => { if (id === "seschat:a") throw new Error("claude not found"); });
    await d.resume.run();
    expect(d.backend.done).toHaveBeenCalledWith("2.0.9", expect.stringMatching(/^Wznowione: Praca b\. Nie wznowione: Praca a \(.*claude not found\)\.$/));
  });

  it("goes on with a goal, and with an answer in the channel of the team", async () => {
    const old = desk();
    old.store.create({ id: "bot-team:b1", title: "Bot (Zespół)", cwd: "/bot", projectPath: null, projectName: "" });
    await old.works("bot-team:b1");
    old.say("bot-team:b1", { type: "persistent", status: { status: "active" } });
    const plan = planned(old, { team: { replyOf: () => "tm-1" } });
    plan.items[0].persistent = true;
    const d = next(plan);
    await d.resume.run();
    expect(d.team.goOn).toHaveBeenCalledWith("bot-team:b1", "tm-1");
    expect(d.backend.persist).toHaveBeenCalledWith("bot-team:b1");
  });

  it("does not keep a temporary conversation", async () => {
    const old = desk();
    old.store.create({ id: "t", title: "Tajne", cwd: "/t", projectPath: null, projectName: "", temporary: true });
    await old.works("t");
    const plan = planned(old);
    expect(plan.items).toEqual([]);
    expect(JSON.stringify(plan)).not.toContain("Tajne");
  });

  it("does nothing after an ordinary start", async () => {
    const d = next(null);
    await d.resume.run();
    expect(d.b.start).not.toHaveBeenCalled();
    expect(d.backend.done).not.toHaveBeenCalled();
  });

  it("does not wait for a closed session for ever", async () => {
    const old = desk();
    old.tile("a");
    await old.works("seschat:a");
    const d = next(planned(old), { sessions: () => [] });
    await d.resume.run();
    expect(d.waits.reduce((a, b) => a + b, 0)).toBe(PATIENCE_MS);
    expect(d.b.start).not.toHaveBeenCalled();
    expect(await d.backend.claim("seschat:a")).toBeNull();
  });

  it("resumes interrupted working chats after an ordinary restart or crash with restart wording", async () => {
    const old = desk();
    old.tile("work");
    old.tile("idle");
    await old.works("seschat:work", "Zrób migrację");
    await old.works("seschat:idle", "Już skończone");
    old.ends("seschat:idle");

    const plan: ResumePlan = { ...planned(old), reason: "restart" };
    expect(plan.items.map((i) => i.chatId)).toEqual(["seschat:work"]);
    const d = next(plan);
    await d.resume.run();
    expect(d.b.start).toHaveBeenCalledTimes(1);
    expect(d.b.start.mock.calls[0][0]).toBe("seschat:work");
    expect(d.b.start.mock.calls[0][6]).toBe("s-seschat:work");
    expect(sent(d)[0]).toContain("Restart Deska przerwał Twoją odpowiedź");
    expect(isUpdateNote(sent(d)[0])).toBe(true);
    expect(d.backend.done).toHaveBeenCalledWith("2.0.9", "Wznowione: Praca work.", "restart");
  });
});

it("the report names as many as fit", () => {
  const text = reportOf(Array.from({ length: 20 }, (_, i) => `Rozmowa numer ${i}`), []);
  expect(text).toMatch(/ i jeszcze \d+\.$/);
  expect(text.length).toBeLessThan(200);
  expect(reportOf([], [])).toBe("");
});
