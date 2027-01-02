# Kierownik: trwała lista zleceń, stałe zasady i oddawanie otwartych sesji

Rozpoznanie techniczne i plan etapów dla dwóch powiązanych funkcji Kierownika w Desku 2.0:
1. **Trwała lista zleceń i stałe zasady („Od teraz…”)** — Kierownik nie gubi kontekstu po skróceniu rozmowy, restarcie Deska ani zmianie konta.
2. **Oddanie otwartej sesji Kierownikowi** — właściciel może przekazać już otwartą sesję pod opiekę Kierownika (przeciągnięciem w drzewku, z menu sesji, z telefonu albo poleceniem słowami) i w każdej chwili ją odłączyć.

---

## 1. Stan obecny w kodzie

### Drzewo sesji i menu (desktop + telefon)
- **Desktop (`apps/desktop/src/routes/dc/sessions.tpl.html`, `sessions.logic.ts`)**:
  - Każdy wiersz sesji (`<desk-row variant="session" class="se-item-row">`) ma już atrybuty `data-drag="session"`, `data-drag-id`, `data-drag-scope="{{entry.projPath}}"`, `data-drop="session"`, `data-ctx-kind="session"` oraz `data-depth`, `data-more`, `data-rails`, `data-kids`.
  - Kierownik ma znacznik korony (`.se-crown`, `entry.manager`) i może zwijać swoje podsesje (`.se-fold`).
  - Menu kontekstowe sesji (`.se-ctx-menu`) jest budowane w `sessions.logic.ts` na podstawie `data-ctx-*`.
- **Telefon (`apps/mobile/src/desk/Sessions.tsx`)**:
  - Wiersz sesji (`SessionRowView`) obsługuje gest przesunięcia (zamykanie) i otwieranie rozmowy; menu kontekstowe sesji jest naturalnym miejscem na akcje „Oddaj Kierownikowi” i „Odłącz od Kierownika” (z polem dotyku ≥ 44 px).

### Uprawnienia i limity Kierownika (`apps/desktop/src-tauri/src/mcp/manager.rs`, `mcp.rs`)
- Kierownik z YOLO ma już w rdzeniu twarde granice:
  - `MAX_OPEN = 12` (maksymalnie 12 otwartych podsesji jednocześnie),
  - `MAX_PER_HOUR = 30`, `DAILY_LIMIT = 300`,
  - sprawdzanie projektu (`same_project`, `same_close_project`),
  - sprawdzanie, czy sesja należy do tego Kierownika (`host.child_session(&lead, slug)`).
- W `Child` (`mcp/manager.rs`) mamy dziś pola `path`, `agent`, `account`. Brakuje rozróżnienia na sesję **utworzoną przez Kierownika** vs **oddaną przez właściciela** (`adopted: bool`).

### Weryfikacja `project_memory.rs` dla podsesji w worktree
Sprawdzono `apps/desktop/src-tauri/src/project_memory.rs`, `chat.rs` i `lib.rs`:
- `project_memory::project_of(folder)` (linia 362) wywołuje `crate::artifacts::host::project_of(folder)`, który mapuje każdy zweryfikowany git worktree na główny folder projektu. Jest na to test jednostkowy `every_worktree_has_the_memory_of_its_project_and_a_forged_one_does_not` (`project_memory.rs:930`).
- **Podsesje czatowe**: otrzymują pamięć projektu przez `chat.rs:2905` (`Reminder::new(memory, &folder)`), gdzie `Reminder` rozwiązuje `project_of(&folder)` -> działa w każdym worktree tego projektu.
- **Podsesje terminalowe (`open_session` z `task`)**: otrzymują pamięć przez `lib.rs:4536` (`project_memory::before_task(&self.app, project_dir, ...)`), co również używa `Reminder::new` -> działa w każdym worktree.
- **Wniosek**: mechanizm dostarczania tekstu do podsesji w worktree już działa niezawodnie. Stałe zasady Kierownika o zakresie „dla Kierownika i wszystkich jego podsesji” mogą podpiąć się dokładnie w te dwa miejsca (`Reminder` w `chat.rs` + `before_task` w `lib.rs`), bez duplikowania logiki worktree i bez zużywania limitu 1200 B wspólnej pamięci projektu.

---

## 2. Projekt techniczny — Część 1: Trwała lista zleceń i stałe zasady

### Gdzie trzymamy dane
Nowy moduł w rdzeniu Rust: `apps/desktop/src-tauri/src/manager_ledger.rs`, zapisujący atomowo do `<support_dir>/manager-ledger.json` (ten sam wzorzec bezpieczeństwa i trwałości co `project-memory.json` — poza repozytorium, więc żadna gałąź ani plik w projekcie nie może podmienić listy).

Struktura per Kierownik (`manager_chat_id`, `project_root`):
- `tasks: Vec<LedgerTask>`:
  - `id`, `slug` (sesji), `title` (krótki cel), `branch` / `worktree_path`, `agent`, `model`,
  - `status`: `ordered` (zlecone) | `working` (w trakcie) | `waiting` (czeka na decyzję / pytanie) | `error` (błąd) | `done` (gotowe) | `merged` (scalone) | `released` (wydane),
  - `adopted: bool` (czy sesja została oddana przez właściciela),
  - `summary: String` (krótkie 1-zdaniowe streszczenie stanu, aktualizowane ze zdarzeń),
  - `created_at_ms`, `updated_at_ms`.
- `rules: Vec<ManagerRule>`:
  - `id`, `text` (maks. 180 znaków, walidacja jak w `project_memory.rs` — jedna linia, bez znaków sterujących i sekretów),
  - `scope`: `manager_only` („Tylko Kierownik”) | `manager_and_subsessions` („Kierownik i podsesje”),
  - `created_at_ms`.

### Automatyczne zdarzenia (listę prowadzi Desk, nie model)
- `open_session` (z `task` i `parent`) -> tworzy wpis ze stanem `ordered`, a po starcie tury przechodzi w `working`.
- `send_task` -> aktualizuje `summary` i ustawia `working`.
- Zdarzenia stanu czatu/kafelka:
  - prośba o zgodę / pytanie -> `waiting`,
  - błąd narzędzia / przerwanie -> `error`,
  - koniec tury bez błędów -> `done`.
- Zdarzenia gita / wydania (scalenie gałęzi worktree do gałęzi bazowej, oznaczenie wydania) -> `merged` / `released`.

### Zwięzłe podawanie po kompakcji, restarcie i zmianie konta
Nie dokładamy listy w każdej turze, żeby nie zjadać limitu tokenów. Wzorzec z `project_memory::Reminder`:
- Desk trzyma `last_injected_rev` dla aktywnej sesji Kierownika.
- Wstrzyknięcie bloku `NOTE_START … NOTE_END` następuje **wyłącznie**, gdy:
  1. sesja Kierownika wstaje po restarcie Deska,
  2. nastąpiło skrócenie rozmowy (`CondensedBar` / compaction),
  3. zmieniono konto / model w sesji Kierownika,
  4. zmieniła się lista zasad „Od teraz…” lub właściciel oddał/odłączył sesję.
- **Budżet bloku**: maks. ~1000 B:
  - aktywne zlecenia (maks. 12) po jednej zwięzłej linii: `- [w trakcie] slug-sesji: krótki cel (gałąź)`,
  - ostatnie 3 zakończone/scalone jako kontekst ciągłości,
  - aktywne zasady „Od teraz…”.

### Ostrzeżenie o duplikacie przed nowym zleceniem
Przed utworzeniem nowej podsesji w `open_session` (gdy podano `task` i `parent`):
- Desk porównuje znormalizowane tokeny (`folded`) nowego `task` z otwartymi wpisami (`ordered`, `working`, `waiting`) na liście tego Kierownika.
- Przy wysokim podobieństwie (np. ≥ 50% wspólnych słów kluczowych lub ten sam moduł/plik) `open_session` zwraca ostrzeżenie `similarOpenTask: { slug, title, status }` i proponuje użycie `send_task` do istniejącej sesji albo jawne potwierdzenie otwarcia nowej.

---

## 3. Projekt techniczny — Część 2: Oddanie otwartej sesji Kierownikowi

### Zasady bezpieczeństwa i własności
1. **Tylko właściciel może oddać sesję**: komenda Tauri `adopt_session_to_manager(session_slug, manager_slug)` jest wywoływana wyłącznie z odblokowanego UI Deska (desktop lub autoryzowany telefon). Kierownik **nie ma** narzędzia MCP do przejmowania cudzych sesji — może jedynie zaproponować to w odpowiedzi (np. na polecenie właściciela „weź te dwa do siebie” pojawia się karta potwierdzenia do kliknięcia przez właściciela).
2. **Ten sam projekt**: walidacja `same_project(manager.project_path, session.project_path)` po stronie Rust.
3. **Limit 12 otwartych sesji**: `open_children(manager) < MAX_OPEN (12)` liczy łącznie podsesje otwarte przez Kierownika i sesje oddane. Przy 12/12 akcja oddania jest zablokowana z czytelnym powodem.
4. **Uprawnienia NIE rosną do YOLO**: oddana sesja zachowuje swój dotychczasowy tryb uprawnień (np. „Pytaj”). `manager.rs` nie podnosi jej uprawnień.
5. **Zgody nadal do właściciela**: karty zgody (Latarnia) z oddanej sesji nadal trafiają bezpośrednio do właściciela (i stoją w „Czeka na Ciebie”). Przez Kierownika idą wyłącznie powiadomienia o postępie i zakończeniu tury.
6. **Zakaz zamykania i usuwania worktree bez pytania**:
   - Na `Child` dodajemy `adopted: bool`.
   - W `mcp/manager.rs` dla `WriteAction::CloseSession { slug }`: jeśli `child.adopted == true`, `manager_rule` **zawsze** zwraca `Rule::Ask { why: "ta sesja została oddana przez właściciela — Kierownik nie może jej zamknąć ani usunąć jej worktree bez pytania" }` zamiast `Rule::Go`.
7. **Krótkie streszczenie zamiast całej historii**:
   - Przy oddaniu Desk generuje zwięzły pakiet (tytuł, gałąź, stan, tryb uprawnień, ostatnie 1–2 zdania z rozmowy) i dopisuje wpis do `manager_ledger` + wysyła krótką notatkę do Kierownika.
8. **Odłączenie od Kierownika**:
   - „Odłącz od Kierownika” w tym samym menu usuwa relację `parent`, zdejmuje znacznik „Oddana” w drzewku, przywraca bezpośrednie powiadomienia sesji i zwalnia 1 miejsce w limicie 12.

---

## 4. Plan etapów wdrożenia (po akceptacji makiety)

- **Etap 1 — Rdzeń `manager_ledger.rs` (Rust)**:
  - Trwały zapis `<support_dir>/manager-ledger.json`, model zleceń i zasad „Od teraz…”, podpięcie zdarzeń `open_session`, `send_task`, zmian stanu czatu, scalenia.
  - Zwięzłe wstrzykiwanie po kompakcji / restarcie / zmianie konta oraz propagacja zasad `manager_and_subsessions` przez `Reminder` / `before_task` (w tym dla worktree).
  - Detekcja podobnego otwartego zlecenia przed `open_session`.
- **Etap 2 — Oddawanie i odłączanie sesji w rdzeniu (`mcp/manager.rs`, `lib.rs`)**:
  - Pole `adopted: bool` na `Child`, komendy Tauri `adopt_session_to_manager` i `detach_session_from_manager` (tylko właściciel, ten sam projekt, limit 12).
  - Twarda blokada auto-zamykania oddanych sesji i usuwania ich worktree bez pytania.
  - Generowanie krótkiego streszczenia przy oddaniu.
- **Etap 3 — Interfejs Desktop (`sessions.tpl.html`, `sessions.logic.ts`, panel Kierownika)**:
  - Panel/karta trwałej listy zleceń i zasad „Od teraz…” w widoku Kierownika.
  - Przeciąganie sesji na Kierownika w drzewku, menu „Oddaj Kierownikowi” / „Odłącz od Kierownika”, okno potwierdzenia z jasnymi zasadami, znacznik „Oddana” w drzewku.
- **Etap 4 — Telefon (`apps/mobile/src/desk/Sessions.tsx`) i testy**:
  - Pozycje „Oddaj Kierownikowi” / „Odłącz od Kierownika” w menu sesji na telefonie, komunikacja przez protokół zdalny.
  - Testy jednostkowe dla limitu 12, zakazu podnoszenia uprawnień do YOLO, zakazu zamykania oddanej sesji, wstrzykiwania po kompakcji i propagacji zasad do worktree.
