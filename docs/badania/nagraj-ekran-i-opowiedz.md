# Nagraj ekran i opowiedz — rozpoznanie techniczne i plan etapów

Rozpoznanie techniczne, projekt przepływu oraz plan wdrożenia dla pozycji planu `plan-1a2d7a1ca77-24` („Nagraj ekran i opowiedz: agent dostaje Twoje słowa i zdjęcia ważnych chwil”). Klikalna makieta do akceptacji właściciela: [docs/mockups/nagraj-ekran-i-opowiedz/index.html](../mockups/nagraj-ekran-i-opowiedz/index.html) · karta Deska `nagraj-ekran-i-opowiedz-plan-1a2d7a1ca77-1043fd`.

**Cel.** Błąd po trzech kliknięciach albo krzywy układ łatwiej pokazać niż opisać. Właściciel klika „Nagraj ekran i opowiedz”, pokazuje problem na ekranie i mówi, co się dzieje, klika „Stop i podgląd”, sprawdza transkrypt i wybrane zrzuty, a potem wysyła pakiet do agenta. Agent **nie dostaje pliku wideo** — dostaje zwięzły, czytelny pakiet:
1. **Tekst wypowiedzi** (lokalny TinyASR, bez wysyłania głosu do chmury),
2. **Listę kliknięć i skrótów** (z mechanizmu Powtórek + wszystkich 7 strażników wrażliwych danych),
3. **Zdjęcia ważnych chwil** (maks. 8–10 klatek z kliknięć i wyraźnych zmian ekranu, ze znacznikami kliknięć i możliwością usunięcia pojedynczych zdjęć przed wysłaniem).

---

## 1. Przepływ w interfejsie (Desktop)

1. **Wejście z pola pisania (`Composer`).**
   - Podstawowe wejście znajduje się w menu `+ Dodaj` (`apps/desktop/src/components/chat/chat.tpl.html`) zaraz pod pozycją „Załącznik”: **„Nagraj ekran i opowiedz”** (z ikoną kamery/ekranu i podpowiedzią skrótu).
   - Na szerokim oknie (powyżej progu zwijania etykiet w `.ctools`) obok ikony mikrofonu „Dyktuj” może stać spokojny przycisk „Nagraj ekran” (zgodnie z `docs/UI.md`: najpierw znika słowo, potem przycisk ustępuje, a akcja zawsze zostaje w `+ Dodaj`).
2. **Wybór źródła i mikrofonu.**
   - Lekkie okno Tafli (`Dialog`, 480 px, róg 16 px) pozwala wybrać:
     - **Co nagrywać:** konkretne okno aplikacji (preferowane — mniejsze ryzyko przypadkowego pokazania innego okna z danymi klienta) albo cały ekran (monitor).
     - **Mikrofon:** domyślny mikrofon systemowy z listą dostępnych wejść i krótkim testem poziomu sygnału.
     - Informację o trybie pracy (np. „Głos + kliknięcia + zdjęcia” na macOS/Windows/Linux X11 albo uczciwy baner „Głos + zdjęcia (bez kliknięć)” na Linuksie Wayland).
3. **Aktywne nagrywanie.**
   - Okno wyboru znika, a nad polem pisania (lub na pasku nad systemem, gdy okno Deska jest w tle) pojawia się kompaktowy pasek stanu z:
     - kropką nagrywania (spokojny znak w kolorze `--rose`, bez nachalnego migania), licznikiem czasu (`tabular-nums`),
     - żywym paskiem poziomu mowy i ostatnim rozpoznanym fragmentem tekstu (jak w `DictationOverlay`),
     - licznikami: **klatki (`4 / 8`)** oraz **kliknięcia (`3`)**,
     - przyciskami **„Stop i podgląd”** (główny `.btn-primary`) oraz **„Anuluj”** (`.btn-quiet`, również skrót `Esc Esc`).
4. **Podgląd przed wysłaniem (bramka jakości i prywatności).**
   - Nagranie **nigdy nie leci w ciemno do agenta**. Otwiera się okno/panel podglądu z:
     - **Edytowalnym transkryptem** (można poprawić literówkę TinyASR lub dopisać szczegół przed wysłaniem),
     - **Siatką wybranych klatek** (miniaturki ze znacznikiem numeru `[Obraz #1]`, czasem `00:04`, opisem klikniętego elementu i kropką miejsca kliknięcia; przycisk `×` na każdej klatce usuwa pojedyncze zdjęcie z natychmiastową przenumeracją `[Obraz #…]`),
     - **Spokojnym paskiem prywatności** (bursztynowy akcent): przypomnienie, że zrzuty mogą zawierać widoczne na ekranie dane klientów (faktury, adresy, maile) — przed wysłaniem usuń klatki, których agent nie powinien widzieć,
     - **Stanem przepełnienia** (gdy uchwycono więcej chwil niż limit 8): jasna informacja, ile podobnych klatek pominięto, z liczbą zachowanych zdjęć,
     - Akcjami: **„Wyślij do agenta”** (`.btn-primary`) i **„Wyrzuć”** (czerwony tekst `.btn-ghost` — natychmiast usuwa pliki z dysku).
5. **Wiadomość wysłana do agenta.**
   - W historii czatu wiadomość użytkownika wygląda jak zwykła wiadomość ze zdjęciami (`.sent-images` + `.bubble.say` z transkryptem i zwartą listą kroków), spójna z elementem „Własny UI 5: wiadomości”.

---

## 2. Ponowne użycie mechanizmów Deska

| Obszar | Co Desk już ma | Jak to ponownie używamy |
| --- | --- | --- |
| **Rozpoznawanie mowy (TinyASR)** | `apps/desktop/src-tauri/src/voice/stt.rs` i `voice/mod.rs` (`MicOwner`, lokalny pomocnik `desk-stt-helper`, `HintProfile::Dictation`, brak chmury) | Dodajemy wariant `MicOwner::Narration`: `shows_words() = true`, `ends_by_silence() = false`, `deaf_to_desk() = true`, profil podpowiedzi `HintProfile::Dictation`. Podczas nagrywania emitujemy częściowy transkrypt na żywo, a po „Stop” finalizujemy pełną wypowiedź i znaczniki czasu segmentów. |
| **Kliknięcia i 7 strażników prywatności** | `apps/desktop/src-tauri/src/screen/replay/`: `record.rs` (`Recorder`), `sensitive.rs` (7 reguł), `mac.rs` (AX + CGEvent), `win.rs` (UIA + `WH_MOUSE_LL`/`WH_KEYBOARD_LL`), `linux.rs` (AT-SPI2 + XInput2) | Uruchamiamy tę samą maszynę stanów `Recorder` w trybie „tylko obserwacja dla narracji” (z przypisaniem czasu `elapsed` do każdego kroku). Działają **wszystkie 7 strażników**: brak pojedynczych znaków (`TypingActivity`), brak odczytu pól haseł, fail-closed dla nieczytelnych pól, wykrywanie nazw haseł/PIN/CVV/SMS/token, filtry Luhn / IBAN / NRB / PESEL z `wipe_string`, blokada menedżerów haseł / terminali / okien zgód / Deska, oraz zakaz wycinków z pól tekstowych. |
| **Zrzuty ekranu** | `screen/capture.rs`, `screen/picture.rs` (macOS ScreenCaptureKit), `screen/win.rs` (`BitBlt` + `any_secret_window_visible`), `screen/linux.rs` (X11 + `has_visible_secret_window`) | Wykorzystujemy istniejące ścieżki przechwytywania z wykluczeniem własnych okien Deska i twardą blokadą przy widocznym menedżerze haseł. Dodajemy opcjonalne kadrowanie do wybranego okna (`target_window_id`). |
| **Załączniki zdjęć w czacie** | `apps/desktop/src/lib/attachments.ts` (`prepareImage`, `renumberMarks`) oraz `apps/desktop/src-tauri/src/chat.rs` (`Attachment::Picked`, `Config::prompt`) | Wybrane klatki trafiają do `ChatPane` jako standardowe `Attachment::Picked` (skalowane do maks. 1568 px na długim boku, JPEG/PNG ≤ 3,75 MB, base64 < 5 MB). Dzięki temu działają identycznie z każdym agentem bez osobnego protokołu. |

### Uczciwe zachowanie na Linuksie Wayland

W `apps/desktop/src-tauri/src/screen/replay/linux.rs` (`check_replay_session`, `wayland_replay_refusal`) Desk już wykrywa sesje Wayland (`WaylandGnome`, `WaylandKde`, `WaylandOther`) i odmawia globalnego nasłuchu kliknięć oraz klawiszy.

Dla „Nagraj ekran i opowiedz” **nie blokujemy całej funkcji na Waylandzie**:
- Desk wykrywa sesję Wayland i od razu w oknie wyboru źródła pokazuje spokojny komunikat: *„Na Waylandzie system nie pozwala odczytywać kliknięć w innych oknach. Nagranie zapisze Twój głos i zdjęcia ważnych zmian ekranu — bez listy kliknięć.”*
- Wyzwalanie klatek opiera się wtedy wyłącznie o detekcję zmiany ekranu (i opcjonalny ręczny przycisk „Zrób klatkę” w pasku nagrywania).
- Same zrzuty na Waylandzie w Etapie 1 mogą korzystać z portalu systemowego `org.freedesktop.portal.ScreenCast` (PipeWire) albo — jeśli portal nie jest dostępny — uczciwie zgłosić brak uprawnień do zrzutu ekranu i zaproponować sesję X11 lub załączenie zrzutów ręcznie.

---

## 3. Wykrywanie ważnych chwil, deduplikacja i limit zdjęć

Aby nie wysyłać agentowi 60 niemal identycznych klatek i nie marnować kontekstu ani tokenów:

1. **Kiedy robimy klatkę:**
   - **Start nagrania (`t = 0`):** pierwsza klatka punktu wyjścia (stan „przed”).
   - **Kliknięcie z Powtórek:** klatka ~150 ms po kliknięciu (`CLICK_SETTLE`, zbieżne z `replay/mac.rs` / `win.rs` / `linux.rs`), żeby uchwycić reakcję interfejsu (otwarte menu, komunikat błędu, przełączona zakładka). Każda taka klatka ma zapisane względne współrzędne kliknięcia `(x, y)` oraz bezpieczną etykietę kontrolki z `Recorder` (nigdy wpisanego hasła ani wartości wrażliwej).
   - **Wyraźna zmiana ekranu:** lekki próbnik co 500 ms porównuje bieżący kadr z ostatnią zapisaną klatką w pamięci RAM za pomocą **dHash 9×8** (64 bity) i prostej średniej różnicy luminancji na siatce 16×9. Klatka trafia do puli, gdy dystans Hamminga > 10 lub zmieniło się > 12% komórek siatki (z minimalnym odstępem 1,2 s między klatkami z samego ruchu).
   - **Ochrona przed menedżerami haseł:** przed i po każdym zrzucie sprawdzamy `secret_windows` (macOS) / `any_secret_window_visible` (Windows) / `has_visible_secret_window` (Linux). Jeśli widoczny jest menedżer haseł lub okno jest zablokowane, klatka jest natychmiast odrzucana i zerowana w pamięci.
2. **Górna granica liczby zdjęć i deduplikacja:**
   - **Domyślny limit: 8 klatek** (konfigurowalny w Ustawieniach w zakresie 4–10, twarde maksimum **10**).
   - Podczas nagrania bufor roboczy może chwilowo zebrać więcej kandydatów (np. do 24 miniaturek w RAM/katalogu tymczasowym sesji), ale przed pokazaniem podglądu (i przy przekroczeniu limitu) uruchamiany jest reduktor:
     1. **Deduplikacja podobieństwa:** pary sąsiednich klatek o dystansie Hamminga ≤ 6 scalane są do jednej (priorytet ma klatka z kliknięciem, w przeciwnym razie nowsza).
     2. **Priorytety przy przepełnieniu (> 8):** zawsze zachowujemy pierwszą klatkę, ostatnią klatkę oraz klatki powiązane z kliknięciami; pozostałe miejsca wypełniają klatki o największej zmianie wizualnej rozłożone równomiernie w czasie.
     3. **Przejrzystość dla użytkownika:** jeśli reduktor odrzucił klatki, na górze siatki w podglądzie stoi komunikat: *„Limit 8 zdjęć osiągnięty — zachowano 8 najważniejszych z 14 uchwyconych chwil (6 podobnych pominięto)”*. Użytkownik może usunąć dowolną klatkę przyciskiem `×` przed wysłaniem.

---

## 4. Zgodność ze wszystkimi agentami przyjmującymi zdjęcia

Pakiet po kliknięciu „Wyślij do agenta” składa się ze standardowego tekstu oraz tablicy `Attachment::Picked` (z `image: base64`), dzięki czemu przechodzi przez istniejącą funkcję `Config::prompt` w `apps/desktop/src-tauri/src/chat.rs`:

| Agent | Jak dostaje zdjęcia w Desku | Zachowanie pakietu „Nagraj ekran i opowiedz” |
| --- | --- | --- |
| **Claude Code** (`claude`) | Bloki `{"type":"image","source":{"type":"base64",...}}` w `stream-json` | Pełne wsparcie (transkrypt + lista kroków + maks. 8–10 zdjęć ≤ 1568 px, < 3,75 MB każde). |
| **Codex** (`codex`) | Prywatne pliki `NamedTempFile` przekazywane przez `--image` (`exec`) lub `app-server` (`rpc.rs`) | Pełne wsparcie — `Config::prompt` automatycznie tworzy tymczasowe pliki obrazów. |
| **Antigravity (`agy`), OpenCode, Mistral Vibe, Gemini (ACP)** | `rpc.begin` / `rpc.receive` z tablicą obrazów + ścieżki załączników | Pełne wsparcie dla wszystkich agentów ACP obsługujących bloki obrazów. |
| **Tryb terminalowy (`mirror`) / agent bez obrazów** | Tylko tekst i ścieżki plików | Przed wysłaniem (w podglądzie) Desk pokazuje jasną informację, że bieżący agent nie odbiera obrazów wprost — można wysłać transkrypt + listę kliknięć + lokalne ścieżki do plików PNG albo przełączyć rozmowę na agenta z obsługą obrazów. |

### Format wiadomości trafiającej do agenta

```text
[Nagranie ekranu i głos · 00:18 · okno: „Panel zamówień — Chrome”]

Wypowiedź:
„Zobacz, jak wchodzę w szczegóły zamówienia i klikam Zapisz rabat, przycisk tylko mruga, a suma u dołu w ogóle się nie przelicza.”

Kroki na ekranie (3):
1. [00:02] Kliknięcie: zakładka „Zamówienie #4821” (Chrome) → [Obraz #1]
2. [00:07] Pole „Rabat (%)” — wpisano tekst (Chrome) → [Obraz #2]
3. [00:11] Kliknięcie: przycisk „Zapisz rabat” (Chrome) → [Obraz #3]
   [00:15] Zmiana ekranu (komunikat walidacji) → [Obraz #4]
```

*(Wartości wrażliwe wykryte przez `sensitive.rs` nigdy nie pojawiają się w opisie kroku — krok opisany jest jako „Pole chronione / dane pominięte”.)*

---

## 5. Prywatność, lokalne przechowywanie i automatyczne usuwanie

- **Lokalny katalog poza projektem:** `support_dir()/narrations/<session-id>/`
  - macOS / Linux: katalog `0700`, pliki `0600` (`create_new(true)`, bez podążania za symlinkami).
  - Windows: ACL wyłącznie dla bieżącego użytkownika (wzorzec z `chat-secrets` / `remote.rs`).
  - Pliki nigdy nie powstają w katalogu repozytorium — `git status`, worktree i Colab nigdy ich nie widzą.
- **Brak wideo i surowego audio na dysku:** próbki PCM 16 kHz trafiają z mikrofonu wyłącznie w RAM do lokalnego pomocnika TinyASR i są zerowane (`wipe_bytes`) po zakończeniu transkrypcji. Na dysk zapisywane są wyłącznie wybrane klatki PNG/JPEG (po weryfikacji `secret_windows`).
- **Automatyczne czyszczenie:**
  - **Wyrzuć / Anuluj / blokada Deska (`DeskLocked`) / blokada ekranu (`ScreenLocked`):** natychmiastowe zatrzymanie nagrania, wyzerowanie buforów `Recorder` i usunięcie katalogu sesji z dysku.
  - **Wysłane pakiety:** automatyczne usuwanie po **7 dniach** (sprzątanie przy starcie aplikacji oraz cyklicznie co godzinę, analogicznie do `pasted/` i `chat-secrets/`). W Ustawieniach można wyczyścić historię nagrań jednym kliknięciem.
- **Ostrzeżenie o danych klientów na zrzucie:** strażnicy Powtórek chronią wpisywane hasła, karty, IBAN i PESEL, ale nie zamażą danych już wyświetlonych w tle na zrzucie ekranu (np. tabela klientów w CRM lub faktura). Dlatego okno podglądu zawsze pokazuje czytelne przypomnienie i pozwala jednym kliknięciem usunąć każdą pojedynczą klatkę przed wysłaniem do modelu.

---

## 6. Plan etapów (po akceptacji makiety)

### Etap 1 — Nagrywanie na komputerze (macOS, Windows, Linux)
1. **Etap 1A — Rdzeń Rust (`apps/desktop/src-tauri/src/screen/narration/`):**
   - Dodanie `MicOwner::Narration` w `voice/mod.rs` i obsługa w `voice/stt.rs` (streaming partial + final bez zamykania ciszą).
   - Orkiestrator sesji narracji łączący `replay::record::Recorder` (kliknięcia + 7 strażników), okresowe próbkowanie ekranu/okna z deduplikacją dHash i limitem 8–10 klatek oraz magazyn `support_dir()/narrations/` z TTL 7 dni i natychmiastowym czyszczeniem po blokadzie/anulowaniu.
   - Obsługa trybu Wayland („głos + zdjęcia bez kliknięć”) i spójne komunikaty brakujących uprawnień (mikrofon, Nagrywanie ekranu, Dostępność / Monitorowanie wprowadzania).
   - Komendy Tauri: `narration_sources`, `narration_start`, `narration_stop`, `narration_discard`, `narration_drop_frame`, `narration_cleanup`.
2. **Etap 1B — Interfejs Desktop (`apps/desktop/src/components/chat/`):**
   - Pozycja „Nagraj ekran i opowiedz” w menu `+ Dodaj` (`chat.tpl.html`) + opcjonalny skrót przy pasku narzędzi pola pisania.
   - Okno wyboru źródła (okno / ekran) i mikrofonu, kompaktowy pasek aktywnego nagrywania oraz okno podglądu przed wysłaniem (edytowalny transkrypt, siatka klatek z usuwaniem i znacznikami kliknięć, stan przepełnienia, ostrzeżenie prywatności, błędy uprawnień / Wayland).
   - Podpięcie gotowego pakietu pod `ChatPane` i standardową ścieżkę `Attachment::Picked`.
3. **Etap 1C — Testy i weryfikacja:**
   - Testy jednostkowe Rust: deduplikacja dHash, przycinanie do limitu 8–10 klatek z zachowaniem klatek kliknięć, zerowanie i usuwanie plików przy `Cancel` / `DeskLocked` / `ScreenLocked`, weryfikacja braku zapisu przy `secret_windows`, tryb Wayland.
   - Testy UI (`vitest`) + `pnpm screens:diff` dla motywów ciemnego, jasnego i wąskiego okna `800×500`.

### Etap 2 — Plik wideo i telefon (osobne wdrożenie)
1. **Import gotowego pliku wideo (`.mp4`, `.mov`, `.webm`):**
   - Ta sama pozycja w `+ Dodaj` (zakładka lub przycisk „Z pliku wideo”) albo upuszczenie wideo na czat.
   - Lokalne wydobycie ścieżki audio (16 kHz mono) → lokalny TinyASR, oraz ekstrakcja kluczowych klatek po zmianie sceny (ten sam algorytm dHash + limit 8–10 zdjęć) → dokładnie ten sam ekran podglądu i wyboru klatek.
2. **Telefon (`apps/mobile`):**
   - Nagranie ekranu lub kamery z komentarzem głosowym (albo wybór krótkiego filmu z galerii iOS/Android).
   - Wyodrębnienie klatek kluczowych i ścieżki audio po stronie telefonu, przesłanie szyfrowanym kanałem do rdzenia Deska na komputerze, lokalna transkrypcja przez TinyASR na komputerze i wstawienie gotowego pakietu do rozmowy.
