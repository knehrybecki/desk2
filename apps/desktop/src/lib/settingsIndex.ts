import type { MessageKey } from "@/i18n";
import { pl } from "@/i18n/pl";
import { OPTION_GROUPS, type OptionTab } from "./optionTabs";

/**
 * Every single setting that the search of Ustawienia and the palette find. `name` is the text beside the setting on its
 * screen: a key of `pl.ts` or the Polish words themselves, so a jump can look for it there. `words` are what people type.
 */
export interface SettingRow { id: string; tab: OptionTab; name: string; words: string }

const row = (tab: OptionTab, id: string, name: string, words = ""): SettingRow => ({ id, tab, name, words });

export const SETTING_ROWS: readonly SettingRow[] = [
  row("general", "language", "opt.language", "polski english język aplikacji"),
  row("general", "theme", "opt.windowTheme", "motyw kolory wygląd ciemny jasny kontrast theme dark light colours"),
  row("general", "terminal-theme", "opt.terminalTheme", "terminal kolory motyw theme"),
  row("general", "font", "opt.font", "rozmiar tekstu czcionka litery size text"),
  row("general", "gestures", "gestures.option", "gesty dłoń kamera hand camera"),
  row("general", "status-bar", "Pasek stanu", "dolny pasek status bar"),
  row("general", "columns", "opt.columns", "siatka układ kafelki grid"),
  row("general", "place", "opt.autoPlace", "układ kafelki siatka grid"),
  row("general", "reduce-motion", "opt.reduceMotion", "animacje ruch procesor cpu wydajność motion animation performance"),
  row("general", "autocorrect", "opt.autocorrect", "autokorekta literówki interpunkcja spelling"),
  row("general", "window-place", "opt.winPlace", "monitor okno rozmiar window"),
  row("general", "drop-path", "opt.dropPath", "przeciąganie plik obrazek drag"),
  row("general", "tmux", "opt.tmux", "tmux prawy klik"),
  row("general", "lenses", "opt.lenses", "soczewki lenses tabela"),
  row("general", "links", "opt.external", "linki przeglądarka brave chrome links"),
  row("general", "polish", "opt.polishTitle", "prompt ai vpn wireguard serwer model"),
  row("dropdown", "dropdown-on", "⌘` wysuwa Desk z góry ekranu", "wysuwane okno dropdown iterm skrót"),
  row("dropdown", "dropdown-height", "Wysokość", "wysuwane okno dropdown height"),
  row("dropdown", "dropdown-speed", "Animacja", "wysuwane okno dropdown szybkość animation"),
  row("dropdown", "dropdown-hide", "Chowaj, gdy klikniesz inną aplikację", "wysuwane okno dropdown hide"),
  row("agents", "default-agent", "Domyślny agent", "claude codex gemini lider leader"),
  row("agents", "permissions", "Uprawnienia", "zgody yolo auto pytaj tryb zgód approvals"),
  row("agents", "installed", "Dostępni agenci", "claude codex gemini opencode cli path"),
  row("agents", "cli-updates", "Aktualizacje CLI agentów", "claude codex update"),
  row("agents", "cache", "Licznik cache promptów", "timer koszt cost"),
  row("agents", "design-skills", "dsk.title", "skille animacje emil skills design"),
  row("agents", "local-worker", "Lokalny worker", "lm studio ollama model lokalny"),
  row("chat", "chat-start", "Domyślny tryb uruchamiania dla agenta", "czat terminal chat"),
  row("chat", "chat-cards", "Karty graficzne w rozmowie", "wykresy karty charts"),
  row("chat", "chat-match", "Dopasuj do terminala", "czat wygląd czcionka kolory"),
  row("chat", "chat-contrast", "Kontrast", "czat wygląd jasność contrast"),
  row("chat", "pictures", "Obrazki w rozmowie", "ilustracje grafika images"),
  row("chat", "microphone", "1. Mikrofon / Wyzwalanie", "mikrofon hej desk głos voice microphone"),
  row("chat", "live-brain", "2. Mózg rozmowy (Planner)", "głos rozmowa na żywo claude live"),
  row("chat", "click-aim", "3a. Celownik klikania (Grounding)", "klikanie ekran computer"),
  row("chat", "click-consent", "3c. Zgody klikania (Bezpieczeństwo)", "klikanie zgoda computer"),
  row("chat", "voice", "4. Głos wyjściowy (TTS)", "głos czytanie zonos piper reverb voice"),
  row("chat", "speech", "4a. Lokalne rozpoznawanie mowy (TinyASR)", "mowa rozpoznawanie speech tinyasr"),
  row("chat", "phone-calls", "Rozmowy z telefonu: kto słucha i mówi", "telefon dzwonienie openai codex phone"),
  row("chat", "live-look", "5. Wygląd rozmowy na żywo", "zorza kula fala live"),
  row("chat", "dictation", "Dyktowanie", "mikrofon dyktuj dictation"),
  row("chat", "dictation-enter", "Enter po wpisaniu", "dyktowanie wyślij dictation send"),
  row("chat", "dictation-copy", "Zostaw kopię w schowku", "dyktowanie skopiuj clipboard dictation copy"),
  row("chat", "dictation-words", "Moje słowa", "słownik dyktowanie tinyasr poprawki nauka words dictionary"),
  row("browser", "browser-use", "opt.browser.use", "przeglądarka profil chrome brave browseros"),
  row("browser", "computer-use", "opt.computer.use", "komputer sterowanie klikanie ekran na żywo live screen"),
  row("browser", "logins", "opt.browser.profiles", "logowania ciasteczka cookies chrome brave browseros"),
  row("browser", "browser-agents", "opt.browser.agents", "mcp połączenie"),
  row("browser", "macos", "opt.computer.perms", "dostępność nagrywanie ekranu monitorowanie wprowadzania pełny dostęp do dysku accessibility screen recording input monitoring full disk access"),
  row("orchestration", "mcp", "Serwer MCP „desk”", "mcp kierownik narzędzia server"),
  row("orchestration", "mcp-limit", "Limit zapisów dziennie na agenta", "mcp limit"),
  row("orchestration", "nesting", "Limit zagnieżdżenia workerów", "podsesje worker limit"),
  row("orchestration", "effort", "Wysiłek zleconych sesji", "podsesje kierownik myślenie effort"),
  row("orchestration", "manager-yolo", "Kierownik w YOLO nie pyta o swoje podsesje", "kierownik zgody manager"),
  row("orchestration", "close-workers", "Zamykaj skończone workery", "podsesje worker"),
  row("orchestration", "auto-cleanup", "Automatyczne sprzątanie w tle", "posprzątaj sesje bezczynne worktree cleanup"),
  row("projects", "autostart", "Start z aplikacją", "autostart projekty"),
  row("projects", "folders", "Dodane foldery", "projekty katalog folders"),
  row("projects", "worktree-disk", "Dysk zewnętrzny na worktree", "miejsce dysk wysuń ssd disk space"),
  row("notices", "waits", "Czeka na Ciebie", "powiadomienia karta zgoda pytanie telefon dźwięk notifications phone"),
  row("notices", "finished", "Skończone", "powiadomienia karta koniec notifications"),
  row("notices", "long-work", "Karta wisi po pracy dłuższej niż", "powiadomienia karta czas"),
  row("notices", "phone-here", "Telefon dzwoni także, gdy pracujesz w Desku", "powiadomienia telefon phone"),
  row("notices", "muted-asks", "Wyciszone dalej proszą o zgodę i pytają", "powiadomienia wycisz mute"),
  row("notices", "muted", "Wyciszone", "powiadomienia wycisz mute"),
  row("coffee", "kawa", "Kawa", "kawa usypianie nie usypiaj klapka bateria sleep lid battery"),
  row("coffee", "overheat", "Przy przegrzaniu", "temperatura procesor wiatraki zwalnianie fans"),
  row("coffee", "emergency", "Zatrzymanie awaryjne", "temperatura procesor stop"),
  row("coffee", "heat-bar", "Temperatura na dolnym pasku", "kolory panel procesor"),
  row("smooth", "smooth-mode", "Tryb", "płynna praca moc power"),
  row("smooth", "builds", "Kompilacje naraz", "cargo rust kolejka limit builds"),
  row("smooth", "tests", "Testy naraz", "vitest kolejka limit tests"),
  row("smooth", "memory", "Straż pamięci", "pamięć ram memory"),
  row("smooth", "you-first", "Najpierw Ty", "zacina wolno przeciążenie slow"),
  row("smooth", "shared-build", "Wspólna kompilacja", "cargo rust cache"),
  row("privacy", "data", "Na tym komputerze", "dane pliki historia folder data"),
  row("privacy", "lock", "Blokada", "touch id hasło zablokuj lock"),
  row("privacy", "clipboard", "Schowek", "kopiuj clipboard"),
];

/** What people call a whole section; it is found when none of its settings is. */
const TAB_WORDS: Record<OptionTab, string> = {
  general: "ogólne układ general",
  dropdown: "dropdown wysuwane okno",
  shortcuts: "skróty klawisze kombinacje shortcuts keys",
  agents: "agenci czat terminal cli claude codex agents",
  chat: "czat głos rozmowy antigravity freefall chatgpt chat voice",
  browser: "przeglądarka komputer sterowanie fn zgody macos browser computer control permissions",
  orchestration: "orkiestracja mcp worker",
  projects: "projekty foldery dysk projects",
  notices: "powiadomienia dzwonek karty skrzynka notifications bell",
  coffee: "temperatura kawa przegrzanie krzywa heat coffee",
  smooth: "płynna praca kolejka kompilacje testy obciążenie smooth work queue",
  updates: "aktualizacje wersja github update version",
  features: "spis funkcji katalog co potrafi desk wyprobuj secret hamulec powtorki schemat planu zakazy pamiec posprzataj features catalog try",
  onboarding: "pierwsze kroki kreator onboarding first steps wizard",
  privacy: "prywatność dane privacy",
};
export const TAB_ROWS: readonly SettingRow[] = OPTION_GROUPS.flatMap((g) => g.items.map(([tab]) => row(tab, tab, `opt.t.${tab}`, TAB_WORDS[tab])));

/** In the language of the person: a key of the messages, or a text of the screens. */
export const settingName = (name: string, t: (key: MessageKey) => string, tr: (text: string) => string): string =>
  (Object.hasOwn(pl, name) ? t(name as MessageKey) : tr(name));
/** The same on a card of the search, without the number it has among its neighbours ("3a. …"). */
export const settingTitle = (name: string): string => name.replace(/^\d[a-z]?\.\s+/, "");

export const groupOf = (tab: OptionTab): MessageKey => OPTION_GROUPS.find((g) => g.items.some(([id]) => id === tab))!.name;

/** Without the marks over letters, so "skroty" finds „Skróty”. */
const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("ł", "l");

/** Every word has to be there. A section comes itself when its name fits, or when none of its settings does. */
export function findSettings(query: string, say: (name: string) => string): SettingRow[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const has = (text: string) => words.every((w) => plain(text).includes(w));
  // The Polish name finds it in the English Desk too.
  const names = (r: SettingRow) => `${say(r.name)} ${pl[r.name as MessageKey] ?? r.name}`;
  const rows = SETTING_ROWS.filter((r) => has(`${names(r)} ${r.words}`));
  const tabs = TAB_ROWS.filter((r) => has(names(r)) || (has(r.words) && !rows.some((one) => one.tab === r.tab)));
  return [...tabs, ...rows];
}

/** A link to one setting: `#/settings?tab=coffee&row=kawa`. */
export function linkedRow(search: unknown): SettingRow | undefined {
  const id = (search as { row?: unknown }).row;
  return SETTING_ROWS.find((r) => r.id === id);
}

/** The setting with this name on an open section: the smallest thing that starts with the name, else the control called so. */
export function settingElement(panel: ParentNode, name: string): HTMLElement | null {
  const text = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim();
  let best: HTMLElement | null = null;
  for (const el of panel.querySelectorAll<HTMLElement>("h1, h2, h3, label, summary, strong, span, div")) {
    if (text(el).startsWith(name) && (!best || text(el).length <= text(best).length)) best = el;
  }
  best ??= [...panel.querySelectorAll<HTMLElement>("[aria-label]")].find((el) => el.getAttribute("aria-label")!.startsWith(name)) ?? null;
  return best?.closest<HTMLElement>(".between, .no-row, .opt-na-row, .heat-line, .fold") ?? best?.parentElement ?? null;
}
