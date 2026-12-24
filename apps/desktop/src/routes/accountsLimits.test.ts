import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Account, AccountUsage } from "@desk2/protocol";
import { deciding } from "@/lib/limits";
import { accountWithRoom } from "@/lib/childReports";
import { accountWeek, buildAccountRows, peak } from "./accountsModel";
import { Component } from "./dc/accounts.logic";
import { limitsOf } from "./startModel";
import { managerUsage } from "./managerModel";

const NOW = new Date(2026, 11, 16, 12).getTime() / 1000;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW * 1000); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

// The backend lists a built-in account for agy too, though Desk adds no others to it.
const account = (id: string, agent: Account["agent"] | "agy", isDefault = true): Account => ({ id, agent: agent as Account["agent"], name: id, dir: `/x/${id}`, builtin: isDefault, isDefault });
const window_ = (label: "5h" | "7d", usedPercent: number, group?: string) => ({ label, usedPercent, resetsAt: NOW + (label === "5h" ? 3600 : 86_400), ...(group && { group }) });
const agy: AccountUsage = {
  accountId: "agy-default", agent: "agy", checkedAt: NOW,
  windows: [window_("7d", 100, "Gemini"), window_("5h", 9, "Gemini"), window_("7d", 0, "Claude and GPT"), window_("5h", 0, "Claude and GPT")],
};
type Card = { name: string; plan: string; avatar: string; note: string; canLogin: boolean; hasReset: boolean; windows: { label: string; value: string; title: string }[]; login(): Promise<void> };
const cards = (accounts: Account[], usage: AccountUsage[], actions: Record<string, unknown> = {}) =>
  new Component({ rows: buildAccountRows(accounts, usage), history: [], actions }).renderVals() as { accounts: Card[]; readAt: string; chartPercent: string; days: { readout: string }[]; providers: { name: string }[] };

describe("limits of model groups", () => {
  it("let the account work while one group has room, and not be stopped by one model", () => {
    expect(deciding(agy.windows, (w) => w.usedPercent).map((w) => w.group)).toEqual(["Claude and GPT", "Claude and GPT"]);
    const claude = [window_("5h", 3), window_("7d", 54), window_("7d", 100, "Fable")];
    expect(deciding(claude, (w) => w.usedPercent)).toHaveLength(2);
    expect(peak(buildAccountRows([account("a", "claude")], [{ accountId: "a", agent: "claude", windows: claude }])[0])).toBe(54);
    expect(accountWithRoom([agy], "agy")).toContain("zajęte 0%");
    expect(managerUsage("agy-default", [agy])).toBe(0);
    expect(limitsOf([agy], [account("agy-default", "agy")])[0].left).toBe(100);
  });
});

describe("accounts screen", () => {
  it("gives Antigravity its own name, mark and both windows of both groups", () => {
    const { accounts, providers } = cards([account("agy-default", "agy")], [agy]);
    expect([accounts[0].plan, accounts[0].avatar]).toEqual(["Google", "antigravity"]);
    expect(accounts[0].windows.map((w) => `${w.label} ${w.value}`)).toEqual(["Gemini · 7 dni 100%", "Gemini · Okno 5 h 9%", "Claude i GPT · 7 dni 0%", "Claude i GPT · Okno 5 h 0%"]);
    expect(accounts[0].windows[0].title).toBe("Reset za 1 d 0 h");
    expect(providers.map((p) => p.name)).not.toContain("Antigravity");
  });

  it("says why there is no reading and offers to sign in", async () => {
    const login = vi.fn(async () => {});
    const { accounts } = cards(
      [account("two", "claude", false), account("gemini-default", "gemini")],
      [{ accountId: "two", agent: "claude", windows: [], problem: "signedOut", loginCommand: "claude auth login" }, { accountId: "gemini-default", agent: "gemini", windows: [], problem: "notShared" }],
      { login },
    );
    expect(accounts[0].windows[0].value).toBe("brak odczytu");
    expect([accounts[0].note, accounts[0].canLogin, accounts[0].hasReset]).toEqual(["Konto nie jest zalogowane.", true, false]);
    await accounts[0].login();
    expect(login).toHaveBeenCalledWith("claude auth login");
    expect([accounts[1].note, accounts[1].canLogin]).toEqual(["Gemini CLI nie podaje limitu poza rozmową. Sprawdź /stats w sesji Gemini.", false]);
  });

  it("says when it read last, and from when old numbers are", () => {
    const usage: AccountUsage[] = [
      { accountId: "a", agent: "claude", windows: [window_("5h", 7)], checkedAt: NOW - 120 },
      { accountId: "b", agent: "claude", windows: [window_("7d", 100)], checkedAt: NOW - 86_400 },
    ];
    const screen = cards([account("a", "claude"), account("b", "claude", false)], usage);
    expect(screen.readAt).toBe("Odczyt 11:58");
    expect([screen.accounts[0].note, screen.accounts[1].note]).toEqual(["", "Stan z 15.12 12:00."]);
  });

  it("shows the number of the card above the week, also when the history lags behind", () => {
    const screen = cards([account("a", "claude")], [{ accountId: "a", agent: "claude", windows: [window_("5h", 7), window_("7d", 7)] }]);
    expect(screen.chartPercent).toBe("7%");
    expect(screen.days[2].readout).toBe("7%");
    const earlier = { accountId: "a", agent: "claude", recordedAt: NOW - 3600, label: "5h" as const, usedPercent: 80, resetsAt: NOW };
    // The day keeps its highest reading.
    expect(accountWeek([earlier], "a", new Date(NOW * 1000), 7)[2].value).toBe(80);
    expect(accountWeek([earlier], "a", new Date(NOW * 1000), 7)[1].value).toBeNull();
  });
});
