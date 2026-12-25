# Plan budowy: przykład, prywatność i zgłaszanie

Stan: 24.12.2026. Właściciel przyjął makietę „Telefon: przykład, prywatność i zgłaszanie”. Części 1–3 są zbudowane na gałęzi `feat/desk2-play-ready`, zgłaszanie w wariancie A. Ścieżki bez początku są w `apps/mobile/`.

## Co zostało właścicielowi

1. **Wdrożenie serwera** ze zgłoszeniami: [push-server/README.md](../../push-server/README.md). Do tego czasu zgłoszenie kończy się błędem.
2. **Strony z polityką prywatności** pod adresami z `src/privacyPolicy.ts`, z uzupełnionymi danymi administratora.
3. **Bateria:** próba na prawdziwym telefonie z części „Bateria”, a po niej decyzja, czy przejść na powiadomienia przez Google (FCM).

Skrypt wydania dla Google Play sprawdza punkty 1 i 2 i bez nich nie zbuduje pliku.

## 1. Tryb pokazowy

Przykład jest osobną częścią aplikacji, a nie przełącznikiem w prawdziwej. Korzysta z tych samych ekranów, ale nie z kodu, który łączy się z komputerem.

| Plik | Zmiana |
| --- | --- |
| `src/demo/data.ts` (nowy) | zmyślone projekty, sesje, rozmowy, boty i limity po polsku i angielsku |
| `src/demo/DemoShell.tsx` (nowy) | nawigacja i stan w pamięci; ekrany z `src/desk/` |
| `src/demo/DemoBar.tsx` (nowy) | pasek „Przykład · zmyślone dane” z przyciskiem „Zakończ”, nad każdym ekranem |
| `App.tsx`, `Connected` | pokazuje `DemoShell` albo `DeskMobileShell`, nigdy oba |
| `src/desk/StartScreens.tsx` | przycisk „Zobacz przykład bez komputera” tylko na pierwszym ekranie, nie przy zmianie komputera |
| `src/desk/ComputerScreens.tsx` | rysunek zamiast obrazu z komputera |
| `src/desk/words.ts` | nowe teksty w obu językach |

### Odcięcie od prawdziwych danych

- **Sparowanie.** Przykład włącza się tylko wtedy, gdy telefon nie ma komputera. Nie tworzy `IrohTransport`, nie czyta klucza telefonu i nie zna żadnego adresu. Link `desk://pair/…` otwarty w przykładzie najpierw go kończy, a potem pokazuje zwykłe pytanie o połączenie.
- **Zapisane dane.** Stan jest tylko w pamięci i znika po „Zakończ” oraz po zamknięciu aplikacji. Przykład nie importuje `pairingStore`, `desk/memory`, `botReplyStore`, `ntfyStore` ani `pushServer`. Zapisują się tylko język i motyw, bo są ustawieniami aplikacji.
- **Powiadomienia i usługa w tle.** `DeskMobileShell` nie jest wtedy uruchomiony, więc nie działają `useApprovals`, `useBackgroundNotices`, `useApplePush`, `useNtfy` ani `useLiveCall`. Przykład nie prosi o żadne zgody systemu.
- **Sieć.** Żadnego `fetch`. Zgłoszenie w przykładzie pokazuje wszystkie kroki i mówi wprost, że nic nie wysłano.
- **To, czego nie ma.** Dyktowanie, pliki, schowek, usypianie i podobne przyciski pokazują jedno zdanie: „W przykładzie to nie działa. Połącz komputer, żeby tego użyć.”

### Testy

- Przejście całego przykładu na atrapach: zero wywołań SecureStore (poza językiem i motywem), modułu natywnego, `fetch` i powiadomień.
- Test importów: nic w `src/demo/` nie sięga, także pośrednio, do plików z listy wyżej. Bez tego łatwo to zepsuć przy zwykłej zmianie ekranu.
- „Zakończ” i ponowne wejście pokazują przykład od początku.
- Z zapisanym komputerem przycisku przykładu nie ma, a link parowania kończy przykład.
- Pasek jest na każdym ekranie, a każdy tekst ma wersję polską i angielską.
- Na emulatorze: przykład w trybie samolotowym, na Androidzie i iPhonie.

## 2. Polityka prywatności

| Plik | Zmiana |
| --- | --- |
| `src/privacyPolicy.ts` (nowy) | adres strony, osobno po polsku i angielsku |
| `src/desk/StartScreens.tsx`, `src/desk/MoreScreens.tsx` | „Polityka prywatności” na ekranie parowania i na końcu Opcji |

Test sprawdza, że adres zaczyna się od `https://` i nie jest tekstem zastępczym. Skrypt wydania dla Google Play ma odmówić budowy bez prawdziwego adresu. Google [wymaga](https://support.google.com/googleplay/android-developer/answer/10144311?hl=en) strony publicznej, dostępnej w każdym kraju, i nie przyjmuje PDF.

## 3. Zgłaszanie odpowiedzi AI

Google wymaga zgłaszania „without needing to exit the app” i oczekuje, że zgłoszenia pomogą filtrować treści ([zasada](https://support.google.com/googleplay/android-developer/answer/13985936?hl=en)). Nie wskazuje, dokąd mają trafiać.

| Wariant | Spełnia zasadę | Co trzeba zrobić | Wada |
| --- | --- | --- | --- |
| **A. Serwer Deska (`push-server/`), zalecany** | tak | nowy adres `/v1/report`, wdrożenie, sposób czytania | na serwer pierwszy raz trafia treść |
| B. E-mail z telefonu | nie: otwiera inną aplikację | najmniej | ryzyko odrzucenia zostaje |
| C. Formularz innej firmy | tak | konto i umowa | nowy odbiorca danych |

**Szczegóły wariantu A.** Serwer przyjmuje tylko tekst zgłoszenia (do 6000 znaków) i jego losowy numer, z limitem 10 na minutę i 50 na dobę z jednego adresu. Zapisuje je w bazie, której już używa, i usuwa po 90 dniach. Treść nie trafia do dzienników. Właściciel czyta zgłoszenia poleceniem z hasłem trzymanym w sekretach Cloudflare. Kopia na e-mail jest możliwa później, ale [wymaga własnej domeny](https://developers.cloudflare.com/email-service/configuration/send-bindings/) w Cloudflare.

| Plik | Zmiana |
| --- | --- |
| `src/desk/reportText.ts` (nowy) | składa tekst zgłoszenia |
| `src/report.ts` (nowy) | wysyła go; przykład nie ma dostępu do tego pliku |
| `src/desk/ReportSheet.tsx` (nowy) | powód i opis, podgląd, potwierdzenie, błąd |
| `src/desk/SessionScreens.tsx` | „Zgłoś” pod skończoną odpowiedzią (`Turn`) i pod odpowiedzią udzieloną obok pracy (`QueueRow`) |
| `push-server/src/index.js` (tylko A) | adres `/v1/report`, limit i usuwanie po 90 dniach |

Zasady, których pilnują testy:

- wysłany tekst jest identyczny z podglądem, bo powstaje raz i ten sam napis idzie dalej,
- bez „Wyślij zgłoszenie” nie ma żadnego zapytania, także po zamknięciu arkusza,
- po wyłączeniu przełącznika treści odpowiedzi nie ma w zgłoszeniu,
- zgłoszenie nie zawiera nazw projektu i komputera, wiadomości użytkownika ani identyfikatora telefonu,
- odpowiedź dłuższa niż 4000 znaków jest skracana i podgląd to pokazuje,
- po błędzie wpisany tekst zostaje, a ponowna próba nie tworzy drugiego zgłoszenia,
- serwer odrzuca za duże, niepełne i zbyt częste zgłoszenia.

„Zgłoś” obejmuje sesje, rozmowy, boty, Dota i kanał zespołu, bo wszystkie używają `ChatScreen`. Widok terminala i rozmowa głosowa nie mają pojedynczych odpowiedzi. Tam zgłasza się z widoku czatu tej samej rozmowy.

## 4. Kolejność i wydanie

1. Polityka prywatności (link).
2. Przykład, razem z testem importów.
3. Zgłaszanie w aplikacji, potem serwer. Wdraża go właściciel.
4. Zdania o przykładzie i zgłaszaniu w polityce (są) i zmiana formularza danych ([declarations.md](declarations.md)).
5. Nowy `.aab` z numerem większym niż 364. Numer to liczba commitów, więc rośnie sam; skrypt sprawdza też uprawnienia.
6. Test na telefonie z pliku wgranego do testu wewnętrznego.

Najpierw musi działać serwer, dopiero potem wydanie. Inaczej każde zgłoszenie skończy się błędem.

## Ryzyka

| Ryzyko | Co z nim robimy |
| --- | --- |
| Recenzent uzna, że przykład nie pokazuje całej aplikacji | w formularzu dostępu dołączamy film z prawdziwym komputerem |
| Ktoś weźmie przykład za swoje dane | stały pasek, nazwa „Komputer pokazowy”, brak przykładu po sparowaniu |
| Zmiana ekranu podłączy przykład do prawdziwego kodu | test importów i test bez wywołań |
| W zgłoszeniu znajdzie się hasło lub kod z odpowiedzi | pełny podgląd, wyłącznik treści, usuwanie po 90 dniach |
| Fałszywe zgłoszenia zapchają serwer | limit na adres, mały rozmiar |
| Usługa w tle nadal może zostać odrzucona | „Zatrzymaj” w powiadomieniu i film; w razie odrzucenia FCM, część „Bateria” |

## Bateria: stałe połączenie w tle

**Do 2.0.11 włącznie** usługa trzymała blokadę `WAKE_LOCK` bez przerwy, czyli 24 godziny na dobę, gdy powiadomienia były włączone i komputer odpowiadał. Google uznaje za nadmierne [2 godziny na dobę](https://developer.android.com/google/play/vitals/excessive-wakelock). Samo połączenie wysyła też co 5 sekund znak życia w obie strony, więc radio nie odpoczywało. Tego odstępu nie da się wydłużyć ustawieniem biblioteki iroh.

**Od następnego wydania** są trzy zmiany (`NoticeLoop.kt`, zasady w [remote-delivery.md](../remote-delivery.md#android)):

1. Blokada trwa tylko tyle, ile wysłanie pytania i obsługa odpowiedzi, i zawsze ma limit czasu.
2. Gdy na komputerze nic się nie dzieje, telefon rozłącza się i pyta co 10 minut.
3. Do wyłączonego komputera telefon dzwoni coraz rzadziej, a bez sieci wcale.

**Pomiar w emulatorze** (25.12.2026, Android w głębokim uśpieniu Doze, ekran zgaszony, przed = wydana 2.0.11):

| Stan | Blokada na dobę, przed | Blokada na dobę, po | Ruch przed → po |
| --- | --- | --- | --- |
| Agent pracuje | 24 h | **0,6 h** | bez zmian: około 3600 pakietów na godzinę, co 5 s |
| Komputer bezczynny | 24 h | **0,23 h** (jedna wizyta w 11 minut, 6 s) | co 5 s → tylko podczas wizyty, około 6 razy na godzinę |
| Komputer wyłączony | bez przerwy w zmierzonych pierwszych 6 minutach | **około 0,5 h** | seria prób na początku, potem 2 próby po 30 s na godzinę |
| Brak sieci | 24 h | **0** | bez ruchu |

Wartości na dobę są przeliczone z prób trwających od 1 do 11 minut. Przy wyłączonym komputerze zmierzone jest pierwsze 6 minut (110 s blokady zamiast 361 s) i długość jednej próby, a reszta doby wynika z odstępów między próbami.

**Jak szybko przychodzą powiadomienia w Doze:** gdy agent pracuje, od razu, tak samo jak w 2.0.11. Z 22 prób 19 przyszło w mniej niż 0,3 s, a trzy po 2,0, 3,8 i 5,7 s, gdy komputer z emulatorem był bardzo obciążony. Na zgodę w terminalu jest 55 s. Powiadomienie, które przyszło w czasie odpoczynku, pokazało się 5 s po włączeniu ekranu.

**Czego emulator nie pokaże.** Jego procesor nigdy naprawdę nie zasypia. Nie wiadomo więc, ile procent baterii to oszczędza ani czy każdy telefon obudzi się od przychodzącego pakietu. Na wypadek, gdyby się nie obudził, są dwa zabezpieczenia: budzik kontrolny co 10 minut i okres bez snu po przespanym powiadomieniu.

**Co się pogarsza:**

- Po dłuższej ciszy pierwsze powiadomienie może przyjść około 10 minut później, chyba że wcześniej włączysz ekran. Android może opóźnić taki [budzik](https://developer.android.com/training/monitoring-device-state/doze-standby) jeszcze o 7–8 minut.
- W czasie odpoczynku Desk pokazuje telefon jako niepołączony. Jeśli agent w terminalu właśnie wtedy zacznie pracę i poprosi o zgodę, pytanie zostaje w terminalu. Dotyczy to tylko pracy, która ruszyła sama, gdy nie było Cię przy komputerze od 10 minut.
- W czasie pracy agenta połączenie zostaje otwarte, więc radio nadal pracuje co 5 sekund.

### Próba na prawdziwym telefonie (niewykonana)

Potrzebne są nowa aplikacja i nowy Desk na Macu.

1. Naładuj telefon, odłącz go i zostaw na noc ze zgaszonym ekranem. Na komputerze nic nie uruchamiaj.
2. Rano sprawdź: Ustawienia → Bateria → Desk. Zapisz procent i czas działania w tle.
3. W dzień uruchom w Desku zadanie na kilka minut, zgaś ekran telefonu i odejdź od niego. Sprawdź, po ilu sekundach od końca pracy przyszło powiadomienie. Powtórz 5 razy, także po godzinie leżenia telefonu.
4. Uruchom w terminalu agenta, który poprosi o zgodę. Masz 55 sekund na odpowiedź z telefonu.
5. Wyłącz komputer na godzinę i włącz go ponownie. Powiadomienia mają wrócić same najpóźniej po około 30 minutach albo od razu po włączeniu ekranu.

Jeśli w punkcie 3 powiadomienia przychodzą późno, ten telefon nie budzi się od pakietu i potrzebne jest FCM.

### Propozycja: powiadomienia przez Google (FCM)

Nic z tego nie jest zrobione. Decyzja należy do właściciela.

- **Co by dało:** usługa w tle, blokada i stałe połączenie znikają zupełnie: 0 h blokady zamiast 0,2–0,6 h i 0 własnych pakietów zamiast około 3600 na godzinę podczas pracy agenta. Powiadomienie budzi telefon także po dłuższej ciszy, zwykle w kilka sekund, a nie po 10–18 minutach. Znika też deklaracja usługi, która jest największym ryzykiem odrzucenia w sklepie.
- **Co musi zrobić właściciel:** założyć projekt Firebase, dodać w nim aplikację `app.desk2.mobile`, wgrać klucz konta usługi do sekretów Cloudflare i zaakceptować zmianę polityki prywatności oraz formularza danych. Google staje się odbiorcą adresu telefonu i rodzaju zdarzenia.
- **Co z `push-server/`:** obok `apple.js` dochodzi podobny moduł dla Google. Rejestracja, klucze, limity i ogólne teksty zostają te same. W aplikacji potrzebna jest biblioteka Firebase i przekazywanie adresu telefonu jak na iPhonie.
- **Ograniczenie:** telefony bez usług Google nadal potrzebują obecnej drogi.

**Zalecenie:** najpierw próba na prawdziwym telefonie. FCM rozważyć, gdy powiadomienia przychodzą za późno, zużycie nadal przeszkadza albo Google odrzuci usługę.

**Czy to pomoże w przyjęciu aplikacji?** Samo zużycie baterii nie jest powodem odrzucenia. Grozi słabszą widocznością w sklepie, gdy próg przekroczy ponad 5% sesji w 28 dni. O przyjęciu decyduje raczej [zasada usług w tle](https://support.google.com/googleplay/android-developer/answer/16559646?hl=en): użytkownik musi móc ją zatrzymać, a ona ma działać tylko tak długo, jak trzeba. „Zatrzymaj” w powiadomieniu już jest.
