import { describe, expect, it } from "vitest";
import { memoryText, memoryWriter, parseExplicitMemoryNote, problemText } from "./projectMemory";

const pl = (text: string) => text;

describe("projectMemory", () => {
  it("parses explicit Polish and English memory notes", () => {
    expect(parseExplicitMemoryNote("zapamiętaj: zawsze uruchamiaj testy przed commitem")).toBe(
      "zawsze uruchamiaj testy przed commitem",
    );
    expect(parseExplicitMemoryNote("remember that we use pnpm")).toBe("we use pnpm");
    expect(parseExplicitMemoryNote("zwykła wiadomość")).toBeNull();
  });

  it("gives the core one line in composed letters, so a pasted Polish word is not counted twice", () => {
    expect(memoryText("  Zażółć\n gęślą\u00a0jaźń ".normalize("NFD"))).toBe("Zażółć gęślą jaźń");
  });

  it("names the real program and says how much is missing", () => {
    expect(["gemini", "agy", "mistral-vibe", "owner"].map((by) => memoryWriter(by, pl))).toEqual(["Antigravity", "Antigravity", "Mistral Vibe", "Ty"]);
    expect(problemText({ kind: "full", excess: 41 }, 180, pl)).toBe("Brakuje 41 B. Skróć wpis lub usuń inny fakt.");
  });
});
