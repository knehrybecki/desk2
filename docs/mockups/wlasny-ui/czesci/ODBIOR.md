# Odbiór: przyciski, menu i okna „Tafla” (commit 6a886d49)

Wzór: `BUDOWA.md` obok i makieta b57593, wersja 2. Sprawdzone w Chrome bez okna, na żywej aplikacji z commita `6a886d49`, w ciemnym i jasnym motywie, w 12 motywach kontrastu i w oknie 800 × 500. Pominięto 11 punktów z odbioru wiersza sesji (były jeszcze sprzed poprawek). **Jeszcze nie scalać: najpierw 3 krótkie poprawki (okno 800 × 500, `.seg` w oknie i stopka w 2 oknach).**

Ścieżki od `apps/desktop/src`.

## Wymagania

| Wymaganie | Wynik | Dowód |
| --- | --- | --- |
| Wygląd w jednym miejscu (`styles/kit-coss.css`), bez wyjątków na ekranach | DONE | `styles/kit-coss.css:11-27`; pliki ekranów tylko usuwają stare nadpisania |
| Pięć rodzajów przycisków × siedem stanów | DONE | `styles/kit-coss.css:45-122`, `components/ui/button.tsx`; główny ze światłem `--kit-c1`, zwykły z taflą, cichy `.btn-quiet` na „Anuluj”, ikona, usuwanie (czerwone słowo, pełny czerwony `.btn-danger-solid` tylko w oknach potwierdzenia), `data-busy`, `data-done`, `disabled` |
| Menu, prawy przycisk, wybór z listy, okna, paleta i podpowiedź z jednej tafli | PARTIAL | `styles/kit-coss.css:198-496`, `components/Palette.tsx`, `components/kit/Tooltips.tsx`; tafla, światło od lewej, ptaszki po prawej, paleta bez ruchu i dymek ze skrótem działają. Dwa okna zostały ze starą stopką (poprawka 3) |
| Okno usuwania: czerwone światło, lista skutków, pełny czerwony przycisk | DONE | `components/ClosingHost.tsx:428-460`; `data-tone="bad"`, `data-small="true"` (420 px), znak kosza 36 × 36, `.dlg-will`, `.btn-danger-solid` (ciemny tekst w ciemnych motywach, biały w jasnych) |
| Przycisk w trakcie pracy (`data-busy`) nie pozwala kliknąć drugi raz | DONE | `components/ui/button.tsx`, `styles/kit-coss.css:47`, `components/dialogs.tsx` (`busy`) |
| Domyślny fokus w oknach usuwania i zgody bez zmian | DONE | `CloseDialog` (`ClosingHost.tsx:455`): fokus na „Anuluj” (`btn-quiet`), sprawdzone na żywo w obu motywach; `AskFirst` (`AskFirst.tsx:33`, usuń bota): fokus na „Anuluj”; `automations.tpl.html:267`, `remote.tpl.html:250`: `autoFocus` na „Anuluj”; karta zgody „Latarnia” nie była ruszana |
| Klawiatura, Escape, `.switch::before`, bez `rgb()` i wartości spoza skali | DONE | Escape zamyka okna i paletę, fokus wraca do wywołującego (`ui/dialog.tsx:96-105`), `.switch::before` ma `inset: -5px -4px`, `kit-coss.css` bez ręcznych `rgb()` i bez `13/14/34 px` w odstępach |
| 12 motywów, kontrast, ograniczony ruch | DONE | Zmierzone w 12 motywach na wskazanej pozycji usuwającej w menu i na `.btn-danger-solid`: zero wartości poniżej 4,5 : 1. Przy ograniczonym ruchu okna tylko gasną (`kitFade`), bez skali i obrotu |
| Okno 800 × 500 | PARTIAL | Poprawka 1: w 800 × 500 okno „Nowy projekt” ucina stopkę z przyciskami i oba pola wyboru |

## Poprawki przed scaleniem

1. **Okno 800 × 500 ucina „Nowy projekt”** (`styles/kit-coss.css:269,279`). `.scrim` ma sztywne `padding-top: 80px`, a `.dialog` `max-height: calc(100% - 120px)`. Przy wysokości okna 500 px zostaje 380 px i w „Nowy projekt” znikają pola `git init` / `Start z aplikacją` oraz cała stopka (`Anuluj`, `Utwórz i otwórz sesję`), mimo że okno ma ok. 420 px i zmieściłoby się w całości. Oczekiwane: w niskim oknie (albo stale) zmniejszyć górny odstęp i zapas wysokości, np. `.scrim { padding-top: min(80px, 6vh); }` i `.dialog { max-height: calc(100% - 48px); }` (przy przewijaniu lampa u góry już teraz stoi w miejscu).
2. **Wybór agenta (`.seg`) rozciąga się na całą szerokość okna** (`styles/kit-coss.css:125`). W „Nowy projekt” `.seg` siedzi w pionowym `label.lbl` i rozciąga się na 440 px, zostawiając dużą pustą czarną dziurę po prawej stronie od „shell”. Wzór (`parts.css:16`) ma `.k-body .k-lab .k-seg { align-self: flex-start; }`. Oczekiwane: `.dialog .seg { align-self: flex-start; }` (albo `align-self: flex-start` na `.lbl > .seg`).
3. **Dwa okna bez `.dlg-foot`** (`routes/dc/accounts.tpl.html:200-204`, `routes/dc/remote.tpl.html:250,259`). „Dodaj konto” ma nadal `<div class="hr"></div>` i `<div class="row" style="justify-content:flex-end">`, a okna w `remote.tpl.html` mają `<div class="row" style="justify-content: flex-end">` zamiast `<div class="dlg-foot">`, więc stopka nie ma tła i kreski od brzegu do brzegu jak w pozostałych oknach. W `remote.tpl.html` przy potwierdzeniu rozłączenia (`confirming`) warto też dodać `data-tone="bad"` i `data-small="true"` na `.dialog`.

## Drobne (opcjonalne)

- Okna usuwania w szablonach DC (`docker.tpl.html:462`, `servers.tpl.html:566`, `automations.tpl.html:257`, `review.tpl.html:436`) mają czerwone światło i pełny czerwony przycisk, ale zostały przy nagłówku `<div class="between"><h2 class="subheading">` bez `.dlg-head` i znaku `.dlg-sign`. Według `BUDOWA.md` znak jest opcjonalny, więc nie blokuje scalenia, ale ujednolicenie nagłówka podniesie spójność.
- W `AskFirst.tsx:30` (inline potwierdzenie usunięcia bota pod wierszem) przycisk „Tak, usuń” używa `btn-primary` zamiast `btn-danger-solid`; zostawiam do decyzji, bo `AskFirst` bywa używane też do pytań bez usuwania.

## Czego nie sprawdzono

Testów i typów (zrobi to Kierownik po scaleniu), WebKit oraz wersji angielskiej w każdym oknie (sprawdzono układ i zawijanie w polskiej, która jest dłuższa).
