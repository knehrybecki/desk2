// What the person said to a question like "Kliknąć „Wyślij”?". Pure rules, no DOM, no Tauri.

/** "always": yes, and do not ask any more. "instead": no, and what was said is something to do. */
export type SpokenAnswer = "yes" | "always" | "no" | "instead";

const set = (words: string) => new Set(words.split(" "));
const YES = set(
  "tak ok okej jasne dawaj potwierdzam zgoda zgadzam możesz pewnie dobra dobrze śmiało dalej działaj kontynuuj wykonaj rób zrób " +
  "klikaj kliknij klikać wpisuj wpisz wpisywać pisz pisać naciskaj naciśnij otwieraj otwórz",
);
/** They may stand beside a yes, but say nothing alone. */
const BESIDE = set("no to i się proszę teraz już tam mnie więcej nic");
const NO = set("nie rób tego klikaj wpisuj pisz naciskaj otwieraj dziękuję dzięki");
const NEVER_ASK = /(^| )(nie pytaj|bez pytania)( |$)/;

/** Without the punctuation that dictation adds. */
export const plain = (text: string) =>
  text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();

/**
 * Every word must belong to an answer or to the question: somebody else may be talking in the room. `yes` and `no` are
 * the texts of the buttons.
 */
export function spokenAnswer(text: string, question: string, yes: string, no: string): SpokenAnswer | null {
  const said = plain(text);
  if (!said) return null;
  const asked = new Set(plain(question).split(" "));
  const fits = (words: string) => words.split(" ").every((w) => !w || YES.has(w) || BESIDE.has(w) || asked.has(w));
  if (NEVER_ASK.test(said)) return fits(said.replace(NEVER_ASK, " ").trim()) ? "always" : null;
  if (said === plain(no) || said === "odrzuć") return "no";
  const words = said.split(" ");
  if (words[0] === "nie") return words.every((w) => NO.has(w)) ? "no" : "instead";
  if (said === plain(yes)) return "yes";
  return words.some((w) => YES.has(w)) && fits(said) ? "yes" : null;
}
