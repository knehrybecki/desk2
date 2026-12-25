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

  it("knows the menu of the program in front and its tabs", () => {
    for (const said of ["nowa karta", "Otwórz nową kartę.", "otwórz kartę"]) {
      expect(parseQuick(said), said).toEqual(does({ kind: "menu", item: "newTab" }));
    }
    for (const said of ["wstecz", "cofnij stronę", "poprzednia strona", "wróć na poprzednią stronę"]) {
      expect(parseQuick(said), said).toEqual(does({ kind: "menu", item: "back" }));
    }
    for (const said of ["do przodu", "następna strona"]) {
      expect(parseQuick(said), said).toEqual(does({ kind: "menu", item: "forward" }));
    }
    expect(parseQuick("następna karta")).toEqual(does({ kind: "tab", step: "next" }));
    expect(parseQuick("Poprzednia karta.")).toEqual(does({ kind: "tab", step: "previous" }));
    // "dalej" is a button as often as a page.
    expect(parseQuick("dalej")).toBeNull();
  });

  it("ticks and unticks a box by its name", () => {
    expect(parseQuick("zaznacz Pamiętaj mnie")).toEqual(does({ kind: "check", name: "Pamiętaj mnie", on: true }));
    expect(parseQuick("Odznacz „Newsletter”.")).toEqual(does({ kind: "check", name: "Newsletter", on: false }));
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
    expect(offered("przewiń w duł strony")).toBeNull();
    expect(offered("pokarz numery")).toBe("Pokaż numery");
    expect(offered("włącz tryb ciemny")).toBeNull();
    expect(offered("co dzisiaj na obiad")).toBeNull();
    expect(offered("kliknij Zapisz"), "nothing to mend").toBeNull();
  });

  // Left: what the local Parakeet wrote in the trials with a synthetic voice, letter for letter.
  const command = (heard: string) => {
    const found = parseQuick(latin(heard));
    return found && sayQuick(found);
  };
  const hint = (heard: string) => {
    const found = suggestQuick(latin(heard));
    return found && sayQuick(found);
  };

  it("understands how the local model mishears volume, scrolling and numbers", () => {
    for (const [heard, meant] of [
      ["Тишей.", "Ciszej"], ["tiszej", "Ciszej"], ["Щтіж.", "Ciszej"], ["Trochę tiszej.", "Ciszej"],
      ["Wycisz dwięk.", "Wycisz"], ["Włąd dwięk.", "Włącz dźwięk"], ["Wyłącz dwięk.", "Wycisz"],
      ["Przevin w dół.", "Przewiń w dół"], ["Przewień w dół.", "Przewiń w dół"], ["przewin w dół", "Przewiń w dół"],
      ["Przewień stronę w dół.", "Przewiń w dół"], ["Przewijaj w dół.", "Przewiń w dół"], ["Skrluj w dół.", "Przewiń w dół"],
      ["przewin w dul", "Przewiń w dół"], ["Przewiń wdół.", "Przewiń w dół"],["Zied w do.", "Przewiń w dół"], ["Zjeć na dół.", "Przewiń w dół"], ["Zjet na du.", "Przewiń w dół"],
      ["Przewień w górę.", "Przewiń w górę"], ["Przewim na początek strony.", "Przewiń na sam początek"],
      ["Przewin na sam duchu.", "Przewiń na sam dół"],
      ["Покаж номеры.", "Pokaż numery"], ["Pokarz numery.", "Pokaż numery"],
    ]) {
      expect(command(heard), heard).toBe(meant);
    }
    expect(parseQuick("tiszej o dwadzieścia")).toEqual(does({ kind: "volume", step: -20 }));
  });

  it("only offers a command when what was heard is a word of its own or leaves a doubt", () => {
    for (const [heard, meant] of [
      ["Przecież.", "Ciszej"], ["Wyć.", "Wycisz"],
      ["Ведь вдо.", "Przewiń w dół"], ["Вдо.", "Przewiń w dół"], ["Идь в до.", "Przewiń w dół"], ["W dół.", "Przewiń w dół"],
      ["Przyjdź na początek strony.", "Przewiń na sam początek"], ["Wróć na górę.", "Przewiń na sam początek"],
      ["Кликни вышлий", "Kliknij wyszlij"], ["klikni Zapisz", "Kliknij Zapisz"], ["otwurz Safari", "Otwórz Safari"],
    ]) {
      expect(command(heard), heard).toBeNull();
      expect(hint(heard), heard).toBe(meant);
    }
  });

  it("neither runs nor offers anything for words that only sound alike", () => {
    for (const said of [
      "przecież mówiłem", "ale przecież nie", "Не ду.", "Вдову.", "nie ciszej", "tiszej mów", "cisza", "w domu", "na dole jest sklep",
      "zjedz obiad", "zjeść na dole", "zjet", "przewiń do widzenia", "idź do domu", "idzie na górę po schodach", "Wład ma dźwięk",
      "numery telefonów są na dole", "nie przewiń w dół", "wróć jutro",
    ]) {
      expect(command(said), said).toBeNull();
      expect(hint(said), said).toBeNull();
    }
  });

  it("never mends its way to a press, to typing, to an application or to a number", () => {
    for (const said of ["Так, кликни.", "Так", "klikni wyślij", "klikni 5", "kliknii usuń", "kliknji kup teraz", "wpis tak", "otwurz Pocztę", "pienć", "numer pienć"]) {
      expect(command(said), said).toBeNull();
    }
  });

  it("says every command in words it understands again", () => {
    for (const said of ["Głośność 30", "Ciszej", "Wycisz", "Włącz dźwięk", "Przewiń w dół", "Safari po lewej, Notatki po prawej", "Otwórz Safari", "Kliknij Zapisz", "Pokaż numery", "Nowa karta", "Wstecz", "Do przodu", "Następna karta", "Poprzednia karta", "Zaznacz Newsletter", "Odznacz Newsletter"]) {
      expect(sayQuick(parseQuick(said)!)).toBe(said);
    }
  });
});
