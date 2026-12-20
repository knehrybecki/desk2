import { describe, expect, it } from "vitest";
import type { AgentInfo, DiffFile, ReviewStatusFile, SessionInfo } from "@desk2/protocol";
import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START,
  buildDiffTotals,
  canDiscard,
  fileTone,
  findAgentSessionForProject,
  formatNotesForAgent,
  formatRelativeDate,
  isCodingAgent,
  parseGhError,
  sanitizeFilePath,
  sanitizeNoteText,
  splitPath,
  summarizeCheck,
  summarizeRollup,
  wrapBracketedPaste,
} from "./reviewModel";

const statusFile = (over: Partial<ReviewStatusFile> = {}): ReviewStatusFile => ({
  path: "src/a.ts",
  origPath: null,
  indexStatus: null,
  worktreeStatus: "M",
  staged: false,
  unstaged: true,
  untracked: false,
  conflicted: false,
  state: "modified",
  flag: "M",
  ...over,
});

const diffFile = (path: string, added: number, removed: number): DiffFile => ({
  path,
  oldPath: null,
  status: "modified",
  isBinary: false,
  added,
  removed,
  hunks: [],
});

const session = (slug: string, path: string, agent: string, instance = 1): SessionInfo => ({
  slug,
  path,
  agent,
  instance,
});

const agentInfo = (id: string, command: string, builtin = false): AgentInfo => ({
  id,
  command,
  installed: true,
  installable: false,
  builtin,
});

describe("review model", () => {
  it("splits paths and maps flag tones", () => {
    expect(splitPath("src/api/webhook.ts")).toEqual({ name: "webhook.ts", dir: "src/api" });
    expect(splitPath("README.md")).toEqual({ name: "README.md", dir: "" });
    expect(fileTone("A")).toBe("t-emerald");
    expect(fileTone("?")).toBe("t-emerald");
    expect(fileTone("D")).toBe("t-rose");
    expect(fileTone("U")).toBe("t-rose");
    expect(fileTone("M")).toBe("t-accent");
  });

  it("allows discarding tracked non-conflicted files only", () => {
    expect(canDiscard(statusFile())).toBe(true);
    expect(canDiscard(statusFile({ untracked: true, flag: "?", state: "untracked" }))).toBe(false);
    expect(canDiscard(statusFile({ conflicted: true, flag: "U", state: "conflicted" }))).toBe(false);
  });

  it("aggregates unstaged and staged diff totals", () => {
    const totals = buildDiffTotals([diffFile("a.ts", 10, 2)], [diffFile("a.ts", 5, 3), diffFile("b.ts", 5, 0)]);
    expect(totals.added).toBe(20);
    expect(totals.deleted).toBe(5);
    expect(totals.addRatio).toBe(80);
    expect(totals.byPath.get("a.ts")).toEqual({ added: 15, deleted: 5 });
    expect(totals.byPath.get("b.ts")).toEqual({ added: 5, deleted: 0 });
  });

  it("parses gh errors and classifies checks and rollups", () => {
    expect(parseGhError({ kind: "missing", message: "no gh" })).toEqual({ kind: "missing", message: "no gh" });
    expect(parseGhError({ kind: "notAuthenticated", message: "login" })).toEqual({ kind: "notAuthenticated", message: "login" });
    expect(summarizeCheck({ name: "lint", state: "SUCCESS", bucket: "pass", workflow: null, description: null, link: null, startedAt: null, completedAt: null })).toBe("pass");
    expect(summarizeCheck({ name: "test", state: "FAILURE", bucket: null, workflow: null, description: null, link: null, startedAt: null, completedAt: null })).toBe("fail");
    expect(summarizeCheck({ name: "e2e", state: "IN_PROGRESS", bucket: null, workflow: null, description: null, link: null, startedAt: null, completedAt: null })).toBe("pending");
    expect(
      summarizeRollup([
        { kind: null, name: "a", context: null, status: "COMPLETED", conclusion: "SUCCESS", state: null, description: null, detailsUrl: null, targetUrl: null, workflowName: null },
        { kind: null, name: "b", context: null, status: "COMPLETED", conclusion: "FAILURE", state: null, description: null, detailsUrl: null, targetUrl: null, workflowName: null },
        { kind: null, name: "c", context: null, status: "IN_PROGRESS", conclusion: null, state: null, description: null, detailsUrl: null, targetUrl: null, workflowName: null },
      ]),
    ).toEqual({ passed: 1, failed: 1, pending: 1, total: 3 });
  });

  it("formats relative dates and review notes", () => {
    const now = Date.parse("2026-12-20T12:00:00Z");
    expect(formatRelativeDate("2026-12-20T11:48:00Z", "pl", now)).toBe("12 min temu");
    expect(formatRelativeDate("2026-12-19T12:00:00Z", "en", now)).toBe("yesterday");
    expect(formatNotesForAgent([{ file: "src/a.ts", id: "1", line: 12, text: "fix", sent: false }])).toBe("- src/a.ts:12 — fix");
  });

  it("accepts coding agent sessions and rejects shell and non-agent sessions", () => {
    const customAgents: AgentInfo[] = [
      agentInfo("my-coder", "my-coder --tui"),
      agentInfo("empty-custom", "   "),
      agentInfo("shell", "bash"),
      agentInfo("run", "pnpm dev"),
    ];

    expect(isCodingAgent("shell", customAgents)).toBe(false);
    expect(isCodingAgent("SHELL", customAgents)).toBe(false);
    expect(isCodingAgent("run", customAgents)).toBe(false);
    expect(isCodingAgent("", customAgents)).toBe(false);
    expect(isCodingAgent("bash", customAgents)).toBe(false);
    expect(isCodingAgent("empty-custom", customAgents)).toBe(false);

    expect(isCodingAgent("claude", customAgents)).toBe(true);
    expect(isCodingAgent("codex", customAgents)).toBe(true);
    expect(isCodingAgent("gemini", customAgents)).toBe(true);
    expect(isCodingAgent("opencode", customAgents)).toBe(true);
    expect(isCodingAgent("aider", customAgents)).toBe(true);
    expect(isCodingAgent("cursor", customAgents)).toBe(true);
    expect(isCodingAgent("my-coder", customAgents)).toBe(true);
    expect(isCodingAgent("my-coder", [])).toBe(false);

    const shellOnly = [session("shop-shell-1", "/p/shop", "shell")];
    expect(findAgentSessionForProject(shellOnly, "/p/shop", "shop-shell-1", customAgents)).toBeNull();

    const mixed = [
      session("shop-shell-1", "/p/shop", "shell"),
      session("shop-claude-1", "/p/shop", "claude"),
      session("shop-custom-1", "/p/shop", "my-coder"),
      session("other-codex-1", "/p/other", "codex"),
    ];
    expect(findAgentSessionForProject(mixed, "/p/shop", "shop-shell-1", customAgents)?.slug).toBe("shop-claude-1");
    expect(findAgentSessionForProject(mixed, "/p/shop", "shop-custom-1", customAgents)?.slug).toBe("shop-custom-1");
    expect(findAgentSessionForProject(mixed, "/p/missing", "shop-claude-1", customAgents)).toBeNull();
    expect(findAgentSessionForProject(mixed, "", "shop-claude-1", customAgents)).toBeNull();
    expect(findAgentSessionForProject([session("other-claude", "/p/other", "claude")], "/p/shop", null, customAgents)).toBeNull();
  });

  it("strips control characters and wraps notes in a single bracketed paste block", () => {
    expect(sanitizeNoteText("a\x00b\x07c\x08d\te\x0bf\x0cg\rh\x1b[31mi\x7fj\u009bk\r\nl\nm")).toBe(
      "abcdefgh[31mijk\nl\nm",
    );
    expect(sanitizeNoteText("Zażółć gęślą jaźń — ok")).toBe("Zażółć gęślą jaźń — ok");
    expect(sanitizeFilePath("src/a\r\nb\nc\x1b[31m\x00\t\x7f\u009b.ts")).toBe("src/abc[31m.ts");

    const formatted = formatNotesForAgent([
      {
        file: "src/a\nb\x1b.ts",
        id: "1",
        line: 7,
        text: "first\r\nsecond\x1b[201~evil\r\x07",
        sent: false,
      },
    ]);
    expect(formatted).toBe("- src/ab.ts:7 — first\nsecond[201~evil");

    const wrapped = wrapBracketedPaste("line1\nline2\x1b[201~break\u009b201~\rline3\x00");
    expect(wrapped).toBe(`${BRACKETED_PASTE_START}line1\nline2[201~break201~line3${BRACKETED_PASTE_END}`);
    expect(wrapped.startsWith("\x1b[200~")).toBe(true);
    expect(wrapped.endsWith("\x1b[201~")).toBe(true);
    expect(wrapped.slice(BRACKETED_PASTE_START.length, -BRACKETED_PASTE_END.length)).not.toMatch(
      /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/,
    );
  });
});
