const MAX_INLINE_CHARS = 400;
const MAX_INLINE_LINES = 6;

/** True when the detail is longer than the card shows without scrolling: Allow is then not offered inline. */
export function detailTooLong(detail: string): boolean {
  return detail.length > MAX_INLINE_CHARS || detail.split("\n").length > MAX_INLINE_LINES;
}

export interface Question {
  question: string;
  header: string;
  options: string[];
  /** What the agent says about each option, in the same order; empty where it says nothing. */
  details: string[];
  multi: boolean;
}

/** The questions of an AskUserQuestion request (its raw tool input); empty when the text is not that shape. */
export function parseQuestions(raw: string): Question[] {
  try {
    const list = (JSON.parse(raw) as { questions?: unknown }).questions;
    if (!Array.isArray(list)) return [];
    return list.flatMap((q): Question[] => {
      if (!q || typeof q !== "object" || typeof (q as { question?: unknown }).question !== "string") return [];
      const o = q as { question: string; header?: unknown; options?: unknown; multiSelect?: unknown };
      const options = Array.isArray(o.options)
        ? o.options.flatMap((x: unknown) => {
            const { label, description } = (typeof x === "string" ? { label: x } : x ?? {}) as { label?: unknown; description?: unknown };
            return typeof label === "string" ? [{ label, detail: typeof description === "string" ? description : "" }] : [];
          })
        : [];
      return [{ question: o.question, header: typeof o.header === "string" ? o.header : "", options: options.map((x) => x.label), details: options.map((x) => x.detail), multi: o.multiSelect === true }];
    });
  } catch {
    return [];
  }
}

/** Answers by question text from chosen options and typed text; null while there is none. Claude takes a part of them too. */
export function buildAnswers(questions: Question[], picks: Record<string, string[]>, typed: Record<string, string>): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const q of questions) {
    const text = (typed[q.question] ?? "").trim();
    const parts = [...(picks[q.question] ?? []), ...(text ? [text] : [])];
    if (parts.length) out[q.question] = parts.join(", ");
  }
  return Object.keys(out).length ? out : null;
}

const QUESTION_TOOLS = /^(AskUserQuestion|ask_user|request_user_input)$/i;
export const isQuestionTool = (tool: string): boolean => QUESTION_TOOLS.test(tool);
