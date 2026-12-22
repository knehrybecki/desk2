// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Vision } from "./vision";

const fake = vi.hoisted(() => ({
  hand: { close: vi.fn(), recognizeForVideo: vi.fn() },
  createHand: vi.fn(), createFace: vi.fn(), fileset: vi.fn(async () => ({})),
}));
vi.mock("@mediapipe/tasks-vision", () => ({
  FilesetResolver: { forVisionTasks: fake.fileset },
  GestureRecognizer: { createFromOptions: fake.createHand },
  FaceLandmarker: { createFromOptions: fake.createFace },
}));

let video: HTMLVideoElement;
let media: ReturnType<typeof vi.fn>;
let stop: ReturnType<typeof vi.fn>;
let fetchModel: ReturnType<typeof vi.fn>;
let vision: Vision;
let track: EventTarget;
const hooks = { hands: vi.fn(), face: vi.fn(), event: vi.fn(), error: vi.fn(), cameraLost: vi.fn() };
beforeEach(() => {
  stop = vi.fn(); video = document.createElement("video");
  vi.spyOn(video, "play").mockResolvedValue();
  track = Object.assign(new EventTarget(), { stop, label: "fixture", getSettings: () => ({}) });
  const stream = Object.assign(new MediaStream(), { getTracks: () => [track], getVideoTracks: () => [track] });
  media = vi.fn(async () => stream);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: media } });
  fetchModel = vi.fn(async () => new Response(new Uint8Array([0, 0, 0x50, 0x4b, 3, 4, 0x14, 0])));
  vi.stubGlobal("fetch", fetchModel);
  fake.createHand.mockResolvedValue(fake.hand);
  vision = new Vision(video, hooks, false, true);
});
afterEach(() => { vision.stop(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("hands-only vision with synthetic media and local model fixtures", () => {
  it("requests video only, loads no face model and releases the camera on stop", async () => {
    expect(await vision.startCamera()).toBe("running");
    expect(media).toHaveBeenCalledWith({ video: { width: 1280, height: 720, facingMode: "user" }, audio: false });
    expect(await vision.loadModels()).toBe(true);
    expect(fetchModel).toHaveBeenCalledTimes(1);
    expect(fetchModel.mock.calls[0][0]).toContain("gesture_recognizer.task");
    expect(fake.createFace).not.toHaveBeenCalled();
    vision.stop(); expect(stop).toHaveBeenCalledOnce(); expect(video.srcObject).toBeNull();
    expect(fake.hand.close).toHaveBeenCalledOnce();
  });
  it("releases a late permission grant without playing after disable or screen sleep", async () => {
    let resolve!: (stream: unknown) => void;
    media.mockReturnValue(new Promise(done => { resolve = done; }));
    const started = vision.startCamera(); vision.stop();
    resolve({ getTracks: () => [{ stop }], getVideoTracks: () => [] });
    expect(await started).toBe("off"); expect(stop).toHaveBeenCalledOnce();
    expect(video.play).not.toHaveBeenCalled(); expect(video.srcObject).toBeNull();
  });
  it("returns explicit permission and missing-hardware states", async () => {
    media.mockRejectedValue(new DOMException("fixture", "NotAllowedError"));
    expect(await vision.startCamera()).toBe("denied");
    media.mockRejectedValue(new DOMException("fixture", "NotFoundError"));
    expect(await vision.startCamera()).toBe("none");
    expect(video.play).not.toHaveBeenCalled();
  });
  it("reports a disconnected camera", async () => {
    await vision.startCamera(); track.dispatchEvent(new Event("ended"));
    expect(hooks.cameraLost).toHaveBeenCalledWith("none");
  });
  it("does not report a device failure after an intentional stop", async () => {
    await vision.startCamera(); vision.stop(); track.dispatchEvent(new Event("ended"));
    expect(hooks.cameraLost).not.toHaveBeenCalled();
  });
});
