# Polityka prywatności aplikacji Desk na telefon

Obowiązuje od: 24 grudnia 2026

Ta polityka dotyczy aplikacji Desk na telefon (na Androidzie `app.desk2.mobile`) i zapisów do jej testów. Gdy iPhone działa inaczej niż Android, piszemy o tym osobno. Program Desk na komputerze jest osobnym produktem.

## 1. Kto odpowiada za dane

Administratorem danych jest osoba prywatna, która tworzy tę aplikację: [NAZWA ADMINISTRATORA]
Kontakt w sprawach prywatności: [E-MAIL KONTAKTOWY]

## 2. Najważniejsze

- Aplikacja nie wymaga konta i nie ma reklam.
- Rozmowy, pliki i obraz ekranu przechodzą między Twoim telefonem a Twoim komputerem w szyfrowanym połączeniu. Nie trafiają na nasze serwery. Wyjątkiem jest odpowiedź AI, którą sam zgłosisz (punkt 5).
- Agenci AI działają na Twoim komputerze. To komputer wysyła treść rozmów do usług AI, które tam wybierzesz.
- Z danych technicznych korzystają też dostawcy opisani w punkcie 5.

## 3. Do czego aplikacja ma dostęp

**Aparat.** Służy do zeskanowania kodu QR z komputera i do zrobienia zdjęcia, które chcesz wysłać agentowi. Kod QR jest odczytywany na telefonie. Obraz z aparatu przy skanowaniu nie jest zapisywany ani wysyłany.

**Mikrofon i rozpoznawanie mowy.** Działają podczas dyktowania i rozmowy na żywo, po Twoim dotknięciu. Mowę zamienia na tekst usługa rozpoznawania mowy ustawiona w Twoim telefonie, na przykład usługa Google. Może ona wysyłać dźwięk na serwery swojego dostawcy, na jego zasadach. Aplikacja dostaje od niej tekst. W rozmowie na żywo i przy sterowaniu ekranem od razu wysyła go na Twój komputer, a przy dyktowaniu wiadomości dopiero wtedy, gdy ją wyślesz. Desk nie zapisuje nagrań. Odpowiedzi agenta czyta na głos syntezator mowy z Twojego telefonu. Dostaje on tekst odpowiedzi i działa na zasadach swojego dostawcy.

**Zdjęcia i pliki.** Aplikacja widzi tylko te, które sam wybierzesz. Wysyła je na Twój komputer, gdzie są zapisywane w folderze Deska. Robocza kopia może zostać w pamięci podręcznej aplikacji na telefonie.

**Schowek.** Aplikacja czyta schowek telefonu tylko wtedy, gdy wybierzesz wysłanie go na komputer.

**Powiadomienia.** Na Androidzie telefon odbiera je bezpośrednio z Twojego komputera. W tym celu aplikacja utrzymuje połączenie w tle, także po ponownym uruchomieniu telefonu, i pokazuje stałe powiadomienie. Powiadomienia o agentach mają ogólną treść. Powiadomienie o połączeniu od agenta może zawierać jego tytuł i powód.

**Blokada telefonu.** Przed odblokowaniem komputera i przy odrzucaniu prośby z powiadomienia telefon sprawdza, że to Ty. Robi to system telefonu. Aplikacja dostaje tylko wynik, bez odcisku palca, obrazu twarzy i kodu.

**Hasło do komputera.** Jeśli odblokowujesz komputer z telefonu, hasło idzie szyfrowanym połączeniem. Aplikacja go nie zapisuje.

**Przykład bez komputera.** Możesz obejrzeć aplikację na zmyślonych danych. Przykład działa tylko na telefonie: nie łączy się z siecią i nie zapisuje tego, co w nim zrobisz. Jeśli zmienisz w nim język lub motyw, ustawienie zostaje w aplikacji.

## 4. Co jest zapisane na telefonie

- klucz, po którym komputer rozpoznaje ten telefon,
- adres sparowanego komputera, jego nazwa i dane sieciowe potrzebne do budzenia,
- do 32 ostatnich odpowiedzi botów dla każdego komputera,
- ustawienia: język, motyw i powiadomienia,
- ostatnie ogólne powiadomienia z serwera ntfy, jeśli z niego korzystasz.

Te dane są zaszyfrowane kluczem z systemowego magazynu Androida i nie wchodzą do kopii zapasowej telefonu. „Rozłącz” usuwa adres komputera i jego dane oraz kończy połączenie w tle. Klucz telefonu, odpowiedzi botów i ustawienia zostają do czasu, aż wyczyścisz dane aplikacji albo ją odinstalujesz.

## 5. Kto jeszcze dostaje dane

**Sieć iroh (operator: n0).** Pomaga telefonowi i komputerowi się znaleźć. Operator dostaje losowy identyfikator telefonu i informację, przez który serwer można się z nim połączyć, a przy połączeniu widzi adres IP. Gdy bezpośrednie połączenie nie jest możliwe, zaszyfrowane dane przechodzą przez serwer pośredniczący. Nie może on odczytać ich treści. Jeśli ustawisz na komputerze własny serwer pośredniczący, komputer korzysta z niego.

**Google ML Kit.** Ta biblioteka odczytuje kod QR na telefonie. Według Google zbiera dane do diagnostyki i statystyk: model urządzenia, wersję systemu i aplikacji, identyfikator instalacji, wydajność i błędy. Nie dostajemy tych danych.

**Usługa mowy w Twoim telefonie.** Opis jest w punkcie 3.

**Serwer ntfy.** Tylko jeśli sam go ustawisz. Aplikacja pobiera z niego ogólne powiadomienia, a jego operator widzi adres IP telefonu.

**GitHub.** Tylko w aplikacji pobranej z GitHuba, nie ze Sklepu Play. Gdy wybierzesz „Sprawdź aktualizacje”, aplikacja pyta GitHuba o najnowszą wersję, a GitHub widzi adres IP telefonu.

**Usługi AI.** Treść, którą wysyłasz agentom, Twój komputer przekazuje usługom AI skonfigurowanym w Desku. Obowiązują zasady tych usług.

**Zgłoszenie odpowiedzi AI.** Gdy zgłosisz odpowiedź, na nasz serwer trafiają: powód, Twój opis, nazwa agenta i modelu, wersja aplikacji i system telefonu oraz treść odpowiedzi, jeśli jej nie wyłączysz. Przed wysłaniem widzisz cały tekst i bez Twojego potwierdzenia nic nie wychodzi. Dołączamy tylko losowy numer zgłoszenia, żeby nie zapisać go dwa razy, bez identyfikatora telefonu. Zgłoszenia czytamy, żeby sprawdzić i ograniczać niewłaściwe odpowiedzi. Aby nikt nie zablokował zgłaszania innym, serwer liczy zgłoszenia z jednego adresu IP. Trzyma tylko skrót tego adresu, osobno od zgłoszeń, i usuwa go po końcu doby. Dostawca serwera, Cloudflare, przez kilka dni przechowuje dzienniki zapytań z adresami IP.

**iPhone.** Powiadomienia mogą przechodzić przez nasz serwer i Apple. Serwer przekazuje adres telefonu nadany przez Apple, rodzaj zdarzenia i język, bez treści rozmów. Zapisuje skróty SHA-256 adresu i kluczy, liczniki oraz datę ostatniego użycia, i usuwa je po 180 dniach bez użycia. Dostawca serwera, Cloudflare, przez kilka dni przechowuje dzienniki zapytań z adresami IP. Android używa tego serwera tylko do zgłoszeń odpowiedzi AI.

**Zapis do testów na Androidzie.** Jeśli zgłosisz się przez nasz Formularz Google, dostajemy Twój adres e-mail i wpisujemy go na listę testerów w Google Play. Używamy go tylko do testów aplikacji.

**Sklepy.** Google Play i TestFlight działają na zasadach Google i Apple. Mogą przekazywać nam raporty o awariach, statystyki instalacji i opinie, które wyślesz.

**Wiadomości do nas.** Gdy do nas napiszesz, dostajemy Twój adres e-mail i treść wiadomości. Skrzynkę prowadzi Google.

Nie sprzedajemy danych i nie używamy ich do reklam ani profilowania.

## 6. Podstawa prawna i czas przechowywania

- **Powiadomienia na iPhonie:** przesyłamy je, żeby działała funkcja, z której korzystasz (art. 6 ust. 1 lit. b RODO). Skróty i liczniki usuwamy po 180 dniach bez użycia.
- **Ochrona serwera przed nadużyciami:** nasz uzasadniony interes, czyli sprawnie działający serwer (art. 6 ust. 1 lit. f RODO). Skrót adresu IP przy zgłoszeniach usuwamy po końcu doby.
- **Zgłoszenia odpowiedzi AI:** nasz uzasadniony interes, czyli wykrywanie i ograniczanie niewłaściwych odpowiedzi (art. 6 ust. 1 lit. f RODO). Zgłoszenia usuwamy po 90 dniach.
- **Zapis do testów:** Twoja zgoda (art. 6 ust. 1 lit. a RODO). Adres usuwamy po zakończeniu testów albo wcześniej, gdy o to poprosisz.
- **Awarie, statystyki i opinie ze sklepów:** nasz uzasadniony interes, czyli naprawianie aplikacji (art. 6 ust. 1 lit. f RODO). Okres przechowywania ustalają Google i Apple.
- **Wiadomości do nas:** nasz uzasadniony interes, czyli możliwość odpowiedzi (art. 6 ust. 1 lit. f RODO). Usuwamy je, gdy sprawa jest zakończona i nie są już potrzebne.

Podanie danych jest dobrowolne. Bez nich nie zadziała tylko funkcja, której dotyczą. Nie przechowujemy treści Twoich rozmów poza odpowiedziami, które sam zgłosisz. Dane na telefonie i komputerze kontrolujesz sam.

Dostawcy z punktu 5 mogą przetwarzać dane poza Europejskim Obszarem Gospodarczym, także w USA. Cloudflare, Google i Apple opisują w swoich zasadach zabezpieczenia takiego przekazywania, na przykład standardowe klauzule umowne zatwierdzone przez Komisję Europejską.

## 7. Jak usunąć dane i cofnąć dostęp

1. W aplikacji wybierz Więcej → Zdalnie i telefon → Rozłącz.
2. Na komputerze w Desku otwórz Ustawienia → Zdalnie i telefon i przy tym telefonie wybierz „Odłącz”. Samo rozłączenie w telefonie nie usuwa go z listy na komputerze.
3. Wyczyść dane aplikacji w ustawieniach Androida albo ją odinstaluj.
4. Pliki wysłane na komputer usuń na komputerze.

Zgodę na aparat, mikrofon i powiadomienia cofniesz w ustawieniach telefonu. W sprawie danych, które mogą być u nas, napisz na [E-MAIL KONTAKTOWY].

## 8. Twoje prawa

Możesz poprosić o dostęp do danych, ich poprawienie, usunięcie, ograniczenie przetwarzania lub przeniesienie. Możesz wnieść sprzeciw wobec przetwarzania opartego na uzasadnionym interesie. Zgodę możesz cofnąć w każdej chwili, co nie zmienia oceny tego, co działo się wcześniej. Napisz na [E-MAIL KONTAKTOWY], a odpowiemy najpóźniej w ciągu miesiąca.

Zgłoszenia odpowiedzi AI i skróty na serwerze nie zawierają Twojego nazwiska ani adresu e-mail. Żeby je znaleźć, możemy poprosić o szczegóły, na przykład o datę i treść zgłoszenia.

Możesz też złożyć skargę do organu nadzorczego, w Polsce do Prezesa Urzędu Ochrony Danych Osobowych.

## 9. Dzieci

Aplikacja jest przeznaczona dla osób dorosłych.

## 10. Zmiany

Nową wersję polityki opublikujemy na tej stronie z nową datą.
