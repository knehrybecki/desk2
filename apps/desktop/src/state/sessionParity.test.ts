import { describe, expect, it, vi } from "vitest";
import { closedTile, forgetOldSession, legacySessionKey, parseStoredSession, rememberTile, renamedSession, reopenTile, restoreAccount, startupKeys, startupSessionExists, storedSessionKey } from "./sessionParity";
import type { Layout, SessionInfo } from "@desk2/protocol";

const old: SessionInfo = { slug: "old-slug", path: "/p/project", agent: "claude", instance: 0 };

describe("startup and the old layout", () => {
  it("reuses live old sessions by identity and starts only the exact missing saved tabs", () => {
    const layout = { lanes: [[old.path, "shell#1:/p/project", "codex#2:/p/other"]], autostart: [old.path, "/p/other", "broken"] };
    expect(startupKeys(layout)).toEqual([old.path, "shell#1:/p/project", "codex#2:/p/other", "/p/other"]);
    expect(startupSessionExists(old.path, layout, [old])).toBe(true);
    expect(startupSessionExists("shell#1:/p/project", layout, [old])).toBe(false);
    expect(startupSessionExists("/p/other", layout, [{ ...old, path: "/p/other", agent: "codex", instance: 2 }])).toBe(true);
    expect(parseStoredSession("shell#1:C:\\test")).toEqual({ agent: "shell", instance: 1, path: "C:\\test" });
    expect(startupKeys({
      lanes: [["/p/project"]],
      autostart: ["/p/project", "/p/other"],
      slept: [{ slug: "old-slug", path: "/p/project", agent: "claude", instance: 0 }],
      hiddenProjects: ["/p/other"],
    })).toEqual([]);
  });

  it("preserves explicit accounts and remembers that a tile was detached, not killed", () => {
    const session = { ...old, account: "claude-work", instance: 3 };
    const key = storedSessionKey(session);
    expect(parseStoredSession(key)).toEqual({ path: old.path, agent: old.agent, instance: 3, account: "claude-work" });
    const layout = { lanes: [[]], hiddenSessionSlugs: [] } as unknown as Layout;
    const opened = { ...layout, ...rememberTile(layout, session, true) };
    expect(opened.lanes).toEqual([[key]]);
    const hidden = { ...opened, ...rememberTile(opened, session, false) };
    expect(hidden.lanes).toEqual([[]]);
    expect(hidden.hiddenSessionSlugs).toEqual([old.slug]);
    expect(rememberTile(hidden, session, true).hiddenSessionSlugs).toEqual([]);
  });
});

describe("a session closed for good", () => {
  it("does not open again with the next start of Desk", () => {
    const kid = { ...old, slug: "kid", instance: 4, account: "claude-default" };
    const layout = { lanes: [[old.path]], autostart: [], hiddenSessionSlugs: ["kid", "other"] } as unknown as Layout;
    const restored = { ...layout, ...rememberTile(layout, kid, true) };
    expect(startupKeys(restored)).toEqual([old.path, storedSessionKey(kid)]);
    const after = { ...restored, ...closedTile(restored, kid) };
    expect(startupKeys(after)).toEqual([old.path]);
    expect(after.hiddenSessionSlugs).toEqual(["other"]);
  });
});

describe("a new session under a used slug", () => {
  it("starts on the list and without the name of the old one, and leaves the others alone", () => {
    const layout = {
      lanes: [[old.path]], hiddenSessionSlugs: ["old-slug", "other"], pinned: ["old-slug", old.path], unread: ["old-slug"], muted: ["old-slug", "other"],
      lensesOff: ["old-slug"], statuses: { "old-slug": "gotowe", other: "czeka" }, titles: { "old-slug": "Dawna rozmowa", [old.path]: "Projekt" },
    } as unknown as Layout;
    expect({ ...layout, ...forgetOldSession(layout, "old-slug") }).toEqual({
      lanes: [[old.path]], hiddenSessionSlugs: ["other"], pinned: [old.path], unread: [], muted: ["other"], lensesOff: [], statuses: { other: "czeka" }, titles: { [old.path]: "Projekt" },
    });
  });
});

describe("reattaching a closed Desk tile", () => {
  it("uses the live original slug without launching a second session", async () => {
    const open = vi.fn(async () => "unused");
    await expect(reopenTile(old.slug, old, [old], open)).resolves.toBe("old-slug");
    expect(open).not.toHaveBeenCalled();
  });

  it("reopens a dead session by its saved identity and propagates launch failures", async () => {
    const saved = { ...old, account: "claude-work", instance: 3 };
    const open = vi.fn().mockResolvedValueOnce("reopened").mockRejectedValueOnce(new Error("not available"));
    await expect(reopenTile(saved.slug, saved, [], open)).resolves.toBe("reopened");
    expect(open).toHaveBeenCalledWith(saved);
    await expect(reopenTile(saved.slug, saved, [], open)).rejects.toThrow("not available");
    expect(legacySessionKey(old)).toBe("/p/project");
    expect(legacySessionKey(saved)).toBe("claude#3:/p/project");
  });
});


describe("classic Claude account choices", () => {
  it("keeps an imported mapped tile in its original lane instead of duplicating it", () => {
    const session = { ...old, account: "studio" };
    const layout = { lanes: [["/other"], [old.path]], tileAccounts: { [old.path]: "studio" }, hiddenSessionSlugs: [] } as unknown as Layout;
    const opened = { ...layout, ...rememberTile(layout, session, true) };
    expect(opened.lanes).toEqual([["/other"], [storedSessionKey(session)]]);
    expect(rememberTile(opened, session, false).lanes).toEqual([["/other"], []]);
  });
  it("restores a tile choice before its project choice and never applies it to Codex", () => {
    const prefs = { tileAccounts: { [old.path]: "studio" }, projectAccounts: { [old.path]: "office" } };
    expect(restoreAccount(old, prefs)).toBe("studio");
    expect(restoreAccount({ ...old, instance: 1 }, prefs)).toBe("office");
    expect(restoreAccount({ ...old, account: "explicit" }, prefs)).toBe("explicit");
    expect(restoreAccount({ ...old, agent: "codex" }, prefs)).toBe("codex-default");
  });
});

describe("renamedSession", () => {
  const session = { slug: "a-claude-1", path: "/p/a", agent: "claude", instance: 0 };
  it("stores the name of the session and gives back the automatic title for an empty one", () => {
    const titles = { "/p/a": "Old", "project:/p/a": "Project", other: "Other" };
    const named = renamedSession(titles, session, "New");
    expect(named).toEqual({ "a-claude-1": "New", "project:/p/a": "Project", other: "Other" });
    expect(renamedSession(named, session, "")).toEqual({ "project:/p/a": "Project", other: "Other" });
  });
});
