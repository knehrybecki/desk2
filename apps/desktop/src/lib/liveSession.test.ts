import { describe, expect, it } from "vitest";
import type { ScreenCapture } from "@desk2/protocol";
import { LiveBlocked, LiveSession, type LiveDeps, type LiveOptions, type LiveRisk, type LiveTarget } from "./liveSession";
import type { LiveAction, LiveHistoryEntry } from "./screenLive";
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
    guard: async (mode) => void calls.guard.push(mode),
    every: () => () => {},
    now: () => (clock += 10),
    settle: async () => {},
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
    expect(t.session.getState().outcome).toEqual({ say: "Gotowe. Wiadomość wysłana.", acted: 1, denied: false, done: true });
    t.session.say("czego brakuje?");
    expect(t.session.getState().outcome).toBeNull();
    await until(waiting);
    expect(t.session.getState().outcome).toEqual({ say: "Brakuje godziny.", acted: 0, denied: false, done: true });
    t.session.say("wyślij jeszcze raz");
    await until(() => t.session.getState().consent !== null);
    t.session.deny();
    await until(waiting);
    expect(t.session.getState().outcome).toEqual({ say: "Nie klikam.", acted: 0, denied: true, done: true });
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
      reply([click()]), reply([{ type: "type", text: "10:00" }]), reply([{ type: "open", app: "Kalendarz" }], true), reply([click()], true),
    ]);
    await t.session.start({ ...opts, free: true });
    t.session.say("dopisz godzinę");
    await until(() => t.executed.length === 3);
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
    const r = rules({ open: planned() });
    let captures = 0;
    const t = setup([reply([], true, "Tu jest raport.")], { rules: r.deps, capture: async () => (captures++, shot) });
    await t.session.start(opts);
    t.session.say("otwórz Safari");
    await until(() => t.session.getState().outcome !== null);
    expect(r.ran).toEqual([1]);
    expect(captures).toBe(0);
    expect(t.prompts).toEqual([]);
    expect(t.session.getState().outcome).toEqual({ say: "Zrobione", acted: 1, denied: false, done: true });
    t.session.say("co tu widać");
    await until(() => t.session.getState().outcome?.say === "Tu jest raport.");
    // The agent has not heard anything yet, so it gets the protocol now, and what Desk has done meanwhile.
    expect(t.prompts[0]).toContain('"say"');
    expect(t.prompts[0]).toContain("Desk sam wykonał „otwórz Safari”: Zrobione");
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
    expect(t.session.getState().outcome).toEqual({ say: "To pole hasła. Desk nic w nim nie wpisuje.", acted: 0, denied: false, done: true });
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
    expect(t.session.getState().outcome).toMatchObject({ say: "Nie wiem, czy kliknięcie zadziałało.", done: true });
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
    const t = setup([], {
      look: async () => listedOne,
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

  it("does not act on a yes when nobody can compare what was asked about", async () => {
    const t = setup([reply([click()]), reply([], true, "Gotowe")], {
      risk: async () => ({ kind: "unnamed", label: "", about: "", seen: "" }),
    });
    await t.session.start({ ...opts, ask: false, free: true });
    t.session.say("zrób to");
    await until(() => t.session.getState().consent !== null);
    t.session.allow();
    await until(() => t.prompts.length === 2);
    expect(t.executed).toEqual([]);
    expect(t.prompts[1]).toContain("Nie ponawiaj");
    t.session.stop();
  });

  it("asks when the core cannot tell what a step does", async () => {
    const t = setup([reply([click()]), reply([], true, "Gotowe")], {
      risk: async () => {
        throw new Error("no permission");
      },
    });
    await t.session.start({ ...opts, ask: false });
    t.session.say("kliknij");
    await until(() => t.session.getState().consent !== null);
    expect(t.session.getState().consent?.risk).toEqual({ kind: "unnamed", label: "", about: "" });
    t.session.deny();
    await until(() => t.prompts.length === 2);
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
    const t = setup([reply([click()], true), reply([click()], true)]);
    await t.session.start({ ...opts, takeover: false, freeClicks: true });
    t.session.say("kliknij");
    await until(() => t.executed.length === 1);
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
    const t = setup([reply([click(100, 100, "Wyślij")], true)], { exec: () => new Promise<void>((r) => (release = r)) });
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
    expect(t.prompts[1]).toContain("Okno docelowe zmieniło się");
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
    const t = setup([reply([click(10, 10)], true)], { target: async () => current });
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
    const t = setup([reply([{ type: "open", app: "Kalendarz" }], true)], { target: async () => current });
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
    expect(t.prompts[1]).toContain("Okno docelowe zmieniło się");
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
    const t = setup([reply([click(10, 10)], true), reply([click(20, 20)], true)]);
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

    const asked = setup([reply([click(10, 10)]), reply([click(20, 20)], true)]);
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

function optNoTakeover(): LiveOptions {
  return { ...opts, takeover: false };
}
