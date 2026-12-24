# Desk w Google Play

Szkice do wydania aplikacji na Androida, wersja 2.0.10. Nic z tego katalogu nie jest jeszcze opublikowane.

| Plik | Co zawiera |
| --- | --- |
| [steps.md](steps.md) | instrukcja krok po kroku: test wewnętrzny, potem zamknięty |
| [listing.md](listing.md) | nazwa i opisy po polsku i angielsku, kategoria |
| [privacy-policy.pl.md](privacy-policy.pl.md), [privacy-policy.en.md](privacy-policy.en.md) | polityka prywatności |
| [declarations.md](declarations.md) | uprawnienia, bezpieczeństwo danych, dostęp dla recenzenta |
| [graphics.md](graphics.md) | lista grafik i wymiary |
| [plan-budowy.md](plan-budowy.md) | plan zmian przed testem zamkniętym i opis zużycia baterii |
| [evidence.md](evidence.md) | dowody z kodu i otwarte pytania |

## Co może zablokować przyjęcie

Test wewnętrzny można zacząć od razu: Google zwykle nie sprawdza go według pełnych zasad. Punkty 1–4 trzeba załatwić przed testem zamkniętym.

1. **Recenzent nie ma jak wejść do aplikacji.** Kod parowania jest jednorazowy i ważny 5 minut, a Google chce dostępu działającego zawsze. Zalecany jest tryb pokazowy.
2. **Brak linku do polityki prywatności w aplikacji.** Google wymaga go w sklepie i w samej aplikacji.
3. **Brak zgłaszania treści AI.** Google wymaga tej funkcji w aplikacjach z rozmową z AI.
4. **Stałe połączenie w tle.** Typ usługi tylko częściowo pasuje do opisu Google, a użytkownik może ją zatrzymać dopiero przez „Rozłącz”. Potrzebny jest też film.

Punkty 1–3 wymagają zmian w kodzie i nowego pliku `.aab`. Makieta czeka na akceptację właściciela, a plan jest w [plan-budowy.md](plan-budowy.md). Punkt 4 można najpierw spróbować obronić opisem i filmem, ale lepiej dodać możliwość zatrzymania usługi.

**Zrobione w kodzie:** niepotrzebne uprawnienie `SYSTEM_ALERT_WINDOW` jest usunięte i zniknie w następnym pliku. Pilnują tego test i skrypt wydania. Plik 364 opisany niżej jeszcze je ma.

Mniej pilne: pełny ekran przy połączeniach i zużycie baterii. Szczegóły są w [declarations.md](declarations.md).

## Co uzupełnia właściciel

- nazwa i adres administratora danych, e-mail kontaktowy i data w polityce prywatności,
- podstawa prawna, najlepiej po rozmowie z prawnikiem,
- adres opublikowanej strony z polityką,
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
