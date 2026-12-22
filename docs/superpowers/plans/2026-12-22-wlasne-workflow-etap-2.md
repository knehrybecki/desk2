# Własne workflow, etap 2 (noc) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Workflow pracuje całą noc bez człowieka: przy limicie pracę kończy następne konto, zablokowany albo uruchomiony ponownie Desk niczego nie zatrzymuje, a start można ustawić na godzinę.

**Architecture:** Silnik `Run` zostaje czystą maszyną stanów. Dochodzą w nim konta (`run/seats.rs`), a wszystko, co zlecił, a czego jeszcze nie zrobiono, zapisuje się razem z nim (`pending`), więc plik przebiegu wystarcza do podjęcia pracy po restarcie. Odczyt limitów i rozmów robi `Host`, plan godzin pilnuje wątek `Flows`.

**Tech Stack:** Rust (Tauri 2), React 19, TanStack Query, `packages/protocol`.

**Spec:** `docs/superpowers/specs/2026-12-22-wlasne-workflow-design.md` (sekcje „Limity kont”, „Noc”, „Ekrany”, punkty 150–154)

## Global Constraints

- Próg domyślny 90%, przy 97% Desk nie czeka na koniec tury. Najwyżej 3 sesje naraz domyślnie.
- Limit czyta się tylko dla Claude i Codexa. Pozostali zmieniają się dopiero po błędzie limitu.
- Dane logowania kont nie są otwierane: limit Claude pochodzi z plików `state/<slug>.status` sesji na tym koncie.
- Po restarcie Deska workflow rusza sam, po restarcie Maca czeka na „Wznów”.
- Zablokowany Desk: osoba przy klawiaturze nadal nie może nic zrobić. Wyjątek mają wyłącznie sesje przebiegu, który uruchomił właściciel.
- Teksty dla właściciela po polsku i angielsku (`tr!`, `useTr`), bez słów „rola”, „split”, „etap”.
- Zapisane przebiegi i definicje z etapu 1 wczytują się bez zmian, a skrót (`hash`) starej definicji zostaje ten sam.
- Gałęzi nie przepisujemy: same nowe commity.

## Review Focus

1. Konto z kolejki jest wylogowane albo usunięte: pracę bierze następne, właściciel widzi dlaczego (Task 2).
2. Claude sam wznawia odłożoną sesję po odnowieniu limitu: nie może pracować obok następcy w tej samej kopii (Task 2, 3).
3. Agent skończył turę, gdy Desk był zamknięty, i nie miał jak oddać wyniku: Desk prosi o sam wynik, nie zleca sprawy drugi raz (Task 4).
4. Godzina końca minęła, gdy Desk był zamknięty: przebieg się kończy, zamiast pracować dalej w dzień (Task 4).
5. Mac spał albo Desk był zamknięty o godzinie startu: spóźniony najwyżej o godzinę rusza, późniejszy nie rusza i mówi dlaczego (Task 7).

## Pliki

| Plik | Za co odpowiada |
|---|---|
| `src-tauri/src/flow/def.rs` | `Seat`, `relay`, `limitAt`, `startAt`, przewodnik |
| `src-tauri/src/flow/run/seats.rs` (nowy) | które konto pracuje, kiedy oddaje pracę i kiedy śpi |
| `src-tauri/src/flow/run/night.rs` (nowy) | testy kont, restartu i snu |
| `src-tauri/src/flow/run.rs` | nowe pola, zdarzenia i skutki |
| `src-tauri/src/mirror/tail.rs` (nowy) | koniec rozmowy Claude: odpowiedź, ostatnie polecenie, limit |
| `src-tauri/src/mirror/turn.rs` | `TurnState::Limit`, `Woke`, odpowiedzi Claude |
| `src-tauri/src/flow/limits.rs` (nowy) | zużycie kont, z których korzysta przebieg |
| `src-tauri/src/flow/brief.rs` (nowy) | opis dla następcy składany przez Deska |
| `src-tauri/src/flow/runner.rs` | `pending`, podjęcie po restarcie, plan godzin |
| `src-tauri/src/flow/plans.rs` (nowy) | kiedy przypada start |
| `src-tauri/src/lock.rs`, `lib.rs`, `coffee.rs` | `Permit`, `Coffee::hold` |
| `src/routes/flow/*`, `packages/protocol`, `api.ts` | karta, zasady, schemat |

---

### Task 1: Zmiennicy, próg i godzina w definicji

**Files:** Modify `flow/def.rs`, `flow/tools.rs`, `flow/runner.rs` (`Host::accounts`), `flow/host.rs`

**Interfaces — Produces:**

```rust
pub struct Seat { pub agent: String, pub model: Option<String>, pub effort: Option<String>, pub account: Option<String> }
impl Seat { pub fn key(&self) -> String }            // "claude/firma2", domyślne konto: "claude/"
// Role:       pub relay: Vec<Seat>                  // pomijane w JSON, gdy puste
impl Role { pub fn seats(&self) -> Vec<Seat>; pub fn at(&self, seat: usize) -> Role }
// Definition: pub limit_at: u8                      // domyślnie 90, pomijane w JSON, gdy 90
//             pub start_at: Option<StartAt>
pub struct StartAt { pub at: String, pub daily: bool }
pub struct AccountName { pub agent: String, pub id: String, pub name: String, pub is_default: bool }
// Host:       fn accounts(&self) -> Vec<AccountName>;
```

- [ ] **Step 1: Testy** w `def.rs`:
  - `relief_accounts_come_in_order`: `relay: [{"account":"firma2"},{"agent":"codex"}]` przy `agent: claude` daje `seats()` o kluczach `["claude/", "claude/firma2", "codex/"]`, `at(2).agent == "codex"`, a `at(1)` zachowuje `task` i `copy`.
  - `an_old_definition_keeps_its_hash`: skrót `bugs()` równa się wartości wpisanej na sztywno przed zmianą kodu.
  - `a_start_hour_is_read`: `startAt: {"at":"23:00","daily":true}` i sam tekst `"23:00"` (wtedy `daily == false`).
  - w `mistakes_are_explained_in_plain_sentences`: dwa razy to samo konto → „Sesja „Szuka”: to samo konto jest w kolejce dwa razy.”; `limitAt: 0` i `100` → „Pole „limitAt” musi być liczbą od 1 do 97.”; `startAt: "25:00"` → „Godzina startu „25:00” jest nieprawidłowa. Podaj ją jako GG:MM.”; `limitSwitch` i `accounts` → „Pole „accounts” zastąpiło pole „relay”. Zobacz workflow_guide.”
- [ ] **Step 2: Testy** w `tools.rs`: `an_unknown_account_is_named_at_once` (błąd wymienia konta tego agenta), `the_guide_names_the_accounts` (id i nazwa, bez adresów e-mail: nazwa z „@” jest pomijana), `the_default_account_named_twice_is_refused` (`null` i id konta domyślnego to jedno konto).
- [ ] **Step 3:** `cargo test --lib flow::` → nowe testy nie przechodzą.
- [ ] **Step 4:** Kod. `relay` ma najwyżej 7 wpisów, brak `agent` znaczy: ten sam agent. Przewodnik dostaje rozdział „Zmiana konta przy limicie”, opis `startAt`, a z „Czego Desk jeszcze nie umie” znikają konto i godzina.
- [ ] **Step 5:** `cargo test --lib flow::` → wszystko przechodzi. Commit `feat(workflow): zmiennicy, próg limitu i godzina startu w definicji`.

### Task 2: Silnik zmienia konta i śpi

**Files:** Create `flow/run/seats.rs`, `flow/run/night.rs`; Modify `flow/run.rs`, `flow/run/tests.rs` (`Sim`), `flow/run/chaos.rs`, `flow/prompt.rs`, `flow/tools.rs`

**Interfaces — Consumes:** `Role::seats/at`, `Seat::key`, `Definition::limit_at`. **Produces:**

```rust
pub struct Limit { pub used: f64, pub resets_ms: i64 }
// TurnState: Limit (tura urwana przez limit), Woke (agent sam ruszył po odnowieniu)
// Phase:     Handing (sesja pisze dla następcy albo Desk zbiera to za nią)
// Report:    pub handoff: Option<String>
// Event:     Limits(BTreeMap<String, Limit>), Briefed { role: String, text: String }
// Effect:    Brief { role: String, slug: String, dir: String }
// Job:       pub brief: Option<String>
// RoleRun:   pub seat: usize, pub parked: BTreeMap<usize, String>, pub wake_ms: Option<i64>
// Run:       pub accounts: BTreeMap<String, AccountRun>   // used, resets_ms, out_until_ms
impl Run { pub fn slugs(&self) -> Vec<String> }            // także odłożone sesje
pub fn handoff(run: &Run, role: &Role) -> String           // prompt.rs: prośba o opis dla następcy
```

Reguła wyboru (jedno miejsce, wołane z `give`): bieżące konto, jeśli ma zapas; potem następne po kolei, w kółko, które ma zapas; potem pierwsze poniżej 97%, od bieżącego; inaczej sen do najbliższego odnowienia. Konto po błędzie limitu bez znanej godziny wraca po 30 min.

- [ ] **Step 1: Testy** w `night.rs` (na `Sim`, z `relay` do dwóch kont):
  - `over_the_threshold_the_next_account_finishes_the_case`: 91% w trakcie tury → nic; koniec tury bez wyniku → sesja dostaje prośbę o opis; `handoff: "Został test"` → otwarta sesja na drugim koncie, jej polecenie zawiera zadanie i „Został test”, kopia ta sama, żaden commit ani `aside`.
  - `a_case_handed_in_needs_no_successor`: 91% i oddany wynik → sprawa idzie dalej, dopiero następną bierze drugie konto.
  - `at_97_percent_nobody_waits_for_the_end_of_the_turn`: `Interrupt`, potem prośba; brak opisu przez 5 min → `Brief`.
  - `a_limit_error_hands_over_what_desk_knows`: `TurnState::Limit` → `Interrupt` i `Brief`, bez wklejania czegokolwiek do tej sesji.
  - `accounts_go_round`: A → B → (po odnowieniu A, limit B) → A, w tej samej sesji co na początku.
  - `with_every_account_used_up_the_run_sleeps_and_wakes`: `wake_ms` = najbliższe odnowienie, jeden wpis „śpi” w Busie, brak pytań i powiadomień; po tej chwili praca rusza bez kliknięcia, sprawa ta sama.
  - `without_relief_the_same_session_goes_on_after_the_reset`.
  - `a_sleeping_session_leaves_room_for_the_others`: przy `maxSessions: 1` inna sesja z innym agentem pracuje.
  - `an_account_that_cannot_open_is_skipped`: trzy nieudane otwarcia albo 5 min bez gotowości → następne konto i wpis z powodem; bez zmiennika → pytanie jak w etapie 1.
  - `a_parked_session_that_wakes_up_is_stopped`: `Woke` w odłożonej → `Interrupt`; praca właściciela w niej (`Working`) → nic.
  - `a_new_version_with_other_accounts_starts_from_the_first`.
  - `the_end_hour_comes_while_asleep`: niedokończone zmiany trafiają na osobną gałąź, przebieg kończy się.
- [ ] **Step 2:** `cargo test --lib flow::run` → nowe nie przechodzą.
- [ ] **Step 3:** Kod w `seats.rs` (`impl Run`): `room`, `next_seat -> Result<usize, i64>`, `sit`, `relieve`, `hand_over`, `skip_seat`. Zmiana konta to zawsze: sprawa wraca do kolejki z `brief`, a `give` sadza następnego.
- [ ] **Step 4:** `chaos.rs`: losowe `Limits`, `Limit`, `Briefed` i `relay` w dwóch z definicji; dodatkowy niezmiennik: nikt nie pracuje na koncie z `out_until_ms` w przyszłości, a śpiąca sprawa ma `wake_ms`.
- [ ] **Step 5:** `FLOW_SEEDS=5000 cargo test --lib flow::run` → przechodzi. Commit `feat(workflow): przy limicie pracę kończy następne konto, a bez wolnego konta workflow śpi`.

### Task 3: Prawdziwe limity i koniec rozmowy

**Files:** Create `mirror/tail.rs`, `flow/limits.rs`, `flow/brief.rs`; Modify `mirror/turn.rs`, `flow/runner.rs`, `flow/host.rs`

**Interfaces — Produces:**

```rust
pub(crate) struct Tail { pub prompt: String, pub answer: String, pub limit: bool }
pub(crate) fn read(path: &Path) -> Option<Tail>            // ostatnie 512 KB pliku Claude
impl Watch { pub fn take_answer(&mut self) -> Option<String>; pub fn heard(&self, text: &str) -> Option<bool> }
// Host: fn limits(&self, run: &Run) -> BTreeMap<String, Limit>;
//       fn brief(&self, slug: &str, dir: &str) -> String;
pub fn worst(windows: &[Window], now_s: u64) -> Option<Limit>   // limits.rs
```

- [ ] **Step 1: Testy**
  - `tail.rs`, na wpisach o kształcie z prawdziwych plików: `error: "rate_limit"` + `isApiErrorMessage` na końcu → `limit`; po następnym poleceniu już nie; wpisy `isSidechain` i wyniki narzędzi nie są ani poleceniem, ani odpowiedzią; ucięta pierwsza linia nie szkodzi.
  - `turn.rs`: `claude_out_of_its_limit_is_told_from_the_conversation`, `codex_out_of_its_limit…` (`task_complete` z `codex_error_info: "usage_limit_exceeded"`), `words_about_a_limit_are_not_a_limit` (agent pisze „usage limit reached” w odpowiedzi → `Idle`), `claude_going_on_by_itself_is_noticed` (`quota_auto_resume_fired` → `Woke`).
  - `limits.rs`: `worst` bierze okno z największym zużyciem, okna po odnowieniu pomija; odczyt konta Claude pochodzi tylko z sesji na tym koncie (dwa pliki `.status`, dwa konta).
  - `brief.rs`: opis ma `git status --short`, `git diff --stat` i ostatnią odpowiedź, najwyżej 8000 znaków, wszystko w ogrodzeniu danych.
  - `runner.rs`: limity są czytane najwyżej raz na minutę na przebieg.
- [ ] **Step 2:** Uruchom, zobacz porażkę. **Step 3:** Kod. Claude: plik z `HookState::transcript`, czytany po zmianie rozmiaru, najwyżej co 4 s. Gemini: tylko tekst błędu z ekranu, gdy tura stoi.
- [ ] **Step 4:** Sprawdź w programie Claude (`strings` na jego pliku), co robi samowznawianie po limicie i czy Escape je kasuje; wynik do dziennika.
- [ ] **Step 5:** `cargo test --lib flow:: mirror::` → przechodzi. Commit `feat(workflow): limity kont czytane z ich własnych sesji`.

### Task 4: Restart Deska i Maca

**Files:** Modify `flow/run.rs`, `flow/runner.rs`, `flow/host.rs`, `flow/prompt.rs`, `flow/copies.rs`; Test `flow/run/night.rs`, `flow/runner.rs`

**Interfaces — Produces:**

```rust
// Run: pub pending: VecDeque<Effect>, pub doing: bool, pub cut: BTreeSet<String>, pub boot: String
//      zapisywane też: report, results, watch.reminders, saving, unsaved, earlier
impl Run { pub fn reattach(&mut self, boot: &str, now: i64) }
pub fn writes_results(run: &Run, role: &Role) -> bool      // gemini albo sesja z `cut`
// Host: fn boot(&self) -> String; fn heard(&self, slug: &str, text: &str) -> Option<bool>;
```

`Flows.queue` znika: skutki leżą w `run.pending`, schodzą w jednym zapisie z tym, co z nich wynikło, a `doing` zapisuje się tuż przed otwarciem sesji i wklejeniem.

- [ ] **Step 1: Testy** w `runner.rs` (nowy `Flows` na tym samym folderze = restart), zamiast `a_run_active_at_startup_is_stopped_with_a_reason`:
  - `a_restart_in_every_state_loses_and_repeats_nothing`: pełny przebieg z `a_full_run_on_a_fake_host…` z restartem po każdym pojedynczym zdarzeniu; te same liczby otwartych sesji, wklejeń, commitów i ten sam koniec.
  - `a_prompt_already_heard_is_not_pasted_again` / `a_prompt_not_heard_is_pasted_once` (przerwane w trakcie wklejania, `heard` = true / false).
  - `a_result_lost_while_desk_was_closed_is_asked_for`: po restarcie tura skończona bez wyniku → jedna prośba z blokiem `workflow_report`, a odpowiedź z blokiem posuwa sprawę.
  - `a_session_gone_during_the_restart_gets_a_successor_prompt`.
  - `after_a_restart_of_the_mac_the_run_waits_for_the_owner`: inny `boot` → `Paused`, powód „Mac został uruchomiony ponownie. Kliknij „Wznów”, a workflow ruszy dalej.”, żadnego otwarcia; po `Resume` rusza.
  - `the_end_hour_that_passed_while_desk_was_closed_ends_the_run`.
  - `a_run_file_from_before_still_loads`: JSON przebiegu z etapu 1 bez nowych pól.
  - `copies.rs`: `a_commit_asked_for_twice_is_one_commit` (drugie wywołanie zwraca ten sam numer).
- [ ] **Step 2:** Porażka. **Step 3:** Kod. `boot`: macOS `kern.bootsessionuuid`, Linux `/proc/sys/kernel/random/boot_id`, Windows pusty tekst. **Step 4:** `chaos.rs`: w losowej chwili przebieg przechodzi przez JSON i `reattach`.
- [ ] **Step 5:** `FLOW_SEEDS=5000 cargo test --lib flow::` → przechodzi. Commit `feat(workflow): po restarcie Deska praca idzie dalej od tego samego miejsca`.

### Task 5: Zablokowany Desk nie zatrzymuje pracy

**Files:** Modify `lock.rs`, `lib.rs` (`open_session_selected`, `start_terminal`), `flow/host.rs`, `flow/runner.rs`, `flow/run.rs`

**Interfaces — Produces:** `pub enum Permit { Unlocked, OwnersRun }` z `pub fn check(self, lock: &Lock) -> Result<(), String>`; `open_session_selected(…, permit: Permit)`. `OwnersRun` podaje wyłącznie `DeskHost::open`.

- [ ] **Step 1: Testy:** `lock.rs`: `only_an_owners_run_passes_a_locked_desk`. `runner.rs`: `a_locked_desk_does_not_stop_a_run` (pełny przebieg przy `locked = true`, bez wpisu o czekaniu) w miejsce pięciu testów czekania na odblokowanie; `a_run_stopped_…_opens_nothing_later` zostaje. `lib.rs`: test przeglądający źródła: `Permit::OwnersRun` występuje poza testami tylko w `flow/host.rs`.
- [ ] **Step 2:** Porażka. **Step 3:** Kod: znikają `LOCKED`, `Event::Locked`, `told_locked`, `Host::locked`; komendy właściciela (`act`, `flow_run`, `flow_edit`) dalej wymagają odblokowanego Deska.
- [ ] **Step 4:** `cargo test --lib` → przechodzi. Commit `feat(workflow): zablokowany Desk nie zatrzymuje workflow`.

### Task 6: Mac nie zasypia w trakcie

**Files:** Modify `coffee.rs`, `flow/runner.rs`, `flow/host.rs`, `flow/store.rs`

**Interfaces — Produces:** `Coffee::hold(&self, on: bool)` niezależne od poziomu właściciela, `Status.held: bool`, `pub fn on_battery() -> Option<u8>`; `Host::keep_awake(&self, on: bool)`; `Flows::needs_mac(&self) -> bool`.

- [ ] **Step 1: Testy:** `coffee.rs`: `holding_awake_leaves_the_owners_setting_alone` (włącz, wyłącz `hold` przy `Off` i przy `Awake`; polecenie `hold` na macOS to `caffeinate -ims`, ekran może zgasnąć), `the_guard_also_ends_a_hold`. `runner.rs`: `the_mac_stays_awake_only_while_there_is_work`: tak przy `Running`, także we śnie na limit; nie przy `Paused`, `Waiting` i po końcu; jedno wywołanie na zmianę. `store.rs`: na baterii ostrzeżenie „Mac działa na baterii ({n}%). Przy 15% Desk pozwoli mu zasnąć i workflow stanie. Podłącz zasilanie i nie zamykaj klapy.”
- [ ] **Step 2:** Porażka. **Step 3:** Kod. **Step 4:** `cargo test --lib coffee:: flow::` → przechodzi. Commit `feat(workflow): Mac nie zasypia, dopóki workflow ma pracę`.

### Task 7: Start o godzinie

**Files:** Create `flow/plans.rs`; Modify `flow/runner.rs`, `flow/store.rs`, `flow/host.rs`, `lib.rs`, `build.rs`

**Interfaces — Produces:**

```rust
pub struct Plan { pub project: PathBuf, pub id: String, pub hash: String, pub at: String, pub daily: bool, pub next_ms: i64 }
pub fn next(at: &str, after_ms: i64) -> Option<i64>
pub enum Due { No, Now, Missed }
pub fn due(plan: &Plan, now_ms: i64) -> Due                 // Missed: ponad godzinę po czasie
// Flows: pub fn plan(&self, project, id, hash, at, daily) -> Result<(), String>; pub fn unplan(&self, project, id)
// FlowView.plan: Option<PlanView { at, daily, next_ms, stale }>
// komendy: flow_plan(project, id, hash, at, daily), flow_unplan(project, id)
```

- [ ] **Step 1: Testy:** `plans.rs`: następna 23:00 dziś i jutro, dzień zmiany czasu; `due` w chwili, 59 min i 61 min po. `runner.rs`: `a_planned_start_runs_once`, `a_daily_start_comes_back_the_next_day`, `a_changed_workflow_does_not_start_by_itself` (powiadomienie, `stale`), `a_missed_start_says_why` („Nie ruszył o 23:00, bo Mac spał albo Desk był zamknięty.”), `a_planned_start_waits_for_the_run_before_it` (już działa → wpis, następny termin), `a_planned_start_works_under_a_locked_desk`, `the_mac_stays_awake_before_a_planned_start` (najwyżej 12 h wcześniej), `plans_survive_a_restart`.
- [ ] **Step 2:** Porażka. **Step 3:** Kod: `plans.json` obok `cards.json`. **Step 4:** `cargo test --lib flow::` → przechodzi. Commit `feat(workflow): start o wybranej godzinie, raz albo codziennie`.

### Task 8: Karta, zasady i schemat

**Files:** Modify `packages/protocol/src/index.ts`, `src/lib/api.ts`, `src/routes/flow/{FlowCard,FlowRules,FlowDiagram,FlowScreen,FlowPanel}.tsx`, `flowModel.ts`, `i18n/flow.ts`, style; Test obok nich

**Interfaces — Consumes:** pola `Run`, `RoleRun`, `FlowView.plan`. **Produces:** `limitText(run, role)`, `relayText(def, tr)`, `api.flowPlan`, `api.flowUnplan`.

Wygląd według zatwierdzonej makiety (`88Zi2kzq7nadAx2U7KJhTn`): „Dziś o 23:00” obok „Uruchom teraz” i pasek limitu na karcie sesji.

- [ ] **Step 1: Testy:**
  - zasada „Limit konta”: ze zmiennikami „Przy 90% pracę kończy następne konto: firma2, Codex, i tak w kółko”; bez nich „Czeka na odnowienie i sam rusza dalej”.
  - `roleStatus`: `handing` → „Przekazuje pracę”; `wakeMs` → „Czeka na limit”; `runTitle` przy samych śpiących → „Śpi do 3:10”.
  - karta: „O godzinie…” otwiera pole godziny i „codziennie”; `startAt` z definicji wypełnia je i daje przycisk „Uruchom dziś o 23:00” / „Uruchamiaj codziennie o 23:00”; ustawiony plan pokazuje godzinę i „Anuluj”; `stale` prosi o ponowne potwierdzenie.
  - schemat: pasek ma `role="meter"`, nazwę konta i procent; bez odczytu paska nie ma.
  - przegląd tekstów: każdy nowy napis ma tłumaczenie.
- [ ] **Step 2:** Porażka. **Step 3:** Kod. **Step 4:** `pnpm typecheck`, testy `routes/flow`, `pnpm build` → 0. **Step 5:** Zdjęcia karty i ekranu w jasnym i ciemnym motywie, porównane z makietą. Commit `feat(workflow): karta mówi o limicie i godzinie startu`.

### Task 9: Próba na prawdziwych agentach i zapis

- [ ] **Step 1:** Próbny Desk Dev z osobnym folderem danych i jednorazowe repo, jak w etapie 1. Przebiegi:
  - Codex z wyczerpanym limitem → Claude kończy sprawę (prawdziwy błąd limitu),
  - Claude z `limitAt: 1` → prawdziwy opis dla następcy i zmiana agenta,
  - zabicie Deska w trakcie tury i ponowny start → praca idzie dalej, wynik oddany blokiem,
  - ten sam przebieg z zablokowanym Deskiem,
  - start za dwie minuty.
- [ ] **Step 2:** Błędy z próby: test, który je odtwarza, potem poprawka.
- [ ] **Step 3:** `cargo test --lib`, clippy, `pnpm test`, `pnpm typecheck`, `pnpm build`; porównanie z listą znanych porażek z etapu 1 (16 w JS).
- [ ] **Step 4:** Punkty 150–154 w projekcie odhaczone z dowodem, stan w linii 3, sprzątnięte repo, kopie i sesje próbne. Commit `docs(workflow): etap 2 sprawdzony`.
- [ ] **Step 5:** Przegląd całości przez Gemini albo Astrę, jedna tura poprawek.
