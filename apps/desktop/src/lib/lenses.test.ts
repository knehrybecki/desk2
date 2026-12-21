import { describe, expect, it } from "vitest";
import { extractCommandOutput, LensTracker, lensesActive, looksLikePrompt } from "./lenses";

describe("command lenses", () => {
  it("turns lenses off globally and per session", () => {
    expect(lensesActive({ lenses: true, lensesOff: [] }, "shell#0:/tmp/p")).toBe(true);
    expect(lensesActive({ lenses: false, lensesOff: [] }, "shell#0:/tmp/p")).toBe(false);
    expect(lensesActive({ lenses: true, lensesOff: ["shell#0:/tmp/p"] }, "shell#0:/tmp/p")).toBe(false);
    expect(lensesActive({ lenses: true, lensesOff: ["other"] }, "shell#0:/tmp/p")).toBe(true);
    expect(lensesActive(null, "shell#0:/tmp/p")).toBe(true);
  });

  it("reads a finished command from the visible buffer and declines when unsure", () => {
    expect(looksLikePrompt("user@host src % ")).toBe(true);
    expect(looksLikePrompt("Compiling hello")).toBe(false);
    const lines = ["user@host:~$ git status", "On branch main", "nothing to commit, working tree clean", "user@host:~$ "];
    expect(extractCommandOutput(lines, "git status")).toBe(
      "On branch main\nnothing to commit, working tree clean",
    );
    expect(extractCommandOutput(["git status", "On branch main"], "git status")).toBeNull();
    expect(extractCommandOutput(["$ ls", "file", "$ "], "git status")).toBeNull();
  });

  it("starts a capture only for trusted typed lines and aborts interactive runs", () => {
    const tracker = new LensTracker();
    tracker.input("git status\r");
    expect(tracker.running).toBe(true);
    tracker.output("On branch main\n");
    const done = tracker.complete(["$ git status", "On branch main", "$ "]);
    expect(done).toEqual({ command: "git status", output: "On branch main" });

    const unsure = new LensTracker();
    unsure.input("git status");
    unsure.input("\x1b[A");
    unsure.input("\r");
    expect(unsure.running).toBe(false);

    const interactive = new LensTracker();
    interactive.input("git log\r");
    interactive.output("\x1b[?1049h");
    expect(interactive.complete(["$ git log", "commit abc", "$ "])).toBeNull();
  });

  it("uses the same capture path for a remote prompt after ssh", () => {
    const tracker = new LensTracker();
    tracker.input("ssh build\r");
    expect(tracker.complete(["$ ssh build", "Last login", "user@remote:~$ "])).toEqual({
      command: "ssh build",
      output: "Last login",
    });
    tracker.input("git status\r");
    tracker.output("On branch main\n");
    expect(tracker.complete(["user@remote:~$ git status", "On branch main", "user@remote:~$ "])).toEqual({
      command: "git status",
      output: "On branch main",
    });
  });
});
