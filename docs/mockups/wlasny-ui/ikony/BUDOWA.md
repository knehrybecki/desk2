# Budowa: ikony, które się rozumie, wariant „Podpis tam, gdzie trzeba”

Makieta „Własny UI: ikony, które się rozumie, od Claude” (`wlasny-ui-ikony-ktore-sie-rozumie-od-cla-640cdd`), przyjęta 29.12.2026 (wersja 1, bez uwag). Budujemy polecany wariant „Podpis tam, gdzie trzeba”. Pełny spis ikon bez podpisu z `merge/desk2-2.0.23`: `SPIS.md` obok. Wspólny lewy pasek z makietą „Własny UI: jedno wejście do ustawień, od Claude” (`../ustawienia-wejscie`).

## Gotowe, gdy

- [ ] Wszystkie trzy mylące siatki kwadratów (Sesje, Makiety, Więcej/Ekrany) mają trzy wyraźnie różne kształty ikon.
- [ ] Ważne i niejasne czynności mają krótki podpis po polsku (lewy pasek 76 px, pasek górny: Historia / Zmiany / Obok / Widok sesji, Zorza: + Dodaj i Na żywo, panel po prawej: Pliki / Strona / Pamięć / Notatka / Git).
- [ ] Sama ikona zostaje wyłącznie przy powszechnie znanych czynnościach (`×`, `+`, `🔍`, `📋`, `🎤`, `↑`, `⌄`), każda z szybkim dymkiem po polsku i skrótem, dostępnym także z klawiatury (`:focus-visible`).
- [ ] Jedna czynność = jedna ikona wszędzie: suwaki dla wszystkich wejść do ustawień i widoku, folder dla Plików.
- [ ] Rzadkie akcje w nagłówku kafelka sesji (siatka) trafiają do podpisanego menu „Więcej” z pełnymi nazwami.
- [ ] Wszystkie 9 przycisków ze spisu bez `title` (w tym `routes/bots.tsx:1199` bez `aria-label`) dostają `title` i `aria-label`.
- [ ] W wąskim oknie (`< 900 px`) lewy pasek zwęża się do 56 px z dymkami, a w pasku górnym „Historia” i „Obok” chowają się do podpisanego menu „Więcej”.
- [ ] Sprawdzone: 12 motywów, okno 800 × 500, angielski, klawiatura (`Tab`), ograniczony ruch.

## Tabela zmian dla Neona: stara ikona → nowa → podpis → dymek

| Miejsce (plik) | Stara ikona | Nowa ikona | Podpis | Dymek (`title` + skrót) |
| --- | --- | --- | --- | --- |
| Lewy pasek: Sesje (`icons.tsx`) | 4 nierówne prostokąty (`IconSessions`) | Okno z `>_` (terminal/sesja) | `Sesje` (w `< 900 px` schowany) | `Sesje · ⌘1–9` |
| Lewy pasek: Makiety (`icons.tsx`) | 3 prostokąty (`IconMockup`) | Ekran / plansza z liniami | `Makiety` | `Makiety · ⌘⌥M` |
| Lewy pasek: Ekrany (`Rail.tsx`) | 4 kwadraty (`IconGrid`, „Więcej”) | Warstwy (`IconLayers`) | `Ekrany` | `Pozostałe ekrany i aplikacja` |
| Lewy pasek: Ustawienia (`Rail.tsx`) | 3 suwaki (`IconSliders`, „Opcje”) | 3 suwaki (`IconSliders`) | `Ustawienia` | `Ustawienia · ⌘O` |
| Lewy pasek: Pierwsze kroki (`Rail.tsx`) | Goły niebieski pierścień | Usunięte z paska (jest na Starcie i w Ustawieniach) | — | — |
| Pasek nad sesją: Historia (`sessions.tpl.html:155`) | Zegar ze strzałką | Zegar ze strzałką | `Historia` (w `< 900 px` w „Więcej”) | `Historia sesji` |
| Pasek nad sesją: Podział (`sessions.tpl.html:157`) | Prostokąt z linią w środku | Prostokąt z linią w środku | `Obok` (w `< 900 px` w „Więcej”) | `Druga sesja obok` |
| Pasek nad sesją i rozmową: Widok (`sessions.tpl.html:159`, `rozmowa.tpl.html:65`) | Koło zębate (`⚙️`) | 3 suwaki (`SlidersHorizontal`) | `Widok sesji` / `Widok rozmów` | `Widok sesji` / `Widok rozmów` |
| Pole pisania Zorza: Dodaj + spinacz (`chat.tpl.html:116,147`) | `+` obok `📎` (dubel) | Jedno `+` (załącznik pierwszy w menu + wklejanie/upuszczanie) | `Dodaj` (w wąskim oknie samo `+`) | `Dodaj plik, załącznik, skill albo narzędzie` |
| Pole pisania Zorza: Na żywo (`chat.tpl.html:182`) | 5 pionowych kresek | 5 pionowych kresek | `Na żywo` | `Rozmowa głosowa na żywo` |
| Panel prawy: Pliki (`FilePanel.tsx:568`) | `PanelRight` (prostokąt z linią) | `Folder` | `Pliki` | `Panel plików · ⌘⌥F` |
| Panel prawy: Przeglądarka (`BrowserToggle.tsx`) | `Globe` | `Globe` | `Strona` | `Pokaż przeglądarkę · ⌘W` |
| Panel prawy: Pamięć (`FilePanel.tsx:582`) | `Brain` (mózg) | `BookOpen` (książka) | `Pamięć` | `Pamięć projektu` |
| Panel prawy: Notatka (`SessionNote.tsx:72`) | Kartka z ołówkiem | Kartka z ołówkiem | `Notatka` | `Notatka sesji` |
| Panel prawy: Git (`FilePanel.tsx:605`) | `GitBranch` | `GitBranch` | `Git` | `Git` |
| Nagłówek kafelka w siatce (`sessions.tpl.html:255-261`) | 7 gołych ikon obok siebie | Powiększ + `Więcej` (menu z nazwami) + `×` | `Więcej` | `Powiększ` / `Więcej opcji` / `Zamknij` |
| Brakujące dymki (9 miejsc ze `SPIS.md`) | Brak `title` (w `bots.tsx:1199` brak też `aria-label`) | Bez zmiany ikony | Bez zmiany | Dodać `title` i `aria-label` po polsku |

## Dymki dostępne z klawiatury (`components/kit/Tooltips.tsx`)

- Rozszerzyć `Tooltips.tsx` o zdarzenia `focusin` / `focusout` (dla `:focus-visible`), żeby każda ikona z `title` pokazywała dymek Tafli także przy nawigacji klawiaturą (`Tab`), nie tylko myszką.
- Na lewym pasku zastąpić własne `.dk .tip` (działające tylko na `:hover`) wspólnym mechanizmem `Tooltips.tsx` z `title="Nazwa · ⌘…"`, albo dodać `.dk:focus-visible .tip`.

## Pułapki

- **Nie zwężaj przycisków z podpisem do uciętych „Widok s…”.** Gdy brakuje miejsca w pasku górnym (`< 900 px`), całe pozycje (`Historia`, `Obok`) przechodzą do podpisanego menu `Więcej`, a `Widok sesji` skraca się do całego słowa `Widok`.
- **Nie dokładaj podpisów do przycisków w wierszach Gałązki i Botów.** `×`, `+`, `⌄` i akcje najechania na wiersz zostają lekkimi ikonami z szybkim dymkiem, żeby nie poszerzać paska bocznego.
- **Zmiana szerokości lewego paska (56 → 76 px)** musi być skoordynowana w `Rail.tsx` i `rail.ts` z makietą „jedno wejście do ustawień”.
