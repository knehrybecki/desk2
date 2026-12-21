import { describe, expect, it } from "vitest";
import { describeCron, parseRoutineFromMessage } from "./routineParser";

describe("routineParser", () => {
  it("parses Polish 'co 15 minut' routine requests", () => {
    const r = parseRoutineFromMessage("co 15 minut sprawdzaj czy coś doszło do tensorfold");
    expect(r).toEqual({
      cron: "*/15 * * * *",
      label: "Co 15 min",
      task: "sprawdzaj czy coś doszło do tensorfold",
    });
  });

  it("parses hourly, daily, weekday and English schedules", () => {
    expect(parseRoutineFromMessage("co godzinę zrób digest AI")?.cron).toBe("0 * * * *");
    expect(parseRoutineFromMessage("co 2 godziny sprawdzaj logi")?.cron).toBe("0 */2 * * *");
    expect(parseRoutineFromMessage("codziennie o 8:30 sprawdź nowe PR")?.cron).toBe("30 8 * * *");
    expect(parseRoutineFromMessage("w dni robocze o 9:00 audyt repo")?.cron).toBe("0 9 * * 1-5");
    expect(parseRoutineFromMessage("every 10 minutes check deployment")?.cron).toBe("*/10 * * * *");
  });

  it("returns null for ordinary chat messages", () => {
    expect(parseRoutineFromMessage("jak się masz?")).toBeNull();
    expect(parseRoutineFromMessage("napraw błąd w pliku bots.tsx")).toBeNull();
  });

  it("describes cron expressions in plain Polish", () => {
    expect(describeCron("*/15 * * * *")).toBe("Co 15 min");
    expect(describeCron("0 * * * *")).toBe("Co godzinę");
    expect(describeCron("30 8 * * *")).toBe("Codziennie 8:30");
    expect(describeCron("0 9 * * 1-5")).toBe("Dni robocze 9:00");
  });
});
