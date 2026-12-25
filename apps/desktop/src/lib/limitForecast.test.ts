import { describe, expect, it } from "vitest";
import type { Account } from "@desk2/protocol";
import type { UsageSample } from "./accountDataApi";
import { about, roomiest, runsOut } from "./limitForecast";

const NOW = new Date(2027, 0, 10, 22).getTime();
const MIN = 60_000;
const RENEWS = NOW / 1000 + 7 * 3600;
/** A reading so many minutes ago. */
const read = (ago: number, usedPercent: number, over: Partial<UsageSample> = {}): UsageSample =>
  ({ accountId: "a", agent: "claude", label: "5h", recordedAt: (NOW - ago * MIN) / 1000, usedPercent, resetsAt: RENEWS, ...over });
const hours = (samples: UsageSample[]) => {
  const out = runsOut(samples, "a", NOW);
  return out && (out.at - NOW) / (60 * MIN);
};

describe("when an account runs out", () => {
  it("goes by the pace of the last two hours", () => {
    expect(hours([read(120, 20), read(60, 30), read(0, 40)])).toBe(6);
    expect(runsOut([read(120, 20), read(60, 30), read(0, 40)], "a", NOW)!.renews).toBe(RENEWS * 1000);
    expect(hours([read(300, 0), read(120, 20), read(60, 30), read(0, 40)]), "what is older does not count").toBe(6);
    expect(hours([read(140, 20), read(80, 30), read(20, 40)]), "counted from the last reading").toBeNull();
    expect(hours([read(110, 20), read(65, 30), read(20, 40)])).toBeCloseTo(4.5 - 1 / 3);
  });
  it("says nothing when it knows too little", () => {
    expect(hours([])).toBeNull();
    expect(hours([read(60, 30), read(0, 90)]), "two readings").toBeNull();
    expect(hours([read(20, 30), read(10, 50), read(0, 90)]), "all within minutes").toBeNull();
    expect(hours([read(115, 30), read(90, 50), read(60, 80)]), "an old reading").toBeNull();
    expect(runsOut([read(120, 20), read(60, 30), read(0, 40)], "b", NOW), "another account").toBeNull();
  });
  it("says nothing of an account that lasts", () => {
    expect(hours([read(120, 40), read(60, 40), read(0, 40)])).toBeNull();
    expect(hours([read(120, 10), read(60, 11), read(0, 12)]), "it renews before").toBeNull();
  });
  it("starts anew in a window that has renewed", () => {
    const old = { resetsAt: NOW / 1000 - 1800 };
    expect(hours([read(110, 80, old), read(70, 95, old), read(20, 5), read(0, 10)])).toBeNull();
    expect(hours([read(120, 20, { resetsAt: RENEWS + 40 }), read(60, 30, { resetsAt: RENEWS - 40 }), read(0, 40)]), "the same window").toBe(6);
  });
  it("takes the window that ends the work first", () => {
    const week = { label: "7d", resetsAt: RENEWS + 90_000 };
    expect(hours([read(120, 20), read(60, 30), read(0, 40), read(120, 94, week), read(60, 95, week), read(0, 96, week)])).toBe(4);
  });
  it("is said to ten minutes", () => {
    expect(new Date(about(new Date(2027, 0, 11, 1, 57).getTime())).getHours()).toBe(2);
    expect(new Date(about(new Date(2027, 0, 11, 2, 4).getTime())).getMinutes()).toBe(0);
  });
});

describe("the account to go on with", () => {
  const account = (id: string, over: Partial<Account> = {}): Account => ({ id, agent: "claude", name: id, dir: "", builtin: false, isDefault: false, ...over });
  const accounts = [account("a"), account("b"), account("c"), account("paid", { apiProvider: "anthropic" }), account("x", { agent: "codex" })];
  const left = (rooms: Record<string, number>) => Object.entries(rooms).map(([id, n]) => ({ id, left: n }));

  it("is the one of the same agent with the most room, and never one paid by a key", () => {
    expect(roomiest(accounts, left({ a: 99, b: 40, c: 71, paid: 100, x: 100 }), "a", new Set())).toEqual({ id: "c", left: 71 });
  });
  it("is none when nothing is known, all is used up or it ends this night too", () => {
    expect(roomiest(accounts, left({ a: 30 }), "a", new Set())).toBeNull();
    expect(roomiest(accounts, left({ a: 30, b: 0 }), "a", new Set())).toBeNull();
    expect(roomiest(accounts, left({ a: 30, b: 60 }), "a", new Set(["b"]))).toBeNull();
    expect(roomiest(accounts, left({ gone: 90 }), "gone", new Set())).toBeNull();
  });
});
