import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The scale and the reasons for it: docs/LAYOUT.md.
const SPACING = new Set([0, 1, 2, 4, 6, 8, 10, 12, 16, 20, 24, 28, 32, 36, 40, 48, 64, 80]);
const TYPE = new Set([10, 11, 12, 13, 14, 16, 18, 24, 28]);

const SHEETS = [
  "styles/shell.css",
  "styles/sessions.css",
  "styles/rozmowa.css",
  "styles/options.css",
  "routes/bots.css",
  "components/file-panel/panel.css",
  "components/chat/rich-chat.css",
  "components/chat/parts.css",
  "components/chat/attachments.css",
  "components/chat/queue.css",
  "components/chat/questions.css",
  "components/chat/persistent.css",
];
const MARKUP = [
  "routes/dc/sessions.tpl.html",
  "routes/dc/rozmowa.tpl.html",
  "routes/dc/options.tpl.html",
  "components/chat/chat.tpl.html",
  "components/chat/DiskPauseBar.tsx",
  "components/file-panel/FilePanel.tsx",
  "components/DictationSettingsCard.tsx",
  "components/bots/BotInspector.tsx",
  "components/bots/TeamChannelPane.tsx",
  "components/Shell.tsx",
  "components/Rail.tsx",
  "routes/bots.tsx",
  "routes/settings.tsx",
  "routes/WorktreeDiskSection.tsx",
];
/** Rules of the shared frame in desk-proto.css; the rest of that file belongs to screens not rebuilt yet. */
const FRAME = /^\.(dock|dk|rail-traffic|more-item|menu)\b/;

/** Drawings, where a number is a part of a picture and not a distance in the layout. */
const EXCEPTIONS: [file: string, selector: RegExp, why: string][] = [
  ["styles/options.css", /\.opt-(mini|window|chrome|scene)/, "miniatures of a window and of a chat"],
  ["styles/rozmowa.css", /\.(dict-wave|live-bars)/, "bars of the sound wave"],
  ["components/chat/parts.css", /\.cx-skip/, "starts where the code starts, after 44 px of line numbers"],
];

const read = (file: string) => readFileSync(resolve(__dirname, "..", file), "utf8");
const px = (value: string) => [...value.replace(/var\([^)]*\)/g, "").matchAll(/-?\d*\.?\d+(?=px)/g)].map((m) => Math.abs(Number(m[0])));

/** Declarations outside the scale in a list of CSS declarations. */
function offScale(declarations: string): string[] {
  const bad: string[] = [];
  for (const [text, property, value] of declarations.matchAll(/(?<![\w-])((?:padding|margin)(?:-[a-z-]+)?|(?:row-|column-)?gap|font(?:-size)?)\s*:\s*([^;}"']+)/g)) {
    const type = property.startsWith("font");
    const scale = type ? TYPE : SPACING;
    if (value.includes("--space-3\\.5") || px(type ? value.split("/")[0] : value).some((n) => !scale.has(n))) bad.push(text.trim());
  }
  return bad;
}

function rules(file: string) {
  const css = read(file).replace(/\/\*[\s\S]*?\*\//g, "");
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), bad: offScale(body) }));
}

/** Numbers of `style={{ … }}` outside the scale. */
function offScaleInline(source: string): string[] {
  const bad: string[] = [];
  for (const [text, property, number, quoted] of source.matchAll(/\b((?:padding|margin)(?:[A-Z][a-z]+)*|(?:row|column)?[gG]ap|fontSize): (?:(-?\d*\.?\d+)\b|"([^"]*)")/g)) {
    const scale = property === "fontSize" ? TYPE : SPACING;
    if ((number !== undefined ? [Math.abs(Number(number))] : px(quoted)).some((n) => !scale.has(n))) bad.push(text);
  }
  return bad;
}

describe("spacing and type of the rebuilt screens", () => {
  it.each(SHEETS)("%s keeps to the scale", (file) => {
    const allowed = EXCEPTIONS.filter(([of]) => of === file);
    const bad = rules(file).filter((r) => r.bad.length && !allowed.some(([, selector]) => selector.test(r.selector)));
    expect(bad).toEqual([]);
  });

  it("the shared frame in desk-proto.css keeps to the scale", () => {
    const last = new Map<string, string[]>();
    for (const r of rules("styles/desk-proto.css")) if (FRAME.test(r.selector) && !r.selector.includes(".tip")) last.set(r.selector, r.bad);
    expect(last.size).toBeGreaterThan(5);
    expect([...last].filter(([, bad]) => bad.length)).toEqual([]);
  });

  it.each(MARKUP)("%s has no other distances inline", (file) => {
    const source = read(file);
    const inline = file.endsWith(".html") ? [...source.matchAll(/style="([^"]*)"/g)].flatMap((m) => offScale(m[1])) : offScaleInline(source);
    expect(inline).toEqual([]);
  });

  it("has no exception that is no longer needed", () => {
    for (const [file, selector] of EXCEPTIONS) expect(rules(file).some((r) => r.bad.length && selector.test(r.selector)), `${file} ${selector}`).toBe(true);
  });

  it("notices a distance outside the scale", () => {
    expect(offScale("padding: 7px 10px; gap: var(--space-2); font: 12.5px/20px x")).toEqual(["padding: 7px 10px", "font: 12.5px/20px x"]);
    expect(offScaleInline('style={{ gap: 5, padding: "13px 0", fontSize: 12 }}')).toEqual(["gap: 5", 'padding: "13px 0"']);
  });
});
