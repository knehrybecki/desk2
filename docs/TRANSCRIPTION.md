# Transkrypcja rozmów

Stan: kod skompilowany na macOS, z testami na syntetycznych próbkach.
Sprawdzono konfigurację ScreenCaptureKit i obsługę błędu bez otwierania
źródła nagrania. Nie uruchamiano Desk, mikrofonu, nagrywania ludzi ani
usług zewnętrznych. Próba sprzętowa nadal jest potrzebna przed wydaniem.

## Obsługa

Głos > Transkrypcja: źródło, przybliżony podział mówców, opcjonalny WAV,
projekt, Rozpocznij. Każde nagranie wymaga osobnego potwierdzenia, że rozmówcy
zostali uprzedzeni. Polecenie „hej desk, transkrypcja” otwiera tę zgodę,
nie zaczyna nagrywać w tle. Zgoda jest jednorazowa i wygasa po minucie.
Globalny wskaźnik REC udostępnia pauzę i Stop także poza ekranem Głos.

Mikrofon korzysta z cpal. Przy opcji „Mikrofon + dźwięk systemu” Desk
osobno rozpoznaje mowę z wyjścia audio. Odmowa dostępu lub zerwanie
strumienia przerywa transkrypcję. Sam mikrofon można wybrać ręcznie.

- **macOS 13+** korzysta ze ScreenCaptureKit. Potrzebne są zgody na
  nagrywanie ekranu i dostęp do mikrofonu.
- **Windows** korzysta z WASAPI loopback przez cpal. Przed rozpoczęciem
  ustaw wyjście spotkania jako domyślne. Zmiana domyślnego wyjścia
  przerywa transkrypcję z komunikatem. Rozpocznij ją ponownie.
- **Linux** korzysta z monitora domyślnego wyjścia. Desk szuka najpierw
  `pactl` i `parec` z pakietu `pulseaudio-utils` (PulseAudio lub PipeWire-Pulse),
  potem `wpctl` i `pw-record` (WirePlumber i PipeWire) w `/usr/bin`.
  Wybierz wyjście przed nagraniem. Po doinstalowaniu narzędzi lub
  uruchomieniu usługi kliknij „Sprawdź ponownie”.

Sprawdzanie dostępności nie otwiera strumienia nagrywania. Na Windows
i Linuksie na wybranym wyjściu słychać też inne aplikacje i samego Deska.

Rozpoznawanie używa istniejącego lokalnego Parakeet. Pauza odrzuca audio
z poprzedniej generacji, niedokończone VAD oraz wyniki rozpoznania z tej
generacji. Desk nie rozpoznaje w pauzie komendy głosowej „wznów”; należy
kliknąć „Wznów”. Stop od razu zamyka dopływ nowych próbek i czeka na
zamknięcie producenta oraz rozpoznanie przyjętej końcówki (maks. 30 s). Przekroczenie limitu lub przepełnienie kolejki
nie udaje kompletnego zapisu. Czas rozmowy nie zawiera oczekiwania na STT.

## Prywatność i trwałość

- Zapis lokalny: katalog transcriptions w oddzielnym katalogu danych Desk 2.
  Markdown z czasami jest dokumentem; JSON umożliwia wyszukiwanie, edycję nazw
  mówców i zapis statusów zadań. Nie jest to szyfrowane archiwum.
- Pliki są zapisywane atomowo i mają tryb 0600 na systemach Unix.
  Odczyt archiwum jest ograniczony do 16 MiB i odrzuca dowiązania pliku.
- Blokada Desk zatrzymuje przechwytywanie i zabrania odczytów archiwum.
  Nie jest zabezpieczeniem przed użytkownikiem mającym dostęp do plików OS.
- WAV jest domyślnie wyłączony. Jeśli włączony, zawiera **mikrofon**, nie miks
  systemu. UI mówi to wprost; pełny wielokanałowy zapis jest poza tym etapem.
- Retencja dotyczy lokalnego archiwum. Jawnie wyeksportowane kopie Markdown
  w projekcie zostają po usunięciu archiwum; należy usuwać je osobno.
- Aktywnego nagrania nie można usuwać ani zmieniać jako dokument archiwum.
  Zapis STT, finalizacja, edycje, retencja i usuwanie mają wspólną blokadę
  zapisu. Spóźniona odpowiedź podsumowania nie odtwarza usuniętego nagrania
  ani nie nadpisuje nowszej edycji. Zablokowanie Desk unieważnia czekającą
  odpowiedź, także po ponownym odblokowaniu.
- „Lokalny skrót” jest algorytmem ekstrakcyjnym bez AI i bez sieci. Ignoruje
  adres Prompt AI, także adresy lokalnej sieci. Nie wysyła transkryptu HTTP.
  Odpowiedzi lokalne cytują dopasowane fragmenty z czasami; obsługują proste
  polskie końcówki, nie interpretują rozmowy jak model.
- Claude może dostać tekst wyłącznie po kliknięciu i zaznaczeniu zgody.
  Używa istniejących flag pełnej izolacji bez narzędzi/MCP oraz bez utrwalania
  sesji CLI. Błąd nie powoduje ponowienia z mniej bezpiecznymi flagami.
  Codex/Gemini nie są tu udostępnione, dopóki nie ma zweryfikowanego kontraktu
  podsumowania bez narzędzi; sam sandbox read-only nie daje tej gwarancji.
- Nowa sesja wysyła wybrane zadanie do Claude na jawne polecenie osoby.
  Utworzenie planu/notatki jest lokalne. Workflow kopiuje opis i otwiera ekran;
  nie udaje wykonania ani utworzenia workflow. Jawne „Wyślij skrót na sparowane
  telefony” trafia do istniejącej kolejki tych telefonów i nie potwierdza push.

## Przybliżony podział mówców

Mikrofon + system oddziela „Ja” od kanału systemu. W obrębie kanału
heurystyka widma/wysokości głosu grupuje fragmenty jako „Osoba 1”, „Osoba 2”.
To beta, nie model wiarygodnej identyfikacji osób. Przypisania i imiona trzeba
sprawdzić ręcznie. Syntetyczne tony nie potwierdzają jakości na prawdziwej mowie,
nakładających się głosach, szumie ani różnych językach.

## Kod i weryfikacja

- voice/transcription.rs: kontroler, archiwum, podsumowania i komendy Tauri.
- voice/transcription_flow.rs: epoki pauzy, bariera zamknięcia i zgoda.
- voice/system_audio.rs oraz voice/system_audio/{wasapi,linux}.rs obsługują
  źródła systemowe i przekazują próbki mono 16 kHz do transkrypcji.
- voice/diarize.rs: heurystyka mówców.
- voice/stt.rs i mic.rs: wspólna kolejka Parakeet i oznaczone porcje audio.
- TranscriptionPanel.tsx, TranscriptionIndicator.tsx: ekran i wskaźnik.
- transcriptionFixture.test.ts: syntetyczny podgląd, pauza, zgoda, granica native.

Odniesienie architektoniczne: przejrzano dostarczony wzorzec z zakończeniem
przechwytywania ograniczonym czasowo i generacją żądania. Nie przenoszono
dosłownych fragmentów; bariera producenta i epoki powstały dla tutejszej kolejki.

Sprawdzenie lokalne: `pnpm check:versions`, `pnpm typecheck`, `pnpm test`,
`pnpm build:web` bez pobierania modeli i `DESK_DEV=1 cargo test --locked
--offline`. Testy Rust używają fałszywego recognizera, syntetycznych
PCM/tonów oraz odizolowanych katalogów. Przed wydaniem potrzebna jest osobna
próba sprzętowa za zgodą: odrzucone uprawnienie, mikrofon + system, pauza
i wznowienie, Stop z krótką końcówką, odłączenie wejścia i blokada Desk.
Dłuższe nagranie trzeba sprawdzić pod kątem pamięci i stabilności. Będą to
próby na syntetycznym materiale, nie na prywatnej rozmowie.
