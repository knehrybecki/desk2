import { beforeEach, describe, expect, it } from "vitest";
import {
  addProjectMemoryItem,
  clearProjectMemory,
  formatMemoryPrompt,
  getProjectMemory,
  parseExplicitMemoryNote,
  removeProjectMemoryItem,
  setProjectMemoryEnabled,
} from "./projectMemory";

function mockStorage() {
  const map = new Map<string, string>();
  (globalThis as unknown as { window: { localStorage: Storage } }).window = {
    localStorage: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
      clear: () => map.clear(),
      key: (i: number) => [...map.keys()][i] ?? null,
      get length() {
        return map.size;
      },
    },
  };
}

describe("projectMemory", () => {
  beforeEach(() => mockStorage());

  it("stores, deduplicates, toggles and formats per-project memory", () => {
    const p = "/work/desk_2.0";
    expect(getProjectMemory(p)).toEqual({ enabled: true, items: [] });

    const a = addProjectMemoryItem(p, "Nie wypychaj release bez zgody", "manual");
    expect(a).not.toBeNull();
    expect(addProjectMemoryItem(p, "nie wypychaj release bez zgody", "manual")).toBeNull();

    expect(formatMemoryPrompt(p)).toContain("Nie wypychaj release bez zgody");

    setProjectMemoryEnabled(p, false);
    expect(formatMemoryPrompt(p)).toBe("");

    setProjectMemoryEnabled(p, true);
    removeProjectMemoryItem(p, a!.id);
    expect(getProjectMemory(p).items).toEqual([]);

    addProjectMemoryItem(p, "Używaj Tauri 2", "auto");
    clearProjectMemory(p);
    expect(getProjectMemory(p).items).toEqual([]);
  });

  it("parses explicit Polish and English memory notes", () => {
    expect(parseExplicitMemoryNote("zapamiętaj: zawsze uruchamiaj testy przed commitem")).toBe(
      "zawsze uruchamiaj testy przed commitem",
    );
    expect(parseExplicitMemoryNote("remember that we use pnpm")).toBe("we use pnpm");
    expect(parseExplicitMemoryNote("zwykła wiadomość")).toBeNull();
  });
});
