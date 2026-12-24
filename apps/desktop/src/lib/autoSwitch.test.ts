import { describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "@desk2/protocol";
import { ChatStore, type ChatBackend, type CreateOptions } from "./chatStore";
import type { ChatRouteOptions, RouteDecision } from "./chatChoices";

const LIMIT = "You've hit your 5-hour limit · resets 6pm (Europe/Warsaw)";
const MINUTE = 60_000;
type Place = Pick<RouteDecision, "agent" | "accountId" | "model">;
const MAIN: Place = { agent: "claude", accountId: "claude-default", model: "sonnet" };
const SECOND: Place = { agent: "claude", accountId: "firma2", model: "sonnet" };
const AGY: Place = { agent: "agy", accountId: "agy-default", model: "gemini-4-neon" };

/** A Desk with these places in the order of Auto. `spent`: what the core knows to be used up. */
function desk(places: Place[], options: Partial<CreateOptions> = {}) {
  let now = 1_000_000;
  const spent = new Set<string>();
  const starts: string[] = [];
  const resolveAuto = vi.fn(async (_prompt: string, { excluded = [] }: ChatRouteOptions): Promise<RouteDecision> => {
    const free = places.find((p) => !spent.has(p.accountId) && !excluded.includes(`account:${p.accountId}`) && !excluded.includes(p.agent));
    if (!free) throw new Error("Auto: Brak dostępnego agenta: claude: konto claude-default, limit 5h wyczerpany do 23.12 18:00");
    return { ...free, effort: "", reason: "reguła", skipped: [] };
  });
  const limited = vi.fn(async (_agent: string, account: string) => (spent.has(account || "claude-default") ? "limit 5h" : null));
  const backend: ChatBackend = {
    start: vi.fn(async (...args: Parameters<ChatBackend["start"]>) => {
      starts.push(`${args[7]?.provider ?? args[1]}/${args[7]?.account ?? ""}/${args[3]}`);
      return undefined;
    }),
    send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), answer: vi.fn(async () => {}), close: vi.fn(async () => {}),
    resolveAuto, limited,
  };
  const store = new ChatStore(backend, () => now);
  const open = (id: string, more: Partial<CreateOptions> = {}) =>
    store.create({ id, cwd: "/p", projectPath: "/p", projectName: "p", perm: "yolo", ...options, ...more });
  const say = (id: string, ...events: Record<string, unknown>[]) => {
    for (const e of events) store.handleEvent({ chatId: id, ...e } as ChatEvent);
    store.flush();
  };
  const hitLimit = (id: string) => say(id, { type: "turn_start" }, { type: "text_delta", text: LIMIT }, { type: "error", message: LIMIT }, { type: "turn_end", sessionId: "s", interrupted: false });
  const answer = (id: string, text = "Gotowe") => say(id, { type: "turn_start" }, { type: "text_delta", text }, { type: "turn_end", sessionId: "s", interrupted: false });
  return { store, open, say, hitLimit, answer, starts, spent, resolveAuto, limited, backend, wait: (ms: number) => { now += ms; } };
}
const started = (starts: string[], n: number) => vi.waitFor(() => expect(starts).toHaveLength(n));
const settled = (store: ChatStore, id: string) => vi.waitFor(() => expect(store.get(id)!.chat.busy).toBe(false));

describe("Auto after a limit", () => {
  it("goes on to the next free account and then to the next agent", async () => {
    const d = desk([MAIN, SECOND, AGY], { autoModel: true });
    const id = d.open("c");
    await d.store.send(id, "zapisz rutynę");
    d.hitLimit(id);
    await started(d.starts, 2);
    d.hitLimit(id);
    await started(d.starts, 3);
    d.answer(id);
    expect(d.starts).toEqual(["claude/claude-default/sonnet", "claude/firma2/sonnet", "agy/agy-default/gemini-4-neon"]);
    expect(d.store.get(id)!.chat.error).toBeNull();
  });

  it("takes an account again once its limit is back, in the same conversation and without a restart", async () => {
    const d = desk([MAIN, AGY], { autoModel: true });
    const id = d.open("c");
    await d.store.send(id, "pierwsze");
    d.spent.add("claude-default");
    d.hitLimit(id);
    await started(d.starts, 2);
    d.answer(id);

    d.wait(60 * MINUTE);
    await d.store.send(id, "drugie");
    d.answer(id);
    expect(d.starts, "the limit still holds: nothing is moved").toHaveLength(2);

    d.spent.clear();
    await d.store.send(id, "trzecie");
    expect(d.starts.at(-1)).toBe("claude/claude-default/sonnet");
    expect(vi.mocked(d.backend.send).mock.calls.at(-1)![1], "the new agent hears what was said").toContain("Assistant: Gotowe");
  });

  it("does not ask an account that has just refused", async () => {
    const d = desk([MAIN, AGY], { autoModel: true });
    const id = d.open("c");
    await d.store.send(id, "pierwsze");
    d.hitLimit(id); // the core has not heard of the limit
    await started(d.starts, 2);
    d.answer(id);
    d.wait(4 * MINUTE);
    await d.store.send(id, "drugie");
    expect(d.starts).toHaveLength(2);
    d.answer(id);
    d.wait(MINUTE); // from now on only the core decides, which has asked the account by then
    await d.store.send(id, "trzecie");
    expect(d.starts.at(-1)).toBe("claude/claude-default/sonnet");
  });

  it("leaves an account out from its refusal, not from the last time somebody asked", async () => {
    const d = desk([MAIN, AGY], { autoModel: true });
    const [a, b, c] = ["a", "b", "c"].map((id) => d.open(id));
    await d.store.send(b, "pierwsze");
    d.answer(b);
    await d.store.send(a, "pierwsze");
    d.hitLimit(a);
    await started(d.starts, 3);
    d.wait(4 * MINUTE);
    await d.store.send(b, "drugie"); // moved away because of the refusal in `a`
    expect(d.starts.at(-1)).toMatch(/^agy/);
    d.wait(2 * MINUTE);
    await d.store.send(c, "pierwsze");
    expect(d.starts.at(-1)).toMatch(/^claude/);
  });

  it("does not shut out the second account of an agent because another conversation used up the first", async () => {
    const d = desk([MAIN, SECOND, AGY], { autoFailover: true, modelIdx: 0 });
    for (const id of ["bot:a", "bot:b"]) {
      d.open(id);
      await d.store.send(id, "zadzwoń do mnie");
      const before = d.starts.length;
      d.hitLimit(id);
      await started(d.starts, before + 1);
      expect(d.starts.at(-1), id).toBe("claude/firma2/sonnet");
      d.answer(id);
    }
  });
});

describe("a choice of the person", () => {
  const manual = { autoFailover: true, modelIdx: 0, selectedModel: { agent: "claude" as const, id: "opus", name: "Opus 5.6", efforts: ["low"], effort: "low" } };

  it("comes back to a bot when its limit is back", async () => {
    const d = desk([MAIN, AGY], manual);
    const id = d.open("bot:a", { account: "claude-default" });
    await d.store.send(id, "pierwsze");
    d.spent.add("claude-default");
    d.hitLimit(id);
    await started(d.starts, 2);
    d.answer(id);
    d.wait(60 * MINUTE);
    d.spent.clear();
    await d.store.send(id, "drugie");
    expect(d.starts).toEqual(["claude/claude-default/opus", "agy/agy-default/gemini-4-neon", "claude/claude-default/opus"]);
    expect(d.store.get(id)!.meta).toMatchObject({ selectedModel: { id: "opus" }, account: "claude-default", autoDecision: undefined });
  });

  it("keeps its session when the limit stopped it halfway and it was never moved", async () => {
    const d = desk([MAIN, AGY], manual);
    const id = d.open("bot:a", { account: "claude-default" });
    await d.store.send(id, "popraw testy");
    d.say(id, { type: "turn_start" }, { type: "tool_call", id: "t1", name: "Bash", summary: "ls" }, { type: "error", message: LIMIT }, { type: "turn_end", sessionId: "praca", interrupted: false });
    d.wait(60 * MINUTE);
    await d.store.send(id, "dalej");
    expect(d.store.get(id)!.chat.sessionId).toBe("praca");
    expect(d.starts).toHaveLength(1);
    expect(d.backend.close).not.toHaveBeenCalled();
  });

  it("made after the switch stays, also when the limit is back", async () => {
    const d = desk([MAIN, AGY], manual);
    const id = d.open("bot:a", { account: "claude-default" });
    await d.store.send(id, "pierwsze");
    d.hitLimit(id);
    await started(d.starts, 2);
    d.answer(id);
    await d.store.configure(id, { selectedModel: { agent: "gemini", program: "agy", id: "carbon", name: "Gemini Carbon", efforts: [], effort: null }, autoModel: false });
    d.wait(60 * MINUTE);
    await d.store.send(id, "drugie");
    expect(d.starts.at(-1)).toBe("agy/agy-default/carbon");
    expect(d.store.get(id)!.meta.selectedModel!.id).toBe("carbon");
  });

  it("is not replaced at a limit when nothing is set to switch", async () => {
    const d = desk([MAIN, SECOND, AGY], { modelIdx: 0 });
    const id = d.open("c");
    await d.store.send(id, "pierwsze");
    d.hitLimit(id);
    await Promise.resolve();
    expect(d.resolveAuto).not.toHaveBeenCalled();
    expect(d.starts).toHaveLength(1);
  });
});

describe("Auto that cannot switch", () => {
  it("says why and what to do when nobody is free", async () => {
    const d = desk([MAIN], { autoModel: true });
    const id = d.open("c");
    await d.store.send(id, "zadzwoń do mnie");
    d.hitLimit(id);
    await settled(d.store, id);
    const { error, turns } = d.store.get(id)!.chat;
    expect(error).toMatch(/^Auto nie ma teraz wolnego modelu\. /);
    expect(error).toContain("limit 5h wyczerpany do 23.12 18:00");
    expect(error).toContain("Wybierz model ręcznie albo wyślij wiadomość jeszcze raz");
    expect(error).not.toMatch(/Error:|Auto: /);
    expect(turns.at(-1)).toMatchObject({ role: "user", text: "zadzwoń do mnie" });
  });

  it("says that work already begun is not repeated, and the next message goes elsewhere", async () => {
    const d = desk([MAIN, AGY], { autoModel: true });
    const id = d.open("c");
    await d.store.send(id, "popraw testy");
    d.say(id, { type: "turn_start" }, { type: "tool_call", id: "t1", name: "Bash", summary: "ls" }, { type: "error", message: LIMIT }, { type: "turn_end", sessionId: "s", interrupted: false });
    const last = d.store.get(id)!.chat.turns.at(-1)!;
    expect(last.role === "agent" && last.error).toContain(LIMIT);
    expect(last.role === "agent" && last.error).toContain("Napisz „dalej”");
    expect(d.starts).toHaveLength(1);
    await d.store.send(id, "dalej");
    expect(d.starts.at(-1)).toBe("agy/agy-default/gemini-4-neon");
  });

  it("says so when one account after another refuses", async () => {
    const many = Array.from({ length: 7 }, (_, i): Place => ({ agent: "claude", accountId: `k${i}`, model: "sonnet" }));
    const d = desk(many, { autoModel: true });
    const id = d.open("c");
    await d.store.send(id, "cześć");
    for (let n = 1; n <= 4; n++) { d.hitLimit(id); await started(d.starts, n + 1); }
    d.hitLimit(id);
    const last = d.store.get(id)!.chat.turns.at(-1)!;
    expect(d.starts).toHaveLength(5);
    expect(last.role === "agent" && last.error).toContain("Wybierz model ręcznie");
  });
});
