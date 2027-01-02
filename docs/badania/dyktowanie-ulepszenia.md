# Globalne dyktowanie: początek zdania, Enter i schowek

Stan z 1.01.2027, kod 2.0.27 (`bd4fa550`). Pomysły pochodzą z OpenBot Wisper (PolyForm Noncommercial): jego kodu nie czytano ani nie kopiowano. Punkty 1 i 2 opisują Deska sprzed zmian; co już zbudowano, mówi punkt 3. Makieta: „Własny UI 10: nakładka dyktowania”, źródło w `docs/mockups/wlasny-ui/dyktowanie`.

## Wnioski

1. **Początek zdania u nas ginie.** Od pierwszego kroku otwierania mikrofonu do jego startu mija na Macu właściciela zwykle około 1,1 s, a w co dziesiątym przypadku ponad 3 s. Dźwięku sprzed startu nie ma skąd odzyskać.
2. Ponad połowa tego czasu to zbędne przygotowania. Można je zrobić wcześniej, bez włączania mikrofonu.
3. Przełączników „Enter po wpisaniu” i „zostaw w schowku” nie ma. Desk nie wkleja, tylko wpisuje znaki, a schowka używa wyłącznie wtedy, gdy wpisać się nie udało.

## 1. Start mikrofonu

### Droga od klawisza do dźwięku

| Krok | Gdzie | Uwagi |
| --- | --- | --- |
| Klawisz | `voice/shortcuts.rs` | `Fn`: zdarzenie AppKit od razu. Prawy Ctrl na Windowsie i X11: odpytywanie co 25 ms |
| `⌥⇧D` | `state/live.tsx:469` | idzie przez okno Deska: najpierw zatrzymanie rozmowy i głosu, dopiero potem `voice_start` |
| Nowy wątek, zgoda systemu | `voice/mod.rs:434`, `voice/mic.rs:487` | |
| Otwarcie strumienia | `mic.rs:112`, `open_input_stream` | za każdym razem od zera |
| „Słucham” | `mic.rs:510` | przy `Fn` dopiero po starcie strumienia |
| Zapas 900 ms (`PRE_ROLL_MS`) | `voice/vad.rs:10` | chroni cichą sylabę **po** starcie mikrofonu, nie to, co padło przed nim |

### Pomiar

Mikrofonu nie włączano. Czasy pochodzą z dziennika macOS (`log show`, podsystem `com.apple.coreaudio`, proces `desk`): 111 prawdziwych startów od 30.12 22:38 do 31.12 23:37, wbudowany mikrofon, pięć procesów Deska.

| Odcinek | Mediana | Co dziesiąty dłuższy niż | Najdłużej |
| --- | ---: | ---: | ---: |
| Pierwsze przygotowanie (`AUHAL` nr 1) | 348 ms | 1088 ms | 5547 ms |
| Drugie przygotowanie (nr 2) | 264 ms | 799 ms | 1548 ms |
| Właściwe przygotowanie (nr 3) | 231 ms | 607 ms | 1321 ms |
| Sam start wejścia | 219 ms | 497 ms | 974 ms |
| **Razem** | **1089 ms** | **3091 ms** | **6326 ms** |

Poniżej 300 ms zmieściło się 9 startów ze 111, powyżej sekundy trwało 59.

`cpal` 0.17.3 tworzy jednostkę audio trzy razy: w `default_input_config`, w `supports_input` i dopiero potem prawdziwą (`coreaudio/macos/device.rs:691, 562, 755`). Dwie pierwsze od razu wyrzuca. To 54% czasu.

Czego pomiar nie mówi:

- Dziennik nie podaje, kto otworzył mikrofon. Są tu też „Mów do Desk” i czat, nie tylko `Fn`.
- W 82 ze 111 przypadków mikrofon zamknął się w ciągu 150 ms od startu. To albo krótkie dyktowania, które przepadły w całości, albo `Fn` naciśnięty do czegoś innego. Nie da się tego rozróżnić.
- Wejście działało ponad sekundę tylko 7 razy. Te starty były szybsze: mediana 360 ms, najdłużej 949 ms.
- Czasu od startu do pierwszej porcji dźwięku nie ma w dzienniku, więc prawdziwa strata jest nieco większa.
- Słuchawek Bluetooth, Windowsa i Linuksa nie zmierzono.

### Co jeszcze gubi słowa (z kodu, bez próby na żywo)

- **`⌥⇧D` mówi „Słucham” za wcześnie.** Nakładka zapala się przed `voice_start` (`live.tsx:494`), więc zachęca do mówienia, gdy mikrofon jeszcze nie działa. Tak samo przy dyktowaniu przez Claude i Antigravity (`native_dictate.rs:2932`): pokazują „Słucham” i udawaną falę, zanim uruchomi się program agenta (do 8 s przy pierwszym razie).
- **Krótkie „tak” przy `Fn` przepada.** `Hold` używa zwykłego progu: co najmniej 300 ms głośnej mowy (`MIN_SPEECH_MS`). Polecenia mają 180 ms i niższy próg głośności (`Vad::for_commands`).
- **Pauza przy trzymanym `Fn`.** Po 950 ms ciszy zdanie jest wpisywane, a nakładka znika, choć mikrofon słucha dalej (`live.tsx:644`). Następne zdanie dokleja się bez spacji, bo spację dodaje tylko `⌥⇧D` (`live.tsx:428`).

### Propozycja

| | Co robi | Pomarańczowa kropka | Ocena |
| --- | --- | --- | --- |
| **A. Przygotowanie bez słuchania** | Desk pamięta urządzenie i format, a jednostkę audio trzyma gotową, lecz niewystartowaną. Po naciśnięciu zostaje sam start | nie powinna się świecić, do potwierdzenia | **polecam, domyślnie** |
| **B. Uczciwy sygnał** | Nakładka od razu mówi „Włączam mikrofon”, a „Słucham” dopiero po pierwszej porcji dźwięku | bez zmian | **polecam, domyślnie** |
| C. Mikrofon jeszcze 20 s po dyktowaniu | Łapie początek następnego zdania. 60 ze 110 startów wypadło mniej niż 30 s po poprzednim | świeci przez te 20 s | przełącznik, domyślnie wyłączony |
| D. Mikrofon włączony stale | Nic nie ginie | świeci zawsze | nie robić: prywatność, bateria, gorszy dźwięk w słuchawkach Bluetooth |

A skraca czas do samego startu, w pomiarze zwykle około 0,2 s, ale to szacunek do sprawdzenia. Nie da zera, dlatego potrzebne jest też B.

Warunki do budowy:

- W `cpal` na Macu samo `build_input_stream` już uruchamia mikrofon (`device.rs:841`), więc „zbuduj i zatrzymaj” zapaliłoby kropkę. A wymaga własnej jednostki przez `coreaudio-rs`, które jest już w zależnościach. Pierwszy, tańszy krok: zapamiętać format i pominąć przygotowanie nr 1.
- Gotową jednostkę wyrzucić po zmianie mikrofonu, zmianie częstotliwości, uśpieniu i zablokowaniu Deska. Gdy się nie uda, droga zostaje taka jak dziś.
- W C dźwięk jest tylko w pamięci, najwyżej ostatnia sekunda, bez rozpoznawania i zapisu. Koniec od razu po zablokowaniu Deska.
- Gdy działa nasłuch „Hej Desk”, mikrofon i tak jest otwarty. `Fn` może przejąć jego strumień zamiast otwierać nowy.
- Przed budową jedna próba na Macu: czy przygotowana jednostka na pewno nie zapala kropki i ile trwa start po zmianie, także w słuchawkach Bluetooth.

## 2. Enter i schowek

### Co jest dziś

| | Mac | Windows | Linux X11 | Linux Wayland |
| --- | --- | --- | --- | --- |
| Skrót poza Deskiem | `Fn`, `⌥⇧D` | Prawy Ctrl, `Alt+Shift+D` | Prawy Ctrl, `Alt+Shift+D` | blokuje system |
| Jak trafia tekst | znaki Unicode do aplikacji | klawisze albo Unicode | klawisze X11 | nie wpisuje do innych programów |
| Gdy się nie uda | schowek i komunikat | schowek i powód | schowek i powód | pole w Desku, a gdy go nie ma, schowek |
| Pole hasła | nie wpisuje i nie kopiuje | tak samo | tak samo | dotyczy tylko pól Deska |
| Kopia w schowku po udanym wpisaniu | nie | nie | nie | nie |
| Enter po wpisaniu | nie | nie | nie | nie |

- Ustawienia mają tylko „Globalne dyktowanie wszędzie” i silnik (`components/DictationSettingsCard.tsx`, `lib/voiceDefaults.ts:468`).
- Jeden tekst może mieć najwyżej 2000 znaków. Dłuższy idzie do schowka.
- Naciskanie klawiszy już jest na każdym systemie (`press_key` w `input.rs`, `win.rs`, `linux.rs`), ale komenda `screen_key` wymaga włączonego sterowania komputerem. Dyktowanie go nie wymaga.

### Usterki obok

- Schowek zapisuje `navigator.clipboard` z połkniętym błędem (`live.tsx:447, 456`), a komunikat i tak mówi „Skopiowano”. Komentarz w `lib/clipboard.ts` mówi, że okno aplikacji samo nie może pisać do schowka. Trzeba użyć `copyText` i mówić „skopiowano” tylko po udanym zapisie.
- „Wpisano” i błędy pokazują się tylko w oknie Deska. Kto dyktuje w innym programie, nie wie, co się stało.
- Na Windowsie i Linuksie nakładka mówi „Puść Fn”, choć klawiszem jest Prawy Ctrl (`lib/bar.ts:331`, `FnHoldIndicator.tsx:53`).
- Gdy Desk jest na wierzchu, widać dwie nakładki naraz: pasek i pigułkę.

### Jak to zbudować

**Enter po wpisaniu** (domyślnie wyłączony):

- Nowy parametr `screen_dictate_insert`, nie osobne wywołanie `screen_key`. Enter sprawdza wtedy to samo okno co tekst i nie wymaga sterowania komputerem.
- Tylko po wpisaniu całego tekstu. Nigdy po błędzie, w polu hasła ani gdy okno się zmieniło.
- Jeden na całe dyktowanie, po puszczeniu klawisza albo drugim `⌥⇧D`. Nie po każdym zdaniu.
- W polach Deska osobna obsługa: dziś tekst tylko wpada do pola.

**Zostaw kopię w schowku** (domyślnie wyłączona):

- Po udanym wpisaniu cały podyktowany tekst, nie ostatnie zdanie. Zapis przez `copyText`.
- Nigdy dla pola hasła. Opis w ustawieniach mówi, że zastępuje to, co było w schowku.

Na Waylandzie oba przełączniki działają tylko w oknie Deska. Ustawienia mają to powiedzieć.

## 3. Stan budowy

Właściciel przyjął makietę 1.01.2027 bez uwag, więc obowiązuje wariant polecany: pasek u góry, oba przełączniki domyślnie wyłączone.

Zbudowane:

- Jedna nakładka ze wszystkimi stanami z makiety i z prawdziwą nazwą klawisza.
- „Słucham” dopiero po pierwszym dźwięku, także przy `⌥⇧D`, Claude i Antigravity.
- Pauza przy trzymanym klawiszu nie zamyka nakładki, zdania dzieli spacja, a krótkie „tak” jest rozpoznawane (próg 180 ms zamiast 300 ms).
- „Enter po wpisaniu” i „Zostaw kopię w schowku”. Enter idzie tylko do okna, które dostało tekst.
- Schowek zapisuje wtyczka systemowa. Gdy zapis się nie uda, Desk to mówi.
- Przy trzymanym Prawym Ctrl tekst czeka na puszczenie klawisza, bo z wciśniętym Ctrl litery byłyby skrótami.
- Pierwszy krok szybszego startu mikrofonu (propozycja A): zapamiętanie formatu wejścia (`SampleFormat` + `StreamConfig`) dla bieżącego urządzenia (TTL 5 min, czyszczone przy błędzie otwarcia i przy zablokowaniu Deska), dzięki czemu kolejne starty pomijają przygotowanie nr 1 (`default_input_config()`), bez trzymania otwartego mikrofonu w tle.

Niezbudowane, z makiety i z propozycji A:

1. Pełne przygotowanie jednostki audio przed naciśnięciem klawisza przez `coreaudio-rs` (pominięcie przygotowań nr 2 i 3). Nadal wymaga osobnej próby sprzętowej z prawdziwym mikrofonem na Macu: czy pomarańczowa kropka się nie zapala i ile trwa start. Do tego czasu początek zdania nadal może ginąć, jeśli ktoś mówi, zanim nakładka pokaże „Słucham”.
2. Wiersz „Mikrofon po dyktowaniu: jeszcze 20 s”. Dopiero gdy szybszy start nie wystarczy. W ustawieniach go nie ma, żeby nie pokazywać przełącznika bez działania.

Przed wydaniem trzeba to sprawdzić głosem na Macu, Windowsie i Linuksie X11.
