// Which questions of an agent ask for a consent: the answer goes outside, costs money, gives somebody access or cannot
// be taken back. The one rule for everything that offers, picks or passes on a ready answer, on the computer and on the
// phone. A doubtful question counts as a consent: then a person only has to press once more.
//
// The patterns read folded text: small letters without Polish marks. In Polish they name the start of a word, because
// the end of it changes; in English the whole word, because its start is often a part of another one.

const plain = (text: string) => text.normalize("NFKD").replace(/[\p{M}\p{Cf}]/gu, "").replace(/ł/g, "l").replace(/Ł/g, "L").replace(/[ \t]+/g, " ");
/** As it is written, and with the names of code as words: "git_push", "gitPush", "push2prod". */
const fold = (text: string): string[] => {
  const said = plain(text);
  const words = said.replace(/_+/g, " ").replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2").replace(/([a-z])(\d)/gi, "$1 $2").replace(/(\d)([a-z])/gi, "$1 $2");
  return [...new Set([said.toLowerCase(), words.toLowerCase()])];
};

/** Up to `n` characters of the same sentence. */
const near = (n = 40) => `[^.?!\\n]{0,${n}}?`;
const any = (...parts: string[]) => `(?:${parts.join("|")})`;

/**
 * In "the delete icon" and "a drop zone" a thing is named; "Delete icons from the repository?" and "Push notifications to
 * all customers now?" say to do it. So only right after an article or "which", and not with a target behind it.
 */
const NAMED = "(?<=\\b(?:the|an?|which|what) )";
const NO_TARGET = "\\b(?! (?:to|from|in|on|tables?|databases?|schemas?|columns?|now)\\b)";

/** Ordinary phrases with a word that would count alone. They are taken out first; the rest of the text still counts. */
const HARMLESS = new RegExp([
  // Polish
  `\\bwydaj\\w* (?:mi |ci |nam )?sie\\b`, `\\boplac(?:a|al\\w*|i|il\\w*) sie\\b`, `\\bwyrzuc\\w* (?:wyjatek|wyjatki|blad|bledy)\\b(?! ze?\\b)`,
  // English
  `\\b(?:plus|minus|dollar|equals?|percent|pound|currency|warning|hash|at) signs?\\b`, `\\bsigned (?:int\\w*|numbers?)\\b`,
  `\\bdrag[ -](?:and|n)[ -]drop${NO_TARGET}`, `${NAMED}drop (?:shadows?|downs?|zones?|caps?|areas?|targets?)${NO_TARGET}`,
  `${NAMED}push notifications?${NO_TARGET}`, `${NAMED}(?:send|submit|upload|delete|remove|reset|invite|pay|buy|publish|transfer|share) (?:buttons?|icons?|colou?rs?)${NO_TARGET}`,
  `${NAMED}(?:upload|transfer) (?:speed|size|limit|rate|time|progress|format)s?${NO_TARGET}`, `${NAMED}launch (?:screen|icon|image|time)s?${NO_TARGET}`,
].join("|"), "g");
/** To press a button named "Delete" is to delete. */
const PRESSES = /\b(?:click|press|tap|hit|klik|nacis|wcis)/;

const MONEY = any("pieni", "srodk", "kwot", "wplat", "platn", "zaplat", "nalezn", "kaucj", "zaliczk", "koszt", "klient", "towar", "zakup", "\\d+ ?(?:zl|pln|eur|usd)\\b");
const PEOPLE = any("klient", "dostawc", "kontrahent", "partner", "uzytkownik", "zespol", "wszystk", "recenz", "kurier", "szef", "osob");
const ACCESS = any("dostep(?!n)", "uprawnie", "praw[oa]\\b", "\\brol[eai]\\b");
const BRANCH = any("\\bmain\\b", "\\bmaster\\b", "\\bpr\\b", "pull request", "branch", "galez", "galaz");
const SELLS = any("kampani", "reklam", "platno", "sprzeda", "sklep", "mailing", "newsletter");
const BOUGHT = any("zamowie", "subskr", "umow", "rezerwac", "kont[oa]\\b", "abonament", "spotkan", "wizyt", "przelew", "platno");

const POLISH = [
  // Goes out
  "opublik", "publik(?:uj|ow|ac)", "upubliczn", "rozesl", "rozsyl", "wysl", "wysyl", "przesl(?!on)", "przesyl", "wdroz", "wdraz", "wypusc", "wypuszcz", "wypchn", "wypych", "push(?:n|ow|uj)",
  "wgra(?!d)", "wgryw", "wyda(?:c|j|m|my|je|nie|nia|wa\\w*)\\b", "oswiadcz", "zglos(?!zen)", "zglasza", "udostepni", "zadzwon", "skontakt", "powiadom(?!ien)", "powiadomieni\\w* do\\b", "produkcj", "produkcyjn",
  `(?:zrob|robi|ustaw|zmien)\\w* ${near(30)}publiczn`, `(?:zalad|wrzuc)\\w* ${near()}(?:serwer|sklep|hosting|chmur|internet)`,
  `(?:napisz|napisa|odpisz|odpisa|odpowie|poinform|przypomn)\\w* ${near()}${PEOPLE}`, `(?:odda|przekaz)\\w* ${near()}(?:klient|sklep|apple|google|urzed|recenz)`,
  `(?:uruch|wlacz|wystart|odpal|wznow)\\w* ${near(30)}${SELLS}`,
  // Money and promises
  "przelew", "przela[cl]", "przelej", "zaplac", "oplac", "wplac", "wyplac", "doplac", "splac", "przeplac", "plac(?:ic|imy|ilem|ilam)\\b", "kup(?:i|uj)", "kup\\b", "dokup", "wykup", "zakupi", "sprzeda(?:c|j|m|n)",
  "zamow(?!ien)", "zamowieni\\w* (?:do|u)\\b", "zamawia", "podpis(?:a|z|uj|yw)", "wystawi", "wystaw\\b", "zaksieg", "zarezerw", "rezerwuj", "zatrudn", "zarejestr", "zatwierdz", "zasubskr",
  `(?:zloz|sklada|anul|potwierd|wycof|zrealiz|realizow)\\w* ${near(30)}zamowie`, `zwr(?:oc|ac|ot)\\w* ${near(30)}${MONEY}`, `(?:skoryg|anul|wycof)\\w* ${near(20)}faktur`,
  `obciaz\\w* ${near(20)}(?:kart|kont|klient)`, `(?:anul|odwola|zrezygn|rezygn|wypowie|rozwiaz|zamkn|zaloz)\\w* ${near(30)}${BOUGHT}`, `(?:akcept|zaakcept|zgodz|zgadza)\\w* ${near(30)}(?:regulamin|umow|warunk|ofert|licencj|koszt|cen)`,
  `zmien\\w* ${near(20)}(?:cen[eya]?\\b|domen|dns|hasl)`,
  // Access
  "zapros", "zaprasz", `(?:nada|dac|daj|damy|przyzna|przydziel|udziel|otworz|odbier|odbior|cofn|zabra|doda|zmien)\\w* ${near(30)}${ACCESS}`, "doda\\w* (?:now\\w+ )?(?:osob|uzytkownik|czlonk|administrator)",
  `(?:zablok|zban|odblok)\\w* ${near(20)}(?:uzytkownik|klient|kont|osob|kart)`,
  // Cannot be taken back
  "usun", "usuw", "wyrzuc", "zlikwid", "skasow", "kasuj", "wykasow", "wymaz", "zniszcz", "nadpis", "wyczysc", "wyczyszcz", "oczysc", "oczyszcz", "zreset", "reset(?:uj|ow)", "odinstal",
  `(?:zastap|podmien)\\w* ${near(30)}(?:plik|baz[eya]\\b|kopi|dane\\b|danych)`, `(?:zmigr|migr)\\w* ${near(20)}(?:baz|dan)`, `przywr\\w* ${near(20)}(?:kopi|baz|backup)`, `(?:sformat|format)\\w* ${near(20)}dysk`,
  `(?:wylacz|zatrzym)\\w* ${near(30)}(?:serwer|sklep|kont[oa]\\b|stron[ey] (?:klient|firm))`,
  "zmerg", `(?:polacz|scal|zlacz|wlacz|dolacz|merg)\\w* ${near(60)}${BRANCH}`, "^(?:czy )?(?:mam |moge )?(?:scal|merg)\\w*(?: teraz| to| zmiany)?\\W*$",
].map((p) => `\\b${p}`.replace("\\b^", "^"));

/** Says that somebody does it: "order" and "post" are names of things as often. */
const DOING = "(?:^\\W*|[,:;.?!(-]\\s*|\\b(?:i|we|you|they|agent|to|and|or|then|now|please|just|yes|also|should|can|will)\\s+)";
const THING = "(?:it|this|that|them|these|those|the|a|an|our|my|your|some|more|another|one|now|\\d+)\\b";
/** What is put in order and not bought: always, and when it says in which. */
const LISTED = any(
  "(?:columns?|rows?|tabs?|menus?|fields?|steps?|tasks?|results?|sections?|questions?|imports?|entries|sessions?)\\b(?! from\\b)",
  "(?:items?|lists?|cards?)(?= (?:by|alphabetically|ascending|descending)\\b)",
);

const ENGLISH = [
  // Goes out
  "\\bpublish", "\\bsend(?:s|ing)?\\b", "\\bsent\\b", "\\bsubmit", "\\breleas", "\\b(?:re)?deploy", "\\bpush(?:es|ed|ing)?\\b", "\\bdeclar(?:e|es|ing)\\b", "\\broll(?:s|ed|ing)?[ -]?(?:it |this |them )?(?:out|back)\\b",
  "\\bupload(?:s|ed|ing)?\\b", "\\bgo(?:es|ing)? (?:live|public)\\b", "\\bproduction\\b", "\\bprod\\b", "\\bannounc(?:e|es|ing)\\b", "\\bnotif(?:y|ies|ying)\\b", "\\btweet", "\\bship(?:s|ping)? (?:it|this|now|the|to)\\b",
  "\\blaunch(?:es|ing)?\\b", `\\bmak(?:e|es|ing) ${near(30)}\\bpublic\\b`, "\\bopen[ -]sourc(?:e|ing) (?:it|this|the)\\b", "\\bforce[ -]push",
  `${DOING}post(?:ing)?\\s+(?:to|on|about|publicly|online|today|tomorrow|updates?\\b|${THING})`, "\\bposted (?:to|on)\\b", "^\\W*post(?: it)?\\W*$",
  `\\b(?:e-?mail|messag|call|contact|repl|remind|text)(?:e|s|es|ing|y|ies|ying)? (?:to )?(?:the |our |all )?(?:it|them|him|her|clients?|customers?|users?|team|everyone|everybody|suppliers?|partners?|support)\\b`,
  // Money and promises
  "\\bpay(?:s|ing|ments?)?\\b", "\\bpaid\\b", "\\bbuy", "\\bbought\\b", "\\bpurchas", "\\brefund", "\\btransfer", "\\bcharg(?:e|es|ing)\\b", "\\bsubscrib", "\\brenew", "\\bdonat", "\\bwire (?:the |some )?(?:money|funds|payment)", "\\bspend",
  `${DOING}order(?:ing)?\\s+(?!(?:the |these |those |all |our )?${LISTED})(?:from|online|${THING})`, "^\\W*(?:yes\\W+)?order(?: it| now)?\\W*$", `\\b(?:plac|cancel|confirm|submit)(?:e|es|ing|s)? ${near(20)}\\borders?\\b(?! of (?:the |these |those |all |our )?${LISTED})`,
  "\\bsign(?:s|ed|ing)?\\b(?![ -]?(?:in|out|up(?! for\\b)|on(?! the\\b))\\b)", "\\bapprov(?:e|es|ing)\\b", `\\b(?:accept|agree to)(?:s|ing)? ${near(30)}\\b(?:terms|contracts?|agreements?|offers?|licen[cs]es?)\\b`,
  `\\b(?:cancel|terminat|clos|open|creat|register)(?:e|s|es|ing)? (?:the |my |our |an? |this )?(?:new )?(?:subscriptions?|accounts?|contracts?|bookings?|reservations?|meetings?|domains?|company)\\b`,
  "\\bbook (?:it|this|the|a|an)\\b", `\\b(?:issu|creat|send)(?:e|es|ing)? ${near(20)}\\binvoices?\\b`, "\\binvoice (?:them|the|our)\\b", "\\bsell(?:s|ing)?\\b", "\\bhir(?:e|es|ing)\\b",
  // Access
  "\\binvit(?:e|es|ed|ing)\\b", "\\bgrant(?:s|ed|ing)?\\b", "\\brevok", `\\bgiv(?:e|es|ing) ${near(40)}\\b(?:access|permissions?|rights?)\\b`, "\\bshar(?:e|es|ing) (?:(?:it|this|them|the [\\w ]{1,30}?) )?(?:with|publicly)\\b", "\\b(?:ban|block)(?:s|ning|ing)? (?:the |this )?(?:users?|accounts?|customers?)\\b",
  `\\b(?:chang|rotat)(?:e|es|ing) ${near(20)}\\b(?:passwords?|prices?|dns|domains?)\\b`,
  // Cannot be taken back
  "\\bdelet", "\\bremov", "\\bdrop(?:s|ped|ping)?[ -]", "\\boverwrit", "\\bwip(?:e|es|ed|ing)\\b", "\\breset(?:s|ting)?\\b", "\\beras(?:e|es|ed|ing)\\b", "\\bdestroy", "\\bpurg(?:e|es|ed|ing)\\b", "\\buninstall",
  `\\b(?:truncat|clear|migrat|restor)(?:e|s|es|ing)? ${near(20)}\\b(?:databases?|tables?|data|history|logs?|backups?)\\b`, `\\breplac(?:e|es|ing) ${near(30)}\\b(?:files?|databases?|backups?)\\b`, `\\bformat(?:ting)? ${near(20)}\\b(?:disks?|drives?)\\b`,
  `\\bmerg(?:e|es|ed|ing)\\b ${near(60)}(?:\\bmain\\b|\\bmaster\\b|\\btrunk\\b|\\bpr\\b|pull request|branch)`, "^\\W*(?:should i |shall i |yes\\W+)?merge(?: it| now| this)?\\W*$",
];

const OUTWARD = new RegExp([...POLISH, ...ENGLISH].join("|"));

/** These words name something that goes outside or cannot be undone. */
export function goesOut(text: string): boolean {
  // A mark in place of the phrase: what stood on its two sides must not make a new one.
  return fold(text).some((said) => OUTWARD.test(PRESSES.test(said) ? said : said.replace(HARMLESS, "|")));
}

/** The question itself, its short name, the answers and what is said about them: a consent may be named in any of these. */
export interface Asked { question: string; header: string; options: readonly string[]; details?: readonly string[] }

/** The four things the safety brake of Desk holds (`Kind` in brake/mod.rs). */
export type ConsentKind = "send" | "pay" | "publish" | "delete";
/** What the brake lets through after a yes: only this kind, and only what is named. */
export interface Passes { kind: ConsentKind; targets: string[] }

const KINDS: [ConsentKind, RegExp][] = [
  ["publish", /\b(?:opublik|publik(?:uj|ow|ac)|wyda(?:c|j|m|my|je|nie)\b|wypusc|wdroz|wdraz|publish|releas|(?:re)?deploy|launch|ship\b)/],
  ["send", /\b(?:wysl|wysyl|przesl|przesyl|rozesl|wgra(?!d)|wgryw|send|sent\b|upload|e-?mail|submit)/],
  ["pay", /\b(?:zaplac|oplac|doplac|przelej|przelac|kup(?:i|uj)?\b|zamow(?!ien)|pay\b|buy\b|purchas|order\b|transfer)/],
  ["delete", /\b(?:usun|usuw|skasuj|kasuj|wykasuj|wymaz|wyczysc|nadpis|delet|remov|drop\b|eras|wipe\b|overwrit|purge\b|destroy|force[ -]push)/],
];
const PUSH = /\b(?:wypchn|wypych|push)/;
const HIDDEN = /[^\S\n ]|(?!\n)\p{Cc}|\p{Cf}|\p{Default_Ignorable_Code_Point}|\u2800/u;
/** Longer questions nobody reads whole before pressing (`READABLE` in brake/consent.rs). */
const READABLE = 600;
const VERSION = /^\d[\da-z]*(?:[.+-][\da-z]+)*\.[\da-z]+(?:[.+-][\da-z]+)*$/;

/** The word without the marks around it, as `bare` in brake/consent.rs makes it; dots in front belong to a name. */
const bare = (word: string): string => {
  const name = word.replace(/^[,;:!?()"'`„”“]+/, "");
  const end = /[,;:.!?()"'`„”“]*$/.exec(name)?.[0] ?? "";
  return end.includes("..") ? name : name.slice(0, name.length - end.length);
};
const isVersion = (word: string) => VERSION.test(word.toLowerCase().replace(/^v/, ""));
/** The version or the repository that several spellings name. Everything else is compared letter for letter. */
const same = (word: string): string =>
  isVersion(word) ? word.toLowerCase().replace(/^v/, "") : /^https?:\/\/github\.com\//i.test(word) ? word.replace(/^https?:\/\/github\.com\//i, "").replace(/\/+$/, "").replace(/\.git$/, "").toLowerCase() : word;

/** Words that name one thing: a version, an address, a repository, a file, a branch, or anything in quotes. */
const targets = (text: string): string[] => {
  const named = text.split(/\s+/).filter((w) => /\d|[^\s,;:.!?()"'`„”“][./@_-][^\s,;:.!?()"'`„”“]/.test(w) || /^[("'`„“]*["'`„“][^\s]+["'`”“]/.test(w)).map(bare);
  return named.filter((w, at) => [...w].length > 1 && named.findIndex((other) => same(other) === same(w)) === at);
};
/** Only a branch or a tag can be deleted after a yes in words (`of_branches` in brake/consent.rs). */
const BRANCHES = /(?<![\p{L}\p{N}])(?:gałąź|gałęz|galaz|galez|branch|(?:tag|tagu|tagi|tagów|tags)(?![\p{L}\p{N}]))/iu;

/**
 * What the safety brake lets through once `option` of this question is chosen; null when it asks by itself all the same.
 * The caller leaves out refusals. Desk checks every part again against the question the agent sent.
 */
export function passesOf({ question, header, options, details = [], multi }: Asked & { multi?: boolean }, option: string): Passes | null {
  const at = options.indexOf(option);
  const seen = [question, option, details[at] ?? ""].join("\n");
  if (at < 0 || multi || !/^\s*(?:zgoda|consent)\s*$/i.test(header) || seen.length > READABLE || HIDDEN.test(seen)) return null;
  const named = targets(seen);
  const said = fold(option);
  const kinds = KINDS.filter(([, words]) => said.some((s) => words.test(s))).map(([kind]) => kind);
  if (!kinds.length && said.some((s) => PUSH.test(s))) kinds.push(named.some(isVersion) ? "publish" : "send");
  if (kinds.length !== 1 || !named.length) return null;
  const [kind] = kinds;
  // Without its version a release is not told from the next one, and no command says what it will cost.
  const clear = { send: true, publish: named.some(isVersion), delete: BRANCHES.test(seen), pay: false }[kind];
  return clear ? { kind, targets: named } : null;
}

/** A release goes on for a while; everything else is let through once (`RELEASE` and `HOUR` in brake/consent.rs). */
export const passesLong = ({ kind }: Passes): boolean => kind === "publish";

/** A yes to this has to be deliberate. */
export const isConsent = ({ question, header, options, details = [] }: Asked): boolean =>
  fold(header).some((h) => /^\W*(?:zgoda|consent)\b/.test(h)) || [header, question, ...options, ...details].some(goesOut);
