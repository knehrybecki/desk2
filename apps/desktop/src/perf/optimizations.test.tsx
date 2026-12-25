// @vitest-environment happy-dom
/**
 * Unit tests verifying every ChatUI & Terminal optimization:
 * 1. RichMarkdown block splitting & memoized streaming + conditional KaTeX/hljs
 * 2. ChatStore per-thread subscriptions (zero wakeups from unrelated background threads)
 * 3. ChatStore idle process hibernation & transparent --resume on next send
 * 4. ChatPane turn windowing (INITIAL_VISIBLE_TURNS + "show older" expansion)
 * 5. TerminalSurface hidden fallback byte cap
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Artifact, ChatEvent } from "@desk2/protocol";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Component, INITIAL_VISIBLE_TURNS, type ChatPaneProps } from "@/components/chat/chat.logic";
import { RichMarkdown, splitMarkdownBlocks } from "@/components/chat/RichMarkdown";
import { BOT_AVATAR_SELECTOR } from "@/lib/botEyes";
import type { Block, Turn } from "@/lib/chatModel";
import { ChatStore, IDLE_HIBERNATE_MS, type ChatBackend } from "@/lib/chatStore";
import { TileViewChoices } from "@/lib/chatUi";
import { HIDDEN_FALLBACK_BYTES, TerminalSurface, type TerminalSink } from "@/lib/terminalSurface";
import { artifactsIn, artifactsOf } from "@/routes/artifacts/found";
import { draftsIn } from "@/routes/flow/drafts";

const ev = (chatId: string, e: Record<string, unknown>) => ({ chatId, ...e }) as ChatEvent;

function makeBackend() {
  const started: Array<{ id: string; resume: string | null }> = [];
  const closed: string[] = [];
  const sent: Array<{ id: string; text: string }> = [];
  const backend: ChatBackend = {
    start: vi.fn(async (id, _agent, _cwd, _model, _effort, _perm, resume) => {
      started.push({ id, resume });
      return null;
    }),
    send: vi.fn(async (id, text) => {
      sent.push({ id, text });
    }),
    interrupt: vi.fn(async () => {}),
    answer: vi.fn(async () => {}),
    close: vi.fn(async (id) => {
      closed.push(id);
    }),
  };
  return { backend, started, closed, sent };
}

describe("1. RichMarkdown block splitting & conditional plugins", () => {
  it("splits independent blocks while keeping fenced code, math blocks, and loose lists intact", () => {
    const md = [
      "# Heading",
      "",
      "Paragraph one.",
      "",
      "```ts",
      "const a = 1;",
      "",
      "const b = 2;",
      "```",
      "",
      "$$",
      "x = 1",
      "",
      "y = 2",
      "$$",
      "",
      "- item 1",
      "",
      "- item 2",
    ].join("\n");

    const blocks = splitMarkdownBlocks(md);
    expect(blocks).toHaveLength(5);
    expect(blocks[0]).toBe("# Heading");
    expect(blocks[1]).toBe("Paragraph one.");
    expect(blocks[2]).toContain("const a = 1;\n\nconst b = 2;");
    expect(blocks[3]).toContain("x = 1\n\ny = 2");
    expect(blocks[4]).toBe("- item 1\n\n- item 2");
  });

  it("falls back to a single block when reference link definitions are present", () => {
    const md = "See [Desk][ref].\n\n[ref]: https://desk.example";
    expect(splitMarkdownBlocks(md)).toEqual([md]);
    const html = renderToStaticMarkup(<RichMarkdown text={md} />);
    expect(html).toContain('href="https://desk.example"');
  });

  it("skips syntax highlighting for an unclosed streaming fence and highlights once closed", () => {
    const partial = "Intro\n\n```ts\nexport const n = 1;";
    const closed = `${partial}\n\`\`\``;
    const htmlPartial = renderToStaticMarkup(<RichMarkdown text={partial} />);
    const htmlClosed = renderToStaticMarkup(<RichMarkdown text={closed} />);
    expect(htmlPartial).toContain("export const n = 1;");
    expect(htmlPartial).not.toContain("hljs-keyword");
    expect(htmlClosed).toContain("hljs-keyword");
  });
});

describe("2. ChatStore scoped thread subscriptions", () => {
  it("notifies only listeners of threads that actually changed", () => {
    const { backend } = makeBackend();
    const store = new ChatStore(backend, () => 1_000);
    const a = store.create({ id: "a", cwd: "/p", projectPath: "/p", projectName: "p" });
    const b = store.create({ id: "b", cwd: "/p", projectPath: "/p", projectName: "p" });
    store.get(a)!.meta.started = true;
    store.get(b)!.meta.started = true;

    let callsA = 0;
    let callsB = 0;
    const offA = store.subscribeThread(a, () => {
      callsA += 1;
    });
    const offB = store.subscribeThread(b, () => {
      callsB += 1;
    });

    store.handleEvent(ev(b, { type: "turn_start" }));
    store.handleEvent(ev(b, { type: "text_delta", text: "hello" }));
    store.flush();

    expect(callsA).toBe(0);
    expect(callsB).toBe(1);

    store.handleEvent(ev(a, { type: "turn_start" }));
    store.flush();
    expect(callsA).toBe(1);
    expect(callsB).toBe(1);

    offA();
    offB();
  });
});

describe("3. ChatStore idle process hibernation & transparent resume", () => {
  it("hibernates idle background chats with sessionId and resumes them on next send", async () => {
    let clock = 1_000;
    const { backend, started, closed } = makeBackend();
    const store = new ChatStore(backend, () => clock);

    const bg = store.create({ id: "bg", cwd: "/p", projectPath: "/p", projectName: "p" });
    const visible = store.create({ id: "vis", cwd: "/p", projectPath: "/p", projectName: "p" });
    const busy = store.create({ id: "busy", cwd: "/p", projectPath: "/p", projectName: "p" });

    // Start all three threads and finish bg + vis with resumable sessionIds
    await store.send(bg, "pierwsze");
    store.handleEvent(ev(bg, { type: "turn_start" }));
    store.handleEvent(ev(bg, { type: "text_delta", text: "odp" }));
    store.handleEvent(ev(bg, { type: "turn_end", sessionId: "sess-bg", interrupted: false }));

    await store.send(visible, "widoczne");
    store.handleEvent(ev(visible, { type: "turn_start" }));
    store.handleEvent(ev(visible, { type: "turn_end", sessionId: "sess-vis", interrupted: false }));

    await store.send(busy, "pracuje");
    store.handleEvent(ev(busy, { type: "turn_start" }));
    store.handleEvent(ev(busy, { type: "session", sessionId: "sess-busy" }));
    store.flush();

    // Advance clock past idle threshold
    clock += IDLE_HIBERNATE_MS + 1_000;
    const hibernated = store.hibernateIdle(IDLE_HIBERNATE_MS, { keepIds: new Set([visible]) });

    expect(hibernated).toEqual([bg]);
    expect(closed).toEqual([bg]);
    expect(store.get(bg)!.meta.started).toBe(false);
    expect(store.get(bg)!.chat.sessionId).toBe("sess-bg");
    expect(store.get(bg)!.chat.turns.length).toBeGreaterThan(0);
    // Visible & busy threads stay alive
    expect(store.get(visible)!.meta.started).toBe(true);
    expect(store.get(busy)!.meta.started).toBe(true);

    // Next send to hibernated thread transparently restarts CLI with --resume sess-bg
    await store.send(bg, "kontynuuj");
    expect(started.at(-1)).toEqual({ id: bg, resume: "sess-bg" });
    expect(store.get(bg)!.meta.started).toBe(true);
  });

  it("never hibernates a thread with a pending permission/question or without sessionId", async () => {
    let clock = 1_000;
    const { backend, closed } = makeBackend();
    const store = new ChatStore(backend, () => clock);

    const pending = store.create({ id: "pend", cwd: "/p", projectPath: "/p", projectName: "p" });
    const noSess = store.create({ id: "nosess", cwd: "/p", projectPath: "/p", projectName: "p" });

    await store.send(pending, "ask");
    store.handleEvent(ev(pending, { type: "turn_start" }));
    store.handleEvent(ev(pending, { type: "session", sessionId: "s-pend" }));
    store.handleEvent(ev(pending, { type: "permission_request", id: "r1", tool: "Bash", summary: "rm -rf" }));

    await store.send(noSess, "no-id");
    store.handleEvent(ev(noSess, { type: "turn_start" }));
    store.handleEvent(ev(noSess, { type: "turn_end", sessionId: null, interrupted: false }));
    store.flush();

    expect(store.get(pending)!.chat.pending).not.toBeNull();
    // Even if a thread somehow became non-busy while still holding a pending permission, never hibernate it.
    store.get(pending)!.chat.busy = false;
    clock += IDLE_HIBERNATE_MS * 2;
    expect(store.hibernateIdle(IDLE_HIBERNATE_MS)).toEqual([]);
    expect(closed).toEqual([]);
  });
});

describe("4. ChatPane turn windowing for long conversations", () => {
  it("renders only the latest INITIAL_VISIBLE_TURNS and expands on demand", () => {
    const { backend } = makeBackend();
    const store = new ChatStore(backend, () => 1_000);
    const id = store.create({ id: "long", cwd: "/p", projectPath: "/p", projectName: "p" });
    store.get(id)!.meta.started = true;

    const totalMessages = INITIAL_VISIBLE_TURNS + 20;
    for (let i = 0; i < totalMessages; i += 1) {
      store.handleEvent(ev(id, { type: "user_message", text: `msg-${i}` }));
    }
    store.flush();

    const props: ChatPaneProps = {
      thread: store.get(id)!,
      files: [],
      skills: [],
      mcp: [],
      projects: [],
      cleanDir: "/clean",
      branch: "main",
      tile: false,
      actions: {
        send: vi.fn(),
        interrupt: vi.fn(),
        answer: vi.fn(),
        configure: vi.fn(() => true),
        setFolder: vi.fn(),
        pickFiles: vi.fn(async () => []),
        openFolder: vi.fn(),
        workflow: vi.fn(),
      },
      tr: (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k])) : s),
      lang: "pl",
      toast: vi.fn(),
    };

    const logic = new Component(props);
    const vals1 = logic.renderVals();
    expect(vals1.hasOlderTurns).toBe(true);
    expect(vals1.olderTurnsLabel).toContain("20");
    expect((vals1.turns as unknown[]).length).toBe(INITIAL_VISIBLE_TURNS);

    (vals1.showOlderTurns as () => void)();
    const vals2 = logic.renderVals();
    expect(vals2.hasOlderTurns).toBe(false);
    expect((vals2.turns as unknown[]).length).toBe(totalMessages);
  });
});

describe("5. TerminalSurface hidden buffer cap", () => {
  it("never exceeds HIDDEN_FALLBACK_BYTES while a tmux-backed terminal is hidden", async () => {
    const sink: TerminalSink = {
      rows: 24,
      write: vi.fn(),
      refresh: vi.fn(),
      reset: vi.fn(),
      setScrollback: vi.fn(),
      setCursorBlink: vi.fn(),
    };
    const surface = new TerminalSurface(sink);
    await surface.setVisible(false);
    for (let i = 0; i < 40; i += 1) {
      surface.push(new Uint8Array(16 * 1024).fill(65));
    }
    expect(surface.pendingBytes).toBeLessThanOrEqual(HIDDEN_FALLBACK_BYTES);
    expect(sink.write).not.toHaveBeenCalled();
  });
});

describe("6. BotEyes selector skips eyeless brand icons", () => {
  it("marks only character bots with data-has-eyes so brand icons never trigger pointermove reflows", () => {
    const host = document.createElement("div");
    host.innerHTML =
      renderToStaticMarkup(<AgentAvatar id="claude" size="xs" />) +
      renderToStaticMarkup(<AgentAvatar id="codex" size="xs" />) +
      renderToStaticMarkup(<AgentAvatar id="gemini" size="xs" />) +
      renderToStaticMarkup(<AgentAvatar id="bot-blob-yellow" size="sm" />);

    const matched = host.querySelectorAll(BOT_AVATAR_SELECTOR);
    expect(matched).toHaveLength(1);
    expect(matched[0]?.getAttribute("data-has-eyes")).toBe("true");
    expect(host.querySelectorAll(".desk-av")).toHaveLength(4);
  });
});

describe("7. WeakMap caching & O(T) turn scanning in draftsIn / artifactsOf / ChatPane", () => {
  it("caches draftsIn & artifactsIn by immutable Block[] reference and assigns file artifacts in O(T)", () => {
    const blocksWithDraftAndArt: Block[] = [
      { kind: "text", text: "Zapisuję szkic i makietę." },
      {
        kind: "tool",
        id: "t1",
        name: "workflow_draft",
        input: "{}",
        status: "ok",
        output: '{"card":true,"id":"nightly","project":"/repo"}',
      },
      {
        kind: "tool",
        id: "t2",
        name: "save_artifact",
        input: "{}",
        status: "ok",
        output: '{"artifact":"art-1","card":true,"version":2,"new":true}',
      },
    ];

    const d1 = draftsIn(blocksWithDraftAndArt, "/repo");
    const d2 = draftsIn(blocksWithDraftAndArt, "/repo");
    expect(d1).toBe(d2);
    expect(d1).toEqual([{ project: "/repo", id: "nightly" }]);

    const a1 = artifactsIn(blocksWithDraftAndArt);
    const a2 = artifactsIn(blocksWithDraftAndArt);
    expect(a1).toBe(a2);
    expect(a1).toEqual([{ id: "art-1", version: 2 }]);

    const turns: Turn[] = [
      { id: "u1", role: "user", text: "start", attachments: [], at: 100 },
      { id: "a1", role: "agent", blocks: blocksWithDraftAndArt, running: false, interrupted: false, at: 200, endedAt: 250, error: null },
      { id: "u2", role: "user", text: "next", attachments: [], at: 400 },
      { id: "a2", role: "agent", blocks: [{ kind: "text", text: "ok" }], running: false, interrupted: false, at: 500, endedAt: 550, error: null },
    ];
    const fileArtifacts: Artifact[] = [
      {
        id: "file-art-1",
        name: "Mockup",
        kind: "mockup",
        format: "html",
        project: "/repo",
        projectName: "repo",
        createdMs: 300,
        updatedMs: 600,
        version: 2,
        state: null,
        telling: null,
        decision: null,
        versions: [
          { n: 1, atMs: 320, note: "", size: 120, sha: "sha1", masked: false, author: { agent: "claude", session: "tile-1", tile: "tile-1", via: "file" }, decision: null, restoredFrom: null },
          { n: 2, atMs: 600, note: "", size: 140, sha: "sha2", masked: false, author: { agent: "claude", session: "tile-1", tile: "tile-1", via: "file" }, decision: null, restoredFrom: null },
        ],
      },
    ];

    const perTurn = artifactsOf(turns, "tile-1", fileArtifacts);
    expect(perTurn[0]).toEqual([]);
    expect(perTurn[1]).toEqual([{ id: "art-1", version: 2 }, { id: "file-art-1", version: 1 }]);
    expect(perTurn[2]).toEqual([]);
    expect(perTurn[3]).toEqual([{ id: "file-art-1", version: 2 }]);
  });

  it("reuses memoized flowCards across composer keystrokes on a 150-turn thread", () => {
    const { backend } = makeBackend();
    const store = new ChatStore(backend, () => 1_000);
    const id = store.create({ id: "typing", cwd: "/p", projectPath: "/p", projectName: "p" });
    store.get(id)!.meta.started = true;
    for (let i = 0; i < 75; i += 1) {
      store.handleEvent(ev(id, { type: "user_message", text: `q-${i}` }));
      store.handleEvent(ev(id, { type: "turn_start" }));
      if (i === 10) {
        store.handleEvent(ev(id, { type: "tool_call", id: "draft-1", name: "workflow_draft", input: "{}" }));
        store.handleEvent(ev(id, { type: "tool_result", id: "draft-1", ok: true, output: '{"card":true,"id":"nightly","project":"/p"}' }));
      }
      store.handleEvent(ev(id, { type: "text_delta", text: `answer-${i}` }));
      store.handleEvent(ev(id, { type: "turn_end", sessionId: "s-1", interrupted: false }));
    }
    store.flush();

    const flowCardSpy = vi.fn(() => "CARD");
    const props: ChatPaneProps = {
      thread: store.get(id)!,
      files: [],
      skills: [],
      mcp: [],
      projects: [],
      cleanDir: "/clean",
      branch: "main",
      tile: false,
      flowCard: flowCardSpy,
      actions: {
        send: vi.fn(),
        interrupt: vi.fn(),
        answer: vi.fn(),
        configure: vi.fn(() => true),
        setFolder: vi.fn(),
        pickFiles: vi.fn(async () => []),
        openFolder: vi.fn(),
        workflow: vi.fn(),
      },
      tr: (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k])) : s),
      lang: "pl",
      toast: vi.fn(),
    };

    const logic = new Component(props);
    logic.renderVals(); // populates flowCards cache (calls flowCardSpy once)
    expect(flowCardSpy).toHaveBeenCalledTimes(1);
    for (let k = 0; k < 60; k += 1) {
      logic.setState({ drafts: { [id]: `piszę wiadomość ${k}` } });
      logic.renderVals();
    }
    // Memoized flowCards must not re-scan turns or rebuild cards across 60 composer keystrokes.
    expect(flowCardSpy).toHaveBeenCalledTimes(1);
  });
});

describe("8. Full state persistence across restarts (TileViewChoices)", () => {
  it("persists per-tile chat/term choices across restarts and prunes closed slugs only when retained", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    };

    const beforeRestart = new TileViewChoices(storage);
    beforeRestart.set("proj-claude-0", "chat");
    beforeRestart.set("proj-codex-0", "term");

    // Simulate fresh app launch reading from the same storage
    const afterRestart = new TileViewChoices(storage);
    expect(afterRestart.peek("proj-claude-0", "claude")).toBe("chat");
    expect(afterRestart.peek("proj-codex-0", "codex")).toBe("term");

    // Closing proj-codex-0 prunes only that slug from storage
    afterRestart.retain(["proj-claude-0"]);
    const afterNextRestart = new TileViewChoices(storage);
    expect(afterNextRestart.peek("proj-claude-0", "claude")).toBe("chat");
    expect(afterNextRestart.peek("proj-codex-0", "codex")).toBe("chat"); // falls back to default
  });
});
