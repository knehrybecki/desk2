import { describe, expect, it } from "vitest";
import { eveningOrder } from "@desk2/protocol";

describe("\"Done for today\" said or written", () => {
  it.each(["Kończę na dziś", "kończę na dziś.", "Kończe na dzisiaj!", "Hej Desk, kończę na dziś", "Dobra, kończę na dziś", "Kończę na dziś, do jutra", "Done for today", "I’m done for today.", "Done for the day, until the morning"])("%s", (said) => {
    expect(eveningOrder(said)).toEqual({ does: "finish" });
  });

  it.each([
    ["Kończę na dziś, do ósmej", 8], ["Kończę na dziś do ósmej rano.", 8], ["kończę na dziś, do 8", 8], ["Kończę na dziś, do 6:00", 6], ["Kończę na dziś do godziny 5.00", 5],
    ["Kończę na dziś, cisza do dziewiątej", 9], ["Kończę na dziś do siódmej zero zero", 7], ["Done for today, until eight", 8], ["Done for today until 8 a.m.", 8], ["done for today till nine o'clock", 9],
  ])("%s", (said, hour) => {
    expect(eveningOrder(said)).toEqual({ does: "finish", hour });
  });

  it.each(["Kończę na dziś, do dziesiątej", "Kończę na dziś, do 4", "Kończę na dziś, do 7:30", "Kończę na dziś do wpół do ósmej", "Kończę na dziś do ósmej wieczorem", "Kończę na dziś do siódmej trzydzieści", "Kończę na dziś do północy", "Done for today until 8 pm", "Done for today until noon", "Kończę na dziś do dwudziestej drugiej"])("%s: no such hour", (said) => {
    expect(eveningOrder(said)).toEqual({ does: "refuse" });
  });

  it.each(["Wracam", "Już wracam.", "Wróciłem", "wróciłam", "I'm back", "I’m back!", "I am back"])("%s", (said) => {
    expect(eveningOrder(said)).toEqual({ does: "back" });
  });

  it.each([
    ["Wychodzę na godzinę", "hour", 60],
    ["Wracam za godzinę.", "hour", 60],
    ["Nie ma mnie przez 1h", "hour", 60],
    ["Stepping away for an hour", "hour", 60],
    ["Back in 1 hour", "hour", 60],
    ["Wychodzę na dwie godziny", "hours", 120],
    ["Wracam za 3 godziny", "hours", 180],
    ["Wychodzę na 4 godziny", "hours", 240],
    ["Out for 3 hours", "hours", 180],
  ])("%s -> timed away", (said, mode, durationMin) => {
    expect(eveningOrder(said)).toEqual({ does: "finish", mode, durationMin });
  });

  it.each(["Wychodzę na 6 godzin", "Wracam za pół godziny", "Out for 10 hours", "Back in 30 minutes"])("%s: unsupported duration", (said) => {
    expect(eveningOrder(said)).toEqual({ does: "refuse", reason: "duration" });
  });

  it.each(["", "Kończę", "Kończę na dziś pracę nad koszykiem", "Kończę na dziś, do zrobienia zostały testy", "Czy kończę na dziś?  Sprawdź zadania", "Wracam do koszyka", "Kiedy wracam", "Napisz: kończę na dziś", "I'm back on the cart", "We are done for today with the tests", "Wychodzę na spacer", "Leaving for lunch", "dziś", `Kończę na dziś ${"x".repeat(200)}`])("%s: for the agent", (said) => {
    expect(eveningOrder(said)).toBeNull();
  });
});
