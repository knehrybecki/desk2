import type {
  FrontDataMode,
  FrontKind,
  FrontReason,
  FrontSize,
  FrontSkipped,
  FrontText,
} from "@desk2/protocol";
import type { Lang } from "@/i18n";
import { plural } from "@/lib/answerParts";

export type FrontLang = Lang;

/** All 17 defect kinds: short plain-language explanation of why it bothers a person. */
export const FRONT_KIND_WHY: Record<FrontKind, FrontText> = {
  "page-wide": {
    pl: "Strona jest szersza niż ekran, więc użytkownik musi przewijać ją w bok.",
    en: "The page is wider than the screen, forcing the user to scroll sideways.",
  },
  "text-cut": {
    pl: "Część napisu jest ucięta i nie da się przeczytać całego komunikatu.",
    en: "Part of the text is cut off and cannot be read in full.",
  },
  "text-spill": {
    pl: "Tekst wychodzi poza swoją ramkę lub przycisk i psuje układ ekranu.",
    en: "Text spills outside its box or button and breaks the layout.",
  },
  "text-ellipsis": {
    pl: "Ważna etykieta została skrócona wielokropkiem, więc nie widać pełnej nazwy.",
    en: "An important label is truncated with an ellipsis, hiding the full text.",
  },
  overlap: {
    pl: "Elementy nachodzą na siebie, zasłaniając tekst lub przycisk.",
    en: "Elements overlap each other, covering text or a button.",
  },
  "off-screen": {
    pl: "Przycisk albo panel wystaje poza krawędź ekranu i nie da się z niego wygodnie skorzystać.",
    en: "A button or panel extends past the screen edge and is hard or impossible to use.",
  },
  contrast: {
    pl: "Napis ma za słaby kontrast z tłem, więc trudno go przeczytać.",
    en: "The text has too little contrast against the background and is hard to read.",
  },
  "touch-target": {
    pl: "Przycisk na telefonie jest zbyt mały, żeby wygodnie w niego trafić palcem.",
    en: "The tap target on a phone is too small to hit comfortably with a finger.",
  },
  "broken-image": {
    pl: "Obrazek się nie wczytuje i zostawia pustą ramkę z błędem.",
    en: "An image fails to load and leaves an empty broken frame.",
  },
  blank: {
    pl: "Ekran otwiera się pusty zamiast pokazać treść użytkownikowi.",
    en: "The screen renders blank instead of showing content.",
  },
  loading: {
    pl: "Ekran utknął na wczytywaniu i nigdy nie pokazuje właściwej treści.",
    en: "The screen is stuck in a loading state and never shows its content.",
  },
  leak: {
    pl: "Na ekranie widać surowe słowa techniczne z kodu (np. „undefined” lub „NaN”), co wygląda jak awaria.",
    en: "Raw technical text from code (such as \"undefined\" or \"NaN\") is visible on screen.",
  },
  "no-name": {
    pl: "Przycisk lub pole nie ma dostępnej nazwy, więc czytnik ekranu nie wie, do czego służy.",
    en: "A button or field has no accessible name, so screen readers cannot announce its purpose.",
  },
  "odd-one": {
    pl: "Ten widok wygląda inaczej niż pozostałe warianty tego samego ekranu i może być zepsuty.",
    en: "This view looks noticeably different from other variants of the same screen and may be broken.",
  },
  "js-error": {
    pl: "Podczas otwierania lub używania ekranu pojawił się błąd programu w przeglądarce.",
    en: "A JavaScript error occurred in the browser while opening or using this screen.",
  },
  "request-failed": {
    pl: "Żądanie o dane zakończyło się błędem, więc część ekranu nie działa lub jest pusta.",
    en: "A data request failed, leaving part of the screen empty or broken.",
  },
  "dead-click": {
    pl: "Kliknięcie przycisku nic nie robi albo przechwytuje je niewidoczna warstwa na wierzchu.",
    en: "Clicking the button does nothing, or an invisible layer on top blocks the click.",
  },
};

/** All run stop/failure reasons in plain language. */
export const FRONT_REASON_TEXT: Record<FrontReason, FrontText> = {
  packages: {
    pl: "Pakiety projektu nie są jeszcze zainstalowane.",
    en: "The project's packages are not installed yet.",
  },
  command: {
    pl: "Nie udało się znaleźć polecenia uruchamiającego front projektu.",
    en: "Could not find the command that starts the project's frontend.",
  },
  code: {
    pl: "Projekt nie kompiluje się przez błąd w kodzie.",
    en: "The project does not compile because of an error in the code.",
  },
  timeout: {
    pl: "Lokalny serwer projektu nie odpowiedział na czas.",
    en: "The local project server did not respond in time.",
  },
  browser: {
    pl: "Na tym komputerze nie znaleziono przeglądarki Chrome, Chromium, Brave ani Edge.",
    en: "No Chrome, Chromium, Brave, or Edge browser was found on this computer.",
  },
  lost: {
    pl: "Serwer projektu albo przeglądarka zamknęły się w trakcie sprawdzania.",
    en: "The project server or browser closed unexpectedly during the check.",
  },
  limit: {
    pl: "Osiągnięto limit czasu lub liczby stanów — resztę znajdziesz na liście pominiętych, a kolejny przebieg pójdzie dalej.",
    en: "Reached the time or state limit — remaining areas are listed under skipped and the next run will continue from there.",
  },
  person: {
    pl: "Sprawdzanie zostało zatrzymane przez Ciebie.",
    en: "You stopped the check.",
  },
  turn: {
    pl: "Przerwała je nowa wiadomość do agenta. Uruchom sprawdzanie ponownie, aby je dokończyć.",
    en: "A new message to the agent interrupted it. Run the check again to finish it.",
  },
  closed: {
    pl: "Desk albo sesja zamknęły się w trakcie. Uruchom sprawdzanie ponownie, aby je dokończyć.",
    en: "Desk or the session closed during the check. Run it again to finish it.",
  },
};

/** All 4 skipped-area reasons. */
export const FRONT_SKIPPED_WHY: Record<FrontSkipped["why"], FrontText> = {
  login: { pl: "wymaga logowania", en: "requires sign-in" },
  server: { pl: "wymaga serwera", en: "requires server" },
  time: { pl: "przekroczono czas", en: "time limit reached" },
  unreachable: { pl: "niedostępne", en: "unreachable" },
};

/** All 4 sample-data modes. */
export const FRONT_DATA_MODE_LABEL: Record<FrontDataMode, FrontText> = {
  normal: { pl: "Zwykłe", en: "Normal" },
  empty: { pl: "Puste", en: "Empty" },
  error: { pl: "Błąd", en: "Error" },
  long: { pl: "Długie", en: "Long" },
};

/** Device size labels (kept local to Front so global i18n "Komputer" -> "Computer" stays untouched). */
export const FRONT_SIZE_LABEL: Record<FrontSize, FrontText> = {
  desktop: { pl: "Komputer", en: "Desktop" },
  tablet: { pl: "Tablet", en: "Tablet" },
  phone: { pl: "Telefon", en: "Phone" },
  window: { pl: "Najmniejsze okno", en: "Smallest window" },
};

export function frontText(text: FrontText, lang: FrontLang): string {
  return text[lang];
}

export function frontKindWhy(kind: FrontKind, lang: FrontLang): string {
  return FRONT_KIND_WHY[kind][lang];
}

export function frontReasonText(reason: FrontReason, lang: FrontLang): string {
  return FRONT_REASON_TEXT[reason][lang];
}

export function frontSkippedWhy(why: FrontSkipped["why"], lang: FrontLang): string {
  return FRONT_SKIPPED_WHY[why][lang];
}

export function frontDataModeLabel(mode: FrontDataMode, lang: FrontLang): string {
  return FRONT_DATA_MODE_LABEL[mode][lang];
}

export function frontSizeLabel(size: FrontSize, lang: FrontLang): string {
  return FRONT_SIZE_LABEL[size][lang];
}

/** Preserves any custom theme name (e.g. "sepia", "contrast") instead of collapsing it to "Light". */
export function frontThemeLabel(theme: string, lang: FrontLang): string {
  if (theme === "light") return lang === "en" ? "Light" : "Jasny";
  if (theme === "dark") return lang === "en" ? "Dark" : "Ciemny";
  return theme;
}

export function frontLanguageLabel(code: string, lang: FrontLang): string {
  if (code === "pl") return lang === "en" ? "Polish" : "Polski";
  if (code === "de") return lang === "en" ? "German" : "Niemiecki";
  if (code === "en") return lang === "en" ? "English" : "Angielski";
  return code.toUpperCase();
}

// ---- Polish & English grammatical plurals (built on apps/desktop/src/lib/answerParts.ts `plural`) ----

export function frontWord(
  lang: FrontLang,
  n: number,
  plForms: [string, string, string],
  enForms: [string, string],
): string {
  return lang === "pl"
    ? plural(n, plForms[0], plForms[1], plForms[2])
    : n === 1
      ? enForms[0]
      : enForms[1];
}

export function frontCount(
  lang: FrontLang,
  n: number,
  plForms: [string, string, string],
  enForms: [string, string],
): string {
  return `${n} ${frontWord(lang, n, plForms, enForms)}`;
}

export const countScreens = (n: number, lang: FrontLang) =>
  frontCount(lang, n, ["ekran", "ekrany", "ekranów"], ["screen", "screens"]);

export const countThemes = (n: number, lang: FrontLang) =>
  frontCount(lang, n, ["motyw", "motywy", "motywów"], ["theme", "themes"]);

export const countLanguages = (n: number, lang: FrontLang) =>
  frontCount(lang, n, ["język", "języki", "języków"], ["language", "languages"]);

export const countViews = (n: number, lang: FrontLang) =>
  frontCount(lang, n, ["widok", "widoki", "widoków"], ["view", "views"]);

export const countProblems = (n: number, lang: FrontLang) =>
  frontCount(lang, n, ["problem", "problemy", "problemów"], ["problem", "problems"]);

export const countPlaces = (n: number, lang: FrontLang) =>
  frontCount(lang, n, ["miejsce", "miejsca", "miejsc"], ["place", "places"]);

export const foundStatesLabel = (n: number, lang: FrontLang) =>
  frontWord(lang, n, ["znaleziony stan", "znalezione stany", "znalezionych stanów"], ["state found", "states found"]);

export const wallViewsLabel = (n: number, lang: FrontLang) =>
  frontWord(lang, n, ["widok na ścianie", "widoki na ścianie", "widoków na ścianie"], ["view on the wall", "views on the wall"]);

export const checkedViewsLabel = (n: number, lang: FrontLang) =>
  frontWord(lang, n, ["sprawdzony widok", "sprawdzone widoki", "sprawdzonych widoków"], ["view checked", "views checked"]);

export const checkedOutOfViewsLabel = (n: number, total: number, lang: FrontLang) =>
  lang === "pl"
    ? `${frontWord("pl", n, ["sprawdzony", "sprawdzone", "sprawdzonych"], ["checked", "checked"])} z ${countViews(total, "pl")}`
    : `checked out of ${countViews(total, "en")}`;

export const groupedProblemsLabel = (n: number, lang: FrontLang) =>
  frontWord(lang, n, ["zgrupowany problem", "zgrupowane problemy", "zgrupowanych problemów"], ["grouped problem", "grouped problems"]);

export const okViewsLabel = (n: number, lang: FrontLang) =>
  frontWord(lang, n, ["widok bez uwag", "widoki bez uwag", "widoków bez uwag"], ["view without issues", "views without issues"]);

export const failedViewsSentence = (n: number, lang: FrontLang) =>
  lang === "pl"
    ? `${countViews(n, "pl")} ${plural(n, "nie otworzył się", "nie otworzyły się", "nie otworzyło się")} poprawnie, więc wynik nie jest pełny.`
    : `${countViews(n, "en")} could not be opened, so the result is not complete.`;

export const waitingViewsSentence = (n: number, lang: FrontLang) =>
  lang === "pl"
    ? `${countViews(n, "pl")} jeszcze ${plural(n, "czeka", "czekają", "czeka")} na sprawdzenie.`
    : `${countViews(n, "en")} ${n === 1 ? "is" : "are"} still waiting to be checked.`;

export const changedCleanWithOpenSentence = (openCount: number, lang: FrontLang) =>
  lang === "pl"
    ? `W zmienionych widokach nic nowego, w projekcie nadal ${countProblems(openCount, "pl")}.`
    : `Nothing new in the changed views; ${countProblems(openCount, "en")} ${openCount === 1 ? "remains" : "remain"} in the project.`;

export const detectSummarySentence = (
  label: string,
  screens: number,
  themes: number,
  languages: number,
  lang: FrontLang,
): string =>
  lang === "pl"
    ? `Front: ${label}, ${countScreens(screens, "pl")}, ${countThemes(themes, "pl")}, ${countLanguages(languages, "pl")}.`
    : `Frontend: ${label}, ${countScreens(screens, "en")}, ${countThemes(themes, "en")}, ${countLanguages(languages, "en")}.`;
