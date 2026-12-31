# Klikanie po ekranie na Windows i Linuksie: przegląd

Stan: 28.12.2026, gałąź `wf/noc-2812/klikanie-przeglad` (kod z `archiwum/klikanie-windows-linux`). Nie wchodzi do 2.0.21.
Ścieżki względem `apps/desktop/src-tauri/src/screen`, chyba że podano inaczej.

**Wniosek:** kodu z archiwum nie można było wydać. Po poprawkach zasady zgody są co najmniej tak ścisłe jak na macOS, ale
nikt jeszcze nie kliknął na żywo ani na Windows, ani na Linuksie. Przed wydaniem trzeba przejść listę prób na końcu.

## Kompilacja i testy

- **Linux** (Colab, biblioteki jak w `ci.yml`): `cargo check --lib` i `cargo test --lib screen::` przechodzą.
- **Windows**: `cargo xwin check --lib --tests --target x86_64-pc-windows-msvc` na Linuksie przechodzi. To sprawdza typy i
  sygnatury Win32, ale nie łączy programu ani nie uruchamia testów na Windows.
- **Front**: typy i powiązane testy (`desk.check_changed`) przechodzą.
- **macOS**: nieskompilowane, patrz niżej.

## Co działa po przeglądzie

| | Windows | Linux X11 | Linux Wayland |
|---|---|---|---|
| Czytanie okna | UI Automation | AT-SPI | AT-SPI |
| Krótkie polecenia („kliknij Zapisz”, „wpisz…”) | tak | tak | nie, z wyjaśnieniem |
| Zgoda przed kliknięciem | tak, słowami bez zrzutu | tak, słowami bez zrzutu | nie dotyczy |
| Dyktowanie do innego programu | tak | tak | nie, tekst zostaje w Desku |
| Agent patrzący na ekran | nie, brak zrzutów ekranu | nie | nie |

Wayland jest celowo tylko do czytania (`guard.rs`, `escape_is_heard`). Skrót Esc jest skrótem X11: nad oknami Wayland Desk go
nie usłyszy. System nie mówi też, w które okno trafi klik. Archiwum pokazywało w ustawieniach „działa” i klikało. Kod
portalu został w `linux.rs`, ale nic go nie uruchamia.

## Znaleziska poprawione

### Bezpieczeństwo

| Co było | Skutek | Gdzie poprawione |
|---|---|---|
| Brak listy menedżerów haseł, okien systemowych i terminali | Desk czytał i klikał w Bitwardenie, oknie poświadczeń Windows i innej kopii Deska | `programs.rs`, użyte w `win.rs` (`verify_window`) i `linux.rs` (`may_touch`) |
| Błąd albo brak odpowiedzi o polu znaczył „to nie hasło” | wpisywanie w pole hasła | `keys.rs` `refuse_unless_field`, `win.rs` `focus`, `linux_logic.rs` `focused` |
| Okno, którego nie da się odczytać, dawało „zwykły krok” | agent bez pytania klikał w nieznane | `quick/cross.rs` `risk`: błąd znaczy „nie wiadomo”, czyli pytanie albo oddanie kroku osobie |
| Ryzyko kliknięcia liczone z okna na wierzchu | pytanie o inne okno niż to, które dostanie klik | `quick/cross.rs` `risk` porównuje numer okna pod punktem |
| Co stało się ryzykowne po planie, było klikane bez pytania | tekst na ekranie zmieniał sens „OK” po planie | `quick/cross.rs` `again`, zasady jak `run::again` na macOS |
| Strona mogła nazwać swoje pole „Szukaj” | Enter na stronie bez pytania, czyli strona sama dawała sobie zgodę | `win_logic.rs` i `linux_logic.rs`: cecha „w stronie” przechodzi na wszystko w środku |
| Ctrl+Enter nie był rozpoznany jako wysłanie | wysłanie bez pytania | `quick/cross.rs` `typed` |
| Cmd zamieniane na klawisz Windows | „cmd+l” blokowało komputer, „cmd+r” otwierało Uruchom | `keys.rs` `for_pc` |
| Brak sprawdzenia blokady ekranu i UAC | pisanie za ekranem blokady | `win.rs` `require_own_desktop`, `linux.rs` `require_unlocked_screen` |
| Żeton zgody portalu przez chwilę czytelny dla innych | przejęcie sterowania bez pytania | `linux.rs` `save_portal_token` |

### Poprawność

| Co było | Skutek | Gdzie poprawione |
|---|---|---|
| Błąd po `Invoke` uruchamiał drugi sposób kliknięcia | podwójne kliknięcie, gdy przycisk otwiera pytanie | `win.rs` i `linux.rs` `invoke_control`: jedna próba |
| `Invoke` w to, co leży pod punktem, bez porównania z planem | naciśnięcie innego przycisku | `win.rs` `element_key` |
| „Zaznacz X” na zaznaczonym polu | odznaczenie | `quick/cross.rs` `run` |
| D-Bus bez limitu czasu, UIA z limitem 20 s | zawieszony program blokował Deska | `linux.rs` `within`, `win.rs` `create_uia` |
| `block_on` w wątku Tauri | panika w `screen_front` na Linuksie | `linux.rs` `within`, `mod.rs` |
| Na X11 plan znał inny numer okna niż klik | każde kliknięcie myszą odrzucone | `linux.rs` `read_front_window` |
| Lista okien X11 nie zna menu i powiadomień | klik w coś, co leży nad oknem | `linux.rs` `receiver_at` pyta serwer |
| Puste pole liczone jako nieodczytane | zgoda na ryzykowny krok nigdy nie działała | `build_view` w obu plikach |
| Czas od ostatniego ruchu: zero na X11, pełne sekundy na Windows | fałszywe „przejąłeś mysz” | `activity` w obu plikach |
| Zamienione przyciski myszy, wciśnięty Ctrl po błędzie, polskie litery na X11 | zły przycisk, zablokowany Ctrl, gubione litery | `win.rs`, `linux.rs` |
| Desk naciskał Esc, który jest jego własnym zatrzymaniem | zatrzymywał sam siebie | `keys.rs` `refuse_stop_key` |
| „Gotowe” bez sprawdzenia | fałszywy sukces | `quick/cross.rs` `effect`; bez dowodu „Nie udało się potwierdzić” |
| Zgoda zawsze robiła zrzut ekranu | z włączonym pytaniem nic nie działało poza macOS | `apps/desktop/src/lib/liveSession.ts` `blind` |
| `Cargo.lock` bez nowych bibliotek | kompilacja z `--locked` by padła | `Cargo.lock` |
| Telefon dostałby sterowanie Windows, które nie istnieje | martwy ekran w telefonie | `phone_host.rs` `controls` |

## Sprawdzone i w porządku

- **Zgoda.** Daje ją tylko osoba przyciskiem w oknie Deska (`liveSession.ts` `allow`). Desk nie klika i nie pisze we
  własnych oknach. Powiedziane „tak” nie zatwierdza pytania (`state/live.tsx` `hear`). Agent nie ma komendy, która daje zgodę.
- **Sterowanie dla agentów przez MCP** (`computer_control`) dalej działa tylko na macOS: `guard.rs` `require_computer_guard`.
- **UAC.** Okno z wyższymi prawami jest odrzucane przed czytaniem i przed klikiem, także gdy nie da się sprawdzić jego praw.
- **Zrzut ekranu.** Poza macOS nie powstaje żaden, niezależnie od ustawień.
- **Uchwyty Windows.** Proces, żeton i pulpit są zamykane na każdej ścieżce; obiekty COM znikają przed `CoUninitialize`.
- **Kilka monitorów na Windows.** Przeliczanie z ujemnym początkiem ma test; tao ustawia skalowanie dla każdego monitora.
- **Główny wątek.** Klik, pisanie, czytanie i ryzyko działają w `spawn_blocking`. `screen_permissions`, `screen_activity`
  (Linux) i `screen_dictate_insert` (Windows i Linux) mają teraz `command(async)`, jak w `glowny-watek.md`.

## macOS: co zmieniło się we wspólnych plikach

| Plik | Zmiana | Dlaczego bezpieczna |
|---|---|---|
| `mod.rs` | nowe moduły, pola `platform`, `session`, `capabilities` | gałęzie macOS bez zmian; pola tylko dochodzą |
| `mod.rs` | atrybuty komend zależne od systemu | na macOS dalej `tauri::command`, ten sam wątek |
| `guard.rs` | gałąź Windows/Linux w `require_live_guard`, `stops_from_now` | gałąź macOS nietknięta; funkcji macOS nie woła |
| `keys.rs` | trzy nowe funkcje | macOS ich nie woła |
| `platform.rs` | `invoke_control` z domyślnym „nie” | macOS go nie woła |
| `quick/mod.rs` | gałęzie `not(macos)` | `desk`, `run` i `judge` bez zmian |
| `phone_host.rs` | `controls` tylko na macOS | na macOS wynik ten sam |
| `liveSession.ts`, `live.tsx` | zgoda słowami, gdy `blind` | na macOS `blind` daje „nie”; dochodzi jedno pytanie o zgody systemu przed zrzutem |
| `ScreenBlindNotice.tsx`, `agentBrowser.ts`, `BrowserComputerSection.tsx` | teksty dla Windows i Linuksa | gałąź macOS daje to samo |

Zmian nie skompilowano na macOS (Rusta na Macu nie wolno było kompilować). Zrobi to sesja prowadząca po scaleniu.

## Otwarte

1. **Zrzuty ekranu na Windows i Linuksie.** Bez nich agent nie zobaczy ekranu; działają tylko krótkie polecenia.
2. **Wayland.** Potrzebny portal GlobalShortcuts dla Esc Esc i sposób na sprawdzenie okna pod punktem.
3. **Desk uruchomiony jako administrator** może klikać w okna administratora. Do decyzji, czy zabronić.
4. **Programy bez ułatwień dostępu** (część gier, Java): Windows podaje samo okno zamiast pola, więc nietypowego pola hasła
   nie da się tam rozpoznać. Na Linuksie Desk wtedy nic nie wpisze.
5. **Linux, listy rozwijane:** Desk nie czyta ich wartości, więc w takim oknie nie przyjmie zgody na ryzykowny krok.
6. **Linux, skalowanie i GTK4:** położenie kontrolek może być podane inaczej niż w pikselach X11. Klik sprawdza okno, nie
   kontrolkę. Zwykle używana jest akcja kontrolki, bez myszy.
7. **Blokada ekranu na Linuksie:** gdy żadna usługa nie mówi o blokadzie, Desk uznaje ekran za odblokowany.
8. **Pasek i klawisz szybkich poleceń** działają tylko na macOS; poza nim polecenia idą przez „Sesję na żywo”.
9. **Klawisze trzymane przez osobę** (Ctrl, Caps Lock) łączą się z tym, co wpisuje Desk.

## Próby na żywo przed wydaniem

Windows 10 i 11:

1. Notatnik: „kliknij Plik”, „wpisz zażółć gęślą jaźń”. Litery mają być dokładnie takie.
2. Ustawienie „pytaj” włączone: pytanie pokazuje nazwę przycisku i okno, „Odrzuć” nic nie robi.
3. „Kliknij Usuń” w Eksploratorze: pytanie także przy wyłączonym pytaniu; po zmianie okna w trakcie pytania nic się nie dzieje.
4. Pole hasła w Edge i Chrome oraz okno poświadczeń Windows: odmowa.
5. Bitwarden albo KeePass, Ustawienia, Terminal: polecenie nic nie klika.
6. Menedżer zadań jako administrator, okno UAC, ekran blokady (Win+L w trakcie polecenia): odmowa.
7. Esc Esc w trakcie długiego wpisywania, gdy na wierzchu jest inny program: natychmiastowy koniec. Potem nowe polecenie działa.
8. Ruch myszą w trakcie: Desk oddaje mysz. Bez ruchu nie ma fałszywej pauzy przez 2 minuty.
9. Dwa monitory, 100% i 150%, drugi z lewej strony: klik trafia na obu.
10. Zawieszony program na wierzchu: Desk odpowiada, polecenie kończy się po kilku sekundach.
11. Zamienione przyciski myszy w ustawieniach Windows: lewy klik zostaje lewym.
12. „Zaznacz…” na już zaznaczonym polu: nic się nie zmienia.
13. Przycisk, który otwiera okno z pytaniem: otwiera się jedno okno, nie dwa.
14. Dyktowanie do Worda i do terminala.

Linux, sesja X11 (Ubuntu z GNOME na X11, Kubuntu, Xfce):

1. Punkty 1–5, 7, 8, 10, 12, 13 i 14 z listy Windows, w gedit albo Kate, Firefoksie, Chromie i LibreOffice.
2. Wyłączone ułatwienia dostępu: jasny komunikat w ustawieniach i przy poleceniu.
3. Zablokowany ekran w trakcie polecenia: odmowa.
4. Powiadomienie albo menu nad przyciskiem: klik nie trafia w to, co leży wyżej.
5. Skalowanie 200% i dwa monitory.
6. Program GTK4, na przykład Ustawienia tekstu w GNOME: klik myszą trafia we właściwe miejsce.

Linux, sesja Wayland (GNOME, KDE):

1. Ustawienia mówią, że Desk tylko czyta okna.
2. „Kliknij Zapisz” daje wyjaśnienie i nic nie klika; portal nie pyta o udostępnienie ekranu.
3. Dyktowanie zostawia tekst w Desku.
