import { describe, expect, it } from "vitest";
import { clipText, humanError, parseReport, readRun, runLead, splitRun } from "@desk2/protocol";
import { isNoActionRun, runHeader } from "./botMemory";

const ROUTE = "claude / opus / high: Wybór ręczny";
const WARNING = "Uwaga: wykorzystano co najmniej 80% budżetu tokenów.";

describe("what Desk writes before the answer", () => {
  it("takes the model off a failed run, which has no line of tokens", () => {
    const view = readRun({ status: "failed", summary: `${ROUTE}\nssh: permission denied` });
    expect(view.text).toMatchObject({ model: "claude / opus / high", answer: "ssh: permission denied", head: ROUTE });
    expect(runLead(view)).toBe("ssh: permission denied");
  });

  it("takes off a line for each attempt and the warning after the error", () => {
    const summary = `${ROUTE}\nagy /  / : Auto: następne konto\ntimed out after 30 minutes\n${WARNING}`;
    const text = splitRun(summary, "failed");
    expect(text.answer).toBe("timed out after 30 minutes");
    expect(text.warning).toBe("wykorzystano co najmniej 80% budżetu tokenów.");
  });

  it("takes off the lines of a run that still works", () => {
    expect(splitRun(`${ROUTE}\nWykorzystano co najmniej 80% budżetu tokenów.`, "running").answer).toBe("");
  });

  it("leaves a first line of that shape in a finished answer without tokens", () => {
    expect(splitRun("Sklep / kasa / blik: działa", "ok").answer).toBe("Sklep / kasa / blik: działa");
  });

  it("never takes the words of an answer for the header", () => {
    const summary = "Status / 2026-12-25\n## Pilne\n- **Awaria.**\nTokeny: 42\nKoniec.";
    expect(splitRun(summary, "ok")).toMatchObject({ model: "", answer: summary });
  });

  it("leaves a warning of the bot in its words", () => {
    expect(splitRun(`${ROUTE}\nTokeny: 1\nUwaga: certyfikat wygasa jutro.`, "ok")).toMatchObject({ warning: "", answer: "Uwaga: certyfikat wygasa jutro." });
  });

  it("is quick with many separators", () => {
    const started = performance.now();
    splitRun(`a / ${" / ".repeat(20_000)}\n${"x".repeat(100_000)}`, "failed");
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("gives the header and the no-news marker to the rest of Desk", () => {
    expect(runHeader(`${ROUTE}\nTokeny: 5\nOdpowiedź`)).toBe(`${ROUTE}\nTokeny: 5`);
    expect(runHeader(`${ROUTE}\nssh: x`, "failed")).toBe(ROUTE);
    expect(isNoActionRun(`${ROUTE}\nTokeny: 5\n${WARNING}\n[NO_ACTION] Cisza.`)).toBe(true);
  });

  it("knows the time limit in the words of Desk", () => {
    expect(humanError("Przekroczono czas uruchomienia (30 min)")).toEqual({ kind: "timeout", minutes: 30 });
  });
});

describe("parseReport with Markdown that is not the report", () => {
  it("leaves bracket lines of logs where they are", () => {
    const r = parseReport("## Log\n```\n[ERROR]: connection refused\n```\n\n## Dalej\n[WARN]: two words here");
    expect(r.sections.map((s) => s.markdown)).toEqual(["## Log\n```\n[ERROR]: connection refused\n```", "## Dalej\n[WARN]: two words here"]);
  });

  it("does not take a reference from code", () => {
    const r = parseReport("Tekst.\n\n```\n[a]: https://example.com/in-code\n```");
    expect(r.lead).toBe("Tekst.\n\n```\n[a]: https://example.com/in-code\n```");
  });

  it("writes the address of a reference link into a case", () => {
    const r = parseReport("## Pilne\n- **Awaria.** Zobacz [log][1]. [Panel][1]\n\n[1]: https://example.com/a");
    expect(r.urgent[0].text).toBe("Zobacz [log](https://example.com/a).");
    expect(r.urgent[0].source).toBe("[Panel](https://example.com/a)");
  });

  it.each([
    ["inline triple backticks", "```inline```\n\n## Pilne\n- **Awaria.**"],
    ["an indented fence", "Tekst.\n\n    ```\n\n## Pilne\n- **Awaria.**"],
  ])("still sees the headings after %s", (_, md) => {
    expect(parseReport(md).urgent).toHaveLength(1);
  });

  it("does not close a fence at a line that opens another", () => {
    expect(parseReport("```markdown\n```sh\n## Pilne\n- **Nie.**\n```").urgent).toEqual([]);
  });

  it("keeps the ids of the groups for the groups", () => {
    const r = parseReport("## Info\nx\n\n## Urgent\ny");
    expect(r.sections.map((s) => s.id)).toEqual(["info-2", "urgent-2"]);
  });
});

describe("a case", () => {
  const one = (item: string) => parseReport(`## Pilne\n- ${item}`).urgent[0];

  it.each(["**Zrób:** włącz bramkę.", "**Zrób**: włącz bramkę.", "Zrób: włącz bramkę."])("splits at %s", (action) => {
    expect(one(`**Karta.** 14 prób. ${action}`)).toMatchObject({ text: "14 prób.", action: "włącz bramkę." });
  });

  it("does not split inside a word", () => {
    expect(one("**Logowanie.** AuthAction: token expired.")).toMatchObject({ text: "AuthAction: token expired.", action: "" });
  });

  it("leaves a picture at the end as it is", () => {
    expect(one("Zobacz ![zrzut](https://example.com/a.png)")).toMatchObject({ text: "Zobacz ![zrzut](https://example.com/a.png)", source: "" });
  });

  it("is quick with many spaces", () => {
    const started = performance.now();
    one(`a${" ".repeat(100_000)}b`);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("clipText", () => {
  it("never cuts a character in half and keeps to the bytes", () => {
    expect(clipText("ab😀", 3)).toBe("ab");
    expect(clipText("ab😀", 4)).toBe("ab😀");
    expect(clipText("żżż", 10, 5)).toBe("żż");
  });
});

describe("nothing new", () => {
  it("is not quiet when the report lists cases after all", () => {
    expect(readRun({ status: "ok", summary: "[NO_ACTION]\n## Pilne\n- **Dysk pełny.**" }).state).toBe("urgent");
    expect(readRun({ status: "ok", summary: "[NO_ACTION] Cisza." }).state).toBe("quiet");
  });
});
