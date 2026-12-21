import { describe, expect, it } from "vitest";
import { agentTargets, formatSelection, selectionRef } from "./sendSelection";

describe("send selection to agent", () => {
  it("names a range of file lines with path and numbers", () => {
    const ref = selectionRef("src/a.ts", [{ n: 12, text: "const a = 1;" }, { n: 13, text: "" }, { n: 14, text: "const b = 2;" }]);
    expect(ref).toEqual({ path: "src/a.ts", start: 12, end: 14, text: "const a = 1;\n\nconst b = 2;" });
    expect(formatSelection(ref!)).toBe("src/a.ts:12-14\n```\nconst a = 1;\n\nconst b = 2;\n```\n");
  });
  it("a single line has no range", () => {
    const ref = selectionRef("a.ts", [{ n: 7, text: "x" }]);
    expect(formatSelection(ref!)).toBe("a.ts:7\n```\nx\n```\n");
  });
  it("diff lines keep their signs, deleted lines do not move the range", () => {
    const ref = selectionRef("a.ts", [{ n: null, text: "old", sign: "-" }, { n: 5, text: "new", sign: "+" }, { n: 6, text: "same", sign: " " }]);
    expect(ref).toEqual({ path: "a.ts", start: 5, end: 6, text: "-old\n+new\n same" });
  });
  it("only deleted lines still send, as the first number of the old file is unknown", () => {
    const ref = selectionRef("a.ts", [{ n: null, text: "old", sign: "-" }]);
    expect(ref).toMatchObject({ start: 0, end: 0 });
    expect(formatSelection(ref!)).toBe("a.ts (deleted lines)\n```\n-old\n```\n");
  });
  it("refuses an empty selection or a missing path", () => {
    expect(selectionRef("a.ts", [])).toBeNull();
    expect(selectionRef("", [{ n: 1, text: "x" }])).toBeNull();
  });
  it("does not let selected text close the fence", () => {
    const out = formatSelection({ path: "a.md", start: 1, end: 1, text: "```js\nx\n```" });
    expect(out.startsWith("a.md:1\n````\n")).toBe(true);
    expect(out.endsWith("\n````\n")).toBe(true);
  });
  it("lists agent sessions with the active one first and no shells", () => {
    const s = [
      { slug: "a", agent: "shell" },
      { slug: "b", agent: "claude" },
      { slug: "c", agent: "codex" },
    ];
    expect(agentTargets(s, "c").map((x) => x.slug)).toEqual(["c", "b"]);
    expect(agentTargets(s, "a").map((x) => x.slug)).toEqual(["b", "c"]);
    expect(agentTargets([{ slug: "a", agent: "shell" }], "a")).toEqual([]);
  });
});
