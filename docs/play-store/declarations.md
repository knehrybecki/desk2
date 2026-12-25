# Odpowiedzi do formularzy Play Console (szkic)

Stan: wersja 2.0.10, zasady Google sprawdzone 24.12.2026. Nazwy pól w formularzach mogą się trochę różnić.

## 1. Uprawnienia, o które Google może zapytać

### Usługa w tle: FOREGROUND_SERVICE_REMOTE_MESSAGING

- **Po co:** odbiera ze sparowanego komputera powiadomienia od agentów i je pokazuje. Bez niej Android zatrzyma aplikację w tle i prośba o zgodę nie dojdzie.
- **Formularz:** tak, razem z linkiem do filmu.
- **Ryzyko odrzucenia: duże.** Google opisuje ten typ jako przekazywanie wiadomości tekstowych między urządzeniami. Desk robi to częściowo, ale usługa służy głównie powiadomieniom. Startuje z telefonem i działa przez cały czas, choć gdy na komputerze nic się nie dzieje, łączy się tylko co 10 minut.
- **Co już zmniejsza ryzyko (od następnego pliku, w 364 tego nie ma):** stałe powiadomienie ma „Zatrzymaj”, a przy wyłączonych powiadomieniach usługa nie działa wcale. Pewniejsza droga to powiadomienia przez Firebase, ale wymaga serwera.

Wybierz przypadek użycia: **Relay text communication to another device**. Odpowiedzi do wklejenia:

```text
What the feature does:
Desk is a companion app for the Desk program on the user's own computer. The user pairs the phone with the computer by scanning a one-time QR code. The app then relays text conversations between the phone and the computer: the user reads and writes messages in sessions that run on the computer. While agents work on the computer, the foreground service keeps this device-to-device connection open so that new messages, questions and approval requests from the computer reach the phone. When nothing happens there, it disconnects to save battery and checks again every few minutes. An ongoing notification shows the state of the connection. The user stops the service at any time with the "Stop" button in that notification, or with the "Notifications from Desk" switch in Options. It then stays stopped, also after a restart of the phone, until the user resumes it. The service does not run when notifications are turned off.

Impact if the task is deferred:
Messages from the computer arrive late. An approval request can expire before the user sees it, and the work on the computer stops.

Impact if the task is interrupted:
The phone loses the connection to the computer and the user gets no messages or approval requests until they open the app again.
```

Scenariusz filmu (około minuty, może być niepubliczny link na YouTube):

1. Komputer pokazuje kod QR, telefon go skanuje i użytkownik potwierdza połączenie.
2. Widać stałe powiadomienie o połączeniu.
3. Użytkownik wysyła wiadomość z telefonu. Pojawia się ona na komputerze.
4. Ekran telefonu gaśnie. Komputer odpowiada i telefon pokazuje powiadomienie.
5. Użytkownik dotyka „Zatrzymaj” w stałym powiadomieniu. Znika ono, a w jego miejscu jest zwykłe z „Wznów”.
6. Użytkownik otwiera Desk i na Starcie dotyka „Wznów”. Stałe powiadomienie wraca.

Nagraj to na danych przykładowych.

### Pełny ekran: USE_FULL_SCREEN_INTENT

- **Po co:** żeby połączenie głosowe od agenta mogło pokazać się na całym ekranie.
- **Formularz:** tak. Na pytanie, czy budzik lub odbieranie połączeń to główna funkcja aplikacji, odpowiedz **Nie**. Rozmowa głosowa jest dodatkiem.
- **Ryzyko: średnie.** Po odpowiedzi „Nie” Android 14 i nowsze nie włączą tego prawa same. Aplikacja jest na to gotowa: sprawdza prawo i bez niego pokazuje zwykłe powiadomienie (`DeskCallsModule.kt:61-78`).
- **Zalecenie na później:** usunąć to uprawnienie. Aplikacja sprawdza połączenia kodem, który Android zatrzymuje w tle, więc pełny ekran rzadko ma szansę się pokazać.

```text
Desk is not an alarm or calling app. An AI agent on the user's own paired computer can ask for a voice conversation, and the full-screen intent presents that request like an incoming call. The app checks canUseFullScreenIntent() and shows a regular notification when the permission is not granted. It is never used for ads.
```

### Rysowanie nad innymi aplikacjami: SYSTEM_ALERT_WINDOW

Usunięte w kodzie po 2.0.10 (`android.blockedPermissions` w `app.json`). Dodawał je szablon Expo dla menu deweloperskiego, którego wydanie nie ma. Tekst niżej przyda się tylko wtedy, gdy recenzent zapyta o plik 364:

```text
This permission comes from the framework template. The app never requests it and never draws over other apps. It is removed in the next version.
```

### Pozostałe

| Uprawnienie | Po co | Osobny formularz | Ryzyko |
| --- | --- | --- | --- |
| CAMERA | kod QR i zdjęcie dla agenta | nie | małe; opis w polityce prywatności |
| RECORD_AUDIO | dyktowanie i rozmowa na żywo | nie | małe; opis w polityce prywatności |
| POST_NOTIFICATIONS | powiadomienia, aplikacja pyta o zgodę | nie | małe |
| RECEIVE_BOOT_COMPLETED | powrót połączenia po włączeniu telefonu | nie | razem z usługą w tle |
| WAKE_LOCK | odbiór powiadomień przy zgaszonym ekranie | nie | nie blokuje przyjęcia, ale patrz „Bateria” niżej |
| READ/WRITE_EXTERNAL_STORAGE | wybór plików, tylko do Androida 12L | nie | małe |
| USE_BIOMETRIC, USE_FINGERPRINT | potwierdzenie, że to właściciel telefonu | nie | małe |

**Bateria.** Do 2.0.11 usługa nie pozwalała procesorowi zasnąć przez całą dobę. Następne wydanie trzyma blokadę tylko na czas wysłania pytania i obsługi odpowiedzi, a w emulatorze mieści się to dużo poniżej progu Google, czyli 2 godzin na dobę ([opis Google](https://developer.android.com/google/play/vitals/excessive-wakelock)). Wyjątkiem są otwarta rozmowa głosowa i telefon, który przesypia powiadomienia. Pomiary i ograniczenia są w [plan-budowy.md](plan-budowy.md#bateria-stałe-połączenie-w-tle).

Aplikacja nie prosi o lokalizację, kontakty, SMS, dziennik połączeń, stały dostęp do zdjęć, listę aplikacji, dokładne alarmy ani identyfikator reklamowy.

Pełna lista uprawnień z gotowego pliku jest w [README.md](README.md).

## 2. Bezpieczeństwo danych

Test wewnętrzny nie wymaga tego formularza. Test zamknięty wymaga.

| Pytanie | Odpowiedź |
| --- | --- |
| Czy aplikacja zbiera lub udostępnia dane? | **Tak** |
| Czy wszystkie dane są szyfrowane podczas przesyłania? | **Tak** |
| Czy użytkownik może poprosić o usunięcie danych? | **Nie**. Nie ma kont, a danych u n0 i Google nie usuniemy. |
| Czy można założyć konto w aplikacji? | **Nie** |

### Co zaznaczyć

| Rodzaj danych | Zbierane | Udostępniane | Cel | Wymagane | Dlaczego |
| --- | --- | --- | --- | --- | --- |
| Identyfikatory urządzenia lub inne | tak | tak | działanie aplikacji, statystyki | tak | losowy identyfikator w sieci n0; identyfikator instalacji w ML Kit |
| Informacje o aplikacji → Diagnostyka | tak | nie | statystyki | tak | ML Kit zbiera model telefonu, wydajność i błędy |
| Dźwięk → Nagrania głosu | tak | nie | działanie aplikacji | nie, opcjonalne | usługa mowy w telefonie może wysłać dźwięk swojemu dostawcy |
| Aktywność w aplikacji → Inne treści użytkownika | tak | nie | działanie aplikacji, bezpieczeństwo | nie, opcjonalne | zgłoszona odpowiedź AI i opis, na serwerze Deska przez 90 dni |

Przy pytaniu, czy dane są przetwarzane tylko chwilowo, odpowiedz **Nie** we wszystkich czterech. Nie znamy czasu przechowywania u dostawców, a zgłoszenia leżą 90 dni.

To ostrożna wersja. „Udostępniane” przy identyfikatorach można zmienić na „nie”, jeśli n0 okaże się usługodawcą działającym na Twoje zlecenie. Dźwięk przechodzi przez usługę systemową, a nie przez kod Deska, ale lepiej go zgłosić niż pominąć.

### Czego nie zaznaczać

Wiadomości, zdjęcia, pliki i obraz ekranu idą zaszyfrowane między telefonem a komputerem użytkownika. Google nie każe zgłaszać danych szyfrowanych na całej drodze, których nikt poza nadawcą i odbiorcą nie odczyta. Dalej do usług AI wysyła je komputer, nie aplikacja na telefon.

Formularz obejmuje tylko Androida, więc serwer powiadomień dla iPhone’a się nie liczy.

Tryb pokazowy niczego tu nie zmienia: nie wysyła danych. Dla pliku 364, który nie ma zgłaszania, pomiń wiersz „Inne treści użytkownika”.

## 3. Pozostała „Treść aplikacji”

| Deklaracja | Odpowiedź |
| --- | --- |
| Polityka prywatności | adres strony z polityką, [DO UZUPEŁNIENIA] |
| Reklamy | Nie |
| Identyfikator reklamowy | Nie |
| Dostęp do aplikacji | część lub całość wymaga dostępu; patrz punkt 4 |
| Grupa wiekowa | tylko 18 lat i więcej |
| Czy aplikacja może przyciągać dzieci? | Nie |
| Aplikacja informacyjna (news) | Nie |
| Aplikacja rządowa | Nie |
| Funkcje finansowe | brak |
| Funkcje zdrowotne | brak |

### Ocena treści

Kategoria: narzędzie, produktywność lub inne. Odpowiedz **Nie** na pytania o przemoc, seks, wulgaryzmy, narkotyki, hazard, zakupy cyfrowe i udostępnianie lokalizacji. Na pytanie o kontakt między użytkownikami też **Nie**: rozmowa toczy się z agentami na własnym komputerze. Jeśli pojawi się pytanie o treści tworzone przez AI, odpowiedz **Tak**.

## 4. Dostęp dla recenzenta

Google wymaga dostępu, który działa zawsze, wielokrotnie i z każdego miejsca, a kod parowania Deska jest jednorazowy i ważny 5 minut. Dlatego aplikacja ma tryb pokazowy: przycisk na ekranie łączenia otwiera przykładowe sesje, zgody i boty bez komputera. Plik 364 jeszcze go nie ma, więc do testu zamkniętego wgraj nowszy.

Nigdy nie podawaj recenzentowi kodu do własnego komputera.

Tekst dla recenzenta:

```text
Desk is a companion app for the Desk program on the user's own computer. There are no accounts, user names or passwords. Normally the user pairs the phone by scanning a one-time QR code shown on their computer.

To review the app without a computer:
1. Open the app.
2. On the first screen tap "Try the demo without a computer".
3. The app opens sample projects, sessions, an approval request, bots, account limits and the screen of the computer. The data is made up and nothing leaves the phone. Functions that need a computer say so when tapped.
4. To see how AI answers are reported, open the session "Rain chart" and tap "Report" under the answer. In the demo nothing is sent.
5. "Exit" in the bar at the top ends the demo.

Video of the app paired with a real computer: [LINK]
```

## 5. Zasada o treściach tworzonych przez AI

Google wymaga, żeby aplikacja z rozmową z AI miała w środku zgłaszanie obraźliwych treści, bez wychodzenia z niej. Desk 2.0.10 (plik 364) tego nie ma, następna wersja ma.

Dosłownie: aplikacje „must contain in-app user reporting or flagging features that allow users to report or flag offensive content to developers without needing to exit the app”. Otwarcie poczty wyprowadza z aplikacji, więc nie wystarczy. Google nie narzuca, dokąd trafia zgłoszenie.

Tak to działa: „Zgłoś” pod każdą odpowiedzią, podgląd całego tekstu i wysłanie na serwer Deska. Szczegóły są w [plan-budowy.md](plan-budowy.md#3-zgłaszanie-odpowiedzi-ai).

## Źródła

- [Usługi w tle i pełny ekran](https://support.google.com/googleplay/android-developer/answer/13392821?hl=en) oraz [zasady dla usług w tle](https://support.google.com/googleplay/android-developer/answer/16559646?hl=en)
- [Bezpieczeństwo danych](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en)
- [Treść aplikacji i polityka prywatności](https://support.google.com/googleplay/android-developer/answer/9859455?hl=en)
- [Dostęp dla recenzenta](https://support.google.com/googleplay/android-developer/answer/15748846?hl=en)
- [Treści tworzone przez AI](https://support.google.com/googleplay/android-developer/answer/13985936?hl=en) i [ich zakres](https://support.google.com/googleplay/android-developer/answer/14094294?hl=en)
