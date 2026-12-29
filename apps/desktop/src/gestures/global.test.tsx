// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const fake = vi.hoisted(() => ({
  path: "/glos", locked: false, instances: [] as any[],
  camera: "running", environment: { sleeping: false, revision: 0 },
  snapshot: null as null | Promise<{ sleeping: boolean; revision: number }>,
  environmentFailure: false,
  environmentListener: null as null | ((state: { sleeping: boolean; revision: number }) => void),
  coffeeSet: vi.fn(async () => ({ level: "awake" })), lock: vi.fn(async () => {}), settings: vi.fn(async () => {}),
}));
vi.mock("./live", () => ({ LiveGestures: class {
  hooks: any; attached = false; active = false; mode = 0; locked = false; sleeping = false;
  constructor(hooks: any) { this.hooks = hooks; fake.instances.push(this); }
  attach() { this.attached = true; this.sync(); }
  detach() { this.attached = false; this.sync(); }
  setMode(mode: number) { this.mode = mode; this.sync(); }
  off: readonly string[] = [];
  setOff(off: readonly string[]) { this.off = off; }
  setLocked(locked: boolean) { this.locked = locked; this.sync(); }
  setSleeping(sleeping: boolean) { this.sleeping = sleeping; this.sync(); }
  mountPreview() {} startTuning() { return this.active; }
  retry() { this.sync(); }
  sync() { this.active = this.attached && this.mode !== 0 && !this.locked && !this.sleeping; this.hooks.status(this.active ? fake.camera : "off"); }
}}));
vi.mock("@/lib/api", () => ({ isTauriRuntime: () => true, api: {
  coffeeStatus: async () => ({ level: "off" }), coffeeSet: fake.coffeeSet, lockDesk: fake.lock,
  gestureEnvironment: async () => { if (fake.environmentFailure) throw new Error("fixture"); return fake.snapshot ?? fake.environment; },
  onGestureEnvironment: async (cb: typeof fake.environmentListener) => { fake.environmentListener = cb; return () => { fake.environmentListener = null; }; },
  openCameraSettings: fake.settings, updateCheck: async () => null, onFlowDraft: async () => () => {}, onMcpNotification: async () => () => {}, onArtifact: async () => () => {},
}}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(), useRouterState: ({ select }: any) => select({ location: { pathname: fake.path } }),
  Outlet: () => <div data-route={fake.path}>{fake.path}</div>,
}));
vi.mock("@/state/deskContext", () => ({ useDesk: () => ({
  locked: fake.locked, layout: null, sessions: [], projects: [], agents: [], states: [], hiddenSessions: [],
  setPaletteOpen: vi.fn(), setRunOpen: vi.fn(), setNewProjectOpen: vi.fn(), setNewProjectName: vi.fn(),
  setSessionPreviewRequested: vi.fn(), clearAutostartNotice: vi.fn(), setLocked: vi.fn(),
}) }));
vi.mock("@/state/live", () => ({ LiveProvider: ({ children }: any) => <section data-live>{children}</section>, useScreenLive: () => ({ state: { phase: "idle" }, fnHold: false }) }));
vi.mock("@/state/bar", () => ({ SystemBar: () => <i data-bar />, useBarButton: () => undefined }));
vi.mock("@/state/wake", () => ({ WakeProvider: ({ children }: any) => children, useWake: () => null }));
vi.mock("@/components/ComputerControl", () => ({ ComputerControl: () => null }));
vi.mock("@/components/RestoredSessions", () => ({ RestoredSessions: () => null }));
vi.mock("@/components/ClosingHost", () => ({ ClosingHost: () => null }));
vi.mock("@/components/AccountPickDialog", () => ({ AccountPickDialog: () => null }));
vi.mock("@/components/VoiceEnginePanel", () => ({ VoiceEngineNotice: () => null, VoiceEnginePanel: () => null }));
vi.mock("@/components/VoiceAvatar", () => ({ VoiceAvatar: () => null }));
vi.mock("@/routes/artifacts/artifactData", async (original) => ({ ...(await original<object>()), useMockupsWaiting: () => 0 }));
vi.mock("@/state/onboarding", () => ({ useFirstRun: () => ({ data: undefined }) }));
vi.mock("@/state/call", () => ({ useCall: () => ({ engine: { setLocked: vi.fn() }, state: { phase: "idle" } }) }));
vi.mock("@/components/Rail", () => ({ Rail: () => <div>Rail</div> }));
vi.mock("@/components/overlays", () => ({ LockOverlay: () => null, CallOverlay: () => null, QuitDialog: () => null, UpdateDialog: () => null }));
vi.mock("@/state/notices", () => ({
  NoticesProvider: ({ children }: any) => children,
  useNotices: () => ({ parts: { waiting: [], finished: [], earlier: [] }, view: { rows: [], dots: [] }, open: () => {}, setBoxOpen: () => {} }),
}));
vi.mock("@/peer/peers", async (original) => ({ ...(await original<object>()), PeersProvider: ({ children }: any) => children }));
vi.mock("@/peer/PeerParts", async (original) => ({ ...(await original<object>()), PeerStrip: () => null, PeerDialogs: () => null }));
vi.mock("@/components/notices/NoticeStack", () => ({ NoticeCards: () => null, TopRightStack: ({ children }: any) => children }));
vi.mock("@/components/notices/NoticeBox", () => ({ NoticeBox: () => null }));
vi.mock("@/components/UnsavedFiles", () => ({ UnsavedFilesCount: () => null }));
vi.mock("@/components/WorktreeDiskNotice", () => ({ WorktreeDiskNotice: () => null }));
vi.mock("@/components/SkillsSameNotice", () => ({ SkillsSameNotice: () => null }));
vi.mock("@/components/CallVoiceConsentNotice", () => ({ CallVoiceConsentNotice: () => null, BotCallConsentNotice: () => null }));
vi.mock("@/components/SendSelection", () => ({ SendSelection: () => null }));
vi.mock("@/components/TranscriptionIndicator", () => ({ TranscriptionIndicator: () => null }));
vi.mock("@/components/StatusBar", () => ({ StatusBar: () => null }));

import { AppShell } from "@/components/Shell";
import { setPrefs } from "@/state/prefs";

let root: Root;
let host: HTMLDivElement;
const render = () => act(async () => { root.render(<AppShell />); });
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  fake.path = "/glos"; fake.locked = false; fake.camera = "running"; fake.instances.length = 0;
  fake.environment = { sleeping: false, revision: 0 };
  fake.snapshot = null;
  fake.environmentFailure = false;
  localStorage.clear(); setPrefs({ lang: "pl", gesturesEnabled: true });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.clearAllMocks(); });

describe("app-wide gestures through the real Shell", () => {
  it("starts before Głos and survives navigating through every screen and hiding the window", async () => {
    fake.path = "/"; await render();
    const engine = fake.instances[0]; expect(engine?.active).toBe(true);
    for (const route of ["/glos", "/settings", "/sesje", "/rozmowa"]) {
      fake.path = route; await render(); expect(fake.instances).toHaveLength(1); expect(engine.active).toBe(true);
    }
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(engine.active).toBe(true);
    expect(host.textContent).toContain("Kamera włączona");
  });
  it("stops immediately when disabled or locked, and on screen sleep", async () => {
    await render(); const engine = fake.instances[0];
    await act(async () => setPrefs({ gesturesEnabled: false })); expect(engine.active).toBe(false);
    await act(async () => setPrefs({ gesturesEnabled: true })); expect(engine.active).toBe(true);
    fake.locked = true; await render(); expect(engine.active).toBe(false);
    fake.locked = false; await render(); expect(engine.active).toBe(true);
    await act(async () => { fake.environmentListener?.({ sleeping: true, revision: 1 }); }); expect(engine.active).toBe(false);
    await act(async () => { fake.environmentListener?.({ sleeping: false, revision: 2 }); }); expect(engine.active).toBe(true);
  });
  it("does not start capture on a disabled launch or a locked launch", async () => {
    setPrefs({ gesturesEnabled: false }); await render();
    expect(fake.instances[0].active).toBe(false);
    fake.locked = true;
    await act(async () => { setPrefs({ gesturesEnabled: true }); root.render(<AppShell />); });
    expect(fake.instances[0].active).toBe(false);
    fake.locked = false; await render(); expect(fake.instances[0].active).toBe(true);
  });
  it("does not let a delayed awake snapshot override a newer native sleep event", async () => {
    let resolve!: (state: { sleeping: boolean; revision: number }) => void;
    fake.snapshot = new Promise(done => { resolve = done; });
    await render(); const engine = fake.instances[0]; expect(engine.active).toBe(false);
    await act(async () => { fake.environmentListener?.({ sleeping: true, revision: 2 }); });
    await act(async () => { resolve({ sleeping: false, revision: 0 }); }); expect(engine.active).toBe(false);
    await act(async () => { fake.environmentListener?.({ sleeping: false, revision: 3 }); }); expect(engine.active).toBe(true);
  });
  it("keeps capture paused with a persistent recoverable status when native lifecycle is unavailable", async () => {
    fake.environmentFailure = true; await render();
    expect(fake.instances[0].active).toBe(false); expect(host.textContent).toContain("Gesty są wstrzymane");
    fake.environmentFailure = false;
    const retry = [...host.querySelectorAll("button")].find(button => button.textContent?.includes("Spróbuj ponownie"));
    await act(async () => retry!.click()); expect(fake.instances[0].active).toBe(true);
  });
  it("keeps gesture mode changes app-wide and persists an explicit stop", async () => {
    fake.path = "/sesje"; await render(); const engine = fake.instances[0];
    await act(async () => engine.hooks.mode(2)); expect(engine.mode).toBe(2);
    fake.path = "/glos"; await render(); expect(engine.mode).toBe(2);
    const stop = [...host.querySelectorAll("button")].find(button => button.textContent?.includes("Wyłącz gesty"));
    expect(stop).toBeDefined(); await act(async () => stop!.click()); expect(engine.active).toBe(false);
    fake.path = "/settings"; await render(); expect(engine.active).toBe(false);
    expect(localStorage.getItem("desk2.glos.mode")).toBe("0");
  });
  it("shows a denied permission honestly with System Settings and does not retry on navigation", async () => {
    fake.camera = "denied"; await render();
    expect(host.textContent).toContain("Brak zgody na kamerę");
    const button = [...host.querySelectorAll("button")].find(b => b.textContent?.includes("Ustawienia systemowe"));
    expect(button).toBeDefined(); await act(async () => button!.click()); expect(fake.settings).toHaveBeenCalledOnce();
    fake.path = "/settings"; await render(); expect(fake.instances).toHaveLength(1);
  });
  it("dispatches coffee and lock from any route, but not after the camera is stopped", async () => {
    fake.path = "/settings"; await render(); const engine = fake.instances[0];
    await act(async () => { await engine.hooks.coffee(); }); expect(fake.coffeeSet).toHaveBeenCalledWith("awake");
    await act(async () => { await engine.hooks.lock(); }); expect(fake.lock).toHaveBeenCalledOnce();
    await act(async () => setPrefs({ gesturesEnabled: false }));
    await act(async () => { await engine.hooks.coffee(); await engine.hooks.lock(); });
    expect(fake.coffeeSet).toHaveBeenCalledOnce(); expect(fake.lock).toHaveBeenCalledOnce();
  });
  it("keeps the bar over the system alive on every screen, also while Desk is locked", async () => {
    fake.path = "/"; await render();
    const bar = host.querySelector("[data-live] [data-bar]"); expect(bar).not.toBeNull();
    fake.path = "/settings"; fake.locked = true; await render();
    expect(host.querySelector("[data-live] [data-bar]")).toBe(bar);
  });
  it("does not leave an engine in Głos, and enables background scheduling only for main", () => {
    const source = readFileSync("src/routes/glos.tsx", "utf8");
    expect(source).not.toContain("new LiveGestures");
    const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
    expect(config.app.windows.find((w: any) => w.label === "main").backgroundThrottling).toBe("disabled");
  });
});
