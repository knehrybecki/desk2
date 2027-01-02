# Spis funkcji i „Wypróbuj” w Ustawieniach — rozpoznanie techniczne

> Cel: zaprojektować w Ustawieniach jedną, zawsze aktualną mapę wszystkich prawdziwych funkcji Deska 2.0.29 wraz z bezpiecznym przyciskiem **„Wypróbuj”** (przejście do realnego ekranu albo 5-sekundowa piaskownica bez kosztów modelu i bez zmian w plikach projektu).
> Gałąź rozpoznania i makiety: `wf/wyglad/spis-funkcji-makieta`. Kod produkcyjny pozostaje bez zmian do czasu akceptacji makiety.

## 1. Miejsce w Ustawieniach i nawigacja

W `apps/desktop/src/lib/optionTabs.ts` Ustawienia mają cztery grupy (`opt.g.look`, `opt.g.work`, `opt.g.calm`, `opt.g.app`). Nowa zakładka **`features` („Spis funkcji”)** powinna trafić do grupy **Aplikacja (`opt.g.app`)**, między „Aktualizacje” a „Pierwsze kroki”:

- `updates` — Aktualizacje
- **`features` — Spis funkcji** *(nowa zakładka)*
- `onboarding` — Pierwsze kroki
- `privacy` — Prywatność i dane

Dlaczego tutaj:
- „Pierwsze kroki” (`onboarding`) to jednorazowy kreator startowy; „Spis funkcji” to stały katalog całej aplikacji, do którego wraca się po aktualizacjach (np. po `whats-new/2.0.29.json`).
- Zakładka otrzymuje wpis w `TAB_WORDS` w `apps/desktop/src/lib/settingsIndex.ts` (`features: "spis funkcji katalog co potrafi desk wyprobuj features catalog try"`) oraz wpisy wyszukiwania dla kategorii, dzięki czemu zarówno wyszukiwarka w Ustawieniach, jak i Paleta (`⌘P`) trafiają wprost na `#/settings?tab=features` (i opcjonalnie `#/settings?tab=features&feature=<id>`).
- Z ekranu „Co nowego” (`/whats-new`) będzie można dodać dyskretny link „Zobacz pełny spis funkcji →” kierujący do `#/settings?tab=features&filter=new`.

## 2. Pełny spis prawdziwych funkcji Deska 2.0.29 (31 pozycji)

Wszystkie poniższe funkcje istnieją w kodzie Deska 2.0.29 i zostały zweryfikowane w `apps/desktop/src/` oraz `apps/desktop/src-tauri/src/`.

### A. Sesje i Kierownik (8 funkcji)

| ID | Nazwa funkcji | Nowe | Skrót / wywołanie | Źródło stanu rzeczywistego | Akcja „Wypróbuj” |
| --- | --- | --- | --- | --- | --- |
| `manager-mode` | Tryb Kierownika | — | — | `layout.mcpEnabled !== false` | Przejście do `/sessions` (wskazanie przełącznika Kierownika) |
| `manager-ledger` | Lista zleceń i zasady „Od teraz…” | 2.0.29 | — | Aktywny Kierownik + `api.managerState` | Przejście do `/sessions` (panel Kierownika) |
| `manager-handover` | Oddawanie sesji Kierownikowi | 2.0.29 | — | `layout.mcpEnabled !== false` (nigdy nie podnosi do YOLO) | Przejście do `/sessions` (menu sesji → „Oddaj Kierownikowi”) |
| `sessions-cleanup` | „Posprzątaj” sesje i automat w tle | 2.0.29 | — | `loadAutoCleanupPrefs().enabled` (`options.logic.ts`) | **Piaskownica (podgląd dry-run)** + link do `#/settings?tab=orchestration&row=auto-cleanup` |
| `conflict-warning` | Ostrzeżenie o konflikcie plików | 2.0.29 | — | Zawsze aktywne w rdzeniu | **Piaskownica (podgląd ostrzeżenia)** — symulacja kolizji pliku między 2 sesjami |
| `auto-titles` | Auto-tytuły sesji i Rozmów | 2.0.28 | — | Zawsze aktywne lokalnie (bez kosztów modelu) | Przejście do `/rozmowa` |
| `antigravity-queue` | Kolejkowanie wiadomości w Antigravity | 2.0.28 | `Enter` w trakcie pracy | Aktywne, gdy zainstalowany agent Antigravity | Przejście do `/rozmowa` |
| `swarm` | Rój (wielu agentów naraz) | — | przełącznik Rój w polu pisania | Zawsze dostępny w `/sessions` i `/rozmowa` | Przejście do `/sessions` (widok Roju) |

### B. Rozmowa i bezpieczeństwo (7 funkcji)

| ID | Nazwa funkcji | Nowe | Skrót / wywołanie | Źródło stanu rzeczywistego | Akcja „Wypróbuj” |
| --- | --- | --- | --- | --- | --- |
| `safety-brake` | Hamulec bezpieczeństwa | — | — | Zawsze aktywny w rdzeniu (`brake/hook.rs`) | **Piaskownica**: wpisz lub wybierz przykładowe polecenie i sprawdź, co zatrzyma Hamulec (bez uruchamiania) |
| `project-rules` | Własne zakazy projektu (`Zakazy`) | 2.0.29 | panel prawy → `Zakazy` | `useProjectRules(root)` (`FilePanel.tsx`) | Przejście do `/sessions` z otwartą zakładką `Zakazy` w prawym panelu |
| `chat-secrets` | Sekrety bez wklejania (`/secret`) | 2.0.29 | `/secret` lub `+ Dodaj` | Zawsze aktywne (`chat_secrets.rs`, plik 24 h poza historią) | **Piaskownica**: dodaj sztuczny klucz i zobacz pigułkę, izolację od historii i unieważnianie |
| `plan-diagram` | Schemat planu agenta z komentarzami (`v1 → v2`) | 2.0.29 | — | Zawsze aktywne (`cards/planSchemat`) | **Piaskownica**: klikalny schemat `v1 → v2` z różnicami i dodawaniem komentarza do kroku |
| `project-memory` | Wspólna pamięć projektu | 2.0.29 | panel prawy → `Pamięć` | `useProjectMemory(root)` (`MemoryPanel.tsx`, pasek 1200 B) | Przejście do `/sessions` z otwartą zakładką `Pamięć` w prawym panelu |
| `local-shell` | Lokalna powłoka `!` | — | `!polecenie` w polu pisania | Zawsze dostępna w czacie | Przejście do `/rozmowa` (podpowiedź `!`) |
| `local-links` | Lokalne linki do PNG, PDF i plików | 2.0.28 | klik w pigułkę pliku | Zawsze aktywne w `RichMarkdown.tsx` | Przejście do `/rozmowa` |

### C. Głos i ekran (5 funkcji)

| ID | Nazwa funkcji | Nowe | Skrót / wywołanie | Źródło stanu rzeczywistego | Akcja „Wypróbuj” |
| --- | --- | --- | --- | --- | --- |
| `global-dictation` | Globalne dyktowanie + nakładka + Enter/schowek | 2.0.28 / 2.0.29 | `Fn` / `⌥⇧D` (Win/Linux: `Prawy Ctrl`) | `DictationSettingsCard` + zgoda mikrofonu/dostępności | **Piaskownica**: podgląd na żywo nakładki `DictationOverlay` + link do `#/settings?tab=chat&row=dictation` |
| `live-screen` | Ekran na żywo (sterowanie komputerem) | — | `⌥⇧Spacja` / `/glos` | Zgody macOS: Dostępność + Nagrywanie ekranu (`BrowserComputerSection`) | Przejście do `/glos` lub `#/settings?tab=browser&row=macos` (gdy brak zgody) |
| `screen-drawing` | Rysowanie myszą i płynne przewijanie | 2.0.28 | — | Zależy od zgody sterowania komputerem (`DrawingOverlay`) | Przejście do `/glos` |
| `computer-undo` | „Cofnij” sterowania komputerem | 2.0.29 | przycisk „Cofnij” na pasku | Aktywne przy sterowaniu komputerem (do granicy hamulca) | Przejście do `/glos` |
| `hand-gestures` | Gesty dłoni (kamera) | — | — | `useGestures().enabled` (`settings.tsx`) | Przełącznik w wierszu + link do `#/settings?tab=general&row=gestures` |

### D. Automaty i optymalizacja (6 funkcji)

| ID | Nazwa funkcji | Nowe | Skrót / wywołanie | Źródło stanu rzeczywistego | Akcja „Wypróbuj” |
| --- | --- | --- | --- | --- | --- |
| `replays` | „Pokaż raz, Desk powtórzy” (Powtórki) | 2.0.29 | — | **Tylko macOS** (nagrywanie i odtwarzanie na żywo); na Win/Linux oznaczone jawnie | Przejście do `/automations?tab=replays` |
| `measured-workflows` | Nocne ulepszanie z pomiarem | 2.0.29 | — | Zawsze dostępne w ekranie Workflow (`/workflow`) | Przejście do `/workflow` |
| `event-bots` | Boty stałe i budzone zdarzeniami (CI / PR) | 2.0.29 | `⌘⌥B` | Liczba aktywnych botów z `api.automationsList()` | Przejście do `/bots` |
| `quota-reserve` | Zapas limitu i pauza po 3 pustych przebiegach | 2.0.29 | — | Ustawienia botów i limitów kont | Przejście do `/bots` |
| `lazy-mcp` | Leniwy start serwerów MCP | 2.0.29 | — | `api.mcpLazyOverview().enabled` (domyślnie włączony) | Przełącznik w wierszu + link do `#/settings?tab=orchestration&row=mcp` |
| `smooth-coffee` | Płynna praca / Temperatura i kawa | — | `⌘K` (Kawa) | `layout` + `SmoothSettings` / `HeatSettings` | Link do `#/settings?tab=smooth` i `#/settings?tab=coffee` |

### E. Telefon i inne komputery (5 funkcji)

| ID | Nazwa funkcji | Nowe | Skrót / wywołanie | Źródło stanu rzeczywistego | Akcja „Wypróbuj” |
| --- | --- | --- | --- | --- | --- |
| `remote-desk` | Drugi komputer (zdalny Desk) | — | — | Status połączeń z `/remote` | Przejście do `/remote` |
| `mobile-multi-host` | Telefon i wiele komputerów | — | — | Status sparowanych urządzeń z `/remote` | Przejście do `/remote` |
| `mobile-background` | Co działa w tle na telefonie | 2.0.29 | Więcej → W tle (iOS/Android) | Dostępne po sparowaniu telefonu | Przejście do `/remote` (podgląd procesów w tle) |
| `review-git-history` | Przegląd i Historia Git | — | `⌘W` | Zawsze dostępne dla projektów z Git | Przejście do `/przeglad` |
| `front-check` | Ekrany (`front-check`) | — | — | Zawsze dostępne w projektach webowych | Przejście do `/makiety` / `/przeglad` |

## 3. Zasady bezpieczeństwa dla „Wypróbuj”

Przycisk **„Wypróbuj”** w Spisie funkcji podlega ścisłym regułom bezpieczeństwa:

1. **Zero płatnych wywołań modeli bez zgody:** żadna próba nie uruchamia Claude/Codex/Gemini ani płatnego API. Piaskownice działają w 100% lokalnie na danych przykładowych.
2. **Zero modyfikacji plików projektu:** piaskownica „Posprzątaj” pokazuje wyłącznie podgląd (dry-run), a piaskownica „Hamulca bezpieczeństwa” ewaluuje polecenie przez samą logikę reguł bez wywołania powłoki.
3. **Brak podnoszenia uprawnień:** przejście do funkcji wymagających zgód systemu macOS (Dostępność, Nagrywanie ekranu, Mikrofon) pokazuje rzeczywisty status zgody i prowadzi do ekranu konfiguracji zamiast wywoływać nieoczekiwane okno systemu.
4. **Uczciwe komunikaty platformowe:** na Windows/Linux funkcje ograniczone do macOS (np. nagrywanie i odtwarzanie w Powtórkach) mają stan **„Tylko macOS”** i wyłączony/informacyjny przycisk zamiast mylącego błędu.

## 4. Deklaratywny rejestr `featureCatalog.ts` — utrzymanie na przyszłość

Aby spis nigdy nie rozjechał się z aplikacją, cały katalog powinien żyć w jednym deklaratywnym pliku **`apps/desktop/src/lib/featureCatalog.ts`**:

```ts
import type { OptionTab } from "./optionTabs";
import type { Screen } from "./nav";
import type { KeyBindingId } from "./keys";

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

export type TryAction =
  | { kind: "navigate"; screen: Screen; search?: Record<string, string>; label?: string }
  | { kind: "setting"; tab: OptionTab; row?: string }
  | { kind: "sandbox"; sandboxId: "secret" | "brake" | "plan" | "dictation" | "cleanup" | "conflict" };

export interface FeatureEntry {
  id: string;
  category: FeatureCategory;
  since?: "2.0.28" | "2.0.29";
  title: { pl: string; en: string };
  summary: { pl: string; en: string };
  keywords: string;
  shortcut?: KeyBindingId | { mac: string; other: string };
  platform?: "all" | "macos-only";
  settingLink?: { tab: OptionTab; row?: string; label?: { pl: string; en: string } };
  tryAction: TryAction;
  /** Wyznacza bieżący stan na podstawie stanu aplikacji (layout, zgody, OS). */
  resolveStatus: (ctx: FeatureRuntimeContext) => FeatureStatus;
}
```

### Kontraktowy test Vitest (`apps/desktop/src/lib/featureCatalog.test.ts`)

Jeden lekki test jednostkowy chroni katalog przed dryfem w kolejnych wersjach:
1. **Unikalność ID** — brak duplikatów `FeatureEntry.id`.
2. **Spójność celów Ustawień** — każde `settingLink.tab` i `tryAction.tab` istnieje w `OPTION_GROUPS`, a każde `row` istnieje w `SETTING_ROWS` z `settingsIndex.ts`.
3. **Spójność celów ekranów** — każde `tryAction.screen` istnieje w `SCREEN_ROUTE` z `nav.ts`.
4. **Spójność skrótów** — każdy `KeyBindingId` istnieje w `OPTION_KEYS` z `keys.ts`.
5. **Kompletność tłumaczeń** — każda pozycja ma niepuste `title.pl`, `title.en`, `summary.pl`, `summary.en`.
6. **Spójność z `whats-new`** — każda funkcja oznaczona `since: "2.0.29"` ma przypisanie do bieżącej wersji (łatwy przegląd przy wydaniu kolejnej wersji).

## 5. Układ i zgodność z `docs/UI.md` i `docs/LAYOUT.md`

- **Jedna lewa i prawa krawędź:** wszystko w zakładce „Spis funkcji” siedzi w standardowym `.opt-panel > .page` (maks. 1080 px, jeden zewnętrzny pasek przewijania).
- **Wyszukiwanie i filtry:** pole szukania (`32 px`, róg `8 px`) + pigułki filtrów (`Wszystkie`, `Włączone`, `Do włączenia`, `Nowe w 2.0.29`) z licznikami w `tabular-nums`.
- **Wiersze funkcji:** gęsta lista w grupach (odstęp `20 px` między kategoriami, `12 px` wewnątrz karty, rogi `12 px` karty / `8 px` przyciski / `4 px` plakietki i skróty). Kolor stanu nigdy nie występuje sam — zawsze towarzyszy mu znak i słowo.
- **Panel próby (piaskownica):** otwiera się jako panel pomocniczy po prawej (ok. 1/3 szerokości, maks. 380 px) z tłem Tafli i czytelnym nagłówkiem „Bezpieczna próba — nic nie zmienia w projekcie”. W wąskim oknie (`<= 1000 px`, w tym `800×500`) panel kładzie się na treści z delikatnym przyciemnieniem (`--scrim`), nie zgniatając listy funkcji.
- **Oba motywy:** wyłącznie role kolorów z `packages/ui/src/styles/tokens.css` (ciemny Obsidian i jasny Light).

## 6. Plan wdrożenia (3 etapy po akceptacji makiety)

### Etap 1 — Rejestr, nawigacja i lista ze stanem rzeczywistym
- Utworzenie `apps/desktop/src/lib/featureCatalog.ts` oraz testu spójności `featureCatalog.test.ts`.
- Dodanie zakładki `features` w `optionTabs.ts`, `settingsIndex.ts`, `i18n/pl.ts`, `i18n/en.ts` i `routes/settings.tsx`.
- Komponent `FeaturesCatalogSection.tsx` z wyszukiwarką, filtrami (`Wszystkie / Włączone / Do włączenia / Nowe w 2.0.29`), odczytem realnych stanów (`layout`, `gestures`, `lazyMcp`, `autoCleanup`, zgody macOS) i przełącznikami / linkami do ustawień oraz akcjami `navigate`.

### Etap 2 — Bezpieczne piaskownice „Wypróbuj”
- Panel pomocniczy `FeatureTryDrawer.tsx` (responsywny: 1/3 szerokości na desktopie, nakładka w `<= 1000 px`).
- 5 wbudowanych, lokalnych piaskownic:
  1. `/secret` (symulacja prywatnego sekretu 24 h poza historią + unieważnianie),
  2. Hamulec bezpieczeństwa (symulacja oceny przykładowych poleceń z kartą zgody Latarni),
  3. Schemat planu `v1 → v2` (klikalny schemat z przełącznikiem różnic i dodawaniem komentarza),
  4. Nakładka dyktowania (podgląd `DictationOverlay` z przełącznikami Enter/schowek),
  5. Podgląd „Posprzątaj” (dry-run sesji bezczynnych vs z niezapisanymi zmianami).

### Etap 3 — Dopracowanie, tłumaczenia i weryfikacja wizualna
- Rozszerzenie `apps/desktop/src/routes/settings.test.tsx` o nawigację do `?tab=features` i skok z wyszukiwarki.
- Weryfikacja `pnpm screens:diff` w motywie ciemnym, jasnym, angielskim oraz w oknie `800×500`.
- Dyskretny link z `/whats-new` do `#/settings?tab=features&filter=new`.
