import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDLE_STATE } from "./liveSession";
import { barView, type BarState, type BarView } from "./bar";
import { BarHost, type BarHostDeps } from "./barHost";
import { BarTalk } from "./barTalk";

function desk({ chosen = true, start = async () => {} }: { chosen?: boolean; start?: () => Promise<void> } = {}) {
  const did: string[] = [];
  const views: BarView[] = [];
  let live = { ...IDLE_STATE };
  let sessionChanged = () => {};
  let screen = false;
  const talk = new BarTalk({
    chosen: () => chosen,
    start: () => { did.push("start"); return start(); },
    stop: () => void did.push("stop"),
    say: (text) => void did.push(`say ${text}`),
    shown: () => {},
  });
  const mic = {
    getState: () => ({ on: false, heard: "" }), subscribe: () => () => {},
    open: () => void did.push("mic"), commit() {}, close() {},
  };
  const session = {
    getState: () => live,
    get active() { return screen; },
    subscribe: (fn: () => void) => { sessionChanged = fn; return () => {}; },
    say: (text: string) => void did.push(`task ${text}`),
  };
  const host = new BarHost({
    session, mic, talk,
    start: () => { screen = true; did.push("session"); }, stop: () => { screen = false; },
    remember() {}, muted: () => false, mute() {}, front: async () => "Finder",
    permissions: async () => ({ screen: true, accessibility: true }), openPermission() {}, openOptions() {},
    speak: async () => {}, hush() {}, show: (v: string) => void views.push(JSON.parse(v)), draw() {}, close: () => void did.push("closed"),
    settings: () => ({ enabled: true, listens: true, shortcut: "", lang: "pl" }), tr: (t: string) => t,
  } as unknown as BarHostDeps);
  return {
    did, host, talk, bar: () => views[views.length - 1],
    pass: (ms = 1) => vi.advanceTimersByTimeAsync(ms),
    elsewhere: () => { screen = true; live = { ...live, phase: "running" }; sessionChanged(); },
  };
}
const status = (mode: string, text = "") => ({ kind: "status", mode, text });

describe("the bar with Claude's own conversation", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("talks instead of dictating, shows both sides and ends together with the bar", async () => {
    const d = desk();
    d.host.handle({ type: "opened", voice: true });
    await d.pass();
    expect(d.did).toEqual(["start"]);
    expect(d.bar()).toMatchObject({ mode: "working", listening: false });
    d.talk.handle(status("thinking", "Łączę głos…"));
    expect(d.bar()).toMatchObject({ mode: "working", listening: false, text: "Łączę głos…" });
    d.talk.handle(status("listening", "Słucham, mów teraz"));
    expect(d.bar()).toMatchObject({ mode: "listening", listening: true, text: "" });
    d.talk.handle(status("thinking", "Ty: Otwórz pocztę."));
    expect(d.bar()).toMatchObject({ mode: "working", text: "Claude pracuje" });
    d.talk.handle(status("speaking", "Claude: Otwieram pocztę."));
    expect(d.bar()).toMatchObject({ mode: "answer", text: "Otwieram pocztę." });
    d.talk.handle(status("listening", "Słucham, mów teraz"));
    expect(d.bar()).toMatchObject({ mode: "answer", listening: true, text: "Otwieram pocztę." });
    d.host.handle({ type: "say", text: "I odpisz." });
    d.host.handle({ type: "leave" });
    expect(d.did).toEqual(["start", "say I odpisz.", "stop", "closed"]);
  });

  it("Stop ends the conversation", async () => {
    const d = desk();
    d.host.handle({ type: "opened", voice: true });
    await d.pass();
    d.host.handle({ type: "stop" });
    expect(d.did).toEqual(["start", "stop"]);
    expect(d.bar()).toMatchObject({ mode: "done", text: "Zatrzymane" });
  });

  it("dictates as before with another agent, and when the conversation does not start", async () => {
    const other = desk({ chosen: false });
    other.host.handle({ type: "opened", voice: true });
    await other.pass();
    expect(other.did).toEqual(["mic"]);

    const broken = desk({ start: async () => { throw new Error("brak"); } });
    broken.host.handle({ type: "opened", voice: true });
    await broken.pass();
    expect(broken.did).toEqual(["start", "mic"]);
  });

  it("says what the person has to do when Claude waits for its first start, and tries again only when told", async () => {
    const d = desk();
    d.host.handle({ type: "opened", voice: true });
    await d.pass();
    expect(d.bar()).toMatchObject({ mode: "working", text: "Łączę z Claude" });
    d.talk.handle({ kind: "fallback", setup: true, text: "Claude Code czeka na pierwsze uruchomienie." });
    expect(d.bar()).toMatchObject({ mode: "error", detail: "Claude Code czeka na pierwsze uruchomienie.", yes: "Spróbuj ponownie" });
    // Dictation would only lead to the same Claude.
    await d.pass(60_000);
    expect(d.did).toEqual(["start"]);
    d.host.handle({ type: "retry" });
    await d.pass();
    expect(d.did).toEqual(["start", "start"]);
    expect(d.bar().mode).toBe("working");
  });

  it("dictates when the conversation is lost for another reason", async () => {
    const d = desk();
    d.host.handle({ type: "opened", voice: true });
    await d.pass();
    d.talk.handle({ kind: "fallback", text: "Brak połączenia" });
    expect(d.did).toEqual(["start", "mic"]);
  });

  it("shows a plain error instead of going silent when both conversation and fallback mic fail", async () => {
    const views: BarView[] = [];
    const talk = new BarTalk({
      chosen: () => true,
      start: async () => {},
      stop() {},
      say() {},
      shown() {},
    });
    const mic = {
      getState: () => ({ on: false, heard: "" }),
      subscribe: () => () => {},
      open: (_onText: (t: string) => void, onError: (m: string) => void) => {
        onError("Brak dostępu do mikrofonu.");
      },
      commit() {},
      close() {},
    };
    const host = new BarHost({
      session: { getState: () => ({ ...IDLE_STATE }), active: false, subscribe: () => () => {}, say() {} },
      mic,
      talk,
      start() {},
      stop() {},
      remember() {},
      muted: () => false,
      mute() {},
      front: async () => "Finder",
      permissions: async () => ({ screen: true, accessibility: true }),
      openPermission() {},
      openOptions() {},
      speak: async () => {},
      hush() {},
      show: (v: string) => void views.push(JSON.parse(v)),
      draw() {},
      close() {},
      settings: () => ({ enabled: true, listens: true, shortcut: "", lang: "pl" }),
      tr: (t: string) => t,
    } as unknown as BarHostDeps);
    host.handle({ type: "opened", voice: false });
    await vi.advanceTimersByTimeAsync(1);
    talk.handle({ kind: "fallback", text: "Limit konta Claude został wyczerpany." });
    expect(views.at(-1)).toMatchObject({ mode: "error", detail: "Brak dostępu do mikrofonu.", yes: "Spróbuj ponownie" });
  });

  it("does not leave a microphone on that nobody speaks to", async () => {
    const d = desk();
    d.host.handle({ type: "opened", voice: true });
    await d.pass();
    d.talk.handle(status("listening"));
    await d.pass(119_000);
    expect(d.did).toEqual(["start"]);
    await d.pass(2_000);
    expect(d.did).toEqual(["start", "stop"]);
  });

  it("gives way to a screen session started elsewhere", async () => {
    const d = desk();
    d.host.handle({ type: "opened", voice: true });
    await d.pass();
    d.elsewhere();
    expect(d.did).toEqual(["start", "stop"]);
  });

  it("closed while it connects, it does not stay on", async () => {
    let connected!: () => void;
    const d = desk({ start: () => new Promise((r) => (connected = r)) });
    d.host.handle({ type: "opened", voice: true });
    await d.pass();
    d.host.handle({ type: "leave" });
    connected();
    await d.pass();
    expect(d.did).toEqual(["start", "stop", "closed", "stop"]);
    expect(d.talk.getState()).toBeNull();
  });

  it("leaves a conversation that runs elsewhere alone", () => {
    const d = desk();
    d.talk.handle({ kind: "start" });
    expect(d.talk.available).toBe(false);
    expect(d.talk.getState()).toBeNull();
    d.talk.handle({ kind: "stop" });
    expect(d.talk.available).toBe(true);
  });
});

it("a question about a click comes before the conversation", () => {
  const consent = { action: { type: "key", key: "enter" }, target: null, frame: "f" };
  const s = {
    live: { ...IDLE_STATE, consent }, app: "", listening: false, heard: "", stopped: false, error: "", again: false,
    off: false, missing: null, shortcut: "", lang: "pl", talk: { mode: "listening", you: "", claude: "" },
  } as unknown as BarState;
  expect(barView(s, (t) => t).mode).toBe("consent");
});
