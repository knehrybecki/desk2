// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { WAKE_SETTINGS_KEY } from "@/lib/wakeController";
import { setDefaultVoiceAgent, setMicTriggerMode } from "@/lib/voiceDefaults";
import { WakeChip, WakeControls, WakeProvider } from "./wake";

type Live = { kind: string; engine?: string };
const runtime = vi.hoisted(() => ({
  native: true, lang: "pl" as "pl" | "en", locked: false, invoke: vi.fn(async () => {}), navigate: vi.fn(async () => {}), toast: vi.fn(),
  listen: vi.fn(async (_event: string, _handler: (event: { payload: unknown }) => void) => () => {}),
  live: null as ((ev: { kind: string; engine?: string }) => void) | null,
  screen: null as ((screen: string) => void) | null,
  startLocal: vi.fn(async () => {}), sayLocal: vi.fn(async () => {}),
  speak: vi.fn(async (_text: string) => {}),
  evening: vi.fn((text: string) => (text === "kończę na dziś" ? Promise.resolve("Cisza do 7:00.") : null)),
  api: {
    freefallOpen: vi.fn(async (_voice?: boolean) => {}),
    showDesk: vi.fn(async () => {}),
    chatDir: vi.fn(async () => "/rozmowy"),
    voiceLiveStart: vi.fn(async (_agent: string, _cwd?: string) => ({ active: "claude" })),
    voiceLiveText: vi.fn(async (_text: string) => ""),
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: runtime.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: runtime.listen }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => runtime.navigate }));
vi.mock("@/lib/api", () => ({
  api: {
    ...runtime.api,
    onVoiceLive: async (cb: typeof runtime.live) => { runtime.live = cb; return () => {}; },
    onOpenScreen: async (cb: typeof runtime.screen) => { runtime.screen = cb; return () => {}; },
  },
  isTauriRuntime: () => runtime.native,
}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => runtime.toast }));
vi.mock("@/state/deskContext", () => ({
  useDesk: () => ({ locked: runtime.locked, sessions: [{ slug: "a", path: "/projekt" }], activeSlug: "a", setPaletteOpen: () => {} }),
}));
vi.mock("@/state/call", () => ({
  useCall: () => ({ state: { phase: "idle" }, engine: { startLive: runtime.startLocal, sendUserMessage: runtime.sayLocal } }),
}));
vi.mock("@/state/eveningWords", () => ({ useEveningWords: () => runtime.evening, speakAnswer: runtime.speak }));
vi.mock("@/state/live",() => ({ useScreenLive: () => ({ state: { phase: "idle" }, fnHold: false }) }));
vi.mock("@/state/prefs", () => ({ usePrefs: () => ({ lang: runtime.lang }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let box: HTMLElement;
const render = async () => {
  box = document.createElement("div");
  root = createRoot(box);
  await act(async () => root.render(<><WakeProvider><p /></WakeProvider><footer><WakeChip /></footer></>));
};
const emit = (event: string, payload: unknown = {}) =>
  act(async () => runtime.listen.mock.calls.filter(([name]) => name === event).at(-1)![1]({ payload }));
const live = (ev: Live) => act(async () => runtime.live!(ev));
const starts = () => (runtime.invoke.mock.calls as unknown[][]).filter(([name]) => name === "voice_start").length;

beforeEach(() => {
  runtime.native = true;
  runtime.lang = "pl";
  runtime.locked = false;
  localStorage.clear();
  vi.clearAllMocks();
});
afterEach(async () => { if (root) await act(async () => root.unmount()); });

describe("wake controls", () => {
  it("opening any route alone neither starts capture nor claims that it listens", () => {
    for (const screen of ["Start", "Konta", "Głos"]) {
      const html = renderToStaticMarkup(<><WakeProvider><h1>{screen}</h1><WakeControls /></WakeProvider><WakeChip /></>);
      expect(html).toContain(`<h1>${screen}</h1>`);
      expect(html).toContain("Nasłuch wyłączony");
      expect(html).not.toContain('checked=""');
      expect(html).not.toContain("sbar-btn");
    }
    expect(runtime.invoke).not.toHaveBeenCalled();
  });

  it("browser preview disables recording controls and explains why", () => {
    runtime.native = false;
    const html = renderToStaticMarkup(<WakeProvider><WakeControls /></WakeProvider>);
    expect(html).toContain("Podgląd w przeglądarce nie włącza mikrofonu.");
    expect(html).toMatch(/type="checkbox"[^>]*disabled=""/);
    expect(runtime.invoke).not.toHaveBeenCalled();
  });

  it("says that waiting for the phrase is local and that the conversation is not", () => {
    runtime.lang = "en";
    const html = renderToStaticMarkup(<WakeProvider><WakeControls /></WakeProvider>);
    expect(html).toContain("Listening off");
    expect(html).toMatch(/Until you say the phrase, nothing leaves this (Mac|computer)\./);
    expect(html).toContain("Polish command");
  });
});

describe("Hej Desk", () => {
  it("shows that it listens only in the bar at the bottom, never as a bubble over the screen", async () => {
    localStorage.setItem(WAKE_SETTINGS_KEY, JSON.stringify({ enabled: true, phrase: "hej desk" }));
    await render();
    await emit("voice://state", { listening: true, held: false, owner: "wake", captureId: 1 });
    expect(box.querySelector(".desk-wake-indicator")).toBeNull();
    const chip = box.querySelector<HTMLButtonElement>("footer .sbar-btn")!;
    expect(chip.dataset.phase).toBe("listening");
    expect(chip.title).toContain("Nasłuch lokalny");
    await act(async () => chip.click());
    expect(runtime.navigate).toHaveBeenCalledWith({ to: "/glos" });
  });

  it("starts the general conversation of the chosen assistant, in front and in no project", async () => {
    setDefaultVoiceAgent("claude");
    await render();
    await emit("voice://wake");
    expect(runtime.api.showDesk).toHaveBeenCalled();
    expect(runtime.api.voiceLiveStart).toHaveBeenCalledWith("claude");
    expect(runtime.api.chatDir).not.toHaveBeenCalled();
    expect(runtime.api.voiceLiveText).not.toHaveBeenCalled();
    expect(runtime.toast).not.toHaveBeenCalled();
  });

  it("hands over a question said together with the phrase", async () => {
    localStorage.setItem(WAKE_SETTINGS_KEY, JSON.stringify({ enabled: true, phrase: "hej desk" }));
    setDefaultVoiceAgent("claude");
    await render();
    await emit("voice://state", { listening: true, held: false, owner: "wake", captureId: 1 });
    await emit("voice://agent", { text: "co robią moje sesje", owner: "wake", captureId: 1 });
    expect(runtime.api.voiceLiveStart).toHaveBeenCalledTimes(1);
    expect(runtime.api.voiceLiveText).toHaveBeenCalledWith("co robią moje sesje");
  });

  it("answers \"done for today\" itself and starts no conversation", async () => {
    localStorage.setItem(WAKE_SETTINGS_KEY, JSON.stringify({ enabled: true, phrase: "hej desk" }));
    setDefaultVoiceAgent("claude");
    await render();
    await emit("voice://state", { listening: true, held: false, owner: "wake", captureId: 1 });
    await emit("voice://agent", { text: "kończę na dziś", owner: "wake", captureId: 1 });
    expect(runtime.toast).toHaveBeenCalledWith("Cisza do 7:00.");
    expect(runtime.speak).toHaveBeenCalledExactlyOnceWith("Cisza do 7:00.");
    expect(runtime.api.voiceLiveStart).not.toHaveBeenCalled();
  });

  it("starts one conversation, also when the phrase is heard twice", async () => {
    await render();
    let started!: (v: { active: string }) => void;
    runtime.api.voiceLiveStart.mockImplementationOnce(() => new Promise((resolve) => { started = resolve; }));
    await emit("voice://wake");
    await emit("voice://wake");
    await act(async () => started({ active: "gemini" }));
    await live({ kind: "start", engine: "gemini" });
    await emit("voice://wake");
    expect(runtime.api.voiceLiveStart).toHaveBeenCalledTimes(1);
  });

  it("listens for the phrase again after the conversation has ended", async () => {
    localStorage.setItem(WAKE_SETTINGS_KEY, JSON.stringify({ enabled: true, phrase: "hej desk" }));
    await render();
    await emit("voice://state", { listening: true, held: false, owner: "wake", captureId: 1 });
    expect(starts()).toBe(1);
    await emit("voice://state", { listening: false, held: false, owner: "wake", captureId: 1 });
    await live({ kind: "start", engine: "claude" });
    expect(starts()).toBe(1);
    await live({ kind: "stop" });
    expect(starts()).toBe(2);
  });

  it("listens again also when the conversation could not start", async () => {
    localStorage.setItem(WAKE_SETTINGS_KEY, JSON.stringify({ enabled: true, phrase: "hej desk" }));
    runtime.api.voiceLiveStart.mockRejectedValueOnce("Brak Claude Code");
    await render();
    await emit("voice://state", { listening: true, held: false, owner: "wake", captureId: 1 });
    await emit("voice://wake");
    expect(runtime.toast).toHaveBeenCalledWith("Brak Claude Code");
    expect(starts()).toBe(2);
  });

  it("with the local assistant it starts the local conversation", async () => {
    setDefaultVoiceAgent("local");
    await render();
    await emit("voice://wake");
    expect(runtime.startLocal).toHaveBeenCalledTimes(1);
    expect(runtime.api.voiceLiveStart).not.toHaveBeenCalled();
  });

  it("without a continuous conversation it opens the bar over the system, which listens at once", async () => {
    setMicTriggerMode("ptt");
    await render();
    await emit("voice://wake");
    expect(runtime.api.freefallOpen).toHaveBeenLastCalledWith(true);
    expect(runtime.toast).not.toHaveBeenCalled();
    runtime.api.freefallOpen.mockRejectedValueOnce("Pasek nie odpowiada");
    await emit("voice://wake");
    expect(runtime.toast).toHaveBeenCalledWith("Pasek nie odpowiada");
  });

  it("the assistant switches the screens of Desk, but not behind the lock", async () => {
    await render();
    await act(async () => runtime.screen!("konta"));
    expect(runtime.navigate).toHaveBeenLastCalledWith({ to: "/accounts" });
    await act(async () => runtime.screen!("nieznany"));
    expect(runtime.navigate).toHaveBeenCalledTimes(1);
    runtime.locked = true;
    await act(async () => root.render(<WakeProvider><p /></WakeProvider>));
    await act(async () => runtime.screen!("start"));
    expect(runtime.navigate).toHaveBeenCalledTimes(1);
  });
});
