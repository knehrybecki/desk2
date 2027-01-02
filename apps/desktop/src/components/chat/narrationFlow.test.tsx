// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildNarrationPackage,
  formatNarrationClock,
  type NarrationDraft,
  type NarrationFrame,
  type NarrationSources,
} from "@/lib/narration";
import { previewOf } from "@/lib/attachments";
import { NarrationLiveBar, NarrationPickDialog, NarrationPreviewDialog } from "./NarrationFlow";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  host?.remove();
  host = null;
});

function mount(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}

const sampleFrames: NarrationFrame[] = [
  {
    id: "f1",
    path: "/tmp/narrations/s1/frame-f1.jpg",
    timestampMs: 2_000,
    trigger: "click",
    actionLabel: "Klik: „Zapisz rabat”",
    app: "Chrome",
    previewDataUrl: "data:image/jpeg;base64,AAA",
    imageBase64: "AAA",
  },
  {
    id: "f2",
    path: "/tmp/narrations/s1/frame-f2.jpg",
    timestampMs: 7_000,
    trigger: "change",
    actionLabel: "Zmiana na ekranie",
    app: "Chrome",
    previewDataUrl: "data:image/jpeg;base64,BBB",
    imageBase64: "BBB",
  },
];

describe("NarrationFlow & buildNarrationPackage", () => {
  it("formats transcript, steps and PickedAttachment[] with registered previews", () => {
    expect(formatNarrationClock(18_400)).toBe("00:18");
    const pkg = buildNarrationPackage({
      transcript: "Suma rabatu się nie przelicza.",
      frames: sampleFrames,
      steps: [],
      sourceLabel: "Chrome — Panel zamówień",
      durationMs: 18_000,
      waylandMode: false,
    });
    expect(pkg.text).toContain("[Nagranie ekranu i głos · 00:18 · Chrome — Panel zamówień]");
    expect(pkg.text).toContain("Suma rabatu się nie przelicza.");
    expect(pkg.text).toContain("[Obraz #1]");
    expect(pkg.text).toContain("[Obraz #2]");
    expect(pkg.attachments).toHaveLength(2);
    expect(pkg.attachments[0]).toEqual({
      path: "/tmp/narrations/s1/frame-f1.jpg",
      external: true,
      image: "AAA",
    });
    expect(previewOf("/tmp/narrations/s1/frame-f1.jpg")).toBe("data:image/jpeg;base64,AAA");
  });

  it("shows honest Wayland banner and allows voice+screenshots start", () => {
    const onStart = vi.fn();
    const data: NarrationSources = {
      sources: [{ id: "display:0", kind: "display", name: "Cały ekran", detail: "Wayland", displayIndex: 0 }],
      microphones: [{ id: "mic1", name: "USB Mic", isDefault: true }],
      permissions: { supported: true, accessibility: false, screenRecording: false, inputMonitoring: false },
      waylandMode: true,
      canCaptureScreen: false,
      canCaptureClicks: false,
      micDenied: false,
      sttReady: true,
      defaultMaxFrames: 8,
      minMaxFrames: 4,
      hardMaxFrames: 10,
      retentionDays: 7,
    };
    const el = mount(
      <NarrationPickDialog
        open
        loading={false}
        starting={false}
        error=""
        data={data}
        onClose={() => {}}
        onRefresh={() => {}}
        onOpenScreenSettings={() => {}}
        onOpenMicSettings={() => {}}
        onStart={onStart}
      />,
    );
    expect(el.textContent).toContain("Linux Wayland");
    expect(el.textContent).toContain("bez listy kliknięć");
    const btn = Array.from(el.querySelectorAll("button")).find((b) => b.textContent?.includes("Nagraj (głos + zdjęcia)"));
    expect(btn).toBeTruthy();
    act(() => btn!.click());
    expect(onStart).toHaveBeenCalledWith({
      sourceId: "display:0",
      sourceLabel: "Cały ekran",
      micId: "mic1",
      maxFrames: 8,
    });
  });

  it("renders preview overflow banner, privacy warning, and removes single frame", () => {
    const onRemove = vi.fn();
    const onSend = vi.fn();
    const draft: NarrationDraft = {
      sessionId: "0123456789abcdef0123456789abcdef",
      sourceLabel: "Chrome — Panel zamówień",
      durationMs: 24_000,
      clicksEnabled: true,
      waylandMode: false,
      maxFrames: 8,
      totalCaptured: 14,
      droppedCount: 6,
      overflowed: true,
      frames: sampleFrames,
      steps: [],
    };
    const el = mount(
      <NarrationPreviewDialog
        open
        draft={draft}
        transcript="Klikam Zapisz rabat"
        frames={sampleFrames}
        supportsImages
        onTranscriptChange={() => {}}
        onRemoveFrame={onRemove}
        onDiscard={() => {}}
        onSend={onSend}
      />,
    );
    expect(el.textContent).toContain("Osiągnięto limit 8 zdjęć");
    expect(el.textContent).toContain("dane klientów");
    const removeFirst = el.querySelector('button[aria-label="Usuń zdjęcie #1"]') as HTMLButtonElement | null;
    expect(removeFirst).toBeTruthy();
    act(() => removeFirst!.click());
    expect(onRemove).toHaveBeenCalledWith("f1");

    const sendBtn = Array.from(el.querySelectorAll("button")).find((b) => b.textContent?.includes("Wyślij do agenta (2)"));
    expect(sendBtn).toBeTruthy();
    act(() => sendBtn!.click());
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("renders live recording bar with counters and stop/cancel actions", () => {
    const onStop = vi.fn();
    const onCancel = vi.fn();
    const el = mount(
      <NarrationLiveBar
        status={{
          active: true,
          sessionId: "s1",
          sourceLabel: "Chrome",
          elapsedMs: 12_000,
          frameCount: 3,
          capturedCount: 3,
          maxFrames: 8,
          clickCount: 2,
          clicksEnabled: true,
          waylandMode: false,
        }}
        liveText="Wpisuję rabat"
        level={0.6}
        stopping={false}
        onStop={onStop}
        onCancel={onCancel}
      />,
    );
    expect(el.textContent).toContain("00:12");
    expect(el.textContent).toContain("Klatki: 3 / 8");
    expect(el.textContent).toContain("Kliknięcia: 2");
    expect(el.textContent).toContain("Wpisuję rabat");
    const stopBtn = Array.from(el.querySelectorAll("button")).find((b) => b.textContent?.includes("Stop i podgląd"));
    act(() => stopBtn!.click());
    expect(onStop).toHaveBeenCalledTimes(1);
  });
});
