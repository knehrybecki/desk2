import { describe, expect, it, vi } from "vitest";
import type { Account } from "@desk2/protocol";
import { chooseNewSessionAccount, currentClaudeAccount, pickedAccountLayout } from "./accountPick";

const home: Account = { id: "claude-default", name: "Dom test", agent: "claude", dir: "/fixture/home/.claude", builtin: true, isDefault: true };
const studio: Account = { id: "studio", name: "Studio test", agent: "claude", dir: "/fixture/home/.claude-studio", builtin: false, isDefault: false };
const codex: Account = { id: "codex-default", name: "Codex", agent: "codex", dir: "/fixture/home/.codex", builtin: true, isDefault: true };

describe("account choice for a new Claude session", () => {
  it("asks with two or more Claude accounts, current one first", async () => {
    const ask = vi.fn(async () => "studio");
    expect(await chooseNewSessionAccount("claude", undefined, [home, studio, codex], "claude-default", ask)).toBe("studio");
    expect(ask).toHaveBeenCalledExactlyOnceWith([home, studio], "claude-default");
  });

  it("returns null when the owner cancels, so no session starts", async () => {
    expect(await chooseNewSessionAccount("claude", undefined, [home, studio], "studio", async () => null)).toBeNull();
  });

  it("does not ask for other agents, a single account or an explicit account", async () => {
    const ask = vi.fn(async () => "studio");
    expect(await chooseNewSessionAccount("codex", undefined, [home, studio], "claude-default", ask)).toBeUndefined();
    expect(await chooseNewSessionAccount("claude", undefined, [home, codex], "claude-default", ask)).toBeUndefined();
    expect(await chooseNewSessionAccount("claude", "studio", [home, studio], "claude-default", ask)).toBe("studio");
    expect(ask).not.toHaveBeenCalled();
  });

  it("current account: the project's saved one if it still exists, else the default", () => {
    expect(currentClaudeAccount({ projectAccounts: { "/p": "studio" } }, "/p", [home, studio])).toBe("studio");
    expect(currentClaudeAccount({ projectAccounts: { "/p": "gone" } }, "/p", [home, studio])).toBe("claude-default");
    expect(currentClaudeAccount({}, "/p", [{ ...home, isDefault: false }, { ...studio, isDefault: true }])).toBe("studio");
  });

  it("a different choice becomes the project's account; the same one changes nothing", () => {
    expect(pickedAccountLayout({ projectAccounts: { "/q": "claude-default" } }, "/p", "studio", "claude-default"))
      .toEqual({ projectAccounts: { "/q": "claude-default", "/p": "studio" } });
    expect(pickedAccountLayout({ projectAccounts: {} }, "/p", "studio", "studio")).toBeNull();
  });
});
