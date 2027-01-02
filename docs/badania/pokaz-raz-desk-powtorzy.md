# Pokaż raz, Desk powtórzy

Data: 1.01.2027. Gałąź `wf/automaty/pokaz-raz-makieta`. Makieta: „Pokaż raz, Desk powtórzy” (`docs/mockups/pokaz-raz`), wersja 1, **przyjęta przez właściciela 1.01.2027**.

**O co chodzi.** Właściciel robi coś raz, na przykład eksport raportu. Desk zapisuje kroki i potem powtarza je skrótem, głosem albo przyciskiem, bez agenta. Agent wchodzi tylko na prośbę, gdy program się zmienił.

Podstawa: kod Deska i dokumentacja systemów. **Niczego tu nie próbowano na żywo.** Lista prób jest na końcu. Ścieżki względem `apps/desktop/src-tauri/src/screen`.

## Stan budowy

Zrealizowane po stronie rdzenia (Etap 0, Etap 1 i Etap 2):

| Co | Gdzie |
| --- | --- |
| Doprecyzowana reguła hamulca (rzeczowniki nawigacyjne tylko dla zakładek, pozycji menu i wierszy listy; przyciski akcji bez zmian) | `quick/judge.rs` |
| Stały identyfikator elementu na trzech systemach | `Thing::id` w `quick/judge.rs`, odczyt w `quick/tree.rs`, `win.rs`, `linux.rs` |
| Szukanie celu: dokładnie jeden albo żaden | `replay/target.rs` |
| Kolejne kroki, zgoda hamulca, powody zatrzymania | `replay/play.rs` |
| Zapis, po jednym pliku na powtórkę (+ opcjonalne obrazki przycisków `0600`) | `replay/store.rs` |
| Filtry danych wrażliwych (hasło/PIN/CVV/SMS/token, karta/IBAN/NRB/PESEL z sumą kontrolną, programy zakazane, `Site` z `AXURL`/`AXDocument`, czyszczenie buforów w pamięci) | `replay/sensitive.rs` |
| Maszyna stanów nagrywania (bez pojedynczych znaków, bufor najazdu na wyścig okna, wykrywanie przeciągania, limit 10 min) | `replay/record.rs` |
| Prawdziwe `Hands` na macOS (`MacHands`), odczyt `Site` od przeglądarki, wątek nagrywania i podpięcie pod `guard.rs` / `lock.rs` | `replay/mac.rs`, `guard.rs`, `lock.rs` |
| Komendy Tauri (`replay_*`, tylko okno `main` w ACL) i zdarzenia dla paska (`replay://state`, `replay://play`, 700 ms + klik człowieka w oknie/pasku) | `replay/mod.rs`, `lib.rs`, `build.rs`, `capabilities/default.json` |

Nie ma jeszcze: interfejsu zakładki „Powtórki” i widoków paska (Etap 3), „Pokaż nowy przycisk” / „Poproś agenta” (Etap 4), nagrywania i `Hands` na Windowsie oraz Linuksie X11 (Etap 5). Część specyficzna dla macOS (`#[cfg(target_os = "macos")]` w `replay/mac.rs` i `guard.rs`) wymaga kompilacji na Macu przy scalaniu. Inaczej niż w planie niżej: zamiast `expect` krok ma `quiet` (po naciśnięciu nic nie było widać) i `to` (stan pola wyboru po kliknięciu, żeby drugie kliknięcie go nie odznaczyło), a pole z tekstem człowieka jest nadpisywane tylko wtedy, gdy coś w nim stało także przy nagraniu (`replace`).

Po przeglądzie bezpieczeństwa: zgoda obejmuje jeden rodzaj ryzyka i jeden element, a nie tylko teksty okna. Skrót klawiszowy idzie tylko do tego samego okna i pola co przy nagraniu. Element ze strony WWW, okno z pytaniem i każdy skrót klawiszowy pamiętają adres strony (`site`). „Na pewno nie ma strony” (`nowhere`) i „nie wiadomo” (`unknown`) to dwa różne stany: przy drugim kroku nie da się nagrać ani powtórzyć. `MacHands` podają `nowhere` tylko dla programu, który na pewno nie pokazuje strony (nie jest przeglądarką, brak `AXWebArea`, pełny odczyt) i biorą adres wyłącznie od przeglądarki (`AXDocument` okna i `AXURL` głównego `AXWebArea`), nigdy z treści strony ani z pola adresu.

## Wnioski

1. **Powtarzanie jest w dużej części gotowe.** Krótkie polecenia (`quick/`) już znajdują element po nazwie, naciskają go przez dostępność, sprawdzają skutek i pytają o ryzykowne rzeczy. Brakuje trwałego zapisu celu, kolejki kroków i nagrywania.
2. **Klawiszy nie nagrywamy wcale.** Tekst bierzemy z pola, gdy człowiek z niego wyjdzie. Hasło nie ma wtedy skąd trafić do zapisu.
3. **Powtórka nie zajmuje myszy tam, gdzie program na to pozwala.** `Node::press` i `invoke_control` naciskają bez ruszania kursorem.
4. **Gdy nie ma dokładnie jednego celu, Desk staje.** Współrzędnych nie ma w zapisie, więc nie da się kliknąć „w to samo miejsce”.
5. **Zgoda jest przy każdej powtórce.** Nagranie nie jest zgodą na przyszłość.
6. **Dzisiejsze reguły ryzyka trzeba najpierw doprecyzować.** `judge::words_risk` szuka początków słów, więc zakładka „Zamówienia” liczy się jak zakup (`zamow`), „Przelewy” jak przelew, a „Usunięte” jak usuwanie. Przy jednym poleceniu to drobiazg. W codziennej powtórce pytałoby za każdym razem.

## Co już jest, a czego brakuje

| Potrzeba | Jest | Brakuje |
| --- | --- | --- |
| Odczyt okna | `quick/tree.rs`, `win.rs`, `linux.rs` → `judge::View` | stały identyfikator elementu w `Thing` |
| Co leży pod punktem | `ax::at`, `risk::click` (Mac), `ElementFromPointBuildCache` (`win.rs`) | to samo na Linuksie; wspólna funkcja w `ScreenPlatform` |
| Jeden cel po nazwie | `View::only`, `judge::choose` | rodzaj, okno i sąsiedzi jako dodatkowe warunki |
| Naciśnięcie i sprawdzenie skutku | `quick/run.rs` (`run`, `again`, `effect`), `quick/cross.rs` | uruchamianie serii |
| Kliknięcia i klawisze człowieka | `guard.rs`: monitor na Macu i haki na Windowsie, dziś tylko do zatrzymywania | przekazanie zdarzeń do nagrywania; na X11 źródło kliknięć |
| Hasła | `Node::secret`, `keys::password_field`, `refuse_unless_field` | nic |
| Zakazane programy | `programs::closed`, `native::protected_app` | nic |
| `Esc Esc`, przejęcie myszy | `guard.rs`, `frame::moved_away` | nic |
| Pierścień i pasek | `freefall/marks.rs`, `DrawingOverlay` | stany z makiety |
| Obrazek celu | `capture.rs`, tylko Mac | zrzuty na Windowsie i Linuksie |

## Nagrywanie

Desk nasłuchuje tylko po naciśnięciu „Zacznij nagrywać” i przestaje po „Zakończ”, `Esc Esc`, zablokowaniu ekranu albo Deska oraz po 10 minutach bez kroku.

### Z czego powstaje krok

| Człowiek | W zapisie |
| --- | --- |
| Klika element | nazwa, rodzaj, okno i sąsiedzi elementu |
| Wpisuje tekst | jedna wartość pola po wyjściu z niego, nigdy pojedyncze klawisze |
| Naciska skrót z `⌘`, `Ctrl` albo `Alt`, Enter, Tab, strzałkę | sam skrót |
| Kopiuje i wkleja | `⌘C` i `⌘V`, bez zawartości schowka |
| Przechodzi do innego programu | „Otwórz program …” |
| Wchodzi w pole hasła | krok „wpisujesz Ty”, bez treści i bez liczby znaków |
| Przewija | nic. Przy powtórce Desk sam przewinie do celu |
| Przeciąga, rysuje | nagrywanie mówi, że tego nie powtórzy |

**Wyścig.** Kliknięcie „Zapisz” zamyka okno, więc element może zniknąć, zanim Desk o niego zapyta. Dlatego Desk czyta element już wtedy, gdy kursor nad nim zwolni, a przy wciśnięciu przycisku sprawdza tylko, czy punkt leży w tej samej ramce. Gdy nie zdążył, krok ma znak „pokaż cel jeszcze raz”. Desk nie zgaduje.

### Systemy

| | Zdarzenia | Element | Uwagi |
| --- | --- | --- | --- |
| macOS | istniejący `NSEvent.addGlobalMonitor…`: dostaje kopie i nie może nic zmienić | `AXUIElementCopyElementAtPosition` (`ax::at`), `AXFocusedUIElement` | Dostępność i Monitorowanie wejścia. Obrazek celu wymaga Nagrywania ekranu, bez niego reszta działa |
| Windows | istniejące `WH_MOUSE_LL` i `WH_KEYBOARD_LL` | UI Automation | W samym haku nie wolno czytać okna. Hak, który nie zdąży (najwyżej 1 s), Windows usuwa bez słowa, a wtedy przestaje działać także `Esc Esc`. Hak oddaje punkt do kolejki, czyta inny wątek |
| Linux X11 | XInput2, zdarzenia `RawButtonPress` i `RawKeyPress` | AT-SPI, punkt dopasowany do ramek odczytanego okna | dziś `guard.rs` odpytuje tylko klawiaturę co 20 ms, kliknięć nie widzi |
| Linux Wayland | nie | odczyt działa | Desk nie słyszy tam `Esc` ani kliknięć w cudzych oknach. Przycisk „Nagraj kroki” jest wyłączony, z wyjaśnieniem |

Zdarzenia samego Deska mają `LIVE_EVENT_TAG` i nie trafiają do nagrania. Tak samo kliknięcia w oknie i pasku Deska.

### Hasła i dane wrażliwe

Kolejne zabezpieczenia, każde działa bez pozostałych:

1. **Żadnych znaków w nagraniu.** Z klawiatury przechodzą tylko skróty i klawisze sterujące. Zwykły znak znaczy „ktoś pisze” i jest odrzucany w tej samej funkcji, w której przyszedł.
2. **Pole chronione nie jest czytane.** macOS: `AXSecureTextField`, `AXProtectedContent` oraz `IsSecureEventInputEnabled`. Windows: `IsPassword`. Linux: rola `PasswordText`.
3. **Brak odpowiedzi znaczy „hasło”.** Tak już działają `win.rs` i `refuse_unless_field`.
4. **Nazwa pola.** Hasło, PIN, CVV, kod z SMS, token: takie pole jest krokiem człowieka, także gdy program nie oznaczył go jako chronione.
5. **Treść pola.** Numer karty, IBAN i PESEL (z poprawną sumą kontrolną) nie są zapisywane. Krok dostaje „Zapytaj przed startem” bez podpowiedzi.
6. **Całe programy.** Menedżery haseł, okna systemowych zgód i terminale: nagrywanie pomija wszystko, co się w nich dzieje.
7. **Obrazek** obejmuje tylko przycisk. Dla pól nie powstaje, bo mogłoby być w nim widać treść.

Zostaje ryzyko, którego nie usuniemy: program, który rysuje pole hasła sam i nazywa je na przykład „Dane 2”. Dlatego po nagraniu człowiek widzi wszystkie zapisane teksty, zanim zacznie używać powtórki.

## Zapis kroków

Jeden plik JSON na powtórkę w danych aplikacji (`replays/<id>.json`), obrazki obok, prawa tylko dla właściciela. Nie synchronizuje się i nie trafia do dziennika.

```json
{
  "version": 1, "id": "raport-faktur", "name": "Raport faktur dla księgowej",
  "keys": "ctrl+alt+f", "voice": "zrób raport faktur",
  "steps": [
    { "do": "open", "app": "com.example.sprzedaz" },
    { "do": "press", "target": {
        "app": "com.example.sprzedaz", "window": "Faktury", "role": "AXButton",
        "names": ["Eksportuj CSV"], "id": "exportCsv", "web": false,
        "path": ["AXScrollArea"], "near": ["Miesiąc", "Przekaż księgowej"] } },
    { "do": "type", "target": { "role": "AXTextField", "names": ["Miesiąc"] }, "text": "grudzień 2026", "ask": true, "replace": true },
    { "do": "yourself", "target": { "role": "AXTextField", "names": ["Hasło do poczty"], "secret": true } }
  ]
}
```

- **Role i nazwy są te same co w `judge`**, już wspólne dla trzech systemów. Nagranie działa jednak tylko w systemie, w którym powstało, bo programy inaczej nazywają swoje części.
- **`id`**: `AXIdentifier`, `AutomationId`, a na Linuksie `accessible-id`. Pomaga, ale nie wystarcza. Microsoft wymaga, by `AutomationId` był ten sam w każdym uruchomieniu i języku, lecz nie musi być jedyny i nie każdy program go podaje. Strony często losują identyfikatory, więc przy `web: true` liczy się słabiej.
- **Nie zapisujemy `Thing::key`.** Na Macu żyje razem z oknem, a na Windowsie zawiera miejsce i rozmiar (`element_key`). Tak samo `RuntimeId`, które system może użyć ponownie.
- **`quiet` i `to`**: czego powtórka ma się spodziewać po kroku. Bez nich czeka na widoczną zmianę, a gdy jej nie ma, staje.
- **Zmienne części nazw.** Tytuł „Faktury (37)” porównujemy bez liczb i dat.

### Szukanie celu

1. Ten sam program i okno, a gdy czeka okno z pytaniem, tylko ono.
2. Ta sama rola i dokładnie ta sama nazwa po `judge::norm`. **Literówek, które wybacza mowa, tu nie wybaczamy.**
3. Gdy pasuje kilka: `id`, potem `path`, potem sąsiedzi.
4. Zostaje dokładnie jeden, włączony i odczytany do końca (`View::complete`): naciśnij. W każdym innym przypadku czekaj do limitu kroku, potem przewiń listę, a na końcu stań.

Przycisk bez nazwy, na przykład sama ikona, wymaga `id` albo jednoznacznych sąsiadów. Inaczej Desk mówi już przy nagrywaniu, że tego kroku nie powtórzy. **Obrazek nigdy nie wybiera celu sam.** Pokazuje człowiekowi i agentowi, jak cel wyglądał.

## Powtarzanie

Dla każdego kroku: blokada i pauza Deska, program na wierzchu, nieznane okno, cel, ryzyko, naciśnięcie, oczekiwany skutek. Nowy krok zaczyna się dopiero po skutku poprzedniego, a nie po stałym czasie.

- **Krok nigdy nie jest ponawiany sam.** Gdy skutku nie widać, mógł się jednak udać (`Report::unsure`). Drugie naciśnięcie mogłoby wysłać coś dwa razy.
- **Nieznane okno zatrzymuje powtórkę**, także gdy cel widać pod spodem. Typowy przykład: „Plik już istnieje. Zastąpić?” przy drugim eksporcie. Odpowiada człowiek. „Dokończ” tylko sprawdza, czy okno zniknęło.
- **Ruch myszy** zatrzymuje i Desk sam nie wraca, tak jak przy rysowaniu. Krótkie drgnięcie się nie liczy, a ruch zaraz po kliknięciu „Uruchom” jest pomijany, dopóki ręka nie odpocznie. `Esc Esc` kończy.
- **Wpisywanie** ustawia całą wartość pola. Gdy w polu stoi coś innego niż przy nagraniu, Desk staje i pyta.
- **Jedna powtórka naraz.** Gdy agent steruje ekranem, powtórka czeka na jego koniec.

### Gdy cel zniknął

- **„Pokaż nowy przycisk”**: przezroczyste okno Deska nad programem łapie kliknięcie, więc program go nie dostaje. Wystarcza na trzech systemach i nie wymaga haka, który kasuje zdarzenia. Desk pokazuje „A zamiast B?” i dopiero po zgodzie zmienia zapis.
- **„Poproś agenta”**: dostaje opis tego kroku, obrazek celu i listę elementów tego jednego okna (`quick::look`, bez treści pól). Nie dostaje pozostałych kroków, wartości ani narzędzia do klikania. Zwraca jedną propozycję. Zatwierdza człowiek.
- Nowy cel przechodzi tę samą ocenę ryzyka. Gdy „Zapisz” zostanie zastąpione przez „Wyślij”, krok zacznie pytać o zgodę.

## Hamulec

Reguły poleceń z `brake/` tu nie pasują, bo nie ma polecenia do przeczytania. Ryzyko ocenia `quick/judge.rs`, a kartę pokazuje ten sam `ConsentCard` ze znakiem „Hamulec”.

- **Ocena jest w chwili powtórki**, z nazw, które program ma teraz. Znak „Zawsze pyta o zgodę” na liście kroków to tylko zapowiedź. Wyłączyć się go nie da, także przez zmianę opisu kroku.
- **Pytają**: wysyłanie, płatność, publikacja, usuwanie, zastępowanie pliku, zgody, instalacja, przycisk bez nazwy oraz „OK” i „Dalej” pod ryzykownym tekstem.
- **Karta mówi, co się stanie, z tekstów okna**: odbiorca, załącznik, kwota. Gdy okna nie da się odczytać do końca, nie ma na co się zgodzić i powtórka staje.
- **Zgoda obejmuje jeden krok przez 30 sekund** (`judge::SURE`) i to samo okno z tymi samymi tekstami (`judge::asked`). Inaczej pyta jeszcze raz. Nie ma „Zawsze”.
- **Zgodę daje tylko człowiek** przyciskiem w oknie albo pasku Deska. Powiedziane „tak” nie wystarcza, tak samo zgoda sprzed startu. Przyciski działają po 700 ms.
- **Gdy nie ma kto odpowiedzieć**, powtórka staje przed tym krokiem, a sprawa czeka na Starcie.
- **Agent nie uruchamia powtórek w pierwszych etapach.** Inaczej nagrana seria byłaby drogą obok hamulca.

**Zmiana reguł (etap 0).** Dla zakładek, pozycji menu i wierszy listy pełna nazwa z krótkiej listy rzeczowników („Zamówienia”, „Przelewy”, „Usunięte”, „Wysłane”, „Aktualizacje”) nie jest ryzykiem. Przyciski zostają bez zmian. To rozluźnia hamulec dla wszystkich krótkich poleceń i kroków agenta, więc wymaga osobnego przeglądu i testów w `judge.rs`.

## Skrót i głos

- Skrót idzie przez `freefall/shortcut.rs`. Zajęty skrót jest odrzucany od razu, z nazwą tego, co go używa.
- Komenda głosowa musi mieć co najmniej dwa słowa, być inna niż pozostałe i nie zaczynać się jak szybkie polecenie („kliknij”, „otwórz”, „wpisz”). `quickCommands.ts` porównuje ją w całości, bez wybaczania literówek.
- Gdy krok ma „Zapytaj przed startem”, pole pokazuje się także po skrócie i po głosie.

## Etapy po akceptacji makiety

| Etap | Co | Gotowe, gdy |
| --- | --- | --- |
| 0 | Nazwy, które nie są ryzykiem; stały identyfikator w `judge::Thing` na trzech systemach | „Zamówienia” jako zakładka nie pyta, przycisk „Zamów” pyta |
| 1 | Zapis kroków, szukanie celu i powtarzanie w Ruście, na atrapie okna jak w `judge.rs` | brak celu, dwa cele, nieznane okno i ryzyko zatrzymują; nic nie jest naciskane dwa razy |
| 2 | Nagrywanie na Macu, pasek, pola haseł | nagranie z logowaniem nie ma hasła w pliku, w dzienniku ani w pamięci po zakończeniu |
| 3 | Zakładka „Powtórki”: lista, edycja, pytanie przed startem, skrót i głos | trzy prawdziwe powtórki właściciela działają w Desk Dev |
| 4 | „Pokaż nowy przycisk” i „Poproś agenta” | zmieniony przycisk naprawia się jednym kliknięciem |
| 5 | Windows, potem Linux X11 | te same próby na maszynach testowych |

Mac może wyjść po etapie 4. Poza zakresem na początek: uruchamianie o godzinie, przeciąganie, powtórki z telefonu, kroki warunkowe i pętle.

## Do sprawdzenia próbą

- Czy odczyt pod kursorem zdąży przed zamknięciem okna: Chrome, Excel, program Electron, enova365 na Windowsie.
- Ile programów właściciela podaje nazwy przycisków. Od tego zależy, czy funkcja się przyda. Zacząć od listy rzeczy, które naprawdę powtarza.
- Chrome i programy Electron włączają pełne drzewo dostępności dopiero po prośbie. Czy pierwszy krok po starcie programu nie trafi na puste okno.
- Zapis pliku: systemowe okno „Zapisz” na Macu należy czasem do osobnego procesu.
- Czy ustawienie wartości pola przez dostępność uruchamia sprawdzanie w formularzach na stronach. Jeśli nie, potrzebne jest wpisanie klawiszami.
- Jak często „jeden cel albo stop” staje niepotrzebnie.

## Źródła

- Apple: [monitor zdarzeń innych programów](https://developer.apple.com/documentation/appkit/nsevent/addglobalmonitorforevents(matching:handler:)), [bezpieczne wpisywanie, TN2150](https://developer.apple.com/library/archive/technotes/tn2150/_index.html), [identyfikator elementu](https://developer.apple.com/documentation/appkit/nsaccessibilityprotocol/accessibilityidentifier()), [układ](https://developer.apple.com/design/human-interface-guidelines/layout)
- Microsoft: [hak klawiatury i jego limit czasu](https://learn.microsoft.com/en-us/windows/win32/winmsg/lowlevelkeyboardproc), [AutomationId, IsPassword i RuntimeId](https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-automation-element-propids), [ElementFromPoint](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomation-elementfrompoint)
- Linux: [XInput2, RawEvent](https://www.x.org/releases/current/doc/inputproto/XI2proto.txt), [AT-SPI, identyfikator elementu](https://gnome.pages.gitlab.gnome.org/at-spi2-core/libatspi/method.Accessible.get_accessible_id.html)
- Desk: `docs/SAFETY_BRAKE.md`, `docs/COMPUTER_USE.md`, `docs/badania/klikanie-przeglad.md`, `docs/badania/rysowanie-po-ekranie.md`
