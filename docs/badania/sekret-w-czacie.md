# Hasło lub klucz dla agenta bez wklejania do czatu (`/secret`)

Rozpoznanie techniczne i plan etapów dla funkcji bezpiecznego przekazywania kluczy API, tokenów i haseł agentowi bez wklejania ich do treści wiadomości. [Źródła makiety](../mockups/sekret-w-czacie/) · karta Deska `sekret-w-czacie-secret-i-menu-zalaczniko-c341cc` · samodzielny plik buduje `node docs/mockups/sekret-w-czacie/build.mjs`. Integracja z 1Password zostaje na drugi etap (poza zakresem tego wdrożenia).

**Decyzja projektowa.** Właściciel dodaje sekret poleceniem `/secret` albo z menu `+ Dodaj` (na telefonie z arkusza `+`). Podaje nazwę i zasłoniętą wartość. Desk zapisuje wartość w prywatnym pliku poza folderem projektu, w polu pisania i w wysłanej wiadomości pokazuje wyłącznie znaczek z kłódką, a agent dostaje jedynie ścieżkę do pliku wraz z instrukcją, żeby nie wypisywał jego treści. Plik znika automatycznie po 24 godzinach albo natychmiast po usunięciu znaczka. Dodatkowo wklejenie tekstu wyglądającego na klucz pokazuje nad polem pisania nieblokujący pasek z propozycją zapisania go prywatnie.

## Gdzie leży plik i jakie ma uprawnienia

Sekrety trafiają wyłącznie do prywatnego katalogu danych Deska (`app_data_dir()`, tego samego, w którym [project_memory.rs](../../apps/desktop/src-tauri/src/project_memory.rs) trzyma `project-memory.json`), do podkatalogu `chat-secrets/`:

| System | Ścieżka katalogu | Uprawnienia katalogu i pliku |
| --- | --- | --- |
| macOS | `~/Library/Application Support/<app-id>/chat-secrets/<id>.secret` | katalog `0700`, plik tworzony z `OpenOptionsExt::mode(0o600)` (jak w [serve.rs](../../apps/desktop/src-tauri/src/serve.rs) i [hooks.rs](../../apps/desktop/src-tauri/src/hooks.rs)) |
| Linux | `~/.local/share/<app-id>/chat-secrets/<id>.secret` (zgodnie z `XDG_DATA_HOME`) | katalog `0700`, plik `0600` (`create_new(true)`, `O_NOFOLLOW`) |
| Windows | `%LOCALAPPDATA%\<app-id>\chat-secrets\<id>.secret` | usunięcie dziedziczenia i ACL wyłącznie dla bieżącego użytkownika (SID): `icacls <ścieżka> /inheritance:r /grant:r *<SID>:(F)` (wzorzec z [remote.rs](../../apps/desktop/src-tauri/src/remote.rs)) albo docelowo WinAPI `SetNamedSecurityInfoW` |

- Nazwa pliku to losowe ID (np. 128-bitowe hex), nigdy nazwa wpisana przez właściciela — unika to problemów ze ścieżkami, spacjami i wyciekiem nazwy w liście plików.
- Zapis odbywa się przez `create_new(true)` (bez podążania za dowiązaniami symbolicznymi) do zweryfikowanego katalogu `chat-secrets/`.
- Metadane (ID, etykieta, `createdAt`, `expiresAt`, `conversationId`, `revoked`) trzyma osobny rejestr w pamięci rdzenia i w prywatnym pliku stanu (bez wartości sekretu).

## Jak widzą plik piaskownice agentów

| Agent | Transport i tryb w Desku | Dostęp do `chat-secrets/<id>.secret` | Uwagi |
| --- | --- | --- | --- |
| **Claude Code** (`claude`) | `stream-json` na stdin ([chat.rs](../../apps/desktop/src-tauri/src/chat.rs)) | Tak — brak OS-owej piaskownicy blokującej odczyt z `app_data_dir()` | W trybach z potwierdzaniem agent może poprosić o zgodę na `Read` pliku poza `cwd`; Desk rozpoznaje ścieżkę własnego sekretu i pokazuje czytelną nazwę w karcie zgody. |
| **Codex** (`codex`) | `app-server` ([rpc.rs](../../apps/desktop/src-tauri/src/chat/rpc.rs)) i `exec` ([chat.rs](../../apps/desktop/src-tauri/src/chat.rs)): `read-only`, `workspace-write`, `danger-full-access` | macOS (Seatbelt) i Linux (Landlock): **odczyt** poza `cwd` działa w `read-only` i `workspace-write`. | Na Windowsie (sandbox Codexa oparty o restricted token) trzeba w etapie 1 zweryfikować odczyt z `%LOCALAPPDATA%` i w razie blokady dodać ścieżkę lub przekazać plik w dopuszczonym katalogu użytkownika. |
| **Antigravity** (`agy`) | ACP `session/prompt` ([rpc.rs](../../apps/desktop/src-tauri/src/chat/rpc.rs)) | Tak — proces działa jako bieżący użytkownik; ograniczenia są po stronie polityki aplikacji ([policy.rs](../../apps/desktop/src-tauri/src/chat/policy.rs)). | Bez dodatkowych flag. |
| **OpenCode** (`opencode`) | ACP `session/prompt` | Tak — proces użytkownika, polityka w [policy.rs](../../apps/desktop/src-tauri/src/chat/policy.rs). | Bez dodatkowych flag. |
| **Mistral Vibe** (`mistral-vibe`) | ACP `session/prompt` | Tak — proces użytkownika, polityka w [policy.rs](../../apps/desktop/src-tauri/src/chat/policy.rs). | Bez dodatkowych flag. |

Wiadomość wysyłana do agenta dostaje zwięzły blok tekstowy z nazwą, ścieżką i zakazem wypisywania treści, np.:
`[Sekret: STRIPE_TEST_KEY — wartość zapisana lokalnie w <ścieżka>. Użyj jej bezpośrednio z pliku (np. w zmiennej środowiskowej lub poleceniu) i nigdy nie wypisuj jej w odpowiedzi ani w logach.]`

## Ochrona przed wyciekiem (Git, worktree, Colab, drugi komputer, telefon)

- **Git i worktree:** plik nigdy nie powstaje w katalogu projektu ani w `.desk/`. `git status`, `git add -A`, worktree i gałęzie go nie widzą.
- **Colab (`pnpm check --full`):** paczka na Colab obejmuje wyłącznie katalog roboczy repozytorium (bez `app_data_dir()`), więc sekrety nigdy tam nie trafiają.
- **Drugi komputer (`peer/`):** w historii rozmowy ([chat_history.rs](../../apps/desktop/src-tauri/src/chat_history.rs)) i w synchronizacji między komputerami zapisujemy wyłącznie metadane znaczka (`{ id, label, expiresAt, revoked }`). Drugi komputer widzi znaczek w stanie „tylko na komputerze źródłowym / niedostępny”, nigdy wartości.
- **Telefon (`apps/mobile`):** telefon wysyła sekret po szyfrowanym połączeniu do rdzenia Deska na połączonym komputerze przez dedykowane żądanie (nie jako zwykły tekst wiadomości). Rdzeń tworzy plik lokalnie i zwraca telefonowi samo ID oraz etykietę znaczka. Na telefonie wartość znika z pamięci pola natychmiast po wysłaniu.
- **Historia rozmowy i chmura modelu:** wartość sekretu nie trafia do promptu, `localStorage`, historii czatu ani komunikatów błędów.

## Czyszczenie po 24h i po usunięciu

- **TTL 24 godziny:** każdy plik dostaje `expiresAt = createdAt + 24h`.
- **Sprzątanie:** rdzeń uruchamia porządkowanie przy starcie aplikacji oraz cyklicznie co 15 minut.
- **Usuwanie:** przed `remove_file` rdzeń nadpisuje zawartość pliku zerami (na miarę systemu plików) i usuwa plik z dysku.
- **Akcja właściciela:**
  - w polu pisania (przed wysłaniem): kliknięcie `×` na znaczku od razu usuwa plik z dysku i zdejmuje znaczek;
  - w wysłanej wiadomości: kliknięcie „Usuń teraz” na znaczku natychmiast kasuje plik i zmienia znaczek na stan „Usunięto” (wygasły po 24h pokazuje „Wygasł”).

## Rozpoznanie wklejonego klucza w polu pisania

W `onPaste` pola pisania (desktop) oraz przy wklejeniu w `apps/mobile/src/desk/Composer.tsx` uruchamiamy lekki, synchroniczny detektor oparty na tych samych wzorcach co [automations.rs](../../apps/desktop/src-tauri/src/automations.rs) (`redact_tokens`, `redact_private_keys`, `redact_assignments`: m.in. `sk-…`, `sk-ant-…`, `ghp_…`, `AIza…`, `xoxb-…`, `-----BEGIN … PRIVATE KEY-----`, `API_KEY=…`, `Bearer …`).

- Wklejenie **nie jest blokowane** — tekst trafia do pola jak zwykle, żeby nie przeszkadzać przy zwykłej pracy (np. wklejaniu przykładowych kluczy z dokumentacji).
- Nad polem pisania pojawia się nieblokujący pasek (w świetle bursztynowym tylko jako spokojny akcent ostrzegawczy, z ikoną kłódki): **„Wykryto klucz — zapisać prywatnie?”** oraz akcje **„Zapisz prywatnie”** i **„Zostaw w tekście”** (lub zamknięcie `×`).
- Po kliknięciu „Zapisz prywatnie” Desk wycina rozpoznany fragment z pola pisania, otwiera okienko sekretu z już uzupełnioną (zasłoniętą) wartością i podpowiedzianą nazwą (np. z nazwy zmiennej `OPENAI_API_KEY` albo z prefiksu), a po zatwierdzeniu wstawia znaczek z kłódką.

## Haczyki bezpieczeństwa

1. **Agent może mimo instrukcji wypisać wartość z pliku.** Sama instrukcja w prompcie nie jest barierą kryptograficzną. Dlatego rdzeń rejestruje każdą aktywną wartość sekretu w bieżącej sesji i przepuszcza strumień odpowiedzi agenta, logi narzędzi oraz zapis do historii przez `automations::redact_with_session` (zamiana dokładnej wartości na `[REDACTED]`). Warto też wyraźnie napisać w okienku, że agent może użyć sekretu w poleceniu, ale Desk maskuje go w odpowiedziach.
2. **Wyciek przez polecenie powłoki lub plik w projekcie.** Jeśli agent zapisze sekret do `.env` albo wypisze go w `curl -v`, Desk nie zatrzyma samego procesu bez hamulca — dlatego w trybach z pytaniem o zgodę zapis i polecenia nadal przechodzą przez `ConsentCard`.
3. **Symlinki i warunki wyścigu (TOCTOU).** Katalog `chat-secrets/` musi być weryfikowany (nie może być dowiązaniem), a plik otwierany z `create_new(true)`.
4. **Kopiowanie i podgląd wartości.** Pole wartości w okienku jest domyślnie zasłonięte (`type="password"` z przełącznikiem podglądu), a po zapisaniu Desk nie udostępnia już odczytu wartości z powrotem do UI — można ją tylko usunąć.

## Plan etapów (po akceptacji makiety)

1. **Rdzeń i magazyn sekretów (Rust):** moduł `chat_secrets.rs` w `apps/desktop/src-tauri/src/` — tworzenie pliku w `app_data_dir()/chat-secrets/` (`0600` na Unix, ACL właściciela na Windows), rejestr metadanych, czyszczenie po 24h i na żądanie, komendy Tauri (`chat_secret_create`, `chat_secret_revoke`, `chat_secret_status`), rejestracja aktywnych sekretów w `redact_with_session` oraz weryfikacja odczytu w piaskownicy Codexa na Windowsie.
2. **Desktop UI i detektor wklejania:** pozycja „Sekret / hasło” w menu `+ Dodaj` ([chat.tpl.html](../../apps/desktop/src/components/chat/chat.tpl.html)), komenda `/secret` w `slashCommands.ts`, okienko dodawania sekretu (`Dialog` z Tafli), znaczki z kłódką w polu pisania i w dymku wiadomości (wraz ze stanami „Wygasł” / „Usunięto”), nieblokujący pasek po wklejeniu klucza.
3. **Telefon i protokół:** dodanie pozycji „Sekret” w arkuszu `+` w `apps/mobile/src/desk/Composer.tsx`, bezpieczne przekazanie sekretu do rdzenia na komputerze w `@desk2/protocol`, wyświetlanie znaczka z kłódką i stanu wygaśnięcia w rozmowie na telefonie.
