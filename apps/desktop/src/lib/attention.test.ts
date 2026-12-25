import { describe, expect, it } from "vitest";
import { buildAnswers, detailTooLong, isConsent, isQuestionTool, isRefusal, parseQuestions, recommended } from "./attention";

const one = (question: string, header = "") => ({ question, header, options: [], details: [], multi: false });

describe("consent, refusal and the recommended answer", () => {
  it("takes the header or the words of the question for a consent", () => {
    expect(isConsent(one("Czy mam to zrobić?", "Zgoda"))).toBe(true);
    for (const q of ["Czy mam opublikować nową wersję strony?", "Wysłać maila do klienta?", "Czy oświadczyć Apple, że nie?", "Usunąć stare szkice?", "Zapłacić fakturę?", "Should I publish the site?", "Delete the old drafts?", "Push to main?"]) {
      expect(isConsent(one(q)), q).toBe(true);
    }
    for (const q of ["Który układ listy?", "Czy dopisać testy?", "Which database?"]) expect(isConsent(one(q)), q).toBe(false);
  });
  it("knows a plain no, and nothing longer that merely starts like one", () => {
    for (const a of ["Nie", "Nie teraz", "Nie, poczekaj", "Anuluj", "No", "Not now", "Cancel (keep it)"]) expect(isRefusal(a), a).toBe(true);
    for (const a of ["Tak", "Nie pytaj więcej, publikuj", "Opublikuj", "Now", "Nowa wersja"]) expect(isRefusal(a), a).toBe(false);
  });
  it("takes the mark of the recommended option off its name", () => {
    expect(recommended("pg (Recommended)")).toEqual({ name: "pg", rec: true });
    expect(recommended("Tabela (Zalecane)")).toEqual({ name: "Tabela", rec: true });
    expect(recommended("Tabela")).toEqual({ name: "Tabela", rec: false });
  });
});

describe("questions of an agent", () => {
  const raw = JSON.stringify({ questions: [
    { question: "Which db?", header: "DB", multiSelect: false, options: [{ label: "pg", description: "x" }, { label: "sqlite" }] },
    { question: "Which flags?", multiSelect: true, options: [{ label: "a" }, { label: "b" }] },
  ] });
  it("tells a question from a permission", () => {
    expect(isQuestionTool("AskUserQuestion")).toBe(true);
    // Antigravity and Mistral Vibe.
    expect(isQuestionTool("ask_question")).toBe(true);
    expect(isQuestionTool("Bash")).toBe(false);
  });
  it("lists the questions with their options from the tool input", () => {
    expect(parseQuestions(raw)).toEqual([
      { question: "Which db?", header: "DB", options: ["pg", "sqlite"], details: ["x", ""], multi: false },
      { question: "Which flags?", header: "", options: ["a", "b"], details: ["", ""], multi: true },
    ]);
    expect(parseQuestions("not json")).toEqual([]);
    expect(parseQuestions('{"a":1}')).toEqual([]);
  });
  it("builds answers from chosen options and typed text, without the skipped ones, null while there is none", () => {
    const qs = parseQuestions(raw);
    expect(buildAnswers(qs, { "Which db?": [] }, { "Which flags?": " " })).toBeNull();
    expect(buildAnswers(qs, { "Which db?": ["sqlite"] }, {})).toEqual({ "Which db?": "sqlite" });
    expect(buildAnswers(qs, { "Which db?": ["sqlite"], "Which flags?": ["a", "b"] }, {})).toEqual({ "Which db?": "sqlite", "Which flags?": "a, b" });
    expect(buildAnswers(qs, {}, { "Which db?": " mysql ", "Which flags?": "none" })).toEqual({ "Which db?": "mysql", "Which flags?": "none" });
  });
  it("a question without options takes a typed answer", () => {
    const qs = parseQuestions(JSON.stringify({ questions: [{ question: "Name?" }] }));
    expect(buildAnswers(qs, {}, { "Name?": "Ada" })).toEqual({ "Name?": "Ada" });
  });
});

describe("consent gate", () => {
  const ask = (question: string, options: string[], details: string[] = []) => ({ question, header: "", options, details, multi: false });

  it("reads the options and what is said about them, not only the question", () => {
    expect(isConsent(ask("Co dalej?", ["Wyślij do klientów", "Nie teraz"]))).toBe(true);
    expect(isConsent(ask("Co dalej?", ["Tak", "Nie"], ["Usunie stare kopie", ""]))).toBe(true);
    expect(isConsent(ask("Który układ?", ["Tabela", "Lista"], ["Więcej kolumn", ""]))).toBe(false);
  });

  it("is not a refusal when the rest of the label says to do it", () => {
    expect(isRefusal("Nie, opublikuj od razu")).toBe(false);
    expect(isRefusal("Nie czekaj: wyślij")).toBe(false);
    expect(isRefusal("Nie teraz (Zalecane)")).toBe(true);
    expect(isRefusal("Nie, poczekaj")).toBe(true);
    expect(isRefusal("Nie", "Opublikuję od razu, bez podglądu")).toBe(false);
  });
});

describe("long approval detail", () => {
  it("is cut when over 400 characters or 6 lines, never for a short command", () => {
    expect(detailTooLong("ls -la")).toBe(false);
    expect(detailTooLong("x".repeat(400))).toBe(false);
    expect(detailTooLong("x".repeat(401))).toBe(true);
    expect(detailTooLong(["a", "b", "c", "d", "e", "f"].join("\n"))).toBe(false);
    expect(detailTooLong(["a", "b", "c", "d", "e", "f", "g"].join("\n"))).toBe(true);
  });
});
