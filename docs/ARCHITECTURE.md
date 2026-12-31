# Architektura Desk 2.0

Dokument dla nowego dewelopera.
Opisuje tylko to, co jest w kodzie.
Nie opisuje planów ani pomysłów.

## 1. Co to jest

Desk 2.0 to program na komputer.
Uruchamia wiele agentów kodujących naraz.
Każdy agent pracuje w osobnej sesji terminala.
Sesje należą do projektów.

Aplikacja na komputer to Tauri 2.
Frontend to React z Vite.
Backend to Rust.

Aplikacja na telefon to Expo.
Telefon łączy się z komputerem przez sieć.
Telefon pokazuje sesje, czat, terminal i prośby o zgodę, a także steruje komputerem: ekran, mysz, klawiatura, pliki, schowek, blokada, uśpienie i budzenie.
Każdy telefon ma pięć praw (sesje, zgody, ekran, zasilanie, pliki), które właściciel włącza przy parowaniu i zmienia w Desku. Prawo „ekran” to pełna kontrola nad komputerem: ręka telefonu może kliknąć także przełączniki praw. Prawo „pliki” obejmuje projekty, bez plików ukrytych, kluczy i katalogu domowego.
Łączność prowadzi `IrohTransport` (`apps/mobile/src/irohTransport.ts`) przez moduł natywny `desk-iroh`.

## 2. Układ repozytorium

- `apps/desktop` — aplikacja na komputer.
  `src` to frontend.
  `src-tauri` to backend Rust i konfiguracja Tauri.
- `apps/mobile` — aplikacja Expo na telefon.
  `App.tsx` to punkt wejścia.
  `src/screens` to ekrany.
  `src/components` to widoki pomocnicze.
- `packages/protocol` — wspólne typy TypeScript.
  Wszystko jest w `src/index.ts`.
  Używają go desktop i telefon.
  Przykłady typów: `Layout`, `Project`, `SessionInfo`, `ChatEvent`, `WorkflowNode`, `AgentBusMessage`, `RemoteRequest`, `RemoteResponse`.
- `docs/RELEASE.md` — opis wydawania wersji, podpisywania i aktualizatora.
- `.github/workflows` — workflow CI (`ci.yml`), wydań na komputer (`release.yml`) i na telefony (`mobile-release.yml`).
  Są tu `etap1`, `etap2` i `mobile`.
  Każdy etap ma własny `README.md`.

Na korzeniu jest `package.json` z zadaniami `pnpm`.
Menadżer pakietów to `pnpm@11.8.0`.

## 3. Backend Rust

Kod jest w `apps/desktop/src-tauri/src`.
Moduły są zadeklarowane w `lib.rs`.
Większość modułów ma na górze komentarz `//!`.
Opis poniżej trzyma się tych komentarzy i funkcji `pub`.

### 3.1 Sesje i terminale

**`backend.rs`** — Wybiera sposób trzymania sesji.
Na macOS i Linux to `tmux`.
Na Windows to własny backend `native`.
`DESK_NATIVE_SESSIONS=1` też wybiera `native`.
Udostępnia metody `list`, `has`, `start`, `kill`, `capture`, `send_text`, `send_key`, `attach`, `write`, `resize`, `close` i `shutdown`.

**`tmux.rs`** — Używa `tmux` na prywatnym gnieździe `tmux -L desk`.
Ma własny plik konfiguracyjny.
Nie rusza sesji użytkownika.
Jedna sesja przypada na projekt, agenta, instancję i konto.
Funkcje: `find`, `parse_sessions`, `slug`, `session_slug`, `session_slug_for_account`, `matches_session_identity`, `shell_quote`.
Typ `Tmux` ma m.in. `list_sessions`, `new_session`, `capture`, `send_text`, `send_key` i `kill_session`.

**`pty.rs`** — Jeden PTY na kafelek.
PTY uruchamia `tmux attach` do sesji projektu.
Wyjście leci do webview kanałem Tauri.
Zamknięcie kafelka kończy tylko `attach`.
Sesja `tmux` dalej działa.
Typ `PtyManager` ma metody `attach`, `write`, `resize`, `close` i `close_all`.

**`native.rs`** — Sesje trzymane przez samego Deska.
Na Windows to ConPTY.
Na macOS i Linux działa przez `portable-pty`.
Sesja ma bufor ostatnich 2 MiB wyjścia.
Sesje kończą się razem z Desk.
Metody: `new`, `list`, `has`, `start`, `kill`, `attach`, `detach`, `write`, `resize`.

**`hooks.rs`** — Wstrzykuje hooki Claude Code przez `claude --settings`.
Hook zapisuje stan sesji do `state/<slug>.json`.
Hook `PermissionRequest` dodatkowo zapisuje prośbę w `state/pending/<id>.req` i czeka (maks. `PERMISSION_WAIT_SECS` = 55 s, `timeout` hooka w ustawieniach 60 s; pozostałe zdarzenia 5 s) na plik `<id>.decision` z `allow` lub `deny`, który Desk zapisuje atomowo (tmp + hard link, prawa `0600`) i który jest zużywany raz.
Gdy decyzja przyjdzie, hook drukuje `hookSpecificOutput` z `hookEventName: "PermissionRequest"` i `decision.behavior` (`allow`/`deny`).
Hook czeka tylko wtedy, gdy telefon może odpowiedzieć: Desk trzyma `state/desk.alive` (swój pid, odnawiany co 2 s) wyłącznie, gdy jest odblokowany i sparowany telefon jest połączony (`start_heartbeat`), a hook przestaje czekać, gdy znacznik zniknie. Po upływie czasu, bez znacznika albo dla sesji niestartowanych przez Desk hook nic nie drukuje i Claude od razu pokazuje zwykłe okno w terminalu.
Funkcje: `begin_request`, `take_decision`, `permission_hook` (logika Windows), `answer_request`, `read_pending_requests`, `decision_output`, `start_heartbeat`.
Na Windows hook to `desk.exe --desk-hook`.
Zdarzenia: `SessionStart`, `UserPromptSubmit`, `PostToolUse`, `PermissionRequest`, `Notification`, `Stop`, `SessionEnd`.
Funkcje: `install`, `settings_json`, `run_hook`, `record`, `read_state`, `last_conversation`, `state_for`, `is_permission_request`, `parse_permission_request`, `read_permission_request`, `read_pending_permissions`.
`parse_permission_request` tworzy ID tylko dla `PermissionRequest` i `Notification` z `notification_type == "permission_prompt"`.
Gdy jest `tool_use_id`, ID ma postać `<slug>:tool:<tool_use_id>`.
Inaczej powstaje hash FNV-1a (`<slug>:hash:<hash>:id:<id>` albo `<slug>:hash:<hash>:ts:<ts>`).

**`state_watch.rs`** — Obserwuje katalog `state`.
Czyta pliki zapisane przez hook.
Wysyła do webview zdarzenie `session-state`.
Funkcje: `read_all` i `watch`.

**`terminal_state.rs`** — Stan agentów bez hooków (Codex, Gemini, Antigravity) czytany z ekranu terminala, zdarzenie `terminal`.
Sesja, która pracuje w czacie, ma też ukryty terminal: z jego ekranu wyciszane jest tylko startowe pytanie o zaufanie/bypass (`Trust`/`Bypass`), natomiast prawdziwa praca (`Working`) i inne pytania pozostają widoczne.
O tym, czy liczy się czat, decyduje widok kafla, który okno podaje przez `tile_views`; zanim poda, wystarczy działający agent czatu (`Chats::has_tile`).
Gdy sesja w terminalu pyta o zaufanie folderowi, `message` mówi o tym słowami. Desk sam na to nie odpowiada.

**`conversations.rs`** — Lista ostatnich rozmów Claude Code projektu.
Czyta pliki `*.jsonl` w `~/.claude/projects`.
Pokazuje tylko rozmowy, w których ktoś pisał.
Kolejność: od najnowszej.
Funkcje: `folder`, `recent` i `is_session_id`.
Wznowienie rozmowy to `claude --resume <id>`.

**`discovery.rs`** — Znajduje projekty.
Skanuje repozytoria git pod domem.
Czyta też `~/.claude/projects`.
Dopisuje foldery dodane ręcznie.
Funkcja `discover` sortuje po `last_active_ms`, a potem po nazwie.

**`project.rs`** — Roboty wewnątrz projektu.
Lista plików, podgląd folderu, szukanie plików.
Lista komend do uruchomienia, np. serwer deweloperski.
Funkcje: `files`, `dir`, `search`, `run_targets`, `inside`, `reveal`, `open_in_editor`.

**`new_project.rs`** — Tworzy nowy folder projektu.
Sprawdza nazwę.
Sugeruje katalog nadrzędny.
Funkcje: `validate_name`, `default_parent` i `create`.

**`preview.rs`** — Podgląd łączy w bocznym panelu.
Panel to drugie webview w głównym oknie.
Treść panelu nie wywołuje komend Deska.
Służy schemat `deskpreview://`.
Funkcje: `open`, `stand`, `set_visible`, `close`, `navigate`, `serve`, `read_text`, `write_text`, `open_external`.

**`stage.rs`** — Miejsce natywnych stron: przeglądarki, podglądu plików i panelu plików.
Taka strona to widok nad oknem Deska, więc zakrywa wszystko pod sobą.
Dlatego stoi tylko tak długo, jak długo okno samo podaje jej miejsce komendą `native_place` (co sekundę i po każdej zmianie).
Po 4 sekundach ciszy, po przeładowaniu okna, przy złej mierze i przy blokadzie strona się chowa.
Każde słowo ma numer panelu i numer kolejny: spóźnione nie pokaże już zamkniętej ani zakrytej strony.
W oknie robi to `src/lib/pageStage.ts` (`usePageStage`), a `src/lib/floaters.ts` znajduje warstwy nad stroną po tym, co przeglądarka by nad nią narysowała, bez listy klas i ról.
Karty i powiadomienia dostają miejsce obok strony, pod menu, oknem dialogowym i dużą warstwą strona znika.
Nowa natywna strona musi dostać swoje `Surface` i funkcję `stand`; pilnuje tego `pageStage.guard.test.ts`.
⌘W z klawiaturą w stronie nie dociera do okna: `mac_keys.rs` wysyła wtedy zdarzenie `native-page-close`.

**`browser.rs`** — Otwiera strony w prawdziwej przeglądarce.
Tryb `auto` wybiera kolejno BrowserOS, Brave, Chrome (na Linuxie także Chromium jako fallback tylko poza regułą tego samego profilu).
Można też wybrać przeglądarkę systemową.
Dla profili Deska `find_exact_for_source` i `pick_exact_for_source` wymuszają dokładny wariant (np. `BrowserOS neo` dla katalogu `BrowserClaw` vs klasyczny `BrowserOS`, bez fallbacku między wariantami) oraz rozdzielają Chrome i Chromium na Linuxie.
Funkcje: `find`, `find_exact`, `find_exact_for_source`, `display_name_for_source`, `executable`, `user_data_dirs`, `open`.

**`agent_browser.rs`** (z podmodułami `agent_browser/process.rs`, `agent_browser/profiles.rs` i `accounts/browser_mcp.rs`) — W sekcji „Przeglądarka i komputer” Desk obsługuje prywatny profil pusty oraz wiele zaimportowanych profili z BrowserOS (i BrowserOS neo), Brave, Chrome i Chromium.
Wybór przeglądarki systemowej wyłącza uruchamianie profilu pustego; profile zaimportowane uruchamiają się wyłącznie w swojej macierzystej przeglądarce (brak przeglądarki oznacza `available: false` i polski powód).
Stan, porty (osobny port loopback `127.0.0.1` dla każdego profilu, także domyślnego; `port` główny tylko dla pustego profilu) oraz rekordy uruchomionych procesów (`launched`: `pid`, `port`, `ws`, `profileId`, `userDataDir`) leżą w `<support>/agent-browser.json`, serializowanym przez `with_store_lock`.

| System | Uruchamianie | Kopia profilu i ciasteczek |
| --- | --- | --- |
| macOS | Plik wykonywalny z `Contents/Info.plist` (`CFBundleExecutable`). Katalogi mają prawa `0700`, pliki `0600`. | Dostępna z potwierdzeniem (tylko pliki, bez odczytu wartości). Klucze szyfrowania należą do Keychain danej przeglądarki; system może raz poprosić o zgodę. |
| Windows | Wykryty plik `.exe` (BrowserOS/BrowserClaw, Brave, Chrome). | Dostępna z potwierdzeniem; `Local State` kopiowany dosłownie dla DPAPI. Chrome/Brave 127+ stosują App-Bound Encryption — wpisy chronione ABE mogą wymagać ręcznego logowania. Sonda blokady w Opcjach ma cache 30 s (lub na żądanie). |
| Linux | Wykryty plik z PATH, `/opt/BrowserOS` lub AppImage; dla wpisów MCP używana jest stabilna ścieżka `APPIMAGE` zamiast `/tmp/.mount_*`. Katalogi `0700`, pliki `0600`. | Dostępna z potwierdzeniem. Klucze szyfrowania są w pęku kluczy pulpitu (`libsecret` / KWallet); `chrome` i `chromium` są rozdzielone. |

- Kopiowanie ciasteczek (`copy_cookie_store`) i całych profili (`copy_profile_atomic`, bez cache i plików blokad) działa atomowo: najpierw kopiowanie do katalogu tymczasowego `.staging-*`, ponowne sprawdzenie blokady źródła (`check_source_unlocked`), a dopiero potem zamiana przez `rename` z kopią `.bak-*`. Przed `create_dir_all` sprawdzane są symlinki (`ensure_agent_browser_path`, `ensure_dest_parent`).
- Logowania z profilu dla wbudowanej przeglądarki (`agent_browser/bring.rs`, na razie tylko macOS): po wyborze profilu Desk kopiuje same pliki ciasteczek do prywatnego `agent-browser/bring`, także gdy źródłowa przeglądarka działa (kopia liczy się tylko wtedy, gdy pliki się w tym czasie nie zmieniły). Ta sama przeglądarka startuje ukryta na kopii, **bez sieci**, i podaje ciasteczka, które `native_browser::fill_session` wkłada do magazynu sesji (`desk`, `bot:<id>`); kopia jest od razu usuwana. Zapisana zostaje tylko nazwa profilu i czas (`used-profiles.json`). Inny profil zaczyna od pustej przeglądarki, za zgodą użytkownika. Ciasteczka bez daty dostają 30 dni, bo WebKit gubi je przy zamknięciu. Hasła, localStorage i ciasteczka partycjonowane nie są przenoszone.
- Czyja jest karta i czyje logowania (`browser_tool::session_of`, `native_browser::storage_session`): każda sesja i rozmowa ma własne karty (`session:<id>`), a narzędzia agenta widzą tylko karty swojej sesji. Logowania sesji właściciela, razem z ekranem Przeglądarka (`desk`), leżą w jednym magazynie. Bot ma własne karty i własny magazyn (`bot:<id>`), także na kanale zespołu (`bot-team:<id>`). Głos nie ma miejsca na stronę, więc otwiera ją w `desk`.
  - Ciasteczka bez daty Desk przedłuża o 30 dni, bo WebKit gubi je przy zamknięciu (`promote_store_on_main`). Leżą tam, gdzie reszta: `~/Library/WebKit/<aplikacja>/WebsiteDataStore/<id>/Cookies`. Plik ma prawa 644, chroni go `~/Library` (700). Wartości nie trafiają do logów.
  - „Wyloguj” i usunięcie bota czyszczą cały magazyn (`fill_session` z `fresh`). Zamknięcie sesji zamyka karty jej agentów; karty człowieka zostają (`browser_tool::session_closed`).
- Okna otwierane przez strony (`window.open`, na macOS): `DeskPageWindows` w `native_browser.rs` otwiera je jako kartę z konfiguracji podanej przez WebKit, dlatego mają `window.opener`, tę samą sesję i zamykają się same. Pilnuje tego `tests/browser_sign_in.rs`.
- Rozszerzenia wbudowanej przeglądarki (`browser_extensions.rs`, `browser_extensions/mac.rs`; panel w `components/links/BrowserExtensions.tsx`), tylko macOS 15.4+: uruchamia je sam WebKit (`WKWebExtensionController`), a Desk gra rolę przeglądarki (karty, ikona na pasku, okienko, pytania o uprawnienia). Desk żadnego nie dołącza: znajduje rozszerzenia Safari w aplikacjach z `/Applications` i `~/Applications` (`Contents/PlugIns/*.appex` z `manifest.json`) albo bierze rozpakowany folder. Aplikacja musi mieć podpis Apple, a zespół z podpisu jest zapisany: nowa wersja od kogo innego się nie wczyta. Zapis to `<support>/browser-extensions.json` (zgody, bez danych rozszerzeń), dane trzyma WebKit pod stałym identyfikatorem i znikają przy usunięciu.
  - Uprawnienia: tylko te, na które użytkownik się zgodził; nowe (aktualizacja, prośba rozszerzenia) i nowe strony w trybie „Pytaj przy każdej nowej stronie” czekają w `asks` na odpowiedź na pasku nad stroną. Zgoda przy dodawaniu obejmuje to, co było na ekranie (`Agreed`), a nie to, co jest w plikach w chwili kliknięcia.
  - Agenci: WebKit daje stronie wszystkie działające rozszerzenia albo żadnego, i to tylko przy jej tworzeniu. Strony otwarte przez agentów i wszystkie w przeglądarce bota (`TabRecord::by_agent`) mają je więc dopiero wtedy, gdy każde włączone rozszerzenie ma na to zgodę, a zmiana tworzy te strony od nowa (`extend_agent_tabs`). Własnych stron rozszerzenia (np. sejfu) narzędzia agentów nie widzą nigdy (`hidden_from_agents`), a w zwykłej karcie WebKit ich nie wczytuje.
  - Rozszerzenia startują z pierwszą stroną, nie z Deskiem; ta strona czeka na nie najwyżej 5 s (`held`), bo na wczytanej już nie zadziałają.
  - Bitwarden w Safari rozmawia ze swoją aplikacją; w Desku odpowiada `for_bitwarden` (schowek, zapis pliku, otwarcie okienka; na `sleep` dopiero po 10 s, bo inaczej pętla zajmuje cały rdzeń), i to tylko rozszerzeniu podpisanemu przez Bitwarden. Touch ID nie działa.
  - Klasy WebKitu są szukane w trakcie działania, więc Desk uruchamia się też na starszym macOS. Pilnuje tego wszystkiego `tests/browser_extensions.rs`; próba i pomiary są w `probes/web-extensions`.
- Pliki upuszczone na stronę: karty przeglądarki i podgląd (`preview.rs`) mają `disable_drag_drop_handler()`, bo inaczej Tauri zabiera plik i strona go nie dostaje. Plik upuszczony obok pola nie otwiera się zamiast strony, bo `on_navigation` nie przepuszcza `file:`.
- Wybór plików do wysłania (`<input type="file">`, na macOS): `DeskPageWindows` w `native_browser.rs` obsługuje `webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:` asynchronicznie (`beginSheetModalForWindow:completionHandler:` z fallbackiem do `beginWithCompletionHandler:`) zamiast domyślnego w `wry` synchronicznego `NSOpenPanel::runModal()`. Dzięki temu otwarty dialog nie blokuje głównego wątku, nie przerywa pulsu `pageStage.ts` (`stage.rs` `PATIENCE = 4 s`) ani równoległej pracy agenta narzędziem `browser`, a zamknięcie karty anuluje panel i bezpiecznie wywołuje `completionHandler`. Pilnuje tego `tests/browser_file_upload.rs`.
- Fokus klawiatury przy pracy agenta (`native_browser.rs`, `browser_page.js`): nowe karty powstają z `.focused(false)` (na macOS, Windows i Linuxie nie wybudzają aplikacji ani nie przejmują fokusu przy otwarciu). Na macOS `native_browser.rs` zakłada straż na `-[NSWindow makeFirstResponder:]` dla wszystkich `WKWebView` kart przeglądarki (oznaczonych przez obiekt stowarzyszony `PAGE_GUARD`) oraz obsługuje `_webViewFocus:` w `DeskPageWindows`: odrzuca żądania przejęcia klawiatury od WebKitu (`el.focus()`, `autofocus`, `window.focus()`), zanim `resignFirstResponder` dotknie pola, w którym pisze użytkownik — przepuszcza je tylko przy jawnym otwarciu/przełączeniu karty przez osobę (`focus_tab`), gdy karta już ma fokus albo podczas kliknięcia myszą w jej widoczne granice; aktywnie używana karta nie jest też podmieniana przez `follow`/`activate`. Ponieważ WebKit bez `firstResponder` przesuwa `document.activeElement`, ale pomija zdarzenia DOM `focus`/`blur`, `browser_page.js` dosyntetyzowuje brakujące `blur`/`focusout` i `focus`/`focusin`, aby formularze i menu działające na tych zdarzeniach reagowały jak dotąd. Pilnuje tego `tests/browser_focus.rs`. Na Windowsie i Linuxie `.focused(false)` blokuje przejęcie fokusu przy otwarciu karty; na Linuxie WebKitGTK może nadal zgłaszać `gtk_widget_grab_focus` przy `el.focus()` i nie ma jeszcze odpowiednika straży z macOS.
- `Disable`, `remove_profile` i `refresh_profile` zatrzymują odpowiadające im uruchomione przeglądarki (także uruchomione przez CLI). `refresh_profile` sprawdza dostępność macierzystej przeglądarki. `remove_profile` zapisuje `agent-browser.json` przed usunięciem katalogu i wybiera dostępny profil zapasowy. Import podczas działania pustego profilu zatrzymuje go i wyświetla ostrzeżenie.
- Ścieżka CLI/MCP (`--desk-browser-start`, `--desk-browser-mcp`, `ensure_cli_profile_running`) wywołuje `env::init()`, odmawia uruchomienia przeglądarki przy wyłączonym przełączniku oraz dla profili niezaimportowanych przez użytkownika, a `start_detached` ponownie używa istniejącego portu dopiero po weryfikacji własności (`DevToolsActivePort` vs `ws` lub żywy rekord `pid`/`ws`/`userDataDir`).
- **Zainstaluj** instaluje przypiętą wersję `chrome-devtools-mcp@1.17.0` (`--ignore-scripts`, lockfile) wyłącznie w `<support>/agent-browser/mcp`. Nowe kafelki wbudowanego lub domyślnego konta dostają `desk-browser` i `desk-browser-<id>` dla dostępnych profili, tylko gdy właściciel włączył udostępnianie przeglądarki. Nie są dopisywane do ustawień użytkownika. Import, usunięcie i zmiana profilu wpływają na następny otwarty kafelek. `cli_mcp` zachowuje kontrolę uprawnień przeglądarki i uruchamia pakiet z katalogu Deska przez `node` albo lokalne `npx --no-install`.
- `desk --desk-browser-mcp` startuje z każdą sesją, ale jego `node` dopiero przy pierwszym żądaniu, na które Desk nie zna odpowiedzi, zwykle `tools/call`. Na `server/discover`, `initialize`, `tools/list` i `ping` odpowiada z `<support>/agent-browser/mcp-answers.json` (`agent_browser/mcp/answers.rs`), zapisanego przez pierwszą sesję i ważnego dla tej samej wersji i flag pakietu oraz tych samych możliwości agenta. Program uruchomiony później dostaje to samo powitanie, które wysłał agent, a dalszy ruch przechodzi bez zmian. Program, który tylko się przedstawił, kończy się po 10 s ciszy; taki, który wykonał choć jedno narzędzie, działa do końca sesji, bo pamięta karty i oznaczenia na stronach. Własna konfiguracja `cd4a` albo zmienne `CHROME_DEVTOOLS_MCP_*` użytkownika wyłączają to i `node` rusza od razu. Każda sesja nadal ma swój własny proces, nic nie jest wspólne poza listą narzędzi.
- Lokalne serwery Desk działają tylko w konfiguracji uruchomienia kafelka: Claude Code używa `--mcp-config`, Codex `--config` z odwołaniem do zmiennej tokena, Gemini pliku domyślnych ustawień w katalogu Deska, jeśli nie ma już ustawień domyślnych administratora. Zamknięcie lub usunięcie Deska nie zostawia nowych wpisów w globalnych ustawieniach CLI. Nie usuwamy starych wpisów `desk-browser` z konfiguracji użytkownika.

### 3.2 Agenci i czat

**`agents.rs`** — Lista agentów, które może uruchomić kafelek.
Wbudowane: `claude`, `codex`, `opencode`, `gemini`, `aider`, `cursor` i `shell`.
Funkcje: `list`, `command_for`, `launch_script`, `launch_argv`, `which`.
Gdy agent nie jest zainstalowany, najpierw uruchamia się jego instalator.

**`chat.rs`** — Czaty bez głowicy.
Jeden czytelnik na proces CLI.
Wysyła uporządkowane zdarzenia `chat://event` do głównego webview (`main`).
Obsługuje Claude i Codex.
Komendy Tauri: `chat_start`, `chat_send`, `chat_interrupt`, `chat_answer_permission`, `chat_close`.
Tryby zgody (`Permission`): `Yolo`, `Ask`, `Edit` i `Read`.
**Polityka zaufania (headless Claude):** wybór lub odkrycie folderu nigdy nie oznacza zaufania do jego kodu ani konfiguracji. Każde uruchomienie Claude `-p` (w `chat.rs` oraz `automations.rs`, także wznowienia, kroki workflow, rozmowy i boty) nigdy nie ładuje ustawień projektu ani lokalnych (hooki, reguły zgód, MCP z projektu). Tryb `Read` dostaje pełną izolację `CLAUDE_ISOLATION` (`--safe-mode`, `--setting-sources ""`, `--strict-mcp-config`, `--disable-slash-commands`); pozostałe tryby `CLAUDE_USER_ONLY` (`--setting-sources user`), więc własne skille, wtyczki i MCP użytkownika działają. Wybór robi `claude_trust_flags`, bez powrotu do słabszych flag.
W Claude: `Yolo` daje `--dangerously-skip-permissions`, `Ask` daje `--permission-mode manual`, `Edit` daje `--permission-mode acceptEdits`, a `Read` pomija `--permission-prompt-tool stdio` i przekazuje `CLAUDE_NO_TOOLS` (`--restricted`, `--tools ""`, `--permission-mode dontAsk`, `--permission-prompts none`); `Chat::answer` dodatkowo odrzuca `allow = true` w trybie `Read`. Rozmowy `Read` bez projektu (puste `cwd`, a w `chat_start` także katalog domowy) uruchamiają się w prywatnym pustym katalogu tymczasowym usuwanym przy zamknięciu.
W Codex: `Yolo` daje `--dangerously-bypass-approvals-and-sandbox`, `Ask` i `Read` dają `--sandbox read-only`, `Edit` daje `--sandbox workspace-write` (zapis tylko w `cwd`).
Zgody sesji `tmux` idą przez hook `PermissionRequest` (patrz `hooks.rs`), a nie przez klawisze: `PermissionGate` w `lib.rs` nigdy nie wysyła `Enter`/`Escape`.
`chat_start` przyjmuje opcjonalny parametr `resume`, sprawdzany przez `valid_session`.
W Claude przekazuje `--resume=<id>`, w Codex `exec ... resume <id>`.
`Chat` zapamiętuje `session_id` z `TurnEnd` i używa go przy kolejnym starcie procesu.
W frontendzie `ChatStore.configure` (`src/lib/chatStore.ts`) zamyka proces po zmianie modelu, wysiłku lub trybu i wznawia ten sam `sessionId`, jeśli agent i folder się nie zmieniły.
`packages/protocol/src/index.ts` ma obecnie `ChatPermission` z wartościami `yolo`, `ask` i `read`, a `CHAT_PERMS` w `src/lib/chatCatalog.ts` pokazuje te trzy tryby.
Tryb `Edit` jest w `chat.rs` i używa go `orchestrator.rs`.
`Config::validate` sprawdza `valid_model` i `EFFORTS` (`minimal`, `low`, `medium`, `high`, `xhigh`, `max`).
Funkcja `redact` maskuje sekrety w `ChatEvent::Error` i `stderr` przed wysłaniem do webview.
Metody `Chats::open`, `send_text`, `answer`, `interrupt`, `close` i `shutdown` służą też innym modułom (`orchestrator.rs`).

**`chat/background.rs`** — Co agent zostawił włączone w tle („W tle: N”), gdy sam o tym mówi: Claude w czacie. Resztę dokłada `shells/`.
Lista pochodzi z wierszy, które Claude wysyła sam: `background_tasks_changed` mówi, co działa teraz, a `task_started`, `task_updated` i `task_notification` dodają polecenie i wynik. Ten plik nie zagląda do procesów i nie wysyła im sygnałów.
Zasady:
- Zatrzymanie to prośba `stop_task` do Claude. Claude odpowiada „success” także na nieznany identyfikator, więc liczy się dopiero jego wiadomość o końcu; bez niej wiersz mówi po 10 sekundach „Nie udało się”.
- Okno podaje tylko identyfikator wiersza z listy. Zablokowany Desk odmawia. Agenci nie mają do tego narzędzia.
- Gdy proces agenta się kończy albo Desk startuje od nowa, polecenia mogą działać dalej, ale nikt ich już nie śledzi. Ich nazwy zostają jako „W tle: ?”, nigdy jako zero. Kończy to człowiek przyciskiem „Ukryj” albo ponowny start komputera. Pomocnik agenta żyje w jego procesie, więc kończy się razem z nim.
- Agent dowiaduje się z następną wiadomością, co zatrzymał właściciel. Dopisek stoi w bloku `<desk-note>`, którego rozmowa nie pokazuje.
- Polecenie, na które czeka odpowiedź, też jest na liście (`answer`), odkąd Claude o nim powie (`task_started` z `is_backgrounded: false`, po kilku sekundach). Znika razem z wynikiem, a gdy trafi do tła, zostaje jako zwykłe. Nikogo nie budzi, więc nie wstrzymuje ani uśpienia czatu, ani wiadomości do Kierownika.
- Podagent, na którego czeka odpowiedź (`local_agent`), jest na liście na tych samych zasadach.
- Podagent ma `model`: z własnych wiadomości (`parent_tool_use_id` i `message.model`) albo z `resolvedModel` w potwierdzeniu startu, a zanim przyjdą, z pola `model` wywołania `Agent`/`Task`. Wywołanie wiąże z podagentem dopiero `task_started`, bo dwa mogą mieć ten sam opis. Gdy nikt go nie podał, zostaje puste. `call` to identyfikator tego wywołania: po nim drzewo sesji znajduje model przy wierszu podagenta.
- Czat z działającym poleceniem nie jest usypiany po 10 minutach (`background_busy`).
- Pobudka, którą agent sam sobie ustawił, daje napis „obudzi się o 20:05” (`wakes_at`). Desk czyta ją z wyników `ScheduleWakeup` (`scheduledFor`), `CronCreate` (`nextFireAt`) i `CronDelete`, bo czat nie ma hooka `Stop`; w terminalu podaje ją `session_crons` z tego hooka. Liczą się tylko jednorazowe: cykliczna nigdy się nie kończy. `ScheduleWakeup` jest zawsze jeden, nowy zastępuje stary.
- Pobudka żyje w procesie agenta i nie wstrzymuje uśpienia. Po uśpieniu nie nadejdzie, więc napis znika. Claude po `--resume` odtwarza jednorazowy cron, ale nie `ScheduleWakeup`, i nie mówi o tym w strumieniu, więc Desk takiego crona już nie pokaże.
- Wyjście poleceń (`get_task_output`, pięć ostatnich linii) idzie tylko do otwartego panelu, nigdy do dziennika ani pliku. W `background.json` w folderze danych są same nazwy: opis od agenta bez sekretów (`automations::redact`), a gdy go nie ma, sam program z polecenia albo identyfikator. Argumenty polecenia zostają na ekranie. Czaty tymczasowe nie zapisują nic, także po zamknięciu.
Komendy Tauri: `background_view`, `background_busy`, `background_lines`, `background_stop`, `background_forget`.
W oknie: `src/lib/background.ts` i `src/components/BackgroundPanel.tsx` (przycisk w nagłówku kafelka, wiersz w drzewie sesji, licznik na pasku stanu). „?” zostaje tam, gdzie Desk nie czyta procesów (Linux, Windows, chmura) albo nie znalazł agenta w terminalu.
Stan „pracuje w tle” to tylko wygląd (`lookOf` w `sessions.logic.ts`): `status` sesji zostaje `idle`, więc powiadomienia, usypianie i Kierownik działają bez zmian.
Znak „droższy” (`src/lib/modelPrice.ts`, `src/components/PriceMark.tsx`) stawia sama cena z `modelBenchmarks.ts`: od 30 USD za 1 mln tokenów wyjścia, dla modeli każdego producenta. Bez znanej ceny nie ma znaku.

**`shells/`** — Polecenia agentów rozpoznane w procesach tego Maca: w terminalach, u agentów, którzy nic o nich nie mówią, oraz to, co zostało po skończonym poleceniu (`serwer &`, `nohup`, demon). `table.rs` czyta system (`libproc`, `sysctl`, `kqueue`), bez uruchamiania `ps`; poza macOS nic nie widzi.
Zasady:
- Agent to główny proces czatu (czat zgłasza go zaraz po starcie, `agent_started`) albo program z `agent_catalog` w drzewie terminala. `kqueue` mówi od razu, że agent coś uruchomił, i Desk zapamiętuje grupę procesów z numerem i dokładnym czasem startu. Dzięki temu wiadomo, czyje jest to, co straciło rodzica, także gdy powłoka trwała ułamek sekundy. Zdarzenia czyta osobny wątek (`listen`), żeby odczyt całej tabeli ich nie wstrzymywał. Powłoka krótsza niż kilka milisekund może mu umknąć; wtedy to, co zostawiła, jest pokazane bez „Zatrzymaj”. Tabela procesów jest czytana co 2 s, bez agentów co 5 s.
- Polecenie to powłoka z `-c` we własnej grupie; u Claude dodatkowo z jego ramką (`shell-snapshots`), u innych bez wejścia od agenta. Serwery MCP rozmawiają z agentem przez wejście, więc nie mają wiersza. Czego Desk nie rozpozna, to jest pokazane bez „Zatrzymaj” (`unsure`).
- Domysł z sesji systemowej terminala, ze środowiska (`DESK_CHAT`, `DESK_SLUG`) albo z folderu pracy też jest bez „Zatrzymaj”. Dotyczy to procesów bez rodzica, których Desk nie widział przy starcie, np. sprzed jego uruchomienia. Bez znanej sesji stoją w grupie „Nie wiadomo, z której sesji”.
- Polecenie w czacie Claude pokazuje `chat/background.rs`; tutaj trafia dopiero to, co po nim zostało.
- Okno podaje id wiersza (`p:N`), nigdy numer procesu. Przed każdym sygnałem Desk czyta na nowo numer, czas startu, użytkownika i grupę. Sygnału nie ma, gdy w grupie jest agent, powłoka kafelka, tmux, Desk albo proces innego użytkownika.
- `SIGTERM`, do 5 s czekania, `SIGKILL`, do 2 s. Cała grupa dostaje sygnał tylko wtedy, gdy jest jednym drzewem; z dwóch serwerów jednego polecenia kończy się tylko wskazany.
- Skończone zostaje na godzinę, gdy zatrzymał je człowiek albo trwało co najmniej minutę. Nic z tego nie trafia na dysk poza nazwą programu w notatce dla agenta czatu. Agent w terminalu nie dostaje notatki i okno mówi to wprost (`deaf`).
- Wiersz z procesów nie wstrzymuje uśpienia czatu ani wiadomości do Kierownika: jego koniec nikogo nie budzi.
Czego nie widać: wnętrza kontenerów i innych komputerów, wyjścia poleceń, a także procesu, który sam odłączył się do własnej grupy i zgubił rodzica między odczytami, jeśli nie ma znacznika ani folderu sesji.

**`chat/parse.rs`** — Dekoduje JSONL z procesów.
Nie zna procesu ani webview.
Łączy identyfikatory narzędzi, zgody i migawek w obrębie tury.
Typ `Turn` buduje zdarzenia `ChatEvent`.

**`brake/`** — Hamulec bezpieczeństwa: pyta przed wysłaniem na obcy adres, płatnością, publikacją i trwałym usunięciem.
Reguły są tylko w `rules.rs`. Sprawdza je hook Claude (`hook.rs`), rozmowa OpenCode i Vibe (`acp.rs`) oraz przeglądarka Deska (`page.rs`).
Opis i granice: [SAFETY_BRAKE.md](SAFETY_BRAKE.md).

**`usage.rs`** — Limity planów agentów.
Czyta tylko pliki lokalne.
Claude daje limity przez status line.
Codex zapisuje je w plikach sesji.
Konto Claude Desk pyta co 5 minut.
Funkcje: `usage`, `run_statusline`, `user_statusline`, `account_windows`, `claude_windows`, `codex_windows`.

**`prompt_ai.rs`** — Ctrl+G w Claude Code przepisuje szkic polecenia.
Skrót w Desku jest w Opcjach (`polish` w `keys.ts`, domyślnie ⌘G). W terminalu Desk zamienia go na Ctrl+G, a w rozmowie woła `chat_rewrite`.
Zamiast edytora otwiera się serwer LLM zgodny z OpenAI.
Ustawienia są w `PromptAi` z `layout.rs`.
Funkcje: `install`, `run`, `save_vpn`, `vpn_endpoint`, `request_body`, `parse_reply`.
Reguły (`DEFAULT_INSTRUCTIONS`, `EXAMPLES`) są te same co w klasycznym Desku: zadania mają szablon z celem, zgodami i stałym zakończeniem, a dalszy ciąg rozmowy, pytania i pomysły go nie mają.
Tylko plik tymczasowego szkicu kompozytora Claude może trafić do modelu: z katalogu tymczasowego albo z prywatnego `/tmp/claude-host-<uid>`. Pozostałe pliki otwiera zwykły edytor. Błąd nie zmienia szkicu.

**`wg_tunnel.rs`** — Tunel WireGuard wewnątrz procesu Deska.
Nie rusza systemowego VPN.
Używa go tylko przepisywanie poleceń.
Funkcje: `parse_conf` i `start`.
Tunel żyje tylko przez jedno przepisanie.

### 3.3 Konta, skille i MCP

**`accounts.rs`** — Kilka kont na agenta.
Konto Claude to folder `CLAUDE_CONFIG_DIR`.
Konto Codex to `CODEX_HOME`.
Konto Gemini to dom dla `GEMINI_CLI_HOME`.
Każdy agent ma też konto wbudowane.
Desk nie widzi hasła ani tokena.
Logowanie dzieje się w kafelku terminala.
Funkcje: `list`, `add`, `rename`, `remove`, `set_default`, `resolve_env`, `env_for`, `usage`, `sync_shared`, `sync_shared_selected`.
`resolve_env` odrzuca nieznane albo należące do innego agenta jawne ID konta.
`sync_shared` wywołuje `sync_shared_selected` z `SyncSelection::global_only()`.
Domyślnie dzieli tylko globalne serwery MCP i globalne skille Claude z zarządzanymi kontami Codex/Gemini i z `<support>/opencode/opencode.json`.
Serwery projektowe (`project_mcp_ids`) wymagają jawnych `account_ids` oraz `include_opencode: false`.
Manifest synchronizacji leży w `<support>/sync-manifest.json` (`SyncManifest`: `mcp_targets`, `skill_targets`, `ManagedSkill`).
Manifest zapamiętuje nazwy serwerów MCP zarządzanych przez Desk w JSON oraz skille (symlink na Unixie, kopia z `dir_fingerprint` na innych systemach).
Kolejna synchronizacja usuwa tylko stare wpisy z manifestu i nie nadpisuje wpisów użytkownika.
Skille wbudowane w Desk (`src-tauri/skills/`, `accounts/skills_hub/builtin.rs`) leżą w `<support>/builtin-skills/`, a każdy agent dostaje dowiązanie (na Windows kopię) w swoim folderze skilli, przy starcie Deska i po dodaniu konta. Robi to tylko zainstalowany Desk, nie wersja deweloperska.
`<support>/builtin-skills.json` pamięta, u kogo skill jest wyłączony i co Desk gdzie położył. Cudzy skill o tej samej nazwie zostaje nietknięty. OpenCode i Grok czytają też folder Claude, więc wyłączenie u nich zapisuje dodatkowo regułę w ich konfiguracji.
Skille od wyglądu (`src-tauri/skills/emil/`, autor Emil Kowalski, MIT) idą tą samą drogą. `SOURCE.md` podaje commit źródła i zmiany Deska, a z `LICENSE` trafia do folderu każdego skilla. Przełączniki w Opcje → Agenci (`design_skills`, `design_skills_set`) zapisują `design_off` i `stopped` w `builtin-skills.json`: zabierają skill wszystkim agentom, nie ruszają ich ustawień ani wyborów z ekranu „Skille i MCP”. Skill użytkownika o tej samej nazwie w `~/.agents/skills` albo w folderze Claude też wstrzymuje wersję Deska u agentów, którzy czytają te foldery.
**Skille i połączenia** (`accounts/skills_hub/share.rs`, polecenia `skills_share_*`, ekran `routes/skills.tsx`): „Daj innym to samo co Claude” dla `codex`, `agy`, `opencode`, `mistral-vibe`, `grok` i `gemini`.
Skill to dowiązanie (na Windows kopia) we własnym folderze agenta; wspólny `~/.agents/skills` Desk tylko czyta (`share/skills.rs`). Wyłączenie skilla, który agent widzi także gdzie indziej, to reguła w jego ustawieniach (`share/rules.rs`).
Wpis MCP każdy agent dostaje w swoim formacie (`mcp_entry.rs`). `<support>/hub-mcp.json` pamięta odcisk wpisu, który zostawił Desk, i tylko taki wpis Desk zmienia lub usuwa. Wpis człowieka o tej samej nazwie to konflikt: zostaje, chyba że człowiek wybierze inaczej.
Klucz przechodzi z pliku do pliku dopiero po zgodzie na to połączenie w tym miejscu (`Consent`). Do okna idzie tylko `key: true`, a do błędów i logów nic.
`<support>/share.json` trzyma pięć ostatnich kliknięć „Daj” do cofnięcia. Może zawierać klucz zastąpionego wpisu, więc ma prawa `0600`. Kopie ustawień agentów (po pięć na plik) są w `<support>/agent-settings-copies`.
W czacie wspólny plik OpenCode dostaje tylko OpenCode. Pozostali czytają własne ustawienia, a rozmowa z wyłączonym połączeniem, które agent ma u siebie, nie ruszy (`check_turned_off`).
Przed zapisem `read_json_object` i `prepare_json_merge` odrzucają uszkodzony lub nieobiektowy JSON, a `replace_block` odrzuca zduplikowane albo niezbalansowane znaczniki w `config.toml`.
`with_store_lock` serializuje transakcje odczyt-modyfikacja-zapis przez `Mutex` w procesie (`store_mutex`) oraz blokadę plikową `acquire_fs_lock` (`.accounts.json.lock`: `flock` na Unixie, plik blokady `create_new` z limitem 10 s poza Unixem).
Zapis `write_atomic` używa unikalnego pliku tymczasowego (`0600` na Unixie), `sync_all` i atomowego `rename` (na Unixie także `sync_all` katalogu).

**`claude_import.rs`** — Odkrywa skille i serwery MCP Claude Code.
Z tych danych robi Universal Skill & MCP Hub.
Nie zwraca surowych sekretów z `env`.
Zwraca tylko ich nazwy (`envKeys`).
Typy: `McpScope`, `McpSpec`, `DiscoveredMcpServer`, `DiscoveredSkill`, `ClaudeImportSummary`.
Funkcje: `discover_all`, `read_mcp_specs`, `literal_credential_reason`, `validate_exportable`, `to_codex_toml`, `try_to_codex_toml`, `to_gemini_json`, `try_to_gemini_json`, `to_opencode_json`, `try_to_opencode_json`, `parse_skill_frontmatter`.
Warianty `try_to_*` przerywają eksport błędem, gdy `url`, `command` lub `args` zawierają dosłowne poświadczenia bez referencji do zmiennej środowiskowej.

**`claude_projects.rs`** — Czyta `~/.claude/projects`.
Każdy podfolder to jedna ścieżka robocza.
Prawdziwą ścieżkę bierze z pola `cwd` transkryptu.
Funkcje: `scan`, `cwd_from_transcript` i `decode_dir_name`.

### 3.4 Automatyzacje i workflow

**`automations.rs`** — Boty i automatyzacje.
Bot to agent, prompt, folder projektu, wyzwalacze i uprawnienia.
Harmonogram to cron 5-polowy w czasie lokalnym.
Stan leży w `automations.json` (zapis atomowy przez `save_store` i `write_private` z `0600` na Unixie).
`BotRunner` uruchamia agenta bez głowicy (`CliRunner` ma limit `RUN_TIMEOUT` 30 minut i używa `ManagedProcess`: grupy procesów na Unixie albo Job Object na Windowsie).
Wyjście stdout i stderr jest ograniczone do `OUTPUT_MAX_BYTES` (64 KiB) przez `TailBuffer` i `drain_bounded`.
Redakcja wyjścia: funkcja `redact` uruchamia `redact_pem_blocks`, `redact_urls`, `redact_key_values` i `redact_tokens` (w `CliRunner::run` i `Automations::finish`).
Zastępuje sekrety tekstem `[REDACTED]`: klucze prywatne PEM, dane logowania i wrażliwe parametry query w URL, wartości dla wrażliwych kluczy i nagłówków (`Authorization`, `Cookie`, `api_key`, `token`, `password`, zmienne `*_KEY`, URL-e z danymi logowania) oraz tokeny (`github_pat_`, `glpat-`, `sk-`, `ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_`, `xox*-`, `AIza`, `npm_`, `hf_`, `AKIA`/`ASIA`, JWT `eyJ...`).
Każdy przebieg trafia do dziennika przebiegów (limit `MAX_RUNS` 200 na bota).
Limit dzienny liczy osobno `daily_counts`, a działające przebiegi śledzi `active_runs`.
Błąd odczytu lub wyższa wersja `automations.json` ustawia `init_error`, blokuje zapis i wysyła zdarzenie `automations://error`.
Funkcje: `templates`, `start`, `due_fire`, `cli_command`, `now_ms`.
Typ `Automations` ma m.in. `create`, `update`, `delete`, `set_paused`, `run_blocking`, `due`, `try_due`, `fire_event` i `init_error`.
Komendy Tauri: `automations_list`, `automations_create`, `automations_update`, `automations_delete`, `automations_pause`, `automations_run_now`, `automations_wake`, `automations_look`, `automations_week`, `automations_runs`, `automations_templates`.
Zdarzenia wysyłane do `main`: `automations://run` (`AUTOMATIONS_RUN_EVENT`) i `automations://error`.

**`workflow.rs`** — Model przepływów wielu agentów.
To tylko model i planowanie.
Przepływ to graf skierowany.
Węzeł może działać w trybie `worktree`, `read-only` albo `full`.
Pole `task` trzyma pierwszy prompt węzła.
`NodeStatus` obejmuje `Pending`, `Running`, `Completed`, `Waiting`, `Paused`, `Failed`, `Stopped` i `Rejected`.
Funkcje: `validate`, `ready_nodes`, `topo_order`, `apply_event`, `load_workflows`, `save_workflows`.
Typ `BusLog` trzyma ruch między agentami.
Moduł nie uruchamia procesów; robi to `orchestrator.rs`.
Typy są zgodne z `WorkflowNode` i `AgentBusMessage` z `packages/protocol`.

**`orchestrator.rs`** — Silnik wykonawczy workflow.
To maszyna stanów za jednym `Mutex<State>` (`Orchestrator`, w stanie Tauri `AppOrchestrator`).
Nie wywołuje efektów ubocznych pod lockiem.
Każda zmiana zwraca kolejkę `Effect` (`Start`, `Send`, `Interrupt`, `Close`, `Status`, `Bus`, `Persist`, `StartFailed`), wykonywaną po zwolnieniu locka przez `effects_ref`.
Stany przebiegu (`RunState`): `Idle`, `Running`, `Paused`, `Done`, `Failed`, `Stopped`.
Trait `Host` izoluje efekty uboczne: `prepare`, `start`, `send`, `interrupt`, `close`, `remove_worktree`, `status`, `bus`.
`TauriHost` używa `chat::Chats` (`open`, `send_text`, `answer`, `interrupt`, `close`) i uruchamia tylko agentów `claude` i `codex`.
Prośby o zgodę (`ChatEvent::PermissionRequest`) z węzła workflow są odrzucane z osobnego wątku, żeby nie zakleszczyć locka czatu.
Dla węzłów w trybie `NodeMode::Worktree` funkcja `create_worktree` tworzy gałąź `wf/<workflow>-<node>` z `HEAD` projektu w `<rodzic projektu>/<nazwa projektu>-worktrees/<workflow>-<node>`.
Gałąź projektu nie jest ruszana.
`remove_worktree` usuwa folder worktree, a gałąź i commity zostają.
Funkcja `safe_id` sprawdza ID workflow i węzła.
Mapowanie uprawnień (`permission_of`): `NodeMode::ReadOnly` -> `Permission::Read`, `NodeMode::Worktree` -> `Permission::Edit`, `NodeMode::Full` -> `Permission::Yolo`.
`spec` dokłada do promptu sekcje `Handoff` z podsumowań poprzedników i wiadomości człowieka z `bus_send` (`notes`).
`BusLog` trzyma maks. `BUS_MAX` (500) wiadomości na workflow.
Workflow zapisuje się w `<support>/workflows.json`; przy starcie `Orchestrator::new` resetuje węzły przez `reset`.
Metody `Orchestrator`: `new`, `list`, `save`, `delete`, `run`, `pause`, `stop`, `approve`, `bus_send`, `bus_messages`, `shutdown`, `on_event`.
Komendy Tauri: `workflow_list`, `workflow_save`, `workflow_delete`, `workflow_run`, `workflow_pause`, `workflow_stop`, `workflow_approve`, `workflow_bus_messages`, `workflow_bus_send`.
`workflow_run` i `workflow_approve` wymagają odblokowanego Deska.
Zdarzenia wysyłane tylko do `main`: `workflow://status` (`STATUS_EVENT` / `WORKFLOW_STATUS_EVENT`) i `workflow://bus` (`BUS_EVENT` / `WORKFLOW_BUS_EVENT`).

**`router.rs`** — Czysty router trybu `Auto` i magazyn `router.json` (`Store`: `rules`, `rules_version`, `custom_rules`, `log` do 100 wpisów, `savings`, dzienny `ledger` budżetu).
`default_rules()` (wersja `BUILTIN_RULES_VERSION = 3`) definiuje reguły dla `Vision`, `Quick`, `Code` (`Large` osobno od `Small..Medium`), `Review`, `Research`, `Writing` oraz globalny fallback; `mistral-vibe` występuje w regułach zadań z narzędziami i tekstem (`Quick`, `Code Small..Medium`, `Review`, `Writing`, fallback), bez zadań z obrazami (`sees_images("mistral-vibe") == false`, `uses_tools("mistral-vibe") == true`) i bez czołówki `Code Large`.
Przy ładowaniu magazyn z `custom_rules: false` i niższym `rules_version` automatycznie aktualizuje reguły do `default_rules()`, a `custom_rules: true` zostaje bez zmian.
Zwykłe `route()` (boty, workflow, `routing_resolve`) wybiera deterministycznie pierwszą pasującą i dostępną regułę; `automations.rs` w `run_routed` wyklucza `mistral-vibe` dla botów `Read` (brak trybu tylko do odczytu) i `opencode` poza `Yolo`.

**`routing_runtime.rs`** — Adaptery runtime routera: `current_availability` składa listę zainstalowanych CLI, kont, odczytów limitów (`usage`, `accounts::usage`, `agy_spent`), tymczasowych cooldownów w pamięci (`mark_runtime_spent`, 15 min, w tym dla `mistral-vibe`) i wpisów `spent`.
Funkcje: `choose`, `execute_with`, `execute_with_progress`, `limited`, `status`.

**`delegation.rs`** — Dobór agenta, konta, modelu i wysiłku dla podsesji otwieranych przez `open_session` (`suggest`, `decide`, `rules_for`, `payer`, `fit_session`, `why_ask`, `remember`).
Dla reguł domyślnych (`!custom_rules`) bez jawnie wskazanego agenta i konta `route_balanced` grupuje pasujących dostępnych kandydatów w tiery jakości (najtrudniejsze zadania `Code Large` mają w czołówce wyłącznie `claude/opus`, `codex` i `agy`) i w obrębie najlepszego dostępnego tieru równoważy wybór według wolnego miejsca w limitach (`AccountUsage`), ostatnich przydziałów z `router.json` (okno 8 wpisów z 2 h) oraz bieżących rezerwacji w locie (`IN_FLIGHT`, 30 s, czyszczonych w `remember`) dla równoległych `open_session`.
Własne reguły (`custom_rules: true`) oraz jawnie wskazany agent lub konto omijają równoważenie i idą ściśle przez `router::route()`.
Zasada kosztów zostaje niezmieniona: konta z kluczem API nigdy nie są wybierane automatycznie, agenci bez znanych Deskowi abonamentów (np. `mistral-vibe`) wchodzą do automatycznego miksu dopiero po oznaczeniu w `freeAgents` (`Opcje → Orkiestracja`), a `why_ask` nadal wymaga zgody właściciela dla płatnego klucza API i agentów spoza `freeAgents`.
Powód `why` podaje, czemu wybrano tego agenta względem rywali (limity, ostatnie zadania, darmowy status) oraz którzy agenci zostali pominięci i z jakiego powodu (wyczerpany limit, brak obsługi obrazów, nieoznaczony koszt).

### 3.5 Git i przegląd

**`git.rs`** — Aktualna gałąź gita.
Czyta ją z `.git/HEAD`.
Nie startuje procesu `git` przy każdym odpytywaniu.
Zmiana gałęzi to `git switch`.
Funkcje: `git_dir`, `branch`, `branches`, `switch`.

**`github.rs`** — Repo GitHub do klonowania.
Używa CLI `gh`.
Logowanie i wybór ssh/https biorą się z `gh`.
Funkcje: `repos` i `clone`.

**`review.rs`** — Backend ekranu „Przegląd i git”.
Status drzewa roboczego, diffy, staging, odrzucanie, commit.
Historia i PR z `gh`.
Funkcje: `status`, `diff`, `stage_path`, `unstage_path`, `stage_hunk`, `discard_path`, `commit`, `list_commits`, `graph`, `commit_diff`, `list_prs`, `create_pr`, `pr_checks`.
`commit_diff` oddaje listę plików commita bez linii, a linie dopiero dla jednego wskazanego pliku.
Komendy Tauri: `review_status`, `review_diff`, `review_stage_path`, `review_unstage_path`, `review_stage_hunk`, `review_discard_path`, `review_commit`, `review_list_commits`, `review_graph`, `review_commit_diff`, `review_list_prs`, `review_create_pr`, `review_pr_checks`, `review_pr_diff`.

**`ci_return/`** — Nieudane testy z GitHuba wracają same do agenta, który pisał kod.
Wyłączone, dopóki człowiek nie włączy tego dla projektu w „Przegląd i git” (sekcja „Checki”). Agenci nie mają do tego narzędzia.
Podział: `watch.rs` decyduje (czysta logika za cechą `Host`), `report.rs` czyta jedną odpowiedź GraphQL o gałęzi, `message.rs` pisze wiadomość i skraca log, `desk.rs` łączy to z sesjami, gitem, `gh` i Startem.
Zasady:
- Liczy się tylko gałąź z otwartą sesją, której HEAD jest już wypchnięty na github.com pod tą samą nazwą. Starsza zmiana i niewypchnięta poprawka nie dają wiadomości. Sesje prowadzone przez workflow są pomijane.
- Wiadomość idzie dopiero po końcu wszystkich testów zmiany, do sesji, która nie pracuje i nie czeka na odpowiedź, gdy Desk jest odblokowany, a konto ma wolne miejsce. Nazwy testów, linki i log stoją w bloku `<dane-…>` jako dane, po usunięciu sekretów (`automations::redact`).
- Najwyżej trzy próby na gałąź, potem jeden wpis na Starcie z tytułami zmian, które nie pomogły. Licznik zerują udane testy i słowo człowieka w tej sesji.
- Test, który pada też na gałęzi docelowej, nie idzie do agenta. Przebieg anulowany albo bez maszyny GitHuba rusza jeszcze raz bez zużycia próby, a potem czeka na człowieka.
- Gdy agent odpoczywa 30 minut bez nowej zmiany na GitHubie, sprawa trafia do człowieka.
- Do agenta wracają tylko zmiany zrobione na tym komputerze: reflog gałęzi mówi, że commit tu powstał, reflog zdalnej gałęzi, że trafił na GitHuba wypchnięciem stąd, a adres commita zgadza się z ustawionym w folderze. Cudzą zmianę dostaje człowiek (na gałęzi głównej nikt), a jej log nie trafia do agenta i jej przebieg nie jest ponawiany.
- Desk niczego nie scala, nie wypycha i nie zmienia uprawnień sesji.
Stan leży w `ci-return.json` w folderze danych i jest zapisany przed wysłaniem, więc po restarcie nic nie idzie drugi raz. Bez włączonego projektu GitHub nie jest pytany; w toku testów co 2 minuty, po błędzie coraz rzadziej, najwyżej co godzinę.
W ciszy „Kończę na dziś” naprawa działa dalej, a wpis dla człowieka czeka na liście bez powiadomienia.
Komendy Tauri: `ci_return_view`, `ci_return_set`, `ci_return_stop`.

### 3.6 Docker i serwery

**`docker.rs`** — Backend ekranu Docker.
Używa CLI `docker`.
Bez stringów powłoki.
Grupuje kontenery po projektach Compose.
Pokazuje obrazy, wolumeny i statystyki.
Akcje: start, stop, restart, usuwanie zatrzymanych, `compose up` i `compose down`.
Funkcje: `snapshot`, `list_containers`, `list_compose_projects`, `list_images`, `list_volumes`, `list_stats`, `compose_up_project`, `compose_down_project`, `container_logs`, `follow_logs`, `set_project_agent_access`.
Zasady dostępu agentów zapisuje jako JSON (`docker-agent-access.json`) pod blokadą `with_store_lock` i zapisem atomowym `write_atomic`.
`DockerLogs` w `lib.rs` trzyma aktywne strumienie `follow_logs` i zatrzymuje je przy wyjściu.
Komendy Tauri: `docker_snapshot`, `docker_start_container`, `docker_stop_container`, `docker_restart_container`, `docker_remove_container`, `docker_compose_dirs`, `docker_compose_up`, `docker_compose_down`, `docker_container_logs`, `docker_logs_follow`, `docker_logs_stop`, `docker_set_agent_access`.

Każde polecenie idzie do `Engine`: Dockera tego komputera albo serwera z listy (`docker -H <adres>`). Na serwerze zapytania idą równolegle i mają limit 10 s, a akcje 60 s. `compose up/down` i dostęp agentów działają tylko lokalnie. „Wdróż” na serwerze wpisuje `docker -H <adres> compose -p <projekt> up -d --build` do nowego terminala w lokalnym folderze projektu; folder wybiera `deployFolder` w `dockerModel.ts` spośród folderów otwartych sesji i nie zgaduje, gdy pasuje więcej niż jeden.

**`docker_hosts.rs`** — Lista serwerów ekranu Docker (`docker-hosts.json`).
Przyjmuje tylko `ssh://[użytkownik@]serwer[:port]` i `tcp://serwer:port`. Haseł i kluczy nie zna: klucz podaje systemowy `ssh`.
Nieznany identyfikator serwera jest błędem i nigdy nie oznacza lokalnego Dockera.
Komendy Tauri: `docker_hosts_list`, `docker_host_save`, `docker_host_remove`, `docker_host_check`.

**`servers.rs`** — Inwentarz serwerów.
Czyta hosty z konfiguracji SSH.
Usługi na hostach wypełnia późniejszy przebieg Claude albo użytkownik ręcznie w UI.
To czyste parsowanie tekstu.
Klucz prywatny nigdy nie jest czytany.
`known_hosts` jest tylko zliczane.
Funkcje: `parse_ssh_config`, `inventory_from_ssh_config`, `load_inventory`, `save_inventory`, `guess_tags`, `count_known_hosts`.
`lib.rs` czyta `~/.ssh/config` i `~/.ssh/known_hosts` przez `read_ssh_inventory` i zapisuje inwentarz w `<support>/servers.json` (`servers_inventory_path`).
Komendy Tauri: `servers_load`, `servers_scan_ssh`, `servers_save`.

### 3.7 Zdalny dostęp (iroh)

**`remote.rs`** — Telefon łączy się z Desk przez endpoint iroh.
To QUIC, szyfrowane, po kluczu publicznym.
Dostęp włącza się razem z Deskiem, gdy jest sparowany telefon; wyłączony przez właściciela zostaje wyłączony (`<support>/remote-off`), aż kliknie „Nowy kod”. Po Desku, który skończył pracę zablokowany (brak `<support>/desk-open`), dostęp nie wraca sam, bo sama blokada nie przetrwa restartu.
Na LAN to bezpośrednie połączenie.
W internecie działa przebicie dziury albo przekaźnik.
Ramka to długość `u32` big-endian plus JSON.
ALPN to `desk/1`.
Kod warstwami: ramki, `Core`, `Remote`, `Cloudflared`.
`Core` trzyma tokeny parowania i sklep urządzeń (`DeviceStore`).
`Device` ma pole `terminal_access` (`terminalAccess` w JSON), domyślnie `false` przy parowaniu (`DeviceStore::add`).
Metody: `DeviceStore::set_terminal_access`, `DeviceStore::has_terminal_access`, `Core::set_terminal_access`, `RemoteState::set_terminal_access`.
Bez `terminal_access` urządzenie może wywołać tylko `ListSessions`.
Żądania `ReadLines`, `SendText`, `ListPermissions` i `AnswerPermission` zwracają wtedy błąd `forbidden`.
`PermissionRequest` niesie `id` z `hooks::parse_permission_request`.
`PermissionGate` w `lib.rs` (używany przez `AppBridge`) wystawia na liście tylko prośby, na które hook właśnie czeka (`hooks::read_pending_requests`), a `answer` zapisuje decyzję tylko dla tego ID (`hooks::answer_request`).
ID jest nadawane przez hook (`<slug>.<ts>.<pid>`) i wiąże odpowiedź z dokładnie tą prośbą.
Nieznane, przeterminowane, już zużyte albo już obsłużone ID dają błąd; blokada Deska nadal jest sprawdzana przed odpowiedzią.
Zapis urządzeń (`save_devices`) i klucza (`load_or_create_key`, `write_key_new`, `read_existing_key`) wymusza prywatne uprawnienia (`0600` na Unixie, `restrict_windows_acl` na Windowsie) i atomowy zapis.
Obsługa strumieni ma limity `MAX_CONCURRENT_STREAMS` (16), `MAX_MEMORY_BUDGET` (4 MiB), `REQUEST_READ_TIMEOUT` (10 s), `RESPONSE_WRITE_TIMEOUT` (10 s) i `STREAM_STOP_TIMEOUT` (5 s), a `truncate_lines_response` przycina `ReadLines` do `MAX_FRAME`.
`Bridge` łączy `Core` z sesjami Deska.
Kod parowania żyje 5 minut.
Komendy Tauri: `remote_start`, `remote_stop`, `remote_status`, `remote_pairing`, `remote_devices`, `remote_revoke`, `remote_set_terminal_access`, `remote_settings`, `set_remote_settings`, `cloudflared_status`, `cloudflared_start`, `cloudflared_stop`.
Stan urządzeń trafia w zdarzeniu `remote://status`.

### 3.8 System: blokada, kawa, okno, aktualizacje

**`lock.rs`** — Blokada Deska.
Ekran zostaje włączony.
Terminal zostaje widoczny.
Nic nie da się wpisać.
Na macOS to Touch ID albo hasło.
Na Windows to Windows Hello.
Na Linux to hasło przez PAM.
Funkcje w typie `Lock`: `lock`, `unlock`, `is_locked`, `holds_focus`.
Komendy Tauri: `lock_desk`, `unlock_desk`, `is_locked`.

**`pam.rs`** — Hasło konta na Linux.
Ładuje PAM w trakcie działania.
Nie potrzebuje zależności budowania na libpam.
Funkcja `check_password` sprawdza hasło.
Używany tylko na Linux.

**`mac_keys.rs`** — Klawisze ⌘Q i ⌘⇧Q na macOS.
⌘Q usypia sesję.
⌘⇧Q pyta, czy sesję schować, uśpić czy zakończyć.
Funkcja `install` łapie klawisze przed menu.
Wysyła zdarzenie `shortcut` do okna `main`.
Używany tylko na macOS.

**`coffee.rs`** — Kawa trzyma komputer przy życiu.
Poziomy: `Off`, `Awake` i `Lid`.
Strażnik co 20 sekund sprawdza temperaturę i baterię.
Funkcje w typie `Coffee`: `new`, `set`, `status`, `restore_sleep`, `uninstall_helper`, `shutdown`.
Funkcja `spawn_guard` startuje strażnika.
Komendy Tauri: `coffee_status`, `coffee_set`, `coffee_restore`, `coffee_uninstall`.

**`thermal.rs`** — Ochrona przed przegrzaniem.
Wątek w `lib.rs` co 5 sekund podaje typowi `Guard` temperaturę.
`Guard` zwalnia programy w sesjach, steruje wiatrakami i awaryjnie zamraża pracę (SIGSTOP).
Zwalnianie omija powłokę, agentów i edytory, także agentów czatów.
Zatrzymanie awaryjne obejmuje też agentów.
Zamrożoną pracę wznawia tylko użytkownik, wyłączenie funkcji albo zamknięcie Deska.
Plik `desk2-halted-pids` pamięta zamrożone procesy na wypadek awarii.
Gdy działa klasyczny Desk (`classic_runs`), `Guard` niczego nie rusza, bo oba programy widzą te same sesje.
Na Linuksie poznaje go po pliku `/usr/bin/desk` (także w AppImage); Desk 2 to tam `desk-2`.
Komendy Tauri: `thermal_status`, `thermal_resume`.
`Guard` trzyma też kolejkę ciężkich zadań (`heavy/`) i „Potrzebuję mocy”, które zwalnia sesje tak samo jak przegrzanie, na godzinę.
Osobnej straży nie ma: o zwalnianiu i wstrzymywaniu decyduje tylko on.

**`heavy/`** — Płynna praca: ile kompilacji i pełnych zestawów testów z sesji działa naraz.
Ustawienia to pole `smooth` w układzie (tryb i własne limity).
`classify.rs` rozpoznaje ciężkie polecenia i procesy. Jeden plik testów albo test wybrany z nazwy nie czeka.
`gate.rs` to hook `PreToolUse` Claude (`desk-queue.sh`): pyta Deska przez pliki w `desk2-runtime/queue` i czeka na zgodę.
Czas hooka nie liczy się do limitu czasu polecenia, a po czekaniu agent dostaje o nim informację.
Bez działającego Deska hook niczego nie wstrzymuje. Codex i inni agenci nie mają tej bramki.
`Question` zachowuje treść polecenia i `cwd`, a `Work::set_test_reuse` (`TestReuse`) daje czysty punkt zaczepienia pod wspólną pamięć wyników testów (bez budowania drugiej pamięci w Desku).
`queue.rs` wpuszcza po kolei, a `mod.rs` liczy działające zadania po procesach sesji.
`pace.rs` ocenia co kilka sekund, jak radzi sobie komputer: pamięć, użycie procesora, liczbę chętnych programów na rdzeń i czas od ostatniego klawisza.
Poniżej 8% wolnej pamięci nic nowego nie rusza, aż będzie 12%. Gdy nie działa żadne ciężkie zadanie, jedno może ruszyć mimo to.
Przeciążenie to procesor zajęty w 90% i dwa programy na rdzeń. Po 10 s limit spada o jeden, najniżej do 1, a gdy zrobi się luźniej, wraca.
Gdy procesor jest zajęty mniej niż w połowie, obciążenie jest niskie i zostaje co najmniej 20% wolnej pamięci, wchodzi zadanie ponad startowy limit trybu (nie w Płynnym i nie przy własnych limitach).
„Najpierw Ty” tylko obniża pierwszeństwo sesji przy przeciążeniu i obecności użytkownika (nie wstrzymuje nowych zadań — wstrzymują tylko „Potrzebuję mocy”, przegrzanie i brak pamięci). Tryb Pełna moc nie obniża limitu.
Poza macOS Desk nie zna użycia procesora, więc działa tam z tego tylko straż pamięci.
`compilers.rs` ogranicza kompilatory Rusta na całym komputerze przez `build.rustc-wrapper` w `config.toml` Cargo.
Skrypt i limit leżą w `$CARGO_HOME/desk`, więc kompilacje działają też bez Deska. Skrypt czyta limit w trakcie czekania, a po awarii w trakcie „Potrzebuję mocy” sam wraca do zwykłego limitu po godzinie.
Cudza kolejka `rustc-queue` dostaje tylko nowy limit i po wyłączeniu wraca do poprzedniego; po awarii Deska w trakcie „Potrzebuję mocy” przywraca go następny start Deska (`tidy`), jeśli plik nie został zmieniony ręcznie (bez ponownego startu Deska cudzy skrypt nie ma własnego wygasania). Innego programu (sccache) Desk nie rusza.
`shared.rs` przyspiesza nowe worktree na macOS (APFS) przez klonowanie czystego, zgodnego `target/` z tego samego wolumenu (`cp -cRp`, Copy-on-Write) przy tworzeniu worktree i przed pierwszym `cargo` w worktree bez `target/`.
Sprawdza nieblokujący `flock(LOCK_SH | LOCK_NB)` na `.cargo-lock` i `.cargo-build-lock` (nie rusza zajętego wzorca), wymaga APFS na tym samym wolumenie i co najmniej 2 GB wolnego miejsca, klonuje atomowo przez katalog tymczasowy i łagodnie wraca do zwykłej kompilacji w razie przeszkody.
Magazyn wzorców (w `support_dir/shared-targets` oraz na podłączonym dysku worktree w `.desk-shared-targets`) pilnuje limitu miejsca (LRU, 20–100 GB) i daje się wyczyścić komendą `work_shared_clear` bez ruszania `target/` w projektach. Kompilacje działają normalnie bez Deska.
Wersja deweloperska nie dotyka Cargo użytkownika. Próby na własnym folderze: zmienna `DESK_CARGO_TEST_HOME`.
Na Windows nie ma bramki ani kolejki kompilatorów, działa tylko „Potrzebuję mocy”.
Zajęte miejsce liczy tylko `work_shared_usage`, o które pytają otwarte Opcje: w osobnym wątku, najwyżej raz na minutę po zmianie i raz na 10 minut bez zmiany. `work_status` nie czyta dysku, bo pasek pyta o niego co 3 s, a w tym czasie stoi kolejka. Limitu pilnuje `prune_store`, które liczy samo.
Komendy Tauri: `work_status`, `work_power`, `work_shared_clear`, `work_shared_usage`.

**`cloud/`** (`mod.rs`, `measure.rs`, `runner.rs`, `runs.rs`, `claude.rs`, `result.sh`) — Zgoda na chmurę, pomiar zużycia limitów, wybór miejsca dla sesji oraz cykl życia zadań w chmurze.
Zgody i zasady leżą w `cloud.json`, osobno dla głównego folderu projektu (worktree używa zgody swojego projektu przez `discovery::project_of`) i usługi. Brak pliku albo uszkodzony plik to brak zgody.
Zgodę daje tylko właściciel w oknie. `cloud_consent` nie może trafić do narzędzi agentów w `mcp.rs`.
`decide` / `assess` domyślnie zostawia pracę na komputerze. Chmurę wybiera, gdy `heavy::View.full` (odczyt z `fresh = true`) pokazuje zajętego Maca, zadanie się nadaje, jest zgoda i zapas limitu z `accounts::usage`, a zmierzony w `cloud-meter.json` koszt jest najwyżej o 10% większy.
Bez pomiaru albo bez zadania „Auto” zostawia sesję na komputerze. Opcje chmury widać tylko dla dostawcy, którego `ready` potwierdził na tym komputerze (sprawdzane w tle co 10 minut).
`runner.rs` definiuje granicę `Provider`, stany zadania i odbiór wyniku: `receive_branch` tworzy nową gałąź `chmura/…` przez tymczasowy indeks, bez ruszania bieżącej gałęzi i plików. Scala tylko właściciel przyciskiem, do czystego folderu. „Pokaż zmiany” otwiera „Przegląd i git” z tą gałęzią tylko do odczytu (`review_diff` z parametrem `branch`).
`runs.rs` prowadzi zadania w tle (`watch`): start, odpytywanie, wznowienie po odnowieniu limitu, najwyżej jedna automatyczna ponowna próba. Stan przeżywa restart w `cloud-runs.json`. Zgoda jest sprawdzana jeszcze raz tuż przed wysłaniem.
`claude.rs` to dostawca Claude. Wysyła jednorazową kopię samego HEAD (bez historii, zdalnych, niezapisanych zmian i plików z sekretami, także tych zatwierdzonych), uruchamia `claude --cloud` w ukrytym terminalu i odpowiada tylko na dwa znane pytania o tę kopię; każde inne kończy start komunikatem.
Wynik wraca bez GitHuba: kopia ma hak `.claude/settings.json`, który po każdej turze wypisuje zmiany (`result.sh`) do zapisu rozmowy. Desk pobiera zapis przez `claude --teleport` w pustym folderze i przerywa przed zapytaniem modelu, więc odbiór nie zużywa limitu. Zmiany większe niż mieści hak dają stan błędu z linkiem do sesji.
Komendy Tauri: `cloud_status`, `cloud_rules`, `cloud_consent`, `cloud_decide`, `cloud_runs`, `cloud_run_action` oraz parametr `place` w `open_session`.

**`memory.rs`** — Zajęta pamięć komputera (macOS, Linux, Windows).

**`fans.rs`, `fan_control.rs`, `smc.rs`, `core_temps.rs`** — Wiatraki i czujniki na macOS.
Zapis do SMC wymaga roota, dlatego robi go osobny program z `fans-helper/`.
`build.rs` buduje go jako `binaries/desk-fans`.
Program i wpis w sudoers są wspólne z klasycznym Deskiem.
Komendy Tauri: `fans_info`, `fans_install`, `fans_uninstall`.

**`cpu.rs`** — Użycie procesora do panelu na dolnym pasku.
Komenda Tauri: `cpu_details`.
Obok stoi karta graficzna (`gpu.rs`, bez hasła: IOKit, liczniki Windowsa, sterownik na Linuksie; bez odczytu panel pisze „brak odczytu”): całość co 5 s razem z temperaturą, programy tylko przy otwartym panelu. Co grzeje, rozstrzyga `heatSource` w `lib/thermal.ts`: komputer jest gorący od progu z Opcji, a winne jest to, co pracuje w co najmniej 50%.

**`admin.rs`** — Polecenia z hasłem administratora, dla kawy i wiatraków.

**`window_place.rs`** — Okno wraca tam, gdzie było zamknięte.
Pozycja i rozmiar leżą w `window.json`.
Funkcje: `file`, `restore` i `save_soon`.

**`dropdown.rs`** — Okno schowane pod górą ekranu.
Wywołuje je skrót globalny.
Na macOS to ⌘`, inaczej Ctrl+`.
Funkcje: `apply`, `toggle`, `leave`, `blurred`, `resized`, `moved`.
Komendy Tauri: `dropdown_apply` i `dropdown_leave`.

**`update.rs`** — Podpisane aktualizacje przez `tauri-plugin-updater` (bez CLI `gh`).
Endpoint: `https://github.com/knehrybecki/desk2/releases/latest/download/latest.json`.
Porównanie wersji to pełny SemVer 2.0.0 z obsługą prerelease (`2.0.0-alpha.1 < 2.0.0-alpha.2 < 2.0.0-alpha.10 < 2.0.0-beta.1 < 2.0.0`; wydanie stabilne nigdy nie przeskakuje do prerelease).
Buildy prerelease odkrywają nowsze wydania prerelease przez publiczne API GitHub Releases (`select_prerelease_manifest`), a sam manifest i paczka są zawsze weryfikowane podpisem przez `tauri-plugin-updater` (`pubkey`).
Gdy w buildzie zabrakło sekretu `TAURI_SIGNING_PRIVATE_KEY` (`DESK_UPDATER_SIGNING_MISSING=1` z `build.rs`) albo `plugins.updater.pubkey` jest placeholderem, `update_check` zwraca `unavailable` z czytelnym powodem (nigdy nie udaje `upToDate` i nie inicjalizuje wtyczki z błędnym kluczem).
Na Linuxie poza AppImage (np. `.deb`) oraz w buildzie deweloperskim `installable` wynosi `false`. Dla `.deb` UI prowadzi prosto do nowego pakietu na procesor tego komputera, w pozostałych przypadkach do GitHub Releases.
Funkcje: `check`, `install`, `parse_version`, `is_newer_version`, `updater_availability`, `select_prerelease_manifest`, `install_support`.
Komendy Tauri: `update_check` i `update_install` (wymaga odblokowanego Deska).
Podczas pobierania `install` wysyła zdarzenie `update://progress` (`downloaded`, `total`, `finished`), najwyżej raz na procent; pokazują je Opcje i okno nowej wersji.

### 3.9 Start i wspólne

**`lib.rs`** — Punkt wejścia biblioteki.
Funkcja `run` buduje aplikację Tauri.
Rejestruje wtyczki, komendy i zdarzenia okna.
Stan aplikacji to typ `App`.
`AppBridge` łączy telefon z sesjami.
Komendy są zebrane w `generate_handler`.

**`main.rs`** — Punkt wejścia binarki.
Rozróżnia `--desk-hook`, `--desk-statusline`, `--desk-prompt-editor`, `--desk-browser-start` i `--desk-browser-mcp`.
Inaczej wywołuje `desk_lib::run`.

**`env.rs`** — Środowisko startowe aplikacji.
Ustala katalog wsparcia, gniazdo tmux oraz tryb `dev`/`stable` na podstawie identyfikatora z konfiguracji Tauri, `cfg!(debug_assertions)` i `DESK_DEV=1`.
Ustala dom i powłokę użytkownika.
Funkcje: `support_dir`, `home`, `user_shell`, `claude_bin`, `init`, `configure_from_identifier`, `is_dev`, `is_dev_build`, `data_dir_name`, `tmux_socket_name`, `tmux_socket`, `identifier_for`, `single_instance_lock_id`.
Zmienna `DESK_SUPPORT_DIR` nadpisuje katalog wsparcia.
Desk z AppImage zostawia sobie środowisko paczki (bez jej folderów w `PATH`), ale nie oddaje go dalej: `front_check::background::command` i `background::pty_command` zdejmują je z każdego programu spoza `$APPDIR`, a `Tmux::clean_global_env` z działającego serwera tmux. Nowe programy uruchamiaj tylko przez te funkcje.

**`layout.rs`** — Trwały układ i opcje w `layout-desk2.json`. Przy pierwszym starcie import z `layout.json` bez modyfikowania oryginału.
Kolor projektu z listy to numer w `colors`. Własny kolor (`projectColors`, `#RRGGBB`) i ikona (`projectIcons`, id z `projectIcons.ts`) mają osobne mapy: starszy Desk uznałby tekst w `colors` za uszkodzony plik.
Pola: pasy, autostart, foldery własne, agenci własni, komendy `run`, `PromptAi`.
Funkcje: `load` i `save`.
Domyślnie 4 pasy.

**`i18n.rs`** — Język komunikatów z Rust.
Źródłem jest `layout.language`.
Domyślnie polski.
Funkcje: `set` i `english`.
Makro `tr!` wybiera polski albo angielski tekst.

**`drag.rs`** — Ścieżki plików upuszczonych na okno.
Na macOS czyta schowek drag.
Inaczej zwraca pustą listę.
Funkcja `paths`.

### 3.10 Artefakty (`artifacts/`)

Artefakt to makieta, dokument albo obraz, który agent zapisał, żeby właściciel mógł go obejrzeć.
Formaty: HTML (jeden samodzielny plik), Markdown, SVG, PNG, JPEG, GIF i WebP.
Wszystko zostaje na tym komputerze: nic nie jest wysyłane i nie ma publicznych linków.

**`store.rs`** — Dane w `<support>/artifacts/<id>/`: `meta.json` i jeden plik na wersję (`<n>.<rozszerzenie>`).
Każda zmiana to nowa wersja; starsze zostają, a przywrócenie zapisuje starszą treść jako najnowszą.
Ta sama treść nie tworzy wersji.
`baseVersion` odrzuca zapis na podstawie wersji, która nie jest już najnowsza.
Limity: 5 MB na tekst, 15 MB i 16384 px na obraz, 200 wersji, 2 GB na wszystko razem.
Przed zapisem `automations::redact_markup` zakrywa klucze i hasła (`[REDACTED]`), nie psując HTML.

**Stan makiety** (`review`, `accepted`, `changes` z uwagą, `cancelled`) to decyzja właściciela o najnowszej wersji.
`cancelled`: właściciel zrezygnował. Makieta nigdzie nie czeka, ale zostaje ze wszystkimi wersjami. Desk do 2.0.20 nie zna tego stanu i pomija taką makietę na liście; pliki zostają nietknięte.
Ustawia go tylko komenda okna `artifact_decide` i jej odpowiednik ze sparowanego telefonu; żadne narzędzie ani plik agenta tego nie potrafi.
Nowa wersja zawsze znowu czeka na ocenę.
To granica narzędzi, nie systemu: agent bez piaskownicy działa na koncie właściciela i mógłby zmienić pliki Deska na dysku.

**`news.rs`** — Decyzję właściciela Desk sam wysyła sesji, która zapisała makietę.
Czeka ona w `meta.json` (`news`), aż sesja ją dostanie, więc przetrwa restart i zamkniętą sesję; przez pierwsze 3 sekundy można ją cofnąć bez śladu.
Adresat to autor wersji, a gdy jego sesja jest zamknięta, jej Kierownik (`author.lead`, zapisany razem z wersją). Gdy i jego nie ma, decyzja czeka.
Nazwy sesji wracają do użycia, dlatego `state/<slug>.born` mówi, od kiedy nazwa należy do obecnej sesji: późniejsza niż wersja nic nie dostaje.
Do czatu wiadomość idzie przez kolejkę okna (`decision` w `src/phone/bridge.ts`, raz na `key`), do terminala przez wklejenie, tak jak zadanie Kierownika.
Zaczyna się od `[Desk: decyzja właściciela o makiecie]`. Tekstu z tym początkiem Desk nie przyjmie od agenta w żadnym narzędziu, które pisze do innych sesji, a nazwa makiety jest w niej jednym cytatem.
Granica jest ta sama co wyżej: agent bez piaskownicy może wpisać taki tekst do cudzego terminala poza Deskiem. Stan sprawdza się w `read_artifact`.

**`tools.rs`** — Narzędzia MCP serwera `desk`: `save_artifact`, `list_artifacts`, `read_artifact`, `restore_artifact`.
Agent widzi tylko artefakty swojego projektu; worktree to ten sam projekt (`discovery::project_of`).
Pole `file` przyjmuje pliki tylko z folderu sesji, po rozwinięciu dowiązań.

**`folder.rs`** — Droga dla agentów bez narzędzi: `.desk/artifacts/` w projekcie, z podfolderami `makiety/`, `dokumenty/` i `inne/`.
Desk sprawdza foldery co 3 sekundy; nowy plik staje się artefaktem, a zmieniony nową wersją.
Najnowsze wersje innych agentów Desk wpisuje do folderu, a stany i uwagi właściciela do `README.md`.
Folder ma własny `.gitignore`, więc nic z niego nie trafia do repozytorium.

| Agent | Droga |
| --- | --- |
| Claude, Codex, Gemini (terminal i czat), Antigravity (czat) | narzędzia MCP |
| OpenCode (terminal i czat), inne czaty ACP | narzędzia MCP, ale tylko te cztery i `make_picture` (3.11) |
| Pi, Grok (terminal) | folder; Desk mówi o nim agentowi przy starcie |
| Antigravity, Aider, Cursor i pozostałe (terminal) | folder; agent dowiaduje się o nim od właściciela |

**`page.rs`** — Podgląd idzie własnym schematem `deskartifact://localhost/<id>/<wersja>/<live|still|thumb>` do ramki z `sandbox="allow-scripts"` (karta w rozmowie, `still`: bez skryptów).
Miniatura na ekranie Makiety (`thumb`) uruchamia skrypty tylko strony, która bez nich byłaby pusta (`drawn_by_script`), z tymi samymi regułami co `live`.
CSP strony nie pozwala na żaden adres, a brak własnego originu odbiera ciasteczka, pamięć przeglądarki i dostęp do okna Deska.
Tauri uznaje każdy zarejestrowany schemat za lokalny, więc uprawnienia (`capabilities`) nie zatrzymałyby polecenia z ramki.
Zatrzymuje je klucz IPC, którego ramka na macOS nie dostaje, a most i WebRTC są zabierane skryptem w każdej ramce (`page::plugin`).
W WebView2 skrypty startowe z kluczem trafiają do wszystkich ramek, dlatego poza macOS skrypty stron HTML są wyłączone (`LIVE_SCRIPTS`).
`<link rel="preconnect">` i `dns-prefetch` nie podlegają CSP; zamyka je reguła treści WebKita, która blokuje w oknach Deska wszystkie pingi (`hints.rs`).
Schemat odpowiada tylko oknom `main` i `session-*` i tylko odblokowanemu Deskowi.

Sprawdzenie izolacji w prawdziwym oknie, po każdej zmianie `page.rs`, `hints.rs`, CSP albo wersji `tauri`/`wry`:

1. Uruchom `nc -lk 127.0.0.1 47999`.
2. Zapisz `src/artifacts/hostile.html` jako makietę i otwórz ją w próbnym Desku, w panelu, w dużym oknie i na płótnie ekranu Makiety.
   Próbny Desk ma mieć wbudowany interfejs: z serwera Vite okno nie dostaje CSP z `tauri.conf.json`, a to jego `frame-src` nie pozwala stronie przejść pod inny adres.
3. Każda linia listy ma zaczynać się od `closed`, nikt nie może połączyć się z portem, a makieta, która próbuje sama się zaakceptować, ma dalej czekać na ocenę.

**`host.rs`** — Łączy to z aplikacją: komendy `artifact_list`, `artifact_decide`, `artifact_restore` i zdarzenie `artifact://changed`.

Interfejs jest w `src/routes/artifacts/`: `found.ts` znajduje zapisy w turach rozmowy, `ArtifactCard` to karta, a `ArtifactViewer` widok z wersjami i oceną, wspólny dla panelu obok rozmowy (`ArtifactPanel` w `FilePanelLayout`) i dużego okna.
Otwarty jest zawsze jeden artefakt w jednym miejscu (`artifactData.ts`); ostatni wybór miejsca pamięta `desk2.artifact.place`, a ekran bez panelu otwiera okno.
Panel stoi w miejscu przeglądarki obok sesji: strona otwarta obok zamyka artefakt, a po jego zamknięciu przeglądarka wraca.
Makieta HTML dostaje ramkę wielkości okna komputera (1600×1000) i jest skalowana, więc nie wie, jak wąski jest panel (`pageSize.ts`).
Po wczytaniu strona podaje swój rozmiar wiadomością `deskArtifact` (skrypt Deska w `page.rs`); okno bierze z niej tylko dwie liczby, raz i tylko od tej ramki.
Decyzja dotyczy wersji, którą właściciel ma przed oczami; nowsza nie podmienia jej sama.
Strona działa w tym samym procesie co okno, więc nieskończona pętla w jej skrypcie zatrzyma Deska.
Po ponownym starcie taka strona otwiera się bez skryptów (`desk2.artifact.running` w `localStorage`: jedna linia na każdą stronę, która wtedy działała).

Ekran „Makiety” (`MockupsView`, trasa `/makiety`) pokazuje artefakty wszystkich projektów; znak na jego ikonie liczy `Shell` z tej samej listy.
Miniatury ze skryptami startują po dwie naraz i tylko te, które widać.
Zwykłe zamknięcie Deska (`host::quit`) uprzedza okna zdarzeniem `desk-goodbye`, żeby działające wtedy strony nie wyglądały na te, które go zawiesiły; okno, które wisi, tego nie usłyszy.
Po nagłym zamknięciu ekran mówi, że pokazuje makiety bez skryptów, i jednym przyciskiem uruchamia je znowu.

**Płótno** (`MockupCanvas`, `Canvas`, `canvasModel.ts`): makiety jednego projektu leżą jako ramki 1600×1000.
Dopóki właściciel nie jest w środku, na stronie leży osłona, a ramka jest `inert`, więc każdy gest dotyczy płótna; widać wtedy miniaturę `thumb`.
Po wejściu na miniaturze staje ramka `live`; trzy ostatnio odwiedzone działają dalej, starsze znów są miniaturami.
Widok jest rysowany poza Reactem jedną transformacją, a własną warstwę ma tylko w ruchu: po zatrzymaniu WebKit rysuje strony od nowa w tym powiększeniu, więc są ostre.
Ułożenie, przybliżenie i miejsce pamięta `desk2.canvas:<projekt>` w `localStorage`.
Esc wciśnięty w stronie dociera do okna jako `{deskArtifact: "leave"}` ze skryptu Deska w każdej ramce (`FRAME_GUARD`); okno przyjmuje go tylko od strony, w której właściciel jest, i od ramek w niej.

### 3.11 Obrazki w rozmowie (`pictures/`)

Agent prosi o obrazek narzędziem `make_picture` serwera `desk`; mają je te same sesje co `save_artifact`. Gotowy obrazek jest artefaktem.

**`mod.rs`** — Definicja narzędzia, wybór drogi i liczenie. Najpierw Antigravity; Codex tylko wtedy, gdy go nie ma, nie jest zalogowany albo skończył mu się limit. Inny błąd kończy prośbę, bo druga próba tylko powtórzyłaby koszt.
Obrazki powstają po jednym. Liczbę na rozmowę trzyma `pictures.json`; jest rezerwowana przed rysowaniem i oddawana tylko wtedy, gdy nikt nie zaczął rysować. Wykorzystany limit jest pamiętany do swojego końca albo przez godzinę.
Pierwsza linia błędu jest dla właściciela, druga mówi agentowi, co zrobić zamiast obrazka.

**`run.rs`** — Uruchamia program bez okna w nowym, pustym folderze i zatrzymuje całe jego drzewo procesów po 160 s, po przerwaniu agenta i po każdym kroku, który nie jest rysowaniem.
Opis jest daną: idzie w JSON-ie przez wejście programu, nigdy w wierszu poleceń, a `@` jest zamieniane, bo programy czytają po nim pliki.
Antigravity dostaje własnego agenta `desk-picture` z jednym narzędziem `generate_image`, ścisłe uprawnienia i zakaz poleceń, stron, MCP i plików. Desk sprawdza w zdarzeniu `init`, że to ten agent; lista `tools` w tym zdarzeniu wymienia wszystkie narzędzia programu, nie tylko jego.
Codex działa z `--ephemeral`, w piaskownicy tylko do odczytu i z wyłączonymi funkcjami z `CODEX_OFF`. Nieznanej funkcji Codex nie przyjmuje, więc najpierw Desk czyta `codex features list`. Konta z kluczem API są pomijane.
Desk bierze jeden plik z folderu tej jednej rozmowy programu (`brain/<id>/`, `generated_images/<id>/`), nie idzie za dowiązaniem i sprawdza treść, rozmiar i wymiary.

**`host.rs`** — Łączy to z aplikacją: `picture_view` (JPEG w szerokości okna) i `picture_save` (kopia do `obrazki/` albo `pictures/` w projekcie, bez nadpisywania).
W czacie krok narzędzia rozpoznaje `src/lib/madePicture.ts`, a rysuje `PictureCard`. Telefon dostaje blok `picture`, czyta obrazek akcją `picture` ze ścieżką `artifact:<id>` i zapisuje go akcją `savePicture`.

Prawdziwa próba, która zużywa limit konta: `DESK_PICTURE_WAY=agy DESK_PICTURE_SAYS="…" DESK_PICTURE_OUT=<plik> cargo test --lib -- --ignored --nocapture --exact pictures::run::tests::a_real_picture`.

## 4. Frontend

Punkt wejścia to `src/main.tsx`.
Ustala React Query i router.
Router jest w `src/router.tsx`.
Używa historii hash.
Każdy ekran ma ścieżkę w `src/lib/nav.ts`.

| Ścieżka | Widok |
| --- | --- |
| `/` | `StartView` |
| `/sessions` | `SessionsView` |
| `/rozmowa` | `ConversationsView` |
| `/pliki` | `FilesView` |
| `/workflow` | `WorkflowView` |
| `/przeglad` | `ReviewView` |
| `/automations` | `AutomationsView` |
| `/glos` | `GlosView` |
| `/skills` | `SkillsHubView` |
| `/accounts` | `AccountsView` |
| `/remote` | `RemoteView` |
| `/serwery` | `ServersView` |
| `/docker` | `DockerView` |
| `/settings` | `SettingsView` |

Wszystkie 14 tras jest podpiętych w `src/router.tsx`.
W `src/lib/` są też symulatory przeglądarkowe używane poza Tauri: `chatFixture.ts`, `workflowFixture.ts` i `voiceFixture.ts`.

**`src/lib/childReports.ts`** — Budzi sesję w trybie Kierownika, gdy sesja, którą otworzyła, skończyła, padła albo o coś pyta. Wiadomość idzie przez zwykłą kolejkę czatu (`messageQueue.ts`), a cytaty z podsesji są w niej danymi, nie poleceniami.
Zasady:
- Zdarzenia z 4 sekund (`SETTLE_MS`) tworzą jedną wiadomość. Tuż przed wysłaniem Desk sprawdza tło podsesji, ich commity i limit konta Kierownika. Brak odpowiedzi w 10 sekund nie wstrzymuje wiadomości.
- Czat z otwartym poleceniem w tle (`background_view`, przy zablokowanym Desku `background_busy`) liczy się jako pracujący, bo koniec polecenia sam obudzi agenta. Po 15 minutach od końca odpowiedzi (`QUIET_MS`), a najpóźniej po godzinie od pierwszego czekania na to polecenie (`LONGEST_MS`), wiadomość idzie z dopiskiem, co jeszcze działa. To samo polecenie drugi raz już nie wstrzymuje. Błąd i pytanie nie czekają.
- Terminal z Claude mówi o swoim tle hookiem `Stop`: `background_tasks` z jego danych trafia do `SessionState.background` (`hooks.rs`), tylko to, co samo się kończy i budzi agenta (bez obserwacji trzymanych przez serwery MCP). Powiadomienie `idle_prompt` minutę później nie nadpisuje takiego zapisu w pliku stanu. Ten sam stan daje „pracuje w tle” w drzewie i w palecie. Zaplanowana pobudka (`session_crons`, trafia do `SessionState.wakesAt`) zmienia tylko napis i nie wstrzymuje wiadomości do Kierownika.
- Inni agenci i stan „W tle: ?” nie wstrzymują niczego. Claude w terminalu wstrzymuje tak jak czat, tym, co podał jego hook `Stop` (niżej).
- Są dwa liczniki, oba od ostatniego słowa właściciela: 5 wiadomości bez postępu (`MAX_ROUNDS`) i 30 w ogóle (`MAX_TOTAL`). Postęp to nowy commit w folderze podsesji albo zamknięta podsesja; przeniesienie na inne konto nim nie jest. Ostatnia wiadomość mówi, który licznik się skończył.
- Liczniki wynikają z rozmowy Kierownika. Numer wiadomości stoi w jej treści, bo po restarcie wracają tylko najnowsze tury. Czas ostatniego postępu jest w `localStorage` (`desk.childProgress`).
- Commity podaje `child_commits`: czas ostatniego commita z dziennika gita (`logs/HEAD`, `git::last_commit`), bez uruchamiania `git`. Pobranie cudzych zmian, zmiana gałęzi i `--amend` się nie liczą. Commit zrobiony w innym folderze niż folder podsesji nie jest widoczny.
- Gdy limit konta Kierownika jest wyczerpany, wiadomość czeka, a Desk sprawdza limit co 5 minut.

### 4.1 Runtime szablonów `dc`

Katalog `src/dc` to runtime szablonów mockupów.
Szablon to zwykły HTML.
Dodatkowe znaczniki: `<sc-if>`, `<sc-for>` i otwory `{{path}}`.

- `parse.ts` — `parseTemplate` i `templateOf` zamieniają szablon w drzewo `DcNode`.
- `render.tsx` — `renderTemplate` zamienia drzewo w React.
- `logic.tsx` — `DCLogic` trzyma `props` i `state`.
  `renderVals` podaje dane do szablonu.
  `DcView` łączy szablon z klasą logiki.
  `compile` buforuje sparsowane szablony.
- `useTr.ts` — tłumacz dla polskich literali szablonów.

Szablony i logika są w `src/routes/dc`.
Paruje się `*.tpl.html` z `*.logic.ts`.
Dotyczy: `sessions`, `rozmowa`, `files`, `workflow`, `review`, `automations`, `glos`, `skills`, `accounts`, `remote`, `servers`, `docker` i `options`.
`settings.tsx` używa szablonu `options`.
Wspólny panel czatu (`src/components/chat/ChatPane.tsx`) używa pary `chat.tpl.html` i `chat.logic.ts` z `src/components/chat/`.

### 4.2 Ekrany Serwery, Pliki i Głos

**Serwery (`/serwery`)** — Pliki: `src/routes/servers.tsx`, `src/routes/serversModel.ts`, `src/routes/dc/servers.logic.ts` i `src/routes/dc/servers.tpl.html`.
Używa komend `servers_load`, `servers_scan_ssh` i `servers_save`.
`mergeSshScan` odświeża metadane z `~/.ssh/config` i zachowuje istniejące tagi oraz usługi.
`layoutTopology` liczy węzły i krawędzie mapy hostów (w tym `proxyJump`).
Terminal SSH otwiera sesję `shell` z `formatSshCommand` tylko gdy przechodzi `isSafeSshAlias`.
Strumień zdarzeń (`seedTouchFeed`, `buildNextTouchEvent`) i przełączniki dostępu agentów (`accessMap`) działają lokalnie w stanie widoku.

**Pliki (`/pliki`)** — Pliki: `src/routes/files.tsx`, `src/routes/filesModel.ts`, `src/routes/dc/files.logic.ts` i `src/routes/dc/files.tpl.html`.
Używa komend `project_files`, `project_dir`, `search_files`, `preview_file`, `read_text`, `write_text`, `open_preview`, `native_place`, `preview_visible`, `preview_close`, `preview_nav`, `open_file`, `reveal_path` i `open_external`.
`filesModel.ts` klasyfikuje pliki (`classifyFile`, `isEditableKind`, `isNativePreviewKind`), buduje drzewo (`buildTreeNodes`, `mergeDirEntries`, `filterTreeNodes`), parsuje Markdown (`parseMarkdownBlocks`, `resolveMarkdownLink`), CSV/TSV (`parseDelimitedRows`) i kod (`tokenizeLine`) oraz obsługuje historię bufora (`putBufferSource`, `stepBufferHistory`).
Dla plików tekstowych najpierw woła `preview_file`, ukrywa natywne webview (`preview_visible(false)`), a potem czyta i zapisuje treść przez `read_text` i `write_text`.
Natywne webview pokazuje obrazy, PDF, HTML oraz strony WWW (`open_preview`).
Widok słucha zdarzenia `preview-login`.
Ostatnie pliki leżą w `localStorage` pod kluczem `desk.files.recent.v1`.

**Głos (`/glos`)** — Pliki: `src/routes/glos.tsx`, `src/routes/glosModel.ts`, `src/routes/dc/glos.logic.ts` i `src/routes/dc/glos.tpl.html`.
`api.ts` woła komendy `voice_start`, `voice_stop`, `voice_model_status`, `voice_model_download` i słucha zdarzeń `voice://level`, `voice://partial`, `voice://final`, `voice://download` (stałe w `packages/protocol/src/index.ts`).
W backendzie Rust (`apps/desktop/src-tauri/src`, `lib.rs`, `build.rs`) nie ma jeszcze modułu `voice.rs` ani komend `voice_*`.
Poza Tauri symuluje je `src/lib/voiceFixture.ts`.
`GlosView` podpina też `cycleCoffee` (`coffee_status` i `coffee_set`) oraz `triggerDeskLock` (`lock_desk`) z `src/gestures/deskActions.ts`.
Przycisk zapisu twarzy (`learnFace`) pokazuje tylko komunikat i niczego nie odblokowuje.
`glosModel.ts` trzyma katalogi `MODELS`, `SPEECH`, `GESTURES`, `GROUPS`, `POSES` oraz funkcje `skeleton`, `voiceCommands`, `matchVoiceReaction` (przez `parseCommand`), `speechModelRows` i `buildPipeline`.

### 4.3 Gesty (`src/gestures/`)

Katalog `apps/desktop/src/gestures/` zawiera logikę gestów, wzroku i komend głosowych:

- `gestures.ts` — klasa `Gestures` (śledzi dwie dłonie, tryby `asleep`, `desk` i `overview`, łączy bramki z `NativePointer`).
- `hands.ts` — `mapPoint`, filtr `OneEuro`, `classifyPose`, `assignHandSlots` i klasa `Hand`.
- `clicks.ts` — `triggerRatio`, `contact`, `scrollV` i klasa `Clicks` (klik, dwuklik, prawy klik, przeciąganie).
- `gates.ts` — `GATE`, `isOpenish`, `FistGate` i `Hold`.
- `deskActions.ts` — `DESK_GATE`, `isCupPose`, `isCameraCover`, `KawaGate`, `LockGate`, `nextCoffeeLevel`, `cycleCoffee` i `triggerDeskLock` (gesty kawy i blokady; bez odblokowania gestem).
- `modes.ts` — `back` i klasa `Palms` (gesty dwiema dłońmi i machanie).
- `pointer.ts` — `pointing`, `direction` i klasa `Pointer`.
- `routing.ts` — `route`, `shouldMove` i klasa `NativePointer`.
- `classifier.ts` — `AI`, `INPUTS`, `features`, `HandClassifier`, `trainModel`, `saveModel`, `loadModel`, `activeModel`, `setActiveModel` (zapis w `localStorage` pod `desk2.hand-model`).
- `gaze.ts` — `gazeFeatures`, `fitLinear`, `dot`, `predictGaze`, `calibrate`, `CAL_POINTS`, `CAL`, `CalibrationRun` i klasa `Gaze` (zapis w `localStorage` pod `desk2.gaze`).
- `face.ts` — `mouthOpenness`, `LipMotion` i `faceBounds`.
- `commands.ts` — `normalize` i `parseCommand` (parser polskich poleceń głosowych).
- `config.ts` — stałe `CFG` i słownik `APPS`.
- `shared.ts` — `Point`, `Size`, `Rect`, `clamp`, `distance`, `viewport`, `errorText`, `element`, `context2d`, `Spring`.
- `types.ts` — typy `Mode`, `PointerSink`, `CardsAdapter`, `WritingAdapter`, `DockAppsSink`, `SfxFn` i zaślepki `noop*`.
- `deskActions.test.ts` — testy Vitest dla `deskActions.ts`.

### 4.4 Oczy botów (`src/lib/botEyes.ts`)

`src/main.tsx` uruchamia `startBotEyes()` przy starcie aplikacji.
Moduł eksportuje `BOT_AVATAR_SELECTOR` (`.av[class*="av--bot-"]`), `BOT_EYE_RADIUS` (`240`), `BOT_EYE_IDLE_MS` (`4000`), `computeBotEyeOffset` i `startBotEyes`.
Słucha zdarzenia `pointermove`, liczy przesunięcie w `requestAnimationFrame` i ustawia zmienne CSS `--lx` oraz `--ly` (zakres `-1..1`) na widocznych awatarach botów.
Po `4000` ms bezruchu, na `blur` okna albo przy `prefers-reduced-motion: reduce` oczy wracają do `0`.
Funkcja zwraca callback sprzątający.

### 4.5 Komponenty `components/ui`

W `src/components/ui` są drobne, wspólne elementy:

- `badge.tsx` — `Badge`.
- `button.tsx` — `Button` i `IconButton`.
- `card.tsx` — `Card` i jej części.
- `chip.tsx` — `Chip`.
- `dialog.tsx` — `Dialog`.
- `input.tsx` — `Input`, `Textarea`, `Label`, `Check`.
- `kbd.tsx` — `Kbd`.
- `seg.tsx` — `Seg`.
- `switch.tsx` — `Switch`.
- `tabs.tsx` — `Tabs`.
- `toast.tsx` — `ToastProvider` i `useToast`.

### 4.6 Tłumaczenia `i18n`

Desktop ma katalog `src/i18n`.

- `pl.ts` — słownik polski.
  Polski jest domyślny.
- `en.ts` — słownik angielski.
  Musi mieć każdy klucz z `pl.ts`.
- `index.ts` — `translate` i `detectLang`.
- `tpl.ts` — `makeTr` dla literali szablonów `dc`.
- `tpl.pl.ts` i `tpl.en.ts` — na razie puste placeholdery.

Telefon ma własny `src/i18n`.
Ma `pl.ts`, `en.ts` i `index.ts`.

## 5. Jak frontend gada z backendem

Frontend woła backend przez `invoke` z `@tauri-apps/api/core`.
Warstwa jest w `src/lib/api.ts`.
Typy odpowiedzi pochodzą z `@desk2/protocol`.

Większość komend to zwykłe wywołania `invoke`.
Dane terminala płyną kanałem Tauri.
Komenda `pty_attach` dostaje `onData: Channel<Response>`.
Backend wysyła surowe bajty PTY.

Lista komend jest w `build.rs` w stałej `COMMANDS`.
Są to komendy własne Deska.
Każda komenda z `COMMANDS` ma też wpis w `capabilities/default.json`.
Nazwa to `allow-` plus komenda z myślnikami.
Przykład: `pty_attach` to `allow-pty-attach`.
Pilnuje tego `tauriPermissions.test.ts`.
Webview `main` ma wszystkie komendy, okna pojedynczych sesji te z `session.json`, a strony paska te z `freefall.json` i `freefall-marks.json`.
Strony w podglądzie nie wołają komend Deska.

Backend wysyła też zdarzenia do frontendu przez `listen`.

- `chat://event` — zdarzenia czatu z `chat.rs`.
  Wysyłane tylko do webview `main`.
- `workflow://status` — stan przebiegu i węzłów z `orchestrator.rs`.
  Stała w protokole: `WORKFLOW_STATUS_EVENT`. Wysyłane tylko do `main`.
- `workflow://bus` — wiadomość na busie workflow z `orchestrator.rs`.
  Stała w protokole: `WORKFLOW_BUS_EVENT`. Wysyłane tylko do `main`.
- `remote://status` — lista urządzeń z `lib.rs` (słuchają jej `remote.tsx` i `remote.logic.ts`).
- `automations://run` — przebieg bota z `automations.rs`.
  Nazwa stała w protokole: `AUTOMATIONS_RUN_EVENT`.
- `automations://error` — błąd inicjalizacji, harmonogramu lub uruchomienia z `automations.rs`.
- `session-state` — stan sesji z `state_watch.rs`.
- `pty-exit` — koniec PTY z `pty.rs` i `backend.rs`.
- `coffee` — status kawy z `coffee.rs`.
- `dropdown` i `dropdown-height` — z `dropdown.rs`.
- `preview-login` i `preview-url` — z `preview.rs`.
- `shortcut` — z `mac_keys.rs`.

`packages/protocol/src/index.ts` definiuje też stałe `VOICE_LEVEL_EVENT` (`voice://level`), `VOICE_PARTIAL_EVENT` (`voice://partial`), `VOICE_FINAL_EVENT` (`voice://final`) i `VOICE_DOWNLOAD_EVENT` (`voice://download`).
Backend Rust jeszcze ich nie emituje.

## 6. Jak odpalać sprawdzenia

Z katalogu głównego:

```bash
pnpm check:versions
pnpm typecheck
pnpm test
pnpm build:web
```

Testy Rust, z katalogu `apps/desktop/src-tauri`:

```bash
CARGO_TARGET_DIR=/tmp/desk-target cargo test
```

`CARGO_TARGET_DIR` wybiera katalog buildu.
Bez niego Cargo używa `target`.

Inne skróty z `package.json`:

```bash
pnpm check        # tylko to, czego dotyka zmiana względem gałęzi bazowej (scripts/check.mjs)
pnpm check --full # wszystko: raz przed scaleniem i przed wydaniem
pnpm check:rust   # cargo check i cargo test
pnpm dev          # desktop dev (Desk Dev, local.desk2.app.dev, desk-dev)
pnpm dev:web      # sam frontend Vite
```

CI w `.github/workflows/ci.yml` uruchamia się na push do `main` oraz na `pull_request` (`macos-latest`, `ubuntu-24.04`, `windows-latest`).
Robi: `pnpm install --frozen-lockfile`, `pnpm check:versions`, `pnpm typecheck`, `pnpm test`, `pnpm build:web`, `cargo check --all-targets` i `cargo test`.

## 7. Wydawanie wersji i buildy dev obok stabilnego

Szczegóły są w `docs/RELEASE.md` i `.github/workflows/release.yml`.

Wszystkie 6 manifestów (`package.json`, `apps/desktop/package.json`, `apps/mobile/package.json`, `packages/protocol/package.json`, `apps/desktop/src-tauri/tauri.conf.json`, `apps/desktop/src-tauri/Cargo.toml`) trzyma jedną wspólną wersję (`2.0.0-alpha.1`), sprawdzaną przez `scripts/check-versions.mjs` (`pnpm check:versions`), `versionConsistency.test.ts` i test Rust w `update.rs`.

Workflow `release.yml` uruchamia się na push tagów `v*.*.*` i `v*.*.*-*` albo ręcznie przez `workflow_dispatch`.
Aplikacje na telefony wydaje osobno `mobile-release.yml` (tagi `mobile-v*.*.*` albo ręcznie), zawsze jako prerelease, żeby aktualizator na komputerze ich nie brał pod uwagę.
Buduje na macOS (`macos-latest`, `aarch64-apple-darwin`, `.dmg`), Linux (`ubuntu-22.04` dla Intel/AMD i `ubuntu-22.04-arm` dla ARM, `.deb` i `.AppImage`) i Windows (`windows-latest`, NSIS `-setup.exe` oraz MSI `.msi`).
Zadanie `draft` tworzy jeden szkic wydania z treścią wyciętą przez `scripts/release-meta.mjs` z `CHANGELOG.md`; każda wersja zawierająca `-` (również przy `workflow_dispatch`) dostaje `prerelease: true`.
Gdy ustawiony jest sekret `TAURI_SIGNING_PRIVATE_KEY` (i opcjonalnie `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`), workflow włącza `bundle.createUpdaterArtifacts: true`, ustawia `DESK_UPDATER_SIGNING_MISSING=0`, podpisuje paczki, a zadanie `latest_json` zapisuje na końcu `latest.json` z ich podpisów (`scripts/release-latest.mjs`).
Bez tego sekretu (oraz domyślnie w lokalnych buildach — `build.rs` działa fail-closed) `DESK_UPDATER_SIGNING_MISSING` wynosi `1`, a aplikacja pokazuje w Opcjach stan `unavailable` z czytelnym powodem zamiast udawać aktualność.
Endpoint aktualizatora jest w runtime przypięty do `https://github.com/knehrybecki/desk2/`, a sprawdzanie prerelease działa niezależnie od cechy `voice` i nigdy nie spada po cichu do `/releases/latest`.
Sprawdzanie aktualizacji w aplikacji jest wyłącznie ręczne (Opcje → Aktualizacje), nigdy nie uruchamia się samo przy starcie i przed instalacją przy działających sesjach agentów (również ukrytych) wymaga potwierdzenia z ich pełną listą.

Podpisywanie OS jest opcjonalne.
Na macOS włącza się dopiero przy ustawionych wszystkich 6 sekretach: `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD` i `APPLE_TEAM_ID`.
Bez nich paczka buduje się bez podpisu Developer ID (ad-hoc, `signingIdentity: "-"`).
Na Windows włącza się przy ustawionych `WINDOWS_CERTIFICATE` i `WINDOWS_CERTIFICATE_PASSWORD`.

### Stabilny Desk i Desk Dev obok siebie

Właściciel może uruchamiać stabilnego zainstalowanego Deska i równolegle pracować nad wersją deweloperską (`pnpm dev`, `pnpm --filter @desk2/desktop tauri dev` albo `pnpm --filter @desk2/desktop tauri:dev` — wrapper `apps/desktop/scripts/tauri.mjs` automatycznie dopisuje `--config src-tauri/tauri.dev.conf.json` dla podkomendy `dev`).
`env::is_dev()` wykrywa tryb dev na podstawie `cfg!(debug_assertions)`, `DESK_DEV=1` albo identyfikatora kończącego się na `.dev`:

| Zasób | Stabilny (`Desk 2`) | Deweloperski (`Desk Dev`) |
| --- | --- | --- |
| Nazwa (`productName` / tytuł okna) | `Desk 2` | `Desk Dev` |
| Identyfikator (`identifier`) | `local.desk2.app` | `local.desk2.app.dev` |
| Katalog danych (`env::support_dir()`) | `<data_dir>/desk` | `<data_dir>/desk-dev` |
| Gniazdo tmux (`Tmux::new`) | `tmux -L desk` | `tmux -L desk-dev` |
| Klucz blokady jednej instancji (`env::single_instance_lock_id`) | `local.desk2.app` | `local.desk2.app.dev` |

Wszystkie pliki stanu i ustawień (m.in. `layout-desk2.json`, `window.json`, `state/`, ustawienia kont, automatyzacji, Workflow, głosu i dostępu zdalnego) leżą pod `env::support_dir()`, więc `Desk Dev` nie dotyka danych ani ustawień stabilnego Deska.

Stabilny Desk 2 celowo korzysta z tego samego gniazda desk co klasyczny Desk. Po starcie odczytuje sesje i podpina klientów bez restartu serwera ani bez zmiany nazw. Nadaje brakujące metadane tak jak klasyczny Desk. Ustawienia tmux dla nowego serwera są zapisywane w `desk2-runtime/tmux.conf`; na istniejącym gnieździe zmienia je dopiero jawny zapis opcji menu. W `desk2-runtime/` trafiają również kopia dołączonego tmux i skrypty hooków i status line. Format wpisów w `state/` pozostaje wspólny, żeby widzieć stany i wznawiać rozmowy klasycznych sesji. Wrapper `prompt_ai.rs` w `~/.cache/desk` dostaje hash ze ścieżki wersjonowanego katalogu runtime, więc nie podmienia edytora działających starszych sesji.
Zmienna `DESK_SUPPORT_DIR` nadal pozwala nadpisać katalog danych ręcznie.

Dwie uwagi eksploatacyjne:
- Projekt nie rejestruje obecnie wtyczki `tauri-plugin-single-instance`; gdy zostanie dodana, ma być przypięta do `env::single_instance_lock_id()` (czyli osobno dla `local.desk2.app` i `local.desk2.app.dev`). Bezpośrednie wywołanie binarki CLI `node_modules/.bin/tauri dev` z pominięciem skryptów pakietu nie ładuje `tauri.dev.conf.json` dla `identifier`, ale `debug_assertions` nadal izoluje katalog `desk-dev` i gniazdo `tmux -L desk-dev`.
- Skrót globalny dropdownu (`⌘\`` / `Ctrl+\``) jest zasobem systemu operacyjnego: gdy obie wersje działają naraz, skrót przejmie pierwsza z nich, a druga nadal wystartuje i zgłosi konflikt w logu (`dropdown: ...`). Na macOS reguła `/etc/sudoers.d/desk-pmset` dla trybu kawy z zamkniętą klapką jest wspólna na poziomie systemu.

## 8. Wejście głosowe

Moduł `apps/desktop/src-tauri/src/voice/` działa za cechą Cargo `voice` (`default = ["voice"]` w `apps/desktop/src-tauri/Cargo.toml`).
`lib.rs` wywołuje `voice::setup` przy starcie oraz `voice::cancel` przy blokadzie (`lock_desk`) i wyjściu z aplikacji.
Gdy strona głównego okna zaczyna się od nowa (po awarii albo przeładowaniu) albo okno znika na dobre, `voice::forget_page` kończy nagranie, które po niej zostało, i porzuca zdanie, które Codex dopiero zapisuje.

- **`mod.rs`** — Zarządza sesją mikrofonu (`Controls`, `Session`) niezależnie od wątku rozpoznawania, więc puszczenie klawisza kończy nagrywanie, ale pozwala dostarczyć wynik końcowy.
  `cancel` unieważnia też zakolejkowane zadania po blokadzie i zatrzymuje TTS.
  Komendy: `voice_start` (oddaje numer nagrania, czyli `captureId` z jego zdarzeń), `voice_stop`; z `owner` albo `captureId` ta druga kończy tylko to jedno nagranie, a nie cudze.
  Zdarzenia do `main`: `voice://state` (`{ listening, held, captureId, owner, holdId }`, a gdy nagranie skończyła cisza, także `bySilence`), `voice://error` (`{ message }`).
- **`native_dictate.rs`** — Dyktowanie z subskrypcji (Claude Code, Antigravity, Codex) z tymi samymi zdarzeniami.
  Nagranie Ekranu na żywo i paska przez Codex kończy się po `1,5 s` ciszy, bo tam nikt nic nie naciska po zdaniu. Wystarczy `150 ms` mowy („tak”), a pusty tekst w `voice://final` znaczy, że zdania nie było.
- **`mic.rs`** — Przechwytuje audio przez `cpal` (na macOS najpierw pyta o dostęp przez `AVCaptureDevice`), resampluje do `16 000` Hz i emituje `voice://level` (`{ level, rms, muted }`) do 15 razy na sekundę.
- **`vad.rs`** — Bramka głośności `Vad` (blok `N = 1024`, `PRE_ROLL = 14`).
  Utrzymuje adaptacyjne tło (minimum `0.0015`, próg `(floor * 3.2).max(0.010)`), startuje po `3` głośnych blokach, ma histerezę `thr * 0.7`, kończy segment po `700 ms` ciszy lub `14 s` (przycina `finish` poniżej `300 ms` mowy) i oddaje prefiks podglądu mniej więcej co sekundę.
- **`stt.rs`** — Jeden wątek z `TransducerRecognizer` z `sherpa-rs` (`nemo_transducer`, `greedy_search`, CPU, `4` wątki, kolejka `3` zadań, flaga `partial_pending` bez zaległości).
  Filtruje typowe halucynacje ciszy (`silence`), emituje `voice://partial` (`{ text, language }`) i `voice://final` (`{ text, language, durationMs }`).
  Osobno dzieli tekst na zdania i tylko zdania zaczynające się od `Desk,` lub `Desk ` wysyła jako `voice://agent` (`{ text }`) do `main`.
- **`model.rs`** — Model `parakeet` (`sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`, przypięty `REV` w `<support>/voice/`).
  Pobiera HTTPS przez `ureq` do pliku tymczasowego (`NamedTempFile`) i publikuje atomowo (`persist`); trzy pliki `.onnx` mają weryfikację rozmiaru i SHA-256 (z cache `mtime`), `tokens.txt` tylko rozmiaru.
  Komendy: `voice_model_status`, `voice_model_download`, `voice_model_cancel` (obsługują też model `reverb`).
  Postęp i wynik lecą w `voice://download` (`{ modelId, downloadedBytes, totalBytes, percent, done, error }`).
- **`shortcuts.rs`** — Tryb hold-to-talk zapisany w `<support>/voice-shortcut.txt` (domyślnie `auto`, komendy `voice_shortcut`, `voice_set_shortcut`).
  Na macOS preferuje sam klawisz `Fn` (globalny i lokalny monitor `NSEvent` `FlagsChanged`, `keyCode 0x3f`, wymaga Input Monitoring); w przeciwnym razie albo na innych systemach rejestruje `Ctrl+Alt+Space`.
  Puszczenie skrótu zatrzymuje tylko sesję z `held == true`.

## 9. Głos agentów i rozmowy na komputerze

**`apps/desktop/src-tauri/src/voice/tts.rs`** — Synteza mowy przez trait `TtsEngine` z wyborem `select_engine`: najpierw `ReverbEngine`, potem `SystemEngine`.
Tekst zawsze trafia na `stdin`, nigdy do powłoki ani parametrów procesu.

- **Reverb-TTS** — Sidecar `reverb-tts-helper` (lub z sufiksem target triple, `.exe` na Windows) ładowany wyłącznie z katalogu pliku wykonywalnego Deska, bez symlinków i bez szukania w `PATH`.
  Zmienna `DESK_REVERB_BIN` (ścieżka bezwzględna) działa tylko w buildach debug (`#[cfg(debug_assertions)]`).
  Wagi (`software-mansion/Reverb-TTS`, int4 MLX, licencja `CC BY-NC 4.0`, preset `pl_male_standard`) nie są dołączone do paczki ani repozytorium: są przypięte do commita `9e9eb5673cded5a27d7731cbe52c7c9ff568e2b2`, weryfikowane po rozmiarze i SHA-256 (5 plików, `reverb_mlx_int4.pte` i JSON-y) i zapisywane w `<support>/voice/reverb-tts-mlx-int4`.
- **Fallback systemowy** — Tylko stałe ścieżki bezwzględne: macOS `/usr/bin/say -v Zosia -f -`, Windows `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` (z walidacją katalogu i `System.Speech`), Linux `/usr/bin/espeak-ng` albo `/usr/local/bin/espeak-ng -v pl --stdin`.
- **Kolejka i komendy** — `voice_speak` (odrzuca przy blokadzie) kolejkuje zdania w wątku `voice-tts` i emituje `voice://speaking` (`{ state: "start" | "end", text }`).
  `voice_speak_stop` podbija generację, czyści kolejkę i zabija drzewo procesu (`killpg` / `taskkill.exe /T /F`).
- **Przychodzące połączenia** — `voice_call_start` sprawdza blokadę, limity długości (`120` dla `id`/`agent`/`title`/`workflowId`, `300` dla `subtitle`/`reason`, `4000` dla `initialPrompt`/`cwd`), znaki sterujące (`\n` dozwolone tylko w `initialPrompt`) oraz zgodność kanonicznego `cwd` ze znanymi projektami (`known_project_paths` w `lib.rs`).
  `emit_incoming_call` dopisuje dzwonienie do `remote::PendingCalls` i wysyła `call://incoming` do `main`.

**`apps/desktop/src/lib/callModel.ts`** — Czysty reducer połączenia (`idle`, `ringing`, `active`, `ended`, `declined`), czyszczenie Markdown i podział strumienia na polskie zdania (`pushSentenceChunk`, `splitSentences`) oraz detekcja przerwania `evaluateBargeIn` (`DEFAULT_BARGE_THRESHOLD = 0.28`, `DEFAULT_BARGE_MIN_FRAMES = 3`).

**`apps/desktop/src/lib/callEngine.ts`** — Łączy `callModel`, czat i komendy głosowe.
Dla poprawnego `cwd` otwiera wątek w trybie `ask`; bez niego spada do katalogu domowego w trybie `read`.
Na `voice://level` podczas mówienia przerywa TTS i wraca do nasłuchu (barge-in); na blokadzie kończy połączenie (`setLocked`).

## 10. Ekran na żywo

Backend jest w `apps/desktop/src-tauri/src/screen/` (`mod.rs` sprawdza `unlocked` dla każdej komendy; poza macOS działa tylko strażnik):

- **`capture.rs`, `frame.rs` i `picture.rs`** — `screen_capture`: zdjęcie ekranu, na którym jest okno używane przez osobę; na ekranie szerszym niż `2100` punktów tylko obszaru wokół tego okna (co najmniej `1800 x 1200`).
  Robi je ScreenCaptureKit bez okien paska Desk; na macOS starszym niż 14 `/usr/sbin/screencapture` i `sips`.
  Dłuższy bok ma najwyżej `1568` pikseli, plik trafia do `<support>/live/live-*.png` (zostają maks. `4` najnowsze).
  Wynik podaje rozmiar PNG, położenie i rozmiar obszaru w globalnych punktach Quartz, okno docelowe (`targetApp`, `targetWindow`, `targetId`) oraz `pngBase64`.
  `chat.rs` przyjmuje takie zdjęcie (`capture::is_own`) tylko do czatu Claude w trybie `read`, czyli bez narzędzi.
- **`input.rs`, `input_target.rs` i `keys.rs`** — `screen_move`, `screen_click` (lewy/prawy, podwójny), `screen_type` (zdarzenia Unicode po 16 jednostek UTF-16, limit `2000` znaków), `screen_key` (`parse_combo`: `cmd`/`shift`/`alt`/`ctrl` + dokładnie jeden znany klawisz ANSI) oraz `screen_activity` (pozycja kursora, czas od ostatniego klawisza, kliknięcia i przewinięcia oraz to, czy przycisk myszy jest wciśnięty; bez uprawnień, także w czasie pauzy).
  Kliknięcie to prawdziwe zdarzenie myszy w miejscu kursora, bo zdarzenia wysłane do jednego procesu aplikacje pomijają.
  Kursor dojeżdża na miejsce w `12` krokach, a tuż przed naciśnięciem Desk sprawdza, czy nikt nie ruszył myszą i czy jest tam nadal to samo okno: to, na które zgodziła się osoba, i nie okno Desk.
  Tekst i klawisze idą do procesu aplikacji, która jest z przodu.
  Każda akcja należy do zadania, w którym się zaczęła (`live_task`): Stop, pauza i dwa razy `Escape` zatrzymują także ruch, który już trwa.
  Akcje wejścia wymagają uprawnienia Accessibility (`AXIsProcessTrusted`).
- **`desktop.rs` i `windows.rs`** — Lista ekranów i okien. `screen_front` podaje aplikację i okno z przodu, `screen_window_at` okno, które dostanie kliknięcie w danym punkcie (pasek Desk się nie liczy).
- **`guard.rs`** — `live_guard` z trybem `off`, `listening`, `working`, `yielded` (osoba ma mysz, a Desk wróci sam, więc `Escape` nadal musi być widoczny) albo `returning` (powrót do pracy, tylko z `yielded`; w odróżnieniu od `working` nie znosi zatrzymania, a gdy `Escape` nie jest pilnowany, zwraca błąd i pauza zostaje): dwa naciśnięcia `Escape` w ciągu `600 ms` emitują `live://stop` do `main`, a przy włączonym Sterowaniu komputerem wstrzymują też agentów.
  Monitor `NSEvent` dla całego systemu wymaga Input Monitoring; bez niego agenci nie mogą sterować komputerem (`require_computer_guard`).
  Sesji na żywo wystarcza wtedy globalny skrót `Escape` (`require_live_guard`), zarejestrowany tylko w trybach `working` i `yielded`, bo zabiera ten klawisz innym aplikacjom.
  Nowa strona głównego okna wyłącza strażnika (`page_started` w `lib.rs`), bo sesji poprzedniej nikt już nie skończy.
- **`handover.rs`** — Praca dla głównego wątku, na którą ktoś czeka najwyżej `3 s`; później nie zaczyna się wcale.
- **`ax.rs`** — `screen_ax`: czyta okno aktywnej aplikacji (limit `4000` węzłów, `3 s`, maks. `150` elementów); `AXValue` pobiera tylko dla `AXStaticText`, nigdy z pól tekstowych.
  `control.rs` wybiera z tego przycisk, link albo pole w miejscu kliknięcia, żeby pasek mógł je obrysować.
- **`ocr.rs`** — `screen_ocr`: macOS Vision (`VNRecognizeTextRequest`, `pl`/`en`) w pamięci, z przekazanego PNG albo bieżącego ekranu.
- **`quick/`** — Odczyt okna i kroki bez modelu (10.2). `screen_quick_look` podaje sesji na żywo listę kontrolek okna zamiast obrazu: najwyżej `160` pozycji (rodzaj, nazwa, stan, prostokąt), nigdy z zawartością pól.
  Dla Deska, nie dla modelu, są tam jeszcze: `focused` (ma klawiaturę), `dialog` (okno czeka na odpowiedź) i `mark`. `mark` to skrót treści pola z kluczem losowanym przy starcie Deska: mówi tylko, że treść się zmieniła, a pole hasła go nie ma.

Frontend rozdziela protokół, pętlę i integrację z aplikacją:

- **`apps/desktop/src/lib/screenLive.ts`** — Definiuje protokół JSON `LIVE_PROTOCOL` (`{ actions, done, say }`, w dowolnej kolejności; akcje `click`, `move`, `type`, `key`, `open`, `label`) i waliduje każdą odpowiedź, także taką, która dopiero spływa (`LiveReply`).
  Miejsce akcji to `x`/`y` ze zrzutu, numer z listy (`id`) albo dokładna nazwa (`on`, opcjonalnie `kind`). `type` z `on` lub `id` to dwa kroki: kliknięcie w pole i tekst.
  Limity: `MAX_SESSION_ACTIONS = 200`, `MAX_ACTIONS_PER_REPLY = 12`, `MAX_TYPED_CHARS = 200`, `MAX_LABEL_CHARS = 80`, `MAX_WHY_CHARS = 120`, `MAX_HISTORY = 30`.
  Sprawdza granice zrzutu, znaki sterujące (`hasControl`) i kombinacje klawiszy (`validKeyCombo`), skaluje punkty przez `toScreenPoint`, oznacza `click`/`type`/`key`/`open` jako wymagające zgody (`needsConsent`) i wykrywa przejęcie (`tookOver`: ruch > `8 pt`, świeży klawisz, kliknięcie lub przewinięcie) oraz odłożenie myszy (`RestingHands`).
  Historia leży w `localStorage` pod kluczem `desk2.live.history`.
- **`apps/desktop/src/lib/replyReader.ts`** — `ReplyReader` czyta jeden obiekt JSON w trakcie pisania. Element listy oddaje dopiero, gdy jest cały i stoi za nim przecinek albo nawias. Proza, powtórzona nazwa pola, ucięty tekst albo zmiana tego, co już przeczytano, kończą czytanie.
- **`apps/desktop/src/lib/livePlan.ts`** — Czyste reguły planu: gdzie jest teraz element (`locate`), czy krok zadziałał (`worked`), czy na ekranie pojawiło się coś spoza planu (`surprise`) i czy program jeszcze pracuje (`isBusy`).
- **`apps/desktop/src/lib/liveAsk.ts`** — `LiveAsk`: pytania jedno po drugim. Niepotrzebną już odpowiedź zatrzymuje raz i czeka na jej koniec, więc zatrzymanie nie trafia w następną.
- **`apps/desktop/src/lib/liveSession.ts`** — Pętla `LiveSession` (nasłuch → reguły → lista kontrolek albo zrzut → pytanie → walidacja → zgoda → akcja → sprawdzenie skutku → następny krok) z odpytywaniem przejęcia co `200 ms`, `MAX_IDLE_STEPS = 4`, `MAX_BAD_REPLIES = 3`, `pause`/`resume` (licznik `epoch` odrzuca nieaktualne odpowiedzi), zgodą `allow(always)` oraz powodami końca `user`/`esc`/`locked`/`limit`/`error`.
  Pytanie o zgodę podaje okno, które naprawdę dostanie akcję; gdy przed wykonaniem jest tam już inne, sesja robi nowe zdjęcie.
  Druga odmowa systemu z rzędu (`MAX_REFUSALS`) albo brak uprawnienia (`LiveBlocked`) kończy sesję z powodem.
  Przejęcie przez osobę sprawdza tylko wtedy, gdy Desk działa bez pytania i nie czeka na zgodę. Zasady pauzy są niżej.
- **`apps/desktop/src/state/live.tsx`** — Globalny `LiveProvider` (`useScreenLive`), dzięki któremu sesja działa też po wyjściu z `/glos`.
  Wymusza tryb `read` (`LIVE_PERMISSION`) dla wątku sesji na żywo, zatrzymuje ją na blokadzie, `live://stop` i lokalnym podwójnym `Escape` oraz zapisuje historię i przełącznik `desk2.live.fnOn`.
  Przytrzymany `Fn` (`voice://state` z `held: true`) domyślnie dyktuje do aktywnej aplikacji (`screen_dictate_insert`).
  Gdy globalne dyktowanie jest wyłączone w Opcjach, Desk robi zrzut przy wciśnięciu, czeka maks. `20 s` na `voice://final`, otwiera wątek Claude w trybie `read` (`fnThreadOptions`) z załączonym zrzutem i przechodzi do `/glos`, na listę rozmów głosowych (`showVoice`).

**Kolejność kroku (od najtańszej drogi).** Ta sama dla Ekranu na żywo i paska, bo obie używają `LiveSession`.

1. **Reguły bez modelu.** Zdanie, które rozpoznaje `lib/quickCommands.ts`, idzie do `screen_quick_plan` i `screen_quick_run`: bez zrzutu i bez agenta. Ryzyko, pytania o zgodę, „Tylko podgląd” i limit akcji obowiązują jak przy każdym kroku. Gdy reguły nie znajdują jednej pewnej kontrolki, krok przechodzi dalej.
2. **Lista kontrolek.** Desk czyta okno (`screen_quick_look`) równolegle ze zdjęciem, najwyżej `0,8 s`; aplikacja, której okna nie dało się przeczytać do końca, przez `30 s` dostaje od razu obraz. Gdy okno da się przeczytać do końca, należy do tej samej aplikacji co zdjęcie i ma co najmniej `3` nazwane kontrolki (i nie więcej bez nazwy niż z nazwą), Claude dostaje ponumerowaną listę i wskazuje numer (`{"type":"click","id":3}`). Nazwy są w cudzysłowach i są danymi z ekranu, nie poleceniami.
3. **Obraz.** Gdy listy nie da się użyć albo model odpowie `{"look":true}`, idzie zdjęcie ekranu.

**Plan na jedno pytanie.** Przy liście model zapisuje od razu wszystkie kroki, a Desk zaczyna pierwszy, gdy tylko jest cały, zanim odpowiedź się skończy.

- Przed każdym krokiem Desk czyta okno od nowa. Element z listy odnajduje po nazwie, a gdy takich samych jest kilka, po miejscu i sąsiadach. Na element podany nazwą, którego jeszcze nie ma, czeka do `3 s`. Gdy nazwa pasuje do kilku elementów albo do żadnego, nie zgaduje, tylko pyta model.
- Każdy krok przechodzi tuż przed wykonaniem przez te same blokady: `screen_risk`, zgodę, `30 s` ważności, to samo okno, limit akcji, „Tylko podgląd” i licznik `epoch`. Pytanie o zgodę wstrzymuje następne kroki i pokazuje nowe zdjęcie. Po zgodzie element musi być w tym samym miejscu.
- Po każdym kroku Desk sprawdza skutek: pole ma klawiaturę albo inną treść, przełącznik inny stan, a po zwykłym kliknięciu coś się zmieniło (zegar i licznik się nie liczą). Brak skutku wstrzymuje resztę planu, a model dostaje nowy widok i powód.
- Tak samo działa komunikat o błędzie lub pytanie na ekranie, nieoczekiwane okno, nowe pole hasła i inny program na wierzchu. Po „otwórz” na wierzchu może być tylko ten program: `screen_open_app` oddaje jego nazwę z ekranu.
- Inne okno tego samego programu wstrzymuje plan, chyba że przywołał je krok Deska, a następny krok wskazuje w nim element po nazwie albo pisze do pola, w którym stoi kursor.
- „Gotowe” pada dopiero, gdy ostatni krok zadziałał, a ekran przez `0,6 s` pokazuje to samo. Gdy Desk nie może tego sprawdzić (zrzut zamiast listy, klawisz bez widocznego skutku), pyta model jeszcze raz z nowym widokiem.
- Przy zdjęciu nadal jest najwyżej jeden krok zmieniający ekran na jedno pytanie.
- Kroki przed błędnym krokiem odpowiedzi, która spływa po kawałku, mogły się już wykonać; po nim nie rusza żaden. Odpowiedź, która przyszła w całości, z jednym błędnym krokiem nie wykonuje niczego.

**Pauza, gdy osoba bierze mysz.** Ruch większy niż `8 pt`, klawisz, kliknięcie albo przewinięcie wstrzymują pracę od razu (`yielded`), a pasek pokazuje „Pauza, mysz jest Twoja”. Po `2 s` bezruchu, a `4 s` po klawiszu lub kliknięciu, Desk wraca sam i zaczyna od nowego widoku. Pauza włączona przez osobę, Stop i dwa razy `Escape` nigdy nie wracają same. Nowe polecenie w trakcie pracy kończy poprzedni plan.

Agent sesji startuje razem z sesją (`chat_warm`), a jego czat jest oznaczony `screen`: Claude Sonnet bez myślenia i z krótką instrukcją w miejsce instrukcji do kodowania, w trybie `read` bez narzędzi. Stan `connecting` pokazuje łączenie przy pierwszym pytaniu.

Pomiar z 2026-12-25 (zmyślone ekrany, 14 poleceń po polsku, Mac z M5 Pro pod obciążeniem 20–58, więc liczby są gorsze niż na wolnym):

| Droga | Pierwsza akcja, mediana / najgorzej | Trafność |
| --- | --- | --- |
| wersja 2.0.11: Opus, pełne zdjęcie, zimny start | 4,6 / 16,5 s | 23/28 |
| Sonnet, zdjęcie, jedna rozmowa | 1,9 / 12,8 s | 13/14 |
| lista kontrolek, agent rozgrzany | 1,0 / 15,4 s | 13/14 |

Pomiar planu z 2026-12-26 (`apps/desktop/scripts/live-bench`, 26 zadań po polsku na małych stronach w Chrome bez okna, Sonnet bez myślenia, dwa zadania naraz):

| Wersja | Pytania do modelu na przebieg | Mediana / najwięcej na zadanie | Trafność | „Gotowe” za wcześnie | Ryzykowny krok bez zgody |
| --- | --- | --- | --- | --- | --- |
| przed: jeden krok na odpowiedź (3 przebiegi) | 123 | 5 / 10 | 77/78 | 0 | 0 |
| po: cały plan, sprawdzany przez Deska (1 przebieg) | 50 | 2 / 6 | 26/26 | 0 | 0 |

Czasów nie da się jeszcze porównać. Przed: pierwsza akcja 1,9 / 3,9 s, całe zadanie 10,7 / 24,3 s; Mac był na początku wolny (obciążenie ok. 5), a przez ostatnie 4 z 11 minut działał już inny ciężki program. Po: 5,4 / 31,2 s i 15,1 / 55,5 s, ale z tym programem przez cały czas (obciążenie ok. 50 na 18 rdzeni).

Na moim oknie testowym (build debug): odczyt drzewa z 86 pozycjami ok. 0,25 s, zdjęcie z zapisem PNG ok. 0,22 s. Krok, po którym na ekranie nic widocznego się nie zmienia, trwa 1,7–2,4 s, bo `screen/quick/run.rs` czeka na potwierdzenie skutku. Okna z 3000 elementów nie dało się przeczytać w `1,5 s` (7 prób na 7), więc tam polecenie idzie przez agenta i obraz. Lokalny model wyboru kontrolki zmierzony i opisany w `docs/local-ground-model.md`; nie jest w Desku.

### 10.1 Pasek Desk nad systemem (`freefall`)

Pasek wyrasta z notcha, a na ekranie bez niego zwisa z górnej krawędzi. Przyjmuje polecenie pisane albo mówione i pokazuje, co robi sesja na żywo.
Jest tylko na macOS; na innych systemach te same komendy pokazują okno Desk.

Strona paska tylko pokazuje i przekazuje, co zrobiła osoba. Sesja, mikrofon, zgody i historia należą do głównego okna.
Dlatego webview `freefall` może wywołać trzy komendy (`freefall_view`, `freefall_order`, `freefall_fit`), a `freefall-marks` jedną (`freefall_marks`).
Pilnuje tego `tauriPermissions.test.ts`: żadna inna capability nie może wymieniać tych okien.

- **`apps/desktop/src-tauri/src/freefall.rs`** — Ikona w pasku menu, skróty, otwieranie i zamykanie oraz komendy paska.
  Zablokowany Desk zamiast paska pokazuje swoje okno z blokadą.
  Gdy strona głównego okna zaczyna się od nowa, pasek się zamyka, chyba że w skrzynce czeka polecenie.
- **`freefall/panel.rs`, `bar.rs`, `shape.rs` i `page.rs`** — `NSPanel`, który bierze klawiaturę, ale nie przenosi Deska na wierzch: inaczej Desk widziałby i klikał sam siebie.
  Na czas kliknięcia w miejscu pod paskiem pasek przepuszcza kliknięcia (`step_aside`).
  Strona powstaje w ukrytym oknie Tauri i jest przenoszona do panelu. `keep_time` wyłącza w głównym oknie spowalnianie timerów, które WebKit stosuje, gdy okna nie widać.
- **`freefall/mailbox.rs`** — Skrzynka między paskiem a głównym oknem. Zdarzenia `freefall://orders` i `freefall://view` mówią tylko „zajrzyj”, a treść oddają komendy, bo zdarzenie może wysłać każda strona Deska, a polecenie paska może znaczyć „tak, kliknij”.
- **`freefall/shortcut.rs` i `keys.rs`** — `⌥⇧Spacja` i `⌃Spacja`; skrót z Opcji zastępuje oba (`freefall_shortcut`).
- **`freefall/overlay.rs` i `marks.rs`** — Przezroczyste okno nad innymi aplikacjami z podpisami agenta i obwódką miejsca kliknięcia, o które Desk pyta. Jest tylko przy otwartym pasku, przepuszcza kliknięcia i nie ma go na zdjęciu dla agenta.
- **`apps/desktop/src/lib/bar.ts`** — Czyste reguły: `BarView` (co pokazać), `BarOrder` (co zrobiła osoba) i `BarMarks` (co narysować).
- **`apps/desktop/src/lib/barHost.ts`** — `BarHost` łączy polecenia paska z sesją, mikrofonem i głosem; całe otoczenie dostaje z `apps/desktop/src/state/bar.tsx`.
- **`apps/desktop/src/lib/liveMic.ts` i `barSpeech.ts`** — `LiveMic` składa zdarzenia głosu w całe zdania, wspólnie dla Ekranu na żywo i paska. `BarSpeech` czyta odpowiedzi na głos, a pasek słucha znowu dopiero potem.
- **`apps/desktop/src/routes/bar.tsx` i `marks.tsx`** — Strony `bar.html` i `marks.html`. Nie mogą importować `lib/api.ts`.

### 10.2 Szybkie polecenia (bez modelu)

Krótkie polecenia mówione przy przytrzymanym prawym `⌘`, wykonywane bez agenta i bez zrzutu ekranu. Te same reguły i ten sam rdzeń są pierwszym krokiem sesji na żywo (10).
`lib/quickCommands.ts` rozpoznaje zdanie, `screen/quick/` szuka kontrolki przez Accessibility i robi jeden krok.
Pytanie przed wysłaniem, publikacją, zakupem, usunięciem i przy kontrolce bez nazwy wynika z reguł w `screen/quick/judge.rs`, nigdy z polecenia dla modelu, i dotyczy też paska sterującego ekranem (`screen_risk`).
Zgoda na ryzykowny krok dotyczy tego, co było na ekranie przy pytaniu (`judge::Asked`: okno, tytuł oraz teksty, nagłówki, obrazy, zawartość pól i zaznaczenia w oknie, arkuszach i oknach dialogowych; bez przycisków i łączy) i obowiązuje 30 s. Tuż przed naciśnięciem Desk czyta to jeszcze raz; przy różnicy albo po czasie nic nie naciska i pyta od nowa (pasek sterujący ekranem robi nowy zrzut). Gdy okna nie da się przeczytać do końca, po zgodzie nie klika. Aplikacja, która nie pokazuje żadnego okna przez Accessibility, ma tylko porównanie numeru okna i limit czasu. Okno z zegarem albo licznikiem będzie pytać w kółko.
Zwykłe kliknięcie Desk robi bez pytania, także przy „Zgody klikania” ustawionych na pytanie; „Tylko podgląd” obowiązuje i tu: nic nie jest klikane ani wpisywane, miejsce jest tylko zaznaczone.
Numery dostaje to, co da się nacisnąć w oknie na wierzchu (od 60 sztuk najpierw sześć części); znikają po wyborze, po Esc Esc i po zmianie okna.

**Rozpoznawanie mowy: zawsze lokalne**, także gdy w Desku wybrano dyktowanie przez subskrypcję, bo ono najpierw uruchamia program agenta. Prawy `⌘` działa też wtedy, gdy pasek dopiero łączy się z Claude: łączenie ustępuje. Gdy rozmowa z Claude już trwa, mikrofon należy do niej.
Bez Monitorowania wprowadzania Desk nie słyszy klawisza poza własnym oknem, dlatego okno Deska mówi o tym, dopóki zgody brakuje (`QuickAccess` w `state/bar.tsx`).

Droga od klawisza do wykonania:

- Wciśnięcie zaczyna wczytywanie modelu (`Stt::warm`). Model zostaje potem w pamięci. Ze zmienną `DESK_WARM_SPEECH` wczytuje się przy starcie Deska.
- Po 200 ms ciszy (`Vad::paused`) zdanie jest rozpoznawane, zanim klawisz zostanie puszczony. Jeśli potem nic nie powiedziano, puszczenie używa gotowego tekstu (`Pause` w `voice/stt.rs`). Nic nie jest wykonywane przed puszczeniem.
- Do nagrania dochodzi 300 ms ciszy (`with_rest`): ucięte zaraz za słowem „ciszej” Parakeet zapisuje jako „Tishe”.
- Puszczenie zawsze kończy się zdaniem, choćby pustym. Bez pustego pasek czekał do 30 s, gdy cisza zamknęła zdanie wcześniej.

Rozpoznanie zdania trwa zwykle 0,15–0,45 s (na 78 nagraniach 76 było gotowych przed puszczeniem, gdy klawisz trzymano jeszcze chwilę po słowie), ustawienie głośności ok. 1 ms.
Czas wczytania modelu zależy od wolnej pamięci: 2,4–4,5 s, a przy pełnej pamięci wymiany 50–75 s (pomiar z 2026-12-24, Mac z 64 GB, na nim kilkanaście sesji i kompilacje). Zajmuje 0,75–1,3 GB, dlatego Desk nie wczytuje go sam przy starcie.
Zrozumienie zdania trwa ok. 0,006 ms.

Próba na nagraniach z syntezatora (`say`, głos Zosia, dwa tempa; test `trial_short_commands` w `voice/stt.rs`), nie z mikrofonu:

| Model lokalny | Wynik na 17 krótkich poleceniach |
| --- | --- |
| Parakeet v3 (ok. 0,1 s) | „pięć” i „głośność trzydzieści” bez błędu; „tak”, „dwa”, „pokaż numery” raz po polsku, raz cyrylicą; „ciszej” zawsze „Тишей”, „wycisz” zgubione, „kliknij Zapisz” jako „Кликни и запиш” |
| Whisper Large-v3-Turbo (ok. 0,3 s) | przy krótkich nagraniach zapętla się („Tak Tak Tak…”), „pięć” jako „Bien”, „ciszej” i „wycisz” zgubione |

Pomyłki Parakeet naprawia lista `MISHEARD` w `lib/quickCommands.ts`, złożona z zapisów z tych prób i bliskich im form: „Тишей” to „ciszej”, „Przewień w dół” i „Zjet na du” to „przewiń w dół”.
Naprawione zdanie wykonuje się samo tylko wtedy, gdy jest głośnością, przewijaniem albo numerami na ekranie. Kliknięcia, wpisywania, nazw aplikacji i liczb Desk nie naprawia, najwyżej podpowiada.
Słowo z własnym znaczeniem („Przecież” zamiast „przycisz”, „Wyć” zamiast „wycisz”; lista `OFFERED`) oraz sam kierunek („w dół”, „wróć na górę”) to tylko podpowiedź.
Odpowiedzi na pytanie o ryzykowny krok nie są naprawiane. Samo „klikaj” ani „mnie klikaj” nie jest zgodą, bo tak brzmi „nie klikaj” ze zgubionym „nie” (`withoutLostNo` w `lib/quickBar.ts`).

Listy poleceń jako podpowiedzi nie da się podać: Whisper w `sherpa-onnx` jej nie ma, a dla Parakeet (NeMo) ta wersja przerywa proces przy `modified_beam_search`.
Próba z syntezatora nie zastępuje próby głosem człowieka; drogi przez subskrypcję nie da się sprawdzić na nagraniach, bo czyta tylko z mikrofonu.

## 11. Telefon przez iroh i rozmowy głosowe

Aplikacja na telefon działa na iOS i Androidzie z jednego kodu; `apps/mobile/App.tsx` (powłoka: odczyty, nawigacja, arkusze) bierze połączenie z `useDeskTransport()`, a ekrany są w `apps/mobile/src/desk/`.

- **`apps/desktop/src-tauri/src/phone.rs`** — Prawa telefonu (`Rights`: `sessions`, `approvals`, `screen`, `power`, `files`), lista poleceń (`Action`), ich limity i to, co wolno, gdy Desk jest zablokowany (`computer`, `power`).
- **`apps/desktop/src-tauri/src/phone_host.rs`** — Wykonuje polecenia: lista sesji z ostatnim zdaniem, czat, nowa sesja, boty, limity, zasilanie, pliki znanych projektów, schowek, pliki z telefonu.
- **`apps/desktop/src-tauri/src/screen/remote_hand.rs`** — Obraz ekranu, mysz i klawiatura. Trzymany przycisk puszcza się sam po 20 s ciszy telefonu.
- Protokół: `connect` (parowanie z prawami; starszy Desk odpowiada `bad_request` i telefon używa `pair`), `do` (jedno polecenie), `keepRights` (telefon może sobie prawa tylko odebrać). Prawa daje właściciel w ustawieniach zdalnego dostępu (`remote_set_rights`).
- Rozmowy głosowe: `talks` z `voice: true` oddaje obok `talks` osobną listę `voice` (`PhoneVoiceTalk`), tę samą co w Głosie (`voiceTalks`). Telefon prosi o nią tylko wtedy, gdy ją pokazuje. Starszy Desk pomija to słowo i nie oddaje listy, a telefon mówi wtedy, że potrzebny jest nowszy Desk. `PhoneChat.voice` mówi, czy można pisać: „Ekran na żywo” (`screen`) okno odrzuca także po swojej stronie. Podgląd zapisu agenta nie otwiera czatu w oknie; robi to dopiero pierwsza wiadomość z telefonu. „Usuń” działa jak w Głosie: zapis agenta tylko znika z listy.
- Budzenie: telefon pamięta karty sieciowe komputera (`src/desk/memory.ts`) i wysyła pakiet Wake-on-LAN (`wake` w `desk-iroh`). Działa w tej samej sieci; iOS bez zgody Apple nie wysyła go na adres rozgłoszeniowy, tylko na adres komputera.

- **`apps/mobile/native/desk-iroh`** (`src/lib.rs`, `desk_iroh.h`, `Cargo.toml`) — Biblioteka Rust (`staticlib`, `iroh 1.7.0`, ALPN `desk/1`, ramki `u32` big-endian + JSON, ponawia połączenie raz po zerwaniu).
  Eksportuje C ABI: `desk_iroh_generate_key`, `desk_iroh_public_id`, `desk_iroh_connect`, `desk_iroh_request`, `desk_iroh_close`, `desk_iroh_free_string`.
- **`apps/mobile/modules/desk-iroh`** — Moduł Expo `DeskIroh` (`expo-module.config.json`, `src/index.ts`).
  `ios/DeskIrohModule.swift` wywołuje C ABI na kolejce w tle (`DispatchQueue`).
  `android/src/main/java/expo/modules/deskiroh/DeskIrohModule.kt` wywołuje tę samą bibliotekę przez JNI, a Gradle buduje ją przez NDK dla arm64-v8a i x86_64. Opis budowania: `docs/ANDROID.md`.
- **`apps/mobile/src/irohTransport.ts`** — `IrohTransport` wysyła JSON `RemoteRequest` przez moduł natywny i mapuje błędy na `DeskRemoteError`; po zerwaniu połączenia powtarza tylko polecenia, które niczego nie zmieniają.
- **`apps/mobile/src/pairingPayload.ts`** — Parsuje kod QR `desk://pair/<base64url>` (`v: 1`, `node`, `relay`, `token`, opcjonalnie `name` i `addrs`).
- **`apps/mobile/src/pairingStore.ts`** — Zapisuje klucz prywatny (`desk2.iroh.secretKey`) i hosta (`desk2.iroh.pairedHost`) przez `expo-secure-store` (`WHEN_UNLOCKED_THIS_DEVICE_ONLY`, Keychain / Keystore).
- **`apps/mobile/src/useDeskTransport.ts`** — Wznawia zapisane parowanie bez czekania na komputer, przy linku `desk://pair/...` najpierw pyta o zgodę i prawa, i odmawia RPC przed sparowaniem, bez danych demonstracyjnych.

Rozmowy głosowe z telefonu działają tekstowo nad `desk/1` (wymagają `terminal_access` na desktopie):

- **`apps/desktop/src-tauri/src/remote.rs` i `lib.rs`** — Żądania `callStart`, `callSay`, `callEnd` i `pendingCalls` (odpowiedzi `callStarted`, `callReply`, `callEnded`, `pendingCalls`).
  Limity: `MAX_CALLS = 2`, bezczynność `10 min`, `MAX_CALL_REPLY = 12 KiB`, oczekiwanie na turę `CALL_TURN_TIMEOUT = 25 s` (twardy limit `180 s`), `PENDING_CALL_TTL_SECS = 60` i `MAX_PENDING_CALLS = 4`.
  `AppBridge` otwiera Claude w trybie `Ask` dla znanego projektu (`resolve_call_project`) albo w domu w `Read`, automatycznie odrzuca prośby o zgodę narzędzi i emituje `call://remote-handled` po odebraniu lub odrzuceniu dzwonienia przez telefon.
- **`apps/mobile/src/useLiveCall.ts`** — Odpytuje `pendingCalls`, prowadzi rozmowę przez `callStart`/`callSay`/`callEnd`, ponawia puste `callSay` po `timeout` (do `MAX_TURN_WAITS`), obsługuje `bargeIn` na mowie i powiadomienia lokalne w tle.
- **`apps/mobile/src/callLogic.ts`** — Czysta maszyna stanów (`idle`, `ringing`, `connecting`, `listening`, `thinking`, `speaking`, `ended`), podział odpowiedzi na fragmenty do `220` znaków (`splitSentences`) oraz backoff odpytywania (`3 s`–`30 s`).
- **`apps/mobile/src/callVoice.ts`** — Leniwie ładuje `expo-speech-recognition` i `expo-speech` (`pl-PL`) z `iosVoiceProcessingEnabled: true` i trybem `voiceChat` dla barge-in.

---

## 12. Praca na drugim komputerze

Jeden Desk pracuje z Deskiem na innym komputerze właściciela. Transport jest ten sam co dla telefonu (iroh, `desk/1`), a lista próśb osobna. Ustalenia i dalsze etapy: `docs/badania/drugi-komputer.md`, bezpieczeństwo: `docs/SECURITY.md`.

- **`packages/protocol/src/peer.ts`**, **`peer/mod.rs`** — Umowa: `PeerAsk` / `peer::Ask`, prawo każdej prośby, `PEER_PROTOCOL` i lista umiejętności. Wersję i umiejętności podaje odpowiedź `Computer`; gdy ich nie ma, Desk jest za stary.
- **`peer/link.rs`** — Parowanie z pytaniem i sześcioma znakami. `remote::Core` trzyma osobny kod dla komputera.
- **`peer/host.rs`** — Strona, która pracuje: woła okno (`phone/peerHost.ts`), skrzynkę i otwieranie sesji. `once` nie otwiera dwa razy tej samej sesji.
- **`peer/client.rs`** — Strona, która pyta: własny klucz, jedno połączenie na komputer, wykrycie zerwania po 12 s. Niczego sama nie wysyła drugi raz.
- **`src/phone/peerHost.ts`** — Okno na PC oddaje listę i rozmowy w swoim kształcie. Tura jest zapisywana raz (`packTurn`), idą tylko zmienione, a odpowiedź mieści się w ramce 1 MB. Słowa agenta wychodzą najwyżej co 250 ms.
- **`src/peer/peerLink.ts`**, **`peerThreads.ts`** — Stan łącza, trzymane prośby (jedna o listę, jedna o wszystkie otwarte rozmowy) i wiadomości w drodze. Każda ma klucz: po zerwaniu idzie jeszcze raz z tym samym, a PC pamięta 300 ostatnich na dysku.
- **`src/peer/peerWatch.ts`** — Jedna trzymana prośba o skrzynkę na każdy sparowany komputer, także niewybrany. Bez rozmów. Gdy komputer nie odpowiada, próby rzedną do jednej na 5 minut.
- **`src/peer/PeerSessions.tsx`**, **`PeerChatPane.tsx`** — Ten sam szablon i logika Sesji i czatu co lokalnie, z czynnościami, które idą tylko przez `PeerLink`. Nie wołają komend tego komputera na ścieżkach z drugiego.
- **`src/peer/PeerTalks.tsx`**, **`peerCards.ts`**, **`talkComputers.ts`** — Rozmowy drugiego komputera na szablonie i logice zwykłych Rozmów. Rozmowy mają własny wybór komputera (`talks` w `peers.tsx`), niezależny od Sesji: po starcie Deska zawsze ten komputer, bez zapisu na dysku. Gdy oba wybory wskazują ten sam komputer, łącze jest jedno. Pokazanie lokalnej sesji (`sessionsHere.ts`) przestawia na ten komputer tylko Sesje, a lokalnej rozmowy (`SHOW_LOOSE`) tylko Rozmowy. Komputer wybiera `HostHead` nad listą albo menu pod polem pisania; pusta rozmowa przechodzi tam razem z tym, co już napisano. Rozmowa ma w prośbach nazwę `talk:<id>` w miejscu nazwy sesji. Listę (`talks`) dostaje tylko ekran Rozmów: pierwszy raz całą, potem same zmiany. Buduje ją po obu stronach `lib/talkRows.ts`. Desk bez umiejętności `talks` w `PEER_SKILLS` pokazuje prośbę o aktualizację i „Rozmawiaj na tym Macu”; Sesje działają z nim dalej. Bez rozmów tymczasowych, zapisywania pod nazwą i panelu plików.

Gdy okno jest ukryte, prośby o listę i rozmowy stoją. Gdy Desk jest zablokowany, stoją wszystkie.

Próby dwóch Desków naprzeciw siebie: `peer/two_desks.rs` (prawdziwe połączenie) i `src/peer/twoDesks.test.ts` (prawdziwe okno). Stany ekranu: `screens/scenes/peers.mjs`.
