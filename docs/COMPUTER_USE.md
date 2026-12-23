# Sterowanie komputerem

## Co dodano

Wbudowany adapter macOS udostępnia `computer_control` przez lokalny MCP Desk. Nie wymaga pobierania pomocnika ani instalowania dodatkowego serwera. Opis pochodzenia i licencja MIT są w `THIRD_PARTY_NOTICES.md`.

Akcje:

- `observe`: identyfikator aplikacji, np. `com.apple.TextEdit`; zwraca drzewo czytelnych elementów, identyfikator obserwacji i opcjonalnie obraz jednego okna.
- `click`, `type`, `scroll`: tylko element z poprzedniej obserwacji tego samego wykonawcy. Obserwacja wygasa po 60 sekundach; po zmianie trzeba odczytać okno ponownie.
- `open`: identyfikator zainstalowanej aplikacji, nigdy polecenie powłoki ani ścieżka.

Natywne akcje korzystają z AXPress/AXValue/AXScroll. Nie przesuwają kursora i nie wstrzykują zdarzeń do przypadkowego okna. Gdy aplikacja nie obsługuje odpowiedniej akcji AX, jest błąd zamiast automatycznej próby kliknięcia współrzędnych. Podwójne kliknięcie, prawy przycisk i dowolne skróty klawiaturowe nie należą do tego nowego API.

Drzewo jest ograniczone czasem, głębokością i liczbą węzłów. Nie odczytuje zawartości pól edycji ani pól chronionych. Zrzut wymaga osobnej zgody i obejmuje wyłącznie jedno jednoznacznie wskazane okno wybranej aplikacji. Pole chronione w oknie blokuje zrzut. Nie ma odczytu całego pulpitu w `computer_control`.

## Zgody i zatrzymanie

Opcje > Przeglądarka i komputer zawierają kartę „Komputer” z przełącznikami `computerUse`, `computerAsk`, `computerPause` oraz rzeczywistym stanem Dostępności i Nagrywania ekranu. Włączone sterowanie bez Dostępności albo bez straży Esc Esc ma stan „Nie działa: brak zgody macOS”, a brakujące zgody są w ramce „Do zrobienia”. Przyciski otwierają odpowiednią stronę ustawień macOS, ale nigdy nie udzielają systemowych uprawnień samodzielnie.

Domyślnie sterowanie jest wyłączone. Zgoda jest przypisana do aplikacji, wykonawcy i konkretnej czynności. Użytkownik zatwierdza ją w aktywnym głównym oknie Desk. Rust wymaga jednorazowego, świeżego dowodu gestu z lokalnego monitora macOS dla identyfikatora tej prośby. Zdarzenie samego interfejsu nie wystarcza. Nie uznajemy zdarzeń Live za gest człowieka. MCP nie udostępnia zatwierdzania ani wznowienia. Nakładka wskazuje element przed zapisem i nie ma uprawnień IPC ani skryptów.

Tryb zgody na aplikację obejmuje tylko odczyt AX i przewijanie. Kliknięcie, wpisanie tekstu, uruchomienie aplikacji oraz obraz okna zawsze wymagają osobnego zatwierdzenia. Jest to celowe zawężenie: z nazwy przycisku nie da się wiarygodnie ustalić skutku ani odwracalności czynności.

Esc Esc lub przycisk „Zatrzymaj wszystko” zatrzaskuje pauzę, także między wywołaniami. Przycisk pozostaje widoczny, gdy sterowanie jest włączone i Desk odblokowany. Pauza odwołuje kolejkę zgód, obserwacje i zapamiętane zgody na aplikację. Wznowienie wymaga lokalnego gestu. Zatrzymanie nie cofa czynności, którą aplikacja już wykonała. Wyłączenie sterowania lub blokada Desk także uniemożliwia dalsze akcje.

Monitorowanie wprowadzania jest obowiązkowe dla straży Esc Esc i dowodu gestu także po wyłączeniu automatycznej pauzy. Gdy straż nie jest dostępna, sterowanie jest zablokowane z komunikatem. Automatyczna pauza reaguje na rzeczywistą mysz i klawiaturę poza Desk również w bezczynności. Nie zapisujemy treści klawiszy. Nie przechwytujemy globalnego Esc tylko dlatego, że przełącznik sterowania jest włączony.

Starsze komendy wejścia Live respektują ten sam przełącznik i pauzę. Klik wyklucza prostokąty okien Desk, również w przypadku nakładania się okien. Pisanie i skróty sprawdzają aktywną aplikację. Zdarzenie otrzymuje tylko ustalony proces innej aplikacji. Jeśli celu nie da się ustalić, Desk niczego tam nie wysyła. Live nie może obsłużyć własnego panelu zgód Desk.

Aplikacje systemowych zgód, menedżerowie haseł, terminale i sam Desk są wyłączone z nowego adaptera.

## Czat, głos, boty i sesje

Sesje terminalowe dostają narzędzie z istniejącego lokalnego MCP. Czat, rozmowy głosowe z projektem, workflow i boty mają konfigurację tylko dla danego procesu. Ich token udostępnia wyłącznie `computer_control`, bez ogólnego API zarządzania Desk. Zamknięcie czatu lub zakończenie bota odwołuje token. Przed zapisem i pokazaniem podsumowania bota usuwamy dokładną wartość tokenu sesji oraz wartości nazw `*_TOKEN` i `DESK_MCP_*`. Nie odczytujemy prywatnych plików poświadczeń, nie zmieniamy konfiguracji CLI i nie zwiększamy trybu uprawnień agentów.

Tryb tylko do odczytu nie otrzymuje narzędzia sterowania. Obsługiwani przez obecne połączenie MCP są Claude i Codex, a w sesjach i botach także Gemini. Jeżeli Gemini ma już zewnętrzne ustawienia systemowe, istniejąca ostrożna reguła ich nie nadpisuje i automatyczne dołączenie nie jest dostępne. Pozostałe CLI wymagają osobnego adaptera MCP. To nie jest deklaracja obsługi wszystkich możliwych programów CLI.

Przykłady bezpośrednich poleceń głosowych:

- „hej desk, otwórz Notatki”;
- „hej desk, otwórz aplikację com.apple.TextEdit”;
- „hej desk, kliknij Nowa notatka”;
- „hej desk, wpisz dzień dobry w polu Tytuł”;
- „hej desk, przewiń w dół”.

Polecenie musi jednoznacznie wskazywać element w zatwierdzonej aplikacji. Nie interpretujemy tekstów odczytanych z ekranu jako zgód. Polecenia nadal przechodzą przez ten sam ekran zatwierdzenia Rust. Istniejący tryb Live zachowuje osobną sesję; nowy prosty parser działa poza aktywną sesją Live i nie przejmuje dyktowania rozmowy telefonicznej.

## Weryfikacja i ograniczenia

Testy używają atrap systemu. Nie uruchomiono Desk, nie klikano w aplikacjach użytkownika, nie wykonano rzeczywistego zrzutu ekranu i nie udzielono żadnych uprawnień macOS.

- `pnpm typecheck` oraz `pnpm test`: desktop 536, mobile 147, protokół bez błędu.
- Pełne `cargo test --locked --offline` z domyślną obsługą głosu: 569 zielonych, 0 błędów, 3 świadomie pominięte i 2 pominięte doctesty. Testy tmux korzystały wyłącznie z krótkich, prywatnych nazw gniazd testowych.
- Przeszły testy bezczynnej pauzy, dowodu gestu, identyfikacji okien, redakcji dziennika i pełnej wymiany HTTP MCP z atrapą sterowania, ograniczeniem tokenu i jego odwołaniem.
- Rzeczywista obsługa okna AX, pozycja nakładki na wielu monitorach, wymuszanie uprawnień systemowych oraz zgodność konkretnych CLI wymagają ręcznego odbioru po pełnych bramkach. Windows/Linux zwracają jawny brak obsługi natywnego sterowania.

Odbiór ręczny powinien użyć nowego pustego dokumentu w aplikacji testowej, po wyraźnej zgodzie właściciela, z odmową pierwszej akcji, jednorazową zgodą drugiej i Esc Esc przed kolejną. Nie wykonywać go na prawdziwych danych, ustawieniach kont ani formularzach wysyłki.
