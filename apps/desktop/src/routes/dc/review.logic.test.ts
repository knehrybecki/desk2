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
