import { describe, expect, it } from "vitest";
import { ago, deviceKind, deviceViews, previewDevice, qrFor } from "./remoteModel";

describe("remote model", () => {
  it("encodes the pairing payload as a real QR path", () => {
    const small = qrFor("desk1:abc");
    expect(small.view).toBe("0 0 29 29"); // version 1: 21 modules + quiet zone
    expect(small.path.startsWith("M")).toBe(true);
    const long = qrFor("desk1:" + "x".repeat(180));
    const size = Number(long.view.split(" ")[2]);
    expect(size).toBeGreaterThan(29);
    // finder pattern top-left starts at the quiet zone offset
    expect(long.path).toContain("M4 4h7v1h-7z");
  });

  it("classifies devices and routes", () => {
    expect(deviceKind("Adam's iPhone")).toBe("ios");
    expect(deviceKind("iPad Pro")).toBe("ipad");
    expect(deviceKind("Pixel 10")).toBe("android");
    const [d] = deviceViews([{ name: "Pixel", nodeId: "n1", pairedAt: 0, lastSeen: 5, route: { kind: "relay", latencyMs: 80 } }]);
    expect(d).toMatchObject({ id: "n1", kind: "android", route: "relay", latencyMs: 80 });
  });

  it("describes how long ago a device was seen", () => {
    expect(ago(0, 2 * 86400 + 5)).toBe("2 dni temu");
    expect(ago(0, 3600)).toBe("1 godzinę temu");
    expect(ago(0, 30)).toBe("1 min temu");
  });

  it("never binds the phone preview to one of two same-kind devices", () => {
    const two = deviceViews([
      { name: "iPhone", nodeId: "a".repeat(20), pairedAt: 0, lastSeen: 1, route: null },
      { name: "iPhone", nodeId: "b".repeat(20), pairedAt: 0, lastSeen: 2, route: null },
    ]);
    expect(previewDevice(two, "ios")).toBeNull();
    expect(two[0].fingerprint).not.toBe(two[1].fingerprint);
    expect(previewDevice([two[0]], "ios")?.id).toBe("a".repeat(20));
    expect(previewDevice(two, "android")).toBeNull();
  });
});
