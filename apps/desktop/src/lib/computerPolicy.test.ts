import { describe, expect, it, vi } from "vitest";
import { computerPolicy, syncComputerPolicy } from "./computerPolicy";

describe("saved computer policy", () => {
  it("fails closed before layout loads and pauses on takeover unless told otherwise", () => {
    expect(computerPolicy(null, "ask")).toEqual({ enabled: false, takeover: true, free: false, freeClicks: false, preview: false });
    expect(computerPolicy({ computerUse: true, computerPause: false }, "ask")).toEqual({
      enabled: true, takeover: false, free: false, freeClicks: false, preview: false,
    });
  });

  it("only the setting about consents to clicks decides what Desk asks about", () => {
    // "Pytaj przy każdym odczycie i przewijaniu" is about reading: switching it off must not free the clicks.
    expect(computerPolicy({ computerUse: true, computerAsk: false }, "ask")).toMatchObject({ freeClicks: false, preview: false });
    expect(computerPolicy({ computerUse: true }, "safe")).toMatchObject({ freeClicks: true, preview: false });
    expect(computerPolicy({ computerUse: true }, "dry-run")).toMatchObject({ free: false, freeClicks: false, preview: true });
    expect(computerPolicy({ computerUse: true }, "free")).toMatchObject({ enabled: true, free: true, preview: false });
    expect(computerPolicy({ computerUse: false }, "free").enabled).toBe(false);
  });

  it("reaches the running session after a saved change and stops it when control is switched off", () => {
    const session = { active: true, updateOptions: vi.fn() };
    const stop = vi.fn();
    syncComputerPolicy(session, { computerUse: true, computerAsk: false, computerPause: false }, "ask", stop);
    // Without "ask": what the person has chosen for this session stays theirs.
    expect(session.updateOptions).toHaveBeenLastCalledWith({ takeover: false, free: false, freeClicks: false, preview: false });
    syncComputerPolicy(session, { computerUse: true, computerPause: true }, "dry-run", stop);
    expect(session.updateOptions).toHaveBeenLastCalledWith({ takeover: true, free: false, freeClicks: false, preview: true });
    expect(stop).not.toHaveBeenCalled();
    syncComputerPolicy(session, { computerUse: false }, "ask", stop);
    expect(stop).toHaveBeenCalledOnce();
    expect(session.updateOptions).toHaveBeenCalledTimes(2);
  });
});
