# Auto i pasek stanu

## Zakres

Boty i kroki workflow mają wybór `Auto`, pole modelu, poziom effort i budżet
tokenów. Ręczny wybór pozostaje ręczny, także po błędzie dostawcy. Dla okna
nowej sesji jest wspólne API `routing_resolve`; podłączenie tego okna należy
do osobnego zadania. Ten zakres nie zmienia widoku czatu ani jego silnika.

Router nie udziela zgód. Kolejna próba zachowuje tryb uprawnień, narzędzia,
projekt i treść zadania. Workflow nadal wymaga dotychczasowych zatwierdzeń
człowieka. Odpowiedź agenta nie może otworzyć bramki zatwierdzenia.

## Reguły

Opcje > Ogólne > Dobór modelu Auto zawiera edytor reguł JSON oraz ostatnie
decyzje. Kolejność reguł oznacza priorytet. Pusta lista przywraca reguły
domyślne. Dane są w `router.json` w katalogu danych Desk 2. Błędny plik
powoduje komunikat i blokuje zapis/uruchomienie, zamiast zerować budżet.

Przykładowa reguła:

```json
[
  {
    "kind": "code",
    "minSize": "medium",
    "maxSize": "large",
    "needsTools": true,
    "needsVision": false,
    "agent": "claude",
    "accountId": "",
    "model": "sonnet",
    "effort": "high"
  },
  { "agent": "codex", "model": "", "effort": "" }
]
```

- `kind`: `code`, `review`, `research`, `writing`, `quick`.
- `minSize`, `maxSize`: `small`, `medium`, `large`.
- Pominięte warunki pasują do dowolnego zadania. Profil jest wyznaczany
  lokalną heurystyką z polecenia. API pozwala przekazać jawny `profile`.
- `agent`: `claude`, `codex`, `gemini`, `agy`, `mistral-vibe`, `opencode`. Nieinstalowane CLI są pomijane. Mistral Vibe obsługuje narzędzia (`uses_tools`), ale nie obrazy (`sees_images`) ani trybu tylko do odczytu (`Read` w botach).
- Domyślne reguły (`rulesVersion: 3`) zawierają Mistral Vibe w zadaniach `quick`, `code` (`small`–`medium`), `review`, `writing` oraz w globalnym fallbacku (bez `vision` i bez czołówki `code` `large`). Konta z `customRules: false` aktualizują się automatycznie, a własne reguły (`customRules: true`) zostają nietknięte.
- Zwykły tryb Auto poza Kierownikiem (boty, workflow, `routing_resolve`) nadal bierze pierwszą pasującą i dostępną regułę z listy.
- `accountId`: identyfikator konta Desk. Pusty wybiera pierwsze dostępne
  konto dostawcy, z domyślnym na początku. Nieistniejące konto nie jest
  zastępowane ukradkiem innym.
- Pusty `model` lub `effort` pozostawia domyślną wartość CLI. Nazwa modelu
  jest osobnym argumentem procesu, nie fragmentem polecenia powłoki.
- Profil narzędzi/obrazu jest warunkiem reguły, nie wykrywaniem możliwości
  każdego dowolnie wpisanego modelu. Administrator reguł dobiera taki model,
  który faktycznie obsługuje potrzebne wejście. Reguły nie nadają uprawnień.

Router używa istniejących odczytów limitów dostawców i kont. Znane pełne okno
pomija; brak odczytu jest stanem nieznanym, nie zmyślonym limitem. Przy
błędzie limitu podczas próby Auto wyklucza to konto i próbuje następnego,
maksymalnie 16 razy. Inny błąd nie uruchamia fallbacku. Kolejna próba dostaje
informację, aby najpierw sprawdzić wykonane już działania i nie powtarzać
wysyłek. Nie jest to transakcja cofająca skutki wcześniejszego działania.

Powód wyboru jest w bieżącym wyniku bota, przy kroku workflow i w historii
Auto (maksymalnie 100 wpisów). Nie zapisujemy pełnych poleceń w tej historii.
Podsumowania przekazywane w workflow zachowują dotychczasowy ograniczony
rozmiar. Nie dodano cache odpowiedzi modelu: wcześniejsza odpowiedź nie
zastępuje nowej decyzji człowieka ani aktualnego stanu projektu.

## Zadania zlecane przez sesje

`open_session` z zadaniem i bez modelu bierze agenta, model i effort z tych
samych reguł (`delegation.rs`). Wskazany agent, konto, model i effort wygrywają.

- Rozdział między agentów w trybie Kierownika: przy regułach domyślnych
  (`customRules: false`) i bez wskazanego agenta/konta Desk równoważy podobnie
  dobrych kandydatów według wolnego miejsca w limitach i historii ostatnich
  przydziałów (ostatnie 8 decyzji z `router.json` plus bieżące równoległe
  otwarcia w locie). Najtrudniejsze zadania w kodzie (`code`, `large`) nadal
  zaczynają od najmocniejszych modeli (`claude/opus`, `codex`, `agy`). Własne
  reguły (`customRules: true`) zachowują dokładnie kolejność ustawioną przez
  właściciela. Powód `why` mówi, czemu wybrano tego agenta zamiast innego oraz
  kogo i dlaczego pominięto (np. wyczerpany limit).
- Mistral Vibe wchodzi do automatycznego rozdziału w Kierowniku, gdy właściciel
  włączy dla niego „Praca agenta Mistral Vibe jest za darmo” (`freeAgents`);
  bez tego jest pomijany z powodem kosztu w `why`, a wskazany ręcznie nadal
  wymaga zgody (`why_ask`). Płatny klucz API nigdy nie rusza bez pytania.

- Konto: to samo co prowadzącego, a bez niego konto projektu, także gdy reguła
  Auto wskazuje inne i gdy limit konta nie jest znany. Inne konto tego samego
  agenta tylko wtedy, gdy tamto ma znany wyczerpany limit, a konto nazywa reguła
  albo włączone jest przełączanie kont. Gdy nikt konta nie wybrał, reguła i
  konto domyślne agenta są równe, a wygrywa to ze znanym wolnym miejscem.
- Konto z nieznanym limitem nie wyprzedza konta tego samego dostawcy ze znanym
  wolnym miejscem; jako zastępcze idzie dopiero po innych dostawcach. Klucza API
  Desk sam nie wybiera, a OpenCode bierze tylko wskazany.
- Limit, który zatrzymał sesję („resets …”), zostaje w `account-limits.json` do
  podanej godziny (`spent.rs`), a bez godziny 15 minut. Dobór pomija to konto,
  a `account_limits` pokazuje je jako zajęte w 100%. Udana odpowiedź kasuje wpis
  wcześniej. W terminalu działa to dla Claude, w czacie dla Claude i Codex.
- Sesja, którą limit zatrzyma od razu (do 12 s), jest zamykana, a `open_session`
  zwraca błąd z kontem, którego użyć. Późniejszy limit Kierownik poznaje z
  wiadomości o podsesjach, z tą samą radą.
- Reguła bez modelu: `modelFit.ts` bierze najtańszy model agenta, który
  wystarcza na wielkość zadania, według Artificial Analysis (dane odświeżane
  co 24 h, bez sieci wbudowane). Brak danych jest nazwany nieznanym.
- Effort: ustawienie z Opcji; domyślny niski rośnie przy dużym zadaniu.
- Koszt: przy abonamencie wykorzystanie limitu, przy kluczu API cena tokenów.

`send_task` sprawdza przed wysłaniem kontekst (od 80% świeża sesja), limit
konta, obrazy i model. Gdy sesja nie pasuje, nic nie wysyła i mówi, co zrobić;
`anyway` wysyła mimo to. Model wybrany ręcznie nie jest podważany.

### Kierownik w YOLO nie pyta o swoje podsesje

Reguła jest w `mcp/manager.rs`. Bez karty zgody działają `open_session` z
zadaniem, `create_worktree`, `send_task`, `set_session_model` i `close_session`,
gdy naraz:

- przełącznik w Opcjach (Orkiestracja, `managerYolo`) jest włączony; domyślnie jest;
- właściciel ma tę rozmowę w trybie Kierownika i w YOLO. Główne okno mówi to
  rdzeniowi przy każdej zmianie (`managerYolo.ts` → `manager_chats`), więc
  wyłączenie działa od następnego wywołania, także w trakcie pracy. Okno
  odłączone może to tylko odebrać;
- jej agent został uruchomiony z YOLO. Argumenty narzędzia, treść rozmowy i inne
  sesje niczego nie włączają;
- projekt jest ten sam: ten sam folder albo worktree tego samego repozytorium,
  sprawdzone w obie strony (`orchestrator::same_project`);
- podsesję otworzył ten Kierownik;
- konto nie jest płatnym kluczem API, a wskazane przez Kierownika należy do niego
  albo do projektu. Agent, o którym nie wiadomo, kto płaci (OpenCode, Mistral
  Vibe, własny, `api:…`), wymaga zgody, chyba że właściciel włączył dla niego
  „Praca agenta … jest za darmo” (`freeAgents`, domyślnie nikt). Wtedy Kierownik
  dostaje też jego nazwę we wskazówkach i daje mu zadania w pierwszej
  kolejności, bo Auto takich agentów nie dobiera. Nie obejmuje to wskazanego
  konta ani agentów, których konta Desk zna (Claude, Codex, Antigravity).

W innym przypadku jest zwykła karta z wierszem „dlaczego Desk pyta”. Zmiana
modelu własnej podsesji nie pytała też wcześniej i to się nie zmienia. Kierownik w
terminalu pyta zawsze: Desk nie zna na pewno trybu zgód terminala.

Limity: 300 działań dziennie na agenta, osobno od limitu pozostałych zapisów,
12 podsesji otwartych naraz i 30 otwartych w ciągu godziny na Kierownika. Po
limicie wraca karta z powodem, a nie odmowa. Zamknięcie własnej podsesji nie
liczy się do limitów. Dziennik ma przy tych działaniach decyzję „Bez pytania
(manager-yolo)”, a krok w rozmowie dopisek „bez pytania”.

## Integracja launchera

`routing_resolve` przyjmuje `agent`, `model`, `effort`, `accountId`, `prompt`,
opcjonalnie `profile` i `excluded`. Zwraca `agent`, `accountId`, `model`,
`effort`, `reason`, `skipped`. Samo wywołanie nie uruchamia procesu i niczego
nie zatwierdza. Wywołujący zachowuje własne bramki zgody i obsługę uruchomienia.

Boty obsługują wszystkie cztery CLI. Obecny silnik czatu workflow obsługuje
Claude i Codex, więc Auto w workflow wybiera tylko spośród nich. Obsługa
pozostałych protokołów workflow zależy od osobnego zadania silnika czatu;
nie udajemy działającego uruchomienia dla nieobsługiwanego protokołu.

## Dostawca agy

- Wykrywanie przez PATH, zwykła sesja `agy`, logowanie `agy login`.
- Jedno wbudowane konto zarządzane przez CLI. Desk nie zgaduje zmiennej
  katalogu konfiguracji dla dodatkowych kont agy.
- Bot i automatyzacja: `--disable-slash-commands`, polecenie przez stdin,
  wynik `stream-json`. Bez `--print`, bo od wersji 1.6 bierze ono następną
  flagę za treść polecenia.
  - „Pełny dostęp”: `--dangerously-skip-permissions` i przeglądarka Deska.
    Reguły odmowy właściciela i blokady samego `agy` nadal działają.
  - „Pytaj”: `--sandbox` i tryb pytania w `--settings`. Działa to, na co
    właściciel dał w `agy` stałą zgodę, a pierwsza odmowa kończy przebieg.
  - „Odczyt”: to samo i reguły odmowy dla poleceń, zapisu, MCP i stron.
    `--mode plan` nic nie daje razem z `--disable-slash-commands`.
- Przeglądarkę Deska `agy` dostaje z prywatnego folderu jednego przebiegu
  (`mcp-sessions/…/.agents/mcp_config.json`, `--add-dir`). Desk nie zmienia
  `~/.gemini`. Folder i token znikają po przebiegu.
- Wersja co najmniej 1.5.22: `agy usage --output-format json`, odczyt grup
  limitów 5h/7d, najwyżej raz na minutę. Starsza wersja lub błąd daje brak
  segmentu limitu, nigdy zastępcze płatne polecenie `/usage` do modelu.
- Odczyt wersji ma limit 5 s, użycia 30 s i ograniczony rozmiar odpowiedzi.
  Odczyty CLI mają `AGY_CLI_DISABLE_AUTO_UPDATE=true`.
- Model Gemini i pozostałe modele agy korzystają z właściwej grupy limitu.
  Przy pustym modelu i wyczerpanej grupie agy jest pomijany zachowawczo.

## Budżety i oszczędności

- Bot: dzienny budżet według lokalnej daty, utrwalony między restartami.
- Workflow: wspólny budżet przebiegu oraz opcjonalny budżet pojedynczego
  kroku. Wznowienie tury i fallback nie zerują wydanych tokenów.
- `0` oznacza brak limitu. Ostrzeżenie pojawia się po osiągnięciu 80%.
- Bot czyta rekordy użycia CLI w trakcie pracy. Po odczycie osiągniętego
  limitu zatrzymuje wyłącznie swój proces i jego potomków. Bez licznika CLI
  używa jawnie oznaczonego szacunku długości tekstu (4 znaki na token).
- **To nie jest twardy limit rozliczenia dostawcy.** Dostawca może zgłosić
  użycie dopiero po wygenerowaniu odpowiedzi. Obecny silnik workflow podaje
  je na końcu tury; wtedy zatrzymywane są dalsze kroki i bieżące procesy.
  Nie przerabiamy silnika czatu w tym zadaniu. Dokładne zatrzymanie w środku
  generowania wymaga liczników przyrostowych po stronie każdego protokołu.
- Oszczędności są wyraźnie opisanym wskaźnikiem szacunkowym w tokenach
  ekwiwalentnych, **nie kwotą pieniędzy ani rzeczywistą ceną abonamentu**.
  Wagi porównawcze: opus 15, pro 12, sonnet 5, fast 2, haiku/flash/mini/lite 1.
  Nieznany lub domyślny model ma wagę 15 i nie zgłasza oszczędności. Wskaźnik
  to `tokeny * (15 - waga) / 15`. Nie pobierano aktualnych cenników.

## Pasek stanu

Jest na dole okna, niezależnie od aktualnej strony. Opcje > Ogólne > Pasek
stanu go ukrywa. Podczas blokady aplikacji odczyty są wyłączone.

- limity: istniejący odczyt użycia, w tym bezpieczny odczyt agy;
- kawa: rzeczywisty stan utrzymania aktywności z głównego okna;
- aktywni agenci: pracujące sesje, boty i kroki workflow;
- porty: lokalne porty TCP w stanie LISTEN, bez uruchamiania serwera;
- serwery: liczba zapisanych hostów; Docker: liczba działających kontenerów;
- aktualizacja: tylko pobrana paczka, nie samo ogłoszenie nowej wersji.

Puste segmenty znikają. Błąd odczytu nie tworzy danych demonstracyjnych.
Porty i stan przebiegów odświeżają się co 30 s, pozostałe odczyty co 60 s.
Zablokowany lub ukryty pasek nie uruchamia kolejnych odczytów.

## Weryfikacja

Testy używają atrap CLI, profili, odczytów limitów i hosta workflow. Nie
uruchamiają modeli, aktualizacji ani aplikacji Desk. Sprawdzają fallback,
niezmienione uprawnienia, brak reakcji na stare zdarzenia, wspólny budżet,
stop własnego procesu, zachowanie starego modelu danych i puste segmenty.
Do odbioru ręcznego pozostają rzeczywiste protokoły zalogowanych CLI, natywne
okno i Windows. Podłączenie okna nowej sesji oraz czatu to osobny zakres.
