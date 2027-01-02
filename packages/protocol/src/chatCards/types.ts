/** Shared schema, limits, and types for Desk inline chat cards (`desk-karta`). */

export const CHAT_CARD_FENCE = "desk-karta" as const;

export const CHAT_CARD_KINDS = [
  "sprawy",
  "prace",
  "wykres",
  "os",
  "porownanie",
  "schemat",
  "rysunek",
] as const;

export type ChatCardKind = (typeof CHAT_CARD_KINDS)[number];

export type ChatCardState = "gotowe" | "rysuje" | "brak" | "bledne" | "stare";

export const CHAT_CARD_LIMITS = {
  maxJsonChars: 48_000,
  maxTextFallbackChars: 8_000,
  maxTitleChars: 120,
  maxIdChars: 64,
  maxLabelChars: 48,
  maxShortTextChars: 240,
  maxLongTextChars: 600,
  maxNumberAbs: 1_000_000_000,
  sprawy: { maxItems: 12, maxOptions: 6, maxOptionChars: 60 },
  prace: { maxItems: 24, maxSteps: 999 },
  wykres: { maxPoints: 60, maxSeries: 6, maxUnitChars: 20 },
  os: { maxItems: 30, minMinute: 0, maxMinute: 10_080 },
  porownanie: { maxChanges: 12, maxRefChars: 300 },
  schemat: { maxNodes: 16, maxEdges: 28, maxFilesPerNode: 8, maxQuestions: 12, maxReasonChars: 160 },
  rysunek: { maxStrokes: 200, maxPolylinePoints: 64, minSize: 80, maxSize: 2000 },
} as const;

export type PracaStatus = "gotowe" | "trwa" | "stoi";

export type OsRodzaj = "praca" | "czeka";

export type SchematIcon =
  | "laptop"
  | "server"
  | "phone"
  | "database"
  | "cloud"
  | "lock"
  | "file"
  | "user"
  | "box";

export const SCHEMAT_ICONS: readonly SchematIcon[] = [
  "laptop",
  "server",
  "phone",
  "database",
  "cloud",
  "lock",
  "file",
  "user",
  "box",
];

export type RysunekAlign = "start" | "middle" | "end";

export type RysunekStroke =
  | ["l", number, number, number, number]
  | ["p", ...number[]]
  | ["o", number, number, number]
  | ["s", number, number, number, number]
  | ["m", number, number, number, number]
  | ["t", number, number, string, RysunekAlign?];

interface BaseCard {
  tytul: string;
  /** Plain-text fallback provided by the agent. Never HTML or URLs. */
  tekst?: string;
  /** Optional message shown when the card has no items to display. */
  brak?: string;
}

export interface SprawaItem {
  id: string;
  gdzie: string;
  pytanie: string;
  krotko?: string;
  opcje: string[];
}

export interface SprawyCard extends BaseCard {
  karta: "sprawy";
  pozycje: SprawaItem[];
}

export interface PracaItem {
  nazwa: string;
  kto?: string;
  model?: string;
  stan: PracaStatus;
  kroki: [number, number];
  teraz: string;
}

export interface PraceCard extends BaseCard {
  karta: "prace";
  pozycje: PracaItem[];
}

export interface WykresSeries {
  nazwa: string;
  v: number[];
}

export interface WykresCard extends BaseCard {
  karta: "wykres";
  jednostka?: string;
  opis?: string;
  os: string[];
  serie: WykresSeries[];
  uwaga?: [number, string];
}

export interface OsItem {
  nazwa: string;
  od: number;
  do: number;
  rodzaj: OsRodzaj;
}

export interface OsCard extends BaseCard {
  karta: "os";
  data?: string;
  od: number;
  do: number;
  pozycje: OsItem[];
}

export interface PorownanieCard extends BaseCard {
  karta: "porownanie";
  /** Safe project-relative path or `artifact:<id>` reference (never network URLs). */
  przed: string;
  /** Safe project-relative path or `artifact:<id>` reference (never network URLs). */
  po: string;
  zmiany: string[];
}

export type SchematChange = "nowy" | "zmieniony" | "usuniety";

export const SCHEMAT_CHANGES: readonly SchematChange[] = ["nowy", "zmieniony", "usuniety"];

export interface PlanPytanie extends SprawaItem {
  /** Agent-recommended option; must exist in `opcje`. */
  polecane?: string;
  /** Short rationale for the recommendation. */
  powod?: string;
}

export interface SchematNode {
  id: string;
  nazwa: string;
  ikona?: SchematIcon;
  opis: string;
  /** Optional change marker in plan mode. */
  zmiana?: SchematChange;
  /** Optional list of safe project-relative file paths. */
  pliki?: string[];
}

export type SchematEdge = [string, string, string?, SchematChange?];

export interface SchematCard extends BaseCard {
  karta: "schemat";
  /** Plan mode enables comments, decision questions, and version diffing. */
  tryb?: "plan";
  /** Plan version number (e.g. 1, 2). */
  wersja?: number;
  /** Optional Desk artifact id storing previous plan versions. */
  artefaktId?: string;
  wezly: SchematNode[];
  linie: SchematEdge[];
  powrot?: [string, string, string];
  /** Optional decision questions attached to the plan. */
  pytania?: PlanPytanie[];
}

export interface RysunekCard extends BaseCard {
  karta: "rysunek";
  w: number;
  h: number;
  opis: string;
  kreski: RysunekStroke[];
}

export type ChatCard =
  | SprawyCard
  | PraceCard
  | WykresCard
  | OsCard
  | PorownanieCard
  | SchematCard
  | RysunekCard;

export type ChatCardParseResult =
  | { status: "ok"; card: ChatCard; empty: boolean }
  | {
      status: "invalid";
      reason: string;
      kind?: string;
      title?: string;
      fallbackText: string;
      summaryLines: string[];
    };

export interface UserSketchStroke {
  t: "pioro" | "strzalka";
  p: [number, number][];
}
