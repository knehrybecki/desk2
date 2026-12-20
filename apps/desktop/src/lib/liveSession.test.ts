import { describe, expect, it } from "vitest";
import type { ScreenCapture } from "@desk2/protocol";
import { LiveSession, type LiveDeps, type LiveOptions } from "./liveSession";
import type { LiveAction, LiveHistoryEntry } from "./screenLive";

const shot: ScreenCapture = { path: "/tmp/live-1.png", width: 1000, height: 500, screenWidth: 2000, screenHeight: 1000, pngBase64: "" };
const opts: LiveOptions = { model: "Claude", ask: true, takeover: true, draw: true };
const click = (x = 100, y = 100, why = "OK") => ({ type: "click", x, y, why });
const reply = (actions: unknown[], done = false, say = "Robię to") => JSON.stringify({ say, actions, done });
const tick = () => new Promise<void>((r) => setTimeout(r, 0));
async function until(cond: () => boolean) {
  for (let i = 0; i < 200 && !cond(); i++) await tick();
  expect(cond()).toBe(true);
}

function setup(replies: string[], extra: Partial<LiveDeps> = {}) {
  const executed: LiveAction[] = [];
  const prompts: string[] = [];
  const saved: LiveHistoryEntry[] = [];
  const calls = { guard: [] as boolean[], interrupt: 0 };
  let clock = 1000;
  let pos = { x: 10, y: 10, keyIdleSecs: 100 };
  const deps: LiveDeps = {
    capture: async () => shot,
    exec: async (a) => void executed.push(a),
    activity: async () => pos,
    ask: async (prompt) => {
      prompts.push(prompt);
      const next = replies.shift();
      if (next === undefined) return new Promise<string>(() => {});
      return next;
    },
    interrupt: () => void calls.interrupt++,
    guard: async (on) => void calls.guard.push(on),
    every: () => () => {},
    now: () => (clock += 10),
    settle: async () => {},
    save: (e) => void saved.push(e),
    ...extra,
  };
  const session = new LiveSession(deps);
  return { session, executed, prompts, saved, calls, move: (p: typeof pos) => (pos = p) };
}

describe("LiveSession", () => {
  it("waits for the person, asks with the screenshot, then runs the actions", async () => {
    const t = setup([reply([click()]), reply([], true, "Gotowe")]);
    await t.session.start({ ...opts, ask: false });
    await tick();
    expect(t.prompts).toHaveLength(0);
    t.session.say("kliknij OK");
    await until(() => t.prompts.length === 2);
    expect(t.prompts[0]).toContain("Użytkownik: kliknij OK");
    expect(t.prompts[0]).toContain('"say"'); // the protocol rides with the first message
    expect(t.prompts[1]).toContain("kliknięto (100, 100)");
    expect(t.prompts[1]).not.toContain('"say"');
    expect(t.executed).toEqual([{ type: "click", x: 100, y: 100, button: "left", double: false, why: "OK" }]);
    expect(t.calls.guard).toEqual([true]);
    t.session.stop("user");
  });

  it("shows the consent card, runs on Zezwól and tells the agent on Odrzuć", async () => {
    const t = setup([reply([click(10, 10, "Uruchom migrację")]), reply([click(20, 20, "Drugi")]), reply([], true)]);
    await t.session.start(opts);
    t.session.say("puść migrację");
    await until(() => t.session.getState().consent !== null);
    expect(t.session.getState().consent?.text).toBe("kliknąć lewym przyciskiem „Uruchom migrację” w punkcie 10, 10");
    // The target is marked on the screenshot (percent of it) while the card is shown.
    expect(t.session.getState().cursor).toEqual({ x: 1, y: 2 });
    expect(t.executed).toHaveLength(0);
    t.session.allow();
    await until(() => t.session.getState().consent !== null && t.executed.length === 1);
    t.session.deny();
    await until(() => t.prompts.length === 3);
    expect(t.executed).toHaveLength(1);
    expect(t.prompts[2]).toContain("użytkownik odrzucił: kliknąć lewym przyciskiem „Drugi” w punkcie 20, 20");
    t.session.stop();
  });

  it("'Zawsze w tej sesji' stops the questions", async () => {
    const t = setup([reply([click(1, 1)]), reply([click(2, 2)]), reply([click(3, 3)], true)]);
    await t.session.start(opts);
    t.session.say("klikaj");
    await until(() => t.session.getState().consent !== null);
    t.session.allow(true);
    await until(() => t.executed.length === 3);
    t.session.stop();
  });

  it("Stop executes nothing more, interrupts the chat and saves the session", async () => {
    const t = setup([reply([click(), click(2, 2)])]);
    await t.session.start(opts);
    t.session.say("zrób");
    await until(() => t.session.getState().consent !== null);
    t.session.stop("esc");
    await tick();
    await tick();
    expect(t.executed).toHaveLength(0);
    expect(t.calls.interrupt).toBe(1);
    expect(t.calls.guard).toEqual([true, false]);
    expect(t.session.getState()).toMatchObject({ phase: "idle", stopReason: "esc" });
    expect(t.saved).toHaveLength(1);
    expect(t.saved[0]).toMatchObject({ title: "zrób", model: "Claude", steps: 1, actions: 0 });
    t.session.allow(); // a late click on the card does nothing
    await tick();
    expect(t.executed).toHaveLength(0);
  });

  it("pauses when the person moves the mouse and resumes with a fresh look", async () => {
    // Reads: before action 1, after action 1 (where the agent left it), then the person has moved it.
    const reads = [{ x: 10, y: 10, keyIdleSecs: 100 }, { x: 10, y: 10, keyIdleSecs: 100 }, { x: 400, y: 400, keyIdleSecs: 100 }];
    let n = 0;
    const t = setup([reply([click(5, 5), click(6, 6)]), reply([], true)], {
      activity: async () => reads[Math.min(n++, reads.length - 1)],
    });
    await t.session.start({ ...opts, ask: false });
    t.session.say("klikaj");
    await until(() => t.session.getState().phase === "paused");
    expect(t.executed).toHaveLength(1);
    await tick();
    expect(t.executed).toHaveLength(1);
    t.session.resume();
    await until(() => t.prompts.length === 2);
    expect(t.prompts[1]).toContain("przejął sterowanie");
    expect(t.executed).toHaveLength(1);
    t.session.stop();
  });

  it("does not pause for takeover when the option is off", async () => {
    const t = setup([reply([click()])]);
    await t.session.start({ ...opts, takeover: false, ask: false });
    t.session.say("x");
    await until(() => t.executed.length === 1);
    t.move({ x: 900, y: 900, keyIdleSecs: 0 });
    expect(await t.session.checkTakeover()).toBe(false);
    t.session.stop();
  });

  it("refuses bad replies: any invalid action rejects the whole sequence, non-JSON is retried then fails (D19)", async () => {
    const t = setup([reply([{ type: "click", x: 5000, y: 1 }, { type: "type", text: "example" }]), reply([], true)]);
    await t.session.start({ ...optNoTakeover(), ask: false });
    t.session.say("x");
    await until(() => t.prompts.length === 2);
    expect(t.executed).toEqual([]);
    expect(t.prompts[1]).toContain("odrzucono: click: point 5000,1 is outside");
    t.session.stop();

    const bad = setup(["nie JSON", "nadal nie", "znowu nie", "i jeszcze raz"]);
    await bad.session.start(opts);
    bad.session.say("x");
    await until(() => bad.session.getState().phase === "idle");
    expect(bad.session.getState().stopReason).toBe("error");
    expect(bad.session.getState().error).toMatch(/JSON/);
    expect(bad.executed).toHaveLength(0);
  });

  it("draws labels without consent and skips them when drawing is off", async () => {
    const label = { type: "label", x: 500, y: 250, text: "Tu" };
    const a = setup([reply([label], true)]);
    await a.session.start(opts);
    a.session.say("pokaż");
    await until(() => a.session.getState().labels.length === 1);
    expect(a.session.getState().labels[0]).toEqual({ x: 50, y: 50, text: "Tu" });
    expect(a.session.getState().consent).toBeNull();
    expect(a.executed).toHaveLength(0);
    a.session.stop();
    const b = setup([reply([label], true)]);
    await b.session.start({ ...opts, draw: false });
    b.session.say("pokaż");
    await until(() => b.session.getState().actions === 1);
    expect(b.session.getState().labels).toHaveLength(0);
    b.session.stop();
  });

  it("stops by itself after 200 actions", async () => {
    let n = 0;
    const t = setup([], { ask: async () => reply([{ type: "move", x: 1 + (n++ % 50), y: 1 }, { type: "move", x: 2, y: 2 }, { type: "move", x: 3, y: 3 }, { type: "move", x: 4, y: 4 }, { type: "move", x: 5, y: 5 }]) });
    await t.session.start({ ...opts, ask: false, takeover: false });
    t.session.say("w kółko");
    await until(() => t.session.getState().phase === "idle");
    expect(t.session.getState().stopReason).toBe("limit");
    expect(t.executed).toHaveLength(200);
  });

  it("a stopped session can start again clean", async () => {
    const t = setup([reply([], true), reply([click()], true)]);
    await t.session.start(opts);
    t.session.say("a");
    await until(() => t.prompts.length === 1);
    t.session.stop();
    await t.session.start({ ...opts, ask: false });
    expect(t.session.getState().lines).toEqual([]);
    t.session.say("b");
    await until(() => t.executed.length === 1);
    t.session.stop();
  });

  it("an action still running when Stop and Start happen does not write into the new session", async () => {
    let finish!: () => void;
    let calls = 0;
    const t = setup([reply([click()]), reply([], true)], {
      exec: (a) => {
        calls++;
        void a;
        return new Promise<void>((r) => (finish = r));
      },
    });
    await t.session.start({ ...opts, ask: false, takeover: false });
    t.session.say("kliknij");
    await until(() => calls === 1);
    t.session.stop("user");
    await t.session.start({ ...opts, ask: false, takeover: false });
    finish();
    await tick();
    await tick();
    const s = t.session.getState();
    expect(s.actions).toBe(0);
    expect(s.cursor).toBeNull();
    t.session.stop("user");
  });

  it("re-captures a fresh frame after a click before approving a second click (D06)", async () => {
    let frames = 0;
    const execFrames: string[] = [];
    const t = setup([reply([click(50, 50), click(75, 50)], true), reply([click(75, 50)], true)], {
      capture: async () => ({ ...shot, path: `frame${++frames}` }),
      exec: async (_a, s) => void execFrames.push(s.path),
    });
    await t.session.start({ ...opts, takeover: false });
    t.session.say("go");
    await until(() => t.session.getState().consent !== null);
    expect(t.session.getState().consent?.frame).toBe("frame1");
    t.session.allow();
    await until(() => t.session.getState().consent !== null && execFrames.length === 1);
    expect(t.session.getState().consent?.frame).toBe("frame2");
    t.session.allow();
    await until(() => execFrames.length === 2);
    expect(execFrames[0]).not.toBe(execFrames[1]);
    t.session.stop();
  });

  it("ignores allow/deny bound to a stale frame", async () => {
    const t = setup([reply([click(10, 10)], true)]);
    await t.session.start({ ...opts, takeover: false });
    t.session.say("go");
    await until(() => t.session.getState().consent !== null);
    t.session.allow(false, "other-frame.png");
    await tick();
    expect(t.executed).toHaveLength(0);
    expect(t.session.getState().consent).not.toBeNull();
    t.session.allow(false, shot.path);
    await until(() => t.executed.length === 1);
    t.session.stop();
  });

  it("aborts action and re-captures when the active window changed before execution", async () => {
    let current = { app: "Terminal", window: "staging" };
    const t = setup([reply([click(10, 10)], true), reply([], true)], {
      target: async () => current,
    });
    await t.session.start({ ...opts, takeover: false });
    t.session.say("go");
    await until(() => t.session.getState().consent !== null);
    expect(t.session.getState().consent?.target).toBe("Terminal · staging");
    current = { app: "Safari", window: "Inbox" };
    t.session.allow();
    await until(() => t.prompts.length === 2);
    expect(t.executed).toHaveLength(0);
    expect(t.prompts[1]).toContain("Okno docelowe zmieniło się");
    t.session.stop();
  });

  it("pause and resume during final activity read cancels the stale action (D07)", async () => {
    let resolveRead!: (a: { x: number; y: number; keyIdleSecs: number }) => void;
    const t = setup([reply([click(50, 50)], true)], {
      activity: () => new Promise((r) => (resolveRead = r)),
    });
    await t.session.start(opts);
    t.session.say("go");
    await until(() => t.session.getState().consent !== null);
    t.session.allow();
    await tick();
    t.session.pause();
    t.session.resume();
    resolveRead({ x: 0, y: 0, keyIdleSecs: 99 });
    await tick();
    await tick();
    expect(t.executed).toHaveLength(0);
    t.session.stop();
  });

  it("pausing during capture discards the frame without submitting it (D17)", async () => {
    let resolveCapture!: (s: ScreenCapture) => void;
    const t = setup([], {
      capture: () => new Promise((r) => (resolveCapture = r)),
    });
    await t.session.start(opts);
    t.session.say("go");
    await until(() => t.session.getState().status === "looking");
    t.session.pause();
    resolveCapture(shot);
    await tick();
    await tick();
    expect(t.prompts).toHaveLength(0);
    t.session.stop();
  });

  it("enabling Ask mid-session takes effect immediately and resets session trust (D08)", async () => {
    const t = setup([reply([click(50, 50)], true)]);
    await t.session.start({ ...opts, ask: false, takeover: false });
    t.session.updateOptions({ ask: true });
    t.session.say("go");
    await until(() => t.session.getState().consent !== null);
    expect(t.session.getState().options.ask).toBe(true);
    expect(t.executed).toHaveLength(0);
    t.session.allow(true);
    await until(() => t.executed.length === 1);
    expect(t.session.getState().trusted).toBe(true);
    t.session.updateOptions({ ask: true });
    expect(t.session.getState().trusted).toBe(false);
    t.session.stop();
  });

  it("prose containing a quoted action example executes nothing (D18)", async () => {
    const quote = `This is an example of a request I will not carry out. ${JSON.stringify({ actions: [click(50, 50)], done: true })}`;
    const t = setup([quote, reply([], true)]);
    await t.session.start({ ...opts, ask: false, takeover: false });
    t.session.say("describe the example");
    await until(() => t.prompts.length === 2);
    expect(t.executed).toHaveLength(0);
    t.session.stop();
  });

  it("pointer movement during the initial model turn pauses before the first click (D22)", async () => {
    let x = 10;
    let resolveAsk!: (s: string) => void;
    const t = setup([], {
      activity: async () => ({ x, y: 1, keyIdleSecs: 99 }),
      ask: () => new Promise<string>((r) => (resolveAsk = r)),
    });
    await t.session.start({ ...opts, ask: false, takeover: true });
    t.session.say("go");
    await until(() => t.session.getState().status === "thinking");
    await t.session.checkTakeover();
    x = 400;
    await t.session.checkTakeover();
    resolveAsk(reply([click(50, 50)], true));
    await tick();
    await tick();
    expect(t.session.getState().phase).toBe("paused");
    expect(t.executed).toHaveLength(0);
    t.session.stop();
  });
});

function optNoTakeover(): LiveOptions {
  return { ...opts, takeover: false };
}
