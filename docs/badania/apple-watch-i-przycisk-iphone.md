# Apple Watch i Przycisk czynności na iPhonie

## Odpowiedź z zegarka

Włącz powiadomienia Deska na iPhonie. W aplikacji Watch wybierz **Mój zegarek → Powiadomienia** i włącz [klonowanie powiadomień Deska](https://support.apple.com/pl-pl/108369). Załóż i odblokuj zegarek, a iPhone’a zablokuj. Gdy agent skończy pracę w czacie albo odpowie bot, rozwiń powiadomienie, wybierz **Odpowiedz**, podyktuj tekst i wybierz **Wyślij**. Działa też wpisywanie tekstu na iPhonie. Zegarek korzysta z systemowej akcji tekstowej iOS, bez osobnej aplikacji.

Potrzebne są nowe wersje serwera powiadomień, Deska na komputerze i aplikacji iOS. Wdróż serwer jako pierwszy. Powiadomienia wysłane własnym kluczem Apple, ze starszych wersji, z terminala oraz prośby o zgodę pozostają bez akcji tekstowej.

Serwer przekazuje Apple [znacznik komputera](telefon-kilka-komputerow-etap3.md) i losowy identyfikator zdarzenia. Tekst wraca z iPhone’a szyfrowanym połączeniem do tego komputera. Tylko on przypisuje identyfikator do rozmowy. Odpowiedź jest jednorazowa i ważna do 30 minut od zdarzenia. Zastąpienie wpisu w skrzynce unieważnia stary identyfikator. Tekst „tak” jest zwykłą wiadomością. Zgody rozpatruje się osobno w Desku.

Jeśli iOS uruchomi Desk w tle przy zablokowanym pęku kluczy, otwórz Desk po odblokowaniu. Odpowiedź czeka w pamięci procesu. Po zakończeniu procesu przez iOS albo przy braku potwierdzenia sprawdź rozmowę przed ponownym wysłaniem.

## Dyktowanie przyciskiem

1. Uruchom nową wersję Deska, sparuj komputer i wybierz go na iPhonie.
2. W aplikacji **Skróty** utwórz skrót z czynnością **Desk → Dyktuj do agenta**. Zapisz go i uruchom raz, aby nadać uprawnienia do mikrofonu i rozpoznawania mowy.
3. Otwórz **Ustawienia → [Przycisk czynności](https://support.apple.com/pl-pl/guide/iphone/iphe89d61d66/ios) → Skrót**. Wybierz zapisany skrót. Przytrzymaj przycisk, odblokuj telefon, jeśli poprosi, i zacznij mówić, gdy pojawi się wskaźnik dyktowania.

Skrót dopisuje tekst do szkicu w otwartym czacie. Poza czatem, w terminalu, przy oczekującej zgodzie i w widoku tylko do odczytu otwiera nową rozmowę na wybranym komputerze. Sprawdź adresata i treść, potem stuknij **Wyślij**. Wewnętrzny link `desk://dictate` przychodzi z AppIntent. Wklejenie adresu w przeglądarce nie uruchamia mikrofonu.

## Próba na urządzeniach

- Sparuj dwa komputery z sesjami o takiej samej nazwie. Na iPhonie wybierz A. Wyślij z zegarka odpowiedź na powiadomienie B. Sprawdź, że trafiła raz do właściwej rozmowy na B, a wybór i szkic na A zostały. Powtórz z dwiema rozmowami na B.
- Powtórz z aplikacją w tle, po jej uruchomieniu od zera oraz na iPhonie z otwartym Deskiem. Sprawdź też ekran blokady, wygasłe powiadomienie, brak sieci i odłączenie B przed odpowiedzią. Żaden błąd nie może przekierować tekstu do A.
- Wywołaj prośbę o zgodę i dzwonek. Sprawdź brak przycisku odpowiedzi tekstowej. Podyktuj „tak” w innym powiadomieniu i potwierdź, że zgoda nadal czeka.
- Uruchom skrót przy zamkniętym Desku, w otwartej rozmowie ze szkicem, podczas nagrywania i w trakcie połączenia. Sprawdź brak drugiego nagrania, automatycznej wysyłki i powtórki po zmianie komputera. Odmów dostępu do mikrofonu i sprawdź komunikat.
