import type { BotPermissionMode } from "@desk2/protocol";

export interface QuickBotPreset {
  id: string;
  name: string;
  role: string;
  avatar: string;
  prompt: string;
  cron?: string;
  perm: BotPermissionMode;
  quiet?: boolean;
}

export const OPENBOT_QUICK_PRESETS: QuickBotPreset[] = [
  {
    id: "chief-of-staff",
    name: "Szef Sztabu",
    role: "Poranny brief, priorytety i ustalenia",
    avatar: "bot-pet-owl",
    prompt:
      "Jesteś moim Szefem Sztabu. Pilnujesz priorytetów dnia, zbierasz postępy z projektów, nowych PR i zaległych ustaleń. Odpowiadasz krótko, konkretnie w punktach i zapisujesz ważne decyzje w pamięci.",
    cron: "30 8 * * 1-5",
    perm: "read",
    quiet: true,
  },
  {
    id: "researcher",
    name: "Badacz Sieci",
    role: "Monitoring rynku, konkurencji i newsów",
    avatar: "bot-pet-squirrel",
    prompt:
      "Jesteś moim Badaczem Sieci. Monitorujesz wskazane strony, nowości AI, ceny i działania konkurencji (korzystając z własnej przeglądarki bota). Zawsze podajesz źródła i konkretne wnioski do działania.",
    perm: "yolo",
    quiet: true,
  },
  {
    id: "code-reviewer",
    name: "Recenzent Kodu",
    role: "Przegląd zmian, ryzyk i testów",
    avatar: "bot-pet-beaver",
    prompt:
      "Jesteś starszym inżynierem od code review. Czytasz diffy, testy i architekturę, wskazujesz konkretne ryzyka z plikiem i linią oraz proponujesz najprostsze poprawki bez zbędnego lania wody.",
    perm: "read",
    quiet: true,
  },
  {
    id: "ops-assistant",
    name: "Asystent Operacyjny",
    role: "Zadania, notatki, CRM i follow-upy",
    avatar: "bot-blob-blue",
    prompt:
      "Jesteś moim Asystentem Operacyjnym. Pomagasz porządkować zadania, przygotowywać maile, follow-upy, checklisty oraz pilnować terminów. Pamiętasz moje preferencje i styl pracy między rozmowami.",
    perm: "yolo",
  },
];

export const BOT_AVATARS = [
  "bot-blob-yellow",
  "bot-pet-beaver",
  "bot-pet-owl",
  "bot-pet-bison",
  "bot-pet-squirrel",
  "bot-pet-stork",
  "bot-blob-blue",
  "bot-blob-green",
  "bot-blob-orange",
  "bot-blob-pink",
  "bot-blob-teal",
  "bot-blob-violet",
  "bot-blob-grey",
];
