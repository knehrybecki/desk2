import { describe, expect, it } from "vitest";
import { greetingKey, startGreeting } from "./greeting";

const at = (hour: number) => new Date(2026, 0, 5, hour, 0, 0);
const t = (key: string) => ({ "start.greeting.morning": "Dzień dobry", "start.greeting.day": "Cześć", "start.greeting.evening": "Dobry wieczór" })[key] ?? key;

describe("start greeting", () => {
  it("picks the part of the day from the local hour", () => {
    expect(greetingKey(at(6))).toBe("start.greeting.morning");
    expect(greetingKey(at(13))).toBe("start.greeting.day");
    expect(greetingKey(at(20))).toBe("start.greeting.evening");
    expect(greetingKey(at(2))).toBe("start.greeting.evening");
  });
  it("uses the saved name and never invents one", () => {
    expect(startGreeting(t, "  Zofia ", at(20))).toBe("Dobry wieczór, Zofia");
    expect(startGreeting(t, "", at(20))).toBe("Dobry wieczór");
    expect(startGreeting(t, undefined, at(9))).toBe("Dzień dobry");
  });
});
