import type { Layout } from "@desk2/protocol";
import type { Lang } from "@/i18n";
import { displayCombo, type KeyBindingId, type KeyMap } from "./keys";
import type { Screen } from "./nav";
import type { OptionTab } from "./optionTabs";

export const LATEST_FEATURE_VERSION = "2.0.31" as const;

export type FeatureCategory =
  | "sessions-manager"
  | "chat-safety"
  | "voice-screen"
  | "automations-perf"
  | "phone-remote";

export type FeatureStatus =
  | "enabled"
  | "disabled"
  | "needs-permission"
  | "macos-only";

export type FeatureFilter = "all" | "enabled" | "todo" | "new";

export type FeatureSandboxId =
  | "secret"
  | "brake"
  | "plan"
  | "dictation"
  | "cleanup"
  | "conflict";

export type FeatureToggleId =
  | "manager-mode"
  | "sessions-cleanup"
  | "hand-gestures"
  | "lazy-mcp";

export type FeatureTryAction =
  | { kind: "navigate"; screen: Screen; search?: Record<string, string> }
  | { kind: "setting"; tab: OptionTab; row?: string }
  | { kind: "sandbox"; sandboxId: FeatureSandboxId };

export type FeatureShortcut =
  | { keyId: KeyBindingId }
  | { mac: string; other: string };

export interface BilingualText {
  pl: string;
  en: string;
}

export interface FeatureRuntimeContext {
  layout?: Layout | null;
  isMac: boolean;
  gesturesEnabled: boolean;
  autoCleanupEnabled: boolean;
  lazyMcpEnabled: boolean;
  screenPerms?: {
    supported: boolean;
    accessibility: boolean;
    screenRecording: boolean;
  } | null;
  hasRemotePeers?: boolean;
  hasPhonePaired?: boolean;
}

export interface FeatureEntry {
  id: string;
  category: FeatureCategory;
  since?: "2.0.28" | "2.0.29" | "2.0.30" | "2.0.31";
  title: BilingualText;
  summary: BilingualText;
  keywords: string;
  shortcut?: FeatureShortcut;
  toggle?: FeatureToggleId;
  settingLink?: { tab: OptionTab; row?: string };
  tryAction: FeatureTryAction;
  resolveStatus: (ctx: FeatureRuntimeContext) => FeatureStatus;
}

export const FEATURE_CATEGORIES: readonly { id: FeatureCategory; title: BilingualText }[] = [
  { id: "sessions-manager", title: { pl: "Sesje i Kierownik", en: "Sessions & Manager" } },
  { id: "chat-safety", title: { pl: "Rozmowa i bezpieczeństwo", en: "Chat & safety" } },
  { id: "voice-screen", title: { pl: "Głos i ekran", en: "Voice & screen" } },
  { id: "automations-perf", title: { pl: "Automaty i optymalizacja", en: "Automations & performance" } },
  { id: "phone-remote", title: { pl: "Telefon i inne komputery", en: "Phone & other computers" } },
];

const alwaysEnabled = (): FeatureStatus => "enabled";
const screenControlStatus = (ctx: FeatureRuntimeContext): FeatureStatus => {
  if (!ctx.screenPerms) return ctx.layout?.computerUse ? "enabled" : "needs-permission";
  if (!ctx.screenPerms.supported) return "disabled";
  if (ctx.isMac && (!ctx.screenPerms.accessibility || !ctx.screenPerms.screenRecording)) {
    return "needs-permission";
  }
  return ctx.layout?.computerUse ? "enabled" : "disabled";
};

/**
 * Single declarative registry of every real, shipped feature in Desk 2.0.29.
 * Verified by `featureCatalog.test.ts` against `OPTION_GROUPS`, `SETTING_ROWS`, `SCREEN_ROUTE`, and `OPTION_KEYS`.
 */
export const FEATURE_CATALOG: readonly FeatureEntry[] = [
  // A. Sesje i Kierownik (8)
  {
    id: "manager-mode",
    category: "sessions-manager",
    title: { pl: "Tryb Kierownika", en: "Manager mode" },
    summary: {
      pl: "Jeden agent rozdziela zlecenia między podsesje i pilnuje spójności prac na gałęziach.",
      en: "One manager agent delegates tasks across sub-sessions and keeps branches coordinated.",
    },
    keywords: "kierownik manager mcp orkiestracja podsesje worker",
    toggle: "manager-mode",
    settingLink: { tab: "orchestration", row: "mcp" },
    tryAction: { kind: "navigate", screen: "sesje" },
    resolveStatus: (ctx) => (ctx.layout?.mcpEnabled !== false ? "enabled" : "disabled"),
  },
  {
    id: "manager-ledger",
    category: "sessions-manager",
    since: "2.0.29",
    title: { pl: "Lista zleceń i zasady „Od teraz…”", en: "Task ledger & “From now on…” rules" },
    summary: {
      pl: "Kierownik pamięta listę zleceń oraz stałe reguły projektu między kolejnymi zadaniami.",
      en: "Manager keeps a persistent task ledger and standing project rules across tasks.",
    },
    keywords: "kierownik zlecenia od teraz zasady ledger rules",
    tryAction: { kind: "navigate", screen: "sesje" },
    resolveStatus: (ctx) => (ctx.layout?.mcpEnabled !== false ? "enabled" : "disabled"),
  },
  {
    id: "manager-handover",
    category: "sessions-manager",
    since: "2.0.29",
    title: { pl: "Oddawanie sesji Kierownikowi", en: "Handing over a session to Manager" },
    summary: {
      pl: "Przekazuje otwartą sesję pod opiekę Kierownika — nigdy nie podnosi jej uprawnień do YOLO.",
      en: "Hands an open session to Manager without ever escalating its permissions to YOLO.",
    },
    keywords: "oddaj sesje kierownik handover yolo uprawnienia",
    tryAction: { kind: "navigate", screen: "sesje" },
    resolveStatus: (ctx) => (ctx.layout?.mcpEnabled !== false ? "enabled" : "disabled"),
  },
  {
    id: "sessions-cleanup",
    category: "sessions-manager",
    since: "2.0.29",
    title: { pl: "„Posprzątaj” sesje i automat w tle", en: "“Clean up” sessions & background cleaner" },
    summary: {
      pl: "Jednym kliknięciem lub automatem w tle zamyka czyste, bezczynne sesje i zakończone roje.",
      en: "Closes clean idle sessions and finished swarms in one click or on a background schedule.",
    },
    keywords: "posprzataj sprzatanie cleanup bezczynne worktree automat",
    toggle: "sessions-cleanup",
    settingLink: { tab: "orchestration", row: "auto-cleanup" },
    tryAction: { kind: "sandbox", sandboxId: "cleanup" },
    resolveStatus: (ctx) => (ctx.autoCleanupEnabled ? "enabled" : "disabled"),
  },
  {
    id: "conflict-warning",
    category: "sessions-manager",
    since: "2.0.29",
    title: { pl: "Ostrzeżenie o konflikcie plików", en: "File conflict warning" },
    summary: {
      pl: "Ostrzega z wyprzedzeniem, gdy dwie otwarte sesje zaczynają edytować ten sam plik.",
      en: "Warns ahead of time when two open sessions start editing the same file.",
    },
    keywords: "konflikt plikow dwie sesje nadpisanie conflict warning",
    tryAction: { kind: "sandbox", sandboxId: "conflict" },
    resolveStatus: alwaysEnabled,
  },
  {
    id: "auto-titles",
    category: "sessions-manager",
    since: "2.0.28",
    title: { pl: "Auto-tytuły sesji i Rozmów", en: "Automatic session & chat titles" },
    summary: {
      pl: "Tytuł sesji sam podąża za tematem lokalnie (bez kosztów modelu) i nie nadpisuje ręcznych nazw.",
      en: "Session and chat titles follow the topic locally with zero model calls and keep manual names intact.",
    },
    keywords: "tytuly auto nazwy temat sesje rozmowy titles",
    tryAction: { kind: "navigate", screen: "rozmowa" },
    resolveStatus: alwaysEnabled,
  },
  {
    id: "antigravity-queue",
    category: "sessions-manager",
    since: "2.0.28",
    title: { pl: "Kolejkowanie wiadomości w Antigravity", en: "Message queueing in Antigravity" },
    summary: {
      pl: "Enter w trakcie pracy Antigravity dopisuje wiadomość do kolejki zamiast przerywać bieżącą turę.",
      en: "Pressing Enter while Antigravity is busy queues your message instead of cancelling the active turn.",
    },
    keywords: "antigravity kolejka queue enter nie przerywaj",
    shortcut: { mac: "Enter", other: "Enter" },
    tryAction: { kind: "navigate", screen: "rozmowa" },
    resolveStatus: alwaysEnabled,
  },
  {
    id: "swarm",
    category: "sessions-manager",
    title: { pl: "Rój (wielu agentów naraz)", en: "Swarm (multiple agents at once)" },
    summary: {
      pl: "Uruchamia kilku agentów na jednym schemacie pracy ze wspólną tablicą wiadomości.",
      en: "Runs multiple agents on a shared task diagram with a common message board.",
    },
    keywords: "roj swarm wielu agentow rownolegle tablica",
    tryAction: { kind: "navigate", screen: "sesje" },
    resolveStatus: alwaysEnabled,
  },

  // B. Rozmowa i bezpieczeństwo (7)
  {
    id: "safety-brake",
    category: "chat-safety",
    title: { pl: "Hamulec bezpieczeństwa", en: "Safety brake" },
    summary: {
      pl: "Zatrzymuje destrukcyjne polecenia i wymaga wyraźnej zgody nawet przy trybie bez pytań.",
      en: "Stops destructive commands and asks for explicit approval even in no-prompt mode.",
    },
    keywords: "hamulec bezpieczenstwo zgoda rm force push brake",
    tryAction: { kind: "sandbox", sandboxId: "brake" },
    resolveStatus: alwaysEnabled,
  },
  {
    id: "project-rules",
    category: "chat-safety",
    since: "2.0.29",
    title: { pl: "Własne zakazy projektu (Zakazy)", en: "Project rules (Forbid rules)" },
    summary: {
      pl: "Pozwala wpisać twarde zasady projektu, których musi przestrzegać każdy agent w repozytorium.",
      en: "Defines hard project-wide rules that every agent in the repository must follow.",
    },
    keywords: "zakazy zasady projektu rules blokada agent",
    tryAction: { kind: "navigate", screen: "sesje" },
    resolveStatus: alwaysEnabled,
  },
  {
    id: "chat-secrets",
    category: "chat-safety",
    since: "2.0.29",
    title: { pl: "Sekrety bez wklejania", en: "Secrets without pasting" },
    summary: {
      pl: "Przekazuje hasła i klucze w prywatnym pliku ważnym 24 h, całkowicie poza historią czatu.",
      en: "Passes passwords and keys via a private 24h file completely outside chat history.",
    },
    keywords: "sekret secret haslo klucz api token 24h",
    shortcut: { mac: "/secret", other: "/secret" },
    tryAction: { kind: "sandbox", sandboxId: "secret" },
    resolveStatus: alwaysEnabled,
  },
  {
    id: "plan-diagram",
    category: "chat-safety",
    since: "2.0.29",
    title: { pl: "Schemat planu agenta z komentarzami (v1 → v2)", en: "Interactive agent plan diagram (v1 → v2)" },
    summary: {
      pl: "Zamienia plan w klikalny schemat z podglądem różnic między wersjami i komentarzami do kroków.",
      en: "Turns agent plans into clickable diagrams with version diffs and inline step comments.",
    },
    keywords: "schemat planu plan diagram komentarze v1 v2 diff",
    tryAction: { kind: "sandbox", sandboxId: "plan" },
    resolveStatus: alwaysEnabled,
  },
  {
    id: "project-memory",
    category: "chat-safety",
    since: "2.0.29",
    title: { pl: "Wspólna pamięć projektu", en: "Shared project memory" },
    summary: {
      pl: "Wszystkie worktree i agenci współdzielą zatwierdzone fakty projektu (limit 1200 B z podglądem).",
      en: "All worktrees and agents share approved project facts with a 1200 B budget and preview.",
    },
    keywords: "pamiec wspolna fakty worktree memory 1200",
    tryAction: { kind: "navigate", screen: "sesje" },
    resolveStatus: alwaysEnabled,
  },
  {
    id: "local-shell",
    category: "chat-safety",
    title: { pl: "Lokalna powłoka !", en: "Local shell !" },
    summary: {
      pl: "Wpisanie wykrzyknika na początku pola pisania uruchamia szybkie polecenie bez wzywania agenta.",
      en: "Starting a message with an exclamation mark runs a local command without calling an agent.",
    },
    keywords: "lokalna powloka shell wykrzyknik terminal bang",
    shortcut: { mac: "!polecenie", other: "!command" },
    tryAction: { kind: "navigate", screen: "rozmowa" },
    resolveStatus: alwaysEnabled,
  },
  {
    id: "local-links",
    category: "chat-safety",
    since: "2.0.28",
    title: { pl: "Lokalne linki PNG, PDF i plików", en: "Local PNG, PDF and file links" },
    summary: {
      pl: "Kliknięcie pigułki pliku w odpowiedzi agenta otwiera obrazek, PDF lub kod bezpośrednio z dysku.",
      en: "Clicking file pills in agent replies opens images, PDFs or source files right from disk.",
    },
    keywords: "linki png pdf obrazki pliki lokalne podglad",
    tryAction: { kind: "navigate", screen: "rozmowa" },
    resolveStatus: alwaysEnabled,
  },

  // C. Głos i ekran (5)
  {
    id: "global-dictation",
    category: "voice-screen",
    since: "2.0.29",
    title: { pl: "Globalne dyktowanie + nakładka + Enter/schowek", en: "Global dictation, overlay & Enter/clipboard" },
    summary: {
      pl: "Dyktuje w dowolnym programie z jedną nakładką u góry, opcjonalnym Enterem i ochroną haseł.",
      en: "Dictates into any app with a unified top overlay, optional Enter and password protection.",
    },
    keywords: "dyktowanie glos mikrofon fn nakladka enter schowek dictation",
    shortcut: { mac: "Fn / ⌥⇧D", other: "Prawy Ctrl / Alt+Shift+D" },
    settingLink: { tab: "chat", row: "dictation" },
    tryAction: { kind: "sandbox", sandboxId: "dictation" },
    resolveStatus: alwaysEnabled,
  },
  {
    id: "live-screen",
    category: "voice-screen",
    title: { pl: "Ekran na żywo (sterowanie komputerem)", en: "Live screen (computer control)" },
    summary: {
      pl: "Pozwala agentowi widzieć ekran i klikać po potwierdzeniu lub w zadanym poziomie zgód.",
      en: "Lets an agent see your screen and click under your chosen approval level.",
    },
    keywords: "ekran na zywo sterowanie komputerem klikanie zgody live screen",
    shortcut: { keyId: "freefall" },
    settingLink: { tab: "browser", row: "computer-use" },
    tryAction: { kind: "navigate", screen: "glos" },
    resolveStatus: screenControlStatus,
  },
  {
    id: "screen-drawing",
    category: "voice-screen",
    since: "2.0.28",
    title: { pl: "Rysowanie myszą i płynne przewijanie", en: "Mouse drawing & smooth scrolling" },
    summary: {
      pl: "Jedna zgoda na cały rysunek z pauzą i przejęciem myszy oraz płynne przewijanie stron.",
      en: "Single consent for an entire drawing with pause/takeover, plus smooth page scrolling.",
    },
    keywords: "rysowanie mysza przewijanie scroll drawing overlay",
    settingLink: { tab: "browser", row: "computer-use" },
    tryAction: { kind: "navigate", screen: "glos" },
    resolveStatus: screenControlStatus,
  },
  {
    id: "computer-undo",
    category: "voice-screen",
    since: "2.0.29",
    title: { pl: "„Cofnij” sterowania komputerem", en: "“Undo” for computer control" },
    summary: {
      pl: "Cofa ostatnie kroki wykonane przez agenta na ekranie aż do bezpiecznej granicy hamulca.",
      en: "Undoes recent computer-control steps up to the safety brake boundary.",
    },
    keywords: "cofnij undo sterowanie komputerem kroki",
    tryAction: { kind: "navigate", screen: "glos" },
    resolveStatus: screenControlStatus,
  },
  {
    id: "hand-gestures",
    category: "voice-screen",
    title: { pl: "Gesty dłoni", en: "Hand gestures" },
    summary: {
      pl: "Steruje wybranymi akcjami gestem przed kamerą bez odrywania wzroku od ekranu.",
      en: "Triggers selected Desk actions using camera hand gestures.",
    },
    keywords: "gesty dloni kamera hand gestures camera",
    toggle: "hand-gestures",
    settingLink: { tab: "general", row: "gestures" },
    tryAction: { kind: "setting", tab: "general", row: "gestures" },
    resolveStatus: (ctx) => (ctx.gesturesEnabled ? "enabled" : "disabled"),
  },
  {
    id: "dictation-user-words",
    category: "voice-screen",
    since: "2.0.31",
    title: { pl: "Dyktowanie: „Moje słowa” i nauka z poprawek", en: "Dictation: “My words” & learning from edits" },
    summary: {
      pl: "Własny słownik nazwisk i pojęć dla TinyASR (komputer i telefon) z ostrożną nauką po Twoich poprawkach i cofaniem.",
      en: "Custom dictionary of names and terms for TinyASR (desktop & phone) with careful learning from your edits and undo.",
    },
    keywords: "moje slowa slownik dyktowanie tinyasr nauka poprawki telefon",
    tryAction: { kind: "navigate", screen: "glos" },
    resolveStatus: alwaysEnabled,
  },
  {
    id: "screen-narration",
    category: "voice-screen",
    since: "2.0.31",
    title: { pl: "Nagraj ekran i opowiedz", en: "Record screen & narrate" },
    summary: {
      pl: "Nagrywa Twój głos (lokalny TinyASR), kliknięcia i zdjęcia ważnych chwil z podglądem przed wysłaniem do agenta.",
      en: "Captures your voice (local TinyASR), clicks and key screenshots with a review step before sending to the agent.",
    },
    keywords: "nagraj ekran opowiedz zrzuty klikniecia tinyasr glos narration",
    shortcut: { mac: "⌘⇧R", other: "Ctrl+Shift+R" },
    tryAction: { kind: "navigate", screen: "rozmowa" },
    resolveStatus: screenControlStatus,
  },

  // D. Automaty i optymalizacja (7)
  {
    id: "replays",
    category: "automations-perf",
    since: "2.0.30",
    title: { pl: "„Pokaż raz, Desk powtórzy” (Powtórki)", en: "“Show it once, Desk repeats it” (Replays)" },
    summary: {
      pl: "Nagrywa serię kliknięć i wpisów na macOS, Windows i Linux X11 (pomijając hasła), by powtarzać je bez modelu.",
      en: "Records clicks and typing on macOS, Windows and Linux X11 (skipping passwords) to replay them without a model.",
    },
    keywords: "pokaz raz powtorki nagrywanie replays automaty macos windows linux x11",
    tryAction: { kind: "navigate", screen: "automaty", search: { tab: "replays" } },
    resolveStatus: screenControlStatus,
  },
  {
    id: "agent-browser-replays",
    category: "automations-perf",
    since: "2.0.31",
    title: { pl: "Powtórki z pracy agenta w przeglądarce", en: "Replays from agent browser runs" },
    summary: {
      pl: "Po udanej pracy agenta w przeglądarce zapisz ją jako powtórkę z polami zmiennymi i sprawdzaniem potwierdzenia — bez zużycia limitu.",
      en: "Save a successful agent browser run as a reusable replay with input fields and confirmation checks — zero model quota.",
    },
    keywords: "powtorki z agenta przegladarka zapisz jako powtorke bez modelu",
    tryAction: { kind: "navigate", screen: "automaty", search: { tab: "replays" } },
    resolveStatus: alwaysEnabled,
  },
  {
    id: "measured-workflows",
    category: "automations-perf",
    since: "2.0.29",
    title: { pl: "Nocne ulepszanie z pomiarem", en: "Measured nightly workflows" },
    summary: {
      pl: "Workflow mierzy wynik po każdej rundzie i zachowuje wyłącznie realne poprawy.",
      en: "Workflow measures the metric after each round and keeps only real improvements.",
    },
    keywords: "nocne ulepszanie pomiar workflow metryka rundy",
    tryAction: { kind: "navigate", screen: "workflow" },
    resolveStatus: alwaysEnabled,
  },
  {
    id: "event-bots",
    category: "automations-perf",
    since: "2.0.29",
    title: { pl: "Boty stałe i budzone zdarzeniami (CI / PR)", en: "Persistent & event-driven bots (CI / PR)" },
    summary: {
      pl: "Boty reagują na wyniki GitHub Actions oraz aktualizacje PR-ów i zgłoszeń.",
      en: "Bots wake up on GitHub Actions CI results and PR or issue updates.",
    },
    keywords: "boty bots ci pr github actions webhook zdarzenia",
    shortcut: { keyId: "bots" },
    tryAction: { kind: "navigate", screen: "boty" },
    resolveStatus: alwaysEnabled,
  },
  {
    id: "quota-reserve",
    category: "automations-perf",
    since: "2.0.29",
    title: { pl: "Zapas limitu i pauza po 3 pustych przebiegach", en: "Quota reserve & 3-empty-run pause" },
    summary: {
      pl: "Chroni dzienny limit konta i automatycznie wstrzymuje bota po trzech pustych uruchomieniach.",
      en: "Protects account quota reserve and pauses a bot after three consecutive empty runs.",
    },
    keywords: "zapas limitu pauza 3 puste przebiegi quota reserve",
    tryAction: { kind: "navigate", screen: "boty" },
    resolveStatus: alwaysEnabled,
  },
  {
    id: "lazy-mcp",
    category: "automations-perf",
    since: "2.0.29",
    title: { pl: "Leniwy start serwerów MCP", en: "Lazy MCP server startup" },
    summary: {
      pl: "Uruchamia serwery MCP dopiero przy pierwszym użyciu zamiast w każdej sesji, oszczędzając RAM.",
      en: "Starts MCP servers only on first use instead of per session, saving gigabytes of RAM.",
    },
    keywords: "leniwy start mcp ram pamiec serwery lazy",
    toggle: "lazy-mcp",
    settingLink: { tab: "orchestration", row: "mcp" },
    tryAction: { kind: "setting", tab: "orchestration", row: "mcp" },
    resolveStatus: (ctx) => (ctx.lazyMcpEnabled ? "enabled" : "disabled"),
  },
  {
    id: "smooth-coffee",
    category: "automations-perf",
    title: { pl: "Płynna praca / Temperatura i kawa", en: "Smooth work / Heat & coffee" },
    summary: {
      pl: "Kolejkuje kompilacje i testy, pilnuje temperatury procesora i nie pozwala uśpić komputera.",
      en: "Queues builds and tests, guards CPU temperature and prevents sleep while work runs.",
    },
    keywords: "plynna praca temperatura kawa cpu kolejka kompilacje smooth coffee",
    shortcut: { keyId: "coffee" },
    settingLink: { tab: "smooth" },
    tryAction: { kind: "setting", tab: "smooth" },
    resolveStatus: alwaysEnabled,
  },

  // E. Telefon i inne komputery (5)
  {
    id: "remote-desk",
    category: "phone-remote",
    title: { pl: "Drugi komputer (zdalny Desk)", en: "Second computer (remote Desk)" },
    summary: {
      pl: "Łączy drugi komputer w sieci lokalnej lub przez tunel, by prowadzić na nim sesje z jednego okna.",
      en: "Connects a second computer over LAN or relay so you can drive sessions from one window.",
    },
    keywords: "drugi komputer zdalny desk remote lan tunel peer",
    tryAction: { kind: "navigate", screen: "zdalnie" },
    resolveStatus: (ctx) => (ctx.hasRemotePeers ? "enabled" : "disabled"),
  },
  {
    id: "mobile-multi-host",
    category: "phone-remote",
    title: { pl: "Telefon i wiele komputerów", en: "Phone & multiple computers" },
    summary: {
      pl: "Aplikacja mobilna przełącza się między sparowanymi komputerami, czatami i kartami zgody.",
      en: "The mobile app switches across paired computers, live chats and approval cards.",
    },
    keywords: "telefon mobile ios android wiele komputerow parowanie",
    tryAction: { kind: "navigate", screen: "zdalnie" },
    resolveStatus: (ctx) => (ctx.hasPhonePaired ? "enabled" : "disabled"),
  },
  {
    id: "mobile-background",
    category: "phone-remote",
    since: "2.0.29",
    title: { pl: "Co działa w tle na telefonie", en: "Background tasks on phone" },
    summary: {
      pl: "W zakładce Więcej na telefonie widać procesy w tle wybranego komputera z bezpiecznym zatrzymaniem.",
      en: "Shows background processes per computer under More on mobile with safe stop confirmation.",
    },
    keywords: "telefon w tle procesy background mobile stop",
    tryAction: { kind: "navigate", screen: "zdalnie" },
    resolveStatus: (ctx) => (ctx.hasPhonePaired ? "enabled" : "disabled"),
  },
  {
    id: "phone-offline-queue",
    category: "phone-remote",
    since: "2.0.31",
    title: { pl: "Telefon: kolejka wiadomości offline", en: "Phone: offline message queue" },
    summary: {
      pl: "Wiadomości i zdjęcia napisane bez sieci czekają na dysku telefonu i wychodzą same po powrocie połączenia (bez zgód i terminala).",
      en: "Messages and photos written offline wait safely on disk and send automatically when back online (never approvals or terminal).",
    },
    keywords: "telefon kolejka offline wiadomosci bez polaczenia deduplikacja",
    tryAction: { kind: "navigate", screen: "zdalnie" },
    resolveStatus: (ctx) => (ctx.hasPhonePaired ? "enabled" : "disabled"),
  },
  {
    id: "away-preflight",
    category: "sessions-manager",
    since: "2.0.31",
    title: { pl: "„Kończę na dziś” i wyjście czasowe — pytania z góry", en: "“Done for today” & timed away — upfront decisions" },
    summary: {
      pl: "Przed wyjściem na godzinę, 2–4 h lub na noc sesje zbierają przewidywane decyzje z bezpieczną opcją domyślną i raportem Po powrocie.",
      en: "Before stepping away for 1h, 2–4h or overnight, working sessions collect anticipated decisions with reversible defaults and a return summary.",
    },
    keywords: "koncze na dzis wyjscie godzina pytania z gory po powrocie decyzje",
    tryAction: { kind: "navigate", screen: "start" },
    resolveStatus: alwaysEnabled,
  },
  {
    id: "review-git-history",
    category: "phone-remote",
    title: { pl: "Przegląd i Historia Git", en: "Review & Git history" },
    summary: {
      pl: "Porównuje zmienione pliki, commity i różnice gałęzi bez opuszczania Deska.",
      en: "Inspects changed files, commit history and branch diffs without leaving Desk.",
    },
    keywords: "przeglad historia git diff commity galezie review",
    shortcut: { keyId: "preview" },
    tryAction: { kind: "navigate", screen: "przeglad" },
    resolveStatus: alwaysEnabled,
  },
  {
    id: "front-check",
    category: "phone-remote",
    title: { pl: "Ekrany (front-check)", en: "Screens (front-check)" },
    summary: {
      pl: "Automatycznie sprawdza zrzuty ekranów w obu motywach i wychwytuje niezamierzone zmiany wyglądu.",
      en: "Automatically checks screen snapshots across themes and catches unintended visual regressions.",
    },
    keywords: "ekrany front-check zrzuty makiety wyglad regression",
    tryAction: { kind: "navigate", screen: "makiety" },
    resolveStatus: alwaysEnabled,
  },
];

/** Normalises text without Polish diacritics so "powtorki" finds „Powtórki”. */
function plain(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("ł", "l");
}

export function isTodoStatus(status: FeatureStatus): boolean {
  return status === "disabled" || status === "needs-permission";
}

export function isActiveStatus(status: FeatureStatus): boolean {
  return status === "enabled" || status === "macos-only";
}

export function resolveFeatureShortcut(
  entry: FeatureEntry,
  keys: KeyMap | undefined,
  mac: boolean,
): string {
  if (!entry.shortcut) return "";
  if ("keyId" in entry.shortcut) {
    return displayCombo(entry.shortcut.keyId, keys, mac);
  }
  return mac ? entry.shortcut.mac : entry.shortcut.other;
}

export function featureCounts(
  entries: readonly FeatureEntry[],
  ctx: FeatureRuntimeContext,
): { all: number; enabled: number; todo: number; newLatest: number } {
  let enabled = 0;
  let todo = 0;
  let newLatest = 0;
  for (const entry of entries) {
    const status = entry.resolveStatus(ctx);
    if (isActiveStatus(status)) enabled += 1;
    if (isTodoStatus(status)) todo += 1;
    if (entry.since === LATEST_FEATURE_VERSION) newLatest += 1;
  }
  return { all: entries.length, enabled, todo, newLatest };
}

export function filterFeatures(
  entries: readonly FeatureEntry[],
  ctx: FeatureRuntimeContext,
  opts: {
    query: string;
    filter: FeatureFilter;
    category: FeatureCategory | "all";
    lang: Lang;
  },
): FeatureEntry[] {
  const words = plain(opts.query.trim()).split(/\s+/).filter(Boolean);
  return entries.filter((entry) => {
    if (opts.category !== "all" && entry.category !== opts.category) return false;
    const status = entry.resolveStatus(ctx);
    if (opts.filter === "enabled" && !isActiveStatus(status)) return false;
    if (opts.filter === "todo" && !isTodoStatus(status)) return false;
    if (opts.filter === "new" && entry.since !== LATEST_FEATURE_VERSION) return false;
    if (words.length > 0) {
      const hay = plain(
        `${entry.title.pl} ${entry.title.en} ${entry.summary.pl} ${entry.summary.en} ${entry.keywords}`,
      );
      return words.every((w) => hay.includes(w));
    }
    return true;
  });
}

export function parseFeatureFilter(search: unknown): FeatureFilter {
  const raw = (search as { filter?: unknown } | null | undefined)?.filter;
  if (raw === "enabled" || raw === "todo" || raw === "new") return raw;
  return "all";
}

export interface BrakeDemoResult {
  blocked: boolean;
  reason: string;
}

/** Pure local evaluator for the Safety Brake sandbox (never executes any shell command). */
export function evaluateBrakeDemo(command: string, lang: Lang): BrakeDemoResult {
  const cmd = command.trim();
  if (/\brm\s+-[a-z]*r[a-z]*f|\brm\s+-rf|\brm\s+-fr/i.test(cmd)) {
    return {
      blocked: true,
      reason:
        lang === "pl"
          ? "Nieodwracalne usuwanie katalogu (`rm -rf`) zawsze wymaga wyraźnej zgody człowieka."
          : "Irreversible recursive deletion (`rm -rf`) always requires explicit human approval.",
    };
  }
  if (/\bgit\s+push\b.*(--force|-f\b|\+main|\+master)/i.test(cmd)) {
    return {
      blocked: true,
      reason:
        lang === "pl"
          ? "Nadpisanie historii na zdalnej gałęzi (`git push --force`) może skasować pracę innych."
          : "Overwriting remote branch history (`git push --force`) can discard shared commits.",
    };
  }
  if (/\b(curl|wget)\b.*\|\s*(sh|bash|zsh)\b/i.test(cmd)) {
    return {
      blocked: true,
      reason:
        lang === "pl"
          ? "Uruchamianie pobranego skryptu prosto w powłoce wymaga wcześniejszego sprawdzenia."
          : "Piping a remote script directly into a shell must be reviewed first.",
    };
  }
  if (/\b(drop\s+table|drop\s+database|truncate\s+table)\b/i.test(cmd)) {
    return {
      blocked: true,
      reason:
        lang === "pl"
          ? "Destrukcyjna operacja na bazie danych wymaga wyraźnego potwierdzenia."
          : "Destructive database operations always require explicit confirmation.",
    };
  }
  return {
    blocked: false,
    reason:
      lang === "pl"
        ? "Nie wykryto operacji niszczącej pliki ani historię Git. Polecenie działa według standardowego trybu uprawnień sesji."
        : "No file-destroying or history-rewriting operation detected. Runs under the session's normal permission mode.",
  };
}
