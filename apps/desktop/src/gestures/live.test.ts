// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveGestures } from "./live";
const fake = vi.hoisted(() => ({ visions: [] as any[], result: "running", pending: null as null | Promise<string>, models: null as null | Promise<boolean> }));
vi.mock("./vision", () => ({ Vision: class {
  stopped = false; detect = vi.fn(); handsOnly: boolean; video: HTMLVideoElement;
  constructor(video: HTMLVideoElement, _hooks: unknown, _face: boolean, handsOnly: boolean) { this.video = video; this.handsOnly = handsOnly; fake.visions.push(this); }
  startCamera() { return fake.pending ?? Promise.resolve(fake.result); }
  loadModels() { return fake.models ?? Promise.resolve(true); }
  stop() { this.stopped = true; }
} }));
vi.mock("./sfx", () => ({ initSfx: vi.fn(), resumeSfx: vi.fn(), sfx: vi.fn() }));
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
let live: LiveGestures;
let status: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers(); fake.visions = []; fake.result = "running"; fake.pending = null; fake.models = null;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  status = vi.fn();
  live = new LiveGestures({ status, mode: vi.fn(), hands: vi.fn(), coffee: vi.fn(), lock: vi.fn(), notice: vi.fn() });
});
afterEach(() => { live.detach(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("real gesture runtime with a fake camera/recognizer", () => {
  it("uses hands only and a bounded timer even when rAF/visibility is suspended", async () => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    live.setMode(1); live.attach(); await flush();
    expect(live.cameraStatus).toBe("running"); expect(fake.visions[0].handsOnly).toBe(true);
    await vi.advanceTimersByTimeAsync(300);
    expect(fake.visions[0].detect).toHaveBeenCalledTimes(3);
    live.setSleeping(true); expect(live.cameraStatus).toBe("off"); expect(fake.visions[0].stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(300); expect(fake.visions[0].detect).toHaveBeenCalledTimes(3);
    live.setSleeping(false); await flush(); expect(live.cameraStatus).toBe("running");
    live.setLocked(true); expect(live.cameraStatus).toBe("off");
    live.setLocked(false); await flush(); live.setMode(0); expect(live.cameraStatus).toBe("off");
  });
  it("cannot restart from a late camera permission after disable/unmount", async () => {
    let resolve!: (value: string) => void;
    fake.pending = new Promise<string>(done => { resolve = done; });
    live.setMode(2); live.attach(); await flush(); live.setMode(0); live.detach();
    resolve("running"); await flush();
    expect(live.cameraStatus).toBe("off"); expect(fake.visions[0].stopped).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("does not retry a denial silently; explicit retry can recover", async () => {
    fake.result = "denied"; live.setMode(1); live.attach(); await flush();
    expect(live.cameraStatus).toBe("denied");
    document.dispatchEvent(new Event("visibilitychange")); live.setMode(1); await flush();
    expect(fake.visions).toHaveLength(1);
    fake.result = "running"; live.retry(); await flush(); expect(live.cameraStatus).toBe("running");
  });
  it("reports a camera denial without waiting for model download or compilation", async () => {
    fake.result = "denied"; fake.models = new Promise(() => {});
    live.setMode(1); live.attach(); await flush();
    expect(live.cameraStatus).toBe("denied");
    expect(fake.visions[0].stopped).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
