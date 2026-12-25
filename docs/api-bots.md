# Boty przez API i widoczne czaty

Stan: lokalne bramki offline przeszły na macOS. Nadal potrzebna jest recenzja przed wydaniem; nie uruchamialiśmy aplikacji ani prawdziwych usług.

## Profile i klucze

Konta i limity → Boty API i czaty. Profil określa dostawcę, dokładny model, konto klucza, stawki i miesięczny budżet. Nie ma wymyślonych identyfikatorów modeli ani cen. Profile są świadomą zgodą na przesłanie polecenia, pamięci bota i przekazań workflow do wybranego dostawcy. Nie są zamiennikiem subskrypcji.

Obsługiwane formaty:
- OpenAI Responses: POST /v1/responses, store=false, bez tools.
- Claude Messages: POST /v1/messages.
- Gemini: POST /v1beta/models/{model}:generateContent.
- xAI: POST /v1/chat/completions.

Wysyłka tekstowa, bez narzędzi, cookies, arbitralnych endpointów i załączników. Limit polecenia 128 KiB, odpowiedzi 2 MiB, czas 120 s. Błąd nie powoduje automatycznego ponowienia płatnej próby. Interfejs pokazuje kod HTTP, nie surowe ciało błędu dostawcy.

macOS Keychain: usługa local.desk2.api, identyfikator konta API. To ten sam format co moduł kont z paczki DANE. Lista kont API z accounts.json jest czytana wyłącznie jako metadane. Nowe klucze dodane z tego panelu mają swoje metadane w api-bots.json, bez sekretu. Usunięcie klucza z kont spowoduje odmowę kolejnej próby; nie ma zapasu w pliku tekstowym. Poza macOS magazyn kluczy odmawia działania.

Profil jest wybierany jako api:<id> w automatyzacjach i węźle workflow. Workflow dopuszcza go wyłącznie w trybie Tylko odczyt, bez konta CLI. Nie czyta sam katalogu projektu. Odpowiedź jest tekstowym przekazaniem dla następnego węzła. Wstrzymanie workflow anuluje oczekujące połączenie, wysyłkę lub odczyt odpowiedzi tego kroku API. Krok jest oznaczony jako przerwany błędem; „Wznów” nie wysyła go ponownie ani nie przekazuje spóźnionego wyniku. Tak samo klient HTTP nie ponawia wysyłki po błędzie, 429 ani przekierowaniu. Pauza nie może odebrać bajtów już przyjętych przez dostawcę ani cofnąć kosztu.

Rezerwacja jest zwalniana tylko wtedy, gdy żądanie nie weszło do transportu. Gdy wysyłkę rozpoczęto, a użycia nie potwierdzono, zachowujemy rezerwację do sprawdzenia. Dotyczy to także zatrzymania workflow w trakcie żądania.

## Budżet

Domyślnie 500 USD miesięcznie (miesiąc UTC). Koszty są sumowane dla identyfikatora klucza, także gdy używa go kilka profili. Rezerwacja kosztu jest zapisywana atomowo przed wysłaniem. Równoległe żądania widzą rezerwacje poprzednich. Brak danych o użyciu lub utrata sieci pozostawia niepewną rezerwację, zamiast uznawać próbę za darmową.

Historia zapisuje datę, profil, tokeny, koszt i rezerwację; nie zapisuje polecenia, odpowiedzi ani klucza. Progi 50/80/100% są widoczne w Kontach i w rezultacie bota. Po wykorzystaniu budżetu następne żądanie jest blokowane. Nowy miesiąc nie usuwa historii.

To lokalny szacunek według jawnie wpisanych stawek, a nie limit faktury dostawcy. Inne programy, duplikaty tego samego sekretu pod różnymi kontami, zmiany taryf i dodatkowe koszty dostawcy nie są w nim uwzględnione. Ustaw też limit po stronie dostawcy. Niepewne rezerwacje wymagają sprawdzenia, nie są automatycznie zwalniane.

## Zapas Claude API

**Odstępstwo od automatycznej wersji planu:** właściciel włącza zapas dla konkretnego konta Claude, a potem sam zatwierdza każde płatne wznowienie. Nie ma automatycznego rozpoznania limitu subskrypcji, przełączenia aktywnego kafelka ani powrotu do subskrypcji. Kod HTTP 429, ogólny błąd rate_limit i tekst z terminala nie dowodzą wyczerpania subskrypcji ani jej resetu. Desk nie zmienia konta po takim błędzie. Ręczna płatna kopia to osobna decyzja, bez ingerencji w zasady dostawcy i bez ponowienia po błędzie.

Właściciel podaje folder projektu, dokładny UUID istniejącej rozmowy i polecenie. Istniejąca bezpieczna ścieżka prepare_transfer kopiuje tylko transkrypt tej rozmowy do prywatnego katalogu zapasu. Nie kopiuje ustawień ani poświadczeń, nie nadpisuje nowszej kopii, nie zabija pierwotnej sesji i nie wybiera innej rozmowy przy błędzie UUID.

Proces otrzymuje jawny ANTHROPIC_API_KEY, oddzielny CLAUDE_CONFIG_DIR, izolowane ustawienia i brak narzędzi. Nie dziedziczy alternatywnych endpointów ani OAuth. Maksimum jednej próby: mniejsza z pozostałego budżetu i 5 USD, z parametrem --max-budget-usd. Wynik i realny total_cost_usd są rozliczane; niepewny wynik zachowuje rezerwację. Odpowiedź pojawia się w panelu, nie udaje automatycznego przejęcia terminala. Zmiana pola rozmowy, polecenia lub profilu wymaga ponownego zaznaczenia zgody. Autoryzacja w UI jest zużywana także przy błędzie: kolejna próba pozostaje ręcznym wyborem. Natywne wznowienie prawdziwej rozmowy nie było wykonywane w zadaniu.

## Czaty w przeglądarce

**Zamiast ukrytej sesji:** kolejka ręczna z widoczną przeglądarką. Bez automatycznego logowania, pobierania cookies, scrapingu odpowiedzi ani obchodzenia kontroli dostawcy. Funkcja jest domyślnie wyłączona i wymaga akceptacji regulaminu dostawcy.

1. Sesja MCP wywołuje ask_web_chat z dostawcą i tekstem.
2. Zwykła zgoda MCP jest nadal obowiązkowa. Następnie sprawdzany jest przełącznik właściciela, limit dzienny i rozmiar kolejki.
3. Właściciel widzi pełną treść w Kontach. Może otworzyć znaną stronę w swojej widocznej przeglądarce, skopiować tekst i samodzielnie go wysłać.
4. Właściciel wkleja odpowiedź i naciska Przekaż odpowiedź albo anuluje. web_chat_result zwraca ją tylko sesji, która utworzyła zgłoszenie.

Domyślnie 10 zgłoszeń dziennie według czasu lokalnego; maksimum 20 oczekujących, polecenie 16 KiB, odpowiedź 64 KiB. Dzienny limit liczy przyjęte zgłoszenia, także później anulowane. Dane są w pliku zapisywanym z prawami 0600. To jawnie lokalna pamięć kolejki, nie sejf na sekrety. Wyłączenie funkcji anuluje oczekujące zgłoszenia. Po nowej rejestracji sesja nie odzyskuje cudzych/starych wyników przez samą nazwę kafelka.

MCP:
- api_bot_profiles: tylko metadane aktywnych profili.
- create_bot / update_bot: pole agent może wskazywać aktywny profil api:<id>; zwykła zgoda i blokady uprawnień pozostają. Nowy bot ma pełny dostęp jak każdy bot w Desku, karta zgody to mówi, a agent nie może tego ani wybrać, ani zmienić.
- ask_web_chat: zapis wymagający zgody; provider=chatgpt|gemini|grok, prompt.
- web_chat_result: odczyt własnego id; status pending/opened/completed/cancelled. Pending nie jest odpowiedzią modelu.

Nowe boty API nie mają narzędzi, więc same nie uruchamiają MCP. Automatyczne rejestrowanie MCP dla harmonogramowanych botów CLI pozostaje poza tą zmianą. Z narzędzia korzysta obecna uwierzytelniona sesja MCP. To kolejna różnica względem pełnego planu.

## Weryfikacja i pozostałe kroki

Pełne bramki po poprawce anulowania `b112b97`, wykonane na czystym drzewie kodu:

- `pnpm typecheck`: PASS (protocol, desktop i mobile).
- `pnpm test`: PASS (538 desktop, 147 mobile, protocol OK).
- `DESK_DEV=1 cargo test --locked --offline`: PASS (572 jednostkowe, 0 błędów, 3 pominięte; 2 pominięte doctesty). Domyślne funkcje, izolowane HOME i support oraz prywatne gniazda tmux. Testy obejmują anulowanie przed wysyłką i w trakcie, 429 bez ponowienia, rozliczenie oraz pauzę i wznowienie workflow.

Siedem deklaracji komend Tauri z tego przebiegu jest zapisanych w repozytorium tak jak pozostałe `permissions/autogenerated`. Nie zmieniono listy komend ani przyznanych uprawnień w `capabilities/default.json`.

Testy używają atrap kluczy i dostawców. Nie wykonano prawdziwego żądania API, logowania, płatnego wznowienia, odczytu Keychain ani testu UI w uruchomionej aplikacji. Nie uruchomiono i nie instalowano Desku. Zielone bramki nie zmieniają ograniczeń ręcznego fallbacku i jawnej kolejki czatów.

Wzorzec MIT został sprawdzony pod kątem rozdzielenia sekretów, stałych endpointów i błędów; nie kopiowano większych fragmentów jego kodu. Magazyn macOS korzysta z istniejącego kodu projektu z paczki DANE. Anulowalny klient używa reqwest, rustls i webpki-roots w wersjach już zapisanych w Cargo.lock. Nie pobierano nowych pakietów do tej poprawki.

Dokumentacja protokołów sprawdzona przy implementacji:
- https://developers.openai.com/api/reference/resources/responses/methods/create
- https://platform.claude.com/docs/en/api/messages
- https://aistudio.google.com/api-reference/generate-content

- https://docs.rs/reqwest/0.13.5/reqwest/retry/fn.never.html
- https://code.claude.com/docs/en/hooks#stopfailure
- https://code.claude.com/docs/en/agent-sdk/typescript#sdkratelimitevent
