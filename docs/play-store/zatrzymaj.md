# „Zatrzymaj” w stałym powiadomieniu: plan budowy

Stan: makieta czeka na decyzję właściciela. Przed akceptacją nic nie budujemy.

## Zasady sprawdzone 24.12.2026

| Zasada | Co z niej wynika |
| --- | --- |
| Usługa ma być widoczna, dać się zatrzymać użytkownikowi i działać tylko tak długo, jak trzeba ([Google Play](https://support.google.com/googleplay/android-developer/answer/16559646?hl=en)) | „Zatrzymaj” i brak usługi przy wyłączonych powiadomieniach |
| Od Androida 13 stałe powiadomienie można odsunąć, a usługa działa dalej. Od 14 dotyczy to też `setOngoing(true)`, poza ekranem blokady i „Wyczyść wszystko” ([Android 14](https://developer.android.com/about/versions/14/behavior-changes-all)) | wyłącznik w Opcjach musi robić to samo co „Zatrzymaj” |
| Bez zgody na powiadomienia usługa działa, ale widać ją tylko na systemowej liście aktywnych aplikacji ([zgoda na powiadomienia](https://developer.android.com/develop/ui/views/notifications/notification-permission)) | przy blokadzie nie uruchamiamy usługi |
| „Zatrzymaj” na tej liście usuwa całą aplikację z pamięci bez żadnego sygnału dla niej, a budziki działają dalej ([zatrzymanie przez użytkownika](https://developer.android.com/develop/background-work/services/fgs/handle-user-stopping)) | tego nie zastąpimy, własny przycisk jest łagodniejszy |
| Dotknięcie przycisku w powiadomieniu oraz start telefonu pozwalają uruchomić usługę z tła ([ograniczenia](https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start)) | „Wznów” może działać bez otwierania aplikacji |

## Zachowanie

Jeden stan zamiast dwóch: „Zatrzymaj” wyłącza ten sam wyłącznik, który jest w Opcjach. Osobno zapisujemy tylko to, że zrobiono to z powiadomienia. Od tego zależy karta na Starcie.

Usługa działa tylko wtedy, gdy telefon jest sparowany, wyłącznik jest włączony, a Android pozwala pokazać powiadomienia (`areNotificationsEnabled` i kanał `approval_requests`).

## Zmiany

Ścieżki w `apps/mobile`, pliki Kotlin w `modules/desk-iroh/android/src/main/java/expo/modules/deskiroh`.

1. **`LinkStore.kt`**: znacznik `stoppedByUser` i metoda, która zmienia `notices` bez kasowania sparowania. Dzisiejsze `stop()` kasuje sparowanie, więc do przycisku się nie nadaje.
2. **`DeskKeepAliveService.kt`**: `ACTION_PAUSE` i `ACTION_RESUME`, przycisk „Zatrzymaj” w `buildNotification`, zwykłe powiadomienie z „Wznów”. Warunek uruchomienia w jednej funkcji `mayRun`, używanej przez `start` i `launch`. Gdy nie jest spełniony, usługa się kończy, a budzik zostaje odwołany.
3. **`NoticeLoop.kt`**: przy zatrzymaniu ostatnie pytanie z `allowed: false`, najwyżej kilka sekund. Bez niego komputer nadal uważa, że telefon pokaże powiadomienie (`remote_delivery.rs:733`), i trzyma je w kolejce. Gdy komputer nie odpowiada, telefon powie to przy następnym otwarciu aplikacji. Znika gałąź, która dziś co minutę sprawdza wyłączone powiadomienia: pętla kończy wtedy usługę.
4. **`DeskWakeReceiver.kt`**: po restarcie telefonu, aktualizacji i budziku sprawdza `mayRun`, a nie samo sparowanie.
5. **`DeskIrohModule.kt`, `modules/desk-iroh/src/index.ts`, `src/irohTransport.ts`**: odczyt stanu zatrzymania i zdarzenie dla otwartej aplikacji.
6. **`src/useBackgroundNotices.ts`, `src/desk/useApprovals.ts`**: aplikacja najpierw czyta stan z usługi, dopiero potem ją uruchamia. Inaczej zapisane w aplikacji „włączone” cofnęłoby zatrzymanie przy pierwszym otwarciu.
7. **`App.tsx`, `src/desk/MoreScreens.tsx`, `src/desk/words.ts`, ekran Start**: karta z „Wznów” i „Zostaw wyłączone”, opisy pod wyłącznikiem, „Otwórz ustawienia telefonu”. Teksty po polsku i angielsku. iPhone bez zmian.
8. **`docs/play-store/declarations.md`, `README.md`, `evidence.md`**: opis usługi i ujęcie „Zatrzymaj” w filmie dla Google.

## Testy

- Kotlin, `NoticeTest.kt` i nowy `KeepAliveRuleTest.kt`: `mayRun` dla każdego połączenia sparowania, wyłącznika i zgody; zatrzymanie zostawia sparowanie; pożegnanie idzie raz z `allowed: false`; milczący komputer nie blokuje zatrzymania.
- `src/useBackgroundNotices.test.ts`: zatrzymane z powiadomienia nie wraca po otwarciu aplikacji; „Wznów” uruchamia; wyłączone lub zablokowane nie uruchamia usługi; iPhone bez zmian.
- Test karty na Starcie i opisów w Opcjach w obu językach. `src/mobileBuild.test.ts`: nowe akcje, odbiornik nadal prywatny.
- Emulator z Androidem 13 lub nowszym: „Zatrzymaj”, „Wznów”, restart telefonu, `adb shell cmd activity stop-app`, odebranie i oddanie zgody. Po zatrzymaniu `dumpsys activity services` nie pokazuje usługi, a `dumpsys power` blokady `desk:notices`.
- Na prawdziwym telefonie: zatrzymanie przy wyłączonym ekranie i zgoda wysłana z komputera zaraz potem.

## Ryzyka

- Po odblokowaniu powiadomień w ustawieniach Androida usługa wraca dopiero po otwarciu Deska.
- Po „Zatrzymaj” na systemowej liście aplikacja może wrócić wcześniej przez restart telefonu, aktualizację lub ustawiony budzik. Zostaje to bez zmian.
- Ta zmiana nie zmniejsza zużycia baterii przy włączonych powiadomieniach. O tym jest część „Bateria” w `plan-budowy.md`.
