import { describe, expect, it } from "vitest";
import { releaseReservedInstance, reserveNextInstance, type InFlightInstances } from "./sessionInstance";

describe("concurrent session instance reservation", () => {
  it("reserves the old Desk's main instance 0 and fills gaps after existing sessions", () => {
    const inFlight: InFlightInstances = new Map();
    const existing = [{ path: "/p/app", agent: "claude", instance: 2 }];
    expect(reserveNextInstance(inFlight, existing, "/p/app", "claude")).toBe(0);
    expect(reserveNextInstance(inFlight, existing, "/p/app", "claude")).toBe(1);
    expect(reserveNextInstance(inFlight, existing, "/p/app", "claude")).toBe(3);
  });

  it("assigns distinct sequential instances to concurrent Run launches before refresh", () => {
    const inFlight: InFlightInstances = new Map();
    let existing = [{ path: "/p/app", agent: "run", instance: 0 }];

    const first = reserveNextInstance(inFlight, existing, "/p/app", "run");
    const second = reserveNextInstance(inFlight, existing, "/p/app", "run");
    const third = reserveNextInstance(inFlight, existing, "/p/app", "run");

    expect([first, second, third]).toEqual([1, 2, 3]);

    // Once the first launch is visible to the caller, its reservation is no longer needed.
    existing = [...existing, { path: "/p/app", agent: "run", instance: first }];
    releaseReservedInstance(inFlight, "/p/app", "run", first);
    const fourth = reserveNextInstance(inFlight, existing, "/p/app", "run");
    expect(fourth).toBe(4);

    // Other projects and agents remain independent.
    expect(reserveNextInstance(inFlight, existing, "/p/app", "claude")).toBe(0);
    expect(reserveNextInstance(inFlight, existing, "/p/other", "run")).toBe(0);

    releaseReservedInstance(inFlight, "/p/app", "run", second);
    releaseReservedInstance(inFlight, "/p/app", "run", third);
    releaseReservedInstance(inFlight, "/p/app", "run", fourth);
    expect(inFlight.has("/p/app\0run")).toBe(false);
  });
});
