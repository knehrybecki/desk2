import { describe, expect, it } from "vitest";
import { defaultCallRules, callTime, callMinutes } from "./agentCalls";
describe("call rules", () => {
  it("is opt-in and does not invent a caller", () => {
    expect(defaultCallRules()).toMatchObject({approval:false,tests:false,deploy:false,limit:false,agents:[]});
  });
  it("round trips editable quiet hours and rejects invalid time", () => {
    for (const n of [0,419,420,1320,1439]) expect(callMinutes(callTime(n))).toBe(n);
    for (const s of ["24:00","10:60","garbage","-1:00"]) expect(callMinutes(s)).toBeNull();
  });
});
