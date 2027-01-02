# Plan agenta jako schemat z komentarzami

Rozpoznanie techniczne i plan wdrożenia widoku planu agenta (wzór: `herdr-architect`, MIT) w oparciu wyłącznie o istniejące mechanizmy Deska: karty czatu `desk-karta` (`schemat`, `sprawy`), podgląd Mermaid oraz artefakty z historią wersji — bez drugiego formatu i bez zewnętrznych programów (`d2`, `rsvg-convert`).

---

## 1. Po co to robimy

Długi plan opisany ścianą tekstu łatwo zatwierdzić bez dokładnego czytania, a nieporozumienie wychodzi dopiero po napisaniu kodu. Schemat planu pokazuje od razu:

- **co powstaje** (`+ Nowy`, rola `--emerald`),
- **co się zmienia** (`~ Zmieniony`, rola `--amber`),
- **co znika** (`− Usunięty`, rola `--rose`),
- **co zostaje bez zmian** (kontekst, neutralna ramka `--hairline-strong`).

Właściciel klika w konkretny element lub strzałkę, dopina krótką uwagę, odpowiada na pytania decyzyjne z zaznaczoną rekomendacją agenta i wysyła wszystko jednym przyciskiem — albo zatwierdza plan.

### Kiedy używamy schematu planu

- **Tak**: większe zadania (wiele plików, zmiana architektury, nowa funkcja, migracja danych) oraz zawsze na wyraźną prośbę właściciela.
- **Nie**: małe poprawki, literówki, pojedyncze testy, szybkie pytania — tam wystarczy zwykła odpowiedź w czacie.
- **Bezpieczeństwo**: zatwierdzenie planu **nie jest zgodą na uruchomienie narzędzi**. Hamulec bezpieczeństwa i karty zgody (`ConsentCard`) działają bez zmian.

---

## 2. Co Desk już ma (stan obecny)

| Mechanizm | Gdzie w kodzie | Jak działa dziś |
| --- | --- | --- |
| Karty czatu `desk-karta` | `packages/protocol/src/chatCards/` (`types.ts`, `parse.ts`, `compute.ts`) | Ścisły parser JSON z blokadą HTML/URL, limity znaków i elementów, tekstowy fallback (`tekst`). |
| Karta `schemat` | `CardViews.tsx` (`SchematView`), `apps/mobile/src/desk/ChatCards.tsx` (`SchematMobile`) | Renderuje węzły (`id`, `nazwa`, `ikona`, `opis`) i krawędzie (`[od, do, opis?]`), maks. 8 węzłów i 16 linii. Klik w węzeł pokazuje jego opis. |
| Karta `sprawy` | `CardViews.tsx` (`SprawyView`), `apps/mobile/src/desk/ChatCards.tsx` (`SprawyMobile`) | Lista pytań z opcjami do kliknięcia, podgląd dokładnej wiadomości przed wysłaniem (`formatSprawyReply`), przycisk „Wyślij odpowiedź” i „Cofnij wybór”. |
| Podgląd Mermaid | `apps/desktop/src/components/chat/RichMarkdown.tsx` | Leniwie ładuje `mermaid` (`securityLevel: "strict"`), czyści SVG przez `DOMPurify`. |
| Artefakty z wersjami | `apps/desktop/src/routes/artifacts/artifactData.ts`, MCP `save_artifact` | Przechowują kolejne wersje (`version`, `versions[]`, `baseVersion`), działają lokalnie bez sieci. |

---

## 3. Rozszerzenie formatu (bez drugiego formatu i bez binarek)

Zamiast wprowadzać osobny format pliku czy zewnętrzny renderer (`d2`, `rsvg-convert`), rozszerzamy wstecznie kompatybilnie istniejącą kartę `schemat` w `packages/protocol/src/chatCards/types.ts`.

### 3.1. Rozszerzenie `SchematCard`

```ts
export type SchematChange = "nowy" | "zmieniony" | "usuniety";

export interface SchematNode {
  id: string;
  nazwa: string;
  ikona?: SchematIcon;
  opis: string;
  /** Opcjonalne oznaczenie zmiany w planie. Brak = element kontekstowy bez zmian. */
  zmiana?: SchematChange;
  /** Opcjonalna lista ścieżek plików (bezpieczne ścieżki względne). */
  pliki?: string[];
}

/** Wstecznie kompatybilna krawędź: 3. element to etykieta, opcjonalny 4. to rodzaj zmiany. */
export type SchematEdge = [string, string, string?, SchematChange?];

export interface PlanPytanie extends SprawaItem {
  /** Opcja rekomendowana przez agenta (musi należeć do `opcje`). */
  polecane?: string;
  /** Krótkie uzasadnienie rekomendacji (maks. 160 znaków). */
  powod?: string;
}

export interface SchematCard extends BaseCard {
  karta: "schemat";
  /** Tryb planu włącza komentarze, pytania i porównanie wersji. */
  tryb?: "plan";
  /** Numer wersji planu (np. 1, 2) oraz powiązany artefakt Deska. */
  wersja?: number;
  artefaktId?: string;
  wezly: SchematNode[];
  linie: SchematEdge[];
  powrot?: [string, string, string];
  /** Pytania decyzyjne do planu (struktura jak w `sprawy` + rekomendacja). */
  pytania?: PlanPytanie[];
}
```

### 3.2. Limity i bezpieczeństwo (`parse.ts`)

- Podnosimy limity `CHAT_CARD_LIMITS.schemat`: `maxNodes: 16`, `maxEdges: 28` (dla zwykłego schematu i planu).
- `pliki`: maks. 8 ścieżek na węzeł, każda walidowana tak jak ścieżki lokalne (bez URL, bez `..`, bez HTML).
- `polecane`: parser sprawdza, że wartość istnieje w `opcje`; w przeciwnym razie odrzuca pole.
- Wszystkie teksty przechodzą przez istniejące `checkStr` / `hasUnsafeCardText`.

### 3.3. Układ bez zewnętrznych binarek

- Zamiast `d2` / `rsvg-convert` dodajemy deterministyczny, bez-zależnościowy układ warstwowy (topologiczny DAG) w `packages/protocol/src/chatCards/schematLayout.ts` (~120 linii TS):
  1. Wyznacza warstwy węzłów (BFS od źródeł, cykle rozbija krawędzią powrotną).
  2. Rozmieszcza węzły w kolumnach/wierszach na siatce opartej o skalę odstępów z `docs/LAYOUT.md`.
  3. Zwraca współrzędne węzłów i punkty kontrolne krzywych Béziera dla strzałek.
- **Desktop**: renderuje czysty interaktywny SVG w React — każdy węzeł i każda strzałka to klikalny element z `role="button"`, obsługą klawiatury (`Tab`, `Enter`, `Space`) i czytelnym celem kliknięcia (min. 28 px).
- **Mermaid**: jeśli agent w czacie użyje bloku `mermaid`, `RichMarkdown.tsx` nadal go wyrenderuje jak dotąd; dla interaktywnego planu z komentarzami i wersjami preferowana jest karta `desk-karta` (`karta: "schemat", tryb: "plan"`), ponieważ daje pełną kontrolę nad klikaniem w węzły/strzałki, tokenami kolorów i dostępnością bez parsowania wygenerowanego SVG Mermaida.

---

## 4. Oznaczenia wizualne (`docs/UI.md` i `docs/LAYOUT.md`)

Kolor nigdy nie jest jedyną wskazówką — każda zmiana ma **znak, słowo i styl obramowania**:

| Stan | Rola koloru | Znak i słowo | Ramka / styl |
| --- | --- | --- | --- |
| Nowy | `--emerald` | `+ Nowy` | ciągła, `color-mix(in oklab, var(--emerald) 12%, transparent)` |
| Zmieniony | `--amber` | `~ Zmieniony` | ciągła, `color-mix(in oklab, var(--amber) 12%, transparent)` |
| Usunięty | `--rose` | `− Usunięty` | przerywana (`dashed`), przekreślona nazwa, tło `--rose` 12% |
| Bez zmian | `--hairline-strong` | *(brak plakietki)* | neutralna karta `--elevated` |

Wszystkie rogi (`4`, `8`, `12`, `16`), rozmiary pisma (`11`–`24`) i odstępy (`4`, `8`, `12`, `16`, `20`) pochodzą wyłącznie z `packages/ui/src/styles/tokens.css`.

---

## 5. Komentarze, pytania i przekazywanie uwag do agenta

### 5.1. Stan szkicu (`CardDraftState`)

Rozszerzamy lokalny stan karty (bez wysyłania czegokolwiek przed kliknięciem przycisku):

- `selectedTarget: { kind: "node"; id: string } | { kind: "edge"; key: string } | null`
- `comments: Record<string, string>` (klucz: `node:<id>` lub `edge:<od>-><do>`)
- `choices: Record<string, string>` (odpowiedzi na `pytania`, jak w `SprawyView`)

### 5.2. Jeden przycisk zbiorczy + podgląd wiadomości

Pod schematem i pytaniami stoi jeden główny przycisk (`.btn-primary`) oraz podgląd wysyłanej wiadomości (jak w `SprawyView`):

- Gdy właściciel dodał choć jedną uwagę na schemacie: **„Wyślij uwagi do planu”**.
- Gdy nie ma uwag na schemacie: **„Zatwierdź plan”** (wysyła potwierdzenie + wybrane odpowiedzi na pytania).
- Pod przyciskiem stoi stała, spokojna notka:
  > *Zatwierdzenie planu nie daje zgody na narzędzia. Hamulec bezpieczeństwa działa jak dotąd.*

### 5.3. Format wiadomości do agenta

Wiadomość trafia do rozmowy jako czysty, czytelny tekst (właściciel widzi go przed wysłaniem):

```text
Uwagi do planu „Wspólna pamięć projektu” (v2):
- [Węzeł: Synchronizacja telefonu] Nie wysyłaj surowych kluczy, tylko podpisany skrót.
- [Połączenie: Pamięć projektu → Podgląd w czacie] Odświeżaj dopiero po zapisaniu pliku.

Decyzje:
- Limit rozmiaru pamięci: 1200 B (jak w specyfikacji)
- Konflikt wersji: Zawsze pytaj właściciela
```

Gdy brak uwag:

```text
Zatwierdzam plan „Wspólna pamięć projektu” (v2).
Decyzje:
- Limit rozmiaru pamięci: 1200 B (jak w specyfikacji)
```

---

## 6. Porównanie wersji planu (v1 → v2)

### 6.1. Przechowywanie wersji

Gdy agent zapisuje plan, może jednocześnie zapisać go jako artefakt (`save_artifact`, `kind: "document"`, format JSON karty lub Markdown z blokiem `desk-karta`) i podać `artefaktId` oraz `wersja` w karcie czatu. Kolejna poprawka po uwagach właściciela zapisuje nową wersję tego samego artefaktu (`baseVersion: 1` → `v2`). Starsze wersje zostają w `artifact.versions`.

### 6.2. Deterministyczny diff (`planDiff.ts`)

Funkcja `diffPlanCards(prev: SchematCard, next: SchematCard)` porównuje dwie wersje po stabilnych identyfikatorach:

1. **Węzły** (klucz `node.id`):
   - `dodany`: jest w `next`, nie było w `prev`,
   - `usuniety`: był w `prev`, nie ma w `next`,
   - `zmieniony`: zmieniła się `nazwa`, `opis`, `zmiana` lub `pliki`.
2. **Strzałki** (klucz `${od}->${do}`):
   - `dodana`, `usunieta`, `zmieniona` (inna etykieta lub status `zmiana`).
3. **Pytania** (klucz `pytanie.id`):
   - `rozwiazane` (zniknęło w v2 po decyzji właściciela), `nowe`, `zmienione`.

W interfejsie przełącznik `v1` / `v2` + przełącznik **„Pokaż różnice”** podświetla zmienione elementy i wyświetla krótkie podsumowanie (np. *„Zmiany v1 → v2: +1 węzeł, ~2 opisane, 1 pytanie zamknięte”*).

---

## 7. Wsparcie w `apps/mobile`

Zgodnie z `docs/LAYOUT.md` (zasada dla ekranu Roju i dotyku):

- Na telefonie nie ściskamy wielokolumnowego grafu SVG na małym ekranie.
- Plan pokazuje trzy zakładki (`.seg`): **Elementy**, **Pytania (N)**, **Różnice v1→v2**.
- W zakładce **Elementy** węzły stoją jako czytelna lista kart w kolejności warstw, każda z plakietką (`+ Nowy`, `~ Zmieniony`, `− Usunięty`), liczbą uwag i listą połączeń wychodzących.
- Dotknięcie elementu lub połączenia otwiera dolny arkusz (sheet) z opisem i polem komentarza.
- Wszystkie cele dotyku mają co najmniej `44 × 44 px`.
- Główny przycisk (**„Wyślij uwagi do planu”** / **„Zatwierdź plan”**) wraz z notką o hamulcu bezpieczeństwa jest zawsze przypięty na dole ekranu.

---

## 8. Plan etapów wdrożenia

| Etap | Zakres | Główne pliki | Weryfikacja |
| --- | --- | --- | --- |
| **1. Protokół i logika** | Rozszerzenie typów `SchematCard`, parsera `parse.ts`, układu `schematLayout.ts`, diffu `planDiff.ts` oraz formatera odpowiedzi `formatPlanReply`. | `packages/protocol/src/chatCards/*` | Testy jednostkowe parsera, limitów, bezpieczeństwa ścieżek i diffu v1→v2. |
| **2. Widok Desktop** | Interaktywny SVG w `SchematView` (klik w węzeł/strzałkę, panel komentarzy, pytania z rekomendacją, przełącznik wersji, przycisk zbiorczy z notką o hamulcu). | `apps/desktop/src/components/chat/cards/*`, `cards.css` | `ChatCards.test.tsx`, `layoutSpacing.test.ts`, `pnpm screens:diff` (ciemny, jasny, 800×500). |
| **3. Wersje artefaktów** | Ładowanie poprzedniej wersji planu z `artifactData.ts` po `artefaktId` i zasilenie przełącznika v1 / v2. | `apps/desktop/src/components/chat/cards/ChatCard.tsx`, `routes/artifacts/artifactData.ts` | Test integracyjny przełączania wersji i braku sieci. |
| **4. Widok Mobile** | Zakładki Elementy / Pytania / Różnice, arkusz komentarza, dolny przycisk zbiorczy w `apps/mobile/src/desk/ChatCards.tsx`. | `apps/mobile/src/desk/ChatCards.tsx`, `ChatCards.test.tsx` | Testy komponentu i sprawdzenie celów dotyku ≥ 44 px. |
