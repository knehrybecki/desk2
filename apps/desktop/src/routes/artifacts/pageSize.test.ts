import { describe, expect, it } from "vitest";
import { frameOf, hasPhone, hasSizes, screenOf, toldSize, type Look } from "./pageSize";

const fit: Look = { zoom: "fit", phone: false };
const real: Look = { zoom: "full", phone: false };
const mockup = { kind: "mockup", format: "html" } as const;
const computer = screenOf(mockup, fit)!;
const phone = screenOf(mockup, { ...fit, phone: true })!;

describe("the screen of a page", () => {
  it("a mockup gets a whole window, whatever the panel, and a phone only when asked", () => {
    expect(computer).toEqual({ width: 1600, height: 1000 });
    expect(phone).toEqual({ width: 390, height: 844 });
    expect(screenOf(mockup, real)).toBe(computer);
  });

  it("a document and a picture take the room they have; a picture also its real size", () => {
    const doc = { kind: "document", format: "markdown" } as const;
    const picture = { kind: "mockup", format: "png" } as const;
    expect([screenOf(doc, fit), hasSizes(doc), hasPhone(doc)]).toEqual([null, false, false]);
    expect([screenOf(picture, fit), screenOf(picture, real), hasPhone(picture)]).toEqual([null, computer, false]);
    expect(screenOf({ kind: "document", format: "html" }, fit)).toBeNull();
  });
});

describe("the frame of a page", () => {
  const panel = { width: 640, height: 900 };
  const window = { width: 1600, height: 1000 };

  it("scales a whole window down and keeps its shape", () => {
    expect(frameOf(panel, computer, "fit", window)).toEqual({ width: 1600, height: 1000, scale: 0.4 });
    // Before it has said anything, too: nothing jumps.
    expect(frameOf(panel, computer, "fit", undefined)).toEqual({ width: 1600, height: 1000, scale: 0.4 });
  });

  it("shows it 1:1 to scroll", () => {
    expect(frameOf(panel, computer, "full", window)).toEqual({ width: 1600, height: 1000, scale: 1 });
  });

  it("never makes it bigger than it is", () => {
    expect(frameOf({ width: 2400, height: 1300 }, computer, "fit", window).scale).toBe(1);
    expect(frameOf(panel, phone, "fit", { width: 390, height: 844 }).scale).toBe(1);
  });

  it("leaves room for the scrollbar when the fitted window is higher than the room", () => {
    expect(frameOf({ width: 810, height: 400 }, computer, "fit", window).scale).toBe(0.5);
  });

  it("a long page, or one that says nothing, takes the whole height", () => {
    for (const told of [{ width: 1600, height: 5000 }, null]) {
      expect(frameOf(panel, computer, "fit", told)).toEqual({ width: 1600, height: 2250, scale: 0.4 });
      expect(frameOf(panel, computer, "full", told)).toEqual({ width: 1600, height: 890, scale: 1 });
    }
  });

  it("a page wider than the screen is not cut, but on a phone it stays a phone", () => {
    expect(frameOf(panel, computer, "fit", { width: 2000, height: 1000 })).toMatchObject({ width: 2000, scale: 0.32 });
    expect(frameOf(panel, phone, "fit", { width: 1600, height: 844 }).width).toBe(390);
  });

  it("stands before the room is measured", () => {
    expect(frameOf({ width: 0, height: 0 }, computer, "fit", null)).toEqual({ width: 1600, height: 1, scale: 1 });
  });
});

it("takes only two sane numbers from a page", () => {
  expect(toldSize({ deskArtifact: [1600, 3000] })).toEqual({ width: 1600, height: 3000 });
  expect(toldSize({ deskArtifact: [1e9, 10] })).toEqual({ width: 4000, height: 10 });
  for (const bad of [null, "x", { hostile: "closed" }, { deskArtifact: "1600" }, { deskArtifact: [1] }, { deskArtifact: [1, 2, 3] }, { deskArtifact: ["1", 2] }, { deskArtifact: [NaN, 2] }, { deskArtifact: [-1, 2] }, { deskArtifact: [Infinity, 2] }])
    expect(toldSize(bad)).toBeNull();
});
