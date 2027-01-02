import { describe, expect, it } from "vitest";
import { parseRuleDraft } from "./projectRules";

describe("parseRuleDraft", () => {
  it("recognizes file rule with README exception", () => {
    const parsed = parseRuleDraft("Migracji nikt nie rusza (poza README)");
    expect(parsed.kind).toBe("file");
    expect(parsed.patterns).toContain("migrations/**");
    expect(parsed.exceptions).toEqual(["!migrations/README.md"]);
  });

  it("recognizes command rule for force push", () => {
    const parsed = parseRuleDraft("Nikt nie robi force push");
    expect(parsed.kind).toBe("command");
    expect(parsed.patterns).toContain("git push --force");
  });

  it("rejects dangerous raw patterns", () => {
    const parsed = parseRuleDraft("rm -rf /tmp/test");
    expect(parsed.error).toBeTruthy();
  });

  it("handles empty input", () => {
    expect(parseRuleDraft("   ").empty).toBe(true);
  });
});
