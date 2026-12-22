# Android: aplikacja, połączenie i wydanie

## Co jest w paczce

Aplikacja Expo SDK 58 ma identyfikator `app.desk2.mobile`, wersję z repo oraz moduł `DeskIroh`.
Kotlin wywołuje JNI, a JNI ten sam klient Rust co iOS: ALPN `desk/1`, ograniczone ramki JSON, sprawdzanie tożsamości przez iroh i istniejące uprawnienia desktopu. Nie ma połączenia demonstracyjnego ani pomijania parowania.
Klucz telefonu pozostaje w magazynie systemowym. Kopie zapasowe Androida są wyłączone, żeby nie kopiować parowania na inne urządzenie.

Dostarczamy `arm64-v8a` (telefony 64-bitowe) i `x86_64` (emulator).
Android 7/API 24 lub nowszy; nie obiecujemy wersji dla urządzeń 32-bitowych.
Blokujące wywołania sieciowe są poza wątkiem UI, osobne połączenia mają osobne uchwyty, zamknięcie czeka na ostatnie użycie pamięci bez blokowania UI.
Błąd natywnej paczki jest komunikatem, nie przejściem na atrapę.

## Budowa lokalna

Wymagane: Node i pnpm w wersjach repo, Rust stable, JDK 17, Android SDK (platforma 37, build-tools 37.0.0), NDK 27.1.12297006 i CMake 3.22.1.
Wersje Androida odpowiadają katalogowi wersji React Native 0.88.2.
Zainstaluj narzędzia przez Android Studio/SDK Manager; zaakceptuj licencję SDK.

Z katalogu repo:

```sh
pnpm install --frozen-lockfile
rustup target add aarch64-linux-android x86_64-linux-android
cargo install cargo-ndk --version 4.1.2 --locked
cd apps/mobile
pnpm exec expo prebuild --platform android --no-install
cd android
./gradlew :desk-iroh:testReleaseUnitTest :app:assembleRelease -PreactNativeArchitectures=arm64-v8a,x86_64
cd ../../..
node scripts/verify-android-apk.mjs apps/mobile/android/app/build/outputs/apk/release/app-release.apk
```

Gradle uruchamia `native/build-android.sh` przed CMake. Skrypt bierze NDK z konfiguracji Gradle; nie instaluje po cichu narzędzi. Ręczne wywołanie wymaga `ANDROID_NDK_HOME`.
Foldery `apps/mobile/android`, `rustlibs`, `build`, `.cxx` i Rust `target` są produktami budowania, nie źródłami do commita.
Expo Go nie zawiera tego modułu.

## APK z wydania

Telefony mają osobne wydanie: `.github/workflows/mobile-release.yml` (opis w `docs/RELEASE.md`).
Job `android` akceptuje licencje SDK nieinteraktywnie, buduje natywny moduł, uruchamia testy rejestru klientów i tworzy `assembleRelease`.
Sprawdza obecność kodu JS (bez serwera Metro), obu bibliotek JNI i podpisu, a gotowy APK z SHA-256 trafia do **szkicu** wydania `mobile-v…`. Workflow nie publikuje szkicu i nie zmienia wydania już opublikowanego.

Bez sekretów podpisu APK ma **publiczny klucz debug z szablonu Expo** i nazwę `…-android-debug-signed.apk`. Nie traktuj tego podpisu jako dowodu pochodzenia: pobieraj APK tylko z zaufanego wydania i sprawdzaj SHA-256.

Własny klucz tworzysz raz, na swoim komputerze:
```sh
keytool -genkeypair -v -keystore desk.keystore -alias desk -keyalg RSA -keysize 4096 -validity 10000
base64 -i desk.keystore | pbcopy
```
W środowisku `release` na GitHubie dodaj cztery sekrety: `ANDROID_KEYSTORE_BASE64` (skopiowany tekst), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` (`desk`) i `ANDROID_KEY_PASSWORD`.
Pliku i haseł nie dodawaj do repo i zachowaj ich kopię: bez nich nie wydasz aktualizacji tej samej aplikacji. Przejście z klucza debug na własny wymaga odinstalowania aplikacji i ponownego parowania.

## Kontrola na emulatorze i urządzeniu (osobny, jawny krok)

Lokalnie uruchom pusty emulator API 35+ x86_64, a następnie:
```sh
cd apps/mobile/android
./gradlew :desk-iroh:connectedDebugAndroidTest -PreactNativeArchitectures=x86_64
adb install -r app/build/outputs/apk/release/app-release.apk
```
Test instrumentacyjny uruchamia prawdziwe JNI: generowanie testowej tożsamości i odrzucanie niepoprawnych argumentów, bez połączenia do desktopu.
W tym zadaniu emulator nie był dostępny; nie zastępuj tego wynikiem testu JS. CI wydania buduje test instrumentacyjny, ale nie uruchamia urządzenia.

Test akceptacyjny parowania i czatu, na **własnym testowym** desktopie:
1. Włącz dostęp zdalny i samodzielnie wygeneruj jednorazowy link parowania.
2. Otwórz ten link na telefonie albo wklej go w ekranie parowania. Sprawdź nazwę komputera. Podmiana już sparowanego komputera wymaga potwierdzenia.
3. Porównaj listę rzeczywistych sesji, wybierz testową sesję i wyślij neutralny tekst; odpowiedź ma pojawić się w tej samej sesji.
4. Odmów dostępu terminalowego na komputerze: wysłanie ma być odrzucone. Cofnij parowanie: telefon nie może już czytać sesji.
5. Wyłącz sieć, przywróć ją, wróć do aplikacji: ponowienie odczytu ma połączyć się ponownie, bez powtórnego wysłania poprzedniej wiadomości.
6. Sprawdź polskie znaki i emoji oraz dwa równoczesne odczyty; długie żądanie nie może zatrzymać całego UI.

Wysyłka push jest osobnym modułem z gałęzi zdalnego dostępu; ten transport nie rozszerza uprawnień, nie uruchamia usługi w tle i nie gwarantuje wybudzenia zabitej aplikacji.

Źródła: [Expo local modules](https://docs.expo.dev/modules/autolinking/), [Expo release build](https://docs.expo.dev/guides/local-app-production/), [cargo-ndk](https://github.com/bbqsrc/cargo-ndk), [Android 16 KB](https://developer.android.com/guide/practices/page-sizes).
