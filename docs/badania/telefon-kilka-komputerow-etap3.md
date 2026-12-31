# Kilka komputerów w telefonie: etap 3, powiadomienia i dzwonienie

Stan: 31.12.2026, gałąź `wf/telefon/kilka-komputerow` (po scaleniu `main` 2.0.26, `10a07d79`). Kod aplikacji mobilnej i serwera powiadomień jest domknięty (w tym Rozmowy głosowe, nazwy komputerów na ekranie powiadomień, ekranie komputera i w trakcie połączenia oraz osobne `controls` na wybranym komputerze). Kotlin, Swift i Rust nie były kompilowane w tej podsesji; serwer powiadomień nie jest wdrożony. Plan całości: [telefon-kilka-komputerow.md](telefon-kilka-komputerow.md).

## Jak to działa

| | Android | iPhone |
| --- | --- | --- |
| Skąd powiadomienie | jedna usługa pyta każdy komputer (`DeskKeepAliveService.kt`) | komputer → serwer Deska → Apple |
| Skąd wiadomo, który to komputer | usługa wie, kogo zapytała | serwer dokłada losowy znacznik, który telefon nadał temu komputerowi |
| Nazwa w tytule | dopisuje usługa | dopisuje rozszerzenie `DeskNotices` w telefonie (`native/notices`) |
| Dotknięcie | link z komputerem i rodzajem (`&pc=…&kind=…`) | znacznik i rodzaj |
| Dzwonienie | pełny ekran z nazwą; „Odrzuć” idzie wprost do dzwoniącego komputera | zwykłe powiadomienie z nazwą, jak dotąd bez pełnego ekranu |

Przy jednym komputerze tytułem zostaje „Desk”.

### Dokąd idzie zgoda

- **Android** nie ma zgody w samym powiadomieniu. Dotknięcie otwiera prośbę, a odpowiedź idzie połączeniem komputera, który pytał.
- **iPhone** ma „Odrzuć” tylko w powiadomieniach, które robi sama aplikacja. Niosą identyfikator komputera, a ten sprawdza się przed wszystkim innym. Gdy na ekranie jest inny komputer, „Odrzuć” niczego nie wysyła, tylko otwiera prośbę.
- **Dzwonek** ma nazwę `<komputer>/<dzwonek>`. Ten sam numer dzwonka na dwóch komputerach to dwa różne dzwonki.
- **Po rozłączeniu komputera** Android zdejmuje jego powiadomienia i kończy połączenie. Na iPhonie serwer odrzuca jego klucz, a stare powiadomienie nie prowadzi donikąd. Gdy serwer nie odpowiada, telefon ponawia odwołanie.

### Jedno łącze i jeden budzik (Android)

Każdy komputer ma własną pętlę, ale wspólne są: gniazdo sieciowe (Rust, `SOCKETS`), blokada uśpienia i budzik (`Together.kt`). Budzik ustawia się na najbliższy termin i zabiera wszystkich, którzy mieli przyjść w ciągu najbliższych 5 minut. W symulacji pięciu komputerów wyszło 145 budzików na dobę, tyle co przy jednym.

### Co jeszcze jest spięte z wybranym komputerem

- **Rozmowy głosowe** (przełącznik „Rozmowy / Rozmowy głosowe” z 2.0.25): pokazują listę z wybranego komputera (na górze stoi pasek wyboru komputera), po otwarciu podają nazwę komputera pod tytułem, a potwierdzenie usunięcia nazywa komputer i wysyła `deleteTalk` wyłącznie do niego.
- **Skrzynka powiadomień (`InboxScreen`)**: pokazuje nazwę wybranego komputera w nagłówku oraz nad każdą kartą czekającą na zgodę (`FromLine`), więc przyciski „Zezwól / Odrzuć” zawsze mówią, którego komputera dotyczą.
- **Ekran komputera i sterowanie (`ComputerScreen`, `RemoteScreen`)**: pokazują nazwę wybranego komputera (także zmienioną w telefonie) i sprawdzają jego własne `seesScreen` oraz `controls` (komputer bez `controls`, np. starszy Windows/Linux lub Wayland, nie pobiera klatek i nie wysyła sterowania, nie blokując Maca). Po scaleniu równoległej gałęzi `wf/telefon/ekran-win-linux` sterowanie Windowsem i Linuksem zadziała z telefonu bez dodatkowych zmian w aplikacji.
- **Trwające połączenie (`CallScreen`)**: nazwa komputera zostaje w nagłówku także po odebraniu połączenia od agenta lub bota (`<kto> · <komputer>`).

## Do skompilowania i uruchomienia

Od `e4477071` kod Rusta w `apps/mobile/native/desk-iroh/src/lib.rs` się nie zmienił (przeszedł wcześniej 8 testów). Przy budowaniu aplikacji na telefony trzeba zbudować natywne biblioteki Rusta oraz kod Kotlina i Swifta:

```sh
# 1. Android (Rust + Kotlin + testy natywne)
pnpm -C apps/mobile exec expo prebuild --platform android --no-install
cd apps/mobile/android
./gradlew :desk-iroh:testDebugUnitTest :desk-calls:compileDebugKotlin -PreactNativeArchitectures=arm64-v8a
./gradlew :desk-iroh:connectedDebugAndroidTest -PreactNativeArchitectures=x86_64   # emulator, magazyn z poprzedniej wersji
```

1. **Rust (`apps/mobile/native/desk-iroh`):** zbudować przed wydaniem (`native/build-android.sh`, `native/build-ios.sh`), zweryfikować `cargo test` w CI lub sesji Kierownika.
2. **Android (Kotlin):** nowe testy to `TogetherTest` (budzik, blokada, dzwonki, te same numery z dwóch komputerów) i `KeepAliveTest.theOnlyComputerOfAnOlderApp…` (zapis starszej aplikacji). Potem `scripts/dev-phone.sh`.
3. **iPhone (Swift):** `native/build-ios.sh`, `expo prebuild --platform ios`, `pod install`, archiwum. Projekt ma nowy cel `DeskNotices` (`app.desk2.mobile.notices`) i grupę `group.app.desk2.mobile`. Wygenerowanie projektu sprawdzone, kompilacja nie. `-allowProvisioningUpdates` powinno samo założyć identyfikator i grupę na koncie Apple. Jeśli odmówi, trzeba je dodać w Apple Developer.
4. **Podpis darmowym kontem i SideStore:** rozszerzenie to dodatkowy identyfikator w limicie Apple. Bez grupy nazwy się nie pokażą, reszta działa.

## Wdrożenie: kolejność

**Serwer przed aplikacją na iPhone'a.** Wymaga zgody właściciela. Kroki i powrót: `push-server/README.md`. Android nie używa serwera.

| Telefon | Serwer | Co jest |
| --- | --- | --- |
| stary | nowy | jak dotąd, sprawdzone testem |
| nowy | stary | powiadomienia z komputera wybranego na ekranie, pozostałe czekają; telefon sam odkryje nowy serwer |
| nowy | nowy | wszystkie komputery |
| starszy Desk na komputerze | każdy | bez zmian, wysyła to samo co zawsze |

**Desk z własnym kluczem Apple** omija serwer, więc jego powiadomienia nie mają nazwy i otwierają Start. Naprawa wymaga nowego Deska (etap 4). Przed próbą warto sprawdzić, czy Mac właściciela nie ma takiego klucza: Zdalnie i telefon → Powiadomienia na telefon → Zaawansowane.

## Prywatność

| Kto | Dziś | Po zmianie |
| --- | --- | --- |
| Serwer Deska | adres telefonu, rodzaj, język; zapisuje skróty adresu i klucza | to samo, do tego skrót klucza i losowy znacznik na komputer. Widzi, ile komputerów ma telefon |
| Apple | adres telefonu, ogólny tekst | to samo, do tego znacznik i rodzaj zdarzenia, który i tak wynika z tekstu |
| Google | nic | nic |

Nazwa komputera zostaje w telefonie. Serwer jej nie przyjmie, bo znacznik to dokładnie 16 znaków szesnastkowych. Widać ją za to na zablokowanym ekranie, tak jak w przyjętej makiecie.

**Polityka prywatności wymaga małej zmiany przed wydaniem na iPhone'a.** Nie zmieniłem jej, bo publikuje ją właściciel. Propozycja do akapitu „iPhone” (i to samo po angielsku):

> Gdy telefon jest połączony z kilkoma komputerami, serwer zapisuje też losowy znacznik każdego z nich i przekazuje go Apple razem z powiadomieniem. Nazwę komputera dopisuje sam telefon i nie wysyła jej nigdzie.

## Bateria i dane w tle (Android)

To **rachunek** z pomiarów w emulatorze dla jednego komputera (`docs/play-store/plan-budowy.md`), nie pomiar. Wspólny budzik łączy wizyty bezczynnych i wyłączonych komputerów. Pracujących nie łączy, bo każdy odpowiada, kiedy ma co powiedzieć.

| Komputery | Blokada na dobę | Pakiety na godzinę | Dane na dobę |
| --- | --- | --- | --- |
| 1, bezczynny | 0,23 h | tylko podczas wizyt | 1,5–3 MB |
| 1, agent pracuje całą dobę | 0,6 h | 3600 | 7–9 MB |
| 3: jeden pracuje, dwa bezczynne | około 0,8 h | 3600 | 10–15 MB |
| 5: jeden pracuje, dwa bezczynne, dwa wyłączone | około 1,3 h pierwszej doby, potem około 0,9 h (z osobnymi budzikami byłoby 2,1 h) | 3600 | 10–15 MB |
| 5, wszystkie pracują całą dobę | **3,0 h, ponad próg Google 2 h** | 18 000 | 35–45 MB |

- Dane zakładają 80–100 bajtów na pakiet i 10–20 KB na nawiązanie połączenia. Tych liczb nikt nie mierzył.
- Próg 2 h przekraczają cztery komputery, na których agenci pracują bez przerwy całą dobę. Realnie pomaga dopiero FCM, a to decyzja właściciela.
- iPhone w tle nie ma połączenia, więc nie płaci nic.
- Przy otwartej aplikacji każdy dodatkowy komputer to pięć małych pytań co 15 s.

### Pomiar na telefonie

```sh
node scripts/phone-battery.mjs start "3 komputery"   # potem odłącz telefon i zgaś ekran na co najmniej 2 godziny
node scripts/phone-battery.mjs stop "3 komputery"
node scripts/phone-battery.mjs table
```

`start` zeruje statystyki baterii telefonu. Odczyt sprawdziłem na próbce w formacie Androida, nie na telefonie. Do zmierzenia: jeden bezczynny, trzy (jeden pracuje), pięć (dwa wyłączone). Skrypt podaje blokadę, budziki, dane, pakiety i spadek baterii.

## Próba na telefonie właściciela

Potrzebne: Android, Mac i Windows z Deskiem, sparowane w tej kolejności. Około 10 minut.

1. Zaktualizuj aplikację. Mac ma zostać połączony **bez nowego kodu**. Dodaj Windowsa kodem.
2. Zgaś ekran. Na Windowsie poproś agenta o coś, co wymaga zgody. Powiadomienie ma tytuł „Windows…”, a dotknięcie pokazuje tę prośbę. Odrzuć ją i sprawdź na Windowsie.
3. To samo na obu naraz: dwa powiadomienia, każde ze swoją nazwą, żadne nie znika przez drugie.
4. Niech agent z Windowsa zadzwoni, gdy na telefonie wybrany jest Mac: najpierw „Odrzuć”, potem drugi raz „Odbierz”. Rozmowa ma być z Windowsem, a w nagłówku w trakcie połączenia ma stać nazwa Windowsa.
5. Napisz pół zdania w rozmowie na Macu, przełącz na Windowsa i z powrotem. Tekst ma zostać.
6. Otwórz zakładkę Rozmowy → „Rozmowy głosowe” na Macu i na Windowsie: na górze stoi nazwa wybranego komputera, otwarcie pokazuje nazwę pod tytułem, a usunięcie rozmowy na jednym komputerze nazywa ten komputer w potwierdzeniu i nie usuwa nic z drugiego.
7. Otwórz Więcej → ekran komputera i „Steruj ekranem” na Macu, a potem na Windowsie: ekran pokazuje nazwę wybranego komputera (również zmienioną w telefonie) i jego własne `controls` (bez sterowania na komputerze, który go nie obsługuje).
8. Przejdź z Wi-Fi na sieć komórkową i powtórz krok 2.
9. Rozłącz Windowsa. Jego powiadomienia znikają, nowe nie przychodzą, Mac działa.

iPhone, po wdrożeniu serwera: kroki 1, 2 i 7 oraz dzwonienie jako zwykłe powiadomienie z nazwą. Do sprawdzenia: czy nazwa jest też na telefonie świeżo po restarcie, przed pierwszym odblokowaniem (wtedy może stać „Desk”).

## Znane granice

- Dzwoni kilka komputerów naraz: odebranie jednego ucisza pozostałe w telefonie, a po nich zostaje nieodebrane połączenie.
- Gdy na iPhonie jest otwarta aplikacja, dzwonek innego komputera pokazuje się w „Czeka na Ciebie” po najwyżej 15 s. Powiadomienie przez serwer przychodzi od razu.
