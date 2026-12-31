# Spis ikon Deska bez podpisu (stan z `merge/desk2-2.0.23`)

Ścieżki od `apps/desktop/src`. Uwaga: nie znamy konkretnych skarg użytkowników na poszczególne ikony — poniższe flagi to ocena na podstawie spisu z kodu.

Legenda flag:
- **[DUPLIKAT KSZTAŁTU]** — ta sama albo prawie identyczna ikona oznacza różne rzeczy.
- **[RÓŻNE IKONY]** — ta sama czynność ma różne ikony w różnych miejscach.
- **[NIEJASNA]** — bez podpisu trudno odgadnąć znaczenie.
- **[BRAK DYMKA]** — przycisk nie ma atrybutu `title` (albo używa wyłącznie własnego dymka CSS bez wsparcia klawiatury).

## 1. Lewy pasek (`components/Rail.tsx`, `components/icons.tsx`)

| Plik:linia | Ikona dziś | Co robi | `aria-label` | Dymek (`title`/`.tip`) | Flagi (ocena ze spisu) |
| --- | --- | --- | --- | --- | --- |
| `Rail.tsx:176` | Lupa (`IconSearch`) | Otwiera paletę szukania (`⌘P`) | Tak | `.tip` (brak `title`) | Uniwersalna, ale brak dymka na fokusie |
| `Rail.tsx:157` (`start`) | Dom (`IconHome`) | Start | Tak | `.tip` | Czytelna |
| `Rail.tsx:157` (`sesje`) | 4 nierówne prostokąty (`IconSessions`) | Sesje (`⌘1–9`) | Tak | `.tip` | **[DUPLIKAT KSZTAŁTU]** wygląda prawie jak `Więcej` i `Makiety`; **[NIEJASNA]** |
| `Rail.tsx:157` (`rozmowa`) | Dymek czatu (`IconChat`) | Rozmowy (`⌘R`) | Tak | `.tip` | Czytelna |
| `Rail.tsx:157` (`makiety`) | 3 prostokąty (`IconMockup`) | Makiety (`⌘⌥M`) | Tak | `.tip` | **[DUPLIKAT KSZTAŁTU]** myli się z `Sesje` i `Więcej`; **[NIEJASNA]** |
| `Rail.tsx:157` (`boty`) | Robot (`IconBot`) | Boty (`⌘⌥B`) | Tak | `.tip` | Czytelna |
| `Rail.tsx:187` | Kula z 3 pierścieniami (`.orb-btn`) | Mów do Desk / pasek głosu | Tak | `title` | **[NIEJASNA]** |
| `Rail.tsx:198` | Dzwonek (`IconBell`) | Powiadomienia | Tak | `.tip` | Czytelna |
| `Rail.tsx:250` | 4 równe kwadraty (`IconGrid`) | Menu „Więcej” (ekrany + część ustawień) | Tak | `.tip` | **[DUPLIKAT KSZTAŁTU]** prawie identyczna jak `Sesje`; **[NIEJASNA]** |
| `Rail.tsx:339` | Niebieski pierścień postępu | Pierwsze kroki (onboarding) | Tak | `.tip` | **[NIEJASNA]** bez napisu i liczby wygląda jak ładowanie |
| `Rail.tsx:377` | 3 suwaki (`IconSliders`) | Opcje (`⌘O`) | Tak | `.tip` | **[RÓŻNE IKONY]** inne niż koło zębate w Sesjach/Rozmowach i `Settings2` w CPU |
| `icons.tsx:45,51,57` | `Workflow` (3 kółka), `Skille` (8 promieni), `Przegląd` (gałąź Git) | Ekrany przypinane | Tak | `.tip` | **[NIEJASNA]** (`Skille` jak iskra/Claude, `Workflow` jak Git); **[DUPLIKAT KSZTAŁTU]** (`Przegląd` = `Git` w panelu prawym) |

## 2. Pasek nad sesją i rozmową (`routes/dc/sessions.tpl.html`, `routes/dc/rozmowa.tpl.html`)

| Plik:linia | Ikona dziś | Co robi | `aria-label` | Dymek | Flagi (ocena ze spisu) |
| --- | --- | --- | --- | --- | --- |
| `sessions.tpl.html:8,119` | Prostokąt z linią po lewej | Ukryj / Pokaż drzewo pracy | Tak | `title` | **[DUPLIKAT KSZTAŁTU]** prawie taka sama jak „Druga sesja obok” i „Panel plików” |
| `sessions.tpl.html:7,137` | Plus (`+`) | Nowy projekt / Nowa karta (`⌘D`) | Tak | `title` | Uniwersalna (warto zaznaczyć różnicę w dymku) |
| `sessions.tpl.html:155` | Zegar ze strzałką cofania | Historia sesji | Tak | `title` | **[NIEJASNA]** wygląda jak „Cofnij” (`Undo`), a w Automatyzacjach ta sama ikona to „Historia i opcje” |
| `sessions.tpl.html:156` | `±` + napis „Zmiany” | Zmiany obok (`⌘⇧D`) | Tak | `title` | Ma już podpis „Zmiany” — dobry wzór |
| `sessions.tpl.html:157` | Prostokąt z linią w środku | Druga sesja obok (split) | Tak | `title` | **[DUPLIKAT KSZTAŁTU]** myli się z „Ukryj drzewo” i „Panel plików”; **[NIEJASNA]** |
| `sessions.tpl.html:159`, `rozmowa.tpl.html:65` | Koło zębate (`⚙️`) | „Ustawienia widoku” | Tak | `title` | **[RÓŻNE IKONY]** inne niż suwaki w `Opcje`; myli się z głównymi ustawieniami |
| `sessions.tpl.html:255-261` | 3 ikony układu + strzałka + powiększ + `...` + `×` | Akcje kafelka sesji | Tak | `title` | **[NIEJASNA]** 7 ikon obok siebie w trybie siatki; strzałki skośne nieoczywiste |
| `rozmowa.tpl.html:4,54` | Prostokąt z linią po lewej | Ukryj / Pokaż listę rozmów | Tak | `title` | **[DUPLIKAT KSZTAŁTU]** jak wyżej |
| `rozmowa.tpl.html:22-23` | Ptaszek / `×` | Zapisz / Anuluj zmianę nazwy | Tak | **BRAK** | **[BRAK DYMKA]** |
| `rozmowa.tpl.html:58` | `×` | Zamknij kartę rozmowy | Tak | **BRAK** (title jest na przycisku obok) | **[BRAK DYMKA]** |

## 3. Pole pisania „Zorza” (`components/chat/chat.tpl.html`)

| Plik:linia | Ikona dziś | Co robi | `aria-label` | Dymek | Flagi (ocena ze spisu) |
| --- | --- | --- | --- | --- | --- |
| `chat.tpl.html:116` | Plus (`+`) | Menu: Załącznik, Plik `@`, Skill `/`, Popraw prompt, Workflow, MCP | Tak | `title` | **[RÓŻNE IKONY]** dubluje `📎` stojące tuż obok; bez podpisu nie widać, że tu są narzędzia MCP i skille |
| `chat.tpl.html:147` | Spinacz (`📎`) | Załącz plik albo obrazek | Tak | `title` | Uniwersalna, ale dubluje pierwszą pozycję w `+` |
| `chat.tpl.html:150,162,165` | Tarcza, pętla, węzły + podpisy | „Pytaj o zgodę”, „Wytrwały”, „Rój” | Tak | `title` | Mają podpisy — dobry wzór (zostają bez zmian) |
| `chat.tpl.html:177` | Kółko + `%` | Kontekst (zużycie tokenów) | Tak | `title` | Z procentem jest czytelna |
| `chat.tpl.html:180` | Mikrofon (`🎤`) | Dyktuj | Tak | `title` | Uniwersalna |
| `chat.tpl.html:182` | 5 pionowych kresek | Rozmowa głosowa na żywo | Tak | `title` | **[NIEJASNA]** bez podpisu wygląda jak korektor dźwięku albo głośność |

## 4. Panel po prawej (`components/file-panel/FilePanel.tsx`, `BrowserToggle.tsx`, `SessionNote.tsx`)

| Plik:linia | Ikona dziś | Co robi | `aria-label` | Dymek | Flagi (ocena ze spisu) |
| --- | --- | --- | --- | --- | --- |
| `FilePanel.tsx:568` | `PanelRight` (prostokąt z linią po prawej) | Otwórz panel plików | Tak | `title` | **[DUPLIKAT KSZTAŁTU]** wygląda jak przełącznik paska, nie jak Pliki |
| `BrowserToggle.tsx` | `Globe` (globus) | Pokaż przeglądarkę (`⌘W`) | Tak | `title` | **[DUPLIKAT KSZTAŁTU]** ta sama ikona co ekran Przeglądarka na lewym pasku |
| `FilePanel.tsx:582` | `Brain` (mózg) | Pamięć projektu | Tak | `title` | **[NIEJASNA]** bez podpisu nieoczywista |
| `SessionNote.tsx:72` | Kartka z ołówkiem | Notatka sesji | Tak | `title` | **[NIEJASNA]** |
| `FilePanel.tsx:605` | `GitBranch` | Panel Git | Tak | `title` | **[DUPLIKAT KSZTAŁTU]** ta sama ikona co ekran Przegląd na lewym pasku |
| `FilePanel.tsx:687,692` | Odśwież, Zamknij | Odśwież / zamknij panel | Tak | **BRAK** | **[BRAK DYMKA]** |

## 5. Inne ekrany (Boty, Powiadomienia, Konta, Automatyzacje, Ustawienia)

| Plik:linia | Ikona dziś | Co robi | `aria-label` | Dymek | Flagi (ocena ze spisu) |
| --- | --- | --- | --- | --- | --- |
| `bots.tsx:1199` | `×` (wyczyść filtr botów) | Czyści pole szukania | **BRAK** | **BRAK** | **[BRAK DYMKA]** brak także `aria-label` |
| `bots.tsx:1560,1796` | `×` (zamknij okno / odepnij projekt) | Zamknij / Odepnij | Tak | **BRAK** | **[BRAK DYMKA]** |
| `automations.tpl.html:54` | Zegar (`history-btn`) | „Historia i opcje” | Tak | `title` | **[DUPLIKAT KSZTAŁTU]** + mieszane znaczenie |
| `accounts.tpl.html:104,169` | `...` / `×` | Menu konta / zamknij okno | Tak | **BRAK** | **[BRAK DYMKA]** |
| `NoticeBox.tsx:51`, `CpuPanel.tsx:110` | `SlidersHorizontal` / `Settings2` | Ustawienia powiadomień / temperatury | Tak | `title` | **[RÓŻNE IKONY]** bez podpisu |
| `sessions.tpl.html:103,506` | `×` | Usuń ukryty projekt / zamknij okno | Tak | **BRAK** | **[BRAK DYMKA]** |
