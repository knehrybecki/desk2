# Krok po kroku w Play Console

Źródła: [testy](https://support.google.com/googleplay/android-developer/answer/9845334?hl=en), [wymóg 12 testerów](https://support.google.com/googleplay/android-developer/answer/14151465?hl=en). Nazwy w menu mogą się trochę różnić.

## Część 1. Test wewnętrzny na Twoim Gmailu

Do tego testu nie trzeba opisu, grafik ani formularza „Bezpieczeństwo danych”.

1. W Play Console wybierz **Utwórz aplikację**: nazwa z [listing.md](listing.md), język polski, aplikacja, bezpłatna.
2. Wejdź w **Testowanie i publikowanie → Testowanie → Test wewnętrzny**.
3. W zakładce **Testerzy** utwórz listę e-mail, wpisz swój adres Gmail, zapisz i zaznacz tę listę.
4. Wybierz **Utwórz nową wersję**. Przy pytaniu o podpis zostaw klucz tworzony przez Google.
5. Wgraj plik `.aab`. Po pierwszym wgraniu nazwy pakietu `app.desk2.mobile` nie da się już zmienić.
6. W opisie zmian wpisz na przykład „Pierwsza wersja testowa”. Wybierz **Dalej**, a potem opublikuj wersję.
7. Skopiuj link z zakładki **Testerzy** i otwórz go na telefonie zalogowanym na ten sam Gmail. Dołącz do testu i zainstaluj aplikację.

Przed instalacją odinstaluj Deska pobranego z GitHuba. Wersja ze sklepu ma inny podpis, więc Android nie zainstaluje jej na wierzch. Potem sparuj telefon od nowa.

Sprawdź: parowanie kodem QR, wysłanie wiadomości, zgodę, powiadomienie przy zgaszonym ekranie i ekran komputera.

## Część 2. Test zamknięty przez Grupę Google

Tę część Google sprawdza. Najpierw załatw punkty z listy „Co może zablokować przyjęcie” w [README.md](README.md).

1. Na groups.google.com utwórz grupę, na przykład `nazwa@googlegroups.com`. Ustaw, kto może dołączać, i ukryj listę członków przed innymi.
2. W Play Console uzupełnij wpis w sklepie: [listing.md](listing.md) i [graphics.md](graphics.md).
3. Opublikuj politykę prywatności na zwykłej stronie, bez logowania i nie jako PDF. Wklej jej adres w **Treść aplikacji**.
4. Wypełnij resztę **Treści aplikacji** według [declarations.md](declarations.md).
5. Wejdź w **Testowanie i publikowanie → Testowanie → Test zamknięty → Zarządzaj ścieżką**. Wybierz kraje.
6. W zakładce **Testerzy** wybierz **Grupy Google** i wpisz adres grupy. Dodaj adres do opinii.
7. Utwórz wersję z nowym plikiem `.aab`. Plik 364 z testu wewnętrznego się nie nadaje: nie ma przykładu dla recenzenta ani zgłaszania odpowiedzi AI.
8. Wyślij do sprawdzenia. Link dla testerów pojawi się dopiero po opublikowaniu.
9. Testerzy najpierw dołączają do grupy, potem otwierają link i wybierają udział w teście.

Uwaga: kto bierze udział w teście wewnętrznym, nie dostanie wersji z testu zamkniętego. Musi najpierw wyjść z wewnętrznego. Dotyczy to też Ciebie.

## Część 3. Zanim aplikacja będzie publiczna

Jeśli Twoje konto jest **osobiste i założone po 13.11.2023**, Google wymaga testu zamkniętego z co najmniej 12 osobami, które są zapisane bez przerwy przez ostatnie 14 dni. Dopiero wtedy możesz poprosić o dostęp do wersji produkcyjnej. Zaproś kilka osób więcej na zapas. Konta firmowe nie mają tego wymogu.

## Następne wersje

Każdy kolejny plik musi mieć większy numer (versionCode). Skrypt bierze liczbę commitów, więc zwykle wystarczy zbudować plik z nowszego kodu.

Do testu wewnętrznego kolejne wersje może wysyłać `bash scripts/release-mobile.sh play-upload`, gdy raz założysz [konto usługi Google](../RELEASE.md#konto-usługi-google-raz-robi-właściciel). Test zamknięty dalej robisz w Play Console.
