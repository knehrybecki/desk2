// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { VoiceOutputLevelEvent } from "@desk2/protocol";
import { VoiceAvatar } from "./VoiceAvatar";

const meter = vi.hoisted(() => ({
  listener: null as ((event: VoiceOutputLevelEvent) => void) | null,
}));

vi.mock("@/lib/api", () => ({
  api: {
    onVoiceOutputLevel: async (listener: NonNullable<typeof meter.listener>) => {
      meter.listener = listener;
      return () => { meter.listener = null; };
    },
  },
}));

it("animates from the matching playback stream and clears when the stream drains", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const avatar = () => host.querySelector<HTMLElement>(".desk-av")!;
  const emit = (event: VoiceOutputLevelEvent) => act(async () => { meter.listener!(event); });

  try {
    await act(async () => root.render(<VoiceAvatar id="gemini" source="live" state="thinking" />));
    await emit({ source: "tts", streamId: 5, level: 0.9 });
    expect(avatar().dataset.state).toBe("thinking");

    await emit({ source: "live", streamId: 4, level: 0.25 });
    expect(avatar().dataset.state).toBe("speaking");
    expect(avatar().dataset.hasLevel).toBe("true");
    expect(avatar().style.getPropertyValue("--av-level")).toBe("0.250");

    await emit({ source: "live", streamId: 4, level: 0 });
    await emit({ source: "live", streamId: 3, level: null });
    expect(avatar().dataset.hasLevel).toBe("true");
    expect(avatar().style.getPropertyValue("--av-level")).toBe("0.000");

    await emit({ source: "live", streamId: 4, level: null });
    expect(avatar().dataset.state).toBe("thinking");
    expect(avatar().dataset.hasLevel).toBe("false");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
  expect(meter.listener).toBeNull();
});
