import { describe, expect, it } from "vitest";
import type { ScreenActivity, ScreenCapture } from "@desk2/protocol";
import { hasFollowUp, LiveBlocked, LiveSession, LiveTaken, type LiveDeps, type LiveOptions, type LiveRisk, type LiveTarget } from "./liveSession";
import type { LiveAction, LiveHistoryEntry, LookItem } from "./screenLive";
import type { QuickIntent } from "./quickCommands";
import type { QuickPlan, QuickReport } from "./quickBar";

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
  const calls = { guard: [] as string[], interrupt: 0 };
  let clock = 1000;
  let pos: ScreenActivity = { x: 10, y: 10, keyIdleSecs: 100 };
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
    guard: async (mode) => void calls.guard.push(mode),
    every: () => () => {},
    now: () => (clock += 10),
    settle: async () => {},
    sleep: async (ms) => void (clock += ms),
    save: (e) => void saved.push(e),
    ...extra,
  };
  const session = new LiveSession(deps);
  return {
    session, executed, prompts, saved, calls,
    /** Where the person has the mouse, and how long ago they pressed a key. */
    move: (p: typeof pos) => (pos = p),
    later: (ms: number) => void (clock += ms),
  };
}

const listedOne = {
  app: "Poczta", window: "Odebrane", complete: true,
  items: ["Archiwizuj", "Odpowiedz", "Usuń"].map((name, i) => ({ role: "button", name, state: "", x: 100 + i * 100, y: 100, w: 80, h: 40 })),
};
const byNumberReply = JSON.stringify({ say: "", actions: [{ type: "click", id: 1 }], done: true });

/** The person's hand on the mouse and the keyboard, away from the place where Desk has clicked. */
const busyHand = { x: 700, y: 20, keyIdleSecs: 0 };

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
    t.session.stop("user");
  });

  it("tells the agent everything only once", async () => {
    const t = setup([reply([click(1, 1)]), reply([click(2, 2)]), reply([], true)]);
    await t.session.start({ ...opts, ask: false });
    t.session.say("puść migrację");
    await until(() => t.prompts.length === 3);
    expect(t.prompts[1]).toContain("kliknięto (1, 1)");
    expect(t.prompts[1]).not.toContain("puść migrację");
    expect(t.prompts[2]).toContain("kliknięto (2, 2)");
    expect(t.prompts[2]).not.toContain("kliknięto (1, 1)");
    t.session.stop();
  });

  it("takes Escape from other applications only while it works", async () => {
    const t = setup([reply([], true), reply([click()])]);
    await t.session.start(opts);
    expect(t.calls.guard).toEqual(["listening"]);
    t.session.say("co tu widać");
    await until(() => t.prompts.length === 1 && t.session.getState().status === "listening");
    expect(t.calls.guard).toEqual(["listening", "working", "listening"]);
    t.session.say("kliknij");
    await until(() => t.session.getState().consent !== null);
    expect(t.calls.guard.at(-1)).toBe("working");
    t.session.pause();
    expect(t.calls.guard.at(-1)).toBe("listening");
    t.session.resume();
    expect(t.calls.guard.at(-1)).toBe("working");
    t.session.stop();
    expect(t.calls.guard.at(-1)).toBe("off");
  });

  it("a pause while it waits for a task does not take Escape when it is over", async () => {
    const t = setup([]);
    await t.session.start(opts);
    await tick();
    t.session.pause();
    t.session.resume();
    expect(t.calls.guard).toEqual(["listening"]);
    t.session.stop();
  });

  it("a pause in the first moment of the work does not leave it without Esc Esc", async () => {
    const t = setup([reply([], true)]);
    await t.session.start(opts);
    await tick();
    t.session.say("zrób");
    while (t.calls.guard.at(-1) !== "working") await Promise.resolve();
    t.session.pause();
    t.session.resume();
    expect(t.calls.guard.at(-1)).toBe("working");
    t.session.stop();
  });

  it("goes on after a pause only when Esc Esc is ready again", async () => {
    let ready: (() => void) | null = null;
    let paused = false;
    let looks = 0;
    const t = setup([reply([click()]), reply([], true)], {
      guard: async (mode) => {
        if (mode === "working" && paused) await new Promise<void>((r) => (ready = r));
      },
      capture: async () => {
        looks++;
        return shot;
      },
    });
    await t.session.start(opts);
    t.session.say("zrób");
    await until(() => t.session.getState().consent !== null);
    t.session.pause();
    await tick();
    looks = 0;
    paused = true;
    t.session.resume();
    await tick();
    expect(looks).toBe(0);
    ready!();
    await until(() => looks > 0);
    t.session.stop();
  });

  it("tells when Esc Esc cannot stop it, and goes on", async () => {
    const t = setup([reply([], true, "Tu jest raport.")], {
      guard: async () => {
        throw new Error("Esc Esc nie działa.");
      },
    });
    await t.session.start(opts);
    await tick();
    expect(t.session.getState().error).toBe("Esc Esc nie działa.");
    t.session.say("co tu widać");
    await until(() => t.session.getState().outcome?.say === "Tu jest raport.");
    t.session.stop();
  });

  it("looks at the screen only after Esc Esc is ready to stop it", async () => {
    const order: string[] = [];
    let ready!: () => void;
    const t = setup([], {
      guard: async (mode) => {
        if (mode === "working") await new Promise<void>((r) => (ready = r));
        order.push(mode);
      },
      capture: async () => {
        order.push("capture");
        return shot;
      },
    });
    await t.session.start(opts);
    t.session.say("zrób");
    await until(() => ready !== undefined);
    await tick();
    expect(order).toEqual(["listening"]);
    ready();
    await until(() => t.prompts.length === 1);
    expect(order).toEqual(["listening", "working", "capture"]);
    t.session.stop();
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
    expect(t.calls.guard.at(-1)).toBe("off");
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

  it("tells how the task ended: what it did, what the person refused, what it only answered", async () => {
    const t = setup([
      reply([click()], false, "Klikam"),
      reply([], true, "Gotowe. Wiadomość wysłana."),
      reply([], true, "Brakuje godziny."),
      reply([click()], false, "Klikam"),
      reply([], true, "Nie klikam."),
    ]);
    await t.session.start({ ...opts, takeover: false });
    const waiting = () => t.session.getState().outcome !== null;
    t.session.say("wyślij");
    await until(() => t.session.getState().consent !== null);
    expect(t.session.getState().outcome).toBeNull();
    t.session.allow();
    await until(waiting);
    expect(t.session.getState().outcome).toEqual({ say: "Gotowe. Wiadomość wysłana.", acted: 1, denied: false, done: true, speak: "status" });
    t.session.say("czego brakuje?");
    expect(t.session.getState().outcome).toBeNull();
    await until(waiting);
    expect(t.session.getState().outcome).toEqual({ say: "Brakuje godziny.", acted: 0, denied: false, done: true, speak: "status" });
    t.session.say("wyślij jeszcze raz");
    await until(() => t.session.getState().consent !== null);
    t.session.deny();
    await until(waiting);
    expect(t.session.getState().outcome).toEqual({ say: "Nie klikam.", acted: 0, denied: true, done: true, speak: "status" });
    t.session.stop();
  });

  it("a task that the person has already replaced with another one does not end in between", async () => {
    const t = setup([reply([click(10, 10, "Wyślij")], true), reply([], true, "Zapisane")]);
    const endings: string[] = [];
    t.session.subscribe(() => {
      const say = t.session.getState().outcome?.say;
      if (say && say !== endings.at(-1)) endings.push(say);
    });
    await t.session.start(opts);
    t.session.say("wyślij");
    await until(() => t.session.getState().consent !== null);
    t.session.deny();
    t.session.say("nie, zapisz");
    await until(() => t.session.getState().outcome?.say === "Zapisane");
    expect(endings).toEqual(["Zapisane"]);
    t.session.stop();
  });

  it("an agent that gives up without finishing does not pass for done", async () => {
    const t = setup(Array.from({ length: 4 }, () => reply([{ type: "click", x: 9999, y: 1 }], false, "Próbuję")));
    await t.session.start(opts);
    t.session.say("kliknij");
    await until(() => t.session.getState().outcome !== null);
    expect(t.session.getState().outcome).toMatchObject({ acted: 0, done: false });
    t.session.stop();
  });

  it("with free clicks it asks only before it types, presses a key or opens something", async () => {
    const t = setup([
      reply([click()]),
      reply([{ type: "type", text: "10:00" }]),
      reply([{ type: "key", key: "return" }]),
      reply([{ type: "open", app: "Kalendarz" }], true),
    ]);
    await t.session.start({ ...opts, freeClicks: true });
    t.session.say("dopisz godzinę");
    for (const [asked, done] of [["type", 1], ["key", 2], ["open", 3]] as const) {
      await until(() => t.session.getState().consent?.action.type === asked);
      expect(t.executed).toHaveLength(done);
      t.session.allow();
    }
    await until(() => t.executed.length === 4);
    t.session.stop();
  });

  it("told not to ask at all it clicks, types and opens at once, also in the next session", async () => {
    const t = setup([
      reply([click()]), reply([{ type: "type", text: "10:00" }]), reply([{ type: "open", app: "Kalendarz" }], true), reply([], true), reply([click()], true),
    ]);
    await t.session.start({ ...opts, free: true });
    t.session.say("dopisz godzinę");
    await until(() => t.session.getState().outcome !== null);
    expect(t.executed).toHaveLength(3);
    t.session.stop();
    await t.session.start(t.session.getState().options);
    t.session.say("jeszcze raz");
    await until(() => t.executed.length === 4);
    // Asking again counts at once.
    t.session.updateOptions({ free: false });
    expect(t.session.getState().options).toMatchObject({ ask: true, free: false });
    t.session.stop();
  });

  it("in the preview it shows where it would click and touches nothing", async () => {
    const t = setup([reply([click(500, 250, "Wyślij")]), reply([{ type: "type", text: "tekst" }]), reply([], true)]);
    await t.session.start({ ...opts, ask: false, preview: true });
    t.session.say("wyślij");
    await until(() => t.session.getState().outcome !== null);
    expect(t.prompts[1]).toContain("podgląd: nie wykonano, tylko pokazano: kliknąć lewym przyciskiem „Wyślij”");
    expect(t.prompts[2]).toContain("podgląd: nie wykonano, tylko pokazano: wpisać „tekst”");
    expect(t.executed).toEqual([]);
    expect(t.session.getState().outcome?.acted).toBe(0);
    t.session.stop();
  });

  it("points at the target in the preview", async () => {
    const t = setup([reply([click(500, 250, "Wyślij")], true)]);
    await t.session.start({ ...opts, preview: true });
    t.session.say("wyślij");
    await until(() => t.session.getState().outcome !== null);
    expect(t.session.getState().labels).toEqual([{ x: 50, y: 50, text: "Wyślij" }]);
    t.session.stop();
  });

  const planned = (p: Partial<QuickPlan> = {}): QuickPlan => ({ id: 1, label: "Safari", asks: null, risk: null, x: 0, y: 0, app: "", window: "", ...p });

  /** The core's short commands: what it finds for each kind, and what comes of running it. */
  function rules(plans: Partial<Record<QuickIntent["kind"], QuickPlan | { refused: string }>>, reports: QuickReport[] = []) {
    const ran: number[] = [];
    const asked: QuickIntent[] = [];
    return {
      ran,
      asked,
      deps: {
        plan: async (intent: QuickIntent) => (asked.push(intent), plans[intent.kind] ?? null),
        run: async (id: number) => (ran.push(id), reports.shift() ?? { state: "done" as const, text: "Zrobione" }),
      },
    };
  }

  it("does what it can by itself, without a screenshot and without the agent", async () => {
    const r = rules({ open: planned(), browse: planned() });
    let captures = 0;
    const t = setup([reply([], true, "Tu jest raport.")], { rules: r.deps, capture: async () => (captures++, shot) });
    await t.session.start(opts);
    t.session.say("Otwórz przeglądarkę");
    await until(() => t.session.getState().outcome !== null);
    expect(r.ran).toEqual([1]);
    expect(captures).toBe(0);
    expect(t.prompts).toEqual([]);
    expect(t.session.getState().outcome).toEqual({ say: "Zrobione", acted: 1, denied: false, done: true, speak: "status" });
    for (const said of ["Halo, wejdź w Notatnik", "Otwórz Brave'a, wejdź na Allegro", "otwórz Brave i wejdź na Allegro"]) {
      t.session.say(said);
      await until(() => t.session.getState().outcome?.say === "Zrobione");
    }
    expect(r.asked.slice(2)).toEqual([
      { kind: "browse", url: "https://allegro.pl/", label: "Allegro", browser: "Brave'a" },
      { kind: "browse", url: "https://allegro.pl/", label: "Allegro", browser: "Brave" },
    ]);
    expect(r.ran).toHaveLength(4);
    expect(t.prompts).toEqual([]);
    expect(captures).toBe(0);
    t.session.say("co tu widać");
    await until(() => t.session.getState().outcome?.say === "Tu jest raport.");
    // The first prompt starts the protocol without sharing the local commands.
    expect(t.prompts[0]).toContain('"say"');
    expect(t.prompts[0]).not.toMatch(/przeglądarkę|Notatnik|Brave|Allegro|Zrobione/u);
    t.session.stop();
  });

  it("asks in words where Desk takes no pictures, and presses nothing without a yes", async () => {
    const r = rules({ click: planned({ id: 7, asks: "click", risk: "delete", label: "Usuń", x: 80, y: 120, app: "Pliki" }) });
    const t = setup([], { rules: r.deps, blind: async () => true, capture: async () => { throw new Error("no pictures"); } });
    await t.session.start(opts);
    t.session.say("kliknij Usuń");
    await until(() => t.session.getState().consent !== null);
    expect(t.session.getState().consent).toMatchObject({ action: { x: 80, y: 120, why: "Usuń" }, display: "", target: { app: "Pliki" }, risk: { kind: "delete" } });
    expect(r.ran).toEqual([]);
    t.session.allow();
    await until(() => r.ran.length === 1);
    expect(r.ran).toEqual([7]);
    t.session.stop();
  });

  it("says what it cannot do where no agent sees the screen, and goes on listening", async () => {
    const r = rules({});
    const t = setup([], { rules: r.deps, blind: async () => true, capture: async () => { throw new Error("no pictures"); } });
    await t.session.start(opts);
    t.session.say("kliknij Nieznane");
    await until(() => t.session.getState().outcome !== null);
    expect(t.session.getState()).toMatchObject({ phase: "running", status: "listening", outcome: { acted: 0, done: false, speak: "trouble" } });
    expect(t.prompts).toEqual([]);
    t.session.stop();
  });

  it("goes back to a command cut short by the person's hands where no agent sees the screen", async () => {
    let reads = 0;
    const r = rules({ click: planned({ id: 7, asks: null }) });
    const t = setup([], {
      rules: { ...r.deps, plan: async (intent) => { if (++reads === 1) t.session.pause(); return r.deps.plan(intent); } },
      blind: async () => true, capture: async () => { throw new Error("no pictures"); },
    });
    await t.session.start(opts);
    t.session.say("kliknij Zapisz");
    await until(() => t.session.getState().phase === "paused" && reads === 1);
    t.session.resume();
    await until(() => t.session.getState().outcome !== null);
    expect(r.ran).toEqual([7]);
    expect(t.session.getState()).toMatchObject({ phase: "running", error: null });
    t.session.stop();
  });

  it("asks before a press it found itself, and shows the place", async () => {
    const r = rules({ click: planned({ asks: "click", label: "Zapisz", x: 80, y: 120, app: "Notatki", window: "Lista" }) });
    const t = setup([], { rules: r.deps });
    await t.session.start(opts);
    t.session.say("kliknij Zapisz");
    await until(() => t.session.getState().consent !== null);
    expect(t.session.getState().consent).toMatchObject({
      action: { type: "click", x: 40, y: 60, why: "Zapisz" }, frame: shot.path, target: { app: "Notatki", window: "Lista" }, risk: null,
    });
    expect(r.ran).toEqual([]);
    t.session.deny();
    await until(() => t.session.getState().outcome !== null);
    expect(r.ran).toEqual([]);
    expect(t.session.getState().outcome).toMatchObject({ denied: true, acted: 0 });
    t.session.say("kliknij Zapisz");
    await until(() => t.session.getState().consent !== null);
    t.session.allow();
    await until(() => r.ran.length === 1);
    expect(t.prompts).toEqual([]);
    expect(t.executed).toEqual([]);
    t.session.stop();
  });

  it("asks about a risky press it found itself in every mode, for this step only", async () => {
    const r = rules({ click: planned({ asks: "click", risk: "buy", label: "Kup teraz" }) });
    const t = setup([], { rules: r.deps });
    await t.session.start({ ...opts, ask: false, free: true, freeClicks: true });
    t.session.say("kliknij Kup teraz");
    await until(() => t.session.getState().consent !== null);
    expect(t.session.getState().consent?.risk).toEqual({ kind: "buy", label: "Kup teraz", about: "" });
    t.session.allow(true);
    expect(t.session.getState().trusted).toBe(false);
    await until(() => r.ran.length === 1);
    t.session.stop();
  });

  it("asks again when the core says that the yes no longer holds", async () => {
    const again = planned({ id: 2, asks: "click", risk: "delete", label: "Usuń", again: "changed" });
    const r = rules({ click: planned({ asks: "click", risk: "delete", label: "Usuń" }) }, [{ state: "ask", text: "", plan: again }]);
    const t = setup([], { rules: r.deps });
    await t.session.start({ ...opts, ask: false, free: true });
    t.session.say("kliknij Usuń");
    await until(() => t.session.getState().consent !== null);
    t.session.allow();
    await until(() => r.ran.length === 1 && t.session.getState().consent !== null);
    t.session.allow();
    await until(() => t.session.getState().outcome !== null);
    expect(r.ran).toEqual([1, 2]);
    t.session.stop();
  });

  it("says what is certain and not allowed, and no agent tries it", async () => {
    const r = rules({ type: { refused: "To pole hasła. Desk nic w nim nie wpisuje." } });
    const t = setup([], { rules: r.deps });
    await t.session.start(opts);
    t.session.say("wpisz tajne");
    await until(() => t.session.getState().outcome !== null);
    expect(t.session.getState().outcome).toEqual({ say: "To pole hasła. Desk nic w nim nie wpisuje.", acted: 0, denied: false, done: true, speak: "trouble" });
    expect(t.prompts).toEqual([]);
    expect(r.ran).toEqual([]);
    t.session.stop();
  });

  it.each([
    ["there is no rule for the sentence", "schowaj tego maila do archiwum", [] as QuickReport[]],
    ["the core finds no such control", "kliknij Archiwizuj", [] as QuickReport[]],
    ["the screen has changed before anything was done", "otwórz Safari", [{ state: "gone" as const, text: "Ekran się zmienił." }]],
  ])("hands the words to the agent when %s", async (_, said, reports) => {
    const r = rules({ open: planned() }, reports);
    const t = setup([reply([], true, "Dobrze")], { rules: r.deps });
    await t.session.start(opts);
    t.session.say(said);
    await until(() => t.session.getState().outcome !== null);
    expect(t.prompts).toHaveLength(1);
    expect(t.prompts[0]).toContain(`Użytkownik: ${said}`);
    t.session.stop();
  });

  it("does not try the same step through the agent when nobody knows whether it was done", async () => {
    const r = rules({ click: planned({ label: "Dalej" }) }, [{ state: "unsure", text: "Nie wiem, czy kliknięcie zadziałało." }]);
    const t = setup([], { rules: r.deps });
    await t.session.start({ ...opts, ask: false });
    t.session.say("kliknij Dalej");
    await until(() => t.session.getState().outcome !== null);
    expect(t.session.getState().outcome).toMatchObject({ say: "Nie wiem, czy kliknięcie zadziałało.", done: false });
    expect(t.prompts).toEqual([]);
    t.session.stop();
  });

  it("only shows in the preview what it would press", async () => {
    const r = rules({ click: planned({ asks: "click", label: "Zapisz", x: 80, y: 120 }) });
    const t = setup([], { rules: r.deps });
    await t.session.start({ ...opts, preview: true });
    t.session.say("kliknij Zapisz");
    await until(() => t.session.getState().outcome !== null);
    expect(r.ran).toEqual([]);
    expect(t.session.getState().labels).toEqual([{ x: 4, y: 12, text: "Zapisz" }]);
    t.session.stop();
  });

  it("runs nothing that was stopped while the core looked for it", async () => {
    let found = (_: QuickPlan) => {};
    const ran: number[] = [];
    const t = setup([], {
      rules: { plan: () => new Promise<QuickPlan>((r) => (found = r)), run: async (id) => (ran.push(id), { state: "done", text: "" }) },
    });
    await t.session.start({ ...opts, ask: false });
    t.session.say("otwórz Safari");
    await tick();
    t.session.stop();
    found(planned());
    await tick();
    expect(ran).toEqual([]);
  });

  it("sends the window as a list in place of the picture and clicks by number", async () => {
    const images: (string | null)[] = [];
    const statuses: string[] = [];
    const replies = [byNumberReply, reply([], true, "Gotowe")];
    const prompts: string[] = [];
    let look = listedOne;
    const t = setup([], {
      look: async () => look,
      exec: async (a) => {
        t.executed.push(a);
        look = { ...look, items: look.items.slice(1) };
      },
      ask: async (prompt, image) => {
        prompts.push(prompt);
        images.push(image);
        statuses.push(t.session.getState().status);
        return replies.shift() ?? new Promise<string>(() => {});
      },
    });
    await t.session.start({ ...opts, ask: false });
    t.session.say("schowaj tego maila");
    await until(() => t.executed.length === 1 && t.session.getState().outcome !== null);
    expect(images).toEqual([null]);
    expect(prompts[0]).toContain('1 button "Archiwizuj"');
    expect(t.executed[0]).toMatchObject({ type: "click", x: 70, y: 60, why: "Archiwizuj" });
    t.session.say("a teraz co widać");
    await until(() => images.length === 2);
    // The first question of a session is also the start of the conversation.
    expect(statuses).toEqual(["connecting", "thinking"]);
    t.session.stop();
  });

  it("sends the picture when the agent says that the list is not enough", async () => {
    const images: (string | null)[] = [];
    const replies = ['{"look":true}', reply([], true, "Na zdjęciu jest ciężarówka.")];
    const prompts: string[] = [];
    const t = setup([], {
      look: async () => listedOne,
      ask: async (prompt, image) => (prompts.push(prompt), images.push(image), replies.shift() ?? new Promise<string>(() => {})),
    });
    await t.session.start(opts);
    t.session.say("co jest na zdjęciu");
    await until(() => t.session.getState().outcome !== null);
    expect(images).toEqual([null, shot.path]);
    expect(prompts[1]).toContain("Użytkownik: co jest na zdjęciu");
    expect(prompts[1]).not.toContain('1 button "Archiwizuj"');
    expect(t.session.getState().outcome?.say).toBe("Na zdjęciu jest ciężarówka.");
    t.session.stop();
  });

  it("asks about what may send, buy or delete even when nothing else is asked, and only for that step", async () => {
    const t = setup([reply([click(40, 60, "tutaj")]), reply([], true, "Gotowe")], {
      risk: async () => ({ kind: "send", label: "Wyślij", about: "Wyślesz\ndo wszystkich", seen: "okno 1" }),
    });
    await t.session.start({ ...opts, ask: false, free: true, freeClicks: true });
    t.session.say("zrób to");
    await until(() => t.session.getState().consent !== null);
    expect(t.executed).toEqual([]);
    expect(t.session.getState().consent?.risk).toEqual({ kind: "send", label: "Wyślij", about: "Wyślesz do wszystkich" });
    t.session.allow(true);
    expect(t.session.getState().trusted).toBe(false);
    await until(() => t.executed.length === 1);
    t.session.stop();
  });

  it.each([
    ["the window or its texts have changed", { seen: "okno 2" }, 0],
    ["another button is there", { label: "Usuń" }, 0],
    ["the yes is more than half a minute old", {}, 31_000],
  ])("does not act on a yes to a risky step when %s, and asks again", async (_, changed, waited) => {
    let now = { kind: "delete" as const, label: "OK", about: "", seen: "okno 1" };
    const t = setup([reply([click()]), reply([click()]), reply([], true, "Gotowe")], { risk: async () => now });
    await t.session.start({ ...opts, ask: false, free: true });
    t.session.say("zrób to");
    await until(() => t.session.getState().consent !== null);
    now = { ...now, ...changed };
    t.later(waited);
    t.session.allow();
    await until(() => t.prompts.length === 2 && t.session.getState().consent !== null);
    expect(t.executed).toEqual([]);
    expect(t.prompts[1]).toContain("Nic nie wykonano");
    // The new question is about what is there now, and a yes in time to it is enough.
    t.session.allow();
    await until(() => t.executed.length === 1);
    t.session.stop();
  });

  it("does not act on a yes to an ordinary step that has turned risky meanwhile", async () => {
    let now: LiveRisk | null = null;
    const t = setup([reply([click()]), reply([click()]), reply([], true, "Gotowe")], { risk: async () => now });
    await t.session.start(opts);
    t.session.say("zrób to");
    await until(() => t.session.getState().consent !== null);
    expect(t.session.getState().consent?.risk).toBeNull();
    now = { kind: "delete", label: "OK", about: "", seen: "okno 2" };
    t.session.allow();
    await until(() => t.prompts.length === 2 && t.session.getState().consent !== null);
    expect(t.executed).toEqual([]);
    expect(t.session.getState().consent?.risk?.kind).toBe("delete");
    t.session.stop();
  });

  it("reads once more and, when it still could not keep a yes, asks nothing and says what to do by hand", async () => {
    let readings = 0;
    const t = setup([reply([click(40, 60, "Wyślij")]), reply([], true, "Gotowe")], {
      risk: async () => (readings++, { kind: "unnamed", label: "", about: "", seen: "" }),
    });
    await t.session.start({ ...opts, ask: false, free: true });
    t.session.say("zrób to");
    await until(() => t.session.getState().outcome !== null);
    expect(readings).toBe(2);
    expect(t.session.getState().consent).toBeNull();
    expect(t.executed).toEqual([]);
    expect(t.session.getState().outcome).toMatchObject({ done: false, say: expect.stringContaining("Kliknij sam „Wyślij”") });
    // The task waits for the person, not for another turn of the agent.
    expect(t.prompts).toHaveLength(1);
    t.session.say("dalej");
    await until(() => t.prompts.length === 2);
    expect(t.prompts[1]).toContain("Nie ponawiaj");
    t.session.stop();
  });

  it("asks when the second reading can be kept", async () => {
    const readings: LiveRisk[] = [
      { kind: "unnamed", label: "", about: "", seen: "" },
      { kind: "send", label: "Wyślij", about: "", seen: "okno 1" },
      { kind: "send", label: "Wyślij", about: "", seen: "okno 1" },
    ];
    const t = setup([reply([click()]), reply([], true, "Gotowe")], { risk: async () => readings.shift() ?? null });
    await t.session.start({ ...opts, ask: false, free: true });
    t.session.say("wyślij");
    await until(() => t.session.getState().consent !== null);
    expect(t.session.getState().consent?.risk?.kind).toBe("send");
    t.session.allow();
    await until(() => t.executed.length === 1);
    t.session.stop();
  });

  it.each([
    ["same application tile", "dock:brave", 1],
    ["different tile at the same point", "dock:other", 0],
    ["unreadable tile", "", 0],
  ])("binds a Dock approval to the %s on a screenshot", async (_, after, executed) => {
    const front = { app: "Finder", window: "Pulpit", id: 33 };
    let local = "dock:brave";
    const t = setup([reply([click()]), reply([], true)], {
      target: async () => front,
      under: async () => ({ app: "Dock", window: "", id: 70 }),
      risk: async () => ({ local }),
    });
    await t.session.start(opts);
    t.session.say("Otwórz przeglądarkę");
    await until(() => t.session.getState().consent !== null);
    expect(t.session.getState().consent).toMatchObject({ target: { app: "Dock", id: 70 }, risk: null });
    local = after;
    t.session.allow();
    await until(() => t.prompts.length === 2 || t.session.getState().outcome !== null);
    expect(t.executed).toHaveLength(executed);
    t.session.stop();
  });

  it("plain words in the browser's address bar go without a question, also when Desk asks before typing", async () => {
    const t = setup([reply([{ type: "type", text: "allegro.pl" }]), reply([{ type: "key", key: "return" }]), reply([], true, "Gotowe")], {
      risk: async () => ({ local: "pasek", plain: true }),
    });
    await t.session.start(opts);
    t.session.say("wejdź na allegro");
    await until(() => t.executed.length === 2);
    expect(t.session.getState().consent).toBeNull();
    t.session.stop();
  });

  it("with ask disabled (Proponuj akcje off), ordinary clicks run without asking while risky clicks still ask", async () => {
    const assessments = [
      { local: "row:bateria" },
      { kind: "buy" as const, label: "Kup teraz", about: "", seen: "okno 1" },
      { kind: "buy" as const, label: "Kup teraz", about: "", seen: "okno 1" },
    ];
    const t = setup([reply([click(20, 20, "Bateria")]), reply([click(40, 40, "Kup teraz")]), reply([], true, "Gotowe")], {
      risk: async () => assessments.shift() ?? null,
    });
    await t.session.start({ ...opts, ask: false });
    t.session.say("kliknij baterię i kup");
    await until(() => t.session.getState().consent !== null);
    expect(t.executed).toHaveLength(1);
    expect(t.executed[0]).toMatchObject({ why: "Bateria" });
    expect(t.session.getState().consent?.risk?.kind).toBe("buy");
    t.session.allow();
    await until(() => t.executed.length === 2);
    t.session.stop();
  });

  it("queues two commands spoken while the model thinks and runs them in order without losing either", async () => {
    let resolveFirst!: (s: string) => void;
    const prompts: string[] = [];
    const opened: string[] = [];
    const t = setup([], {
      ask: async (prompt) => {
        prompts.push(prompt);
        if (prompts.length === 1) return new Promise<string>((r) => (resolveFirst = r));
        return reply([], true, "Gotowe");
      },
      rules: {
        plan: async (intent) => (intent.kind === "open" ? { id: opened.length + 1, label: intent.app, asks: null, risk: null, x: 0, y: 0, app: intent.app, window: "" } : null),
        run: async (id) => {
          opened.push(id === 1 ? "Notatki" : "Safari");
          return { state: "done", text: "Otwarto" };
        },
      },
    });
    await t.session.start({ ...opts, ask: false });
    t.session.say("sprawdź pocztę");
    await until(() => prompts.length === 1);
    // Two commands said while the model is still thinking.
    t.session.say("otwórz Notatki");
    t.session.say("otwórz Safari");
    expect(t.session.getState().waiting.map((w) => w.text)).toEqual(["otwórz Notatki", "otwórz Safari"]);
    resolveFirst(reply([], true, "Sprawdzone"));
    await until(() => opened.length === 2 && t.session.getState().status === "listening");
    expect(opened).toEqual(["Notatki", "Safari"]);
    // Both queued commands ran locally without calling the model again.
    expect(prompts).toHaveLength(1);
    t.session.stop();
  });

  it("keeps a command spoken while clicking and runs it right after the click finishes", async () => {
    let finishClick!: () => void;
    const executed: string[] = [];
    const t = setup([reply([click(10, 10, "Dalej")]), reply([], true, "Gotowe")], {
      exec: async (a) => {
        if (a.type === "click") {
          await new Promise<void>((r) => (finishClick = r));
          executed.push("click Dalej");
        }
      },
      rules: {
        plan: async (intent) => (intent.kind === "open" ? { id: 7, label: intent.app, asks: null, risk: null, x: 0, y: 0, app: intent.app, window: "" } : null),
        run: async () => {
          executed.push("open Notatki");
          return { state: "done", text: "Otwarto" };
        },
      },
    });
    await t.session.start({ ...opts, ask: false });
    t.session.say("kliknij dalej");
    await until(() => finishClick !== undefined);
    // Spoken in the middle of the click: click completes cleanly, then the queued command runs.
    t.session.say("otwórz Notatki");
    expect(t.session.getState().waiting.map((w) => w.text)).toEqual(["otwórz Notatki"]);
    finishClick();
    await until(() => executed.length === 2 && t.session.getState().status === "listening");
    expect(executed).toEqual(["click Dalej", "open Notatki"]);
    t.session.stop();
  });

  it("runs a non-conflicting local volume command immediately while the model is thinking, without interrupting it", async () => {
    let resolveAsk!: (s: string) => void;
    const ran: string[] = [];
    const t = setup([], {
      ask: async () => new Promise<string>((r) => (resolveAsk = r)),
      rules: {
        plan: async (intent) => (intent.kind === "volume" ? { id: 9, label: "Ciszej", asks: null, risk: null, x: 0, y: 0, app: "", window: "" } : null),
        run: async () => {
          ran.push("volume");
          return { state: "done", text: "Ciszej" };
        },
      },
    });
    await t.session.start({ ...opts, ask: false });
    t.session.say("sprawdź raport");
    await until(() => resolveAsk !== undefined);
    t.session.say("ciszej");
    await until(() => ran.length === 1);
    expect(t.calls.interrupt).toBe(0);
    expect(t.session.getState().waiting).toEqual([]);
    resolveAsk(reply([], true, "Gotowe"));
    await until(() => t.session.getState().outcome?.say === "Gotowe");
    t.session.stop();
  });

  it("stops immediately on 'stop' in every state (looking, thinking, acting, consent, paused) and clears the queue", async () => {
    // 1. Looking (during capture)
    let resolveCapture!: (s: ScreenCapture) => void;
    const tLook = setup([], {
      capture: () => new Promise<ScreenCapture>((r) => (resolveCapture = r)),
    });
    await tLook.session.start({ ...opts, ask: false });
    tLook.session.say("sprawdź");
    await until(() => resolveCapture !== undefined);
    tLook.session.say("otwórz Safari");
    tLook.session.say("stop");
    resolveCapture(shot);
    await until(() => tLook.session.getState().status === "listening");
    expect(tLook.session.getState().waiting).toEqual([]);
    expect(tLook.prompts).toHaveLength(0);
    tLook.session.stop();

    // 2. Thinking
    const tThink = setup([]);
    await tThink.session.start({ ...opts, ask: false });
    tThink.session.say("sprawdź");
    await until(() => tThink.prompts.length === 1);
    tThink.session.say("otwórz Notatki");
    tThink.session.say("stop");
    await until(() => tThink.session.getState().status === "listening");
    expect(tThink.calls.interrupt).toBeGreaterThanOrEqual(1);
    expect(tThink.session.getState().waiting).toEqual([]);
    tThink.session.stop();

    // 3. Acting
    let releaseExec!: () => void;
    const tAct = setup([reply([click(1, 1, "Pierwszy"), click(2, 2, "Drugi")])], {
      exec: async (a) => {
        tAct.executed.push(a);
        await new Promise<void>((r) => (releaseExec = r));
      },
    });
    await tAct.session.start({ ...opts, ask: false });
    tAct.session.say("kliknij oba");
    await until(() => releaseExec !== undefined);
    tAct.session.say("stop");
    releaseExec();
    await until(() => tAct.session.getState().status === "listening");
    expect(tAct.executed).toHaveLength(1);
    tAct.session.stop();

    // 4. Consent
    const tConsent = setup([reply([click(1, 1, "Wyślij")])]);
    await tConsent.session.start(opts);
    tConsent.session.say("wyślij");
    await until(() => tConsent.session.getState().consent !== null);
    tConsent.session.say("stop");
    await until(() => tConsent.session.getState().status === "listening");
    expect(tConsent.session.getState().consent).toBeNull();
    expect(tConsent.executed).toEqual([]);
    tConsent.session.stop();

    // 5. Paused
    const tPause = setup([]);
    await tPause.session.start({ ...opts, ask: false });
    tPause.session.say("sprawdź");
    await until(() => tPause.prompts.length === 1);
    tPause.session.say("czekaj");
    expect(tPause.session.getState().phase).toBe("paused");
    tPause.session.say("stop");
    await until(() => tPause.session.getState().phase === "running" && tPause.session.getState().status === "listening");
    tPause.session.stop();
  });

  it("routes a correction to the active task without asking the model what it is", async () => {
    const t = setup([reply([click(10, 10, "Chrome")]), reply([], true, "Otwarto w Brave")]);
    await t.session.start(opts);
    t.session.say("otwórz stronę");
    await until(() => t.session.getState().consent !== null);
    t.session.say("nie, w Brave");
    await until(() => t.prompts.length === 2);
    expect(t.executed).toEqual([]);
    expect(t.prompts[1]).toContain("nie, w Brave");
    t.session.stop();
  });

  it("skips a second model turn when Desk natively confirms opening an app or page with no follow-up", async () => {
    // 1. Opening an app without follow-up: 1 model turn only.
    let front: LiveTarget = { app: "Finder", window: "Pulpit", id: 10 };
    const tApp = setup([reply([{ type: "open", app: "Safari", why: "Otwórz Safari" }], true, "Otwarto Safari.")], {
      target: async () => front,
      exec: async (a) => {
        tApp.executed.push(a);
        if (a.type === "open") front = { app: "Safari", window: "Start", id: 20 };
      },
    });
    await tApp.session.start({ ...opts, ask: false });
    tApp.session.say("otwórz przeglądarkę");
    await until(() => tApp.session.getState().outcome !== null);
    expect(tApp.prompts).toHaveLength(1);
    expect(tApp.session.getState().outcome).toMatchObject({ done: true, acted: 1 });
    expect(tApp.session.getState().source).toBe("Claude");
    tApp.session.stop();

    // 2. Opening a page (type URL + return) without follow-up: confirmed natively by pageMatches, no extra model turn.
    const browser: LiveTarget = { app: "Brave Browser", window: "Nowa karta", id: 55 };
    let onAllegro = false;
    const tUrl = setup(
      [
        reply([{ type: "type", text: "allegro.pl" }], false, ""),
        reply([{ type: "key", key: "return" }], true, "Otwarto Allegro."),
      ],
      {
        target: async () => browser,
        pageMatches: async (url) => onAllegro && url === "https://allegro.pl/",
        exec: async (a) => {
          tUrl.executed.push(a);
          if (a.type === "key" && a.key === "return") onAllegro = true;
        },
      },
    );
    await tUrl.session.start({ ...opts, ask: false });
    tUrl.session.say("wejdź na allegro.pl");
    await until(() => tUrl.session.getState().outcome !== null);
    expect(tUrl.prompts).toHaveLength(2);
    expect(tUrl.session.getState().outcome).toMatchObject({ done: true, acted: 2 });
    tUrl.session.stop();

    // 3. When the command HAS a follow-up step ("i kliknij Ustawienia"), Desk still asks the model for the next turn.
    let front2: LiveTarget = { app: "Finder", window: "Pulpit", id: 10 };
    const tMore = setup(
      [
        reply([{ type: "open", app: "Safari", why: "Otwórz Safari" }], true, ""),
        reply([], true, "Gotowe."),
      ],
      {
        target: async () => front2,
        exec: async (a) => {
          tMore.executed.push(a);
          if (a.type === "open") front2 = { app: "Safari", window: "Start", id: 21 };
        },
      },
    );
    await tMore.session.start({ ...opts, ask: false });
    tMore.session.say("otwórz Safari i kliknij Ustawienia");
    await until(() => tMore.prompts.length === 2 && tMore.session.getState().outcome !== null);
    expect(tMore.prompts).toHaveLength(2);
    tMore.session.stop();
  });

  it("a further step in the sentence is seen also when its word ends with a Polish letter", () => {
    for (const more of ["otwórz Safari i znajdź pogodę", "otwórz Safari, wejdź na onet.pl", "otwórz Notatki i zrób listę"])
      expect(hasFollowUp(more, "app"), more).toBe(true);
    for (const more of ["wejdź na allegro.pl i znajdź lampę", "wejdź na allegro.pl, sprawdź koszyk"])
      expect(hasFollowUp(more, "url"), more).toBe(true);
    expect(hasFollowUp("otwórz przeglądarkę", "app")).toBe(false);
    expect(hasFollowUp("otwórz Brave'a i wejdź na allegro.pl", "url")).toBe(false);
  });

  it("attributes local rule steps to Desk and model steps to the model name only when the model worked", async () => {
    const t = setup([reply([], true, "Widzę pulpit.")], {
      rules: {
        plan: async (intent) => (intent.kind === "open" ? { id: 1, label: intent.app, asks: null, risk: null, x: 0, y: 0, app: intent.app, window: "" } : null),
        run: async () => ({ state: "done", text: "Otwarto Safari." }),
      },
    });
    await t.session.start({ ...opts, model: "Claude Sonnet", ask: false });
    t.session.say("otwórz Safari");
    await until(() => t.session.getState().outcome !== null);
    expect(t.session.getState().source).toBe("Desk");
    expect(t.session.getState().lines.at(-1)).toMatchObject({ who: "Desk", text: "Otwarto Safari." });
    expect(t.prompts).toHaveLength(0);

    t.session.say("co widać na ekranie?");
    await until(() => t.prompts.length === 1 && t.session.getState().outcome !== null);
    expect(t.session.getState().source).toBe("Claude Sonnet");
    expect(t.session.getState().lines.at(-1)).toMatchObject({ who: "Claude Sonnet", text: "Widzę pulpit." });
    t.session.stop();
  });

  it("a click in a program without any window holds for the same window number only", async () => {
    const blind = { kind: "unnamed" as const, label: "", about: "", seen: "blind" };
    const t = setup([reply([click()]), reply([], true, "Gotowe")], {
      under: async () => ({ app: "Gra", window: "", id: 9 }),
      risk: async () => blind,
    });
    await t.session.start({ ...opts, ask: false, free: true });
    t.session.say("kliknij");
    await until(() => t.session.getState().consent !== null);
    t.session.allow();
    await until(() => t.executed.length === 1);
    t.session.stop();
  });

  it("hands the step to the person when the core cannot tell what it does, without a question", async () => {
    let readings = 0;
    const t = setup([reply([click()]), reply([], true, "Gotowe")], {
      risk: async () => {
        readings++;
        throw new Error("no permission");
      },
    });
    await t.session.start({ ...opts, ask: false });
    t.session.say("kliknij");
    await until(() => t.session.getState().outcome !== null);
    expect(readings).toBe(2);
    expect(t.session.getState().consent).toBeNull();
    expect(t.executed).toEqual([]);
    t.session.stop();
  });

  it("the place the person agrees to is the place it clicks", async () => {
    const t = setup([reply([click(100, 100, "Wyślij")], true)], { aim: async () => ({ x: 120, y: 90 }) });
    await t.session.start(opts);
    t.session.say("wyślij");
    await until(() => t.session.getState().consent !== null);
    expect(t.session.getState().consent?.action).toMatchObject({ x: 120, y: 90 });
    expect(t.session.getState().cursor).toEqual({ x: 12, y: 18 });
    t.session.allow();
    await until(() => t.executed.length === 1);
    expect(t.executed[0]).toMatchObject({ type: "click", x: 120, y: 90, why: "Wyślij" });
    t.session.stop();
  });

  it("does not look for the place again when the list has already given it", async () => {
    const t = setup([byNumberReply], { look: async () => listedOne, aim: async () => ({ x: 999, y: 1 }) });
    await t.session.start({ ...opts, ask: false });
    t.session.say("schowaj to");
    await until(() => t.executed.length === 1);
    expect(t.executed[0]).toMatchObject({ x: 70, y: 60 });
    t.session.stop();
  });

  it("keeps the agent's place when it cannot be found more exactly", async () => {
    const t = setup([reply([click(100, 100)], true)], {
      aim: async () => {
        throw new Error("brak modelu");
      },
    });
    await t.session.start({ ...opts, ask: false });
    t.session.say("kliknij");
    await until(() => t.executed.length === 1);
    expect(t.executed[0]).toMatchObject({ x: 100, y: 100 });
    t.session.stop();
  });

  it("a session without questions does not make the next one start without them", async () => {
    const t = setup([reply([click()], true)]);
    await t.session.start(opts);
    t.session.updateOptions({ ask: false });
    t.session.stop();
    expect(t.session.getState().options.ask).toBe(true);
  });

  it("asks again before clicks as soon as the person takes the free ones back", async () => {
    const t = setup([reply([click()], true), reply([], true), reply([click()], true)]);
    await t.session.start({ ...opts, takeover: false, freeClicks: true });
    t.session.say("kliknij");
    await until(() => t.session.getState().outcome !== null);
    expect(t.executed).toHaveLength(1);
    t.session.updateOptions({ freeClicks: false });
    t.session.say("jeszcze raz");
    await until(() => t.session.getState().consent !== null);
    expect(t.executed).toHaveLength(1);
    t.session.stop();
  });

  it("does not try again when the Mac will not let it do anything", async () => {
    const t = setup([reply([click()]), reply([click()])], {
      exec: async () => {
        throw new LiveBlocked("Włącz Dostępność dla Desk.");
      },
    });
    await t.session.start({ ...opts, ask: false });
    t.session.say("kliknij");
    await until(() => t.session.getState().phase === "idle");
    expect(t.session.getState()).toMatchObject({ stopReason: "error", error: "Włącz Dostępność dla Desk.", blocked: true });
    expect(t.prompts).toHaveLength(1);
    // The next session starts with a clean slate.
    await t.session.start({ ...opts, ask: false });
    t.session.stop("error");
    expect(t.session.getState().blocked).toBe(false);
  });

  it("shows what it does at the moment and nothing once it is over", async () => {
    let release!: () => void;
    const t = setup([reply([click(100, 100, "Wyślij")], true), reply([], true)], { exec: () => new Promise<void>((r) => (release = r)) });
    await t.session.start({ ...opts, ask: false });
    t.session.say("wyślij");
    expect(t.session.getState().status).toBe("looking"); // at once, before the first picture
    await until(() => t.session.getState().status === "acting");
    expect(t.session.getState().doing).toMatchObject({ type: "click", why: "Wyślij" });
    release();
    await until(() => t.session.getState().outcome !== null);
    expect(t.session.getState().doing).toBeNull();
    t.session.stop();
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
    expect(t.session.getState().consent?.target).toEqual({ app: "Terminal", window: "staging" });
    current = { app: "Safari", window: "Inbox" };
    t.session.allow();
    await until(() => t.prompts.length === 2);
    expect(t.executed).toHaveLength(0);
    expect(t.prompts[1]).toContain("zmieniło się okno docelowe");
    t.session.stop();
  });

  it("tells windows apart by their names when macOS gives no number", async () => {
    const staging = { app: "Terminal", window: "staging" };
    const cases: [LiveTarget, LiveTarget, number][] = [
      [staging, { app: "Terminal", window: "produkcja" }, 0],
      [{ app: "Terminal", window: "" }, { app: "Safari", window: "" }, 0],
      [{ ...staging, id: 7 }, { ...staging, id: null }, 1],
    ];
    for (const [before, after, clicks] of cases) {
      let current = before;
      const t = setup([reply([click(10, 10)], true), reply([], true)], { target: async () => current });
      await t.session.start({ ...opts, takeover: false });
      t.session.say("go");
      await until(() => t.session.getState().consent !== null);
      current = after;
      t.session.allow();
      await until(() => t.session.getState().outcome !== null);
      expect(t.executed).toHaveLength(clicks);
      t.session.stop();
    }
  });

  it("a window that nobody could name at first does not hold the click up", async () => {
    let current: LiveTarget | null = null;
    const t = setup([reply([click(10, 10)], true), reply([], true)], { target: async () => current });
    await t.session.start({ ...opts, takeover: false });
    t.session.say("go");
    await until(() => t.session.getState().consent !== null);
    current = { app: "Terminal", window: "staging" };
    t.session.allow();
    await until(() => t.session.getState().outcome !== null);
    expect(t.executed).toHaveLength(1);
    t.session.stop();
  });

  it("opens an application whatever window is in front by then", async () => {
    let current = { app: "Terminal", window: "staging" };
    const t = setup([reply([{ type: "open", app: "Kalendarz" }], true), reply([], true)], { target: async () => current });
    await t.session.start({ ...opts, takeover: false });
    t.session.say("go");
    await until(() => t.session.getState().consent !== null);
    current = { app: "Safari", window: "Inbox" };
    t.session.allow();
    await until(() => t.session.getState().outcome !== null);
    expect(t.executed).toHaveLength(1);
    t.session.stop();
  });

  it("asks about the window that gets the click, and types into the one in front", async () => {
    const front = { app: "Terminal", window: "staging", id: 7 };
    const under = { app: "Finder", window: "Pobrane", id: 9 };
    const t = setup([reply([click(10, 10)]), reply([{ type: "type", text: "ls" }])], {
      target: async () => front,
      under: async () => under,
    });
    await t.session.start({ ...opts, takeover: false });
    t.session.say("go");
    await until(() => t.session.getState().consent !== null);
    expect(t.session.getState().consent?.target).toEqual(under);
    t.session.allow();
    await until(() => t.session.getState().consent?.action.type === "type");
    expect(t.executed).toHaveLength(1);
    expect(t.session.getState().consent?.target).toEqual(front);
    t.session.stop();
  });

  it("names no window when nobody can tell which one gets the click", async () => {
    const t = setup([reply([click(10, 10)])], {
      target: async () => ({ app: "Terminal", window: "staging" }),
      under: async () => {
        throw new Error("Nie można ustalić aplikacji docelowej.");
      },
    });
    await t.session.start(opts);
    t.session.say("go");
    await until(() => t.session.getState().consent !== null);
    expect(t.session.getState().consent?.target).toBeNull();
    t.session.stop();
  });

  it("tells the Mac which window the person has agreed to, as long as it asks", async () => {
    const under = { app: "Finder", window: "Pobrane", id: 9 };
    const windows: unknown[] = [];
    const t = setup([reply([click(10, 10)]), reply([click(20, 20)], true)], {
      under: async () => under,
      exec: async (_action, _shot, _proceed, agreed) => void windows.push(agreed),
    });
    await t.session.start({ ...opts, takeover: false });
    t.session.say("go");
    await until(() => t.session.getState().consent !== null);
    t.session.allow(true);
    await until(() => windows.length === 2);
    expect(windows).toEqual([under, null]);
    t.session.stop();
  });

  it("the name of a window cannot pass for a part of the question", async () => {
    // A web page writes the title of its window.
    const under = { app: "Safari", window: `Bank\n\u202e\u200bprzelew ${"x".repeat(300)}`, id: 9 };
    const t = setup([reply([click(10, 10)])], { under: async () => under });
    await t.session.start(opts);
    t.session.say("go");
    await until(() => t.session.getState().consent !== null);
    const window = t.session.getState().consent?.target?.window ?? "";
    expect(window).toMatch(/^Bank przelew x+…$/);
    expect(window).toHaveLength(80);
    t.session.stop();
  });

  it("does not click into a window that has come to the place while it asked", async () => {
    let under = { app: "Finder", window: "Pobrane", id: 9 };
    const t = setup([reply([click(10, 10)]), reply([], true)], { under: async () => under });
    await t.session.start({ ...opts, takeover: false });
    t.session.say("go");
    await until(() => t.session.getState().consent !== null);
    under = { app: "Safari", window: "Bank", id: 11 };
    t.session.allow();
    await until(() => t.prompts.length === 2);
    expect(t.executed).toHaveLength(0);
    expect(t.prompts[1]).toContain("zmieniło się okno docelowe");
    t.session.stop();
  });

  it("pause and resume during final activity read cancels the stale action (D07)", async () => {
    let resolveRead: ((a: { x: number; y: number; keyIdleSecs: number }) => void) | undefined;
    const t = setup([reply([click(50, 50)], true)], {
      activity: () => new Promise((r) => (resolveRead = r)),
    });
    // Without questions: an action the person has just approved needs no such read.
    await t.session.start({ ...opts, ask: false });
    t.session.say("go");
    await until(() => resolveRead !== undefined);
    t.session.pause();
    t.session.resume();
    resolveRead!({ x: 0, y: 0, keyIdleSecs: 99 });
    await tick();
    await tick();
    expect(t.executed).toHaveLength(0);
    t.session.stop();
  });

  it("pausing during capture discards the frame without submitting it (D17)", async () => {
    let resolveCapture: ((s: ScreenCapture) => void) | undefined;
    const t = setup([], {
      capture: () => new Promise((r) => (resolveCapture = r)),
    });
    await t.session.start(opts);
    t.session.say("go");
    await until(() => resolveCapture !== undefined);
    t.session.pause();
    resolveCapture!(shot);
    await tick();
    await tick();
    expect(t.prompts).toHaveLength(0);
    t.session.stop();
  });

  it("a pause before the agent has heard the task does not lose it", async () => {
    let resolveCapture: ((s: ScreenCapture) => void) | undefined;
    const t = setup([reply([], true)], { capture: () => new Promise((r) => (resolveCapture = r)) });
    await t.session.start(opts);
    t.session.say("wyślij raport");
    await until(() => resolveCapture !== undefined);
    t.session.pause();
    t.session.say("do Anny");
    resolveCapture!(shot);
    resolveCapture = undefined;
    await tick();
    t.session.resume();
    await until(() => resolveCapture !== undefined);
    resolveCapture!(shot);
    await until(() => t.prompts.length === 1);
    expect(t.prompts[0]).toContain("Użytkownik: wyślij raport do Anny");
    expect(t.session.getState().lines.filter((l) => l.who === "Ty").map((l) => l.text)).toEqual(["wyślij raport", "do Anny"]);
    t.session.stop();
  });

  it("a pause while it looks for the exact place, or for the window there, does not lose the task", async () => {
    for (const step of ["aim", "under"] as const) {
      let release: (() => void) | undefined;
      const slow = () => new Promise<null>((r) => (release = () => r(null)));
      const t = setup([reply([click()], true), reply([click()], true)], { [step]: slow });
      await t.session.start(opts);
      t.session.say("kliknij");
      await until(() => release !== undefined);
      t.session.pause();
      release!();
      await tick();
      t.session.resume();
      await until(() => t.prompts.length === 2);
      expect(t.session.getState().outcome, step).toBeNull();
      t.session.stop();
    }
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

  it("moving the mouse to the consent button and pressing it is not a takeover", async () => {
    const t = setup([reply([click(10, 10)]), reply([], true)]);
    await t.session.start(opts); // asks and watches for a takeover, the default
    t.session.say("wyślij");
    await until(() => t.session.getState().status === "thinking" || t.session.getState().consent !== null);
    await t.session.checkTakeover();
    await until(() => t.session.getState().consent !== null);
    t.move({ x: 700, y: 20, keyIdleSecs: 0 });
    await t.session.checkTakeover();
    expect(t.session.getState()).toMatchObject({ phase: "running" });
    expect(t.session.getState().consent).not.toBeNull();
    t.session.allow();
    await until(() => t.prompts.length === 2);
    expect(t.executed).toHaveLength(1);
    expect(t.prompts[1]).not.toContain("przejął sterowanie");
    t.session.stop();
  });

  it("the person's own work while Desk waits for a task does not pause it", async () => {
    const t = setup([reply([click(10, 10)]), reply([], true)]);
    await t.session.start({ ...opts, ask: false });
    await t.session.checkTakeover();
    t.move({ x: 700, y: 20, keyIdleSecs: 0 }); // typing the task into the bar
    await t.session.checkTakeover();
    expect(t.session.getState().phase).toBe("running");
    t.session.say("wyślij");
    await until(() => t.executed.length === 1);
    t.session.stop();
  });

  it("writing the next task is not a takeover", async () => {
    const t = setup([reply([click(10, 10)], true), reply([], true), reply([click(20, 20)], true), reply([], true)]);
    await t.session.start({ ...opts, ask: false });
    t.session.say("kliknij");
    await until(() => t.session.getState().outcome !== null);
    t.move(busyHand);
    t.later(60_000);
    t.session.say("a teraz drugi");
    await until(() => t.session.getState().outcome !== null);
    expect(t.executed).toHaveLength(2);
    t.session.stop();
  });

  it("nor is pressing Wznów, or the button that ends the questions", async () => {
    const t = setup([]);
    await t.session.start({ ...opts, ask: false });
    t.session.say("kliknij");
    await until(() => t.session.getState().status === "connecting");
    await t.session.checkTakeover();
    t.move({ x: 400, y: 400, keyIdleSecs: 100 });
    await t.session.checkTakeover();
    expect(t.session.getState().phase).toBe("paused");
    t.move(busyHand);
    t.later(60_000);
    t.session.resume();
    await t.session.checkTakeover();
    expect(t.session.getState().phase).toBe("running");
    t.session.stop();

    const asked = setup([reply([click(10, 10)]), reply([click(20, 20)], true), reply([], true)]);
    await asked.session.start(opts);
    asked.session.say("klikaj");
    await until(() => asked.session.getState().consent !== null);
    asked.session.allow();
    await until(() => asked.executed.length === 1 && asked.session.getState().consent !== null);
    asked.move(busyHand);
    asked.later(60_000);
    asked.session.allow(true);
    await until(() => asked.session.getState().outcome !== null);
    expect(asked.executed).toHaveLength(2);
    asked.session.stop();
  });

  it("a pause switched on in the middle of the work counts from then on", async () => {
    const t = setup([reply([click(10, 10)])]);
    await t.session.start({ ...opts, ask: false, takeover: false });
    t.session.say("kliknij");
    await until(() => t.prompts.length === 2);
    t.move(busyHand);
    t.later(60_000);
    t.session.updateOptions({ takeover: true });
    await t.session.checkTakeover();
    expect(t.session.getState().phase).toBe("running");
    t.move({ x: 400, y: 400, keyIdleSecs: 100 });
    await t.session.checkTakeover();
    expect(t.session.getState().phase).toBe("paused");
    t.session.stop();
  });

  it("Desk's own movement of the pointer is not a takeover", async () => {
    let release!: () => void;
    const t = setup([reply([click(10, 10)]), reply([], true)], {
      exec: async (a) => {
        t.executed.push(a);
        t.move({ x: 20, y: 20, keyIdleSecs: 100 }); // the click carries the pointer along
        await new Promise<void>((r) => (release = r));
      },
    });
    await t.session.start({ ...opts, ask: false });
    t.session.say("kliknij");
    await until(() => t.executed.length === 1);
    await t.session.checkTakeover(); // the timer fires in the middle of the click
    expect(t.session.getState().phase).toBe("running");
    release();
    await until(() => t.prompts.length === 2);
    t.session.stop();
  });

  it("an action the Mac refused goes back to the agent, a second one in a row ends the session", async () => {
    const refuse = async () => {
      throw new Error("Live nie może klikać ani wpisywać w oknach Desk.");
    };
    const t = setup([reply([click(10, 10)]), reply([click(20, 20)])], { exec: refuse });
    await t.session.start({ ...opts, ask: false });
    t.session.say("kliknij");
    await until(() => t.prompts.length === 2);
    expect(t.prompts[1]).toContain("nie wykonano: kliknąć lewym przyciskiem „OK” w punkcie 10, 10");
    expect(t.prompts[1]).toContain("w oknach Desk");
    await until(() => t.session.getState().phase === "idle");
    expect(t.session.getState()).toMatchObject({ stopReason: "error", actions: 0 });
    expect(t.session.getState().error).toContain("w oknach Desk");
  });

  it("two refusals with a success or a new task between them are not in a row", async () => {
    let tried = 0;
    const t = setup(
      [reply([click(1, 1)]), reply([click(2, 2)]), reply([click(3, 3)]), reply([], true), reply([click(4, 4)]), reply([], true)],
      {
        exec: async () => {
          if (++tried !== 2) throw new Error("Nie tutaj.");
        },
      },
    );
    await t.session.start({ ...opts, ask: false });
    t.session.say("klikaj");
    await until(() => t.session.getState().outcome !== null);
    expect(tried).toBe(3);
    t.session.say("jeszcze raz");
    await until(() => t.session.getState().outcome !== null);
    expect(tried).toBe(4);
    t.session.stop();
  });

  it("recognises the target window by its number when the title keeps changing", async () => {
    let title = "⠋ build";
    const t = setup([reply([click(10, 10)]), reply([], true)], {
      capture: async () => ({ ...shot, targetApp: "Terminal", targetWindow: title, targetId: 42 }),
      target: async () => ({ app: "Terminal", window: title, id: 42 }),
    });
    await t.session.start({ ...opts, takeover: false });
    t.session.say("kliknij");
    await until(() => t.session.getState().consent !== null);
    title = "⠙ build";
    t.session.allow();
    await until(() => t.executed.length === 1);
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
    await until(() => t.session.getState().status === "connecting");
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

/**
 * A screen that answers: what is on it, what a click on each thing does (by its name), and an agent whose answer is written
 * in front of the person, piece by piece.
 */
function screenful(names: (string | LookItem)[], acts: Record<string, () => void> = {}, extra: Partial<LiveDeps> = {}) {
  const thing = (n: string | LookItem, i: number): LookItem =>
    typeof n === "string" ? { role: "button", name: n, state: "", x: 100, y: 40 + i * 50, w: 80, h: 30 } : n;
  const s = {
    app: "Poczta", window: "Odebrane", dialog: false,
    items: names.map(thing),
    show: (...more: (string | LookItem)[]) => void (s.items = [...s.items, ...more.map((n, i) => thing(n, s.items.length + i))]),
    clicked: [] as string[],
    typed: [] as string[],
    prompts: [] as string[],
    images: [] as (string | null)[],
    frames: [] as string[],
    /** Runs whenever Desk waits; the argument: how long it has waited altogether. */
    waits: (_: number) => {},
    /** The answers under way: `write` gives all of the text so far. */
    write: (_: string) => {},
    finish: (_: string) => {},
  };
  const answers: string[] = [];
  let waited = 0;
  let frame = 0;
  const id = () => (s.app !== "Poczta" ? 3 : s.window === "Odebrane" ? 1 : 2);
  const t = setup([], {
    capture: async () => {
      s.frames.push(`frame${++frame}`);
      return { ...shot, path: `frame${frame}`, targetApp: s.app, targetWindow: s.window, targetId: id() };
    },
    target: async () => ({ app: s.app, window: s.window, id: id() }),
    look: async () => ({ app: s.app, window: s.window, dialog: s.dialog, complete: true, items: s.items }),
    exec: async (a) => {
      t.executed.push(a);
      if (a.type === "type") {
        s.typed.push(a.text);
        s.items = s.items.map((i) => (i.focused ? { ...i, state: "filled", mark: `${i.mark}${a.text}` } : i));
      }
      if (a.type !== "click") return;
      const on = s.items.find((i) => Math.abs(i.x + i.w / 2 - a.x * 2) < 4 && Math.abs(i.y + i.h / 2 - a.y * 2) < 4);
      s.clicked.push(on?.name ?? "?");
      if (on?.role === "field") s.items = s.items.map((i) => ({ ...i, focused: i.name === on.name && i.role === "field" }));
      if (on) (acts[on.name] ?? (() => {}))();
    },
    sleep: async (ms) => {
      t.later(ms);
      s.waits((waited += ms));
      await tick();
    },
    ask: (prompt, image, _proceed, heard) => {
      s.prompts.push(prompt);
      s.images.push(image);
      const ready = answers.shift();
      if (ready !== undefined) return Promise.resolve(ready);
      return new Promise<string>((r) => {
        s.write = (text) => heard?.(text);
        s.finish = r;
      });
    },
    ...extra,
  });
  return Object.assign(t, { screen: s, answers });
}
const plan = (actions: unknown[], say = "Zrobione.") => JSON.stringify({ actions, done: true, say });
const press = (on: string) => ({ type: "click", on });
const nothing = plan([], "Koniec.");
const free = { ...opts, ask: false };
const field = (name: string, y: number): LookItem => ({ role: "field", name, state: "empty", x: 100, y, w: 200, h: 30, mark: "0" });

describe("a plan carried out by Desk", () => {
  it("starts with the first step that is whole, long before the answer ends", async () => {
    const t = screenful(["Nowa", "Kosz", "Wróć"], { Nowa: () => t.screen.show("Zapisz") });
    await t.session.start(free);
    t.session.say("zapisz nową");
    await until(() => t.screen.prompts.length === 1);
    t.screen.write('{"actions":[{"type":"click","on":"Nowa"}');
    for (let i = 0; i < 20; i++) await tick();
    expect(t.executed).toEqual([]); // nothing says yet that the step is whole
    t.screen.write('{"actions":[{"type":"click","on":"Nowa"},{"type":"cli');
    await until(() => t.screen.clicked.length === 1);
    for (let i = 0; i < 20; i++) await tick();
    expect(t.screen.clicked).toEqual(["Nowa"]);
    expect(t.session.getState().outcome).toBeNull();
    t.screen.finish(plan([press("Nowa"), press("Zapisz")]));
    await until(() => t.screen.clicked.length === 2);
    t.session.stop();
  });

  it("does the whole of it on one question, waits for what is not there yet and says that it is done after a look", async () => {
    const t = screenful(["Nowa", "Kosz", "Wróć"], {
      Nowa: () => {
        t.screen.show({ role: "text", name: "Sprawdzam…", state: "", x: 100, y: 300, w: 90, h: 20 });
        let since = -1;
        t.screen.waits = (now) => {
          if (since < 0) since = now;
          if (now - since < 1200) return;
          t.screen.waits = () => {};
          t.screen.items = [...t.screen.items.slice(0, 3)];
          t.screen.show(field("Temat", 200), "Zapisz");
        };
      },
      Zapisz: () => t.screen.show({ role: "text", name: "Zapisano.", state: "", x: 100, y: 400, w: 90, h: 20 }),
    });
    t.answers.push(plan([press("Nowa"), { type: "type", on: "Temat", text: "Obiad" }, press("Zapisz")]));
    await t.session.start(free);
    t.session.say("nowa z tematem Obiad");
    await until(() => t.session.getState().outcome !== null);
    expect(t.screen.clicked).toEqual(["Nowa", "Temat", "Zapisz"]);
    expect(t.screen.typed).toEqual(["Obiad"]);
    expect(t.screen.prompts).toHaveLength(1);
    expect(t.session.getState().outcome).toEqual({ say: "Zrobione.", acted: 4, denied: false, done: true, speak: "status" });
    t.session.stop();
  });

  it("does not guess when the name fits two things, and goes back to the agent", async () => {
    const t = screenful(["Nowa", "Kosz", "Wróć"], { Nowa: () => t.screen.show("Usuń", "Usuń") });
    t.answers.push(plan([press("Nowa"), press("Usuń")]), nothing);
    await t.session.start(free);
    t.session.say("usuń");
    await until(() => t.session.getState().outcome !== null);
    expect(t.screen.clicked).toEqual(["Nowa"]);
    expect(t.screen.prompts[1]).toContain('kilka elementów "Usuń"');
    // What it was going to say had it worked is not said.
    expect(t.session.getState().lines.map((l) => l.text)).toEqual(["usuń", "Koniec."]);
    t.session.stop();
  });

  it("gives up waiting for a name that never comes", async () => {
    const t = screenful(["Nowa", "Kosz", "Wróć"], { Nowa: () => t.screen.show("Inny") });
    t.answers.push(plan([press("Nowa"), press("Zapisz")]), nothing);
    await t.session.start(free);
    t.session.say("zapisz");
    await until(() => t.screen.prompts.length === 2);
    expect(t.screen.clicked).toEqual(["Nowa"]);
    expect(t.screen.prompts[1]).toContain('nie ma elementu "Zapisz"');
    t.session.stop();
  });

  it("the first step without an effect stops the rest, and the agent gets the new view with the reason", async () => {
    const t = screenful(["Nowa", "Kosz", "Wróć"]);
    t.answers.push(plan([press("Nowa"), press("Kosz")]), nothing);
    await t.session.start(free);
    t.session.say("nowa");
    await until(() => t.screen.prompts.length === 2);
    expect(t.screen.clicked).toEqual(["Nowa"]);
    expect(t.screen.prompts[1]).toContain("nic się nie zmieniło");
    expect(t.screen.prompts[1]).toContain('1 button "Nowa"');
    t.session.stop();
  });

  it.each([
    ["an error", () => ({ items: [{ role: "text", name: "Nie udało się otworzyć.", state: "", x: 100, y: 300, w: 200, h: 20 }] }), "komunikat"],
    ["a question in a new window", () => ({ window: "Uwaga", dialog: true, items: [{ role: "button", name: "Zamknij", state: "", x: 500, y: 300, w: 80, h: 30 }] }), "Pojawiło się okno"],
    ["another program", () => ({ app: "Aktualizacje", window: "Nowa wersja", items: [] }), "inny program"],
  ])("stops for %s", async (_, came, why) => {
    const t = screenful(["Nowa", "Kosz", "Wróć"], { Nowa: () => void Object.assign(t.screen, came()) });
    t.answers.push(plan([press("Nowa"), press("Kosz")]), nothing);
    await t.session.start(free);
    t.session.say("nowa");
    await until(() => t.screen.prompts.length === 2);
    expect(t.screen.clicked).toEqual(["Nowa"]);
    expect(t.screen.prompts[1]).toContain(why);
    t.session.stop();
  });

  it("a key does not go into a window that the plan did not reckon with", async () => {
    const t = screenful(["Nowa", "Kosz", "Wróć"], {
      Nowa: () => void Object.assign(t.screen, { window: "Nowości", dialog: true, items: [{ role: "button", name: "Zamknij", state: "", x: 500, y: 300, w: 80, h: 30 }] }),
    });
    t.answers.push(plan([press("Nowa"), { type: "key", key: "return" }]), nothing);
    await t.session.start(free);
    t.session.say("nowa");
    await until(() => t.screen.prompts.length === 2);
    expect(t.executed.map((a) => a.type)).toEqual(["click"]);
    expect(t.screen.prompts[1]).toContain('Pojawiło się okno "Nowości"');
    t.session.stop();
  });

  it("opens an application and goes on in it, on a new picture", async () => {
    const t = screenful(["Nowa", "Kosz", "Wróć"], { Zapisz: () => t.screen.show("Zapisano") }, {
      exec: async (a, on) => {
        t.executed.push(a);
        if (a.type === "open") Object.assign(t.screen, { app: "Notatki", window: "Lista", items: ["Zapisz", "Szukaj", "Usuń"].map((name, i) => ({ role: "button", name, state: "", x: 300, y: 100 + i * 50, w: 80, h: 30 })) });
        else t.screen.show(`po ${on.path}`);
      },
    });
    t.answers.push(plan([{ type: "open", app: "Notatki" }, { type: "move", on: "Szukaj" }, press("Zapisz")]));
    await t.session.start(free);
    t.session.say("zapisz w notatkach");
    await until(() => t.session.getState().outcome !== null);
    expect(t.executed.map((a) => a.type)).toEqual(["open", "move", "click"]);
    expect(t.screen.items.at(-1)?.name).toBe("po frame2");
    expect(t.session.getState().outcome?.done).toBe(true);
    t.session.stop();
  });

  it("asks on a new picture when the screen changed while the agent was thinking", async () => {
    const t = screenful(["Nowa", "Kosz", "Wróć"]);
    await t.session.start(opts);
    t.session.say("kosz");
    await until(() => t.screen.prompts.length === 1);
    t.screen.items = [...t.screen.items].reverse().map((i, n) => ({ ...i, y: 40 + n * 50 }));
    t.later(1000);
    t.screen.finish(plan([{ type: "click", id: 1 }]));
    await until(() => t.session.getState().consent !== null);
    // "Nowa" is the last one now, and the question is about where it is.
    expect(t.session.getState().consent).toMatchObject({ frame: "frame2", action: { x: 70, y: 77 } });
    t.session.stop();
  });

  it("an error a moment after the last step is noticed too, and nothing has passed for done", async () => {
    const t = screenful(["Zapisz", "Kosz", "Wróć"], {
      Zapisz: () => {
        t.screen.show({ role: "text", name: "Zapisuję…", state: "", x: 100, y: 300, w: 90, h: 20 });
        t.screen.waits = (now) => {
          if (now > 700) t.screen.items = [...t.screen.items.slice(0, 3), { role: "text", name: "Błąd zapisu", state: "", x: 100, y: 300, w: 90, h: 20 }];
        };
      },
    });
    t.answers.push(plan([press("Zapisz")], "Zapisane."));
    await t.session.start(free);
    t.session.say("zapisz");
    await until(() => t.screen.prompts.length === 2);
    expect(t.screen.prompts[1]).toContain("Błąd zapisu");
    expect(t.session.getState().outcome).toBeNull();
    expect(t.session.getState().lines.map((l) => l.text)).toEqual(["zapisz"]);
    t.session.stop();
  });

  it("another program that comes up in place of the one to open gets nothing", async () => {
    const t = screenful(["Nowa", "Kosz", "Wróć"], {}, {
      exec: async (a) => {
        t.executed.push(a);
        if (a.type === "open") Object.assign(t.screen, { app: "Aktualizacje", window: "Nowa wersja" });
      },
    });
    t.answers.push(plan([{ type: "open", app: "Notatki" }, { type: "type", text: "tajne" }, { type: "key", key: "return" }]));
    await t.session.start(free);
    t.session.say("zapisz w notatkach");
    await until(() => t.screen.prompts.length === 2);
    expect(t.executed.map((a) => a.type)).toEqual(["open"]);
    expect(t.screen.prompts[1]).toContain('inny program: "Aktualizacje"');
    t.session.stop();
  });

  it("types nothing into the program that was there before, when it comes back over the opened one", async () => {
    const id = () => (t.screen.app === "Notatki" ? 3 : 1);
    let seen = 0;
    const t = screenful(["Nowa", "Kosz", "Wróć"], {}, {
      exec: async (a) => {
        t.executed.push(a);
        if (a.type === "open") Object.assign(t.screen, { app: "Notatki", window: "Lista" });
      },
      target: async () => {
        const front = { app: t.screen.app, window: t.screen.window, id: id() };
        // The look that sees it opened asks twice; right after that the old one is in front again.
        if (front.app === "Notatki" && ++seen === 2) Object.assign(t.screen, { app: "Poczta", window: "Odebrane" });
        return front;
      },
    });
    t.answers.push(plan([{ type: "open", app: "Notatki" }, { type: "type", text: "tajne" }]));
    await t.session.start(free);
    t.session.say("zapisz w notatkach");
    await until(() => t.executed.length === 2 || t.screen.prompts.length === 2);
    expect(seen).toBe(2);
    expect(t.executed.map((a) => a.type)).toEqual(["open"]);
    expect(t.screen.prompts[1]).toContain('inny program: "Poczta"');
    t.session.stop();
  });

  it.each([
    ["clicks in the opened program once the thing is there", false, ["open", "click"]],
    ["does not click a thing of the same name in the old program that has come back meanwhile", true, ["open"]],
  ])("waiting for a thing: %s", async (_, back, done) => {
    const t = screenful(["Nowa", "Kosz", "Zapisz"], {}, {
      exec: async (a) => {
        t.executed.push(a);
        if (a.type !== "open") return;
        const before = { app: t.screen.app, window: t.screen.window, items: t.screen.items };
        const things = ["Lista", "Szukaj", "Pomoc"].map((name, i) => ({ role: "button", name, state: "", x: 300, y: 100 + i * 50, w: 80, h: 30 }));
        Object.assign(t.screen, { app: "Notatki", window: "Lista", items: things });
        t.screen.waits = (now) => {
          if (now < 300) return;
          t.screen.waits = () => {};
          if (back) Object.assign(t.screen, before);
          else t.screen.show("Zapisz");
        };
      },
    });
    t.answers.push(plan([{ type: "open", app: "Notatki" }, press("Zapisz")]));
    await t.session.start(free);
    t.session.say("zapisz w notatkach");
    await until(() => t.executed.length === 2 || t.screen.prompts.length === 2);
    expect(t.executed.map((a) => a.type)).toEqual(done);
    if (back) expect(t.screen.prompts[1]).toContain('inny program: "Poczta"');
    t.session.stop();
  });

  it("knows the opened application by the name that the Mac gave it", async () => {
    const t = screenful(["Nowa", "Kosz", "Wróć"], {}, {
      exec: async (a) => {
        t.executed.push(a);
        if (a.type !== "open") return;
        Object.assign(t.screen, { app: "Notes", window: "Lista" });
        return "Notes";
      },
    });
    t.answers.push(plan([{ type: "open", app: "Notatki" }, press("Nowa")]));
    await t.session.start(free);
    t.session.say("nowa notatka");
    await until(() => t.executed.length === 2);
    expect(t.executed.map((a) => a.type)).toEqual(["open", "click"]);
    t.session.stop();
  });

  it.each([
    ["a text", { type: "type", text: "tajne" }],
    ["a key", { type: "key", key: "cmd+s" }],
    ["a click", { type: "click", on: "Nowa" }],
  ])("%s does not go to another window of the same program that came up while the agent was thinking", async (_, action) => {
    const t = screenful(["Nowa", "Kosz", "Wróć"]);
    await t.session.start(free);
    t.session.say("zrób");
    await until(() => t.screen.prompts.length === 1);
    t.screen.window = "Inna rozmowa";
    t.later(1000);
    t.screen.finish(plan([action]));
    await until(() => t.screen.prompts.length === 2);
    expect(t.executed).toEqual([]);
    expect(t.screen.prompts[1]).toContain("zmieniło się okno docelowe");
    t.session.stop();
  });

  it("in a window brought up by its own step goes on with a thing it finds there, and types only where the cursor waits", async () => {
    const run = async (next: unknown, focused: boolean) => {
      const t = screenful(["Nowa", "Kosz", "Wróć"], {
        Nowa: () => void Object.assign(t.screen, { window: "Nowa wiadomość", items: [...t.screen.items, { ...field("Do", 300), focused }] }),
      });
      t.answers.push(plan([press("Nowa"), next]));
      await t.session.start(free);
      t.session.say("napisz");
      await until(() => t.executed.length === 2 || t.screen.prompts.length === 2);
      t.session.stop();
      return t.executed.map((a) => a.type);
    };
    const text = { type: "type", text: "Cześć" };
    expect(await run({ type: "click", on: "Do" }, false)).toEqual(["click", "click"]);
    expect(await run(text, true)).toEqual(["click", "type"]);
    expect(await run(text, false)).toEqual(["click"]);
  });

  it("does not believe the agent about a step that nobody could check", async () => {
    const t = setup([reply([click()], true, "Gotowe"), reply([], true, "Teraz gotowe")]);
    await t.session.start(free);
    t.session.say("kliknij");
    await until(() => t.session.getState().outcome !== null);
    expect(t.prompts[1]).toContain("czy zadanie jest skończone");
    expect(t.session.getState().outcome).toMatchObject({ say: "Teraz gotowe", done: true });
    t.session.stop();
  });

  const cuts: [string, (t: ReturnType<typeof screenful>) => void][] = [
    ["Stop", (t) => t.session.stop()],
    ["a pause", (t) => t.session.pause()],
    ["a pause and Wznów", (t) => (t.session.pause(), t.session.resume())],
    ["a new task", (t) => t.session.say("jednak nie")],
    ["asking switched on", (t) => t.session.updateOptions({ ask: true })],
  ];
  it.each(cuts)("nothing of a flowing answer runs after %s", async (_, cut) => {
    const t = screenful(["Nowa", "Kosz", "Wróć"], { Nowa: () => t.screen.show("Zapisz") });
    await t.session.start(free);
    t.session.say("nowa");
    await until(() => t.screen.prompts.length === 1);
    t.screen.write('{"actions":[{"type":"click","on":"Nowa"},');
    await until(() => t.screen.clicked.length === 1);
    const { write, finish } = t.screen;
    cut(t);
    write('{"actions":[{"type":"click","on":"Nowa"},{"type":"click","on":"Kosz"},');
    finish(plan([press("Nowa"), press("Kosz"), press("Zapisz")]));
    for (let i = 0; i < 60; i++) await tick();
    expect(t.screen.clicked).toEqual(["Nowa"]);
    t.session.stop();
  });

  it.each(cuts)("a step that is being prepared does not run after %s", async (_, cut) => {
    let release: (() => void) | undefined;
    const t = screenful(["Nowa", "Kosz", "Wróć"], {}, { risk: () => new Promise((r) => (release = () => r(null))) });
    t.answers.push(plan([press("Nowa")]));
    await t.session.start(free);
    t.session.say("nowa");
    await until(() => release !== undefined);
    cut(t);
    release!();
    for (let i = 0; i < 20; i++) await tick();
    expect(t.executed).toEqual([]);
    t.session.stop();
  });

  it.each([
    ["is cut short", '{"actions":[{"type":"click","on":"Nowa"},{"type":"click","on":"Kosz"', false],
    ["turns into something else", '{"actions":[{"type":"click","on":"Kosz"},{"type":"click","on":"Kosz"}],"done":true}', false],
    ["has a step that Desk does not know", '{"actions":[{"type":"click","on":"Nowa"},{"type":"run","on":"Kosz"},{"type":"click","on":"Kosz"}],"done":true}', true],
  ])("an answer that %s runs nothing more and is not done", async (_, rest, refused) => {
    const t = screenful(["Nowa", "Kosz", "Wróć"], { Nowa: () => t.screen.show("Zapisz") });
    await t.session.start(free);
    t.session.say("nowa");
    await until(() => t.screen.prompts.length === 1);
    t.screen.write('{"actions":[{"type":"click","on":"Nowa"},');
    await until(() => t.screen.clicked.length === 1);
    t.screen.finish(rest);
    await until(() => t.screen.prompts.length === 2);
    expect(t.screen.clicked).toEqual(["Nowa"]);
    expect(t.screen.prompts[1]).toContain(refused ? "odrzucono" : "nie była poprawnym obiektem JSON");
    expect(t.screen.prompts[1]).toContain("kliknięto");
    t.session.stop();
  });

  it("a question stops the steps after it, is about a fresh picture, and a no ends the plan", async () => {
    const t = screenful(["Nowa", "Kosz", "Wróć"], { Nowa: () => t.screen.show("Wyślij", "Zamknij") }, {
      risk: async (a) => (a.type === "click" && a.why === "Wyślij" ? { kind: "send", label: "Wyślij", about: "", seen: "okno" } : null),
    });
    t.answers.push(plan([press("Nowa"), press("Wyślij"), press("Zamknij")]));
    await t.session.start({ ...free, free: true });
    t.session.say("wyślij");
    await until(() => t.session.getState().consent !== null);
    for (let i = 0; i < 20; i++) await tick();
    expect(t.screen.clicked).toEqual(["Nowa"]);
    expect(t.session.getState().consent).toMatchObject({ frame: "frame2", risk: { kind: "send", label: "Wyślij" } });
    t.session.deny();
    await until(() => t.session.getState().outcome !== null);
    expect(t.screen.clicked).toEqual(["Nowa"]);
    expect(t.session.getState().outcome).toMatchObject({ denied: true, acted: 1 });
    t.session.stop();
  });

  it("every step of the plan is asked about by itself, each on its own picture", async () => {
    const t = screenful(["Nowa", "Kosz", "Wróć"], { Nowa: () => t.screen.show("Zapisz"), Zapisz: () => t.screen.show("Koniec") });
    t.answers.push(plan([press("Nowa"), press("Zapisz")]));
    await t.session.start(opts);
    t.session.say("zapisz");
    await until(() => t.session.getState().consent !== null);
    const first = t.session.getState().consent!.frame;
    t.session.allow(false, first);
    await until(() => t.screen.clicked.length === 1 && t.session.getState().consent !== null);
    const second = t.session.getState().consent!.frame;
    expect(second).not.toBe(first);
    t.session.allow(false, first); // a late click on the first card
    for (let i = 0; i < 20; i++) await tick();
    expect(t.screen.clicked).toEqual(["Nowa"]);
    t.session.allow(false, second);
    await until(() => t.session.getState().outcome?.done === true);
    expect(t.screen.clicked).toEqual(["Nowa", "Zapisz"]);
    t.session.stop();
  });

  it("a yes does not count when the thing has moved meanwhile", async () => {
    const t = screenful(["Nowa", "Kosz", "Wróć"]);
    t.answers.push(plan([press("Nowa")]), nothing);
    await t.session.start(opts);
    t.session.say("nowa");
    await until(() => t.session.getState().consent !== null);
    t.screen.items = [...t.screen.items].reverse().map((i, n) => ({ ...i, y: 40 + n * 50 }));
    t.session.allow();
    await until(() => t.screen.prompts.length === 2);
    expect(t.executed).toEqual([]);
    expect(t.screen.prompts[1]).toContain("Nic nie wykonano");
    t.session.stop();
  });

  it("a no that comes together with new words is still a no", async () => {
    const t = screenful(["Nowa", "Kosz", "Wróć"]);
    t.answers.push(plan([press("Nowa")]), nothing);
    await t.session.start(opts);
    t.session.say("nowa");
    await until(() => t.session.getState().consent !== null);
    t.session.deny();
    t.session.say("lepiej kosz");
    await until(() => t.screen.prompts.length === 2);
    expect(t.screen.prompts[1]).toContain("użytkownik odrzucił");
    expect(t.screen.prompts[1]).toContain("Użytkownik: lepiej kosz");
    expect(t.executed).toEqual([]);
    t.session.stop();
  });

  it("in the preview it runs nothing, shows what is there and does not wait for the rest", async () => {
    const t = screenful(["Nowa", "Kosz", "Wróć"]);
    t.answers.push(plan([press("Nowa"), press("Zapisz")]));
    await t.session.start({ ...opts, preview: true });
    t.session.say("nowa");
    await until(() => t.session.getState().outcome !== null);
    expect(t.executed).toEqual([]);
    expect(t.session.getState().labels.map((l) => l.text)).toEqual(["Nowa"]);
    t.session.stop();
  });

  it("asked by the agent to look once more at a picture, it does", async () => {
    const t = setup(['{"look":true}', reply([], true, "Już widać.")]);
    await t.session.start(free);
    t.session.say("co tu jest");
    await until(() => t.session.getState().outcome?.say === "Już widać.");
    t.session.stop();
  });
});

describe("the mouse is the person's", () => {
  /** At work on an answer that does not come, its hands off the mouse. */
  async function working(extra: Partial<LiveDeps> = {}, more: Partial<LiveOptions> = {}) {
    const guards: string[] = [];
    const t = setup([], { guard: async (mode) => void guards.push(mode), ...extra });
    await t.session.start({ ...free, ...more });
    t.session.say("zrób");
    await until(() => t.prompts.length === 1);
    await t.session.checkTakeover();
    return Object.assign(t, { guards, phase: () => [t.session.getState().phase, t.session.getState().yielded] });
  }
  const still = { x: 400, y: 400, keyIdleSecs: 100 };

  it("lets go at once, comes back after 2 s of rest and looks anew", async () => {
    const t = await working();
    t.move(still);
    await t.session.checkTakeover();
    expect(t.phase()).toEqual(["paused", true]);
    await t.session.tryReturn();
    t.later(1500);
    await t.session.tryReturn();
    expect(t.phase()).toEqual(["paused", true]);
    t.move({ ...still, x: 450 }); // moves again: counted from here
    await t.session.tryReturn();
    t.later(1500);
    await t.session.tryReturn();
    expect(t.phase()).toEqual(["paused", true]);
    t.later(600);
    await t.session.tryReturn();
    expect(t.phase()).toEqual(["running", false]);
    // In between a stop has to be seen, because Desk goes on by itself.
    expect(t.guards.slice(-2)).toEqual(["yielded", "returning"]);
    await until(() => t.prompts.length === 2);
    t.session.stop();
  });

  it("waits 4 s after a key or a click, and as long as a button is held", async () => {
    for (const pressed of [{ keyIdleSecs: 3 }, { clickIdleSecs: 3 }, { held: true }]) {
      const t = await working();
      t.move({ ...still, keyIdleSecs: 0 });
      await t.session.checkTakeover();
      expect(t.phase()).toEqual(["paused", true]);
      t.move({ ...still, ...pressed });
      await t.session.tryReturn();
      t.later(3000);
      await t.session.tryReturn();
      expect(t.phase()).toEqual(["paused", true]);
      t.move({ ...still, clickIdleSecs: 4.1, keyIdleSecs: 4.1 });
      await t.session.tryReturn();
      expect(t.phase()).toEqual(["running", false]);
      t.session.stop();
    }
  });

  it("a twitch does not count", async () => {
    const t = await working();
    t.move({ x: 15, y: 13, keyIdleSecs: 100 });
    await t.session.checkTakeover();
    expect(t.phase()).toEqual(["running", false]);
    t.session.stop();
  });

  it("a pause of the person and Stop never end by themselves", async () => {
    const paused = await working();
    paused.session.pause();
    paused.later(60_000);
    await paused.session.tryReturn();
    expect(paused.phase()).toEqual(["paused", false]);
    paused.session.stop();
    paused.later(60_000);
    await paused.session.tryReturn();
    expect(paused.phase()).toEqual(["idle", false]);
    expect(paused.guards).not.toContain("returning");

    // Pressed when Desk has already let go by itself, it means the same.
    const both = await working();
    both.move(still);
    await both.session.checkTakeover();
    expect(both.guards.at(-1)).toBe("yielded");
    both.session.pause();
    expect(both.guards.at(-1)).toBe("listening");
    both.later(60_000);
    await both.session.tryReturn();
    expect(both.phase()).toEqual(["paused", false]);
    both.session.stop();
  });

  it("a pause pressed at the very moment of the return wins, also in the core", async () => {
    let let_go = () => {};
    const guards: string[] = [];
    const t = await working({
      guard: async (mode) => {
        guards.push(mode);
        if (mode === "returning") await new Promise<void>((r) => (let_go = r));
      },
    });
    t.move(still);
    await t.session.checkTakeover();
    await t.session.tryReturn();
    t.later(5000);
    const back = t.session.tryReturn();
    await until(() => guards.at(-1) === "returning");
    t.session.pause();
    let_go();
    await back;
    expect(t.phase()).toEqual(["paused", false]);
    expect(guards.at(-1)).toBe("listening");
    t.session.stop();
  });

  it("does not come back when the core has been stopped with Esc Esc", async () => {
    const t = await working({
      guard: async (mode) => {
        if (mode === "returning") throw new Error("Zatrzymano.");
      },
    });
    t.move(still);
    await t.session.checkTakeover();
    await t.session.tryReturn();
    t.later(5000);
    await t.session.tryReturn();
    expect(t.phase()).toEqual(["paused", false]);
    expect(t.prompts).toHaveLength(1);
    t.session.stop();
  });

  it("a click that met the person's hand is a pause, not a refusal of the Mac", async () => {
    let tries = 0;
    const t = setup([reply([click()]), reply([click()]), reply([], true)], {
      exec: async () => {
        if (++tries <= 2) throw new LiveTaken("Mysz się poruszyła");
      },
    });
    await t.session.start(free);
    t.session.say("kliknij");
    for (const asked of [1, 2]) {
      await until(() => t.session.getState().yielded);
      expect(t.prompts).toHaveLength(asked);
      await t.session.tryReturn();
      t.later(5000);
      await t.session.tryReturn();
    }
    await until(() => t.session.getState().outcome !== null || t.prompts.length === 3);
    expect(t.session.getState().stopReason).toBeNull();
    t.session.stop();
  });

  it("an answer that was on its way does not run after the return", async () => {
    let answer = (_: string) => {};
    let asked = 0;
    const t = setup([], { ask: () => (asked++ ? new Promise<string>(() => {}) : new Promise<string>((r) => (answer = r))) });
    await t.session.start(free);
    t.session.say("zrób");
    await until(() => asked === 1);
    await t.session.checkTakeover();
    t.move(still);
    await t.session.checkTakeover();
    await t.session.tryReturn();
    t.later(5000);
    await t.session.tryReturn();
    answer(reply([click()], true));
    await until(() => asked === 2);
    expect(t.executed).toEqual([]);
    t.session.stop();
  });
});

function optNoTakeover(): LiveOptions {
  return { ...opts, takeover: false };
}

describe("a drawing in another program", () => {
  const canvas = [100, 100, 400, 300];
  const red = { x: 20, y: 10, why: "czerwony" };
  const house = { type: "draw", why: "domek", canvas, strokes: [{ points: [[110, 110], [200, 110]] }, { points: [[110, 200]], pick: red }, { points: [[300, 300]] }] };
  const paint: LiveTarget = { app: "Paint", window: "Bez nazwy", id: 7 };
  const box = { x: 0, y: 0, w: 900, h: 600 };
  type Stroke = { from: number; x: number; shotX: number };
  function drawing(replies: string[], extra: Partial<LiveDeps> = {}) {
    const strokes: Stroke[] = [];
    const ends: { done: number; halt: "taken" | "moved" | "stopped" | null }[] = [];
    const now = { place: box as typeof box | null, readable: true, button: null as { x: number; y: number } | null, colour: "czerwony", vague: false };
    const t = setup(replies, {
      target: async () => paint,
      under: async () => paint,
      hand: {
        place: async () => now.place,
        under: async (points) => {
          if (!now.readable) throw new Error("unread");
          return points.map((p) => {
            const press = now.button !== null && p.x === now.button.x && p.y === now.button.y;
            return { press, label: press ? "Wyślij" : "", vague: now.vague, mark: p.x === red.x ? now.colour : "płótno" };
          });
        },
        stroke: async (points, at, from) => {
          strokes.push({ from, x: points[0].x, shotX: at.screenX ?? 0 });
          return ends.shift() ?? { done: 1, halt: null };
        },
      },
      ...extra,
    });
    return { ...t, strokes, ends, now };
  }

  it("is asked about once, and a refusal draws nothing", async () => {
    const t = drawing([reply([house]), reply([house])]);
    await t.session.start(opts);
    t.session.say("narysuj domek");
    await until(() => t.session.getState().consent !== null);
    expect(t.session.getState().consent).toMatchObject({ action: { type: "draw" }, target: { app: "Paint" } });
    expect(t.session.getState().consent!.text).toContain("3 kreski");
    t.session.deny();
    await until(() => t.prompts.length === 2);
    expect(t.strokes).toEqual([]);
    await until(() => t.session.getState().consent !== null);
    t.session.allow();
    await until(() => t.prompts.length === 3);
    expect(t.strokes.map((s) => s.x)).toEqual([110, 110, 300]);
    expect(t.executed).toMatchObject([{ type: "click", why: "czerwony" }]);
    expect(t.prompts[2]).toContain("narysowano „domek” (3 kreski)");
    expect(t.session.getState().drawing).toBeNull();
  });

  it("waits when the person takes the mouse, and goes on from the same place without another question", async () => {
    const t = drawing([reply([house])]);
    t.ends.push({ done: 1, halt: null }, { done: 0.4, halt: "taken" });
    await t.session.start(opts);
    t.session.say("narysuj domek");
    await until(() => t.session.getState().consent !== null);
    t.session.allow();
    await until(() => t.session.getState().phase === "paused");
    expect(t.session.getState()).toMatchObject({ yielded: false, drawing: { done: 1, total: 3, halt: "taken" } });
    // Resting hands are not a yes here: something may have been drawn by them.
    await t.session.tryReturn();
    expect(t.session.getState().phase).toBe("paused");
    // The window has moved meanwhile, and the canvas with it.
    t.now.place = { ...box, x: 50 };
    t.session.resume();
    await until(() => t.prompts.length === 2);
    expect(t.strokes.slice(2)).toEqual([{ from: 0.4, x: 110, shotX: 50 }, { from: 0, x: 300, shotX: 50 }]);
    // The person may have chosen another colour during the pause.
    expect(t.executed.map((a) => a.type === "click" && a.why)).toEqual(["czerwony", "czerwony"]);
    expect(t.prompts[1]).toContain("narysowano „domek”");
    expect(t.prompts[1]).not.toContain("Przerwano: użytkownik");
  });

  it("ends when the window has another size, and the agent hears how much is there", async () => {
    const t = drawing([reply([house])]);
    t.ends.push({ done: 0, halt: "moved" });
    await t.session.start(opts);
    t.session.say("narysuj domek");
    await until(() => t.session.getState().consent !== null);
    t.session.allow();
    await until(() => t.session.getState().drawing?.halt === "moved");
    t.now.place = { ...box, w: 500 };
    t.session.resume();
    await until(() => t.prompts.length === 2);
    expect(t.strokes).toHaveLength(1);
    expect(t.prompts[1]).toContain("jest 0 z 3 pociągnięć");
  });

  /** A dot is a click: it must not press what Desk would have asked about. */
  it("never begins or ends a stroke on a control, also one that came up meanwhile", async () => {
    const before = drawing([reply([house])]);
    before.now.button = { x: 110, y: 200 };
    await before.session.start({ ...opts, free: true });
    before.session.say("narysuj domek");
    await until(() => before.prompts.length === 2);
    expect(before.prompts[1]).toContain("na elemencie „Wyślij”");
    expect([before.strokes, before.executed]).toEqual([[], []]);

    const during = drawing([reply([house])]);
    await during.session.start(opts);
    during.session.say("narysuj domek");
    await until(() => during.session.getState().consent !== null);
    during.now.button = { x: 300, y: 300 };
    during.session.allow();
    await until(() => during.prompts.length === 2);
    expect(during.strokes).toHaveLength(2);
    expect(during.prompts[1]).toContain("jest 2 z 3 pociągnięć");
  });

  /** A button that a program draws itself and tells nobody about looks the same as a canvas. */
  it("tells the person when the program does not say what is there, and stops when that comes later", async () => {
    const told = drawing([reply([house])]);
    told.now.vague = true;
    await told.session.start({ ...opts, free: true });
    told.session.say("narysuj domek");
    await until(() => told.session.getState().consent !== null);
    expect(told.session.getState().consent).toMatchObject({ vague: true, text: expect.stringContaining("Program nie podaje") });
    told.session.allow();
    await until(() => told.strokes.length === 3);

    const later = drawing([reply([house])]);
    await later.session.start(opts);
    later.session.say("narysuj domek");
    await until(() => later.session.getState().consent !== null);
    expect(later.session.getState().consent!.vague).toBeUndefined();
    later.now.vague = true;
    later.session.allow();
    await until(() => later.prompts.length === 2);
    expect(later.strokes).toEqual([]);
  });

  it("does not draw in a window that it cannot read", async () => {
    const t = drawing([reply([house])]);
    t.now.readable = false;
    await t.session.start(opts);
    t.session.say("narysuj domek");
    await until(() => t.prompts.length === 2);
    expect(t.prompts[1]).toContain("nie może odczytać tego okna");
    expect(t.strokes).toEqual([]);
  });

  it("does not hide a risky button among the colours, and stops when one is no longer what it was", async () => {
    const risk = (kind: LiveRisk["kind"], label: string) => async (a: LiveAction) => (a.type === "click" ? { kind, label, about: "", seen: "" } : null);
    const bad = drawing([reply([house])], { risk: risk("delete", "Usuń") });
    await bad.session.start({ ...opts, ask: false });
    bad.session.say("narysuj domek");
    await until(() => bad.prompts.length === 2);
    expect(bad.prompts[1]).toContain("„Usuń” to nie wybór koloru");
    expect([bad.strokes, bad.executed]).toEqual([[], []]);

    const other = drawing([reply([house])]);
    // Also when nothing else is asked about.
    await other.session.start({ ...opts, free: true });
    other.session.say("narysuj domek");
    await until(() => other.session.getState().consent !== null);
    // Just as ordinary and just as nameless, but another button.
    other.now.colour = "zielony";
    other.session.allow();
    await until(() => other.prompts.length === 2);
    expect(other.prompts[1]).toContain("w miejscu koloru jest teraz inny przycisk");
    expect(other.executed).toEqual([]);
    expect(other.strokes).toHaveLength(1);
  });
});

describe("scrolling", () => {
  it("needs no yes, and looks for a text page by page without the agent", async () => {
    let page = 0;
    const list = () => ({
      app: "Poczta", window: "Odebrane", complete: true,
      items: ["Archiwizuj", "Odpowiedz", "Usuń", page >= 2 ? "Maj 2027" : `Strona ${page}`].map((name, i) => ({ role: i < 3 ? "button" : "text", name, state: "", x: 100, y: 100 + i * 50, w: 80, h: 40 })),
    });
    const t = setup([reply([{ type: "scroll", way: "down", until: "maj" }], true)], {
      look: async () => list(),
      exec: async (a) => void (a.type === "scroll" && page++),
    });
    await t.session.start(opts);
    t.session.say("pokaż maj");
    await until(() => t.session.getState().outcome !== null || t.prompts.length > 1);
    expect(page).toBe(2);
    expect(t.session.getState().consent).toBeNull();
  });
});
