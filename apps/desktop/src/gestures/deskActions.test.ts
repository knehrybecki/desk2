import { describe, expect, it, vi } from "vitest";
import type { CoffeeLevel, CoffeeStatus } from "@desk2/protocol";
import {
  cycleCoffee,
  DESK_GATE,
  isCameraCover,
  isCupPose,
  KawaGate,
  LockGate,
  nextCoffeeLevel,
  triggerDeskLock,
} from "./deskActions";

const cupBase = { fist: false, open: false, point: false, v: false, rawPinch: false, pr: 0.55 };

describe("desk gesture actions (kawa & blokada)", () => {
  it("recognizes cup pose only when fingers are partially curled and thumb is open", () => {
    expect(isCupPose(cupBase, [1.05, 1.08, 1.06, 1.04])).toBe(true);
    expect(isCupPose({ ...cupBase, fist: true }, [1.05, 1.08, 1.06, 1.04])).toBe(false);
    expect(isCupPose({ ...cupBase, open: true }, [1.05, 1.08, 1.06, 1.04])).toBe(false);
    expect(isCupPose({ ...cupBase, pr: 0.2 }, [1.05, 1.08, 1.06, 1.04])).toBe(false);
    expect(isCupPose(cupBase, [1.4, 1.4, 1.4, 1.4])).toBe(false);
  });

  it("recognizes camera cover only when an open palm fills the frame", () => {
    expect(isCameraCover(true, 360, 720)).toBe(true);
    expect(isCameraCover(true, 200, 720)).toBe(false);
    expect(isCameraCover(false, 500, 720)).toBe(false);
    expect(isCameraCover(true, 300, 0)).toBe(false);
  });

  it("KawaGate requires fist before cup pose and fires once after 1 s", () => {
    const gate = new KawaGate();
    let fired = false;
    for (let t = 0; t < 3000; t += 50) fired ||= gate.step(false, true, t, 50);
    expect(fired).toBe(false);

    gate.step(true, false, 3000, 50);
    let fires = 0;
    for (let t = 3100; t <= 3100 + DESK_GATE.KAWA_HOLD_MS + 500; t += 50) {
      if (gate.step(false, true, t, 50)) fires++;
    }
    expect(fires).toBe(1);
  });

  it("LockGate fires once after 1 s of camera cover and resets when released", () => {
    const gate = new LockGate();
    let fires = 0;
    for (let t = 0; t < 600; t += 100) if (gate.step(true, 100)) fires++;
    expect(fires).toBe(0);
    expect(gate.step(false, 100)).toBe(false);
    expect(gate.progress).toBe(0);
    for (let t = 0; t < DESK_GATE.LOCK_HOLD_MS + 200; t += 100) if (gate.step(true, 100)) fires++;
    expect(fires).toBe(1);
  });

  it("cycles coffee levels off -> awake -> lid -> off via api.coffeeSet", async () => {
    expect(nextCoffeeLevel("off")).toBe("awake");
    expect(nextCoffeeLevel("awake")).toBe("lid");
    expect(nextCoffeeLevel("lid")).toBe("off");

    let current: CoffeeLevel = "off";
    const status = (): Promise<CoffeeStatus> =>
      Promise.resolve({ level: current, helperInstalled: false, sleepDisabled: current === "lid", stoppedBecause: null });
    const setCoffee = vi.fn(async (level: CoffeeLevel): Promise<CoffeeStatus> => {
      current = level;
      return status();
    });

    await cycleCoffee(status, setCoffee);
    expect(setCoffee).toHaveBeenLastCalledWith("awake");
    await cycleCoffee(status, setCoffee);
    expect(setCoffee).toHaveBeenLastCalledWith("lid");
    await cycleCoffee(status, setCoffee);
    expect(setCoffee).toHaveBeenLastCalledWith("off");
  });

  it("triggers lockDesk once invoked", async () => {
    const lockDesk = vi.fn(() => Promise.resolve());
    await triggerDeskLock(lockDesk);
    expect(lockDesk).toHaveBeenCalledTimes(1);
  });
});
