import { describe, expect, it } from "vitest";
import { latin, parseQuick, sayQuick, spokenNumber, suggestQuick, type QuickIntent } from "./quickCommands";

const does = (intent: QuickIntent) => ({ kind: "do", intent });

describe("what a local model wrote in Cyrillic", () => {
  it("is read as the Polish sounds", () => {
    expect(latin("Так")).toBe("Tak");
    expect(latin("Не кликай.")).toBe("Nie klikaj.");
    expect(latin("Głośność 30")).toBe("Głośność 30");
  });
});

describe("numbers said aloud", () => {
  it("reads words and digits", () => {
    for (const [said, n] of [["pięć", 5], ["Pięć", 5], ["5", 5], ["zero", 0], ["trzynaście", 13], ["trzydzieści", 30], ["dwadzieścia trzy", 23], ["sto", 100], ["sto dwanaście", 112], ["jedynka", 1]] as const) {
      expect(spokenNumber(said), said).toBe(n);
    }
    for (const said of ["pięć osób", "dwadzieścia zero", "sto zero", "kilka", "", "piąty"]) expect(spokenNumber(said), said).toBeNull();
  });
});

describe("quick commands", () => {
  it("sets the volume", () => {
    for (const said of ["głośność 30", "Głośność trzydzieści.", "ustaw głośność na 30%", "głośność na trzydzieści procent"]) {
      expect(parseQuick(said), said).toEqual(does({ kind: "volume", level: 30 }));
    }
    expect(parseQuick("ciszej")).toEqual(does({ kind: "volume", step: -10 }));
    expect(parseQuick("Trochę głośniej!")).toEqual(does({ kind: "volume", step: 10 }));
    expect(parseQuick("głośniej o 20")).toEqual(does({ kind: "volume", step: 20 }));
    expect(parseQuick("wycisz")).toEqual(does({ kind: "volume", mute: true }));
    expect(parseQuick("włącz dźwięk")).toEqual(does({ kind: "volume", mute: false }));
    expect(parseQuick("głośność 300")).toBeNull();
  });

  it("puts windows left and right", () => {
    expect(parseQuick("Safari po lewej, Notatki po prawej.")).toEqual(does({ kind: "arrange", left: "Safari", right: "Notatki" }));
    expect(parseQuick("daj Notatki po prawej stronie a Safari po lewej")).toEqual(does({ kind: "arrange", left: "Safari", right: "Notatki" }));
    expect(parseQuick("Google Chrome na lewo")).toBeNull();
    expect(parseQuick("Google Chrome po lewej")).toEqual(does({ kind: "arrange", left: "Google Chrome" }));
    expect(parseQuick("to jest po lewej")).toBeNull();
  });

  it("scrolls", () => {
    expect(parseQuick("przewiń w dół")).toEqual(does({ kind: "scroll", to: "down" }));
    expect(parseQuick("Przewiń w górę.")).toEqual(does({ kind: "scroll", to: "up" }));
    expect(parseQuick("przewiń na sam dół")).toEqual(does({ kind: "scroll", to: "bottom" }));
    expect(parseQuick("zjedź na początek strony")).toEqual(does({ kind: "scroll", to: "top" }));
  });

  it("opens, clicks and types with the names as they were said", () => {
    expect(parseQuick("Otwórz Safari.")).toEqual(does({ kind: "open", app: "Safari" }));
    expect(parseQuick("uruchom aplikację Żółwik")).toEqual(does({ kind: "open", app: "Żółwik" }));
    expect(parseQuick("kliknij „Zapisz”")).toEqual(does({ kind: "click", name: "Zapisz" }));
    expect(parseQuick("naciśnij przycisk Zaloguj się")).toEqual(does({ kind: "click", name: "Zaloguj się" }));
    expect(parseQuick("wpisz Dzień dobry, pani Zosiu.")).toEqual(does({ kind: "type", text: "Dzień dobry, pani Zosiu" }));
    expect(parseQuick("wpisz Jan w polu Imię")).toEqual(does({ kind: "type", text: "Jan", field: "Imię" }));
    expect(parseQuick("wpisz moje hasło")).toEqual(does({ kind: "type", text: "moje hasło" }));
  });

  it("knows the numbers on the screen", () => {
    expect(parseQuick("pokaż numery")).toEqual({ kind: "numbers" });
    expect(parseQuick("Numery.")).toEqual({ kind: "numbers" });
    expect(parseQuick("Pięć.")).toEqual({ kind: "number", n: 5, click: false });
    expect(parseQuick("numer dwadzieścia jeden")).toEqual({ kind: "number", n: 21, click: false });
    expect(parseQuick("kliknij 5")).toEqual({ kind: "number", n: 5, click: true });
    expect(parseQuick("schowaj numery")).toEqual({ kind: "stop" });
  });

  it("takes an ordinary sentence for what it is", () => {
    for (const said of [
      "włącz tryb ciemny", "włącz muzykę", "otwórz i sprawdź co tam jest", "otwórz mi proszę tamten dokument z wczoraj",
      "napisz do Anny, że się spóźnię", "jaka jest teraz głośność", "pięć osób przyjdzie jutro", "przewiń mi to wszystko na potem",
      "czy możesz kliknąć zapisz", "po lewej stronie jest menu i po prawej też", "",
    ]) {
      expect(parseQuick(said), said).toBeNull();
    }
  });

  it("offers the closest command without running it", () => {
    const offered = (said: string) => {
      const command = suggestQuick(said);
      return command && sayQuick(command);
    };
    expect(offered("głośno trzydzieści")).toBe("Głośność 30");
    expect(offered("przewin w dul")).toBeNull();
    expect(offered("przewiń w duł strony")).toBeNull();
    expect(offered("pokarz numery")).toBe("Pokaż numery");
    expect(offered("włącz tryb ciemny")).toBeNull();
    expect(offered("co dzisiaj na obiad")).toBeNull();
    expect(offered("kliknij Zapisz"), "nothing to mend").toBeNull();
  });

  it("says every command in words it understands again", () => {
    for (const said of ["Głośność 30", "Ciszej", "Wycisz", "Włącz dźwięk", "Przewiń w dół", "Safari po lewej, Notatki po prawej", "Otwórz Safari", "Kliknij Zapisz", "Pokaż numery"]) {
      expect(sayQuick(parseQuick(said)!)).toBe(said);
    }
  });
});
