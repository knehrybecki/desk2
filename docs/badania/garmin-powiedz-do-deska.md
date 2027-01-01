# Garmin „Powiedz do Deska” (Connect IQ 9.3+) — rozpoznanie techniczne, architektura mostka i plan próby

Stan: 01.01.2027, gałąź `wf/zegarki/garmin-makieta`. Etap rozpoznania i makiety — bez zmian w kodzie produkcyjnym aplikacji mobilnej ani desktopowej.

Makieta klikalna do oceny właściciela: [garmin-powiedz-do-deska.html](../mockups/garmin-powiedz-do-deska.html) (zapisana też jako artefakt w Desku).

---

## 1. Cel i założenia

Zbudować prostą, szybką aplikację na zegarki Garmin z mikrofonem i **Connect IQ 9.3+** (API Level 6.0.3+):

1. Właściciel otwiera aplikację (z listy, z Glance lub skrótem sprzętowym **Hot Key**, np. przytrzymanie `START` / `DOWN`).
2. Dyktuje krótkie polecenie (typowo 3–15 s) — na ekranie widać falę głosu i czas.
3. Nagranie trafia przez aplikację **Desk na telefonie** (po BLE / Connect IQ Mobile SDK) do **wybranego komputera** (po zaszyfrowanym tunelu `iroh` `desk/1`).
4. Na zegarku pojawia się krótkie potwierdzenie i zwięzła odpowiedź agenta (3–4 linie), a pełna rozmowa ląduje w **Rozmowach głosowych** Deska.

**Świadomie poza zakresem tego etapu:**
- Rozmowa głosowa na żywo (full-duplex) — odpada przez przepustowość BLE i ograniczenia Connect IQ.
- Zatwierdzanie próśb o zgodę (`ConsentCard`) z zegarka — na małym ekranie nie da się bezpiecznie obejrzeć całego polecenia ani zmian w pliku (zasada bezpieczeństwa z `docs/UI.md`). Zegarek informuje o czekającej zgodzie i odsyła do telefonu.
- Sztywne wiązanie z jednym modelem zegarka — wspieramy całą rodzinę zegarków Garmin z fizycznym mikrofonem i API 6.0.3+ (Fenix 8 / 8 Pro / Fenix 9 / 9 Pro / Fenix E, Enduro 3/4, Forerunner 570/970, Venu 4/X1, MARQ Gen 3), sprawdzając możliwości dynamicznie w runtime (`Capture.isFormatSupported`, rozmiar ekranu `dc.getWidth()`).

---

## 2. Connect IQ 9.3+ (API Level 6.0.3): realne możliwości i ograniczenia

### 2.1. API mikrofonu (`Toybox.Audio.Capture`)

Connect IQ SDK 9.3 (API Level 6.0.3, wydany w październiku 2026) wprowadził moduł `Toybox.Audio` z podmodułami `Audio.Capture` (nagrywanie) oraz `Audio.Output` (odtwarzanie).

| Cecha | Stan w API 6.0.3+ | Znaczenie dla „Powiedz do Deska” |
| --- | --- | --- |
| Uprawnienie w `manifest.xml` | `<iq:uses-permission id="AudioInput"/>` | Wymagane; `AudioOutput` nie jest potrzebne w MVP (wystarczy wibracja `Attention.vibrate` + tekst). |
| Dostępność w tle | **Brak (twarde ograniczenie)** — nagrywanie działa wyłącznie, gdy aplikacja jest na wierzchu (foreground). Przejście w tło zgłasza `CAPTURE_ERR_BACKGROUNDED` (kod `3`). | Nie da się nasłuchiwać hasła w tle. Aplikację otwieramy skrótem sprzętowym (Hot Key) albo z Glance. |
| Dozwolone typy aplikacji | Watch App (Device App), Glance, Audio Content Provider. Watch Face i Data Field **nie mają** dostępu do mikrofonu. | Budujemy **Device App** + opcjonalny lekki **Glance** (jednym kliknięciem wchodzi w nagrywanie). |
| Strumień danych | `Capture.Callbacks`: `onData(audioData as Lang.ByteArray)`, `onError(error)`, `onComplete()`. | Otrzymujemy porcje `ByteArray` na bieżąco w trakcie mówienia — możemy je buforować lub od razu dzielić na paczki do telefonu. |
| Formaty i częstotliwości | WAV/LPCM oraz Ogg/Opus, 8 kHz – 44,1 kHz, mono/stereo. Dynamiczne sprawdzanie przez `Capture.isFormatSupported(format)`. | **Krytyczny punkt próby na zegarku:** musimy wybrać format skompresowany (Opus) lub zaimplementować lekką kompresję (patrz tabela niżej). |
| Filtry sprzętowe | `Capture.getSupportedFilters()` (m.in. redukcja szumu / echa `FILTER_NREC`). | Włączamy redukcję szumów, jeśli zwraca ją `getSupportedFilters()`. |

**Ryzyko z wczesnych firmware'ów API 6.0.3 (do sprawdzenia w próbie):**
W społeczności deweloperów Connect IQ raportowano kaprysy enkodera Ogg/Opus na części wczesnych kompilacji firmware'u (puste kontenery lub zatrzymanie callbacku `onData` przy dłuższych oknach), podczas gdy surowy LPCM działa stabilnie. Dlatego w próbie na zegarku właściciela testujemy najpierw **Ogg/Opus**, a w zapasie mamy plan awaryjny: **LPCM 8–16 kHz mono + 4-bitowy enkoder IMA ADPCM w Monkey C** (dokładnie taki sam kodek, jakiego Desk już używa w `apps/desktop/src-tauri/src/remote_audio.rs`).

### 2.2. Rachunek rozmiaru audio i przepustowości BLE

To najważniejsze wąskie gardło całej architektury:

| Format audio | Przepływność | 5 s mowy | 15 s mowy | Czas przesyłu przez BLE przy ~1 KB/s | Ocena dla MVP |
| --- | --- | ---: | ---: | ---: | --- |
| **Ogg / Opus (16 kbps mono)** | ~2,0 KB/s | ~10 KB | ~30 KB | **~5–10 s** (równolegle w trakcie mówienia: ~2–5 s po zakończeniu) | **Optymalny wybór** |
| **IMA ADPCM 4-bit, 8 kHz mono** | 4,0 KB/s | 20 KB | 60 KB | ~15–20 s (5 s mowy) | **Plan B**, jeśli Opus zawiedzie w firmware |
| **IMA ADPCM 4-bit, 16 kHz mono** | 8,0 KB/s | 40 KB | 120 KB | ~40 s (5 s mowy) | Zbyt wolny przy dłuższym dyktowaniu |
| **LPCM 8 kHz 16-bit mono** | 16,0 KB/s | 80 KB | 240 KB | > 80 s | Nieakceptowalny przez `transmit()` |
| **LPCM 16 kHz 16-bit mono** | 32,0 KB/s | 160 KB | 480 KB | > 160 s | Nieakceptowalny przez `transmit()` |

**Wniosek inżynierski:**
1. Limit czasu jednego dyktowania warto ustawić na **20 sekund** (wyraźnie pokazany na ekranie nagrywania: `maks. 0:20`).
2. Paczki audio wysyłamy **strumieniowo już w trakcie nagrywania** (a nie dopiero po kliknięciu „Wyślij”), o ile kolejka `Communications.transmit()` nadąża — skraca to odczuwalne czekanie po zakończeniu zdania niemal o połowę.
3. Jeżeli w próbie okaże się, że realna przepustowość BLE na Fenix 8/9 jest wyższa (np. 2–4 KB/s) i Opus działa stabilnie, cały transfer 5-sekundowego polecenia zajmie **~2–4 sekundy**.

### 2.3. Komunikacja zegarek ↔ telefon (`Toybox.Communications`)

Rozważyliśmy dwa kanały oferowane przez Connect IQ:

1. **`Communications.transmit()` + Connect IQ Mobile SDK (WYBRANY)**
   - Działa lokalnie po BLE między zegarkiem a aplikacją **Desk** na telefonie, z **Garmin Connect Mobile (GCM)** jako obowiązkowym pośrednikiem systemowym.
   - Od API 6.0.0 wspiera natywnie `Lang.ByteArray` (brak narzutu +33% z Base64 i mniejsze zużycie RAM na zegarku).
   - **Limity i pułapki:**
     - Brak jednej oficjalnej stałej w bajtach, ale w praktyce bezpieczny rozmiar pojedynczego wywołania to **250–512 B** (maks. ~1 KB). Większe ładunki powodują timeouty albo `Communications transmit queue full`.
     - Kolejka nadawcza w Connect IQ jest krótka — nie wolno wysyłać paczek w ciasnej pętli. Potrzebny jest prosty protokół z potwierdzeniem: **1 paczka w locie (lub okno 2 paczek)**, kolejna dopiero po `ConnectionListener.onComplete()` albo ACK z telefonu.
     - Pamięć sterty aplikacji na zegarku (RAM) jest ograniczona — nie trzymamy całego nagrania w jednym gigantycznym `ByteArray`, tylko pierścień małych porcji po 384–512 B.
   - Zero chmury, pełna zgodność z architekturą P2P Deska (`iroh`).

2. **`Communications.makeWebRequest()` z `:body => ByteArray` (ODRZUCONY dla głównej ścieżki)**
   - Również idzie przez Bluetooth i Garmin Connect Mobile, ale jako proxy HTTP/HTTPS do zewnętrznego serwera.
   - Na iOS Apple ATS blokuje nieszyfrowane `http://127.0.0.1`, więc lokalny serwer w aplikacji mobilnej odpada.
   - Wymagałoby to publicznego HTTPS / chmury (sprzeczne z prywatnością Deska) i ma praktyczny limit ~16 KB na żądanie.

### 2.4. Budzenie aplikacji na telefonie w tle: Android vs iPhone

To największa różnica między platformami i kluczowy warunek w UX:

| Aspekt | Android (`connectiq-android-sdk`) | iPhone (`ConnectIQ.xcframework`) |
| --- | --- | --- |
| Pośrednik | Garmin Connect Mobile (musi być zainstalowany i nieubity przez agresywne oszczędzanie baterii OEM). | Garmin Connect Mobile (musi działać w tle; ubicie GCM z listy aplikacji zrywa łączność). |
| Konfiguracja w `apps/mobile` | Natywny moduł Kotlin + `BroadcastReceiver` / serwis spięty z istniejącym `DeskKeepAliveService`. | `LSApplicationQueriesSchemes: ["gcm-ciq"]`, własny schemat URL (`desk://` już istnieje w `app.json`), `UIBackgroundModes` (`external-accessory` / `bluetooth-central`). |
| Odbiór wiadomości przy zgaszonym ekranie | **Działa niezawodnie**, jeśli działa istniejący Foreground Service Deska (`DeskKeepAliveService`, typ `remoteMessaging`). Może obsłużyć audio i wysłać polecenie po `iroh` **bez uruchamiania JS / UI telefonu**. | **Ograniczone przez iOS.** Gdy Desk jest na wierzchu lub niedawno uśpiony w pamięci — działa. Gdy iOS ubił proces Deska (albo użytkownik go zamknął) — zegarek **nie wybudzi** aplikacji na zimno. |
| Konsekwencja w UI zegarka | Bezobsługowo z kieszeni. | Zegarek wykrywa brak odpowiedzi z Deska (timeout ~4 s na `HELLO`/`PING`) i pokazuje jasny ekran `IOS_APP_SUSPENDED`: **„Otwórz Desk na telefonie”**. |

---

## 3. Integracja mostka z kodem `apps/mobile` (obsługa wielu komputerów)

Przegląd aktualnego kodu `apps/mobile` pokazał, że większość fundamentów wielokomputerowych i głosowych **już istnieje**:

- **Wiele komputerów (`MAX_HOSTS = 10`):**
  - `apps/mobile/src/pairingStore.ts` przechowuje listę `SavedHost` (`node`, `relay`, `addrs`, własna nazwa `label`) oraz `at` (aktualnie wybrany komputer) w `expo-secure-store`.
  - `apps/mobile/src/useDeskTransport.ts` trzyma mapę `computers: { host, transport }[]` — każdy komputer ma własnego `IrohTransport` i niezależny uchwyt natywny (`ClientRegistry`).
  - `apps/mobile/src/desk/useOthers.ts` cyklicznie sprawdza pozostałe komputery (`online`, `working`, `waits`, `last.name`, `last.os`).
- **Tło na Androidzie bez JS:**
  - `apps/mobile/modules/desk-iroh/android/.../DeskKeepAliveService.kt` + `LinkStore.kt` (zaszyfrowany w Android Keystore spis wszystkich komputerów i klucza `iroh`) + `SharedClients.kt` (współdzielone gniazdo `iroh` per komputer między UI a usługą w tle — bez wzajemnego wypychania się z relaya!).
- **Rozpoznawanie mowy (STT):**
  - `apps/mobile/src/useDictation.ts` i `apps/desktop/src-tauri/src/remote_audio.rs` wspierają już strumień `CallAudio` z zastrzeżonym identyfikatorem `DICTATE_AUDIO_CALL_ID = "__dictate__"` (IMA ADPCM 16 kHz mono → lokalny **TinyASR / Parakeet** na komputerze).
  - `apps/mobile/modules/desk-iroh/{ios,android}/PhoneEars.{swift,kt}` potrafi lokalnie rozpoznawać polską mowę na telefonie (gdy komputer nie ma modelu STT).

### 3.1. Proponowana architektura mostka (do budowy po akceptacji)

Nowy lokalny moduł Expo **`apps/mobile/modules/desk-garmin`** (wzorem `modules/desk-calls` i `modules/desk-iroh`) + koordynator JS **`apps/mobile/src/garmin/`**:

```
[Zegarek Garmin CIQ 9.3+]
   │  Audio.Capture (Opus 16 kbps / awaryjnie ADPCM)
   │  Communications.transmit (paczki 384-512 B + ACK)
   ▼
[Garmin Connect Mobile (BLE)]
   ▼
[apps/mobile/modules/desk-garmin]  (Kotlin / Swift)
   ├─ Android w tle: korzysta bezpośrednio z LinkStore + SharedClients (bez budzenia JS)
   ├─ Android/iOS na wierzchu: emituje zdarzenia do koordynatora JS (useDeskTransport)
   │
   │  1) Dekoduje paczki Opus -> 16 kHz mono PCM16 -> IMA ADPCM
   │  2) STT: wysyła na wybrany komputer przez iroh CallAudio("__dictate__")
   │     (fallback: lokalny STT telefonu, jeśli komputer nie ma TinyASR/Parakeet)
   │  3) Wysyła rozpoznane polecenie na wybrany `targetNode`:
   │     PhoneAction { kind: "newTalk", text, voice: true, source: "garmin" }
   │     (albo dedykowana krótka tura głosowa na wybranym komputerze)
   │  4) Odbiera wynik i odsyła na zegarek zwięzły skrót (<= 220 B UTF-8)
   ▼
[Wybrany komputer z Deskiem (iroh desk/1)]
   └─ Zapisuje wpis w „Rozmowach głosowych” (nigdy w zwykłych „Rozmowach”, zgodnie z docs/UI.md)
```

### 3.2. Wybór komputera (1 vs wiele komputerów)

1. **Jedno źródło prawdy:** telefon trzyma listę komputerów (`pairingStore.ts` / `LinkStore.kt`).
2. **Lekka migawka na zegarek (`PC_LIST`, < 400 B dla 10 komputerów):**
   - Wysyłana przy starcie aplikacji na zegarku (odpowiedź na `HELLO`) oraz przy zmianie listy w telefonie.
   - Format kompaktowy: `[[shortId, nazwa<=18zn, online(0/1), workingCount], ...]`, plus `activeIdx`.
   - Zegarek używa `shortId` (pierwsze 8 znaków hex `node`) w nagłówku każdej sesji dyktowania — telefon jednoznacznie mapuje go na właściwy `IrohTransport` / `Link`, nigdy nie myląc komputerów!
3. **Ergonomia na tarczy:**
   - **1 komputer:** pigułka wyboru komputera na ekranie gotowości znika — zegarek od razu dyktuje do jedynego komputera.
   - **2+ komputery:** u góry ekranu gotowości stoi pigułka z nazwą i kropką stanu wybranego komputera (domyślnie aktywnego w telefonie). Dotknięcie pigułki albo przycisk `UP`/`DOWN` otwiera listę wyboru, `START` zatwierdza i wraca do gotowości. Wybór zostaje zapamiętany lokalnie w `Application.Storage` zegarka.
   - **Komputer offline:** oznaczony na liście jako szary (`Nie odpowiada · <kiedy>`). Próba dyktowania do wyłączonego komputera od razu daje czytelny ekran błędu `IROH_UNREACHABLE` z przyciskiem „Komputery” do szybkiego przełączenia.

### 3.3. Zwięzły protokół wiadomości zegarek ↔ telefon (v1)

Każda wiadomość to niewielki słownik Connect IQ (z polami jednoliterowymi dla oszczędności bajtów i RAM):

| Kierunek | Typ (`t`) | Pola | Rozmiar |
| --- | --- | --- | --- |
| Zegarek → Tel | `hi` | `v` (wersja protokołu), `cap` (obsługiwane formaty audio) | ~40 B |
| Tel → Zegarek | `st` | `a` (indeks aktywnego PC), `p` (lista `[id, name, online, working]`) | ~80–400 B |
| Zegarek → Tel | `b` | `s` (id sesji), `c` (`shortId` PC), `f` (`opus`/`adpcm`), `sr` (Hz) | ~60 B |
| Zegarek → Tel | `d` | `s` (id sesji), `i` (numer paczki), `b` (`ByteArray` 384–512 B) | ~420–540 B |
| Tel → Zegarek | `k` | `s` (id sesji), `i` (ostatnia przyjęta paczka — sterowanie przepływem) | ~30 B |
| Zegarek → Tel | `e` | `s` (id sesji), `n` (liczba paczek), `ms` (czas nagrania) | ~40 B |
| Tel → Zegarek | `pr` | `s` (id sesji), `ph` (`stt` / `agent`), `tx` (rozpoznany początek tekstu <= 60 B) | ~90 B |
| Tel → Zegarek | `ok` | `s`, `ag` (nazwa agenta), `cl` (kolor marki), `tx` (skrót <= 220 B), `tr` (0/1 ucięte), `ap` (0/1 czeka na zgodę) | ~120–320 B |
| Tel → Zegarek | `er` | `s`, `cd` (`BLE_NO_PHONE`, `IOS_APP_SUSPENDED`, `IROH_UNREACHABLE`, `STT_EMPTY`, `PC_LOCKED`), `tx` | ~90 B |

### 3.4. Zaimplementowany mostek w `apps/mobile` i podpięcie Connect IQ Mobile SDK przed próbą

Warstwa mobilna jest gotowa w dwóch częściach, przy czym **buildy Androida i iOS w CI pozostają w 100% zielone bez dodawania binarnego Connect IQ Mobile SDK do repozytorium**:

- **Logika protokołu i routingu (`apps/mobile/src/garmin/`):**
  - `protocol.ts` — parser i buildery 1:1 z `apps/garmin/PROTOCOL.md`, przycinanie UTF-8 do `≤ 220 B` (`tr: 1`), migawka `st` `< 450 B`, oraz twarda blokada wiadomości próbujących zatwierdzić/odrzucić zgodę (`CONSENT_FORBIDDEN`).
  - `adpcm.ts` — dekoder/enkoder 4-bit IMA ADPCM (Plan B zgodny z `apps/garmin/source/AudioCaptureManager.mc` i `apps/desktop/src-tauri/src/remote_audio.rs`), resampling `8 kHz -> 16 kHz` oraz pakowanie RIFF/WAVE.
  - `reassembler.ts` — składanie paczek `≤ 448 B` (deduplikacja, kolejność out-of-order, ACK `k`, limit rozmiaru, limit `20 s`, idle timeout).
  - `router.ts` — ścisłe mapowanie `pcId` (`shortId` lub pełny `node`) na sparowane komputery z `pairingStore.ts` (nigdy cichy fallback na inny komputer) i okrojony interfejs transportu bez `answerPermission`.
  - `audioPipeline.ts`, `bridge.ts`, `useGarminBridge.ts` — kaskada STT (wybrany komputer → fallback telefonu), wysyłka do **Rozmów głosowych** (`voice: true`) przez szyfrowany transport Deska oraz podpięcie do `App.tsx`.
- **Opcjonalny moduł natywny (`apps/mobile/modules/desk-garmin/`):**
  - **Android (`DeskGarminModule.kt`, `android/build.gradle`):** bez AAR kompiluje się czysto (`fileTree(dir: 'libs', include: ['*.aar', '*.jar'])`, ładowanie `com.garmin.android.connectiq.ConnectIQ` przez bezpieczną refleksję). Gdy `isSdkLinked() == false`, moduł zwraca `false` bez błędu.
  - **iOS (`DeskGarminModule.swift`, `ios/DeskGarmin.podspec`):** bez XCFrameworka podspec nie dodaje `vendored_frameworks`, a Swift kompiluje pustą zaślepkę poza `#if canImport(ConnectIQ)`.

#### Jak podpiąć Garmin Connect IQ Mobile SDK przed próbą na zegarku

1. **Android (`connectiq-android-sdk-*.aar`):**
   - Pobierz oficjalny plik `.aar` z Garmin Connect IQ Mobile SDK (Android).
   - Skopiuj go do katalogu:
     `apps/mobile/modules/desk-garmin/android/libs/connectiq-android-sdk.aar`
   - Uruchom lokalny build zgodnie z `docs/ANDROID.md` (`npx expo prebuild --platform android` / `npx expo run:android`). Gradle automatycznie dołączy plik `.aar`, a `DeskGarmin.isSdkLinked()` zwróci `true`.
   - Domyślny UUID aplikacji zegarkowej (`DEFAULT_GARMIN_WATCH_APP_ID` w `apps/mobile/modules/desk-garmin/src/index.ts`) jest już spięty z `apps/garmin/manifest.xml` (`d35c9301-4a7b-4f1e-9c2d-8a1e7b6f5001`).
2. **iOS (`ConnectIQ.xcframework`):**
   - Pobierz oficjalny `ConnectIQ.xcframework` z Garmin Connect IQ Mobile SDK (iOS).
   - Skopiuj go do katalogu:
     `apps/mobile/modules/desk-garmin/ios/Frameworks/ConnectIQ.xcframework`
   - W `apps/mobile/app.json` w sekcji `expo.ios.infoPlist` dodaj:
     - `"LSApplicationQueriesSchemes": ["gcm-ciq"]`
     - (opcjonalnie do próby w tle) `"external-accessory"` / `"bluetooth-central"` do `UIBackgroundModes`.
   - Przebuduj projekt iOS (`npx expo prebuild --platform ios` + `pod install` zgodnie z `docs/IPHONE.md`). `DeskGarmin.podspec` automatycznie wykryje `Frameworks/ConnectIQ.xcframework`, włączy gałąź `#if canImport(ConnectIQ)` i `DeskGarmin.isSdkLinked()` zwróci `true`.
   - W `App.tsx` (obsługa `Linking`) przekaż zwrotny URL wyboru urządzenia z Garmin Connect Mobile do `loadDeskGarmin()?.handleOpenUrl?.(url)`.

---

## 4. Instalacja próbna na zegarku (`.prg` przez USB/MTP i Connect IQ Beta)

Nowoczesne zegarki Garmin (Fenix 8, Fenix 9, Enduro 3/4, Venu 4) używają protokołu **MTP**, a nie zwykłej pamięci masowej USB.

### Ścieżka A: szybka próba po kablu USB (sideload `.prg`)
1. Zbuduj plik `.prg` w Connect IQ SDK 9.3+ dla konkretnego identyfikatora urządzenia (np. `fenix847mm` / `fenix8solar51mm` / odpowiednik `fenix9*` — ustalimy w Kroku 0 próby).
2. **Na macOS najpierw zamknij całkowicie Garmin Express** (również z paska menu / `killall "Garmin Express"`), ponieważ blokuje port MTP.
3. Podłącz zegarek kablem USB i otwórz **OpenMTP** (darmowy klient MTP na macOS) lub użyj narzędzia CLI (`garmin-mtp-cli`). Na Windowsie wystarczy zwykły Eksplorator plików.
4. Skopiuj plik `desk-voice.prg` do katalogu na zegarku:
   `GARMIN/APPS/desk-voice.prg`
5. Odłącz zegarek bezpiecznie i uruchom go ponownie (albo wyjdź z trybu ładowania MTP).
   - *Uwaga normalna dla nowych firmware'ów:* po odłączeniu i ponownym podłączeniu plik `.prg` może stać się niewidoczny w katalogu `GARMIN/APPS` (ochrona DRM systemu Garmin). Aplikacja nadal jest zainstalowana i widoczna na liście aplikacji w zegarku.
   - *Logi z zegarka:* do pliku `GARMIN/APPS/LOGS/desk-voice.txt` (utworzonego wcześniej jako pusty plik tekstowy) Monkey C zapisuje `System.println(...)` — bardzo przydatne podczas próby!

### Ścieżka B: Connect IQ Beta App (bez kabla, zalecane po pierwszym teście)
1. Eksport paczki `.iq` w SDK Managerze / `monkeyc --package-app`.
2. Wgranie do **Connect IQ Developer Portal** jako **Beta App** (widoczna wyłącznie dla konta właściciela, bez publicznej recenzji sklepu).
3. Pobranie na zegarek bezprzewodowo przez aplikację **Connect IQ Store** na telefonie. Daje też dostęp do ustawień aplikacji i łatwych aktualizacji podczas testów terenowych.

---

## 5. Makieta i podjęte decyzje projektowe

Klikalna makieta znajduje się w [docs/mockups/garmin-powiedz-do-deska.html](../mockups/garmin-powiedz-do-deska.html) i została zapisana narzędziem `save_artifact`.

**Użyte wytyczne:**
- `docs/UI.md` i `docs/LAYOUT.md` (role kolorów z `tokens.css` / `colors.ts`, skala odstępów 4 px, rogi 4/8/12/16/pełne, `tabular-nums`, zasada „w spoczynku nic nie rusza się w pętli”, bursztynowa Latarnia wyłącznie dla zgód, róż + krzyżyk dla błędów, brak akceptacji uciętej zgody).
- Ergonomia okrągłego ekranu AMOLED Garmin (416 / 454 / 466 px): treść trzymana w bezpiecznym polu wpisanym w okrąg (~320×320 px przy 454 px), duże cele dotyku (przycisk główny 124×124 px, wiersze ≥ 60 px, przyciski akcji ≥ 48 px) oraz pełna obsługa 5 fizycznych przycisków (`START`, `UP`, `DOWN`, `BACK`, `LIGHT`).

**Co można sprawdzić w makiecie:**
- Wszystkie 6 stanów: **Gotowość**, **Nagrywanie** (fala + licznik `tabular-nums` + dolna Zorza), **Wysyłanie** (3 kroki: BLE → STT → Agent), **Odpowiedź** (3 warianty: krótka, długa ze skrótem, czekająca na zgodę z bursztynową Latarnią bez przycisku „Zezwól”), **Wybór komputera** (lista 3 PC z online/offline, tryb „1 komputer vs 3 komputery”) oraz **Błąd / brak telefonu** (3 warianty: brak BT, uśpiony iOS, komputer offline).
- Przełączniki tarczy (`416` / `454` / `466 px`), tła (`AMOLED #000` / `Obsydian`), siatki bezpiecznej strefy oraz trybu ograniczenia animacji (`prefers-reduced-motion`).
- Przycisk **„▶ Symuluj całe dyktowanie”** oraz klikalne przyciski fizyczne na kopercie zegarka.

---

## 6. Checklista próby na zegarku właściciela

Szacowany czas próby sprzętowej: **20–30 minut** (po akceptacji makiety i zbudowaniu minimalnego prototypu testowego `.prg` + odbiornika testowego).

### Krok 0 — Rozpoznanie sprzętu (2 min)
- [ ] Sprawdź dokładny model zegarka (np. Fenix 8 47 mm AMOLED / Fenix 8 Pro / Fenix 9 / inny) i rozmiar ekranu (`416` / `454` / `466 px`).
- [ ] Sprawdź wersję oprogramowania zegarka (`Ustawienia → System → Informacje`) i potwierdź poziom **Connect IQ ≥ 6.0.3 (SDK 9.3+)**.
- [ ] Potwierdź, jaki telefon jest sparowany z zegarkiem na co dzień (**Android** czy **iPhone**) i czy zainstalowany jest Garmin Connect Mobile.

### Krok 1 — Instalacja prototypu (5 min)
- [ ] Skompiluj minimalny prototyp „Powiedz do Deska” (nagrywanie + echo statystyk na ekran i do `GARMIN/APPS/LOGS/`).
- [ ] Wgraj `.prg` przez OpenMTP (po zamknięciu Garmin Express) do `GARMIN/APPS/` albo przez Connect IQ Beta App.
- [ ] Utwórz pusty plik logu `GARMIN/APPS/LOGS/desk-voice.txt`.
- [ ] Przypisz aplikację do skrótu sprzętowego (`Ustawienia → System → Klawisze skrótu`, np. przytrzymanie `DOWN` lub `START+DOWN`) i zmierz czas otwarcia z tarczy głównej (cel: **< 1,5 s**).

### Krok 2 — Próba mikrofonu i kodeków (`Toybox.Audio.Capture`) (5 min)
- [ ] Odczytaj z logu wynik `Capture.isFormatSupported(...)` dla **Ogg/Opus** i **LPCM** oraz `Capture.getSupportedFilters()`.
- [ ] Nagraj 5 s i 15 s mowy w Ogg/Opus (16 kbps mono) z filtrem `FILTER_NREC`:
  - [ ] Czy `onData` wywołuje się regularnie i nie zawiesza się po kilku sekundach?
  - [ ] Jaki jest realny rozmiar nagrania 5 s (oczekiwane ~10 KB) i 15 s (oczekiwane ~30 KB)?
  - [ ] Czy jakość po zdekodowaniu na komputerze pozwala na bezbłędną transkrypcję po polsku w TinyASR / Parakeet (także w lekkim szumie biurowym i w ruchu)?
- [ ] Jeśli Ogg/Opus zawiedzie lub da uszkodzony kontener: powtórz test na LPCM 8 kHz mono + lokalny enkoder IMA ADPCM w Monkey C.
- [ ] Sprawdź zachowanie przy przypadkowym naciśnięciu `BACK` lub wygaszeniu ekranu podczas nagrywania (czy czysto zamyka mikrofon bez zawieszenia aplikacji).

### Krok 3 — Próba transferu BLE zegarek ↔ telefon (5 min)
- [ ] Wyślij 10 KB i 30 KB danych w paczkach po `384 B` oraz `512 B` przez `Communications.transmit()` z kontrolą potwierdzeń (ACK).
- [ ] Zmierz:
  - [ ] Realną przepustowość (KB/s) przy ekranie telefonu włączonym i zgaszonym.
  - [ ] Procent utraconych / ponawianych paczek i czy pojawia się `transmit queue full`.
  - [ ] Czas całkowity od kliknięcia „Wyślij” do pojawienia się rozpoznanego tekstu na telefonie (cel: **< 6 s** dla 5-sekundowego polecenia).

### Krok 4 — Próba tła na telefonie (iOS / Android) (5 min)
- [ ] **Android:** zgaś ekran telefonu, schowaj do kieszeni, podyktuj polecenie z zegarka. Sprawdź, czy `DeskKeepAliveService` przyjął paczki, rozpoznał mowę, wysłał do wybranego komputera i odesłał krótką odpowiedź na zegarek bez odblokowywania telefonu.
- [ ] **iPhone:** sprawdź 3 stany: (a) Desk otwarty, (b) Desk zminimalizowany przed 2 min, (c) Desk ubity z listy aplikacji — potwierdź, że w stanie (c) zegarek po ~4 s pokazuje czytelny komunikat „Otwórz Desk na telefonie” zamiast wisieć w nieskończoność.

### Krok 5 — Próba wielu komputerów i ergonomii tarczy (5 min)
- [ ] Mając w telefonie co najmniej 2 komputery (jeden online, jeden uśpiony):
  - [ ] Przełącz komputer z zegarka przyciskami `UP/DOWN` + `START` i podyktuj polecenie — sprawdź, czy trafiło wyłącznie na wybrany komputer w zakładce **Rozmowy głosowe**.
  - [ ] Wybierz komputer uśpiony i spróbuj wysłać — sprawdź czytelność komunikatu `IROH_UNREACHABLE`.
- [ ] Oceń czytelność fontu i kontrastu na fizycznym ekranie AMOLED (w pomieszczeniu i w słońcu), wygodę obsługi samymi 5 przyciskami (np. mokre dłonie / rękawiczki) oraz zużycie baterii po 10 dyktowaniach.

### Kryterium przejścia do wdrożenia (Go / No-Go)
- **GO:** `Audio.Capture` działa stabilnie na fizycznym zegarku właściciela, transfer 5 s polecenia przez telefon trwa **≤ 6–8 s**, transkrypcja po polsku jest wiarygodna, a makieta została zaakceptowana przez właściciela.
- **Korekta planu (Plan B):** jeśli Ogg/Opus ma błąd w firmware — przełączamy na LPCM 8 kHz + IMA ADPCM 4-bit; jeśli BLE na iOS w tle jest zbyt restrykcyjne — na iOS jawnie oznaczamy tryb „wymaga otwartego Deska w tle” i skupiamy bezdotykowy tryb kieszonkowy na Androidzie.

---

## 7. Otwarte pytania do właściciela przed rozpoczęciem kodowania

1. **Czy układ makiety i 6 stanów są OK**, czy uprościć któryś ekran (np. czy po otwarciu aplikacji zegarek ma od razu zaczynać nagrywanie, czy jednak najpierw pokazywać ekran gotowości z wybranym komputerem)?
2. **Dokąd ma trafiać podyktowane polecenie na komputerze:** zawsze jako nowa pozycja w **Rozmowach głosowych** (domyślnie proponowane, spójne z `docs/UI.md`), czy też opcjonalnie do ostatnio otwartej sesji?
3. **Jaki dokładny model zegarka i telefon** (Android / iPhone) będą użyte w próbie — żeby przygotować właściwy target kompilacji `.prg` i konfigurację SDK mobilnego.
