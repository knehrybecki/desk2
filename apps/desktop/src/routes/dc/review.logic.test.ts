import { describe, expect, it, vi } from "vitest";
import type { DiffFile, ReviewStatusFile } from "@desk2/protocol";
import { Component } from "./review.logic";

const file: ReviewStatusFile = {
  path: "src/edit.ts", origPath: null, indexStatus: null, worktreeStatus: "M",
  staged: false, unstaged: true, untracked: false, conflicted: false, state: "modified", flag: "M",
};
const patch: DiffFile = {
  path: file.path, status: "modified", oldPath: null, isBinary: false, added: 1, removed: 1,
  hunks: [{
    header: "@@ -5 +5 @@", oldStart: 5, oldLines: 1, newStart: 5, newLines: 1,
    lines: [
      { kind: "del", content: "previous", oldLine: 5, newLine: null, noNewline: false },
      { kind: "add", content: "next", oldLine: null, newLine: 5, noNewline: false },
    ],
  }],
};

function review() {
  const sendNotesToAgent = vi.fn<(text: string) => Promise<void>>();
  const stageHunk = vi.fn().mockResolvedValue(undefined);
  const component = new Component({
    status: { files: [file] }, projectPath: "/project", unstagedDiffs: [patch],
    canSend: true, actions: { sendNotesToAgent, stageHunk },
  });
  return { component, sendNotesToAgent, stageHunk };
}

const pr = {
  number: 61, title: "Docs", headRefName: "docs/fresh", author: null, isDraft: false,
  reviewDecision: null, statusCheckRollup: [], url: "https://github.com/acme/repo/pull/61",
};
const prPatch: DiffFile = { ...patch, path: "docs/guide.md", added: 4, removed: 2 };

function withPr(files: ReviewStatusFile[], extra = {}) {
  const actions = { selectPr: vi.fn(), pickFile: vi.fn(), sendNotesToAgent: vi.fn().mockResolvedValue(undefined) };
  const component = new Component({
    status: { files }, projectPath: "/project", unstagedDiffs: files.length ? [patch] : [],
    prs: [pr], selectedPrNumber: 61, prDiffs: [prPatch], canSend: true, actions, ...extra,
  });
  return { component, actions };
}

describe("pull request changes", () => {
  it("shows the pull request when there are no local changes", () => {
    const v = withPr([]).component.renderVals();
    expect(v.showsPr).toBe(true);
    expect(v.files.map((f: { path: string }) => f.path)).toEqual(["docs/guide.md"]);
    expect([v.count, v.added, v.deleted]).toEqual([1, 4, 2]);
    expect(v.activePathLabel).toBe("docs/guide.md");
    expect(v.hunks).toHaveLength(1);
  });

  it("starts with local changes and opens the pull request after a click", () => {
    const { component, actions } = withPr([file]);
    expect(component.renderVals().files[0].path).toBe("src/edit.ts");
    component.renderVals().prs[0].select();
    expect(actions.selectPr).toHaveBeenCalledWith(61);
    expect(component.renderVals().files[0].path).toBe("docs/guide.md");
    component.renderVals().showLocal();
    expect(component.renderVals().files[0].path).toBe("src/edit.ts");
  });

  it("offers no index actions on a pull request", () => {
    const v = withPr([]).component.renderVals();
    expect([v.canStageActive, v.canUnstageActive, v.canDiscardActive, v.showModes]).toEqual([false, false, false, false]);
    expect(v.hunks[0].canStage).toBe(false);
    expect(v.hunks[0].lines.some((l: { canStageLine: boolean }) => l.canStageLine)).toBe(false);
  });

  it("tells the agent which pull request a comment is about", async () => {
    const { component, actions } = withPr([]);
    component.renderVals().hunks[0].lines[1].edit();
    component.renderVals().typeNote({ target: { value: "Fix it" } });
    component.renderVals().addNote();
    component.renderVals().sendNotes();
    await vi.waitFor(() => expect(component.renderVals().busy).toBe(false));
    expect(actions.sendNotesToAgent).toHaveBeenCalledWith("- PR #61 docs/guide.md:5 [ next] — Fix it");
  });

  it("says when the pull request is loading or cannot be read", () => {
    expect(withPr([], { prDiffs: [], prDiffLoading: true }).component.renderVals().diffNotice).toBe("Wczytuję zmiany z PR…");
    const failed = withPr([], { prDiffs: [], prDiffError: { kind: "commandFailed", message: "too large" } });
    expect(failed.component.renderVals().statusError).toBe("too large");
  });
});

describe("the result of a cloud session", () => {
  const result = { resultBranch: "chmura/rabaty", resultDiffs: [{ ...patch, path: "src/cart.ts", added: 7 }] };

  it("comes first, only to read, also with local changes and a pull request", () => {
    const { component } = withPr([file], result);
    let v = component.renderVals();
    expect([v.showsResult, v.showsLocal, v.showsPr, v.hasViews]).toEqual([true, false, false, true]);
    expect([v.files.map((f: { path: string }) => f.path), v.added]).toEqual([["src/cart.ts"], 7]);
    expect([v.canStageActive, v.canDiscardActive, v.showModes, v.hunks[0].canStage]).toEqual([false, false, false, false]);
    v.showLocal();
    expect(component.renderVals().files[0].path).toBe("src/edit.ts");
    v = component.renderVals();
    v.showResult();
    expect(component.renderVals().files[0].path).toBe("src/cart.ts");
  });

  it("says when it is loading or cannot be read", () => {
    expect(withPr([], { ...result, resultDiffs: [], resultLoading: true }).component.renderVals().diffNotice).toBe("Wczytuję wynik z chmury…");
    expect(withPr([], { ...result, resultDiffs: [], resultError: "no such branch" }).component.renderVals().statusError).toBe("no such branch");
  });
});

describe("failed tests that go back to the agent", () => {
  const view = { on: true, branch: "feat/x", state: "none", attempt: 0, of: 3, tests: [], goal: "" };
  const at = (ciReturn: object | null, actions = {}): Record<string, any> => new Component({ projectPath: "/project", actions, ciReturn }).renderVals();

  it("says how it goes and lets the person stop it or begin again", () => {
    expect(at(null).hasCiReturn).toBe(false);
    expect(at({ ...view, on: false }).ciReturnOn).toBe(false);
    const sent = at({ ...view, state: "sent", attempt: 2, tests: ["CI / test", "CI / lint"] });
    expect([sent.ciText, sent.ciTests]).toEqual(["Agent poprawia nieudane testy, próba 2 z 3.", "Nieudane: CI / test, CI / lint"]);
    expect([sent.ciCanStop, sent.ciCanBegin]).toEqual([true, false]);
    for (const state of ["tried", "goal", "cut", "noChange", "notPushed", "others", "stopped"]) {
      const v = at({ ...view, state, goal: "main" });
      expect([state, v.ciCanStop, v.ciCanBegin]).toEqual([state, false, true]);
      expect(v.ciText).not.toMatch(/\{|Desk sprawdza/);
    }
  });

  it("switches and stops through the backend", async () => {
    const actions = { ciReturnSet: vi.fn().mockResolvedValue(undefined), ciReturnStop: vi.fn().mockResolvedValue(undefined) };
    at({ ...view, on: false }, actions).toggleCiReturn();
    at({ ...view, state: "sent" }, actions).ciStop();
    at({ ...view, state: "stopped" }, actions).ciBegin();
    await vi.waitFor(() => expect(actions.ciReturnStop.mock.calls).toEqual([[true], [false]]));
    expect(actions.ciReturnSet).toHaveBeenCalledWith(true);
  });
});

describe("GitHub Actions runs", () => {
  it("shows how long ago a run started", () => {
    const createdAt = new Date(Date.now() - 5 * 60_000).toISOString();
    const component = new Component({
      projectPath: "/project", actions: {},
      runs: [{ databaseId: 1, workflowName: "CI", status: "completed", conclusion: "success", createdAt }],
    });
    expect(component.renderVals().ghRuns[0].time).toBe("5 min temu");
  });
});

describe("review line controls", () => {
  it("stages the exact change the user clicked", () => {
    const { component, stageHunk } = review();
    const [removed, added] = component.renderVals().hunks[0].lines;
    expect(removed.canStageLine).toBe(true);
    added.stageLine();
    expect(stageHunk).toHaveBeenCalledWith(file.path, patch.hunks[0], 1);
  });

  it("keeps a removed-line comment pending until the agent accepts delivery", async () => {
    const { component, sendNotesToAgent } = review();
    sendNotesToAgent.mockRejectedValueOnce(new Error("Agent exited")).mockResolvedValueOnce(undefined);
    component.renderVals().hunks[0].lines[0].edit();
    component.renderVals().typeNote({ target: { value: "Please restore this line." } });
    component.renderVals().addNote();
    component.renderVals().sendNotes();
    await vi.waitFor(() => expect(component.renderVals().busy).toBe(false));
    expect(sendNotesToAgent).toHaveBeenCalledWith("- src/edit.ts:5 [-previous] — Please restore this line.");
    expect(component.renderVals().noPending).toBe(false);
    component.renderVals().sendNotes();
    await vi.waitFor(() => expect(component.renderVals().busy).toBe(false));
    expect(component.renderVals().noPending).toBe(true);
  });
});
