import { describe, expect, it } from "vitest";
import {
  clampAudioLevel,
  computeSpeakingScale,
  mapAvatarState,
  resolveAvatarSpec,
} from "@desk2/protocol";

describe("mobile shared avatar state mapping", () => {
  it("maps mobile session, call, and approval inputs into canonical states", () => {
    expect(mapAvatarState({ status: "idle" })).toBe("idle");
    expect(mapAvatarState({ status: "working" })).toBe("thinking");
    expect(mapAvatarState({ status: "exited" })).toBe("error");
    expect(mapAvatarState({ waitingForApproval: true })).toBe("waiting-for-approval");
    expect(mapAvatarState({ speaking: true })).toBe("speaking");
  });

  it("applies error and explicit precedence consistently", () => {
    expect(mapAvatarState({ error: true, speaking: true })).toBe("error");
    expect(mapAvatarState({ state: "waiting-for-approval", error: true })).toBe("waiting-for-approval");
  });

  it("clamps voice level and computes speaking scale", () => {
    expect(clampAudioLevel(-1)).toBe(0);
    expect(clampAudioLevel(0.25)).toBe(0.25);
    expect(clampAudioLevel(2)).toBe(1);
    expect(computeSpeakingScale(0.5, "speaking")).toBeCloseTo(1.08);
    expect(computeSpeakingScale(0.5, "idle")).toBe(1);
  });

  it("resolves mobile agents and bots to matching Desk specs", () => {
    expect(resolveAvatarSpec("claude").shape).toBe("clover");
    expect(resolveAvatarSpec("codex").shape).toBe("squircle");
    expect(resolveAvatarSpec("gemini").shape).toBe("star");
    expect(resolveAvatarSpec("grok").shape).toBe("shield");
    expect(resolveAvatarSpec("bot-blob-orange").shape).toBe("drop");
  });
});
