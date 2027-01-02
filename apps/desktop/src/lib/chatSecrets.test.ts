import { describe, expect, it } from "vitest";
import { detectPastedSecret, formatSecretRemaining } from "@desk2/protocol";

describe("detectPastedSecret", () => {
  it("recognizes provider tokens and suggests a sensible name", () => {
    const openai = ["sk", "proj", "AbCdEfGh1234567890"].join("-");
    expect(detectPastedSecret(`Use ${openai} here`)).toEqual({
      raw: openai,
      suggestedName: "OPENAI_API_KEY",
    });

    const gh = ["ghp", "1234567890abcdefghij1234"].join("_");
    expect(detectPastedSecret(gh)).toEqual({
      raw: gh,
      suggestedName: "GITHUB_TOKEN",
    });
  });

  it("recognizes ENV assignments and ignores placeholders", () => {
    const val = "superSecretValue12345";
    expect(detectPastedSecret(`STRIPE_API_KEY="${val}"`)).toEqual({
      raw: val,
      suggestedName: "STRIPE_API_KEY",
    });
    expect(detectPastedSecret("STRIPE_API_KEY=${STRIPE_API_KEY}")).toBeNull();
    expect(detectPastedSecret("zwykly tekst rozmowy bez zadnych kluczy")).toBeNull();
  });

  it("formats remaining TTL cleanly", () => {
    expect(formatSecretRemaining(1_000 + 23 * 3_600_000 + 59 * 60_000, 1_000)).toBe("23h 59m");
    expect(formatSecretRemaining(1_000 + 45 * 60_000, 1_000)).toBe("45m");
    expect(formatSecretRemaining(1_000, 2_000)).toBe("0m");
  });
});
