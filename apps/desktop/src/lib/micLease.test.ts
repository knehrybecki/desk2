import { describe, expect, it } from "vitest";
import { MicLease } from "./micLease";

describe("MicLease", () => {
  it("only the owner releases the mic", () => {
    const m = new MicLease();
    m.acquire("call");
    m.acquire("live");
    expect(m.release("call")).toBe(false);
    expect(m.owner).toBe("live");
    expect(m.release("live")).toBe(true);
    expect(m.release("live")).toBe(false);
  });

  it("routes transcripts only to the active owner and matching capture id (D14)", () => {
    const m = new MicLease();
    const liveGrant = m.acquire("live");
    expect(m.bindCapture("live", 7, liveGrant.token)).toBe(true);
    expect(m.accepts("live", { owner: "live", captureId: 7 })).toBe(true);
    expect(m.accepts("live", { owner: "live", captureId: 6 })).toBe(false);
    expect(m.accepts("live", { owner: "call", captureId: 7 })).toBe(false);

    // Handover to call suspends live routing even for untagged events.
    const callGrant = m.acquire("call");
    expect(m.release("live", liveGrant.token)).toBe(false);
    expect(m.bindCapture("live", 8, liveGrant.token)).toBe(false);
    expect(m.accepts("live", {})).toBe(false);
    expect(m.accepts("call", {})).toBe(true);
    expect(m.release("call", callGrant.token)).toBe(true);
  });
});
