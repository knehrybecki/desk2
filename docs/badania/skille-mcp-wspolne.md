# Te same skille i MCP u wszystkich agentów

Stan kodu: `8fce2863`, 29.12.2026. To rozpoznanie i propozycja na wydanie po 2.0.21. Makieta „Skille i połączenia: to samo u wszystkich agentów” (`docs/mockups/wspolne-skille`) jest **przyjęta 29.12.2026** w wersji 1. Opis stanu dziś i numery wierszy są sprzed etapu 0.

**Budowa:** stan jest na końcu, w „Stan prac”.

Ścieżki bez folderu są w `apps/desktop/src-tauri/src`. **Kod**: przeczytane w źródle. **Dokumentacja**: przeczytane 29.12.2026 na podanej stronie. **Próba**: druga sesja sprawdziła to 29.12 na Macu właściciela. **Domysł**: trzeba sprawdzić przed budową.

## Wniosek

1. **Jedno źródło skilli jest możliwe.** Folder `~/.agents/skills` czytają Codex, Antigravity, OpenCode, Vibe, Grok, Gemini i Pi. Wystarczą w nim dowiązania do skilli Claude. Próba: 74 dowiązania, Codex i Antigravity je widzą.
2. **MCP wspólnego pliku nie ma.** Każdy agent ma swój plik i format, więc Desk dopisuje wpis każdemu osobno.
3. **Największa dziura dziś to klucze.** Desk po cichu pomija klucz wpisany wprost w ustawieniach Claude. Przełącznik jest włączony, a połączenie nie działa.
4. **Dzisiejszy przełącznik może nadpisać albo usunąć cudzy wpis** o tej samej nazwie. To błąd do naprawy niezależnie od nowej funkcji.

## Stan dziś (kod)

### Co ekran umie

| Rzecz | Gdzie |
| --- | --- |
| Czyta skille z `~/.claude/skills`, `~/.agents/skills`, wtyczek Claude i `<projekt>/.claude/skills` | `claude_import.rs:77` (`discover_all`) |
| Czyta MCP z `~/.claude.json`, `~/.claude/settings.json` i `<projekt>/.mcp.json`; Grok osobno | `claude_import.rs:395`, `accounts/skills_hub/grok.rs:30` |
| Włącza jeden skill albo serwer u jednego agenta | `accounts/skills_hub.rs:362` (`toggle`) |
| Dodaje serwer MCP; z kluczy przyjmuje tylko nazwy zmiennych | `accounts/skills_hub.rs:420`, `accounts/skills_hub.rs:452` |
| Sprawdza, czy serwer odpowiada, bez wywoływania narzędzi | `skills_probe.rs:1` |
| Rozdaje skille wbudowane w Desk siedmiu agentom | `accounts/skills_hub/builtin.rs:58`, `builtin.rs:223` |

### Czego nie da się zrobić przyciskiem

| Brak | Dlaczego | Gdzie |
| --- | --- | --- |
| „Synchronizuj z Claude” | Przycisk jest tylko w podglądzie w przeglądarce. W aplikacji to „Odśwież”, a `onSync` zwraca błąd. Gotowa funkcja w Ruście nie ma wejścia. | `apps/desktop/src/routes/skills.tsx:41`, `apps/desktop/src/routes/dc/skills.logic.ts:128`, `lib.rs:2847` |
| Ta funkcja i tak pomija główne konta | Pisze tylko do dodatkowych kont Codex i Gemini oraz do pliku OpenCode; konto wbudowane omija | `accounts.rs:1340`, filtr `!a.builtin` niżej |
| Jeden błąd zatrzymuje wszystko | Jeden serwer z hasłem w adresie albo poleceniu przerywa całą synchronizację | `claude_import.rs:1056` |
| Klucze | Nagłówek z tokenem jest wyrzucany, także `Bearer ${NAZWA}`. Wartość z `env` zamienia się w nazwę zmiennej, której zwykle nikt nie ustawił | `claude_import.rs:1167` (`env_ref`), `claude_import.rs:1200` (`header_refs`), `chat/connectors.rs:37` |
| Różnice ustawień | „Włączone” znaczy tylko: jest wpis o tej nazwie. Inny adres nie jest pokazany | `accounts/skills_hub.rs:111` (`config_has`) |
| Bezpieczne wyłączenie | Włączenie zastępuje, a wyłączenie usuwa wpis o tej nazwie, także dodany przez człowieka. Zostaje kopia pliku | `accounts/skills_hub.rs:196` (`set_mcp`) |
| Cofnięcie | Kopie `*.desk-backup-…` powstają przy każdej zmianie, ale ekran nie umie ich przywrócić ani posprzątać | `accounts/skills_hub.rs:164` |
| MCP z wtyczek Claude | Nie są czytane | `claude_import.rs:395` |
| Wtyczki nieaktywne i stare wersje | Skan bierze każdy folder `skills` pod `~/.claude/plugins`, bez pytania, czy wtyczka jest włączona | `claude_import.rs:274` |
| Skille i MCP projektu | Tylko odczyt | `accounts/skills_hub.rs:197`, `accounts/skills_hub.rs:325` |
| „Tryb przekazania” | Lista jest zawsze zablokowana w aplikacji | `apps/desktop/src/routes/dc/skills.tpl.html:67` |

### Każdy agent osobno

| Agent | Skille przyciskiem | MCP przyciskiem | Uwagi |
| --- | --- | --- | --- |
| Codex | tak, dowiązanie w `skills` każdego konta | tak, bez wpisanych kluczy | obecna dokumentacja nie wymienia już `~/.codex/skills`, tylko `~/.agents/skills` |
| Antigravity | **nie**, poza wbudowanymi w Desk: `agy` nie ma na liście zapisu (`skillsModel.ts:71`, `skills_hub.rs:8`) | **nie**, nie ma nawet kolumny (`skillsModel.ts:5`) | w czacie Deska dostaje serwery włączone u OpenCode (`chat/rpc.rs:434`), w terminalu nie. Ekran o tym nie mówi |
| OpenCode | tak; skille Claude czyta sam, wyłączenie to reguła | tak, do pliku Deska, nie do `~/.config/opencode` | OpenCode uruchomiony poza Deskiem tego nie zobaczy (`accounts.rs:788`) |
| Vibe | **nie**, poza wbudowanymi | **nie** | czat w Desku też nie dostaje wspólnych serwerów (`chat/rpc.rs:434`) |
| Grok | tylko własne | tylko własne, włącz i wyłącz | według dokumentacji sam czyta skille i MCP Claude |
| Gemini CLI | tak | tak, bez wpisanych kluczy | |
| Pozostali z listy Deska | nie | nie | Aider, Cursor, Copilot, Kimi, Qwen, Pi i inni: brak ścieżek w kodzie |

### Systemy

| System | Skille | MCP |
| --- | --- | --- |
| macOS, Linux | dowiązanie, więc zmiana w Claude jest od razu u innych (`accounts.rs`, `create_symlink`) | ten sam kod; zapis z prawami `0600` (`accounts.rs:236`) |
| Windows | **kopia**. Skille Deska odświeżają się przy starcie, a skille użytkownika dopiero przy ponownym przełączeniu | ten sam kod; pliku nie zawęża się prawami, zostają prawa folderu użytkownika. `npx` wymaga pełnej ścieżki do `npx.cmd` (`skills_probe.rs`, `program`); w zapisywanej konfiguracji nikt tego nie robi |

## Gdzie agenci trzymają skille i MCP (dokumentacja)

| Agent | Skille: użytkownik / projekt | Wspólny `~/.agents/skills` | MCP: użytkownik / projekt | Klucz | Kiedy zadziała |
| --- | --- | --- | --- | --- | --- |
| Claude Code | `~/.claude/skills` / `.claude/skills` | nie jest wymieniony | `~/.claude.json` / `.mcp.json`, `mcpServers` | `${NAZWA}` albo wprost | skille od razu; MCP: domysł, nowa sesja |
| Codex | `~/.agents/skills` / `.agents/skills` | **tak**, dowiązania wprost opisane | `~/.codex/config.toml` / `.codex/config.toml`, `[mcp_servers.x]` | `env_http_headers`, `bearer_token_env_var`, `http_headers`, `http_headers_helper` | skille same, inaczej restart; MCP: domysł, nowa sesja |
| Antigravity | `~/.gemini/config/skills` / `.agents/skills` | **tak**; dowiązań dokumentacja nie opisuje, próba: działają | `~/.gemini/config/mcp_config.json` / `.agents/mcp_config.json`, `mcpServers` z `serverUrl` | `headers`, `env` wprost | `/skills reload` albo nowa rozmowa; MCP po otwarciu `/mcp` |
| OpenCode | `~/.config/opencode/skills` / `.opencode/skills` | **tak**, i `~/.claude/skills` | `~/.config/opencode/opencode.json` / `opencode.json` | `{env:NAZWA}`, `{file:ścieżka}` | nie podano |
| Vibe | `~/.vibe/skills` / `.vibe/skills` | **tak** | `~/.vibe/config.toml` / `.vibe/config.toml`, `[[mcp_servers]]` | `api_key_env` albo wprost | skille same albo `/reload`; MCP nie podano |
| Grok | `~/.grok/skills` / `.grok/skills` | **tak**, i skille Claude | `~/.grok/config.toml` / `.grok/config.toml`; czyta też `~/.claude.json` | `${NAZWA}` | `r` w `/mcps`; skille nie podano |
| Gemini CLI | `~/.gemini/skills` / `.gemini/skills` | **tak** | `~/.gemini/settings.json` / `.gemini/settings.json`, `mcpServers` | `$NAZWA` | `/skills reload`; MCP nie podano |
| Pi | folder użytkownika nie podany | **tak** | nie znaleziono | | `/reload` |

Nie potwierdzono w dokumentacji: Cursor, Copilot, Kimi, Qwen i reszta listy Deska. W pierwszej wersji ich nie obsługujemy i ekran ich nie pokazuje.

Źródła: [Codex, skille](https://learn.chatgpt.com/docs/build-skills.md), [Codex, MCP](https://learn.chatgpt.com/docs/extend/mcp.md?surface=cli), [Antigravity, skille](https://antigravity.google/docs/skills), [Antigravity, MCP](https://www.antigravity.google/docs/cli/mcp), [OpenCode, skille](https://opencode.ai/docs/skills/), [OpenCode, MCP](https://opencode.ai/docs/mcp-servers/), [Vibe, skille](https://docs.mistral.ai/vibe/code/cli/skills), [Vibe, MCP](https://docs.mistral.ai/vibe/code/cli/mcp-servers), [Grok, skille](https://docs.grok.com/build/features/skills-plugins-marketplaces), [Grok, MCP](https://docs.grok.com/build/features/mcp-servers), [Gemini, skille](https://geminicli.com/docs/cli/skills/), [Gemini, MCP](https://geminicli.com/docs/tools/mcp-server/), [Pi](https://docs.earendil.com/pi/latest/skills), [Claude, skille](https://code.claude.com/docs/en/skills), [Claude, MCP](https://code.claude.com/docs/en/mcp). Strony Antigravity przeczytała druga sesja.

**Limity, o których trzeba pamiętać.** Antigravity ma 20 000 tokenów na skille, pomocników i MCP razem i przy przekroczeniu odrzuca największe. Codex daje liście skilli najwyżej 2% kontekstu. Właściciel ma 74 przenośne skille, więc „wszystko” może się u kogoś nie zmieścić. Etap 1 ma to zmierzyć.

**Dwa formaty OpenCode.** Dokumentacja opisuje wersję 2: `mcp.servers.<nazwa>` i `disabled`. Desk pisze `mcp.<nazwa>` i `enabled` (`claude_import.rs:1317`), a na tym Macu jest 1.19.3. Przed budową trzeba sprawdzić obie wersje.

## Propozycja

### Skille: jedno źródło

- Źródłem zostaje folder Claude. Desk kładzie dowiązania w `~/.agents/skills` i pamięta, które są jego. Na Windowsie kopia z odciskiem, odświeżana przy starcie i po zmianie źródła.
- Z wtyczek bierzemy tylko włączone i tylko bieżącą wersję. Ścieżka wtyczki zawiera numer wersji, więc po aktualizacji Desk poprawia dowiązania.
- Skill człowieka o tej samej nazwie zostaje nietknięty i liczy się jako „ma swój”.
- Wyłączenie u jednego agenta to reguła w jego ustawieniach: Codex `[[skills.config]]`, Vibe `disabled_skills`, OpenCode `permission.skill`, Gemini i Grok lista wyłączonych. Dla Antigravity takiej reguły nie znaleziono. Wtedy ten jeden skill schodzi ze wspólnego folderu i dostają go osobno pozostali.
- OpenCode i Grok czytają też folder Claude. Czy pokażą skill dwa razy: domysł, do sprawdzenia w etapie 1.
- `also_reads` (`builtin.rs:153`) nie wie, że Antigravity, Vibe i Grok czytają wspólny folder. Trzeba to uzupełnić, inaczej skill Deska może się u nich powtórzyć.

### Połączenia (MCP)

- Desk zapisuje, co dopisał: agent, plik, nazwa i odcisk wpisu bez klucza. Zmienia i usuwa tylko wpisy, które nadal wyglądają tak, jak je zostawił.
- Ta sama nazwa i te same ustawienia: „ma już”. Ta sama nazwa i inne ustawienia: konflikt, domyślnie zostaje to, co ma agent. Ekran pokazuje różnicę adresu lub polecenia, a przy kluczu tylko „inny klucz”.
- Pliki TOML zmieniamy z zachowaniem komentarzy (`toml_edit`, jak już robi `grok.rs`).
- Antigravity dostaje wpisy we własnym pliku, więc działają w czacie i w terminalu. Trzeba wtedy przestać dawać mu w czacie serwery z pliku OpenCode, bo miałby je dwa razy.
- Uszkodzonego pliku nie ruszamy. Jeden agent z błędem nie zatrzymuje pozostałych.

### Klucze

- Bez zgody żaden klucz nie trafia do innego agenta. Zgoda wymienia nazwy połączeń i mówi, że agent będzie mógł tam czytać i zmieniać to samo co człowiek.
- Pierwszy wybór to odwołanie zamiast kopii: Claude ma już `${NAZWA}` albo agent umie sam zapytać o nagłówek (Codex `http_headers_helper`; próba: działa z CRM). Program, który odpowiada na takie pytanie, daje klucze tylko połączeniom, na które była zgoda.
- Gdzie się nie da (Antigravity, Vibe), klucz przechodzi z pliku do pliku w Ruście. Okno dostaje tylko „używa klucza”. Nie ma go w błędach, logach ani w zapisie zmian.
- Plik z kluczem i jego kopia: `0600`. Na Windowsie prawa tylko dla użytkownika: do zbudowania, dziś tego nie ma.
- Zmiana klucza w Claude idzie dalej tylko przy zgodzie: „Razem z kluczami” albo zgodzie na klucz tego połączenia pod tym samym adresem, i tylko gdy „Trzymaj takie same” jest włączone.

### Cofnij

- Przed zmianą jedna kopia plików z danej operacji, w folderze Deska. Trzymamy pięć ostatnich, starsze Desk kasuje. Dotychczasowych `*.desk-backup-…` nie rusza.
- „Cofnij” zdejmuje tylko to, co Desk dodał, i przywraca wpis zastąpiony przy konflikcie. Nie wgrywa całej starej kopii, bo skasowałby zmiany zrobione później.

**Co cofa „Cofnij” (reguła po próbie 2.0.22).** Ostatnią zmianę człowieka na tym ekranie w tym, co mają agenci: duży przycisk, pasek o nowym połączeniu, pojedynczy przełącznik (też wyłączenie i Claude), dodane połączenie. Trzymamy pięć ostatnich.

- Kliknięcie, po którym nic się nie zapisało, nie jest zmianą. Okno z błędem nie ma wtedy „Cofnij”.
- Okno wskazuje zmianę numerem. Gdy jest już nowsza, Desk nic nie cofa i mówi o tym.
- To, co Desk zrobił sam, ma własne „Cofnij”: w dymku i w wierszu „Ostatnio Desk sam”. Opis niżej.
- „Tylko dla Claude” i **wyłączenie** „Trzymaj takie same” nie zmieniają ustawień agentów, więc „Cofnij” ich nie dotyczy.
- Razem z kluczem znika zgoda w `share.json` i kopie pliku, w których był. „Cofnij” kopii nie czyta: każda zmiana pamięta, co było przed nią.

### „Trzymaj takie same”

**Jedna zgoda, potem samo** (słowa właściciela 29.12: „skille i mcp powinny też z automatu działać”). Kod: `share/same.rs` (co wolno) i `share/watch.rs` (kiedy).

- **Zgoda** pada raz: w pytaniu, które Desk sam pokaże, gdy innym czegoś brakuje, w oknie „Daj” albo przełącznikiem na ekranie. „Razem z kluczami” obejmuje klucze obecnych i przyszłych połączeń. „Bez kluczy” to osobny przycisk. „Nie teraz” kończy pytania. Pytanie bez odpowiedzi wraca po następnym starcie.
- Wcześniejsza zgoda na same skille albo na klucz jednego połączenia nie jest tą zgodą. Bez niej nic nowego nie wychodzi. Jedyny zapis: dowiązanie do skilla, który człowiek dał agentowi ręcznie, idzie za aktualizacją jego wtyczki i znika razem ze skillem. Wyłączony przełącznik zatrzymuje także to.
- **Co idzie samo:** nowe, zmienione i usunięte skille i połączenia użytkownika, do każdego agenta na komputerze, też zainstalowanego później. Zmienić i usunąć Desk może tylko to, co sam wpisał i czego nikt potem nie ruszył.
- **Co nigdy samo nie idzie:** skille i MCP projektu (`.mcp.json`, `.claude` w projekcie, sekcja projektu w `~/.claude.json`, wtyczki projektu), „Tylko dla Claude” i to, co odznaczono w oknie „Daj”.
- **Co zostaje, jak jest:** cudzy albo ręcznie zmieniony wpis; rzecz wyłączona na ekranie albo w pliku agenta; wpis lub skill, który człowiek usunął prosto u agenta; to, co cofnięto. Konflikt nie wstrzymuje reszty.
- Połączenie albo skill tylko **wyłączone** w Claude zostaje u innych. Znika dopiero to, co z Claude usunięto.
- **Klucz** to też token w adresie (ścieżka, zapytanie, hasło) i w argumentach polecenia. Lepiej zapytać raz za dużo. „Bez kluczy” kończy też wcześniejsze zgody na pojedyncze klucze.
- **Kłopot z plikiem agenta:** ponowne próby po 0,5, 2, 8 i 32 minutach, potem co godzinę. Człowiek dowiaduje się raz, dopiero gdy druga próba się nie uda.

**Co cofa które „Cofnij”**

| Gdzie | Co cofa |
| --- | --- |
| Góra ekranu, okno po „Daj” | ostatnią zmianę człowieka. Jeśli była nią zgoda, to także wszystko, co Desk rozdał sam od tamtej chwili, razem z kluczami |
| Dymek i „Ostatnio Desk sam” | tylko ten jeden raz, gdy Desk coś zrobił. Zgoda zostaje |

Cofniętego Desk nie rozda sam ponownie. Skilla usuniętego z Claude „Cofnij” nie przywróci, bo nie ma już do czego prowadzić dowiązania. Przywrócone połączenie, którego Claude już nie ma, staje się wpisem człowieka. Osobne „Cofnij” ma pięć ostatnich razy; starsze cofają się razem ze zgodą.

**Koszt w spoczynku.** Co 30 s Desk porównuje daty kilku plików i `SKILL.md` każdego skilla, bez otwierania ich. `~/.claude.json` czyta dopiero, gdy ma nową datę, i idzie dalej tylko przy innych połączeniach. Nowego agenta szuka co 5 minut. Bez zgody (po „Nie teraz” albo po wyłączeniu) sprawdza datę jednego pliku. Pomiar tych samych kroków skryptem w Pythonie na zmyślonym katalogu (100 skilli, `~/.claude.json` ok. 1 MB): 0,2 ms na sprawdzenie i 0,8 ms na odczyt pliku, czyli najwyżej 0,003% jednego rdzenia. To szacunek: kodu w Ruście jeszcze nie zmierzono. Czujki systemu nie użyto, bo `~/.claude.json` leży wprost w folderze domowym i Desk budziłaby każda zmiana w nim.

Zmiana dociera zwykle w pół minuty. Na Windowsie skille są kopiami: zmiana w podfolderze skilla (np. `scripts/`) dochodzi przy następnym starcie albo po wejściu na ekran.

### Czego się nie przeniesie

| Rzecz | Co mówi ekran |
| --- | --- |
| Łączniki konta claude.ai (Gmail, Dysk, Slack) | są podłączone do konta Claude, w innym agencie trzeba je podłączyć osobno |
| Wtyczki Claude: polecenia, hooki, pomocnicy | działają tylko w Claude; skille i zwykłe MCP z wtyczki przechodzą |
| Skille konta oparte na narzędziach Claude (np. `chrome-browser`, `computer-use`) | działają tylko w Claude |
| MCP z folderu wtyczki (`CLAUDE_PLUGIN…`) i SSE u agentów bez SSE | ten agent tego nie obsługuje |
| Połączenia z logowaniem w przeglądarce | wpis przejdzie, zalogować się trzeba raz w każdym agencie |
| Skille i MCP projektu | zostają w projekcie; osobna decyzja później |

## Plan budowy

Każdy etap kończy się próbą w Desk Dev na kopii ustawień, a potem na macOS, Windows i Linux.

| Etap | Co | Wielkość |
| --- | --- | --- |
| 0. Naprawa dzisiejszego przełącznika | nie nadpisuje i nie usuwa cudzych wpisów; połączenie z kluczem, którego nie przeniósł, nie udaje włączonego | mały: `skills_hub.rs`, ok. 150 wierszy |
| 1. Rozpoznanie i skille | jeden spis „kto co ma” dla sześciu agentów, wspólny folder, wtyczki włączone i w bieżącej wersji, reguły wyłączenia, kopie na Windowsie, pomiar limitów | średni: ok. 600 wierszy Rusta |
| 2. Połączenia bez kluczy | zapis dla Antigravity i Vibe, poprawiony Codex, OpenCode 1 i 2, zapis zmian, konflikt, „Cofnij” | duży: ok. 900 wierszy Rusta |
| 3. Ekran | góra z przyciskiem, podgląd, wynik, tabela i karty, stany z makiety, pl i en | średni: ok. 700 wierszy TS i CSS |
| 4. Klucze | zgoda, odwołanie zamiast kopii, przepisanie plik do pliku, prawa na Windowsie, osobny przegląd bezpieczeństwa | duży: ok. 500 wierszy i przegląd |
| 5. „Trzymaj takie same” | porównanie przy starcie, nowe połączenie do zgody, zmiana klucza | mały: ok. 250 wierszy |

Etap 0 można wydać osobno. Etapy 1–4 wychodzą razem, bo bez kluczy przycisk nie dawałby „tego samego”. Etap 5 może dojść w następnym wydaniu, a wtedy przełącznik pojawi się dopiero z nim.

Testy, które łapią poważny błąd: cudzy wpis zostaje po włączeniu, wyłączeniu i cofnięciu; klucz nie pojawia się w odpowiedzi do okna ani w błędzie; błąd zapisu u jednego agenta nie psuje pozostałych.

## Sprawdzone przed budową (29.12.2026)

Próby na katalogu tymczasowym z własnym `HOME`: Codex 0.180.0, OpenCode 1.19.3, Grok 2.0.15, Vibe 3.2.8. Antigravity wymaga logowania, więc tu są tylko jego wbudowana dokumentacja, lista zmian i skille na tym Macu.

1. **Podwójne skille: nie.** OpenCode i Grok pokazują jeden wpis, gdy ten sam skill jest w `~/.claude/skills` i `~/.agents/skills`.
2. **Dowiązania: tak** u Codexa, OpenCode, Grok i Vibe. W Antigravity działają od dawna dowiązania do skilli Deska. Gemini CLI nie jest zainstalowane, więc jest niesprawdzone.
3. **Antigravity nie umie pominąć skilla ze wspólnego folderu.** Wyjątki w `skills.json` opisano tylko dla folderów wpisanych w tym pliku. Własne dowiązanie Desk po prostu zdejmuje.
4. **Limit Antigravity: 74 skille powinny się zmieścić (szacunek, nie próba).** 20 000 tokenów dotyczy nazw i opisów, a nie treści. Nagłówki 89 skilli na tym Macu mają razem 36 tys. znaków, czyli około 9–12 tys. tokenów.
5. **OpenCode 1.19.3 używa `mcp.<nazwa>` i `enabled`**, czyli tego, co Desk już pisze. Wersji 2 nie sprawdzono, bo jej tu nie ma.
6. **`agent-parity` na Macu właściciela:** skill we wspólnym folderze liczy się jako „ma już”, a Desk go nie zdejmuje.

Przy okazji:

- **Reguła wyłączająca skill w Codeksie nie działała.** Desk wpisywał ścieżkę folderu, a Codex uznaje tylko nazwę albo ścieżkę `SKILL.md`. Do tego dwa skille o nazwach, z których jedna zaczyna drugą (`cloudflare`, `cloudflare-one`), dawały błąd zapisu. Etap 1 naprawia oba.
- **Grok sam czyta skille Claude i serwery z `~/.claude.json`, razem z kluczami.** Desk nic tu nie dokłada i nie może tego zatrzymać. Ekran ma to mówić.
- **Vibe** zapisuje MCP w `[[mcp_servers]]`, nagłówki w `auth.headers`, a pojedynczy serwer wyłącza polem `disabled`.

### Zmiany wobec propozycji

- **Dowiązania leżą we własnym folderze każdego agenta, nie w `~/.agents/skills`.** Wspólny folder dałby skill także agentowi odznaczonemu w podglądzie, a w Antigravity nie dałoby się go wyłączyć. Źródłem nadal jest jeden folder Claude.
- **Windows:** dowiązanie wymaga tam uprawnień administratora albo trybu programisty, więc Desk robi kopię z odciskiem i odświeża ją przy starcie. Kopii, którą ktoś zmienił, nie rusza.
- **MCP dla OpenCode zostaje w pliku Deska.** Działa w kafelkach i w czacie, nie działa w OpenCode uruchomionym poza Deskiem.

## Stan prac

| Etap | Stan |
| --- | --- |
| 0 | gotowy, testy zielone |
| 1 | skompilowany; poprawki po przeglądzie bezpieczeństwa czekają na kompilację |
| 2, 4, 5, Rust | napisane, czekają na kompilację |
| 3, ekran | gotowy, obejrzany na danych pokazowych we wszystkich stanach |

Zostaje próba na żywo w Desk Dev na kopii ustawień:

1. Czy czat z Antigravity i Vibe widzi połączenia z ich własnych plików. Dla Antigravity próba była tylko w terminalu.
2. Kopie skilli i odświeżanie na Windowsie.
3. Vibe, Grok i Gemini z prawdziwym serwerem z kluczem.
4. Mac właściciela, gdzie skrypt `agent-parity` już coś dodał: ekran ma pokazać „ma wszystko” albo różnice, bez zmian w plikach.

**Automat (`wf/po-2021/skille-same`):** Rust i testy napisane, czekają na kompilację. Okno gotowe, obejrzane na danych pokazowych. Próba na żywo, na zmyślonym domu z `DESK_ASK_SKILLS=1` (bez tego Desk Dev sam nie pyta):

1. Start: karta z pytaniem. „Nie teraz”, restart: pytania nie ma, pliki agentów mają te same sumy.
2. Czysty dom, „Tak, razem z kluczami”: wszyscy mają to samo, dymek z „Cofnij”.
3. Bez wchodzenia na ekran dodaj, zmień i usuń skill i połączenie w Claude. Do ok. 40 s zmiana jest u innych, a dymek mówi co.
4. `.mcp.json` i `.claude/skills` w projekcie: nic z nich u agentów.
5. Wyłącz połączenie u jednego agenta, a u drugiego usuń je w pliku. Po następnej zmianie w Claude nadal ich nie ma.
6. „Cofnij” z dymka: znika tylko to i nie wraca. „Cofnij” u góry po zgodzie: znika wszystko, klucza nie ma w plikach agentów ani w folderze Deska.
7. „Tak, bez kluczy”, potem nowe połączenie z kluczem: pasek i jeden dymek, klucza nigdzie.
8. Zepsuj plik jednego agenta: reszta dostaje swoje, po ok. minucie jeden dymek, po naprawie dochodzi samo.
9. Doinstaluj agenta: do ok. 5 minut ma to samo.
10. Zepsuj `~/.claude/settings.json` przy otwartym oknie „Daj” i kliknij: zdanie po polsku i po angielsku, a na karcie czerwony komunikat o odświeżeniu.
11. Koszt w spoczynku: czas procesora Deska przez 10 minut ze zgodą i po „Nie teraz”.
12. Windows: zmiana w `SKILL.md` dochodzi do kopii.

Różnice wobec makiety: na karcie połączenia jest też przełącznik Claude i przycisk „Sprawdź”, a nazwa skilla otwiera jego podgląd. Te rzeczy były na starym ekranie, a makieta nie mówiła, że znikają.

## Decyzje właściciela

Właściciel przyjął makietę bez uwag, więc obowiązuje to, co na niej widać: góra z listą agentów, nazwa „Połączenia (MCP)”, „Trzymaj takie same” włączone na początku, bez zakładki „Wtyczki”.
