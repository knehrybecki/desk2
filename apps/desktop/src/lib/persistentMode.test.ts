import { describe, expect, it } from "vitest";
import { budgetReason, budgetUsed, parseBudget, reasonText, startRequest, statusLine } from "./persistentMode";

const tr = (text: string, vars?: Record<string, string | number>) =>
  vars ? text.replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] !== undefined ? String(vars[k]) : m)) : text;

describe("persistent mode texts", () => {
  it("shows round, budget used and the current activity", () => {
    const line = statusLine({ status: "active", round: 3, maxRounds: 50, elapsedMinutes: 12, maxMinutes: 120, activity: "waiting", agentsUsed: 1, maxAgents: 2, workerCalls: 4, verifyCommand: "pnpm test" }, tr);
    expect(line).toBe("runda 3/50 · 12/120 min · pomocnicy 1/2 · lokalny worker: 4 · weryfikacja: pnpm test · czeka na zewnętrzne zadanie");
  });
  it("hides the activity once the run is not active and shows nothing when idle", () => {
    expect(statusLine({ status: "paused", round: 1, maxRounds: 5, elapsedMinutes: 0, maxMinutes: 10, activity: "waiting" }, tr)).not.toContain("czeka");
    expect(statusLine({ status: "idle" }, tr)).toBe("");
  });
  it("explains pause reasons and recognises budget ones", () => {
    expect(reasonText("restarted", tr)).toContain("uruchomiony ponownie");
    expect(reasonText("finished (verified): all green", tr)).toBe("all green");
    expect(reasonText("send-failed: x", tr)).toContain("Nie udało się");
    expect(budgetReason("round-limit")).toBe("rounds");
    expect(budgetReason("time-limit")).toBe("minutes");
    expect(budgetReason("error")).toBeNull();
  });
  it("uses the tighter budget for the progress bar", () => {
    expect(budgetUsed({ status: "active", round: 10, maxRounds: 10, elapsedMinutes: 1, maxMinutes: 100 })).toBe(1);
    expect(budgetUsed({ status: "active", round: 1, maxRounds: 10, elapsedMinutes: 50, maxMinutes: 100 })).toBe(0.5);
  });
});

describe("start panel", () => {
  const form = { objective: " Zrób to ", rounds: "", minutes: "30", errors: "", agents: "2", verify: " pnpm test " };
  it("builds the request and trims text", () => {
    expect(startRequest(form)).toEqual({ objective: "Zrób to", maxMinutes: 30, maxAgents: 2, verifyCommand: "pnpm test" });
  });
  it("names the first bad field", () => {
    expect(startRequest({ ...form, objective: " " })).toEqual({ error: "objective" });
    expect(startRequest({ ...form, rounds: "0" })).toEqual({ error: "rounds" });
    expect(startRequest({ ...form, minutes: "abc" })).toEqual({ error: "minutes" });
    expect(startRequest({ ...form, agents: "99" })).toEqual({ error: "agents" });
  });
  it("accepts only whole numbers in range", () => {
    expect(parseBudget("", 1, 5)).toBeUndefined();
    expect(parseBudget("3", 1, 5)).toBe(3);
    expect(parseBudget("3.5", 1, 5)).toBe("invalid");
    expect(parseBudget("-1", 1, 5)).toBe("invalid");
  });
});
