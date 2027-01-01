# Wspólna pamięć projektu

Makieta w wersji 1 zaakceptowana przez właściciela 1.01.2027. Etapy 1–3 są w kodzie, opisuje je rozdział „Jak to działa w kodzie”. Próba w uruchomionej aplikacji jeszcze przed nami. [Źródła makiety](../mockups/wspolna-pamiec-projektu/) · karta Deska `wspolna-pamiec-projektu-ae6fbd`, wersja 1. Polecenie `node docs/mockups/wspolna-pamiec-projektu/build.mjs` tworzy samodzielny plik `.dot-tmp/wspolna-pamiec.html`. Dane są przykładowe i znikają po odświeżeniu.

**Decyzja.** Rozwijamy zakładkę „Pamięć”. Właściciel widzi tam propozycje, fakty, autorów i koszt całego bloku. „Podgląd” pokazuje treść dla wybranego agenta. W oknie do 1000 px panel zasłania część podglądu i można go schować. Odrzucenie propozycji usuwa ją z kolejki. Nie oznacza zakazu stosowania pomysłu.

## Jak to działa w kodzie

- **Magazyn** to [project_memory.rs](../../apps/desktop/src-tauri/src/project_memory.rs) i jeden prywatny plik Deska `project-memory.json`. Kluczem jest główny folder projektu, więc wszystkie worktree mają tę samą pamięć. Pliku, którego nie da się odczytać, Desk nie nadpisuje.
- **Zmiana wobec planu: nie ma pliku `.desk/memory.v1.json` w projekcie.** Nikt by go nie czytał, a cudza gałąź, checkout albo dowiązanie mogłyby nim podłożyć fakty. Bez niego znika też przegląd różnic i wykluczanie z Git. Gdyby pamięć miała wędrować przez repozytorium, trzeba wrócić do rozdziału „Jeden plik dla worktree”.
- **Reguły** (180 znaków, 1200 B na blok, sekrety, próby obejścia zgody, niewidoczne znaki) sprawdza tylko rdzeń, przy propozycji i jeszcze raz przy zapisie. Okno pokazuje jego odpowiedź (`project_memory_check`).
- **Agent** ma narzędzie `propose_memory`. Sekret jest odrzucany bez zapisu. Podejrzane polecenie czeka w kolejce z ostrzeżeniem i nie da się go zapisać. Kolejka mieści 10 propozycji, a sesja zgłosi najwyżej 5 w 10 minut. Odrzucone słowa nie wracają od agentów.
- **Dotychczasowe wpisy** z każdego worktree trafiają raz do kolejki jako „Dotychczasowa pamięć”. Do czasu decyzji właściciela agenci ich nie dostają. Oryginał zostaje w `localStorage`, a pamięć wyłączona w którymkolwiek worktree jest na początku wyłączona.
- **Wysyłka** jest w `Chat::send_for_turn`: blok idzie z pierwszą wiadomością, po zmianie pamięci, po skróceniu rozmowy i z nowym procesem agenta. Polecenia zaczynające się od `/` idą bez niego. Pierwsze zadanie podsesji w terminalu dostaje ten sam blok (`before_task`).
- **Bez pamięci zostają**: wiadomość dosłana w trakcie pracy (fakty przyjdą z następną), tekst wpisany ręcznie w terminalu, „Ekran na żywo”, szybkie pytanie z paska, kroki workflow bez własnej sesji i zapas Claude przez API (wznawia rozmowę, w której blok już był).

## Co było przed wdrożeniem

- [FilePanel](../../apps/desktop/src/components/file-panel/FilePanel.tsx) przełącza Pliki, Pamięć i warunkowo Git. Strona ma osobny przycisk. [Notatka](../../apps/desktop/src/components/file-panel/SessionNote.tsx) należy do sesji lub rozmowy. Plik `.desk/notes.md` z [transkrypcji](../../apps/desktop/src-tauri/src/voice/transcription.rs) też ma inne przeznaczenie.
- [projectMemory.ts](../../apps/desktop/src/lib/projectMemory.ts) zapisuje w `localStorage` pod `desk.projectMemory.v1` do 40 faktów po 400 znaków. Klucz to ścieżka po usunięciu skrajnych spacji i końcowych separatorów. Panel używa `root`, a [chatStore.ts](../../apps/desktop/src/lib/chatStore.ts) używa `meta.projectPath`. Różne worktree mogą więc widzieć różne fakty. „Zapamiętaj z tej rozmowy” może od razu zapisać nawet pięć fragmentów, także punkty z odpowiedzi agenta.
- `deskNotes` obsługuje „zapamiętaj” i dodaje do 20 wpisów w `<desk-note>` raz na rozmowę do wyzerowania znacznika. Zmiana wpisu sama nie odświeża kontekstu. [Odrzucone pomysły](../../apps/desktop/src-tauri/src/rejected.rs) mają już osobny magazyn `rejected-ideas.json`, a w czacie własny skrót treści. Zachowujemy tę sekcję osobno.
- [Wspólne skille](../../apps/desktop/src-tauri/src/accounts/skills_hub/share.rs) udostępniają katalogi skilli i konfigurują połączenia MCP według możliwości agenta. Pamięć ma trafić tylko do rozmów wskazanego projektu. Nie zmieniamy skilli, konfiguracji domowej, `AGENTS.md` ani `CLAUDE.md`.

## Jeden plik dla worktree

Tego wariantu nie wdrożyliśmy, powód jest wyżej. Proponuję lokalny plik UTF-8 `.desk/memory.v1.json` w głównym katalogu projektu. Rdzeń ustala katalog z zarejestrowanej sesji i sprawdza powiązanie zwrotne worktree przez [discovery::project_of](../../apps/desktop/src-tauri/src/discovery.rs). Dla projektu bez Git używa jego kanonicznego korzenia. Przy niejednoznacznej tożsamości, w luźnej rozmowie lub na obcym komputerze niczego nie dołącza. Osobny klon wymaga osobnego włączenia. Bez synchronizacji przez Git w pierwszej wersji.

```json
{
  "version": 1,
  "revision": 7,
  "facts": [
    {"id":"f1","category":"Zasada","text":"Każda sesja ma własne worktree.","pinned":true}
  ]
}
```

Plik zawiera wyłącznie publiczne w obrębie projektu fakty. Przed zapisem Desk sprawdza, czy plik jest śledzony, i proponuje lokalne wykluczenie z Git. Wykluczenie nie chroni zawartości przed procesami mającymi dostęp do projektu. Bezpieczny zapis wymaga otwarcia względem zweryfikowanego katalogu, odrzucenia dowiązań i punktów ponownej analizy, sprawdzenia wersji i skrótu pod blokadą oraz atomowej podmiany. Konflikt zachowuje szkic i pokazuje różnice. Uszkodzonego pliku nie nadpisujemy.

**Zaufanie poza repozytorium.** Prywatny magazyn Deska trzyma przełącznik, autorów, kolejkę i zatwierdzoną kopię powiązaną z projektem oraz skrótem pliku. Zatwierdzenie wymaga akcji właściciela w odblokowanym oknie. Zmiana z dysku, checkout, brak pliku lub rozbieżność po awarii wstrzymuje wysyłkę do przeglądu różnic. Samo podniesienie `revision` nie nadaje zaufania. Przed wysyłką weryfikujemy zgodność i korzystamy z zatwierdzonej kopii, bez ponownego odczytu zmiennej treści. Proces z pełnym dostępem do profilu użytkownika wymaga dodatkowej izolacji systemowej.

## Od propozycji do wiadomości

1. Agent może jedynie zgłosić pojedynczą propozycję przez MCP, jeśli sesja ma dostęp do narzędzi. Rdzeń przypisuje projekt, agenta i sesję. Bez MCP właściciel może dodać wpis ręcznie. „Zapamiętaj”, wyciąg z rozmowy i import trafiają do przeglądu. Kolejka ma limit 10 pozycji, odrzuca duplikaty i ogranicza częstotliwość zgłoszeń. Nie pobieramy plików ani stron wskazanych w tekście.
2. Przed utrwaleniem i wysyłką sprawdzamy jednoliniowy tekst NFC, kategorię ze słownika i długość. Blokujemy znaki sterujące, niewidoczne zmiany kierunku tekstu, znaczniki, klucze i podejrzane polecenia. Wykorzystujemy też `automations::redact`. Wykryty sekret odrzucamy bez zapisu wartości w kolejce, logach lub błędzie. Pełny tekst propozycji wyświetlamy bez Markdown i aktywnych linków. „Zapisz” zatwierdza tylko widoczną wersję po ponownej walidacji. Zmieniona propozycja wymaga ponownego obejrzenia.
3. Proponowane limity to **180 znaków Unicode na fakt i 1200 bajtów UTF-8 na gotowy blok** z nagłówkiem, kategoriami i znacznikami. Ostrzeżenie od 90%. Najpierw przypięte, potem pozostałe, w każdej grupie najnowsze na górze. Przy przekroczeniu pokazujemy brakujące bajty i blokujemy zapis. Niczego po cichu nie usuwamy. To mierzalny koszt tekstu, liczba tokenów zależy od modelu.
4. Jeden formatter w Rust zasila podgląd i wysyłkę. Przekazuje tylko kategorię i treść jako pomocnicze dane, bez nazw sesji, ścieżek źródłowych, propozycji czy notatek prywatnych. Pamięć nie daje zgody na narzędzia. Uprawnienia i potwierdzenia działań egzekwuje Desk niezależnie od modelu. Filtr i opakowanie tekstu nie gwarantują odporności na manipulację. Zob. [zalecenia OWASP](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html).

W [chat.rs](../../apps/desktop/src-tauri/src/chat.rs) dołączamy blok przed `config.prompt` w `send_for_turn`, obok `background.note`. Zachowujemy początek komend, w tym `/compact`, i nie przerywamy trwającej odpowiedzi. Przy kolejnej zwykłej wiadomości wysyłamy pełny stan po starcie, wznowieniu, skróceniu lub zmianie skrótu. Znacznik dostarczenia dla sesji i procesu aktualizujemy po udanej wysyłce. Po wyłączeniu lub opróżnieniu nie dodajemy faktów. Wcześniejszej treści nie da się wycofać z historii agenta.

| Agent | Miejsce na ten sam tekst w [transporcie](../../apps/desktop/src-tauri/src/chat/rpc.rs) |
| --- | --- |
| Claude Code | `stream-json` na stdin, `message.content` lub pierwszy blok tekstowy |
| Codex | `app-server`, `turn/start`, `input` z `UserInput::Text`. Sprawdzić też starszy tryb przez stdin |
| Antigravity | `Agent::Gemini` z programem `agy`, ACP `session/prompt`, blok tekstowy |
| Mistral Vibe | `Agent::Acp` z identyfikatorem `mistral-vibe`, ACP `session/prompt`, blok tekstowy |

## Etapy po akceptacji

1. Magazyn, bezpieczna identyfikacja projektu i przegląd importu z każdego worktree. Zachować wyłączenie i stare dane do potwierdzenia migracji. Sprawdzić podmianę pliku, fałszywy worktree i równoległą edycję.
2. Panel, kolejka i podgląd. Sprawdzić, że próba wstawienia sekretu, niezatwierdzony wpis i druga wersja propozycji nie trafią do kontekstu.
3. Przełączyć wysyłkę z `formatMemoryPrompt` na rdzeń bez dublowania. Porównać podgląd z wejściem czterech transportów po zmianie, błędzie wysyłki i skróceniu. Osobno sprawdzić podsesje, `steer_turn`, wznowienia API i ścieżkę terminala, które mogą ominąć zwykłe wysłanie. Zakres obejmuje sesje prowadzone przez Desk.
