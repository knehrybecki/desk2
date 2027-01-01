import { holdState, type HoldState } from "./dictation";
import { describe, expect, it } from "vitest";
import type { ScreenCapture } from "@desk2/protocol";
import { makeTr } from "@/i18n/tpl";
import { tplPl } from "@/i18n/tpl.pl";
import { barMarks, barView, parseOrder, waitingLine, type BarState } from "./bar";
import { IDLE_STATE, type LiveState, type LiveTarget } from "./liveSession";
import type { LiveAction } from "./screenLive";

const shot: ScreenCapture = {
  path: "/tmp/live-1.png", width: 1000, height: 500, screenWidth: 2000, screenHeight: 1000, pngBase64: "x".repeat(500),
  targetApp: "Poczta", targetWindow: "Plan na poniedziałek",
};
const known = new Set(Object.values(tplPl));
/** Fails on a text that has no English version. */
const tr = (text: string, vars: Record<string, string | number> = {}) => {
  expect([...known], `missing from tpl.pl.ts: ${text}`).toContain(text);
  return text.replace(/\{(\w+)\}/g, (slot, k: string) => String(vars[k] ?? slot));
};
const state = (live: Partial<LiveState> = {}, rest: Partial<BarState> = {}): BarState => ({
  live: { ...IDLE_STATE, ...live },
  app: "Finder", listening: false, heard: "", stopped: false, error: "", again: false, off: false, missing: null,
  shortcut: "⌥⇧Spacja", lang: "pl",
  ...rest,
});
const view = (live: Partial<LiveState> = {}, rest: Partial<BarState> = {}) => barView(state(live, rest), tr);
const running = { phase: "running" as const, shot };
const click = (over: Partial<Extract<LiveAction, { type: "click" }>> = {}): LiveAction => ({
  type: "click", x: 1, y: 2, button: "left", double: false, why: "Wyślij", ...over,
});
const front = { app: "Poczta", window: "Plan na poniedziałek" };
const consent = (action: LiveAction, target: LiveTarget | null = front) => ({
  ...running, status: "thinking" as const, consent: { action, text: "", frame: shot.path, display: "2000x1000", target },
});

describe("what the bar shows", () => {
  it("waits for a task over the application in front", () => {
    expect(view()).toMatchObject({ mode: "idle", app: "Finder", text: "", listening: false });
    expect(view({}, { listening: true })).toMatchObject({ mode: "listening", text: "", listening: true });
    expect(view({}, { listening: true, heard: "dopisz godzinę" })).toMatchObject({ mode: "listening", text: "dopisz godzinę" });
    // Not over the one of the last task.
    expect(view({ ...running, status: "listening" })).toMatchObject({ mode: "idle", app: "Finder" });
  });

  it("says in one line what Desk does at the moment", () => {
    const doing = (action: LiveAction, say?: string) =>
      view({ ...running, status: "acting", doing: action, lines: say ? [{ who: "Agent", text: say, cls: "ln-a" }] : [] }).text;
    const first = view({ ...running, shot: null, status: "looking", lines: [{ who: "Ty", text: "wyślij", cls: "ln-u" }] });
    expect(first).toMatchObject({ mode: "working", app: "Finder", text: "Patrzę na ekran" });
    // The first question of a session is told apart from the waiting for an answer.
    expect(view({ ...running, status: "connecting" }).text).toBe("Łączę z Claude");
    expect(view({ ...running, status: "thinking" }).text).toBe("Myślę");
    const later = [{ who: "Ty", text: "wyślij", cls: "ln-u" as const }, { who: "Agent", text: "Dopisuję", cls: "ln-a" as const }];
    expect(view({ ...running, status: "thinking", lines: later })).toMatchObject({ app: "Poczta", text: "Sprawdzam, co się zmieniło" });
    expect(doing(click())).toBe("Klikam „Wyślij”");
    expect(doing(click({ double: true }))).toBe("Klikam dwa razy „Wyślij”");
    expect(doing(click({ button: "right" }))).toBe("Klikam prawym przyciskiem „Wyślij”");
    expect(doing(click({ why: "" }))).toBe("Klikam");
    expect(doing({ type: "type", text: " o 10:00.", why: "" }, "Dopisuję godzinę")).toBe("Dopisuję godzinę");
    expect(doing({ type: "type", text: " o 10:00.", why: "" })).toBe("Piszę");
    expect(doing({ type: "key", key: "cmd+shift+t", why: "" })).toBe("Naciskam ⌘⇧T");
    expect(doing({ type: "key", key: "return", why: "" })).toBe("Naciskam Enter");
    expect(doing({ type: "open", app: "Safari", why: "" })).toBe("Otwieram Safari");
  });

  it("names a risky button as the program does, not as the agent calls it", () => {
    const risky = (label: string, about = "") => {
      const asked = consent(click({ why: "Anuluj" }));
      return view({ ...asked, consent: { ...asked.consent, risk: { kind: "delete", label, about } } });
    };
    expect(risky("OK", "Usunąć wszystko?")).toMatchObject({
      text: "Kliknąć „OK”?", once: true,
      detail: "Okno „Plan na poniedziałek”\nProgram pisze: „Usunąć wszystko?”\nTego nie da się cofnąć.",
    });
    expect(risky("")).toMatchObject({
      text: "Kliknąć przycisk bez nazwy?",
      detail: "Okno „Plan na poniedziałek”\nClaude opisuje to jako „Anuluj”\nTego nie da się cofnąć.",
    });
  });

  it("asks about exactly the thing it is going to do", () => {
    expect(view(consent(click()))).toMatchObject({
      mode: "consent", app: "Poczta", text: "Kliknąć „Wyślij”?", detail: "Okno „Plan na poniedziałek”",
      yes: "Kliknij", no: "Nie klikaj", frame: "/tmp/live-1.png",
    });
    expect(view(consent(click({ double: true }))).text).toBe("Kliknąć dwa razy „Wyślij”?");
    expect(view(consent(click({ button: "right" }))).text).toBe("Kliknąć prawym przyciskiem „Wyślij”?");
    expect(view(consent(click({ why: "" }))).text).toBe("Kliknąć w tym miejscu?");
    expect(view(consent({ type: "type", text: "10:00", why: "godzina" }))).toMatchObject({
      text: "Wpisać „10:00”?", detail: "Okno „Plan na poniedziałek”", yes: "Wpisz", no: "Nie wpisuj",
    });
    expect(view(consent({ type: "key", key: "cmd+return", why: "" }))).toMatchObject({
      text: "Nacisnąć ⌘Enter?", yes: "Naciśnij", no: "Nie naciskaj",
    });
    expect(view(consent({ type: "open", app: "Kalendarz", why: "" }))).toMatchObject({
      text: "Otworzyć aplikację Kalendarz?", detail: "", yes: "Otwórz", no: "Nie otwieraj",
    });
  });

  it("asks about the window that gets it, which need not be the one in front", () => {
    expect(view(consent(click(), { app: "Finder", window: "Pobrane" }))).toMatchObject({ app: "Finder", detail: "Okno „Pobrane”" });
    // The menu bar, a menu: they belong to an application and have no name.
    expect(view(consent(click(), { app: "Finder", window: "" }))).toMatchObject({ app: "Finder", detail: "" });
    // Nobody can tell: better no name than the one of the application in front.
    expect(view(consent(click(), null))).toMatchObject({ app: "", detail: "" });
  });

  it("shows the whole text before it types it, below the window, which must not end up out of sight", () => {
    const long = "Cześć Aniu, spotykamy się w poniedziałek o 10:00 w sali na parterze. Weź proszę ze sobą raport.";
    const type = { type: "type", text: long, why: "" } as const;
    expect(view(consent(type))).toMatchObject({ text: "Wpisać ten tekst?", detail: `Okno „Plan na poniedziałek”\n„${long}”` });
    expect(view(consent(type, { app: "Poczta", window: "" })).detail).toBe(`„${long}”`);
  });

  it("a finished task folds into one line with a check, anything to read or answer stays open", () => {
    const after = (say: string, acted: number, more = {}) =>
      view({ ...running, status: "listening", outcome: { say, acted, denied: false, done: true, ...more } });
    expect(after("Gotowe. Wiadomość wysłana.", 1)).toMatchObject({ mode: "done", ok: true, text: "Gotowe. Wiadomość wysłana." });
    expect(after("", 1)).toMatchObject({ mode: "done", ok: true, text: "Gotowe" });
    expect(after("Brakuje godziny spotkania.", 0)).toMatchObject({ mode: "answer", text: "Brakuje godziny spotkania." });
    expect(after("Dopisałem. Mam wysłać?", 1)).toMatchObject({ mode: "answer" });
    expect(after("Wysłane do Anny, a kopia trafiła do archiwum z datą dzisiejszą.", 2)).toMatchObject({ mode: "answer" });
    expect(after("Nie klikam. Wiadomość czeka.", 1, { denied: true })).toMatchObject({ mode: "done", ok: false });
    expect(after("", 0, { denied: true })).toMatchObject({ mode: "done", ok: false, text: "Dobrze, nie robię tego" });
    // Only ran out of ideas: that is not "done".
    expect(after("Próbuję jeszcze raz", 1, { done: false })).toMatchObject({ mode: "answer" });
    expect(after("", 0, { done: false })).toMatchObject({ mode: "answer", text: "Nie wiem, jak to zrobić. Powiedz to inaczej." });
    const pointed = { say: "", acted: 0, denied: false, done: true };
    expect(view({ ...running, status: "listening", outcome: pointed, labels: [{ x: 1, y: 1, text: "Tu" }] })).toMatchObject({
      mode: "answer", text: "Pokazuję na ekranie",
    });
  });

  it("the answer stays readable until the person starts to speak", () => {
    const answered = { ...running, status: "listening" as const, outcome: { say: "Brakuje godziny.", acted: 0, denied: false, done: true } };
    expect(view(answered, { listening: true })).toMatchObject({ mode: "answer", listening: true });
    expect(view(answered, { listening: true, heard: "dopisz" })).toMatchObject({ mode: "listening", text: "dopisz" });
  });

  it("tells when the person took over, stopped it or when something failed", () => {
    expect(view({ ...running, phase: "paused" }).mode).toBe("paused");
    expect(view({}, { stopped: true })).toMatchObject({ mode: "done", ok: false, text: "Zatrzymane" });
    expect(view({}, { error: "Agent nie odpowiedział" })).toMatchObject({
      mode: "error", text: "Nie udało się tego zrobić", detail: "Agent nie odpowiedział",
    });
    // Starting again after an error shows the work, not the old error.
    expect(view({ ...running, status: "looking" }, { error: "Agent nie odpowiedział" }).mode).toBe("working");
  });

  it("offers to try again only when there is something to try again", () => {
    expect(view({}, { error: "Agent nie odpowiedział", again: true }).yes).toBe("Spróbuj ponownie");
    expect(view({}, { error: "Sesja przerwała się przez błąd.", again: false }).yes).toBe("");
  });

  it("says which language the rest of the page should speak", () => {
    expect(view().lang).toBe("pl");
    expect(view({}, { lang: "en" }).lang).toBe("en");
  });

  it("names the permissions that are missing before anything else", () => {
    const heading = (screen: boolean, accessibility: boolean) => view({}, { missing: { screen, accessibility }, listening: true });
    expect(heading(false, false)).toMatchObject({
      mode: "permissions",
      text: "Desk nie widzi jeszcze ekranu i nie może klikać",
      permissions: [
        { id: "screen", name: "Nagrywanie ekranu", why: "widzi to, co Ty", ok: false },
        { id: "accessibility", name: "Dostępność", why: "klika i pisze", ok: false },
      ],
    });
    expect(heading(false, true)).toMatchObject({ text: "Desk nie widzi jeszcze ekranu", permissions: [{ ok: false }, { ok: true }] });
    expect(heading(true, false).text).toBe("Desk nie może jeszcze klikać ani pisać");
  });

  it("says that control of the computer is switched off in Options, where only the person can change it", () => {
    expect(view({}, { off: true, listening: true })).toMatchObject({
      mode: "off", text: "Sterowanie komputerem jest wyłączone", detail: "Desk nie patrzy teraz na ekran i niczego nie klika.",
    });
    // The permissions of macOS come after it: without this one they would change nothing.
    expect(view({}, { off: true, missing: { screen: false, accessibility: false } }).mode).toBe("off");
  });

  it("tells that macOS wants Desk to start again before it lets it see the screen", () => {
    const detail = (screen: boolean) => view({}, { missing: { screen, accessibility: false } }).detail;
    expect(detail(false)).toBe("Po włączeniu macOS poprosi o ponowne otwarcie Desk.");
    expect(detail(true)).toBe("");
  });

  it("shows the settings of this session, also after the person trusted it", () => {
    const options = { model: "Claude", ask: true, takeover: false, draw: true };
    expect(view({ ...running, options }).options).toEqual({ ask: true, takeover: false, draw: true, shortcut: "⌥⇧Spacja", speech: "needed" });
    expect(view({ ...running, options, trusted: true }).options.ask).toBe(false);
  });

  it("shows Desk for rule steps and the model name only when a model worked", () => {
    expect(view({ ...running, status: "acting", source: "Desk" }).corner).toBe("Desk");
    expect(view({ ...running, status: "acting", source: "Claude" }).corner).toBe("Claude");
    expect(view({ ...running, status: "thinking", source: null }).corner).toBeUndefined();
    expect(view({ ...running, status: "listening", source: "Desk", outcome: { say: "Gotowe", acted: 1, denied: false, done: true } }).corner).toBe("Desk");
  });

  it("never carries the picture of the screen", () => {
    expect(JSON.stringify(view(consent(click())))).not.toContain("xxxx");
  });

  it("shows held Fn dictation and screenshot question even when computer control is off", () => {
    const shown = (hold: HoldState, mac = true) => view({}, { off: true, app: "Poczta", mac, hold });
    expect(shown(holdState("dictate", "Fn", { phase: "listening" }))).toMatchObject({
      mode: "dictate", dictate: { state: "listen", title: "Słucham", hint: "Puść {x}, żeby wpisać", chord: "Fn", target: "do: Poczta" },
    });
    // The key has the name of the system it is on.
    expect(shown(holdState("dictate", "RightCtrl", { phase: "listening" }), false).dictate?.chord).toBe("Prawy Ctrl");
    expect(shown(holdState("dictate", "⌥⇧D", { phase: "listening", toggle: true })).dictate).toMatchObject({ hint: "Naciśnij {x}, żeby zakończyć", chord: "⌥⇧D" });
    expect(shown(holdState("dictate", "Fn", { phase: "listening", typed: "Cześć." })).dictate).toMatchObject({ state: "pause", title: "Słucham dalej" });
    expect(shown(holdState("question", "Fn", { phase: "listening" })).dictate).toMatchObject({ title: "Słucham i widzę ekran", hint: "Puść {x}, żeby wysłać", target: "" });
    expect(shown(holdState("question", "Fn", { phase: "recognizing", heard: "co to?" })).dictate).toMatchObject({ state: "work", title: "Wysyłam pytanie" });
    expect(shown(holdState("dictate", "Fn", { phase: "copied" }), false).dictate?.chord).toBe("Ctrl+V");
  });
});

describe("what Desk draws over the other applications", () => {
  /** An area of a wide display that stands to the left of the main one and higher. */
  const wide: ScreenCapture = { ...shot, screenX: -2013, screenY: -458, screenWidth: 1800, screenHeight: 1200 };
  const marks = (live: Partial<LiveState>) => barMarks({ ...IDLE_STATE, ...running, shot: wide, ...live });
  const area = { x: -2013, y: -458, width: 1800, height: 1200 };

  it("puts the agent's labels at their places on the screen, in points", () => {
    expect(marks({ labels: [{ x: 50, y: 10, text: "Tędy dodasz załącznik" }, { x: 100, y: 0, text: "A tu wyślesz" }] })).toEqual({
      area, target: null,
      labels: [{ x: 900, y: 120, text: "Tędy dodasz załącznik" }, { x: 1800, y: 0, text: "A tu wyślesz" }],
    });
  });

  it("shows the place of a click while it asks about it, and no longer", () => {
    const asked = { ...consent(click()), shot: wide, cursor: { x: 25, y: 50 } };
    expect(marks(asked)).toEqual({ area, labels: [], target: { x: 450, y: 600 } });
    // After the click the pointer of the Mac itself is there.
    expect(marks({ cursor: { x: 25, y: 50 } })).toBeNull();
    // Text goes where the keyboard is: Desk does not know the place.
    expect(marks({ ...consent({ type: "type", text: "10:00", why: "" }), cursor: null })).toBeNull();
  });

  it("draws nothing when there is nothing to show", () => {
    expect(marks({})).toBeNull();
    expect(barMarks(IDLE_STATE)).toBeNull();
  });

  it("starts at the main display when the picture does not say where it is from", () => {
    expect(marks({ shot, labels: [{ x: 10, y: 10, text: "Tu" }] })?.area).toEqual({ x: 0, y: 0, width: 2000, height: 1000 });
  });
});

describe("orders from the bar", () => {
  it("takes the ones it knows", () => {
    for (const order of [
      { type: "opened", voice: true }, { type: "leave" }, { type: "say", text: "wyślij" }, { type: "listen", on: false },
      { type: "typing" }, { type: "stop" }, { type: "forget" }, { type: "resume" }, { type: "retry" }, { type: "answer", allow: true, always: false, frame: "/tmp/live-1.png" },
      { type: "options", ask: false }, { type: "speech", mode: "muted" }, { type: "speech", mode: "always" }, { type: "permission", id: "screen" },
      { type: "settings", tab: "browser" }, { type: "settings", tab: "shortcuts" },
    ]) expect(parseOrder(JSON.stringify(order))).toEqual(order);
  });

  it("never takes a doubtful one for a yes", () => {
    for (const text of [
      "", "nie JSON", "null", "[]", '{"type":"click"}', '{"type":"say"}', '{"type":"say","text":"  "}',
      '{"type":"answer","allow":"yes","always":false,"frame":"f"}', '{"type":"answer","allow":true,"always":false}',
      '{"type":"options","ask":"false"}', '{"type":"speech","mode":"loud"}', '{"type":"permission","id":"camera"}', '{"type":"listen","on":1}', '{"type":"settings"}',
    ]) expect(parseOrder(text), text).toBeNull();
  });

  it("formats the one waiting line in Polish and English", () => {
    const enBase = makeTr("en");
    const trEn = (text: string, vars: Record<string, string | number> = {}) =>
      enBase(text).replace(/\{(\w+)\}/g, (slot, k: string) => String(vars[k] ?? slot));
    expect(waitingLine([], tr)).toBe("");
    expect(waitingLine([{ id: 1, text: "otwórz Safari", kind: "task" }], tr)).toBe("Czeka: „otwórz Safari”");
    expect(waitingLine([{ id: 1, text: "otwórz Safari", kind: "task" }], trEn)).toBe("Waiting: “otwórz Safari”");
    expect(waitingLine([{ id: 0, text: "nie, w Brave", kind: "fix" }, { id: 1, text: "otwórz Safari", kind: "task" }], tr)).toBe("Poprawka: „nie, w Brave” i jeszcze 1");
    expect(waitingLine([{ id: 0, text: "nie, w Brave", kind: "fix" }, { id: 1, text: "otwórz Safari", kind: "task" }], trEn)).toBe("Correction: “nie, w Brave” and 1 more");
  });
});

describe("a drawing on the bar", () => {
  const action: LiveAction = {
    type: "draw", why: "domek", canvas: { x: 100, y: 50, w: 400, h: 300 },
    strokes: [{ points: [{ x: 110, y: 60 }], pick: { x: 5, y: 5, why: "czerwony" } }, { points: [{ x: 120, y: 60 }] }],
  };
  const drawing = { what: "domek", done: 1, total: 2, app: "Paint", halt: null };

  it("is one question, with a ring around the canvas", () => {
    const asked = consent(action, { app: "Paint", window: "Bez nazwy" });
    expect(view(asked)).toMatchObject({
      mode: "consent", once: true, frame: shot.path,
      draw: { state: "ask", title: "Narysować w aplikacji Paint?", line: "domek · Kresek: 2 · wybór koloru lub pędzla: 1 × · tylko na płótnie" },
    });
    expect(view({ ...asked, consent: { ...asked.consent, vague: true } }).draw!.line).toContain("Zezwól tylko wtedy, gdy to naprawdę płótno.");
    expect(barMarks({ ...IDLE_STATE, ...asked })!.target!.ring).toEqual({ x: 200, y: 100, width: 800, height: 600 });
  });

  it("tells which stroke it is, and how to go on after a pause", () => {
    expect(view({ ...running, status: "acting", doing: action, drawing })).toMatchObject({ mode: "working", draw: { state: "draw", at: "2 z 2", part: 0.5 } });
    for (const [halt, state] of [["taken", "hold"], ["paused", "hold"], ["moved", "lost"]] as const) {
      const look = view({ phase: "paused", shot, drawing: { ...drawing, halt } });
      expect(look).toMatchObject({ mode: "paused", draw: { state } });
      expect(look.draw!.acts.map((a) => a.id)).toEqual(["go", "stop"]);
    }
    expect(parseOrder('{"type":"pause"}')).toEqual({ type: "pause" });
  });
});
