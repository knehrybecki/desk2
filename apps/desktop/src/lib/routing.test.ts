import { describe, expect, it } from "vitest";
import { statusSegments, validateRoutingRules } from "./routing";
import { draftFromSpec, specFromDraft } from "../routes/automationsModel";
import { AGENTS as WORKFLOW_AGENTS, fromTemplate, patchNode, TEMPLATES } from "../routes/workflowModel";

describe("Auto and the real status bar", () => {
  it("keeps manual models, Auto, and token budgets when editing a bot", () => {
    const d = draftFromSpec("/project");
    const s = specFromDraft({ ...d, agent: "auto", model: "sonnet", effort: "high", tokenBudget: "1000" });
    expect(s).toMatchObject({ agent: "auto", model: "sonnet", effort: "high", tokenBudget: 1000 });
    expect(draftFromSpec("/project", s)).toMatchObject({ model: "sonnet", effort: "high", tokenBudget: "1000" });
  });
  it("does not invent empty status readings or treat an available update as downloaded", () => {
    expect(statusSegments({ usage: [], active: 0, coffee: "off", ports: [], servers: 0, containers: 0, downloaded: null })).toEqual([]);
    const segs = statusSegments({
      usage: [
        { agent: "claude", windows: [{ label: "5h", usedPercent: 30, resetsAt: 0 }, { label: "7d", usedPercent: 45, resetsAt: 0 }] },
        { agent: "claude", windows: [{ label: "5h", usedPercent: 82, resetsAt: 1735000000 }] },
        { agent: "agy", windows: [{ label: "5h", usedPercent: 70, resetsAt: 999 }] },
      ],
      active: 2, coffee: "awake", ports: [3000], servers: 1, containers: 3, downloaded: "2.1.0",
    });
    expect(segs.map(s => s.id)).toEqual(["usage-claude", "usage-agy", "coffee", "active", "ports", "servers", "docker", "update"]);
    expect(segs[0]).toMatchObject({ agent: "claude", maxPercent: 82, text: "82%" });
    expect(segs[0].title).toContain("claude #1");
    expect(segs[0].title).toContain("claude #2");
  });
  it("rejects malformed or option-like routing rules", () => {
    expect(() => validateRoutingRules(JSON.stringify([{ agent: "claude", model: "--bad" }]))).toThrow();
    expect(validateRoutingRules(JSON.stringify([{ agent: "claude", model: "sonnet", effort: "high" }]))[0].model).toBe("sonnet");
  });
  it("retains workflow model, effort and both budgets without changing approval or permissions", () => {
    const wf = { ...fromTemplate(TEMPLATES[0], "/project", "project"), tokenBudget: 50_000 };
    const previous = wf.nodes[0];
    const next = patchNode(wf, previous.id, { agent: "auto", model: "", effort: "", tokenBudget: 20_000 });
    expect(next.tokenBudget).toBe(50_000);
    expect(next.nodes[0]).toMatchObject({ agent: "auto", tokenBudget: 20_000, mode: previous.mode, requireApproval: previous.requireApproval });
    expect(WORKFLOW_AGENTS.map(a => a.id)).toContain("auto");
  });
  it("does not drop an explicitly chosen account while editing a bot", () => {
    const spec = specFromDraft({ ...draftFromSpec("/project"), accountId: "claude-studio" });
    expect(specFromDraft(draftFromSpec("/project", spec)).accountId).toBe("claude-studio");
    expect(specFromDraft({ ...draftFromSpec("/project", spec), agent: "auto" }).accountId).toBe("");
  });
});
