# Desk w Google Play

Szkice do wydania aplikacji na Androida, wersja 2.0.10. Nic z tego katalogu nie jest jeszcze opublikowane.

| Plik | Co zawiera |
| --- | --- |
| [steps.md](steps.md) | instrukcja krok po kroku: test wewnętrzny, potem zamknięty |
| [listing.md](listing.md) | nazwa i opisy po polsku i angielsku, kategoria |
| [privacy-policy.pl.md](privacy-policy.pl.md), [privacy-policy.en.md](privacy-policy.en.md) | polityka prywatności |
| [declarations.md](declarations.md) | uprawnienia, bezpieczeństwo danych, dostęp dla recenzenta |
| [graphics.md](graphics.md) | lista grafik i wymiary |
| [plan-budowy.md](plan-budowy.md) | jak działają przykład, polityka i zgłaszanie; opis zużycia baterii |
| [evidence.md](evidence.md) | dowody z kodu i otwarte pytania |

## Co może zablokować przyjęcie

Test wewnętrzny można zacząć od razu plikiem 364: Google zwykle nie sprawdza go według pełnych zasad. Test zamknięty wymaga nowego pliku i tych punktów:

1. **Polityka prywatności musi być w internecie**, po polsku pod `https://hejdesk.pages.dev/prywatnosc/` i po angielsku pod `https://hejdesk.pages.dev/en/privacy/`. Tam prowadzą linki w aplikacji. Inny adres wpisuje się w `apps/mobile/src/privacyPolicy.ts`.
2. **Serwer musi przyjmować zgłoszenia odpowiedzi AI**, czyli trzeba go wdrożyć według [push-server/README.md](../../push-server/README.md).
3. **Stałe połączenie w tle.** Typ usługi tylko częściowo pasuje do opisu Google, więc potrzebny jest dobry opis i film. Użytkownik może już zatrzymać usługę z powiadomienia, a przy wyłączonych powiadomieniach ona nie działa.

`bash scripts/release-mobile.sh play` sprawdza punkty 1 i 2 na początku i bez nich nie buduje pliku.

**Zrobione w kodzie, wejdzie do następnego pliku:** przykład bez komputera dla recenzenta, linki do polityki prywatności, zgłaszanie odpowiedzi AI, „Zatrzymaj” w stałym powiadomieniu i usunięcie uprawnienia `SYSTEM_ALERT_WINDOW`. Plik 364 opisany niżej tego nie ma.

Mniej pilne: pełny ekran przy połączeniach i sprawdzenie zużycia baterii na prawdziwym telefonie. Szczegóły są w [declarations.md](declarations.md) i [plan-budowy.md](plan-budowy.md).

## Co uzupełnia właściciel

- zgoda na publikację obu stron z polityką. Nazwa administratora i e-mail nie są w repo, strona bierze je z pliku na komputerze ([site/README.md](../../site/README.md)). Tekstu nie sprawdzał prawnik,
- grafika główna, ikona 512 × 512 i co najmniej 2 zrzuty z telefonu,
- film pokazujący działanie usługi w tle,
- adres Grupy Google i adres do opinii testerów.

## Plik do wgrania

Zbudowany 24.12.2026 z czystego tagu `v2.0.10` poleceniem `bash scripts/release-mobile.sh play`. Pliku nie ma w repo.

| | |
| --- | --- |
| Nazwa | `desk-2.0.10-364.aab` |
| Pakiet i wersja | `app.desk2.mobile`, 2.0.10, versionCode 364 |
| Rozmiar | 69 077 977 bajtów (69 MB) |
| SHA-256 | `4b391680fb2cda5bb312372f222f84c31c96f5d38d6938297ed32814a39a02b5` |
| Podpis | klucz właściciela, ten sam co w APK 2.0.10; nie „Android Debug” |
| targetSdk | 36, tyle [wymaga Google Play](https://developer.android.com/google/play/requirements/target-sdk) od 31.08.2026 |
| Procesory | arm64-v8a, x86_64 |
| Biblioteki | wszystkie wyrównane do 16 KB |

Pliku nie uruchomiono na telefonie. Zrobi to test wewnętrzny.

### Wszystkie uprawnienia z gotowego pliku

Android:

- `ACCESS_NETWORK_STATE`
- `CAMERA`
- `FOREGROUND_SERVICE`
- `FOREGROUND_SERVICE_REMOTE_MESSAGING`
- `INTERNET`
- `POST_NOTIFICATIONS`
- `READ_APP_BADGE`
- `READ_EXTERNAL_STORAGE` (do API 32)
- `RECEIVE_BOOT_COMPLETED`
- `RECORD_AUDIO`
- `SYSTEM_ALERT_WINDOW` (w następnym pliku już go nie będzie)
- `USE_BIOMETRIC`
- `USE_FINGERPRINT`
- `USE_FULL_SCREEN_INTENT`
- `VIBRATE`
- `WAKE_LOCK`
- `WRITE_EXTERNAL_STORAGE` (do API 32)

Z bibliotek Google i własne:

- `com.google.android.c2dm.permission.RECEIVE` (Firebase; w tym buildzie nie jest skonfigurowany)
- `com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE`
- `app.desk2.mobile.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`

Licznik na ikonie w telefonach różnych firm (dodaje je biblioteka powiadomień):

- `com.anddoes.launcher.permission.UPDATE_COUNT`
- `com.htc.launcher.permission.READ_SETTINGS`, `com.htc.launcher.permission.UPDATE_SHORTCUT`
- `com.huawei.android.launcher.permission.CHANGE_BADGE`, `READ_SETTINGS`, `WRITE_SETTINGS`
- `com.majeur.launcher.permission.UPDATE_BADGE`
- `com.oppo.launcher.permission.READ_SETTINGS`, `WRITE_SETTINGS`
- `com.sec.android.provider.badge.permission.READ`, `WRITE`
- `com.sonyericsson.home.permission.BROADCAST_BADGE`, `com.sonymobile.home.permission.PROVIDER_INSERT_BADGE`
- `me.everything.badger.permission.BADGE_COUNT_READ`, `BADGE_COUNT_WRITE`
