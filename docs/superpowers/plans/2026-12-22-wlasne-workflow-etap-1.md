# Własne workflow, etap 1: plan budowy

> **Dla wykonawcy:** wymagany skill `superpowers:executing-plans` (praca w tej samej sesji, zadanie po zadaniu, z `superpowers:test-driven-development`). Kroki mają pola `- [ ]`.

**Cel:** właściciel opisuje workflow słowami w sesji projektu, widzi kartę ze schematem i zasadami, uruchamia ją kliknięciem i patrzy na żywo, jak prawdziwe sesje przekazują sobie pracę.

**Architektura:** nowy moduł Rust `flow`. Sercem jest czysta maszyna stanów (`Run::on(Event, now) -> Vec<Effect>`), bez zegara, plików i tmuxa. Wątek `runner` co 2 s podaje jej stan sesji i wykonuje efekty przez trait `Host`. Agent rozmawia z nią trzema narzędziami Desk MCP, a ekran przez komendy `flow_*` i zdarzenia `flow://…`. Stary `orchestrator.rs` zostaje nietknięty do etapu 3; bierzemy z niego tylko funkcje kopii kodu.

**Technologia:** Rust (Tauri 2, serde, sha2, chrono), React 19, TanStack Query, vitest. Bez nowych zależności.

**Projekt:** `docs/superpowers/specs/2026-12-22-wlasne-workflow-design.md`

## Zasady dla każdego zadania

- Uruchamia wyłącznie kliknięcie właściciela, dla wersji pokazanej na karcie (skrót treści).
- Nazwy klocków (`rola`, `lider`, `dla każdego`…) nie pojawiają się w interfejsie ani w komunikatach dla właściciela.
- Bez gotowych workflow i szablonów, także w pustym stanie ekranu.
- Domyślnie: koniec pętli po 2 rundach bez nowych pozycji albo po 8 godzinach; najwyżej 3 sesje pracujące naraz; `odloz`; `czeka-na-wlasciciela`.
- Bez push, wydań i zmian w `main`.
- Treść od innego agenta jest w prompcie oznaczona jako dane (`boundary_tag`, `scrub_tag`).
- Każde zatrzymanie ma powód widoczny na ekranie.
- Teksty dla właściciela po polsku, z angielskim odpowiednikiem (`tr!` w Rust, `i18n` na froncie).
- Wygląd z prototypu: neutralne szarości, jeden akcent, kolor tylko dla statusu, logo producenta przy agencie.
- Czego etap 1 nie umie (zmiana konta przy limicie, dla każdego, lider, scalanie, start o godzinie), tego karta nie obiecuje, a `workflow_draft` odrzuca zwykłym zdaniem.

## Na co uważać (każdy punkt ma test w swoim zadaniu)

1. Sesja kończy turę bez raportu, raportuje dwa razy albo raportuje sprawę już odłożoną: praca idzie dalej dokładnie raz (zadanie 3).
2. Właściciel pisze w sesji roli, gdy Desk chce wkleić swoje: Desk czeka na koniec tej tury (zadanie 3).
3. Właściciel zamyka sesję roli w trakcie: Desk otwiera ją raz na nowo z tą samą sprawą, a przy drugim razie pyta (zadanie 3).
4. Plik workflow zmienił się między pokazaniem karty a kliknięciem: Desk odmawia i mówi dlaczego (zadanie 4).
5. Projekt bez gita albo z niezapisanymi zmianami: workflow działa, a karta mówi, czego nie będzie w kopii (zadania 4 i 6).

## Pliki

| Plik | Odpowiada za |
|---|---|
| `apps/desktop/src-tauri/src/flow/mod.rs` | typy wspólne, komendy Tauri, start modułu |
| `…/flow/def.rs` | definicja, sprawdzanie, skrót, tekst `workflow_guide` |
| `…/flow/run.rs` | maszyna stanów przebiegu |
| `…/flow/prompt.rs` | treść wklejana sesji |
| `…/flow/store.rs` | pliki definicji, rejestr kart, zapis przebiegów |
| `…/flow/runner.rs` | `Host`, wątek, wykonywanie efektów |
| `…/flow/host.rs` | `Host` na prawdziwym Desku |
| `…/flow/tools.rs` | trzy narzędzia MCP |
| `…/mirror/turn.rs` | czy sesja pracuje, czeka czy skończyła turę |
| `packages/protocol/src/index.ts` | typy `Flow*` |
| `apps/desktop/src/lib/flowFixture.ts` | dane dla podglądu w przeglądarce |
| `apps/desktop/src/routes/flow/flowModel.ts` | układ schematu, zasady karty, teksty stanów |
| `…/routes/flow/FlowDiagram.tsx`, `FlowPanel.tsx`, `FlowBus.tsx`, `FlowScreen.tsx`, `FlowCard.tsx` | schemat, panel sesji, Bus, ekran, karta w rozmowie |
| `apps/desktop/src/styles/flow.css` | style na zmiennych prototypu |

---

### Zadanie 1: Definicja workflow

**Pliki:** utwórz `flow/def.rs`, `flow/mod.rs`; zmień `lib.rs` (`mod flow;`).

**Daje:**

```rust
pub struct Definition { pub version: u32, pub id: String, pub name: String, pub goal: String, pub start: Vec<String>,
  pub roles: Vec<Role>, pub links: Vec<Link>, pub end: End, pub stuck: Stuck, pub main: MainRule,
  pub max_sessions: u8, pub max_tries: u8, pub assumptions: Vec<String> }
pub struct Role { pub id: String, pub name: String, pub agent: String, pub model: Option<String>, pub effort: Option<String>,
  pub account: Option<String>, pub task: String, pub access: Access, pub copy: String }
pub struct Link { pub from: String, pub to: String, pub on: String, pub label: String, pub split: bool }
pub struct End { pub at: Option<String>, pub hours: Option<f64>, pub rounds: Option<u32>, pub empty_rounds: Option<u32> }
pub enum Access { Czyta, Zmienia }                       // "czyta" | "zmienia"
pub enum Stuck { Odloz, Zapytaj, Zdecyduj }
pub enum MainRule { CzekaNaWlasciciela }                  // "czeka-na-wlasciciela"
pub fn parse(v: &serde_json::Value) -> Result<Definition, Vec<String>>;   // wszystkie błędy naraz
impl Definition { pub fn hash(&self) -> String; pub fn results(&self, role: &str) -> Vec<String>;
  pub fn loops(&self) -> bool; pub fn role(&self, id: &str) -> Option<&Role>; }
pub fn guide() -> String;
```

JSON w camelCase. Domyślne: `version` 1, `copy` `"wspolna"`, `access` `"czyta"`, `on` `"ok"`, `maxSessions` 3 (1–8), `maxTries` 3 (1–10), `id` ze skrótu nazwy, `start` z ról bez wejść (a gdy takich nie ma, pierwsza rola). `hash` to SHA-256 kanonicznego JSON-a po uzupełnieniu domyślnych. `results` zwraca różne `on` z wyjść roli, a bez wyjść `["ok"]`. Pętla: jest połączenie, które wraca do roli osiągalnej wcześniej. Pętla bez `end` dostaje `emptyRounds: 2, hours: 8`.

- [ ] **1. Testy** w `def.rs`: `defaults_are_filled` (sprawdza wszystkie domyślne powyżej), `a_loop_without_an_end_gets_two_empty_rounds_or_eight_hours`, `a_chain_without_a_loop_gets_no_end`, `hash_changes_with_the_task_and_not_with_key_order`, `results_come_from_the_links`, oraz `mistakes_are_explained_in_plain_sentences` z dokładnymi zdaniami:

```rust
("agent: \"cursor\"", "Sesja „Szuka”: agent „cursor” nie może brać udziału. Wybierz claude, codex albo gemini."),
("link do nieistniejącej", "Połączenie z „szuka” prowadzi do „naprawa”, a takiej sesji nie ma. Są: szuka, naprawia."),
("nieznane pole forEach", "Pole „forEach” nie jest znane w tym miejscu. Zobacz workflow_guide."),
("limitSwitch", "Desk nie umie jeszcze zmieniać konta przy limicie. Ułóż workflow bez tego i powiedz o tym właścicielowi."),
("main: scal-po-sprawdzeniu", "Desk nie umie jeszcze sam scalać do main. Zmiany poczekają na właściciela."),
("brak task", "Sesja „Szuka” nie ma opisu zadania (task)."),
("end.at 25:00", "Godzina końca „25:00” jest nieprawidłowa. Podaj ją jako GG:MM."),
```

Limity: 1–24 role, 200 połączeń, `task` do 8000 znaków, plik do 128 KiB, identyfikatory przez `orchestrator::safe_id`.
- [ ] **2. Uruchom** `cargo test --lib flow::def` → nie kompiluje się / FAIL.
- [ ] **3. Napisz** `parse`, `hash`, `results`, `loops`, `guide`. Nieznane pola zbieraj po kluczach obiektu, bo `deny_unknown_fields` przerywa na pierwszym. `guide()` opisuje format, przykład JSON, zasady dopytywania (pytaj tylko o to, czego nie da się rozsądnie założyć; założenia wpisz w `assumptions`) i listę rzeczy, których Desk jeszcze nie umie. Test `the_guide_example_is_a_valid_definition` parsuje przykład z tekstu.
- [ ] **4. Uruchom** → PASS. **5. Commit** `feat(workflow): definicja własnego workflow i jej sprawdzanie`.

### Zadanie 2: Przebieg, rundy i koniec

**Pliki:** utwórz `flow/run.rs`, `flow/prompt.rs`.

**Daje:**

```rust
pub struct Run { pub id: String, pub flow_id: String, pub name: String, pub project: String, pub hash: String, pub def: Definition,
  pub state: RunState, pub reason: String, pub started_ms: i64, pub ended_ms: Option<i64>, pub end_at_ms: Option<i64>,
  pub round: u32, pub empty_rounds: u32, pub roles: BTreeMap<String, RoleRun>, pub jobs: Vec<Job>, pub items: Vec<Item>,
  pub copies: BTreeMap<String, CopyRun>, pub bus: Vec<BusMsg>, pub questions: Vec<Question>, pub seq: u64, pub git: bool }
pub enum RunState { Running, Paused, Waiting, Done, Stopped }
pub enum Phase { Idle, Opening, Sending, Working, Approval }
pub enum TurnState { Starting, Idle, Working, Approval, Gone }
pub struct Turn { pub state: TurnState, pub mark: u64 }    // mark zmienia się przy każdej oznace życia
pub struct Report { pub result: String, pub summary: String, pub items: Option<Vec<ReportItem>>, pub question: Option<Ask> }
pub enum Event { Tick(BTreeMap<String, Turn>), Opened { role, slug, dir, branch }, OpenFailed { role, error }, Sent { role }, SendFailed { role, error },
  Reported { role, report: Report }, Saved { job: u32, copy: String, commit: Option<String> }, SaveFailed { job: u32, copy: String, error: String },
  Answer { question: u32, text: String }, Say { role: Option<String>, text: String }, Pause, Resume, Stop, Apply(Box<Definition>) }
pub enum Effect { Open { role: String }, Send { role: String, slug: String, text: String }, Commit { job: u32, copy: String, message: String },
  SetAside { job: u32, copy: String, branch: String, message: String }, Notify { title: String, body: String } }
impl Run { pub fn new(id, project, def, hash, now_ms, end_at_ms, git) -> Run; pub fn on(&mut self, ev: Event, now_ms: i64) -> Vec<Effect>;
  pub fn role_of(&self, slug: &str) -> Option<&str>; pub fn active(&self) -> bool; }
// prompt.rs
pub fn job_prompt(run: &Run, role: &Role, job: &Job) -> String;
pub fn reminder(run: &Run, role: &Role) -> String;
```

Zasady, których nie widać z typów:
- **Sprawa** (`Job`) krąży między rolami. Runda zaczyna się od jednej sprawy dla każdej roli startowej. Gdy rola startowa odda `items`, każda **nowa** pozycja staje się osobną sprawą dla następnej roli; już znane (tytuł po znormalizowaniu) są pomijane z wpisem w Busie. Inne role przekazują sprawę dalej.
- Sprawa kończy się, gdy jej wynik nie ma połączenia albo prowadzi do roli startowej. Runda kończy się, gdy skończyły się wszystkie jej sprawy. Następna rusza tylko wtedy, gdy w tej rundzie jakaś sprawa wróciła do roli startowej albo rola startowa nie znalazła nic nowego, a workflow ma pętlę.
- Runda jest pusta, gdy nie przyniosła nowej pozycji; w przebiegu, w którym nikt nigdy nie podał pozycji, gdy nie powstał żaden commit.
- `split: true`: sprawy z tego wyniku dzielą się między cele po równo (najkrótsza kolejka). Bez tego każdy cel dostaje swoją.
- Kopia: sprawa zajmuje ją od wejścia do roli `zmienia` do zapisania zmian. W tym czasie inna sprawa nie wchodzi do żadnej roli tej kopii. Na jednej kopii pracuje naraz jedna sesja.
- Koniec po `rounds` i `emptyRounds` sprawdzany przy zamknięciu rundy. Godzina (`end_at_ms`, wcześniejsza z `at` i `hours`): nic nowego nie rusza, trwające tury mają 10 minut na dokończenie, potem stan `Done`.

- [ ] **1. Testy** w `run.rs` na pomocniku `Sim` (udawany zegar, sam odpowiada na efekty; `sim.report("szuka", "ok", &["A","B"])`): `three_roles_and_two_loops_run_two_rounds` (szuka → naprawia → sprawdza, `nie-przeszlo` wraca do naprawia, `ok` wraca do szuka; sprawdza liczbę rund, kolejność promptów i dwa commity z tytułami pozycji), `items_go_one_at_a_time_through_a_shared_copy`, `known_items_are_not_handed_on_again`, `ends_after_the_given_rounds`, `ends_after_two_rounds_without_new_items`, `ends_at_the_hour_and_lets_the_open_turn_finish`, `a_chain_ends_after_one_pass`, `at_most_max_sessions_work_at_once`, `split_shares_the_work_and_plain_links_copy_it`.
  W `prompt.rs`: `text_from_another_agent_is_marked_as_data` (znacznik w treści jest usuwany), `the_prompt_names_the_allowed_results`.
- [ ] **2. Uruchom** `cargo test --lib flow::` → FAIL. **3. Napisz** maszynę i prompty. **4. Uruchom** → PASS.
- [ ] **5. Commit** `feat(workflow): przebieg z rundami, sprawami i trzema warunkami końca`.

### Zadanie 3: Gdy coś pójdzie inaczej

**Pliki:** zmień `flow/run.rs`, `flow/prompt.rs`.

Zasady: raport bez trwającej sprawy zwraca błąd `Ta sesja nie ma teraz sprawy do oddania.` Praca idzie dalej dopiero, gdy tura się skończyła (`Idle`). Zablokowana sprawa to: pytanie w raporcie, brak raportu po 2 przypomnieniach, 15 minut bez zmiany `mark`, 3 nieudane próby otwarcia lub wklejenia z rzędu, `maxTries` powrotów tym samym połączeniem, druga utrata sesji. `odloz`: pytanie do Busa, zmiany sprawy na gałąź `wf/<przebieg>/odlozone-<n>` (`SetAside`), kopia wolna, reszta idzie dalej. `zapytaj`: to samo i `Notify`. `zdecyduj`: raz na sprawę Desk odpowiada `Zdecyduj sam: wybierz bezpieczniejsze wyjście i opisz je w podsumowaniu.`, potem `odloz`. Gdy zostały same odłożone sprawy roli startowej, stan `Waiting` z powodem, bez nowej rundy.

- [ ] **1. Testy:** `a_turn_without_a_report_is_reminded_twice_then_asked_about`, `a_second_report_changes_nothing`, `a_late_report_for_a_set_aside_case_is_refused`, `waits_for_the_owners_turn_before_pasting`, `a_closed_session_is_reopened_once_with_the_same_case`, `a_question_sets_the_case_aside_and_the_rest_goes_on`, `an_answer_brings_the_case_back_with_the_branch_name`, `decide_answers_once_by_itself`, `fifteen_quiet_minutes_count_as_stuck`, `the_inner_loop_stops_after_max_tries`, `a_stuck_start_waits_instead_of_spinning`, `pause_lets_turns_finish_and_starts_nothing`, `stop_keeps_the_sessions_and_says_why`, `owner_text_goes_to_an_open_session_or_waits_for_the_next_prompt`, `apply_changes_the_next_step_only`.
- [ ] **2.** FAIL → **3.** kod → **4.** `cargo test --lib flow::` PASS → **5. Commit** `feat(workflow): blokady, pytania, pauza i pisanie do sesji`.

### Zadanie 4: Zapis i wątek

**Pliki:** utwórz `flow/store.rs`, `flow/runner.rs`.

**Daje:**

```rust
// store.rs
pub struct Store { /* katalog Deska /flows */ }
pub struct FlowView { pub project: String, pub project_name: String, pub def: Option<Definition>, pub id: String, pub hash: String,
  pub author: Option<String>, pub updated_ms: i64, pub warnings: Vec<String>, pub error: Option<String>, pub run: Option<String> }
impl Store { pub fn new(dir: PathBuf) -> Store; pub fn save_draft(&self, project: &Path, def: &Definition, author: &str) -> Result<FlowView, String>;
  pub fn list(&self, extra_projects: &[PathBuf]) -> Vec<FlowView>; pub fn load(&self, project: &Path, id: &str) -> Result<Definition, String>;
  pub fn save_run(&self, run: &Run) -> Result<(), String>; pub fn load_runs(&self) -> Vec<Run>; }
// runner.rs
pub trait Host: Send + Sync + 'static { fn now_ms(&self) -> i64; fn locked(&self) -> bool; fn turns(&self, slugs: &[String]) -> BTreeMap<String, Turn>;
  fn open(&self, run: &Run, role: &Role) -> Result<Opened, String>; fn send(&self, slug: &str, text: &str) -> Result<(), String>;
  fn commit(&self, dir: &Path, message: &str) -> Result<Option<String>, String>; fn set_aside(&self, dir: &Path, branch: &str, message: &str) -> Result<Option<String>, String>;
  fn drop_empty_copy(&self, run: &Run, copy: &str); fn notify(&self, title: &str, body: &str); fn changed(&self, run: &Run); }
pub struct Flows { /* Arc */ }
impl Flows { pub fn new(host, store) -> Arc<Flows>; pub fn start(&self, project: &Path, id: &str, hash: &str) -> Result<String, String>;
  pub fn tick(&self); pub fn event(&self, run: &str, ev: Event) -> Result<(), String>; pub fn report(&self, slug: &str, r: Report) -> Result<String, String>;
  pub fn runs(&self) -> Vec<Run>; }
```

Efekty wykonuje jeden wątek, poza blokadą stanu; wynik wraca jako zdarzenie. Zapis przebiegu po każdym zdarzeniu przez `tempfile` + `persist`. Trzymamy 20 ostatnich przebiegów na workflow. Zablokowany Desk: `Open` i `Send` czekają, a Bus mówi `Desk jest zablokowany, workflow czeka.` Przebieg aktywny przy starcie Deska dostaje stan `Stopped` i powód `Desk został zamknięty w trakcie pracy.`

- [ ] **1. Testy:** `a_draft_is_saved_in_the_project_and_listed`, `a_broken_file_is_listed_with_its_error`, `ids_cannot_leave_the_folder`, `a_changed_file_needs_a_new_click` (tekst: `Workflow zmienił się od czasu pokazania karty. Sprawdź nową wersję i kliknij jeszcze raz.`), `the_same_workflow_does_not_run_twice`, `a_run_active_at_startup_is_stopped_with_a_reason`, `a_locked_desk_waits`, `warns_about_unsaved_changes_and_a_project_without_git`, `a_full_run_on_a_fake_host_ends_by_itself`.
- [ ] **2.** FAIL → **3.** kod → **4.** PASS → **5. Commit** `feat(workflow): zapis definicji i przebiegów, wątek wykonujący`.

### Zadanie 5: Stan tury prawdziwej sesji

**Pliki:** utwórz `mirror/turn.rs`; zmień `mirror.rs` (`pub(crate) mod turn;`), `voice/native_dictate.rs` tylko gdy trzeba udostępnić `inspect_screen` bez funkcji `voice`.

**Daje:** `pub(crate) struct Watch` z `pub fn new(slug: String) -> Watch` i `pub fn poll(&mut self, tmux: &Tmux, state_dir: &Path) -> flow::run::Turn`; `pub(crate) fn screen_ready(agent: &str, screen: &str) -> Screen` gdzie `enum Screen { Ready, Trust, Busy }`.

Claude: stan z `read_hook_state` (`hooks::state_for`; `PreToolUse` = pracuje) i ekranu; `Stop` liczy się tylko, gdy jest nowszy niż ostatnie wklejenie. Codex i Gemini: `files::Selector` + `stream::Stream`, tak jak `follow_agent`; `TurnStart` = pracuje, `TurnEnd` = koniec. `mark` to skrót ekranu i znacznika hooka. Nowa sesja jest `Starting`, dopóki pole wpisywania nie jest gotowe.

- [ ] **1. Testy** na plikach z `tempfile` i nagranych ekranach: `claude_stop_after_a_prompt_is_idle`, `claude_permission_is_approval`, `an_old_stop_does_not_end_a_new_turn`, `codex_task_complete_is_idle`, `gemini_answer_without_tools_is_idle`, `the_trust_question_is_recognised`, `a_new_session_is_starting_until_the_prompt_shows`.
- [ ] **2.** FAIL → **3.** kod → **4.** `cargo test --lib mirror::` PASS → **5. Commit** `feat(mirror): stan tury sesji dla workflow`.

### Zadanie 6: Workflow na prawdziwym Desku

**Pliki:** utwórz `flow/host.rs`; zmień `flow/mod.rs`, `lib.rs` (setup, `invoke_handler`), `build.rs`, `permissions/autogenerated/`, `chat_mcp.rs` (udostępnij `next_instance`).

**Daje komendy:** `flow_list() -> Vec<FlowView>`, `flow_runs() -> Vec<Run>`, `flow_run(project, id, hash) -> String`, `flow_pause(run)`, `flow_resume(run)`, `flow_stop(run)`, `flow_say(run, role: Option<String>, text)`, `flow_answer(run, question: u32, text)`, `flow_apply(run, hash)`, `flow_peek(run, role) -> String` (ostatnie 14 linii), `flow_edit(project, id) -> String` (slug sesji autora albo nowej z dołączoną definicją). Każda przez `crate::unlocked`. **Zdarzenia:** `flow://run` (cały `Run`), `flow://draft` (`{project, id, name}`).

`open`: kopia przez `orchestrator::create_worktree(project, run.id, copy)`, bez gita folder projektu; wolna instancja; `open_session_selected(…, View::Term)` z modelem, wysiłkiem i kontem roli. Pytanie o zaufanie do folderu Desk potwierdza sam tylko dla swojej kopii projektu, któremu ten agent już ufa; w innym razie sprawa trafia do pytań z prośbą o otwarcie sesji. Kopia bez commitów i bez zmian znika po przebiegu.

- [ ] **1. Testy** na repo w `tempfile`: `a_copy_starts_from_head_on_its_own_branch`, `set_aside_keeps_the_work_on_a_branch_and_cleans_the_copy`, `an_empty_copy_is_removed_and_a_changed_one_stays`, `trust_is_inherited_only_from_a_trusted_project`; istniejące `acl_tests` obejmują nowe komendy.
- [ ] **2.** FAIL → **3.** kod → **4.** `cargo test --lib` PASS (cały zestaw) → **5. Commit** `feat(workflow): sesje, kopie kodu i komendy ekranu`.

### Zadanie 7: Narzędzia agenta

**Pliki:** utwórz `flow/tools.rs`; zmień `mcp.rs` (`FLOW_TOOLS: &[&str] = &["workflow_guide", "workflow_draft", "workflow_report"]`, `tool_definitions`, `call_tool_authorized`, `McpHost::flow_tool(&self, slug: &str, project: &str, tool: &str, args: &Value) -> Result<Value, String>`), `lib.rs` (`DesktopMcpHost`).

Bez pytania o zgodę i bez dziennego limitu, bo niczego nie uruchamiają; wpis w dzienniku działań zostaje. `check_hard_limits` obowiązuje. `workflow_draft {definition}` zwraca `{id, hash, card: true, rules: [...], warnings: [...], next: "Karta jest już pokazana właścicielowi. Nie uruchamiaj niczego sam; poprawki wyślij ponownie z tym samym id."}` albo błędy po jednym w wierszu. `workflow_report {result, summary, items?, question?}` odpowiada, co dalej (`Przekazane do „Naprawia”. Zakończ turę.`).

- [ ] **1. Testy** w `mcp.rs`: `workflow_tools_need_no_approval`, `a_draft_uses_the_sessions_own_project` (podany `project` jest nieznanym polem), `a_report_from_a_session_outside_a_run_is_refused`, `workflow_tools_are_listed_for_terminal_and_chat_sessions`; w `tools.rs`: `an_unknown_result_lists_the_allowed_ones` (`Wynik „done” nie pasuje. Dozwolone: ok, nie-przeszlo.`).
- [ ] **2.** FAIL → **3.** kod → **4.** `cargo test --lib` PASS → **5. Commit** `feat(mcp): narzędzia do układania i oddawania pracy w workflow`.

### Zadanie 8: Typy, API i układ schematu

**Pliki:** zmień `packages/protocol/src/index.ts`, `src/lib/api.ts`; utwórz `src/lib/flowFixture.ts`, `src/routes/flow/flowModel.ts`, `flowModel.test.ts`.

**Daje:** `FlowDef`, `FlowRole`, `FlowLink`, `FlowView`, `FlowRun`, `FlowJob`, `FlowItem`, `FlowBusMsg`, `FlowQuestion` (lustro typów Rust); `api.flowList/flowRuns/flowRun/flowPause/flowResume/flowStop/flowSay/flowAnswer/flowApply/flowPeek/flowEdit/onFlowRun/onFlowDraft`;

```ts
export function layout(def: FlowDef): { nodes: { id: string; x: number; y: number; no: number }[]; edges: { key: string; d: string; back: boolean; label: string; lx: number; ly: number; from: string; to: string }[]; w: number; h: number };
export function rules(def: FlowDef, tr: Tr): { key: "konto" | "koniec" | "utknie" | "main"; label: string; text: string }[];
export function roleStatus(run: FlowRun, role: string): { tone: "work" | "wait" | "idle" | "done"; text: string };
export function runTitle(run: FlowRun, tr: Tr): string;
export function busRows(run: FlowRun, filter: "all" | "handover" | "question"): BusRow[];
```

Układ: kolumny po najdłuższej drodze od startu bez połączeń wstecznych, wstecznych szuka przejście w głąb od ról startowych; karty 196 px, wsteczne linie łukiem pod kartami.

- [ ] **1. Testy:** `layout puts a chain left to right`, `a back link is marked and drawn below`, `parallel sessions share a column without overlap`, `a self loop has a finite path`, `24 sessions never overlap`, `rules say what happens and never name a block`, `the limit rule does not promise an account change`, `status follows the run`, `questions are listed first unanswered`.
- [ ] **2.** `pnpm vitest run src/routes/flow` FAIL → **3.** kod → **4.** PASS i `pnpm typecheck` → **5. Commit** `feat(workflow): typy, API i układ schematu`.

### Zadanie 9: Ekran Workflow

**Pliki:** utwórz `FlowDiagram.tsx`, `FlowPanel.tsx`, `FlowBus.tsx`, `FlowScreen.tsx`, `flowScreen.test.tsx`, `styles/flow.css`; zmień `router.tsx`.

Według makiety 2 i 3: nazwa rozwija listę workflow i „Opisz nowy”, stan, „Wstrzymaj”/„Wznów”, „Zatrzymaj”, „Zmień słowami”; schemat z ruchem na połączeniu, którym idzie praca; panel klikniętej sesji z liniami terminala, „Dopisz tej sesji”, „Otwórz sesję”; pozycje rundy; Bus z filtrami i odpowiedziami do wyboru. Pusty stan: jedno zdanie, jak opisać workflow w sesji, i przycisk otwierający nową rozmowę. `prefers-reduced-motion` wyłącza ruch.

- [ ] **1. Testy** (render jak w `freefall.test.tsx`, dane z `flowFixture`): `shows who works, the round and what was handed over`, `an answer goes to the case it belongs to`, `opening a session leads to Sesje`, `the empty screen says how to begin and offers no templates`, `stopping asks nothing and shows the reason`.
- [ ] **2.** FAIL → **3.** kod → **4.** PASS, typecheck, zrzuty przy 1440 i 1100 px obok makiety → **5. Commit** `feat(workflow): ekran na żywo`.

### Zadanie 10: Karta w rozmowie i powiadomienie

**Pliki:** utwórz `FlowCard.tsx`, `flowCard.test.tsx`; zmień `chat.logic.ts` (`turnVals`: `flowCards`), `chat.tpl.html` (`<sc-for list="{{t.flowCards}}">` nad treścią), `ChatPane.tsx`, `Shell.tsx` (powiadomienie z `flow://draft`).

Kartę pokazuje udane wywołanie, którego nazwa kończy się na `workflow_draft`; `id` z wyniku. Pełna jest tylko ostatnia karta danego `id`, wcześniejsze to wiersz `Wcześniejsza wersja`. Karta: nazwa, schemat, założenia, cztery zasady, ostrzeżenia, „Uruchom teraz”; w trakcie „Zobacz na żywo”, a po zmianie „Zastosuj od następnego kroku”. Powiadomienie pojawia się, gdy rozmowa tej sesji nie jest widoczna jako czat.

- [ ] **1. Testy:** `a draft call becomes a card`, `only the newest version is full`, `run sends the hash that was shown`, `a refusal is shown on the card`, `a failed draft shows no card`.
- [ ] **2.** FAIL → **3.** kod → **4.** PASS i typecheck → **5. Commit** `feat(workflow): karta w rozmowie`.

### Zadanie 11: „Zadania” znikają z menu

**Pliki:** zmień `i18n/pl.ts`, `i18n/en.ts`, `components/chat/ChatLauncher.tsx`, `chat.tpl.html`, `Rail.tsx`, `Shell.tsx`, `routes/start.tsx`, `routes/startData.tsx`, `routes/bots.tsx`, `routes/sessions.tsx`, `sessionsModel.ts` (nazwa sesji roli: `Szuka · Nocne szukanie błędów`). „Zadania” z GitHuba, Linear i CRM na Starcie zostają.

- [ ] **1. Testy:** `the menu says Workflow in both languages`, `a workflow session carries its role and workflow name`; popraw istniejące testy, które sprawdzały stary napis.
- [ ] **2.** FAIL → **3.** kod → **4.** `pnpm test` i `pnpm typecheck` PASS, `rg "Zadania" src` pokazuje tylko Start i CRM → **5. Commit** `feat(workflow): Workflow zamiast Zadań w menu`.

### Zadanie 12: Dowód, że działa

- [ ] **1.** Całość: `cargo test --lib`, `cargo clippy --lib`, `pnpm test`, `pnpm typecheck`, `pnpm build`. Porównaj z liczbami z `public/main`.
- [ ] **2.** Desk Dev (`pnpm tauri:dev`) na próbnym repo z trzema wstawionymi błędami: opis słowami → karta → poprawka słowami → „Uruchom teraz” → 3 role, 2 pętle, co najmniej 2 rundy na prawdziwych agentach → sam się kończy. Osobno krótkie przebiegi dla godziny i liczby rund oraz sprawa z pytaniem.
- [ ] **3.** Zrzut albo zapis dla każdego punktu „Gotowe, gdy” etapu 1; dopiero wtedy odhacz go w projekcie.
- [ ] **4.** Runda szukania błędów u GPT 6.3 Astra na całej różnicy gałęzi, poprawki z testami.
- [ ] **5.** Posprzątaj po sobie: próbne repo, jego kopie, sesje testowe. **Commit** `docs(workflow): etap 1 sprawdzony`.
