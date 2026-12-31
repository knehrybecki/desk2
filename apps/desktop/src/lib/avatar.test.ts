import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  AVATAR_SHAPES,
  AVATAR_STATES,
  clampAudioLevel,
  computeSpeakingScale,
  mapAvatarState,
  resolveAvatarSpec,
} from "@desk2/protocol";
import { outline, type AvatarForm } from "./avatarForms";
import { avatarToneStyle } from "@/components/AgentAvatar";
import { BOT_AVATAR_SELECTOR } from "./botEyes";
import { BOT_AVATARS, OPENBOT_QUICK_PRESETS } from "./botPresets";
import { compile } from "@/dc/logic";
import { renderTemplate } from "@/dc/render";

describe("mapAvatarState", () => {
  it("defaults to idle when input is empty or missing", () => {
    expect(mapAvatarState(undefined)).toBe("idle");
    expect(mapAvatarState(null)).toBe("idle");
    expect(mapAvatarState({})).toBe("idle");
    expect(mapAvatarState({ status: "paused" })).toBe("idle");
  });

  it("maps all canonical state names explicitly", () => {
    for (const state of AVATAR_STATES) {
      expect(mapAvatarState({ state })).toBe(state);
    }
    expect(mapAvatarState({ state: "  THINKING " })).toBe("thinking");
  });

  it("respects precedence: explicit state > error > speaking > waiting > status > busy", () => {
    expect(
      mapAvatarState({
        state: "idle",
        error: true,
        speaking: true,
        waitingForApproval: true,
        status: "working",
        busy: true,
      }),
    ).toBe("idle");

    expect(
      mapAvatarState({
        error: "boom",
        speaking: true,
        waitingForApproval: true,
        status: "working",
      }),
    ).toBe("error");

    expect(
      mapAvatarState({
        speaking: true,
        waitingForApproval: true,
        status: "working",
      }),
    ).toBe("speaking");

    expect(
      mapAvatarState({
        waitingForApproval: true,
        status: "working",
      }),
    ).toBe("waiting-for-approval");

    expect(mapAvatarState({ pendingApproval: true, busy: true })).toBe("waiting-for-approval");
  });

  it("ignores blank error strings and falls through to active flags", () => {
    expect(mapAvatarState({ error: "   ", working: true })).toBe("working");
    expect(mapAvatarState({ error: "", speaking: true })).toBe("speaking");
  });

  it("maps Desk status strings across sessions, workflows, bots, and calls", () => {
    expect(mapAvatarState({ status: "working" })).toBe("working");
    expect(mapAvatarState({ status: "running" })).toBe("working");
    expect(mapAvatarState({ status: "streaming" })).toBe("working");
    expect(mapAvatarState({ status: "connecting", busy: true })).toBe("thinking");
    expect(mapAvatarState({ status: "listening" })).toBe("listening");
    expect(mapAvatarState({ status: "background" })).toBe("background");
    expect(mapAvatarState({ status: "wakes" })).toBe("asleep");

    expect(mapAvatarState({ status: "waiting" })).toBe("waiting-for-approval");
    expect(mapAvatarState({ status: "ringing" })).toBe("waiting-for-approval");
    expect(mapAvatarState({ status: "approval" })).toBe("waiting-for-approval");

    expect(mapAvatarState({ status: "speaking" })).toBe("speaking");
    expect(mapAvatarState({ status: "talking" })).toBe("speaking");

    expect(mapAvatarState({ status: "failed" })).toBe("error");
    expect(mapAvatarState({ status: "exited" })).toBe("error");
    expect(mapAvatarState({ status: "stopped" })).toBe("error");
    expect(mapAvatarState({ status: "rejected" })).toBe("error");

    expect(mapAvatarState({ status: "done" })).toBe("done");
    expect(mapAvatarState({ status: "finished" })).toBe("done");
    expect(mapAvatarState({ status: "queued" })).toBe("idle");
    expect(mapAvatarState({ status: "unknown-status" })).toBe("idle");
  });

  it("maps boolean activity indicators to working", () => {
    expect(mapAvatarState({ busy: true })).toBe("working");
    expect(mapAvatarState({ working: true })).toBe("working");
    expect(mapAvatarState({ live: true })).toBe("working");
  });
});

describe("defensive avatar inputs", () => {
  it("never resolves inherited object keys as a state or visual spec", () => {
    for (const id of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(mapAvatarState({ status: id })).toBe("idle");
      const spec = resolveAvatarSpec(id);
      expect(spec.id).toBe(id.toLowerCase());
      expect(AVATAR_SHAPES).toContain(spec.shape);
      expect(spec.eyeLayout.ew).toBeGreaterThan(0);
    }
  });

  it("keeps body and eye tokens when a provider alias is used, and gives Antigravity its own brand entry", () => {
    expect(resolveAvatarSpec("codex").colorVar).toBe("--agent-codex");
    expect(resolveAvatarSpec("dot").baseColor).toBe(resolveAvatarSpec("codex").baseColor);
    expect(resolveAvatarSpec("chatgpt").baseColor).toBe(resolveAvatarSpec("codex").baseColor);
    expect(resolveAvatarSpec("antigravity").colorVar).toBe("--agent-antigravity");
    expect(resolveAvatarSpec("agy").baseColor).toBe(resolveAvatarSpec("antigravity").baseColor);
    expect(resolveAvatarSpec("antigravity").baseColor).not.toBe(resolveAvatarSpec("gemini").baseColor);
  });
});

describe("audio level helpers", () => {
  it("preserves actual silence and positive levels through the desktop template renderer", () => {
    const nodes = compile('<desk-avatar id="bot-blob-orange" state="speaking" audio-level="{{level}}"></desk-avatar>');
    const render = (level: number | null) => renderToStaticMarkup(renderTemplate(nodes, { level }));
    expect(render(0)).toContain('data-has-level="true"');
    expect(render(0)).toContain("--av-level:0.000");
    expect(render(0.25)).toContain("--av-level:0.250");
    expect(render(null)).toContain('data-has-level="false"');
  });

  it("renders maker brand marks for provider agents and reserves character faces for bots", () => {
    const claudeHtml = renderToStaticMarkup(renderTemplate(compile('<desk-avatar id="claude"></desk-avatar>'), {}));
    const codexHtml = renderToStaticMarkup(renderTemplate(compile('<desk-avatar id="codex"></desk-avatar>'), {}));
    const botHtml = renderToStaticMarkup(renderTemplate(compile('<desk-avatar id="bot-blob-orange"></desk-avatar>'), {}));
    expect(claudeHtml).toContain('data-av-brand="claude"');
    expect(claudeHtml).toContain("--av-base:#D97757");
    expect(claudeHtml).not.toContain("desk-av__eyes");
    expect(codexHtml).toContain('data-av-brand="codex"');
    expect(codexHtml).toContain("--av-base:#60636C");
    expect(codexHtml).not.toContain("desk-av__eyes");
    expect(botHtml).toContain("desk-av__eyes");
    expect(botHtml).toContain("desk-av--bot");
    expect(claudeHtml).not.toContain("desk-av--bot");

    for (const [id, expectedBrand] of [
      ["dot", "codex"],
      ["chatgpt", "codex"],
      ["agy", "antigravity"],
      ["opencode2", "opencode"],
      ["amp", "amp"],
      ["copilot", "copilot"],
      ["devin", "devin"],
      ["goose", "goose"],
      ["kiro", "kiro"],
    ] as const) {
      const html = renderToStaticMarkup(renderTemplate(compile(`<desk-avatar id="${id}"></desk-avatar>`), {}));
      expect(html).toContain(`data-av-brand="${expectedBrand}"`);
      expect(html).toContain("desk-av--brand");
      expect(html).not.toContain("desk-av__eyes");
    }
  });

  it("sets row and tab light tones from true brand hues and strengths", () => {
    const baseOf = (id: string) => (avatarToneStyle(id) as Record<string, string>)["--av-base"];
    expect(baseOf("claude")).toBe("oklch(0.66 0.0756 39)");
    expect(baseOf("codex")).toBe("oklch(0.66 0.0047 260)");
    expect(baseOf("dot")).toBe(baseOf("codex"));
    expect(baseOf("chatgpt")).toBe(baseOf("codex"));
    expect(baseOf("gemini")).toBe("oklch(0.66 0.0944 258)");
    expect(baseOf("antigravity")).toBe("oklch(0.66 0.0708 258)");
    expect(baseOf("agy")).toBe(baseOf("antigravity"));
    expect(baseOf("mistral-vibe")).toBe("oklch(0.66 0.0944 38)");
    expect(baseOf("amp")).toBe("oklch(0.66 0.0378 130)");
    expect(baseOf("cursor")).toBe("oklch(0.66 0.0047 90)");
    expect(baseOf("grok")).toBe("oklch(0.66 0.0047 260)");
    expect(baseOf("opencode2")).toBe("oklch(0.66 0.0047 260)");
    // Bots keep their hex base colour unchanged.
    expect(baseOf("bot-blob-orange")).toBe("#E3794A");
  });

  it("keeps every brand Stworek visibly separated from dark surfaces (#17171B) and legible under a white mark", () => {
    const lum = (hex: string) => {
      const n = Number.parseInt(hex.slice(1), 16);
      const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((c) => {
        const v = c / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: string, b: string) => {
      const [l1, l2] = [lum(a), lum(b)];
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const neutralBrands = ["codex", "dot", "grok", "cursor", "opencode", "aider", "copilot"] as const;
    for (const id of [...neutralBrands, "claude", "gemini", "antigravity", "mistral-vibe", "amp"] as const) {
      const html = renderToStaticMarkup(renderTemplate(compile(`<desk-avatar id="${id}"></desk-avatar>`), {}));
      const base = /--av-base:(#[0-9a-f]{6})/i.exec(html)?.[1];
      expect(base, `missing --av-base for ${id}`).toBeDefined();
      expect(ratio(base!, "#17171B"), `${id} (${base}) blends into dark elevated #17171B`).toBeGreaterThanOrEqual(2.5);
      expect(ratio(base!, "#FFFFFF"), `${id} (${base}) white mark contrast`).toBeGreaterThanOrEqual(3.0);
      expect(ratio(resolveAvatarSpec(id).baseColor, "#17171B"), `protocol ${id} blends into #17171B`).toBeGreaterThanOrEqual(2.5);
    }
    for (const id of neutralBrands) {
      const html = renderToStaticMarkup(renderTemplate(compile(`<desk-avatar id="${id}"></desk-avatar>`), {}));
      const base = /--av-base:(#[0-9a-f]{6})/i.exec(html)![1];
      expect(ratio(base, "#FFFFFF"), `neutral ${id} (${base}) white mark contrast >= 4.5`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(base, "#F7F7F8"), `neutral ${id} (${base}) light canvas contrast >= 4.5`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("clamps audio levels cleanly into 0..1", () => {
    expect(clampAudioLevel(undefined)).toBe(0);
    expect(clampAudioLevel(null)).toBe(0);
    expect(clampAudioLevel(Number.NaN)).toBe(0);
    expect(clampAudioLevel(Number.POSITIVE_INFINITY)).toBe(0);
    expect(clampAudioLevel(-0.4)).toBe(0);
    expect(clampAudioLevel(0.35)).toBe(0.35);
    expect(clampAudioLevel(1.8)).toBe(1);
  });

  it("scales only while speaking", () => {
    expect(computeSpeakingScale(0.8, "idle")).toBe(1);
    expect(computeSpeakingScale(0.8, "thinking")).toBe(1);
    expect(computeSpeakingScale(0.8, "error")).toBe(1);
    expect(computeSpeakingScale(0.8, "waiting-for-approval")).toBe(1);
    expect(computeSpeakingScale(0, "speaking")).toBe(1);
    expect(computeSpeakingScale(0.5, "speaking")).toBeCloseTo(1.08);
    expect(computeSpeakingScale(1, "speaking")).toBeCloseTo(1.16);
    expect(computeSpeakingScale(3, "speaking")).toBeCloseTo(1.16);
  });
});

describe("resolveAvatarSpec", () => {
  it("gives each core agent its own distinct Desk shape", () => {
    const shapes = ["claude", "codex", "gemini", "grok"].map((id) => resolveAvatarSpec(id).shape);
    expect(new Set(shapes).size).toBe(4);
    for (const shape of shapes) {
      expect(AVATAR_SHAPES).toContain(shape);
    }
  });

  it("normalises av-- prefixes, role aliases, and bot aliases", () => {
    expect(resolveAvatarSpec("av--claude").shape).toBe(resolveAvatarSpec("claude").shape);
    expect(resolveAvatarSpec("lider").shape).toBe(resolveAvatarSpec("claude").shape);
    expect(resolveAvatarSpec("worker").shape).toBe(resolveAvatarSpec("codex").shape);
    expect(resolveAvatarSpec("krytyk").shape).toBe(resolveAvatarSpec("grok").shape);
    expect(resolveAvatarSpec("bot-fix").baseColor).toBe(resolveAvatarSpec("bot-blob-green").baseColor);
    expect(resolveAvatarSpec("bot-pr").baseColor).toBe(resolveAvatarSpec("bot-blob-blue").baseColor);
    expect(resolveAvatarSpec("bot-pet-owl").baseColor).toBe(resolveAvatarSpec("bot-blob-violet").baseColor);
  });

  it("maps every legacy animal id deterministically to a distinct-colour Stworek and keeps pickers Stworek-only", () => {
    const legacyAnimals = [
      "bot-pet-beaver",
      "bot-pet-bison",
      "bot-pet-squirrel",
      "bot-pet-owl",
      "bot-pet-stork",
    ];
    const specs = legacyAnimals.map((id) => resolveAvatarSpec(id));
    expect(specs.map((s) => s.baseColor)).toEqual(
      legacyAnimals.map((id) => resolveAvatarSpec(id).baseColor),
    );
    expect(new Set(specs.map((s) => s.baseColor)).size).toBe(legacyAnimals.length);
    for (const id of legacyAnimals) {
      const html = renderToStaticMarkup(renderTemplate(compile(`<desk-avatar id="${id}"></desk-avatar>`), {}));
      expect(html).toContain("desk-av--bot");
      expect(html).toContain("desk-av__eyes");
      expect(html).not.toContain("data-av-brand");
    }
    for (const id of [...BOT_AVATARS, ...OPENBOT_QUICK_PRESETS.map((p) => p.avatar)]) {
      expect(id).not.toMatch(/^bot-pet-/);
    }
  });

  it("supports hex colour bot defaults and deterministic unknown ids", () => {
    const hex = resolveAvatarSpec("#34d399");
    expect(hex.baseColor.toLowerCase()).toBe("#34d399");
    const a = resolveAvatarSpec("bot-custom-digest");
    const b = resolveAvatarSpec("bot-custom-digest");
    expect(a).toEqual(b);
  });

  it("keeps eye-follow selector covering both bot avatars and desk-av", () => {
    expect(BOT_AVATAR_SELECTOR).toContain('.av[class*="av--bot-"]');
    expect(BOT_AVATAR_SELECTOR).toContain(".desk-av");
  });
});

describe("reduced avatar motion", () => {
  it("disables live audio transforms as well as animations", () => {
    const avatarCss = readFileSync(new URL("../../../../packages/ui/src/styles/avatars.css", import.meta.url), "utf8");
    const reduced = avatarCss.split("@media (prefers-reduced-motion: reduce)")[1];
    expect(reduced).toContain("animation: none !important");
    expect(reduced).toContain("transition: none !important");
    expect(reduced).toMatch(/\.desk-av__body,\s*\.desk-av__eyes\s*\{\s*transform: none !important/);
  });

  it("draws every outline with the same steps, so that one turns into another instead of jumping", () => {
    const names = [...readFileSync(new URL("../../../../packages/ui/src/styles/avatars.css", import.meta.url), "utf8").matchAll(/--shape: var\(--form-(\w+)\)/g)].map((m) => m[1]);
    const steps = [...new Set([...names, "star", "sprout", "pill"])].map((form) => outline(form as AvatarForm).replace(/[-\d.]+/g, "n"));
    expect(names).toContain("bubble");
    expect(new Set(steps).size).toBe(1);
    expect(steps[0]).not.toContain("NaN");
  });
});
