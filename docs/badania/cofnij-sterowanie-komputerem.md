# „Cofnij” dla sterowania komputerem

Rozpoznanie techniczne i plan etapów dla funkcji **Cofnij** w sterowaniu komputerem Deska — wzorowanej na [Bungee](https://github.com/...) (Apache-2.0: zapis stanu i recepty odwrócenia przed każdym krokiem, rozróżnienie kroków odwracalnych i nieodwracalnych) i połączonej z **hamulcem Deska** (`docs/SAFETY_BRAKE.md`, `screen/quick/judge.rs`, `screen/quick/risk.rs`).

> **Zakres:** wyłącznie lista kroków sterowania komputerem oraz przycisk „Cofnij” (ostatni krok / do wybranego kroku / całe zadanie) z odczytem wyniku weryfikacji. Bez automatycznych kart „dowodu z testami” pod odpowiedziami.

---

## 1. Po co i zasada działania

Agent wykonuje sekwencję kroków w programach na komputerze (`computer_control` oraz szybkie polecenia `screen/quick/`). Gdy coś pójdzie nie tak, człowiek klika jeden przycisk:

- **Cofnij ostatni** — odwraca ostatni odwracalny krok.
- **Cofnij do tego kroku** — odwraca kroki w odwrotnej kolejności (od najnowszego) aż do wskazanego punktu.
- **Cofnij całe zadanie** — odwraca wszystkie odwracalne kroki aż do najbliższej granicy nieodwracalnej (lub początku zadania).

### Model z Bungee + hamulec Deska

1. **Przed każdym krokiem (pre-snapshot):** rdzeń zapisuje lekki podpis celu (`Target` / `mark` z `judge.rs` / `risk.rs`), poprzedni stan kontrolki (`Value` — np. stan checkboxa, zaznaczona zakładka, aktywne okno, albo dla pola tekstowego długość/hasz lub kopia w pamięci RAM z wykluczeniem pól haseł) oraz **receptę odwrócenia** (`UndoRecipe`).
2. **Klasyfikacja odwracalności:**
   - **Odwracalny** — ma konkretną receptę odwrócenia i nie przekracza granicy zewnętrznej (np. wpisanie tekstu w polu, przełączenie checkboxa/przełącznika, przełączenie zakładki/okna, przewinięcie, zapis lokalnego pliku z kopią zapasową).
   - **Nieodwracalny (granica hamulca)** — wysłanie wiadomości/formularza, płatność, publikacja, trwałe usunięcie. Zanim taki krok się wykona, **zatrzymuje go hamulec Deska** i pyta właściciela (karta zgody „Latarnia”). Po wykonaniu na liście kroków staje się **twardą granicą cofania**: nie można cofnąć ani tego kroku, ani kroków sprzed niego bez jawnego ostrzeżenia (cofanie zatrzymuje się na tej granicy).
3. **Po cofnięciu (weryfikacja):** rdzeń ponownie odczytuje okno (`observe` / `judge::seen`) i porównuje stan z oczekiwanym:
   - **Cofnięto i sprawdzone** — stan kontrolki/okna zgadza się ze stanem sprzed kroku.
   - **Nie udało się cofnąć automatycznie** — okno zostało zamknięte, przeniesione, zmienione przez użytkownika albo aplikacja nie przyjęła operacji. Desk nie zgaduje i nie klika na ślepo — pokazuje jasny komunikat „Okno się zmieniło — sprawdź ręcznie” i zatrzymuje dalsze cofanie kaskadowe.

---

## 2. Co da się cofnąć na macOS, Windows i Linux

Poniższa tabela zestawia możliwości obecnych adapterów (`computer/native.rs` dla macOS, `computer/win.rs` dla Windows UI Automation, `computer/linux.rs` dla Linux AT-SPI2).

| Rodzaj kroku | Jak odwrócić (`UndoRecipe`) | macOS (AX) | Windows (UIA) | Linux (AT-SPI2) | Weryfikacja po cofnięciu |
| --- | --- | --- | --- | --- | --- |
| **Wpisanie tekstu (`Type`)** | Przywrócenie poprzedniej wartości (`AXValue` / `ValuePattern.SetValue` / `EditableText.set_text_contents`) lub `Cmd+Z` / `Ctrl+Z` gdy pole nie wspiera zapisu bezpośredniego. **Nigdy dla pól haseł** (`AXSecureTextField` / `IsPassword`). | Tak (AXValue; fallback `Cmd+Z`) | Tak (`ValuePattern`; fallback `Ctrl+Z`) | Częściowo (`EditableText`; w Electron/GTK4 często tylko `Ctrl+Z`) | Porównanie `mark` / długości i hasza pola (`judge::Value::Field`) |
| **Checkbox / przełącznik / radio (`Click` na kontrolce stanu)** | Ponowne przełączenie do zapisanego `prev_state` (`0`/`1`, `TogglePattern`, `AccessibleAction`) lub kliknięcie poprzedniego radio. | Tak (`AXValue` + `AXPress`) | Tak (`TogglePattern` / `SelectionItemPattern`) | Tak (`State::Checked` + `do_action`) | Odczyt `state` (`on` / `off`) z `judge::Listed` |
| **Przełączenie zakładki (`Tab` / `Click` na `AXTab`)** | Wybór poprzednio aktywnej zakładki po jej nazwie/indeksie. | Tak (`AXRadioButton`/`AXTab`) | Tak (`TabItem` + `SelectionItemPattern`) | Tak (`PageTab`) | Sprawdzenie aktywnej zakładki w `judge::tabs` |
| **Przełączenie okna / aplikacji (`Open` / `Focus`)** | Przywrócenie fokusu na poprzednie okno (`previous_app`, `previous_window_id`). Jeśli `Open` uruchomiło nową aplikację — tylko powrót fokusu (bez zabijania procesu, żeby nie utracić danych użytkownika). | Tak (`AXRaise` / `NSRunningApplication`) | Tak (`SetForegroundWindow` / UIA `SetFocus`) | Częściowo (X11: `wmctrl`/EWMH tak; Wayland: ograniczone przez kompozytor) | Odczyt aktywnego PID i tytułu okna |
| **Przewinięcie (`Scroll`)** | Przewinięcie w przeciwnym kierunku (lub przywrócenie pozycji paska `AXScrollBar` / `ScrollPattern`). | Tak (przybliżone / `AXValue` suwaka) | Tak (`ScrollPattern.SetScrollPercent`) | Częściowo (przewinięcie odwrotne) | Porównanie widocznych elementów (`judge::seen`) |
| **Zapis pliku lokalnego (np. `Cmd+S` / eksport do pliku w projekcie)** | Jeśli Desk zna ścieżkę pliku (np. przez narzędzie lub obserwowany tytuł dokumentu w projekcie): kopia sprzed zapisu w tymczasowym buforze sesji (RAM / `desk2-runtime/undo/` z limitem rozmiaru) i przywrócenie pliku. Jeśli ścieżka nieznana — **nieodwracalne automatycznie**. | Tak (gdy ścieżka znana) | Tak (gdy ścieżka znana) | Tak (gdy ścieżka znana) | Porównanie hasza pliku na dysku |
| **Skrót klawiszowy (`Key`)** | Zależnie od skrótu: `Cmd+B`/`Ctrl+B`, `Cmd+V` → `Cmd+Z`/`Ctrl+Z`; nieznany skrót → oznaczony jako **brak automatycznego cofania** (tylko ręcznie). | Częściowo (`Cmd+Z`) | Częściowo (`Ctrl+Z`) | Częściowo (`Ctrl+Z`) | `judge::seen` (czy okno wróciło do poprzedniego `mark`) |

### Czego NIE da się cofnąć (zawsze granica hamulca)

| Kategoria | Przykłady | Dlaczego | Rola hamulca Deska |
| --- | --- | --- | --- |
| **Wysłanie na zewnątrz** | Kliknięcie „Wyślij” w poczcie, Slacku, formularzu WWW, `Enter` w komunikatorze | Dane opuściły komputer — nie da się ich cofnąć. | Zatrzymuje PRZED wykonaniem (`Kind::Send`). |
| **Płatność i zamówienie** | „Kup teraz”, „Zapłać”, „Potwierdź przelew” | Skutek finansowy po stronie serwera. | Zatrzymuje PRZED wykonaniem (`Kind::Pay`). |
| **Publikacja** | „Opublikuj”, „Udostępnij”, „Merge”, „Deploy” | Widoczne dla innych osób lub w produkcji. | Zatrzymuje PRZED wykonaniem (`Kind::Publish`). |
| **Trwałe usunięcie** | „Usuń na zawsze”, opróżnienie Kosza, usunięcie rekordu w CRM/bazie | Brak lokalnego kosza lub brak kopii. | Zatrzymuje PRZED wykonaniem (`Kind::Delete`). |
| **Pola haseł i aplikacje chronione** | Menedżery haseł, okna zgód systemowych, pola `AXSecureTextField` | Desk celowo nigdy nie odczytuje ani nie przechowuje ich wartości (`native.rs::keeps_secrets`). | Zablokowane lub poza zakresem cofania. |
| **Aplikacje „ślepe” (canvas / gry / RDP)** | Okna bez drzewa dostępności (`risk.rs::BLIND`) | Brak odczytu stanu przed i po kroku — nie da się zweryfikować cofnięcia. | Oznaczane jako „Nie do sprawdzenia — sprawdź ręcznie”. |

---

## 3. Integracja z `screen/quick/judge.rs`, `risk.rs` i hamulcem

Desk ma już niemal wszystkie klocki potrzebne do bezpiecznego „Cofnij”:

1. **Rozpoznawanie kroków nieodwracalnych (`judge.rs` + `risk.rs`):**
   - `judge::words_risk`, `judge::risky`, `judge::risk_under`, `judge::risk_key` i `judge::risk_text` już klasyfikują akcje na `Kind` (wysłanie, płatność, publikacja, usunięcie).
   - Przed wykonaniem kroku `risk.rs` zwraca `Assessment::Risk(Risk)` → hamulec Deska pokazuje kartę zgody „Latarnia”.
   - Jeśli użytkownik zatwierdzi taki krok, dziennik kroków zapisuje go z flagą `reversibility: Irreversible { brake_kind, approved_at }`. Taki wpis zamyka możliwość cofania kroków wcześniejszych jednym kliknięciem („granica cofania”).
2. **Podpis stanu przed i po (`judge::View`, `judge::Listed`, `judge::seen`):**
   - `judge::Listed` już ma `state` (`on`, `off`, `empty`, `filled`, `disabled`, `password`) oraz sesyjny `mark` (hasz wartości pola, bez ujawniania treści w logach).
   - Dla `UndoRecipe` dla zwykłych (nie-hasłowych) pól tekstowych przechowujemy poprzedni tekst wyłącznie w pamięci procesu (nigdy na dysku, czyszczony po zamknięciu sesji lub po 30 minutach), a do interfejsu przekazujemy tylko krótki podgląd zmiany (np. „puste → `Faktura 04/2027`”).
   - Po wykonaniu recepty cofającej wywołujemy `observe` i porównujemy `mark` oraz `state` z pre-snapshotem. Zgodność = **Cofnięto i sprawdzone**; rozbieżność lub brak okna = **Nie udało się cofnąć automatycznie**.
3. **Wspólny format kroków z `screen/replay/`:**
   - `screen/replay/target.rs` już umie odnajdywać kontrolkę po nazwie i roli (nie po kruchych współrzędnych). Ten sam `Target` służy do odnalezienia kontrolki podczas cofania — nawet jeśli okno lekko się przesunęło.
4. **Bezpieczeństwo i zgody (`computer/mod.rs`):**
   - Cofanie inicjuje **wyłącznie człowiek** w oknie Deska (lokalny gest — kliknięcie przycisku „Cofnij”), nigdy sam agent przez MCP.
   - Jeśli sterowanie jest w pauzie (`Esc Esc`), przycisk „Cofnij” nadal może być wywołany przez człowieka po świadomym kliknięciu (albo wymaga wznowienia — do decyzji w etapie 1; rekomendacja: kliknięcie „Cofnij” przez człowieka jest lokalnym gestem i działa od razu, ale nie wznawia agenta).

---

## 4. Ograniczenia i ryzyka

- **Zmiany zewnętrzne (użytkownik lub aplikacja zmieniła stan):** jeśli po kroku agenta człowiek ręcznie dopisał tekst lub zamknął kartę, cofnięcie musi wykryć rozbieżność `mark` i przerwać z komunikatem „Okno się zmieniło — sprawdź ręcznie”, zamiast nadpisać pracę człowieka.
- **Kaskadowe cofanie („Cofnij do tego kroku” / „Cofnij całe zadanie”):** wykonuje się zawsze od końca (LIFO). Jeśli dowolny krok po drodze nie przejdzie weryfikacji, cofanie zatrzymuje się natychmiast na tym kroku, żeby nie zostawić aplikacji w niespójnym stanie.
- **Wayland na Linuksie:** przełączanie fokusu między oknami bywa blokowane przez kompozytor (GNOME/KDE) — w takim przypadku krok `Focus` jest oznaczany jako „Przywróć okno ręcznie”.
- **Prywatność:** poprzednie wartości pól nigdy nie trafiają do logów ani na dysk; dla pól `password` / aplikacji z `keeps_secrets()` zapisujemy jedynie fakt wykonania kroku bez możliwości cofnięcia wartości.

---

## 5. Etapy wdrożenia

| Etap | Zakres | Pliki (docelowo) | Weryfikacja |
| --- | --- | --- | --- |
| **Etap 0 (bieżący)** | Analiza techniczna + klikalna makieta HTML do akceptacji właściciela. | `docs/badania/cofnij-sterowanie-komputerem.md`, `docs/mockups/cofnij-sterowanie-komputerem/` | Akceptacja makiety przez właściciela. |
| **Etap 1: Dziennik kroków i pre-snapshot w rdzeniu** | Struktura `UndoJournal` (w pamięci, per sesja), zapis `UndoRecipe` przed `computer::act`, oznaczanie granicy hamulca (`Irreversible`). | `apps/desktop/src-tauri/src/computer/undo.rs`, `computer/mod.rs`, `screen/quick/risk.rs` | Testy jednostkowe na atrapach (`fake adapter`): kolejność LIFO, granica hamulca, brak zapisu dla haseł. |
| **Etap 2: Wykonywanie cofania i weryfikacja** | Komenda Tauri `computer_undo(step_id / last / all)`, odtwarzanie na macOS (AX), Windows (UIA) i Linux (AT-SPI2), weryfikacja przez `judge::seen` / `mark`. | `computer/undo.rs`, `computer/native.rs`, `computer/win.rs`, `computer/linux.rs`, `computer/tauri_bridge.rs` | Testy jednostkowe + ręczny odbiór na bezpiecznym dokumencie testowym (TextEdit / Notepad). |
| **Etap 3: Interfejs w Desku** | Panel/sekcja kroków sterowania komputerem w stylu „Nici” (`@desk2/ui`), przyciski „Cofnij ostatni / do tego kroku / całe zadanie”, stany w trakcie i po weryfikacji. | `apps/desktop/src/components/computer/`, `packages/ui/` | `pnpm check:changed` + `pnpm screens:diff` (jasny, ciemny, 800×500). |
