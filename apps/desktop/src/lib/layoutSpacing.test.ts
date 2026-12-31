import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The scale and the reasons for it: docs/LAYOUT.md.
const SPACING = new Set([0, 1, 2, 4, 6, 8, 10, 12, 16, 20, 24, 28, 32, 36, 40, 48, 64, 80]);
const TYPE = new Set([11, 12, 13, 14, 16, 18, 24]);
const RADIUS = new Set([0, 1, 4, 8, 12, 16, 9999]);

/** Every file under src with one of these endings, so a new screen is checked without a list to remember. */
const UI = "../../../packages/ui/src/";
const files = (ending: RegExp) => ["", UI].flatMap((base) =>
  (readdirSync(resolve(__dirname, "..", base), { recursive: true }) as string[])
    .filter((f) => ending.test(f)).map((f) => base + f.replaceAll("\\", "/")),
).sort();
/** The bar over the system is a window of its own, with its own mockup. */
const SHEETS = files(/\.css$/).filter((f) => f !== "styles/bar.css");
const MARKUP = files(/(\.tpl\.html|(?<!\.test)\.tsx)$/).filter((f) => f !== "routes/bar.tsx");

/** Drawings, where a number is a part of a picture and not a distance in the layout. */
const EXCEPTIONS: [file: string, selector: RegExp, why: string][] = [
  ["styles/options.css", /\.opt-(mini|window|chrome|scene)/, "miniatures of a window and of a chat"],
  ["styles/rozmowa.css", /\.(dict-wave|live-bars)/, "bars of the sound wave"],
  ["components/chat/parts.css", /\.cx-skip/, "starts where the code starts, after 44 px of line numbers"],
  ["styles/desk-proto.css", /\.(nano|device)\b/, "a small picture of a phone and of a window"],
  ["styles/desk-proto.css", /\.wave\b/, "bars of the sound wave"],
  ["styles/desk-proto.css", /\.av::after/, "the light under the face of an avatar"],
  ["styles/workflow.css", /\.sa-corner \.av/, "an avatar as small as a letter"],
  ["styles/marks.css", /\.mk-/, "the point of the drawn pointer has to be where the agent points"],
];

const read = (file: string) => readFileSync(resolve(__dirname, "..", file), "utf8");
const px = (value: string) => [...value.replace(/var\([^)]*\)/g, "").matchAll(/-?\d*\.?\d+(?=px)/g)].map((m) => Math.abs(Number(m[0])));

/** Colours written by hand outside the themes (docs/UI.md). The number only goes down: lower it after a sheet is cleaned. */
const COLOURS_LEFT = 147;
const colours = (css: string) => css.replace(/\/\*[\s\S]*?\*\/|url\([^)]*\)/g, "").match(/#[0-9a-f]{3,8}\b(?=[^{}]*[;}])|rgba?\(/gi)?.length ?? 0;

/** Declarations outside the scale in a list of CSS declarations. */
function offScale(declarations: string): string[] {
  const bad: string[] = [];
  for (const [text, value] of declarations.matchAll(/(?<![\w-])border-(?:[a-z]+-[a-z]+-)?radius\s*:\s*([^;}"']+)/g)) if (px(value).some((n) => !RADIUS.has(n))) bad.push(text.trim());
  if (/transition\s*:\s*all\b/.test(declarations)) bad.push("transition: all");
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

  it.each(MARKUP)("%s has no other distances inline", (file) => {
    const source = read(file);
    const inline = file.endsWith(".html") ? [...source.matchAll(/style="([^"]*)"/g)].flatMap((m) => offScale(m[1])) : offScaleInline(source);
    expect(inline).toEqual([]);
  });

  it("no sheet gets a new colour of its own", () => {
    const left = SHEETS.filter((f) => f !== "styles/desk-proto.css" && f !== UI + "styles/tokens.css").reduce((n, f) => n + colours(read(f)), 0);
    expect(left, "take a role from docs/UI.md").toBeLessThanOrEqual(COLOURS_LEFT);
  });

  it("has no exception that is no longer needed", () => {
    for (const [file, selector] of EXCEPTIONS) expect(rules(file).some((r) => r.bad.length && selector.test(r.selector)), `${file} ${selector}`).toBe(true);
  });

  it("notices a distance outside the scale", () => {
    expect(offScale("padding: 7px 10px; gap: var(--space-2); font: 12.5px/20px x")).toEqual(["padding: 7px 10px", "font: 12.5px/20px x"]);
    expect(offScaleInline('style={{ gap: 5, padding: "13px 0", fontSize: 12 }}')).toEqual(["gap: 5", 'padding: "13px 0"']);
  });
});
