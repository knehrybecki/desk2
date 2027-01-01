import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bot, ChatEvent } from "@desk2/protocol";
import { ChatStore, IDLE_HIBERNATE_MS, type ChatBackend } from "./chatStore";
import { KeptChats } from "./keptChats";
import { keepBotThreads, markSavedBotSwitched, openBotThread } from "./botThread";
import { buildCarryOverNote, contextBudgetChars, DEFAULT_HANDOFF_CHARS, readConversationAccess } from "./chatHandoff";
import { TeamChannel } from "./teamChannel";
import { addRejectedIdea, clearRejectedIdeasCache } from "./rejectedIdeas";
import { api } from "./api";
import { setAcpAgents } from "./tileChat";

const GEMINI = { agent: "gemini" as const, program: "gemini", id: "gemini-3-pro", name: "Gemini", efforts: [], effort: null };
const AGY = { agent: "gemini" as const, program: "agy", id: "gemini-4-neon", name: "Gemini Neon", efforts: ["high"], effort: "high" };
const MISTRAL = { agent: "mistral-vibe" as const, id: "devstral", name: "Devstral", efforts: [], effort: null };
const CLAUDE = { agent: "claude" as const, id: "opus", name: "Opus 5.6", efforts: ["low", "medium", "high", "max"], effort: "high" };
const CODEX = { agent: "codex" as const, id: "gpt-6.3-astra", name: "GPT-6.3-Astra", efforts: ["low", "medium", "high", "xhigh"], effort: "high" };

const memory = () => {
  const data = new Map<string, string>();
  return {
    data,
    get length() { return data.size; },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    removeItem: (k: string) => void data.delete(k),
    setItem: (k: string, v: string) => void data.set(k, v),
  };
};

const mkBackend = () => {
  const starts: unknown[][] = [];
  const sent: { id: string; text: string; attachments: unknown[] }[] = [];
  const b: ChatBackend = {
    start: vi.fn(async (...args: unknown[]) => { starts.push(args); }),
    send: vi.fn(async (id: string, text: string, attachments: unknown[]) => { sent.push({ id, text, attachments }); }),
    interrupt: vi.fn(async () => {}),
    answer: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  return { b, starts, sent };
};

const ev = (chatId: string, event: object): ChatEvent => ({ chatId, ...event } as ChatEvent);

const finishTurn = (store: ChatStore, id: string, answer: string, sessionId: string | null, extras: object[] = []) => {
  store.handleEvent(ev(id, { type: "turn_start" }));
  for (const e of extras) store.handleEvent(ev(id, e));
  store.handleEvent(ev(id, { type: "text_delta", text: answer }));
  store.handleEvent(ev(id, { type: "turn_end", sessionId, interrupted: false }));
  store.flush();
};

const allTurnText = (store: ChatStore, id: string) =>
  store.get(id)!.chat.turns.map((t) => (t.role === "user" ? t.text : t.role === "shell" ? t.command : t.blocks.map((b) => (b.kind === "text" ? b.text : "")).join(""))).join("\n");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearRejectedIdeasCache();
});

describe("chat keeps the full conversation across agent, account, and folder switches", () => {
  it("carries the prior conversation from Gemini to Mistral and back to Gemini without resurrecting stale sessions or showing a false lost-session banner", async () => {
    const { b, starts, sent } = mkBackend();
    b.known = vi.fn(async (_id, agent) => (agent === "gemini" ? "gem-sess-1" : null));
    const store = new ChatStore(b, () => 1000);
    const id = store.create({ cwd: "/proj", projectPath: "/proj", projectName: "proj", selectedModel: GEMINI, perm: "ask" });

    await store.send(id, "Sprawdź plik README.md", ["/proj/docs/spec.md"]);
    finishTurn(store, id, "Przeczytałem README i poprawiłem konfigurację.", "gem-sess-1", [
      { type: "tool_call", id: "t1", name: "edit_file", input: JSON.stringify({ path: "/proj/config.ts" }) },
      { type: "tool_result", id: "t1", ok: true, output: "ok" },
      { type: "tool_call", id: "t2", name: "run_command", input: JSON.stringify({ command: "pnpm test" }) },
      { type: "tool_result", id: "t2", ok: true, output: "pass" },
    ]);

    // Switch Gemini -> Mistral
    expect(store.configure(id, { selectedModel: MISTRAL })).toBe(true);
    await store.send(id, "Teraz dopisz testy");

    expect(starts.at(-1)![1]).toBe("mistral-vibe");
    expect(starts.at(-1)![6]).toBeNull();
    const toMistral = sent.at(-1)!.text;
    expect(toMistral).toContain("Sprawdź plik README.md");
    expect(toMistral).toContain("/proj/docs/spec.md");
    expect(toMistral).toContain("Przeczytałem README i poprawiłem konfigurację.");
    expect(toMistral).toContain("/proj/config.ts");
    expect(toMistral).toContain("pnpm test");
    expect(toMistral).toContain("<earlier-conversation>");
    expect(toMistral).not.toContain("Context of the forked conversation");
    expect(allTurnText(store, id)).not.toContain("nie mógł wznowić");

    finishTurn(store, id, "Dopisałem testy jednostkowe.", "mistral-sess-1");

    // Switch back Mistral -> Gemini: must NOT resurrect old gem-sess-1 and must include Mistral's reply
    expect(store.configure(id, { selectedModel: GEMINI })).toBe(true);
    await store.send(id, "Podsumuj wszystko");

    expect(starts.at(-1)![1]).toBe("gemini");
    expect(starts.at(-1)![6]).toBeNull();
    const backToGemini = sent.at(-1)!.text;
    expect(backToGemini).toContain("Sprawdź plik README.md");
    expect(backToGemini).toContain("Dopisałem testy jednostkowe.");
    expect(allTurnText(store, id)).not.toContain("nie mógł wznowić");
  });

  it("never lets findSession resurrect a stale pre-switch session even on legacy persisted chats without carryOver flag", async () => {
    const { b, starts, sent } = mkBackend();
    b.known = vi.fn(async (_id, agent) => (agent === "claude" ? "old-claude-session" : null));
    const store = new ChatStore(b, () => 1000);

    // Seed a chat whose last stamped agent turn was Mistral, but current meta is Claude with sessionId: null
    const id = store.create({ id: "legacy-1", cwd: "/proj", projectPath: "/proj", projectName: "proj", selectedModel: CLAUDE });
    const meta = store.get(id)!.meta;
    store.seed(meta, {
      ...store.get(id)!.chat,
      sessionId: null,
      turns: [
        { id: "u1", role: "user", text: "Pytanie 1", attachments: [], at: 10 },
        { id: "a1", role: "agent", at: 11, endedAt: 12, running: false, interrupted: false, error: null, agent: "claude", model: "Opus 5.6", blocks: [{ kind: "text", text: "Odpowiedź Claude." }] },
        { id: "u2", role: "user", text: "Pytanie 2", attachments: [], at: 20 },
        { id: "a2", role: "agent", at: 21, endedAt: 22, running: false, interrupted: false, error: null, agent: "mistral-vibe", model: "Devstral", blocks: [{ kind: "text", text: "Odpowiedź Mistral w międzyczasie." }] },
      ],
    });

    await store.send(id, "Kontynuuj na Claude");
    expect(b.known).not.toHaveBeenCalled();
    expect(starts.at(-1)![6]).toBeNull();
    expect(sent.at(-1)!.text).toContain("Odpowiedź Mistral w międzyczasie.");
  });

  it("carries conversation and re-injects rejected ideas on Codex account, Antigravity account, and folder switches", async () => {
    const storage = memory();
    vi.stubGlobal("window", { localStorage: storage });
    vi.stubGlobal("localStorage", storage);
    const { b, sent } = mkBackend();
    const store = new ChatStore(b, () => 1000);
    addRejectedIdea("/proj", "task", "Migracja", "Nie usuwaj tabeli historii");

    // Codex account switch
    const codexId = store.create({ cwd: "/proj", projectPath: "/proj", projectName: "proj", selectedModel: CODEX, account: "codex-default" });
    await store.send(codexId, "Zacznij refaktor");
    finishTurn(store, codexId, "Zrobiłem krok 1.", "codex-s1");

    expect(store.configure(codexId, { account: "codex-work" })).toBe(true);
    await store.send(codexId, "Zrób krok 2");
    const toCodex2 = sent.at(-1)!.text;
    expect(toCodex2).toContain("Zacznij refaktor");
    expect(toCodex2).toContain("Zrobiłem krok 1.");
    expect(toCodex2).toContain("Nie usuwaj tabeli historii");
    expect(allTurnText(store, codexId)).not.toContain("nie mógł wznowić");

    // Antigravity account switch
    const agyId = store.create({ cwd: "/proj", projectPath: "/proj", projectName: "proj", selectedModel: AGY, account: "gemini-default" });
    await store.send(agyId, "Zaplanuj ekran");
    finishTurn(store, agyId, "Plan ekranu gotowy.", "agy-s1");

    expect(store.configure(agyId, { account: "agy-default" })).toBe(true);
    await store.send(agyId, "Rozbuduj sekcję 2");
    const toAgy2 = sent.at(-1)!.text;
    expect(toAgy2).toContain("Zaplanuj ekran");
    expect(toAgy2).toContain("Plan ekranu gotowy.");
    expect(allTurnText(store, agyId)).not.toContain("nie mógł wznowić");

    // Folder / project switch
    const folderId = store.create({ cwd: "/proj", projectPath: "/proj", projectName: "proj", selectedModel: CLAUDE });
    await store.send(folderId, "Analiza API");
    finishTurn(store, folderId, "Endpoint /v2 jest gotowy.", "cl-s1");

    expect(store.configure(folderId, { cwd: "/other-proj", projectPath: "/other-proj", projectName: "other" })).toBe(true);
    await store.send(folderId, "Podłącz klienta do tego API");
    const toOtherFolder = sent.at(-1)!.text;
    expect(toOtherFolder).toContain("Analiza API");
    expect(toOtherFolder).toContain("Endpoint /v2 jest gotowy.");
    expect(allTurnText(store, folderId)).not.toContain("nie mógł wznowić");
  });

  it("carries conversation after switching mid-response, after multiple switches without messages, and after idle hibernation", async () => {
    let now = 1000;
    const { b, starts, sent } = mkBackend();
    const store = new ChatStore(b, () => now);
    const id = store.create({ cwd: "/proj", projectPath: "/proj", projectName: "proj", selectedModel: CLAUDE });

    // 1. Switch mid-response
    await store.send(id, "Pierwsze zadanie");
    store.handleEvent(ev(id, { type: "turn_start" }));
    store.flush();
    expect(await store.configure(id, { selectedModel: CODEX })).toBe(true);
    expect(store.waits(id)).toBe(true);
    store.handleEvent(ev(id, { type: "text_delta", text: "Skończyłem pierwsze zadanie." }));
    store.handleEvent(ev(id, { type: "turn_end", sessionId: "cl-1", interrupted: false }));
    store.flush();
    expect(store.waits(id)).toBe(false);

    // 2. Multiple switches without sending a message (Codex -> Gemini -> Mistral)
    expect(store.configure(id, { selectedModel: GEMINI })).toBe(true);
    expect(store.configure(id, { selectedModel: MISTRAL })).toBe(true);

    // 3. Idle time passes (hibernation sweep)
    now += IDLE_HIBERNATE_MS + 5_000;
    store.hibernateIdle();

    await store.send(id, "Idziemy dalej");
    expect(starts.at(-1)![1]).toBe("mistral-vibe");
    expect(sent.at(-1)!.text).toContain("Pierwsze zadanie");
    expect(sent.at(-1)!.text).toContain("Skończyłem pierwsze zadanie.");
    expect(allTurnText(store, id)).not.toContain("nie mógł wznowić");
  });

  it("recovers seamlessly with prior context when an ACP agent without session/resume or session/load is hibernated", async () => {
    let now = 1000;
    const { b, starts, sent } = mkBackend();
    const store = new ChatStore(b, () => now);
    const id = store.create({ cwd: "/proj", projectPath: "/proj", projectName: "proj", selectedModel: MISTRAL, perm: "ask" });

    await store.send(id, "Przygotuj szkic");
    finishTurn(store, id, "Szkic jest gotowy.", "vibe-sess-1");

    // Hibernate after 10 minutes
    now += IDLE_HIBERNATE_MS + 1000;
    expect(store.hibernateIdle()).toEqual([id]);
    expect(store.get(id)!.meta.started).toBe(false);

    // Next send tries to resume vibe-sess-1, backend fails with ACP no-resume error
    await store.send(id, "Rozwiń punkt 3");
    expect(starts.at(-1)![6]).toBe("vibe-sess-1");
    store.handleEvent(ev(id, { type: "turn_start" }));
    store.handleEvent(ev(id, { type: "error", message: "This agent cannot resume an ACP session" }));
    store.handleEvent(ev(id, { type: "turn_end", sessionId: "vibe-sess-1", interrupted: false }));
    store.flush();
    await new Promise((r) => setTimeout(r, 0));

    // Must retry automatically with resume: null and carry prior conversation without error banner
    expect(starts.at(-1)![6]).toBeNull();
    expect(sent.at(-1)!.text).toContain("Przygotuj szkic");
    expect(sent.at(-1)!.text).toContain("Szkic jest gotowy.");
    expect(sent.at(-1)!.text).toContain("Rozwiń punkt 3");
    expect(allTurnText(store, id)).not.toContain("nie mógł wznowić");
    expect(store.get(id)!.chat.error).toBeNull();
  });

  it("preserves silent carryover across Desk restart in KeptChats (Rozmowy & Sesje tiles) and keepBotThreads without false lost-session notice", async () => {
    const storage = memory();
    vi.stubGlobal("localStorage", storage);

    // 1. Rozmowy (KeptChats)
    const first = mkBackend();
    const s1 = new ChatStore(first.b, () => 1000);
    const k1 = new KeptChats(s1, storage);
    k1.connect();
    const id = s1.create({ id: "talk-1", cwd: "/proj", projectPath: "/proj", projectName: "proj", selectedModel: GEMINI, perm: "ask" });
    await s1.send(id, "Rozmowa początkowa");
    finishTurn(s1, id, "Odpowiedź Gemini.", "gem-1");
    s1.configure(id, { selectedModel: MISTRAL });

    // Also Sesje tile chat (seschat:p-1)
    const tileId = s1.create({ id: "seschat:p-1", tile: "p-1", mirror: false, cwd: "/proj", projectPath: "/proj", projectName: "proj", selectedModel: CLAUDE, perm: "yolo" });
    await s1.send(tileId, "Zadanie w kafelku");
    finishTurn(s1, tileId, "Zrobione w kafelku.", "tile-cl-1");
    s1.configure(tileId, { selectedModel: CODEX });

    // Desk restarts before next message
    const second = mkBackend();
    second.b.known = vi.fn(async () => "stale-session");
    const s2 = new ChatStore(second.b, () => 2000);
    const k2 = new KeptChats(s2, storage);
    k2.connect();

    await s2.send(id, "Kontynuuj po restarcie");
    expect(second.b.known).not.toHaveBeenCalled();
    expect(second.starts.at(-1)![6]).toBeNull();
    expect(second.sent.at(-1)!.text).toContain("Rozmowa początkowa");
    expect(second.sent.at(-1)!.text).toContain("Odpowiedź Gemini.");
    expect(allTurnText(s2, id)).not.toContain("nie mógł wznowić");

    expect(k2.open(tileId)).toBe(true);
    await s2.send(tileId, "Dalej w kafelku");
    expect(second.starts.at(-1)![6]).toBeNull();
    expect(second.sent.at(-1)!.text).toContain("Zadanie w kafelku");
    expect(second.sent.at(-1)!.text).toContain("Zrobione w kafelku.");
    expect(allTurnText(s2, tileId)).not.toContain("nie mógł wznowić");

    // 2. Bots (keepBotThreads)
    const bot = {
      id: "bot-alpha", createdMs: 1, name: "Alpha", avatar: "bot-blob-teal", prompt: "Pomagaj", host: "local",
      agent: "claude", model: "opus", effort: "low", accountId: "claude-default", tokenBudget: 0, autoFailover: true,
      projectPath: "/proj", triggers: [], permissions: { mode: "yolo", allowedTools: [] }, replies: [], paused: false,
    } as unknown as Bot;
    const world = { bots: [bot], projects: [], cleanDir: "/clean", home: "/home" };
    const b1 = mkBackend();
    const bs1 = new ChatStore(b1.b, () => 1000);
    keepBotThreads(bs1);
    openBotThread(bs1, bot, "[Bot Alpha]", "/work", world);
    await bs1.send("bot:bot-alpha", "Raport dzienny");
    finishTurn(bs1, "bot:bot-alpha", "Raport gotowy.", "cl-bot-1");
    bs1.configure("bot:bot-alpha", { selectedModel: CODEX, account: undefined });

    // Restart Desk with bot now configured on Codex
    const b2 = mkBackend();
    const bs2 = new ChatStore(b2.b, () => 2000);
    keepBotThreads(bs2);
    openBotThread(bs2, { ...bot, agent: "codex", model: "gpt-6.3-astra", accountId: "" } as Bot, "[Bot Alpha]", "/work", world);
    await bs2.send("bot:bot-alpha", "Wyślij skrót");
    expect(b2.starts.at(-1)![6]).toBeNull();
    expect(b2.sent.at(-1)!.text).toContain("Raport dzienny");
    expect(b2.sent.at(-1)!.text).toContain("Raport gotowy.");
    expect(allTurnText(bs2, "bot:bot-alpha")).not.toContain("nie mógł wznowić");

    // 3. Bot edited while its chat was closed in store -> still carries over silently when opened
    finishTurn(bs2, "bot:bot-alpha", "Skrót wysłany.", "codex-bot-2");
    markSavedBotSwitched("bot-alpha", { cwd: "/other-proj", owner: { agent: "claude", account: "claude-default" } });
    const b3 = mkBackend();
    const bs3 = new ChatStore(b3.b, () => 3000);
    openBotThread(bs3, { ...bot, projectPath: "/other-proj" } as Bot, "[Bot Alpha]", "/work", world);
    await bs3.send("bot:bot-alpha", "Nowy folder");
    expect(b3.starts.at(-1)![6]).toBeNull();
    expect(b3.sent.at(-1)!.text).toContain("Skrót wysłany.");
    expect(allTurnText(bs3, "bot:bot-alpha")).not.toContain("nie mógł wznowić");
  });

  it("carries over team channel bot threads and updates projectPath when a bot's agent or project changes", async () => {
    vi.spyOn(api, "automationsMemory").mockResolvedValue("");
    vi.spyOn(api, "automationsWorkspace").mockResolvedValue("/work");
    const { b, sent } = mkBackend();
    const store = new ChatStore(b, () => 1000);
    const team = new TeamChannel(store);
    team.connect();

    const bot1 = {
      id: "bot-t1", createdMs: 1, name: "Analityk", avatar: "bot-blob-teal", prompt: "Analizuj", host: "local",
      agent: "claude", model: "opus", effort: "low", accountId: "claude-default", tokenBudget: 0, autoFailover: true,
      projectPath: "/proj-a", triggers: [], permissions: { mode: "yolo", allowedTools: [] }, replies: [], paused: false,
    } as unknown as Bot;
    const world1 = { bots: [bot1], projects: [{ path: "/proj-a", name: "ProjA" } as never], cleanDir: "/clean", home: "/home" };

    await team.send("Sprawdź metryki", [bot1], world1);
    finishTurn(store, "bot-team:bot-t1", "Metryki sprawdzone.", "cl-team-1", [
      { type: "tool_call", id: "t1", name: "run_command", input: JSON.stringify({ command: "git status" }) },
      { type: "tool_result", id: "t1", ok: true, output: "clean" },
    ]);

    const bot2 = { ...bot1, agent: "codex", model: "gpt-6.3-astra", accountId: "", projectPath: "/proj-b" } as unknown as Bot;
    const world2 = { bots: [bot2], projects: [{ path: "/proj-b", name: "ProjB" } as never], cleanDir: "/clean", home: "/home" };
    await team.send("Co dalej?", [bot2], world2);

    expect(store.get("bot-team:bot-t1")!.meta).toMatchObject({ cwd: "/proj-b", projectPath: "/proj-b", projectName: "ProjB" });
    expect(sent.at(-1)!.text).toContain("Metryki sprawdzone.");
    expect(sent.at(-1)!.text).toContain("git status");
    expect(allTurnText(store, "bot-team:bot-t1")).not.toContain("nie mógł wznowić");
  });

  it("never silently truncates long conversations: keeps beginning and end, scales budget to model window, and mentions read_conversation only when available", async () => {
    const { b, sent } = mkBackend();
    const store = new ChatStore(b, () => 1000);
    const id = store.create({ id: "long-1", cwd: "/proj", projectPath: "/proj", projectName: "proj", selectedModel: GEMINI, perm: "ask" });

    await store.send(id, "POCZATEK_ZADANIA: cel projektu X");
    finishTurn(store, id, "Zrozumiałem cel projektu X.", "gem-1");
    for (let i = 0; i < 20; i++) {
      await store.send(id, `Środkowy krok ${i}: ` + "M".repeat(8_000));
      finishTurn(store, id, `Wynik kroku ${i}: ` + "R".repeat(8_000), "gem-1");
    }
    await store.send(id, "KONIEC_ROZMOWY: ostatnia decyzja Y");
    finishTurn(store, id, "Zapisano decyzję Y.", "gem-1");

    // Switch to unknown-window model (60k fallback) with tools enabled (perm: "ask") -> has read_conversation
    store.configure(id, { selectedModel: { agent: "claude", id: "unknown-small-model", name: "Unknown", efforts: [], effort: null } });
    await store.send(id, "Co teraz?");
    const payload = sent.at(-1)!.text;
    expect(payload).toContain("POCZATEK_ZADANIA: cel projektu X");
    expect(payload).toContain("KONIEC_ROZMOWY: ostatnia decyzja Y");
    expect(payload).toContain("Zapisano decyzję Y.");
    expect(payload).toMatch(/middle.*shortened/i);
    expect(payload).toContain("read_conversation");
    expect(payload).toContain("talk:long-1");

    // Read-only thread has NO Desk MCP -> must NOT mention read_conversation
    const roId = store.create({ id: "long-ro", cwd: "/proj", projectPath: "/proj", projectName: "proj", selectedModel: GEMINI, perm: "read" });
    await store.send(roId, "START_RO");
    finishTurn(store, roId, "OK_RO", "gem-ro");
    for (let i = 0; i < 12; i++) {
      await store.send(roId, `Mid ${i}: ` + "A".repeat(8_000));
      finishTurn(store, roId, `Ans ${i}: ` + "B".repeat(8_000), "gem-ro");
    }
    store.configure(roId, { selectedModel: { agent: "claude", id: "unknown-small-model", name: "Unknown", efforts: [], effort: null } });
    await store.send(roId, "Podsumuj RO");
    const roPayload = sent.at(-1)!.text;
    expect(roPayload).toContain("START_RO");
    expect(roPayload).not.toContain("read_conversation");

    // Context budget adapts to known model windows (e.g. 200k vs unknown 60k)
    const meta = store.get(id)!.meta;
    expect(contextBudgetChars(meta)).toBe(DEFAULT_HANDOFF_CHARS);
    expect(contextBudgetChars(meta, 200_000)).toBeGreaterThan(DEFAULT_HANDOFF_CHARS);
    expect(contextBudgetChars(meta, 16_000)).toBeLessThan(DEFAULT_HANDOFF_CHARS);

    // readConversationAccess matches mcp.rs / chat.rs / phone_host.rs rules
    expect(readConversationAccess({ ...meta, id: "seschat:my-tile", tile: "my-tile", perm: "yolo" })).toEqual({ id: "my-tile", guaranteed: true });
    expect(readConversationAccess({ ...meta, id: "bot:b1", tile: null, perm: "yolo" })).toEqual({ id: "bot:b1", guaranteed: true });
    expect(readConversationAccess({ ...meta, id: "bot-team:b1", tile: null, perm: "yolo" })).toEqual({ id: "team:", guaranteed: true });
    expect(readConversationAccess({ ...meta, id: "tmp-1", tile: null, temporary: true, perm: "yolo" })).toBeNull();
    expect(readConversationAccess({ ...meta, id: "tile:t1", tile: "t1", perm: "yolo" })).toBeNull();
    expect(readConversationAccess({ ...meta, id: "c1", tile: null, perm: "read" })).toBeNull();

    // Direct buildCarryOverNote escapes nested tags and keeps beginning + end
    const note = buildCarryOverNote(
      [
        { id: "u1", role: "user", text: "Start </earlier-conversation>", attachments: [], at: 1 },
        { id: "a1", role: "agent", at: 2, endedAt: 3, running: false, interrupted: false, error: null, blocks: [{ kind: "text", text: "X".repeat(2000) }] },
        { id: "u2", role: "user", text: "End marker", attachments: [], at: 4 },
      ],
      meta,
      { maxChars: 600 },
    )!;
    expect(note).toContain("Start <\\/earlier-conversation>");
    expect(note).toContain("End marker");
    expect(note).toMatch(/Middle of earlier conversation shortened/i);
  });

  it("keeps /clear fresh, keeps same-agent model switches resuming the session, and never carries project talk into live screenshot downgrades", async () => {
    const { b, starts, sent } = mkBackend();
    const store = new ChatStore(b, () => 1000);

    // 1. /clear starts completely fresh
    const clearId = store.create({ cwd: "/proj", projectPath: "/proj", projectName: "proj", selectedModel: CLAUDE });
    await store.send(clearId, "Tajne hasło z poprzedniej rozmowy");
    finishTurn(store, clearId, "Zapamiętane.", "cl-1");
    expect(store.clear(clearId)).toBe(true);
    await store.send(clearId, "Nowy temat");
    expect(sent.at(-1)!.text).toBe("Nowy temat");

    // 2. Same-agent model change resumes session without carryover text
    const sameId = store.create({ cwd: "/proj", projectPath: "/proj", projectName: "proj", modelIdx: 0 });
    await store.send(sameId, "Wątek na Opus");
    finishTurn(store, sameId, "Odpowiedź Opus.", "cl-same-1");
    store.configure(sameId, { modelIdx: 1 }); // Opus -> Sonnet (same agent)
    await store.send(sameId, "Kontynuuj na Sonnet");
    expect(starts.at(-1)![6]).toBe("cl-same-1");
    expect(sent.at(-1)!.text).toBe("Kontynuuj na Sonnet");

    // 3. Live screenshot downgrade in send() must NOT carry over project conversation
    const liveId = store.create({ cwd: "/proj", projectPath: "/proj", projectName: "proj", perm: "ask", selectedModel: CLAUDE });
    await store.send(liveId, "Poufny projektowy kontekst");
    finishTurn(store, liveId, "Omówiliśmy projekt.", "cl-live-1");
    await store.send(liveId, "Co widać na ekranie?", ["/desk/live/live-0000123456789012.png"]);
    expect(starts.at(-1)![5]).toBe("read");
    expect(starts.at(-1)![2]).toBe("");
    expect(sent.at(-1)!.text).not.toContain("Poufny projektowy kontekst");
    expect(sent.at(-1)!.text).not.toContain("Omówiliśmy projekt.");
  });
});

describe("chat keeps the full conversation across model, effort, fast mode, and permission changes for every agent", () => {
  const GENERIC_ACP_IDS = ["mistral-vibe", "cursor", "cline", "copilot", "goose", "kimi", "kiro", "qwen-code", "hermes", "dsh"] as const;

  const AGENT_MATRIX = [
    {
      label: "claude",
      model1: { agent: "claude" as const, id: "opus", name: "Opus 5.6", efforts: ["low", "medium", "high", "max"], effort: "high" },
      model2: { agent: "claude" as const, id: "sonnet", name: "Sonnet 5.6", efforts: ["low", "medium", "high", "max"], effort: "high" },
      effort2: "low",
      perm1: "yolo" as const,
      perm2: "ask" as const,
      expectedAgent: "claude",
    },
    {
      label: "codex",
      model1: { agent: "codex" as const, id: "gpt-6.3-astra", name: "GPT-6.3-Astra", efforts: ["low", "medium", "high", "xhigh"], effort: "high" },
      model2: { agent: "codex" as const, id: "gpt-6.2-sol", name: "GPT-6.2-Sol", efforts: ["low", "medium", "high", "xhigh"], effort: "high" },
      effort2: "low",
      perm1: "yolo" as const,
      perm2: "read" as const,
      expectedAgent: "codex",
    },
    {
      label: "agy",
      model1: { agent: "gemini" as const, program: "agy", id: "gemini-4-neon", name: "Gemini Neon", efforts: ["low", "medium", "high"], effort: "high" },
      model2: { agent: "gemini" as const, program: "agy", id: "gemini-4-carbon", name: "Gemini Carbon", efforts: ["low", "medium", "high"], effort: "high" },
      effort2: "low",
      perm1: "yolo" as const,
      perm2: "ask" as const,
      expectedAgent: "gemini",
    },
    {
      label: "gemini",
      model1: { agent: "gemini" as const, program: "gemini", id: "gemini-3-pro", name: "Gemini Pro", efforts: [], effort: null },
      model2: { agent: "gemini" as const, program: "gemini", id: "gemini-3-flash", name: "Gemini Flash", efforts: [], effort: null },
      effort2: null,
      perm1: "ask" as const,
      perm2: "yolo" as const,
      expectedAgent: "gemini",
    },
    {
      label: "opencode",
      model1: { agent: "opencode" as const, id: "oc-model-a", name: "OpenCode A", efforts: ["low", "high"], effort: "high" },
      model2: { agent: "opencode" as const, id: "oc-model-b", name: "OpenCode B", efforts: ["low", "high"], effort: "high" },
      effort2: "low",
      perm1: "ask" as const,
      perm2: "yolo" as const,
      expectedAgent: "opencode",
    },
    ...GENERIC_ACP_IDS.map((acpId) => ({
      label: acpId,
      model1: { agent: acpId, id: `${acpId}-m1`, name: `${acpId} M1`, efforts: ["low", "high"], effort: "high" as string | null },
      model2: { agent: acpId, id: `${acpId}-m2`, name: `${acpId} M2`, efforts: ["low", "high"], effort: "high" as string | null },
      effort2: "low" as string | null,
      perm1: "ask" as const,
      perm2: "yolo" as const,
      expectedAgent: acpId,
    })),
  ];

  const registerAcp = () => setAcpAgents([
    { id: "opencode", acp: true, acpModes: true, installed: true },
    ...GENERIC_ACP_IDS.map((id) => ({ id, acp: true, acpModes: id === "mistral-vibe", installed: true })),
  ]);

  it.each(AGENT_MATRIX)(
    "$label: two turns, then model + effort + fastMode + permission changes resume the same session (also chained without messages and mid-response)",
    async ({ label, model1, model2, effort2, perm1, perm2, expectedAgent }) => {
      registerAcp();
      const { b, starts, sent } = mkBackend();
      const store = new ChatStore(b, () => 1000);
      const id = store.create({ cwd: "/proj", projectPath: "/proj", projectName: "proj", selectedModel: model1, perm: perm1 });

      // Turn 1 & Turn 2
      await store.send(id, `Tura 1 (${label})`);
      finishTurn(store, id, `Odpowiedź 1 (${label}).`, `${label}-sess-1`);
      await store.send(id, `Tura 2 (${label})`);
      finishTurn(store, id, `Odpowiedź 2 (${label}).`, `${label}-sess-1`);

      // Several changes in a row without sending a message: model -> effort -> fastMode -> perm
      expect(store.configure(id, { selectedModel: model2 })).toBe(true);
      expect(store.configure(id, { selectedModel: { ...model2, effort: effort2 }, fastMode: true })).toBe(true);
      expect(store.configure(id, { perm: perm2 })).toBe(true);
      expect(store.get(id)!.meta.started).toBe(false);
      expect(store.get(id)!.chat.sessionId).toBe(`${label}-sess-1`);

      // Turn 3 resumes the same session with the updated model, effort, fastMode, and perm
      await store.send(id, `Tura 3 (${label})`);
      const thirdStart = starts.at(-1)!;
      expect(thirdStart[1]).toBe(expectedAgent);
      expect(thirdStart[3]).toBe(model2.id);
      expect(thirdStart[5]).toBe(perm2);
      expect(thirdStart[6]).toBe(`${label}-sess-1`);
      expect(sent.at(-1)!.text).toContain("Tryb Fast");
      expect(sent.at(-1)!.text).toContain(`Tura 3 (${label})`);
      expect(allTurnText(store, id)).not.toContain("nie mógł wznowić");

      // Mid-response change (later/settle): switch model, effort, and perm while Turn 3 is running
      store.handleEvent(ev(id, { type: "turn_start" }));
      store.flush();
      expect(await store.configure(id, { selectedModel: model1, fastMode: false, perm: perm1 })).toBe(true);
      expect(store.waits(id)).toBe(true);
      store.handleEvent(ev(id, { type: "text_delta", text: `Odpowiedź 3 (${label}).` }));
      store.handleEvent(ev(id, { type: "turn_end", sessionId: `${label}-sess-1`, interrupted: false }));
      store.flush();
      expect(store.waits(id)).toBe(false);
      expect(store.get(id)!.meta.started).toBe(false);
      expect(store.get(id)!.chat.sessionId).toBe(`${label}-sess-1`);

      await store.send(id, `Tura 4 (${label})`);
      expect(starts.at(-1)![3]).toBe(model1.id);
      expect(starts.at(-1)![5]).toBe(perm1);
      expect(starts.at(-1)![6]).toBe(`${label}-sess-1`);
      expect(allTurnText(store, id)).not.toContain("nie mógł wznowić");
    },
  );

  it.each([
    { label: "mistral-vibe (ACP no resume/load)", model1: MISTRAL, model2: { ...MISTRAL, id: "devstral-small", name: "Devstral Small" }, error: "This agent cannot resume an ACP session" },
    { label: "opencode (ACP session not found)", model1: { agent: "opencode" as const, id: "oc-1", name: "OC 1", efforts: ["low", "high"], effort: "high" }, model2: { agent: "opencode" as const, id: "oc-2", name: "OC 2", efforts: ["low", "high"], effort: "low" }, error: "-32002: Session not found" },
    { label: "agy (ACP method not found on load)", model1: AGY, model2: { ...AGY, id: "gemini-4-carbon", effort: "low" }, error: "-32601: Method not found" },
    { label: "claude (session unavailable after settings restart)", model1: CLAUDE, model2: { ...CLAUDE, id: "sonnet", effort: "low" }, error: "No conversation found with session ID: cl-1" },
  ])(
    "$label: when the new process cannot resume after model/effort/perm change, it silently carries over the full conversation with no error",
    async ({ model1, model2, error }) => {
      registerAcp();
      const { b, starts, sent } = mkBackend();
      const store = new ChatStore(b, () => 1000);
      const id = store.create({ cwd: "/proj", projectPath: "/proj", projectName: "proj", selectedModel: model1, perm: "ask" });

      await store.send(id, "Pierwsza wiadomość", ["/proj/notes.md"]);
      finishTurn(store, id, "Pierwsza odpowiedź.", "sess-a", [
        { type: "tool_call", id: "t1", name: "edit_file", input: JSON.stringify({ path: "/proj/app.ts" }) },
        { type: "tool_result", id: "t1", ok: true, output: "ok" },
      ]);
      await store.send(id, "Druga wiadomość");
      finishTurn(store, id, "Druga odpowiedź.", "sess-a");

      // Change model, effort, fastMode, and perm
      expect(store.configure(id, { selectedModel: model2, fastMode: true, perm: "yolo" })).toBe(true);
      await store.send(id, "Trzecia wiadomość");
      expect(starts.at(-1)![6]).toBe("sess-a");

      // Simulate agent failing to resume before producing any output
      store.handleEvent(ev(id, { type: "turn_start" }));
      store.handleEvent(ev(id, { type: "error", message: error }));
      store.handleEvent(ev(id, { type: "turn_end", sessionId: "sess-a", interrupted: false }));
      store.flush();
      await new Promise((r) => setTimeout(r, 0));

      // Retried cleanly on a fresh session with the full prior conversation and zero error
      expect(starts.at(-1)![6]).toBeNull();
      const retryPayload = sent.at(-1)!.text;
      expect(retryPayload).toContain("<earlier-conversation>");
      expect(retryPayload).toContain("Pierwsza wiadomość");
      expect(retryPayload).toContain("/proj/notes.md");
      expect(retryPayload).toContain("/proj/app.ts");
      expect(retryPayload).toContain("Pierwsza odpowiedź.");
      expect(retryPayload).toContain("Druga wiadomość");
      expect(retryPayload).toContain("Druga odpowiedź.");
      expect(retryPayload).toContain("Trzecia wiadomość");
      expect(allTurnText(store, id)).not.toContain("nie mógł wznowić");
      expect(store.get(id)!.chat.error).toBeNull();
    },
  );

  it("carries over silently on same-agent model/effort/perm change when the previous process had no sessionId or ran in a fresh read-only dir", async () => {
    const { b, starts, sent } = mkBackend();
    const store = new ChatStore(b, () => 1000);

    // 1. Agent that never emitted a sessionId
    const noSid = store.create({ cwd: "/proj", projectPath: "/proj", projectName: "proj", selectedModel: MISTRAL, perm: "ask" });
    await store.send(noSid, "Bez sessionId 1");
    finishTurn(store, noSid, "Odpowiedź 1.", null);
    await store.send(noSid, "Bez sessionId 2");
    finishTurn(store, noSid, "Odpowiedź 2.", null);

    expect(store.configure(noSid, { selectedModel: { ...MISTRAL, id: "devstral-small" }, perm: "yolo" })).toBe(true);
    await store.send(noSid, "Bez sessionId 3");
    expect(starts.at(-1)![6]).toBeNull();
    expect(sent.at(-1)!.text).toContain("Bez sessionId 1");
    expect(sent.at(-1)!.text).toContain("Odpowiedź 2.");
    expect(allTurnText(store, noSid)).not.toContain("nie mógł wznowić");

    // 2. Unscoped clean read-only chat (fresh temp dir per process)
    const freshId = store.create({ cwd: "/clean", projectPath: null, projectName: "", selectedModel: CLAUDE, perm: "read" });
    expect(store.get(freshId)!.meta.cwd).toBe("");
    await store.send(freshId, "Pytanie w trybie odczytu");
    finishTurn(store, freshId, "Odpowiedź w trybie odczytu.", "temp-sess-1");

    expect(store.configure(freshId, { selectedModel: { ...CLAUDE, id: "sonnet", effort: "low" } })).toBe(true);
    await store.send(freshId, "Dalsze pytanie");
    expect(starts.at(-1)![6]).toBeNull();
    expect(sent.at(-1)!.text).toContain("Pytanie w trybie odczytu");
    expect(sent.at(-1)!.text).toContain("Odpowiedź w trybie odczytu.");
    expect(allTurnText(store, freshId)).not.toContain("nie mógł wznowić");
  });
});
