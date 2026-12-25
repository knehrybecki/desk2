import { goesOut, passesLong, passesOf, type Passes } from "@desk2/protocol";

/** A yes to this has to be deliberate: it goes outside or cannot be taken back. */
export { isConsent } from "@desk2/protocol";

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

const REFUSAL = /^(nie( teraz)?|no|not now|anuluj|cancel|wstrzymaj|poczekaj|później|later)\s*([,.:;(–-].*)?$/i;
/** "Nie, opublikuj od razu" starts like a no and is none; nor is a "Nie" whose description says it goes out. */
export const isRefusal = (option: string, detail = ""): boolean => REFUSAL.test(option.trim()) && !goesOut(option) && !goesOut(detail);

/** Agents whose commands the safety brake compares with a consent. */
export const takesConsents = (agent: string): boolean => agent === "claude";

/** What the safety brake lets through with this answer, null when it asks by itself. */
export const letsThrough = (q: Question, answer: string): Passes | null => {
  const at = q.options.indexOf(answer);
  return at < 0 || isRefusal(answer, q.details[at]) ? null : passesOf(q, answer);
};

const KIND = { send: "wysłanie", pay: "płatność", publish: "publikacja", delete: "usunięcie" } as const;
/** What a yes to this question lets through, in words to show before it is given; empty when it is no consent. */
export function passText(q: Question, tr: (pl: string) => string): string {
  if (!/^\s*(zgoda|consent)\s*$/i.test(q.header)) return "";
  const passes = q.options.flatMap((o) => letsThrough(q, o) ?? []);
  if (passes.length !== 1) return tr("Hamulec bezpieczeństwa i tak zapyta przed wykonaniem.");
  const [one] = passes;
  return tr(passesLong(one) ? "Desk przepuści: {what} ({targets}), przez 12 godzin." : "Desk przepuści: {what} ({targets}), jeden raz w ciągu godziny.")
    .replace("{what}", () => tr(KIND[one.kind])).replace("{targets}", () => one.targets.join(", "));
}

const RECOMMENDED =/\s*\((recommended|zalecane|polecane)\)\s*$/i;
/** The name to show for an option, and whether the agent recommends it. The answer keeps the name the agent gave. */
export const recommended = (option: string): { name: string; rec: boolean } =>
  RECOMMENDED.test(option) ? { name: option.replace(RECOMMENDED, ""), rec: true } : { name: option, rec: false };

/** The short name of a question: its header, unless that only says that a consent is asked. */
export const questionLabel = (q: Question): string =>
  // The question itself loses its mark: a colon may follow.
  q.header && !/^(zgoda|consent)$/i.test(q.header.trim()) ? q.header : q.question.replace(/[\s?:.]+$/, "");

/** The translation key of "n questions": Polish has two forms. */
export const questionCount = (n: number): "{n} pytania" | "{n} pytań" =>
  n % 10 > 1 && n % 10 < 5 && !(n % 100 > 11 && n % 100 < 15) ? "{n} pytania" : "{n} pytań";

/** `ask_question`: Antigravity and Mistral Vibe (chat/ask.rs). */
const QUESTION_TOOLS = /^(AskUserQuestion|ask_user|request_user_input|ask_question)$/i;
export const isQuestionTool = (tool: string): boolean => QUESTION_TOOLS.test(tool);
