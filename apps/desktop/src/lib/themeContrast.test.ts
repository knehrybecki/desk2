import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { WINDOW_THEMES } from "./windowThemes";

type Rgba = [number, number, number, number];

const MIN_CONTRAST = 4.5;
const PROTO_CSS_PATH = resolve(__dirname, "../../../../packages/ui/src/styles/tokens.css");

function parseHex(value: string): Rgba | null {
  const hex = value.trim();
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex)) return null;
  const raw = hex.length === 4
    ? hex.slice(1).split("").map((c) => c + c).join("")
    : hex.slice(1);
  return [
    parseInt(raw.slice(0, 2), 16),
    parseInt(raw.slice(2, 4), 16),
    parseInt(raw.slice(4, 6), 16),
    1,
  ];
}

function parseRgba(value: string): Rgba | null {
  const m = value.trim().match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function parseColor(value: string | undefined): Rgba {
  if (!value) throw new Error("Missing CSS color token");
  const color = parseHex(value) ?? parseRgba(value);
  if (!color) throw new Error(`Unsupported CSS color format: ${value}`);
  return color;
}

/** Alpha-composites foreground over an opaque background in sRGB. */
function over(fg: Rgba, bg: Rgba): Rgba {
  const a = fg[3];
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
    1,
  ];
}

/** WCAG 2.1 relative luminance. */
function luminance([r, g, b]: Rgba): number {
  const lin = [r, g, b].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

/** WCAG 2.1 contrast ratio between two opaque colors. */
export function contrastRatio(fg: Rgba, bg: Rgba): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** Parses CSS custom properties per theme in cascade order from tokens.css. */
function parseThemes(css: string): Map<string, Record<string, string>> {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rootVars: Record<string, string> = {};
  const themes = new Map<string, Record<string, string>>();

  const readVars = (body: string) => {
    const out: Record<string, string> = {};
    for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+)/gi)) {
      out[m[1]] = m[2].trim();
    }
    return out;
  };

  for (const m of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1].trim();
    const vars = readVars(m[2]);
    if (!Object.keys(vars).length) continue;

    if (/(?:^|,)\s*:root(?:\s|,|$)/.test(selector)) {
      Object.assign(rootVars, vars);
    }
    for (const tm of selector.matchAll(/\[data-theme="([^"]+)"\]/g)) {
      // Only top-level theme token blocks, not descendant overrides like [data-theme="light"] .dot-grid.
      const clean = selector.split(",").map((s) => s.trim()).find((s) => s === `[data-theme="${tm[1]}"]`);
      if (!clean) continue;
      const prev = themes.get(tm[1]) ?? { ...rootVars };
      themes.set(tm[1], { ...prev, ...vars });
    }
  }
  return themes;
}

const css = readFileSync(PROTO_CSS_PATH, "utf8");
const parsedThemes = parseThemes(css);

describe("theme token contrast (WCAG AA >= 4.5)", () => {
  it("defines every theme from WINDOW_THEMES in tokens.css", () => {
    for (const t of WINDOW_THEMES) {
      expect(parsedThemes.has(t.id), `Missing [data-theme="${t.id}"] in tokens.css`).toBe(true);
    }
  });

  it.each(WINDOW_THEMES.map((t) => [t.id, t.dark] as const))(
    "theme %s keeps >= 4.5 contrast across surfaces, fields, selections, badges and kbd",
    (themeId, isDark) => {
      const vars = parsedThemes.get(themeId)!;
      const surfaces: [string, Rgba][] = [
        ["--canvas", parseColor(vars["--canvas"])],
        ["--rail", parseColor(vars["--rail"])],
        ["--elevated", parseColor(vars["--elevated"])],
        ["--elevated-2", parseColor(vars["--elevated-2"])],
      ];

      const accentSoft = parseColor(vars["--accent-soft"]);
      const selectionBgs: [string, Rgba][] = surfaces.map(([name, bg]) => [`--accent-soft over ${name}`, over(accentSoft, bg)]);
      const neutralBadgeOverlay: Rgba = isDark ? [0, 0, 0, 0.25] : [15, 23, 42, 0.04];
      const neutralBadgeBgs: [string, Rgba][] = surfaces.map(([name, bg]) => [`.badge over ${name}`, over(neutralBadgeOverlay, bg)]);
      const kbdOverlay: Rgba = isDark ? [0, 0, 0, 0.2] : [15, 23, 42, 0.06];
      const kbdBgs: [string, Rgba][] = surfaces.map(([name, bg]) => [`.kbd over ${name}`, over(kbdOverlay, bg)]);

      const commonBgs = [...surfaces, ...selectionBgs, ...neutralBadgeBgs];
      const failures: string[] = [];

      const checkToken = (token: string, bgs: [string, Rgba][]) => {
        const fg = parseColor(vars[token]);
        for (const [bgName, bg] of bgs) {
          const r = contrastRatio(fg, bg);
          if (r < MIN_CONTRAST) {
            failures.push(`${token} (${vars[token]}) on ${bgName}: ${r.toFixed(2)} < ${MIN_CONTRAST}`);
          }
        }
      };

      checkToken("--fg", commonBgs);
      checkToken("--fg-muted", [...commonBgs, ...kbdBgs]);
      checkToken("--fg-subtle", commonBgs);

      const accent = parseColor(vars["--accent"]);
      checkToken("--accent", [
        ...commonBgs,
        ...surfaces.map(([name, bg]): [string, Rgba] => [`.badge--accent over ${name}`, over([accent[0], accent[1], accent[2], 0.12], bg)]),
      ]);

      const emerald = parseColor(vars["--emerald"]);
      checkToken("--emerald", [
        ...commonBgs,
        ...surfaces.map(([name, bg]): [string, Rgba] => [`.badge--emerald over ${name}`, over([16, 185, 129, 0.10], bg)]),
        ...surfaces.map(([name, bg]): [string, Rgba] => [`emerald tint over ${name}`, over([emerald[0], emerald[1], emerald[2], 0.12], bg)]),
      ]);

      const amber = parseColor(vars["--amber"]);
      checkToken("--amber", [
        ...commonBgs,
        ...surfaces.map(([name, bg]): [string, Rgba] => [`.badge--amber over ${name}`, over([245, 158, 11, 0.15], bg)]),
        ...surfaces.map(([name, bg]): [string, Rgba] => [`amber tint over ${name}`, over([amber[0], amber[1], amber[2], 0.14], bg)]),
        ...surfaces.map(([name, bg]): [string, Rgba] => [
          `amber badge on pending row over ${name}`,
          over([amber[0], amber[1], amber[2], 0.12], over([amber[0], amber[1], amber[2], 0.06], bg)),
        ]),
      ]);

      const rose = parseColor(vars["--rose"]);
      checkToken("--rose", [
        ...commonBgs,
        ...surfaces.map(([name, bg]): [string, Rgba] => [`.badge--rose over ${name}`, over([251, 113, 133, 0.12], bg)]),
        ...surfaces.map(([name, bg]): [string, Rgba] => [`--diff-remove-bg over ${name}`, over([244, 63, 94, 0.10], bg)]),
        ...surfaces.map(([name, bg]): [string, Rgba] => [`rose tint over ${name}`, over([rose[0], rose[1], rose[2], 0.14], bg)]),
      ]);

      for (const agentToken of [
        "--agent-claude",
        "--agent-codex",
        "--agent-grok",
        "--agent-gemini",
        "--agent-antigravity",
        "--agent-mistral",
        "--agent-amp",
        "--agent-cursor",
      ] as const) {
        const agentColor = parseColor(vars[agentToken]);
        checkToken(agentToken, [
          ...commonBgs,
          ...surfaces.map(([name, bg]): [string, Rgba] => [`${agentToken} tint over ${name}`, over([agentColor[0], agentColor[1], agentColor[2], 0.12], bg)]),
        ]);
      }

      // Primary button text on primary button background.
      const ctaRatio = contrastRatio(parseColor(vars["--cta-fg"]), parseColor(vars["--cta-bg"]));
      if (ctaRatio < MIN_CONTRAST) {
        failures.push(`--cta-fg (${vars["--cta-fg"]}) on --cta-bg (${vars["--cta-bg"]}): ${ctaRatio.toFixed(2)} < ${MIN_CONTRAST}`);
      }

      expect(failures).toEqual([]);
    },
  );

  it.each(WINDOW_THEMES.map((t) => [t.id, t.dark] as const))(
    "theme %s keeps visible hierarchy between --fg, --fg-muted and --fg-subtle",
    (themeId, isDark) => {
      const vars = parsedThemes.get(themeId)!;
      const lFg = luminance(parseColor(vars["--fg"]));
      const lMuted = luminance(parseColor(vars["--fg-muted"]));
      const lSubtle = luminance(parseColor(vars["--fg-subtle"]));

      if (isDark) {
        expect(lFg).toBeGreaterThan(lMuted);
        expect(lMuted).toBeGreaterThan(lSubtle);
      } else {
        expect(lFg).toBeLessThan(lMuted);
        expect(lMuted).toBeLessThan(lSubtle);
      }
      expect(contrastRatio(parseColor(vars["--fg"]), parseColor(vars["--fg-muted"]))).toBeGreaterThanOrEqual(1.3);
      expect(contrastRatio(parseColor(vars["--fg-muted"]), parseColor(vars["--fg-subtle"]))).toBeGreaterThanOrEqual(1.25);
    },
  );

  it("fails when a color drops below 4.5", () => {
    expect(contrastRatio(parseColor("#71717A"), parseColor("#1E1E22"))).toBeLessThan(MIN_CONTRAST);
    expect(contrastRatio(parseColor("#80808A"), parseColor("#FFFFFF"))).toBeLessThan(MIN_CONTRAST);
    expect(contrastRatio(parseColor("#2F855A"), parseColor("#F7F7F8"))).toBeLessThan(MIN_CONTRAST);
  });
});
