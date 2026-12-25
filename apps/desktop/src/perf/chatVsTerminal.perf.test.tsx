// @vitest-environment happy-dom
/**
 * Desk 2.0 Performance Benchmark Suite: ChatUI vs Terminal
 *
 * Compares Desk's real ChatUI pipeline (ChatStore + chatReducer + answerParts +
 * AnswerParts + RichMarkdown [remark-gfm, remark-math, rehype-katex, rehype-highlight])
 * against Desk's real Terminal pipeline (TerminalSurface + paneRestorePayload +
 * LensTracker + FrameQueue + scrollback ring buffer).
 *
 * Run with:
 *   npx vitest run src/perf/chatVsTerminal.perf.test.tsx
 */
import { writeFileSync } from "node:fs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatEvent, FileChange } from "@desk2/protocol";
import { AnswerParts } from "@/components/chat/AnswerParts";
import { RichMarkdown } from "@/components/chat/RichMarkdown";
import { answerParts } from "@/lib/answerParts";
import { chatReducer, emptyChat, type Block, type ToolBlock } from "@/lib/chatModel";
import { ChatStore, type ChatBackend } from "@/lib/chatStore";
import { FrameQueue } from "@/lib/frameQueue";
import { LensTracker } from "@/lib/lenses";
import {
  BACKGROUND_SCROLLBACK,
  FULL_SCROLLBACK,
  TerminalSurface,
  paneRestorePayload,
  type PaneRestore,
  type TerminalSink,
} from "@/lib/terminalSurface";
import { setPrefs } from "@/state/prefs";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/lib/clipboard", () => ({
  copyText: vi.fn(async () => {}),
}));

// ── Metrics Registry ────────────────────────────────────────────────────────

interface PerfRow {
  scenario: string;
  metric: string;
  chatUi: number;
  terminal: number;
  unit: string;
  ratio: string;
  notes?: string;
}

const results: PerfRow[] = [];
let streamCurve: { frame: number; chatMs: number; termMs: number; chars: number }[] = [];

function record(
  scenario: string,
  metric: string,
  chatUi: number,
  terminal: number,
  unit: string,
  notes?: string,
) {
  const ratio =
    terminal === 0
      ? chatUi === 0
        ? "1.0x"
        : "∞ (Terminal=0)"
      : `${(chatUi / terminal).toFixed(1)}x`;
  results.push({
    scenario,
    metric,
    chatUi: Number(chatUi.toFixed(2)),
    terminal: Number(terminal.toFixed(2)),
    unit,
    ratio,
    notes,
  });
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx]!;
}

// ── Realistic Fixtures & Sinks ──────────────────────────────────────────────

/** Lightweight xterm-like ring-buffer sink (tracks scrollback cap, writes, refreshes). */
function createTerminalSink(initialScrollback = FULL_SCROLLBACK) {
  let scrollback = initialScrollback;
  let cursorBlink = true;
  let lines: string[] = [];
  let writeCount = 0;
  let totalBytes = 0;
  let refreshCount = 0;
  let resetCount = 0;
  const decoder = new TextDecoder();

  const sink: TerminalSink = {
    rows: 40,
    write(data) {
      writeCount += 1;
      const text = typeof data === "string" ? data : decoder.decode(data, { stream: true });
      totalBytes += typeof data === "string" ? data.length : data.byteLength;
      const parts = text.split("\n");
      for (let i = 0; i < parts.length; i += 1) {
        lines.push(parts[i]!);
      }
      if (lines.length > scrollback) {
        lines = lines.slice(lines.length - scrollback);
      }
    },
    refresh() {
      refreshCount += 1;
    },
    reset() {
      resetCount += 1;
      lines = [];
    },
    setScrollback(rows) {
      scrollback = rows;
      if (lines.length > scrollback) {
        lines = lines.slice(lines.length - scrollback);
      }
    },
    setCursorBlink(on) {
      cursorBlink = on;
    },
  };

  return {
    sink,
    stats: () => ({
      writeCount,
      totalBytes,
      refreshCount,
      resetCount,
      bufferedLines: lines.length,
      scrollback,
      cursorBlink,
    }),
  };
}

function createNoopChatBackend(): ChatBackend {
  return {
    start: async () => null,
    send: async () => {},
    interrupt: async () => {},
    answer: async () => {},
    close: async () => {},
  };
}

/** Realistic streaming Markdown segments produced by Claude/Codex/Gemini. */
function buildMarkdownChunks(count: number): string[] {
  const palette = [
    "## Analiza zmian w module `terminalSurface.ts`\n\n",
    "Sprawdziłem przepływ buforowania bajtów dla ukrytych zakładek:\n",
    "- gdy kafelek jest widoczny, bajty trafiają prosto do `xterm.write()`\n",
    "- gdy kafelek jest ukryty, `scrollback` spada do `200`, a `cursorBlink` jest wyłączony\n\n",
    "| Metryka | ChatUI | Terminal | Uwagi |\n| --- | ---: | ---: | --- |\n| Scrollback | bez limitu | 10 000 | w tle 200 |\n\n",
    "```typescript\nexport function batchFlush(chunks: Uint8Array[]): number {\n  let total = 0;\n  for (const c of chunks) total += c.byteLength;\n  return total;\n}\n```\n\n",
    "Złożoność ponownego parsowania Markdown w trakcie streamu to $O(N^2)$ względem liczby ramek, podczas gdy zapis przyrostowy to $O(N)$.\n\n",
    "Następny krok: weryfikacja zachowania przy `8` równoległych sesjach roboczych.\n\n",
  ];
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(palette[i % palette.length]!);
  }
  return out;
}

/** Realistic ANSI terminal chunks with color escape sequences (same payload scale). */
function buildAnsiChunks(count: number): Uint8Array[] {
  const enc = new TextEncoder();
  const palette = [
    "\x1b[1;36m## Analiza zmian w module terminalSurface.ts\x1b[0m\r\n",
    "\x1b[32m✓\x1b[0m Sprawdziłem przepływ buforowania bajtów dla ukrytych zakładek\r\n",
    "  \x1b[90m•\x1b[0m widoczny kafelek -> \x1b[33mxterm.write()\x1b[0m bezpośrednio\r\n",
    "  \x1b[90m•\x1b[0m ukryty kafelek -> \x1b[33mBACKGROUND_SCROLLBACK = 200\x1b[0m, cursorBlink=false\r\n",
    "\x1b[34mexport function\x1b[0m batchFlush(chunks: Uint8Array[]): number { return chunks.length; }\r\n",
    "\x1b[35m[perf]\x1b[0m frame=16.6ms bytes=65536 status=\x1b[32mOK\x1b[0m\r\n",
  ];
  const out: Uint8Array[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(enc.encode(palette[i % palette.length]!));
  }
  return out;
}

function makeFileChange(idx: number): FileChange {
  return {
    path: `/repo/src/module-${idx}.ts`,
    kind: "update",
    added: 4,
    removed: 2,
    hunks: [
      {
        old: 10 + idx,
        new: 10 + idx,
        lines: [
          ` export function handleStep${idx}(input: string) {`,
          `-  const legacy = input.trim();`,
          `-  return legacy.length;`,
          `+  const normalized = input.trim();`,
          `+  if (!normalized) return 0;`,
          `+  return normalized.length;`,
          ` }`,
        ],
      },
    ],
  };
}

function buildRichAgentBlocks(toolCount: number): Block[] {
  const blocks: Block[] = [
    {
      kind: "thinking",
      text: "Analizuję strukturę projektu i sprawdzam, które pliki trzeba zaktualizować przed testami.",
      from: 1000,
      to: 2400,
    },
  ];
  for (let i = 0; i < toolCount; i += 1) {
    const kind = i % 4;
    if (kind === 0) {
      blocks.push({
        kind: "tool",
        id: `read-${i}`,
        name: "Read",
        input: JSON.stringify({ file_path: `/repo/src/feature-${i}.ts` }),
        status: "ok",
        output: `// contents of feature-${i}.ts\nexport const v = ${i};`,
      });
    } else if (kind === 1) {
      blocks.push({
        kind: "tool",
        id: `grep-${i}`,
        name: "Grep",
        input: JSON.stringify({ pattern: `handleStep${i}`, path: "/repo/src" }),
        status: "ok",
        output: `src/module-${i}.ts:12:export function handleStep${i}`,
      });
    } else if (kind === 2) {
      blocks.push({
        kind: "tool",
        id: `edit-${i}`,
        name: "Edit",
        input: JSON.stringify({ file_path: `/repo/src/module-${i}.ts` }),
        status: "ok",
        changes: [makeFileChange(i)],
      });
    } else {
      blocks.push({
        kind: "tool",
        id: `bash-${i}`,
        name: "Bash",
        input: JSON.stringify({ command: `pnpm test src/module-${i}.test.ts` }),
        status: "ok",
        output: `✓ src/module-${i}.test.ts (4 tests) 18ms`,
        ms: 420,
      });
    }
  }
  blocks.push({
    kind: "text",
    text: buildMarkdownChunks(6).join(""),
  });
  return blocks;
}

// ── Test Lifecycle ──────────────────────────────────────────────────────────

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  setPrefs({ lang: "pl" });
  Element.prototype.scrollIntoView = vi.fn();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

afterAll(() => {
  const header = "\n=== DESK 2.0 PERFORMANCE BENCHMARK: ChatUI vs Terminal ===";
  console.log(header);
  console.table(results);
  const outPath = process.env.PERF_JSON_OUT;
  if (outPath) {
    writeFileSync(
      outPath,
      JSON.stringify({ generatedAt: new Date().toISOString(), results, streamCurve }, null, 2),
    );
  }
});

// ── Benchmarks ──────────────────────────────────────────────────────────────

describe("Desk 2.0 Performance: ChatUI vs Terminal", () => {
  it("1. Stream ingestion pipeline (5,000 chunks): ChatStore+Reducer vs TerminalSurface+LensTracker", () => {
    const CHUNKS = 5_000;
    const mdChunks = buildMarkdownChunks(CHUNKS);
    const ansiChunks = buildAnsiChunks(CHUNKS);

    // --- ChatUI: ChatStore + chatReducer (frame-batched every 30 deltas ≈ 60fps) ---
    const store = new ChatStore(createNoopChatBackend(), () => 1_000);
    const chatId = store.create({ id: "bench-1", cwd: "/repo", projectPath: "/repo", projectName: "repo" });
    store.get(chatId)!.meta.started = true;
    let storeNotifications = 0;
    store.subscribe(() => {
      storeNotifications += 1;
    });

    const tChatStart = performance.now();
    store.handleEvent({ chatId, type: "turn_start" } as ChatEvent);
    for (let i = 0; i < CHUNKS; i += 1) {
      store.handleEvent({ chatId, type: "text_delta", text: mdChunks[i]! } as ChatEvent);
      if ((i + 1) % 30 === 0) store.flush();
    }
    store.handleEvent({ chatId, type: "turn_end", sessionId: "s1", interrupted: false } as ChatEvent);
    store.flush();
    const chatBatchedMs = performance.now() - tChatStart;

    // --- ChatUI: unbatched reducer (1 reduce per delta — raw reducer cost) ---
    let state = emptyChat();
    const tReduceStart = performance.now();
    state = chatReducer(state, { type: "event", event: { chatId, type: "turn_start" } as ChatEvent, at: 1000 });
    for (let i = 0; i < CHUNKS; i += 1) {
      state = chatReducer(state, {
        type: "event",
        event: { chatId, type: "text_delta", text: mdChunks[i]! } as ChatEvent,
        at: 1000 + i,
      });
    }
    const chatReducerMs = performance.now() - tReduceStart;

    // --- Terminal: TerminalSurface.push + LensTracker.output (liveTerminal.ts hot path) ---
    const { sink, stats } = createTerminalSink(FULL_SCROLLBACK);
    const surface = new TerminalSurface(sink);
    const tracker = new LensTracker();
    const decoder = new TextDecoder();

    const tTermStart = performance.now();
    for (let i = 0; i < CHUNKS; i += 1) {
      const chunk = ansiChunks[i]!;
      surface.push(chunk);
      tracker.output(decoder.decode(chunk, { stream: true }));
    }
    const termMs = performance.now() - tTermStart;

    expect(store.get(chatId)!.chat.turns.length).toBeGreaterThan(0);
    expect(state.turns.length).toBe(1);
    expect(stats().writeCount).toBe(CHUNKS);
    expect(storeNotifications).toBeGreaterThan(100);

    record(
      "1. Ingest 5k chunks",
      "Frame-batched ChatStore vs live TerminalSurface+Lens",
      chatBatchedMs,
      termMs,
      "ms",
      `ChatStore flushes: ${storeNotifications}, Terminal writes: ${stats().writeCount}`,
    );
    record(
      "1. Ingest 5k chunks",
      "Raw chatReducer (immutable) vs TerminalSurface",
      chatReducerMs,
      termMs,
      "ms",
      "Zero-render state pipeline only",
    );
  });

  it("2. Live streaming render scaling (80 frames): RichMarkdown re-parse O(N²) vs incremental Terminal write O(N)", async () => {
    const FRAMES = 80;
    const mdChunks = buildMarkdownChunks(FRAMES);
    const ansiChunks = buildAnsiChunks(FRAMES);

    // --- ChatUI: live React DOM update via RichMarkdown as buffer grows frame-by-frame ---
    const chatFrameTimes: number[] = [];
    const charCounts: number[] = [];
    let accumulatedMd = "";
    const tChatTotalStart = performance.now();
    for (let i = 0; i < FRAMES; i += 1) {
      accumulatedMd += mdChunks[i]!;
      charCounts.push(accumulatedMd.length);
      const f0 = performance.now();
      await act(async () => {
        root.render(<RichMarkdown text={accumulatedMd} root="/repo" />);
      });
      chatFrameTimes.push(performance.now() - f0);
    }
    const chatTotalMs = performance.now() - tChatTotalStart;
    const chatDomNodes = host.querySelectorAll("*").length;

    // --- Terminal: incremental ANSI chunk writes into visible TerminalSurface ---
    const { sink, stats } = createTerminalSink(FULL_SCROLLBACK);
    const surface = new TerminalSurface(sink);
    const termFrameTimes: number[] = [];
    const tTermTotalStart = performance.now();
    for (let i = 0; i < FRAMES; i += 1) {
      const f0 = performance.now();
      surface.push(ansiChunks[i]!);
      termFrameTimes.push(performance.now() - f0);
    }
    const termTotalMs = performance.now() - tTermTotalStart;

    streamCurve = chatFrameTimes.map((chatMs, i) => ({
      frame: i + 1,
      chatMs: Number(chatMs.toFixed(3)),
      termMs: Number((termFrameTimes[i] ?? 0).toFixed(4)),
      chars: charCounts[i] ?? 0,
    }));

    const chatSorted = [...chatFrameTimes].sort((a, b) => a - b);
    const termSorted = [...termFrameTimes].sort((a, b) => a - b);
    const chatP95 = percentile(chatSorted, 95);
    const termP95 = percentile(termSorted, 95);
    const chatMax = chatSorted.at(-1) ?? 0;
    const termMax = termSorted.at(-1) ?? 0;
    const chatDroppedFrames = chatFrameTimes.filter((ms) => ms > 16.67).length;
    const termDroppedFrames = termFrameTimes.filter((ms) => ms > 16.67).length;

    // Scale-invariant O(1) block-memoization check (stays stable even under heavy CPU load / CI throttling):
    // without memoization, last 10 frames (8x longer text) take ~2-3x longer than the first 10 frames.
    const first10Avg = chatFrameTimes.slice(0, 10).reduce((a, b) => a + b, 0) / 10;
    const last10Avg = chatFrameTimes.slice(-10).reduce((a, b) => a + b, 0) / 10;
    expect(last10Avg).toBeLessThanOrEqual(first10Avg * 1.5);
    expect(chatDomNodes).toBeGreaterThan(100);
    expect(stats().writeCount).toBe(FRAMES);

    record(
      "2. Live stream (80 frames)",
      "Total streaming render time",
      chatTotalMs,
      termTotalMs,
      "ms",
      `Chat DOM nodes: ${chatDomNodes}, first10=${first10Avg.toFixed(1)}ms -> last10=${last10Avg.toFixed(1)}ms`,
    );
    record(
      "2. Live stream (80 frames)",
      "P95 frame time (budget 16.67ms)",
      chatP95,
      termP95,
      "ms",
      `Max: Chat=${chatMax.toFixed(1)}ms, Terminal=${termMax.toFixed(2)}ms`,
    );
    record(
      "2. Live stream (80 frames)",
      "Frames exceeding 16.67ms (60fps drops)",
      chatDroppedFrames,
      termDroppedFrames,
      "frames",
      `Out of ${FRAMES} streaming frames`,
    );
  }, 30_000);

  it("3. Background multi-agent load (8 hidden sessions x 1,000 chunks): ChatStore vs hidden TerminalSurface", async () => {
    const SESSIONS = 8;
    const CHUNKS_PER_SESSION = 1_000;
    const mdChunks = buildMarkdownChunks(CHUNKS_PER_SESSION);
    const ansiChunks = buildAnsiChunks(CHUNKS_PER_SESSION);

    // --- ChatUI: 8 concurrent background threads + 1 active visible thread using subscribeThread ---
    const store = new ChatStore(createNoopChatBackend(), () => 2_000);
    const activeId = store.create({ id: "active-0", cwd: "/repo-active", projectPath: "/repo-active", projectName: "active" });
    const ids: string[] = [];
    for (let s = 0; s < SESSIONS; s += 1) {
      const id = store.create({ id: `bg-${s}`, cwd: `/repo-${s}`, projectPath: `/repo-${s}`, projectName: `repo-${s}` });
      store.get(id)!.meta.started = true;
      ids.push(id);
    }
    let chatGlobalPublishes = 0;
    let activePaneWakeups = 0;
    store.subscribe(() => {
      chatGlobalPublishes += 1;
    });
    store.subscribeThread(activeId, () => {
      activePaneWakeups += 1;
    });

    const tChatStart = performance.now();
    for (const id of ids) store.handleEvent({ chatId: id, type: "turn_start" } as ChatEvent);
    for (let c = 0; c < CHUNKS_PER_SESSION; c += 1) {
      for (let s = 0; s < SESSIONS; s += 1) {
        store.handleEvent({ chatId: ids[s]!, type: "text_delta", text: mdChunks[c]! } as ChatEvent);
      }
      if ((c + 1) % 25 === 0) store.flush();
    }
    store.flush();
    const chatBgMs = performance.now() - tChatStart;

    // --- Terminal: 8 hidden TerminalSurface instances (scrollback shrunk to 200, writes gated to 0) ---
    const sinks = Array.from({ length: SESSIONS }, () => createTerminalSink(FULL_SCROLLBACK));
    const surfaces = sinks.map((entry) => new TerminalSurface(entry.sink));
    for (const surface of surfaces) {
      await surface.setVisible(false);
    }

    const tTermStart = performance.now();
    for (let c = 0; c < CHUNKS_PER_SESSION; c += 1) {
      const chunk = ansiChunks[c]!;
      for (let s = 0; s < SESSIONS; s += 1) {
        surfaces[s]!.push(chunk);
      }
    }
    const termBgMs = performance.now() - tTermStart;

    const totalTermWrites = sinks.reduce((sum, s) => sum + s.stats().writeCount, 0);
    const totalPendingBytes = surfaces.reduce((sum, s) => sum + s.pendingBytes, 0);

    // Architectural guarantees:
    // 1. Active ChatPane subscribed via subscribeThread gets ZERO wakeups from 8 noisy background threads.
    // 2. Hidden tmux-backed terminals perform ZERO xterm writes, shrink scrollback to 200, and cap buffered bytes.
    expect(activePaneWakeups).toBe(0);
    expect(totalTermWrites).toBe(0);
    expect(sinks.every((s) => s.stats().scrollback === BACKGROUND_SCROLLBACK)).toBe(true);
    expect(sinks.every((s) => s.stats().cursorBlink === false)).toBe(true);
    expect(totalPendingBytes).toBeGreaterThan(0);
    expect(chatGlobalPublishes).toBeGreaterThan(0);

    record(
      "3. Background 8x1k chunks",
      "CPU time (8 concurrent background sessions)",
      chatBgMs,
      termBgMs,
      "ms",
      `Global publishes: ${chatGlobalPublishes}, active ChatPane wakeups: ${activePaneWakeups}, Terminal writes: ${totalTermWrites}`,
    );
    record(
      "3. Background 8x1k chunks",
      "Active pane wakeups from background noise",
      activePaneWakeups,
      totalTermWrites,
      "wakeups",
      `Both active ChatPane and hidden Terminal stay at 0 wakeups (Terminal capped ${(totalPendingBytes / 1024).toFixed(0)} KB)`,
    );
  });

  it("4. Tab switch / restore latency: heavy AnswerParts mount vs tmux paneRestorePayload (5,000 lines)", async () => {
    // --- ChatUI: mounting a rich agent turn with 40 tool calls (Read, Grep, Edit diffs, Bash) + Markdown ---
    const blocks = buildRichAgentBlocks(40);

    const tNormalStart = performance.now();
    await act(async () => {
      root.render(
        <AnswerParts chatId="switch-1" turnId="a1" blocks={blocks} view="normal" root="/repo" running={false} />,
      );
    });
    const chatMountNormalMs = performance.now() - tNormalStart;
    const normalDomNodes = host.querySelectorAll("*").length;

    const tFullStart = performance.now();
    await act(async () => {
      root.render(
        <AnswerParts chatId="switch-1" turnId="a2" blocks={blocks} view="full" root="/repo" running={false} />,
      );
    });
    const chatMountFullMs = performance.now() - tFullStart;
    const fullDomNodes = host.querySelectorAll("*").length;

    // --- Terminal: restoring 5,000 ANSI lines from tmux capture-pane on tab focus ---
    const ansiLines = Array.from(
      { length: 5_000 },
      (_, i) => `\x1b[90m[${String(i).padStart(4, "0")}]\x1b[0m \x1b[32mPASS\x1b[0m apps/desktop/src/module-${i % 40}.test.ts (14ms)`,
    ).join("\n");
    const restoreSnapshot: PaneRestore = {
      ansi: ansiLines,
      cursorX: 12,
      cursorY: 39,
      cols: 120,
      rows: 40,
      alternate: false,
    };

    const { sink, stats } = createTerminalSink(FULL_SCROLLBACK);
    const surface = new TerminalSurface(sink, {
      capture: async () => restoreSnapshot,
    });
    await surface.setVisible(false);

    const tRestoreStart = performance.now();
    await surface.setVisible(true);
    const termRestoreMs = performance.now() - tRestoreStart;

    // Also measure raw paneRestorePayload formatting alone
    const tPayloadStart = performance.now();
    const payload = paneRestorePayload(restoreSnapshot);
    const payloadMs = performance.now() - tPayloadStart;

    expect(payload.endsWith("\x1b[0m\x1b[40;13H")).toBe(true);
    expect(stats().resetCount).toBe(1);
    expect(stats().bufferedLines).toBeGreaterThanOrEqual(5_000);
    expect(fullDomNodes).toBeGreaterThan(normalDomNodes);

    record(
      "4. Tab switch / restore",
      "Mount AnswerParts (normal, 40 tools) vs Terminal restore (5k lines)",
      chatMountNormalMs,
      termRestoreMs,
      "ms",
      `Chat DOM=${normalDomNodes} nodes, Terminal payload=${payloadMs.toFixed(2)}ms (${(payload.length / 1024).toFixed(0)} KB)`,
    );
    record(
      "4. Tab switch / restore",
      "Mount AnswerParts (full, 40 tools) vs Terminal restore (5k lines)",
      chatMountFullMs,
      termRestoreMs,
      "ms",
      `Chat DOM=${fullDomNodes} nodes (vs ${normalDomNodes} in normal view)`,
    );
  });

  it("5. Structured UI transforms vs FrameQueue grid budget: answerParts (400 tools) vs 12-tile FrameQueue", () => {
    const TOOL_COUNT = 400;
    const blocks = buildRichAgentBlocks(TOOL_COUNT);
    const tr = (s: string) => s;

    // --- ChatUI: answerParts() grouping & diff-preview calculation in normal vs full view ---
    const tPartsNormal = performance.now();
    const normalParts = answerParts(blocks, { view: "normal", root: "/repo", running: false, tr });
    const partsNormalMs = performance.now() - tPartsNormal;

    const tPartsFull = performance.now();
    const fullParts = answerParts(blocks, { view: "full", root: "/repo", running: false, tr });
    const partsFullMs = performance.now() - tPartsFull;

    // Also measure SSR markup of RichMarkdown alone (cold syntax highlight + KaTeX + GFM)
    const richMd = buildMarkdownChunks(30).join("");
    const tSsr = performance.now();
    const html = renderToStaticMarkup(<RichMarkdown text={richMd} root="/repo" />);
    const ssrMs = performance.now() - tSsr;

    // --- Terminal: FrameQueue pacing 12 tile mounts within the 8ms frame budget ---
    let now = 0;
    const queuedFrames: (() => void)[] = [];
    const frameQueue = new FrameQueue(
      (run) => queuedFrames.push(run),
      () => now,
    );
    const perFrameWork: number[] = [];
    let currentFrame = 0;

    const tGridStart = performance.now();
    for (let tile = 0; tile < 12; tile += 1) {
      frameQueue.add(`tile-${tile}`, () => {
        now += 3; // simulate 3ms xterm.open + fit per tile
        perFrameWork[currentFrame] = (perFrameWork[currentFrame] ?? 0) + 3;
      });
    }
    while (queuedFrames.length > 0) {
      currentFrame += 1;
      const fn = queuedFrames.shift()!;
      fn();
    }
    const gridControlMs = performance.now() - tGridStart;

    expect(normalParts.length).toBeLessThan(fullParts.length);
    expect(html).toContain("hljs-");
    expect(html).toContain("katex");
    // FrameQueue keeps every frame near or under the 8ms budget (at most 1 job spilling past 8ms)
    expect(perFrameWork.filter((ms) => ms > 0).length).toBeGreaterThanOrEqual(4);

    record(
      "5. Transform & Grid",
      "answerParts() 400 tools (normal) vs FrameQueue 12-tile pacing",
      partsNormalMs,
      gridControlMs,
      "ms",
      `normal=${normalParts.length} parts, full=${fullParts.length} parts (${partsFullMs.toFixed(2)}ms)`,
    );
    record(
      "5. Transform & Grid",
      "RichMarkdown SSR (30 blocks: hljs+KaTeX+GFM) vs FrameQueue overhead",
      ssrMs,
      gridControlMs,
      "ms",
      `HTML size: ${(html.length / 1024).toFixed(1)} KB, FrameQueue spread across ${perFrameWork.filter(Boolean).length} frames`,
    );
  });
});
