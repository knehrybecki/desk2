import { describe, expect, it } from "vitest";
import type { Project } from "@desk2/protocol";
import { buildRunProjectOptions, resolveRunProjectPath } from "./runTargets";

const proj = (path: string, over: Partial<Project> = {}): Project => ({
  path,
  name: path.split("/").pop() ?? path,
  lastActiveMs: 0,
  isGit: true,
  worktreeOf: null,
  claudeSessions: 0,
  ...over,
});

describe("RunTargetsDialog project selection", () => {
  it("includes a deeply nested active worktree absent from discovery so display matches execution", () => {
    const projects = [proj("/p/crm"), proj("/p/shop")];
    const worktree = "/p/crm-worktrees/session/feat/login";
    const options = buildRunProjectOptions(projects, worktree, ["/p/other-wt/a/b"]);

    expect(options.map((p) => p.path)).toEqual([
      worktree,
      "/p/crm",
      "/p/shop",
      "/p/other-wt/a/b",
    ]);
    expect(options[0].name).toBe("login");
    expect(resolveRunProjectPath(options, worktree)).toBe(worktree);
  });

  it("does not duplicate known projects and falls back to the first displayed option", () => {
    const projects = [proj("/p/crm"), proj("/p/shop")];
    const options = buildRunProjectOptions(projects, "/p/shop", ["/p/crm"]);
    expect(options.map((p) => p.path)).toEqual(["/p/crm", "/p/shop"]);
    expect(resolveRunProjectPath(options, "/p/missing")).toBe("/p/crm");
    expect(resolveRunProjectPath([], "/p/missing")).toBe("");
  });
});
