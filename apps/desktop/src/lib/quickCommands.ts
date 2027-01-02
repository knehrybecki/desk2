// What a short spoken command means, without any model. Pure rules, no DOM, no Tauri. Commands are Polish.
// Only a whole sentence of a known shape is a command: anything else is not guessed at.

export type ScrollTo = "up" | "down" | "top" | "bottom";

/** What the core does (`judge::Intent`), and the arrangement of windows. */
export type QuickIntent =
  | { kind: "volume"; level?: number; step?: number; mute?: boolean }
  | { kind: "open"; app: string }
  | { kind: "browse"; url: string; label: string; browser?: string }
  | { kind: "click"; name: string }
  | { kind: "type"; text: string; field?: string }
  | { kind: "scroll"; to: ScrollTo }
  | { kind: "menu"; item: "newTab" | "back" | "forward" }
  | { kind: "tab"; step: "next" | "previous" }
  | { kind: "check"; name: string; on: boolean }
  | { kind: "arrange"; left?: string; right?: string };

export type QuickCommand =
  | { kind: "do"; intent: QuickIntent }
  | { kind: "numbers" }
  /** `click`: said as "kliknij 5", so without numbers on the screen it is a button called so. */
  | { kind: "number"; n: number; click: boolean }
  | { kind: "stop" };

/** A longer sentence is not a short command. */
export const LONGEST = 140;
const VOLUME_STEP = 10;

const FOLDED: Record<string, string> = { ą: "a", ć: "c", ę: "e", ł: "l", ń: "n", ó: "o", ś: "s", ź: "z", ż: "z" };
/** Lowercase without Polish marks, letter for letter, so that places in it are places in the sentence. */
const fold = (text: string) => text.toLocaleLowerCase("pl").replace(/[ąćęłńóśźż]/gu, (c) => FOLDED[c]);

/** What people say before a command: "halo", "hej desk", "dobra". Never the whole sentence. */
const OPENING = /^(?:(?:halo|hej|hey|desk|ok|okej|dobra|dobrze|słuchaj|no|a) )+(?=\S)/iu;
/** Without what dictation adds: quotes, commas, the full stop, "proszę". */
const clean = (raw: string) =>
  raw
    .replace(/[„”"«»]/gu, "")
    .replace(/[,;]/gu, " ")
    .replace(/[.!?…:]+(?=\s|$)/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(OPENING, "")
    .replace(/^(?:proszę|prosze) | (?:proszę|prosze)$/giu, "");

const ONES = "zero jeden dwa trzy cztery piec szesc siedem osiem dziewiec".split(" ");
const TEENS = "dziesiec jedenascie dwanascie trzynascie czternascie pietnascie szesnascie siedemnascie osiemnascie dziewietnascie".split(" ");
const TENS = "dwadziescia trzydziesci czterdziesci piecdziesiat szescdziesiat siedemdziesiat osiemdziesiat dziewiecdziesiat".split(" ");
const ALSO: Record<string, number> = { jedna: 1, jedno: 1, jedynka: 1, dwie: 2, dwojka: 2, trojka: 3 };

/** Cyrillic letters as a Pole would write the same sounds. */
const LATIN: Record<string, string> = {
  а: "a", б: "b", в: "w", г: "g", д: "d", е: "e", ё: "io", ж: "ż", з: "z", и: "i", й: "j", к: "k", л: "l", м: "m", н: "n",
  о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "ch", ц: "c", ч: "cz", ш: "sz", щ: "szcz", ъ: "", ы: "y", ь: "",
  э: "e", ю: "ju", я: "ja", і: "i",
};
/** The local Parakeet writes short Polish words in Cyrillic now and then ("Так" for "tak"). */
export const latin = (text: string) =>
  // A soft "n" before "e" is how Polish "nie" sounds.
  text.replace(/([Нн])е/gu, (_, n: string) => `${n}ие`).replace(/[\u0400-\u04ff]/gu, (c) => {
    const plain = LATIN[c.toLocaleLowerCase("pl")];
    if (plain === undefined) return c;
    return c === c.toLocaleLowerCase("pl") ? plain : plain.charAt(0).toLocaleUpperCase("pl") + plain.slice(1);
  });

/** A number said in words or digits, up to 199; null for anything else. */
export function spokenNumber(said: string): number | null {
  const text = fold(said).trim();
  if (/^\d{1,3}$/u.test(text)) return Number(text);
  const words = text.split(" ");
  let total = 0;
  if (words[0] === "sto") {
    words.shift();
    total = 100;
    if (words.length === 0) return total;
  }
  const [first, second, ...more] = words;
  if (more.length) return null;
  const tens = TENS.indexOf(first);
  if (tens >= 0) {
    const one = second === undefined ? 0 : ONES.indexOf(second);
    return one < 0 || (second !== undefined && one === 0) ? null : total + (tens + 2) * 10 + one;
  }
  if (second !== undefined) return null;
  if (TEENS.includes(first)) return total + 10 + TEENS.indexOf(first);
  const one = ONES.indexOf(first);
  if (one >= 0) return total && one === 0 ? null : total + one;
  return first in ALSO ? total + ALSO[first] : null;
}

// As few words as fit, so that "procent" after it is not taken for one of them.
const NUMBER = "(\\d{1,3}|[a-z]+(?: [a-z]+){0,2}?)";

function volume(text: string): QuickIntent | null {
  const set = new RegExp(`^(?:(?:ustaw|daj|zrob) )?(?:glosnosc|dzwiek)(?: na)? ${NUMBER}(?: ?%| procent\\w*)?$`, "u").exec(text);
  if (set) {
    const level = spokenNumber(set[1]);
    return level === null || level > 100 ? null : { kind: "volume", level };
  }
  const by = new RegExp(`^(?:(?:troche|nieco) )?(ciszej|glosniej|przycisz|scisz|podglosnij|poglosnij)(?: (?:dzwiek|muzyke))?(?: o ${NUMBER}(?: ?%| procent\\w*)?)?$`, "u").exec(text);
  if (by) {
    const amount = by[2] === undefined ? VOLUME_STEP : spokenNumber(by[2]);
    if (amount === null || amount > 100) return null;
    return { kind: "volume", step: /^(?:ciszej|przycisz|scisz)$/u.test(by[1]) ? -amount : amount };
  }
  if (/^(?:wycisz(?: (?:dzwiek|muzyke|komputer|maca))?|wylacz dzwiek)$/u.test(text)) return { kind: "volume", mute: true };
  if (/^(?:wlacz dzwiek|przywroc dzwiek|odcisz(?: dzwiek)?)$/u.test(text)) return { kind: "volume", mute: false };
  return null;
}

const SCROLL: [RegExp, ScrollTo][] = [
  [/^(?:w dol|na dol|nizej)$/u, "down"],
  [/^(?:w gore|wyzej)$/u, "up"],
  [/^(?:na sam (?:dol|koniec)|na koniec(?: strony)?|na dol strony)$/u, "bottom"],
  [/^(?:na sama gore|na sam (?:poczatek|gore)|na poczatek(?: strony)?|na gore(?: strony)?)$/u, "top"],
];
function scroll(text: string): QuickIntent | null {
  const said = /^(?:przewin|przewijaj|zjedz|scrolluj|skroluj)(?: strone)? (.+)$/u.exec(text)?.[1];
  const to = said && SCROLL.find(([shape]) => shape.test(said))?.[1];
  return to ? { kind: "scroll", to } : null;
}

/** Items of the menu and tabs of the program in front: whole sentences only. */
const AT_HAND: [RegExp, QuickIntent][] = [
  [/^(?:(?:otworz )?nowa karte|nowa karta|otworz karte)$/u, { kind: "menu", item: "newTab" }],
  [/^(?:wstecz|cofnij strone|poprzednia strona|wroc na poprzednia strone)$/u, { kind: "menu", item: "back" }],
  [/^(?:do przodu|nastepna strona)$/u, { kind: "menu", item: "forward" }],
  [/^nastepna karta$/u, { kind: "tab", step: "next" }],
  [/^poprzednia karta$/u, { kind: "tab", step: "previous" }],
];

/** Words that no name of an application or a button starts a longer sentence with. */
const SENTENCE = /(?:^| )(?:i|oraz|a|zeby|aby|bo|gdzie|jak|czy|ktory|ktora|co)(?: |$)/u;

/** The name as the person said it, at the place where the rule found it. */
function named(said: string, match: RegExpExecArray, group: number): string | undefined {
  const at = match.indices?.[group];
  return at && said.slice(at[0], at[1]);
}

const LEFT = "(?:po|na) lew(?:ej|a)(?: stron(?:ie|e))?";
const RIGHT = "(?:po|na) praw(?:ej|a)(?: stron(?:ie|e))?";
const PUT = "(?:(?:daj|ustaw|przesun|przenies|otworz|pokaz|poloz) )?";
const ARRANGE: [RegExp, "left" | "right", "left" | "right" | null][] = [
  [new RegExp(`^${PUT}(.+?) ${LEFT} (?:(?:a|i) )?(.+?) ${RIGHT}$`, "du"), "left", "right"],
  [new RegExp(`^${PUT}(.+?) ${RIGHT} (?:(?:a|i) )?(.+?) ${LEFT}$`, "du"), "right", "left"],
  [new RegExp(`^${PUT}(.+?) ${LEFT}$`, "du"), "left", null],
  [new RegExp(`^${PUT}(.+?) ${RIGHT}$`, "du"), "right", null],
];
/** "Safari po lewej": up to three words name the application, and no sentence. */
const isName = (name: string) => name.split(" ").length <= 3 && !SENTENCE.test(fold(name));

function arrange(said: string, text: string): QuickIntent | null {
  for (const [shape, first, second] of ARRANGE) {
    const match = shape.exec(text);
    if (!match) continue;
    const intent: QuickIntent = { kind: "arrange" };
    for (const [side, group] of [[first, 1], [second, 2]] as const) {
      if (!side) continue;
      const name = named(said, match, group);
      // "kliknij zakładkę po lewej" is a click, not a window.
      if (!name || !isName(name) || /^(?:kliknij|nacisnij|wcisnij|wpisz|co|to jest)(?: |$)/u.test(fold(name))) return null;
      intent[side] = name;
    }
    return intent;
  }
  return null;
}

// "włącz" is not here: "włącz tryb ciemny" is not the name of an application.
// "otwórz X" and "wejdź w X" open the application when one exists, or click the only control called so in the front window.
const OPEN = /^(?:otworz|uruchom|odpal|(?:wejdz|wejsc) (?:mi )?(?:w|do)|(?:wez|wiecie|wejdzcie)(?: w)?|przejdz do) (?:mi )?(?:(?:aplikacje|aplikacji|apke|apki|program|programu) )?(.+)$/du;
const SITES = new Map(Object.entries({
  allegro: "allegro.pl", youtube: "youtube.com", google: "google.com", gmail: "mail.google.com",
  facebook: "facebook.com", messenger: "messenger.com", instagram: "instagram.com", x: "x.com",
  linkedin: "linkedin.com", github: "github.com", chatgpt: "chatgpt.com", claude: "claude.ai",
  wikipedia: "pl.wikipedia.org", "mapy google": "maps.google.com", tlumacz: "translate.google.com",
  olx: "olx.pl", onet: "onet.pl", wp: "wp.pl", netflix: "netflix.com", spotify: "open.spotify.com",
}));
/** Entries in SITES that are also desktop apps: "Otwórz Spotify" opens the app, "Wejdź na Spotify" opens the site. */
const APP_SITES = new Set(["spotify", "messenger", "chatgpt", "claude"]);
/** Known desktop app names and Polish aliases (folded), so a stray ASR ".pl" or " per" tail does not turn them into a URL. */
const KNOWN_APPS = new Set([
  "safari", "przegladarka", "przegladarke", "przegladarki", "chrome", "google chrome", "brave", "brave browser",
  "arc", "firefox", "finder", "pliki mac", "terminal", "konsola", "konsole", "terminala", "iterm", "iterm2",
  "notatki", "notatek", "notatnik", "notatnika", "notes", "kalkulator", "kalkulatora", "calculator",
  "kalendarz", "kalendarza", "calendar", "poczta", "poczte", "poczty", "mail", "maila",
  "wiadomosci", "messages", "ustawienia", "ustawien", "ustawienia systemowe", "ustawien systemowych", "system settings",
  "spotify", "muzyka", "word", "slack", "discord", "figma", "cursor", "vscode", "vs code", "visual studio code", "code",
  "xcode", "whatsapp", "telegram", "notion", "linear", "messenger", "chatgpt", "claude",
]);
const BROWSE = /^(?:(?:wejdz|przejdz) na|otworz (?:strone|witryne)(?: internetowa)?) (.+)$/du;
const SEARCH = /^wyszukaj (.+?)(?: w google)?$/du;
const TWO_STEPS = /^(otworz .+?)(?: i |[,;] *(?:i )?| )(?:a )?((?:wejdz na|przejdz na|otworz strone|wyszukaj) .+)$/du;
const OTHER_STEP = /(?:^| )(?:otworz|wejdz|przejdz|wyszukaj|kliknij|wpisz|wyslij|usun|opublikuj|zaplac)(?: |$)/u;

/** Strips a stray ASR tail ("?", ".pl", " per") so callers can check an exact match without it. */
function stripAsrTail(label: string): string | null {
  const trimmed = label.trim();
  const next = trimmed.replace(/\?+$/u, "").trim().replace(/(?:\.pl| per)$/iu, "").trim();
  return next && next !== trimmed ? next : null;
}

export function webAddress(label: string): string | null {
  if (!/^(?:https:\/\/)?[\p{L}\d-]+(?:\.[\p{L}\d-]+)+(?::\d+)?(?:[/?#][^\s\\]*)?$/iu.test(label)) return null;
  try {
    const url = new URL(/^https:\/\//iu.test(label) ? label : `https://${label}`);
    return url.username || url.password ? null : url.href;
  } catch {
    return null;
  }
}

/** A paired instruction may only use a recognized destination or an explicit search. */
function browse(said: string, browser?: string): QuickIntent | null {
  const text = fold(said);
  const search = SEARCH.exec(text);
  const match = search ?? BROWSE.exec(text);
  if (!match) return null;
  const label = named(said, match, 1)!;
  // Do not execute the first half of a longer instruction.
  if (OTHER_STEP.test(fold(label)) || (!search && SENTENCE.test(fold(label)))) return null;
  const known = SITES.get(fold(label));
  let url = !search && (known ? `https://${known}/` : webAddress(label));
  let shownLabel = label;
  if (!search && !url) {
    const bare = stripAsrTail(label);
    const bareKnown = bare ? SITES.get(fold(bare)) : undefined;
    if (bare && bareKnown) {
      url = `https://${bareKnown}/`;
      shownLabel = bare;
    }
  }
  if (url) return { kind: "browse", url, label: shownLabel, ...(browser && { browser }) };
  if (!search && (browser || /[.@:/\\]/u.test(label))) return null;
  const google = new URL("https://www.google.com/search");
  google.searchParams.set("q", label);
  return { kind: "browse", url: google.href, label, ...(browser && { browser }) };
}

const CLICK = /^(?:kliknij|nacisnij|wcisnij|wybierz) (?:na )?(?:(?:przycisk|ikone|link|zakladke|pole) )?(.+)$/du;
const TYPE_INTO = /^wpisz (.+) w pol[eu] (.+)$/du;
const TYPE = /^wpisz (.+)$/du;
// "włącz" is left out here too: a mode is often not a box.
const CHECK = /^(zaznacz|odznacz) (?:(?:pole|opcje) )?(.+)$/du;

/** The numbers on the screen, and what ends a step. */
function screen(text: string): QuickCommand | null {
  if (/^(?:stop|anuluj|przerwij|zatrzymaj|schowaj numery|zamknij numery|ukryj numery)$/u.test(text)) return { kind: "stop" };
  if (/^(?:(?:pokaz|wyswietl) )?(?:numery|numerki|liczby)(?: na (?:ekranie|przyciskach))?$/u.test(text)) return { kind: "numbers" };
  return null;
}

/**
 * How the local Parakeet writes the words of commands when it mishears them, folded and in Latin letters. Only what is
 * no Polish word of its own in that place; a word with another meaning belongs to `OFFERED`.
 */
const MISHEARD: [RegExp, string][] = [
  [/^((?:troche |nieco )?)tiszej(?= |$)/u, "$1ciszej"],
  [/^szcztiz$/u, "scisz"],
  [/ dwiek$/u, " dzwiek"],
  [/^wlad (?=dzwiek$)/u, "wlacz "],
  [/^prze[wv]ie?[nm] /u, "przewin "],
  [/^(?:zied|zjec|zjet) /u, "zjedz "],
  [/^skrluj /u, "skroluj "],
  // The last sound of "dół" is lost, or the two words are written as one.
  [/ w ?(?:dol|do|du|dul)$/u, " w dol"],
  [/ na (?:do|du|dul)$/u, " na dol"],
  [/ na sam (?:do|du|dul|duchu)$/u, " na sam dol"],
  [/^pokarz /u, "pokaz "],
  [/ nomery$/u, " numery"],
];

/**
 * A misheard sentence, mended. It is run without asking, so it may only be what is harmless and easily undone: volume,
 * scrolling and the numbers. A press, typing, an application and a number are never mended, and neither is an answer to
 * a question (`spokenAnswer`).
 */
function mended(text: string): QuickCommand | null {
  const fixed = MISHEARD.reduce((words, [heard, meant]) => words.replace(heard, meant), text);
  if (fixed === text) return null;
  const intent = volume(fixed) ?? scroll(fixed);
  return intent ? { kind: "do", intent } : screen(fixed);
}

export function parseQuick(raw: string): QuickCommand | null {
  const said = clean(raw);
  if (!said || said.length > LONGEST) return null;
  const text = fold(said);
  const run = (intent: QuickIntent | null): QuickCommand | null => (intent ? { kind: "do", intent } : null);

  const shown = screen(text);
  if (shown) return shown;

  const number = new RegExp(`^(?:(kliknij|wybierz|nacisnij|wcisnij) )?(?:numer )?${NUMBER}$`, "u").exec(text);
  const n = number && spokenNumber(number[2]);
  if (number && n !== null) return { kind: "number", n, click: !!number[1] };

  // What is typed keeps its own punctuation.
  const dictated = raw.trim().replace(/\s+/gu, " ").replace(/^(?:proszę|prosze),? /iu, "");
  const folded = fold(dictated);
  const into = TYPE_INTO.exec(folded.replace(/[.!?]+$/u, ""));
  if (into) return run({ kind: "type", text: named(dictated, into, 1)!, field: named(dictated, into, 2)! });
  const typed = TYPE.exec(folded);
  if (typed) {
    // The full stop that dictation puts after a command is not a part of the text.
    const words = named(dictated, typed, 1)!.replace(/(?<![.!?])[.]$/u, "").replace(/^["„]|["”]$/gu, "");
    return words ? run({ kind: "type", text: words }) : null;
  }

  const known = volume(text) ?? scroll(text) ?? AT_HAND.find(([shape]) => shape.test(text))?.[1] ?? arrange(said, text);
  if (known) return run(known);

  const box = CHECK.exec(text);
  if (box) {
    const name = named(said, box, 2)!;
    return isName(name) ? run({ kind: "check", name, on: box[1] === "zaznacz" }) : null;
  }
  // Keep the comma for the paired form and keep punctuation inside URLs and searches.
  const navigation = raw.trim().replace(/^[„"«]|[”"»]$/gu, "").replace(/[.!?…]+$/u, "")
    .replace(/^(?:(?:halo|hej|desk|proszę|prosze)[, ]+)+/iu, "").trim();
  const paired = TWO_STEPS.exec(fold(navigation));
  if (paired) {
    const first = named(navigation, paired, 1)!;
    const browser = OPEN.exec(fold(first));
    const app = browser && named(first, browser, 1);
    return app && isName(app) ? run(browse(named(navigation, paired, 2)!, app)) : null;
  }
  if (BROWSE.test(fold(navigation)) || SEARCH.test(fold(navigation))) return run(browse(navigation));
  // Known website ("Otwórz Allegro", "Otwórz Allegro Per") or a known desktop app with a stray ASR tail ("Otwórz przeglądarkę.pl").
  const openNav = OPEN.exec(fold(navigation));
  if (openNav) {
    const target = named(navigation, openNav, 1)!;
    const foldedTarget = fold(target);
    const bare = stripAsrTail(target);
    const foldedBare = bare ? fold(bare) : "";
    const siteName = SITES.has(foldedTarget) && !APP_SITES.has(foldedTarget)
      ? target
      : bare && SITES.has(foldedBare) && !APP_SITES.has(foldedBare) && !webAddress(target)
        ? bare
        : null;
    if (siteName) return run({ kind: "browse", url: `https://${SITES.get(fold(siteName))}/`, label: siteName });
    if (bare && KNOWN_APPS.has(foldedBare)) return run({ kind: "open", app: bare });
  }
  // "Otwórz onet.pl" is also an address, while "Otwórz Spotify" opens the app.
  const address = /^otworz (\S+\.\S+)$/du.exec(fold(navigation));
  if (address) return run(browse(`otwórz stronę ${named(navigation, address, 1)}`));

  const open = OPEN.exec(text);
  if (open) {
    const app = named(said, open, 1)!;
    return isName(app) ? run({ kind: "open", app }) : null;
  }
  const click = CLICK.exec(text);
  if (click) {
    const name = named(said, click, 1)!;
    return name.length <= 60 && name.split(" ").length <= 6 ? run({ kind: "click", name }) : null;
  }
  return mended(text);
}

const sign = (mute?: boolean) => (mute ? "Wycisz" : "Włącz dźwięk");
const SCROLL_SAID: Record<ScrollTo, string> = { up: "Przewiń w górę", down: "Przewiń w dół", top: "Przewiń na sam początek", bottom: "Przewiń na sam dół" };

/** The command in the words that Desk understands, for the bar. */
export function sayQuick(command: QuickCommand): string {
  if (command.kind === "numbers") return "Pokaż numery";
  if (command.kind === "number") return String(command.n);
  if (command.kind === "stop") return "Stop";
  const { intent } = command;
  switch (intent.kind) {
    case "volume":
      if (intent.level !== undefined) return `Głośność ${intent.level}`;
      if (intent.step !== undefined) return intent.step < 0 ? "Ciszej" : "Głośniej";
      return sign(intent.mute);
    case "open":
      return `Otwórz ${intent.app}`;
    case "browse":
      return intent.browser ? `Otwórz ${intent.browser} i wejdź na ${intent.label}` : `Otwórz ${intent.label}`;
    case "click":
      return `Kliknij ${intent.name}`;
    case "type":
      return `Wpisz ${intent.text}`;
    case "scroll":
      return SCROLL_SAID[intent.to];
    case "menu":
      return { newTab: "Nowa karta", back: "Wstecz", forward: "Do przodu" }[intent.item];
    case "tab":
      return intent.step === "next" ? "Następna karta" : "Poprzednia karta";
    case "check":
      return `${intent.on ? "Zaznacz" : "Odznacz"} ${intent.name}`;
    case "arrange":
      return [intent.left && `${intent.left} po lewej`, intent.right && `${intent.right} po prawej`].filter(Boolean).join(", ");
  }
}

/** Words of the commands that a mishearing is pulled towards. */
const KEYWORDS = ["glosnosc", "ciszej", "glosniej", "wycisz", "przewin", "otworz", "kliknij", "pokaz", "numery", "dol", "gore", "lewej", "prawej"];

function distance(a: string, b: string): number {
  let row = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** Whole sentences that Parakeet writes for a command and that are Polish words with a meaning of their own. */
const OFFERED: Record<string, string> = { przeciez: "przycisz", wyc: "wycisz" };
/** A direction alone, or after a word that may as well be about the person: "wróć na górę". */
const WAY = /^(?:(?:idz|id|wed|przejdz|przyjdz|wroc) )?(.+)$/u;

/** The command that what was heard is closest to, to offer and never to run by itself; null when none is close. */
export function suggestQuick(raw: string): QuickCommand | null {
  const words = clean(raw).split(" ");
  if (!words[0] || words.length > 8) return null;
  const text = fold(words.join(" "));
  if (Object.hasOwn(OFFERED, text)) return parseQuick(OFFERED[text]);
  const way = parseQuick(`przewin ${WAY.exec(text)?.[1]}`);
  if (way) return way;
  let changed = false;
  const fixed = words.map((word) => {
    const heard = fold(word);
    if (KEYWORDS.includes(heard) || spokenNumber(heard) !== null || heard.length < 4) return word;
    const [best, off] = KEYWORDS.map((k) => [k, distance(heard, k)] as const).sort((a, b) => a[1] - b[1])[0];
    if (off > (heard.length < 6 ? 1 : 2)) return word;
    changed = true;
    return best;
  });
  const command = changed ? parseQuick(fixed.join(" ")) : null;
  // A name that was mended would be a guess about the person's screen.
  if (command?.kind === "do" && command.intent.kind === "type") return null;
  return command;
}

/** Quick-command verb prefixes that a saved replay voice command must never start with. */
const REPLAY_VOICE_FORBIDDEN_PREFIX =
  /^(?:kliknij|nacisnij|wcisnij|wybierz|otworz|uruchom|odpal|wejdz|przejdz|wpisz|przewin|przewijaj|zjedz|scrolluj|skroluj|zaznacz|odznacz|zamknij karte|glosnosc|ciszej|glosniej|wycisz|pokaz numery|wyszukaj)\b/u;

/** Normalizes a spoken or configured replay voice phrase for exact whole-sentence matching (no typo forgiveness). */
export function normalizeReplayVoice(raw: string): string {
  return clean(raw).toLocaleLowerCase("pl");
}

/** True when a replay voice phrase collides with a built-in quick command or starts with its verb prefix. */
export function collidesWithQuickCommand(phrase: string): boolean {
  const normalized = normalizeReplayVoice(phrase);
  if (!normalized) return false;
  if (REPLAY_VOICE_FORBIDDEN_PREFIX.test(fold(normalized))) return true;
  return parseQuick(normalized) !== null;
}

/** Matches a spoken sentence against saved replays by exact whole phrase, without forgiving typos. */
export function matchReplayVoice<T extends { voice?: string | null }>(raw: string, replays: readonly T[]): T | null {
  const said = normalizeReplayVoice(raw);
  if (!said) return null;
  return replays.find((item) => {
    const voice = item.voice ? normalizeReplayVoice(item.voice) : "";
    return voice.length > 0 && voice === said;
  }) ?? null;
}
