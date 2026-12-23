/**
 * Punctuation the owner leaves out while writing fast: commas in front of words that open a clause, and the mark at the
 * end of a finished sentence. Only fixed rules, all of them here on the computer. A missing comma is better than a wrong
 * one, so every rule has its exceptions and a doubtful place stays as it is. When it happens is in `autocorrect.ts`.
 */

export const plain = (word: string) => word.toLowerCase().replace(/ł/g, "l").normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** Words of a list; also as written without Polish letters ("ktory"), unless the word has some of its own ("zęby"). */
function list(...rows: string[]): (word: string | undefined) => boolean {
  const words = new Set(rows.join(" ").split(/\s+/));
  const bare = new Set([...words].map(plain));
  return (word) => !!word && (words.has(word) || (word === plain(word) && bare.has(word)));
}

/** After these the clause has already been opened, so no comma comes between ("i że", "ale gdy"). */
const joins = list("i a oraz lub albo ani czy bo ale lecz że żeby aby no niż jak więc czyli gdy gdyby jeśli jeżeli skoro choć chociaż ponieważ gdyż np");
/** These belong to the word after them ("tylko gdy", "nawet jeśli", "w chwili gdy", "tuż zanim"). */
const leans = list(
  "tylko nawet właśnie dopiero zwłaszcza szczególnie także też również chyba mimo pomimo nie już jako byle zawsze co często zwykle głównie jeszcze",
  "podczas chwili momencie czasie razie wypadek tuż krótko długo chwilę zaraz dzień godzinę tydzień minutę może tak tyle ile bardziej zamiast obojętnie",
);
const that = (word: string | undefined) => word === "że";
const soThat = list("żeby żebym żebyś żebyśmy żebyście aby abym abyś abyśmy abyście");
const ifWhen = list("gdy gdyby gdybym gdybyś gdybyśmy gdybyście jeśli jeżeli skoro zanim dopóki ponieważ gdyż");
const which = list("który która które którego której któremu którym których którymi którą którzy");
const what = list("jaki jaka jakie jakiego jakiej jakiemu jakim jakich jakimi jaką jacy");
const asks = list("czy jak co gdzie kiedy dlaczego czemu ile kto kogo komu czego czym skąd dokąd");
const preposition = list("w we z ze na do od o po za przy przez pod nad dla bez przed między u dzięki podczas według wobec poza obok ku oprócz spośród");
/** "jeden z których", "na podstawie którego": the comma would belong further back. */
const holds = list(
  "jeden jedna jedno część większość żaden żadna żadne każdy każda wielu wiele kilka dwa dwie trzy cztery niektóre niektórzy oba obie połowa reszta",
  "trakcie podstawie pomocą ramach wyniku przypadku temat sprawie względu względem zależności celu stosunku skutek powodu ciągu środku końcu początku czele miejscu",
);
/** Verbs that a question hangs on: "sprawdź, czy", "nie wiem, jak". */
const knows = list(
  "wiem wiesz wie wiemy wiecie wiadomo wiedzieć sprawdź sprawdzić sprawdzę sprawdzisz zobacz zobaczyć zobaczę powiedz powiedzieć napisz napisać pokaż pokazać",
  "ustal ustalić zapytaj zapytać pytam rozumiem rozumiesz zrozumieć pamiętam pamiętasz opisz opisać wyjaśnij wyjaśnić wytłumacz wytłumaczyć ciekawe zdecyduj przypomnij pewien pewna pewny",
);
const knowsSelf = list("zastanawiam zastanów upewnij dowiedz okaże zorientuj");
const gives = list("daj dać dam dajcie dasz");
const toWhom = list("mi nam mu im jej");
const says = (word: string) => /^(?:mowi|pisa|napisa|powiedzia|wie|mysl|widz|widac|wynika|pokaz|inform|chodzi|sadz|uwaza)/.test(plain(word));
/** "jest więc", "można więc": here the word stands inside its clause. */
const thusInside = list(
  "jest są było był była będzie będą mam mamy masz ma można trzeba należy musi musimy muszę może możemy mogę możesz warto chodzi wychodzi wynika oznacza to się",
  "ten ta te tam tu teraz dziś kiedy gdzie dlaczego czemu który która mi ci go nam ja ty my",
);
/** "a" is a comma only with these; alone it can be a name or join two words. */
const andThen = list("nie potem także następnie teraz wtedy jeśli jeżeli dopiero później nawet");
const named = list("opcja opcję opcji wariant wariantu plan planu grupa grupy wersja wersję wersji punkt punktu klasa litera sekcja strona typ zestaw");
const howOther = list("zwykle zawsze dotąd ja ty on ona my wy oni coś na dla w przy poprzednio wcześniej ostatnio");
const everySome = list("godzinę dzień tydzień miesiąc minutę chwilę chwila jakiś drugi drugą trzeci parę kilka pięć dziesięć noc rano wieczór rok sekundę nieco najmniej najwyżej");
const everyNth = /^(?:drug|trzec|czwart|piat|szost|siodm|osm|dziewiat|dziesiat|setn)/;
/** "ze trzy dni": about three. */
const about = list("trzy pięć osiem jeden kilka kilkanaście pół");
const whatOf = list("o za na przez po tylko wszystko dokładnie zrób popraw usuń sprawdź pokaż robi zostaw weź napisz dodaj cofnij");
const pairs = new Set(["tam gdzie", "tam skąd", "tam dokąd", "wtedy kiedy", "tyle ile", "ten kto", "każdy kto", "wszystko co", "to co", "tego co"]);
const butWho = list("i i'm i'll i've i'd it it's we we're we'll you you're they they're he he's she she's there there's this that's");
const butOf = list("nothing anything everything everyone nobody none all no and or not cannot can't help");

interface Token { text: string; start: number; end: number; /** Lower case; "" when it is no plain word. */ word: string }

const WORD = /^[("„'«]*([\p{L}\p{N}]+(?:['’-]\p{L}+)*)[)”"»]*$/u;
const COMMAND = /^(?:git|gh|npm|npx|pnpm|yarn|bun|node|deno|cargo|rustup|docker|kubectl|tmux|ssh|scp|curl|wget|brew|python3?|pip3?|uv|cd|ls|cat|rm|mv|cp|mkdir|grep|rg|find|sed|awk|chmod|sudo|echo|export|claude|codex)$/;

function tokens(line: string, offset: number): Token[] {
  return [...line.matchAll(/\S+/g)].map(({ 0: text, index }) => ({
    text, start: offset + index, end: offset + index + text.length,
    word: /^\p{L}+(?:['’]\p{L}+)?$/u.test(text) ? text.toLowerCase().replace("’", "'") : "",
  }));
}

/** The line that ends at `end`, unless it is code, a list, a quotation, a heading or a command. */
function proseLine(text: string, end: number): Token[] | null {
  const before = text.slice(0, end);
  if (/^\s*[/!]/.test(text) || (before.match(/```/g)?.length ?? 0) % 2) return null;
  const from = before.lastIndexOf("\n") + 1;
  const line = before.slice(from);
  if ((line.match(/`/g)?.length ?? 0) % 2 || /^\s*(?:[-*+•–—]\s|(?:\d+|\p{L})[.)]\s|[/!$>#|]|```)/u.test(line) || /^(?: {4}|\t)/.test(line)) return null;
  const all = tokens(line, from);
  if (COMMAND.test(all[0]?.text ?? "") && /\s--?[a-z]/i.test(line)) return null;
  return all;
}

/** The tokens after the last finished sentence. */
function sentence(all: Token[]): Token[] {
  let from = 0;
  for (let i = 0; i < all.length - 1; i++) if (/[.!?;:…]["”)»]*$/.test(all[i].text)) from = i + 1;
  return all.slice(from);
}

/** The place of the comma that the word `i` asks for: it goes in front of the word with the returned number. */
function commaBefore(s: Token[], i: number): number | null {
  const w = s[i].word;
  const [next, left, left2] = [s[i + 1], s[i - 1]?.word, s[i - 2]?.word];
  if (!w || i < 1 || joins(left)) return null;
  const free = !leans(left);
  // "ze" is "że" for sure only where the preposition could not stand.
  if (that(w) || (w === "ze" && next && /^[abefghijknoprtu]/.test(next.word) && !about(next.word))) {
    if (left === "mimo" || left === "pomimo" || left === "chyba" || left === "tylko" || left === "zwłaszcza" || left === "zwlaszcza") {
      if (i < 2 || joins(left2) || left2 === "nie" || (!left.endsWith("mimo") && says(left2 ?? ""))) return null;
      return i - 1;
    }
    // "dlatego że" is right both ways, "z tym że" too.
    return !free || left === "dlatego" || (left === "tym" && left2 === "z") ? null : i;
  }
  if (soThat(w)) return (free || left === "tak") && left !== "bez" ? i : null;
  if (ifWhen(w)) return free && left !== "to" ? i : null;
  if (w === "bo") return left === "tylko" || (left === "to" && i < 2) ? null : i;
  if (w === "ale") return /^(?:wcale|małe|jakieś|żadne|jedno|jakies|zadne)$/.test(left ?? "") || (left === "to" && i < 2) ? null : i;
  if (w === "lecz" || w === "czyli") return i;
  if (list("więc")(w)) return i >= 2 && free && !thusInside(left) ? i : null;
  if (w === "a" && s[i].text === "a") {
    return next && andThen(next.word) && !named(left) && !s.slice(0, i).some((t) => /^(?:po)?mi[ęe]dzy$/.test(t.word)) ? i : null;
  }
  if (which(w)) {
    if (!preposition(left)) return free && left !== "to" && !holds(left) ? i : null;
    return i >= 2 && !joins(left2) && !leans(left2) && left2 !== "to" && !holds(left2) && !preposition(left2) ? i - 1 : null;
  }
  if (w === "but") return next && butWho(next.word) && !butOf(left) ? i : null;
  if (asks(w) || what(w)) {
    if (!next || (w === "jak" && (howOther(next.word) || /^naj/.test(next.word))) || (w === "co" && (everySome(next.word) || everyNth.test(plain(next.word)) || /^\d/.test(next.text)))) return null;
    if (pairs.has(`${left} ${w}`)) return left !== "to" || (i >= 2 && whatOf(left2)) ? i : null;
    const at = preposition(left) && w !== "czy" && w !== "jak" ? i - 1 : i;
    let verb = at - 1;
    if (verb > 0 && toWhom(s[verb].word)) verb--;
    if (verb < 0 || (verb === 0 && s[0].word === "wiesz" && w === "co")) return null;
    const held = s[verb].word;
    // "napisz jak człowiek" compares.
    if (w === "jak" && /^napis/.test(held)) return null;
    return knows(held) || (held === "się" || held === "sie" ? knowsSelf(s[verb - 1]?.word) : (held === "znać" || held === "znac") && gives(s[verb - 1]?.word)) ? at : null;
  }
  return null;
}

export interface Comma { /** The space that becomes ", ". */ at: number; /** What an undo is remembered by: both words. */ key: string }

/** The comma that the word finished at `end` brings: in front of it, or of the one before, when that one had to wait for it. */
export function missingComma(text: string, end: number): Comma | null {
  const all = proseLine(text, end);
  if (!all?.length) return null;
  const s = sentence(all);
  for (const i of [s.length - 1, s.length - 2]) {
    const before = i > 0 ? commaBefore(s, i) : null;
    if (before === null || before < 1) continue;
    const [left, right] = [s[before - 1], s[before]];
    if (!WORD.test(left.text) || /_|\p{Ll}\p{Lu}/u.test(left.text) || right.start !== left.end + 1 || text[left.end] !== " ") continue;
    return { at: left.end, key: `${WORD.exec(left.text)![1].toLowerCase()}, ${right.word}` };
  }
  return null;
}

const speaksPolish = list(
  "się nie to jest są na do w we z ze i że ale jak co po od dla ma mam mi mnie za o tak tu tam też już był była było będzie przy przez tego tej ten ta te tym",
  "bo czy kiedy dlaczego czemu gdzie który która które jeszcze teraz tylko wszystko zrób sprawdź popraw dodaj usuń pokaż napisz możesz żeby",
);
const speaksEnglish = list("the this that these it is are was were to and of in on for with not please can could should would do does did why what how where when i we you my our an a be been has have when after before");
const unfinished = list("the an of for with and or but in on at is are was my your our from as if");
const orders = list(
  "daj zrób sprawdź zobacz napisz powiedz popraw dodaj usuń wyślij zostaw puść idź weź użyj pokaż uruchom wrzuć przenieś zmień ustaw włącz wyłącz otwórz zamknij przygotuj",
  "wdróż napraw przetestuj opisz zapisz odpowiedz poczekaj cofnij zacznij kontynuuj pamiętaj upewnij wytłumacz wyjaśnij znajdź skróć połącz scal wypchnij odpal przeczytaj porównaj",
);
/** Said with a rising voice these are questions, so without a question word nobody can tell. */
const maybeAsks = list(
  "a może czyli serio naprawdę działa działają jest są będzie będą był była było ma mają mam mamy mogę możemy da udało wystarczy potrzeba pewno czemuż",
  "can could do does did is are was were should would will have has may am",
);
const maybeAsksLast = list("nie tak prawda ok co no right correct yes");
const asksEnglish = list("what why how when where who which whose");
const infinitive = (s: Token[]) => s.some((t) => /..(?:ć|móc|zrobic|sprawdzic|ustawic|dodac|wlaczyc|naprawic|poprawic|uruchomic)$/.test(t.word));

type Verdict = "." | "?" | null;

function polishMark(s: Token[]): Verdict {
  const [first, second, third] = s.map((t) => t.word);
  const order = s.some((t) => orders(t.word));
  const count = (word: string) => s.filter((t) => t.word === word).length;
  // Our own comma ("czy myślisz, że") does not make it doubtful, a second "czy" may ("czy tak, czy nie, zrób to").
  if (first === "czy") return !order && (count("czy") === 1 || list("mam mamy możesz możemy lepiej wolisz chcesz powinienem powinniśmy")(second)) ? "?" : null;
  if (first === "dlaczego" || first === "czemu") return order ? null : "?";
  if (asks(first) || what(first) || which(first)) {
    // "jak skończysz to daj znać"
    if (order) return count("czy") ? null : ".";
    const resumed = s.slice(first === "jak" ? 3 : 2).some((t) => t.word === "to");
    const comma = s.some((t) => t.text.endsWith(","));
    if (comma || count("czy")) return null;
    switch (first) {
      case "jak":
        if (second === "to") return (third === "działa" || third === "dziala" || third === "wygląda" || third === "wyglada" || infinitive(s)) && !resumed ? "?" : null;
        if (list("mam mamy mogę możemy można najlepiej szybko")(second)) return infinitive(s) && s.slice(3).every((t) => t.word !== "to") ? "?" : null;
        return (list("długo często dużo")(second) ? !resumed : list("działa działają wygląda wyglądają")(second) && !resumed && third !== "to") ? "?" : null;
      case "kiedy": return list("będzie będą możemy możesz")(second) && !resumed && s.length <= 5 ? "?" : null;
      case "gdzie": return list("jest są to mogę można znajdę leży leżą szukać")(second) && !resumed && !count("tam") ? "?" : null;
      case "ile": return list("to jest mamy trwa trwało kosztuje zostało czasu jeszcze")(second) && !resumed ? "?" : null;
      case "co": return list("to jest się myślisz sądzisz dalej teraz robi robisz zostało jeszcze oznacza znaczy nowego proponujesz polecasz")(second) && third !== "da" && !resumed ? "?" : null;
      case "kto": return list("to jest może ma zrobił")(second) && !resumed ? "?" : null;
      case "skąd": case "skad": return resumed ? null : "?";
      default: return !resumed && s.length <= 7 && list("jest są")(second) ? "?" : null;
    }
  }
  if (maybeAsks(first) || maybeAsksLast(s.at(-1)!.word)) return null;
  for (let i = 1; i < s.length; i++) {
    const w = s[i].word;
    const held = knows(s[i - 1].word) || s[i - 1].text.endsWith(",") || order;
    if ((w === "czy" || w === "dlaczego" || w === "czemu") && !(held && i < s.length - 1)) return null;
    if (i < 3 && (asks(w) || what(w) || which(w)) && !held) return null;
  }
  // "zrobiłeś to już", "teraz masz dostęp"
  if (!order && !list("jeśli jeżeli gdy skoro")(first) && s.slice(0, 3).some((t) => /(?:sz|łeś|łaś|les|las|byś|byście|liście|łyście)$/.test(t.word) && !/^(?:nasz|wasz|las)$/.test(t.word))) return null;
  return ".";
}

function englishMark(s: Token[]): Verdict {
  const [first, second] = s.map((t) => t.word);
  const who = list("i you we they he she it there this that the my our")(second);
  if (first === "why") return "?";
  if (first === "how" || first === "what" || first === "where" || first === "when" || first === "who" || first === "which") {
    return !s.some((t) => t.text.endsWith(",")) && list("is are does do did can could should would will")(second) ? "?" : null;
  }
  if (list("can could does did is are was were should would will have")(first)) return who ? "?" : null;
  // "do it now" is an order, "do you" a question.
  if (first === "do") return list("you we they i")(second) ? "?" : ".";
  return maybeAsks(first) || maybeAsksLast(s.at(-1)!.word) || s.slice(0, 3).some((t) => asksEnglish(t.word)) ? null : ".";
}

export interface EndMark { at: number; mark: "." | "?" }

/** The mark that the last sentence of a text about to be sent lacks. */
export function missingEnd(text: string): EndMark | null {
  const end = text.trimEnd().length;
  const all = proseLine(text, end);
  if (!all?.length) return null;
  const line = text.slice(all[0].start, end);
  if ((line.match(/\(/g)?.length ?? 0) !== (line.match(/\)/g)?.length ?? 0) || (line.match(/"/g)?.length ?? 0) % 2) return null;
  const s = sentence(all);
  const last = s.at(-1)!;
  if (s.length < 2 || !WORD.test(last.text) || /\d|\p{Ll}\p{Lu}/u.test(last.text)) return null;
  const word = WORD.exec(last.text)![1].toLowerCase();
  const polish = s.filter((t) => speaksPolish(t.word) || /[ąćęłńóśźż]/.test(t.text.toLowerCase())).length;
  const english = s.filter((t) => speaksEnglish(t.word)).length;
  const isPolish = polish >= english;
  if (Math.max(polish, english) < (COMMAND.test(s[0].text) ? 2 : 1)) return null;
  if (word.length < 2 || joins(word) || (isPolish ? preposition(word) : unfinished(word) || word === "to")) return null;
  const mark = isPolish ? polishMark(s) : englishMark(s);
  // Two words are too little to call them a sentence.
  return mark && (mark === "?" || s.length >= 3) ? { at: end, mark } : null;
}
