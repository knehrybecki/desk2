// @vitest-environment happy-dom
// The bar over the system, from the orders of its page to the Mac and back to what the page shows.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BarView } from "@/lib/bar";

const SHOT = {
  path: "/tmp/1.jpg", pngBase64: "", width: 1000, height: 500,
  screenX: 0, screenY: 0, screenWidth: 2000, screenHeight: 1000, targetApp: "Safari", targetWindow: "Sklep", targetId: 7,
};
const ALLOWED = { supported: true, accessibility: true, screenRecording: true, inputMonitoring: true, reason: null };
/** A click the core has found by itself, in the middle of the screen of SHOT. */
const SAVE = { id: 3, label: "Zapisz", asks: "click", risk: null, x: 300, y: 200, app: "Safari", window: "Sklep" };

const world = vi.hoisted(() => ({
  native: true,
  locked: false,
  layout: { computerUse: true, computerAsk: true, computerPause: true } as Record<string, unknown>,
  /** The mailbox of the core. */
  orders: [] as string[],
  views: [] as unknown[],
  listeners: {} as Record<string, ((payload?: any) => void)[]>,
}));
const api = vi.hoisted(() => {
  const listen = (name: string) => async (cb: (payload?: any) => void) => {
    const all = (world.listeners[name] ??= []);
    all.push(cb);
    return () => void all.splice(all.indexOf(cb), 1);
  };
  return {
    chatDir: async () => "/tmp/chat",
    voiceShortcut: async () => ({ active: "off" }),
    onLiveStop: listen("stop"),
    onGlobalDictateToggle: listen("dictate"),
    onVoiceState: listen("state"),
    onVoicePartial: listen("partial"),
    onVoiceFinal: listen("final"),
    onVoiceLevel: listen("level"),
    onVoiceError: listen("error"),
    onVoiceSpeaking: listen("speaking"),
    onVoiceBargeIn: listen("barge-in"),
    onFreefallOrders: listen("orders"),
    onVoiceQuick: listen("quick"),
    freefallAppear: vi.fn(async () => {}),
    screenQuickPlan: vi.fn(async (): Promise<unknown> => null),
    screenQuickRun: vi.fn(async (): Promise<unknown> => ({ state: "done", text: "" })),
    screenQuickNumbers: vi.fn(async (): Promise<unknown> => null),
    screenQuickPick: vi.fn(async (): Promise<unknown> => null),
    onVoiceLive: listen("live"),
    voiceLiveStart: vi.fn(async (_agent: string, _dir?: string) => ({ active: "claude" })),
    voiceLiveStop: vi.fn(async () => {}),
    voiceLiveText: vi.fn(async (_text: string) => {}),
    voiceStart: vi.fn(async (_options: object) => {}),
    voiceStop: vi.fn(async () => {}),
    voiceSpeak: vi.fn(async (_text: string, _engine: string) => {}),
    voiceSpeakStop: vi.fn(async () => {}),
    liveGuard: async () => {},
    screenCapture: vi.fn(),
    screenActivity: async () => ({ x: 0, y: 0, keyIdleSecs: 999 }),
    screenFront: async () => ({ app: "Safari", window: "Sklep", id: 7 }),
    screenWindowAt: async () => ({ app: "Safari", window: "Sklep", id: 7 }),
    screenPermissions: vi.fn(),
    screenOpenApp: vi.fn(async (name: string) => name),
    screenQuickLook: vi.fn(async (): Promise<unknown> => null),
    screenRisk: vi.fn(async (): Promise<unknown> => null),
    screenClick: vi.fn(async (..._args: unknown[]) => {}),
    screenDictateInsert: vi.fn(async (_text: string) => true),
    freefallOrders: vi.fn(async () => world.orders.splice(0)),
    freefallShow: async (view: string) => void world.views.push(JSON.parse(view)),
    freefallDraw: vi.fn(async (_marks: unknown) => {}),
    freefallOpen: vi.fn(async (_voice?: boolean) => {}),
    freefallClose: vi.fn(async () => {}),
    showDesk: vi.fn(async () => {}),
  };
});
const openPermission = vi.hoisted(() => vi.fn(async (_id: string) => {}));
const navigate = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());

/** The chats of Desk; every message gets the next of `replies`. */
const chats = vi.hoisted(() => {
  const threads = new Map<string, { meta: { perm: string }; chat: { busy: boolean; error: null; turns: unknown[] } }>();
  let count = 0;
  return {
    replies: [] as object[],
    get: (id: string) => threads.get(id),
    configure: () => {},
    subscribe: () => () => {},
    interrupt: async () => {},
    create: vi.fn((options: { modelIdx: number; perm: string }) => {
      const id = `t${++count}`;
      threads.set(id, { meta: { perm: options.perm }, chat: { busy: false, error: null, turns: [] } });
      return id;
    }),
    close: async (id: string) => void threads.delete(id),
    warm: async (_id: string) => {},
    async send(id: string) {
      const text = JSON.stringify(this.replies.shift() ?? { say: "Gotowe", actions: [], done: true });
      threads.get(id)?.chat.turns.push({ role: "user" }, { role: "agent", blocks: [{ kind: "text", text }] });
    },
  };
});

vi.mock("@/lib/api", () => ({ api, isTauriRuntime: () => world.native }));
vi.mock("@/lib/onboardingApi", () => ({ onboardingApi: { openPermission } }));
const computerSettings = vi.hoisted(() => vi.fn(async (_pane: string) => {}));
vi.mock("@/lib/computer", async (original) => {
  const actual = await original<typeof import("@/lib/computer")>();
  return { ...actual, computer: { ...actual.computer, settings: computerSettings } };
});
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("@/components/lockContext", () => ({ useDeskLocked: () => world.locked }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => toast }));
vi.mock("./chats", () => ({
  useChats: () => ({ store: chats }),
  useChatsCore: () => ({ store: chats, phone: { working: () => 3 } }),
}));
const evening = vi.hoisted(() => ({
  view: { night: null as object | null, lid: false },
  start: vi.fn(async (_hour: number, _lid: boolean) => {}),
  end: vi.fn(async () => {}),
}));
vi.mock("./evening", () => ({ useEvening: () => evening }));
vi.mock("./deskContext", () => ({ useDesk: () => ({ layout: world.layout, updateLayout: async () => {} }) }));

import { CHAT_MODELS } from "@/lib/chatCatalog";
import { FN_GRACE_MS } from "@/lib/fnQuestion";
import { CLICK_MODEL_STORAGE_KEY, setClickApprovalMode, setDefaultVoiceAgent, setGlobalDictationEnabled, setMicTriggerMode, setTtsOutputMode } from "@/lib/voiceDefaults";
import { FnHoldIndicator } from "@/components/FnHoldIndicator";
import { SystemBar, useBarButton } from "./bar";
import { LiveProvider, useScreenLive, type ScreenLiveValue } from "./live";
import { setPrefs } from "./prefs";

let root: Root;
let page: HTMLElement;
/** Ekran na żywo in Desk's window: the same session. */
let glos: ScreenLiveValue;
const Glos = () => {
  glos = useScreenLive();
  return null;
};
const wait = (ms = 0) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const render = (bar = true) => act(async () => root.render(
  <QueryClientProvider client={new QueryClient()}><LiveProvider>{bar && <SystemBar />}{bar && <FnHoldIndicator />}<Glos /></LiveProvider></QueryClientProvider>,
));
const emit = async (name: string, payload?: unknown) => {
  await act(async () => world.listeners[name]?.forEach((l) => l(payload)));
  await wait(20);
};
/** What the person does in the bar. */
const order = async (o: object) => {
  world.orders.push(JSON.stringify(o));
  await emit("orders");
};
const view = () => world.views.at(-1) as BarView;
/** What the person says to the open microphone. */
const hear = async (text: string, captureId: number, durationMs = 10) => {
  await emit("state", { listening: true, held: false, owner: "live", captureId });
  await emit("final", { text, durationMs, owner: "live", captureId });
};

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
  vi.clearAllMocks();
  localStorage.clear();
  // The one move to TinyASR is behind this window: a cloud choice in the settings is the person's own.
  localStorage.setItem("desk2.voice.ownEars", "1");
  Object.assign(world, { native: true, locked: false, orders: [], views: [], listeners: {} });
  world.layout = { computerUse: true, computerAsk: true, computerPause: true };
  chats.replies.length = 0;
  api.screenCapture.mockReset().mockResolvedValue(SHOT);
  api.screenPermissions.mockReset().mockResolvedValue(ALLOWED);
  // What the core plans by itself; nothing, unless the test says so.
  api.screenQuickPlan.mockReset().mockResolvedValue(null);
  api.screenQuickRun.mockReset().mockResolvedValue({ state: "done", text: "" });
  setPrefs({ lang: "pl" });
  setMicTriggerMode("ptt");
  setClickApprovalMode("ask");
  // Claude does not dictate, it talks: see the test of its own.
  setDefaultVoiceAgent("codex");
  page = document.createElement("div");
  root = createRoot(page);
});
afterEach(async () => {
  await act(async () => root.unmount());
});

describe("the bar over the system", () => {
  it("called by voice, lets Claude lead the conversation itself, and hangs up when it goes away", async () => {
    setDefaultVoiceAgent("claude");
    await render();
    await order({ type: "opened", voice: true });
    expect(api.voiceLiveStart).toHaveBeenCalledWith("claude");
    expect(api.voiceStart).not.toHaveBeenCalled();
    await emit("live", { kind: "status", mode: "speaking", text: "Claude: Cześć." });
    expect(view()).toMatchObject({ mode: "answer", text: "Cześć." });
    await order({ type: "leave" });
    expect(api.voiceLiveStop).toHaveBeenCalled();
  });

  it("said to Claude in its own conversation, \"done for today\" is for Desk, which ends the conversation and answers", async () => {
    setDefaultVoiceAgent("claude");
    await render();
    await order({ type: "opened", voice: true });
    await emit("live", { kind: "status", mode: "listening", text: "Ty: kończę na" });
    await emit("live", { kind: "status", mode: "listening", text: "Ty: kończę na dziś" });
    await wait(1000);
    expect(evening.start).toHaveBeenCalledExactlyOnceWith(7, false);
    expect(api.voiceLiveStop).toHaveBeenCalled();
    expect(view()).toMatchObject({ mode: "done", text: "Cisza do 7:00, 3 sesje pracują." });
    expect(api.voiceLiveText).not.toHaveBeenCalled();
  });

  describe("a short command with right ⌘ never waits for Claude", () => {
    const plan = { id: 1, label: "Ciszej", asks: null, risk: null, x: 0, y: 0, app: "Safari", window: "" };
    /** Everything that starts Claude or asks it something. */
    const claude = () => [api.voiceLiveStart, api.voiceLiveText, chats.create, api.screenCapture].map((f) => f.mock.calls.length);
    const say = async (text: string, captureId: number) => {
      await emit("quick", "down");
      await emit("state", { listening: true, held: false, owner: "live", captureId });
      await emit("quick", "up");
      await emit("final", { text, owner: "live", captureId });
    };

    it("is heard on this Mac, also when Claude is chosen for conversations and for dictation", async () => {
      world.layout = { ...world.layout, dictationProvider: "claude" };
      setDefaultVoiceAgent("claude");
      api.screenQuickPlan.mockResolvedValue(plan);
      await render();
      await say("ciszej", 5);
      expect(api.voiceStart).toHaveBeenCalledTimes(1);
      expect(api.voiceStart).toHaveBeenCalledWith(expect.objectContaining({ owner: "live", provider: "local" }));
      expect(api.screenQuickRun).toHaveBeenCalledWith(1);
      // Not even a sentence that is no command goes there by itself.
      await say("napisz do nich, że się spóźnię", 6);
      expect(view()).toMatchObject({ mode: "notice", no: "Zapytaj Claude" });
      expect(claude()).toEqual([0, 0, 0, 0]);
    });

    it("takes the place of a conversation that is still connecting, and leaves one that goes on alone", async () => {
      setDefaultVoiceAgent("claude");
      api.screenQuickPlan.mockResolvedValue(plan);
      await render();
      await order({ type: "opened", voice: true });
      expect(view()).toMatchObject({ mode: "working", text: "Łączę z Claude" });
      await say("ciszej", 5);
      expect(api.voiceLiveStop).toHaveBeenCalled();
      expect(api.screenQuickRun).toHaveBeenCalledTimes(1);

      await order({ type: "opened", voice: true });
      await emit("live", { kind: "status", mode: "listening", text: "Słucham, mów teraz" });
      await say("ciszej", 6);
      expect(api.screenQuickRun).toHaveBeenCalledTimes(1);
    });

    it("says that macOS does not let Desk hear the key, for as long as that is so", async () => {
      api.screenPermissions.mockResolvedValue({ ...ALLOWED, inputMonitoring: false });
      await render();
      await wait(20);
      const card = () => page.querySelector("[data-quick-access]");
      expect(card()?.textContent).toContain("Monitorowanie wprowadzania");
      await act(async () => card()!.querySelector("button")!.click());
      expect(computerSettings).toHaveBeenCalledWith("inputMonitoring");
      expect(card()).not.toBeNull();
      api.screenPermissions.mockResolvedValue({ ...ALLOWED, inputMonitoring: true });
      await act(async () => void window.dispatchEvent(new Event("focus")));
      await wait(20);
      expect(card()).toBeNull();
    });

    it("answers a question about a click on this Mac too", async () => {
      world.layout = { ...world.layout, dictationProvider: "claude" };
      await render();
      await order({ type: "opened", voice: false });
      api.screenQuickPlan.mockResolvedValueOnce(SAVE);
      await order({ type: "say", text: "kliknij Zapisz" });
      expect(view().mode).toBe("consent");
      await say("tak", 7);
      expect(api.voiceStart).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "local" }));
      expect(api.screenQuickRun).toHaveBeenCalledExactlyOnceWith(3);
    });
  });

  it("does on the Mac what the person writes in the bar, and shows it there", async () => {
    await render();
    await order({ type: "opened", voice: false });
    expect(view()).toMatchObject({ mode: "idle", app: "Safari" });
    api.screenQuickPlan.mockResolvedValueOnce(SAVE);
    await order({ type: "say", text: "kliknij Zapisz" });
    expect(view()).toMatchObject({ mode: "consent", text: "Kliknąć „Zapisz”?", detail: "Okno „Sklep”" });
    expect(api.screenQuickRun).not.toHaveBeenCalled();
    await order({ type: "answer", allow: true, always: false, frame: view().frame });
    expect(api.screenQuickRun).toHaveBeenCalledExactlyOnceWith(3);
  });

  it("draws the place of the click on the screen, and takes it away only after it was drawn", async () => {
    let drawn = () => {};
    await render();
    await order({ type: "opened", voice: false });
    api.screenQuickPlan.mockResolvedValueOnce(SAVE);
    // The core first looks how large the button there is.
    api.freefallDraw.mockImplementationOnce(() => new Promise<void>((resolve) => (drawn = resolve)));
    await order({ type: "say", text: "kliknij Zapisz" });
    expect(api.freefallDraw).toHaveBeenLastCalledWith({
      area: { x: 0, y: 0, width: 2000, height: 1000 }, labels: [], target: { x: 300, y: 200 },
    });
    await order({ type: "answer", allow: false, always: false, frame: view().frame });
    expect(api.freefallDraw).not.toHaveBeenLastCalledWith(null);
    drawn();
    await wait();
    expect(api.freefallDraw).toHaveBeenLastCalledWith(null);
  });

  it("takes the orders from before Desk's window was ready, and only what is an order", async () => {
    world.orders.push("[]", '{"type":"answer","allow":true}', '{"type":"opened","voice":false}', '{"type":"say","text":"otwórz Safari"}');
    await render();
    await wait(20);
    expect(api.screenQuickPlan).toHaveBeenCalledExactlyOnceWith({ kind: "open", app: "Safari" });
  });

  it("shows the screen to Claude, also when another model was chosen for clicks before", async () => {
    // Gemini, from the preset "Pełna Subskrypcja". Its chat would be refused the picture.
    localStorage.setItem(CLICK_MODEL_STORAGE_KEY, "3");
    await render();
    await order({ type: "opened", voice: false });
    await order({ type: "say", text: "co tu widać?" });
    const { modelIdx, perm } = chats.create.mock.calls[0][0];
    expect([CHAT_MODELS[modelIdx].agent, perm]).toEqual(["claude", "read"]);
  });

  it("asks macOS for the permission the person has chosen on the card", async () => {
    api.screenPermissions.mockResolvedValue({ ...ALLOWED, screenRecording: false });
    await render();
    await order({ type: "opened", voice: false });
    expect(view()).toMatchObject({ mode: "permissions", permissions: [{ id: "screen", ok: false }, { id: "accessibility", ok: true }] });
    await order({ type: "permission", id: "screen" });
    expect(openPermission).toHaveBeenCalledWith("screen");
  });

  it("shows the switch in Options when control of the computer is off, and follows it", async () => {
    world.layout = { computerUse: false };
    await render();
    await order({ type: "opened", voice: false });
    expect(view().mode).toBe("off");
    world.layout = { computerUse: true };
    await render();
    expect(view().mode).toBe("idle");
    await order({ type: "settings", tab: "browser" });
    expect(api.showDesk).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith({ to: "/settings", search: { tab: "browser" } });
    expect(api.freefallClose).toHaveBeenCalledOnce();
  });

  it("shows the keys that open it, and where the person can change them", async () => {
    await render();
    await order({ type: "opened", voice: false });
    expect(view().options.shortcut).toBe("⌥⇧Spacja");
    world.layout = { ...world.layout, keys: { freefall: "⌘⌥J" } };
    await render();
    expect(view().options.shortcut).toBe("⌘⌥J");
    await act(async () => setPrefs({ lang: "en" }));
    expect(view().lang).toBe("en");
    await order({ type: "settings", tab: "shortcuts" });
    expect(navigate).toHaveBeenCalledWith({ to: "/settings", search: { tab: "shortcuts" } });
  });

  it("listens at once only in the continuous mode, and never because of a task that was written", async () => {
    await render();
    await order({ type: "opened", voice: false });
    await order({ type: "say", text: "co tu widać?" });
    expect(view().mode).toBe("answer");
    expect(api.voiceStart).not.toHaveBeenCalled();
    await order({ type: "leave" });
    await act(async () => setMicTriggerMode("live"));
    await order({ type: "opened", voice: false });
    expect(api.voiceStart).toHaveBeenCalledOnce();
  });

  it("Stop in the bar ends the session without a message in Desk's window", async () => {
    await render();
    await order({ type: "opened", voice: false });
    await order({ type: "say", text: "co tu widać?" });
    await order({ type: "stop" });
    expect(glos.state).toMatchObject({ phase: "idle", stopReason: "user" });
    expect(view()).toMatchObject({ mode: "done", text: "Zatrzymane" });
    expect(toast).not.toHaveBeenCalled();
  });

  it("its microphone button mutes a session that was started in Głos", async () => {
    await render();
    await act(async () => glos.start({ ask: true, takeover: false, draw: true }));
    await emit("state", { listening: true, held: false, owner: "live", captureId: 5 });
    await order({ type: "opened", voice: false });
    expect(view()).toMatchObject({ listening: true });
    await order({ type: "listen", on: false });
    expect(glos).toMatchObject({ muted: true, state: { phase: "running" } });
    expect(view().listening).toBe(false);
    await order({ type: "listen", on: true });
    expect(glos.muted).toBe(false);
  });

  it("muted in Głos, its own session listens again once the person presses the microphone in the bar", async () => {
    await render();
    await order({ type: "opened", voice: true });
    await hear("co tu widać?", 5);
    await emit("speaking", { state: "end", text: "Gotowe" });
    await emit("state", { listening: true, held: false, owner: "live", captureId: 6 });
    expect(view().listening).toBe(true);
    await act(async () => glos.setMuted(true));
    expect(view().listening).toBe(false);
    await order({ type: "listen", on: true });
    await emit("state", { listening: true, held: false, owner: "live", captureId: 7 });
    expect(glos.muted).toBe(false);
    expect(view().listening).toBe(true);
  });

  it("falls silent when the person starts to write", async () => {
    await render();
    await order({ type: "opened", voice: true });
    chats.replies.push({ say: "Widać koszyk.", actions: [], done: true, answer: true });
    await hear("co tu widać?", 5);
    expect(api.voiceSpeak).toHaveBeenCalledOnce();
    expect(api.voiceSpeakStop).not.toHaveBeenCalled();
    await order({ type: "typing" });
    expect(api.voiceSpeakStop).toHaveBeenCalledOnce();
  });

  it("answers out loud what it was asked out loud, and keeps the hands-free mic open throughout", async () => {
    await render();
    await order({ type: "opened", voice: true });
    expect(api.voiceStart).toHaveBeenCalledTimes(1);
    chats.replies.push({ say: "Widać **koszyk**.", actions: [], done: true, answer: true });
    await hear("co tu widać?", 5);
    expect(api.voiceSpeak).toHaveBeenCalledWith("Widać koszyk.", "zonos3");
    expect(api.voiceStart).toHaveBeenCalledTimes(1);
    expect(view()).toMatchObject({ mode: "answer", listening: true });
    await emit("speaking", { state: "end", text: "Widać koszyk." });
    expect(api.voiceStart).toHaveBeenCalledTimes(1);
    expect(view()).toMatchObject({ mode: "answer", listening: true });
  });

  it("stays silent when the person has chosen text only", async () => {
    setTtsOutputMode("off");
    await render();
    await order({ type: "opened", voice: true });
    chats.replies.push({ say: "Widać koszyk.", actions: [], done: true });
    await hear("co tu widać?", 5);
    expect(view()).toMatchObject({ mode: "answer", text: "Widać koszyk.", listening: true });
    expect(api.voiceSpeak).not.toHaveBeenCalled();
    expect(api.voiceStart).toHaveBeenCalledTimes(1);
  });

  it("speaks the language of Desk", async () => {
    setPrefs({ lang: "en" });
    await render();
    await order({ type: "opened", voice: false });
    api.screenQuickPlan.mockResolvedValueOnce(SAVE);
    await order({ type: "say", text: "kliknij Zapisz" });
    expect(view()).toMatchObject({ lang: "en",text: "Click “Zapisz”?", options: { shortcut: "⌥⇧Space" } });
  });

  it("goes away when Desk is locked", async () => {
    await render();
    await order({ type: "opened", voice: false });
    expect(api.freefallClose).not.toHaveBeenCalled();
    world.locked = true;
    await render();
    expect(api.freefallClose).toHaveBeenCalledOnce();
    expect(view()).toMatchObject({ mode: "idle", app: "" });
  });

  it("has a button in Desk's window on macOS, Windows, and Linux", async () => {
    let bar: ReturnType<typeof useBarButton>;
    const Button = () => {
      bar = useBarButton();
      return null;
    };
    const on = async (platform: string) => {
      Object.defineProperty(navigator, "platform", { value: platform, configurable: true });
      await act(async () => root.render(<Button key={platform} />));
    };
    await on("Win32");
    expect(bar!.keys).toBe("Alt+Shift+Spacja");
    await on("Linux x86_64");
    expect(bar!.keys).toBe("Alt+Shift+Spacja");
    await on("MacIntel");
    expect(bar!.keys).toBe("⌥⇧Spacja");
    api.freefallOpen.mockRejectedValueOnce("Pasek nie odpowiada");
    bar!.open();
    await wait();
    expect(api.freefallOpen).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledWith("Pasek nie odpowiada");
  });

  it("listens through the dictation saved in the settings, and out loud it can be told never to ask again", async () => {
    world.layout = { ...world.layout, dictationProvider: "claude" };
    await render();
    await order({ type: "opened", voice: true });
    expect(api.voiceStart).toHaveBeenLastCalledWith(expect.objectContaining({ owner: "live", provider: "claude" }));
    chats.replies.push({ say: "", actions: [{ type: "click", x: 1, y: 1, why: "Zapisz" }], done: true });
    await hear("zapisz to", 5);
    expect(view().mode).toBe("consent");
    // Hands-free keeps the same capture (5) open through the session.
    await hear("tak, i nie pytaj więcej", 5);
    expect(api.screenClick).toHaveBeenCalledTimes(1);
    // Desk has started again.
    await act(async () => root.unmount());
    root = createRoot(document.createElement("div"));
    await render();
    await order({ type: "opened", voice: false });
    expect(view().options.ask).toBe(false);
    chats.replies.push({ say: "", actions: [{ type: "click", x: 1, y: 1, why: "Zapisz" }], done: true });
    await order({ type: "say", text: "zapisz to" });
    expect(api.screenClick).toHaveBeenCalledTimes(2);
  });

  it("leaves nothing behind that still takes orders or shows anything", async () => {
    await render();
    await order({ type: "opened", voice: false });
    await render(false);
    world.views = [];
    await act(async () => glos.start({ ask: true, takeover: false, draw: true }));
    await wait(20);
    expect(world.views).toEqual([]);
    await act(async () => root.unmount());
    await wait();
    expect(Object.values(world.listeners).flat()).toEqual([]);
  });

  it("is not there in a browser", async () => {
    world.native = false;
    await render();
    await wait(20);
    expect(api.freefallOrders).not.toHaveBeenCalled();
  });

  describe("holding Fn shows both the system bar and the in-window indicator without stealing focus", () => {
    it("shows live listening, partial words, voice level and recognizing on Fn hold, then hides cleanly on final", async () => {
      // Works even when computer control is switched off in Options.
      world.layout = { computerUse: false };
      setGlobalDictationEnabled(true);
      document.body.appendChild(page);
      const input = document.body.appendChild(document.createElement("input"));
      input.focus();
      try {
        await render();
        expect(page.querySelector("[data-fn-hold]")).toBeNull();

        await emit("state", { listening: true, held: true, owner: "hold", captureId: 11, holdId: 1 });
        expect(api.freefallAppear).toHaveBeenCalledOnce();
        expect(view()).toMatchObject({ mode: "quick", listening: true, corner: "Dyktowanie", text: "Słucham", detail: "Puść Fn, żeby wpisać" });
        const pill = () => page.querySelector<HTMLElement>("[data-fn-hold]");
        expect(pill()?.dataset.phase).toBe("listening");
        expect(pill()?.textContent).toContain("Słucham");
        expect(document.activeElement).toBe(input);

        await emit("level", { level: 0.65, rms: 0.05, muted: false });
        expect(pill()?.style.getPropertyValue("--fn-level")).toBe("0.650");

        await emit("partial", { text: "sprawdź ten błąd", owner: "hold", captureId: 11, holdId: 1 });
        expect(view()).toMatchObject({ mode: "quick", text: "sprawdź ten błąd" });
        expect(pill()?.textContent).toContain("sprawdź ten błąd");

        await emit("state", { listening: false, held: true, owner: "hold", captureId: 11, holdId: 1 });
        expect(view()).toMatchObject({ mode: "quick", text: "sprawdź ten błąd", detail: "Rozpoznaję mowę" });
        expect(pill()?.dataset.phase).toBe("recognizing");
        expect(api.freefallClose).not.toHaveBeenCalled();

        await emit("final", { text: "sprawdź ten błąd", durationMs: 600, owner: "hold", captureId: 11, holdId: 1 });
        expect(api.screenDictateInsert).toHaveBeenCalledWith("sprawdź ten błąd");
        expect(api.freefallClose).toHaveBeenCalledOnce();
        expect(pill()).toBeNull();
        expect(document.activeElement).toBe(input);
      } finally {
        input.remove();
        page.remove();
      }
    });

    it("closes immediately when Fn is released without speaking", async () => {
      setGlobalDictationEnabled(true);
      await render();
      await emit("state", { listening: true, held: true, owner: "hold", captureId: 12, holdId: 2 });
      expect(api.freefallAppear).toHaveBeenCalledOnce();
      await emit("state", { listening: false, held: true, owner: "hold", captureId: 12, holdId: 2 });
      await emit("final", { text: "", durationMs: 0, owner: "hold", captureId: 12, holdId: 2 });
      expect(api.screenDictateInsert).not.toHaveBeenCalled();
      expect(api.freefallClose).toHaveBeenCalledOnce();
      expect(page.querySelector("[data-fn-hold]")).toBeNull();
    });

    it("shows the screenshot question flow when global dictation is off and closes once sent", async () => {
      setGlobalDictationEnabled(false);
      api.voiceShortcut = async () => ({ active: "Fn" });
      try {
        await render();
        await wait(20);
        await emit("state", { listening: true, held: true, owner: "hold", captureId: 13, holdId: 3 });
        expect(api.freefallAppear).toHaveBeenCalledOnce();
        expect(view()).toMatchObject({ mode: "quick", corner: "Zapytaj Desk", text: "Słucham i widzę ekran", detail: "Puść Fn, żeby wysłać" });
        await emit("state", { listening: false, held: true, owner: "hold", captureId: 13, holdId: 3 });
        await emit("final", { text: "co widać na ekranie?", durationMs: 700, owner: "hold", captureId: 13, holdId: 3 });
        expect(view()).toMatchObject({ mode: "quick", corner: "Zapytaj Desk", text: "co widać na ekranie?", detail: "Wysyłam pytanie" });
        await wait(FN_GRACE_MS + 50);
        expect(chats.create).toHaveBeenCalledOnce();
        expect(api.freefallClose).toHaveBeenCalledOnce();
        expect(page.querySelector("[data-fn-hold]")).toBeNull();
      } finally {
        api.voiceShortcut = async () => ({ active: "off" });
      }
    });
  });
});
