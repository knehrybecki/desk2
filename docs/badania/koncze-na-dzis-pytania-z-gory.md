# „Kończę na dziś” i dłuższe wyjście: pytania agentów z góry — rozpoznanie techniczne i plan etapów

> Rozpoznanie techniczne przed wdrożeniem pozycji planu `plan-1a2d7a23339-30`. Kod produkcyjny aplikacji nie jest jeszcze zmieniany.
> Klikalna makieta do akceptacji właściciela: [docs/mockups/koncze-na-dzis-pytania-z-gory/index.html](../mockups/koncze-na-dzis-pytania-z-gory/index.html).

---

## 1. Problem i cel

Dzisiejsze okno **„Kończę na dziś”** (`apps/desktop/src/routes/startEvening.tsx`, `apps/mobile/src/desk/Evening.tsx`, `apps/desktop/src-tauri/src/evening.rs`) działa wyłącznie dla wyjścia na noc (cisza do pełnej godziny `5:00–9:00`) i pokazuje tylko te pytania, które **już teraz** zatrzymują sesję (`waits` z `inbox.rs`).

Gdy właściciel odchodzi od komputera na godzinę, na kilka godzin albo na noc, często wraca i zastaje sesję zatrzymaną od 5. minuty na drobnym pytaniu projektowym (np. wybór formatu eksportu, wariantu API albo strategii migracji).

**Cel rozbudowy (w tym samym oknie — bez tworzenia drugiego):**
1. Rozszerzyć istniejące okno „Kończę na dziś” o wybór długości wyjścia: **Na godzinę**, **Na dłużej (2–4 h)** i **Na noc („Kończę na dziś”)** — spójnie na komputerze, na telefonie i głosem.
2. Przed wyjściem zebrać od pracujących sesji krótką listę przewidywanych decyzji, których będą potrzebować do końca zadania (maks. **2–3 pytania na sesję**, krótki timeout **15 s**, bez przerywania bieżącej tury).
3. Pokazać wszystko w **jednej zbiorczej karcie** (już stojące pytania + przewidywane decyzje + ewentualne przełączenie konta przy limicie), z wyraźną **bezpieczną, odwracalną propozycją domyślną** przy każdym przewidywanym pytaniu.
4. Pozwolić właścicielowi odpowiedzieć tylko na część pytań (lub na żadne): pominięte decyzje agent podejmuje sam według odwracalnej opcji domyślnej i zapisuje wybór, a po powrocie (**„Po powrocie”** / **„Rano”**) właściciel widzi je w osobnej sekcji z opcją szybkiego cofnięcia lub zmiany.
5. Utrzymać **twardą granicę bezpieczeństwa**: zgody hamulca (wysłanie, płatność, publikacja, usunięcie, `project_rules`) nigdy nie są zatwierdzane z góry tą drogą.

---

## 2. Co już istnieje w kodzie i jak to rozbudowujemy

Nie budujemy równoległego mechanizmu. Opieramy się na sześciu istniejących modułach:

| Obszar | Istniejące pliki | Co już robi | Co rozszerzamy |
| --- | --- | --- | --- |
| Rdzeń ciszy i raportu | `apps/desktop/src-tauri/src/evening.rs` | Zarządza `Silence`, `Night` (`since`, `until`, `moves`, `steps`), `Morning` (`results`, `steps`), `coffee` (nieusypianie i klapa), zdarzeniem `evening://changed`. | Dodajemy tryb wyjścia (`AwayKind`: `hour`, `hours`, `night`), `until` liczony z długości (`+60 min`, `+2..4 h`) albo z godziny porannej (`5..9`), nowy wariant `Step::AutoDecision` oraz persistencję w `evening.json` / `morning.json`. |
| Protokół i komendy głosowe | `packages/protocol/src/evening.ts`, `packages/protocol/src/index.ts` | Parsuje zdania bez modelu (`eveningOrder`: „kończę na dziś”, „wracam”), definiuje `EveningView`, `EveningStep`, `EveningMorning`. | Rozszerzamy `EveningOrder` o wyjście czasowe (`durationMin: 60 | 120 | 180 | 240`), dodajemy `EveningAwayMode` i `AutoDecision` do `EveningStep` oraz `PhoneEveningAct`. |
| Desktop — okno i ekran po powrocie | `apps/desktop/src/routes/startEvening.tsx`, `startEveningCards.tsx`, `startQuestions.ts`, `startMorning.tsx`, `morningModel.ts` | Renderuje okno „Kończę na dziś” (600 px Tafla), karty pytań (`EveningCard`), przycisk „Przyjmij zalecane” (wyłączony dla zgód i limitów), `EveningHero` oraz stronę „Rano” z cofaniem wysłanych odpowiedzi (`Accepted` + `undo`). | W `EveningWindow` dodajemy przełącznik trybu wyjścia, krok zbierania pytań z góry, obsługę kart przewidywanych z opcją „Pomiń (użyj domyślnej)”. W `startMorning.tsx` dostosowujemy nagłówek („Po powrocie” vs „Rano”) i dodajemy sekcję „Decyzje podjęte za Ciebie” z akcją „Zmień / Cofnij”. |
| Telefon | `apps/mobile/src/desk/Evening.tsx`, `eveningPlan.ts`, `apps/desktop/src-tauri/src/phone.rs` | Arkusz `EveningSheet` z wyborem godziny `5:00–9:00`, ostrzeżeniem o baterii, przełącznikiem klapy i listą planu; obsługa głosu `sayEvening`. | Dodajemy ten sam segment długości wyjścia („1 h”, „2–4 h”, „Na noc”), podgląd zebranych pytań z góry (z odpowiedzią lub pominięciem) i obsługę nowego `Act::Start` przez `phone.rs`. |
| Kolejka i kopia boczna | `apps/desktop/src/lib/messageQueue.ts`, `apps/desktop/src/lib/chatStore.ts`, `apps/desktop/src-tauri/src/chat.rs` | `supportsSteer` / `canSteer` / `chat_steer` (mid-turn steer dla Claude headless), `MessageQueue` (`mode: "now"` — kopia boczna read-only `sidePrompt` z kontekstem 60 kB; `mode: "after"` — dostarczenie po turze). | Wykorzystujemy kopię boczną read-only do nieinwazyjnego zbierania pytań z góry dla wszystkich agentów, a dostarczanie podjętych decyzji rozdzielamy wg możliwości agenta (steer dla Claude, kolejka `after` dla pozostałych). |
| Hamulec bezpieczeństwa | `apps/desktop/src-tauri/src/brake/mod.rs`, `brake/consent.rs`, `packages/protocol/src/consent.ts`, `apps/desktop/src/lib/attention.ts` | Zatrzymuje `Send`, `Pay`, `Publish`, `Delete`, `ProjectRule`; `isConsent` rozpoznaje pytania o zgodę; `letsThrough` zarządza jednorazowymi przepustkami. | Twarda blokada: żadna odpowiedź ani opcja domyślna z pytań przewidywanych nie wywołuje `consents.answered` ani nie tworzy `Passes`; parser pytań przewidywanych dodatkowo oznacza i blokuje pytania zahaczające o hamulec. |

---

## 3. Rozbudowa okna „Kończę na dziś” — tryby wyjścia

Zamiast tworzyć osobne okno dla krótszych wyjść, w nagłówku istniejącego `EveningWindow` (i na górze `EveningSheet` na telefonie) pojawia się przełącznik trybu wyjścia (`Seg`):

| Tryb | Domyślny czas | Cisza powiadomień | Nieusypianie komputera (`coffee`) | Ekran po powrocie |
| --- | --- | --- | --- | --- |
| **Na godzinę** | `+60 min` (np. do `20:30`) | Opcjonalnie wycisza zwykłe powiadomienia do `until`; budzi tylko przy zatrzymaniu całej pracy lub baterii ≤ 20%. | Tak, dopóki trwa praca (jak dotychczas). | **„Po powrocie”** (kompaktowy raport: decyzje podjęte za Ciebie, zatrzymane, gotowe). |
| **Na dłużej (2–4 h)** | `3 h` (wybór `2 h`, `3 h`, `4 h`) | Jak wyżej, cisza do `now + N h`. | Tak, z ostrzeżeniem o baterii i przełącznikiem klapy. | **„Po powrocie”** (pełny widok zbiorczy). |
| **Na noc** („Kończę na dziś”) | Do `7:00` (wybór `5:00–9:00`) | Pełna nocna cisza (obecne zachowanie 1:1). | Tak, z prognozą limitów kont na noc (`limitEnds`). | **„Rano”** (obecna strona poranna + sekcja decyzji domyślnych). |

### Komendy głosowe i tekstowe (`packages/protocol/src/evening.ts`)

Rozszerzamy deterministyczny parser `eveningOrder(raw)` (bez wywoływania modelu, działa tak samo na komputerze w `eveningWords.ts` i na telefonie w `eveningPlan.ts`):
- **Na godzinę**: `„wychodzę na godzinę”`, `„wracam za godzinę”`, `„nie ma mnie przez godzinę”`, `„step away for an hour”`, `„back in an hour”` → `{ does: "finish", mode: "hour", durationMin: 60 }`.
- **Na 2–4 godziny**: `„wychodzę na 2/3/4 godziny”`, `„wracam za dwie/trzy/cztery godziny”`, `„out for 2/3/4 hours”` → `{ does: "finish", mode: "hours", durationMin: 120 | 180 | 240 }`.
- **Na noc**: obecne wzorce `„kończę na dziś [do 7:00]”`, `„done for today [until 7]”` → `{ does: "finish", mode: "night", hour?: 5..9 }`.
- **Powrót**: obecne `„wracam”`, `„już wróciłem/am”`, `„I'm back”` → `{ does: "back" }`.
- **Odrzucenie**: nieobsługiwany przedział (np. „na 10 godzin” albo „do 14:00” w trybie nocnym) zwraca `{ does: "refuse" }` z jasną informacją głosową.

Gdy właściciel wyda komendę głosową (np. „wychodzę na godzinę” w rozmowie na żywo lub z przytrzymanym `Fn`), Desk uruchamia zbieranie pytań w tle; jeśli nic nie wymaga decyzji, włącza wyjście od razu i odpowiada jednym zdaniem; jeśli pojawiły się pytania, otwiera gotową kartę decyzji (na Macu lub w powiadomieniu na telefonie) albo — gdy właściciel powie „wyjdź bez pytań” — pomija zbieranie.

---

## 4. Mechanizm zbierania decyzji z góry (różnice między agentami)

### 4.1. Jak pytamy pracujące sesje BEZ przerywania tury

W kodzie Deska (`apps/desktop/src/lib/chatStore.ts:1657` oraz `apps/desktop/src-tauri/src/chat.rs:1874`) tylko **Claude headless** (`Agent::Claude`, bez RPC) obsługuje `chat_steer` w trakcie tury. Pozostali agenci:
- **Codex** (`codex app-server` przez JSON-RPC),
- **Gemini CLI** (ACP RPC),
- **Antigravity (`agy`)** (ACP RPC),
- **OpenCode** i inni agenci **ACP** (ACP RPC)

przyjmują wiadomości wyłącznie między turami (`supportsSteer === false`). Co więcej, nawet w przypadku Claude wysłanie pytania bezpośrednio przez `chat_steer` przerwałoby tok pracy agenta, bo agent musiałby odpowiedzieć na pytanie w głównym strumieniu rozmowy.

Dlatego **zbieranie pytań z góry** opieramy na istniejącym w Desku wzorcu **kopii bocznej read-only** (`MessageQueue.ask` + `sidePrompt` w `apps/desktop/src/lib/messageQueue.ts:124–138` i `492–510`):

1. Dla każdej pracującej sesji kwalifikującej się do zapytania Desk uruchamia lekki, izolowany proces tylko do odczytu (`perm = "read"`, a dla generycznego ACP `perm = "ask"` z automatyczną odmową każdego `permission_request`).
2. Kopia boczna dostaje bieżący kontekst rozmowy (ostatnie do 60 kB historii z `turns`, z opisem trwającego kroku) oraz sztywny prompt preflight:
   - *„Właściciel odchodzi na `{durationLabel}` (do `{untilClock}`). Przejrzyj bieżące zadanie. Zwróć WYŁĄCZNIE JSON z listą maks. 3 konkretnych decyzji projektowych/produktowych, na których praca mogłaby utknąć przed ukończeniem zadania. Przy każdym pytaniu podaj 2–3 krótkie opcje i dokładnie jedną bezpieczną, **odwracalną** opcję domyślną (git / config / lokalny plik), którą można zastosować, jeśli właściciel pominie pytanie. Jeśli nie potrzebujesz żadnych decyzji, zwróć pustą listę `[]`. Nie pytaj o zgody na wysłanie, płatność, publikację, usunięcie ani o wyjątki od reguł projektu — te zawsze zatrzyma hamulec Deska.”*
3. **Limity i odporność:**
   - Równoległe zapytania z limitem współbieżności (np. maks. 4 procesy boczne naraz, reszta w kolejce), żeby nie dławić CPU/RAM na Macu.
   - **Twardy limit pytań:** maks. **3 pytania na sesję** (nadmiarowe ucina parser po stronie Deska).
   - **Krótki timeout:** **15 s** na sesję (z widocznym paskiem postępu i przyciskiem „Pomiń czekanie” dostępnym od 1. sekundy). Po upływie 15 s sesja dostaje status „Nie zdążyła odpowiedzieć — pracuje dalej normalnie”.
   - **Zero blokowania wyjścia:** jeśli proces boczny zwróci błąd, niepoprawny JSON albo przekroczy limit API, sesja po prostu nie dokłada kart i pracuje dalej tak jak dotychczas.

### 4.2. Macierz obsługi agentów (pytanie z góry + dostarczenie decyzji)

| Agent / tryb sesji | Zbieranie pytań z góry (bez przerywania) | Dostarczenie odpowiedzi właściciela / zgody na domyślne | Uwagi |
| --- | --- | --- | --- |
| **Claude (headless)** | Kopia boczna read-only (`perm = "read"`, ten sam model lub szybki Haiku/Sonnet z konfiguracji). | **`chat_steer` (w przerwie między krokami)** — trafia do aktywnej tury bez jej przerywania. Jeśli tura w międzyczasie się skończy, `MessageQueue` wysyła jako zwykłą wiadomość. | Najpłynniejsza ścieżka; `message_taken` potwierdza odbiór. |
| **Codex (`app-server`)** | Kopia boczna read-only (`perm = "read"`). | **Kolejka `MessageQueue` (`mode: "after"`)** — wchodzi automatycznie jako pierwsza wiadomość na końcu bieżącej tury (lub przed kolejną rundą w trybie Wytrwałym). | Bez przerywania bieżącej tury; w UI wyraźnie oznaczamy „trafi po bieżącym kroku”. |
| **Gemini / Antigravity (`agy`)** | Kopia boczna read-only (`perm = "read"` dla `agy`, `ask` + auto-deny dla pozostałych ACP). | **Kolejka `MessageQueue` (`mode: "after"`)** — dostarczenie między turami. | Jak w Codex; nie przerywa aktywnego kroku. |
| **OpenCode / inny ACP** | Kopia boczna (`perm = "ask"` + auto-deny narzędzi). Jeśli dany adapter ACP nie wspiera jednorazowego procesu bocznego (flaga w `agent_catalog.rs`), oznaczany jako nieobsługiwany. | **Kolejka `MessageQueue` (`mode: "after"`)**. | W pasku postępu pokazujemy uczciwie status „nie obsługuje zapytań w trakcie”. |
| **Sesja terminalowa (`mirror`) / w trakcie kompakcji / bez otwartego wątku** | **Pomijana** (nie wysyłamy zapytania). | Brak automatycznego wstrzykiwania. | W oknie zbierania pokazujemy szary wiersz: „Sesja w terminalu — nie obsługuje zapytań w trakcie (pracuje dalej bez zmian)”. |
| **Sesja już stojąca na pytaniu / zgodzie (`waits`)** | **Nie pytamy ponownie** — jej pytanie już jest w skrzynce i trafia prosto do zbiorczej karty. | Istniejące `useNotices().answer(...)` (identycznie jak dziś w `EveningWindow`). | Zero duplikacji pytań. |

### 4.3. Format odpowiedzi z kopii bocznej i zapis decyzji domyślnych

Kopia boczna zwraca ustrukturyzowany JSON (walidowany przez serde/TS):

```ts
export interface PreflightQuestion {
  id: string;
  chat: string;
  sessionName: string;
  agent: string;
  project: string;
  question: string;
  options: Array<{
    id: string;
    label: string;
    detail: string;
    reversible: boolean;
  }>;
  /** Indeks opcji domyślnej (musi mieć reversible === true). */
  defaultIndex: number;
  /** Jak łatwo cofnąć wybór domyślny (np. „zmiana 1 stałej w pliku config.ts”). */
  reversibilityNote: string;
}
```

Gdy właściciel kliknie przycisk wyjścia, dla każdej sesji, która zgłosiła pytania, Desk buduje jedną zwięzłą wiadomość kontekstową (wstrzykiwaną przez `chat_steer` albo `MessageQueue` `after`):
- Dla pytań **odpowiedzianych przez właściciela**: jawna decyzja (`„Pytanie: X → Właściciel wybrał: Y”`).
- Dla pytań **pominiętych przez właściciela**: zgoda na użycie odwracalnej opcji domyślnej (`„Pytanie: X → Właściciel pominął; zastosuj odwracalną opcję domyślną: Z. Po zastosowaniu zanotuj tę decyzję w podsumowaniu końcowym.”`).
- Równolegle Desk rejestruje każdy pominięty wybór w `evening.rs` jako `Step::AutoDecision` (ze statusem `assigned`, a po zakończeniu tury / podsumowaniu jako `applied` wraz z odwołaniem do sesji i opcjonalnym opisem plików/commita). Dzięki temu **nawet jeśli agent nie użyje specjalnego znacznika**, raport „Po powrocie” zawsze wie, które pytania poszły z opcją domyślną, i pozwala je szybko cofnąć lub zmienić.

---

## 5. Twarda granica bezpieczeństwa (hamulec i `project_rules`)

To nienaruszalny warunek całej funkcji:

1. **Zero zatwierdzania hamulca z góry.** Pytania przewidywane z kopii bocznej NIGDY nie wywołują `chat.consents.answered(...)` i NIGDY nie generują przepustek `Passes` w `apps/desktop/src-tauri/src/brake/consent.rs`.
2. **Filtrowanie po stronie Deska.** Każde pytanie zwrócone przez kopię boczną przechodzi przez istniejący detektor `isConsent` (`packages/protocol/src/consent.ts`) oraz sprawdzenie słów kluczowych hamulca (`Send`, `Pay`, `Publish`, `Delete`, `ProjectRule` z `apps/desktop/src-tauri/src/brake/mod.rs`). Jeśli pytanie dotyczy akcji objętej hamulcem:
   - nie może mieć statusu „odwracalna domyślna”,
   - nie może zostać zaznaczone przyciskiem „Użyj domyślnych dla reszty”,
   - jeśli jest pytaniem przewidywanym, dostaje etykietę z kłódką **„Wymaga osobnej zgody — hamulec zatrzyma sesję w momencie wykonania”** (bez przycisków zatwierdzania z góry).
3. **Już stojące zgody hamulca** (z `waits`, np. `approval` lub `question` z `consent === true`) zachowują w 100% dotychczasowe zasady z `docs/UI.md` i `startEvening.tsx`:
   - stoją w świetle Latarni (`s-lit`) z pełną treścią żądania (ucinane żądania nadal można zatwierdzić tylko na Starcie),
   - nigdy nie wchodzą pod „Przyjmij zalecane” ani „Użyj domyślnych dla reszty”,
   - pominięcie takiej karty oznacza **„Poczekaj aż wrócę”** — sesja stoi bezpiecznie, nigdy nie wykonuje akcji domyślnie.
4. **Zakazy projektu (`project_rules`)** sprawdzane są w `brake::check` przy każdym wywołaniu narzędzia w rdzeniu Rust niezależnie od treści rozmowy — instrukcja z okna „Kończę na dziś” nie ma żadnego wpływu na ich egzekwowanie.

---

## 6. Raport „Po powrocie” / „Rano”

Rozszerzamy istniejący ekran `startMorning.tsx` (bez osobnej trasy):
- **Nagłówek:** dla wyjścia nocnego zostaje obecne **„Rano”** (`morningHeadline`); dla wyjścia `hour` / `hours` pokazujemy **„Po powrocie”** (np. *„Po powrocie (1 h 12 min): 3 gotowe, 2 decyzje podjęte za Ciebie”*).
- **Nowa sekcja „Decyzje podjęte za Ciebie”** (gdy `morning.steps` zawiera warianty `is: "autoDecision"`):
  - Zgrupowana czytelnie pod jedną kartą (albo po sesji, gdy > 4 pozycje — składana jak `UsualQuestions`).
  - Każdy wiersz pokazuje: twarz agenta (`Face`), nazwę sesji, pytanie, wybraną opcję domyślną (wyróżnioną), krótką notatkę o odwracalności oraz dwie akcje:
    - **„Zmień decyzję”** — rozwija pozostałe opcje z pierwotnego pytania (lub pole własnej odpowiedzi) i jednym kliknięciem wysyła do sesji instrukcję zmiany tej konkretnej decyzji,
    - **„Cofnij”** — wysyła do sesji prośbę o wycofanie tej zmiany i ponowne pytanie (ten sam wzorzec co `Accepted` + `acts.undo` w `startMorning.tsx`), z jasną informacją, że Desk zleca cofnięcie agentowi.
- **Kolejność sekcji po powrocie:**
  1. **Stanęło** (`kd-stopped`) — błędy i wyczerpane limity,
  2. **Do decyzji** (`kd-decide`) — w tym zawsze osobno **Zgody hamulca** (`s-lit`),
  3. **Decyzje podjęte za Ciebie** (`kd-auto-decisions`) — nowe, odwracalne wybory z pominiętych pytań,
  4. **Ruszyło dalej** (`WentOn`) — zmiany konta i zwrócone testy CI,
  5. **Gotowe** (`MorningDone`) — w kolumnie bocznej.

---

## 7. Plan etapów wdrożenia (po akceptacji makiety)

### Etap 1 — Protokół, rdzeń `evening.rs` i komendy głosowe
- **Pliki:** `packages/protocol/src/evening.ts`, `packages/protocol/src/index.ts`, `apps/desktop/src-tauri/src/evening.rs`, `apps/desktop/src-tauri/src/phone.rs`, `apps/desktop/src/lib/eveningWords.ts`.
- **Zakres:**
  - Dodać `AwayMode` (`"hour" | "hours" | "night"`) i `durationMin` do `evening_start` oraz `Act::Start` (z zachowaniem pełnej kompatybilności wstecznej dla `hour: 5..=9`).
  - Rozszerzyć `eveningOrder` o naturalne polskie i angielskie zdania dla 1 h i 2–4 h.
  - Dodać wariant `Step::AutoDecision` w `evening.rs` i `EveningStep` w protokole + komendę zapisu `evening_record_decisions`.
- **Testy:** rozszerzyć `eveningOrder.test.ts`, `eveningWords.test.ts`, testy jednostkowe w `evening.rs` (wyliczanie `until`, persistencja `AutoDecision`, odrzucanie niedozwolonych przedziałów).

### Etap 2 — Silnik zbierania pytań z góry (preflight) i dostarczania decyzji
- **Pliki:** nowy moduł `apps/desktop/src/lib/eveningPreflight.ts` (oraz opcjonalny helper w `apps/desktop/src-tauri/src/evening.rs` lub przez `ChatBackend`), integracja z `MessageQueue` (`apps/desktop/src/lib/messageQueue.ts`) i `ChatStore`.
- **Zakres:**
  - Równoległe odpytywanie pracujących sesji przez kopię boczną read-only (limit 4 równolegle, maks. 3 pytania/sesję, timeout 15 s, anulowanie przy kliknięciu „Pomiń czekanie”).
  - Deterministyczny filtr bezpieczeństwa (`isConsent` + słowa hamulca): nigdy nie dopuszcza opcji domyślnej dla akcji hamulca.
  - Dostarczanie decyzji: `chat_steer` dla Claude (`canSteer`), kolejka `after` dla Codex/Gemini/`agy`/OpenCode; pomijanie sesji terminalowych (`mirror`) i w trakcie kompakcji z czytelnym statusem.
- **Testy:** dedykowany test bezpieczeństwa (czy pytanie o publikację/usunięcie/płatność/wysłanie/`project_rules` jest ZAWSZE blokowane przed opcją domyślną i nie tworzy `Passes`), test timeoutu i anulowania, test różnic Claude vs non-steer.

### Etap 3 — Rozbudowa okna „Kończę na dziś” i raportu „Po powrocie” na desktopie
- **Pliki:** `apps/desktop/src/routes/startEvening.tsx`, `startEveningCards.tsx`, `startQuestions.ts`, `startMorning.tsx`, `morningModel.ts`, `startText.ts`, `apps/desktop/src/styles/start.css`, tłumaczenia `pl.ts` / `en.ts`.
- **Zakres:**
  - Segment wyboru długości wyjścia w `EveningWindow` (bez drugiego okna).
  - Widok postępu zbierania pytań, zbiorcza karta decyzji (stojące + przewidywane + limity), stan „Wszystko jasne”, twardy komunikat o hamulcu.
  - Sekcja „Decyzje podjęte za Ciebie” w `startMorning.tsx` z akcjami „Zmień decyzję” i „Cofnij” oraz etykietą „Po powrocie” dla krótszych wyjść.
- **Weryfikacja:** `pnpm screens:diff` (ciemny, jasny, wąskie okno `800×500`, angielski), testy `startView.test.tsx` i `startMorning.test.tsx`.

### Etap 4 — Parytet na telefonie i sterowanie głosem
- **Pliki:** `apps/mobile/src/desk/Evening.tsx`, `apps/mobile/src/desk/eveningPlan.ts`, `apps/mobile/src/desk/words.ts`, `apps/desktop/src/phone/bridge.ts`.
- **Zakres:**
  - Przełącznik „1 h / 2–4 h / Na noc” w `EveningSheet`.
  - Pobieranie i odpowiadanie na zebrane pytania z góry z telefonu (z opcją pominięcia i komunikatem o hamulcu).
  - Obsługa głosowych poleceń wyjścia czasowego w `sayEvening`.
- **Testy:** rozszerzyć `apps/mobile/src/desk/Evening.test.tsx` i `eveningPlan.test.ts`.

---

## 8. Otwarte pytania do właściciela przed wdrożeniem

1. **Czy zbieranie pytań z góry ma startować automatycznie od razu po otwarciu okna „Kończę na dziś”, czy dopiero po kliknięciu „Zapytaj sesje” (np. żeby wyjście „na szybko” bez pytań nie uruchamiało kopii bocznych)?** Domyślnie proponujemy: startuje automatycznie po otwarciu okna, gdy pracuje co najmniej jedna sesja, ale główny przycisk wyjścia pozostaje aktywny od razu („Wyjdź bez czekania”).
2. **Czy dla wyjścia „Na godzinę” cisza powiadomień na telefonie ma być domyślnie włączona (jak w nocy — budzi tylko zatrzymanie całej pracy), czy ma pozostać opcjonalnym przełącznikiem (domyślnie wyłączonym, bo przez godzinę właściciel może chcieć widzieć pilne powiadomienia)?**
