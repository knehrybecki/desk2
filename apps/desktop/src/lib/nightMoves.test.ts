import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatEvent, SessionInfo, SessionState } from "@desk2/protocol";
import { isAccountNote } from "./accountNote";
import { ChatStore, type ChatBackend } from "./chatStore";
import { ChildReports, isReport, SETTLE_MS } from "./childReports";
import { MessageQueue } from "./messageQueue";
import { LOOK_AGAIN_MS, NightMoves, type Night } from "./nightMoves";
import { tileChatId } from "./tileChat";

const SPENT = "You've hit your weekly limit · resets Dec 25 at 11pm";
const ID = "11111111-2222-4333-8444-555555555555";
const NIGHT: Night = { since: 1, moves: [{ from: "claude-default", to: "studio" }] };
const session = (slug: string, more: Partial<SessionInfo> = {}): SessionInfo =>
  ({ slug, path: "/p", agent: "claude", instance: 1, view: "chat", account: "claude-default", ...more });

const mk = (first: SessionInfo[] = [session("a")]) => {
  const backend: ChatBackend = {
    start: vi.fn(async () => {}), send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), answer: vi.fn(async () => {}), close: vi.fn(async () => {}),
  };
  const store = new ChatStore(backend, () => 5_000);
  const queue = new MessageQueue(store, backend, null, () => 5_000);
  let live = first;
  const open = (s: SessionInfo) => store.create({ id: tileChatId(s.slug), tile: s.slug, account: s.account, cwd: "/p", projectPath: "/p", projectName: "" });
  const core = {
    limit: vi.fn(async (_: string): Promise<string | null> => null),
    account: vi.fn(async (_: string[], from: string): Promise<string | null> => (from === "claude-default" ? "studio" : null)),
    move: vi.fn(async (s: SessionInfo, account: string, _task?: string) => {
      const next = { ...s, slug: `${s.slug}-${account}`, account, parent: undefined };
      live = live.map((x) => (x.slug === s.slug ? next : x));
      const was = store.get(tileChatId(s.slug));
      if (was) {
        void store.close(was.meta.id);
        store.seed({ ...was.meta, id: tileChatId(next.slug), tile: next.slug, account, started: false }, was.chat);
      }
      return next.slug;
    }),
    sessions: vi.fn(async () => live), place: vi.fn(async () => {}), moved: vi.fn(async (..._: string[]) => {}),
  };
  const nights = new NightMoves(store, queue, core);
  const stop = [queue.connect(), nights.connect()];
  first.filter((s) => s.view === "chat").forEach(open);
  const desk = (more: Partial<Parameters<NightMoves["desk"]>[0]> = {}) =>
    nights.desk({ sessions: live, states: [], night: NIGHT, auto: false, locked: false, ...more });
  const emit = (slug: string, e: Record<string, unknown>) => { store.handleEvent({ chatId: tileChatId(slug), ...e } as ChatEvent); store.flush(); };
  /** The limit ends its answer. */
  const spend = async (slug: string, before: Record<string, unknown>[] = [], message = SPENT) => {
    await store.send(tileChatId(slug), "zadanie");
    for (const e of [{ type: "turn_start" }, ...before, { type: "error", message }, { type: "turn_end", sessionId: ID, interrupted: false }]) emit(slug, e);
  };
  const wait = (ms = LOOK_AGAIN_MS + 100) => vi.advanceTimersByTimeAsync(ms);
  const sent = (slug: string) => vi.mocked(backend.send).mock.calls.filter(([id]) => id === tileChatId(slug)).map(([, text]) => text);
  return { store, queue, backend, core, nights, desk, emit, spend, wait, sent, stop };
};

describe("NightMoves", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("goes on with a session at the agreed account once its own is used up", async () => {
    const { desk, spend, wait, core, sent } = mk();
    desk();
    await wait();
    expect(core.account).not.toHaveBeenCalled();
    await spend("a");
    await wait();
    expect(core.account).toHaveBeenCalledExactlyOnceWith([ID, "a"], "claude-default");
    expect(core.move).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ slug: "a" }), "studio", undefined);
    expect(core.moved).toHaveBeenCalledExactlyOnceWith("a", "a-studio", "claude-default", "studio");
    expect(sent("a-studio")).toHaveLength(1);
    expect(isAccountNote(sent("a-studio")[0])).toBe(true);
    // It must not pass for an answer of the owner.
    expect(sent("a-studio")[0]).toContain("nie jest zgodą ani odpowiedzią na żadne pytanie");
  });

  it("does nothing by day, without consent, for another account or while Desk is locked", async () => {
    for (const more of [{ night: null, auto: true }, { night: { since: 1, moves: [] } }, { night: { since: 1, moves: [{ from: "other", to: "studio" }] } }, { locked: true }]) {
      const { desk, spend, wait, core } = mk();
      desk(more);
      await spend("a");
      await wait(60_000);
      expect(core.account).not.toHaveBeenCalled();
      expect(core.move).not.toHaveBeenCalled();
    }
  });

  it("goes on once Desk is unlocked, and with the setting for automatic changes also without consent", async () => {
    const { desk, spend, wait, core } = mk();
    desk({ locked: true });
    await spend("a");
    await wait();
    desk({ night: { since: 1, moves: [] }, auto: true });
    await wait();
    expect(core.move).toHaveBeenCalledOnce();
  });

  it("asks once for each stop, and leaves it for the morning when no account has room", async () => {
    const { desk, spend, wait, core, nights } = mk();
    core.account.mockResolvedValue(null);
    desk();
    await spend("a");
    expect(nights.holds("a")).toBe(true);
    await wait();
    desk();
    await wait(60_000);
    expect(core.account).toHaveBeenCalledOnce();
    expect(core.move).not.toHaveBeenCalled();
    expect(nights.holds("a")).toBe(false);
  });

  it("does not circle: the next account that runs out is asked about with all earlier names", async () => {
    const { desk, spend, wait, core } = mk();
    desk();
    await spend("a");
    await wait();
    desk({ night: { since: 1, moves: [] }, auto: true, sessions: await core.sessions() });
    await spend("a-studio");
    await wait();
    expect(core.account).toHaveBeenLastCalledWith([ID, "a-studio"], "studio");
    expect(core.move).toHaveBeenCalledOnce();
  });

  it("leaves a session that asked for something to the owner", async () => {
    const { desk, spend, wait, core } = mk();
    desk();
    await spend("a", [{ type: "permission_request", id: "p1", tool: "Bash", summary: "rm -rf build" }]);
    await wait(60_000);
    expect(core.account).not.toHaveBeenCalled();
    expect(core.move).not.toHaveBeenCalled();
  });

  it("leaves other errors, older stops, other agents and Auto alone", async () => {
    const other = mk();
    other.desk();
    await other.spend("a", [], "syntax error");
    const old = mk();
    old.desk({ night: { ...NIGHT, since: 6 } });
    await old.spend("a");
    const codex = mk([session("a", { agent: "codex" })]);
    codex.desk();
    await codex.spend("a");
    const auto = mk();
    auto.desk();
    await auto.spend("a");
    await auto.store.configure(tileChatId("a"), { autoModel: true });
    for (const x of [other, old, codex, auto]) {
      await x.wait();
      expect(x.core.account).not.toHaveBeenCalled();
    }
  });

  it("does not move a session to which somebody wrote meanwhile", async () => {
    const { desk, spend, wait, core, store } = mk();
    core.account.mockImplementation(async () => { await store.send(tileChatId("a"), "Dalej"); return "studio"; });
    desk();
    await spend("a");
    await wait();
    expect(core.move).not.toHaveBeenCalled();
  });

  it("asks a terminal whether it was the limit, and gives it the message with its start", async () => {
    const t = session("t", { view: "term" });
    const { desk, wait, core, queue } = mk([t]);
    const state = (event: string, ts: number, s: SessionState["state"] = "idle"): SessionState => ({ slug: "t", state: s, event, ts, message: null, sessionId: ID });
    for (const s of [state("Stop", 0), state("SessionStart", 5), state("Notification", 5, "waiting")]) desk({ states: [s] });
    await wait();
    expect(core.limit).not.toHaveBeenCalled();
    desk({ states: [state("Stop", 6)] });
    await wait();
    expect(core.limit).toHaveBeenCalledOnce();
    expect(core.account).not.toHaveBeenCalled();
    core.limit.mockResolvedValue(SPENT);
    desk({ states: [state("Stop", 9)] });
    await wait();
    expect(core.move).toHaveBeenCalledExactlyOnceWith(t, "studio", expect.stringContaining("automatyczna wiadomość o koncie"));
    expect(queue.list(tileChatId("t-studio"))).toEqual([]);
  });

  it("keeps the messages that wait and the place among the sessions", async () => {
    const all = [session("lead", { depth: 0, born: 7 }), session("a", { parent: "lead", depth: 1, instance: 2 }), session("b", { parent: "a", depth: 2, account: "x", instance: 3 })];
    const { desk, spend, wait, core, queue, sent, emit } = mk(all);
    desk();
    await spend("a");
    queue.add(tileChatId("a"), "Potem testy", [], "after");
    // Written after the stop, so it goes by itself and nothing has to be moved.
    await wait();
    expect(core.move).not.toHaveBeenCalled();
    queue.add(tileChatId("a"), "Potem opis", [], "after");
    for (const e of [{ type: "turn_start" }, { type: "error", message: SPENT }, { type: "turn_end", sessionId: ID, interrupted: false }]) emit("a", e);
    await wait();
    expect(core.move).toHaveBeenCalledOnce();
    expect(core.place.mock.calls).toEqual([["a-studio", all[0], 1], ["b", expect.objectContaining({ slug: "a-studio" }), 2]]);
    expect(sent("a-studio")).toHaveLength(1);
    for (const e of [{ type: "turn_start" }, { type: "turn_end", sessionId: ID, interrupted: false }]) emit("a-studio", e);
    await wait();
    expect(sent("a-studio")[1]).toContain("Potem opis");
  });

  it("goes on by day only when the owner says so, and only with one that stands at its limit", async () => {
    const { desk, spend, wait, core, nights, sent } = mk();
    desk({ night: null });
    expect(await nights.spentAt("a")).toBeNull();
    expect(await nights.finish("a", "studio")).toBe(false);
    await spend("a", [], "syntax error");
    expect(await nights.spentAt("a")).toBeNull();
    await spend("a");
    await wait();
    expect(core.move).not.toHaveBeenCalled();
    expect(await nights.spentAt("a")).toBe("claude-default");
    desk({ night: null, locked: true });
    expect(await nights.spentAt("a")).toBeNull();
    desk({ night: null });
    const twice = [nights.finish("a", "studio"), nights.finish("a", "studio")];
    await twice[0];
    desk({ night: null, sessions: await core.sessions() });
    expect(await Promise.all(twice)).toEqual([true, false]);
    expect(core.move).toHaveBeenCalledOnce();
    expect(core.moved).toHaveBeenCalledExactlyOnceWith("a", "a-studio", "claude-default", "studio");
    expect(isAccountNote(sent("a-studio")[0])).toBe(true);
    expect(nights.holds("a")).toBe(false);
  });

  it("asks a terminal by day too whether it was the limit", async () => {
    const { desk, core, nights } = mk([session("t", { view: "term" })]);
    desk({ night: null, states: [{ slug: "t", state: "idle", event: "Stop", ts: 6, message: null, sessionId: ID }] });
    expect(await nights.spentAt("t")).toBeNull();
    core.limit.mockResolvedValue(SPENT);
    expect(await nights.finish("t", "studio")).toBe(true);
    expect(core.move).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ slug: "t" }), "studio", expect.stringContaining("automatyczna wiadomość o koncie"));
  });

  it("does not let a lead give the work away again while it is being moved, and tells it when nothing could be done", async () => {
    for (const room of [true, false]) {
      const all = [session("lead", { account: "x" }), session("a", { parent: "lead", instance: 2 })];
      const { store, queue, core, nights, desk, spend, wait } = mk(all);
      if (!room) core.account.mockResolvedValue(null);
      const reports = new ChildReports(store, queue, async () => "", () => 500, async () => "", nights.holds);
      reports.connect();
      nights.settled = () => reports.again();
      await store.configure(tileChatId("lead"), { managerMode: true });
      desk();
      reports.desk(all, []);
      await spend("a");
      await wait(SETTLE_MS * 3);
      const told = store.get(tileChatId("lead"))!.chat.turns.filter((t) => t.role === "user" && isReport(t.text));
      expect(told).toHaveLength(room ? 0 : 1);
    }
  });
});
