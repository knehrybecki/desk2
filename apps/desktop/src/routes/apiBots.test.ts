import { describe, expect, it } from "vitest";
import { apiAgent, buildProfile, webChatUrl, DEFAULT_BUDGET, budgetAlerts } from "./apiBotsModel";
describe("external API bot configuration", () => {
  it("uses explicit provider/model/key metadata without credentials in bot specs", () => {
    const profile = buildProfile({ name: "Analiza", provider: "anthropic", credentialId: "api-fixture", model: "fixture-model", budgetUsd: 500, inputRate: 3, outputRate: 15 });
    expect(profile.credentialId).toBe("api-fixture");
    expect(apiAgent("botapi-test")).toBe("api:botapi-test");
    expect(JSON.stringify(profile)).not.toContain("secret");
    expect(DEFAULT_BUDGET).toBe(500);
  });
  it("refuses unknown models, invalid amounts and URL-as-model before IPC", () => {
    const draft = {name:"Bot",provider:"openai" as const,credentialId:"api-fixture",model:"fixture",budgetUsd:500,inputRate:1,outputRate:2};
    for (const patch of [{model:"https://bad.example/x"},{model:""},{budgetUsd:0},{inputRate:NaN},{credentialId:""}]) expect(() => buildProfile({...draft,...patch})).toThrow();
  });
  it("links only visible known web destinations and reports budget thresholds", () => {
    expect(webChatUrl("chatgpt")).toBe("https://chatgpt.com/");
    expect(webChatUrl("gemini")).toBe("https://gemini.google.com/app");
    expect(webChatUrl("grok")).toBe("https://grok.com/");
    expect(() => webChatUrl("https://bad.example")).toThrow();
    expect(budgetAlerts(249,500)).toEqual([]);
    expect(budgetAlerts(400,500)).toEqual([50,80]);
    expect(budgetAlerts(500,500)).toEqual([50,80,100]);
  });
});