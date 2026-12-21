# Automatyzacje: e-mail, duet i raport repozytorium

## Kanał e-mail

W `Automatyzacje i boty` otwórz `Kanały automatyzacji`. Włącz e-mail, wpisz serwer, port, sposób szyfrowania (TLS albo wymagany STARTTLS), login i adres nadawcy. Hasło jest polem zapisu i trafia wyłącznie do systemowego pęku kluczy; plik `automation-channels.json` zawiera ustawienia i identyfikator wpisu, nie hasło. Zmiana serwera lub loginu wymaga ponownego podania hasła. Na systemie bez obsługi pęku kluczy zapis zwraca błąd, nie zapisuje sekretu w pliku.

Zapis ustawień nie wysyła wiadomości. Przycisk `Wyślij wiadomość testową` wysyła jedną wiadomość tylko na wpisany adres, po osobnym kliknięciu i zapisaniu ustawień. W każdym bocie wybierz `E-mail` i odbiorcę. Zapis bota oznacza zgodę na wysyłanie jego wyników pod ten adres. Agent nie dostaje hasła ani możliwości zmiany odbiorcy. Wyłączenie kanału, zmiana odbiorcy lub usunięcie bota podczas pracy blokuje późniejsze doręczenie. SMTP nie ponawia wysyłki automatycznie, żeby uniknąć dwóch kopii. Błąd jest widoczny w historii przebiegu.

Poświadczenie jest przekazywane klientowi SMTP przez stdin, nie przez argumenty procesu ani plik. Tymczasowy plik zawiera tylko MIME wiadomości, ma prywatne uprawnienia i jest usuwany także po błędzie. Odpowiedzi serwera nie są dopisywane do komunikatu błędu.

## Claude + Grok

W kanałach można podać klucz xAI i identyfikator modelu. Po zaznaczeniu duetu dla konkretnego bota Claude wykonuje jedną pracę z dotychczasowymi uprawnieniami, a Grok dostaje tylko treść polecenia i wynik do jednego sprawdzenia. Jest to jawna płatna operacja API. Grok nie dostaje narzędzi, dostępu do plików ani pętli samodzielnych poprawek. Wynik pokazuje oddzielnie wykonanie i recenzję. Błąd recenzji nie jest przedstawiany jako sukces; pierwotny wynik zostaje widoczny.

Puste pole modelu wyłącza konfigurację recenzenta i usuwa zapisany klucz. Stare boty nie włączają automatycznie duetu ani e-maila. Konfiguracja kanałów nie jest dostępna przez MCP; istniejące narzędzia MCP zachowują ustawienia wybrane przez człowieka i nie mogą zmienić odbiorcy, włączyć ani wyłączyć e-maila.

## Zdalny raport, nie zdalny agent

Dostępny jest wyłącznie oddzielnie zatwierdzony raport z hosta już zapisanego w Desku, ręcznie albo według harmonogramu. Wybór hosta ustawia Claude w trybie `Tylko odczyt`; właściciel podaje folder repozytorium i potwierdza odczyt. Wymagany jest wcześniej zapisany klucz hosta i dostęp bez interaktywnego pytania. Nie ma `ProxyJump`, przekierowań, wykonywania lokalnego polecenia ani ponownego używania tunelu. Błąd połączenia kończy raport, a nie uruchamia innego hosta.

Raport zawiera **nazwy zmian w indeksie Git oraz ostatnie 10 commitów**. Zmiany poza indeksem, nowe pliki poza indeksem i treść plików nie są odczytywane. Celowo nie wykonuje `git status`: odczyt statusu może uruchomić filtry repozytorium. Stałe polecenia pomijają zewnętrzne programy diff/textconv, sygnatury, hooki, fsmonitor i submoduły. Timeout i rozmiar wyjścia są ograniczone. Wyjście jest traktowane jako dane, otrzymuje je dostawca Claude w celu podsumowania; proces uruchomiony na tym komputerze nie ma narzędzi.

To nie jest pełna realizacja dowolnych botów pracujących na zdalnym serwerze. Nie uruchamiamy modelu ani poleceń wybranych przez model na serwerze. Rozszerzenie wymaga osobnego zakresu i kontroli uprawnień.

## Weryfikacja

Testy używają pamięciowego pęku kluczy, atrap transportu SMTP i xAI oraz konfiguracji hosta `.test`. Nie wysyłają e-maila, nie wykonują SSH i nie uruchamiają modeli. Pełne wyniki bramek i lista ograniczeń są w raporcie zadania. Rzeczywista dostawa SMTP, systemowy pęk kluczy, API recenzenta i połączenie z docelowym serwerem wymagają osobnego odbioru przez właściciela.
