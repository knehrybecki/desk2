import { describe, expect, it, vi } from "vitest";
import { computerPolicy, syncComputerPolicy } from "./computerPolicy";

describe("saved computer policy", () => {
  it("fails closed before layout loads and defaults to asking and takeover pause", () => {
    expect(computerPolicy(null)).toEqual({ enabled: false, ask: true, takeover: true });
    expect(computerPolicy({ computerUse: true })).toEqual({ enabled: true, ask: true, takeover: true });
  });
  it("updates the live loop after a persisted change and stops it when disabled", () => {
    const session = { active: true, updateOptions: vi.fn() };
    const stop = vi.fn();
    syncComputerPolicy(session, { computerUse: true, computerAsk: false, computerPause: false }, stop);
    expect(session.updateOptions).toHaveBeenLastCalledWith({ ask: false, takeover: false });
    syncComputerPolicy(session, { computerUse: true, computerAsk: true, computerPause: true }, stop);
    expect(session.updateOptions).toHaveBeenLastCalledWith({ ask: true, takeover: true });
    syncComputerPolicy(session, { computerUse: false }, stop);
    expect(stop).toHaveBeenCalledOnce();
  });
});
