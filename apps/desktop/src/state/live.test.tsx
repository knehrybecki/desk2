// @vitest-environment happy-dom
// The wiring between a Live session and the Mac: which command runs, on which place, with which microphone.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A picture at half size of a display that starts at 0,0. */
const SHOT = {
  path: "/tmp/1.jpg", pngBase64: "", width: 1000, height: 500,
  screenX: 0, screenY: 0, screenWidth: 2000, screenHeight: 1000, targetApp: "Safari", targetWindow: "Sklep", targetId: 7,
};
const on = vi.hoisted(() => ({} as Record<string, (payload: any) => void>));
const api = vi.hoisted(() => {
  const listen = (name: string) => async (cb: (payload: any) => void) => {
    on[name] = cb;
    return () => {};
  };
  return {
    chatDir: async () => "/tmp/chat",
    voiceShortcut: async () => ({ active: "off" }),
    voiceSetShortcut: vi.fn(async (_shortcut: string) => ({ active: "Fn" })),
    onLiveStop: listen("stop"),
    onGlobalDictateToggle: listen("dictate"),
    onVoiceState: listen("state"),
    onVoicePartial: listen("partial"),
    onVoiceFinal: listen("final"),
    onVoiceError: listen("error"),
    voiceStart: vi.fn(async (_options: object) => {}),
    voiceStop: vi.fn(async (_which?: object) => {}),
    voiceLiveStop: async () => {},
    voiceSpeakStop: async () => {},
    liveGuard: vi.fn(async (_mode: string) => {}),
    screenCapture: vi.fn(),
    screenActivity: async () => ({ x: 0, y: 0, keyIdleSecs: 999 }),
    screenFront: async () => ({ app: "Safari", window: "Sklep", id: 7 }),
    screenWindowAt: vi.fn(async (_x: number, _y: number): Promise<unknown> => null),
    screenPermissions: vi.fn(async () => ({ supported: true, accessibility: true, screenRecording: true, inputMonitoring: true, reason: null })),
    screenOpenApp: vi.fn(async (name: string) => name),
    screenQuickPlan: vi.fn(async (_intent: object): Promise<unknown> => null),
    screenQuickRun: vi.fn(async (_id: number): Promise<unknown> => ({ state: "done", text: "Gotowe" })),
    screenQuickLook: vi.fn(async (): Promise<unknown> => null),
    screenRisk: vi.fn(async (): Promise<unknown> => null),
    localGrounderRefine: vi.fn(async (..._args: unknown[]): Promise<unknown> => null),
    screenClick: vi.fn(async (..._args: unknown[]) => {}),
    screenMove: vi.fn(async (_x: number, _y: number) => {}),
    screenType: vi.fn(async (_text: string) => {}),
    screenKey: vi.fn(async (_key: string) => {}),
    screenDictateInsert: vi.fn(async (_text: string) => true),
  };
});
const layout = vi.hoisted(() => ({ computerUse: true, computerAsk: true, computerPause: true }));
const toast = vi.hoisted(() => vi.fn());

/** The chats of Desk; every message gets the next of `replies`. */
const chats = vi.hoisted(() => {
  const threads = new Map<string, { meta: { perm: string }; chat: { busy: boolean; error: null; turns: unknown[] } }>();
  let count = 0;
  return {
    replies: [] as object[],
    /** The pictures sent with each message. */
    pictures: [] as string[][],
    warm: vi.fn(async (_id: string) => {}),
    threads,
    get: (id: string) => threads.get(id),
    configure: () => {},
    subscribe: () => () => {},
    interrupt: async () => {},
    create: vi.fn((options: { modelIdx: number; perm: string }) => {
      const id = `t${++count}`;
      threads.set(id, { meta: { perm: options.perm }, chat: { busy: false, error: null, turns: [] } });
      return id;
    }),
    close: vi.fn(async (id: string) => void threads.delete(id)),
    async send(id: string, _prompt: string, pictures: string[]) {
      this.pictures.push(pictures);
      const text = JSON.stringify(this.replies.shift() ?? { say: "Gotowe", actions: [], done: true });
      threads.get(id)?.chat.turns.push({ role: "user" }, { role: "agent", blocks: [{ kind: "text", text }] });
    },
  };
});

vi.mock("@/lib/api", () => ({ api, isTauriRuntime: () => true }));
vi.mock("@tanstack/react-router", () => {
  const navigate = () => {};
  return { useNavigate: () => navigate };
});
vi.mock("@/components/lockContext", () => ({ useDeskLocked: () => false }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => toast }));
vi.mock("./chats", () => ({ useChats: () => ({ store: chats }) }));
/** A computer without Claude: what nobody has chosen is local, also the correction of the place of a click. */
const agents = vi.hoisted(() => [{ id: "claude", installed: false }, { id: "codex", installed: true }]);
vi.mock("./deskContext", () => ({ useDesk: () => ({ layout, agents }) }));

import { FN_GRACE_MS } from "@/lib/fnQuestion";
import { takeLoose } from "@/lib/keptChats";
import { getDefaultVoiceAgent, setClickApprovalMode, setClickGrounderMode, setDictationProvider, setGlobalDictationEnabled } from "@/lib/voiceDefaults";
import { LiveProvider, useScreenLive, type ScreenLiveValue } from "./live";

let root: Root;
let live: ScreenLiveValue;
const Probe = () => {
  live = useScreenLive();
  return null;
};
const wait = (ms = 0) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const task = async (text: string, options: Partial<Parameters<ScreenLiveValue["start"]>[0]> = {}) => {
  act(() => live.start({ ask: true, takeover: false, draw: true, mic: false, ...options }));
  await wait();
  act(() => live.say(text));
  await wait(20);
};
/** The recording of a session with a microphone. */
const heard = { owner: "live", captureId: 5 };
const listening = async () => {
  act(() => live.start({ ask: true, takeover: false, draw: true }));
  await wait();
  act(() => on.state({ listening: true, held: false, ...heard }));
  expect(live.mic.getState().on).toBe(true);
};

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  layout.computerUse = true;
  localStorage.clear();
  chats.replies.length = 0;
  chats.pictures.length = 0;
  chats.threads.clear();
  api.screenCapture.mockResolvedValue(SHOT);
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(
    <QueryClientProvider client={new QueryClient()}><LiveProvider><Probe /></LiveProvider></QueryClientProvider>,
  ));
});
afterEach(async () => {
  act(() => live.stop());
  await act(async () => root.unmount());
  vi.useRealTimers();
});

describe("a Live session on the Mac", () => {
  it("a window of Desk that opens does not end the session of another one", () => {
    expect(api.liveGuard).not.toHaveBeenCalled();
  });

  it("does not start with Claude's voice on a computer without Claude", () => {
    expect(getDefaultVoiceAgent()).toBe("local");
  });

  it("starts one chat with the session, and runs a plain command without asking it", async () => {
    api.screenQuickPlan.mockResolvedValueOnce({ id: 1, label: "Safari", asks: null, risk: null, x: 0, y: 0, app: "", window: "" });
    await task("otwórz Safari");
    expect(api.screenQuickPlan).toHaveBeenCalledExactlyOnceWith({ kind: "open", app: "Safari" });
    expect(api.screenQuickRun).toHaveBeenCalledExactlyOnceWith(1);
    // The agent is started ahead of the first question, and has not been asked anything yet.
    expect(chats.warm).toHaveBeenCalledExactlyOnceWith(chats.create.mock.results[0].value);
    expect(chats.pictures).toEqual([]);
    expect(api.screenCapture).not.toHaveBeenCalled();
    act(() => live.say("co tu widać?"));
    await wait(20);
    act(() => live.say("a poniżej?"));
    await wait(20);
    expect(chats.create).toHaveBeenCalledOnce();
    expect(chats.create.mock.calls[0][0]).toMatchObject({ perm: "read" });
    act(() => live.stop());
    expect(chats.threads.size).toBe(0);
  });

  it("asks about the click a plain command names, and lets the core do it once the person agrees", async () => {
    api.screenQuickPlan.mockResolvedValueOnce({ id: 2, label: "Zapisz", asks: "click", risk: null, x: 300, y: 200, app: "Safari", window: "Sklep" });
    await task("kliknij Zapisz");
    expect(live.state.consent?.action).toMatchObject({ type: "click", x: 150, y: 100, why: "Zapisz" });
    expect(api.screenQuickRun).not.toHaveBeenCalled();
    act(() => live.allow(false));
    await wait(20);
    expect(api.screenQuickRun).toHaveBeenCalledExactlyOnceWith(2);
    expect(chats.pictures).toEqual([]);
  });

  it("sends the list of the window in place of the picture, and clicks what the agent names by its number", async () => {
    const item = (name: string, x: number) => ({ role: "button", name, state: "", x, y: 100, w: 100, h: 40 });
    api.screenQuickLook.mockResolvedValue({ app: "Safari", window: "Sklep", complete: true, items: [item("Zapisz", 200), item("Anuluj", 400), item("Pomoc", 600)] });
    chats.replies.push({ say: "", actions: [{ type: "click", id: 1 }], done: true });
    await task("zachowaj zmiany", { ask: false });
    expect(chats.pictures).toEqual([[]]);
    // The middle of the first item, in points of the screen.
    expect(api.screenClick).toHaveBeenCalledExactlyOnceWith(250, 120, "left", false, null);
  });

  it("moves the pointer, types and presses keys as the agent says", async () => {
    chats.replies.push(
      { say: "", actions: [{ type: "move", x: 100, y: 50 }, { type: "type", text: "dzień dobry" }], done: true },
      { say: "", actions: [{ type: "key", key: "return" }], done: true },
    );
    await task("przywitaj się", { ask: false });
    expect(api.screenMove).toHaveBeenCalledWith(200, 100);
    expect(api.screenType).toHaveBeenCalledWith("dzień dobry");
    act(() => live.say("zatwierdź to"));
    await wait(20);
    expect(api.screenKey).toHaveBeenCalledWith("return");
  });

  it("does not start while control of the computer is off in Options", async () => {
    layout.computerUse = false;
    await task("otwórz Safari");
    expect(live.state.phase).toBe("idle");
    expect(toast).toHaveBeenCalledWith("Sterowanie komputerem jest wyłączone. Włącz je w Opcjach → Przeglądarka i komputer.");
    expect(api.screenQuickPlan).not.toHaveBeenCalled();
    expect(chats.create).not.toHaveBeenCalled();
  });

  it("asks about the very place that gets the click, corrected before the question", async () => {
    api.localGrounderRefine.mockResolvedValue({ x: 120, y: 60 });
    chats.replies.push({ say: "Klikam", actions: [{ type: "click", x: 100, y: 50, why: "Zapisz" }] });
    api.screenWindowAt.mockResolvedValue({ app: "Finder", window: "Pobrane", id: 9 });
    await task("zapisz to");
    expect(live.state.cursor).toEqual({ x: 12, y: 12 });
    expect(live.state.consent?.target).toEqual({ app: "Finder", window: "Pobrane", id: 9 });
    expect(api.screenWindowAt).toHaveBeenCalledWith(240, 120);
    act(() => live.allow(false));
    await wait(20);
    expect(api.screenClick).toHaveBeenCalledWith(240, 120, "left", false, 9);
    expect(api.localGrounderRefine).toHaveBeenCalledOnce();
  });

  it("leaves the agent's place alone when the person has chosen so, or when there is no better one on the display", async () => {
    api.localGrounderRefine.mockResolvedValue({ x: 5000, y: 60 });
    const click = { say: "Klikam", actions: [{ type: "click", x: 100, y: 50, why: "Zapisz" }], done: true };
    chats.replies.push(click);
    await task("zapisz to");
    expect(live.state.cursor).toEqual({ x: 10, y: 10 });
    act(() => live.stop());
    api.localGrounderRefine.mockClear();
    // Nobody knows what to look for there.
    chats.replies.push({ say: "Klikam", actions: [{ type: "click", x: 100, y: 50 }], done: true });
    await task("zapisz to");
    expect(live.state.cursor).toEqual({ x: 10, y: 10 });
    act(() => live.stop());
    act(() => setClickGrounderMode("ax"));
    chats.replies.push(click);
    await task("zapisz to");
    expect(live.state.cursor).toEqual({ x: 10, y: 10 });
    expect(api.localGrounderRefine).not.toHaveBeenCalled();
  });

  it("stops at the first refusal when macOS does not let Desk click", async () => {
    api.screenClick.mockRejectedValue(new Error("Włącz Dostępność"));
    api.screenPermissions.mockResolvedValue({ supported: true, accessibility: false, screenRecording: true, inputMonitoring: true, reason: null });
    chats.replies.push({ say: "", actions: [{ type: "click", x: 100, y: 50, why: "Zapisz" }] });
    await task("zapisz to", { ask: false });
    expect(live.state).toMatchObject({ phase: "idle", stopReason: "error", error: "Włącz Dostępność", blocked: true });
    expect(api.screenClick).toHaveBeenCalledOnce();
  });

  it("tells a missing permission to see the screen from any other failure of the picture", async () => {
    api.screenCapture.mockRejectedValue(new Error("Włącz Nagrywanie ekranu"));
    api.screenPermissions.mockResolvedValue({ supported: true, accessibility: true, screenRecording: false, inputMonitoring: true, reason: null });
    await task("co tu widać?");
    expect(live.state).toMatchObject({ stopReason: "error", error: "Włącz Nagrywanie ekranu", blocked: true });
    api.screenCapture.mockRejectedValue(new Error("Ekran jest wygaszony"));
    api.screenPermissions.mockResolvedValue({ supported: true, accessibility: true, screenRecording: true, inputMonitoring: true, reason: null });
    await task("co tu widać?");
    expect(live.state).toMatchObject({ stopReason: "error", error: "Ekran jest wygaszony", blocked: false });
    api.screenPermissions.mockRejectedValue(new Error("macOS nie odpowiada"));
    await task("co tu widać?");
    expect(live.state).toMatchObject({ stopReason: "error", error: "Ekran jest wygaszony", blocked: false });
  });

  it("follows the choice of consents to clicks, also in a running session", async () => {
    const click = { say: "", actions: [{ type: "click", x: 100, y: 50, why: "Zapisz" }], done: true };
    act(() => setClickApprovalMode("safe"));
    chats.replies.push(click, click);
    await task("zapisz to");
    expect(api.screenClick).toHaveBeenCalledOnce();
    act(() => setClickApprovalMode("ask"));
    act(() => live.say("jeszcze raz"));
    await wait(20);
    expect(live.state.consent).not.toBeNull();
    expect(api.screenClick).toHaveBeenCalledOnce();
  });

  it("listens in the dictation the person has chosen, and hands over what it hears", async () => {
    act(() => setDictationProvider("codex"));
    act(() => live.start({ ask: true, takeover: false, draw: true }));
    await wait();
    expect(api.voiceStart).toHaveBeenCalledWith({ language: "pl-PL", owner: "live", provider: "codex" });
    act(() => on.state({ listening: true, held: false, owner: "live", captureId: 5 }));
    act(() => on.final({ text: "otwórz Safari", owner: "live", captureId: 5 }));
    await wait(20);
    expect(api.screenQuickPlan).toHaveBeenCalledWith({ kind: "open", app: "Safari" });
    act(() => live.stop());
    expect(api.voiceStop).toHaveBeenCalledExactlyOnceWith({ owner: "live", captureId: 5 });
  });

  it("the dictation for other applications ends only its own recording", async () => {
    act(() => on.dictate(undefined));
    await wait();
    expect(api.voiceStart).toHaveBeenCalledWith(expect.objectContaining({ owner: "hold" }));
    act(() => on.dictate(undefined));
    expect(api.voiceStop).toHaveBeenCalledExactlyOnceWith({ owner: "hold" });
  });

  it("shows the words as they come, and switches the microphone off when it breaks", async () => {
    await listening();
    act(() => on.partial({ text: "otwórz", ...heard }));
    expect(live.mic.getState().heard).toBe("otwórz");
    act(() => on.error({ message: "Mikrofon rozłączony", ...heard }));
    expect(live.mic.getState().on).toBe(false);
    expect(toast).toHaveBeenCalledWith("Mikrofon rozłączony");
  });

  it("what was said while it was muted is not a task", async () => {
    await listening();
    act(() => live.setMuted(true));
    act(() => on.final({ text: "otwórz Safari", ...heard }));
    await wait(20);
    expect(api.screenQuickPlan).not.toHaveBeenCalled();
    act(() => live.setMuted(false));
    act(() => on.final({ text: "otwórz Notatki", ...heard }));
    await wait(20);
    expect(api.screenQuickPlan).toHaveBeenCalledExactlyOnceWith({ kind: "open", app: "Notatki" });
  });

  it("ends the sentence for a dictation that does not notice the silence, and only for that one", async () => {
    vi.useFakeTimers();
    for (const [provider, captureId, stops] of [["codex", 5, 1], ["local", 6, 0]] as const) {
      act(() => setDictationProvider(provider));
      act(() => live.start({ ask: true, takeover: false, draw: true }));
      await act(() => vi.advanceTimersByTimeAsync(0));
      api.voiceStop.mockClear();
      act(() => on.state({ listening: true, held: false, owner: "live", captureId }));
      act(() => on.partial({ text: "otwórz", owner: "live", captureId }));
      await act(() => vi.advanceTimersByTimeAsync(2000));
      expect(api.voiceStop, provider).toHaveBeenCalledTimes(stops);
      act(() => live.stop());
    }
  });

  it("a session that stops by itself switches the microphone off, and tells why", async () => {
    api.screenCapture.mockRejectedValue(new Error("Ekran jest wygaszony"));
    await listening();
    act(() => live.say("co tu widać?"));
    await wait(20);
    expect(live.state.phase).toBe("idle");
    expect(live.mic.getState().on).toBe(false);
    expect(toast).toHaveBeenCalledWith("Ekran jest wygaszony");
  });

  it("leaves the dictation for other applications alone", async () => {
    act(() => on.final({ text: "dzień dobry", owner: "hold", holdId: 3 }));
    await wait();
    expect(api.screenDictateInsert).toHaveBeenCalledWith("dzień dobry");
  });

  it("works without a microphone, and ends without a word when it is asked to", async () => {
    await task("co tu widać?");
    expect(chats.threads.size).toBe(1);
    act(() => live.stop(true));
    expect(api.voiceStart).not.toHaveBeenCalled();
    expect(api.voiceStop).not.toHaveBeenCalled();
    expect(chats.threads.size).toBe(0);
    expect(toast).not.toHaveBeenCalled();
    await task("co tu widać?");
    act(() => live.stop());
    expect(toast).toHaveBeenCalledOnce();
  });

  it("asks Rozmowy for the card of a question asked with the held key", async () => {
    setGlobalDictationEnabled(false);
    takeLoose();
    api.voiceSetShortcut.mockResolvedValue({ active: "Fn" });
    await act(async () => live.setFnOn(true));
    await wait();
    act(() => on.state({ listening: true, held: true, holdId: 1 }));
    await wait();
    act(() => on.state({ listening: false, held: true, holdId: 1 }));
    act(() => on.final({ text: "co to jest?", owner: "hold", holdId: 1 }));
    // More of the sentence may still come.
    await wait(FN_GRACE_MS + 50);
    expect(chats.create).toHaveBeenCalledOnce();
    expect(takeLoose()).toBe(chats.create.mock.results[0].value);
  });
});
