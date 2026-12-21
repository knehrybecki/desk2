// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isTauri: true,
  voiceFinalCb: null as ((ev: { text: string; owner?: string }) => void) | null,
  screenOpenApp: vi.fn(async (name: string) => name),
  screenGroundTarget: vi.fn(async () => ({
    app: "Safari",
    window: "Test",
    label: "Zapisz",
    x: 300,
    y: 200,
    width: 80,
    height: 32,
    source: "ax" as const,
    ms: 11,
  })),
  screenMove: vi.fn(async () => {}),
  screenClick: vi.fn(async () => {}),
  screenType: vi.fn(async () => {}),
  voiceStart: vi.fn(async () => {}),
  voiceStop: vi.fn(async () => {}),
  voiceSpeak: vi.fn(async () => {}),
  voiceSpeakStop: vi.fn(async () => {}),
  freefallResize: vi.fn(async () => {}),
  freefallClose: vi.fn(async () => {}),
  localLlmChat: vi.fn(async () => "Cześć!"),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

vi.mock("@/lib/api", () => ({
  isTauriRuntime: () => mocks.isTauri,
  api: {
    screenOpenApp: mocks.screenOpenApp,
    screenGroundTarget: mocks.screenGroundTarget,
    screenMove: mocks.screenMove,
    screenClick: mocks.screenClick,
    screenType: mocks.screenType,
    screenAx: vi.fn(async () => ({ app: "Safari", window: "Test", elements: [] })),
    screenCapture: vi.fn(async () => ({ path: "", width: 0, height: 0, screenWidth: 0, screenHeight: 0, pngBase64: "" })),
    voiceStart: mocks.voiceStart,
    voiceStop: mocks.voiceStop,
    voiceSpeak: mocks.voiceSpeak,
    voiceSpeakStop: mocks.voiceSpeakStop,
    freefallResize: mocks.freefallResize,
    freefallClose: mocks.freefallClose,
    localLlmChat: mocks.localLlmChat,
    accountsUsage: vi.fn(async () => []),
    listAgents: vi.fn(async () => []),
    onChatEvent: vi.fn(async () => () => {}),
    onVoiceLevel: vi.fn(async () => () => {}),
    onVoicePartial: vi.fn(async () => () => {}),
    onVoiceState: vi.fn(async () => () => {}),
    onVoiceSpeaking: vi.fn(async () => () => {}),
    onVoiceError: vi.fn(async () => () => {}),
    onVoiceFinal: vi.fn(async (cb: (ev: { text: string; owner?: string }) => void) => {
      mocks.voiceFinalCb = cb;
      return () => {
        mocks.voiceFinalCb = null;
      };
    }),
  },
}));

import { FreefallView } from "./freefall";

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

describe("FreefallView always-listening floating pill", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    mocks.voiceFinalCb = null;
    localStorage.clear();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it("auto-starts continuous hands-free mic on mount and NEVER stops mic between turns", async () => {
    await act(async () => {
      root.render(<FreefallView />);
      await flush();
    });
    expect(mocks.voiceStart).toHaveBeenCalledWith({
      language: "pl-PL",
      owner: "chat",
      provider: "local",
    });

    // Turn 1 via voice without clicking anything:
    await act(async () => {
      mocks.voiceFinalCb?.({ text: "Otwórz Safari", owner: "chat" });
      await flush();
    });
    expect(mocks.screenOpenApp).toHaveBeenCalledWith("Safari");
    expect(mocks.voiceStop).not.toHaveBeenCalled();

    // Turn 2 via voice right after — STILL listening without clicking!
    await act(async () => {
      mocks.voiceFinalCb?.({ text: "Otwórz Terminal", owner: "chat" });
      await flush();
    });
    expect(mocks.screenOpenApp).toHaveBeenCalledWith("Terminal");
    expect(mocks.voiceStop).not.toHaveBeenCalled();
  });

  it("grounds a click target via AX, points cursor, and accepts voice confirmation 'tak'", async () => {
    await act(async () => {
      root.render(<FreefallView />);
      await flush();
    });
    await act(async () => {
      mocks.voiceFinalCb?.({ text: "Kliknij Zapisz", owner: "chat" });
      await flush();
    });
    expect(mocks.screenGroundTarget).toHaveBeenCalledWith("Zapisz", true);
    expect(mocks.screenMove).toHaveBeenCalledWith(300, 200);
    expect(mocks.screenClick).not.toHaveBeenCalled();

    // Confirm hands-free by saying "tak"!
    await act(async () => {
      mocks.voiceFinalCb?.({ text: "tak", owner: "chat" });
      await flush();
    });
    expect(mocks.screenClick).toHaveBeenCalledWith(300, 200, "left", false);
  });
});
