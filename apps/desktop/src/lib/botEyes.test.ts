import { describe, expect, it } from "vitest";
import { BOT_EYE_RADIUS, computeBotEyeOffset } from "./botEyes";

describe("computeBotEyeOffset", () => {
  it("returns 0, 0 when the pointer is at the centre", () => {
    expect(computeBotEyeOffset(100, 200, 100, 200)).toEqual({ lx: 0, ly: 0 });
  });

  it("points right (lx > 0, ly = 0) when the pointer is right of centre", () => {
    const offset = computeBotEyeOffset(100 + BOT_EYE_RADIUS / 2, 200, 100, 200);
    expect(offset.lx).toBeCloseTo(0.5);
    expect(offset.lx).toBeGreaterThan(0);
    expect(offset.ly).toBe(0);
  });

  it("clamps to 1 when the pointer is far away along an axis", () => {
    expect(computeBotEyeOffset(1000, 200, 100, 200)).toEqual({ lx: 1, ly: 0 });
    expect(computeBotEyeOffset(-1000, 200, 100, 200)).toEqual({ lx: -1, ly: 0 });
    expect(computeBotEyeOffset(100, 1000, 100, 200)).toEqual({ lx: 0, ly: 1 });
    expect(computeBotEyeOffset(100, -1000, 100, 200)).toEqual({ lx: 0, ly: -1 });
  });

  it("normalises far diagonal offsets to unit length within -1..1", () => {
    const offset = computeBotEyeOffset(1100, 1200, 100, 200);
    expect(offset.lx).toBeCloseTo(Math.SQRT1_2);
    expect(offset.ly).toBeCloseTo(Math.SQRT1_2);
    expect(Math.hypot(offset.lx, offset.ly)).toBeCloseTo(1);
    expect(offset.lx).toBeLessThanOrEqual(1);
    expect(offset.ly).toBeLessThanOrEqual(1);
  });

  it("reaches full deflection at the configured radius", () => {
    expect(computeBotEyeOffset(100 + 240, 200, 100, 200)).toEqual({ lx: 1, ly: 0 });
    expect(computeBotEyeOffset(100 + 50, 200, 100, 200, 100)).toEqual({ lx: 0.5, ly: 0 });
  });

  it("returns 0, 0 for invalid radius or non-finite coordinates", () => {
    expect(computeBotEyeOffset(200, 200, 100, 200, 0)).toEqual({ lx: 0, ly: 0 });
    expect(computeBotEyeOffset(200, 200, 100, 200, -10)).toEqual({ lx: 0, ly: 0 });
    expect(computeBotEyeOffset(Number.NaN, 200, 100, 200)).toEqual({ lx: 0, ly: 0 });
    expect(computeBotEyeOffset(Number.POSITIVE_INFINITY, 200, 100, 200)).toEqual({ lx: 0, ly: 0 });
  });
});
