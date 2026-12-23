import { describe, expect, it, vi } from "vitest";
import type { Account, Layout, SessionInfo } from "@desk2/protocol";
import { switchClaudeAccount, switchedTileLayout } from "./accountSwitch";

const session: SessionInfo = { slug: "old", path: "/fixture/project", agent: "claude", instance: 1, account: "claude-default" };
const other: SessionInfo = { ...session, slug: "other", instance: 2 };
const accounts: Account[] = [
  { id: "claude-default", name: "Dom test", agent: "claude", dir: "/fixture/home/.claude", builtin: true, isDefault: true },
  { id: "studio", name: "Studio test", agent: "claude", dir: "/fixture/home/.claude-studio", builtin: false, isDefault: false },
];
const resume = "11111111-2222-4333-8444-555555555555";
function host() {
  return { prepare: vi.fn(async (_path: string, _from: string, _to: string, id?: string): Promise<string | null> => id ?? null), list: vi.fn(async () => [session, other]), kill: vi.fn(async () => {}), open: vi.fn(async () => "new"), save: vi.fn(async () => {}) };
}
describe("confirmed account switching", () => {
  it("does nothing on cancel or on selection of the same account", async () => {
    const h = host();
    expect(await switchClaudeAccount(session, "studio", accounts, false, resume, h)).toBeNull();
    expect(await switchClaudeAccount(session, "claude-default", accounts, true, resume, h)).toBeNull();
    expect(h.kill).not.toHaveBeenCalled();
    expect(h.open).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  });
  it("kills only the confirmed tile, resumes its conversation and persists after restarting", async () => {
    const h = host();
    expect(await switchClaudeAccount(session, "studio", accounts, true, resume, h)).toBe("new");
    expect(h.prepare).toHaveBeenCalledExactlyOnceWith(session.path, "claude-default", "studio", resume);
    expect(h.prepare.mock.invocationCallOrder[0]).toBeLessThan(h.kill.mock.invocationCallOrder[0]);
    expect(h.kill).toHaveBeenCalledExactlyOnceWith("old");
    expect(h.open).toHaveBeenCalledExactlyOnceWith({ ...session, account: "studio" }, resume);
    expect(h.save).toHaveBeenCalledExactlyOnceWith(session, { ...session, slug: "new", account: "studio" });
    expect(h.kill.mock.invocationCallOrder[0]).toBeLessThan(h.open.mock.invocationCallOrder[0]);
    expect(h.open.mock.invocationCallOrder[0]).toBeLessThan(h.save.mock.invocationCallOrder[0]);
  });
  it("opens the prepared latest source id only when no hook id was known", async () => {
    const h = host();
    const prepared = "22222222-2222-4333-8444-555555555555";
    h.prepare.mockResolvedValue(prepared);
    await switchClaudeAccount(session, "studio", accounts, true, undefined, h);
    expect(h.open).toHaveBeenCalledWith({ ...session, account: "studio" }, prepared);
  });
  it("starts without a resume id when the source has no conversation", async () => {
    const h = host();
    h.prepare.mockResolvedValue(null);
    await switchClaudeAccount(session, "studio", accounts, true, undefined, h);
    expect(h.open).toHaveBeenCalledWith({ ...session, account: "studio" }, undefined);
  });
  it("never stops the tile to open a different or empty conversation when its id is known", async () => {
    const h = host();
    for (const prepared of ["22222222-2222-4333-8444-555555555555", null]) {
      h.prepare.mockResolvedValue(prepared);
      await expect(switchClaudeAccount(session, "studio", accounts, true, resume, h)).rejects.toThrow("rozmowy");
    }
    expect(h.kill).not.toHaveBeenCalled();
    expect(h.open).not.toHaveBeenCalled();
  });
  it("leaves every tile running when preparation fails", async () => {
    const h = host();
    h.prepare.mockRejectedValue(new Error("transcript preparation failed"));
    await expect(switchClaudeAccount(session, "studio", accounts, true, resume, h)).rejects.toThrow("transcript preparation failed");
    expect(h.kill).not.toHaveBeenCalled();
    expect(h.open).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  });
  it("does not kill the old tile if the target starts during preparation", async () => {
    const h = host();
    h.list.mockResolvedValueOnce([session, other]).mockResolvedValueOnce([
      session, other, { ...session, slug: "already", account: "studio" },
    ]);
    await expect(switchClaudeAccount(session, "studio", accounts, true, resume, h)).rejects.toThrow("już na wybranym koncie");
    expect(h.prepare).toHaveBeenCalledOnce();
    expect(h.kill).not.toHaveBeenCalled();
    expect(h.open).not.toHaveBeenCalled();
  });
  it("rejects non-Claude, unknown accounts and an occupied target before killing", async () => {
    const h = host();
    await expect(switchClaudeAccount({ ...session, agent: "codex" }, "studio", accounts, true, resume, h)).rejects.toThrow();
    await expect(switchClaudeAccount(session, "missing", accounts, true, resume, h)).rejects.toThrow();
    h.list.mockResolvedValue([session, { ...session, slug: "already", account: "studio" }]);
    await expect(switchClaudeAccount(session, "studio", accounts, true, resume, h)).rejects.toThrow();
    expect(h.kill).not.toHaveBeenCalled();
  });
  it("rejects an invalid conversation identifier before ending the current session", async () => {
    const h = host();
    await expect(switchClaudeAccount(session, "studio", accounts, true, "not-a-session-id", h)).rejects.toThrow();
    expect(h.kill).not.toHaveBeenCalled();
    expect(h.open).not.toHaveBeenCalled();
  });
  it("moves the title of the primary tile and leaves the name of the project", () => {
    const primary = { ...session, instance: 0 };
    const layout = { lanes: [[primary.path]], autostart: [], titles: { [primary.path]: "Pierwsza sesja", [`project:${primary.path}`]: "Projekt testowy" } } as unknown as Layout;
    const patch = switchedTileLayout(layout, primary, { ...primary, slug: "new", account: "studio" });
    expect(patch.titles).toEqual({ [patch.lanes![0][0]]: "Pierwsza sesja", [`project:${primary.path}`]: "Projekt testowy" });
  });
  it("restores the original account if the selected account cannot start and saves no mapping", async () => {
    const h = host();
    h.open.mockRejectedValueOnce(new Error("start failed")).mockResolvedValueOnce("old");
    await expect(switchClaudeAccount(session, "studio", accounts, true, resume, h)).rejects.toThrow("start failed");
    expect(h.open).toHaveBeenLastCalledWith(session, resume);
    expect(h.save).not.toHaveBeenCalled();
  });
  it("keeps the lane position, size, title, tab and unrelated tile intact", () => {
    const key = "claude#1:/fixture/project";
    const newKey = "account:" + JSON.stringify([session.path, "claude", 1, "studio"]);
    const layout = { lanes: [["/other", key], []], autostart: [key], sizes: { [key]: 2, "/other": 3 }, titles: { old: "Próba", "/other": "Bez zmian" }, cards: {}, tabs: { [session.path]: key }, minimized: [key], hiddenSessionSlugs: ["hidden"] } as unknown as Layout;
    const patch = switchedTileLayout(layout, session, { ...session, slug: "new", account: "studio" });
    expect(patch.lanes).toEqual([["/other", newKey], []]);
    expect(patch.sizes).toEqual({ [newKey]: 2, "/other": 3 });
    expect(patch.titles).toEqual({ new: "Próba", "/other": "Bez zmian" });
    expect(patch.tabs).toEqual({ [session.path]: newKey });
    expect(patch.minimized).toEqual([newKey]);
    expect(patch.autostart).toEqual([newKey]);
    expect(patch.hiddenSessionSlugs).toEqual(["hidden"]);
    expect(patch.tileAccounts).toEqual({ [key]: "studio" });
    expect(patch.projectAccounts).toEqual({ [session.path]: "studio" });
  });
});
