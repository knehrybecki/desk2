# Budowa: pasek Rozmów, wariant „Gałązka rozmów”

Makieta „Własny UI 9: pasek Rozmów, od Claude” (`wlasny-ui-9-pasek-rozmow-od-claude-2c57f2`), przyjęta 29.12.2026 (wersja 1, bez uwag). Budujemy polecany wariant „Gałązka rozmów”. Wygląd: `list.css` (blok wspólny i bez `data-r="b"`). Budowa znaczników: `list.mjs`. Korzysta z przyjętych części: wiersz i nić z „Gałązki” (`../wiersz-sesji`), przyciski, menu i dymek z „Tafli” (`../czesci`), światło pola z „Zorzy” (`../pole-pisania`) oraz przyjęte twarze firm (`../twarze-firm`).

## Gotowe, gdy

- [ ] Nagłówek paska ma jedną linię: tytuł „Rozmowy”, przycisk dzielony „+ Nowa” ze strzałką (menu z „Nowa rozmowa ⌘R” i „Tymczasowa”) oraz ikonę ukrycia listy.
- [ ] Pole szukania jest ciche i świeci światłem Zorzy dopiero przy wpisywaniu albo gdy ma tekst; ma przycisk czyszczenia i podświetla pasujące słowa.
- [ ] Sekcja „Zapisane” znika całkowicie, gdy nie ma w niej żadnej rozmowy (bez „Zapisane 0” i podpowiedzi).
- [ ] Rozmowy czekające na użytkownika trafiają na samą górę do sekcji „Czeka na Ciebie” ze światłem Latarni (`--amber`) i pokazują w drugiej linii, o co agent pyta.
- [ ] Każdy wiersz rozmowy ma twarz agenta (24 px), dwie linie (tytuł + godzina w kroju `--font` z `tabular-nums`; niżej projekt i ostatnie zdanie albo co agent robi), a światło otwartej rozmowy zgadza się ze światłem karty u góry.
- [ ] Nieprzeczytane ma kropkę `--accent` (8 px) po prawej w miejscu znaku stanu i mocniejszą nazwę (700), bez ptaszka „gotowe”.
- [ ] Rozmowy „Ekran na żywo” z jednego dnia zwijają się w jeden wiersz z licznikiem; po rozwinięciu wiszą na nici z łukiem, nazwane pierwszym poleceniem użytkownika, z godziną, czasem trwania i liczbą czynności.
- [ ] Dymek karty u góry pojawia się tylko wtedy, gdy nazwa jest ucięta, stoi pod kartą i ma najwyżej dwie linie, nie zasłaniając treści obok paska.
- [ ] Przy zwiniętym pasku przycisk otwierania przy kartach pokazuje bursztynową liczbę czekających rozmów (gdy > 0).
- [ ] Wszystko, co dziś działa (nowa, tymczasowa, szukaj, zapisz, zmiana nazwy, usuń, skróty klawiszowe, zwijanie, wysuwanie w wąskim oknie), działa dalej.
- [ ] W spoczynku nic się nie rusza; przy ograniczonym ruchu nie rusza się nic.
- [ ] Sprawdzone: 12 motywów, szerokość paska 232 px, wąskie okno (szuflada), zwinięty pasek.

## Co zastępuje w kodzie

Ścieżki od `apps/desktop/src`. Wygląd zmienia się w `styles/rozmowa.css`, układ w `routes/dc/rozmowa.tpl.html` i `routes/rozmowa.tsx`, stany w `lib/conversationList.ts`.

| W makiecie | W aplikacji |
| --- | --- |
| `.c-top`, `.c-split`, `.c-menu` | `.list-head` i `.temp-chat` z `.list-tools` w `routes/dc/rozmowa.tpl.html` |
| `.c-find` | `.find` w `.list-tools` |
| `.c-sec[data-wait]` | nowa grupa „Czeka na Ciebie” nad „Zapisane” |
| `.c-sec` („Zapisane”) | `.thread-group` + lista `.saved`; renderować tylko gdy `saved.length > 0` |
| `.c-row`, `.c-it`, `.c-tools` | `.conv`, `.conv-main`, `.conv-tools` oraz `.saved` (jeden wspólny wygląd wiersza) |
| `.c-ed` | tryb edycji nazwy w `.saved` (`pin.editing`) |
| `.c-lv`, `.c-kid` | grupowanie rozmów `screenLive` z tego samego dnia |
| `.c-none` | `.noList` (osobno: brak rozmów i brak wyników szukania z przyciskiem „Wyczyść szukanie”) |
| `.c-tab`, `.c-tip` | `.ptab` w `.ptab-strip` i dymek przy długiej nazwie |
| `.c-open` z `em` | `.list-open` przy kartach u góry |

## Wartości

`--line` to `--fg` 17% na `--rail`. `--am` to `--amber`, w jasnych motywach `oklch(from var(--amber) .78 .15 h)`. `--k` i `--kk` to kolor agenta tak jak w Gałązce (`avatarToneStyle`).

| Część | Wartości |
| --- | --- |
| pasek | domyślnie 272 px, tło `--rail`, brzeg wewnętrzny `--pad: 12px`; przy `<= 250px` (`@container`) nagłówek 14 px, z „+ Nowa” zostaje samo „+” |
| nagłówek `.c-top` | wysokość 46 px, wnętrze `0 8px 0 20px`, tytuł 16/24 i 600, przycisk dzielony (`.k-b[data-kind="plain"]`, lewy róg `8 4 4 8`, strzałka szer. 24 px i róg `4 8 8 4`, odstęp 1 px), menu szer. 236 px pod przyciskiem |
| pole szukania `.c-find` | wysokość 32 px, margines `2px 12px 8px`, róg 8 px, tło `--fg` 5% (hover 8%), przy fokusie/tekście światło Zorzy (`--c1` 34%, `--c2` 28%), obwódka `--focus-ring` |
| grupy `.c-sec` | odstęp między grupami 16 px, nagłówek 11/16, w „Czeka na Ciebie” kolor `--amber` |
| wiersz `.c-row` | odstęp 2 px, róg 12 px, wysokość od 44 px, wnętrze `4px 8px`, odstęp elementów 8 px, twarz 24 px |
| tekst wiersza | linia 1: nazwa 13/18 i 500 (otwarta 600, nieprzeczytana 700), godzina 11/16 `--font` `tabular-nums`; linia 2: 11/16 `--fg-muted`, projekt do 45% szerokości, po kropce ostatnie zdanie lub stan |
| nieprzeczytane | kropka 8 × 8 px (`--accent`), margines `0 3px`, po prawej w drugiej linii |
| otwarta `[data-on]` | światło agenta (`--k` 40%, `--kk` 36%, w jasnych 30% i 20%) na `--elevated`, obwódka `--hairline-strong` |
| czeka `[data-st="wait"]` | światło Latarni od góry (`--am` 22%, kreska 46%), słowo „czeka” i pełna kropka w `--amber` |
| pracuje / w tle | lekka poświata `--k` 60% pod twarzą, otwarte kółko `--emerald` (1,1 s / 2,6 s) |
| tymczasowa `[data-tmp]` | przerywana obwódka `1.5px dashed` wokół twarzy (`--fg` 40%), nazwa kursywą, w drugiej linii „tymczasowa · znika po zamknięciu” |
| przyciski wiersza `.c-tools` | pojawiają się na hover i focus-within, tło `--elevated-2`, róg 8 px; ukrywają godzinę i kropkę nieprzeczytanych, a tekst dostaje `padding-right: 48px` |
| grupa „Ekran na żywo” | ikona 24 × 24 px, róg 8 px (`--c1` 18% na `--rail`), licznik przy nazwie, strzałka obracana o `-90deg` po zwinięciu; zwinięta z nowymi pokazuje „N nowych” w `--accent` |
| gałązka na żywo `.c-kid` | wysokość od 28 px, wcięcie 44 px, węzeł 8 px w osi 30 px, nić 2 px w osi 19 px z łukiem 8 px; nazwa 12/16, pod spodem `HH:MM · X min · Y czynności` albo „zakończona od razu” |
| dymek karty `.c-tip` | pod kartą (`top: 38px`, `left: 0`), max-width 260 px, `-webkit-line-clamp: 2` |
| pusto / brak wyników | Stworek Deska 48 px (`rest` przy pustym, `sleep` przy braku wyników), odstęp 12 px, padding góry 64 px |

## Czego dzisiejsze dane nie mają (do dopisania przy budowie)

1. **Ostatnie zdanie (`preview`) i autor (`byMe`)**: indeks rozmów (`keptChats`) trzyma dziś tytuł, projekt i czas, ale nie ostatnią wiadomość. Trzeba dopisać krótkie podsumowanie (np. do 120 znaków ostatniej widocznej wypowiedzi + czy napisał ją użytkownik) przy zapisie wątku albo brać z załadowanego `Thread`.
2. **Tekst bieżącej czynności (`now`)**: przy `status === "working"` / `"waiting"` / `"error"` druga linia pokazuje, co agent teraz robi albo o co pyta (z aktywnego kroku w `Thread` lub z `NoticeView.rows`). Gdy brak szczegółu, zostaje samo słowo stanu i ostatnie zdanie.
3. **Nazwy i metadane rozmów „Ekran na żywo”**: dziś wszystkie rozmowy z `screenLive` mają tytuł „Ekran na żywo”. Pierwsze polecenie użytkownika jest już w treści rozmowy (po `Użytkownik:` w `lib/screenLive.ts`), więc nawet stare rozmowy można nazwać pierwszym poleceniem; warto też zapisać znacznik rozmowy na żywo, czas trwania w minutach i liczbę czynności, żeby grupować je per dzień bez otwierania plików.
4. **Nieprzeczytane bez ptaszka „gotowe”**: `lib/conversationList.ts:61` zamienia dziś `unread` na `status: "finished"`. Należy zostawić `unread: true` osobno i nie ustawiać `status: "finished"`, żeby wiersz pokazywał niebieską kropkę zamiast ptaszka.
5. **Szukanie w podsumowaniu i w poleceniach na żywo**: dziś filtr w `routes/rozmowa.tsx` szuka tylko po tytule i projekcie. Trzeba rozszerzyć filtr o `preview` i polecenia dzieci w grupie „Ekran na żywo”, dodać licznik „Znaleziono N rozmów” oraz podświetlenie `<mark>`.
6. **Licznik czekających na przycisku „Pokaż listę”**: przekazać liczbę rozmów ze `status === "waiting"` do `.list-open` przy zwiniętym pasku.

## Pułapki

- **Nie używaj logo firmy w pustym stanie.** Pusta lista i brak wyników należą do Deska, nie do konkretnej firmy — użyj Stworka Deska, nigdy logo Claude/OpenAI/Gemini.
- **Nie ukrywaj przycisku „Tymczasowa” bez dostępu z klawiatury.** Menu przy „+ Nowa” musi mieć obsługę Escape, strzałek i focus-visible z Tafli.
- **Sprawdź tło obwódki znaku stanu (`--on`).** Na nieaktywnym wierszu tło to `--rail`, na otwartym `--elevated`; przekaż `--on`, żeby obwódka znaku stanu przy logo nie wycinała dziury w kolorze `--canvas`.
- **Dymek karty pokazuje się tylko przy uciętej nazwie** (`scrollWidth > clientWidth`) i nie może wystawać w lewo nad pasek ani w prawo poza okno.
