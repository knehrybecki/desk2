# Rysowanie myszą i płynne przewijanie

Data: 1.01.2027. Gałąź `wf/wyglad/rysowanie-ekran-makieta`. Makieta: „Własny UI 11: rysowanie i płynne przewijanie” (`docs/mockups/wlasny-ui/rysowanie`), wersja 2, przyjęta przez właściciela 1.01.2027.

**O co chodzi.** Właściciel, 1.01.2027, po wersji 1: „z rysowaniem to chodziło o rysowanie np. w Paincie albo płynne przesuwanie scroll”. Czyli Desk sam prowadzi mysz: rysuje w cudzym programie i płynnie przewija. Wersja 1 (strzałki i podpisy nad pulpitem) była złym zrozumieniem pomysłu. Jej analiza jest w commicie `b406092f`; nie wracać bez prośby.

Podstawa: kod Deska, kod BlueSki i dokumentacja Microsoftu. **Nic tu nie było próbowane na żywo.** Rzeczy do próby są na końcu.

## Stan budowy

Zbudowane na tej gałęzi, niewydane:

| Co | Gdzie |
| --- | --- |
| Pociągnięcie i przewijanie, przycisk puszczany w `Drop` | `screen/stroke.rs`, na `Hand` z ręki telefonu |
| Polecenia `screen_draw`, `screen_scroll`, `screen_window_box` | `screen/mod.rs` |
| Akcje agenta `draw` i `scroll` (także `until`) w „Ekranie na żywo” | `lib/liveDraw.ts`, `lib/screenLive.ts`, `lib/liveSession.ts` |
| Zgoda, licznik kresek, pauza i dokończenie w pasku | `DrawingOverlay`, `lib/bar.ts`, `routes/bar.tsx` |
| Pierścień na płótnie; na Windowsie i Linuksie poprawione miejsce, skala i zrzuty | `freefall/marks.rs`, `freefall/window.rs` |
| Krótkie polecenie „przewiń w dół” przesuwa się płynnie (Mac) | `screen/quick/run.rs` |

Jeszcze nie ma: „Cofnij rysunek”, „Przewijaj powoli”, `draw` i `scroll` z `until` w `computer_control`. Inaczej niż w planie niżej:

- poprawka tego samego rysunku pyta drugi raz,
- **rysunek pyta o zgodę w każdym trybie**, także przy „Działaj bez pytania”. Kreska z jednego punktu to kliknięcie, a kreska, która wraca na początek, też nim bywa,
- przed zgodą i przed każdą kreską rdzeń mówi, czy na jej początku albo końcu leży coś, co przyjmuje naciśnięcie (`screen_under`, reguły w `judge::met`): przycisk, link, pole, komórka, klikalny obrazek albo cokolwiek z ryzykowną nazwą. **Gdy czegoś nie da się odczytać, Desk nie rysuje.** Programy bez dostępności odpadają, a każda kreska trwa o ten odczyt dłużej (do zmierzenia),
- kolor albo pędzel musi być przy kliknięciu tym samym elementem w tym samym miejscu okna, na który człowiek się zgodził, także gdy nie ma nazwy. Przycisk typu Usuń albo Wyślij podany jako kolor zatrzymuje rysunek przed pytaniem,
- na Windowsie liczy się każdy element, który ma wzorzec naciśnięcia (Invoke, Toggle, SelectionItem, ExpandCollapse), a na Linuksie każdy, który ma czynność inną niż wzięcie fokusu albo menu. Także rodzaje, których krótkie polecenia nie znają. Przycisk, który program rysuje sam i nikomu o nim nie mówi, wygląda jak płótno i żaden odczyt tego nie rozróżni. Dlatego, gdy miejsce nie ma nazwy, zgoda mówi „Program nie podaje, co jest w tym miejscu. Zezwól tylko wtedy, gdy to naprawdę płótno”, a gdy nazwa zniknie już po zgodzie, rysunek się zatrzymuje. Programów, w których się nie rysuje, pilnuje `programs::may_draw`,
- gdy okno się tylko przesunęło, „Rysuj dalej” przesuwa rysunek razem z nim. Inny rozmiar okna kończy rysunek.

## Wnioski

1. **Agent nie umie dziś ani rysować, ani przeciągać.** Ma kliknięcie, ruch, pisanie i klawisze (`LiveAction` w `lib/screenLive.ts`, `Action` w `computer/mod.rs`).
2. **Przewija skokami.** „Ekran na żywo” naciska Page Down, `computer_control` przewija stronę albo trzy ząbki kółka naraz, a krótkie polecenie „przewiń w dół” ustawia suwak od razu w nowym miejscu (`Scrolled::go` w `quick/tree.rs`).
3. **Najtrudniejsze części już są.** Ręka telefonu (`screen/remote_hand.rs`) na Macu, Windowsie i X11 umie wcisnąć przycisk, ruszać myszą z wciśniętym i przewijać drobno. Brakuje drogi od agenta, planu kresek i zabezpieczeń.
4. **Jedna zgoda na cały rysunek**, ograniczona do płótna. Pytanie przy każdej kresce byłoby nie do zniesienia, a zgoda bez granic zbyt szeroka.
5. **Najważniejsza zasada: przycisk myszy nigdy nie zostaje wciśnięty**, cokolwiek się stanie.

## Rysowanie

### Co podaje agent

Kreski, nie ruchy myszy. Desk sam dba o tempo, gładkość i puszczenie przycisku.

```json
{ "type": "draw", "why": "domek z drzewem", "strokes": [
  { "points": [[300,292],[300,172],[470,170],[470,294]] },
  { "points": [[640,290],[645,256],[642,212]], "curve": true },
  { "shape": "ellipse", "box": [766,48,68,68] } ] }
```

- **Współrzędne liczą się od płótna**, nie od ekranu: w „Ekranie na żywo” piksele zrzutu, w `computer_control` 0–1000 w ramce elementu z `observe`. Kreska poza płótnem jest odrzucana przed wciśnięciem przycisku, razem z powodem dla agenta.
- **`curve`** prowadzi gładką linię przez podane punkty (Catmull-Rom). Agent podaje kilka punktów zamiast kilkudziesięciu, więc odpowiedź jest krótsza i szybciej zaczyna się rysowanie.
- **`shape`**: odcinek, prostokąt, elipsa. Modele słabo liczą punkty okręgu.
- **Granice**: 60 kresek, 40 punktów na kreskę, 90 sekund na rysunek. Więcej trzeba podzielić na części.
- **Wybór pędzla i koloru** to zwykłe kliknięcia między kreskami. Zgoda na rysunek obejmuje je tylko w pasku narzędzi tego samego okna.
- Po rysunku agent dostaje nowy zrzut i może coś poprawić. Poprawka w tym samym płótnie nie pyta drugi raz, dopóki trwa to samo zadanie.

### Jak Desk prowadzi mysz

1. Dojazd do początku kreski bez wciśniętego przycisku, jak dziś (`frame::path`).
2. Sprawdzenie okna i płótna (niżej), wciśnięcie, 20 ms przerwy. Bez niej programy w przeglądarce gubią początek.
3. Ruch co około 8 ms ze stałą prędkością około 900 px/s, wolniej na ostrych zakrętach. Krótkie kreski trwają najmniej 160 ms.
4. 18 ms przerwy w ostatnim punkcie i puszczenie.

Czasy z kroków 2 i 4 pochodzą z BlueSki (`Events.dispatchDrag`), prędkość z makiety. Oba do sprawdzenia w prawdziwym Paincie.

| | Jak | Uwagi |
| --- | --- | --- |
| macOS | `LeftMouseDown`, `LeftMouseDragged`, `LeftMouseUp` przez `HID` | tak robi już ręka telefonu. Zdarzenie musi mieć `LIVE_EVENT_TAG`, żeby Desk nie wziął go za zgodę człowieka |
| Windows | `SendInput` z `MOUSEEVENTF_MOVE`, `ABSOLUTE`, `VIRTUALDESK` | dodać `MOUSEEVENTF_MOVE_NOCOALESCE`, bo Windows domyślnie łączy ruchy myszy i krzywe robią się kanciaste. Zwykły `sleep` zależy od zegara systemu, więc odcinek liczyć z upływu czasu, nie z liczby kroków |
| Linux X11 | XTest: przycisk 1 i ruch | jak ręka telefonu |
| Linux Wayland | nie | Desk tam niczym nie rusza (`escape_is_heard`) |

### Zabezpieczenia

Przeciąganie jest groźniejsze od kliknięcia: to samo pociągnięcie, które rysuje w Paincie, w Finderze przeniesie plik.

- **Puszczenie przycisku jest w `Drop`**, nie na końcu funkcji. Zadziała też po błędzie i panice. Drugi strażnik już jest: `watch` w `remote_hand.rs` puszcza przycisk po 20 s ciszy; dla agenta skrócić do 2 s.
- **Przed każdą kreską**: to samo okno (`still_there`), płótno w tym samym miejscu i nic go nie zasłania na początku i na końcu kreski.
- **W trakcie kreski** co krok: czy człowiek nie ruszył myszą (`moved_away`) i czy nie było `Esc Esc`. Jeśli tak, przycisk idzie w górę w tym samym kroku.
- **Cała droga w jednym oknie.** Tylko programy z płótnem. Finder, Eksplorator, pulpit, terminal, menedżery haseł i sam Desk są wyłączone. Przeciąganie plików to inna funkcja i inna zgoda.
- **Ryzykowne miejsca**: kreska, która zaczyna się na przycisku albo polu z drzewa dostępności, jest odrzucana.

### Gdy człowiek przejmie mysz

Dziś po przejęciu Desk wraca do pracy sam, gdy ręce odpoczną 2 s (`REST_MS`). Przy rysowaniu **nie wraca sam**, bo człowiek mógł właśnie coś dorysować. Pasek mówi „Pauza, mysz jest Twoja” i czeka na „Dokończ”. Przerwana kreska jest kończona od miejsca, w którym stanęła, o ile płótno się nie ruszyło.

### „Cofnij rysunek”

Jedna kreska to zwykle jedno cofnięcie w programie, więc „Cofnij rysunek” wysyła `⌘Z` albo `Ctrl+Z` tyle razy, ile było kresek i zmian. Dwa warunki: od końca rysunku nikt nic nie robił w tym oknie, a po cofnięciu obraz płótna jest taki jak przed rysowaniem. Gdy warunek nie jest spełniony, przycisku nie ma. Programy mają różne limity cofania, więc przed budową trzeba to sprawdzić.

## Płynne przewijanie

### Co podaje agent

```json
{ "type": "scroll", "way": "down", "by": "page" }
{ "type": "scroll", "way": "down", "until": "Maj" }
{ "type": "scroll", "way": "down", "by": 300, "on": "Lista zamówień" }
```

- `by`: strona (85% widocznej części, jak dziś w krótkich poleceniach), liczba punktów albo `end`.
- `until`: Desk przewija stronami i po każdej szuka napisu w drzewie dostępności. Kończy po znalezieniu, na końcu strony albo po 20 stronach. Agent nie robi wtedy zrzutu po każdym kroku, więc idzie to dużo szybciej.
- **Bez zgody**, bo przewijanie niczego nie zmienia. Dziś pytanie bywa, bo Page Down to klawisz (`needsConsent`).

### Ruch

Cała droga w porcjach co klatkę: rusza od razu i łagodnie staje. Czas rośnie z odległością, od 320 do 900 ms. Kółko, kliknięcie albo `Esc` przerywa od razu. Przy „Ogranicz animacje” Desk przewija jednym skokiem.

| | Jak | Płynność |
| --- | --- | --- |
| macOS | zdarzenie kółka w pikselach (`ScrollEventUnit::PIXEL`), jak ręka telefonu | pełna |
| Windows | `MOUSEEVENTF_WHEEL` z porcjami mniejszymi niż 120 | pełna w programach, które to obsługują. Starsze czekają, aż uzbiera się 120, więc suma porcji musi być wielokrotnością 120, inaczej reszta „wisi” |
| Linux X11 | pojedyncze ząbki kółka co 16–30 ms (`x11_wheel`) | drobne skoki, jak przy zwykłej myszy |
| Linux Wayland | nie | |

Kółko trafia w okno pod kursorem, więc Desk najpierw dojeżdża nad przewijaną część, a potem zostawia kursor, gdzie jest. BlueSki odstawia go z powrotem, ale wtedy Desk mógłby uznać ten ruch za przejęcie myszy.

Krótkie polecenie „przewiń w dół” ustawia suwak przez dostępność i nie rusza myszy. To zaleta. Zostawić tę drogę, ale iść do celu w 12–20 krokach zamiast jednym, i sprawdzić, czy programy nadążają.

### „Przewijaj powoli”

Dla czytania: stałe, wolne tempo (około 45 punktów na sekundę), dopóki ktoś nie powie „stop”, nie ruszy kółka albo strona się nie skończy. Przydatne głosem, gdy ręce są zajęte. W makiecie jest do wypróbowania, w budowie na końcu.

## Co widać

- **Pasek u góry**, ten sam co przy dyktowaniu (makieta 10). Mówi, co powstaje, która to kreska i jak przerwać. Przy przewijaniu wystarcza dzisiejsza mała postać paska.
- **Zgoda**: „Narysować w aplikacji Paint?”, a niżej co, ile kresek i ile kolorów. Bursztynowy pierścień, który dziś otacza przycisk, otacza płótno. Na ekranie widać dokładnie to, na co człowiek się zgadza.
- **Kolory według `docs/UI.md`**: bursztyn czeka na zgodę, zieleń gotowe, róż coś przeszkodziło. W pętli kręci się tylko znak pracy.

Przy pierścieniu trzeba pamiętać o Windowsie i Linuksie: `freefall/window.rs` rysuje go dziś prawdopodobnie w złym miejscu. Kładzie okno na całym ekranie Deska, a współrzędne liczą się od rogu `marks.area`, do tego na Windowsie w pikselach fizycznych zamiast CSS. Okno nie jest też wyłączone ze zrzutów agenta. Dotyczy to już dzisiejszych zgód, więc naprawić osobno i najpierw.

## BlueSki: co bierzemy

[gvbytes/BlueSki](https://github.com/gvbytes/BlueSki), MIT, „Copyright (c) 2026 Blueski contributors”. Przeczytane: `Input.swift`, `FastActionDSL.swift`, `windows/src/win/input.rs`.

| U nich | U nas |
| --- | --- |
| `path X1,Y1->X2,Y2->…`: wiele punktów bez puszczania przycisku | bierzemy, w naszym JSON-ie i z krzywą |
| 20 ms po wciśnięciu, 18 ms przed puszczeniem | bierzemy jako punkt wyjścia |
| Puszczenie przycisku w `defer`, w ostatnim wysłanym punkcie | bierzemy, w Ruście przez `Drop` |
| Sprawdzenie, czy punkty są w oknie i nie na polu hasła | mocniej: w płótnie i przed każdą kreską |
| Przewijanie najwyżej w 14 porcjach co 10 ms, coraz mniejszych | pomysł bierzemy, ale ruch trwa dłużej, bo 60–140 ms to nadal prawie skok |
| Ruch po drodze o stałej liczbie kroków | liczba kroków zależy od długości, inaczej długie kreski są kanciaste |

**Licencja:** makieta nie zawiera kodu BlueSki. Właściciel wskazał go jako wzór, a czasy i budowa pociągnięcia pochodzą stamtąd, więc przy wdrożeniu dodać `licenses/BlueSki-MIT.txt` z pełnym tekstem i wpis w `THIRD_PARTY_NOTICES.md`. Gdy jakiś fragment zostanie przepisany, plik dostaje też nagłówek ze źródłem i opisem zmian.

## Kolejność budowy po akceptacji

1. **Płynne przewijanie** na Macu i Windowsie, `scroll` w „Ekranie na żywo” i w krótkich poleceniach. Małe ryzyko, widać od razu i codziennie.
2. **Pociągnięcie** w Ruście: wspólne dla trzech systemów, na podstawie `Hand`, z puszczaniem w `Drop`. Testy bez ekranu na atrapie `Hand`, która już istnieje.
3. **`draw`** w „Ekranie na żywo”: zgoda, pierścień na płótnie, pasek z licznikiem, przejęcie myszy.
4. `scroll` z `until` oraz `draw` w `computer_control`.
5. „Cofnij rysunek” i „Przewijaj powoli”.

## Do sprawdzenia próbą

- Paint na Windows 11, a na Macu program z płótnem (Freeform albo rysowanie w Podglądzie) i jeden w przeglądarce (Excalidraw): czy kreska jest gładka, czy początek i koniec trafiają w punkt.
- Ile kresek można cofnąć w każdym z nich.
- Przewijanie porcjami poniżej 120 na Windowsie: przeglądarka, Eksplorator, Excel, starszy program.
- Ekran o skali 150% i 200% oraz drugi monitor.
- Czy modele trafiają w płótno: ten sam rysunek od Claude i Codexa na zrzucie 1568 px.

## Źródła

- Microsoft: [WM_MOUSEWHEEL](https://learn.microsoft.com/en-us/windows/win32/inputdev/wm-mousewheel) (porcje mniejsze niż 120), [MOUSEINPUT](https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-mouseinput) (`MOVE_NOCOALESCE`), [Sleep](https://learn.microsoft.com/en-us/windows/win32/api/synchapi/nf-synchapi-sleep) (dokładność zegara)
- Desk: `screen/remote_hand.rs`, `screen/input.rs`, `screen/win_hand.rs`, `screen/linux_logic.rs`, `screen/quick/run.rs`, `lib/screenLive.ts`, `docs/COMPUTER_USE.md`
