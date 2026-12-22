import { describe, expect, it } from "vitest";
import { fileEdits, filePath, panelSettings, visibleTree, highlight } from "./model";
import type { Turn } from "@/lib/chatModel";

describe("session file panel", () => {
  it("accepts only project file paths, strips line links and rejects private paths", () => {
    expect(filePath("/work/project", "/work/project/src/a.ts:12:3")).toBe("src/a.ts");
    expect(filePath("/work/project", "./README.md")).toBe("README.md");
    for (const p of ["../secret", "/work/project-other/a", "file:///etc/passwd", ".env", ".git/config", "a/.ssh/key", "a/../secret", "a\\..\\secret", "https://example.test/a.ts"]) expect(filePath("/work/project", p)).toBeNull();
  });
  it("remembers a bounded panel separately per session", () => {
    expect(panelSettings({ open: true, width: 9000, selected: "a.ts" })).toEqual({ open: true, width: 760, selected: "a.ts" });
    expect(panelSettings(undefined)).toEqual({ open: false, width: 420, selected: "" });
  });
  it("keeps tree directories and searches paths without dropping git state", () => {
    const rows = [{ path: "src/a.ts", status: "M", size: 3, modified: "1" }, { path: "README.md", status: "", size: 5, modified: "1" }];
    expect(visibleTree(rows, "", new Set())).toEqual([{ path: "src", directory: true, depth: 0, name: "src", status: "" }, { ...rows[1], directory: false, depth: 0, name: "README.md" }]);
    expect(visibleTree(rows, "a.ts", new Set()).map(x => x.path)).toEqual(["src", "src/a.ts"]);
  });
  it("attributes only successful file-writing tools, not reads or a shell guess", () => {
    const turns: Turn[] = [{ id: "a", role: "agent", at: 1, endedAt: 2, running: false, interrupted: false, error: null, blocks: [
      { kind: "tool", id: "1", name: "Write", input: '{"content":"truncated…', filePaths: ["/work/project/new.md"], recordedAt: 123, status: "ok" },
      { kind: "tool", id: "2", name: "Read", input: '{"file_path":"read.md"}', status: "ok" },
      { kind: "tool", id: "3", name: "Edit", input: '{"file_path":"failed.md"}', status: "error" },
      { kind: "tool", id: "4", name: "Write", input: '{"file_path":"../private"}', status: "ok" },
      { kind: "tool", id: "5", name: "apply_patch", input: "*** Begin Patch\n*** Add File: src/new.ts\n+x\n*** End Patch", status: "ok" },
      { kind: "tool", id: "6", name: "file_change", input: "[]", filePaths: ["src/agent.ts"], recordedAt: 234, status: "ok" },
      { kind: "tool", id: "7", name: "Write", input: "{}", filePaths: ["src/new.ts"], recordedAt: 345, status: "ok" },
      { kind: "tool", id: "8", name: "Edit", input: "{}", filePaths: ["src/failed.ts"], recordedAt: 456, status: "error" },
      { kind: "tool", id: "9", name: "Edit", input: '{"file_path":"old.md"}', status: "ok" },
      { kind: "tool", id: "10", name: "replace", input: "{}", status: "ok", changes: [{ path: "/work/project/was.ts", moved: "/work/project/is.ts", kind: "update", added: 0, removed: 0, hunks: [] }] },
      { kind: "tool", id: "11", name: "file_change", input: "[]", output: '[{"path":"told.ts"}]', status: "ok" },
    ] }];
    expect(fileEdits("/work/project", turns)).toEqual({
      paths: ["is.ts", "new.md", "old.md", "src/agent.ts", "src/new.ts", "told.ts", "was.ts"],
      edits: [{ path: "new.md", at: 123 }, { path: "src/agent.ts", at: 234 }, { path: "src/new.ts", at: 345 }],
    });
  });
  it("highlights tokens as data, never HTML", () => {
    const text = 'const title = "<script>x</script>"; // comment';
    const tokens = highlight(text);
    expect(tokens.map(x => x.text).join("")).toBe(text);
    expect(tokens.find(x => x.text === "const")?.kind).toBe("keyword");
    expect(tokens.some(x => x.kind === "string")).toBe(true);
  });
});
