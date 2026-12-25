# Lokalny model wyboru kontrolki: propozycja

Stan z 2026-12-25. **Nie jest w Desku i nic nie jest włączone.** Decyzja należy do właściciela.

Model `gemma-4-E2B-skyfall_coreai_4k` z projektu [Skyfall](https://github.com/PycKamil/skyfall) (model Apache 2.0, kod aplikacji MIT © 2026 Kamil Pyć) dostaje listę kontrolek okna i polecenie, a odpowiada literą kontrolki albo „none”. Zastąpiłby wywołanie Claude w kroku „kliknij to, o co chodzi”, gdy reguły bez modelu nie wystarczą.

## Pomiar

Mój mały program woła bibliotekę LiteRT-LM z dodatkiem Core AI (wersje z ich `config/runtime.lock`, sumy sprawdzone), z tą samą treścią zapytania co Skyfall. Te same 14 poleceń po polsku i te same zmyślone ekrany co przy pomiarze Claude; Mac z M5 Pro, 64 GB, macOS 27.2, pod dużym obciążeniem.

| | Model lokalny | Claude Sonnet z listą (dziś w gałęzi) |
| --- | --- | --- |
| Decyzja po poleceniu, mediana / najgorzej | 66 / 185 ms (n=42) | 0,7–1,0 s do pierwszej akcji, pojedyncze 15 s |
| Trafność, 14 poleceń | 12/14 | 13/14 |
| w tym kliknięcia po nazwie lub opisie (8) | 7/8 | 8/8 |
| Przygotowanie listy przed poleceniem | ok. 60 ms | brak |

Błędy modelu lokalnego: „chcę ustawić głośność i dzwonki” → „none” zamiast „Dźwięk” (przeszłoby dalej do Claude, więc kosztuje tylko czas) i „wpisz dzień dobry” → pole „Imię” zamiast „none” (tę komendę i tak obsługują reguły). Nie mierzone: wskazywanie miejsca na obrazie, okna prawdziwych aplikacji, listy dłuższe niż kilkadziesiąt pozycji, mowa zamiast wpisanego tekstu. Model jest opisany jako angielski, a 14 poleceń to mała próba.

## Koszt

- Pobranie `3,2 GB` i `0,6 GB` archiwum dodatku (potrzebny z niego jeden plik), po kompilacji jeszcze `1,3 GB` pamięci podręcznej na dysku.
- RAM: szczyt `1,9 GB` przy pierwszym ładowaniu, `0,6 GB` przy następnym (`peak memory footprint` z `/usr/bin/time -l`; strony pliku modelu w pamięci dochodzą do `3,5–4 GB`).
- Pierwsze ładowanie `129 s` (Core AI kompiluje model), następne `4,2 s` i jeszcze `7 s` na pierwsze zapytanie. Model trzeba więc wczytać przed pierwszym użyciem i trzymać w pamięci.
- Tylko macOS 27+ i Apple Silicon z Neural Engine.
- Biblioteki to nocne wydania Google (`litert-lm 0.21.0.dev`, `coreai 2.6.0.dev`).

## Jak by to wyglądało

- Osobna opcja „Szybkie klikanie na tym Macu”, domyślnie wyłączona, z rozmiarem przed pobraniem; pobieranie jak przy modelach mowy, z przypiętą wersją i sumą SHA-256, z możliwością usunięcia.
- Na Macach bez macOS 27 i gdy modelu nie ma: bez zmian, jak w tej gałęzi (reguły, lista dla Claude, obraz).
- Model tylko wybiera kontrolkę. Ryzyko, zgody i blokada haseł zostają w `screen/quick/judge.rs`; przy niskiej pewności albo „none” krok idzie do Claude.

## Zalecenie

Nie włączać teraz. Zysk to ok. `0,6–1 s` na poleceniu, którego nie obsłużyły reguły, a kosztuje kilka GB, `macOS 27` i bibliotekę w nocnej wersji. Najpierw warto sprawdzić, jak szybko działa sama kaskada z tej gałęzi na prawdziwym ekranie; jeśli to nadal za wolno, ten model jest następnym krokiem.
