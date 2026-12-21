import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatAppearance } from "./ChatAppearance";
import { chatAppearance, chatSettings, initialTileView } from "@/lib/chatUi";
import { readFileSync } from "node:fs";
const styles = readFileSync(new URL("../../styles/rozmowa.css", import.meta.url), "utf8");

describe("chat appearance", () => {
  it("sets live CSS variables on the rendered chat root", () => {
    const html = renderToStaticMarkup(<ChatAppearance layout={{ chatMatchTerminal: true, chatContrast: 70 }}><p className="say">Hello</p></ChatAppearance>);
    expect(html).toContain('class="chat-appearance"');
    expect(html).toContain("--chat-font:var(--font-mono)");
    expect(html).toContain("--chat-bg:var(--terminal-bg)");
    expect(html).toContain("var(--terminal-fg) 70%");
    expect(styles).toContain("color:var(--chat-fg)");
    expect(styles).toContain("background:var(--chat-bg)");
    expect(styles).toContain("font-family:var(--chat-font)");
  });

  it("uses the normal interface font and colors when matching is disabled", () => {
    expect(chatSettings()).toEqual({ on: true, matchTerminal: false, contrast: 100 });
    expect(chatAppearance()).toMatchObject({ "--chat-font": "var(--font-sans)", "--chat-bg": "var(--canvas)" });
    expect(chatAppearance({ chatContrast: 50 })).not.toEqual(chatAppearance({ chatContrast: 100 }));
    expect(chatSettings({ chatContrast: -10 }).contrast).toBe(50);
    expect(chatSettings({ chatContrast: NaN }).contrast).toBe(100);
  });

  it("honors an explicit tile link without enabling unsupported or disabled chat", () => {
    expect(initialTileView("claude", { launchModes: { claude: "cli" } }, "#/sessions?view=chat")).toBe("chat");
    expect(initialTileView("claude", { chatUi: false }, "#/sessions?view=chat")).toBe("term");
    expect(initialTileView("codex", {}, "#/sessions?view=chat")).toBe("chat");
    expect(initialTileView("shell", {}, "#/sessions?view=chat")).toBe("term");
  });
});
