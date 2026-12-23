import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClipGate } from "./clipGate";
import { BLOCKED_EVERY_MS, clipPreview, programCopy, watchClipNotices, type ClipNotice } from "./clipNotice";

let seen: ClipNotice[];
let stop: () => void;
beforeEach(() => { seen = []; stop = watchClipNotices((n) => seen.push(n)); });
afterEach(() => stop());

describe("programCopy", () => {
  it("tells what a program copied, once", async () => {
    const gate = new ClipGate();
    const write = vi.fn(async () => {});
    gate.input(1000);
    await programCopy(gate, "crm", "npm test", write, 1100);
    await programCopy(gate, "crm", "npm test", write, 1200);
    expect(write).toHaveBeenCalledExactlyOnceWith("npm test");
    expect(seen).toEqual([{ kind: "copied", preview: "npm test" }]);
  });

  it("warns about a blocked write, but does not flood the screen", async () => {
    const gate = new ClipGate();
    const write = vi.fn(async () => {});
    await programCopy(gate, "crm", "a", write, 100_000);
    await programCopy(gate, "crm", "b", write, 100_500);
    expect(seen).toEqual([{ kind: "blocked", name: "crm" }]);
    await programCopy(gate, "crm", "c", write, 100_000 + BLOCKED_EVERY_MS);
    expect(seen).toHaveLength(2);
    expect(write).not.toHaveBeenCalled();
  });

  it("does not claim a copy that failed", async () => {
    const gate = new ClipGate();
    gate.input(1000);
    await programCopy(gate, "crm", "a", async () => { throw new Error("no clipboard"); }, 1100);
    expect(seen).toEqual([]);
  });
});

describe("clipPreview", () => {
  it("shows line ends, drops hidden characters and cuts a long text", () => {
    expect(clipPreview("ls\n  rm -rf x\n")).toBe("ls ⏎ rm -rf x");
    expect(clipPreview("a\u202eb\u0007\u200bc")).toBe("abc");
    expect(clipPreview("x".repeat(61))).toBe(`${"x".repeat(60)}…`);
  });
});
