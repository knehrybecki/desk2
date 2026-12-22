import type { Bot, BotTrigger } from "@desk2/protocol";
import { describe, expect, it } from "vitest";
import { applyRoutineRequest, removeRoutine, routineNote, routineRequest } from "./botRoutines";

type RoutineBot = Pick<Bot, "name" | "prompt" | "triggers" | "paused">;
const at = (...crons: string[]): BotTrigger[] => crons.map((cron) => ({ kind: "schedule", cron }));
const bot = (over: Partial<RoutineBot> = {}): RoutineBot => ({ name: "tes", prompt: "Tets", triggers: [{ kind: "manual" }], paused: false, ...over });
const say = (b: RoutineBot, message: string) => applyRoutineRequest(b, routineRequest(message)!);
const after = (b: RoutineBot, message: string): RoutineBot => ({ ...b, ...say(b, message).patch });

describe("routines from a bot's chat", () => {
  it("adds a routine without the words that asked for it", () => {
    const next = after(bot(), "dodaj rutyna co 10 min siema do mnie pisz");
    expect(next.triggers).toEqual(at("*/10 * * * *"));
    expect(next.prompt).toBe("Tets\n\nRutyna (Co 10 min): siema do mnie pisz");
  });

  it("changes the routine instead of adding a second one", () => {
    const one = after(bot(), "dodaj rutyna co 10 min siema do mnie pisz");
    for (const message of ["zmien rutyne na co 1 min", "zmień na co minutę", "podmień rutynę na 1 min", "zmień rutynę co 10 min na co 1 min", "change the routine to every 1 minute"]) {
      const result = say(one, message);
      expect(result, message).toMatchObject({ kind: "changed", previous: "Co 10 min", label: "Co minutę" });
      expect(result.patch, message).toEqual({ triggers: at("* * * * *"), prompt: "Tets\n\nRutyna (Co minutę): siema do mnie pisz", paused: false });
    }
  });

  it("changes the task too when the message has a new one", () => {
    const one = after(bot(), "co 10 min siema do mnie pisz");
    expect(after(one, "zmień rutynę na co godzinę sprawdzaj nowe PR").prompt).toBe("Tets\n\nRutyna (Co godzinę): sprawdzaj nowe PR");
  });

  it("with several routines changes the named one, and never guesses", () => {
    const two = bot({ triggers: at("*/10 * * * *", "0 * * * *") });
    expect(after(two, "zmień rutynę co 10 min na co 5 min").triggers).toEqual(at("*/5 * * * *", "0 * * * *"));
    expect(say(two, "zmień rutynę na co 5 min")).toEqual({ kind: "which", label: "Co 10 min, Co godzinę" });
    // Already there next to one other: that other one is meant, and one routine stays.
    expect(after(two, "zmień rutynę na co godzinę").triggers).toEqual(at("0 * * * *"));
  });

  it("removes and pauses", () => {
    const two = after(after(bot(), "co 10 min siema"), "co godzinę sprawdzaj PR");
    expect(after(two, "usuń rutynę co 10 min")).toMatchObject({ triggers: at("0 * * * *"), prompt: "Tets\n\nRutyna (Co godzinę): sprawdzaj PR" });
    expect(say(two, "usuń rutynę").kind).toBe("which");
    expect(after(two, "usuń wszystkie rutyny")).toMatchObject({ triggers: [{ kind: "manual" }], prompt: "Tets" });
    expect(after(two, "stop rutyna")).toEqual({ ...two, paused: true });
    expect(removeRoutine(bot({ prompt: "Rutyna (Co 10 min): siema", triggers: at("*/10 * * * *") }), "*/10 * * * *").patch?.prompt).toBe("tes");
  });

  it("a task that changes something is still a new routine", () => {
    expect(routineRequest("co 10 min zmień tapetę")).toMatchObject({ kind: "add", task: "zmień tapetę" });
    expect(routineRequest("zmień tapetę na nową co 10 min")).toMatchObject({ kind: "add" });
  });

  it("leaves ordinary messages alone", () => {
    for (const message of ["siema", "zmień kolor przycisku na niebieski", "zmien tzn podmien", "usuń plik a.ts"]) expect(routineRequest(message), message).toBeNull();
    expect(say(bot({ triggers: at("*/10 * * * *") }), "jakie masz rutyny?")).toEqual({ kind: "talk", label: "Co 10 min" });
  });

  it("tells the agent what Desk did and to keep no loop of its own", () => {
    const note = routineNote(say(bot({ triggers: at("*/10 * * * *") }), "zmień rutynę na co 1 min"));
    expect(note).toContain("„Co 10 min” na „Co minutę”");
    expect(note).toContain("Nie twórz własnych pętli");
  });
});
