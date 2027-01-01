# Rysowanie po ekranie: jak to zrobić

Data: 1.01.2027. Gałąź `wf/wyglad/rysowanie-ekran-makieta`. Makieta: „Własny UI 11: rysowanie po ekranie” (`docs/mockups/wlasny-ui/rysowanie`), czeka na ocenę właściciela.

Podstawa: kod Deska, kod BlueSki i dokumentacja systemów. **Nic tu nie było próbowane na żywo.** Miejsca, które trzeba sprawdzić próbą, są zebrane na końcu.

## Wnioski

1. **Nie budować nowej nakładki.** Desk już rysuje po ekranie: `freefall/marks.rs`, `overlay.rs` (Mac), `window.rs` (Windows, Linux) i `routes/marks.tsx`. Brakuje ramki ze strzałką, kroków, śledzenia celu, limitu czasu i wejścia dla agentów poza „Ekranem na żywo”.
2. **Rysunek i sterowanie to dwa osobne okna.** Rysunek przepuszcza całą mysz, więc nie może mieć przycisków. „Ukryj”, „Dalej” i „Zrób to za mnie” stoją w pasku Deska, który już przyjmuje kliknięcia bez zabierania klawiatury innemu programowi.
3. **Na Windowsie i Linuksie najpierw trzeba naprawić obecne rysowanie** (niżej, „Usterki”). Ramka w złym miejscu jest gorsza niż jej brak.
4. **Wayland: bez rysowania.** Ten sam krok stoi słowami w oknie Deska.
5. **Gdy Desk nie wie, gdzie jest przycisk, nie rysuje.** Mówi to wprost i proponuje ponowne szukanie.

## Co Desk ma dziś

| Część | Plik | Co robi |
| --- | --- | --- |
| Okno na Macu | `freefall/overlay.rs` | przezroczysty `NSPanel`, `setIgnoresMouseEvents(true)`, `NonactivatingPanel`, na wszystkich biurkach i nad pełnym ekranem, tuż pod paskiem |
| Okno na Windowsie i Linuksie | `freefall/window.rs` | okno Tauri bez ramki, zawsze na wierzchu, `set_ignore_cursor_events(true)`, `set_focusable(false)` |
| Co narysować | `freefall/marks.rs`, `barMarks` w `lib/bar.ts` | podpisy, numery krótkich poleceń, miejsce kliknięcia, o które Desk pyta |
| Rysunek | `routes/marks.tsx`, `styles/marks.css` | biały kursor z podpisem, bursztynowy pierścień przy zgodzie |
| Wejście | akcja `label` w `lib/screenLive.ts` | tylko „Ekran na żywo”, najwyżej 80 znaków |
| Wyłącznik | „Rysuj podpisy na ekranie” w `routes/bar.tsx` | działa tylko w pasku |
| Wskazanie przed kliknięciem | `public/guide.html`, `guide` w `computer/tauri_bridge.rs` | osobne, trzecie okno z bursztynową ramką dla `computer_control` |

Strona rysunku ma uprawnienie do jednego polecenia (`capabilities/freefall-marks.json`). Tak ma zostać.

### Usterki widoczne w kodzie

Wszystkie dotyczą `freefall/window.rs`, czyli Windowsa i Linuksa. Na Macu ich nie ma.

| Usterka | Skutek |
| --- | --- |
| `draw` kładzie okno na całym ekranie, na którym stoi okno Deska, a współrzędne podpisów liczą się od rogu `marks.area` | podpis jest przesunięty zawsze, gdy zrzut nie obejmuje całego ekranu, a na drugim monitorze trafia na zły ekran |
| `marks.area` na Windowsie jest w pikselach fizycznych (`screen/win.rs`), a strona rysuje w pikselach CSS | przy skali 150% albo 200% podpis jest coraz dalej od celu |
| Okno nie jest wyłączone ze zrzutów: `own_windows` istnieje tylko na Macu, a `BitBlt` bierze cały ekran | agent widzi własny rysunek i może uznać go za część programu |
| Nikt nie słucha myszy ani zmiany programu (na Macu robi to `watch_the_mouse`) | podpis wisi, choć człowiek jest już gdzie indziej |
| Na Linuksie „przepuszczanie” w `tao` zostawia okno o polu 1 × 1 px w rogu (`input_shape_combine_region` z prostokątem 1 × 1) | jeden piksel w rogu okna łapie mysz |

## Okno na każdym systemie

Jedna zmiana wspólna dla wszystkich: **okno ma mieć rozmiar rysunku, nie ekranu**. `Marks::window` już to umie, wystarczy podać mniejsze `area` (ramka, strzałka, podpis i 24 px zapasu). Pełny ekran 4K to około 33 MB na jedną klatkę obrazu, a wycinek 600 × 300 punktów przy skali 200% około 3 MB. Na Linuksie, gdzie okno rysuje procesor (`pomiar-2.0.20-linux-windows.md`), różnica będzie największa.

| | macOS | Windows | Linux X11 | Linux Wayland |
| --- | --- | --- | --- | --- |
| Mysz na wylot | `ignoresMouseEvents`, jest | `WS_EX_TRANSPARENT` razem z `WS_EX_LAYERED`, `tao` ustawia oba | pusty kształt wejścia (XShape), poprawić 1 × 1 px | `wl_surface.set_input_region` |
| Bez zabierania fokusu | `NonactivatingPanel` i `orderFrontRegardless`, jest | `WS_EX_NOACTIVATE` przez `focusable(false)`, podać już przy tworzeniu okna | `accept_focus(false)`, podać już przy tworzeniu okna | `layer-shell` bez klawiatury |
| Nad innymi | poziom paska minus 1, jest | `always_on_top` | `set_keep_above` | tylko `layer-shell` |
| Miejsce na ekranie | punkty, jest | ustawiać w pikselach fizycznych, tak jak `physical_guide_rect` | piksele X11 | program go nie zna i nie ustala |
| Poza zrzutami agenta | `own_windows`, jest | `WDA_EXCLUDEFROMCAPTURE` (`set_content_protected`), od Windows 10 2004 | brak odpowiednika: schować okno na czas zrzutu | nie dotyczy, zrzutów nie ma |
| Kliknięcie celu | `addGlobalMonitorForEvents`, jest, tylko podgląd | hak myszy w `screen/guard.rs`, jest | odczyt wskaźnika (`query_pointer`), jest | brak |

Uwagi:

- **Windows 10 starszy niż 2004**: `WDA_EXCLUDEFROMCAPTURE` działa tam jak `WDA_MONITOR`, czyli na zrzucie zostaje czarna plama. Wtedy też chować okno na czas zrzutu.
- **Windows, program uruchomiony jako administrator**: rysować nad nim wolno, ale system może nie oddać Deskowi kliknięć. Taki krok kończy „Dalej”.
- **X11 bez kompozytora** (goły Openbox, część zdalnych pulpitów): przezroczyste okno jest czarne. Przed rysowaniem sprawdzić `gdk::Screen::is_composited()`; gdy nie ma kompozytora, pokazać krok słowami, jak na Waylandzie.
- **Mac, wyłączenie ze zrzutów**: `NSWindow.SharingType.none` jest dziś martwą stałą, a Apple odradza jej używanie. Desk słusznie pomija okno po numerze przy robieniu zrzutu. Skutek: podczas udostępniania ekranu w rozmowie wideo inni zobaczą rysunek. To dobrze, bo bywa pomocne, ale podpis nie może zawierać niczego prywatnego.

### Wayland

Zwykły program nie ustala miejsca swojego okna ani nie zna miejsca cudzego. `layer-shell` obejmuje Sway i KDE, ale GNOME go nie obsługuje (README `gtk-layer-shell`), a GNOME jest domyślny w Ubuntu. Nawet tam, gdzie `layer-shell` działa, AT-SPI nie zawsze podaje miejsce przycisku na ekranie (`klikanie-model.md`), więc ramka trafiałaby obok.

Decyzja: ten sam krok słowami w zwykłym oknie Deska („Prawy dolny róg okienka”), z „Dalej” i „Zakończ”. Nie ma wykrywania kliknięcia, `Esc` nad innym oknem też nie działa.

## Skąd Desk wie, gdzie rysować

Kolejność, od najpewniejszej:

1. **Element z drzewa dostępności** (AX, UI Automation, AT-SPI): prostokąt i nazwa. Tak działa już `observe` w `computer_control`.
2. **Punkt ze zrzutu, dopasowany do przycisku** przez `screen::control_at`. Tak „Ekran na żywo” znajduje pierścień przy zgodzie.
3. **Sam punkt ze zrzutu**, gdy program nie udostępnia drzewa (gry, zdalny pulpit). Wtedy okrąg 44 px zamiast ramki i podpis „gdzieś tutaj”, nie dokładna ramka.

Cel się rusza, więc miejsce trzeba pilnować, dopóki rysunek widać:

- odczyt prostokąta tego samego elementu co 250 ms, poza głównym wątkiem,
- przewijanie, przesuwanie okna albo zmiana rozmiaru: rysunek gaśnie i wraca po 300 ms spokoju w nowym miejscu,
- inny program na wierzchu albo inne biurko: gaśnie, a przewodnik czeka,
- elementu nie ma dłużej niż 2 s: „Nie widzę już «Zapisz PDF»” z „Szukaj ponownie”.

**Podpis nie może zasłonić celu ani wyjść poza ekran.** Strony do wyboru: pod, nad, z prawej, z lewej; wygrywa pierwsza, na której mieści się cały. Makieta pokazała, że to potrzebne: przy większym podpisie trzeci krok wychodził poza dół ekranu. Gdy cel jest pod paskiem Deska, pasek schodzi na dół ekranu.

## Jak agent to wywołuje

Nowe narzędzie MCP `show_on_screen`, osobne od `computer_control`. Pokazywanie niczego nie zmienia, więc ma działać także wtedy, gdy sterowanie jest wyłączone, i nie wymaga zgody na kliknięcie. Sam odczyt okna nadal przechodzi przez zgodę na aplikację.

```json
{ "action": "show", "observation": "…", "element": "e14", "text": "Tu jest „Udostępnij”", "sub": "Wyślesz stąd link" }
{ "action": "guide", "app": "com.example.arkusz", "steps": [
  { "on": "Plik", "text": "Kliknij „Plik”" },
  { "on": "Eksportuj do PDF", "text": "Wybierz „Eksportuj do PDF”" },
  { "on": "Zapisz PDF", "text": "Kliknij „Zapisz PDF”" } ] }
{ "action": "clear" }
```

- **Kroki po nazwie, nie po numerze**: przycisku z drugiego kroku jeszcze nie ma na ekranie, gdy agent pisze plan. „Ekran na żywo” robi to samo przez `"on"`.
- **Bez współrzędnych od agenta**, poza „Ekranem na żywo”, który ma własny zrzut. Tam `label` dostaje ten sam wygląd.
- **Odpowiedź**: `shown`, `clicked`, `next`, `hidden`, `expired`, `lost` albo `refused` z powodem. Agent czeka najwyżej 45 s na wywołanie, potem pyta o stan. Gdy człowiek ukryje rysunek, agent ma nie rysować ponownie bez nowej prośby.
- **Granice**: jeden cel naraz, najwyżej 7 kroków, podpis 80 znaków (`MAX_LABEL_CHARS`) i jedna linia dopisku. Tekst jest zwykły: bez linków, bez HTML.

### Trzy drogi do rysunku

| Skąd | Co się dzieje |
| --- | --- |
| Pytanie „gdzie to jest?” w czacie, głosem albo w „Ekranie na żywo” | rysuje od razu, bez karty |
| „Pokaż mi zamiast klikać” w karcie zgody | zgoda na kliknięcie jest **odrzucona**, a zamiast niej rusza przewodnik |
| Ustawienie „Najpierw pokazuj, nie klikaj” | karta zgody na kliknięcie nie przychodzi, od razu jest rysunek |

„Pokaż mi” nie może przejść przez `onAllow`. To trzecia odpowiedź w `ConsentCard`, po stronie `.kw-aside`, osobno od „Zezwól, Zawsze, Odrzuć”. W drugą stronę: „Zrób to za mnie” w przewodniku otwiera zwykłą zgodę na to jedno kliknięcie, z tym samym sprawdzeniem gestu człowieka co dziś.

### Kiedy krok jest zrobiony

1. Wciśnięcie i puszczenie myszy w ramce, a potem zmiana na ekranie (jest następny przycisk) w ciągu 3 s.
2. To samo bez myszy: człowiek użył klawiatury, a następny przycisk już jest.
3. „Dalej”, gdy zmiany nie da się wykryć.

Kliknięcie obok niczego nie kończy.

### Kiedy rysunek znika

| Powód | Jeden cel | Przewodnik |
| --- | --- | --- |
| Kliknięcie celu | znika | następny krok, po ostatnim „Gotowe” na 1,6 s |
| `Esc` albo „Ukryj” | znika, przez 6 s można cofnąć albo wyłączyć rysowanie | tak samo, krok zostaje w czacie |
| Nic się nie dzieje | po 30 s | po 2 min znika i czeka, po 10 min kończy się |
| Blokada ekranu, blokada Deska, zamknięcie Deska | znika od razu | kończy się |

Zegar ma stać w Ruście, przy oknie. Zawieszona strona Deska nie może zostawić rysunku na ekranie.

### `Esc`

Dziś `Esc Esc` zatrzymuje pracę agenta, a właścicielem klawisza jest `screen/guard.rs`. Drugi skrót na `Esc` w innym miejscu się nie zarejestruje („Esc jest już używany w Desk”), więc ukrywanie musi iść przez ten sam plik.

Propozycja: dopóki coś jest narysowane, **pierwszy `Esc` chowa rysunek i nie trafia do programu pod spodem**. Inaczej zamknąłby też okienko, które Desk właśnie tłumaczy. Ten sam klawisz liczy się do `Esc Esc`, więc zatrzymanie działa jak dotąd. Na Macu i w X11 wystarczy tymczasowy globalny skrót, który nie wymaga „Monitorowania wprowadzania”. Na Windowsie zrobi to istniejący hak klawiatury, który musi wtedy połknąć klawisz. Gdy nic nie jest narysowane, Desk `Esc` nie dotyka.

To odstępstwo od „nie zabiera klawiatury” dotyczy jednego klawisza, przez najwyżej 2 minuty, i pasek mówi o nim napisem „Ukryj Esc”.

## Bezpieczeństwo i prywatność

**Gdzie Desk nie rysuje nigdy:**

- pole hasła: `IsSecureEventInputEnabled` i rola pola na Macu, `IsPassword` na Windowsie, `PasswordText` na Linuksie. Gdy w oknie jest takie pole i ma fokus, rysunek znika, a pasek mówi „Teraz Twoja kolej: hasło”,
- okna zgód systemu, menedżery haseł, UAC i ekran blokady: te same listy co przy klikaniu (`screen/programs.rs`, `protected_app`, `protected_win_app`). UAC i ekran blokady stoją na osobnym pulpicie Windowsa, więc system i tak by nie pozwolił,
- własne okno Deska, zwłaszcza karta zgody. Agent nie może namalować strzałki na „Zezwól”.

**Podpis może kłamać.** Jego treść pisze model, a na model może wpłynąć strona, którą czyta. Dlatego:

- Desk sam dopisuje do podpisu prawdziwą nazwę przycisku z drzewa, gdy agent nazwał go inaczej,
- przy wysłaniu, zakupie i usunięciu (reguły ryzyka z krótkich poleceń) Desk dodaje własny dopisek, np. „To usunie plik”, którego agent nie zmieni,
- rysunek zawsze ma ten sam wygląd i nigdy nie ma w sobie przycisków ani pól, więc nie udaje okna systemu.

**Prywatność:** w dzienniku zostaje program, liczba kroków i wynik, bez treści okna. Podpisów nie wysyłamy nigdzie poza rozmowę, w której powstały. Rysowanie nie robi zrzutów.

**Wyłączanie:** `Esc` lub „Ukryj” chowa jeden rysunek, a zaraz obok jest „Wyłącz rysowanie”. Na stałe: Ustawienia, „Przeglądarka i komputer”, „Rysuj po ekranie”. Dzisiejszy przełącznik „Rysuj podpisy na ekranie” w pasku staje się tym samym ustawieniem.

## Wygląd

Makieta bierze kolory, ruch, przyciski i kartę zgody prosto z `@desk2/ui`.

- **Niebieski znaczy „kliknij Ty”, bursztynowy „Desk kliknie, jeśli pozwolisz”.** Bursztyn zostaje dla zgody, tak jak w `docs/UI.md`.
- **Kolor stoi między dwiema ciemnymi liniami**, więc ramkę widać na białym, czarnym i na zdjęciu. Rysunek jest ciemny w każdym motywie, bo leży nad cudzym programem.
- **Strzałka zamiast białego kursora.** Dzisiejszy kursor wygląda jak druga mysz i zasłania napis na przycisku.
- Wszystko wchodzi raz, do 240 ms, i stoi. Kręci się tylko znak przy szukaniu.

Wytyczne: `docs/UI.md`, `docs/LAYOUT.md` i [Apple, Layout](https://developer.apple.com/design/human-interface-guidelines/layout). Układ paska jest taki jak w przyjętej makiecie „Własny UI 10: nakładka dyktowania”.

## BlueSki: co bierzemy

[gvbytes/BlueSki](https://github.com/gvbytes/BlueSki), MIT, „Copyright (c) 2026 Blueski contributors”. Przeczytane pliki: `Desktop.swift`, `MetalInkOverlay.swift`, `Agent.swift`, `CompanionAndConfirm.swift`.

| U nich | U nas |
| --- | --- |
| Tryb „Guide”: model tylko odpowiada i rysuje, klikać mu nie wolno | bierzemy pomysł, ale zakaz klikania pilnuje Rust, nie sama instrukcja dla modelu |
| Ramka, okrąg, strzałka i podpis jako osobne polecenia | jedno polecenie „pokaż ten element”, o kształcie decyduje Desk |
| Współrzędne 0–1000 podaje model | prostokąt z drzewa dostępności |
| Osobne okno na każdy kształt | jedno okno na cały rysunek |
| Znikanie po czasie jest opcjonalne | limit czasu jest zawsze |
| Poświata liczona w Metalu | niepotrzebna, wystarczy CSS |
| W kodzie rysowania nie ma sprawdzenia pola hasła | nasze reguły wyżej |

**Licencja:** makieta i ten projekt nie zawierają kodu BlueSki. Skoro jednak właściciel wskazał go jako wzór, przy wdrożeniu dodać `licenses/BlueSki-MIT.txt` z pełnym tekstem i wpis w `THIRD_PARTY_NOTICES.md`. Gdyby weszło cokolwiek przepisanego (np. geometria grotu strzałki), jest to obowiązek, a plik dostaje nagłówek ze źródłem i opisem zmian.

## Kolejność budowy po akceptacji

1. **Naprawa `freefall/window.rs`**: miejsce, skala, właściwy monitor, zrzuty, 1 × 1 px na Linuksie. Ma sens także bez reszty.
2. **Jeden cel**: nowy wygląd, okno wielkości rysunku, śledzenie, limit czasu, `Esc`, reguły haseł. Podłączone do `label`.
3. **Przewodnik** i sterowanie w pasku, `show_on_screen`, karta z krokami w czacie.
4. **„Pokaż mi zamiast klikać”** w karcie zgody i ustawienie „Najpierw pokazuj, nie klikaj”.
5. Przenieść `guide.html` na to samo okno, żeby zostało jedno zamiast trzech.

## Do sprawdzenia próbą

- Mac: czy tymczasowy skrót `Esc` działa przy włączonym bezpiecznym wprowadzaniu i nad programem na pełnym ekranie.
- Windows: dwa monitory z różną skalą, program na pełnym ekranie, `WebView2` w oknie z `WDA_EXCLUDEFROMCAPTURE`.
- Linux X11: prawdziwe GNOME i KDE oraz pulpit bez kompozytora.
- Wszędzie: ile procesora bierze odczyt prostokąta co 250 ms w dużym oknie (przeglądarka, arkusz).

## Do decyzji właściciela

1. Sterowanie w pasku u góry (polecane) czy przy podpisie.
2. Czy „Pokaż mi zamiast klikać” ma stać w każdej karcie zgody na kliknięcie.
3. Czy pierwszy `Esc` ma chować tylko rysunek i nie trafiać do programu pod spodem (polecane).

## Źródła

- Microsoft: [SetWindowDisplayAffinity](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwindowdisplayaffinity), [Extended Window Styles](https://learn.microsoft.com/en-us/windows/win32/winmsg/extended-window-styles), [Window Features, okna warstwowe](https://learn.microsoft.com/en-us/windows/win32/winmsg/window-features), [UAC, bezpieczny pulpit](https://learn.microsoft.com/en-us/windows/security/application-security/application-control/user-account-control/how-it-works)
- Apple: [ignoresMouseEvents](https://developer.apple.com/documentation/appkit/nswindow/ignoresmouseevents), [addGlobalMonitorForEvents](https://developer.apple.com/documentation/appkit/nsevent/addglobalmonitorforevents(matching:handler:)), [SharingType.none](https://developer.apple.com/documentation/appkit/nswindow/sharingtype-swift.enum/none)
- Linux: [gtk-layer-shell, obsługiwane pulpity](https://github.com/wmww/gtk-layer-shell)
- Kod biblioteki okien: `tao` 0.37.2 (`platform_impl/windows/window_state.rs`, `platform_impl/linux/event_loop.rs`)
