# Budowa: Start, wariant „Nić dnia”

Makieta „Własny UI 9: Start, od Claude” (`wlasny-ui-9-start-od-claude-016a0a`), przyjęta 29.12.2026 (wersja 1, bez uwag). Budujemy polecany wariant „Nić dnia”. Wygląd: `start.css`, blok wspólny i `data-n="a"`. Budowa znaczników: `start.mjs`. Przyciski i okno są z „Własny UI 7” (`../czesci`), twarze z „Własny UI 4” (`../awatary`).

## Gotowe, gdy

- [ ] Najważniejsza sprawa stoi pierwsza, cała, w świetle Latarni.
- [ ] Następne sprawy i praca wiszą na jednej nici, a Stworki są jej węzłami.
- [ ] Praca, która stanęła, ma róż od lewej, a nie bursztyn.
- [ ] Czas pracy jest nicią w kolorze agenta i zawsze kończy się zielonym „teraz”.
- [ ] Limity, boty i skończone stoją z boku bez tła i bez ramki, każdy wiersz z twarzą.
- [ ] Niebo u góry jest jasne rano, spokojne w dzień i prawie zgaszone w ciszy.
- [ ] Okno „Kończę na dziś” jest taflą, a zgoda w nim ma światło Latarni.
- [ ] Działa wszystko z listy „Co musi zostać”.
- [ ] Gdy nikt nie pracuje i nikt nie czeka, na ekranie nic się nie rusza.
- [ ] Sprawdzone: 12 motywów, okno 800 × 500, angielski, ograniczony ruch.

## Co zastępuje w kodzie

Ścieżki od `apps/desktop/src`. Wygląd zmienia się w `styles/start.css`.

| W makiecie | W aplikacji |
| --- | --- |
| `.s-sky` | nowy element w `NativeStartContent`, `aria-hidden`, z `data-sky` |
| `.s-top`, `.s-count` | `.st-top`, `MorningCounts` |
| `.s-hero` | `Hero` w `routes/startView.tsx` |
| `.s-hero.s-plain` | `First`, `Recent`, `EveningHero`, `Result` (`.st-hero` bez czekającej sprawy) |
| `.s-wait` | `Item` i wiersz pustego limitu w `Queue`, `Stopped` w `startMorning.tsx` |
| `.s-work`, `.s-time` | `Work`, `.st-row`, `.st-line` |
| `.s-step`, `.s-num` | `FirstSteps` |
| `.s-card`, `.s-q` | `.kd-field`, `.kd-row` w `startMorning.tsx` |
| `.s-card.s-lit` | grupa „Zawsze osobno” i karta zgody w `startEveningCards.tsx` |
| `.s-on` | `GoneOn` |
| `.s-took` | `Accepted` |
| `.s-side`, `.s-l1`, `.s-l2`, `.s-mini`, `.s-res` | `.st-side`, `Limits`, `Bots`, `FinishedRow`, `MorningDone` |
| `.s-end` | `EveningWindow` w `startEvening.tsx` |

Twarze na Starcie są już w gałęzi `wf/wyglad/stworki-wszedzie`. Scal ją najpierw i nie rób ich drugi raz.

## Wartości

`--c1` i `--c2` liczą się z `--accent` tak jak w Tafli. `--k` i `--kk` to kolor agenta tak jak w Gałązce (`avatarToneStyle`). `--am` to `--amber`, w jasnych motywach `oklch(from var(--amber) .78 .15 h)`. `--line` to `--fg` 17% na `--canvas`.

| Część | Wartości |
| --- | --- |
| strona | najwyżej 1240, brzeg 32, dwie kolumny: reszta i 300, odstęp 24 na 48; grupy w kolumnie co 28 |
| niebo | wysokość 260, dwa gradienty: `--c1` 46% i `--c2` 38%, zanika w dół; krycie: dzień .5, rano 1, cisza .2; w jasnych .34, .7, .14 |
| tytuł | 24/32, 600; zdanie pod nim 14 `--fg-muted`; twarz rano 48 |
| pierwsza sprawa | róg 16, wnętrze 20, twarz 40, nazwa 16/24, pytanie 16/24, ramka `--am` 34% (w jasnych 44%), poświata `0 0 60px -22px` `--am` 55% |
| lampa | `radial-gradient(46% 96px at 22% -10px)` 44% i `(40% 74px at 66% -12px)` 24%, kreska 1,5 px; w jasnych krycie .7 |
| pole bez sprawy | ta sama lampa w `--c1`, krycie .62, w jasnych .45, w ciszy .3; ramka `--hairline-strong`, bez poświaty |
| treść prośby | mono 12/18, wnętrze 10 na 12, róg 12, tło `--canvas` 80% |
| przyciski w polu | wysokość 32, wnętrze 6 na 16, pismo 13/20; w wierszach zwykła Tafla 28 |
| wiersz sprawy | od 60, wnętrze 12 12 12 6, róg 12, twarz 28, nazwa 13/18 i 600, dopisek 11, pytanie 13/20; odpowiedzi po prawej, a gdy się nie mieszczą, pod tekstem i równo z nim |
| czeka | `radial-gradient(220px 44px at 60px 0)` `--am` 20%, górna kreska 40% |
| stanęło | `radial-gradient(220px 80px at 12px 50%)` `--rose` 16% |
| nić | 2 px, oś 20 od lewej, tylko w przerwach między twarzami |
| praca | wiersz 48, poświata 26 px pod twarzą `--k` 56%, czas 34% szerokości |
| nić czasu | tło 2 px `--hairline`, wypełnienie 4 px od `--kk` 34% do `--k`, koniec 8 px `--emerald` z obwódką 2 px `--canvas` |
| pierwszy limit | twarz 28, liczba 24/32, pasek 6 px; reszta: twarz 20, pasek 2 px |
| boty, skończone, gotowe | twarz 24, wiersz od 36 |
| numer kroku | kółko 24, cyfra 11/600, `--c1` 14%, ramka 40% |
| okno wieczorem | 600 szerokości, stopka i nagłówek stoją, środek się przewija |

13, 14 i 26 px w odstępach zamień na najbliższą wartość z `docs/LAYOUT.md`.

## Stany i skąd się biorą

| Stan | Źródło |
| --- | --- |
| rano, cisza, dzień (`data-sky`) | `page`, `night`, w innym razie dzień |
| czeka, stanęło | `n.kind === "failed"` to stanęło |
| pusty limit | `spent`; wygląda jak „stanęło” |
| praca | `r.state ?? "working"`; `r.since` daje długość nici |
| limit się kończy | `left <= LOW` (20): bursztynowy pasek i słowa „kończy się” |
| pierwszy raz | `first` |
| nic się nie dzieje | `quiet` i `recent` |
| błąd odczytu | `failed.limits`, `failed.bots`, `failed.tasks` |

## Wąskie okno

- Do 959 px miejsca: jedna kolumna, bok pod spodem w dwóch kolumnach, przy „Nowy projekt” i „Rozmowa” zostają same ikony z podpowiedzią. „Kończę na dziś” ma zawsze słowa.
- Do 619 px: brzeg 16 na 20, znika nić czasu ze skalą, a liczba minut zostaje.
- Progi liczą się od miejsca ekranu (`container`), nie od okna.

## Co musi zostać

- Wszystkie słowa, przyciski i ich kolejność. Zgoda na Starcie to Zezwól, Odrzuć i Otwórz rozmowę. „Zawsze” jest tylko w rozmowie.
- Przy „Zezwól” zawsze stoi cała treść prośby. Skraca się tylko to, na co nie da się odpowiedzieć stąd (`is-short`).
- Zabezpieczenie przed kliknięciem przez pomyłkę (`useSettled`), przenoszenie fokusu, `aria-live` i liczniki rano, które przewijają do grupy.
- „Pokaż pozostałe”, „Pokaż odpowiedzi”, „Cofnij”, „Dokończ na …”, „Zmień konto”, zadania, projekty, funkcje i głos, bateria i klapa w oknie wieczorem. Części, których makieta nie pokazuje, dostają wygląd wiersza albo pola z tabeli wyżej.
- Nowy wiersz wchodzi przez `listMotion`, ekran wchodzi w całości.

## Pułapki

- **Bursztyn tylko dla czekania i kończącego się limitu.** Ostatnia rozmowa i pierwszy projekt mają światło `--c1`, nie agenta: pomarańczowe światło Claude wyglądało jak „czeka”.
- **Niebo stoi.** Zmienia się tylko z porą, bez animacji i bez zegara.
- **Nić czasu to czas, nie postęp.** Ma zostać skala „godzinę temu” i „teraz”.
- **Nić między sprawami liczy się od góry wiersza**, bo wiersz z długimi odpowiedziami jest wyższy, a twarz stoi u góry.
- `.st-hero` w motywie „Papier” ma dziś własne tła (`--s0` do `--s3`). Usuń je razem ze starym wyglądem, żeby nie zostały dwie skale.
- `themeContrast.test.ts` nie widzi gradientów. W makiecie zmierzono tekst w 12 motywach i 7 stanach: najmniej 4,5 : 1.
- Test liczy ręczne kolory (`rgb()`), więc czerń i biel bierz przez `color-mix`.
