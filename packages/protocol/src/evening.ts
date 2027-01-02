/**
 * "Done for today" said or written: the computer and the phone understand the same sentences, without any model.
 * Only a whole sentence of a known shape is an order; everything else is for the agent.
 */

/** The hours at which the silence may end, as `evening.rs` allows them. */
export const EVENING_HOURS = [5, 6, 7, 8, 9] as const;
export const EVENING_USUAL = 7;
/** Allowed durations in minutes for shorter away modes (1h, 2h, 3h, 4h). */
export const EVENING_DURATIONS_MIN = [60, 120, 180, 240] as const;
export const EVENING_AWAY_HOURS = [2, 3, 4] as const;

export type EveningAwayMode = "hour" | "hours" | "night";

export type EveningOrder =
  /** No `hour` and no `durationMin`: night until the usual hour. With `durationMin`: timed away (60..240 min). */
  | { does: "finish"; hour?: number; mode?: EveningAwayMode; durationMin?: number }
  /** An hour or duration at which it may not end: nothing is switched on. */
  | { does: "refuse"; reason?: "hour" | "duration" }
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
const AWAY_PL = /^(?:(?:wychodze|odchodze|znikam|wyjde|odejde|nie ma mnie) (?:na|przez)|(?:wracam|wroce) za|przerwa(?: na)?) (.+)$/u;
const AWAY_EN = /^(?:(?:(?:i'?m |i am )?(?:stepping away|stepping out|away|out|gone|leaving|off)) for|(?:(?:i'?ll be |i will be |i'?m )?back) in) (.+)$/u;
const BACK = /^(?:(?:juz )?wracam|(?:juz )?wrocil[ae]m|(?:i'?m|i am) back)$/u;
/** Not an hour but a goodbye, or the morning itself. */
const MORNING = /^(?:jutra|rana|jutra rana|zobaczenia|uslyszenia|tomorrow|tomorrow morning|the morning|morning)$/u;

const HOURS_PL = "pierwszej drugiej trzeciej czwartej piatej szostej siodmej osmej dziewiatej dziesiatej jedenastej dwunastej trzynastej czternastej pietnastej szesnastej siedemnastej osiemnastej dziewietnastej dwudziestej".split(" ");
const HOURS_EN = "one two three four five six seven eight nine ten eleven twelve".split(" ");
const TIME = /^(?:godziny )?(\S+)(?: (zero zero|o'?clock))?(?: (rano|a ?m|in the morning|wieczorem|po poludniu|w nocy|p ?m|in the evening))?$/u;
const EVENING = /^(?:wieczorem|po poludniu|w nocy|p|in the evening)/u;
/** Half hours, midnight and the like: a time, and not one of those that there are. */
const OTHER_TIME = /^(?:polnocy|poludnia|midnight|noon|(?:wpol do|pol do|half past|kwadrans po|za kwadrans|quarter (?:past|to)) \S+(?: rano)?|(?:dwudziestej (?:pierwszej|drugiej|trzeciej|czwartej))|\S+ (?:pietnascie|trzydziesci|czterdziesci piec|fifteen|thirty|forty five)(?: rano)?)$/u;

const DURATION_WORDS: Record<string, number> = {
  "1": 1, jedna: 1, jeden: 1, a: 1, an: 1, one: 1,
  "2": 2, dwie: 2, dwa: 2, dwoch: 2, two: 2,
  "3": 3, trzy: 3, trzech: 3, three: 3,
  "4": 4, cztery: 4, czterech: 4, four: 4,
};

/** Null: not a duration (goes to the agent). NaN: a duration outside 1–4 full hours. */
function durationMinOf(said: string): number | null {
  if (/^(?:godzine|godz|1 ?h|60 ?(?:min|minut|minutes?))$/u.test(said)) return 60;
  const half = /^(?:pol godziny|half an? hour|kwadrans|quarter of an hour|\d+ ?(?:min|minut|minutes?))$/u.exec(said);
  if (half) return NaN;
  const m = /^(\S+) (?:godzine|godziny|godzin|godz|h|hours?|hrs?)$|^(\d+)h$/u.exec(said);
  if (!m) return null;
  const raw = m[1] ?? m[2];
  const n = DURATION_WORDS[raw] ?? (/^\d+$/.test(raw) ? Number(raw) : NaN);
  if (Number.isNaN(n)) return null;
  return n >= 1 && n <= 4 ? n * 60 : NaN;
}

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
  const away = AWAY_PL.exec(said) ?? AWAY_EN.exec(said);
  if (away) {
    const mins = durationMinOf(away[1]);
    if (mins === null) return null;
    if (Number.isNaN(mins)) return { does: "refuse", reason: "duration" };
    return { does: "finish", mode: mins === 60 ? "hour" : "hours", durationMin: mins };
  }
  const finish = FINISH.exec(said);
  if (!finish) return null;
  const until = finish[1];
  if (until === undefined || MORNING.test(until)) return { does: "finish" };
  const hour = hourOf(until);
  if (hour === null) return null;
  return (EVENING_HOURS as readonly number[]).includes(hour) ? { does: "finish", hour } : { does: "refuse" };
}
