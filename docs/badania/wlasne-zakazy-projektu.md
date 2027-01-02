# Własne zakazy projektu

Rozpoznanie techniczne i plan etapów przed wdrożeniem. [Źródła makiety](../mockups/wlasne-zakazy-projektu/) · karta Deska `wlasne-zakazy-projektu-4920a6`, wersja 1. Polecenie `node docs/mockups/wlasne-zakazy-projektu/build.mjs` buduje samodzielny plik `.dot-tmp/wlasne-zakazy-projektu.html`.

**Po co.** Zapis w `CLAUDE.md` albo `AGENTS.md` to tylko prośba do modelu. Właściciel chce powiedzieć raz: „migracji nikt nie rusza” albo „nikt nie robi force push”, i mieć pewność, że zakaz obowiązuje każdego agenta w projekcie — niezależnie od modelu, gałęzi i tego, czy sesja jest w czacie, czy w terminalu.

## Trzy rodzaje zakazów

Pomysł z OpenFactory (MIT), dopasowany do istniejącego hamulca Deska (`apps/desktop/src-tauri/src/brake/`):

1. **Polecenie** — blokuje wywołanie programu lub kombinacji flag (np. `git push --force`, `git push -f`, `git reset --hard`), sprawdzane na rozebranym poleceniu z `brake/shell.rs`, nie na surowym tekście.
2. **Zmiana pliku (ścieżka z wyjątkami)** — blokuje zapis, edycję i usuwanie plików pasujących do wzorca glob (np. `migrations/**`, `.env*`, `packages/protocol/schema/**`) z opcjonalnymi wyjątkami (np. `!migrations/README.md`).
3. **Własny skrypt sprawdzający** (opcjonalnie, etap 4) — krótkie polecenie uruchamiane lokalnie po stronie Deska (np. sprawdzenie schematu albo zakazanych importów), z limitem czasu i wyłącznie po wyraźnym zatwierdzeniu przez właściciela.

Właściciel może dopisać zakaz w panelu projektu (słowami z podglądem technicznym wzorca) albo zatwierdzić propozycję zgłoszoną w rozmowie. **Każdy nowy zakaz, zmiana i usunięcie wymagają kliknięcia właściciela w odblokowanym oknie Deska.** Agent nie może sam dodać, zmienić ani osłabić żadnej reguły.

## Gdzie leżą reguły (bezpieczeństwo magazynu)

Powtarzamy wzorzec sprawdzony przy [Wspólnej pamięci projektu](wspolna-pamiec-projektu.md):

- **Brak pliku z zakazami w repozytorium.** Plik `.desk/rules.json` w projekcie byłby podatny na podmianę przez cudzą gałąź, `git checkout`, patch albo dowiązanie symboliczne.
- **Prywatny magazyn w danych Deska:** `project-rules.json` w `support_dir()` (obok `project-memory.json`). Kluczem jest kanoniczny korzeń głównego repozytorium ustalany przez `discovery::project_of`, więc wszystkie worktree tego samego projektu dzielą te same zakazy.
- **Zrzut tylko-do-odczytu dla hooka:** przy każdej zmianie zakazów Desk zapisuje atomowo (plik tymczasowy + `rename`) zrzut reguł projektu do `desk2-runtime/brake/rules/<hash-projektu>.json`.
- **Ochrona przed agentem:** `Place::guarded` w `brake/hook.rs` obejmuje już cały katalog `desk2-runtime/` — `brake/rules.rs` odrzuca próby zapisu i edycji w tym katalogu (`GUARDED`). Uszkodzonego pliku `project-rules.json` Desk nie nadpisuje.

## Integracja z istniejącym hamulcem (przed krokiem)

Nie budujemy drugiego równoległego mechanizmu. Rozszerzamy obecny `apps/desktop/src-tauri/src/brake/`:

| Plik | Zmiana |
| --- | --- |
| `brake/mod.rs` | Nowy wariant `Kind::ProjectRule` (oraz opcjonalne pola `rule_id` i `rule_name` w `Hit`), żeby karta zgody i historia pokazywały nazwę konkretnego zakazu właściciela. |
| `brake/target.rs` | Pole `project_rules: Vec<ProjectRule>` w `Place`, ładowane raz w `hook::place()` na podstawie `root`. |
| `brake/rules.rs` | W `check()`: dla `Write`, `Edit`, `MultiEdit`, `NotebookEdit` — po `place.is_guarded(&path)` sprawdzamy dopasowanie ścieżki względnej (`path.strip_prefix(&place.root)`) do reguł plikowych (wzorzec + wyjątki `!pattern`). W `command()` — sprawdzamy reguły poleceń na rozebranych wywołaniach `shell::Cmd` (program, podkomenda, flagi) oraz na ścieżkach docelowych przekierowań (`>`, `mv`, `rm`, `cp`). |
| `brake/hook.rs` | `place()` wczytuje zrzut z `desk2-runtime/brake/rules/<hash>.json`. Działa także wtedy, gdy Desk nie jest uruchomiony: hook sam odmawia kroku i zapisuje `.stopped` do skrzynki właściciela. |
| `brake/acp.rs` | Brak osobnej logiki — OpenCode i Mistral Vibe w czacie wywołują już `super::check("Bash", …)` i `super::check("Write", …)`, więc odziedziczą własne zakazy projektu automatycznie. |

**Jednorazowy wyjątek:** działa tak samo jak obecne `brake/consent.rs` — dotyczy tylko tego jednego zatrzymanego kroku (bez przycisku „Zawsze”, bez trwałego osłabiania reguły), żyje wyłącznie w pamięci Deska i nigdy nie może zostać utworzony przez agenta.

## Sprawdzenie po turze (wszyscy agenci)

Codex i Antigravity nie udostępniają hooków `PreToolUse` przed wykonaniem kroku. Zamiast udawać, że zakazy działają u nich przed krokiem, Desk uruchamia **sprawdzenie po zakończeniu tury** u wszystkich agentów (w `chat.rs` przy zakończeniu tury, niezależnie od transportu):

1. **Przed turą** Desk zapisuje lekki obraz stanu roboczego (`git status --porcelain` + lista zmodyfikowanych plików; w projekcie bez Git — lista ścieżek i znaczników czasu dla katalogów objętych regułami).
2. **Po turze** Desk wylicza zbiór plików dodanych, zmienionych lub usuniętych w trakcie tury i przepuszcza go przez ten sam matcher reguł plikowych z `brake/`.
3. **Brak automatycznego cofania.** Jeśli wykryto naruszenie, Desk **niczego sam nie cofa** (`git checkout` w ciemno mógłby skasować pracę właściciela albo innej sesji). Zamiast tego w rozmowie pojawia się karta **„Wykryto po turze — nie cofnięto samo”** z nazwą reguły, listą plików i trzema akcjami:
   - *Poproś agenta o poprawkę* (wysyła jasną prośbę o cofnięcie zmian w tych plikach),
   - *Pokaż różnice / cofnij ręcznie* (otwiera zakładkę Git / diff),
   - *Zezwól jednorazowo* (odnotowuje świadomą zgodę właściciela dla tej tury).

### Kilka sesji w jednym folderze

Gdy każda sesja ma własne worktree (domyślny tryb Deska), `git status` należy wyłącznie do jednej sesji. Problem pojawia się tylko wtedy, gdy dwie sesje pracują równolegle w tym samym katalogu roboczym:

- Desk najpierw krzyżuje różnicę z `git status` ze ścieżkami, które ta konkretna sesja zgłosiła w zdarzeniach swojej tury (`edit`/`write` w transkrypcie).
- Pliki zmienione na dysku, których nie widać w zdarzeniach tej sesji (np. zmienione poleceniem powłoki albo przez drugą sesję), nadal trafiają na kartę naruszenia, ale z dopiskiem **„Wspólny folder — sprawdź, czy zmianę zrobiła ta sesja”**.
- Dzięki temu nic nie umknie, a właściciel nie dostanie mylącej informacji, gdy równolegle edytuje inny plik.

## Uczciwe pokazanie w UI

Zarówno w panelu zakazów, jak i w podpowiedzi przy wyborze agenta pokazujemy wprost dwa poziomy ochrony:

| Poziom ochrony | Agenci i tryby | Co się dzieje przy naruszeniu |
| --- | --- | --- |
| **Przed krokiem** | Claude (czat, terminal, boty, workflow), OpenCode i Mistral Vibe (czat) | Krok zostaje zatrzymany zanim dotknie dysku lub repozytorium. |
| **Po turze** | Codex, Antigravity (oraz OpenCode i Vibe w terminalu) | Tura kończy się ostrzeżeniem z listą plików. Nic nie jest cofane samo. |

## Ograniczenia

- Hamulec przed krokiem czyta polecenia i ścieżki wywołań narzędzi — nie jest piaskownicą. Nie zajrzy do wnętrza skompilowanego programu, skryptu `.sh` ani `Makefile` (ale sprawdzenie po turze i tak wyłapie zmienione pliki po fakcie).
- Własny skrypt sprawdzający (etap 4) uruchamia kod użytkownika — dlatego nie może być dodawany ani modyfikowany przez propozycję agenta bez wyraźnego podglądu całej komendy i kliknięcia właściciela.
- Reguły poleceń (np. `git push --force`) nie są możliwe do cofnięcia po turze, jeśli agent bez hooków zdąży je wykonać — w panelu przy regule typu „Polecenie” wyraźnie zaznaczamy, że działa tylko u agentów z ochroną przed krokiem.

## Plan etapów wdrożenia

1. **Etap 1 — Magazyn i walidacja (`project_rules.rs`)**: prywatny plik `project-rules.json` w `support_dir()`, kluczowanie przez `discovery::project_of`, atomowy zrzut do `desk2-runtime/brake/rules/`, walidacja wzorców glob i wyjątków, testy jednostkowe.
2. **Etap 2 — Integracja z hamulcem przed krokiem (`brake/`)**: rozszerzenie `Place`, `rules.rs`, `hook.rs` i `acp.rs`, obsługa `Kind::ProjectRule` na karcie zgody w czacie (z jednorazowym wyjątkiem bez „Zawsze”).
3. **Etap 3 — Sprawdzenie po turze i UI**: snapshot przed turą i sprawdzenie po turze w `chat.rs`, karta „Wykryto po turze — nie cofnięto samo”, panel „Zakazy” w prawym panelu projektu z uczciwą tabelą agentów.
4. **Etap 4 — Propozycje z rozmowy i własny skrypt**: narzędzie MCP `propose_project_rule` (kolejka wymagająca kliknięcia właściciela, z `useSettled` 700 ms jak w Pamięci) oraz opcjonalny własny skrypt sprawdzający z limitem czasu.
