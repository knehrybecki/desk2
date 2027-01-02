# Nocne ulepszanie z pomiarem — analiza techniczna i plan etapów

> Rozpoznanie techniczne przed wdrożeniem. Kod produkcyjny aplikacji nie jest jeszcze zmieniany.
> Makieta do akceptacji właściciela: [docs/mockups/nocne-ulepszanie-z-pomiarem/index.html](../mockups/nocne-ulepszanie-z-pomiarem/index.html).

## 1. Cel i założenia

Właściciel zleca cel optymalizacyjny (np. „przyspiesz start Deska” albo „zmniejsz zużycie pamięci”), a rano otrzymuje kilka sprawdzonych ulepszeń z konkretnymi liczbami.

Kluczowe zasady (sam pomysł iteracyjnego ulepszania z pomiarem; zero kopiowanego kodu ani tekstu):
1. **Mierzy Desk, nie agent.** Agent proponuje i wdraża jedną zmianę w kodzie, ale pomiar uruchamia wyłącznie rdzeń Deska.
2. **Ochrona pomiaru i testów.** Agent nie może modyfikować polecenia pomiaru ani chronionych plików pomiarowych. Próba dotknięcia takiego pliku jest odrzucana przez sprawdzenie diffu (ten sam mechanizm, który już chroni skrypty testowe).
3. **Mediana z powtórzeń.** Każdy pomiar jest powtarzany (domyślnie 3 lub 5 razy), a do decyzji służy **mediana**, żeby odsiać przypadkowe wahania.
4. **Testy muszą przechodzić.** Zmiana, która przyspiesza program, ale psuje testy projektu, jest odrzucana.
5. **Praca wyłącznie w kopii workflow.** Każda runda dzieje się w git worktree (`wf/<run>/<copy>`). Odrzucona zmiana jest cofana wyłącznie w tej kopii — główny folder projektu pozostaje nietknięty.
6. **Zawsze scala właściciel.** Rano Desk pokazuje wynik bazowy vs końcowy, historię rund i 3 najlepsze zmiany. Scalenie wymaga jawnej decyzji właściciela.

---

## 2. Jak rozszerzamy istniejący `src/flow/` bez nowego silnika

Desk ma już kompletny silnik nocnych workflow w `apps/desktop/src-tauri/src/flow/`:
- `def.rs` — definicja workflow (`Definition`, `Role`, `End`, `tests`),
- `copies.rs` — izolowane kopie git worktree (`make`, `commit`, `set_aside`, `refs/worktree/desk/last`),
- `checks.rs` i `verify/runner.rs` — uruchamianie komend przez hamulec (`brake::check`), czyste środowisko (`sanitized_env`), kolejkę „Płynna praca” (`Queue`) i timeouty,
- `scripts.rs` — wykrywanie zmian w plikach konfiguracyjnych i skryptach (`changed(&top, &base, &run)`),
- `run/night.rs` — nocne przełączanie kont przy limitach i usypianie/budzenie,
- `runner.rs` i `store.rs` — pętla ticków, zapis stanu na dysk,
- `apps/desktop/src/routes/startMorning.tsx` i `morningModel.ts` — Strona rano.

Nie tworzymy drugiego silnika ani osobnego daemonu. Rozszerzamy istniejący przepływ o cztery elementy:

### 2.1. Definicja pomiaru w `flow/def.rs`

Dodajemy opcjonalne pole `measure: Option<Measure>` w `Definition` (z `#[serde(skip_serializing_if = "Option::is_none", default)]`, żeby zachować pełną zgodność ze starszymi definicjami i ich odciskiem palca):

```rust
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Measure {
    /// Polecenie uruchamiane przez Deska (np. "pnpm bench:startup --json").
    pub command: String,
    /// Kierunek poprawy: "less" (mniej lepiej) albo "more" (więcej lepiej).
    pub direction: Direction,
    /// Jednostka wyświetlana właścicielowi (np. "ms", "MB", "req/s").
    #[serde(default)]
    pub unit: String,
    /// Próg szumu — najmniejsza poprawa, która się liczy.
    pub min_improvement: Threshold,
    /// Liczba powtórzeń do mediany (domyślnie 5, dozwolone 3..=9, najlepiej nieparzyste).
    #[serde(default = "default_repeats")]
    pub repeats: u8,
    /// Pliki pomiarowe i benchmarki, których agent nie może zmienić.
    #[serde(default)]
    pub protected_files: Vec<String>,
    /// Opcjonalna lista dozwolonych plików/folderów do zmiany przez agenta.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub allowed_files: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Direction { Less, More }

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Threshold {
    Absolute(f64),
    Percent(f64),
}
```

Warunki końca korzystają z istniejącej struktury `End` (`at`, `hours`, `rounds`, `empty_rounds`) oraz istniejącego przełączania limitów kont (`limit_at`, `relay`).

### 2.2. Nowy moduł `flow/measure.rs`: parsowanie wyniku i mediana

Zamiast narzucać jeden format narzędzia, parser działa deterministycznie i odrzuca niejednoznaczne wyniki:
1. Najpierw szuka jawnej linii `DESK_METRIC=<liczba>` lub `METRIC=<liczba>` (case-insensitive) w `stdout`.
2. Jeśli jej nie ma, bierze ostatnią niepustą linię `stdout` i parsuje pojedynczą liczbę zmiennoprzecinkową (z opcjonalną jednostką typu `ms`, `s`, `MB`, `KB`, `%` na końcu).
3. Odrzuca `NaN`, `±inf`, brak liczby lub niezerowy `exit_code` — runda dostaje wtedy status `measure_error` i nie jest zatwierdzana.

**Wyliczanie mediany i ocena poprawy:**
- Desk uruchamia `measure.command` przez `verify::runner::execute()` dokładnie `repeats` razy (w kolejce `Queue`, żeby nic ciężkiego nie szło równolegle).
- Posortowana tablica próbek daje **medianę** (dla nieparzystej liczby `n` to element `n/2`, dla parzystej średnia dwóch środkowych).
- Zapisujemy też `min`, `max` i rozstęp ćwiartkowy (IQR), co pozwala pokazać rozrzut w dzienniku i ostrzec, jeśli hałas przekracza próg poprawy.
- Poprawa względem aktualnego `best`:
  - `Direction::Less`: `delta = best - median` (dodatnia = lepiej),
  - `Direction::More`: `delta = median - best` (dodatnia = lepiej).
- Porównanie z `min_improvement`:
  - `Absolute(t)`: akceptacja gdy `delta >= t`,
  - `Percent(p)`: akceptacja gdy `best != 0.0 && (delta / best.abs()) * 100.0 >= p`.
- Gdy `delta > 0`, ale poniżej progu → powód odrzucenia: **„w granicy szumu”**.
- Gdy `delta <= 0` → powód odrzucenia: **„gorszy wynik”**.

### 2.3. Ochrona plików pomiaru i cofanie wyłącznie w kopii workflow

Przed uruchomieniem testów i pomiaru w każdej rundzie:
1. **Sprawdzenie diffu (`scripts.rs` + `copies.rs`)**:
   - Uruchamiamy istniejące `scripts::changed(&top, &last_commit, &commands)` dla komend testowych i komendy pomiaru.
   - Dodatkowo sprawdzamy listę zmienionych plików (`git diff --name-only <last_commit>`) przeciwko:
     - `measure.protected_files` (dopasowanie prefiksu ścieżki / globa),
     - `measure.allowed_files` (jeśli niepuste — każdy zmieniony plik spoza listy odrzuca rundę).
   - Naruszenie daje natychmiastowy status **„agent dotknął pliku pomiaru”** (bez uruchamiania pomiaru!).
2. **Testy projektu (`checks.rs`)**:
   - Jeśli diff jest czysty, Desk uruchamia testy projektu (`def.tests` lub wykryte automatycznie).
   - Czerwone testy → status **„testy nie przeszły”**.
3. **Decyzja i git w kopii workflow (`copies.rs`)**:
   - **Zostawiona zmiana**: `copies::commit(...)` tworzy nowy commit na gałęzi `wf/<run>/<copy>` i przesuwa `refs/worktree/desk/last`. Aktualizujemy `best = median`.
   - **Odrzucona zmiana**: nowa funkcja `copies::discard_round(project, dir, branch)` wykonuje w samym worktree kopii:
     - `git reset --hard <last_commit>` (do `refs/worktree/desk/last`),
     - `git clean -fd` (usuwa nieśledzone pliki utworzone w tej rundzie).
   - Główny folder projektu właściciela nigdy nie jest modyfikowany ani resetowany.

### 2.4. Dziennik rund i Strona rano

Każda próba (zostawiona i odrzucona) jest dopisywana do `run.measure_log: Vec<MeasureRound>` i zapisywana w `store.rs`:
- `round: u32`, `title: String`, `summary: String`, `files: Vec<String>`,
- `before: f64`, `after: Option<f64>`, `samples: Vec<f64>`, `delta: Option<f64>`,
- `outcome: RoundOutcome` (`Kept`, `Worse`, `Noise`, `TestsFailed`, `TouchedMeasureFile`, `MeasureError`),
- `commit: Option<String>`, `duration_ms: u64`, `at_ms: i64`.

Na **Stronie rano** (`startMorning.tsx` + `morningModel.ts`):
- Karta podsumowania nocnego ulepszania: wynik bazowy vs końcowy (duże liczby `tabular-nums`, procentowa i bezwzględna delta), prosty wykres liniowy/słupkowy kolejnych rund.
- **3 najlepsze zmiany** (posortowane po największej poprawie, z podglądem zmienionych plików i opisem).
- Liczba zostawionych vs odrzuconych prób (z rozbiciem na powody).
- Przycisk **„Scal do projektu”** (oraz „Otwórz diff”) — zawsze uruchamiany ręcznie przez właściciela.

---

## 3. Uczciwa uwaga o hałasie pomiarów czasu

Pomiar czasu wykonania (`ms`, `s`) na zwykłym komputerze roboczym jest podatny na szum:
- procesy w tle (indeksowanie Spotlight, kopie zapasowe, aktualizacje, inne karty przeglądarki),
- zarządzanie energią (praca na baterii vs zasilacz, thermal throttling CPU po kilku rundach z rzędu).

**Jak Desk to ogranicza (i czego uczciwie nie obiecuje):**
- Mediana z 3–5 powtórzeń odsiewa pojedyncze piki (np. chwilowy skok GC lub indeksowania).
- Kolejka „Płynna praca” pilnuje, by w trakcie pomiaru nie szły inne ciężkie zadania Deska.
- Próg szumu (`min_improvement`) zapobiega zostawianiu pozornych popraw rzędu 0,5%.
- W UI (zarówno przy konfiguracji, jak i na Stronie rano) wyświetlamy krótką, uczciwą informację: dla pomiarów czasu najlepiej podłączyć zasilacz, ustawić próg min. 3–5% i 5 powtórzeń; najbardziej stabilne są metryki deterministyczne (rozmiar paczki, zużycie pamięci, liczba alokacji/zapytań).

---

## 4. Plan etapów wdrożenia

1. **Etap 1 — Model i silnik pomiaru (Rust, `flow/def.rs` + `flow/measure.rs`)**
   - Struktury `Measure`, `Direction`, `Threshold`, `MeasureRound`, `RoundOutcome`.
   - Parser wyniku liczbowego, wyliczanie mediany i IQR, porównanie z progiem szumu.
   - Testy jednostkowe parsera, mediany i progów.
2. **Etap 2 — Ochrona plików, cofanie w kopii i pętla rund (`flow/copies.rs`, `flow/checks.rs`, `flow/runner.rs`)**
   - `copies::discard_round` (bezpieczny reset wyłącznie w worktree kopii).
   - Sprawdzanie `protected_files` i `allowed_files` obok `scripts::changed`.
   - Pomiar bazowy przed rundą 1, pętla runda → diff → testy → mediana → commit/reset, aktualizacja `empty_rounds` przy kolejnych odrzuceniach.
3. **Etap 3 — Protokół i stan Strony rano (`packages/protocol`, `flow/store.rs`, `morningModel.ts`)**
   - Serializacja `Measure` i `MeasureRound` do frontu.
   - Przekazywanie podsumowania nocnego ulepszania do `EveningMorning`.
4. **Etap 4 — Interfejs użytkownika (`FlowRules.tsx`, formularz nocnego workflow, `startMorning.tsx`)**
   - Formularz konfiguracji pomiaru (zgodnie z zaakceptowaną makietą).
   - Sekcja wyników pomiaru na Stronie rano: liczby przed/po, wykres historii rund, 3 najlepsze zmiany, dziennik z filtrami i przyciskiem scalenia przez właściciela.
   - Weryfikacja wizualna (`pnpm screens:diff`) w motywie ciemnym, jasnym i oknie 800×500.
