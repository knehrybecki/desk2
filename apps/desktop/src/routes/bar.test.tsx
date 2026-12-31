// @vitest-environment happy-dom
// The page of the bar over the system: what the person sees in it, and what it passes on to Desk's window.
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Lang } from "@/i18n";
import { makeTr } from "@/i18n/tpl";
import { barView, parseOrder, type BarState } from "@/lib/bar";
import { IDLE_STATE, type LiveState } from "@/lib/liveSession";

/** The core of Desk, with the three commands that this page may call. */
const core = vi.hoisted(() => ({
  page: { open: false, notch: null as [number, number] | null, view: "" },
  orders: [] as string[],
  sizes: [] as [number, number, boolean][],
  refuses: false,
  /** Pages that want to know when there is something new to read. */
  readers: new Set<() => void>(),
  changed() {
    this.readers.forEach((read) => read());
  },
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: Record<string, never> = {}) => {
    switch (command) {
      case "freefall_view":
        return { ...core.page };
      case "freefall_order":
        if (core.refuses) throw "Okno Desk nie odpowiada paskowi.";
        return void core.orders.push(args.order);
      case "freefall_fit":
        return void core.sizes.push([args.width, args.height, args.keyboard]);
    }
    throw new Error(`the bar may not call ${command}`);
  },
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (event: string, read: () => void) => {
    if (event === "freefall://view") core.readers.add(read);
    return () => void core.readers.delete(read);
  },
}));

import { BarPage } from "./bar";

/** The browser's layout: how tall the content of the bar is, and how much of the answers to a question is in view. */
let tall = 100;
let inView = 1;
/** Whoever watches it hears of it only when the browser draws. */
const watching = new Set<() => void>();
const draw = () => act(async () => [...watching].forEach((report) => report()));
class FakeResizeObserver {
  constructor(private report: () => void) {}
  observe() {
    watching.add(this.report);
  }
  disconnect() {
    watching.delete(this.report);
  }
}
class FakeIntersectionObserver extends FakeResizeObserver {
  constructor(seen: (entries: { intersectionRatio: number }[]) => void) {
    super(() => seen([{ intersectionRatio: inView }]));
  }
}

let root: Root;
let now = 0;
const page = () => document.querySelector<HTMLElement>(".pk")!;
const shape = () => document.querySelector<HTMLFormElement>("form")!;
const field = () => document.querySelector<HTMLInputElement>("input")!;
const text = () => shape().textContent;
const settings = () => document.querySelector(".pk-rows--wide");
const find = (name: string) =>
  [...document.querySelectorAll("button")].find((el) => (el.getAttribute("aria-label") ?? el.textContent) === name);
const button = (name: string) => {
  const found = find(name);
  if (!found) throw new Error(`no „${name}” among: ${[...document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent)}`);
  return found;
};
const click = (name: string) => act(async () => button(name).click());
const type = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), value);
  field().dispatchEvent(new Event("input", { bubbles: true }));
});
/** Both must be kept from the browser: it would load the page again, or beep. */
const kept = async (target: () => EventTarget, event: Event) => {
  let goesOn = true;
  await act(async () => void (goesOn = target().dispatchEvent(event)));
  return !goesOn;
};
const enter = () => kept(shape, new Event("submit", { bubbles: true, cancelable: true }));
const press = (key: string, more: KeyboardEventInit = {}) =>
  kept(() => window, new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more }));
/** The keyboard goes to another application, or comes back. */
const keyboard = (here: boolean) => act(async () => void window.dispatchEvent(new Event(here ? "focus" : "blur")));

/** What the page has passed on since the last look. Desk's window must understand all of it. */
const orders = () => core.orders.splice(0).map((order) => parseOrder(order) ?? `not an order: ${order}`);

const view = (live: Partial<LiveState> = {}, rest: Partial<BarState> = {}, lang: Lang = "pl") => barView(
  {
    live: { ...IDLE_STATE, ...live },
    app: "Poczta", listening: false, heard: "", stopped: false, error: "", again: false, off: false, missing: null,
    shortcut: "⌥⇧Spacja", lang,
    ...rest,
  },
  (literal, vars = {}) => makeTr(lang)(literal).replace(/\{(\w+)\}/g, (_, key: string) => String(vars[key])),
);
/** Desk's window shows something in the open bar, and the browser has not drawn it yet. */
const arrive = async (...what: Parameters<typeof view>) => {
  core.page = { ...core.page, open: true, view: JSON.stringify(view(...what)) };
  await act(async () => core.changed());
};
const show = async (...what: Parameters<typeof view>) => {
  await arrive(...what);
  await draw();
};
const close = async () => {
  core.page = { ...core.page, open: false };
  await act(async () => core.changed());
};

const shot = { path: "/tmp/1.jpg", width: 1000, height: 500, screenWidth: 1000, screenHeight: 500, pngBase64: "", targetApp: "Poczta", targetWindow: "Plan" };
const running = { phase: "running" as const, shot };
const working = { ...running, status: "looking" as const };
const consent = (typed?: string) => ({
  ...running, status: "thinking" as const,
  consent: {
    action: typed ? { type: "type" as const, text: typed, why: "" } : { type: "click" as const, x: 1, y: 1, button: "left" as const, double: false, why: "Wyślij" },
    text: "", frame: "/tmp/1.jpg", display: "", target: { app: "Poczta", window: "Plan" },
  },
});
const answered = (say: string) => ({ ...running, status: "listening" as const, outcome: { say, acted: 0, denied: false, done: true } });
const finished = (say: string) => ({ ...running, status: "listening" as const, outcome: { say, acted: 1, denied: false, done: true } });

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => tall);
  vi.spyOn(performance, "now").mockImplementation(() => (now += 1000));
  tall = 100;
  inView = 1;
  Object.assign(core, { page: { open: false, notch: [185, 32], view: "" }, orders: [], sizes: [], refuses: false });
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () => root.render(<BarPage />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the page of the bar", () => {
  it("opens over the application in front, ready to write in", async () => {
    expect(page().dataset.mode).toBe("hidden");
    await show();
    expect(page().dataset.mode).toBe("idle");
    expect(text()).toContain("Poczta");
    expect(field().placeholder).toBe("Co mam zrobić?");
    expect(document.activeElement).toBe(field());
    expect(core.sizes).toEqual([[540, 100, true]]);
  });

  it("grows out of the notch to a size that is known before the first picture", async () => {
    const from: string[] = [];
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => {
      from.push(shape().style.height);
      return tall;
    });
    await arrive();
    expect(from).toEqual(["32px"]);
    expect(shape().style.height).toBe("100px");
    expect(core.sizes).toEqual([[540, 100, true]]);
  });

  it("stays out of sight until Desk's window has something to show in it", async () => {
    core.page.open = true;
    await act(async () => core.changed());
    expect(page().dataset.mode).toBe("hidden");
    expect(text()).toBe("");
    expect(core.sizes).toEqual([]);
  });

  it("hands on what the person writes, and is empty for the next task", async () => {
    await show();
    expect(await enter()).toBe(true);
    await type("   ");
    await enter();
    expect(orders()).toEqual([{ type: "typing" }]);
    expect(find("Wyślij polecenie")).toBeUndefined();
    await type(" wyślij to ");
    expect(find("Wyślij polecenie")).toBeDefined();
    await enter();
    expect(orders()).toEqual([{ type: "say", text: "wyślij to" }]);
    expect(field().value).toBe("");
  });

  it("a task that Desk's window did not take stays in the field", async () => {
    await show();
    core.refuses = true;
    await type("wyślij to");
    await enter();
    expect(field().value).toBe("wyślij to");
  });

  it("says why Desk did not take an order, until it takes one again", async () => {
    await show();
    core.refuses = true;
    await click("Mów do Desk");
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Okno Desk nie odpowiada paskowi.");
    core.refuses = false;
    await click("Mów do Desk");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    // Also in the small form, where there is only one line.
    await show(running);
    core.refuses = true;
    await click("Zatrzymaj");
    expect(document.querySelector(".pk-status")?.textContent).toBe("Okno Desk nie odpowiada paskowi.");
  });

  it("takes a long text, but never one that the core would refuse to pass on", async () => {
    await show();
    const longest = field().maxLength;
    expect(longest).toBeGreaterThanOrEqual(5000);
    const core = readFileSync("src-tauri/src/freefall/mailbox.rs", "utf8");
    const kilobytes = Number(/LONGEST_ORDER: usize = (\d+) \* 1024;/.exec(core)?.[1]);
    // The characters that take the most room: JSON writes each of them as six.
    const order = JSON.stringify({ type: "say", text: "\u0001".repeat(longest) });
    expect(order.length).toBeLessThanOrEqual(kilobytes * 1024);
  });

  it("shows what it hears, and the microphone goes on and off", async () => {
    await show();
    expect(button("Mów do Desk").getAttribute("aria-pressed")).toBe("false");
    expect(button("Mów do Desk").title).toBe("Mów do Desk");
    await click("Mów do Desk");
    expect(orders()).toEqual([{ type: "listen", on: true }]);
    await show({}, { listening: true });
    expect(page().dataset.listening).toBe("true");
    expect(field().placeholder).toBe("Słucham");
    const words = () => document.querySelector(".pk-heard")?.textContent;
    expect([words(), field().dataset.covered]).toEqual([undefined, "false"]);
    // In the place of the empty field, which stays there to be written in.
    await show({}, { listening: true, heard: "dopisz godzinę" });
    expect([words(), field().dataset.covered]).toEqual(["dopisz godzinę", "true"]);
    expect(button("Przestań słuchać").getAttribute("aria-pressed")).toBe("true");
    expect(button("Przestań słuchać").title).toBe("Przestań słuchać");
    await click("Przestań słuchać");
    // Enter says the same: I have said it all.
    await enter();
    expect(orders()).toEqual([{ type: "listen", on: false }, { type: "listen", on: false }]);
  });

  it("whoever starts to write while it listens, writes: the heard words do not count", async () => {
    await show({}, { listening: true });
    expect(document.activeElement).toBe(field());
    const before = field();
    await show({}, { listening: true, heard: "usuń wszystko" });
    expect(field()).toBe(before);
    expect(document.activeElement).toBe(before);
    await type("w");
    await type("wy");
    expect(orders()).toEqual([{ type: "typing" }]);
    // At once, without waiting for Desk's window.
    expect(text()).not.toContain("usuń wszystko");
    expect(field().value).toBe("wy");
    expect(page().dataset.listening).toBe("false");
  });

  it("whoever has started to write before the microphone was on, writes too", async () => {
    await show();
    await type("w");
    await show({}, { listening: true });
    await type("wy");
    expect(orders()).toEqual([{ type: "typing" }]);
  });

  it("speaking instead of the text that was started drops that text", async () => {
    await show();
    await type("wy");
    await click("Mów do Desk");
    expect(field().value).toBe("");
  });

  it("gets small while Desk works, gives the keyboard back and can stop it", async () => {
    await show();
    tall = 64;
    await show(working);
    expect(text()).toBe("Patrzę na ekran");
    expect(core.sizes.at(-1)).toEqual([350, 64, false]);
    expect(button("Zatrzymaj").title).toBe("Zatrzymaj (dwa razy Esc)");
    await click("Zatrzymaj");
    expect(orders()).toEqual([{ type: "stop" }]);
  });

  it("asks before it clicks, and passes on exactly one of the three answers", async () => {
    await show(consent());
    expect(text()).toContain("Kliknąć „Wyślij”?");
    expect(text()).toContain("Okno „Plan”");
    // Nothing that Enter or Space could press by accident.
    expect(document.activeElement).toBe(document.body);
    expect(core.sizes.at(-1)?.[2]).toBe(false);
    await click("Kliknij");
    await click("Nie klikaj");
    await click("Nie pytaj więcej");
    expect(orders()).toEqual([
      { type: "answer", allow: true, always: false, frame: "/tmp/1.jpg" },
      { type: "answer", allow: false, always: false, frame: "/tmp/1.jpg" },
      { type: "answer", allow: true, always: true, frame: "/tmp/1.jpg" },
    ]);
    await click("Zatrzymaj");
    expect(orders()).toEqual([{ type: "stop" }]);
  });

  it("a click that was meant for something else, just when the question came up, is no answer", async () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(5000);
    await show(consent());
    clock.mockReturnValue(5300);
    await click("Kliknij");
    await click("Nie pytaj więcej");
    expect(orders()).toEqual([]);
    clock.mockReturnValue(5600);
    await click("Kliknij");
    expect(orders()).toHaveLength(1);
    // The next question starts the clock again, and not before it is drawn.
    const next = consent("10:00");
    next.consent.frame = "/tmp/2.jpg";
    await arrive(next);
    clock.mockReturnValue(9000);
    await click("Wpisz");
    await draw();
    await click("Wpisz");
    expect(orders()).toEqual([]);
  });

  it("a busy Mac draws the question late: that time does not count, nobody has seen the answers yet", async () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(5000);
    inView = 0;
    await show(consent());
    clock.mockReturnValue(6000);
    await click("Kliknij");
    // The shape still grows around them.
    inView = 0.6;
    await draw();
    clock.mockReturnValue(7000);
    await click("Kliknij");
    inView = 1;
    await draw();
    clock.mockReturnValue(7300);
    await click("Kliknij");
    expect(orders()).toEqual([]);
    clock.mockReturnValue(7500);
    await click("Kliknij");
    expect(orders()).toHaveLength(1);
  });

  it("shows the whole text it is going to type, line by line", async () => {
    const letter = "Cześć Aniu,\nspotykamy się w poniedziałek o 10:00 w sali na parterze.";
    await show(consent(letter));
    expect(text()).toContain(letter);
  });

  it("says who is in control after the person moved the mouse, and goes on when asked", async () => {
    await show({ ...running, phase: "paused" });
    expect(text()).toContain("Teraz sterujesz Ty");
    expect(document.querySelector(".pk-sub")).toBeNull();
    expect(core.sizes.at(-1)?.[2]).toBe(false);
    await click("Wznów");
    await click("Zatrzymaj");
    expect(orders()).toEqual([{ type: "resume" }, { type: "stop" }]);
  });

  it("a finished task is one line with a check", async () => {
    await show(finished("Wysłane."));
    expect(text()).toBe("Wysłane.");
    expect(document.querySelector(".pk-check")).not.toBeNull();
    expect(core.sizes.at(-1)?.slice(0, 1)).toEqual([350]);
    expect(find("Zatrzymaj")).toBeUndefined();
    await show({}, { stopped: true });
    expect(text()).toBe("Zatrzymane");
    expect(document.querySelector(".pk-check")).toBeNull();
  });

  it("an answer stays with a place for the next question, and can be closed with the mouse", async () => {
    await show(answered("Brakuje godziny spotkania."));
    expect(text()).toContain("Brakuje godziny spotkania.");
    expect(field().placeholder).toBe("Dopowiedz coś");
    // Whoever reads it works in another application.
    await keyboard(false);
    expect(orders()).toEqual([]);
    await click("Zamknij");
    expect(orders()).toEqual([{ type: "leave" }]);
  });

  it("asks for the permissions that are missing", async () => {
    await show({}, { missing: { screen: false, accessibility: true } });
    const rows = [...document.querySelectorAll("li")].map((li) => li.textContent);
    expect(rows).toEqual(["Nagrywanie ekranuwidzi to, co TyWłącz", "Dostępnośćklika i piszeWłączone"]);
    expect(text()).toContain("Po włączeniu macOS poprosi o ponowne otwarcie Desk.");
    await click("Włącz");
    await click("Zamknij");
    expect(orders()).toEqual([{ type: "permission", id: "screen" }, { type: "leave" }]);
  });

  it("leads to the switch in Options when control of the computer is off", async () => {
    await show({}, { off: true });
    await click("Włącz w Ustawieniach");
    await click("Zamknij");
    expect(orders()).toEqual([{ type: "settings", tab: "browser" }, { type: "leave" }]);
  });

  it("tells what went wrong, and tries again when there is something to try", async () => {
    await show({}, { error: "Agent nie odpowiedział", again: true });
    expect(text()).toContain("Agent nie odpowiedział");
    await click("Spróbuj ponownie");
    await click("Zakończ");
    expect(orders()).toEqual([{ type: "retry" }, { type: "leave" }]);
    await show({}, { error: "Sesja przerwała się przez błąd." });
    expect(find("Spróbuj ponownie")).toBeUndefined();
    expect(find("Zakończ")).toBeDefined();
  });

  it("its settings change this session at once", async () => {
    await show({ options: { ...IDLE_STATE.options, ask: true, takeover: false, draw: true } });
    expect(settings()).toBeNull();
    await click("Ustawienia paska");
    expect(button("Ustawienia paska").getAttribute("aria-expanded")).toBe("true");
    // Whoever lets Desk look at the screen should know who sees it.
    expect(settings()!.textContent).toContain("Ekran oglądaClaude");
    await click("Pytaj przed kliknięciem i pisaniem");
    await click("Pauza, gdy ruszysz myszą lub klawiaturą");
    await click("Rysuj podpisy na ekranie");
    await click("⌥⇧Spacja");
    expect(orders()).toEqual([
      { type: "options", ask: false }, { type: "options", takeover: true }, { type: "options", draw: false },
      { type: "settings", tab: "shortcuts" },
    ]);
  });

  it("the settings make room for the next task", async () => {
    await show(answered("Brakuje godziny spotkania."));
    await click("Ustawienia paska");
    expect(text()).not.toContain("Brakuje godziny spotkania.");
    await type("dopisz ją");
    await enter();
    expect(settings()).toBeNull();
    // A task may also come by voice.
    await click("Ustawienia paska");
    await show(working);
    await show(answered("Dopisane?"));
    expect(settings()).toBeNull();
    expect(text()).toContain("Dopisane?");
  });

  it("the settings stay open when the microphone goes off", async () => {
    await show({}, { listening: true });
    await click("Ustawienia paska");
    await show();
    expect(settings()).not.toBeNull();
  });

  it("Esc closes the settings first, then the bar", async () => {
    await show();
    await click("Ustawienia paska");
    expect(await press("Escape")).toBe(true);
    expect(settings()).toBeNull();
    expect(orders()).toEqual([]);
    // This one belongs to the keyboard's own list of characters.
    await press("Escape", { isComposing: true });
    expect(await press("a")).toBe(false);
    expect(orders()).toEqual([]);
    expect(await press("Escape")).toBe(true);
    expect(orders()).toEqual([{ type: "leave" }]);
  });

  it("an empty bar goes away when the person goes to another application", async () => {
    await show();
    await keyboard(false);
    expect(orders()).toEqual([{ type: "leave" }]);
  });

  it("stays when there is something in it that the person may come back to", async () => {
    await show();
    await type("wyślij");
    await keyboard(false);
    await keyboard(true);
    await type("");
    await click("Ustawienia paska");
    await keyboard(false);
    expect(orders()).toEqual([{ type: "typing" }]);
  });

  it("listens on while the person works in another application, and goes away once nobody speaks", async () => {
    await show({}, { listening: true });
    await keyboard(false);
    await keyboard(true);
    await show();
    expect(orders()).toEqual([]);
    await show({}, { listening: true });
    await keyboard(false);
    expect(orders()).toEqual([]);
    await show();
    expect(orders()).toEqual([{ type: "leave" }]);
  });

  it("waits for the task after the person has given the permissions in System Settings", async () => {
    await show({}, { missing: { screen: false, accessibility: true } });
    await keyboard(false);
    await show();
    expect(orders()).toEqual([]);
  });

  it("the field gets the keyboard whenever the bar does", async () => {
    await show(answered("Brakuje godziny spotkania."));
    field().blur();
    await keyboard(true);
    expect(document.activeElement).toBe(field());
  });

  it("pressing something in it leaves the keyboard in the field, and the answer can be marked and copied", async () => {
    await show(answered("Brakuje godziny spotkania."));
    const pressed = (el: Element) => el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(pressed(button("Mów do Desk"))).toBe(false);
    expect(pressed(field())).toBe(true);
    expect(pressed(document.querySelector(".pk-answer")!)).toBe(true);
  });

  it("has the menu of the browser only where there is a text to change", async () => {
    await show();
    const asked = (el: Element) => el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(asked(shape())).toBe(false);
    expect(asked(field())).toBe(true);
  });

  it("is as tall as its content", async () => {
    await show(answered("Brakuje godziny spotkania."));
    expect(shape().style.height).toBe("100px");
    tall = 212;
    await draw();
    expect(shape().style.height).toBe("212px");
    expect(core.sizes.at(-1)).toEqual([540, 212, true]);
  });

  it("goes back into the notch with nothing left in it, and starts anew the next time", async () => {
    await show(answered("Numer konta: 12 3456."));
    await type("a teraz");
    await click("Ustawienia paska");
    tall = 212;
    await draw();
    core.sizes = [];
    await close();
    // To the browser, what is no longer there is of no size.
    tall = 0;
    await draw();
    expect(page().dataset.mode).toBe("hidden");
    expect(text()).toBe("");
    expect(shape().style).toMatchObject({ width: "185px", height: "32px" });
    expect(core.sizes).toEqual([]);
    tall = 100;
    await show();
    expect(field().value).toBe("");
    expect(settings()).toBeNull();
    // Desk opens the window in its first size every time.
    expect(core.sizes).toEqual([[540, 100, true]]);
  });

  it("on a display without a notch it slides out of its edge", async () => {
    core.page.notch = null;
    await show();
    expect(page().style.getPropertyValue("--pk-top")).toBe("32px");
    await close();
    expect(shape().style.height).toBe("0px");
  });

  it("leaves nothing behind when it goes away", async () => {
    await show(consent());
    expect([core.readers.size, watching.size]).toEqual([1, 2]);
    await act(async () => root.unmount());
    expect([core.readers.size, watching.size]).toEqual([0, 0]);
  });

  it("keeps its text below a taller notch", async () => {
    await show();
    expect(page().style.getPropertyValue("--pk-top")).toBe("32px");
    core.page.notch = [204, 38];
    await show(working);
    expect(page().style.getPropertyValue("--pk-top")).toBe("38px");
  });

  it("speaks the language of Desk", async () => {
    const polish = /[ąćęłńóśźż]|Zamknij|Dopowiedz|Wznów|Zakończ/i;
    const all = () => shape().outerHTML.replace(/Wyślij|Poczta|Plan/g, "");
    const states: Parameters<typeof view>[] = [
      [{}, {}], [{}, { listening: true }], [working], [consent()], [{ ...running, phase: "paused" }], [answered("Two.")],
      [{}, { missing: { screen: false, accessibility: true } }], [{}, { off: true }], [{}, { error: "Agent", again: true }],
    ];
    for (const [live, rest] of states) {
      await show(live, { shortcut: "⌥⇧Space", ...rest }, "en");
      expect(all()).not.toMatch(polish);
    }
    await show({}, { shortcut: "⌥⇧Space" }, "en");
    await click("Bar settings");
    expect(all()).not.toMatch(polish);
    expect(document.documentElement.lang).toBe("en");
    expect(field().placeholder).toBe("What should I do?");
  });
});
