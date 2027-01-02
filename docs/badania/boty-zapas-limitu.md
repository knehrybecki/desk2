# Boty i workflow o stałej porze: zapas limitu i zatrzymanie po 3 pustych przebiegach

Data: 2.01.2027 · Rozpoznanie techniczne i plan wdrożenia (przed zmianami w kodzie produkcyjnym).

## 1. Co już mamy w kodzie

### Boty (`apps/desktop/src-tauri/src/automations.rs`)
- **Harmonogram i ręczne uruchomienie:** `Trigger::Schedule { cron }` oraz wyzwalacze zdarzeniowe. `begin(..., respect_pause: bool, ...)` już rozróżnia start automatyczny (`respect_pause = true` dla `schedule` / `catch-up`) od ręcznego „Uruchom teraz” (`respect_pause = false` — omija pauzę i `daily_limit`).
- **Limity dzienne i pauza:** `BotSpec` ma `daily_limit: Option<u32>`, `token_budget: u64`, `paused: bool`, `auto_failover: bool`, `fallback_agent: String`, `account_id: String`. `set_paused(id, paused)` ustawia pauzę i przy wznowieniu przesuwa `checked[id]` na `now_ms()`, żeby nie nadrabiać zaległych odpaleń.
- **`[NO_ACTION]` i `[BRAK_ZMIAN]`:** funkcja `is_no_action_summary(summary)` rozpoznaje odpowiedzi zaczynające się od `[NO_ACTION]` lub `[BRAK_ZMIAN]` (pod warunkiem, że nie listują pilnych spraw — `!lists_cases(answer)`). `full_prompt` dopisuje już instrukcję `[NO_ACTION]` do startów `schedule` / `catch-up` (i dla trybu `quiet_when_no_action`).
- **Błędy limitu i przełączanie kont:** `known_failure` i `crate::router::is_limit_error` wykrywają błędy limitu w trakcie wykonania; `auto_failover` pozwala przełączyć na inne konto lub `fallback_agent`. Nie ma natomiast **sprawdzenia zapasu limitu przed startem** (`begin`).
- **Brak licznika pustych przebiegów:** w `automations.rs` nie ma pojęcia „pusty przebieg z rzędu” ani powodu automatycznego wstrzymania (`pause_reason`).

### Workflow (`apps/desktop/src-tauri/src/flow/`)
- **Harmonogram (`flow/plans.rs`):** `Plan` ma `at: String`, `daily: bool`, `next_ms: Option<i64>` oraz `why: Option<String>` (powód zatrzymania lub pominięcia, wyświetlany na karcie).
- **Odczyt limitów kont (`flow/limits.rs`, `usage.rs`):**
  - `flow/limits.rs::worst(windows, now_s)` wybiera najbardziej zużyte otwarte okno (`resets_at > now_s`) i zwraca `Limit { used: f64, resets_ms: i64 }`.
  - `usage.rs` odczytuje okna dla **Claude** (`claude_windows` z plików `.status` otwartych sesji i API) oraz **Codex** (`codex_windows` z `rollout-*.jsonl` i `codex app-server`). Inni agenci (np. Gemini, Mistral, Grok, lokalne) nie zwracają procentowego limitu — dla nich odczyt daje `None`.
- **Puste rundy (`flow/def.rs`, `flow/run.rs`):** `End.empty_rounds: Option<u32>` (domyślnie `Some(2)` dla pętli bez jawnego końca) oraz `Run.empty_rounds: u32` już zatrzymują pojedynczy przebieg workflow, gdy kolejne rundy w pętli nie przynoszą nowych elementów. Nie ma natomiast licznika kolejnych **pustych przebiegów harmonogramu** (`Plan`) ani progu zapasu limitu przed startem `Plan`.

### Frontend (`apps/desktop/src/routes/`)
- **Ustawienia bota (`dc/automations.tpl.html`, `dc/automations.logic.ts`):** formularz ma prawą kolumnę z sekcją „Kiedy uruchamiać” i zwijaną sekcję „Więcej ustawień (host, model, limit, powiadomienia)” z polami `Uruchomienia dziennie` i `Budżet tokenów`.
- **Ekran Start (`startView.tsx`, `startData.tsx`, `startModel.ts`):** w prawej kolumnie (`st-side`) stoją obok siebie sekcje `Limity` (z `snapshot.limits`) i `Boty` (`botsToday`). Obecnie `Bots` pokazuje tylko boty, które dziś uruchomiły się — nie wyróżnia botów wstrzymanych automatycznie ani czekających na zapas limitu.

---

## 2. Kluczowe definicje i reguły

### A. Zapas limitu („Zostaw co najmniej X% limitu”)
- **Zakres:** dotyczy wyłącznie startów o stałej porze (`schedule` / `catch-up` w botach oraz `Plan` w workflow). Ręczne „Uruchom teraz” (`respect_pause = false`) zawsze omija ten warunek.
- **Domyślna wartość:** `30%` (konfigurowalna w zakresie `0%–90%`, np. co 5% lub wpisana ręcznie; `0%` wyłącza blokadę).
- **Który limit decyduje:** najbliższe / najbardziej zużyte aktywne okno (`flow/limits.rs::worst`, gdzie `resets_at > now_s`). Pozostały zapas to `left = (100.0 - used).max(0.0)`. Start jest wstrzymany, gdy `left < reserve_pct`.
- **Wiele kont tego samego agenta:**
  - Jeśli bot ma przypisane konkretne `account_id` i `auto_failover == false`, sprawdzamy tylko to konto.
  - Jeśli bot nie ma przypisanego konta (albo ma włączone `auto_failover == true`), sprawdzamy **wszystkie aktywne konta tego samego agenta**. Jeśli przynajmniej jedno ma `left >= reserve_pct`, start przechodzi i używa tego konta (z najwyższym `left`). Dopiero gdy żadne konto tego agenta nie spełnia progu, przebieg zostaje odłożony ze stanem `waiting_for_limit` (powód: „Czeka na zapas limitu: zostało 18%, wymagane 30%” + najwcześniejszy czas odnowienia `resets_ms`).
- **Agenci bez odczytu limitu:** gdy `usage` zwraca `None` (np. Mistral, Grok, Antigravity, brak świeżego odczytu), **nie wstrzymujemy** startu — w ustawieniach pokazujemy spokojną informację: „Ten agent nie podaje stanu limitu — zapas nie wstrzyma startu”.
- **Brak pętli powiadomień:** pominięcie przez zapas limitu zapisuje się jako `RunStatus::Skipped` z powodem `limit_reserve` i nie powtarza powiadomienia przy każdym kolejnym takcie, dopóki stan się nie zmieni (analogicznie do `LIMIT_REACHED`).

### B. Zatrzymanie po 3 pustych przebiegach z rzędu
- **Ustawienie:** przełącznik `stop_after_empty_runs` (domyślnie włączony dla nowych harmonogramów, próg `3`).
- **Co JEST pustym przebiegiem (zwiększa licznik `consecutive_empty_runs` o 1):**
  1. `RunStatus::Ok`, ale oczyszczona odpowiedź (`answer_of(&run.summary, false)`) jest pusta (same białe znaki) i nie ma żadnych artefaktów/zmian.
  2. `RunStatus::Failed` bez postępu (np. timeout bez odpowiedzi, błąd narzędzia/parsowania, puste wyjście modelu), z wyłączeniem celowego przerwania przez zamknięcie Deska (`INTERRUPTED`).
- **Co NIE JEST pustym przebiegiem:**
  1. **`[NO_ACTION]` / `[BRAK_ZMIAN]`** (`is_no_action_summary(&run.summary) == true`): to **poprawny, wartościowy wynik** („sprawdziłem, nie było nic do zrobienia, bo…”). **Zeruje** `consecutive_empty_runs` do `0`.
  2. Normalny `RunStatus::Ok` z treścią — **zeruje** `consecutive_empty_runs` do `0`.
  3. `RunStatus::Skipped` (np. czekanie na zapas limitu, limit dzienny, już działa) — **nie zmienia** licznika.
  4. Przejściowy błąd limitu konta (`is_limit_error`) lub brak sieci / błąd logowania (`known_failure` dla auth/limit) — zamiast naliczać jako „pusty przebieg”, loguje właściwy powód błędu konta/sieci; opcjonalnie po 3 kolejnych nieudanych przebiegach tego samego typu również może wstrzymać harmonogram, ale z czytelnym powodem (nie myląc go z pustym przebiegiem). *Rekomendacja do potwierdzenia z właścicielem:* przy `3` kolejnych `Failed` bez postępu wstrzymywać z opisem „Wstrzymany: 3 puste lub błędne przebiegi z rzędu”, natomiast `Skipped` z powodu zapasu limitu nigdy nie zliczać do limitu 3 pustych przebiegów.
- **Akcja po osiągnięciu 3:** ustawia `paused = true`, zapisuje `pause_reason = Some(PauseReason::EmptyRuns { count: 3, at_ms })`, emituje zdarzenie odświeżenia dla UI i pokazuje jedno powiadomienie z powodem.
- **Wznowienie:** kliknięcie „Wznów” (na karcie bota lub na ekranie Start) zeruje `consecutive_empty_runs = 0`, czyści `pause_reason`, ustawia `paused = false` i przesuwa `checked[id]` na `now_ms()`. Ręczne „Uruchom teraz” nadal działa nawet w stanie wstrzymania (i jeśli zakończy się sukcesem, zeruje licznik).

---

## 3. Plan wdrożenia

1. **Wspólny moduł odczytu zapasu limitu (Rust):**
   - Rozszerzyć `flow/limits.rs` (lub wydzielić `limits_reserve.rs`) o funkcję `check_reserve(agent, account_id, auto_failover, reserve_pct, readings, now_s) -> ReserveDecision` (`Allow { account_id } | Wait { left_pct, required_pct, resets_ms } | Unknown`).
2. **Boty (`apps/desktop/src-tauri/src/automations.rs`):**
   - Dodać do `BotSpec`: `min_limit_reserve_pct: Option<u8>` (domyślnie `Some(30)` dla harmonogramu), `stop_after_empty_runs: bool` (domyślnie `true`).
   - Dodać do stanu bota (`AutomationsData` / `Bot`): `consecutive_empty_runs: u32`, `pause_reason: Option<PauseReason>`, `waiting_limit: Option<LimitWait>` (z `left_pct`, `required_pct`, `resets_ms`).
   - W `begin()` (gdy `respect_pause && scheduled`) sprawdzać `check_reserve`; w `finish()` aktualizować `consecutive_empty_runs` z wyraźnym rozróżnieniem `is_no_action_summary`.
   - W `set_paused(id, false)` czyścić `pause_reason` i zerować `consecutive_empty_runs`.
3. **Workflow (`apps/desktop/src-tauri/src/flow/plans.rs`, `runner.rs`):**
   - Dodać `min_limit_reserve_pct: Option<u8>`, `stop_after_empty_runs: bool`, `consecutive_empty_runs: u32` do `Plan` i `PlanView`.
   - Przed automatycznym startem `Plan` wywołać tę samą funkcję `check_reserve`; po zakończeniu przebiegu bez nowych zadań/zmian zwiększyć licznik lub wyzerować.
4. **Frontend (`apps/desktop/src/routes/`):**
   - W `dc/automations.tpl.html` i `automations.logic.ts` dodać kontrolki w ustawieniach bota (widoczne przy wyzwalaczu Harmonogram / w „Więcej ustawień”) oraz stan wstrzymania/czekania na karcie z przyciskami „Wznów” i „Uruchom teraz”.
   - W `startView.tsx` i `startModel.ts` dodać sekcję/wiersze wstrzymanych i czekających botów w bloku `Boty` z czytelnym powodem oraz akcjami „Wznów” i „Uruchom teraz”.

---

## 4. Testy do dopisania (tylko realne błędy)

1. **`automations.rs` — `[NO_ACTION]` zeruje licznik:** 2 puste przebiegi + 1 przebieg `[NO_ACTION] Nic nowego.` + 2 puste przebiegi -> bot NIE jest wstrzymany; dopiero 3 puste z rzędu ustawiają `paused = true` i `pause_reason`.
2. **`automations.rs` — ręczne „Uruchom teraz” omija zapas limitu i pauzę:** bot w stanie `Wait { left: 18%, required: 30% }` lub `paused` po 3 pustych przebiegach uruchamia się na żądanie (`respect_pause = false`).
3. **`flow/limits.rs` — wybór konta z zapasem i agent bez odczytu:**
   - Konto A: 18% wolnego, Konto B tego samego agenta: 62% wolnego, próg 30% -> `Allow { account_id: B }`.
   - Oba konta < 30% -> `Wait { left: 22%, required: 30%, resets_ms }`.
   - Agent bez danych (`None`) -> `Unknown` (nie wstrzymuje).
4. **`automations.rs` — przeżycie restartu:** `consecutive_empty_runs` i `pause_reason` zapisują się w `automations.json` i wczytują po ponownym otwarciu Deska.
