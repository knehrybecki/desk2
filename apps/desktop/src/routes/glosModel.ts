// Pure data and helpers for the Głos screen (zero React/Tauri dependencies).
import type { VoiceModelInfo, VoiceModelStatus } from "@desk2/protocol";
import { parseCommand } from "@/gestures/commands";

export interface ModelOption {
  place: string;
  name: string;
  ms: number;
  note: string;
  cloud?: boolean;
}

export const MODELS: readonly ModelOption[] = [
  { place: "Na tym Macu", name: "Parakeet v3 + Reverb-TTS", ms: 900, note: "Lokalne rozpoznawanie i synteza mowy" },
  { place: "Na serwerze GPU w sieci lokalnej", name: "Qwen3-ASR + Qwen3.8-Flash + Reverb-TTS", ms: 800, note: "GPU 128 GB, wspólny dla zespołu" },
  { place: "W chmurze", name: "Model głosowy w chmurze", ms: 250, note: "Wysyła dźwięk poza sieć", cloud: true },
];

export type EngineChoiceId = "auto" | "local" | "openai" | "gemini" | "claude";

export interface EngineChoiceOption {
  id: EngineChoiceId;
  place: string;
  name: string;
  ms: number;
  note: string;
  cloud?: boolean;
}

export const DEFAULT_ENGINE_CHOICE: EngineChoiceId = "auto";

export const ENGINE_CHOICES: readonly EngineChoiceOption[] = [
  { id: "auto", place: "Auto", name: "To, co jest dostępne", ms: 250, note: "Klucz z pęku, bez sieci wraca lokalnie" },
  { id: "local", place: "Lokalnie", name: "Parakeet + Reverb", ms: 900, note: "Działa bez internetu" },
  { id: "openai", place: "OpenAI", name: "Realtime", ms: 250, note: "Wysyła dźwięk poza sieć", cloud: true },
  { id: "gemini", place: "Gemini", name: "Live", ms: 250, note: "Wysyła dźwięk poza sieć", cloud: true },
  { id: "claude", place: "Claude", name: "Kaskada STT, Claude, TTS", ms: 700, note: "Rozpoznawanie i głos zostają lokalnie", cloud: true },
];

export interface SpeechCatalogEntry {
  id: string;
  name: string;
  kind: string;
  note: string;
  size: string;
  rec?: boolean;
}

export const SPEECH: readonly SpeechCatalogEntry[] = [
  { id: "whisper-pl", name: "Whisper Large-v3-Turbo PL", kind: "rozpoznawanie mowy · PL (809M)", note: "3× dokładniejszy po polsku niż Small (rozumie slang i krótkie słowa, language=\"pl\"), 4-warstwowy szybki dekoder. Licencja MIT.", size: "988 MB", rec: true },
  { id: "parakeet", name: "Parakeet TDT v3", kind: "rozpoznawanie mowy", note: "Szybki, 25 języków europejskich (auto-wykrywanie języka).", size: "740 MB", rec: false },
  { id: "piper-pl", name: "Piper PL (Gosia)", kind: "głos agentów · MIT", note: "Lekki lokalny polski głos (MIT, komercyjny, < 50 ms na CPU Mac i Windows).", size: "64 MB", rec: true },
  { id: "reverb", name: "Reverb-TTS", kind: "głos agentów", note: "Polski głos neuralny (macOS Metal). Wagi CC BY-NC 4.0, wyłącznie do użytku niekomercyjnego.", size: "955 MB", rec: false },
];

export const ICONS: Record<string, string> = {
  open: "M18 11V6a2 2 0 0 0-4 0v5m0-1V4a2 2 0 0 0-4 0v6m0 .5V6a2 2 0 0 0-4 0v8l-1-1a2 2 0 0 0-3 3l4 4c1.4 1.4 3 2 6 2h2a8 8 0 0 0 8-8V8a2 2 0 0 0-4 0v3",
  point: "M8 14V4a2 2 0 0 1 4 0v8-3a2 2 0 0 1 4 0v3-2a2 2 0 0 1 4 0v6a6 6 0 0 1-6 6h-3c-2 0-3-1-4-2l-4-5a2 2 0 0 1 3-3Z",
  trigger: "M9 10V4a2 2 0 1 1 4 0v7m0-2a2 2 0 0 1 4 0v3m0-2a2 2 0 0 1 4 0v6a6 6 0 0 1-6 6h-4a6 6 0 0 1-6-6v-2a3 3 0 0 1 3-3h4a2 2 0 0 1 0 4H9M3 4l2 2M2 9h2",
  v: "M9 14 5 5a2 2 0 0 1 4-1l3 7 3-8a2 2 0 0 1 4 1l-2 7m-5 2a2 2 0 0 1 4-1v2a2 2 0 0 1 4-1v3a6 6 0 0 1-6 6h-2a6 6 0 0 1-6-6 2 2 0 0 1 2-2h4a2 2 0 0 1 0 4h-1",
  pinch: "M4 10V8a5 5 0 0 1 10 0v4-3a2 2 0 0 1 4 0v4-2a2 2 0 0 1 4 0v4a7 7 0 0 1-7 7h-3c-2 0-4-1-5-3l-4-6a2 2 0 0 1 3-3l4 3",
  up: "M7 10v11H3V10h4l4-5V2a3 3 0 0 1 3 3v4h5a2 2 0 0 1 2 2l-2 8a3 3 0 0 1-3 2H7",
  down: "M7 14V3H3v11h4l4 5v3a3 3 0 0 0 3-3v-4h5a2 2 0 0 0 2-2l-2-8a3 3 0 0 0-3-2H7",
  fist: "M4 13V8a2 2 0 0 1 4 0v3-6a2 2 0 0 1 4 0v6-5a2 2 0 0 1 4 0v5-3a2 2 0 0 1 4 0v7a7 7 0 0 1-7 7h-1a8 8 0 0 1-8-8 2 2 0 0 1 2-2h6a2 2 0 0 1 0 4H9",
  wave: "M4 8a8 8 0 0 1 5-6M15 22a8 8 0 0 0 7-7M8 14 5 9q0-3 3-2l3 5-3-7q0-3 3-2l3 7-1-5q0-2 3-1l3 9a6 6 0 0 1-10 6l-5-4q-1-3 2-3Z",
  eye: "M2 12Q12 -4 22 12 12 28 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  lips: "M2 12q6-8 10-5 4-3 10 5-4 7-10 7T2 12Zm0 0q5-1 10 0t10 0",
  focus: "M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6m12-3a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  pen: "M4 16 16 4q2-2 4 0t0 4L8 20l-5 1ZM14 6l4 4M12 21h9",
  two: "M2 12h20m-5-5 5 5-5 5M7 7l-5 5 5 5M12 3v4m0 10v4",
  mic: "M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0ZM5 10v2a7 7 0 0 0 14 0v-2m-7 9v3",
  audio: "M3 10v4m4-8v12m5-16v20m5-15v10m4-7v4",
  model: "M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3m-6 14v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3",
  speaker: "M3 9h4l5-4v14l-5-4H3Zm13-1a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14",
  cup: "M4 9h12v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5ZM16 11h2a2 2 0 0 1 0 4h-2M8 2q-1 2 0 3t0 3M12 2q-1 2 0 3t0 3",
  lock: "M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4M12 15v2",
  face: "M4 8V4h4m8 0h4v4m0 8v4h-4m-8 0H4v-4M9 10v1m6-1v1m-5 4q2 1.5 4 0",
};

type Coord = readonly [number, number];

// Wrist, then four joints per finger in thumb-to-little-finger order.
const OPEN: readonly Coord[] = [[63, 111], [41, 98], [27, 83], [16, 71], [7, 60], [38, 62], [32, 43], [28, 29], [25, 16], [55, 56], [53, 34], [52, 19], [51, 6], [73, 58], [77, 38], [80, 25], [82, 14], [88, 66], [97, 51], [102, 40], [108, 31]];
const FIST: readonly Coord[] = [[61, 109], [39, 97], [26, 77], [36, 65], [60, 68], [35, 54], [34, 39], [39, 47], [42, 60], [52, 49], [52, 32], [56, 43], [57, 57], [70, 51], [71, 35], [74, 47], [73, 61], [86, 58], [91, 43], [90, 54], [87, 67]];
const UP: readonly Coord[] = [[102, 86], [78, 60], [63, 45], [57, 24], [56, 7], [37, 53], [22, 54], [31, 60], [47, 61], [33, 68], [17, 69], [29, 75], [45, 74], [35, 82], [20, 85], [32, 90], [46, 89], [41, 96], [28, 99], [39, 105], [51, 102]];
const POINT: readonly Coord[] = [FIST[0], [38, 96], [27, 79], [24, 66], [22, 55], [39, 56], [39, 34], [39, 19], [39, 5], ...FIST.slice(9)];
const TRIGGER: readonly Coord[] = [FIST[0], [37, 95], [26, 77], [36, 62], [51, 55], ...POINT.slice(5)];

export const POSES: Record<string, readonly Coord[]> = {
  open: OPEN,
  point: POINT,
  up: UP,
  fist: FIST,
  trigger: TRIGGER,
  down: UP.map(([x, y]) => [x, 114 - y] as const),
  v: [...POINT.slice(0, 5), ...OPEN.slice(5, 9), [56, 51], [62, 33], [67, 17], [72, 6], ...FIST.slice(13)],
  pinch: [OPEN[0], [39, 92], [23, 77], [17, 61], [24, 45], [38, 62], [34, 39], [24, 34], [24, 45], ...OPEN.slice(9)],
  wave: OPEN.map(([x, y]) => [x + (100 - y) * 0.12, y] as const),
  left: OPEN.map(([x, y]) => [x - (100 - y) * 0.13, y] as const),
  drag: TRIGGER.map(([x, y]) => [x + (100 - y) * 0.4, y] as const),
  cup: FIST.map(([x, y]) => [x + (111 - y) * 0.28, y - 6] as const),
  cover: OPEN.map(([x, y]) => [x, y - 8] as const),
  rest: FIST.map(([x, y]) => [x, Math.round(111 - (111 - y) * 0.8)] as const),
};

const BONE_CHAINS: readonly (readonly number[])[] = [[0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [5, 9, 10, 11, 12], [9, 13, 14, 15, 16], [13, 17, 18, 19, 20], [17, 0]];

export interface HandSkeleton {
  transform: string;
  bones: string;
  dots: { x: number; y: number; radius: number; fill: string }[];
}

export function skeleton(pose: string, transform: string): HandSkeleton {
  const points = POSES[pose] ?? POSES.open;
  return {
    transform,
    bones: BONE_CHAINS.map((chain) => "M" + chain.map((i) => points[i].join(" ")).join("L")).join(""),
    dots: points.map(([x, y], i) => ({
      x,
      y,
      radius: i % 4 === 0 ? 2.9 : 2.1,
      fill: i % 4 === 0 ? "var(--accent)" : "var(--elevated)",
    })),
  };
}

export const LOOP: readonly (readonly [string, string])[] = [
  ["open", "Otwarta dłoń"],
  ["point", "Wskazywanie"],
  ["up", "Kciuk w górę"],
  ["fist", "Pięść"],
];

export const GROUPS = [
  "Wskazywanie i klik",
  "Okna i aplikacje",
  "Pozy dłoni",
  "Wzrok i usta",
  "Pisanie w powietrzu",
  "Kawa i blokada",
] as const;

export interface GestureItem {
  id: string;
  name: string;
  description: string;
  time: string;
  result: string;
  frames: readonly string[];
  icon: string;
}

const RAW_GESTURES: readonly [string, string, string, string, string, readonly string[], string?][] = [
  ["A1", "Wskazywanie", "Wyprostuj palec wskazujący, resztę zegnij. Wzrok wybiera cel, a kąt nadgarstka prowadzi kursor.", "W ruchu", "kursor podąża za kierunkiem palca", ["point"]],
  ["A2", "Spust kciukiem", "Dotknij kciukiem boku środkowego palca lub podstawy wskazującego, by kliknąć.", "Krótko", "kliknięto lewym przyciskiem", ["point", "trigger"]],
  ["A3", "Podwójny spust", "Dwa dotknięcia kciukiem działają jak podwójne kliknięcie.", "2 razy", "otwarto plik w acme-crm", ["trigger", "point", "trigger"]],
  ["A4", "Spust trzymany + wskazywanie", "Przytrzymaj spust i wskaż cel. Przeciągniesz okno, plik lub zaznaczenie.", "Trzymaj w ruchu", "przeciągnięto okno", ["trigger", "drag"], "trigger"],
  ["A5", "Dwa palce (V) wskazują", "Przechyl palce w górę lub w dół. Im większy kąt, tym szybciej przewijasz.", "W ruchu", "przewinięto stronę w dół", ["v"]],
  ["A6", "Spust bez ruchu", "Przytrzymaj kciuk nieruchomo, aż wypełni się pierścień. To prawy klik.", "0,6 s", "otwarto menu kontekstowe", ["trigger"]],
  ["A7", "Uszczypnięcie", "Złącz czubki kciuka i palca wskazującego, żeby kliknąć.", "Przy zetknięciu", "kliknięto lewym przyciskiem", ["pinch"]],
  ["B1", "Wskaż ikonę i naciśnij spust", "W docku desk otwórz aplikację lub przenieś jej okno na wierzch.", "Krótko", "Safari jest na wierzchu", ["point", "trigger"]],
  ["B2", "„Otwórz Safari”", "Powiedz „otwórz” i nazwę dowolnej aplikacji, np. Notatki lub Spotify.", "Po komendzie", "otwarto Safari", ["rest"], "mic"],
  ["B3", "Spojrzenie + polecenie", "Spójrz na okno i powiedz „zamknij”, „zminimalizuj”, „pełny ekran”, „na lewo” lub „na prawo”. Bez wzroku liczy się okno pod kursorem.", "Po komendzie", "okno zajmuje lewą połowę ekranu", ["point"], "eye"],
  ["B4", "Rzut", "Trzymaj spust na pasku tytułu. Rzuć okno w bok, by zajęło pół ekranu, lub w dół, by je zminimalizować.", "Szybki ruch", "okno zajmuje prawą połowę ekranu", ["trigger", "drag"], "trigger"],
  ["B5", "Dwie dłonie ze spustem", "Rozsuń lub zsuń dłonie, by zmienić rozmiar okna pod kursorem.", "W ruchu", "powiększono okno", ["trigger", "trigger"], "two"],
  ["B6", "Dwie otwarte dłonie („zasłony”)", "Rozsuń dłonie, by zobaczyć wszystkie okna w Mission Control. Zsuń je, by wrócić.", "W ruchu", "otwarto przegląd okien", ["open", "open"], "two"],
  ["C1", "Otwarta dłoń", "Przytrzymaj dłoń, by obudzić desk i przejąć sterowanie.", "0,6 s", "włączono tryb desk", ["open"]],
  ["C2", "„Pa pa”", "Zmień dwa razy kierunek ruchu otwartej dłoni. Wrócisz do zwykłego Maca.", "2 zmiany w 1 s", "wyłączono tryb desk", ["wave", "left", "wave"]],
  ["C3", "Kciuk w górę", "Potwierdź jak klawiszem Enter lub wyślij szkic do Claude.", "0,5 s", "wysłano szkic do Claude", ["up"]],
  ["C4", "Kciuk w dół", "Anuluj jak klawiszem Esc lub wyczyść szkic Claude.", "0,5 s", "wyczyszczono szkic Claude", ["down"]],
  ["C5", "Pięść", "Wyłącz sterowanie kursorem. W przeglądzie rozrzuć karty desk z opcją „Cofnij”.", "1 s", "wyłączono sterowanie kursorem", ["fist"]],
  ["C6", "Dłoń „stop”", "Pokaż otwartą dłoń, gdy Claude pracuje, żeby przerwać jego zadanie.", "0,8 s", "przerwano pracę Claude", ["open"]],
  ["D1", "Spojrzenie", "Wskaż okno wzrokiem. Kursor zacznie tam, gdzie patrzysz. Utrzymaj wzrok dalej, by przenieść go w nowe miejsce.", "Skok po 0,3 s", "przeniesiono kursor nad cel", ["point"], "eye"],
  ["D2", "Ruch ust", "Mowa liczy się przy ruchu ust. Gdy twarz znika z kadru, mikrofon działa jak zwykle.", "Podczas mowy", "rozpoznano Twoją wypowiedź", ["rest"], "lips"],
  ["D3", "Palec na ustach („ciii”)", "Wycisz mikrofon. Powtórz gest lub powiedz „słuchaj”, żeby go włączyć.", "0,5 s", "wyciszono mikrofon", ["point"]],
  ["D4", "„Kalibracja”", "Popatrz kolejno na pięć punktów, by dopasować kursor do wzroku.", "Około 10 s", "rozpoczyna się kalibracja wzroku", ["rest"], "focus"],
  ["E1", "„Pisz”", "Spust lub uszczypnięcie opuszcza pióro. Prowadź ślad kierunkiem palca.", "Trzymaj w ruchu", "pióro kreśli ślad", ["point", "trigger", "drag"], "pen"],
  ["E2", "Machnięcie otwartą dłonią", "Przesuń otwartą dłoń nad śladem, żeby go zetrzeć.", "W ruchu", "starto ślad", ["left", "wave"]],
  ["E3", "Kciuk w górę", "Odczytaj pismo i wstaw tekst do aplikacji pod kursorem lub do szkicu Claude.", "0,5 s", "wstawiono tekst do szkicu Claude", ["up"]],
  ["F1", "Kawa", "Złóż dłoń jak przy kubku i unieś ją do ust. Raz: Mac nie zaśnie przez 1 h. Drugi raz: także z zamkniętą klapką. Trzeci raz: wyłącza.", "1 s", "kawa włączona, Mac nie zaśnie przez 1 h", ["fist", "cup"], "cup"],
  ["F2", "Blokada", "Zakryj kamerę otwartą dłonią na 1 s albo powiedz „zablokuj”. Terminale dalej widać, ale nic nie wpiszesz.", "1 s", "desk zablokowany", ["open", "cover"], "lock"],
  ["F3", "Odblokowanie twarzą", "Spójrz w kamerę i pokaż otwartą dłoń. Desk odblokuje tylko, gdy rozpozna Twoją twarz. Inna osoba nic nie zrobi, zostaje Touch ID albo hasło.", "Twarz + 0,6 s", "rozpoznano Twoją twarz, desk odblokowany", ["rest", "open"], "face"],
  ["E4", "„Claude, zrób …”", "Wyślij polecenie od razu. Inne zdania w otwartej karcie tworzą szkic. Powiedz „wyślij” lub podnieś kciuk.", "Po komendzie", "wysłano polecenie do Claude Code", ["rest", "up"], "mic"],
];

export const GESTURES: readonly GestureItem[] = RAW_GESTURES.map(
  ([id, name, description, time, result, frames, icon]) => ({
    id,
    name,
    description,
    time,
    result,
    frames,
    icon: ICONS[icon ?? frames[0]],
  }),
);

export function filterGesturesByGroup(groupIndex: number): GestureItem[] {
  const letter = "ABCDEF"[groupIndex] ?? "A";
  return GESTURES.filter((g) => g.id[0] === letter);
}

export type VoiceCommandTuple = [label: string, reaction: string, example?: string];

export function voiceCommands(wake: string): VoiceCommandTuple[] {
  const w = wake.trim() || "desk";
  return [
    [w, "Włączę tryb desk."],
    [`hej ${w}`, "Obudzę desk i włączę sterowanie."],
    ["śpij", "Wrócę do zwykłego Maca."],
    ["stop", "Natychmiast wyłączę sterowanie kursorem."],
    ["otwórz …", "Otworzę Safari.", "otwórz Safari"],
    ["zamknij", "Zamknę wskazane okno."],
    ["zminimalizuj", "Zminimalizuję okno pod kursorem."],
    ["pełny ekran", "Powiększę okno na cały ekran."],
    ["na lewo", "Przeniosę okno na lewą połowę ekranu."],
    ["na prawo", "Przeniosę okno na prawą połowę ekranu."],
    ["przegląd", "Pokażę wszystkie okna."],
    ["wróć", "Zamknę przegląd okien."],
    ["przewiń w dół", "Przewinę stronę w dół."],
    ["przewiń w górę", "Przewinę stronę w górę."],
    ["kliknij", "Kliknę w miejscu kursora."],
    ["wpisz …", "Wpiszę tekst w aplikacji pod kursorem.", "wpisz sprawdź koszyk"],
    ["cofnij", "Cofnę ostatnią czynność (⌘Z)."],
    ["kawa", "Włączę kawę: Mac nie zaśnie przez godzinę."],
    ["zablokuj", "Zablokuję desk. Odblokujesz twarzą, Touch ID albo hasłem."],
    ["odblokuj", "Głosem nie odblokuję. Spójrz w kamerę i pokaż dłoń albo użyj Touch ID."],
    ["kalibracja", "Uruchomię kalibrację wzroku."],
    ["naucz dłoń", "Pokażę pięć kroków nauki dłoni."],
    ["pisz", "Włączę pisanie w powietrzu."],
    ["koniec pisania", "Zakończę pisanie w powietrzu."],
    ["transkrypcja", "Otworzę przypomnienie o prywatności przed rozpoczęciem spisywania."],
    ["koniec transkrypcji", "Zakończę spisywanie i przygotuję podsumowanie."],
    ["cisza", "Wyciszę mikrofon."],
    ["słuchaj", "Włączę mikrofon."],
    ["pokaż kamerę", "Pokażę punkty dłoni bez obrazu z kamery."],
    ["ukryj kamerę", "Ukryję podgląd dłoni."],
    ["Claude, …", "Przekażę zadanie do Claude Code.", "Claude, sprawdź testy w projekcie"],
    [`${w}, …`, "Przekażę polecenie do aktywnego agenta.", `${w}, podsumuj ostatnie zmiany`],
  ];
}

/** Matches a final spoken utterance to a reaction text using the gesture command parser. */
export function matchVoiceReaction(text: string, wake: string): string {
  const action = parseCommand(text);
  const w = wake.trim() || "desk";
  switch (action.type) {
    case "wake": return "Włączę tryb desk.";
    case "sleep": return "Wrócę do zwykłego Maca.";
    case "overview": return "Pokażę wszystkie okna.";
    case "back": return "Zamknę przegląd okien.";
    case "scroll": return action.dir === "down" ? "Przewinę stronę w dół." : "Przewinę stronę w górę.";
    case "click": return "Kliknę w miejscu kursora.";
    case "undo": return "Cofnę ostatnią czynność (⌘Z).";
    case "calibrate": return "Uruchomię kalibrację wzroku.";
    case "tune": return "Pokażę pięć kroków nauki dłoni.";
    case "write": return action.enabled ? "Włączę pisanie w powietrzu." : "Zakończę pisanie w powietrzu.";
    case "transcription":
      return action.op === "start"
        ? "Otworzę przypomnienie o prywatności przed rozpoczęciem spisywania."
        : action.op === "stop"
          ? "Zakończę spisywanie i przygotuję podsumowanie."
          : action.op === "pause"
            ? "Wstrzymam transkrypcję."
            : "Wznowię transkrypcję.";
    case "mic": return action.enabled ? "Włączę mikrofon." : "Wyciszę mikrofon.";
    case "preview": return action.enabled ? "Pokażę punkty dłoni bez obrazu z kamery." : "Ukryję podgląd dłoni.";
    case "send": return "Przekażę zadanie do Claude Code.";
    case "agent": return "Przekażę polecenie do aktywnego agenta.";
    default: {
      const lower = text.toLowerCase();
      if (lower.includes("kawa")) return "Włączę kawę: Mac nie zaśnie przez godzinę.";
      if (lower.includes("zablokuj")) return "Zablokuję desk. Odblokujesz twarzą, Touch ID albo hasłem.";
      if (lower.includes("odblokuj")) return "Głosem nie odblokuję. Spójrz w kamerę i pokaż dłoń albo użyj Touch ID.";
      if (lower.startsWith(`hej ${w.toLowerCase()}`)) return "Obudzę desk i włączę sterowanie.";
      return "Nie rozpoznano polecenia głosowego.";
    }
  }
}

export const HAND_STEPS: readonly (readonly [string, string])[] = [
  ["open", "Pokaż otwartą dłoń."],
  ["point", "Wyprostuj tylko palec wskazujący."],
  ["trigger", "Dotknij kciukiem boku środkowego palca."],
  ["up", "Unieś kciuk."],
  ["fist", "Zaciśnij pięść."],
];

export const FOCUS_POINTS: readonly (readonly [number, number, string])[] = [
  [13, 18, "w lewym górnym rogu"],
  [87, 18, "w prawym górnym rogu"],
  [87, 82, "w prawym dolnym rogu"],
  [13, 82, "w lewym dolnym rogu"],
  [50, 50, "na środku"],
];

export const RIPPLES = Array.from({ length: 17 }, (_, i) => {
  const k = i - 8;
  return {
    d: `M0 ${107 + 2 * k} C92 ${107 + 6 * k} 95 ${112 - 11 * k} 192 105 S302 ${102 + 10 * k} 400 ${105 + k}`,
    color: k < 0 ? "var(--accent-2)" : "var(--accent)",
    alpha: 0.12 + 0.026 * Math.abs(k),
  };
});

export const CLICK_MODELS = [
  "Claude Opus 5.5",
  "GPT-6.3-Astra",
  "GPT-6.1 Terra",
  "Gemini",
  "Lokalny (Serwer Desk)",
] as const;

export const LIVE_HISTORY_SEED: readonly { title: string; meta: string }[] = [
  { title: "Migracja webhooków na stagingu", meta: "dziś 21:44 · 3 min 12 s · Claude" },
  { title: "Raport sprzedaży w arkuszu", meta: "dziś 16:05 · 7 min · GPT-6.3" },
  { title: "Ustawienia Wi-Fi na mac-mini", meta: "wczoraj · 1 min 40 s · Claude" },
];

export function formatModelSize(sizeBytes: number): string {
  const mb = sizeBytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(1).replace(".", ",")} GB`;
  return `${Math.round(mb)} MB`;
}

export interface SpeechModelRow {
  id: string;
  name: string;
  kind: string;
  note: string;
  size: string;
  rec: boolean;
  done: boolean;
  busy: boolean;
  idle: boolean;
  pct: string;
}

export function speechModelRows(status: VoiceModelStatus | null | undefined): SpeechModelRow[] {
  const byId = new Map<string, VoiceModelInfo>((status?.models ?? []).map((m) => [m.id, m]));
  return SPEECH.map((entry) => {
    const info = byId.get(entry.id);
    const state = info?.state ?? "missing";
    const pctNum = Math.max(0, Math.min(100, Math.round(info?.progress ?? (state === "ready" ? 100 : 0))));
    const size = info && info.sizeBytes > 0 ? formatModelSize(info.sizeBytes) : entry.size;
    return {
      id: entry.id,
      name: info?.name || entry.name,
      kind: info?.kind || entry.kind,
      note: entry.note,
      size,
      rec: info ? info.recommended : Boolean(entry.rec),
      done: state === "ready",
      busy: state === "downloading",
      idle: state === "missing" || state === "error",
      pct: `${pctNum}%`,
    };
  });
}

export interface PipelineStage {
  label: string;
  icon: string;
  ms: number;
  detail: string;
  arrow: boolean;
}

export function buildPipeline(modelIndex: number): { stages: PipelineStage[]; latency: number } {
  const model = MODELS[modelIndex] ?? MODELS[0];
  const raw: [string, string, number, string][] = [
    ["Mikrofon", "mic", 10, ""],
    ["Rozpoznawanie mowy", "audio", 120, "Parakeet TDT v3, pl"],
    ["Model", "model", model.ms, model.name],
    ["Reverb-TTS", "audio", 80, "Lokalnie"],
    ["Głośnik", "speaker", 10, ""],
  ];
  const stages = raw.map(([label, icon, ms, detail], i) => ({
    label,
    icon: ICONS[icon],
    ms,
    detail,
    arrow: i > 0,
  }));
  return { stages, latency: stages.reduce((sum, p) => sum + p.ms, 0) };
}
