import { describe, expect, it } from "vitest";
import {
  buildTreeNodes,
  classifyFile,
  filterTreeNodes,
  findFirstMatchLine,
  joinProjectPath,
  mergeDirEntries,
  normalizePreviewUrl,
  parseDelimitedRows,
  parseMarkdownBlocks,
  pushRecentFile,
  putBufferSource,
  resolveMarkdownLink,
  stepBufferHistory,
} from "./filesModel";

describe("files model", () => {
  it("builds sorted tree nodes with lazy directories and merges expansions", () => {
    const nodes = buildTreeNodes(["README.md", "src/main.ts", "node_modules/", "src/a.ts"]);
    expect(nodes.map((n) => `${n.path}${n.lazy ? "/" : ""}`)).toEqual([
      "node_modules/",
      "src",
      "src/a.ts",
      "src/main.ts",
      "README.md",
    ]);
    const merged = mergeDirEntries(["src/a.ts", "node_modules/"], "node_modules", [
      "node_modules/pkg/",
      "node_modules/index.js",
    ]);
    expect(merged).toContain("node_modules/index.js");
    expect(merged).not.toContain("node_modules/");
    const expandedNodes = buildTreeNodes(merged);
    expect(expandedNodes.find((n) => n.path === "node_modules")?.lazy).toBe(false);
    expect(expandedNodes.find((n) => n.path === "node_modules/pkg")?.lazy).toBe(true);
  });

  it("filters tree nodes by path and hides descendants of collapsed folders", () => {
    const nodes = buildTreeNodes(["src/a/one.ts", "src/b/two.ts", "README.md"]);
    expect(filterTreeNodes(nodes, { src: true }, "").map((n) => n.path)).toEqual([
      "src",
      "src/a",
      "src/b",
      "README.md",
    ]);
    expect(filterTreeNodes(nodes, {}, "two").map((n) => n.path)).toEqual([
      "src",
      "src/b",
      "src/b/two.ts",
    ]);
    expect(filterTreeNodes(nodes, {}, "?needle")).toEqual([]);
  });

  it("classifies extensions and joins project paths safely", () => {
    expect(classifyFile("docs/plan.md")).toBe("markdown");
    expect(classifyFile("src/app.tsx")).toBe("code");
    expect(classifyFile("data/orders.csv")).toBe("csv");
    expect(classifyFile("public/logo.png")).toBe("image");
    expect(classifyFile("docs/spec.pdf")).toBe("pdf");
    expect(classifyFile("index.html")).toBe("html");
    expect(joinProjectPath("/repo/app/", "/src/main.ts")).toBe("/repo/app/src/main.ts");
    expect(joinProjectPath("C:\\repo\\app\\", "src/main.ts")).toBe("C:\\repo\\app\\src\\main.ts");
  });

  it("parses markdown headings, task progress, mermaid diagrams, tables and links", () => {
    const md = [
      "# Plan",
      "See [app](../src/app.ts).",
      "```mermaid",
      "flowchart LR",
      "Webhook --> Queue --> CRM",
      "```",
      "## Tasks",
      "- [x] First",
      "- [ ] Second",
      "| Case | Result |",
      "| --- | --- |",
      "| Retry | Ok |",
    ].join("\n");
    const files = new Set(["docs/plan.md", "src/app.ts"]);
    expect(resolveMarkdownLink("docs/plan.md", "../src/app.ts", files)).toBe("src/app.ts");
    const blocks = parseMarkdownBlocks(md, "docs/plan.md", files);
    expect(blocks.find((b) => b.hero)?.text).toBe("Plan");
    expect(blocks.find((b) => b.heading)?.count).toBe("1 / 2");
    expect(blocks.find((b) => b.diagram)?.queue).toBe("Queue");
    expect(blocks.find((b) => b.table)?.rows?.[0].cells[0].text).toBe("Retry");
  });

  it("handles CSV rows, recent files, content match line, URLs, and undo/redo", () => {
    const rows = parseDelimitedRows('Id,Name,Status\n1,"A, B",Wysłane');
    expect(rows[1][1].text).toBe("A, B");
    expect(rows[1][2].isBadge).toBe(true);

    expect(pushRecentFile(["a.ts", "b.ts"], "b.ts", 2)).toEqual(["b.ts", "a.ts"]);
    expect(findFirstMatchLine("alpha\nbeta needle\ngamma", "NEEDLE")).toBe(2);
    expect(normalizePreviewUrl("localhost:5173")).toBe("http://localhost:5173");
    expect(normalizePreviewUrl("localhost:5173/zamowienia")).toBe("http://localhost:5173/zamowienia");
    expect(normalizePreviewUrl("127.0.0.1:3000/api")).toBe("http://127.0.0.1:3000/api");
    expect(normalizePreviewUrl("10.0.0.10:8080")).toBe("http://10.0.0.10:8080");
    expect(normalizePreviewUrl("[::1]:8080/health")).toBe("http://[::1]:8080/health");
    expect(normalizePreviewUrl("https://example.com")).toBe("https://example.com");
    expect(normalizePreviewUrl("http://example.com/foo")).toBe("http://example.com/foo");
    expect(normalizePreviewUrl("http://private/report.md")).toBe("http://private/report.md");

    for (const nonUrl of [
      "app.vue",
      "Main.java",
      "docs/readme",
      "example.com/foo",
      "private/report.md",
      "docs/README.md",
      "README.md",
      "src/main.ts",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "C:\\repo\\a.md",
      "1.2",
      "999.999.999.999",
      "http://bad url",
    ]) {
      expect(normalizePreviewUrl(nonUrl), nonUrl).toBeNull();
    }

    const b0 = { source: "v1", saved: "v1", past: [], future: [] };
    const b1 = putBufferSource(b0, "v2");
    expect(stepBufferHistory(b1, true).source).toBe("v1");
    expect(stepBufferHistory(stepBufferHistory(b1, true), false).source).toBe("v2");
  });
});
