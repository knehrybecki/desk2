import { describe, expect, it } from "vitest";
import type { Account, AccountUsage } from "@desk2/protocol";
import { buildAccountRows, fmtReset, switchAdvice } from "./accountsModel";

const acc = (id: string, agent: Account["agent"], isDefault = false): Account => ({ id, agent, name: id, dir: `/x/${id}`, builtin: false, isDefault });
const use = (accountId: string, pct: number): AccountUsage => ({ accountId, agent: "claude", windows: [{ label: "5h", usedPercent: pct, resetsAt: 0 }] });

describe("accounts model", () => {
  it("formats the time left", () => {
    expect(fmtReset(6120, 0)).toBe("1 h 42 min");
    expect(fmtReset(30 * 60, 0)).toBe("30 min");
    expect(fmtReset(3 * 86400 + 4 * 3600, 0)).toBe("3 d 4 h");
    expect(fmtReset(0, 100)).toBe("< 1 min");
  });

  it("joins usage to accounts and keeps accounts without readings", () => {
    const rows = buildAccountRows([acc("a", "claude", true), acc("b", "claude")], [use("a", 73.6)]);
    expect(rows[0].windows[0].percent).toBe(74);
    expect(rows[1].windows).toEqual([]);
  });

  it("suggests the emptier sibling only when the default is near the limit", () => {
    const hot = buildAccountRows([acc("a", "claude", true), acc("b", "claude")], [use("a", 74), use("b", 12)]);
    expect(switchAdvice(hot)?.to.id).toBe("b");
    const calm = buildAccountRows([acc("a", "claude", true), acc("b", "claude")], [use("a", 40), use("b", 12)]);
    expect(switchAdvice(calm)).toBeNull();
    const noSibling = buildAccountRows([acc("a", "claude", true)], [use("a", 90)]);
    expect(switchAdvice(noSibling)).toBeNull();
  });
});
