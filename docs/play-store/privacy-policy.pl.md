# Polityka prywatności aplikacji Desk na telefon

> Szkic do sprawdzenia przez właściciela i prawnika. Miejsca w nawiasach kwadratowych trzeba uzupełnić przed publikacją, a tę ramkę usunąć.

Obowiązuje od: [DATA]

Ta polityka dotyczy aplikacji Desk na Androida (`app.desk2.mobile`). Opisujemy w niej także powiadomienia na iPhonie, bo działają inaczej. Program Desk na komputerze jest osobnym produktem.

## 1. Kto odpowiada za dane

Administrator: [NAZWA ADMINISTRATORA], [ADRES]
Kontakt w sprawach prywatności: [E-MAIL KONTAKTOWY]

## 2. Najważniejsze

- Aplikacja nie wymaga konta i nie ma reklam.
- Rozmowy, pliki i obraz ekranu przechodzą między Twoim telefonem a Twoim komputerem w szyfrowanym połączeniu. Nie trafiają na nasze serwery.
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

**iPhone.** Powiadomienia mogą przechodzić przez nasz serwer i Apple. Serwer przekazuje adres telefonu nadany przez Apple, rodzaj zdarzenia i język, bez treści rozmów. Zapisuje skróty SHA-256 adresu i kluczy, liczniki oraz datę ostatniego użycia, i usuwa je po 180 dniach bez użycia. Dostawca serwera, Cloudflare, przez kilka dni przechowuje dzienniki zapytań z adresami IP. Android nie korzysta z tego serwera.

Nie sprzedajemy danych.

## 6. Podstawa i czas przechowywania

Dane przetwarzamy, żeby aplikacja działała tak, jak tego oczekujesz, a dane serwera powiadomień także po to, by chronić go przed nadużyciami. Podstawa prawna: [DO UZUPEŁNIENIA PRZEZ PRAWNIKA, np. art. 6 ust. 1 lit. b i f RODO].

Nie przechowujemy treści Twoich rozmów. Dane na telefonie i komputerze kontrolujesz sam. Dostawcy z punktu 5 stosują własne okresy przechowywania i mogą działać poza Europejskim Obszarem Gospodarczym.

## 7. Jak usunąć dane i cofnąć dostęp

1. W aplikacji wybierz Więcej → Zdalnie i telefon → Rozłącz.
2. Na komputerze w Desku otwórz Ustawienia → Zdalnie i telefon i przy tym telefonie wybierz „Odłącz”. Samo rozłączenie w telefonie nie usuwa go z listy na komputerze.
3. Wyczyść dane aplikacji w ustawieniach Androida albo ją odinstaluj.
4. Pliki wysłane na komputer usuń na komputerze.

Zgodę na aparat, mikrofon i powiadomienia cofniesz w ustawieniach telefonu. W sprawie danych, które mogą być u nas, napisz na [E-MAIL KONTAKTOWY].

## 8. Twoje prawa

Możesz poprosić o dostęp do danych, ich poprawienie, usunięcie, ograniczenie przetwarzania lub przeniesienie, a także wnieść sprzeciw. Możesz też złożyć skargę do organu nadzorczego, w Polsce do Prezesa Urzędu Ochrony Danych Osobowych.

## 9. Dzieci

Aplikacja jest przeznaczona dla osób dorosłych.

## 10. Zmiany

Nową wersję polityki opublikujemy na tej stronie z nową datą.

---

> **Po zbudowaniu.** Poniższych zdań nie ma jeszcze w polityce, bo wersja 2.0.10 nie ma tych funkcji. Wstaw je we wskazane miejsca dopiero razem z wersją, która ma tryb pokazowy i zgłaszanie, a tę część usuń. Zdania o zgłoszeniach zakładają wariant A (serwer Deska, 90 dni); przy innym wyborze trzeba je zmienić.
>
> **Do punktu 2, po zdaniu o rozmowach i plikach.** Wyjątkiem jest odpowiedź AI, którą sam zgłosisz (punkt 5).
>
> **Do punktu 3, nowy akapit.** **Przykład bez komputera.** Możesz obejrzeć aplikację na zmyślonych danych. Przykład działa tylko na telefonie: nie łączy się z siecią i nie zapisuje tego, co w nim zrobisz. Jeśli zmienisz w nim język lub motyw, ustawienie zostaje w aplikacji.
>
> **Do punktu 5, nowy akapit.** **Zgłoszenie odpowiedzi AI.** Gdy zgłosisz odpowiedź, na nasz serwer trafiają: powód, Twój opis, nazwa agenta i modelu, wersja aplikacji i system telefonu oraz treść odpowiedzi, jeśli jej nie wyłączysz. Przed wysłaniem widzisz cały tekst i bez Twojego potwierdzenia nic nie wychodzi. Zgłoszenia czytamy, żeby sprawdzić i ograniczać niewłaściwe odpowiedzi. Nie dołączamy identyfikatora telefonu. Dostawca serwera, Cloudflare, przez kilka dni przechowuje dzienniki zapytań z adresami IP.
>
> **W punkcie 5, akapit „iPhone”.** Ostatnie zdanie zmień na: Android używa tego serwera tylko do zgłoszeń odpowiedzi AI.
>
> **Do punktu 6, zamiast „Nie przechowujemy treści Twoich rozmów”.** Nie przechowujemy treści Twoich rozmów poza odpowiedziami, które sam zgłosisz. Zgłoszenia usuwamy po 90 dniach.
