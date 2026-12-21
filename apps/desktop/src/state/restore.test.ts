import { describe, expect, it, vi } from "vitest";
import type { Layout, RestoredSession } from "@desk2/protocol";
import { autostartKeys, resumeAll } from "./restore";

const layout = (lanes: string[][], autostart: string[] = []) =>
  ({ lanes, autostart, tileAccounts: {}, projectAccounts: {} }) as Pick<Layout, "lanes" | "autostart" | "tileAccounts" | "projectAccounts">;

const paused = (path: string, agent = "claude", instance = 0): RestoredSession => ({
  slug: `${agent}-${instance}-${path}`, path, agent, instance, account: `${agent}-default`,
  resume: "0f096eef-0a11-4750-93d4-7f09562dc824", savedAt: 1, preview: "",
});

describe("autostartKeys", () => {
  it("never opens a tile that a restart took and saved: it waits paused", () => {
    const l = layout([["/work/a", "codex#0:/work/b"]]);
    expect(autostartKeys(l, [paused("/work/a"), paused("/work/b", "codex")])).toEqual([]);
  });

  it("still opens tiles that have no snapshot", () => {
    const l = layout([["/work/a", "/work/c"]]);
    expect(autostartKeys(l, [paused("/work/a")])).toEqual(["/work/c"]);
  });

  it("is the plain startup list when nothing is paused", () => {
    const l = layout([["/work/a"]], ["/work/z"]);
    expect(autostartKeys(l, [])).toEqual(["/work/a", "/work/z"]);
  });

  it("keeps a different agent or instance in the same folder apart", () => {
    const l = layout([["/work/a", "codex#0:/work/a", "claude#1:/work/a"]]);
    expect(autostartKeys(l, [paused("/work/a", "codex")])).toEqual(["/work/a", "claude#1:/work/a"]);
  });
});

describe("resumeAll", () => {
  it("resumes each in order and keeps going after a failure", async () => {
    const resume = vi.fn(async (slug: string) => {
      if (slug === "b") throw new Error("boom");
      return slug;
    });
    const errors: string[] = [];
    const done = await resumeAll(["a", "b", "c"], resume, (slug) => errors.push(slug));
    expect(done).toEqual(["a", "c"]);
    expect(errors).toEqual(["b"]);
    expect(resume.mock.calls.map((c) => c[0])).toEqual(["a", "b", "c"]);
  });
});
