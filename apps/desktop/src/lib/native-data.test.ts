import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Component as Skills } from "@/routes/dc/skills.logic";
import { Component as Accounts } from "@/routes/dc/accounts.logic";
import { Component as Workflow } from "@/routes/dc/workflow.logic";
import { seedFixtureThreads } from "./chatSeed";
import { liveFixtureCapture, liveFixtureAsk } from "./liveFixture";
import { voiceFixtureModelStatus } from "./voiceFixture";
import { workflowFixtureList } from "./workflowFixture";
import { makeTr } from "@/i18n/tpl";

beforeEach(() => vi.stubGlobal("window", { __TAURI_INTERNALS__: {}, matchMedia: () => ({ matches: true }) }));
afterEach(() => vi.unstubAllGlobals());

describe("installed app never reads browser samples", () => {
  it("does not seed chat threads even if the seed entry point is called directly", () => {
    const store = { seed: vi.fn() };
    seedFixtureThreads(store as never);
    expect(store.seed).not.toHaveBeenCalled();
  });
  it("does not invent installed plugins or successful MCP handshakes", () => {
    const logic = new Skills({ tr: makeTr("pl") });
    expect(logic.state.plugins).toEqual([]);
    logic.test("my-mcp");
    expect(logic.state.tests).toEqual({});
  });
  it("does not invent usage history when accounts have no history", () => {
    const days = new Accounts({ tr: makeTr("en"), rows: [] }).renderVals().days;
    expect(days.every((day: { height: string }) => day.height === "0%")).toBe(true);
  });
  it("does not invent subagents, messages, tokens or their results", () => {
    const logic = new Workflow({ tr: makeTr("pl") });
    expect(JSON.stringify(logic.state.saData)).not.toMatch(/acme-crm|shop-frontend|mmcad|tests\/queue/);
    expect(Object.values(logic.state.saData).every((data: any) => data.subs.length === 0 && data.bus.length === 0)).toBe(true);
  });
  it("rejects screen simulation on native rather than returning a fake screenshot", async () => {
    await expect(liveFixtureCapture()).rejects.toThrow();
    await expect(liveFixtureAsk("hello")).rejects.toThrow();
  });
  it("rejects pretend ready speech models and example workflows on native", () => {
    expect(() => voiceFixtureModelStatus()).toThrow();
    expect(() => workflowFixtureList()).toThrow();
  });
});
