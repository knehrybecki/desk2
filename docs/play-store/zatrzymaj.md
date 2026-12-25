# „Zatrzymaj” w stałym powiadomieniu

Stan: makieta przyjęta 24.12.2026, zbudowane na `feat/desk2-play-ready`.

## Zasady sprawdzone 24.12.2026

| Zasada | Co z niej wynika |
| --- | --- |
| Usługa ma być widoczna, dać się zatrzymać użytkownikowi i działać tylko tak długo, jak trzeba ([Google Play](https://support.google.com/googleplay/android-developer/answer/16559646?hl=en)) | „Zatrzymaj” i brak usługi przy wyłączonych powiadomieniach |
| Od Androida 13 stałe powiadomienie można odsunąć, a usługa działa dalej. Od 14 dotyczy to też `setOngoing(true)`, poza ekranem blokady i „Wyczyść wszystko” ([Android 14](https://developer.android.com/about/versions/14/behavior-changes-all)) | wyłącznik w Opcjach też kończy usługę |
| Bez zgody na powiadomienia usługa działa, ale widać ją tylko na systemowej liście aktywnych aplikacji ([zgoda na powiadomienia](https://developer.android.com/develop/ui/views/notifications/notification-permission)) | przy blokadzie nie uruchamiamy usługi |
| „Zatrzymaj” na tej liście usuwa całą aplikację z pamięci bez żadnego sygnału dla niej, a budziki działają dalej ([zatrzymanie przez użytkownika](https://developer.android.com/develop/background-work/services/fgs/handle-user-stopping)) | tego nie zastąpimy, własny przycisk jest łagodniejszy |
| Dotknięcie przycisku w powiadomieniu oraz start telefonu pozwalają uruchomić usługę z tła ([ograniczenia](https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start)) | „Wznów” działa bez otwierania aplikacji |

## Jak to działa

- **Jedna zasada** (`mayRun` w `LinkStore.kt`): telefon jest sparowany, wyłącznik włączony, nikt nie dotknął „Zatrzymaj”, a Android pozwala pokazać powiadomienia. Pyta o nią aplikacja, start telefonu, aktualizacja, budzik i sama usługa.
- **„Zatrzymaj”** zapisuje osobny znacznik i nie rusza wyłącznika ani sparowania. Aplikacja nie może go cofnąć samym otwarciem, tylko przez „Wznów”, wyłącznik w Opcjach albo „Zostaw wyłączone”.
- **Pożegnanie:** powiadomienie znika od razu, a usługa mówi komputerowi, że telefon nic już nie pokaże. Ma na to najwyżej 15 sekund. Gdy komputer milczy, usłyszy to przy następnym otwarciu aplikacji.
- **Otwarta aplikacja** czyta stan po każdym powrocie i po zamknięciu panelu powiadomień (`src/useStoppedNotices.ts`).

## Testy

- `NoticeTest.kt`: zasada dla każdego połączenia warunków i koniec pożegnania.
- `src/useStoppedNotices.test.ts`, `src/useBackgroundNotices.test.ts`, `src/desk/stopped.test.tsx`, `src/shell.test.tsx`: stan w aplikacji, karta, Opcje, zapisany wybór.
- `KeepAliveTest.kt` na emulatorze lub telefonie, z prawdziwą usługą i milczącym komputerem: „Zatrzymaj”, otwarcie aplikacji, sygnał startu telefonu, „Wznów”, wyłącznik. Zablokowane powiadomienia sprawdza osobne uruchomienie po `pm revoke`, opisane przy teście.

## Ograniczenia

- Po odblokowaniu powiadomień w ustawieniach Androida usługa wraca dopiero po otwarciu Deska.
- Po „Zatrzymaj” na systemowej liście aplikacja może wrócić wcześniej przez restart telefonu, aktualizację lub ustawiony budzik.
- „Zatrzymaj” nie zmienia zużycia baterii przy włączonych powiadomieniach. To załatwia osobna zmiana, opisana w części „Bateria” w `plan-budowy.md`.
