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
import { BOT_AVATAR_SELECTOR } from "./botEyes";
import { compile } from "@/dc/logic";
import { renderTemplate } from "@/dc/render";

describe("mapAvatarState", () => {
  it("defaults to idle when input is empty or missing", () => {
    expect(mapAvatarState(undefined)).toBe("idle");
    expect(mapAvatarState(null)).toBe("idle");
    expect(mapAvatarState({})).toBe("idle");
    expect(mapAvatarState({ status: "completed" })).toBe("idle");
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
    expect(mapAvatarState({ error: "   ", working: true })).toBe("thinking");
    expect(mapAvatarState({ error: "", speaking: true })).toBe("speaking");
  });

  it("maps Desk status strings across sessions, workflows, bots, and calls", () => {
    expect(mapAvatarState({ status: "working" })).toBe("thinking");
    expect(mapAvatarState({ status: "running" })).toBe("thinking");
    expect(mapAvatarState({ status: "streaming" })).toBe("thinking");
    expect(mapAvatarState({ status: "listening" })).toBe("thinking");

    expect(mapAvatarState({ status: "waiting" })).toBe("waiting-for-approval");
    expect(mapAvatarState({ status: "ringing" })).toBe("waiting-for-approval");
    expect(mapAvatarState({ status: "approval" })).toBe("waiting-for-approval");

    expect(mapAvatarState({ status: "speaking" })).toBe("speaking");
    expect(mapAvatarState({ status: "talking" })).toBe("speaking");

    expect(mapAvatarState({ status: "failed" })).toBe("error");
    expect(mapAvatarState({ status: "exited" })).toBe("error");
    expect(mapAvatarState({ status: "stopped" })).toBe("error");
    expect(mapAvatarState({ status: "rejected" })).toBe("error");

    expect(mapAvatarState({ status: "done" })).toBe("idle");
    expect(mapAvatarState({ status: "queued" })).toBe("idle");
    expect(mapAvatarState({ status: "unknown-status" })).toBe("idle");
  });

  it("maps boolean activity indicators to thinking", () => {
    expect(mapAvatarState({ busy: true })).toBe("thinking");
    expect(mapAvatarState({ working: true })).toBe("thinking");
    expect(mapAvatarState({ live: true })).toBe("thinking");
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

  it("keeps body and eye tokens when a provider alias is used", () => {
    expect(resolveAvatarSpec("codex").colorVar).toBe("--agent-codex");
    expect(resolveAvatarSpec("antigravity").shape).toBe(resolveAvatarSpec("gemini").shape);
  });
});

describe("audio level helpers", () => {
  it("preserves actual silence and positive levels through the desktop template renderer", () => {
    const nodes = compile('<desk-avatar id="bot-blob-orange" state="speaking" audio-level="{{level}}"></desk-avatar>');
    const render = (level: number | null) => renderToStaticMarkup(renderTemplate(nodes, { level }));
    expect(render(0)).toContain('data-has-level="true"');
    expect(render(0)).toContain("--av-level:0.000");
    expect(render(0.25)).toContain("--av-level:0.250");
    expect(render(0.25)).toContain("desk-av__mouth");
    expect(render(null)).toContain('data-has-level="false"');
  });

  it("renders maker brand marks for provider agents and reserves character faces for bots", () => {
    const claudeHtml = renderToStaticMarkup(renderTemplate(compile('<desk-avatar id="claude"></desk-avatar>'), {}));
    const codexHtml = renderToStaticMarkup(renderTemplate(compile('<desk-avatar id="codex"></desk-avatar>'), {}));
    const botHtml = renderToStaticMarkup(renderTemplate(compile('<desk-avatar id="bot-blob-orange"></desk-avatar>'), {}));
    expect(claudeHtml).toContain('data-av-brand="claude"');
    expect(claudeHtml).not.toContain("desk-av__eyes");
    expect(codexHtml).toContain('data-av-brand="codex"');
    expect(codexHtml).not.toContain("desk-av__eyes");
    expect(botHtml).toContain("desk-av__eyes");
    expect(botHtml).toContain("desk-av--bot");
    expect(claudeHtml).not.toContain("desk-av--bot");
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
    const avatarCss = readFileSync(new URL("../styles/avatars.css", import.meta.url), "utf8");
    const reduced = avatarCss.split("@media (prefers-reduced-motion: reduce)")[1];
    expect(reduced).toContain("animation: none !important");
    expect(reduced).toContain("transition: none !important");
    expect(reduced).toMatch(/\.desk-av__mouth\s*\{\s*display: none/);
    expect(reduced).toMatch(/\.desk-av__body,\s*\.desk-av__ring,\s*\.desk-av__eyes\s*\{\s*transform: none !important/);
    expect(avatarCss).not.toContain("deskAvSpeak");
  });
});
