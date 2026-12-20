import { describe, expect, it } from "vitest";
import type { SessionInfo, SessionState } from "@desk2/protocol";
import { projectStatus } from "./projectView";

const sess = (slug: string, path: string): SessionInfo => ({ slug, path, agent: "claude", instance: 1 });
const st = (slug: string, state: SessionState["state"]): SessionState => ({
  slug, state, event: "", ts: 0, message: null, sessionId: null,
});

describe("projectStatus", () => {
  it("is none without sessions", () => {
    expect(projectStatus("/a", [], [])).toBe("none");
  });
  it("prefers waiting over working over idle", () => {
    const sessions = [sess("s1", "/a"), sess("s2", "/a")];
    expect(projectStatus("/a", sessions, [st("s1", "working"), st("s2", "waiting")])).toBe("waiting");
    expect(projectStatus("/a", sessions, [st("s1", "working"), st("s2", "idle")])).toBe("working");
    expect(projectStatus("/a", sessions, [])).toBe("idle");
  });
  it("ignores other projects", () => {
    expect(projectStatus("/b", [sess("s1", "/a")], [st("s1", "waiting")])).toBe("none");
  });
});
