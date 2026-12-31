// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getLiveLook, setLiveLook } from "@/lib/voiceDefaults";
import { guideTo } from "@/lib/liveStage";
import { CallOverlay } from "./overlays";
import { LiveLookPicker } from "./LiveLookPicker";

const runtime = vi.hoisted(() => ({
  live: null as ((ev: Record<string, unknown>) => void) | null,
  call: { phase: "idle", call: null, lines: [], elapsedSec: 0 } as Record<string, unknown>,
  engine: { end: vi.fn(), decline: vi.fn(), toggleMute: vi.fn(), toggleScreenVision: vi.fn(), clearError: vi.fn() },
  api: {
    voiceLiveStop: vi.fn(async () => {}), voiceLiveText: vi.fn(async (_text: string) => ""),
    screenPermissions: vi.fn(async () => ({ supported: true, screenRecording: false })),
  },
  openPermission: vi.fn(async (_name: string) => {}),
}));
vi.mock("@/lib/onboardingApi", () => ({ onboardingApi: { openPermission: runtime.openPermission } }));
vi.mock("@/lib/api", () => ({
  api: {
    ...runtime.api,
    onVoiceLive: async (cb: typeof runtime.live) => { runtime.live = cb; return () => {}; },
    onVoiceLevel: async () => () => {},
    onVoiceOutputLevel: async () => () => {},
  },
  isTauriRuntime: () => true,
}));
vi.mock("@/state/call", () => ({ useCall: () => ({ engine: runtime.engine, state: runtime.call }) }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => ({ home: "/", projects: [] }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let box: HTMLElement;
const toast = vi.fn();
const live = (ev: Record<string, unknown>) => act(async () => runtime.live!({ engine: "claude", ...ev }));
const stage = () => box.querySelector<HTMLElement>(".live-stage");

beforeEach(async () => {
  localStorage.clear();
  vi.clearAllMocks();
  runtime.call = { phase: "idle", call: null, lines: [], elapsedSec: 0 };
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
  await act(async () => root.render(<CallOverlay onReply={() => {}} onBus={() => {}} toast={toast} />));
});
afterEach(async () => { await act(async () => root.unmount()); box.remove(); });

it("shows a native conversation although no agent is calling, in the look chosen in the settings", async () => {
  expect(stage()).toBeNull();
  await live({ kind: "start", mode: "thinking", text: "Uruchamiam…" });
  expect(stage()?.dataset.look).toBe("zorza");
  expect(box.querySelector(".live-stage-status")?.textContent).toBe("Uruchamiam…");
  await live({ kind: "status", mode: "thinking", text: "Łączę głos…" });
  expect(box.querySelector(".live-stage-status")?.textContent).toBe("Łączę głos…");
  await live({ kind: "status", mode: "listening", text: "Ty: pokaż limity" });
  expect(stage()?.dataset.mode).toBe("listening");
  expect(box.querySelector(".live-stage-caption")?.textContent).toBe("pokaż limity");
  expect(box.querySelector(".live-stage-status")?.textContent).not.toBe("Łączę głos…");
  await act(async () => setLiveLook("fala"));
  expect(stage()?.dataset.look).toBe("fala");
  await live({ kind: "stop" });
  expect(stage()).toBeNull();
});

it("shows the local conversation in the same way", async () => {
  runtime.call = {
    phase: "active", call: { id: "live-1", agent: "local", title: "Desk", subtitle: "", reason: "" }, elapsedSec: 3, inline: false, muted: false,
    speaking: true, thinking: false, streamingReply: false, micLevel: 0, error: null, screenVision: false,
    lines: [{ role: "u", text: "hej" }, { role: "a", text: "Słucham." }],
  };
  await act(async () => root.render(<CallOverlay onReply={() => {}} onBus={() => {}} toast={toast} />));
  expect(stage()?.dataset.mode).toBe("speaking");
  expect(box.querySelector(".live-stage-caption")?.textContent).toBe("Słucham.");
  await act(async () => box.querySelector<HTMLButtonElement>(".live-stage-end")!.click());
  expect(runtime.engine.end).toHaveBeenCalled();
});

it("says that the assistant does not see the screen, and opens the right place in System Settings", async () => {
  const alert = () => box.querySelector<HTMLElement>('[role="alert"]');
  await live({ kind: "start", engine: "openai" });
  expect(alert()).toBeNull();
  await live({ kind: "blind", engine: "openai", text: "Rozmówca nie widzi ekranu." });
  await live({ kind: "status", engine: "openai", mode: "listening", text: "Słucham" });
  expect(alert()?.textContent).toContain("Rozmówca nie widzi ekranu.");
  await act(async () => alert()!.querySelector("button")!.click());
  expect(runtime.openPermission).toHaveBeenCalledWith("screen");
  await live({ kind: "stop", engine: "openai" });

  // The local one says it before the first question.
  runtime.call = {
    phase: "active", call: { id: "live-1", agent: "local", title: "Desk", subtitle: "", reason: "" }, elapsedSec: 0, inline: false, muted: false,
    speaking: false, thinking: false, streamingReply: false, micLevel: 0, error: null, screenVision: true, screenProblem: null, lines: [],
  };
  await act(async () => root.render(<CallOverlay onReply={() => {}} onBus={() => {}} toast={toast} />));
  expect(alert()?.textContent).toContain("Screen Recording");
  expect(alert()?.querySelector("button")).toBeTruthy();
});

it("Escape ends the conversation, but not while writing or in a terminal", async () => {
  await live({ kind: "start" });
  const terminal = document.body.appendChild(document.createElement("textarea"));
  const escape = (from: Element) => act(async () => { from.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  await escape(terminal);
  expect(runtime.api.voiceLiveStop).not.toHaveBeenCalled();
  await escape(document.body);
  expect(runtime.api.voiceLiveStop).toHaveBeenCalledTimes(1);
  expect(stage()).toBeNull();
  terminal.remove();
});

it("without a conversation on the screen nothing waits for the cursor of the assistant", async () => {
  const rail = document.body.appendChild(document.createElement("button"));
  rail.dataset.screen = "konta";
  await guideTo("konta");
  rail.remove();
});

it("the look is chosen in the settings and Zorza is the first one", async () => {
  expect(getLiveLook()).toBe("zorza");
  await act(async () => root.render(<LiveLookPicker />));
  const choices = [...box.querySelectorAll("button")];
  expect(choices.map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
  await act(async () => choices[1].click());
  expect(getLiveLook()).toBe("kula");
  expect(choices[1].getAttribute("aria-pressed")).toBe("true");
});

it("replying to a ringing bot call declines the ring and forwards the bot id and run id (N-6)", async () => {
  const onReply = vi.fn();
  runtime.call = {
    phase: "ringing",
    call: {
      id: "bot-call-1",
      agent: "claude",
      title: "Gama dzwoni",
      subtitle: "Bot",
      reason: "Bot ma dla Ciebie wynik swojej pracy.",
      botId: "bot-gama",
      botRunId: "run-42",
    },
    elapsedSec: 0,
    inline: false,
    muted: false,
    speaking: false,
    thinking: false,
    streamingReply: false,
    micLevel: 0,
    error: null,
    screenVision: false,
    lines: [],
  };
  await act(async () => root.render(<CallOverlay onReply={onReply} onBus={() => {}} toast={toast} />));
  const replyBtn = box.querySelector<HTMLButtonElement>(".call-btn--mid");
  expect(replyBtn).toBeTruthy();
  await act(async () => replyBtn!.click());
  expect(runtime.engine.decline).toHaveBeenCalledTimes(1);
  expect(onReply).toHaveBeenCalledWith({ id: "bot-gama", runId: "run-42" });

  // Non-bot ringing call falls back to general reply without bot target.
  onReply.mockClear();
  runtime.engine.decline.mockClear();
  runtime.call = {
    ...runtime.call,
    call: { id: "call-2", agent: "claude", title: "Claude", reason: "Pytanie" },
  };
  await act(async () => root.render(<CallOverlay onReply={onReply} onBus={() => {}} toast={toast} />));
  await act(async () => box.querySelector<HTMLButtonElement>(".call-btn--mid")!.click());
  expect(runtime.engine.decline).toHaveBeenCalledTimes(1);
  expect(onReply).toHaveBeenCalledWith();
});
