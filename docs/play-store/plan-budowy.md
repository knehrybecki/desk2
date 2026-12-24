# Plan budowy: przykład, prywatność i zgłaszanie

Stan: 24.12.2026. Właściciel przyjął makietę „Telefon: przykład, prywatność i zgłaszanie”. Części 1–3 są zbudowane na gałęzi `feat/desk2-play-ready`, zgłaszanie w wariancie A. Ścieżki bez początku są w `apps/mobile/`.

## Co zostało właścicielowi

1. **Wdrożenie serwera** ze zgłoszeniami: [push-server/README.md](../../push-server/README.md). Do tego czasu zgłoszenie kończy się błędem.
2. **Strony z polityką prywatności** pod adresami z `src/privacyPolicy.ts`, z uzupełnionymi danymi administratora.
3. **Usługa w tle:** czy zrobić punkt 1 z części „Bateria”. Zalecam tak; wymaga małej makiety powiadomienia.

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
| Usługa w tle nadal może zostać odrzucona | część „Bateria”, punkt 1, i film |

## Bateria: stałe połączenie w tle

Tylko opis, bez zmian w kodzie.

**Dziś.** Gdy powiadomienia są włączone i komputer odpowiada, usługa trzyma blokadę `WAKE_LOCK` bez przerwy (`NoticeLoop.kt`, `run`). Dzięki temu powiadomienie przychodzi od razu. Blokada puszcza przy wyłączonych powiadomieniach i po około 10 minutach bez komputera. Google uznaje za nadmierne [2 godziny na dobę](https://developer.android.com/google/play/vitals/excessive-wakelock), a Desk zbliża się do 24.

| Zmiana | Bateria | Powiadomienia | Ryzyko odrzucenia |
| --- | --- | --- | --- |
| 1. Usługa kończy się przy wyłączonych powiadomieniach, a stałe powiadomienie ma „Zatrzymaj” | bez zmian, gdy powiadomienia są włączone | bez zmian | **wyraźnie mniejsze:** użytkownik może ją zatrzymać i nie działa bez potrzeby |
| 2. Blokada tylko wtedy, gdy agent pracuje lub coś czeka; poza tym budzik co 15 minut | dużo lepiej przy bezczynnym komputerze; przy pracy ponad 2 godziny dziennie próg nadal przekroczony | w czasie pracy od razu; po ciszy pierwsze do około 15 minut później | trochę mniejsze |
| 3. Budzik zawsze, bez stałej blokady | około 8 minut na dobę przy 96 pobudkach po 5 sekund | wszystkie do około 15 minut później | trochę mniejsze |
| 4. Powiadomienia przez Google (FCM) zamiast stałego połączenia | najlepiej, bez blokady i bez usługi | zwykle od razu | **najmniejsze:** znika deklaracja usługi w tle |

Ważne ograniczenia:

- W sesjach terminala Desk czeka na zgodę **55 sekund** (`apps/desktop/src-tauri/src/hooks.rs:70`), potem pytanie zostaje w terminalu. Zmiana 3 sprawiłaby, że większość takich zgód przyjdzie za późno. Dlatego jej nie polecam.
- Budzik w uśpionym telefonie działa [najczęściej co 9 minut](https://developer.android.com/training/monitoring-device-state/doze-standby), a 15 minut to czas orientacyjny. Rzeczywiste opóźnienie trzeba zmierzyć na telefonie.
- Zmiana 4 wymaga projektu Firebase i rozbudowy serwera, dodaje Google jako odbiorcę danych i zmienia politykę prywatności.

**Czy to pomoże w przyjęciu aplikacji?** Samo zużycie baterii nie jest powodem odrzucenia. Grozi słabszą widocznością w sklepie, gdy próg przekroczy ponad 5% sesji w 28 dni. O przyjęciu decyduje raczej [zasada usług w tle](https://support.google.com/googleplay/android-developer/answer/16559646?hl=en): użytkownik musi móc ją zatrzymać, a ona ma działać tylko tak długo, jak trzeba.

**Zalecenie:** zmiana 1 przed testem zamkniętym, zmiana 2 po pomiarze na telefonie. Zmianę 4 rozważyć, jeśli Google odrzuci usługę.
