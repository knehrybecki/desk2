import { describe, expect, it } from "vitest";
import { humanError, parseReport, reportVerdict, splitRun } from "@desk2/protocol";

const SHAPED = `Sklep działa, ale płatności wymagają reakcji dziś.

## Pilne
- **Płatność kartą odrzuca klientów.** Od rana 14 nieudanych prób. Zrób: włącz zapasową bramkę. \`shop gateway use backup\` [Panel płatności](https://example.com/payments)
- **Certyfikat wygasa za 2 dni.** Zrób: odnów go.

## Ważne
1. **Kolejka maili rośnie.** 120 czeka.
   Druga linia tego samego punktu.

## Do wiadomości
* Kopia zapasowa przeszła.

## Liczby
| a | b |
|---|---|
| 1 | 2 |
`;

describe("parseReport", () => {
  it("takes the lead, the three groups and the rest", () => {
    const r = parseReport(SHAPED);
    expect(r.lead).toBe("Sklep działa, ale płatności wymagają reakcji dziś.");
    expect(r.urgent).toHaveLength(2);
    expect(r.urgent[0]).toEqual({
      title: "Płatność kartą odrzuca klientów",
      text: "Od rana 14 nieudanych prób.",
      action: "włącz zapasową bramkę.",
      command: "shop gateway use backup",
      source: "[Panel płatności](https://example.com/payments)",
    });
    expect(r.important[0].text).toBe("120 czeka.\nDruga linia tego samego punktu.");
    expect(r.info[0]).toMatchObject({ title: "", text: "Kopia zapasowa przeszła." });
    expect(r.sections.map((s) => s.name)).toEqual(["Liczby"]);
    expect(r.sections[0].markdown).toBe("## Liczby\n| a | b |\n|---|---|\n| 1 | 2 |");
    expect(r.count).toBe(4);
  });

  it("knows the English headings and drops the no-news marker", () => {
    const r = parseReport("[NO_ACTION] Nothing new.\n\n## Urgent\n- **Disk full.** Now.");
    expect(r.lead).toBe("Nothing new.");
    expect(r.urgent[0].title).toBe("Disk full");
  });

  it("takes the first level-one heading as the title", () => {
    const r = parseReport("# Przegląd opinii\n\nTydzień spokojny.\n\n## Uwagi\nTekst.");
    expect(r.title).toBe("Przegląd opinii");
    expect(r.lead).toBe("Tydzień spokojny.");
    expect(r.sections).toEqual([{ id: "uwagi", name: "Uwagi", markdown: "## Uwagi\nTekst." }]);
    expect(r.count).toBe(0);
  });

  it("does not guess urgency from a heading with prose or from words", () => {
    const r = parseReport("PILNE! Coś padło.\n\n## Pilne\nSam akapit, bez listy.");
    expect(r.urgent).toEqual([]);
    expect(r.sections.map((s) => s.name)).toEqual(["Pilne"]);
    expect(r.sections[0].markdown).toContain("Sam akapit, bez listy.");
  });

  it("ignores headings and lists inside code", () => {
    const r = parseReport("Wstęp.\n\n```sh\n## Pilne\n- nie\n```");
    expect(r.urgent).toEqual([]);
    expect(r.sections).toEqual([]);
    expect(r.lead).toContain("## Pilne");
  });

  it("keeps what follows the list of a group in the details", () => {
    const r = parseReport("## Ważne\n- Jedno.\n\nDopisek po liście.");
    expect(r.important).toHaveLength(1);
    expect(r.sections).toEqual([{ id: "", name: "", markdown: "Dopisek po liście." }]);
  });

  it("keeps reference links working in every piece", () => {
    const r = parseReport("Patrz [1].\n\n## Źródła\nTeż [1].\n\n[1]: https://example.com/a");
    expect(r.lead).toContain("[1]: https://example.com/a");
    expect(r.sections[0].markdown).toContain("[1]: https://example.com/a");
  });

  it("gives the same id to a section and to its heading in the details", () => {
    const r = parseReport("## Źródła i liczby\nx\n## Źródła i liczby\ny");
    expect(r.sections.map((s) => s.id)).toEqual(["zrodla-i-liczby", "zrodla-i-liczby-2"]);
  });
});

describe("reportVerdict", () => {
  const verdict = (md: string) => reportVerdict(parseReport(md));
  const list = (name: string, n: number) => `## ${name}\n${"- x\n".repeat(n)}`;

  it("counts urgent cases first, then important ones", () => {
    expect(verdict(list("Pilne", 1))).toEqual({ kind: "urgent", count: 1 });
    expect(verdict(list("Pilne", 2) + list("Ważne", 5))).toEqual({ kind: "urgent", count: 2 });
    expect(verdict(list("Ważne", 3))).toEqual({ kind: "important", count: 3 });
    expect(verdict(list("Do wiadomości", 2))).toEqual({ kind: "calm", count: 2 });
  });

  it("says report when the bot gave no groups", () => {
    expect(verdict("# Tytuł\ntekst")).toEqual({ kind: "report", count: 0 });
  });
});

describe("splitRun", () => {
  it("leaves the line of refused tools in the words of a run that did not fail", () => {
    expect(splitRun("claude / opus / high: x\nTokeny: 1\nBrak uprawnień: to zdanie bota.")).toMatchObject({ denied: "", answer: "Brak uprawnień: to zdanie bota." });
  });

  it("takes off what Desk writes before the answer", () => {
    const head = "claude / opus / high: Wybór ręczny\nTokeny: 1200\nUwaga: wykorzystano co najmniej 80% budżetu tokenów.";
    expect(splitRun(`${head}\nBrak uprawnień: Bash, browser\nOdpowiedź`, "failed")).toEqual({
      head,
      model: "claude / opus / high",
      tokens: "1200",
      warning: "wykorzystano co najmniej 80% budżetu tokenów.",
      denied: "Bash, browser",
      answer: "Odpowiedź",
    });
  });

  it("leaves a plain error as the answer", () => {
    expect(splitRun("-32603: The model produced no output within 720 seconds", "failed")).toEqual({
      head: "", model: "", tokens: "", warning: "", denied: "", answer: "-32603: The model produced no output within 720 seconds",
    });
  });
});

describe("humanError", () => {
  it.each([
    ["-32603: The model produced no output within 720 seconds", "silent", 12],
    ["timed out after 30 minutes", "timeout", 30],
    ["interrupted: the app closed during the run", "closed", 0],
    ["Claude usage limit reached|1766664000", "limit", 0],
    ["You've hit your limit · resets 3pm", "limit", 0],
    ["Not logged in · Please run /login", "login", 0],
    ["401 Unauthorized: invalid api key", "login", 0],
  ])("names %s", (raw, kind, minutes) => {
    expect(humanError(raw)).toEqual({ kind, minutes });
  });

  it("does not take an ordinary report for an error it knows", () => {
    expect(humanError("Sprawdziłem limity sklepu i logowanie klientów.")).toEqual({ kind: "other", minutes: 0 });
  });
});
