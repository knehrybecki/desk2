# iPhone: zbuduj sam bez płatnego konta

Stan sprawdzenia dokumentacji: 20.12.2026. Płatny Apple Developer Program **nie jest wymagany** do instalacji własnej aplikacji przez Xcode na własnym iPhonie. Darmowy zespół nazywa się **Personal Team**; podpis/profil wygasa po **7 dni**, więc aplikację trzeba odświeżać. To nie jest dystrybucja w App Store ani TestFlight. [Apple opisuje limity Personal Team](https://developer.apple.com/help/account/basics/about-your-developer-account).

## 1. Przygotowanie i build

Potrzebujesz Maca, Xcode zgodnego z wersją iOS, narzędzi wiersza poleceń, CocoaPods, Node/pnpm z repo i Rust stable.
Konto Apple dodajesz samodzielnie w Xcode Settings > Accounts. Hasła, kodu 2FA i certyfikatów nie zapisuj w repo ani raporcie.

Z katalogu repo:

```sh
pnpm install --frozen-lockfile
bash apps/mobile/native/build-ios.sh
cd apps/mobile
pnpm exec expo prebuild --platform ios --no-install
cd ios
pod install
open Desk.xcworkspace
```

`build-ios.sh` przygotowuje bibliotekę Rust iroh dla iPhone'a i symulatora. Bez niej samo Expo Go nie wystarczy.
`prebuild` generuje projekt natywny z `app.json`; wygenerowane foldery i certyfikaty nie należą do commita.
Przy kolejnym generowaniu projektu ustawienia podpisu wybierasz ponownie.

## 2. Personal Team i instalacja

1. Podłącz własny iPhone kablem, potwierdź zaufanie i włącz Tryb dewelopera, gdy iOS o to poprosi.
2. W Xcode wybierz target **Desk**, Signing & Capabilities, automatyczny podpis i swój **Personal Team**.
3. Jeśli identyfikator `app.desk2.mobile` jest zajęty, użyj własnego unikalnego identyfikatora w lokalnej konfiguracji. Nie zmieniaj schematu `desk`.
4. Wybierz podłączony iPhone jako cel. W Edit Scheme > Run ustaw **Release**: ta wersja zawiera kod JS, nie potrzebuje Metro ani stale włączonego serwera deweloperskiego.
5. Uruchom Product > Run. Na iPhonie zaakceptuj profil dewelopera w Ustawienia > Ogólne > VPN i zarządzanie urządzeniem, jeżeli system tego wymaga.
6. Po uruchomieniu wygeneruj link parowania na swoim komputerze z Desk i wklej go w telefonie. Nie udostępniaj linku ani plików parowania.

Po wygaśnięciu podpisu wróć do tego samego projektu i Team w Xcode, podłącz telefon i ponownie wykonaj Run. To darmowa ścieżka podstawowa; nie wymaga dodatkowego VPN.
Nie usuwaj aplikacji przy każdym odświeżaniu: usunięcie może skasować dane i wymusić nowe parowanie.

## 3. SideStore + LocalDevVPN: odświeżanie bez komputera

**Ważne ograniczenie dostępności:** autor informuje, że LocalDevVPN został **usunięty z App Store**. Osoby, które pobrały go wcześniej, mogą pobrać go ponownie z zakupów; nowa instalacja przez samodzielny podpis VPN wymaga płatnego uprawnienia. Nie obiecujemy więc tej ścieżki nowemu użytkownikowi z wyłącznie darmowym kontem. [Informacja autora LocalDevVPN](https://github.com/jkcoxson/LocalDevVPN#download).

Jeśli masz już działający LocalDevVPN:
1. Zainstaluj aktualny SideStore zgodnie z [oficjalnym przewodnikiem](https://docs.sidestore.io/docs/installation/install), na własnym urządzeniu i koncie. Plik parowania pozostaje prywatny.
2. Włącz LocalDevVPN, otwórz SideStore i odśwież najpierw sam SideStore przez licznik pozostałych dni w My Apps.
3. Dodaj własny plik IPA aplikacji Desk. Możesz go przygotować z niesygnowanej kompilacji Release swojego kodu:
```sh
# z apps/mobile/ios, po pod install
xcodebuild -workspace Desk.xcworkspace -scheme Desk -configuration Release \
  -sdk iphoneos -derivedDataPath ../.local-ios CODE_SIGNING_ALLOWED=NO build
mkdir -p ../.local-ios/ipa/Payload
cp -R ../.local-ios/Build/Products/Release-iphoneos/Desk.app ../.local-ios/ipa/Payload/
(cd ../.local-ios/ipa && zip -qr ../Desk.ipa Payload)
```
4. W SideStore wybierz własne IPA i podpisz je swoim kontem. Nie dystrybuuj swoich certyfikatów lub danych konta.
5. Przed upływem 7 dni włącz LocalDevVPN, podłącz telefon do Wi-Fi i użyj **Refresh All** w SideStore. Automatyczne odświeżanie zależy od iOS; kontroluj termin ręcznie. Bez VPN samo odświeżenie może nie działać.

Nie masz LocalDevVPN? Zostań przy punkcie 2 (Xcode). Oficjalna dokumentacja SideStore opisuje także ograniczony wersjami wariant WireGuard, ale nie jest on zamiennikiem gwarantowanym dla każdego wydania. [Ograniczenia wariantu](https://docs.sidestore.io/docs/advanced/alternative#wireguard).

## 4. Powiadomienia i prywatność

Darmowe podpisanie Desk nie włącza APNs. Konfiguracja pozostawia `enableRemoteNotifications: false`.
Moduł zdalnego dostępu oferuje **ntfy** po jawnej zgodzie i z prywatnym tematem. Kod tego modułu jest rozwijany osobno i musi być obecny w docelowej, scalonej wersji; sam ten commit go nie zastępuje.
Otwarty Desk może odebrać zdarzenie przez aktywne połączenie. Do systemowych powiadomień w tle służy oficjalna aplikacja ntfy z subskrypcją własnego tematu.
Nie obiecujemy, że nieaktywna aplikacja Desk zawsze sama się wybudzi albo odbierze rozmowę. Telefon z cofniętym parowaniem nie otrzymuje dostępu do sesji.

## 5. Co sprawdzić przed codziennym użyciem

- Zbudować i podpisać na własnym Personal Team; sprawdzić uruchomienie Release bez Metro.
- Sparować z własnym testowym desktopem, przeczytać sesję i odpisać do właściwej rozmowy.
- Zweryfikować odmowę dostępu, cofnięte parowanie i zgodę przy zmianie komputera.
- Sprawdzić połączenie po uśpieniu, zamianie Wi-Fi na sieć komórkową i odświeżeniu podpisu.
- Sprawdzić powiadomienia ntfy z wyraźnie włączoną subskrypcją, osobno przy otwartym i zamkniętym Desk.

Nie wykonano tu rzeczywistego podpisania, logowania do konta Apple, instalacji, parowania telefonu ani prób ntfy. Instrukcja nie jest raportem testu sprzętowego.
