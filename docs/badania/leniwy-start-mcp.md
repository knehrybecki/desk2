# Leniwy start serwerów MCP — pomiar, analiza techniczna i plan etapów

Data pomiaru: 2.01.2027 (macOS, lokalny komputer właściciela).
Cel: ograniczyć zużycie pamięci RAM i liczbę procesów w tle przy wielu otwartych sesjach agentów, uruchamiając poleceniowe (stdio) serwery MCP dopiero przy pierwszym wywołaniu narzędzia — tak jak dziś działa `desk-browser`.

---

## 1. Pomiar bieżących procesów MCP na tym Macu

Pomiar wykonany tylko do odczytu (`ps -axo pid,ppid,rss,etime,args`) w trakcie normalnej pracy z **19 aktywnymi sesjami Claude CLI** (`--mcp-config`).

| Proces MCP | Liczba procesów | Suma RSS (MB) | Średnio / proces (MB) | Zakres (MB) |
| --- | ---: | ---: | ---: | ---: |
| `browser-use` (Python, `--cli-mcp`) | 31 | 1 225,0 | 39,5 | 10,8–70,8 |
| `browser-use` (wrapper `uv` / `uvx`) | 31 | 846,7 | 27,3 | 16,5–40,7 |
| `desk --desk-browser-mcp` | 52 | 761,5 | 14,6 | 1,0–149,2 |
| `osmates mcp` | 31 | 722,3 | 23,3 | 8,2–30,2 |
| `chrome-devtools-mcp` (node) | 5 | 231,4 | 46,3 | 44,4–46,9 |
| `npm exec next-devtools-mcp@latest` | 4 | 196,9 | 49,2 | 46,6–50,2 |
| `npm exec chrome-devtools-mcp@latest` | 4 | 196,8 | 49,2 | 46,6–50,2 |
| `node` (`_npx` cache dla powyższych) | 5 | 214,9 | 43,0 | 41,4–43,5 |
| `node .../rea mcp` | 2 | 89,4 | 44,7 | 44,7–44,7 |
| `npm exec next-devtools-mcp@0.4.2` | 1 | 50,2 | 50,2 | 50,2 |
| `npm exec chrome-devtools-mcp@1.17.0` | 1 | 50,2 | 50,2 | 50,2 |
| **RAZEM MCP** | **167** | **4 585,4** | **27,5** | — |

### Wnioski z pomiaru

1. **Sam narzut serwerów MCP to ~4,59 GB RAM i 167 procesów** — zanim większość sesji w ogóle użyje przeglądarki, OSMates czy Next DevTools.
2. **Podwójny koszt wrapperów (`uvx`, `npx`/`npm exec`)**: każde uruchomienie `browser-use` przez `uvx` trzyma w pamięci dwa procesy (wrapper `uv` ~27 MB + Python ~40 MB = **~67 MB na sesję**). Analogicznie `npm exec` + `node` to **~92 MB na sesję**.
3. **Skala oszczędności przy leniwym starcie**: jeśli w typowej pracy z 19 sesjami tylko 2–3 sesje faktycznie wywołają `browser-use` lub `osmates`, a reszta korzysta wyłącznie z narzędzi wbudowanych agenta (pliki, shell, git), leniwy start redukuje liczbę procesów MCP o **~110–130 procesów** i zwalnia **~3,2–3,9 GB RAM** (ok. 70–85% pamięci zajmowanej przez MCP).
4. **Różnica względem `desk-browser`**: sam proces pośrednika `desk --desk-browser-mcp` zajmuje średnio 14,6 MB (w stanie spoczynku nawet 1–7 MB, gdy nie uruchomił `chrome-devtools-mcp`). Dla porównania bez pośrednika `chrome-devtools-mcp` w Node zajmuje ~46–95 MB od pierwszej sekundy.

---

## 2. Jak dziś działa leniwy start `desk-browser`

Implementacja znajduje się w:
- `apps/desktop/src-tauri/src/agent_browser/mcp.rs`
- `apps/desktop/src-tauri/src/agent_browser/mcp/answers.rs`

Kluczowe mechanizmy, które już mamy i możemy uogólnić:

1. **Przechwytywanie fazy odkrywania (discovery)**:
   - Pośrednik czyta linie JSON-RPC ze `stdin` i odpowiada bezpośrednio na `initialize`, `tools/list`, `server/discover` oraz `ping` z lokalnego pliku cache (`mcp-answers.json`).
   - Klucz cache to `SHA-256([method, essence(params), hello])`, gdzie `essence()` usuwa zmienne pola `clientInfo` i `_meta`. Dzięki temu różni agenci o tych samych możliwościach współdzielą jedną odpowiedź.
2. **Opóźnione uruchomienie programu docelowego**:
   - Dopiero przy pierwszym żądaniu spoza cache (typowo `tools/call`, ale też `resources/read`, `prompts/get` itp.) pośrednik uruchamia docelowy proces.
   - Wysyła mu zapamiętane powitanie `initialize` (z własnym `id = "desk-late-start"`, którego odpowiedź jest połykana przez pośrednika) oraz `notifications/initialized`, a następnie przekazuje właściwe żądanie agenta.
3. **Automatyczne usypianie po samym discovery (`may_rest`)**:
   - Jeśli cache był pusty i pośrednik musiał uruchomić serwer tylko po to, żeby odpowiedzieć na `tools/list`, to po zapisaniu odpowiedzi i `QUIET = 10 s` bezczynności (bez żadnego `tools/call`) zamyka proces potomny. Jeśli serwer wykonał już realną pracę (`worked == true`), zostaje żywy do końca sesji, bo może trzymać stan.
4. **Czyste zamykanie**:
   - Na Unixie łapie `SIGTERM`, `SIGINT`, `SIGHUP`; przy zamknięciu `stdin` zamyka `stdin` dziecka, czeka do `END_LIMIT = 7 s`, a potem wysyła `kill()`.

---

## 3. Projekt ogólnego pośrednika (MCP Lazy Proxy)

### 3.1. Architektura

Zamiast uruchamiać docelowe polecenie MCP bezpośrednio z konfiguracji agenta, Desk (gdy funkcja jest włączona i serwer nie ma wyjątku „Uruchamiaj z każdą sesją”) podstawia w konfiguracji sesji lekkie polecenie pośrednika:

```text
Agent (Claude / Codex / Antigravity / OpenCode / Vibe)
   │  stdio (JSON-RPC 2.0)
   ▼
desk --mcp-proxy --server <id> [--cwd <session-dir>]
   ├── [faza discovery: initialize, tools/list, ping]
   │      └── odpowiedź natychmiast z cache: <support>/mcp-cache/<fingerprint>.json
   │          (proces docelowy NIE startuje; 0 MB dodatkowego RAM)
   └── [pierwsze tools/call / resources/* / prompts/*]
          ├── uruchamia docelowy proces w katalogu sesji (osobny proces na sesję)
          ├── odtwarza initialize + notifications/initialized
          └── przełącza się w przezroczysty tunel stdin/stdout
```

**Ważne założenia projektowe:**
- **Domyślnie włączone (decyzja właściciela 2.01.2027)** — globalny przełącznik w ustawieniach MCP pozwala w każdej chwili wyłączyć leniwy start, a dla pojedynczych serwerów dostępny jest wyjątek „Uruchamiaj z każdą sesją”.
- **Osobny proces na sesję i w jej folderze (`cwd`)** — pośrednik nie współdzieli jednego procesu serwera między sesjami, żeby nie mieszać kontekstu roboczego, zmiennych środowiskowych ani uprawnień projektów.
- **Dotyczy wyłącznie serwerów stdio (uruchamianych poleceniem)** — serwery zdalne HTTP/SSE (`url`) nie tworzą lokalnych procesów, więc pośrednik ich nie owija.
- **Własny `desk-browser`** — korzysta już z wbudowanego leniwego startu; na liście serwerów pokazujemy go jako objęty leniwym startem (bez podwójnego owijania).

### 3.2. Wsparcie dla wszystkich agentów i 3 systemów

Konfiguracja MCP agentów przechodzi w Desku przez `apps/desktop/src-tauri/src/accounts/skills_hub/mcp_entry.rs` oraz `claude_import.rs` / `mcp-sessions`:

| Agent | Format konfiguracji | Gdzie Desk podstawia pośrednik |
| --- | --- | --- |
| **Claude Code** | JSON (`mcpServers` w `mcp-sessions/<slug>.json`) | Generowany per sesja plik `--mcp-config` |
| **Codex** | TOML (`[mcp_servers.<key>]` w `config.toml`) | Pole `command` + `args` w `mcp_entry.rs` |
| **Antigravity** | JSON (`mcpServers` w `~/.gemini/config/mcp_config.json`) | Pole `command` + `args` w `mcp_entry.rs` |
| **OpenCode** | JSON (`mcp` w konfiguracji OpenCode) | Pole `command` + `args` w `mcp_entry.rs` |
| **Mistral Vibe** | TOML (`[[mcp_servers]]` w `config.toml`) | Pole `command` + `args` w `mcp_entry.rs` |

**Zgodność z macOS / Windows / Linux:**
- Ścieżka do binarki Deska (`std::env::current_exe()`) jest zapisywana jako ścieżka bezwzględna bez polegania na `PATH`.
- Na **Windowsie**: wywołanie poleceń `.cmd`/`.bat` (`npx.cmd`, `uvx.exe`) odbywa się przez istniejący mechanizm `crate::background::command` (bez migającego okna konsoli `CREATE_NO_WINDOW`).
- Zamiast przekazywać oryginalne `args` i tajne `env` w wierszu poleceń pośrednika (widocznym w `ps`), pośrednik dostaje wyłącznie `--server <id>` oraz ścieżkę do pliku definicji sesji (uprawnienia `0600` na Unixie), z którego czyta komendę i zmienne.

### 3.3. Zgodność z hamulcem bezpieczeństwa (`brake`)

Hamulec Deska (`apps/desktop/src-tauri/src/brake/hook.rs`, `brake/acp.rs`, `brake/rules.rs`) ocenia wywołania narzędzi po **nazwie serwera i nazwie narzędzia** widzianych przez agenta (np. `mcp__osmates__...` lub nazwa z protokołu ACP).
- Pośrednik **nie zmienia nazwy serwera** w konfiguracji agenta ani nazw narzędzi w `tools/list`.
- Każde wywołanie `tools/call` najpierw przechodzi przez hooki agenta / hamulec Deska, a dopiero po zgodzie trafia na `stdin` pośrednika.
- Dzięki temu wszystkie reguły blokujące, limity i karty zgody działają bez żadnych zmian.

### 3.4. Wyjątek per serwer i odświeżanie listy narzędzi

1. **Wyjątek „Uruchamiaj z każdą sesją” (`eager: true`)**:
   - Zapisywany per serwer w ustawieniach Deska.
   - Gdy włączony, Desk wpisuje do konfiguracji agenta oryginalne polecenie (bez pośrednika) — serwer startuje od razu z sesją. Przydatne dla serwerów, które muszą nasłuchiwać zdarzeń w tle lub utrzymywać stałe połączenie.
2. **Odświeżanie nieaktualnej listy narzędzi**:
   - **Automatyczne**: klucz cache zawiera odcisk (`fingerprint`) komendy, argumentów, listy nazw zmiennych środowiskowych oraz `mtime` pliku wykonywalnego (jeśli to lokalna binarka). Zmiana konfiguracji lub aktualizacja lokalnego pliku unieważnia cache.
   - **Ręczne („Odśwież listę narzędzi”)**: przycisk w ustawieniach MCP (dla jednego serwera lub wszystkich) uruchamia na chwilę serwer w trybie probe, pobiera świeże `initialize` + `tools/list`, zapisuje do cache i natychmiast zamyka proces.
   - **Automatyczne przy błędzie**: jeśli `tools/call` zwróci błąd `Method not found` / nieznane narzędzie po aktualizacji pakietu (`@latest`), pośrednik unieważnia wpis w cache i wysyła `notifications/tools/list_changed`, aby agent pobrał nową listę.

---

## 4. Haczyki i ryzyka techniczne

1. **Logowanie i `stderr`**:
   - Protokół MCP po stdio używa `stdout` wyłącznie na ramki JSON-RPC. Wszelkie logi pośrednika muszą trafiać do pliku logu Deska (`<support>/logs/mcp-proxy.log`), a `stderr` procesu docelowego jest przekazywany na `stderr` pośrednika (plus ostatnie 4 KB buforowane w pamięci do pokazania w UI w razie błędu startu).
2. **Zmienne środowiskowe i sekrety**:
   - Wartości zmiennych (`API_KEY`, `TOKEN`) **nigdy** nie trafiają do `mcp-answers.json` ani do odcisku cache (tylko nazwy kluczy).
   - Pośrednik przekazuje pełne środowisko sesji + nadpisania z definicji serwera w momencie startu dziecka.
3. **Sprzątanie drzewa procesów po zamknięciu sesji**:
   - Wrappery takie jak `uvx` → `python` czy `npx` → `node` tworzą podprocesy. Zabicie samego rodzica może zostawić osierocone procesy potomne.
   - **macOS / Linux**: uruchamiać dziecko w osobnej grupie procesów (`setpgid(0, 0)`), a przy zamykaniu wysyłać `SIGTERM` do całej grupy (`-pgid`), po 5–7 s `SIGKILL`.
   - **Windows**: przypinać dziecko do **Job Object** z flagą `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, dzięki czemu zamknięcie pośrednika (nawet przy crashu) gwarantuje posprzątanie całego drzewa procesów.
4. **Serwery z dynamiczną listą narzędzi zależną od `cwd`**:
   - Niektóre serwery (np. bazodanowe lub projektowe) zwracają różne narzędzia w zależności od katalogu projektu. Klucz cache dla serwerów projektowych powinien zawierać hash `cwd` (lub pozwalać na oznaczenie serwera jako „Zawsze od startu”).
5. **Błąd startu opóźnionego**:
   - Jeśli serwer nie uruchomi się przy pierwszym `tools/call` (np. brak `uvx`, zepsuty pakiet, błąd sieci przy `@latest`), pośrednik zwraca agentowi czytelny błąd JSON-RPC (`-32000` z komunikatem i końcówką `stderr`) oraz zapisuje stan błędu dla UI ustawień MCP, żeby właściciel widział problem i mógł kliknąć „Odśwież listę narzędzi” lub „Spróbuj ponownie”.

---

## 5. Plan etapów wdrożenia

1. **Etap 1 — Akceptacja makiety i projektu** *(bieżący krok)*:
   - Zatwierdzenie klikalnej makiety ustawień MCP (`docs/mockups/leniwy-start-mcp/index.html`) i architektury przez właściciela.
2. **Etap 2 — Rdzeń pośrednika w Rust (`desk --mcp-proxy`)**:
   - Wydzielenie wspólnego silnika `Answers` z `agent_browser/mcp/answers.rs` do reużywalnego modułu `mcp_proxy`.
   - Obsługa grup procesów (Unix) i Job Objects (Windows), bezpieczny plik definicji, logowanie błędów startu i ręczne odświeżanie cache (`tools/list`).
   - Testy jednostkowe: cache hit/miss, replay `initialize`, `may_rest`, czyszczenie drzewa procesów, błąd startu.
3. **Etap 3 — Integracja z konfiguracją agentów i ustawieniami**:
   - Przełącznik globalny (domyślnie ON — decyzja właściciela 2.01.2027) i wyjątki per serwer w ustawieniach Deska.
   - Podstawianie pośrednika w `mcp_entry.rs` / `mcp-sessions` dla Claude, Codex, Antigravity, OpenCode i Mistral Vibe.
   - Weryfikacja, że hamulec (`brake`) i zgody działają identycznie z włączonym i wyłączonym leniwym startem.
4. **Etap 4 — Ekran ustawień MCP i pomiary po wdrożeniu**:
   - Wdrożenie zatwierdzonego UI (stany serwerów, szacunek oszczędności RAM, wyjątek per serwer, przycisk „Odśwież listę narzędzi”, stan błędu).
   - Powtórny pomiar RSS i liczby procesów na tym samym zestawie sesji + `pnpm screens:diff`.
