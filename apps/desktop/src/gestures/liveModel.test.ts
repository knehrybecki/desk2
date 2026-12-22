import { describe, expect, it } from "vitest";
import { pl } from "@/i18n/pl";
import { en } from "@/i18n/en";
import {
  cameraPill,
  cameraWanted,
  GLOS_MODE_KEY,
  loadGlosMode,
  saveGlosMode,
  classifyCameraError,
  engineMode,
  handSegments,
  HAND_BONES,
  isStopPhrase,
  modelProblem,
  UI_MODE,
  uiModeAfter,
} from "./liveModel";

describe("live gestures on the Głos screen", () => {
  it("keeps enabled gestures running when the main window is hidden", () => {
    expect(cameraWanted(UI_MODE.mac, false)).toBe(false);
    expect(cameraWanted(UI_MODE.listen, false)).toBe(true);
    expect(cameraWanted(UI_MODE.desk, false)).toBe(true);
    expect(cameraWanted(UI_MODE.listen, true)).toBe(true);
    expect(cameraWanted(UI_MODE.desk, true)).toBe(true);
  });

  it("stops the gesture camera while Desk is locked and wants it back after unlock (the locked screen's face watch is separate, see faceUnlockModel)", () => {
    expect(cameraWanted(UI_MODE.listen, false, true)).toBe(false);
    expect(cameraWanted(UI_MODE.desk, false, true)).toBe(false);
    expect(cameraWanted(UI_MODE.desk, false, false)).toBe(true);
    expect(cameraWanted(UI_MODE.mac, false, false)).toBe(false);
  });

  it("opens Głos with the camera off until the user has chosen a mode, then remembers it", () => {
    const mem = new Map<string, string>();
    const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    expect(loadGlosMode(store)).toBe(UI_MODE.mac);
    expect(cameraWanted(loadGlosMode(store), false)).toBe(false);
    saveGlosMode(store, UI_MODE.listen);
    expect(mem.get(GLOS_MODE_KEY)).toBe("1");
    expect(loadGlosMode(store)).toBe(UI_MODE.listen);
    saveGlosMode(store, UI_MODE.mac);
    expect(loadGlosMode(store)).toBe(UI_MODE.mac);
    mem.set(GLOS_MODE_KEY, "7");
    expect(loadGlosMode(store)).toBe(UI_MODE.mac);
    expect(loadGlosMode(null)).toBe(UI_MODE.mac);
    const broken = { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); } };
    expect(loadGlosMode(broken)).toBe(UI_MODE.mac);
    expect(() => saveGlosMode(broken, 1)).not.toThrow();
  });

  it("maps the Głos mode to the engine and engine changes back", () => {
    expect(engineMode(UI_MODE.listen)).toBe("asleep");
    expect(engineMode(UI_MODE.desk)).toBe("desk");
    expect(uiModeAfter("desk", UI_MODE.listen)).toBe(UI_MODE.desk);
    // Bezpiecznik: fist 1 s (engine "asleep") switches control off.
    expect(uiModeAfter("asleep", UI_MODE.desk)).toBe(UI_MODE.mac);
    expect(uiModeAfter("overview", UI_MODE.desk)).toBe(UI_MODE.desk);
  });

  it("classifies getUserMedia failures", () => {
    expect(classifyCameraError({ name: "NotAllowedError" })).toBe("denied");
    expect(classifyCameraError({ name: "SecurityError" })).toBe("denied");
    expect(classifyCameraError({ name: "NotFoundError" })).toBe("none");
    expect(classifyCameraError({ name: "NotReadableError" })).toBe("error");
    expect(classifyCameraError(new Error("x"))).toBe("error");
    expect(classifyCameraError(null)).toBe("error");
  });

  it("treats spoken stop phrases as the Bezpiecznik", () => {
    for (const t of ["stop", "Stop!", "pa pa", "śpij"]) expect(isStopPhrase(t), t).toBe(true);
    expect(isStopPhrase("zatrzymaj się na chwilę")).toBe(false);
    expect(isStopPhrase("otwórz notatki")).toBe(false);
  });

  it("shows the real camera state in the pill, with translations in both languages", () => {
    expect(cameraPill("running", false).key).toBe("glos.camChip");
    expect(cameraPill("running", true).key).toBe("glos.camPreviewOn");
    expect(cameraPill("denied", false)).toEqual({ key: "glos.camDenied", dot: "rose" });
    expect(cameraPill("none", false).key).toBe("glos.camNone");
    expect(cameraPill("off", false).dot).toBe("");
    for (const s of ["off", "starting", "running", "denied", "none", "error"] as const) {
      for (const preview of [false, true]) {
        const { key } = cameraPill(s, preview);
        expect(pl[key], key).toBeTruthy();
        expect(en[key], key).toBeTruthy();
      }
    }
  });

  it("builds the 21-point hand skeleton in pixels and ignores partial hands", () => {
    const lm = Array.from({ length: 21 }, (_, i) => ({ x: i / 20, y: 1 - i / 20 }));
    const seg = handSegments(lm, 200, 100);
    expect(seg).toHaveLength(HAND_BONES.length);
    expect(seg[0]).toEqual([{ x: 0, y: 100 }, { x: 10, y: 95 }]);
    expect(handSegments(lm.slice(0, 20), 200, 100)).toEqual([]);
  });

  it("accepts only real model files", () => {
    const zip = new Uint8Array([0x50, 0x4b, 3, 4]);
    expect(modelProblem({ ok: true, status: 200, contentType: "application/octet-stream" }, zip)).toBeNull();
    // The first bytes of Google's real gesture_recognizer.task.
    expect(modelProblem({ ok: true, status: 200, contentType: null }, new Uint8Array([0, 0, 0x50, 0x4b, 3, 4, 0x14, 0]))).toBeNull();
    expect(modelProblem({ ok: true, status: 200, contentType: null }, new Uint8Array(16))).toMatch("zip");
    expect(modelProblem({ ok: false, status: 404, contentType: null }, zip)).toMatch("404");
    // The built app labels every extension it does not know, so also .task, as text/html.
    expect(modelProblem({ ok: true, status: 200, contentType: "text/html" }, new Uint8Array([0, 0, 0x50, 0x4b, 3, 4, 0x14, 0]))).toBeNull();
    expect(modelProblem({ ok: true, status: 200, contentType: "text/html; charset=utf-8" }, new TextEncoder().encode("<!doctype html>"))).toMatch("HTML");
    expect(modelProblem({ ok: true, status: 200, contentType: null }, new TextEncoder().encode("<!DOC"))).toMatch("zip");
    expect(modelProblem({ ok: true, status: 200, contentType: null }, new Uint8Array([0x50]))).toMatch("zip");
  });
});
