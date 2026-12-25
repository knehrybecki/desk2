// @vitest-environment happy-dom
/**
 * Desk 2.0 Resource & Memory Benchmark Suite: ChatUI vs Terminal
 *
 * Measures real JS Heap, TypedArray/ArrayBuffer memory, DOM node footprint,
 * scrollback capping vs unbounded history growth, multi-session scaling (1..10),
 * and cleanup reclamation using Desk's actual modules and real @xterm/xterm 6.0.
 *
 * For exact GC-settled memory readings, run with:
 *   NODE_OPTIONS="--expose-gc" npx vitest run src/perf/resourcesChatVsTerminal.perf.test.tsx
 */
import { writeFileSync } from "node:fs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/xterm";
import type { ChatEvent, FileChange } from "@desk2/protocol";
import { AnswerParts } from "@/components/chat/AnswerParts";
import { INITIAL_VISIBLE_TURNS } from "@/components/chat/chat.logic";
import type { Block } from "@/lib/chatModel";
import { ChatStore, type ChatBackend } from "@/lib/chatStore";
import {
  BACKGROUND_SCROLLBACK,
  FULL_SCROLLBACK,
  TerminalSurface,
  type TerminalSink,
} from "@/lib/terminalSurface";
import { setPrefs } from "@/state/prefs";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/lib/clipboard", () => ({
  copyText: vi.fn(async () => {}),
}));

// ── Memory helpers ──────────────────────────────────────────────────────────

interface MemSample {
  heapMb: number;
  arrayBuffersMb: number;
  totalTrackedMb: number;
  rssMb: number;
}

interface ResourceRow {
  scenario: string;
  target: "ChatUI" | "Terminal";
  heapMb: number;
  arrayBuffersMb: number;
  totalJsMb: number;
  domNodes: number;
  detail: string;
}

const rows: ResourceRow[] = [];

function forceGc(): boolean {
  const gc = (globalThis as { gc?: () => void }).gc;
  if (typeof gc !== "function") return false;
  // Two cycles settle V8 weak refs & external ArrayBuffer backing stores.
  gc();
  gc();
  return true;
}

function sampleMem(): MemSample {
  forceGc();
  const m = process.memoryUsage();
  const heapMb = m.heapUsed / 1_048_576;
  const arrayBuffersMb = m.arrayBuffers / 1_048_576;
  return {
    heapMb,
    arrayBuffersMb,
    totalTrackedMb: heapMb + arrayBuffersMb,
    rssMb: m.rss / 1_048_576,
  };
}

function delta(after: MemSample, before: MemSample) {
  return {
    heapMb: Number((after.heapMb - before.heapMb).toFixed(2)),
    arrayBuffersMb: Number((after.arrayBuffersMb - before.arrayBuffersMb).toFixed(2)),
    totalJsMb: Number((after.totalTrackedMb - before.totalTrackedMb).toFixed(2)),
  };
}

function recordRow(
  scenario: string,
  target: "ChatUI" | "Terminal",
  d: { heapMb: number; arrayBuffersMb: number; totalJsMb: number },
  domNodes: number,
  detail: string,
) {
  rows.push({
    scenario,
    target,
    heapMb: d.heapMb,
    arrayBuffersMb: d.arrayBuffersMb,
    totalJsMb: d.totalJsMb,
    domNodes,
    detail,
  });
}

// ── Real xterm.js & ChatStore builders ──────────────────────────────────────

function realXtermSink(term: Terminal): TerminalSink {
  return {
    get rows() {
      return term.rows;
    },
    write(data, cb) {
      term.write(data, cb);
    },
    refresh(start, end) {
      term.refresh(start, end);
    },
    reset() {
      term.reset();
    },
    setScrollback(n) {
      term.options.scrollback = n;
    },
    setCursorBlink(on) {
      term.options.cursorBlink = on;
    },
  };
}

function writeXtermLines(term: Terminal, lineCount: number): Promise<void> {
  const sampleLine =
    "\x1b[32mPASS\x1b[0m \x1b[36mapps/desktop/src/components/chat/ChatPane.tsx\x1b[0m — line payload 0123456789abcdef\r\n";
  const batchLines = 200;
  const block = sampleLine.repeat(batchLines);
  const batches = Math.ceil(lineCount / batchLines);
  return new Promise((resolve) => {
    let i = 0;
    const step = () => {
      if (i >= batches) {
        resolve();
        return;
      }
      i += 1;
      term.write(block, step);
    };
    step();
  });
}

function noopBackend(): ChatBackend {
  return {
    start: async () => null,
    send: async () => {},
    interrupt: async () => {},
    answer: async () => {},
    close: async () => {},
  };
}

function makeDiff(i: number): FileChange {
  return {
    path: `/repo/src/service-${i}.ts`,
    kind: "update",
    added: 6,
    removed: 3,
    hunks: [
      {
        old: 20 + i,
        new: 20 + i,
        lines: [
          ` export async function processJob${i}(payload: Record<string, unknown>) {`,
          `-  const raw = JSON.stringify(payload);`,
          `-  if (raw.length === 0) return null;`,
          `-  return raw;`,
          `+  const normalized = Object.keys(payload).sort();`,
          `+  const raw = JSON.stringify(payload, normalized);`,
          `+  if (raw.length === 0) return null;`,
          `+  return { bytes: raw.length, raw };`,
          ` }`,
        ],
      },
    ],
  };
}

const TURN_MARKDOWN = [
  "### Podsumowanie wprowadzonych zmian\n\n",
  "Zaktualizowałem moduł obsługi zdarzeń oraz dodałem testy regresyjne:\n",
  "- poprawione grupowanie ramek podczas streamu,\n",
  "- walidacja limitów pamięci i bezpieczne czyszczenie bufora.\n\n",
  "```typescript\nexport function clampLimit(value: number, max = 10_000): number {\n  return Math.max(0, Math.min(value, max));\n}\n```\n",
].join("");

function feedChatTurns(store: ChatStore, chatId: string, turns: number, toolsPerTurn = 4) {
  for (let t = 0; t < turns; t += 1) {
    store.handleEvent({ chatId, type: "user_message", text: `Zadanie #${t + 1}: popraw moduł service-${t}.ts i uruchom testy.` } as ChatEvent);
    store.handleEvent({ chatId, type: "turn_start" } as ChatEvent);
    store.handleEvent({ chatId, type: "thinking_delta", text: `Sprawdzam zależności i testy dla service-${t}.ts...` } as ChatEvent);
    for (let k = 0; k < toolsPerTurn; k += 1) {
      const id = `t${t}-k${k}`;
      const isEdit = k === toolsPerTurn - 1;
      store.handleEvent({
        chatId,
        type: "tool_call",
        id,
        name: isEdit ? "Edit" : k % 2 === 0 ? "Read" : "Bash",
        input: isEdit
          ? JSON.stringify({ file_path: `/repo/src/service-${t}.ts` })
          : k % 2 === 0
            ? JSON.stringify({ file_path: `/repo/src/file-${k}.ts` })
            : JSON.stringify({ command: `pnpm test service-${t}.test.ts` }),
      } as ChatEvent);
      store.handleEvent({
        chatId,
        type: "tool_result",
        id,
        ok: true,
        output: isEdit
          ? "Updated /repo/src/service.ts"
          : `Output chunk for step ${id}: `.repeat(12),
        changes: isEdit ? [makeDiff(t)] : [],
        ms: 180,
      } as ChatEvent);
    }
    store.handleEvent({ chatId, type: "text_delta", text: TURN_MARKDOWN } as ChatEvent);
    store.handleEvent({ chatId, type: "turn_end", sessionId: `sess-${chatId}`, interrupted: false } as ChatEvent);
  }
  store.flush();
}

// ── Lifecycle ───────────────────────────────────────────────────────────────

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
  console.log("\n=== DESK 2.0 RESOURCE & MEMORY BENCHMARK: ChatUI vs Terminal ===");
  console.log(`GC exposed: ${typeof (globalThis as { gc?: () => void }).gc === "function"}`);
  console.table(rows);
  const outPath = process.env.RESOURCE_JSON_OUT;
  if (outPath) {
    writeFileSync(
      outPath,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          gcExposed: typeof (globalThis as { gc?: () => void }).gc === "function",
          rows,
        },
        null,
        2,
      ),
    );
  }
});

// ── Resource Benchmarks ─────────────────────────────────────────────────────

describe("Desk 2.0 Resources & Memory: ChatUI vs Terminal", () => {
  it("1. Single-session memory curve: xterm.js scrollback cap (2k -> 10k -> 20k -> hidden 200) vs ChatStore growth (10 -> 50 -> 150 turns)", async () => {
    // --- Terminal: real @xterm/xterm 6.0 (120x40) ---
    const tBase = sampleMem();
    const term = new Terminal({ cols: 120, rows: 40, scrollback: FULL_SCROLLBACK, allowProposedApi: true });
    const surface = new TerminalSurface(realXtermSink(term));
    const tEmpty = delta(sampleMem(), tBase);

    await writeXtermLines(term, 2_000);
    const t2k = delta(sampleMem(), tBase);

    await writeXtermLines(term, 8_000); // total 10,000 lines (at FULL_SCROLLBACK)
    const t10k = delta(sampleMem(), tBase);
    const lenAt10k = term.buffer.active.length;

    await writeXtermLines(term, 10_000); // total 20,000 lines (ring buffer capped!)
    const t20k = delta(sampleMem(), tBase);
    const lenAt20k = term.buffer.active.length;

    await surface.setVisible(false); // shrinks scrollback to BACKGROUND_SCROLLBACK (200)
    const tHidden = delta(sampleMem(), tBase);
    const lenHidden = term.buffer.active.length;

    term.dispose();
    const tDisposed = delta(sampleMem(), tBase);

    expect(lenAt10k).toBeLessThanOrEqual(FULL_SCROLLBACK + 40);
    expect(lenAt20k).toBeLessThanOrEqual(FULL_SCROLLBACK + 40);
    expect(lenHidden).toBeLessThanOrEqual(BACKGROUND_SCROLLBACK + 40);

    recordRow("1a. 1 sesja (pusta / start)", "Terminal", tEmpty, 1, "xterm 120x40 (bez WebGL w happy-dom)");
    recordRow("1b. 1 sesja (krótka: 2k linii)", "Terminal", t2k, 1, `buffer=${2040} wierszy`);
    recordRow("1c. 1 sesja (pełna: 10k linii)", "Terminal", t10k, 1, `buffer=${lenAt10k} wierszy (FULL_SCROLLBACK)`);
    recordRow("1d. 1 sesja (długa: 20k linii)", "Terminal", t20k, 1, `buffer=${lenAt20k} wierszy — twardy cap!`);
    recordRow("1e. 1 sesja (schowana w tle)", "Terminal", tHidden, 1, `buffer=${lenHidden} (BACKGROUND_SCROLLBACK=200)`);
    recordRow("1f. 1 sesja (po zamknięciu)", "Terminal", tDisposed, 0, "po term.dispose()");

    // --- ChatUI: real ChatStore (10 -> 50 -> 150 turns, unbounded) ---
    const cBase = sampleMem();
    const store = new ChatStore(noopBackend(), () => 1_000);
    const id = store.create({ id: "mem-chat", cwd: "/repo", projectPath: "/repo", projectName: "repo" });
    store.get(id)!.meta.started = true;

    feedChatTurns(store, id, 10, 4);
    const c10 = delta(sampleMem(), cBase);

    feedChatTurns(store, id, 40, 4); // total 50 turns
    const c50 = delta(sampleMem(), cBase);

    feedChatTurns(store, id, 100, 4); // total 150 turns
    const c150 = delta(sampleMem(), cBase);
    const totalTurns = store.get(id)!.chat.turns.length;

    await store.close(id);
    const cClosed = delta(sampleMem(), cBase);

    expect(totalTurns).toBe(300); // 150 user + 150 agent turns kept in memory
    expect(store.get(id)).toBeUndefined();

    recordRow("1b. 1 sesja (krótka: 10 tur)", "ChatUI", c10, 0, "ChatStore RAM (bez DOM), 40 tooli");
    recordRow("1c. 1 sesja (średnia: 50 tur)", "ChatUI", c50, 0, "ChatStore RAM (bez DOM), 200 tooli");
    recordRow("1d. 1 sesja (długa: 150 tur)", "ChatUI", c150, 0, `ChatStore RAM: ${totalTurns} tur — brak limitu!`);
    recordRow("1f. 1 sesja (po zamknięciu)", "ChatUI", cClosed, 0, "po store.close(id)");
  }, 30_000);

  it("2. Active UI DOM memory footprint: rendered ChatUI conversation (10 vs 30 vs 60 turns) vs Terminal surface", async () => {
    const store = new ChatStore(noopBackend(), () => 2_000);
    const id = store.create({ id: "dom-chat", cwd: "/repo", projectPath: "/repo", projectName: "repo" });
    store.get(id)!.meta.started = true;

    const renderTurns = async (count: number, label: string, windowed = false) => {
      const currentAgentTurns = store.get(id)!.chat.turns.filter((t) => t.role === "agent").length;
      if (count > currentAgentTurns) {
        feedChatTurns(store, id, count - currentAgentTurns, 4);
      }
      // Reset to an empty DOM before sampling so every stage measures cleanly from 0 nodes.
      await act(async () => {
        root.render(null);
      });
      const allTurns = store.get(id)!.chat.turns;
      const turns = windowed ? allTurns.slice(-INITIAL_VISIBLE_TURNS) : allTurns;
      const base = sampleMem();
      await act(async () => {
        root.render(
          <div>
            {turns.map((turn) =>
              turn.role === "user" ? (
                <div key={turn.id} className="user-turn">
                  {turn.text}
                </div>
              ) : (
                <AnswerParts
                  key={turn.id}
                  chatId={id}
                  turnId={turn.id}
                  blocks={turn.blocks as Block[]}
                  view="normal"
                  root="/repo"
                  running={false}
                />
              ),
            )}
          </div>,
        );
      });
      const used = delta(sampleMem(), base);
      const nodes = host.querySelectorAll("*").length;
      recordRow(
        label,
        "ChatUI",
        used,
        nodes,
        windowed
          ? `${count} par tur (okno ChatPane: ostatnie ${INITIAL_VISIBLE_TURNS} wpisów w DOM)`
          : `${count} par tur (pełny DOM bez okna)`,
      );
      return nodes;
    };

    const nodes10 = await renderTurns(10, "2a. Widok aktywny DOM (10 par tur)");
    const nodes30 = await renderTurns(30, "2b. Widok aktywny DOM (30 par tur)");
    const nodes60Full = await renderTurns(60, "2c. Widok aktywny DOM (60 par tur — pełny)");
    const nodes60Windowed = await renderTurns(60, "2d. Widok aktywny DOM (60 par tur — okno ChatPane)", true);

    expect(nodes30).toBeGreaterThan(nodes10 * 2);
    expect(nodes60Full).toBeGreaterThan(nodes30 * 1.5);
    expect(nodes60Windowed).toBeLessThan(nodes60Full * 0.35);
  }, 90_000);

  it("3. Multi-session scaling (10 open sessions): 1 visible + 9 hidden Terminals vs 10 ChatUI threads in memory", async () => {
    const N = 10;

    // --- 10 real @xterm/xterm sessions (1 visible 10k lines, 9 hidden 200 lines) ---
    const tBase = sampleMem();
    const terms: Terminal[] = [];
    const surfaces: TerminalSurface[] = [];
    for (let i = 0; i < N; i += 1) {
      const term = new Terminal({ cols: 120, rows: 40, scrollback: FULL_SCROLLBACK, allowProposedApi: true });
      const surface = new TerminalSurface(realXtermSink(term));
      await writeXtermLines(term, 4_000);
      if (i > 0) {
        await surface.setVisible(false);
        // Simulate 100 KB of background output queued while hidden
        surface.push(new Uint8Array(100 * 1024));
      }
      terms.push(term);
      surfaces.push(surface);
    }
    const t10 = delta(sampleMem(), tBase);
    const pendingKb = surfaces.reduce((sum, s) => sum + s.pendingBytes, 0) / 1024;
    for (const term of terms) term.dispose();
    const t10AfterDispose = delta(sampleMem(), tBase);

    // --- 10 ChatUI threads (each 40 turns + tools + diffs in ChatStore) ---
    const cBase = sampleMem();
    const store = new ChatStore(noopBackend(), () => 3_000);
    const ids: string[] = [];
    for (let i = 0; i < N; i += 1) {
      const id = store.create({ id: `multi-${i}`, cwd: `/repo-${i}`, projectPath: `/repo-${i}`, projectName: `repo-${i}` });
      store.get(id)!.meta.started = true;
      feedChatTurns(store, id, 40, 4);
      ids.push(id);
    }
    const c10 = delta(sampleMem(), cBase);
    for (const id of ids) await store.close(id);
    const c10AfterClose = delta(sampleMem(), cBase);

    expect(pendingKb).toBe(900);
    expect(store.getSnapshot()).toHaveLength(0);

    recordRow(
      "3a. 10 otwartych sesji (RAM JS)",
      "Terminal",
      t10,
      1,
      `1 widoczny + 9 w tle (bufor tła ${pendingKb.toFixed(0)} KB; po dispose=${t10AfterDispose.totalJsMb} MB)`,
    );
    recordRow(
      "3a. 10 otwartych sesji (RAM JS)",
      "ChatUI",
      c10,
      0,
      `10 wątków × 40 tur w ChatStore (po close=${c10AfterClose.totalJsMb} MB)`,
    );
  }, 45_000);
});
