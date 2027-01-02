import type { Turn } from "./chatModel";
import { parseCommand } from "./slashCommands";

const acknowledgement = /^(?:(?:ok(?:ay|ej)?|tak|super|dobrze|dzięki|dziękuję|jasne|proszę|leć|jedź|działaj|dalej|kontynuuj|yes|thanks|great|go|ahead|on|continue|please)[\s\p{P}\p{S}]*)+$/iu;
const persistentLabel = /^↻\s*(?:Tryb wytrwały|Persistent mode)\b/i;

/** True for Desk's synthetic persistent-mode round markers ("↻ Tryb wytrwały · runda 1/50"). */
export const isPersistentLabel = (raw: string): boolean => persistentLabel.test(raw.trim());

/** Strip Desk's wrappers before either naming a chat locally or asking its title model. */
export function titleMessage(raw: string): string {
  const text = raw.slice(0, 8000)
    .replace(/<desk-note\b[^>]*>[\s\S]*?(?:<\/desk-note>|$)/gi, " ")
    .replace(/<persistent_round\b[^>]*>[\s\S]*?(?:<\/persistent_round>|$)/gi, " ")
    .replace(/\n[ \t]*(?:Zasada Deska|Desk rule):[\s\S]*$/i, "")
    .replace(/\[(?:Obraz|Image)\s*#\d+\]/gi, " ").trim()
    .replace(/^(?:Zadanie od sesji głównej|Task from the main session):\s*/i, "")
    .replace(/\*\*/g, "").trim();
  if (!text || isPersistentLabel(text)
    || /^(?:\[Desk:|<(?:cross-session-message|task-notification|system-reminder|teammate-message)\b)/.test(text)
    || parseCommand(text)?.args === "") return "";
  return text.length <= 100 && acknowledgement.test(text) ? "" : text;
}

export const draftTitle = (message: string) => message.replace(/\s+/g, " ").slice(0, 52).trimEnd();

/** Recover a clean title from the latest real user message in a transcript (e.g. healing a poisoned persistent-round title). */
export function recoverTopic(turns: Turn[]): string | null {
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (turn.role !== "user") continue;
    const message = titleMessage(turn.text);
    if (!message || message.startsWith("/")) continue;
    return draftTitle(message);
  }
  return null;
}

/** Before titleSource, renames of loose chats and model titles were indistinguishable.
 * Only migrate an exact old draft. The index can arrive before the first turn. */
export function legacyDraft(title: string, turns: Turn[]): boolean {
  const first = turns.find(t => t.role === "user");
  return !!first && title === first.text.replace(/\n\n(?:Zasada Deska|Desk rule):[\s\S]*$/, "").trim().slice(0, 52);
}

// Ignore common requests and compare short stems so e.g. "koszyk" matches "koszyka".
const filler = new Set("teraz jeszcze proszę możesz zrób dodaj napraw sprawdź popraw zmień przygotuj chciałbym żeby trzeba jest się nie jak dla ten tej tego tym czy też tylko nowy temat please this that the and for with now fix check add make change".split(" "));
const change = /^(?:(?:a )?teraz|now|nowy temat|new topic|zmiana tematu)[,: ]+\s*/i;
function terms(text: string) {
  const words = text.slice(0, 600).toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? [];
  return new Set(words.filter(w => !filler.has(w)).map(w => w.slice(0, 5)));
}

/** Run once at the end of a delivered turn. Answers are evidence locally only,
 * never copied into a title or sent to a different provider. */
export function nextTopic(title: string, turns: Turn[]): string | null {
  if (isPersistentLabel(title)) return recoverTopic(turns);
  const recent = turns.slice(-10);
  const at = recent.findLastIndex(t => t.role === "user");
  const user = recent[at];
  if (user?.role !== "user" || !recent.slice(0, at).some(t => t.role === "user")) return null;
  const message = titleMessage(user.text);
  if (!message || message.startsWith("/") || draftTitle(message) === title) return null;
  const subject = message.replace(change, "")
    .split(/[\n?!]|\. /, 1)[0].trim();
  const words = terms(subject);
  if (subject.length < 15 || words.size < 2 || /^(?:jeszcze|dodatkowo|poza tym|a co z|also|what about)\s/i.test(subject)) return null;
  const overlaps = (text: string) => [...terms(text)].some(word => words.has(word));
  if (overlaps(title)) return null;

  // A detail already discussed in the last exchanges is usually a follow-up.
  // A direct change of subject can revisit something from those exchanges.
  if (!change.test(message)) {
    for (const turn of recent.slice(Math.max(0, at - 6), at)) {
      if (turn.role === "user" && overlaps(titleMessage(turn.text))) return null;
      if (turn.role === "agent") {
        const answer = turn.blocks.findLast(b => b.kind === "text");
        if (answer && overlaps(answer.text)) return null;
      }
    }
  }
  const short = subject.split(/\s+/).slice(0, 8).join(" ");
  return short.length <= 60 ? short : short.slice(0, 59).replace(/\s+\S*$/, "") + "…";
}
