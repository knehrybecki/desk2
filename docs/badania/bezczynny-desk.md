# Bezczynny Desk: co zużywa procesor

Zmierzone 29.12.2026 ok. 20:40 na działającym Desku 2.0.21 właściciela (Apple M5 Pro, 18 rdzeni, 7 h 50 min pracy). Tylko `sample`, `ps` i odczyt plików; nic nie kliknięto. Kodu nie zmieniano.

## Wynik

| Co | Średnio od startu |
| --- | --- |
| Proces Deska | 0,28 rdzenia (130 min z 471) |
| Okno (WebContent) | ok. 0,10 rdzenia, w próbkach 0,13 do 0,22 |
| Rysowanie okna (WebKit GPU) | ok. 0,02 do 0,05 rdzenia |

**Najwięcej zjada liczenie rozmiaru folderów po kompilacjach Rust.** To ono daje `fstatat`, `open` i `getdirentries`.

Zastrzeżenie: Desk nie był całkiem bezczynny. Miał otwartych kilkanaście rozmów, a właściciel w tym czasie ruszał myszą. Udziały okna mogą więc być zawyżone wobec prawdziwego spoczynku.

## Przyczyny w procesie Deska

Udział to czas wątku od startu przez czas całego procesu (`ps -M`). Zainstalowany program nie ma nazw funkcji. Punkt 1 potwierdzają ślady stosu i napisy w kodzie maszynowym (`.desk-targets`, `work_status`); wątki bez nazwy przypisałem po kolejności startu w `lib.rs` i po tym, co wołają.

| Nr | Co | Gdzie (`apps/desktop/src-tauri/src/`) | Jak często | Udział |
| --- | --- | --- | --- | --- |
| 1 | Rozmiar `.desk-targets` i wspólnych szablonów, tylko po to, by podać „zajęte GB” | `heavy/shared.rs:283`, `:465`, `:1023` | po każdych 30 s | do 54%, patrz niżej |
| 2 | Wątek główny: przekazywanie klatek okna do systemu | skutek animacji w oknie | co klatkę | 16% |
| 3 | Kolejka ciężkiej pracy: `ps` i odczyt plików kolejki | `heavy/mod.rs:868`, `thermal.rs:964` | co 5 s, co 1 s gdy ktoś czeka | 7% |
| 4 | Stan terminali: `tmux` i `ps` | `terminal_state.rs:262` | co 2 do 8 s | 5% |
| 5 | Decyzje o makietach: gdy choć jedna decyzja czeka na adresata, Desk co sekundę buduje listę kafelków z plików | `artifacts/news.rs:137`, `:152` | co 1 s, inaczej co 4 s | 2% |
| 6 | Czujniki temperatury | `thermal.rs:1214` | co 5 s | 2% |
| 7 | Foldery makiet w projektach | `artifacts/host.rs:104` | co 3 do 12 s | 1% |

### Punkt 1 dokładnie

1. Pasek na dole pyta o `work_status` co 3 s (`components/workStatus.tsx:13`, `components/StatusBar.tsx:70`).
2. Odpowiedź zawiera zajęte miejsce (`heavy/mod.rs:823`). Wynik jest pamiętany 30 s (`heavy/shared.rs:34`), potem liczony od nowa, plik po pliku.
3. `/Volumes/agents/.desk-targets` ma **534 886** plików i folderów. Samo ich wypisanie przez `find` trwało 12,7 s, z tego 10,7 s pracy systemu.
4. W próbce z 55 s jeden taki przebieg zajął ok. 7 s i był 60% całej pracy procesu. `ps -M` pokazał 5,0 s pracy tego wątku w 46 s, czyli ok. 0,11 rdzenia.

54% to **górna granica**: tyle zużyły razem wszystkie wątki tokio, a robią też inne rzeczy. Rozsądny szacunek dla samego liczenia to 0,11 do 0,15 rdzenia.

Skutek uboczny: `work_view` trzyma blokadę kolejki przez całe liczenie (`thermal.rs:981`). Przez te kilka sekund kolejka ciężkiej pracy stoi i nikogo nie wpuszcza.

### Co sprawdziłem i odrzuciłem

- Szukanie projektów co 30 s (`discovery.rs:233`): odtworzone tym samym przejściem w Pythonie, 201 folderów i 0,01 s. Do tego 279 folderów Claude, 0,02 s. To nie ono.
- Pilnowanie dysku zewnętrznego (`worktree_disk/guard.rs:35`): poniżej progu pomiaru.

## Przyczyny w oknie

Z trzech próbek (8, 12 i 12 s) wątku głównego okna:

1. **Klatki przez cały czas.** 64 do 76% pracy to `updateRendering`, czyli klatka po klatce. Trzymają ją animacje w pętli: kółka stanu (`styles/sessions.css:97`, `:99`) i buźki pracujących agentów (`styles/avatars.css:259`). Są zgodne z `docs/UI.md`, więc problemem jest koszt klatki, a nie sama animacja.
2. **Wymuszone liczenie stylów, 34 do 50%.** W środku klatki zdarzenie animacji lub przejścia uruchamia nasz kod, który czyta styl elementu i zmusza WebKit do przeliczenia strony. Pasuje do tego jedno miejsce: `lib/pageStage.ts:59` słucha `animationstart`, `animationend`, `transitionrun` i `transitionend` w całym dokumencie, a `:74` i `lib/floaters.ts:120` czytają `getComputedStyle`. Działa tylko wtedy, gdy obok stoi strona przeglądarki albo podgląd. To wniosek z kodu: próbka nie podaje nazw funkcji JavaScript.
3. Zegary, odświeżanie danych i rysowanie treści: razem poniżej 10%.

Nie wiem, który element wysyła te zdarzenia. Pokaże to nagranie w Desk Dev, nie w Desku właściciela.

## Co naprawić, od największego zysku

1. **Nie liczyć rozmiaru w `work_status`.** Liczyć go po otwarciu Opcji „Płynna praca” i po zmianie (nowy lub usunięty worktree, czyszczenie), w osobnym wątku o niskim priorytecie, najwyżej raz na godzinę. Do tego czasu pokazywać ostatni wynik. Zysk ok. 0,11 do 0,15 rdzenia i koniec zatrzymań kolejki. Mała zmiana w `heavy/shared.rs`.
2. **`pageStage`: najpierw tanie sprawdzenie, potem styl.** Najpierw `eventMayAffect` na zapamiętanych prostokątach, a pętlę rozpoznawać po nazwie animacji zapamiętanej raz. Zysk do jednej trzeciej pracy okna, jeśli nagranie potwierdzi przyczynę.
3. **Mniej elementów w ruchu naraz** poza widocznym obszarem i w zwiniętych projektach (`lib/restOutOfView.ts` już to robi dla części). Zmniejsza też punkt 2 w procesie Deska. Zysk do zmierzenia.
4. **Decyzje o makietach:** gdy adresat jest zamknięty, pytać co 30 s zamiast co 1 s. Zysk ok. 0,005 rdzenia.
5. **Jeden wspólny odczyt `ps`** dla kolejki, terminali i powłok zamiast trzech. Zysk ok. 0,02 rdzenia i mniej uruchamianych programów.

Po punkcie 1 trzeba powtórzyć pomiar: `ps -M -p <pid>` dwa razy w odstępie 60 s.

# Co zmieniono (punkty 1 i 2)

Numery wierszy powyżej dotyczą kodu sprzed zmiany.

## Kto korzysta z rozmiaru folderów

| Odbiorca | Skąd miał rozmiar | Skąd ma teraz |
| --- | --- | --- |
| Opcje, „Zajęte: X z Y GB”, pasek i przycisk „Wyczyść” (`SmoothSettings.tsx`) | `work_status`, pamiętane 30 s | osobne `work_shared_usage` |
| Opcje, „Gotowe wzorce: N” | jak wyżej | jak wyżej |
| Pasek na dole, panel pracy, wybór chmury (`StatusBar`, `WorkPanel`, `cloud/mod.rs`) | dostawali liczbę, ale jej nie używali | już jej nie dostają |
| Limit miejsca: usuwanie najdawniej używanych wzorców (`prune_store`) | **liczy samo**, w chwili gdy ma sprzątać | bez zmian |
| Usuwanie folderów po worktree, których już nie ma (`prune_orphaned_worktree_targets`, `remove_worktree_targets`) | liczy tylko usuwany folder | bez zmian |
| „Wyczyść”, liczba zwolnionych GB (`clear`) | liczy samo przed usunięciem | bez zmian |

Automatyczne sprzątanie i limity nigdy nie brały tej zapamiętanej liczby, więc zmiana ich nie dotyka. Sprzątanie rusza po zapisaniu nowego wzorca i po obniżeniu limitu w Opcjach. Pilnowanie dysku zewnętrznego (`worktree_disk/`) ma własne liczenie i tej liczby nie używa.

## Liczenie miejsca (`heavy/shared.rs`)

- `work_status` nie czyta już plików wzorców i kompilacji. Pasek może pytać co 3 s za darmo.
- Liczy się tylko wtedy, gdy ktoś ma otwarte Opcje „Płynna praca”: raz po otwarciu, po zmianie zrobionej przez Deska najwcześniej po minucie, bez zmiany po 10 minutach (kompilacje rosną same). „Wyczyść” i inny dysk liczą się od razu.
- Osobny wątek o niższym priorytecie, zawsze najwyżej jeden. Do końca liczenia Opcje pokazują ostatnią liczbę, a za pierwszym razem „Liczę zajęte miejsce…”.
- Kolejka ciężkich zadań nie czeka już na: liczenie dla Opcji, „Wyczyść” oraz sprzątanie po zapisaniu wzorca przed pierwszą kompilacją. Czeka nadal na samo kopiowanie wzorca, bo kompilacja musi go zastać gotowego.

## Okno (`lib/pageStage.ts`, `lib/floaters.ts`)

**Potwierdzenie.** Druga próbka okna (15 s) pokazuje czytanie stylów wewnątrz `updateAnimations → dispatchEvent → nasz kod`. W całym oknie tylko `pageStage` słucha zdarzeń animacji i przejść na dokumencie i czyta w nich style. Potwierdza to test: na starym kodzie zdarzenia czytały style, na nowym nie czyta ich żadne. Nadal nie wiadomo, który element wysyłał te zdarzenia u właściciela.

- W zdarzeniu animacji, przejścia i przewinięcia nie czyta się już żadnego stylu ani wymiaru. Najpierw sprawdza się po samej budowie strony, czy element ma związek z warstwą nad podglądem. Pozostałe ocenia się razem, raz w klatce.
- W spoczynku nic się nie liczy. Co sekundę Desk sprawdza tylko, czy miejsce podglądu się nie przesunęło, i powtarza je systemowi, bo bez tego podgląd by zniknął.
- Przegląd całej strony co 5 s działa tylko wtedy, gdy coś się w niej zmieniło.
- Ruch myszy mierzy najwyżej co 120 ms, a nie w każdej klatce. Warstwa pokazana samym najechaniem schowa podgląd do 0,12 s później. Okienka, menu i karty działają od razu, jak dotąd.
- Kółka stanu i buźki są bez zmian.

## Spodziewany zysk

| Miejsce | Zysk |
| --- | --- |
| Proces Deska | ok. 0,11 do 0,15 rdzenia z 0,28 |
| Okno, gdy obok stoi przeglądarka albo podgląd | do 34–50% jego pracy, czyli do ok. 0,05 do 0,1 rdzenia |
| Okno bez podglądu | nic, ten kod wtedy nie działa |

To szacunki z próbek, a nie pomiar po zmianie. Same klatki przy pracujących agentach zostają. Do sprawdzenia w Desk Dev: `ps -M -p <pid>` dwa razy w odstępie 60 s przy zamkniętych i otwartych Opcjach, `sample` okna z otwartym podglądem (nie powinno być `propertyValueForCamelCased` pod `updateAnimations`), a także menu, okienko i karta nad podglądem.
