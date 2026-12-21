# Lokalny głos i „hej desk”

## Co naprawdę działa

- macOS: pomocnik `reverb-tts-helper` budowany ze źródeł, nie zastępczy głos systemu podpisany jako Reverb.
- Parakeet TDT v3 rozpoznaje mowę lokalnie. Nasłuch wywołania jest domyślnie wyłączony i działa ponad trasami aplikacji.
- Opcje / Głos pokazują aktualnie wybrany silnik oraz osobno brak pomocnika, brak kompletu wag, błąd uruchomienia lub nieobsługiwaną platformę. Brak Reverb oznacza jawny głos zapasowy, nigdy ciche podstawienie.
- Błąd pomocnika nie powtarza automatycznie częściowo wypowiedzianego tekstu. Następna wypowiedź używa jawnego głosu zapasowego. „Sprawdź Reverb ponownie” przywraca próbę natywnego silnika.

## Budowanie i pakowanie

`pnpm build` uruchamia najpierw `apps/desktop/scripts/reverb-helper.mjs`, potem frontend i Tauri. Wymaga narzędzi C/C++, CMake, Node i Rust. Pierwsze budowanie pobiera publiczne źródła do ignorowanego `.voice-work/` i sprawdza SHA-256. Kolejne korzystają z lokalnego archiwum.

Źródło: oficjalny runner TTS z [llama.cpp](https://github.com/ggml-org/llama.cpp), rewizja `18e1bd7e513971330432b4d0f5b217cf5237dbc1`; suma archiwum `9be05b083310ced880e79c4da748f472eb82b8d22a8066b97cc9c0e3ddb42e30`. Desk dodaje ograniczony adapter: tekst przez stdin, lokalne modele, stałe dozwolone parametry, opcjonalny WAV zamiast odtwarzania. Tekst nie trafia do powłoki ani argumentów osobnego procesu. Domyślne odtwarzanie używa `afplay`, który tylko odtwarza gotowy WAV.

`tauri.macos.conf.json` dołącza plik jako `externalBin`; w gotowej paczce jest `Contents/MacOS/reverb-tts-helper`. Biblioteki runtime są statycznie połączone; pozostają systemowe frameworki macOS. Wagi nie są zasobem aplikacji. `--license` wypisuje licencje kodu; kopia znajduje się w zasobach aplikacji jako `reverb-third-party.txt`. Główne powiadomienie jest w `THIRD_PARTY_NOTICES.md`.

Wersja macOS arm64 została sprawdzona lokalnie. Windows i Linux nie mają tutaj natywnego runnera Reverb: używają oznaczonego głosu systemowego (SAPI / espeak-ng). Nie twierdzimy, że dołączenie wag uruchamia na nich Reverb. macOS x86_64 nie był sprawdzany sprzętowo.

## Wagi, dekoder i licencja

Poprzedni manifest pobierał PTE bez kompletnego dekodera dźwięku. Obecny natywny runner używa oficjalnego zestawu [Reverb-TTS-GGUF](https://huggingface.co/ggml-org/Reverb-TTS-GGUF):

| Plik | Bajty | SHA-256 |
| --- | ---: | --- |
| Reverb-TTS-Q8_0.gguf | 350674176 | c0b7f76360050d9c1fec0f33ffa9f4adad958919c93ea499e65e20a6d9af4e1b |
| mmproj-Reverb-TTS-F16.gguf | 650962720 | eb744678b1ebb052d85c12286146f29a9a118122191031ecf2295dde54beb2c5 |

Rewizja modelu: `706226c697997cf13153342a684eb642b7700a37`, razem 1001636896 bajtów. Nowy katalog w danych aplikacji to `voice/reverb-tts-gguf-v1`. Starych plików PTE nie usuwamy i nie uznajemy za gotowy model. Pobranie wymaga działania użytkownika. Nie używamy PTE/MLX ani Pythona w paczce.

Głos pokazuje przycisk „Pobierz pełny model Reverb”, licencję przed kliknięciem, postęp, „Wstrzymaj pobieranie” i „Wznów pobieranie”. Desk pobiera oba pliki, nie prosi o ręczne dostarczenie dekodera. Współdzielony `ReverbDownloadPanel` używa publicznych komend `voice_model_status`, `voice_model_download("reverb")` i `voice_model_cancel("reverb")`; może być osadzony bez dodatkowego providera w kroku głosu kreatora pierwszego uruchomienia. Osobna gałąź kreatora musi podłączyć ten komponent przy integracji.

Niepełny plik jest zapisywany jako ukryty `.part` z metadanymi przypiętej rewizji, rozmiaru, sumy i silnego ETag. Ponowny klik wysyła `Range` i `If-Range`. Odpowiedź 200 rozpoczyna plik od początku; zmiana ETag, niewłaściwy zakres lub 416 powodują najwyżej jeden pełny restart. Bez silnego ETag nie łączymy niezweryfikowanych fragmentów. Po anulowaniu lub zerwaniu sieci poprawne części z ETag zostają, również po restarcie Desk. Przed atomowym opublikowaniem całość jest ponownie sprawdzana SHA-256 (`sha2`); same części nigdy nie uruchamiają modelu. Dowiązania symboliczne do plików pobierania są odrzucane.

**Wagi mają CC BY-NC 4.0, czyli ograniczenie niekomercyjne.** Dekoder audio podlega także warunkom Higgs Audio 2. MIT runtime i licencja kodu aplikacji nie zmieniają warunków modelu. Akceptacja pobrania nie stanowi zatwierdzenia użycia modelu w firmie ani jego redystrybucji. Przed takim użyciem potrzebna jest odpowiednia zgoda/licencja albo inny model. Źródła pierwotne sprawdzone 20.12.2026: [oryginalna karta modelu](https://huggingface.co/software-mansion/Reverb-TTS), [karta GGUF](https://huggingface.co/ggml-org/Reverb-TTS-GGUF), [licencja runtime](https://github.com/ggml-org/llama.cpp/blob/18e1bd7e513971330432b4d0f5b217cf5237dbc1/LICENSE).

Domyślny preset to `pl_male_standard`, język `pl`, bez sztucznego zwalniania lub zmiany wysokości. Adapter przyjmuje również oficjalny `pl_female_standard`, nie dowolne nagrania osoby. Nie dodano klonowania głosu. Liczby i nietypowe skróty nie mają jeszcze osobnej normalizacji tekstowej.

## Próba bez mikrofonu i bez uruchamiania Desk

Po przygotowaniu dozwolonych wag poza gitem:

```sh
printf '%s' 'Hej desk, otwórz ustawienia.' | \
  apps/desktop/src-tauri/binaries/reverb-tts-helper-aarch64-apple-darwin \
  --model-dir "$PWD/.voice-work/models/reverb" --language pl \
  --voice pl_male_standard --stdin --output "$PWD/.voice-work/proba.wav"
```

WAV ma 24 kHz, mono, PCM16. `--output` nie odtwarza dźwięku i odmawia nadpisania istniejącego pliku. To tryb testowy; zwykła aplikacja używa trwałego protokołu opisanego poniżej. Limit tekstu to 8000 bajtów, kolejka 32 wypowiedzi.

## Trwały pomocnik, zdania i przerwanie

Pierwsze użycie tworzy jeden pomocnik `--serve`, następne wypowiedzi korzystają z tego samego procesu i modeli w pamięci. Kanał JSONL przenosi tylko tekst, identyfikator oraz operacje `speak`, `cancel`, `unload`; nie wykonuje poleceń powłoki ani nie pobiera plików. Prywatne WAV mają nazwy wynikające wyłącznie z identyfikatora. Backend odrzuca obce ścieżki i stare identyfikatory.

Tekst dzieli się na zdania (długie fragmenty do około 680 bajtów, bez rozcinania UTF-8 i ułamków dziesiętnych). Pierwsze gra od razu po syntezie; co najwyżej jedno następne zdanie jest przygotowywane w tle. Dźwięk odtwarza osobny `afplay`, nie syntezator systemowy. Przerwanie głosem podczas rozmowy korzysta z istniejącego `voice_speak_stop`: czyści kolejkę i odtwarzacz, zmienia generację oraz wysyła `cancel` bez zabijania pomocnika. Rozpoczęty krok GPU może jeszcze się zakończyć, ale jego stary wynik zostaje odrzucony i nie jest odtwarzany. To nie jest pełnodupleksowe usuwanie echa: nasłuch wake pozostaje wyciszony podczas TTS; dotychczasowe barge-in w rozmowie działa na zdarzeniach poziomu głosu.

Po 5 minutach bezczynności backend wysyła `unload` i pomocnik zwalnia model oraz dekoder, pozostając uruchomiony. Kolejna wypowiedź ładuje je ponownie. Błąd/limit 120 s zatrzymuje wadliwy proces i zgłasza jawny fallback; zwykłe przerwanie wypowiedzi go nie zatrzymuje. Zamknięcie aplikacji usuwa własny pomocnik i prywatne pliki audio.

Testy zegara, fałszywego pomocnika i odtwarzacza nie korzystają z urządzeń. Dodatkowe próby rzeczywistego pomocnika to `scripts/reverb-helper.test.mjs` oraz ignorowany domyślnie Rust `real_helper_rust_protocol_reuses_process_and_sink_discards_interrupted_chunks`. Wymagają jawnych `DESK_REVERB_TEST_HELPER` i `DESK_REVERB_TEST_MODELS`, a test Node także `DESK_REVERB_TEST_OUTPUT`; generują wyłącznie pliki WAV, bez odsłuchu i mikrofonu.

Test `recorded_wake_audio_is_recognized_locally_before_command_delivery` jest domyślnie pomijany, bo potrzebuje wag. Można uruchomić go z `DESK_WAKE_TEST_SUPPORT` wskazującym izolowany katalog modeli Parakeet i `DESK_WAKE_TEST_WAV` wskazującym WAV. Nie pobiera niczego, nie uruchamia mikrofonu. Pozostałe testy wykorzystują atrapy i małe pliki.

## Nasłuch i prywatność

Włącz „Nasłuchuj hasła głosowego” w Głos. Stan jest zapisywany jako `desk2.voice.wake` (`enabled`, `phrase`). Wskaźnik „Nasłuch lokalny” pojawia się dopiero po uruchomieniu rzeczywistego strumienia mikrofonu, nie po samym kliknięciu. Zmiana trasy nie niszczy sesji. Zablokowanie Desk, rozmowa, dyktowanie i TTS mają pierwszeństwo. TTS wycisza rozpoznawanie również przez 800 ms po zakończeniu.

Komendy: otwarcie ekranów Desk, nowy projekt (otwarcie formularza, nie samodzielny zapis), kawa, blokada i wyłączenie nasłuchu. Nieznana komenda daje komunikat. Nie uruchamiamy arbitralnego shellowego tekstu, nie wysyłamy go po cichu do zdalnego agenta i nie zmieniamy uprawnień.

VAD i STT są lokalne. Niezwrócone do Desk wypowiedzi nie trafiają do webview, historii ani sieci. Hasło musi być na początku wypowiedzi, nie w środku rozmowy. Dla domyślnego hasła akceptujemy też dokładny token `hejdesk`, ponieważ taki wynik zwrócił lokalny model dla sprawdzonego WAV; nie ma dopasowania przybliżonego. Można powiedzieć samo hasło, a polecenie w kolejnym segmencie do 5 s; okno jest jednorazowe. Wyniki starego przechwytywania są odrzucane. Ustawienie z onboardingu ma ten sam klucz; zdarzenie `desk2:voice-wake-settings` jest walidowane i nie omija uprawnień mikrofonu.

## Poza tym zakresem

Whisper Tiny / Turbo i mały model rozmowy MLX zostały anulowane decyzją właściciela. Nie ma ich w katalogu Głos, również jako niedostępnych pozycji ani w podglądzie przeglądarkowym. Pozostają Parakeet i Reverb; gotowość na ekranie pochodzi wyłącznie z backendu. Natywny ekran nie pokazuje fikcyjnego przełącznika automatycznych pobrań, a etykieta TTS w schemacie odpowiada prawdziwemu silnikowi. Reguły „agent dzwoni” zostały wyłączone z tej paczki.

Testy nie zastępują odsłuchu jakości przez właściciela ani próby mikrofonu na jego urządzeniu. Nie wykonywano rzeczywistej rozmowy, połączenia z kontem, instalacji aplikacji ani uruchomienia Desk.
