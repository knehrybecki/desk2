# Powtórki z pracy agenta: zrobił raz w przeglądarce, potem działa bez modelu

Data: 2.01.2027. Pozycja planu: `plan-1a2d7a1ce78-26`. Gałąź: `wf/automaty/powtorki-z-agenta-makieta`. Makieta: `docs/mockups/powtorki-z-pracy-agenta/index.html` (artefakt `powtorki-z-pracy-agenta-przegladarka-bez-596b11`, wersja 1, **zaakceptowana przez właściciela 2.01.2027**).

**O co chodzi.** Rozszerzenie funkcji „Pokaż raz, Desk powtórzy” (`docs/badania/pokaz-raz-desk-powtorzy.md`). Gdy agent raz wykonał zadanie w przeglądarce Deska (np. wypełnił formularz, złożył zlecenie albo pobrał raport), człowiek może kliknąć **„Zapisz jako powtórkę”** pod zakończoną turą. Od tej pory to samo zadanie uruchamia się bez modelu, bez zużywania limitu, w tym samym silniku, edytorze, na tej samej liście (`Automatyzacje → Powtórki`) i z tym samym hamulcem bezpieczeństwa co zwykłe Powtórki.

**Stan wdrożenia:** Etapy 1–4 zaimplementowane na tej gałęzi (ślad w RAM + stabilne cele w `browser_page.js`/`browser_tool.rs`, filtr danych klienta w `sensitive.rs`, czysty moduł `replay/trace.rs`, `BrowserHands` w `replay/browser.rs` + wspólny `play.rs` z `Verify`/`NoConfirmation` i hamulcem `brake::page::check`, karta zapisu w czacie + kreator `AgentSaveReplayDialog`, odznaka `Z agenta` i Etap 4 „Wskaż na stronie” / „Zapytaj agenta” w `Automatyzacje → Powtórki`). Etap 5 (wsadowe CSV) pozostaje na kolejne wydanie.

---

## 1. Jak dziś działają wywołania `browser` agenta i dlaczego nie wystarczą do powtórki

Przeglądarka obok czatu działa przez narzędzie MCP `browser` (`CLI_NAME = "mcp__desk__browser"` w `apps/desktop/src-tauri/src/browser_tool.rs`), które wykonuje skrypt `apps/desktop/src-tauri/src/browser_page.js` w natywnych kartach WebView (`apps/desktop/src-tauri/src/native_browser.rs`: `WKWebView`, `WebView2`, `WebKitGTK`).

Dziś w trzech miejscach zapisuje się tylko tyle, ile potrzeba do rozmowy i dziennika:

1. **Ulotne referencje `ref` w `browser_page.js`.** Funkcja `refOf(el)` nadaje elementowi numer `${input.page}-${mem.next++}` (np. `3-12`) i trzyma go w `window.__deskBrowser.byRef` (`Map<string, WeakRef<Element>>`). Po przeładowaniu strony, przejściu na inny adres albo ponownym wyrenderowaniu SPA numer `3-12` znika lub wskazuje na zupełnie inny element.
2. **Pamięć tymczasowa `MEMORY.seen` w `browser_tool.rs`.** Przechowuje wyłącznie `HashMap<ref, name>` na potrzeby `browser_tool::readable` (żeby w czacie było widać „Kliknął «Kup»” zamiast `3-12`). Nie zapisuje roli, kontekstu, sąsiadów, ścieżki ani efektu kroku.
3. **Dziennik działań `mcp.rs::log_action`.** Pomija kroki czysto odczytowe (`browser_tool::only_looks`: `snapshot`, `find`, `read`, `scroll`, `wait`, `tabs`, `screenshot`), a w `browser_tool::loggable` zamienia wpisany tekst na `"(N characters)"`. Z dziennika nie da się odtworzyć kroku, i słusznie — dziennik nie jest miejscem na dane z formularzy.

### Jak uchwycić stabilny cel elementu zamiast `ref`

Podczas wykonywania każdego kroku zmieniającego stan (`open`, `click`, `type`, `press`, `select`, `back`, `forward`, `reload`, `wait`) `browser_page.js` już znajduje konkretny węzeł DOM w `target()`. W tym samym wywołaniu powinien zwrócić **stabilny opis celu** zgodny z modelem `Target` z `screen/replay/target.rs`:

| Pole | Skąd pochodzi w `browser_page.js` / `browser_tool.rs` | Uwagi bezpieczeństwa i stabilności |
| --- | --- | --- |
| `site` | `sensitive::site_from_url(&tab.url)` z `native_browser::Tab` | Wyłącznie `scheme://host[:port]` od przeglądarki, nigdy z treści strony i bez parametrów zapytania czy poświadczeń. |
| `page_path` | Znormalizowana ścieżka URL (np. `/zlecenia/nowe`, z maskowaniem dynamicznych ID/UUID) | Służy do kontekstu i rozróżnienia podstron w obrębie jednej domeny. |
| `role` | `kindOf(el)` / `roleOf(el)` (`button`, `link`, `textbox`, `combobox`, `checkbox`, `radio`, `switch`, `tab`, `menuitem`) | Ten sam zestaw semantycznych ról co w `browser_page.js`. |
| `names` | `nameOf(el)`: `aria-labelledby`, `aria-label`, `<label>`, `placeholder`, `title`, tekst kontrolki | Porównywane dokładnie po `norm()`, bez wybaczania literówek. |
| `id` | `data-testid` / `name` / `id` elementu | Odrzucamy losowe identyfikatory frameworków (`:r1a:`, UUID, `mui-123`, `ember456`). Jak w `target.rs` dla `web: true`, `id` jest tylko dodatkowym rozstrzygnięciem przy remisie. |
| `path` | Do 3 najbliższych kontenerów semantycznych (`form`, `dialog`, `nav`, `main`, `fieldset`, `section`, `table`) | Zgodne z `target.rs::PATH = 3`. |
| `near` | Do 3 najbliższych nazw innych **kontrolek** (pola, przyciski, zakładki) | Nigdy tekstów danych, wierszy tabeli ani linków — żeby nazwiska klientów i kwoty nie trafiały do opisu celu. |
| `secret` | `el.type === "password"`, `autocomplete` (`*password*`, `one-time-code`, `cc-*`) lub `sensitive::is_password_field_name(&names)` | Jeśli `true`, wartość wpisana przez agenta/człowieka **nie trafia nawet do bufora śladu w RAM** (zerowana przez `sensitive::wipe_string`). |
| `to` / `value` | Dla przełączników stan docelowy (`checked` / `not checked`), dla `select` widoczna etykieta opcji | Zapobiega odznaczeniu już zaznaczonego pola przy powtórce. |
| `effect` | Co zmieniło się po kroku: zmiana URL, komunikat w `[role="status"]` / `[role="alert"]`, nowy nagłówek, pobrany plik z `native_browser::downloads` | Podstawa do automatycznego kroku weryfikacji efektu. |

**Bufor śladu wyłącznie w pamięci RAM (`BrowserTrace` w `browser_tool.rs`).** Każdy czat ma lekki bufor dla bieżącej (i ostatniej zakończonej) tury agenta. Bufor:
- nigdy nie jest zapisywany na dysk sam z siebie,
- jest czyszczony przy zamknięciu sesji (`browser_tool::session_closed`), przy blokadzie Deska (`stop_on_lock`) oraz po rozpoczęciu nowej tury (z zachowaniem ostatniej zakończonej tury do czasu kolejnej pracy w przeglądarce),
- jest dostępny wyłącznie dla okna głównego Tauri (ten sam ACL co `replay_*` w `build.rs` i `capabilities/default.json`).

---

## 2. Zawsze na jawne kliknięcie, nigdy automatycznie i nigdy dla nieudanej próby

Zasady uruchamiania zapisu:

1. **Tylko po udanej turze agenta.** Przycisk **„Zapisz jako powtórkę”** pojawia się na karcie podsumowania pracy w przeglądarce (pod zwiniętą Nicią zakończonej odpowiedzi agenta) wyłącznie wtedy, gdy:
   - tura zakończyła się powodzeniem (nie została przerwana, zatrzymana przez `Esc` ani zakończona błędem),
   - w turze wystąpił co najmniej jeden udany krok zmieniający stan w przeglądarce Deska (`open` + co najmniej jedna interakcja `click`/`type`/`select`/`press` lub pobranie pliku),
   - w buforze śladu istnieje co najmniej 1 krok po oczyszczeniu.
2. **Brak przycisku przy nieudanej próbie.** Jeśli agent zatrzymał się błędem, nie znalazł elementu, człowiek odrzucił zgodę hamulca albo przerwał odpowiedź, przycisk nie pojawia się wcale (a bufor śladu dla tej tury nie jest oferowany do zapisu).
3. **Zero automatyzmu i zero wyskakujących okien.** Desk nigdy nie zapisuje powtórki sam i nie otwiera kreatora po skończonej turze. Człowiek świadomie klika „Zapisz jako powtórkę” i przechodzi krótki kreator przeglądu kroków przed zapisem.

---

## 3. Oczyszczanie śladu, wykrywanie pól zmiennych i blokada danych wrażliwych

Logika oczyszczania żyje w osobnym, czystym module Rust (`screen/replay/trace.rs`), w pełni testowanym jednostkowo bez WebView i bez ekranu.

### 3.1. Automatyczne oczyszczanie śladu (pomijanie pomyłek i cofnięć)

| Wzorzec w śladzie agenta | Co robi oczyszczanie |
| --- | --- |
| `snapshot`, `find`, `read`, `screenshot`, `tabs`, `scroll`, `wait` bez potwierdzenia | Usuwane (przy powtórce silnik sam przewija do celu i czeka na załadowanie). |
| Wywołania zakończone błędem (`isError: true` lub „The step did not work”) | Usuwane — nieudane próby nie wchodzą do powtórki. |
| Wielokrotne `type` w to samo pole pod rząd (korekta literówki, poprawka formatu) | Scalane do jednego kroku z ostatnią wartością. |
| Wielokrotne `select` na tej samej liście pod rząd | Scalane do ostatniego wyboru. |
| `click` przełącznika włącz → wyłącz (powrót do stanu sprzed kroku) | Para usuwana jako cofnięta pomyłka. |
| `open A` → natychmiast `open B` bez interakcji na `A` | Zostaje tylko `open B`. |
| Nawigacja w ślepą uliczkę (`click X` → `back` bez efektu na docelowej stronie) | Para usuwana jako pomyłka. |
| `reload` przed ponownym udanym krokiem | Zbędne `reload` usuwane, jeśli kolejny krok nie wymagał odświeżenia. |

W kreatorze zapisu odrzucone kroki nie znikają po cichu — stoją w zwiniętym wierszu **„Pominięte pomyłki (N)”**, który można rozwinąć, żeby zobaczyć, co Desk posprzątał.

### 3.2. Wykrywanie pól zmiennych („Zapytaj przed startem”)

Dla każdego kroku `type` i `select` klasyfikator proponuje przełącznik **`ask: true` („Zapytaj przed startem”)**, gdy spełniony jest dowolny warunek:

- **Daty i okresy**: pole `input[type="date" | "month" | "week" | "time"]`, etykieta zawierająca słowa (`data`, `miesiąc`, `rok`, `okres`, `od`, `do`, `termin`) lub wartość pasująca do daty / miesiąca (`2027-01-02`, `02.01.2027`, `styczeń 2027`).
- **Dane osoby, klienta lub zamówienia**: etykieta zawierająca (`klient`, `nazwisko`, `imię`, `odbiorca`, `kontrahent`, `e-mail`, `telefon`, `adres`, `miasto`, `kod pocztowy`, `nip`, `nr zamówienia`, `nr faktury`, `numer przesyłki`, `tytuł`, `uwagi`).
- **Wyszukiwanie i filtry**: `role="searchbox"` lub etykieta (`szukaj`, `filtr`, `fraza`, `kod produktu`).
- **Kwoty i ilości**: etykieta (`kwota`, `cena`, `ilość`, `liczba`, `waga`, `rabat`).
- **Listy wyboru (`select` / `combobox`)**: domyślnie oznaczone jako proponowane do pytania lub łatwe do przełączenia jednym kliknięciem w kreatorze (np. kurier, status, magazyn).

Człowiek widzi w kreatorze dokładnie, które pola będą pytane przed startem, może to zmienić dla każdego kroku i widzi, czy w pliku zapisze się podpowiedź (ostatnia wartość), czy pole zostanie puste.

### 3.3. Blokada zapisywania haseł i danych klientów (`sensitive.rs`)

Powtórki z agenta korzystają z **tego samego modułu `screen/replay/sensitive.rs`** (i rozszerzają go o reguły danych klientów w przeglądarce):

1. **Hasła i kody jednorazowe** (`type="password"`, `autocomplete`, `sensitive::is_password_field_name`: hasło, PIN, CVV, kod z SMS, OTP, 2FA, token, klucz API):
   - Krok zamienia się automatycznie w `Act::Yourself { target }` („Twój krok — wpisujesz Ty”).
   - Wartość jest zerowana w RAM (`sensitive::wipe_string`) i nigdy nie trafia do kreatora ani do `replays/<id>.json`.
   - Walidator `Recording::check()` odrzuca każdy plik, w którym `secret == true` stoi na `Act::Type` zamiast `Act::Yourself`.
2. **Dane finansowe i PESEL** (`sensitive::contains_sensitive_data`: karta płatnicza Luhn, IBAN / 26-cyfrowy NRB Mod 97, PESEL z datą i sumą kontrolną):
   - Wartość jest automatycznie wycinana (`text: ""`), krok dostaje wymuszone `ask: true` bez podpowiedzi oraz wyraźną plakietkę „Wartość ukryta — wpiszesz przed startem”.
3. **Dane osobowe i kontaktowe klientów** (nowy filtr `sensitive::contains_customer_pii` + lista etykiet pól klienta):
   - Adresy e-mail, numery telefonów, numery NIP oraz pola oznaczone jako dane klienta (imię i nazwisko, ulica/adres) w trybie z agenta dostają domyślnie `ask: true` z **pustą wartością** (bez zapisywania danych konkretnego klienta z pierwszej sesji w pliku JSON).
   - Człowiek widzi w kreatorze komunikat „Dane klienta ukryte (wpiszesz przed startem)”.
4. **Strony chronione i rozszerzenia**:
   - Karty rozszerzeń (`hidden_from_agents` w `native_browser.rs`), strony bez znanego `http(s)` origin (`Site::Unknown`) i menedżery haseł są całkowicie pomijane.

---

## 4. Weryfikacja efektu po wysłaniu / zapisie (bez ponawiania drugi raz)

Zgodnie z nadrzędną zasadą z `screen/replay/play.rs` (*„what was pressed counts as done before anybody knows whether it worked”*), krok wysyłki/zapisu **nigdy nie może zostać kliknięty drugi raz**, bo spowodowałoby to duplikat zamówienia, przelewu albo zgłoszenia.

### Jak działa krok weryfikacji (`Act::Verify` / `expect` na kroku)

1. **Podczas pracy agenta**: po kliknięciu przycisku kończącego (np. „Zapisz zlecenie”, „Wyślij”, „Zatwierdź”, „Eksportuj CSV” lub `submit: true`) `browser_tool.rs` sprawdza, co potwierdziło sukces w oknie przeglądarki:
   - tekst w elemencie `[role="status"]`, `[role="alert"]`, komunikacie/tostach albo nowym nagłówku (`Expect::Text`, np. `"Zlecenie zostało zapisane"` — ze zdjętymi numerami zleceń i datami, jak `same_title`),
   - zmiana ścieżki URL (np. `/zlecenia/nowe` → `/zlecenia/potwierdzenie`, `Expect::UrlPath`),
   - pojawienie się ukończonego pliku w `native_browser::downloads` (`Expect::Download`).
2. **W kreatorze zapisu**: Desk dokłada na końcu (lub po kroku zapisu) czytelny krok **„Sprawdź potwierdzenie na stronie”** z wykrytym warunkiem. Człowiek może go edytować lub usunąć.
3. **Podczas powtórki**:
   - Przed kliknięciem przycisku wysyłki działa hamulec bezpieczeństwa (`Turn::Ask` — zgoda człowieka na ten jeden raz).
   - Po kliknięciu licznik kroku `at` rośnie **natychmiast** przed sprawdzeniem efektu.
   - Silnik czeka do limitu (domyślnie 10 s) na potwierdzenie.
   - Jeśli pojawi się błąd strony (`[role="alert"]` z komunikatem błędu) → `Turn::Stop(Why::Problem { text })`.
   - Jeśli minie czas bez potwierdzenia → `Turn::Stop(Why::NoConfirmation { expected })`.
   - Ekran zatrzymania mówi wprost: **„Kliknięto «Wyślij», ale strona nie pokazała potwierdzenia. Powtórka zatrzymana — Desk nie kliknie drugi raz, żeby nie wysłać podwójnie.”** Oferuje **„Otwórz kartę i sprawdź”** oraz **„Zamknij”**, **bez przycisku „Ponów ten krok”**.

---

## 5. Jeden wspólny silnik, edytor, lista i hamulec bezpieczeństwa

### 5.1. Wspólny format pliku `replays/<id>.json` (kompatybilny wstecz z v1)

Zamiast tworzyć osobny katalog albo osobny format dla powtórek z przeglądarki, rozszerzamy istniejącą strukturę `Recording` (`screen/replay/mod.rs`) polami opcjonalnymi z `#[serde(default)]`:

```json
{
  "version": 1,
  "id": "zlecenie-kuriera-dpd",
  "name": "Nowe zlecenie kuriera DPD",
  "origin": { "kind": "agent", "agent": "claude", "createdAt": 1798914600000 },
  "engine": "browser",
  "keys": "ctrl+alt+d",
  "voice": "zlecenie kuriera",
  "steps": [
    { "do": "navigate", "url": "https://nadaj.dpd.example/zlecenia/nowe", "site": { "at": "https://nadaj.dpd.example" } },
    { "do": "type", "target": { "app": "desk-browser", "site": { "at": "https://nadaj.dpd.example" }, "window": "Nowe zlecenie", "role": "textbox", "names": ["Odbiorca"], "web": true, "path": ["form"], "near": ["Telefon", "Kod pocztowy"] }, "text": "", "ask": true, "replace": true },
    { "do": "select", "target": { "app": "desk-browser", "site": { "at": "https://nadaj.dpd.example" }, "window": "Nowe zlecenie", "role": "combobox", "names": ["Typ paczki"], "web": true, "path": ["form"], "near": ["Waga (kg)"] }, "value": "Standard do 31,5 kg", "ask": true },
    { "do": "yourself", "target": { "app": "desk-browser", "site": { "at": "https://nadaj.dpd.example" }, "window": "Autoryzacja", "role": "textbox", "names": ["Kod z SMS"], "web": true, "secret": true } },
    { "do": "press", "target": { "app": "desk-browser", "site": { "at": "https://nadaj.dpd.example" }, "window": "Nowe zlecenie", "role": "button", "names": ["Zatwierdź i wyślij zlecenie"], "web": true, "path": ["form"], "near": ["Anuluj"] } },
    { "do": "verify", "site": { "at": "https://nadaj.dpd.example" }, "expect": { "kind": "text", "text": "Zlecenie zostało utworzone" } }
  ]
}
```

- Stare nagrania bez `origin` i `engine` wczytują się domyślnie jako `origin: manual`, `engine: desktop` — zero migracji plików.
- Nowe akcje (`Navigate`, `Select`, `Verify`) trafiają do tego samego `enum Act`, walidowanego w `Recording::check()`.

### 5.2. Wspólny silnik powtarzania (`Play` + `BrowserHands`)

Silnik `screen/replay/play.rs` jest już oderwany od systemu operacyjnego przez trait `Hands`. Dodajemy implementację **`BrowserHands`** (`screen/replay/browser.rs`), która:
- wykonuje kroki bezpośrednio na karcie `native_browser.rs` przez `browser_page.js` (bez udziału modelu, bez klucza API, bez zużywania limitu),
- **działa identycznie na macOS, Windows i Linux (także na Waylandzie!)**, bo nie wymaga globalnych haków systemowych ani dostępności OS — cała obsługa dzieje się w osadzonym WebView Deska,
- w trybie normalnym otwiera/używa karty w przestrzeni właściciela (`OWNER_SESSION = "desk"`), dzięki czemu korzysta z jego istniejących logowań,
- zatrzymuje się natychmiast na `Esc Esc`, blokadzie Deska, pauzie albo kliknięciu „Zatrzymaj”,
- **używa tego samego hamulca bezpieczeństwa**: przed każdym kliknięciem przycisku albo wysłaniem formularza wywołuje `browser_tool::pressed` + `brake::page::check` (oraz sprawdzenie nazw z `judge::risky` dla spójności), i jeśli wykryje ryzyko (płatność, usunięcie, publikacja, wysyłka, nieznana strona), zwraca `Turn::Ask` → ta sama karta **Latarnia** (`ConsentCard`), opóźnienie 700 ms (`CONSENT_WAIT`), wymóg kliknięcia człowieka (`CONSENT_CLICK`), brak opcji „Zawsze”, oraz ponowna weryfikacja `asChecked()` przed samym kliknięciem.

### 5.3. Wspólna lista, edytor i „Zapytaj agenta”

- **Lista `Automatyzacje → Powtórki`** (`ReplaysView.tsx`): powtórki z agenta stoją na tej samej liście co nagrane ręcznie. Różnią się subtelną odznaką pochodzenia (`Z agenta` + ikona przeglądarki) w wierszu i szczegółach.
- **Edytor kroków** (`ReplayStepRow.tsx`): ta sama pionowa nić z numerami, ta sama edycja opisu, tekstu, przełącznika „Zapytaj przed startem”, skrótu klawiszowego i komendy głosowej.
- **„Zapytaj agenta”, gdy strona się zmieniła**: gdy `BrowserHands` nie znajdzie dokładnie jednego elementu (`Why::Missing` albo `Why::Several`), powtórka staje przed krokiem (niczego nie klika). Człowiek ma dwa przyciski: **„Wskaż na stronie”** (odpowiednik „Pokaż nowy przycisk” w osadzonej przeglądarce) albo **„Zapytaj agenta”**. Agent dostaje **wyłącznie opis tego jednego kroku oraz zrzut kontrolek bieżącej strony (bez wartości pól, bez haseł i bez pozostałych kroków)** — zwraca jedną propozycję nowego celu, którą człowiek zatwierdza jednym kliknięciem przed aktualizacją powtórki.

### 5.4. Etap późniejszy: uruchomienie wsadowe dla wierszy CSV

Model pól zmiennych (`ask: true`) otwiera naturalnie uruchomienie wsadowe bez przeprojektowywania formatu powtórki:
- W oknie „Przed startem” (lub z przycisku „Uruchom z pliku CSV” w szczegółach) człowiek wskazuje plik `.csv` (np. lista 25 przesyłek albo faktur).
- Desk mapuje kolumny CSV na kroki `ask: true` (automatycznie po nazwach nagłówków + ręczna korekta) i pokazuje podgląd pierwszych wierszy.
- Powtórka wykonuje wiersze po kolei, z paskiem postępu (`Wiersz 4 z 25`), raportem per wiersz (`gotowe` / `zatrzymane`) i twardym zatrzymaniem przy pierwszym braku potwierdzenia (`Why::NoConfirmation`), żeby żaden wiersz nie został powtórzony dwa razy.
- Hamulec bezpieczeństwa pozostaje aktywny dla każdego ryzykownego kroku — decyzja o trybie zgody przy wsadzie (np. osobna zgoda na wiersz vs jawne potwierdzenie partii dla bezpiecznych zapisów) zostanie doprecyzowana przed etapem CSV.

---

## 6. Plan etapów po akceptacji makiety

| Etap | Zakres | Gotowe, gdy |
| --- | --- | --- |
| **Etap 1: Ślad i oczyszczanie (rdzeń Rust)** | Rozszerzenie `browser_page.js` o zwracanie stabilnego deskryptora celu i efektu kroku; bufor `BrowserTrace` w RAM w `browser_tool.rs` (czyszczony na lock/close); moduł `replay/trace.rs` (oczyszczanie pomyłek, wykrywanie `ask`, integracja z `sensitive.rs` + filtr danych klienta `contains_customer_pii`). | Testy jednostkowe pokrywają: stabilny cel bez `ref`, usunięcie pomyłek/cofnięć, zerowanie haseł i wycięcie kart/IBAN/PESEL/e-mail/telefonu; brak zapisu śladu na dysk bez kliknięcia. |
| **Etap 2: Wspólny schemat i silnik `BrowserHands`** | Rozszerzenie `Recording`/`Act` o opcjonalne `origin`, `engine` oraz `Navigate`, `Select`, `Verify`; implementacja `BrowserHands` w `screen/replay/browser.rs` na `native_browser.rs` + `browser_page.js`; podpięcie hamulca `brake::page::check` + `asChecked()`; `Why::NoConfirmation` bez ponawiania kroku. | Powtórka przeglądarkowa działa bez modelu na testowej stronie lokalnej; zmiana przycisku, brak potwierdzenia lub błąd strony zatrzymują bez podwójnego kliknięcia; hamulec blokuje płatność/wysyłkę/usunięcie. |
| **Etap 3: Interfejs czatu, kreator zapisu i `Automatyzacje → Powtórki`** | Przycisk „Zapisz jako powtórkę” pod udaną turą z przeglądarką (ukryty przy błędzie/przerwaniu); kreator zapisu (kroki, zwinięte pominięte pomyłki, przełączniki „Zapytaj przed startem”, ukryte dane wrażliwe, krok potwierdzenia); odznaka `Z agenta` na liście Powtórek; formularz startu i ekran zatrzymania z „Zapytaj agenta”. | Pełna ścieżka w Desk Dev: agent wypełnia formularz w przeglądarce → człowiek klika „Zapisz jako powtórkę” → uruchamia bez modelu z nowymi danymi → hamulec pyta przed wysłaniem → weryfikuje potwierdzenie. |
| **Etap 4: Naprawa kroku („Zapytaj agenta” / „Wskaż na stronie”)** | Handoff pojedynczego kroku do agenta przy zmianie strony (z pełną izolacją pozostałych kroków i wartości) oraz wybór nowego elementu kliknięciem w karcie przeglądarki Deska. | Po zmianie nazwy przycisku na stronie powtórka staje, agent proponuje nowy cel, człowiek zatwierdza i powtórka przechodzi. |
| **Etap 5 (późniejszy): Uruchomienie wsadowe z CSV** | Import CSV, mapowanie kolumn na kroki `ask: true`, podgląd wierszy, wykonanie sekwencyjne z raportem i zatrzymaniem przy braku potwierdzenia. | Plik CSV z 5 wierszami wykonuje się po kolei bez modelu, zapisuje raport sukcesów/błędów i nie dubluje wiersza przy braku potwierdzenia. |

---

## 7. Ryzyka i pytania otwarte do właściciela

1. **Rozszerzenie definicji „danych klienta” do automatycznego ukrywania.** Poza hasłami, kartami, IBAN i PESEL (już w `sensitive.rs`), proponujemy automatycznie czyścić domyślną wartość dla pól wyglądających na e-mail, telefon, NIP i nazwisko odbiorcy. Czy dla własnych danych stałych (np. zawsze ten sam adres nadawcy firmy) wystarczy przełącznik w kreatorze, czy lepiej zostawiać jawne wartości z oznaczeniem „Sprawdź przed zapisem”?
2. **Która karta przeglądarki przy starcie powtórki?** Domyślnie proponujemy otwieranie nowej karty w przeglądarce właściciela (`desk`, z jego logowaniami), żeby powtórka nigdy nie nadpisała strony, którą człowiek akurat czyta. Czy w edytorze potrzebna jest opcja „użyj już otwartej karty tej samej strony” (np. gdy system ERP wymaga otwartej sesji)?
