# Garmin „Powiedz do Deska” (`apps/garmin`)

Samodzielna aplikacja zegarkowa **Garmin Connect IQ 9.3+ (API Level 6.0.3+)** w języku Monkey C, zbudowana na podstawie zaakceptowanej makiety [garmin-powiedz-do-deska.html](../../docs/mockups/garmin-powiedz-do-deska.html) oraz rozpoznania [garmin-powiedz-do-deska.md](../../docs/badania/garmin-powiedz-do-deska.md).

Aplikacja pozwala szybko podyktować polecenie z zegarka przez telefon (`apps/mobile`, mostek dołączany w kolejnym etapie) do wybranego komputera z Deskiem (zawsze do **Rozmów głosowych**), zobaczyć krótką odpowiedź i przełączać komputery bez wyjmowania telefonu.

## Struktura projektu

- [manifest.xml](manifest.xml) — manifest `watch-app`, `minApiLevel="6.0.3"`, uprawnienia `AudioInput` i `Communications`, lista wspieranych modeli z mikrofonem.
- [monkey.jungle](monkey.jungle) — konfiguracja źródeł i zasobów PL/EN.
- [PROTOCOL.md](PROTOCOL.md) — pełny kontrakt BLE 1:1 (JSON + `ByteArray`) pod mostek w `apps/mobile/modules/desk-garmin`.
- `source/DeskVoiceApp.mc` — kontroler aplikacji i cykl życia (`onStart`, `onStop` z czystym zamknięciem mikrofonu).
- `source/AppState.mc` — maszyna 6 stanów, bufor fali głosu i trwała pamięć listy komputerów (`Application.Storage`).
- `source/AudioCaptureManager.mc` — obsługa `Toybox.Audio.Capture`: dynamiczne `isFormatSupported` (Ogg/Opus 16 kbps → Plan B: LPCM 8/16 kHz + wbudowany enkoder 4-bit IMA ADPCM zgodny z `remote_audio.rs`), filtr `FILTER_NREC`, limit `20 s`, obsługa `CAPTURE_ERR_BACKGROUNDED`.
- `source/BleProtocol.mc` — niezawodny przesył paczek BLE (`448 B`, okno 1-w-locie z numeracją, ACK i do 3 ponowień) przez `Toybox.Communications`.
- `source/DeskTheme.mc` — kolory ról Deska (AMOLED `#000000` + Obsydian) i skalowanie pod `416 / 454 / 466 px`.
- `source/MainView.mc` — wszystkie 6 stanów UI z makiety (Gotowość, Nagrywanie, Wysyłanie, Odpowiedź / Czeka na zgodę bez przycisku „Zezwól”, Wybór komputera, Błąd).
- `source/MainDelegate.mc` — obsługa 5 przycisków fizycznych Fenix (`START`, `BACK`, `UP`, `DOWN`) oraz dotyku.

---

## Wymagania do kompilacji `.prg`

Na maszynie budującej potrzebne są:
1. **Garmin Connect IQ SDK Manager** (macOS/Windows/Linux) z pobranym:
   - **Connect IQ SDK 9.3.0+** (API Level `6.0.3` lub nowszy),
   - paczką docelowego zegarka w zakładce *Devices* (np. seria `fenix8*`, `fenix9*`, `enduro3`/`enduro4`, `fr570*`, `fr970`, `venu4`).
2. **Java Runtime (JRE/JDK 17+)** — wymagane przez kompilator `monkeyc`.
3. **Klucz deweloperski RSA 4096-bit (`.der`)** do podpisywania paczek `.prg` (trzymany lokalnie poza repozytorium, np. `~/.garmin/developer_key.der`).

Wygenerowanie klucza deweloperskiego (jednorazowo):
```sh
mkdir -p ~/.garmin
openssl genrsa -out ~/.garmin/developer_key.pem 4096
openssl pkcs8 -topk8 -inform PEM -outform DER -in ~/.garmin/developer_key.pem -out ~/.garmin/developer_key.der -nocrypt
```

---

## Jak dobrać docelowy identyfikator urządzenia (`product id`)

1. Sprawdź dokładną nazwę pobranych paczek urządzeń w katalogu SDK Managera na macOS:
   ```sh
   ls "$HOME/Library/Application Support/Garmin/ConnectIQ/Devices"
   ```
2. Przykładowe identyfikatory modeli z mikrofonem:
   - Fenix 8 AMOLED 43 mm: `fenix843mm`
   - Fenix 8 AMOLED 47 mm / 51 mm: `fenix847mm`
   - Fenix 8 Solar 47 mm / 51 mm: `fenix8solar47mm`, `fenix8solar51mm`
   - Enduro 3: `enduro3`
   - Forerunner 570 / 970: `fr57047mm`, `fr970`
   - Venu 4: `venu4`
   - Nowsze modele z SDK 9.3+ (np. `fenix8pro*`, `fenix943mm`, `fenix947mm`, `fenix951mm`, `enduro4`): sprawdź dokładną nazwę folderu w `Devices/` i dopisz `<iq:product id="..."/>` w `manifest.xml`.

---

## Budowanie `.prg` przez `monkeyc`

Ustaw ścieżkę do aktywnego SDK 9.3+ i uruchom kompilację dla wybranego zegarka (przykład dla `fenix847mm`):

```sh
SDK_BIN="$(ls -d "$HOME/Library/Application Support/Garmin/ConnectIQ/Sdks"/connectiq-sdk-mac-9.3*/bin | tail -n 1)"
TARGET_DEVICE="fenix847mm"   # podmień na dokładny model właściciela, np. fenix947mm

mkdir -p apps/garmin/bin
"$SDK_BIN/monkeyc" \
  -d "$TARGET_DEVICE" \
  -f apps/garmin/monkey.jungle \
  -o "apps/garmin/bin/desk-voice-${TARGET_DEVICE}.prg" \
  -y "$HOME/.garmin/developer_key.der" \
  -l 2 \
  -w
```

### Pierwsza kompilacja w SDK 9.3 — na co zwrócić uwagę
- W pliku `source/AudioCaptureManager.mc` użyto `Capture.Callbacks` jako interfejsu (`cb as Capture.Callbacks`). Jeśli w finalnych plikach typów SDK 9.3 `Capture.Callbacks` jest klasą bazową zamiast `typedef`, wystarczy zmienić nagłówek `CaptureCallbackDelegate` na `extends Capture.Callbacks` z wywołaniem `Capture.Callbacks.initialize()`.
- Jeśli w SDK 9.3 stałe `AudioFormat` nazywają się inaczej niż `CONTAINER_OGG` / `CODEC_OPUS` / `FREQ_16_KHZ`, `monkeyc -l 2 -w` wskaże dokładną linię w `AudioCaptureManager.detectBestProfile()`.

### Symulator (opcjonalnie przed wgraniem na zegarek)
```sh
"$SDK_BIN/connectiq" &
"$SDK_BIN/monkeydo" "apps/garmin/bin/desk-voice-${TARGET_DEVICE}.prg" "$TARGET_DEVICE"
```

---

## Wgranie `.prg` na zegarek (próba sprzętowa)

1. **Na macOS zamknij całkowicie Garmin Express** (również z paska menu), bo blokuje połączenie MTP.
2. Podłącz zegarek kablem USB i otwórz **OpenMTP** (albo użyj `garmin-mtp-cli`).
3. Skopiuj `desk-voice-<model>.prg` do folderu na zegarku:
   `GARMIN/APPS/desk-voice.prg`
4. Aby zbierać logi z `System.println(...)`, utwórz wcześniej pusty plik:
   `GARMIN/APPS/LOGS/desk-voice.txt`
5. Odłącz zegarek bezpiecznie i uruchom ponownie (na nowych firmware'ach `.prg` znika z widoku MTP po odłączeniu — to normalne zachowanie DRM).
6. Przypisz aplikację „Powiedz do Deska” do skrótu sprzętowego: **Ustawienia → System → Klawisze skrótu**.

Alternatywnie (bez kabla): wyeksportuj paczkę `.iq` flagą `--package-app` i wgraj jako prywatną **Beta App** w Connect IQ Developer Portal, a następnie zainstaluj z aplikacji Connect IQ Store na telefonie.
