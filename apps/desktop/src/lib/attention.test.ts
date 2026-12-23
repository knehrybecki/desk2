import { describe, expect, it } from "vitest";
import { buildAnswers, detailTooLong, isQuestionTool, parseQuestions } from "./attention";

describe("questions of an agent", () => {
  const raw = JSON.stringify({ questions: [
    { question: "Which db?", header: "DB", multiSelect: false, options: [{ label: "pg", description: "x" }, { label: "sqlite" }] },
    { question: "Which flags?", multiSelect: true, options: [{ label: "a" }, { label: "b" }] },
  ] });
  it("tells a question from a permission", () => {
    expect(isQuestionTool("AskUserQuestion")).toBe(true);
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

describe("long approval detail", () => {
  it("is cut when over 400 characters or 6 lines, never for a short command", () => {
    expect(detailTooLong("ls -la")).toBe(false);
    expect(detailTooLong("x".repeat(400))).toBe(false);
    expect(detailTooLong("x".repeat(401))).toBe(true);
    expect(detailTooLong(["a", "b", "c", "d", "e", "f"].join("\n"))).toBe(false);
    expect(detailTooLong(["a", "b", "c", "d", "e", "f", "g"].join("\n"))).toBe(true);
  });
});
