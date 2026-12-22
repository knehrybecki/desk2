import { expect, it } from "vitest";
import { spokenAnswer } from "./spokenAnswer";

const about = (text: string) => spokenAnswer(text, "Kliknąć „Wyślij”?", "Kliknij", "Nie klikaj");

it("takes the ways people say yes", () => {
  for (const yes of [
    "Tak.", "tak, tak", "Tak, klikaj!", "klikaj", "kliknij", "wpisuj", "wpisz", "Tak, wpisuj, klikaj.", "no dobra", "dalej", "zgoda",
    "możesz", "możesz klikać", "zrób to", "rób", "ok", "śmiało", "tak, kliknij wyślij",
  ]) expect(about(yes), yes).toBe("yes");
});

it("takes the ways people say no", () => {
  for (const no of ["Nie.", "nie, nie", "nie klikaj", "nie rób tego", "odrzuć"]) expect(about(no), no).toBe("no");
  expect(about("nie, kliknij Zapisz")).toBe("instead");
});

it("hears that it should not ask any more", () => {
  for (const always of ["nie pytaj", "Nie pytaj więcej.", "tak, i nie pytaj mnie więcej", "klikaj bez pytania", "rób to bez pytania"]) {
    expect(about(always), always).toBe("always");
  }
});

it("somebody else talking in the room answers nothing", () => {
  for (const other of ["taksówka już czeka", "no wiesz, jutro", "wyślij", "no", "to", "tak jutro o piątej", "kliknij zapisz", "", "zapytaj bez pytania o zgodę"]) {
    expect(about(other), other).toBe(null);
  }
});
