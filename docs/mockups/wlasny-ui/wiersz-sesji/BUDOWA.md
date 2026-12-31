# Budowa: wiersz sesji i karty, wariant „Gałązka”

Makieta „Własny UI 6: wiersz sesji i karty, od Claude” (`wlasny-ui-6-wiersz-sesji-i-karty-claude-be6227`). Przyjęta 29.12.2026 (wersja 2). Budujemy polecany wariant „Gałązka”. Wygląd: `rows.css`, blok wspólny i `data-look="a"`. Budowa znaczników: `rows.mjs`.

## Gotowe, gdy

- [ ] Sesje gałęzi wiszą na jednej nici, a Stworki są jej węzłami.
- [ ] Podsesje, pomocnicy, kolejka testów i praca w tle odchodzą od nici łukiem.
- [ ] Otwarta sesja i jej karta u góry mają to samo światło w kolorze agenta.
- [ ] Czekająca sesja ma bursztyn z góry i słowo „czeka”, a sesja z błędem słowo „błąd”.
- [ ] „Czeka na Ciebie” wygląda jak Latarnia i pokazuje pytanie w dwóch liniach.
- [ ] Zwinięta gałąź mówi, ile ma sesji i co robią.
- [ ] Rozmowy mają Stworka agenta, a wiersze Rozmów i Botów ten sam wygląd.
- [ ] Działa wszystko z listy „Co musi zostać”.
- [ ] Sprawdzone: ciemny, jasny, „Wysoki kontrast”, pasek 248 px, sceny „sesje: dużo sesji” i „sesje: Windows”.

## Co zastępuje w kodzie

Ścieżki od `apps/desktop/src`.

| W makiecie | W aplikacji |
| --- | --- |
| `.t-row`, `.t-item` | `.se-item-row`, `.se-item` w `routes/dc/sessions.tpl.html` i `styles/sessions.css` |
| `.t-node`, `.t-work` | `.se-node`, `.se-work` |
| `.t-help`, `.t-under` | `.se-helper`, `.se-under`; znak „↳” (`.se-branch`) zastępuje łuk |
| wiersz roju | `routes/flow/SwarmRows.tsx`, te same klasy; w makiecie go nie ma, ma wyglądać jak sesja z podsesjami |
| `.t-wait` | `components/kit/work/WaitingList.tsx` i `.kw-waiting` w `kit-work.css` |
| `.t-tab` | `.ftab` w Sesjach, `.ptab` w Rozmowach |
| `.t-talk` | `.conv` i `.saved` w `routes/dc/rozmowa.tpl.html`, `styles/rozmowa.css` |
| `.t-bot` | `.bots-row` w `routes/bots.tsx`, `routes/bots.css` |

## Wartości

`--k` to kolor agenta: `oklch(from var(--av-base) var(--lum) min(calc(c * 1.8), .17) h)`, a `--lum` to .72, w jasnych motywach .62. `--kk` to ten sam kolor obrócony o +55, a dla ciepłych (odcień od 20 do 110) o -50. `--av-base` ma dziś tylko sama twarz, więc wiersz musi dostać go osobno. Światło bursztynowe to `--amber`, w jasnych motywach `oklch(from var(--amber) .78 .15 h)`.

| Część | Wartości |
| --- | --- |
| wiersz | wysokość od 44, wnętrze 4 na 8, róg 12, odstęp 2, twarz 24, nazwa 13/18, druga linia 11/16 |
| nić | 2 px, `--fg` 17% na `--rail`, oś 20 px od lewej krawędzi wiersza; stoi tylko w przerwach między twarzami, więc nie potrzebuje zasłaniania |
| łuk | 18 px szerokości (do pomocnika 26), róg 12, podsesja wcięta o 32, pomocnik zaczyna się na 44 |
| węzeł pomocnika | 8 px: pracuje pełny zielony, czeka pusty, skończony pełny szary |
| najechany | `--fg` 7%, bez ruchu |
| otwarty | trzy tła z `.t-row[data-on]`, ramka 1 px `--hairline-strong`, nazwa 600, druga linia jaśniejsza |
| pracuje | poświata 20 px pod twarzą, `--k` 60% |
| czeka | `radial-gradient(150px 34px at 40px 0, …)` bursztyn 22%, górna kreska 46% |
| czeka i otwarty | bursztyn 34%, ramka 40%, bez światła agenta |
| błąd | `--rose` 15% od lewej; słowo `--rose` 80% na `--fg` |
| uśpiony | tekst `--fg-muted` zamiast przezroczystości .72 |
| karta u góry | wysokość 34, róg 12, najwęższa 132, nazwa do 200; karta nie zwęża się poniżej nazwy, najpierw znika skrót, potem pasek się przewija |
| „Czeka na Ciebie” | tła z `.t-wait`, róg 12, pytanie do dwóch linii, przed nim „projekt · ” |

## Stany i skąd się biorą

| Stan | Źródło |
| --- | --- |
| pracuje, w tle, czeka, błąd, w kolejce, gotowe | `entry.status`, znak z `entry.icon`, słowo z `entry.stateText` |
| uśpiony | `entry.slept`; znak księżyca zamiast ptaszka |
| nieprzeczytane | `entry.unread` |
| otwarty | `entry.active`, dla kart `tab.active` |
| zwinięte podsesje | `entry.fold.marks` |
| zwinięta gałąź | nowe: policz stany sesji gałęzi tak samo jak `fold.marks`, razem z podsesjami |
| twarz rozmowy | nowe w wierszu: identyfikator agenta, który karta rozmowy ma już jako `tb.av` |

## Co musi zostać

- Klik, dwuklik (zmiana nazwy w wierszu i na karcie), prawy przycisk, przeciąganie, strzałki w drzewie, podpowiedzi.
- „główna”, chmurka, model, cena, czas, zegar pamięci podręcznej, wyciszenie, korona Kierownika, skrót.
- Kółko stanu obok twarzy: to informacja, nie ozdoba.
- Pinezka, wyciszenie i grupa przy projekcie, „Zamknij sesje w worktree”, pusty projekt, inny komputer (`.pk-head`), wiersz front (`entry.frontRow`).
- W Botach „Uruchom teraz”, „Edytuj”, „Usuń”, znak rutyny, Dot i Kanał zespołu. W Rozmowach zapisane i zmiana ich nazwy.
- Zgody nie daje się z listy: wiersz tylko otwiera sesję.

## Pułapki

- **Nazwa przed skrótem.** `.se-fit` chowa skrót, gdy nie mieści się z nazwą. Nowe słowo „czeka” zabiera miejsce modelowi, nie nazwie.
- **Nić liczy się z danych, nie z `:last-child`.** Pod sesją stoją jeszcze kolejka, tło, pomocnicy, rój i front. Wiersz musi wiedzieć, czy coś jest pod nim (`data-more`).
- **Trzecie i czwarte wcięcie** (`data-depth` 3 i 4) istnieją. Od drugiego poziomu wcięcie rośnie o 16, żeby nazwa zmieściła się w 248 px.
- **Korona podnosi wiersz** (`:has(.se-crown)`), więc nić nad nim jest krótsza.
- **Światła stoją.** W pętli ruszają się tylko twarze i kółka. Zmierzone przy 40 sesjach: 4,8% głównego wątku, dzisiejszy wygląd 4,3%.
- **Drzewo nie rysuje się od słów agenta** (`useQuietChats`). Nie dodawaj zegara ani obserwatora do wiersza.
- **Bursztyn znaczy tylko „czeka na Ciebie”.** Światło ciepłych agentów idzie w róż, nigdy w żółty.
- `.se-state` i `notices.css` (kropka nieprzeczytanych) są wspólne dla Sesji, Rozmów i Botów.
