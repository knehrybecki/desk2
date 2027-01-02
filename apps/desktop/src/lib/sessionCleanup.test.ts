import { describe, expect, it, beforeEach } from "vitest";
import {
  computeLocalCleanupPreview,
  DEFAULT_AUTO_CLEANUP_PREFS,
  hideSwarmId,
  loadAutoCleanupPrefs,
  loadHiddenSwarms,
  saveAutoCleanupPrefs,
  type CleanupSessionInput,
} from "./sessionCleanup";

function sess(overrides: Partial<CleanupSessionInput> & { slug: string }): CleanupSessionInput {
  return {
    title: overrides.slug,
    projectPath: "/p1",
    projectName: "desk_2.0",
    worktreePath: null,
    branch: null,
    status: "idle",
    waitingForApproval: false,
    idleMinutes: 180,
    isManager: false,
    ...overrides,
  };
}

describe("sessionCleanup", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("keeps active, waiting, working, recent, and last-per-project sessions", () => {
    const preview = computeLocalCleanupPreview({
      sessions: [
        sess({ slug: "active" }),
        sess({ slug: "pinned", pinned: true }),
        sess({ slug: "waiting", waitingForApproval: true }),
        sess({ slug: "working", status: "working" }),
        sess({ slug: "recent", idleMinutes: 10 }),
        sess({ slug: "clean-1" }),
        sess({ slug: "only-p2", projectPath: "/p2", projectName: "skills", idleMinutes: 300 }),
      ],
      swarms: [
        { id: "sw1", title: "Old swarm", projectPath: "/p1", projectName: "desk_2.0", finished: true, idleMinutes: 200 },
        { id: "sw2", title: "Live swarm", projectPath: "/p1", projectName: "desk_2.0", finished: false, idleMinutes: 200 },
      ],
      activeSlug: "active",
      minIdleMinutes: 30,
      keepLastPerProject: true,
    });

    expect(preview.ready.map((r) => r.slug)).toEqual(["clean-1"]);
    expect(preview.staleSwarms.map((s) => s.id)).toEqual(["sw1"]);
    expect(preview.kept.find((k) => k.slug === "active")?.reason).toBe("Aktywna");
    expect(preview.kept.find((k) => k.slug === "pinned")?.reason).toBe("Przypięta");
    expect(preview.kept.find((k) => k.slug === "waiting")?.reason).toBe("Czeka na zgodę");
    expect(preview.kept.find((k) => k.slug === "working")?.reason).toBe("Pracuje");
    expect(preview.kept.find((k) => k.slug === "recent")?.reason).toBe("Niedawno aktywna");
    expect(preview.kept.find((k) => k.slug === "only-p2")?.reason).toBe("Ostatnia sesja projektu");
  });

  it("persists and validates auto-cleanup preferences and hidden swarms", () => {
    expect(loadAutoCleanupPrefs()).toEqual(DEFAULT_AUTO_CLEANUP_PREFS);
    saveAutoCleanupPrefs({ enabled: true, idleMinutes: 30, keepLastPerProject: false });
    expect(loadAutoCleanupPrefs()).toEqual({ enabled: true, idleMinutes: 30, keepLastPerProject: false });

    expect(loadHiddenSwarms().size).toBe(0);
    hideSwarmId("sw-old");
    expect(loadHiddenSwarms().has("sw-old")).toBe(true);
  });
});
