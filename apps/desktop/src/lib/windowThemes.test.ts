import { describe, expect, it } from "vitest";
import { THEMES as TERMINAL_THEMES, themeById } from "./themes";
import { DEFAULT_WINDOW_THEME, WINDOW_THEMES, windowThemeById } from "./windowThemes";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../../../../packages/ui/src/styles/tokens.css", import.meta.url), "utf8");

describe("window themes", () => {
  it("has the 12 mockup themes", () => {
    expect(WINDOW_THEMES.map((t) => t.id)).toEqual([
      "obsidian", "zorza", "zachod", "glebia", "neon", "tokyo", "las", "grafit", "light", "mgla", "sakura", "kontrast",
    ]);
  });

  it("every theme has a [data-theme] block in the mockup stylesheet", () => {
    for (const t of WINDOW_THEMES) expect(css).toContain(`[data-theme="${t.id}"]`);
  });

  it("falls back to the default for unknown ids", () => {
    expect(windowThemeById("nope").id).toBe(DEFAULT_WINDOW_THEME);
  });
});

describe("terminal themes", () => {
  it("has the 16 mockup terminal themes with mockup names", () => {
    expect(TERMINAL_THEMES.map((t) => t.name)).toEqual([
      "desk", "Cursor Dark", "One Dark", "Dracula", "Monokai", "Nord", "Tokyo Night", "Catppuccin Mocha",
      "Catppuccin Latte", "Gruvbox", "Rosé Pine", "Solarized Dark", "Solarized Light", "GitHub Dark", "GitHub Light", "Ayu Light",
    ]);
  });

  it("maps legacy ids saved by older builds", () => {
    expect(themeById("tokyo-night").id).toBe("tokyo");
    expect(themeById("catppuccin-mocha").id).toBe("mocha");
    expect(themeById("unknown").id).toBe("desk");
  });
});
