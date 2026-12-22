import type { ContextPart, ContextReport } from "@desk2/protocol";
import { describe, expect, it } from "vitest";
import { contextView, costText, reportOf, tokenCount } from "./contextReport";

const pl = (text: string) => text;
const part = (id: string, tokens: number, kind: ContextPart["kind"] = "used", name = id): ContextPart => ({ id, name, tokens, kind });
const report: ContextReport = {
  used: 65_200, limit: 400_000, live: true,
  parts: [
    part("system_prompt", 8_000), part("system_tools", 13_600), part("custom_agents", 400), part("memory_files", 1_200), part("skills", 10_000),
    part("messages", 24_800), part("mcp_instructions", 200), part("brand_new", 7_000, "used", "Brand new"), part("empty", 0),
    part("system_tools_deferred", 22_500, "deferred"), part("mcp_tools_deferred", 535_800, "deferred"),
    part("free_space", 301_600, "free"), part("autocompact_buffer", 33_200, "buffer"),
  ],
};

describe("tokenCount", () => {
  it("is short, in the language of the interface", () => {
    expect([0, 830, 1_000, 65_230, 400_000, 999_949, 999_950, 1_250_000].map((n) => tokenCount(n, "pl"))).toEqual([
      "0", "830", "1 tys.", "65,2 tys.", "400 tys.", "999,9 tys.", "1 mln", "1,3 mln",
    ]);
    expect([65_230, 1_250_000].map((n) => tokenCount(n, "en"))).toEqual(["65.2k", "1.3M"]);
    expect(tokenCount(10_000, "pl", true)).toBe("10,0 tys.");
  });
});

describe("costText", () => {
  it("keeps cents, and a third digit when the agent gives it", () => {
    expect(["0.4", "0.017", "1234.5"].map((usd) => costText(usd, "pl"))).toEqual(["$0,40", "$0,017", "$1234,50"]);
    expect(costText("0.42", "en")).toBe("$0.42");
    expect(costText("ok. 2", "pl")).toBe("$ok. 2");
  });
});

describe("contextView", () => {
  it("puts the conversation first, then what fills the context most, then the reserve and the free space", () => {
    const { head, rows, later } = contextView(report, pl, "pl");
    expect(head).toBe("65,2 tys. / 400 tys. (16%)");
    expect(rows.map((r) => [r.name, r.tokens, r.pct])).toEqual([
      ["Rozmowa", "24,8 tys.", "6,2%"],
      ["Narzędzia systemowe", "13,6 tys.", "3,4%"],
      ["Skille", "10,0 tys.", "2,5%"],
      ["Instrukcje systemowe", "8,0 tys.", "2,0%"],
      ["Brand new", "7,0 tys.", "1,8%"],
      ["Pliki pamięci i agenci", "1,6 tys.", "0,4%"],
      ["Instrukcje serwerów MCP", "200", "<0,1%"],
      ["Zapas na streszczenie", "33,2 tys.", "8,3%"],
      ["Wolne", "301,6 tys.", "75,4%"],
    ]);
    expect(rows[0]).toMatchObject({ width: "6.2%", color: "var(--accent)" });
    expect(later).toEqual([{ name: "Narzędzia MCP", tokens: "535,8 tys." }, { name: "Narzędzia systemowe", tokens: "22,5 tys." }]);
  });

  it("says only what the agent tells: the total and the free space", () => {
    const usage = { inputTokens: 50, outputTokens: 5, contextUsed: 52_000, contextLimit: 200_000 };
    const known = contextView(reportOf(usage), pl, "pl");
    expect(known.head).toBe("52 tys. / 200 tys. (26%)");
    expect(known.rows.map((r) => [r.name, r.pct])).toEqual([["Rozmowa", "26,0%"], ["Wolne", "74,0%"]]);

    const noLimit = contextView(reportOf({ ...usage, contextLimit: null }), pl, "pl");
    expect(noLimit.head).toBe("52 tys.");
    expect(noLimit.rows).toEqual([expect.objectContaining({ name: "Rozmowa", tokens: "52,0 tys.", pct: "", width: "0%" })]);
  });
});
