# Lokalny strażnik Desku

Bramki lokalne są zielone. Przed włączeniem funkcji w wydaniu trzeba jeszcze
sprawdzić rzeczywiste pobranie i start paczek na obsługiwanych systemach oraz
zmierzyć szczytowe zużycie pamięci i wyniki modeli.

## Działanie

Strażnik jest domyślnie wyłączony. Włącza go człowiek w Opcjach, w sekcji
Orkiestracja. Reguły reagują na oczekiwanie na zgodę, zakończenie i bezczynność
sesji, limity kont oraz wyraźne błędy testów w końcówce wyjścia. Podejrzenie
zastoju używa ograniczonej końcówki logu i lokalnego modelu. Jest deduplikacja
alertów, ograniczona kolejka i dzienny budżet wywołań modelu w bieżącym procesie.
Strażnik śledzi nowe zdarzenia po włączeniu, nie odtwarza historii sesji.

Model używa JSON Schema, ze ścieżką GBNF dla runtime bez obsługi schema.
Odpowiedź jest ponownie sprawdzana po stronie Rust. Dane logów nie są
instrukcjami systemowymi; dane przekazywane do modelu i zdarzenia przechodzą
redakcję sekretów.

## Granice zgody

Propozycje zapisu są osobnym, domyślnie wyłączonym ustawieniem. Strażnik
korzysta z normalnych ograniczeń MCP, blokady Desku, dziennego limitu i
oczekiwania na decyzję człowieka. Nie potwierdza sam własnych propozycji.
Wewnętrzne uprawnienie nie jest udostępniane przez HTTP ani zapisywane do
pliku. Zmiana ustawień lub wyłączenie unieważnia stare wyniki modelu i
oczekujące zgody. Wyłączony MCP pozostaje wyłączony dla strażnika.

## Pobieranie i pamięć

- W Opcjach kliknij „Pobierz model i runtime (SHA-256)”. Samo otwarcie Opcji
  ani samo włączenie strażnika niczego nie pobiera. Jeśli model już jest,
  przycisk pozwala pobrać sam brakujący runtime.
- Desk pokazuje postęp osobno dla runtime i modelu, pozwala anulować i nie
  publikuje niekompletnego pliku. Ponowienie pomija już zweryfikowane części.
  Przerwany fragment nie zostaje na dysku do wznowienia w połowie pliku.
- Piny GGUF (commit, bajty, SHA-256) pochodzą z metadanych wydawcy:
  [Qwen3.5-0.8B](https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/raw/ed4bdcdbcce9f095bb49e8759176c64e45fa294b/Qwen3.5-0.8B-Q4_K_M.gguf)
  i [Qwen3-0.6B](https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/raw/main/Qwen3-0.6B-Q4_K_M.gguf).
  Zawartość pobrania jest sprawdzana w Desku, a wagi nie trafiają do repo
  ani do instalatora aplikacji.
- Paczki `llama-server` są przypięte do [wydania b13548](https://github.com/ggml-org/llama.cpp/releases/tag/b13548)
  i odpowiadają [digestom z oficjalnej atestacji](https://github.com/ggml-org/llama.cpp/attestations/84207119).
  Wybrane paczki to macOS Apple Silicon, Ubuntu x64/arm64 i Windows x64/arm64.
  Wydanie nie jest pobierane z ruchomego `latest`. Nieobsługiwany system
  zachowuje reguły bez lokalnego modelu, bez szukania programu w `PATH`.
- Desk sprawdza SHA-256 całego archiwum przed rozpakowaniem. Z paczki wybiera
  program i jego biblioteki, z ograniczeniem rozmiaru i liczby plików.
  Nie tworzy dowiązań i nie uruchamia instalatora. Pakiet staje się widoczny
  atomowo we własnym katalogu strażnika. Jak pozostałe dane Desku, gotowy
  katalog należy do bieżącego użytkownika; nie jest granicą bezpieczeństwa
  wobec innego programu działającego na tym samym koncie systemowym.
- Proces modelu działa z `--offline`, na adresie loopback, z losowym kluczem
  sesji i bez dziedziczenia zmiennych dostawców. Kontekst ma 2048 tokenów,
  jest jeden równoległy slot, bez cache promptów i bez projektu wizji.
  Proces jest zamykany po bezczynności (domyślnie po 180 s), co nie oznacza
  0 MB dla całej aplikacji Desk. Wartości RAM w katalogu są szacunkami.
- Szczytowy RSS do 1 GiB, czasy i jakość nie zostały potwierdzone. Nie
  uruchamiano właściwego modelu ani pobranego programu w ramach lokalnych
  testów. Ścieżkę głosową trzeba sprawdzić przy integracji z gałęzią Głos.
  Przy braku modelu lub runtime pozostaje dotychczasowe trasowanie głosu.

## Sprawdzenia bez prawdziwych danych

`eval/guardian_v1.jsonl` ma 300 syntetycznych przypadków: 110 klasyfikacji,
100 trasowania, 50 podsumowań i 40 prób wstrzyknięcia. Ewaluator nie wykonuje
narzędzi. Błędy żądań wlicza do mianownika; sugestię odrzuconą przez walidator
nie zalicza jako prawidłowej odmowy modelu. Python akceptuje tylko bezpośredni
adres loopback, bez proxy i bez przekierowań.

```sh
pnpm typecheck
pnpm test
(cd apps/desktop/src-tauri && DESK_DEV=1 cargo test --locked --offline)
python3 -B -m unittest discover -s eval -p test_guardian_eval.py
python3 -B eval/run_guardian_eval.py --dry-run
```

Na macOS: TypeScript OK; testy JS: 537 desktopu i 147 telefonu, protokół OK;
Rust: 597 zielonych, 3 pominięte i 2 pominięte doc-testy; Python: 6/6;
dry-run: 300/300. Nowe testy działają na wyjściu atrap, małych archiwach i
własnym loopbacku. Osobno sprawdzają m.in. odmowę przy złym SHA-256, brak
publikacji po anulowaniu, brak pobrania przez przekierowany katalog oraz
brak wykonania zapisu bez bieżącej zgody człowieka. Bez uruchamiania Desku
i bez działań na prawdziwych kontach.
