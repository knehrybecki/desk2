# Auto-sprzątanie sesji i naprawa wiszących wierszy `W tle: ?`

Analiza techniczna i plan etapów dla zgłoszenia właściciela z panelu „Sesje” (29 otwartych sesji sprzed 2–23 godz., martwe wiersze `● W tle: ?`, zakończony rój na liście).

## 1. Dlaczego rozwiązanie natywne w Desku (zamiast bota AI)

- **Zero zużycia limitu AI:** decyzja, czy sesję wolno bezpiecznie zamknąć, jest w 100% deterministyczna (stan sesji, czas bezczynności, czystość git, scalenie gałęzi, stan roju). Nie wymaga modelu językowego.
- **Zasięg na wszystkie projekty:** tryb Kierownika celowo zamyka tylko podsesje, które sam otworzył w swoim projekcie (`apps/desktop/src-tauri/src/mcp/manager.rs`). Nie rusza sesji otwartych ręcznie ani sesji z innych projektów.
- **Bezpieczeństwo bez zgadywania:** rdzeń Rust ma bezpośredni dostęp do `git status`, `git merge-base`, stanu zgód, procesów w tle i historii rozmów — nigdy nie zamknie sesji z niezapisaną pracą ani czekającej na decyzję.

## 2. Diagnoza techniczna obecnych problemów

### A. Wiszące wiersze `● W tle: ?` pod starymi sesjami
- **Przyczyna w kodzie:**
  - W `apps/desktop/src-tauri/src/chat/background.rs` (`Background::agent_gone` oraz `Background::load_at`, linie 502–520) zadania w tle, których proces agenta się zakończył albo które trwały przy restarcie Deska (bez restartu komputera, `boot == file.boot`), trafiają do `tasks.lost: Vec<String>` i są zapisywane w `background.json`.
  - W `Background::view()` (linia 599) metoda `chat.forget_old(now)` czyści tylko zakończone zadania z `chat.list`, **nigdy nie czyści `chat.lost`**.
  - `tasks.lost` znika wyłącznie po ręcznym kliknięciu „Zapomnij” (`background_forget` w `BackgroundPanel.tsx`) albo po restarcie komputera.
  - W `apps/desktop/src/lib/background.ts` (`countText` linia 154, `sessionBackground` linia 220) dowolny wpis w `place.lost` wymusza etykietę `W tle: ?` oraz renderuje wiersz pod sesją w drzewie (`sessions.tpl.html` linia 72).
- **Plan naprawy:**
  1. Dodać znacznik czasu (`lost_at: u64`) do wpisów `lost` w `background.rs` i automatycznie wygaszać je w `forget_old(now)` po bezczynności (np. po 30 min, jeśli brak pasującego żywego procesu w `here`).
  2. W akcji „Posprzątaj” udostępnić hurtowe czyszczenie martwych wpisów `lost` (`background_forget` dla bezczynnych sesji i `__closed__`).

### B. Zostawiane worktree z plikami pomijanymi przez git (`.desk/artifacts/.gitignore`)
- **Przyczyna w kodzie:**
  - `apps/desktop/src-tauri/src/tiles/leftover.rs` (`clear_checkout`, linie 95–103) uruchamia `git ls-files --others --ignored --exclude-standard -z` i odrzuca usunięcie worktree, jeśli znajdzie plik niepasujący do `made_again(file)`.
  - Funkcja `made_again` (linie 30–38) zna `node_modules`, `dist`, `target`, `.DS_Store`, `*.tsbuildinfo` itd., ale **nie uwzględnia technicznych plików tworzonych przez samego Deska**, takich jak `.desk/artifacts/.gitignore`.
  - Skutek: `close_session` zamyka kartę, ale zostawia katalog worktree na dysku z komunikatem `są w nim pliki, które git pomija i których nie ma nigdzie indziej: .desk/artifacts/.gitignore`.
- **Plan naprawy:**
  - Rozszerzyć `made_again()` w `leftover.rs` o bezpieczne pliki techniczne Deska (`.desk/artifacts/.gitignore` i puste/techniczne pliki `.desk/` bez danych użytkownika), przy zachowaniu pełnej ochrony dla `.env*`, kluczy (`KEYS`) i nieznanych plików.

### C. Zakończone stare roje na liście Sesji
- **Przyczyna w kodzie:**
  - Zakończone lub zatrzymane roje (`Done`, `Stopped`, np. `Rój · Bez wyniku testów`) zostają w `swarms.list` i utrzymują swój projekt na liście w `sessionsModel.ts` (linia 304) aż do ręcznego usunięcia.
- **Plan naprawy:**
  - W narzędziu „Posprzątaj” uwzględnić zakończone, nieaktywne roje (archiwizacja z listy aktywnych sesji bez kasowania ich raportu/historii).

## 3. Kryteria bezpiecznego zamykania (ręcznego i automatycznego)

Sesja trafia do grupy **„Gotowe do zamknięcia”** tylko wtedy, gdy spełnia **wszystkie** warunki:
1. Nie pracuje teraz (`status` != `working`, `thinking`, `background` z żywym zadaniem).
2. Nie czeka na właściciela (brak otwartej prośby o zgodę ani pytania).
3. Jest bezczynna co najmniej przez wybrany próg (dla automatu: 30 min / 2 godz. / 6 godz.; dla ręcznego „Posprzątaj”: domyślnie bezczynne, z możliwością odznaczenia pojedynczych pozycji).
4. Nie jest aktualnie otwartą/aktywną sesją na ekranie.
5. Jeśli działa w dodatkowym worktree:
   - `git status --porcelain --untracked-files=all --ignore-submodules=none` jest pusty,
   - brak unikalnych plików pomijanych przez git (poza `made_again`),
   - wszystkie commity z gałęzi worktree są scalone z gałęzią bazową (`work_taken_over`).
6. Opcja automatu: **„Zostaw ostatnią sesję w projekcie”** (domyślnie włączona) — nigdy nie zamyka ostatniej otwartej sesji projektu, sprząta tylko nadmiarowe karty/podsesje.

Sesja niespełniająca któregokolwiek warunku trafia do sekcji **„Zostawione z powodem”** z konkretnym opisem (np. *3 niezapisane pliki*, *2 niescalone commity*, *czeka na zgodę*, *pracuje*) i przyciskiem **„Otwórz”**.

**Co dokładnie robi zamknięcie:**
- Zamyka otwartą kartę sesji w panelu Sesje.
- Usuwa czysty, scalony katalog worktree (gałąź git zostaje).
- Czyści martwe wpisy `W tle: ?` i chowa zakończone stare roje.
- **Historia rozmowy zawsze zostaje w Desku** (można do niej wrócić z Historii lub z komunikatu „Cofnij / Ostatnio zamknięte”).

## 4. Plan etapów wdrożenia (po akceptacji makiety)

1. **Etap 1 — Higiena w rdzeniu Rust (bez zmian UI):**
   - Rozszerzenie `made_again()` w `tiles/leftover.rs` o `.desk/artifacts/.gitignore` + test jednostkowy.
   - Wygaszanie martwych wpisów `lost` w `chat/background.rs` (znacznik czasu + sprzątanie w `forget_old`) + test.
   - Nowe polecenie Tauri `sessions_cleanup_preview` (zwraca listy: `ready`, `kept` z powodami, `stale_swarms`, `stale_bg`) oraz `sessions_cleanup_run` (zamyka wskazane sesje, archiwizuje stare roje, czyści `lost`, zwraca listę do „Cofnij”).
2. **Etap 2 — Przycisk „Posprzątaj” i popover w panelu Sesje:**
   - Przycisk w nagłówku `sessions.tpl.html` obok `+` (ikona + podpowiedź `Posprzątaj sesje`, a przy wielu gotowych dyskretna liczba).
   - Popover w stylu Tafli (`@desk2/ui`) z dwiema sekcjami („Gotowe do zamknięcia” z 1-klikiem + „Zostawione z powodem” z „Otwórz”), przełącznikiem automatu i toastem z „Cofnij”.
3. **Etap 3 — Automat w tle + Ustawienia:**
   - Timer w tle (co 5 min) wywołujący tę samą logikę bezpiecznego zamykania zgodnie z ustawieniami (`autoCleanupEnabled`, `autoCleanupIdleMinutes`: 30 / 120 / 360, `autoCleanupKeepLastPerProject`).
   - Wpis w Ustawieniach (`lib/settingsIndex.ts`) + link „Ustawienia sesji →” w popoverze.
   - Testy w `sessions.logic.test.ts` i `pnpm screens:diff` (ciemny, jasny, 800×500).
