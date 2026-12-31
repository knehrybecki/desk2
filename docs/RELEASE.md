# Wydawanie wersji (Release)

## Zasada wydań

Nowa wersja trafia do stabilnego Deska dopiero po zielonym CI i zgodzie właściciela. Desk sam sprawdza, czy jest nowa wersja, i pokazuje dymek (decyzja właściciela z 23.12.2026), ale nigdy nie podmienia się sam w trakcie pracy.

Na zwykłych commitach i PR-ach `.github/workflows/ci.yml` uruchamia tylko zadania zależne od zmienionych plików (z paczkami zależnymi), z Rustem równolegle do testów JS na Linuksie i Windowsie. Push commita wydania na `main` (podniesiona wersja w manifestach) oraz ręczne uruchomienie CI (`workflow_dispatch`) zawsze uruchamiają pełny zestaw sprawdzeń na Linuksie, Windowsie i macOS oraz budowanie APK Androida, spięte końcowym zadaniem `Check`.

## Jak wydać wersję

1. Podnieś wersję w **wszystkich 6 plikach** (SemVer 2.0.0, np. `2.0.0-alpha.2` lub `2.0.0`) i dopisz sekcję tej wersji w `CHANGELOG.md`:
   - `package.json`
   - `apps/desktop/package.json`
   - `apps/mobile/package.json`
   - `packages/protocol/package.json`
   - `apps/desktop/src-tauri/tauri.conf.json`
   - `apps/desktop/src-tauri/Cargo.toml`
2. Napisz `apps/desktop/src/whats-new/X.Y.Z.json`, czyli to, co ludzie przeczytają w „Co nowego” (zasady niżej). Bez tego pliku nie przejdzie CI ani wydanie na komputery i telefony; wersje z `-` go nie potrzebują.
3. Uruchom `pnpm check:versions` (sprawdza też CI i `release.yml`, a lokalnie również `versionConsistency.test.ts` i test Rust w `update.rs`).
4. Zrób commit ze zmianą wersji.
5. Utwórz tag: `git tag vX.Y.Z` (lub prerelease `git tag vX.Y.Z-alpha.N`).
6. Wypchnij commit i tag: `git push && git push origin vX.Y.Z-alpha.N`.
7. Poczekaj na zielony przebieg `.github/workflows/release.yml` dla Linuksa (Intel/AMD i ARM) i Windowsa. Zadanie `draft` tworzy szkic wydania, a zadanie `latest_json` na końcu zapisuje `latest.json`.
8. Zbuduj macOS na Macu właściciela i dodaj go do szkicu, gdy przebieg z punktu 7 się skończy (skrypt dopisuje Maca do `latest.json`, który ten przebieg zapisuje na końcu):
   ```bash
   node scripts/release-mac.mjs build
   node scripts/release-mac.mjs notarize
   node scripts/release-mac.mjs upload
   ```
   Skrypt potrzebuje certyfikatu „Developer ID Application” w pęku kluczy, klucza `~/.tauri/desk2.key` i jednorazowego `xcrun notarytool store-credentials desk`. Bez tego Maca: „Run workflow” z zaznaczonym `macos` na tagu wersji.
9. Sprawdź załączniki oraz treść szkicu (draft) wydania pobraną z sekcji `CHANGELOG.md` i kliknij publikację.

Workflow można też uruchomić ręcznie przez `workflow_dispatch`.
`scripts/release-meta.mjs` ustawia `prerelease: true` zawsze, gdy wersja (z tagu lub `tauri.conf.json` przy `workflow_dispatch`) zawiera `-` (np. `2.0.0-alpha.2`), oraz pobiera `releaseBody` z odpowiadającej sekcji `CHANGELOG.md` (brak sekcji przerywa workflow zamiast publikować zaślepkę).

### Opis wersji dla ludzi („Co nowego”)

Wzór: `apps/desktop/src/whats-new/2.0.14.json`. Każdy wpis ma tekst po polsku (`pl`) i po angielsku (`en`).

- `top`: od 1 do 5 najważniejszych zmian, najważniejsza pierwsza. Dalej, gdy jest o czym pisać: `faster` (szybciej i lżej), `phone` (telefon) i `fixes` (poprawki, po jednym zdaniu).
- `title` mówi, co człowiek z tego ma, `text` tłumaczy to w jednym lub dwóch prostych zdaniach. Bez nazw plików, bibliotek i słów technicznych.
- `limit`: czego to nie obejmuje (tylko Android, tylko Claude, wymaga nowej aplikacji). Nie pomijaj, gdy ograniczenie istnieje.
- `show`: dokąd prowadzi „Pokaż”, na przykład `start` albo `opcje/smooth`. `icon` tylko wtedy, gdy ikona ma być inna niż tego ekranu.
- Tylko to, co jest w sekcji tej wersji w `CHANGELOG.md`, nic z `[Unreleased]`.

W ustawieniach repozytorium utwórz środowisko GitHub Actions `release` z wymaganymi recenzentami i przechowuj w nim sekrety podpisu.

## Wydanie na telefony

Android i iPhone buduje Mac właściciela. Po testach i wypchnięciu taga `mobile-vX.Y.Z` (wersja taka jak w `apps/mobile/app.json`):

```bash
bash scripts/release-mobile.sh android
bash scripts/release-mobile.sh ios
bash scripts/release-mobile.sh draft
```

`android`, `play` i `testflight` (także z `-upload`) przed buildem sprawdzają, czy serwer przyjmuje zgłoszenia odpowiedzi AI. Bez wdrożonego `push-server` nie budują.

Powstaje APK i niepodpisany plik IPA z sumami SHA-256 w **szkicu** wydania `mobile-vX.Y.Z`. Publikuje właściciel. Podpisanego IPA nie dodawaj: zawiera identyfikatory zarejestrowanych telefonów.
Podpis Androida: `~/desk-android.p12` i hasło w pęku kluczy, wpisane raz przez `security add-generic-password -s desk-android -a desk -w`.
Bez tego Maca to samo robi `.github/workflows/mobile-release.yml` po ręcznym „Run workflow”.
Wydanie na telefony jest zawsze oznaczone jako prerelease i tak ma zostać: aktualizator na komputerze czyta wydanie „latest”, więc nie może się nim stać wydanie bez `latest.json`.

- Android: własny podpis włącza się po dodaniu sekretów (`docs/ANDROID.md`).
- iPhone: plik trzeba podpisać swoim kontem Apple (`docs/IPHONE.md`).

### Test wewnętrzny w Google Play i TestFlight

Po „wydaj” od właściciela jedno polecenie na sklep. Buduje plik, jeśli jeszcze go nie ma, sprawdza go i wysyła:

```bash
bash scripts/release-mobile.sh play-upload        # Google Play, test wewnętrzny
bash scripts/release-mobile.sh testflight-upload  # App Store Connect
```

Osobno można zbudować pliki i zrobić próbę, która niczego nie wysyła:

```bash
bash scripts/release-mobile.sh play        # apps/mobile/build/store/desk-<wersja>-<numer>.aab
bash scripts/release-mobile.sh play-upload --dry-run
bash scripts/release-mobile.sh testflight  # …/desk-<wersja>-<numer>.xcarchive i .ipa
bash scripts/release-mobile.sh testflight-upload --dry-run
```

Oba polecenia odmawiają, gdy:

- worktree ma niezapisane zmiany albo plik powstał z innego commita,
- identyfikator, wersja (`apps/mobile/app.json`), numer lub podpis w pliku się nie zgadza,
- numer nie jest większy od ostatniego wysłanego. Zapis jest w `~/.desk-release/sent.json` na tym Macu. Google Play pytamy też o jego numery; Apple nie, więc po ręcznej wysyłce do Apple dopisz tam numer.

Numer buildu to liczba commitów, bo sklep nie przyjmie drugi raz tego samego numeru. Przy drugim buildzie z tego samego commita ustaw większy `DESK_BUILD_NUMBER`.

**Google Play:**

- Potrzebuje klucza konta usługi (niżej). Skrypt zna tylko ścieżkę `internal`; test zamknięty i produkcja zostają w Play Console. W API ta ścieżka może nazywać się `qa`, skrypt bierze nazwę podaną przez Google.
- Próba loguje się do Google, czyta numery i ścieżki przez pustą zmianę roboczą i od razu ją usuwa.
- Gdy Google właśnie coś ocenia, skrypt przerywa wysyłkę, zamiast anulować tę ocenę.
- Jeśli Google odpowie, że aplikacja jest jeszcze szkicem („draft app”), dodaj `--draft` i dokończ wydanie w Play Console → Test wewnętrzny.

**Apple:**

- Wysyła Xcode z zalogowanym kontem Apple, bez Transportera. Próba nie pyta Apple o nic.
- Potem w App Store Connect: szyfrowanie, grupa testerów, „What to Test” i „Submit for Review”.
- Archiwum `.xcarchive` zostaje w `build/store`. Usuń je, gdy wersja jest już u testerów, bo zajmuje dużo miejsca.

Plików z `build/store` nie dodawaj do wydania na GitHubie. Aplikacja ze sklepu może mieć inny podpis niż APK z GitHuba, więc przejście między nimi wymaga odinstalowania i ponownego parowania.

### Konto usługi Google (raz, robi właściciel)

Konto usługi to osobny „użytkownik” dla skryptu. Dostaje prawo do jednej rzeczy: wysyłania wersji testowych Deska. Nie widzi finansów i nie może nic opublikować dla wszystkich. Aplikacja musi już być w Play Console z co najmniej jednym plikiem wgranym ręcznie.

**1. Projekt i dostęp do API** ([console.cloud.google.com](https://console.cloud.google.com))

1. Zaloguj się i utwórz nowy projekt, na przykład `desk-play`.
2. W wyszukiwarce u góry wpisz **Google Play Android Developer API**, otwórz je i kliknij **Enable** (Włącz).

**2. Konto i klucz**

1. W tym samym projekcie otwórz **IAM & Admin → Service Accounts** i kliknij **Create service account**.
2. Wpisz nazwę, na przykład `desk-upload`, i kliknij **Done**. Ról w Google Cloud nie dodawaj, nie są potrzebne.
3. Skopiuj adres e-mail nowego konta (kończy się na `.iam.gserviceaccount.com`).
4. Kliknij to konto, potem **Keys → Add key → Create new key → JSON → Create**. Pobierze się plik z kluczem. Działa jak hasło: nie wysyłaj go nikomu i nie wklejaj do rozmowy.

Jeśli Google nie pozwala utworzyć klucza („disableServiceAccountKeyCreation”), blokuje to organizacja w Google Cloud. Wtedy najprościej założyć projekt z konta Google, które nie należy do organizacji.

**3. Uprawnienia w Play Console** ([play.google.com/console](https://play.google.com/console))

1. Otwórz **Użytkownicy i uprawnienia** (Users and permissions) i zaproś nowego użytkownika. Wklej skopiowany adres e-mail.
2. W **Uprawnienia do aplikacji** (App permissions) dodaj tylko Deska i zaznacz tylko **Release apps to testing tracks** (publikowanie na ścieżkach testowych).
3. **Uprawnienia do konta** (Account permissions) zostaw puste. Nie włączaj administratora ani „Release to production”.
4. Kliknij **Invite user** (Zaproś użytkownika).

**4. Klucz do pęku kluczy na Macu**

W Terminalu, z nazwą pobranego pliku:

```bash
security add-generic-password -U -s desk-play -a desk -w "$(base64 -i ~/Downloads/NAZWA-PLIKU.json)"
```

Potem usuń pobrany plik i opróżnij Kosz. Gotowe: resztę sprawdzi `play-upload --dry-run`. Nowe uprawnienia mogą zacząć działać z opóźnieniem, więc przy odmowie spróbuj później.

Zamiast pęku kluczy można wskazać plik poza repozytorium: `DESK_PLAY_KEY_FILE=/ścieżka/klucz.json`.
Żeby odebrać dostęp, usuń klucz w Google Cloud (**Keys**) albo to konto w **Użytkownicy i uprawnienia**.

Źródła: [Play Developer API](https://developers.google.com/android-publisher/getting_started), [uprawnienia w Play Console](https://support.google.com/googleplay/android-developer/answer/9844686), [klucze kont usługi](https://docs.cloud.google.com/iam/docs/keys-create-delete), sprawdzone 24.12.2026.

## Jednorazowa konfiguracja kluczy aktualizatora (Tauri updater)

1. Wygeneruj parę kluczy minisign:
   ```bash
   pnpm --filter @desk2/desktop tauri signer generate -w ~/.tauri/desk2.key
   ```
   Opcjonalnie ustaw hasło do klucza prywatnego. Nigdy nie commituj pliku `~/.tauri/desk2.key` do repozytorium.
2. Skopiuj **zawartość pliku publicznego** `~/.tauri/desk2.key.pub` (ciąg base64) i wstaw ją w `apps/desktop/src-tauri/tauri.conf.json` w miejsce placeholdera `REPLACE_WITH_TAURI_SIGNER_PUBKEY`:
   ```json
   "plugins": {
     "updater": {
       "pubkey": "<zawartość ~/.tauri/desk2.key.pub>",
       "endpoints": [
         "https://github.com/knehrybecki/desk2/releases/latest/download/latest.json"
       ],
       "windows": {
         "installMode": "passive"
       }
     }
   }
   ```
3. Dodaj dwa sekrety w GitHub (`Settings → Environments → release → Secrets`, albo `Settings → Secrets and variables → Actions`):
   - `TAURI_SIGNING_PRIVATE_KEY` — pełna zawartość pliku `~/.tauri/desk2.key`
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` — hasło do klucza (puste, jeśli klucz nie ma hasła)

## Artefakty budowania

- macOS (Mac właściciela, `aarch64-apple-darwin`): `_aarch64.dmg`, `.app.tar.gz` i `.sig`. Sherpa-ONNX jest linkowana statycznie.
- Linux, Intel lub AMD (`ubuntu-22.04`): `_amd64.deb` i `_amd64.AppImage` (oraz `.sig`, gdy włączony podpis aktualizatora)
- Linux, ARM (`ubuntu-22.04-arm`): `_arm64.deb` i `_aarch64.AppImage` (oraz `.sig`). Ma tych samych pomocników mowy co wersja na Intel i AMD (`desk-stt-helper`, `zonos3-tts-helper`).
- Windows (`windows-latest`): dla wersji z `-` (np. `2.0.0-alpha.2`) powstaje tylko instalator NSIS (`-setup.exe`). Wersje stabilne dostają NSIS i MSI (`.msi`). `updaterJsonPreferNsis: true` wybiera `-setup.exe` jako cel w `latest.json`.

Na Linuksie i Windowsie workflow najpierw kompiluje aplikację, a potem przekazuje do `tauri bundle` biblioteki Sherpa-ONNX i ONNX Runtime skopiowane przez `sherpa-rs` do `target/release` lub `target/release/deps`.

- Linux: `bundle.linux.deb.files` umieszcza biblioteki w `/usr/lib/desk2`, a `bundle.linux.appimage.files` w `usr/lib` wewnątrz AppImage. Ścieżki linkera względem `$ORIGIN` w `build.rs` pozwalają znaleźć biblioteki zarówno podczas pakowania przez `linuxdeploy`, jak i po instalacji. `NO_STRIP=true` zachowuje gotowe biblioteki w AppImage.
- Windows: `bundle.resources` umieszcza DLL-e obok `desk.exe`, a `bundle.windows.bundleVCRuntime` dołącza biblioteki Visual C++ wymagane przez ONNX Runtime.

### `latest.json`

Żadna maszyna budująca nie zapisuje `latest.json` sama. Wcześniej każda czytała plik, kasowała go i wysyłała od nowa, więc dwie kończące naraz gubiły swoje wpisy. Teraz robi to jedno zadanie po wszystkich, skryptem `scripts/release-latest.mjs`, z plików `.sig` leżących w szkicu. Nowy rodzaj paczki trzeba dopisać do listy `FILES` w tym skrypcie, inaczej zadanie się zatrzyma.

- Gdy budowanie na jednym systemie się nie uda, `latest.json` powstaje dla pozostałych. „Re-run failed jobs” buduje brakujący system i zapisuje plik jeszcze raz, razem z Makiem, jeśli jest już w szkicu.
- Przebieg dla wersji, która jest już opublikowana, kończy się błędem i nie rusza jej plików.

### Obok pierwszego Deska na Linuksie

Pierwszy Desk to pakiet `desk` 0.x z plikami `/usr/bin/desk` i `desk.png`. Żeby oba pakiety dały się mieć naraz, `tauri.linux.conf.json` nadaje programowi nazwę `desk-2` (`mainBinaryName`); od niej pochodzą też nazwy ikon oraz `Exec` w skrócie. Pakiet `desk-2` nie może mieć żadnego pliku wspólnego z `desk`.

Do 2.0.21 programem był `/usr/bin/desk`. Terminale, które przetrwały aktualizację, mają tę ścieżkę w hakach, a hamulec bezpieczeństwa bez programu blokuje każde narzędzie agenta. Dlatego `linux/postinst.sh` przy aktualizacji ze starszej wersji zostawia dowiązanie `/usr/bin/desk` → `desk-2`, jeśli tej ścieżki nikt nie zajmuje. Nie należy ono do żadnego pakietu, więc pierwszy Desk instaluje się na nim bez błędu, a `linux/postrm.sh` usuwa je razem z Deskiem 2.

Ograniczenie: gdy pierwszy Desk zajmie tę ścieżkę, terminale otwarte jeszcze w 2.0.21 wołają jego zamiast hamulca, więc hamulec w nich nie chroni. Trzeba je otworzyć ponownie. Terminale otwarte od 2.0.22 wołają `/usr/bin/desk-2` i to ich nie dotyczy.

Wspólne pozostają dane w `~/.local/share/desk` i gniazdo tmux `desk`: oba programy pokazują te same terminale. Układ okien i skrypty Desk 2 trzyma osobno (`layout-desk2.json`, `desk2-runtime/`).

### Biblioteki systemowe na Linuksie

- `.deb`: Tauri sam wpisuje WebKitGTK, GTK i wskaźnik w zasobniku. W `tauri.conf.json` (`bundle.linux.deb.depends`) dopisane są `libasound2t64 | libasound2` (dźwięk; pierwsza nazwa od Ubuntu 24.04 i Debiana 13, druga wcześniej), `libegl1` (grafika) i `libgomp1` (polski głos).
- AppImage celowo nie zawiera `libasound.so.2`, `libEGL.so.1` ani `libGLESv2.so.2`. Muszą pochodzić z systemu, bo ładują jego wtyczki dźwięku i sterowniki grafiki. Zwykły pulpit je ma. W gołym kontenerze albo na minimalnej Fedorze trzeba doinstalować `alsa-lib`, `mesa-libEGL` i `libglvnd-gles` (sprawdzone na Fedorze 45, na obu procesorach).

## Zachowanie bez sekretów podpisu

### Brak `TAURI_SIGNING_PRIVATE_KEY` (aktualizator Tauri)

Wydanie nadal się buduje (`bundle.createUpdaterArtifacts: false`, `includeUpdaterJson: false`).
Workflow przekazuje `DESK_UPDATER_SIGNING_MISSING=0` tylko wtedy, gdy `TAURI_SIGNING_PRIVATE_KEY` jest ustawiony; w przeciwnym razie przekazuje `1`, a `build.rs` domyślnie (fail-closed) ustawia `1` również dla lokalnych buildów bez tej zmiennej.
W aplikacji Opcje → Aktualizacje pokazuje wtedy stan **„Aktualizacje niedostępne”** z uczciwym powodem i linkiem do wydań GitHub — bez crasha i bez fałszywego „Masz najnowszą wersję”.
To samo dzieje się, gdy w `tauri.conf.json` nadal jest placeholder `REPLACE_WITH_TAURI_SIGNER_PUBKEY`.

### Podpisywanie systemowe (opcjonalne)

- **macOS:** bez płatnego konta Apple Developer buildy pozostają niepodpisane przez Apple (podpis ad-hoc, `signingIdentity: "-"`). Podpis i notaryzacja włączą się automatycznie dopiero po ustawieniu wszystkich 6 sekretów: `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`.
- **Windows:** podpis włącza się przy ustawionych `WINDOWS_CERTIFICATE` (base64 `.pfx`) i `WINDOWS_CERTIFICATE_PASSWORD`. Workflow importuje certyfikat tylko na czas builda i usuwa go w kroku `always()`.

## Jak działają aktualizacje (bez CLI `gh`)

1. Aplikacja używa wtyczki `tauri-plugin-updater`, a w runtime przypina endpoint wyłącznie do `https://github.com/knehrybecki/desk2/` (inne hosty lub ścieżki są odrzucane nawet przy nadpisaniu konfiguracji przez `--config`).
2. Desk sprawdza sam 15 s po starcie, potem co około 30 minut i po powrocie do okna (najwyżej raz na 10 minut). Brak sieci pomija bez słowa i próbuje znowu po 10–15 minutach. Nową wersję pokazuje dymek w prawym górnym rogu i przycisk „Aktualizuj” na dole lewego paska. Po „Później” dymek wraca dopiero przy następnej wersji, a przycisk zostaje. „Pomiń tę wersję” w oknie nowej wersji chowa oba, aż wyjdzie następna. Ręcznie: **„Sprawdź teraz”** w **Opcje → Aktualizacje**.
3. Wynik pokazuje prawdziwą nową wersję i prawdziwy opis zmian (`notes` z `latest.json`).
4. Instalacja następuje dopiero po kliknięciu użytkownika. Jeśli działają sesje agentów (również z zamkniętym/ukrytym kafelkiem — lista jest łączona z `hiddenSessions` i odświeżana z backendu przez `list_sessions`), Desk najpierw wyświetla pełną listę tych sesji i wymaga jawnego potwierdzenia.
5. Na Linuxie AppImage podmienia się sam, plikiem dla swojego procesora (`linux-x86_64` albo `linux-aarch64` w `latest.json`). Desk z pakietu `.deb` nie podmienia się sam: „Pobierz” prowadzi prosto do nowego `.deb` dla tego procesora. `Desk Dev` też się nie aktualizuje i pokazuje link do GitHub Releases.

## Aktualizacje prerelease (alpha → nowsza alpha)

GitHub automatycznie pomija wydania oznaczone jako `prerelease: true` przy przekierowaniu `/releases/latest/download/latest.json`.
Żeby wersje alpha (`2.0.0-alpha.1`) mogły aktualizować się do nowszych wersji alpha (`2.0.0-alpha.2`, `2.0.0-alpha.10`, `2.0.0-beta.1`, `2.0.0`):

1. `release.yml` uruchamia się dla tagów `v*.*.*` i `v*.*.*-*` (oraz `workflow_dispatch`), oznacza każdą wersję z `-` jako `prerelease: true` i przy ustawionym sekrecie `TAURI_SIGNING_PRIVATE_KEY` wysyła `latest.json` do **każdego** wydania (również prerelease).
2. W `update.rs` własny komparator SemVer 2.0.0 akceptuje:
   - dla buildu **prerelease**: wyższą wersję prerelease albo stabilną,
   - dla buildu **stabilnego**: wyłącznie wyższą wersję stabilną (nigdy nie przeskakuje do alpha/beta/rc).
3. Gdy uruchomiony Desk jest buildem prerelease, `plan_endpoints` / `resolve_endpoints` zawsze odpytują publiczne API `https://api.github.com/repos/knehrybecki/desk2/releases?per_page=20` (bez `gh`, bez tokena i niezależnie od cechy Cargo `voice` — `ureq` jest bezwarunkową zależnością), pomijają szkice (`draft: true`), wybierają najwyższy SemVer z załącznikiem `latest.json` pod `https://github.com/knehrybecki/desk2/releases/download/.../latest.json` i przekazują ten URL do `tauri-plugin-updater`.
4. Przy błędzie API, niepoprawnym JSON-ie albo braku podpisanego `latest.json` aplikacja **nigdy** nie wraca po cichu do `/releases/latest` — pokazuje uczciwy stan `unavailable` z powodem („Nie można sprawdzić aktualizacji prerelease…”).
5. `tauri-plugin-updater` nadal kryptograficznie weryfikuje podpis manifestu i binarki kluczem `pubkey`.
6. Alternatywnie (np. dopóki nie ma żadnego wydania stabilnego) właściciel może ręcznie odznaczyć `prerelease` dla wydania alpha na GitHubie — wtedy również zadziała bezpośrednio `/releases/latest/download/latest.json`.
