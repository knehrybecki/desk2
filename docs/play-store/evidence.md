# Dowody do polityki prywatności i deklaracji

Stan kodu: tag `v2.0.10`. Ścieżki bez początku są w `apps/mobile/`. To notatka robocza, nie do publikacji na stronie.

## Potwierdzone w kodzie

| Twierdzenie | Dowód |
| --- | --- |
| Bez reklam i statystyk w kodzie aplikacji | `package.json:6-26` (lista bibliotek); wyjątek: ML Kit, niżej |
| Aparat przy kodzie QR działa po dotknięciu i zamyka się po odczytaniu | `src/components/QrScanner.tsx:20-43`, `:47-48` |
| Zdjęcie z aparatu lub galerii wybiera użytkownik, bez danych EXIF | `src/desk/pickFile.ts:17-20` |
| Plik wybiera użytkownik; kopia trafia do pamięci podręcznej i kod jej nie usuwa | `src/desk/pickFile.ts:13`, `:25-32`; `src/desk/upload.ts:22-25` |
| Plik do 40 MB idzie na komputer, do folderu Deska | `src/desk/upload.ts:4`, `:11-18`; `apps/desktop/src-tauri/src/phone_host.rs:113`, `:134-135` |
| Dyktowanie włącza dotknięcie i zgoda na mikrofon | `src/useDictation.ts:25-39` |
| Rozmowa na żywo pyta o mikrofon, na komputer idzie tekst | `src/useLiveCall.ts:181-189`, `:114-125`; `src/irohTransport.ts:247-250` |
| W czasie rozmowy mikrofon słucha tylko przy otwartej aplikacji | `src/useLiveCall.ts:342` |
| Mowę rozpoznaje usługa z telefonu, bez wymogu pracy na urządzeniu; język zawsze polski | `src/callVoice.ts:5`, `:69-81` |
| Tekst z dyktowania: w wiadomości trafia do szkicu, przy sterowaniu ekranem od razu na komputer | `App.tsx:578-581`; `src/desk/ComputerScreens.tsx` (`RemoteScreen`, `dictated`) |
| Odpowiedź czyta syntezator z telefonu i dostaje jej tekst | `src/callVoice.ts:98-110` |
| Schowek telefonu jest czytany po wybraniu „Wyślij na komputer” | `App.tsx:1207-1209`; `src/desk/Sheets.tsx:405` |
| Hasło do komputera: najpierw blokada telefonu, potem wysłanie; w tym miejscu nie ma zapisu | `App.tsx:454-457` |
| Odrzucenie z powiadomienia wymaga blokady telefonu | `src/desk/useApprovals.ts:202`; `src/approvalNotificationService.ts:107-125` |
| Klucz telefonu i adres komputera w SecureStore | `src/pairingStore.ts:6-19`, `:37-39` |
| Nazwa komputera i jego karty sieciowe w SecureStore | `src/desk/memory.ts:8`, `:19-22` |
| Do 32 odpowiedzi botów na komputer | `src/botReplyStore.ts:9`, `:104`, `:115` |
| Ustawienia: język, motyw, powiadomienia | `src/i18n/index.ts:50-59`, `src/theme.ts:26-42`, `src/desk/memory.ts:29-36` |
| Historia ntfy: do 32 ogólnych wpisów | `src/useNtfy.ts:54-57`, `src/ntfyStore.ts:20-23` |
| Dane usługi w tle są zaszyfrowane kluczem z Android Keystore | `modules/desk-iroh/android/src/main/java/expo/modules/deskiroh/LinkStore.kt:22-29`, `:49-55` |
| Kopia zapasowa Androida jest wyłączona | `app.json:56` |
| „Rozłącz” usuwa adres i dane komputera oraz zatrzymuje usługę | `src/useDeskTransport.ts:245-251`, `:274-276`; `App.tsx:904`; `DeskKeepAliveService.kt:71-85` |
| Po „Rozłącz” zostaje klucz telefonu i odpowiedzi botów | `src/pairingStore.ts:41-43` usuwa tylko adres komputera; `src/botReplyStore.ts` nie ma czyszczenia przy rozłączeniu |
| Na Androidzie „Rozłącz” nie mówi nic komputerowi | `src/useDeskTransport.ts:79-80` |
| Przy parowaniu komputer dostaje nazwę „Android”, identyfikator telefonu i czas | `src/useDeskTransport.ts:225`; `apps/desktop/src-tauri/src/remote.rs:769-780` |
| Kod parowania jest jednorazowy i ważny 5 minut | `apps/desktop/src-tauri/src/remote.rs:34`, `:945-965` |
| Połączenie używa sieci i serwerów n0 | `native/desk-iroh/src/lib.rs:72-75`; `iroh` 1.7.0, `src/endpoint/presets.rs:103-126` |
| Do n0 trafia adres serwera pośredniczącego, domyślnie bez adresów IP w opublikowanym wpisie | `iroh` 1.7.0, `src/address_lookup/pkarr.rs:22`, `:171` |
| Własny serwer pośredniczący ustawia się na komputerze | `apps/desktop/src-tauri/src/remote.rs:1851-1858` |
| Android bierze powiadomienia z komputera, bez Firebase i serwera Deska | `DeskKeepAliveService.kt:19-22`; `src/useApplePush.ts:24`, `:43`; `src/approvalNotificationService.ts:128-129` |
| Usługa startuje po włączeniu telefonu | `modules/desk-iroh/android/src/main/AndroidManifest.xml:13-18` |
| Usługa działa tylko z włączonymi powiadomieniami i nie po „Zatrzymaj” (w 364 działała zawsze) | `mayRun` w `LinkStore.kt`; `DeskWakeReceiver.kt`; test na urządzeniu `KeepAliveTest.kt` |
| Powiadomienie o połączeniu ma tytuł i powód | `src/useLiveCall.ts:286-292`; `DeskCallsModule.kt:67-70` |
| Serwer dla iPhone’a: skróty SHA-256, liczniki, 180 dni | `push-server/src/index.js:14`, `:27-37`, `:51`, `:108-112`; `push-server/README.md:5-9` |
| ntfy działa tylko po włączeniu i przy otwartej aplikacji | `src/useNtfy.ts:31-35`; `src/ntfy.ts:56-59` |
| Wersja ze Sklepu Play nie pyta GitHuba o aktualizacje | `src/components/UpdateRow.tsx:8`, `:17-21`; `scripts/release-mobile.sh:66` |
| Wersja z GitHuba pyta o aktualizacje po dotknięciu wiersza | `src/components/UpdateRow.tsx:17-30`; `src/appUpdate.ts:45` |
| Powiadomienia o agentach na Androidzie mają stałe, ogólne teksty | `DeskKeepAliveService.kt:187-194`; teksty: `push-server/src/notices.js`, te same w `apps/desktop/src-tauri/src/remote_delivery.rs` |
| Poza tym aplikacja sama nie łączy się z internetem | wyszukanie `fetch(` w `App.tsx` i `src/`: ntfy, GitHub, serwer dla iPhone’a i test `127.0.0.1` tylko w wersji deweloperskiej (`src/useLiveCall.ts:389`) |
| Agenci na komputerze to programy innych firm | `README.md:3` |
| Makiety w aplikacji nie mogą łączyć się z siecią | `src/desk/mockupPage.ts:40-46`, `:63-65` |

## Potwierdzone na stronach dostawców

- Google ML Kit zbiera dane do diagnostyki i statystyk: [opis dla Google Play](https://developers.google.com/ml-kit/android-data-disclosure). Bibliotekę `com.google.mlkit:barcode-scanning:17.3.0` dodaje `node_modules/expo-camera/android/build.gradle:47-48`.

## Pytania, których kod nie rozstrzyga

1. **n0:** jak długo trzyma identyfikatory i adresy IP, w jakich krajach i na jakiej umowie? Od tego zależy, czy w formularzu jest „usługodawcą”, czy odbiorcą danych.
2. **Cloudflare (tylko iPhone):** repo mówi „przez kilka dni” (`push-server/README.md:9`). Dokładny czas trzeba sprawdzić na koncie.
3. **Rozpoznawanie i czytanie mowy:** dostawca i miejsce przetwarzania zależą od telefonu. Aplikacja tego nie wie.
4. **ML Kit:** czy potrzebna jest zgoda użytkownika przed skanowaniem? To pytanie do prawnika.
5. **Administrator:** osoba prywatna czy firma? Musi zgadzać się z kontem dewelopera.
6. **Program na komputerze:** czy ma mieć osobną politykę?
7. **Podstawa prawna i przekazywanie poza EOG:** do potwierdzenia przez prawnika.
