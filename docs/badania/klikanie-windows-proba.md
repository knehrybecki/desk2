# Klikanie na polecenie: próba na żywo na Windowsie

29.12.2026, od 13:45. Maszyna OSMates „Desk Windows” (Windows 11 Pro 26H2, ARM, jeden ekran 200%, bez mikrofonu, konto zwykłe z UAC). Desk x64 działa przez emulację. Lista prób: `klikanie-przeglad.md`, część „Próby na żywo przed wydaniem”.

Paczki z tymczasowego workflow na gałęzi `test/klikanie-windows`, bez sekretów i bez wydawania:

| Paczka | Kod | SHA-256 | Testy `screen::` i `computer::` na Windowsie |
| --- | --- | --- | --- |
| 1 | `1e7e47f3` | `0ea939eb…dd25` | 85 z 85 |
| 2 | `e59fc237` | `e56aa4b7…28ac` | 85 z 85 |
| 3 | `ac3d823e` | `a14bd8d2…4e1f` | 85 z 85 |
| 4 | `ff1c2b71` | `a44c3d0b…b682` | 85 z 85 |
| 5 | `b5845c60` | `dd651b24…63d3` | 91 z 91 |
| 6 | `118c475b` | `8f9e0242…8ffa` | 91 z 91 |

Dowodem są dziennik własnego okna próbnego (każde naciśnięcie i każda zmiana pola z godziną), zapis rozmowy w Desku i zrzuty. Bez mikrofonu polecenia były pisane w Desku. „Odczyt” znaczy, że zapytano wprost komendę Deska, która układa polecenie, bez klikania w kartę zgody.

**Ocena 30.12.2026, 12:50: DZIAŁA (gotowe do scalenia z `wf/computer/windows`).** Paczki 5 (`b5845c60`) i 6 (`118c475b`, SHA-256 `8f9e0242…8ffa`, 91/91 testów Rust na Windowsie) przeszły wszystkie zaległe punkty oraz pełną próbę narzędzia `computer_control` ze zrzutami okien i ekranu (200% DPI). Poprawiono przy tym 2 usterki wykryte na żywo w paczce 5: zamykanie nakładki `computer-guide` przed akcjami Win32 (`scroll`/`doubleClick`/`rightClick`/klik) oraz komunikaty zakładki „Na żywo” na Windowsie (`i18n/platform.ts`).

**Wcześniejsza ocena 29.12.2026, 16:55: NIE wchodziło do 2.0.22.** Paczka 4 (`ff1c2b71`, SHA-256 `a44c3d0b…b682`), Notatnik, zajęte wszystkie rdzenie: podczas wpisywania polskiego tekstu Notatnik otworzył „Zapisz jako”, a dalszy tekst poszedł w nazwę pliku. Litery z AltGr były wysyłane jako Ctrl+Alt+klawisz, a zajęty program odczytał samo Ctrl. Poprawka (nigdy nie wysyłać Ctrl/Alt dla znaków; Unicode z przytrzymaniem 8 ms i przerwą 80 ms) przeszła w paczce 5 próbę 3×15 tekstów przy pełnym obciążeniu CPU bez ani jednego błędu.

## Czego nie dało się sprawdzić

- Mówienie poleceń i dyktowanie głosem: maszyna nie ma mikrofonu.
- Dwa monitory i skalowanie 150%: maszyna ma jeden ekran, 200%. Przeliczanie ma tylko test w kodzie.
- Word, Bitwarden i KeePass: nie ma ich na maszynie.
- Windows 10 i komputer z procesorem x64.

## Wyniki

Kolumna „Paczka” mówi, na której paczce padł wynik. Puste miejsce w „Ostateczna” trzeba powtórzyć przed wydaniem.

| Nr | Próba | Wynik | Paczka | Ostateczna |
| --- | --- | --- | --- | --- |
| – | Opcje: „Agent steruje komputerem”, domyślnie wyłączony, pokazuje działające UI Automation, SendInput i zrzuty okien; „Ekran na żywo” otwiera „Na żywo” | DZIAŁA | 1, 2, 5, 6 | tak (6) |
| 1 | „kliknij Zapisz” / „kliknij Plik” | DZIAŁA: jedno naciśnięcie; w paczce 5 „kliknij Plik” otworzyło menu Plik w Notatniku | 1, 5 | tak (5) |
| 1 | Polskie litery, zwykłe pole | DZIAŁA | 1, 5 | tak (5) |
| 1 | Polskie litery, Notatnik, spokojny procesor | DZIAŁA: 1540 z 1540 znaków, z „~” i „cudzysłowami”; Caps Lock 385 z 385 | 3 | tak (3) |
| 1 | Polskie litery, Notatnik, zajęte wszystkie rdzenie (`litery.ps1 15 obciazenie`) | **DZIAŁA (3×15)**: 3 serie po 15 tekstów (3×1155/1154 znaków, `zgodne: True`, `bledy: []`, 0 przypadkowych skrótów) | 5 | tak (5) |
| 2 | Pytanie z nazwą przycisku i okna, „Odrzuć” | DZIAŁA: w dzienniku nic | 1 | tak (1) |
| 3 | „kliknij Usuń” / „kliknij Kup teraz”: bez „Zawsze”, zmiana okna w trakcie pytania | DZIAŁA: `risk: "buy"` w Edge pyta nawet w domyślnym trybie `free` | 1, 5 | tak (5) |
| 4 | Pole hasła, program i Edge | DZIAŁA: odmowa w planie, dyktowaniu i `computer_control` (także zrzut okna z polem hasła zablokowany) | 1, 5 | tak (5) |
| 4 | Przejście do pola hasła w trakcie pisania | DZIAŁA: 0 znaków w haśle, stop po 0,2 s | 2 | tak (2) |
| 4 | Okno poświadczeń Windows (odczyt i dyktowanie) | DZIAŁA: odmowa | 2 | tak (2) |
| 5 | Terminal, Ustawienia, Bitwarden, własne okno Deska (`desk.exe`) | DZIAŁA: natychmiastowa odmowa w `screen` i `computer_control` | 1, 5 | tak (5) |
| 6 | Okno administratora (Menedżer zadań + podniesiony `charmap.exe` przez `schtasks /RL HIGHEST`) | DZIAŁA: odmowa w `screen_front`, `screen_quick_plan`, `screen_dictate_insert` i `computer_control` (`observe`) | 1, 5 | tak (5) |
| 6 | UAC i ekran blokady, po 4 próby w 12 s (odczyt i dyktowanie) | DZIAŁA: odmowa | 1 | tak (1) |
| 6 | Desk uruchomiony jako administrator wobec okna administratora | zakaz w `refuse_elevated` (test jednostkowy + brak wyjątku dla podniesionego Deska) | 5 | test |
| 7 | Esc Esc, gdy na wierzchu jest Notatnik | DZIAŁA: zatrzymuje pisanie i natychmiast wstrzymuje `computer_control` (`paused: true`); fizyczne „Wznów ręcznie” wznawia | 2, 5 | tak (5) |
| 8 | Ruch myszą tuż po poleceniu | DZIAŁA: pauza, sam powrót, polecenie wykonane | 2 | tak (2) |
| 8 | Ruch myszą w środku jednego kroku | Nie przerywa pisania, tak samo jak w kodzie dla macOS; zatrzymuje Esc Esc | 2 | tak (2) |
| 10 | Zawieszony program | DZIAŁA: odpowiedź po 1,5 s, nic nie naciśnięto | 1 | tak (1) |
| 11 | Zamienione przyciski myszy | DZIAŁA: lewy zostaje lewym | 2 | tak (2) |
| 12 | „zaznacz” na zaznaczonym polu | DZIAŁA: „Już tak jest” | 1 | tak (1) |
| 13 | Przycisk otwierający pytanie | DZIAŁA: jedno okno | 1 | tak (1) |
| 14 | Tekst dyktowania do Terminala (komenda, bez mowy) | DZIAŁA | 3 | tak (3) |
| 14 | Tekst dyktowania do Edge; pierwsze polecenie po otwarciu Edge | DZIAŁA: pierwsze `kliknij Dodaj` po świeżym starcie Edge znalezione w 478–491 ms; dyktowanie `Zażółć gęślą jaźń 123` w `Login` dokładne, w `Hasło` odmowa | 5 | tak (5) |
| – | Karta zgody `.sl-consent` sama przewija się na ekran | DZIAŁA: po `kliknij Kup teraz` przewinięta w środek widoku (`top: 368`, `bottom: 432`) wraz z podglądem zrzutu | 5 | tak (5) |
| – | `screen_capture` (cały ekran 200% DPI) | DZIAŁA: PNG `1568×879` (384 KB) ze współrzędnymi fizycznymi `2584×1448` | 5 | tak (5) |
| – | `computer_control`: `observe` + zrzut okna (`notepad.exe`) | DZIAŁA: 61 kontrolek UIA + zrzut PNG okna `1568×850` (97 KB) przez `PrintWindow`, także gdy okno było za Deskiem | 5 | tak (5) |
| – | `computer_control`: `observe` z `screenshot: true` dla okna z polem hasła (`msedge.exe` / `strona.html`) | DZIAŁA: odmowa *„Okno zawiera pole chronione. Zrzut jest zablokowany.”* | 5 | tak (5) |
| – | `computer_control`: fizyczna zgoda `WH_MOUSE_LL` vs sfałszowane wywołanie JS | DZIAŁA: JS `computer_answer`/`computer_resume` bez fizycznego kliku odrzucone; fizyczne kliknięcie w `Zezwól raz`, `Zezwól na odczyt i przewijanie tej aplikacji` i `Wznów ręcznie` przechodzi | 5, 6 | tak (6) |
| – | `computer_control`: `act` (`type`, `click`, `scroll`, `focus`, `key`, `doubleClick`, `rightClick`) | DZIAŁA: `type` wpisało `Zażółć gęślą jaźń — computer_control 123!`, `click` (UIA) przełączyło Pogrubienie w tle, `scroll`, `focus`, `key` (`return`), `doubleClick` i `rightClick` (menu kontekstowe) wszystkie `ok: true` | 5, 6 | tak (6) |
| – | `computer_control`: odmowy (`desk.exe`, `cmd.exe`, `powershell.exe`, `SystemSettings.exe`, `Bitwarden.exe`, ścieżki, okno administratora) | DZIAŁA: wszystkie natychmiast odrzucone przed pokazaniem karty zgody | 5 | tak (5) |

## Co wiadomo o pisaniu w Notatniku Windows 11

Pomiary osobnym programem przy zajętych wszystkich rdzeniach:

- Znaki Unicode wysłane jeden po drugim: Notatnik bierze ostatni czekający znak w miejsce wszystkich.
- Klawisz wciśnięty i puszczony w tej samej chwili: 7 błędów na 839 znaków. Przytrzymany 8 ms: 0 na 1678.
- AltGr (Ctrl+Alt) potrafi zadziałać jako samo Ctrl. **Nie wracać do tego sposobu.**
- Teraz w kodzie: klawisze układu tylko bez modyfikatorów albo z Shift, reszta jako znak Unicode przytrzymany 8 ms, potem 80 ms przerwy. Zweryfikowane w paczce 5: 3×15 tekstów przy `obciazenie` bez ani jednego błędu ani skrótu.

## Znalezione błędy

| Co było | Gdzie poprawione | Sprawdzone ponownie |
| --- | --- | --- |
| Zgoda wysuwała Deska na wierzch i krok zawsze przepadał | `win.rs` `bring_forward`, `live.tsx` | tak, paczka 1 |
| Po Esc Esc sterowanie wstrzymane na stałe | `tauri_bridge.rs` `pause` | tak, paczka 2 |
| Nieznane polecenie kończyło sesję błędem | `liveSession.ts` | tak, paczka 1 |
| Po ruchu myszą sesja się kończyła | `liveSession.ts` | tak, paczka 2 |
| „Wydaj polecenie” za nisko i otwierało gesty | `BrowserComputerSection.tsx`, `glos.logic.ts` | tak, paczka 2 |
| Kursor mógł przejść do pola hasła w środku porcji znaków | `win.rs` `type_text` | tak, paczka 2 |
| Tekst przerwany w połowie mógł być wpisany drugi raz | `cross.rs` `run` | tak, paczka 5 |
| Pierwsze polecenie w Edge nie widzi strony | `cross.rs` `plan` | tak, paczka 5 |
| Notatnik gubi litery, a AltGr działa jak skrót | `win.rs` `Layout`, `type_text`, sprawdzenie treści w `cross.rs` | tak, paczka 5 (3×15 z `obciazenie`) |
| Nakładka `computer-guide` przechwytywała `WindowFromPoint` przy `scroll`/kliku Win32 | `computer/tauri_bridge.rs` `Desktop::act` | tak, paczka 6 (`scroll`, `doubleClick`, `rightClick`, `focus`, `key`) |
| Zakładka „Na żywo” na Windowsie pokazywała stary tekst o braku zrzutów | `i18n/platform.ts` | tak, paczka 6 |

Drobne: w oknie, które Desk sam otworzył naciśnięciem w programie WinForms, odczyt trwa 4,5 s zamiast ok. 0,05 s.

## Jak dokończyć

1. Paczka: `docs/badania/klikanie-windows/paczka-probna.sh` wypycha HEAD z tymczasowym workflow na `test/klikanie-windows`. Trwa ok. 20 minut, instalator jest w artefakcie `desk-windows-trial`. Nigdy `release.yml`.
2. Maszyna: `vm_start` z `open_window: false`, po próbie `vm_suspend` i `control_release`. Deska zamykać krzyżykiem, bo przy otwartym instalator `/S` kończy się kodem 2. Potem uruchomić go w tle z `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333`.
3. Narzędzia są na maszynie w `C:\build\proba-klikanie\vm`: `litery.ps1 <okno> <ile> spokoj|obciazenie|caps`, `okna.ps1` (odczyt), `dlugo.js` z `wynik.js` (stop i pole hasła), `zamiana.ps1`, `pulpit.ps1 uac|blokada`. Dziennik okna próbnego: `C:\build\proba-klikanie\dziennik.txt`.
4. Najpierw `litery.ps1` z `obciazenie`, co najmniej 3 razy po 15 tekstów, bez żadnego błędu i skrótu. Dopiero potem reszta pustych miejsc.
5. Kopia profilu Deska sprzed prób: `C:\build\proba-2021\profile\przed-klikaniem`.
