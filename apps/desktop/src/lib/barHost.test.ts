import { holdState } from "./dictation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EveningView, ScreenCapture } from "@desk2/protocol";
import type { BarMarks, BarOrder, BarPermissionId, BarView } from "./bar";
import { BarHost } from "./barHost";
import { BarSpeech } from "./barSpeech";
import { sayEvening } from "./eveningWords";
import { LiveMic } from "./liveMic";
import { LiveBlocked, LiveSession } from "./liveSession";
import { MicLease } from "./micLease";
import type { QuickNumbers, QuickPlan, QuickReport } from "./quickBar";
import type { QuickIntent } from "./quickCommands";
import type { LiveAction } from "./screenLive";

const shot: ScreenCapture = {
  path: "/tmp/1.jpg", width: 1000, height: 500, screenWidth: 1000, screenHeight: 500, pngBase64: "",
  targetApp: "Poczta", targetWindow: "Plan",
};
const click = (why: string, more = {}) => ({ say: "", actions: [{ type: "click", x: 1, y: 1, why }], ...more });
const answer = (say: string) => ({ say, actions: [], done: true, ...(say ? { answer: true } : {}) });

const found = (over: Partial<QuickPlan> = {}): QuickPlan => ({
  id: 1, label: "Wyślij", asks: null, risk: null, x: 400, y: 300, app: "Poczta", window: "Plan", ...over,
});

const numbered = (over: Partial<QuickNumbers> = {}): QuickNumbers => ({
  id: 4, app: "Notatki", area: { x: 100, y: 50, width: 900, height: 600 }, parts: false,
  labels: [{ n: 1, x: 10, y: 10 }, { n: 2, x: 40, y: 10 }, { n: 5, x: 40, y: 30 }], ...over,
});

/** The bar with a real session, microphone and speech. Only the Mac and the agent are stand-ins. */
function desk() {
  const mac = {
    enabled: true, preview: false, listens: true, granted: { screen: true, accessibility: true }, muted: false, front: "Finder",
    look: async () => mac.front,
    startMic: async () => {},
    run: async (_a: LiveAction) => {},
    /** What the core finds for a short command, and what came of it. */
    plan: async (_i: QuickIntent): Promise<QuickPlan | { refused: string } | null> => found(),
    report: async (): Promise<QuickReport> => ({ state: "done", text: "Zrobione" }),
    numbers: async (_id?: number, _part?: number): Promise<QuickNumbers | { none: true; app: string } | null> => numbered(),
    window: "Notatki 3",
    night: null as { since: number; until: number } | null,
  };
  /** The silences that were started, by their hour; 0: one was ended. */
  const hours: number[] = [];
  const picked: number[] = [];
  /** What the core was asked to plan, did, and how it was armed. */
  const planned: QuickIntent[] = [];
  const ran: number[] = [];
  const guards: string[] = [];
  let appeared = 0;
  /** The agent's next answers; without one it keeps thinking. */
  const replies: object[] = [];
  const done: string[] = [];
  const told: string[] = [];
  const spoken: string[] = [];
  const views: BarView[] = [];
  const drawn: (BarMarks | null)[] = [];
  const opened: string[] = [];
  let started = 0;
  let closed = 0;
  let checked = 0;
  let cut = 0;
  let capture = 0;
  const speech = new BarSpeech(async (words) => void spoken.push(words), async () => void cut++);

  /** The application the core has found for the sentence of the session, until it is run. */
  let opening = "";
  const session = new LiveSession({
    capture: async () => shot,
    // The core does "otwórz …" by itself and leaves everything else to the agent.
    rules: {
      plan: async (intent) => (intent.kind === "open" ? found({ label: (opening = intent.app), asks: null }) : null),
      run: async () => {
        await mac.run({ type: "open", app: opening, why: "" });
        mac.front = opening;
        done.push(`open ${opening}`);
        return { state: "done", text: "" };
      },
    },
    exec: async (a) => {
      await mac.run(a);
      if (a.type === "open") mac.front = a.app;
      done.push(a.type === "click" ? `click ${a.why}` : a.type === "open" ? `open ${a.app}` : a.type);
    },
    activity: async () => ({ x: 0, y: 0, keyIdleSecs: 999 }),
    ask: async (prompt) => {
      told.push(prompt);
      const next = replies.shift();
      return next ? JSON.stringify(next) : new Promise<string>(() => {});
    },
    interrupt() {}, guard: async () => {}, every: () => () => {}, now: Date.now, settle: async () => {}, sleep: async () => {}, save() {},
  });
  const heard = (captureId = capture) => ({ language: null, owner: "live" as const, captureId });
  const mic: LiveMic = new LiveMic({
    start: async () => {
      await mac.startMic();
      mic.handleState({ listening: true, held: false, owner: "live", captureId: ++capture });
      return capture;
    },
    stop: async () => mic.handleState({ listening: false, held: false, owner: "live", captureId: capture }),
    lease: new MicLease(),
    endsOnStop: () => false,
  });
  const host = new BarHost({
    session, mic,
    start: () => {
      started++;
      void session.start(session.getState().options);
    },
    stop: () => {
      session.stop("user");
      mic.close();
    },
    muted: () => mac.muted,
    mute: (on) => void (mac.muted = on),
    front: () => mac.look(),
    permissions: async () => {
      checked++;
      return { ...mac.granted };
    },
    openPermission: async (id) => void opened.push(id),
    openOptions: (tab) => void opened.push(tab),
    remember: (ask) => session.updateOptions({ free: !ask }),
    speak: (text) => speech.speak(text),
    hush: () => speech.hush(),
    show: (view) => void views.push(JSON.parse(view)),
    draw: (marks) => void drawn.push(marks),
    close: () => void closed++,
    appear: () => void appeared++,
    evening: (text) => sayEvening(text, {
      view: { night: mac.night } as EveningView,
      start: async (hour) => void hours.push(hour),
      end: async () => void hours.push(0),
      works: () => 3,
      tr: (words) => words,
    }),
    quick: {
      plan: (intent) => {
        planned.push(intent);
        return mac.plan(intent);
      },
      run: (id) => {
        ran.push(id);
        return mac.report();
      },
      guard: async (mode) => void guards.push(mode),
      numbers: (id, part) => mac.numbers(id, part),
      pick: async (_id, n) => {
        picked.push(n);
        return found({ id: 9, label: "Nowa notatka", asks: "click", x: 150, y: 90 });
      },
      window: async () => mac.window,
    },
    settings: () => ({ enabled: mac.enabled, preview: mac.preview, listens: mac.listens, shortcut: "⌃Spacja", lang: "pl" }),
    tr: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, key: string) => String(vars[key])),
  });
  const pass = (ms = 1) => vi.advanceTimersByTimeAsync(ms);
  return {
    mac, replies, done, told, spoken, views, drawn, opened, session, mic, host, pass,
    planned, ran, guards, picked, hours,
    /** How many times the bar came up without taking the keyboard. */
    appeared: () => appeared,
    /** A short command: right ⌘ held, let go, and then the sentence comes. */
    hold: async (text: string) => {
      host.quickKey("down");
      await pass();
      host.quickKey("up");
      await pass();
      mic.handleFinal({ ...heard(), text, durationMs: 1 });
      await pass();
    },
    /** How many sessions the bar has started. */
    started: () => started,
    /** What is drawn on the screen now. */
    marks: () => drawn[drawn.length - 1],
    closed: () => closed,
    /** How many times it has asked macOS for the permissions. */
    checked: () => checked,
    /** How many times the voice was cut short. */
    cut: () => cut,
    capture: () => capture,
    bar: () => views[views.length - 1],
    order: async (order: BarOrder) => {
      host.handle(order);
      await pass();
    },
    partial: async (text: string) => {
      mic.handlePartial({ text, ...heard() });
      await pass();
    },
    hear: async (text: string, captureId?: number) => {
      mic.handleFinal({ text, durationMs: 1, ...heard(captureId) });
      await pass();
    },
    /** The bar has finished speaking. */
    said: async () => {
      speech.handleSpeaking({ state: "end", text: spoken[spoken.length - 1] });
      await pass();
    },
  };
}
/** Longer than a finished task stays on the screen. */
const DONE = 4000;
const open: BarOrder = { type: "opened", voice: false };
/** "Hej Desk". */
const call: BarOrder = { type: "opened", voice: true };
/** An open bar, without a microphone unless the test is about it. */
async function opened(listens = false) {
  const t = desk();
  t.mac.listens = listens;
  await t.order(open);
  return t;
}
const say = (text: string): BarOrder => ({ type: "say", text });
const missing = (screen: boolean, accessibility: boolean): Record<BarPermissionId, boolean> => ({ screen, accessibility });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("\"done for today\" in the bar", () => {
  it("written, it is answered in the bar without a session, and goes away", async () => {
    const t = await opened();
    await t.order(say("Kończę na dziś, do ósmej"));
    expect(t.hours).toEqual([8]);
    expect(t.bar().text).toBe("Cisza do 8:00, 3 sesje pracują.");
    expect([t.started(), t.told, t.spoken]).toEqual([0, [], []]);
    await t.pass(DONE);
    expect(t.closed()).toBe(1);
  });

  it("said, it is also answered out loud, and stays until the end of the sentence", async () => {
    const t = desk();
    await t.order(open);
    await t.hear("kończę na dziś");
    expect(t.hours).toEqual([7]);
    expect(t.spoken).toEqual(["Cisza do 7:00, 3 sesje pracują."]);
    await t.pass(DONE);
    expect(t.closed()).toBe(0);
    await t.said();
    await t.pass(DONE);
    expect(t.closed()).toBe(1);
  });

  it("said with right ⌘, it is no short command for the Mac", async () => {
    const t = desk();
    await t.hold("kończę na dziś");
    expect([t.hours, t.planned, t.started()]).toEqual([[7], [], 0]);
    expect(t.bar().text).toBe("Cisza do 7:00, 3 sesje pracują.");
  });

  it("works also when control of the computer is off", async () => {
    const t = await opened();
    t.mac.enabled = false;
    await t.order(say("kończę na dziś"));
    expect(t.hours).toEqual([7]);
    expect(t.bar().text).toBe("Cisza do 7:00, 3 sesje pracują.");
  });

  it("starts nothing for an hour that is not there", async () => {
    const t = await opened();
    await t.order(say("kończę na dziś, do dziesiątej"));
    expect([t.hours, t.started()]).toEqual([[], 0]);
    expect(t.bar().text).toContain("od 5:00 do 9:00");
  });

  it("\"I'm back\" ends the silence; without one Claude hears it like any other sentence", async () => {
    const day = await opened();
    await day.order(say("Wracam"));
    expect([day.hours, day.started()]).toEqual([[], 1]);
    const t = await opened();
    t.mac.night = { since: 0, until: Date.now() / 1000 + 3600 };
    await t.order(say("Wracam"));
    expect([t.hours, t.started()]).toEqual([[0], 0]);
    expect(t.bar().text).toBe("Cisza skończona.");
  });
});

describe("the bar and what stands behind it", () => {
  it("opens over the application in front and listens when the person has chosen so", async () => {
    const t = desk();
    await t.pass(5000);
    expect(t.views).toEqual([]);
    await t.order(open);
    expect(t.bar()).toMatchObject({ mode: "listening", app: "Finder" });
    expect((await opened()).bar()).toMatchObject({ mode: "idle", listening: false });
    const called = desk();
    called.mac.listens = false;
    await called.order(call);
    expect(called.bar().mode).toBe("listening");
    // The next time the keys open it, and they do what was chosen for them.
    await called.order({ type: "leave" });
    await called.order(open);
    expect(called.bar()).toMatchObject({ mode: "idle", listening: false });
  });

  it("does not wait for the name of the application in front", async () => {
    const t = desk();
    t.mac.listens = false;
    let tell = (_name: string) => {};
    t.mac.look = () => new Promise((resolve) => (tell = resolve));
    await t.order(open);
    expect(t.bar()).toMatchObject({ mode: "idle", app: "" });
    tell("Finder");
    await t.pass();
    expect(t.bar().app).toBe("Finder");
  });

  it("called out loud while it is open it listens, but not in the middle of a task", async () => {
    const t = await opened();
    await t.order(call);
    expect(t.bar().mode).toBe("listening");
    const answered = await opened();
    answered.replies.push(answer("Lista zadań na dziś."));
    await answered.order(say("co tu widać?"));
    await answered.order(open); // the keys only bring the keyboard back
    expect(answered.bar()).toMatchObject({ mode: "answer", listening: false });
    await answered.order(call);
    expect(answered.bar()).toMatchObject({ mode: "answer", listening: true });
    const working = await opened();
    await working.order(say("co tu widać?"));
    await working.order(call);
    expect(working.mic.getState().on).toBe(false);
  });

  it("a microphone that opens by itself and does not start is not worth a card", async () => {
    const broken = async () => {
      throw new Error("Mikrofon jest zajęty");
    };
    const t = await opened();
    t.mac.startMic = broken;
    await t.order(call);
    expect(t.bar().mode).toBe("idle");
    // Neither when it has worked before: the person would lose the answer.
    const answered = await opened(true);
    answered.mac.startMic = broken;
    answered.replies.push(answer("Lista zadań na dziś."));
    await answered.hear("co tu widać?");
    // Simulate the mic stopping externally so finished() has to reopen it by itself.
    answered.mic.handleState({ listening: false, held: false, owner: "live", captureId: answered.capture() });
    await answered.said();
    expect(answered.bar()).toMatchObject({ mode: "answer", listening: false });
    const asked = await opened(true);
    asked.mac.startMic = broken;
    asked.replies.push(click("Wyślij", { done: true }), answer(""));
    await asked.hear("wyślij to");
    await asked.order({ type: "answer", allow: true, always: false, frame: asked.bar().frame });
    expect(asked.bar()).toMatchObject({ mode: "done", ok: true });
  });

  it("a typed task asks, runs, folds into one line and the bar goes away", async () => {
    const t = await opened();
    // The end counts once the agent has seen the screen after the click.
    t.replies.push(click("Wyślij", { say: "Wysłane.", done: true }), answer(""));
    await t.order(say("wyślij to"));
    expect(t.bar()).toMatchObject({ mode: "consent", text: "Kliknąć „Wyślij”?", listening: false });
    await t.order({ type: "answer", allow: true, always: false, frame: t.bar().frame });
    expect(t.done).toEqual(["click Wyślij"]);
    expect(t.bar()).toMatchObject({ mode: "done", ok: true, text: "Wysłane." });
    await t.pass(3000);
    expect(t.closed()).toBe(0);
    await t.pass(1000);
    expect(t.closed()).toBe(1);
    expect(t.session.active).toBe(false);
    expect(t.spoken).toEqual([]);
    // Nothing of this task flashes the next time it opens.
    expect(t.bar()).toMatchObject({ mode: "idle", text: "" });
  });

  it("called again right after a task it is ready for the next one, over the application in front now", async () => {
    const t = await opened();
    await t.order(say("otwórz Safari"));
    expect(t.bar().mode).toBe("done");
    await t.order(open);
    expect(t.bar()).toMatchObject({ mode: "idle", app: "Safari" });
    await t.pass(10_000);
    expect(t.closed()).toBe(0);
    // It also gets rid of an error.
    t.session.stop("error");
    await t.pass();
    expect(t.bar().mode).toBe("error");
    await t.order(open);
    expect(t.bar().mode).toBe("idle");
  });

  it("keeps an answer on the screen, and the next question goes to the same agent", async () => {
    const t = await opened();
    t.replies.push(answer("Lista zadań na dziś."), answer("Stopka."));
    await t.order(say("co tu widać?"));
    expect(t.bar()).toMatchObject({ mode: "answer", text: "Lista zadań na dziś." });
    await t.pass(60_000);
    expect(t.closed()).toBe(0);
    await t.order(open); // the keys again, to write in it
    expect(t.bar().text).toBe("Lista zadań na dziś.");
    await t.order(say("a niżej?"));
    expect(t.bar().text).toBe("Stopka.");
    expect(t.started()).toBe(1);
  });

  it("answers a spoken question out loud, and keeps listening hands-free while speaking", async () => {
    const t = await opened(true);
    t.replies.push(answer("Lista zadań na dziś."), answer("Stopka."), answer("Nic."));
    await t.hear("co tu widać?");
    // Hands-free keeps the mic open even while Desk speaks so the person can interrupt or queue the next command.
    expect(t.bar()).toMatchObject({ mode: "answer", listening: true });
    await t.order({ type: "options", draw: false });
    expect(t.spoken).toEqual(["Lista zadań na dziś."]);
    await t.said();
    expect(t.bar()).toMatchObject({ mode: "answer", listening: true });
    await t.hear("a niżej?");
    expect(t.spoken).toHaveLength(2);
    // Whoever writes does not want to be spoken to, and typing closes the mic.
    await t.order(say("a z boku?"));
    expect(t.bar()).toMatchObject({ text: "Nic.", listening: false });
    expect(t.spoken).toHaveLength(2);
  });

  it("a new answer takes the place of the one it is still saying", async () => {
    const t = await opened(true);
    t.replies.push(answer("Lista zadań na dziś."), answer("Stopka."));
    await t.hear("co tu widać?");
    // Written in Ekran na żywo, to the same session.
    t.session.say("a niżej?");
    await t.pass();
    expect(t.spoken).toEqual(["Lista zadań na dziś.", "Stopka."]);
    expect(t.cut()).toBe(1);
    expect(t.bar()).toMatchObject({ text: "Stopka.", listening: true });
    await t.said();
    expect(t.bar()).toMatchObject({ text: "Stopka.", listening: true });
  });

  it("does not go away while it is still speaking, only a moment after that", async () => {
    const t = await opened();
    await t.order({ type: "speech", mode: "always" });
    // The end counts once the agent has seen the screen after the click.
    t.replies.push(click("Wyślij", { say: "Wysłane.", done: true }), answer(""));
    await t.order({ type: "options", ask: false });
    await t.order({ type: "listen", on: true });
    await t.hear("wyślij to");
    expect(t.bar()).toMatchObject({ mode: "done", text: "Wysłane." });
    await t.pass(5000);
    expect(t.closed()).toBe(0);
    await t.said();
    await t.pass(4000);
    expect(t.closed()).toBe(1);
  });

  it("defaults to speaking only when needed (consent, explicit answer, trouble), stays quiet on status/legacy replies, and honors always/muted speaker modes", async () => {
    // 1. Default ("needed"): ordinary click/open status and legacy replies without explicit answer field stay silent.
    const quiet = await opened(true);
    expect(quiet.bar().options.speech).toBe("needed");
    await quiet.hear("otwórz Safari");
    expect(quiet.done).toEqual(["open Safari"]);
    expect(quiet.spoken).toEqual([]);
    // Legacy reply without explicit `answer: true` does not guess from wording -> silent in "needed" mode.
    quiet.replies.push({ say: "Czy to jest pytanie? Gotowe.", actions: [], done: true });
    await quiet.hear("sprawdź");
    expect(quiet.spoken).toEqual([]);
    // Explicit `answer: true` IS spoken aloud.
    quiet.replies.push({ say: "Jest 16:30.", actions: [], done: true, answer: true });
    await quiet.hear("która godzina?");
    expect(quiet.spoken).toEqual(["Jest 16:30."]);
    await quiet.said();
    // Consent question IS spoken aloud.
    quiet.replies.push(click("Wyślij", { done: true }));
    await quiet.hear("wyślij to");
    expect(quiet.bar().mode).toBe("consent");
    expect(quiet.spoken.at(-1)).toBe("Kliknąć „Wyślij”?");
    // Trouble (session error) IS spoken aloud.
    quiet.session.stop("error");
    await quiet.pass();
    expect(quiet.spoken.at(-1)).toContain("błąd");

    // 2. "muted": nothing is spoken aloud (not even consent, answer, or trouble), while the consent card is still visible.
    const muted = await opened(true);
    await muted.order({ type: "speech", mode: "muted" });
    expect(muted.bar().options.speech).toBe("muted");
    muted.replies.push(click("Kup teraz", { done: true }));
    await muted.hear("kup to");
    expect(muted.bar()).toMatchObject({ mode: "consent", text: "Kliknąć „Kup teraz”?" });
    expect(muted.spoken).toEqual([]);
    muted.session.stop("error");
    await muted.pass();
    expect(muted.spoken).toEqual([]);

    // 3. "always": even ordinary status replies are spoken aloud; switching to muted hushes immediately.
    const always = await opened(true);
    await always.order({ type: "speech", mode: "always" });
    always.replies.push({ say: "Gotowe.", actions: [], done: true });
    await always.hear("zrób");
    expect(always.spoken).toEqual(["Gotowe."]);
    await always.order({ type: "speech", mode: "muted" });
    expect(always.cut()).toBe(1);
  });

  it("whoever writes, speaks, stops it or leaves is not spoken to any more", async () => {
    const speaking = async () => {
      const t = await opened(true);
      t.replies.push(answer("Lista zadań na dziś."));
      await t.hear("co tu widać?");
      expect([t.spoken.length, t.cut()]).toEqual([1, 0]);
      return t;
    };
    for (const order of [{ type: "typing" }, { type: "listen", on: true }, { type: "leave" }] satisfies BarOrder[]) {
      const t = await speaking();
      await t.order(order);
      expect(t.cut(), order.type).toBe(1);
    }
    const stopped = await speaking();
    stopped.session.stop("esc");
    await stopped.pass();
    expect(stopped.cut()).toBe(1);
    // The microphone that the person has taken instead goes off like any other.
    const t = await speaking();
    await t.order({ type: "listen", on: true });
    await t.pass(31_000);
    expect(t.mic.getState().on).toBe(false);
  });

  it("a microphone that starts only after the person has begun to write stays off", async () => {
    const t = desk();
    let ready = () => {};
    t.mac.startMic = () => new Promise((resolve) => (ready = resolve));
    await t.order(open);
    await t.order({ type: "typing" });
    ready();
    await t.pass();
    expect(t.mic.getState().on).toBe(false);
    // Nor does it start when the bar has not even got so far yet.
    const quick = desk();
    quick.host.handle(open);
    await quick.order({ type: "typing" });
    expect(quick.mic.getState().on).toBe(false);
  });

  it("goes on listening after a spoken task, and goes away after a longer silence", async () => {
    const t = await opened(true);
    await t.hear("otwórz Safari");
    expect(t.done).toEqual(["open Safari"]);
    expect(t.bar()).toMatchObject({ mode: "done", text: "Gotowe", listening: true });
    await t.pass(11_000);
    await t.partial("otwórz");
    await t.pass(11_000);
    expect(t.bar()).toMatchObject({ mode: "listening", text: "otwórz", app: "Safari" });
    await t.hear("otwórz Notatki");
    expect(t.done).toEqual(["open Safari", "open Notatki"]);
    expect(t.closed()).toBe(0);
    await t.pass(13_000);
    expect(t.closed()).toBe(1);
    expect(t.mic.getState().on).toBe(false);
  });

  it("with the microphone on demand it hears one sentence and waits for the next press", async () => {
    const t = await opened();
    t.replies.push(answer("Lista zadań na dziś."));
    await t.order({ type: "listen", on: true });
    expect(t.bar().mode).toBe("listening");
    await t.hear("co tu widać?");
    await t.said();
    expect(t.bar()).toMatchObject({ mode: "answer", listening: false });
    // Pressed again it goes off.
    await t.order({ type: "listen", on: true });
    await t.order({ type: "listen", on: false });
    expect(t.mic.getState().on).toBe(false);
  });

  it("the person can answer the question with their voice", async () => {
    const asked = async (word: string) => {
      const t = await opened(true);
      t.replies.push(click("Wyślij", { done: true }));
      await t.hear("wyślij to");
      expect(t.bar()).toMatchObject({ mode: "consent", listening: true });
      await t.hear(word);
      return t;
    };
    for (const yes of ["Tak.", "tak", "Kliknij!", "ok", "Zrób to", "tak, wpisuj, klikaj"]) {
      const t = await asked(yes);
      expect(t.done, yes).toEqual(["click Wyślij"]);
      // This one click, not every other one in the session.
      expect(t.bar().options.ask, yes).toBe(true);
    }
    for (const no of ["Nie.", "nie klikaj"]) {
      const t = await asked(no);
      expect(t.done, no).toEqual([]);
      expect(t.bar(), no).toMatchObject({ mode: "done", ok: false });
    }
    // A sentence that is neither yes nor a refusal neither clicks nor tells the model "użytkownik odrzucił":
    // the question goes away and the sentence enters the queue as a new utterance.
    for (const other of ["taksówka już czeka", "no wiesz, jutro"]) {
      const t = await asked(other);
      expect(t.done, other).toEqual([]);
      expect(t.bar().mode, other).not.toBe("consent");
      expect(t.told.join("\n"), other).not.toContain("użytkownik odrzucił");
      expect(t.told.at(-1), other).toContain(other);
    }
    expect((await asked("stop")).bar()).toMatchObject({ mode: "done", text: "Zatrzymane" });
    // Whoever writes the task can still say the answer, unless they want the microphone on demand.
    for (const listens of [true, false]) {
      const typed = desk();
      typed.mac.listens = listens;
      await typed.order(open);
      typed.replies.push(click("Wyślij", { done: true }));
      await typed.order(say("wyślij to"));
      expect(typed.bar()).toMatchObject({ mode: "consent", listening: listens });
      if (!listens) continue;
      await typed.hear("tak");
      expect(typed.done).toEqual(["click Wyślij"]);
    }
  });

  it("waits longer for an answer to its question than for a task", async () => {
    const t = await opened(true);
    t.replies.push(click("Wyślij", { done: true }));
    await t.hear("wyślij to");
    await t.pass(60_000);
    expect(t.bar()).toMatchObject({ mode: "consent", listening: true });
    await t.hear("tak");
    expect(t.done).toEqual(["click Wyślij"]);
  });

  it("told not to ask any more, with the button or out loud, it does not ask in any later task", async () => {
    for (const aloud of [true, false]) {
      const t = await opened(true);
      t.replies.push(click("Dalej"), click("Wyślij", { done: true }));
      await t.hear("wyślij to");
      if (aloud) await t.hear("tak, i nie pytaj więcej");
      else await t.order({ type: "answer", allow: true, always: true, frame: t.bar().frame });
      expect(t.done).toEqual(["click Dalej", "click Wyślij"]);
      t.session.stop();
      await t.order({ type: "leave" });
      await t.order(open);
      expect(t.bar().options.ask).toBe(false);
      t.replies.push(click("Zapisz", { done: true }));
      await t.order(say("zapisz to"));
      expect(t.done).toHaveLength(3);
    }
  });

  it("a no with something to do instead goes to the agent", async () => {
    const t = await opened(true);
    t.replies.push(click("Wyślij"));
    await t.hear("wyślij to");
    await t.hear("nie, kliknij Zapisz");
    expect(t.done).toEqual([]);
    expect(t.told[1]).toContain("użytkownik odrzucił: kliknąć lewym przyciskiem „Wyślij”");
    expect(t.told[1]).toContain("nie, kliknij Zapisz");
  });

  it("a yes to the previous question does not answer the next one", async () => {
    const t = await opened(true);
    t.replies.push(click("Dalej"), click("Kup teraz"));
    await t.hear("zamów to");
    const first = t.capture();
    await t.order({ type: "answer", allow: true, always: false, frame: t.bar().frame });
    expect(t.bar().text).toBe("Kliknąć „Kup teraz”?");
    await t.hear("tak", first);
    expect(t.done).toEqual(["click Dalej"]);
    expect(t.bar().mode).toBe("consent");
  });

  it("rejects a yes begun before consent (via partial or duration) or with unknown duration, and accepts a yes begun after consent", async () => {
    // 0. Partial "tak" started while clicking, BEFORE the next consent card appears (same open stream).
    const t0 = await opened(true);
    let releaseClick: (() => void) | null = null;
    t0.mac.run = async () => {
      await new Promise<void>((r) => (releaseClick = r));
    };
    t0.replies.push(click("Dalej"), click("Kup teraz", { done: true }));
    await t0.hear("zamów to");
    await t0.order({ type: "answer", allow: true, always: false, frame: t0.bar().frame });
    expect(t0.bar()).toMatchObject({ mode: "working", listening: true });
    // Person begins saying "tak" while "Dalej" is still clicking.
    await t0.partial("tak");
    await t0.pass(100);
    releaseClick!();
    await t0.pass(50);
    expect(t0.bar()).toMatchObject({ mode: "consent", text: "Kliknąć „Kup teraz”?" });
    // Even with a tiny durationMs, firstHeard was before consent.at -> must NOT approve.
    t0.mic.handleFinal({ text: "tak", durationMs: 20, language: null, owner: "live", captureId: t0.capture() });
    await t0.pass();
    expect(t0.done).toEqual(["click Dalej"]);
    expect(t0.bar().mode).toBe("consent");
    t0.host.dispose();

    const t = await opened(true);
    t.replies.push(click("Kup teraz", { done: true }), answer("Gotowe"));
    await t.hear("kup to");
    expect(t.bar()).toMatchObject({ mode: "consent", listening: true });
    // 1. Duration longer than time since consent (started before the question appeared).
    await t.pass(100);
    t.mic.handleFinal({ text: "tak", durationMs: 500, language: null, owner: "live", captureId: t.capture() });
    await t.pass();
    expect(t.done).toEqual([]);
    expect(t.bar().mode).toBe("consent");
    // 2. Unknown start of speech (no partial, durationMs = 0).
    t.mic.handleFinal({ text: "tak", durationMs: 0, language: null, owner: "live", captureId: t.capture() });
    await t.pass();
    expect(t.done).toEqual([]);
    expect(t.bar().mode).toBe("consent");
    // 3. Speech begun clearly AFTER the question appeared counts.
    await t.pass(500);
    await t.partial("tak");
    await t.pass(200);
    t.mic.handleFinal({ text: "tak", durationMs: 200, language: null, owner: "live", captureId: t.capture() });
    await t.pass();
    expect(t.done).toEqual(["click Kup teraz"]);
  });

  it("a correction begun before the question approves nothing and still reaches the agent", async () => {
    const t = await opened(true);
    t.replies.push(click("Kup teraz"), answer("Dobrze"));
    await t.hear("kup to");
    expect(t.bar().mode).toBe("consent");
    await t.pass(100);
    t.mic.handleFinal({ text: "nie, w Brave", durationMs: 900, language: null, owner: "live", captureId: t.capture() });
    await t.pass();
    expect(t.done).toEqual([]);
    expect(t.told.at(-1)).toContain("nie, w Brave");
  });

  it("hushes Desk speech as soon as the person starts speaking in hands-free mode, and keeps on-demand mic closed while speaking", async () => {
    const handsFree = await opened(true);
    handsFree.replies.push(answer("Bardzo długa odpowiedź do przeczytania na głos."));
    await handsFree.hear("co tu widać?");
    expect(handsFree.spoken).toHaveLength(1);
    expect(handsFree.cut()).toBe(0);
    await handsFree.partial("otwórz");
    expect(handsFree.cut()).toBe(1);

    const onDemand = await opened(false);
    onDemand.replies.push(answer("Krótka odpowiedź."));
    await onDemand.order({ type: "listen", on: true });
    await onDemand.hear("co tu widać?");
    expect(onDemand.bar()).toMatchObject({ mode: "answer", listening: false });
  });

  it("keeps hands-free mic open during work, shows the queued line, lets the person remove it, and runs a new command during consent without refusal", async () => {
    const t = await opened(true);
    // Model is thinking (no reply pushed yet): mic stays open and collects two commands.
    await t.hear("sprawdź pocztę");
    expect(t.bar()).toMatchObject({ mode: "working", listening: true });
    await t.hear("otwórz Safari");
    await t.hear("otwórz Notatki");
    expect(t.bar().queued).toBe("Czeka: „otwórz Safari” i jeszcze 1");
    await t.order({ type: "forget" });
    expect(t.bar().queued).toBe("");

    // New command said during a consent card dismisses the card without refusal and runs locally.
    const c = await opened(true);
    c.replies.push(click("Wyślij", { done: true }));
    await c.hear("wyślij to");
    expect(c.bar().mode).toBe("consent");
    await c.hear("otwórz Safari");
    expect(c.done).toEqual(["open Safari"]);
    expect(c.told.join("\n")).not.toContain("użytkownik odrzucił");
  });

  it("Stop ends the work at once, says so and the bar goes away", async () => {
    const t = await opened();
    await t.order(say("co tu widać?"));
    expect(t.bar().mode).toBe("working");
    await t.order({ type: "stop" });
    expect(t.session.active).toBe(false);
    expect(t.bar()).toMatchObject({ mode: "done", ok: false, text: "Zatrzymane" });
    await t.pass(4000);
    expect(t.closed()).toBe(1);
    // Called again before it went away, it is ready for the next task.
    const again = await opened();
    await again.order(say("co tu widać?"));
    await again.order({ type: "stop" });
    await again.order(open);
    expect(again.bar()).toMatchObject({ mode: "idle", text: "" });
  });

  it("gives the control back when the person asks it to go on", async () => {
    const t = await opened();
    await t.order(say("co tu widać?"));
    t.session.pause();
    await t.pass();
    expect(t.bar().mode).toBe("paused");
    await t.order({ type: "resume" });
    expect(t.bar().mode).toBe("working");
  });

  it("Esc Esc in another application looks the same as Stop", async () => {
    const t = await opened();
    await t.order(say("co tu widać?"));
    t.session.stop("esc");
    await t.pass();
    expect(t.bar()).toMatchObject({ mode: "done", text: "Zatrzymane" });
    // The next task keeps the bar.
    await t.order(say("co tu widać?"));
    await t.pass(10_000);
    expect(t.bar().mode).toBe("working");
    expect(t.closed()).toBe(0);
    // In a question it was listening for the answer.
    const asked = await opened(true);
    asked.replies.push(click("Wyślij"));
    await asked.hear("wyślij to");
    expect(asked.mic.getState().on).toBe(true);
    asked.session.stop("esc");
    expect(asked.mic.getState().on).toBe(false);
    // After an answer it was listening for the next task.
    const answered = await opened(true);
    answered.replies.push(answer("Lista zadań na dziś."));
    await answered.hear("co tu widać?");
    await answered.said();
    expect(answered.mic.getState().on).toBe(true);
    answered.session.stop("esc");
    expect(answered.mic.getState().on).toBe(false);
  });

  it("leaving ends everything, unless Desk is in the middle of a task", async () => {
    const t = await opened(true);
    await t.hear("co tu widać?");
    await t.order({ type: "leave" });
    expect(t.closed()).toBe(0);
    expect(t.session.active).toBe(true);
    const answered = await opened(true);
    answered.replies.push(answer("Lista zadań na dziś."));
    await answered.hear("co tu widać?");
    await answered.order({ type: "leave" });
    expect(answered.closed()).toBe(1);
    expect(answered.session.active).toBe(false);
    // The voice was cut short; that must not switch the microphone on in a closed bar.
    expect(answered.mic.getState().on).toBe(false);
    // Before any task there is only the microphone.
    const listening = await opened(true);
    await listening.order({ type: "leave" });
    expect(listening.mic.getState().on).toBe(false);
    // Closed by the person in the last seconds of a task, it does not close for the second time.
    const done = await opened();
    await done.order(say("otwórz Safari"));
    await done.order({ type: "leave" });
    await done.pass(10_000);
    expect(done.closed()).toBe(1);
  });

  it("a session that starts elsewhere after its own one is not its own", async () => {
    for (const end of [{ type: "stop" }, { type: "leave" }] satisfies BarOrder[]) {
      const t = await opened();
      t.replies.push(answer("Lista zadań na dziś."));
      await t.order(say("co tu widać?"));
      await t.order(end);
      void t.session.start({ model: "0", ask: true, takeover: false, draw: true });
      await t.order(open);
      await t.order({ type: "leave" });
      expect(t.session.active, end.type).toBe(true);
    }
  });

  it("tells what went wrong and can try the same again", async () => {
    const t = await opened();
    t.mac.run = async () => {
      throw new Error("Nie znaleziono aplikacji „Kalendarz”.");
    };
    t.replies.push({ say: "", actions: [{ type: "open", app: "Kalendarz" }] }, { say: "", actions: [{ type: "open", app: "Kalendarz" }] });
    await t.order({ type: "options", ask: false });
    await t.order(say("jutrzejsze spotkania"));
    expect(t.bar()).toMatchObject({ mode: "error", detail: "Nie znaleziono aplikacji „Kalendarz”.", yes: "Spróbuj ponownie" });
    await t.pass(10_000);
    expect(t.closed()).toBe(0);
    t.replies.push(answer("Jutro nic nie masz."));
    await t.order({ type: "retry" });
    expect(t.told[t.told.length - 1]).toContain("jutrzejsze spotkania");
    expect(t.bar()).toMatchObject({ mode: "answer", text: "Jutro nic nie masz." });
    t.session.stop("limit");
    await t.pass();
    expect(t.bar()).toMatchObject({ mode: "error", detail: "To już 200 czynności w jednej sesji, dlatego Desk się zatrzymał." });
    // An error of a session from another place, the next time it is open: that task was not its own.
    await t.order({ type: "leave" });
    void t.session.start({ model: "0", ask: true, takeover: false, draw: true });
    await t.order(open);
    t.session.stop("error");
    await t.pass();
    expect(t.bar()).toMatchObject({ mode: "error", yes: "" });
  });

  it("asks for Screen Recording first, and is ready as soon as the person gives it", async () => {
    const t = desk();
    t.mac.granted = missing(false, true);
    await t.order(open);
    expect(t.bar()).toMatchObject({ mode: "permissions", permissions: [{ id: "screen", ok: false }, { id: "accessibility", ok: true }] });
    expect(t.mic.getState().on).toBe(false);
    await t.order({ type: "permission", id: "screen" });
    expect(t.opened).toEqual(["screen"]);
    await t.pass(3000);
    expect(t.bar().mode).toBe("permissions");
    // Once a second is enough.
    expect(t.checked()).toBeLessThan(6);
    t.mac.granted = missing(true, true);
    await t.pass(1500);
    expect(t.bar().mode).toBe("idle");
    // The card is not what the person sees first the next time.
    const left = desk();
    left.mac.granted = missing(false, true);
    await left.order(open);
    await left.order({ type: "leave" });
    expect(left.bar().mode).toBe("idle");
  });

  it("asks for Accessibility when a click needs it, and tells of other failures as they are", async () => {
    const t = await opened();
    t.mac.granted = missing(true, false);
    t.mac.run = async () => {
      throw new LiveBlocked("Włącz Dostępność dla Desk.");
    };
    await t.order({ type: "options", ask: false });
    t.replies.push(click("Wyślij"));
    await t.order(say("wyślij to"));
    expect(t.bar()).toMatchObject({ mode: "permissions", text: "Desk nie może jeszcze klikać ani pisać" });
    t.mac.granted = missing(true, true);
    await t.pass(1500);
    expect(t.bar().mode).toBe("idle");
    // Nothing on the card is missing, and still macOS did not let it: then the reason stays.
    await t.order({ type: "options", ask: false });
    t.replies.push(click("Wyślij"));
    await t.order(say("wyślij to"));
    expect(t.bar()).toMatchObject({ mode: "error", detail: "Włącz Dostępność dla Desk." });
    const other = await opened();
    other.mac.granted = missing(true, false);
    other.session.start({ model: "0", ask: true, takeover: false, draw: true });
    other.session.stop("error");
    await other.pass();
    // The bar has started nothing itself, so it has nothing to try again.
    expect(other.bar()).toMatchObject({ mode: "error", detail: "Sesja przerwała się przez błąd.", yes: "" });
  });

  it("tells when control of the computer is switched off, and opens the Options with it", async () => {
    const t = desk();
    t.mac.enabled = false;
    await t.order(open);
    expect(t.bar().mode).toBe("off");
    expect(t.mic.getState().on).toBe(false);
    t.mac.enabled = true;
    t.host.refresh();
    expect(t.bar().mode).toBe("idle");
    t.mac.enabled = false;
    await t.order(say("co tu widać?"));
    expect(t.bar().mode).toBe("off");
    expect(t.started()).toBe(0);
    await t.order({ type: "settings", tab: "browser" });
    expect(t.opened).toEqual(["browser"]);
    expect(t.closed()).toBe(1);
  });

  it("shows a session that runs already and leaves it alone when it goes away", async () => {
    const t = desk();
    void t.session.start({ model: "0", ask: true, takeover: false, draw: true });
    t.mic.open(() => {}, () => {});
    t.replies.push(answer("Lista zadań na dziś."));
    t.session.say("co tu widać?");
    await t.pass();
    await t.order(open);
    // That answer was given before, in another place.
    expect(t.bar().mode).toBe("listening");
    await t.order({ type: "leave" });
    expect(t.closed()).toBe(1);
    expect(t.session.active).toBe(true);
    expect(t.mic.getState().on).toBe(true);
  });

  it("a session that runs already keeps its own microphone, and the bar only mutes it there", async () => {
    const t = desk();
    const words: string[] = [];
    void t.session.start({ model: "0", ask: true, takeover: false, draw: true });
    t.mic.open((text) => words.push(text), () => {});
    await t.order(open);
    await t.order({ type: "listen", on: false });
    expect(t.mac.muted).toBe(true);
    expect(t.bar().listening).toBe(false);
    await t.order(call);
    await t.order({ type: "listen", on: true });
    expect(t.mac.muted).toBe(false);
    await t.order({ type: "typing" });
    await t.order(say("co tu widać?"));
    expect(t.bar().mode).toBe("working");
    await t.pass(60_000);
    expect(t.mic.getState().on).toBe(true);
    await t.hear("a niżej?");
    expect(words).toEqual(["a niżej?"]);
  });

  it("still takes orders when Desk's window has started again under an open bar", async () => {
    const t = desk();
    await t.order(say("co tu widać?"));
    expect(t.bar().mode).toBe("working");
    const idle = desk();
    await idle.order({ type: "leave" });
    expect(idle.closed()).toBe(1);
  });

  it("\"do not ask\" from its menu holds until the person switches it back", async () => {
    const t = await opened();
    await t.order({ type: "options", ask: false });
    expect(t.bar().options.ask).toBe(false);
    // The end counts once the agent has seen the screen after the click: a task said before that waits for it.
    t.replies.push(click("Wyślij", { done: true }), answer(""));
    await t.order({ type: "leave" });
    await t.order(open);
    await t.order(say("wyślij to"));
    expect(t.done).toEqual(["click Wyślij"]);
    await t.order({ type: "options", ask: true });
    expect(t.bar().options.ask).toBe(true);
    t.replies.push(click("Usuń", { done: true }));
    await t.order(say("usuń to"));
    expect(t.bar().mode).toBe("consent");
  });

  it("nothing stays in it when Desk locks", async () => {
    const t = await opened(true);
    t.replies.push(answer("Numer konta: 12 3456."));
    await t.hear("jaki to numer?");
    t.host.lock();
    await t.pass();
    expect(t.bar()).toMatchObject({ mode: "idle", text: "", listening: false });
    expect(t.session.active).toBe(false);
    expect(t.mic.getState().on).toBe(false);
  });

  it("without a working microphone it still takes a written task, and tells why when the person wants to speak", async () => {
    const t = desk();
    t.mac.startMic = async () => {
      throw new Error("Najpierw pobierz model mowy");
    };
    await t.order(open);
    expect(t.bar().mode).toBe("idle");
    await t.order({ type: "listen", on: true });
    expect(t.bar()).toMatchObject({ mode: "error", detail: "Najpierw pobierz model mowy" });
    await t.order({ type: "retry" });
    expect(t.bar().mode).toBe("error");
    t.mac.startMic = async () => {};
    await t.order({ type: "retry" });
    expect(t.bar().mode).toBe("listening");
  });

  it("tells when a microphone that has been listening breaks", async () => {
    const t = await opened(true);
    t.mic.handleError({ message: "Brak połączenia", owner: "live", captureId: t.capture() });
    await t.pass();
    expect(t.bar()).toMatchObject({ mode: "error", detail: "Brak połączenia" });
  });

  it("does not leave the microphone on when nobody speaks", async () => {
    const t = await opened(true);
    await t.pass(29_000);
    expect(t.bar().mode).toBe("listening");
    await t.pass(2000);
    expect(t.mic.getState().on).toBe(false);
    expect(t.bar().mode).toBe("idle");
    expect(t.closed()).toBe(0);
    // The answer stays to be read, only the microphone goes off.
    const answered = await opened(true);
    answered.replies.push(answer("Lista zadań na dziś."));
    await answered.hear("co tu widać?");
    await answered.said();
    await answered.pass(31_000);
    expect(answered.bar()).toMatchObject({ mode: "answer", listening: false });
  });

  it("a long sentence that shows no words on the way is not lost with it", async () => {
    const t = await opened(true);
    await t.pass(31_000);
    await t.hear("znajdź fakturę z listopada i wyślij ją do księgowości");
    expect(t.told).toHaveLength(1);
    expect(t.bar().mode).toBe("working");
  });

  it("noise without a single word is no task and no answer", async () => {
    const t = await opened(true);
    await t.hear("…");
    expect(t.told).toEqual([]);
    expect(t.bar().mode).toBe("listening");
    t.replies.push(click("Wyślij"));
    await t.hear("wyślij to");
    await t.hear("?");
    expect(t.bar().mode).toBe("consent");
    // Nor is a "tak" to a question that the person cannot see.
    t.mac.enabled = false;
    t.host.refresh();
    await t.hear("tak");
    expect(t.done).toEqual([]);
  });

  it("does not listen behind the card with permissions", async () => {
    const t = await opened(true);
    await t.hear("otwórz Safari");
    expect(t.bar()).toMatchObject({ mode: "done", listening: true });
    t.mac.granted = missing(false, true);
    await t.order(open);
    expect(t.bar().mode).toBe("permissions");
    expect(t.mic.getState().on).toBe(false);
  });

  it("muted in Ekran na żywo it does not listen here either, until the person presses the microphone", async () => {
    const t = await opened(true);
    t.replies.push(answer("Lista zadań na dziś."), answer("Stopka."));
    await t.hear("co tu widać?");
    await t.said();
    t.mac.muted = true;
    t.host.refresh();
    expect(t.mic.getState().on).toBe(false);
    await t.order(call);
    expect(t.mic.getState().on).toBe(false);
    await t.order({ type: "listen", on: true });
    expect(t.mac.muted).toBe(false);
    expect(t.bar().listening).toBe(true);
    // Muted for that session only: the next one is another matter.
    t.mac.muted = true;
    await t.order({ type: "leave" });
    await t.order(open);
    expect(t.bar()).toMatchObject({ mode: "listening", listening: true });
  });

  it("a session that starts elsewhere takes the place of what the bar was showing", async () => {
    const t = await opened();
    await t.order(say("co tu widać?"));
    t.session.stop("error");
    await t.pass();
    expect(t.bar()).toMatchObject({ mode: "error", yes: "Spróbuj ponownie" });
    void t.session.start({ model: "0", ask: true, takeover: false, draw: true });
    await t.pass();
    expect(t.bar()).toMatchObject({ mode: "idle", text: "" });
    // That session has its own person: what the bar was asked for before is not to be tried again.
    t.session.stop("error");
    await t.pass();
    expect(t.bar()).toMatchObject({ mode: "error", yes: "" });
  });

  it("what the microphone has heard does not count once the person starts to write", async () => {
    const t = await opened(true);
    await t.partial("usuń wszystko");
    await t.order({ type: "typing" });
    expect(t.bar()).toMatchObject({ mode: "idle", text: "" });
    await t.hear("usuń wszystko");
    expect(t.told).toEqual([]);
    // Pressing the microphone instead means "I have said it all".
    await t.order({ type: "listen", on: true });
    await t.partial("co tu widać");
    await t.order({ type: "listen", on: false });
    await t.hear("co tu widać?");
    expect(t.told).toHaveLength(1);
    expect(t.mic.getState().on).toBe(false);
  });

  it("does nothing more once another one has taken its place", async () => {
    const t = await opened();
    await t.order(say("otwórz Safari"));
    const count = t.views.length;
    t.host.dispose();
    t.session.say("co tu widać?");
    await t.pass(10_000);
    expect(t.views).toHaveLength(count);
    expect(t.closed()).toBe(0);
  });

  it("\"stop\" said to a bar that does nothing sends it away", async () => {
    const t = await opened(true);
    await t.hear("anuluj");
    expect(t.closed()).toBe(1);
    expect(t.told).toEqual([]);
  });

  it("sends the page a change only", async () => {
    const t = await opened();
    const count = t.views.length;
    await t.order({ type: "options" });
    t.host.refresh();
    expect(t.views).toHaveLength(count);
  });
});

describe("what Desk draws on the screen", () => {
  const label = (text: string) => ({ say: "Tędy.", actions: [{ type: "label", x: 100, y: 50, text }], done: true });
  const placed = (text: string) => ({ area: { x: 0, y: 0, width: 1000, height: 500 }, labels: [{ x: 100, y: 50, text }], target: null });

  it("the agent's labels stay with its answer, and go away with the next task or the bar", async () => {
    const t = await opened();
    t.replies.push(label("Załącznik"));
    await t.order(say("gdzie dodam plik?"));
    expect(t.bar()).toMatchObject({ mode: "answer", text: "Tędy." });
    expect(t.marks()).toEqual(placed("Załącznik"));
    await t.order(say("a gdzie wyślę?"));
    expect(t.bar().mode).toBe("working");
    expect(t.marks()).toBeNull();
    const left = await opened();
    left.replies.push(label("Załącznik"));
    await left.order(say("gdzie dodam plik?"));
    await left.order({ type: "leave" });
    expect(left.marks()).toBeNull();
  });

  it("the place of a click is on the screen exactly as long as the question about it", async () => {
    const t = await opened();
    t.replies.push({ say: "", actions: [{ type: "click", x: 900, y: 40, why: "Wyślij" }] });
    await t.order(say("wyślij to"));
    expect(t.bar().mode).toBe("consent");
    expect(t.marks()).toMatchObject({ target: { x: 900, y: 40 }, labels: [] });
    await t.order({ type: "answer", allow: true, always: false, frame: t.bar().frame });
    expect(t.done).toEqual(["click Wyślij"]);
    expect(t.marks()).toBeNull();
  });

  it("a session from another place is drawn only while the bar is open, and what it said before is not", async () => {
    const t = desk();
    void t.session.start({ model: "0", ask: true, takeover: false, draw: true });
    t.replies.push(label("Załącznik"), label("Wyślij"));
    t.session.say("gdzie dodam plik?");
    await t.pass();
    expect(t.marks()).toBeNull();
    await t.order(open);
    expect(t.marks()).toBeNull();
    t.session.say("a gdzie wyślę?");
    await t.pass();
    expect(t.marks()).toEqual(placed("Wyślij"));
    await t.order({ type: "leave" });
    expect(t.marks()).toBeNull();
    expect(t.session.active).toBe(true);
  });

  it("nothing is left on the screen when Desk locks or its window starts again", async () => {
    const t = await opened();
    // The window before this one may have left something.
    expect(t.drawn).toEqual([null]);
    t.replies.push(label("Załącznik"));
    await t.order(say("gdzie dodam plik?"));
    t.host.refresh();
    expect(t.drawn).toEqual([null, placed("Załącznik")]);
    t.host.lock();
    expect(t.marks()).toBeNull();
  });
});

describe("a short command said with right ⌘ held", () => {
  it("is done without an agent, armed only for that moment, and the bar goes away", async () => {
    const t = desk();
    t.mac.report = async () => ({ state: "done", text: "Głośność 30" });
    t.host.quickKey("down");
    await t.pass();
    expect(t.bar()).toMatchObject({ mode: "quick", text: "Słucham", corner: "Szybkie polecenie", app: "Finder" });
    expect(t.appeared()).toBe(1);
    t.host.quickKey("cancel");
    await t.pass();

    await t.hold("Głośność trzydzieści.");
    expect(t.planned).toEqual([{ kind: "volume", level: 30 }]);
    expect(t.ran).toEqual([1]);
    expect(t.guards).toEqual(["working", "off"]);
    expect(t.bar()).toMatchObject({ mode: "done", ok: true, text: "Głośność 30" });
    expect(t.started()).toBe(0);
    await t.pass(3300);
    expect(t.closed()).toBeGreaterThan(0);
  });

  it("does nothing when another key joins it", async () => {
    const t = desk();
    t.host.quickKey("down");
    await t.pass();
    t.host.quickKey("cancel");
    await t.pass();
    expect(t.mic.getState().on).toBe(false);
    expect(t.planned).toEqual([]);
    expect(t.closed()).toBe(1);
  });

  it("guesses nothing: the closest command or Claude, and only after a click", async () => {
    const t = desk();
    await t.hold("głośno trzydzieści");
    expect(t.planned).toEqual([]);
    expect(t.bar()).toMatchObject({
      mode: "notice", text: "Nie rozumiem „głośno trzydzieści”", detail: "Nic się nie zmieniło. Chodziło o to?",
      yes: "Głośność 30", no: "Zapytaj Claude",
    });
    await t.pass(60_000);
    expect(t.bar().mode).toBe("notice");
    await t.order({ type: "quick", pick: "suggest" });
    expect(t.planned).toEqual([{ kind: "volume", level: 30 }]);

    await t.hold("napisz do nich, że się spóźnię");
    expect(t.bar()).toMatchObject({ mode: "notice", yes: "", no: "Zapytaj Claude" });
    await t.order({ type: "quick", pick: "claude" });
    expect(t.started()).toBe(1);
    expect(t.told.join()).toContain("napisz do nich, że się spóźnię");
    expect(t.bar()).toMatchObject({ mode: "working", text: "Przekazuję Claude" });
  });

  it("asks before a risky press, and does it only on a yes to that question", async () => {
    const t = desk();
    t.mac.plan = async () => found({ asks: "click", risk: "send" });
    await t.hold("kliknij wyślij");
    expect(t.bar()).toMatchObject({ mode: "consent", text: "Kliknąć „Wyślij”?", once: true, frame: "quick:1", yes: "Kliknij", no: "Nie klikaj" });
    expect(t.marks()).toEqual({ area: { x: 100, y: 100, width: 600, height: 400 }, labels: [], target: { x: 300, y: 200 } });
    await t.order({ type: "answer", allow: true, always: false, frame: "quick:0" });
    expect(t.ran).toEqual([]);
    await t.order({ type: "answer", allow: false, always: false, frame: "quick:1" });
    expect(t.bar()).toMatchObject({ mode: "done", ok: false, text: "Nie klikam" });
    expect(t.ran).toEqual([]);

    await t.hold("kliknij wyślij");
    await t.order({ type: "answer", allow: true, always: false, frame: "quick:1" });
    expect(t.ran).toEqual([1]);
    expect(t.marks()).toBeNull();
  });

  it("takes the yes said with the key held, and nothing else for it", async () => {
    const t = desk();
    t.mac.plan = async () => found({ asks: "click", risk: "delete", label: "Usuń" });
    await t.hold("kliknij usuń");
    await t.hold("");
    expect(t.bar().mode).toBe("consent");
    await t.hold("kliknij");
    expect(t.ran).toEqual([1]);
  });

  it("does at once what was heard before the key is let go, however long it was still held", async () => {
    const t = desk();
    t.host.quickKey("down");
    await t.pass();
    // The silence has ended the sentence while the key is down: nothing is done yet.
    await t.hear("Ciszej.");
    await t.pass(2000);
    expect(t.planned).toEqual([]);
    t.host.quickKey("up");
    // There is nothing more to hear, and the core says so with an empty sentence.
    await t.hear("");
    expect(t.planned).toEqual([{ kind: "volume", step: -10 }]);
  });

  it("goes away at once when nothing was said", async () => {
    const t = desk();
    await t.hold("");
    expect(t.closed()).toBe(1);
  });

  it("says that it recognizes, and in the end that the speech model is not ready, instead of listening for ever", async () => {
    const t = desk();
    t.host.quickKey("down");
    await t.pass();
    expect(t.bar()).toMatchObject({ mode: "quick", text: "Słucham" });
    t.host.quickKey("up");
    await t.pass();
    expect(t.bar()).toMatchObject({ mode: "quick", text: "Rozpoznaję mowę" });
    await t.pass(30_000);
    expect(t.bar()).toMatchObject({ mode: "notice", text: "Rozpoznawanie mowy jeszcze się wczytuje" });
    expect(t.planned).toEqual([]);
  });

  it("runs a misheard harmless command, and only offers the one that is a word of its own", async () => {
    const t = desk();
    await t.hold("Тишей.");
    expect(t.planned).toEqual([{ kind: "volume", step: -10 }]);
    await t.hold("Przecież.");
    expect(t.planned).toHaveLength(1);
    expect(t.bar()).toMatchObject({ mode: "notice", text: "Nie rozumiem „Przecież”", yes: "Ciszej" });
  });

  it("takes no mishearing for a yes to a risky press", async () => {
    for (const risk of ["send", "buy", "delete"] as const) {
      const t = desk();
      t.mac.plan = async () => found({ asks: "click", risk });
      await t.hold("kliknij wyślij");
      for (const heard of [
        "Так, кликни.", "кликни", "klikni", "Тишей.", "Przecież.", "Щтіж.", "Wyć.", "Ведь вдо.", "Вдо.", "Идь в до.", "Zjet na du.",
        "Przewin na sam duchu.", "Przewień w dół.", "Покаж номеры.", "tag", "ta", "jak", "taki",
        // "Nie klikaj" with "nie" lost or misheard.
        "klikaj", "Klikaj.", "mnie klikaj", "Mnie, kliknij", "nic klikaj", "no klikaj", "rób", "mnie dobrze", "Ні кликай",
      ]) {
        await t.hold(heard);
        expect(t.ran, `${risk}: ${heard}`).toEqual([]);
        expect(t.bar().mode, `${risk}: ${heard}`).toBe("consent");
      }
      expect(t.planned).toHaveLength(1);
      await t.hold("Не кликай.");
      expect(t.bar()).toMatchObject({ mode: "done", ok: false, text: "Nie klikam" });
      // "Na dół", heard as something that begins with "nie": the question goes away and nothing is pressed.
      await t.hold("kliknij wyślij");
      await t.hold("Не ду.");
      expect(t.bar().mode).toBe("notice");
      expect(t.ran).toEqual([]);
    }
  });

  it("still takes a plain yes, also in Cyrillic", async () => {
    for (const yes of ["Так", "tak", "Tak, klikaj.", "kliknij"]) {
      const t = desk();
      t.mac.plan = async () => found({ asks: "click", risk: "send" });
      await t.hold("kliknij wyślij");
      await t.hold(yes);
      expect(t.ran, yes).toEqual([1]);
    }
  });

  it("asks about a risky press also when its misheard command was offered and chosen", async () => {
    const t = desk();
    t.mac.plan = async () => found({ asks: "click", risk: "send" });
    await t.hold("klikni wyślij");
    expect(t.planned).toEqual([]);
    expect(t.bar()).toMatchObject({ mode: "notice", yes: "Kliknij wyślij" });
    await t.order({ type: "quick", pick: "suggest" });
    expect(t.bar().mode).toBe("consent");
    expect(t.ran).toEqual([]);
  });

  it("types nothing into a password field and says so", async () => {
    const t = desk();
    t.mac.plan = async () => ({ refused: "To pole hasła. Desk nic w nim nie wpisuje." });
    await t.hold("wpisz abc");
    expect(t.bar()).toMatchObject({ mode: "notice", text: "Haseł nie wpisuję", detail: "To pole hasła. Wpisz je z klawiatury.", yes: "", no: "" });
    expect(t.ran).toEqual([]);
  });

  it("does nothing while control of the computer is off, and leaves a running task alone", async () => {
    const t = desk();
    t.mac.enabled = false;
    t.host.quickKey("down");
    await t.pass();
    expect(t.bar().mode).toBe("off");
    expect(t.mic.getState().on).toBe(false);

    const busyOne = await opened();
    await busyOne.order(say("wyślij"));
    expect(busyOne.bar().mode).toBe("working");
    busyOne.host.quickKey("down");
    await busyOne.pass();
    expect(busyOne.bar().mode).toBe("working");
    expect(busyOne.appeared()).toBe(0);
  });

  it("puts numbers on the window and presses the one that is said", async () => {
    const t = desk();
    await t.hold("pokaż numery");
    expect(t.bar()).toMatchObject({ mode: "numbers", app: "Notatki", text: "Przytrzymaj prawy ⌘ i powiedz numer" });
    expect(t.marks()?.labels).toContainEqual({ x: 40, y: 30, text: "5", kind: "number" });
    expect(t.guards).toEqual(["listening"]);
    // Silence, a wrong number and a sentence leave the numbers where they are.
    await t.hold("");
    await t.hold("dziewięć");
    await t.hold("no i co teraz");
    expect(t.picked).toEqual([]);
    expect(t.marks()?.labels).toHaveLength(3);

    t.mac.report = () => new Promise(() => {});
    await t.hold("pięć");
    expect(t.picked).toEqual([5]);
    expect(t.ran).toEqual([9]);
    expect(t.bar()).toMatchObject({ mode: "working", text: "Klikam „Nowa notatka”" });
    expect(t.marks()?.labels).toEqual([{ x: 40, y: 30, text: "5", kind: "chosen" }, { x: 50, y: 40, text: "", kind: "pointer" }]);
  });

  it("cuts a window with very many buttons into six parts first", async () => {
    const t = desk();
    t.mac.numbers = async (_id, part) => numbered(part ? { labels: [{ n: 1, x: 620, y: 20 }] } : { parts: true, labels: [{ n: 3, x: 750, y: 150 }] });
    await t.hold("pokaż numery");
    expect(t.bar().text).toBe("Dużo przycisków. Powiedz numer części");
    expect(t.marks()?.labels).toEqual([{ x: 750, y: 150, text: "3", kind: "part" }]);
    await t.hold("trzy");
    expect(t.bar().text).toBe("Część 3. Powiedz numer");
    expect(t.marks()?.labels).toEqual([{ x: 750, y: 150, text: "", kind: "frame" }, { x: 620, y: 20, text: "1", kind: "number" }]);
    await t.hold("jeden");
    expect(t.picked).toEqual([1]);
  });

  it("takes the numbers away when the window changes or the stop keys are pressed twice", async () => {
    const t = desk();
    await t.hold("pokaż numery");
    await t.pass(1500);
    expect(t.marks()).not.toBeNull();
    t.mac.window = "Safari 8";
    await t.pass(800);
    expect(t.marks()).toBeNull();
    expect(t.guards.at(-1)).toBe("off");

    await t.hold("pokaż numery");
    expect(t.marks()).not.toBeNull();
    t.host.escape();
    await t.pass();
    expect(t.marks()).toBeNull();
  });

  it("presses nothing with \"Tylko podgląd\", and only marks the place", async () => {
    const t = desk();
    t.mac.preview = true;
    await t.hold("pokaż numery");
    await t.hold("pięć");
    expect(t.picked).toEqual([5]);
    expect(t.ran).toEqual([]);
    expect(t.bar()).toMatchObject({ mode: "notice", text: "Tylko podgląd: nic nie zmieniam" });
    expect(t.marks()?.target).not.toBeNull();
  });

  it("lets nothing that was heard before answer a question, when the key was not taken", async () => {
    const t = desk();
    t.mac.plan = async () => found({ label: "Wyślij", asks: "click", risk: "send" });
    await t.hold("kliknij wyślij");
    expect(t.bar().mode).toBe("consent");
    // Released without a press that counted: nothing is said, so nothing is answered.
    t.host.quickKey("up");
    await t.pass();
    expect(t.ran).toEqual([]);
    expect(t.bar().mode).toBe("consent");
  });

  it("drops a question when control of the screen is switched off", async () => {
    const t = desk();
    t.mac.plan = async () => found({ label: "Wyślij", asks: "click", risk: "send" });
    await t.hold("kliknij wyślij");
    t.mac.enabled = false;
    t.host.refresh();
    await t.pass();
    expect(t.bar()?.mode).not.toBe("consent");
    expect(t.ran).toEqual([]);
  });

  it("asks again when the core says a yes no longer holds, and presses only on the new one", async () => {
    const t = desk();
    t.mac.plan = async () => found({ label: "OK", asks: "click", risk: "delete" });
    t.mac.report = async () => ({ state: "ask", text: "", plan: found({ id: 8, label: "OK", asks: "click", risk: "delete", window: "Usunąć wszystko?" }) });
    await t.hold("kliknij OK");
    const first = t.bar().frame;
    await t.order({ type: "answer", allow: true, always: false, frame: first });
    expect(t.bar()).toMatchObject({ mode: "consent" });
    expect(t.bar().detail).toContain("Coś się zmieniło, więc pytam jeszcze raz.");
    expect(t.bar().detail).toContain("Usunąć wszystko?");

    // The yes that was given to the first question says nothing about the second.
    t.mac.report = async () => ({ state: "done", text: "Gotowe" });
    await t.order({ type: "answer", allow: true, always: false, frame: first });
    expect(t.ran).toHaveLength(1);
    await t.order({ type: "answer", allow: true, always: false, frame: t.bar().frame });
    expect(t.ran).toEqual([t.ran[0], 8]);
  });

  it("says when there is nothing to number", async () => {
    const t = desk();
    t.mac.numbers = async () => ({ none: true, app: "Gra" });
    await t.hold("pokaż numery");
    expect(t.bar()).toMatchObject({ mode: "notice", text: "Nie widzę tu przycisków", yes: "", no: "Zapytaj Claude" });
  });

  it("stops on the stop button while it is being done", async () => {
    const t = desk();
    t.mac.report = () => new Promise(() => {});
    await t.hold("przewiń w dół");
    expect(t.bar().mode).toBe("working");
    await t.order({ type: "stop" });
    expect(t.bar()).toMatchObject({ mode: "done", ok: false, text: "Zatrzymane" });
    expect(t.guards.at(-1)).toBe("off");
  });
});

describe("held Fn / global dictation in the system bar", () => {
  it("appears without stealing focus even when computer control is off, updates live text, and closes cleanly", async () => {
    const t = desk();
    t.mac.enabled = false;
    t.host.setHold(holdState("dictate", "Fn", { phase: "listening" }));
    await t.pass();
    expect(t.appeared()).toBe(1);
    expect(t.bar()).toMatchObject({
      mode: "dictate", app: "Finder", dictate: { state: "listen", title: "Słucham", target: "do: Finder" },
    });

    t.host.setHold(holdState("dictate", "Fn", { phase: "listening", heard: "hej wszystkim" }));
    await t.pass();
    expect(t.appeared()).toBe(1);
    expect(t.bar()).toMatchObject({ mode: "dictate", dictate: { heard: "hej wszystkim" } });

    t.host.setHold(holdState("dictate", "Fn", { phase: "recognizing", heard: "hej wszystkim" }));
    await t.pass();
    expect(t.bar()).toMatchObject({ mode: "dictate", dictate: { state: "work", heard: "hej wszystkim" } });

    // Stays open while recognizing (no idle timer closes it prematurely).
    await t.pass(10_000);
    expect(t.closed()).toBe(0);

    t.host.setHold(null);
    await t.pass();
    expect(t.closed()).toBe(1);
  });

  it("does not hijack or close a bar the person already opened", async () => {
    const t = await opened();
    expect(t.bar().mode).toBe("idle");
    t.host.setHold(holdState("dictate", "Fn", { phase: "listening", heard: "w polu paska" }));
    await t.pass();
    expect(t.appeared()).toBe(0);
    expect(t.bar().mode).toBe("idle");
    t.host.setHold(null);
    await t.pass();
    expect(t.closed()).toBe(0);
    expect(t.bar().mode).toBe("idle");
  });
});
