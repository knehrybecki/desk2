# Budowa: powiadomienia, wariant „Latarenki”

Makieta „Własny UI 8: powiadomienia, od Claude” (`wlasny-ui-8-powiadomienia-od-claude-43323e`), przyjęta 29.12.2026 (wersja 1, bez uwag). Budujemy polecany wariant „Latarenki”. Wygląd: `notices.css`, blok wspólny i `data-n="a"`. Przyciski, menu i tafla są z „Własny UI 7” (`../czesci`), światło z karty zgody.

## Gotowe, gdy

- [ ] Karta ma światło swojego rodzaju: bursztyn czeka, róż stanęło, zieleń skończone.
- [ ] Zielone światło błyska raz i gaśnie. Po wejściu kart nic się w nich nie rusza.
- [ ] Zwinięta linia „Jeszcze N czeka” pokazuje twarze.
- [ ] Odpowiedziana karta odjeżdża w bok, a reszta zsuwa się na jej miejsce.
- [ ] Odliczanie krótkiej odpowiedzi zatrzymuje się pod myszą, razem z prawdziwym czasem.
- [ ] Skrzynka, pusta skrzynka, powrót do komputera i komunikaty Deska wyglądają jak w makiecie.
- [ ] Działa wszystko z listy „Co musi zostać”.
- [ ] Sprawdzone: ciemny, jasny, „Wysoki kontrast”, okno 800 × 500, ograniczony ruch.

## Co zastępuje w kodzie

Ścieżki od `apps/desktop/src`.

| W makiecie | W aplikacji |
| --- | --- |
| `.n-c`, `.n-lamp` | `.nz` w `components/notices/notices.css`, `Card` w `NoticeStack.tsx`; dziś lampę ma tylko zgoda (`kw-lit`, `kw-lamp`) |
| `.n-row`, `.n-fs` | `row()` i `.nz-row` w `NoticeStack.tsx` |
| `.n-l` | `Finished` i `.nz-list` |
| `.n-k`, `.n-b`, `.n-to`, `.n-cut` | `KindLine` i `Body` w `parts.tsx` |
| `.n-th` | `.nz-face` |
| `.n-box`, `.n-r`, `.n-e` | `NoticeBox.tsx`, `NoticeRow`, `.ns-box`, `.ns`, `.ns-empty` |
| `.n-toast` | `.toast` w `styles/kit-coss.css`, `components/ui/toast.tsx` |
| `.n-clock` | `.nz-clock` i licznik w `state/notices.tsx:173` |

## Wartości

`--g` to kolor światła karty: bursztyn (`--amber`, w jasnych motywach `oklch(from var(--amber) .78 .15 h)`), `--rose` albo `--emerald`. Słowo rodzaju ma zawsze samą rolę, bez rozjaśniania.

| Część | Wartości |
| --- | --- |
| kolumna | 400 szerokości, 16 od brzegu, odstęp 8, bez zmian |
| karta | tafla z nr 7, róg 12, wnętrze 12, pismo 13/20, twarz 32, odstęp 10, treść zaczyna się na 42 |
| lampa | dwa gradienty z `.n-lamp`: `--g` 40% i 22%, górna kreska 1,5 px; w jasnych motywach `opacity` .7 |
| ramka czekającej i stojącej | `--g` 34% na `--hairline`, w jasnych 44% |
| błysk skończonej | sama `opacity` lampy: 0, .9 po 22%, 0; 1,6 s, raz |
| wejście | 240 ms, `translateX(16px)` i `opacity`, kolejne karty co 40 ms |
| wyjście | 200 ms: `grid-template-rows` 1fr do 0fr, 24 px w prawo, `opacity` 140 ms |
| polecenie | mono 12/18, tło `--canvas`, najwyżej 116 wysokości, przewija się w środku |
| linia „Jeszcze N” | wysokość 42, twarze 20 zachodzące o 6, lampa .55 |
| skrzynka | 440 szerokości, róg 16, wiersz z twarzą 28, światło czekającego `--g` 15% |
| pusta skrzynka | śpiący Stworek 80 |
| komunikat Deska | wysokość 44, róg 12, znak 15, przycisk zwykły |

14 px w odstępach zamień na 12 albo 16 (`layoutSpacing.test.ts`).

## Stany i skąd się biorą

| Stan | Źródło |
| --- | --- |
| kolor światła | ton z `KindLine`: `failed` róż, `part === "waiting"` bursztyn, reszta zieleń |
| twarz | `Face`: `failed` to `error`, `waiting` to `waiting-for-approval`, `finished` to `done` |
| przyciski uśpione | `useSettled`, 700 ms |
| za długa prośba | `useCutText` i `answersOf` |
| polecenie z rozmowy na żywo | `spokenOrder` |
| powrót do komputera | `view.back` |
| wyciszone | `n.muted` |

## Co musi zostać

- Kolejność (`byUrgency`), dwie całe karty, jedna w wąskim oknie (`NARROW`).
- Ochrona przed kliknięciem przez pomyłkę i pełna treść prośby przed zgodą.
- `role="alert"` i `role="status"`, jedno ogłoszenie liczby czekających.
- „Odłóż do skrzynki”, wyciszenie, ustawienia, „Oznacz jako przeczytane”, „Uruchom teraz” przy bocie.
- Karty nieruchome, gdy okno jest zablokowane albo otwarta jest skrzynka.
- Banery macOS i telefon bez zmian.

## Pułapki

- **Stworek w karcie kiwa raz.** Stan `waiting-for-approval` ma ruch w pętli (`avNod`); w kartach i skrzynce ustaw `animation-iteration-count: 1`, nie zmieniaj wspólnej reguły.
- **Pauza odliczania to nie tylko CSS.** Kartę zdejmuje `setTimeout` z `SHORT_MS`. Bez zatrzymania go karta zniknie spod myszy. Licz też fokus z klawiatury.
- **Karta, która odjeżdża, nie może przyjąć kliknięcia** (`pointer-events: none`, `inert`), a przycisk następnej karty budzi się dopiero po `useSettled`.
- **Nie wydłużaj życia karty w danych.** Wyjście rysuj obok listy, tak jak `queue-slot is-leaving` w `QueueBar.tsx`.
- `NoticeRow`, `Face` i `Body` używa też Start i „Kończę na dziś”. Zmianę twarzy z 28 na 32 zrób tylko w karcie.
- Menu karty wychodzi poza jej brzeg, a karta ma `overflow: hidden` dla światła. Zaokrąglij samą lampę, a kartę zostaw bez obcinania.
- Rzecz bez agenta (makieta, workflow, dysk, Strażnik) ma znak, nie Stworka.
