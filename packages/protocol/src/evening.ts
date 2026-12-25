/**
 * "Done for today" said or written: the computer and the phone understand the same sentences, without any model.
 * Only a whole sentence of a known shape is an order; everything else is for the agent.
 */

/** The hours at which the silence may end, as `evening.rs` allows them. */
export const EVENING_HOURS = [5, 6, 7, 8, 9] as const;
export const EVENING_USUAL = 7;

export type EveningOrder =
  /** No `hour`: none was said. */
  | { does: "finish"; hour?: number }
  /** An hour at which it may not end: nothing is switched on. */
  | { does: "refuse" }
  /** An order only while it is silent; at any other time an ordinary sentence. */
  | { does: "back" };

const FOLDED: Record<string, string> = { ą: "a", ć: "c", ę: "e", ł: "l", ń: "n", ó: "o", ś: "s", ź: "z", ż: "z" };
const fold = (raw: string) =>
  raw
    .toLowerCase()
    .replace(/[ąćęłńóśźż]/gu, (c) => FOLDED[c])
    .replace(/[’`´]/gu, "'")
    .replace(/(\d)[:.](\d\d)(?!\d)/gu, "$1:$2")
    .replace(/[„”"«»,;!?…–—-]|[.:](?!\d)/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/^(?:(?:hej|hey|ok|okej|okay|dobra|dobrze|no|to|desk|prosze) )+(?=\S)/u, "")
    .replace(/ (?:prosze|please|desk)$/u, "");

const FINISH = /^(?:koncze na (?:dzis|dzisiaj)|(?:i'?m |i am )?done for (?:today|the day))(?: (?:cisza |silence )?(?:do|until|till|til) (.+))?$/u;
const BACK = /^(?:(?:juz )?wracam|(?:juz )?wrocil[ae]m|(?:i'?m|i am) back)$/u;
/** Not an hour but a goodbye, or the morning itself. */
const MORNING = /^(?:jutra|rana|jutra rana|zobaczenia|uslyszenia|tomorrow|tomorrow morning|the morning|morning)$/u;

const HOURS_PL = "pierwszej drugiej trzeciej czwartej piatej szostej siodmej osmej dziewiatej dziesiatej jedenastej dwunastej trzynastej czternastej pietnastej szesnastej siedemnastej osiemnastej dziewietnastej dwudziestej".split(" ");
const HOURS_EN = "one two three four five six seven eight nine ten eleven twelve".split(" ");
const TIME = /^(?:godziny )?(\S+)(?: (zero zero|o'?clock))?(?: (rano|a ?m|in the morning|wieczorem|po poludniu|w nocy|p ?m|in the evening))?$/u;
const EVENING = /^(?:wieczorem|po poludniu|w nocy|p|in the evening)/u;
/** Half hours, midnight and the like: a time, and not one of those that there are. */
const OTHER_TIME = /^(?:polnocy|poludnia|midnight|noon|(?:wpol do|pol do|half past|kwadrans po|za kwadrans|quarter (?:past|to)) \S+(?: rano)?|(?:dwudziestej (?:pierwszej|drugiej|trzeciej|czwartej))|\S+ (?:pietnascie|trzydziesci|czterdziesci piec|fifteen|thirty|forty five)(?: rano)?)$/u;

/** Null: no time at all. NaN: a time, but not a full hour of the morning. */
function hourOf(said: string): number | null {
  if (OTHER_TIME.test(said)) return NaN;
  const time = TIME.exec(said);
  if (!time) return null;
  const [, word, , part] = time;
  const digits = /^(\d{1,2})(?::(\d\d))?$/u.exec(word);
  const hour = digits ? Number(digits[1]) : (HOURS_PL.indexOf(word) + 1 || HOURS_EN.indexOf(word) + 1);
  if (!digits && !hour) return null;
  return (digits?.[2] && digits[2] !== "00") || (part && EVENING.test(part)) ? NaN : hour;
}

export function eveningOrder(raw: string): EveningOrder | null {
  if (raw.length > 100) return null;
  const said = fold(raw);
  if (BACK.test(said)) return { does: "back" };
  const finish = FINISH.exec(said);
  if (!finish) return null;
  const until = finish[1];
  if (until === undefined || MORNING.test(until)) return { does: "finish" };
  const hour = hourOf(until);
  if (hour === null) return null;
  return (EVENING_HOURS as readonly number[]).includes(hour) ? { does: "finish", hour } : { does: "refuse" };
}
