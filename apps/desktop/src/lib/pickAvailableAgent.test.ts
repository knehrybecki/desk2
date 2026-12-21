import { describe, expect, it } from "vitest";
import type { AccountUsage, AgentInfo } from "@desk2/protocol";
import { isRateLimitError, selectBestAvailableAgent } from "./pickAvailableAgent";

const AGENTS = [
  { id: "claude", installed: true },
  { id: "codex", installed: true },
  { id: "gemini", installed: true },
];

describe("selectBestAvailableAgent", () => {
  it("skips exhausted Claude #1 (100%) and picks Claude #2 or Codex with free quota", () => {
    const usage: AccountUsage[] = [
      { accountId: "claude-default", agent: "claude", windows: [{ label: "5h", usedPercent: 100, resetsAt: 999 }] },
      { accountId: "claude-2", agent: "claude", windows: [{ label: "5h", usedPercent: 12, resetsAt: 999 }] },
      { accountId: "codex-default", agent: "codex", windows: [{ label: "5h", usedPercent: 35, resetsAt: 999 }] },
    ];
    const pick = selectBestAvailableAgent(usage, AGENTS);
    expect(pick.agent).toBe("claude");
    expect(pick.accountId).toBe("claude-2");
    expect(pick.usedPercent).toBe(12);
  });

  it("falls back to Codex GPT-6.2-Sol when all Claude accounts are exhausted", () => {
    const usage: AccountUsage[] = [
      { accountId: "claude-default", agent: "claude", windows: [{ label: "5h", usedPercent: 100, resetsAt: 999 }] },
      { accountId: "codex-default", agent: "codex", windows: [{ label: "5h", usedPercent: 18, resetsAt: 999 }] },
      { accountId: "gemini-default", agent: "gemini", windows: [{ label: "5h", usedPercent: 40, resetsAt: 999 }] },
    ];
    const pick = selectBestAvailableAgent(usage, AGENTS);
    expect(pick.agent).toBe("codex");
    expect(pick.model).toBe("gpt-6.2-sol");
  });

  it("respects preferredAgent and does not let empty-windows Gemini override Codex", () => {
    const usage: AccountUsage[] = [
      { accountId: "codex-default", agent: "codex", windows: [{ label: "5h", usedPercent: 14, resetsAt: 999 }] },
      { accountId: "gemini-default", agent: "gemini", windows: [] },
    ];
    const pick = selectBestAvailableAgent(usage, AGENTS, new Set(), "codex");
    expect(pick.agent).toBe("codex");
    expect(pick.model).toBe("gpt-6.2-sol");
  });

  it("detects rate-limit and reset errors reliably", () => {
    expect(isRateLimitError("You hit your limit · resets 10pm (Europe/Warsaw)")).toBe(true);
    expect(isRateLimitError("HTTP 429 rate limit exceeded")).toBe(true);
    expect(isRateLimitError("Network timeout")).toBe(false);
  });
});
