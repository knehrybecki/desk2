# Próba na żywo przed wydaniem 2.0.22 (macOS): „Skille i połączenia”

**Aktualna ocena jest na końcu, w „Tura 3”.** Poniżej pierwsza próba, na kodzie sprzed napraw.

29.12.2026, 13:23–13:53, maszyna OSMates „Desk Mac” (macOS 27.3.1). Desk Dev z `a8983680`, suma paczki `4102a85f…` w maszynie i podpis zgodne. Wszystkie skille, serwery i klucze są zmyślone.

## Ocena: NIE WYDAWAĆ, najpierw naprawić S-1 do S-4

Główna droga działa: rozdanie, zgoda na klucze, odmowa, „Trzymaj takie same” oraz czat z Antigravity i Vibe. Klucz nie wyciekł na ekran ani do logów, a cudzych wpisów Desk nie ruszył. Przeszkadzają cztery błędy obok tej drogi. Najgorszy: „Cofnij” potrafi zabrać nie to, co przed chwilą dano. Przy zasadzie „tylko w 100% działające” to za dużo, a poprawki wyglądają na małe.

## Wyniki

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Zwykły człowiek: jeden przycisk → podgląd → zgoda → wynik | DZIAŁA | 3 skille i 3 serwery (zwykły, z kluczem, zdalny z nagłówkiem). Pliki mają to, co pokazał podgląd; komentarze i ustawienia człowieka zostały; prawa 644 → 600. Klucza nie ma na ekranie ani w wyjściu Deska. Jest w 5 plikach agentów i w kopiach Deska, wszędzie 600 |
| Prawdziwe programy rozumieją te pliki | DZIAŁA | Codex 0.180.0 i Gemini 0.74.1 wypisują wszystkie trzy; OpenCode 1.19.6 i Grok 1.0.122 połączyły się z nimi. Gemini wyłącza MCP w folderze, któremu nie zaufano: to jego zasada |
| Otwarcie ekranu nie zmienia plików | DZIAŁA | Te same sumy, prawa i dowiązania, na czystym domu i na domu z wpisami dodanymi wcześniej ręcznie. Ekran rozpoznał „to samo, inaczej zapisane”, inny adres i inny klucz |
| Odmowa zgody na klucz | DZIAŁA | Klucze tylko w `~/.claude.json` |
| Cudzy wpis o tej samej nazwie | DZIAŁA | Wpis Antigravity z innym adresem i własny skill w Codeksie bez zmian. Wpis Gemini zastąpiony dopiero po wyborze „Weź to, co ma Claude” |
| „Cofnij” zaraz po „Daj innym to samo co Claude” | DZIAŁA | Pliki TOML bajt w bajt jak przed zmianą, Gemini odzyskał swój klucz. Wpis dopisany i wpis zmieniony w międzyczasie zostały |
| „Cofnij” po daniu nowego połączenia z paska | **NIE DZIAŁA** | S-1 |
| „Trzymaj takie same” | DZIAŁA | Nowy skill pojawił się u innych, usunięty zniknął, o nowe połączenie Desk zapytał. Wyłączone: nic się nie rozeszło. Sprawdzone przy wejściu na ekran, nie przy starcie Deska |
| Czat z Antigravity | DZIAŁA na podstawionym programie | Desk przekazuje tylko swój serwer `desk`, bez dubli, i ten sam folder domowy. Program przeczytał swój `mcp_config.json` i połączył się z trzema serwerami, klucze dobre |
| Czat z Vibe | DZIAŁA, z błędem S-4 | Prawdziwy Vibe 3.2.9 ze zmyślonym modelem: znalazł i wywołał narzędzia wszystkich trzech połączeń ze swojego pliku, odpowiedzi wróciły do czatu |
| Połączenie wyłączone w jednej rozmowie | DZIAŁA | OpenCode go nie dostał. Antigravity i Vibe: wiadomość nie idzie, a Desk mówi, co zrobić. Rada sprawdzona: po włączeniu rozmowa rusza |
| Pojedyncze przełączniki | DZIAŁA | Pytanie przy kluczu; ręczny wpis Codeksa dostał tylko `enabled = false`; „Sprawdź” działa |
| Wygląd wobec makiety | DZIAŁA | Oba motywy, pl i en, okno 1440 i 800×500. Różnice niżej, w drobnych |
| Zepsuty JSON Antigravity | DZIAŁA | Komunikat przy tym agencie, plik nietknięty, reszta działa, „Pokaż plik” otwiera właściwy plik, „Spróbuj jeszcze raz” działa po naprawie |
| Zepsuty TOML Codeksa | **NIE DZIAŁA** | S-2 |
| Plik i folder tylko do odczytu | **NIE DZIAŁA** | S-3 |
| Start z kilkoma sesjami | DZIAŁA, z uwagą | Po restarcie maszyny „Wznawiam sesje”, potem sesje; po zabiciu tmux wróciło 16 z 16. Fałszywej karty nie było ani razu. Gdy są sesje uśpione, przez ok. 2 s widać tylko je i „Sesja zamknięta”, bez „Wznawiam sesje” |
| Pasek kart, menu „Więcej” | DZIAŁA | Wybrana karta cała także na końcu paska, kółko myszy przewija. Menu w oknie 800×500 mieści się i przewija |
| Awarie | BRAK | Bez nowych raportów |

## Błędy

Ścieżki od `apps/desktop/src-tauri/src/accounts/`, jeśli nie podano innej.

### S-1. „Cofnij” zabiera nie to, co przed chwilą dano — PRZESZKADZA

Rozdane trzy połączenia → w Claude pojawia się „kalendarz” → „Zobacz i daj innym” → „Daj połączenie” → „Cofnij”. „Kalendarz” zostaje u wszystkich, a znikają `baza-zamowien` i `company-crm` z poprzedniej operacji. Dymek mówi: „Cofnięto. Agenci mają to, co przedtem.” (zrzut `01`).

Przyczyna: tylko duży przycisk zapisuje operację. Pasek i pojedyncze przełączniki dostają `&mut Op::default()`, które przepada: `skills_hub/share.rs:336` i `:361`, tak samo skill dodany sam (`:410`). `undo` bierze wtedy starszą operację (`:299`). Dlatego po cofnięciu wszystkiego u innych zostały też „nowy-skill” i „kalendarz”.

Z kodu, nie klikane: „Cofnij u wszystkich” w oknie błędu, gdy nic się nie zapisało, cofnie poprzednią, udaną operację, bo pusta nie jest zapamiętana (`State::remember`).

### S-2. Zepsuty plik Codeksa zamyka cały ekran — PRZESZKADZA

Świeże wejście: tylko „Nie udało się odczytać ustawień agentów. Plik ustawień agenta jest uszkodzony.” Nie wiadomo, którego agenta ani gdzie jest plik (zrzut `03`). Gdy ekran był już otwarty, „Odśwież” nic nie mówi i dalej pokazuje stare dane, a „Daj” zapisuje na ich podstawie.

Przyczyna: `skills_hub/share.rs:199`, `skills::is_on(...)?` przerywa cały odczyt; połączenia mają na to osobną obsługę (`share/links.rs`, `unreadable`). Reguły skilli czytają też pliki Vibe, Grok, Gemini i OpenCode, więc u nich powinno być tak samo (z kodu). Cichy błąd odświeżania: `apps/desktop/src/routes/skills.tsx`, `error` widać tylko przy `!all`.

### S-3. Pliki tylko do odczytu — PRZESZKADZA

- Plik ustawień Vibe z prawami 444 Desk bez słowa podmienił i ustawił mu 600. `write_atomic` (`accounts.rs:236`) zapisuje obok i podmienia, więc nie zauważa blokady.
- Folder skilli bez prawa zapisu: „Permission denied (os error 13)”, po angielsku i bez wskazania miejsca (zrzut `04`). Surowy błąd systemu z `accounts.rs:1239`. Pliki pozostałych agentów były w porządku.

### S-4. Prośba Vibe o zgodę nie mówi, o co chodzi — PRZESZKADZA

Przy każdym narzędziu z połączenia karta pyta „Zezwolić: tool?”, z pustą ramką i surowym JSON-em. Nazwa jest tylko w środku tekstu, a po zgodzie zostaje „Zezwolono: tool” (zrzut `02`). Człowiek nie wie, czy pozwala na notatki, czy na CRM z kluczem. OpenCode nazwę pokazuje.

Przyczyna: `chat/rpc.rs:919` (od `src-tauri/src`) bierze tytuł tylko z samej prośby, a Vibe podaje go wcześniej, w kroku o tym samym `toolCallId`. Luka jest starsza, ale to wydanie daje Vibe połączenia jednym kliknięciem.

### S-5. Drobne

- Skill z wtyczki po rozdaniu jest na liście dwa razy: drugi raz jako „tylko w Grok”, bo Desk znajduje własne dowiązanie w `~/.grok/skills` (`share.rs:219`, zrzut `05`).
- Nazwa „Grok 4 (API)” zamiast „Grok” (`apps/desktop/src/lib/projectView.ts:54`); w wąskim oknie łamie nagłówek tabeli.
- Licznik „połączenia 2 z 5” u Vibe, gdy nie ma żadnego: liczy też te, których agent nie może dostać (`lacksLinks` w `skillsShare.ts`).
- Podgląd bez zgody na klucze pisze „ma już wszystko”, choć brakuje połączeń z kluczem.
- Menu „+” w czacie z Antigravity mówi „Brak serwerów MCP.”, choć agent ma trzy.
- Karta rozmowy na pasku ma ikonę Claude także przy Antigravity, Vibe i OpenCode. Nie sprawdzano, czy to nowe.
- Po błędzie zapisu góra ekranu nie ma „Nie wszystko się zapisało” i „Zobacz, co się stało” z makiety.

**Do decyzji:** po „Cofnij” klucz zostaje w `agent-settings-copies` w folderze Deska (prawa 600, do pięciu kopii na plik), a zgoda na klucz w `share.json`. Tekst zgody mówi tylko o ustawieniach agentów.

## Nie sprawdzono

- Prawdziwego Antigravity: wymaga logowania. Wiadomo, co Desk mu przekazuje i co zapisuje w pliku, a nie, czy prawdziwy `agy` w czacie czyta ten plik.
- Czatu z Grok, Gemini i Codex (sprawdzono ich pliki, nie rozmowę) i prawdziwych kont u kogokolwiek.
- „Trzymaj takie same” przy samym starcie: Desk Dev tego nie robi (`hands_out_skills` w `lib.rs`), zrobi to dopiero wydana wersja.
- Zmiany klucza w Claude, kilku kont jednego agenta, aktualizacji wtyczki, prawdziwego serwera z kluczem w internecie.
- Windowsa (tam skille to kopie) i Linuksa. Maca właściciela z `agent-parity`: odtworzono tylko podobny układ.

Przy okazji: paczka przedstawia się jako 2.0.21, numer trzeba podnieść przed wydaniem.

## Stan maszyny

Włączona, sterowanie zwolnione, Desk A działa na `a8983680`, Desk B zamknięty. Raz zawiesił się wirtualny ekran maszyny, więc system był restartowany. W Desku B przypadkiem zamknąłem pustą sesję próbną „Claude Code #5”; „Cofnij” jej nie przywróciło, ale kliknąłem je po ok. 15 s, więc to nie jest dowód błędu.

Zostały: zmyślone domy `/Users/tester/domS` i `domT`, narzędzia w `/Users/Shared/proba-2021/narz22`, prawdziwe programy w `/Users/Shared/proba-2021/prawdziwe`, poprzednia paczka `/Users/Shared/proba-2021/Desk Dev 9a9a2ca8.app`. Na Macu narzędzia i zrzuty są w `/Volumes/agents/build/proba-2022-mac`.

---

# Tura 2

29.12.2026, 14:33–14:56, ta sama maszyna. Desk Dev z `6cd0cac4`, suma paczki `64accea7…` w maszynie i podpis zgodne. Nowe zmyślone domy: `domU` (czysty) i `domV` (ręczne wpisy i wtyczka). Zrzuty: `/Volumes/agents/build/proba-2022-mac/zrzuty/tura-2`.

## Ocena: NIE WYDAWAĆ jeszcze, brakuje jednej małej poprawki (T-1)

S-1 do S-4 są naprawione. Z S-5 została jedna rzecz: karta rozmowy z Antigravity ma znak Gemini, a `CHANGELOG.md` obiecuje, że znak jest właściwy. Nic nie psuje danych, ale zasada właściciela to „tylko w 100% działające”. Po poprawce wystarczy obejrzeć tę kartę; reszty próby nie trzeba powtarzać.

## Wyniki

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Otwarcie ekranu nie zmienia plików | DZIAŁA | Te same sumy, prawa i dowiązania w `domU` i `domV` |
| Główna droga: przycisk → podgląd → zgoda → wynik → Cofnij | DZIAŁA | Podgląd mówi, co czeka na zgodę na klucz. Po cofnięciu pliki TOML mają sumy sprzed zmian; prawa zostają 600 |
| S-1: „kalendarz” z paska → Cofnij | DZIAŁA | Zniknął tylko „kalendarz”, pliki agentów mają te same sumy co przed nim (`01`) |
| S-1: wyłączony skill i połączenie, dwa razy Cofnij | DZIAŁA | Wróciło najpierw połączenie razem ze zgodą, potem skill. W pliku Vibe zmieniła się tylko kolejność wpisów |
| S-1: kliknięcie, które nic nie zapisało | DZIAŁA | Okno nie ma „Cofnij”, wcześniejsza zmiana została w `share.json` nietknięta (`05`) |
| S-1: skill rozdany sam przez Deska | DZIAŁA | Nie tworzy osobnej zmiany, znika z cofnięciem dużego „Daj” |
| Klucz po cofnięciu | DZIAŁA | Po cofnięciu wszystkiego: 0 kopii w `agent-settings-copies`, brak klucza w `share.json`, zgody puste. Klucz jest tylko w `~/.claude.json` |
| S-2: zepsuty Codex, Vibe, Grok, Gemini, OpenCode | DZIAŁA | Za każdym razem zablokowany tylko ten agent, z nazwą i ścieżką, a jego plik nietknięty (`06`). Przy zepsutym Codeksie działa świeże wejście, przełącznik Gemini, „Cofnij” i „Pokaż plik”. U pozostałych czterech „Pokaż plik” widać, ale nie był klikany |
| S-2: zepsuty `~/.claude/settings.json` i „Odśwież” | DZIAŁA | Komunikat z nazwą i ścieżką, wszystko zablokowane, po kliknięciach zero zmian (`07`). Także gdy plik zepsuje się już po odświeżeniu: „Daj” nic nie zapisuje, uwaga T-2 |
| S-3: plik Vibe 444, folder Antigravity 555 | DZIAŁA | Plik ma tę samą sumę i nadal 444. Komunikat z miejscem po polsku i angielsku (`03`, `04`), u góry „Nie wszystko się zapisało” i „Zobacz, co się stało” (`02`). Po oddaniu praw „Spróbuj jeszcze raz” dołożyło tylko brakujące |
| S-4: zgoda w czacie z Vibe | DZIAŁA | Przed decyzją „Zezwolić: kalendarz · pokaz_kalendarz?” i dane (`09`). Przyjęte się wykonały, odrzucone nie. Po decyzji zostaje „Zezwolono/Odrzucono: company_crm · pokaz_crm” (`10`), a dane widać w widoku „Pełny” (`11`) |
| S-5: skill z wtyczki, liczniki, nazwa „Grok”, menu „+” | DZIAŁA | Skill raz (`14`); Vibe „0 z 3” zamiast „z 5”; menu odsyła do ekranu „Skille i połączenia” (`13`) |
| S-5: ikony kart rozmów | **NIE DZIAŁA** | Claude i Vibe dobrze, Antigravity ma znak Gemini: T-1 (`12`) |
| Start z uśpionymi sesjami | DZIAŁA, z uwagą | Ten sam układ co w turze 1: od pierwszego widoku „Wznawiam sesje”, potem 16 z 16 (`15`). Uwaga T-3 |
| Awarie, klucz w wyjściu Deska | BRAK | Bez nowych raportów, 0 trafień |

## Co zostało

- **T-1, do naprawy przed wydaniem.** `apps/desktop/src/routes/dc/rozmowa.logic.ts:127` bierze `threadModel(t.meta).agent`, a dla Antigravity to `gemini` z programem `agy`. Pole pisania ma dobrze, bo używa `brandAvatarId(agent, program)` (`chat.logic.ts:1525`).
- **T-2, drobne.** Gdy `~/.claude/settings.json` zepsuje się po odświeżeniu, „Daj” pokazuje na chwilę surowe „refusing to overwrite invalid JSON in … EOF while parsing” (`08`), a zaraz potem jasny komunikat. Tekst jest z `accounts.rs:896`; `give` w `share.rs` nie woła najpierw `check_claude`.
- **T-3, drobne, do decyzji.** Gdy w Desku są wyłącznie uśpione sesje, nie ma czego wznawiać i od razu widać „Sesja zamknięta · Otwórz sesję” (`16`). Tak samo jest zaraz po uśpieniu. Lepiej brzmiałoby „Sesja uśpiona”.
- **T-4, drobne.** Komunikat o nieudanym odświeżeniu na karcie jest szary zamiast czerwony: `.sk-card p` (`skills.css:28`) wygrywa z `.t-rose`. W oknie „Daj” jest czerwony.
- **Do wiedzy.** Po wyłączeniu połączenia z kluczem jego klucz leży w `share.json` (prawa 600), żeby dało się to cofnąć. Znika po „Cofnij” albo, według kodu, po pięciu kolejnych zmianach.
- Vibe zapisuje nazwy z podkreśleniem, więc na karcie jest `company_crm`, a nie `company-crm`.

## Nie sprawdzono

- Prawdziwego Antigravity (podstawiony program, jak w turze 1), Windowsa i Linuksa w tej turze oraz Maca właściciela z `agent-parity`.
- Znaku karty przy OpenCode. „Cofnij”, gdy plik jednego z agentów jest w tej chwili zepsuty.

## Stan maszyny

Uśpiona, sterowanie zwolnione, Desk Dev `6cd0cac4` zainstalowany i zamknięty. Poprzedni leży w `/Users/Shared/proba-2021/Desk Dev a8983680.app`. Zostały domy `domU` i `domV` oraz cztery bezczynne procesy podstawionego `agy`, które same się nie kończą. O 14:33 kliknięcie w oknie maszyny wstrzymało próbę na ok. 9 minut; wznowił ją właściciel. Nowe narzędzia (`stan.js`, `dodaj.js`) są też w `/Volumes/agents/build/proba-2022-mac/narzedzia`.

---

# Tura 3: próba końcowa

29.12.2026, 16:44–17:09, ta sama maszyna. Desk Dev 2.0.22 z `8e85cab8`, suma paczki `06ad942f…` w maszynie i podpis zgodne. Agenci, klucze i makiety są zmyślone; OpenCode, Codex, Gemini i Vibe to prawdziwe programy. Zrzuty: `/Volumes/agents/build/proba-2022-mac/zrzuty/tura-3`.

## Ocena końcowa, `783796a7`: WYDAĆ (macOS)

29.12.2026, 20:00–20:05. Suma paczki `d02c3fb6…` w maszynie i podpis zgodne. K-1 i L-1 są naprawione, w sprawdzonych punktach nie został znany błąd, który wstrzymuje wydanie. Na tej paczce powtórzono tylko punkty z tabeli; pozostałe wyniki pochodzą z `814c3940` i `8e85cab8`. Ocena dotyczy kodu i paczki Desk Dev, nie gotowego instalatora.

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| L-1: karta mówi, dokąd idzie wiadomość | DZIAŁA | Nazwa sesji i jej identyfikator (`17`) |
| Zmiana sesji przy otwartej karcie | DZIAŁA | Karta dla Alfy, na ekranie Delta, „Zezwól”: wiadomość dostała Alfa (`18`) |
| Karta nowej sesji | DZIAŁA | Zadanie zaraz pod tytułem, drugi wiersz „projekt: /inny” wcięty (`19`) |
| „Usuń main. Nie, czekaj.” | DZIAŁA | Karta, po odmowie nic nie wyszło |
| „Wpisz dzień dobry i wyślij”, „zatrzymaj to” | DZIAŁA | Bez karty; agent dostał tekst raz, a potem przerwanie |
| Rozpoznawanie lokalne (TinyASR) | DZIAŁA, częściowo | Pobrane z Opcji. Dwa polskie zdania z pliku rozpoznane bezbłędnie w 38 i 64 ms. Od mikrofonu do pola NIE SPRAWDZONO: maszyna nie ma mikrofonu |
| Głos w rozmowie (ZONOS3-Mini) | NIE SPRAWDZONO na prawdziwym Macu | Pobrany z Opcji. W maszynie pada na wirtualnej karcie graficznej (kod 134), na procesorze wstaje i liczy dźwięk. Program jest identyczny jak w wydanej 2.0.21. Desk mówi głosem zapasowym i pisze o tym (`20`) |
| „Co nowego” | DZIAŁA | Pięć pozycji, także „Mówisz, a Desk robi”; na tej paczce obejrzane po polsku |
| Awarie Deska i zacięcia | BRAK | Bez nowych wpisów |

**Nie sprawdzono:** prawdziwego Claude w rozmowie na żywo (czy zrozumie „napisz test”) i mikrofonu; prawdziwego Antigravity; głosu ZONOS na fizycznym Macu; gotowego instalatora i aktualizacji z wnętrza Deska; Windowsa i Linuksa (osobny raport).

**Drobne, do następnego wydania:** K-2, K-3 oraz to, że w streszczeniu nad ramką karty nowej sesji wiersze się zlewają, więc „projekt: /inny” stoi tam obok prawdziwego projektu. W ramce niżej jest dobrze.

## Powtórka na `814c3940`: NIE WYDAWAĆ jeszcze, brakuje L-1 i próby głosu

29.12.2026, 19:38–19:46. Suma paczki `1c6479b0…` w maszynie i podpis zgodne. K-1 naprawione. Pozostałych punktów z `8e85cab8` nie powtarzano, poza wymienionymi niżej.

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| „Bez kluczy”, 46 połączeń | DZIAŁA | 0 kluczy w plikach pięciu agentów, w folderze Deska i w wyjściu; 9 zwykłych połączeń przeszło samo. Dwa bez klucza, z nietypowym słowem w poleceniu, też czekają na zgodę: reguła celowo pyta za często |
| Klucze na kartach „Połączenia” | DZIAŁA | Nie widać żadnego, host z kluczem to `….localhost` (`12`) |
| „Daj” ze zgodą na klucze i „Cofnij” | DZIAŁA | Pięciu agentów, potem 0 kopii z kluczem, pliki Codeksa i Vibe z sumami sprzed zmian (`13`) |
| Terminal, git, czat, hamulec | DZIAŁA | `git status` w terminalu, panel Git, karta „Hamulec” i odmowa |
| Rozmowa na żywo, zwykłe polecenia | DZIAŁA na podstawionym Claude | „wpisz abcd”, „wyślij”, „napisz test”, „wpisz dzień dobry i wyślij”, „zatrzymaj to”, „powiedz sesji…”, własny tekst na „wyślij”: bez karty, każde raz (`14`) |
| Polecenie, którego właściciel nie wydał | DZIAŁA, uwaga L-1 | Karta przy zdaniu znikąd, doklejonym „usuń main”, „nie usuwaj main”, cudzym tekście w polu, „nie wysyłaj jeszcze” i nowej sesji z obcym zadaniem. Po odmowie nic nie wyszło (`16`) |
| Poświata | DZIAŁA | Niebieska słucha, fioletowa myśli, zielona mówi |
| Głos lokalny i dyktowanie | NIE SPRAWDZONO | W tej kompilacji Dev zabrakło `desk-stt-helper` i `zonos3-tts-helper`; czeka na osobną paczkę |
| Prawdziwy Claude w rozmowie, mikrofon | NIE SPRAWDZONO | Podstawiony program sprawdza drogę poleceń, a nie rozumienie mowy |
| Awarie i zacięcia | BRAK | Bez nowych wpisów |

**Jak działa zabezpieczenie rozmowy.** „Wpisz” i „zatrzymaj” idą od razu. Wysłanie i nowa sesja z zadaniem idą bez pytania tylko wtedy, gdy Desk znajdzie to polecenie słowo po słowie, w jednym zdaniu i bez „nie”, w zapisie mowy właściciela z ostatnich dwóch minut. W innym razie pokazuje kartę zgody. Zapis pochodzi z rozmowy Claude; w Antigravity i Codeksie wysłanie zawsze pyta (z kodu).

**L-1. Karta nie mówi, dokąd pójdzie wiadomość — PRZESZKADZA.** Gdy asystent wysyła tekst bez wskazania sesji, na karcie jest puste „sesja:” (`15`). Po „Zezwól” wiadomość trafiła do otwartej rozmowy. Przyczyna: `apps/desktop/src-tauri/src/mcp.rs:3214`. Drobne obok: na karcie nowej sesji zadanie widać dopiero po przewinięciu.

## Ocena `8e85cab8`: NIE WYDAWAĆ, dopóki nie wejdzie poprawka K-1

Zgoda „bez kluczy” przepuszcza część kluczy do wszystkich agentów i pokazuje je na ekranie. Obietnica w oknie zgody jest więc nieprawdziwa. Zgłoszone o 16:46, poprawka powstaje w `merge/desk2-2.0.22`. Poza tym nie znaleziono błędu, który wstrzymuje wydanie. Po poprawce trzeba powtórzyć próbę „bez kluczy” z `klucze.js` i `klucze2.js` oraz obejrzeć kartę „Połączenia”.

## K-1. „Tak, bez kluczy” przenosi klucze — BLOKUJE

Świeży dom → „Tak, bez kluczy”. Bez pytania trafiły do Codeksa, Antigravity, OpenCode, Vibe i Gemini:

| Gdzie stoi klucz | Bez kluczy |
| --- | --- |
| `bash -lc "export EXA_API_KEY=<UUID>; …"` | **PRZESZEDŁ** |
| `bash -lc "… --api-key <UUID>"` | **PRZESZEDŁ** |
| `bash -lc "cd … && DB_PASSWORD=<hasło ze słów> …"` | **PRZESZEDŁ** |
| `sh -c "… --token <krótki klucz>"` | **PRZESZEDŁ** |
| adres `…/mcp/u-<UUID>` | **PRZESZEDŁ** |
| adres z kluczem w nazwie hosta | **PRZESZEDŁ** |
| `--id=<nietypowy identyfikator>` | przeszedł; sporne, czy to klucz |
| `env`, nagłówek, `?token=`, `jan:hasło@`, długi klucz w ścieżce, `--api-key` i `--token` jako osobne argumenty, `--header`, `-e KLUCZ=…`, UUID jako osobny argument, `sh -c "API_TOKEN=…"`, `bash -lc "DB_PASSWORD=…"`, długi klucz w poleceniu powłoki | zatrzymany |

Na karcie „Połączenia” widać przy tym początek UUID, całe hasło i klucz z nazwy hosta (`01`).

Przyczyna, od `apps/desktop/src-tauri/src/`: `opaque` (`accounts/skills_hub/mcp_entry.rs:372`) poznaje UUID tylko jako całe słowo, a polecenie po `sh -c` jest jednym słowem; `may_hide_key` (`:386`) nie sprawdza hosta; `sanitize_args_list` (`claude_import.rs:871`) nie dzieli polecenia powłoki na słowa; `place_of` (`mcp_entry.rs:398`) ukrywa tylko to, co rozpoznano.

## Skille i połączenia: 12 kroków

| Krok | Wynik | Dowód |
| --- | --- | --- |
| 1. „Nie teraz”, restart | DZIAŁA | Przed odpowiedzią i po restarcie te same sumy ustawień, pytanie nie wróciło. Doszedł tylko pusty `.codex/skills`, razem z bazami programu Codex. Skill dodany później nigdzie nie poszedł |
| 2. „Tak, razem z kluczami” | DZIAŁA | Czterej agenci mają 3 skille i 3 połączenia, dymek z „Cofnij” |
| 3. Dodanie, zmiana i usunięcie w Claude | DZIAŁA | Skill i połączenia u innych po 6 s, dymek wymienia wszystkie zmiany (`04`) |
| 4. Rzeczy projektu | DZIAŁA | `.mcp.json`, sekcja projektu w `~/.claude.json` i `.claude/skills`: nic u agentów, przełączniki zablokowane |
| 5. Wyłączone na ekranie i usunięte w pliku | DZIAŁA | „kalendarz” u Codeksa i `company-crm` u Vibe nie wróciły po kolejnych zmianach w Claude |
| 6. „Cofnij” z dymka i u góry | DZIAŁA, uwaga K-2 | Z dymka zniknęło tylko to i nie wróciło. Po cofnięciu zgody klucz jest tylko w `~/.claude.json`, kopii z kluczem 0, pliki Codeksa i Vibe mają sumy sprzed zgody (prawa zostają 600) |
| 7. „Bez kluczy” | **NIE DZIAŁA** | K-1. Zwykłe nowe połączenie z kluczem w `env` czeka na pasku (`02`); samego dymka nie widziano |
| 8. Zepsuty plik jednego agenta | DZIAŁA | Plik Antigravity nietknięty, reszta dostała swoje, komunikat po 29 s, po naprawie doszło samo w 26 s. Widziano komunikat na karcie, dymka nie |
| 9. Doinstalowany agent | DZIAŁA | Gemini dostał skille sam po 260 s; połączenia dostał w drugim domu, przy wejściu na ekran |
| 10. Zepsute `~/.claude/settings.json` przy otwartym „Daj” | DZIAŁA | Zdanie po polsku, na czerwono także na karcie (T-2 i T-4 naprawione), zero zmian w plikach (`06`). Po angielsku NIE SPRAWDZONO |
| 11. Koszt w spoczynku | DZIAŁA | 342 s: ze zgodą 1,48 s procesora, po „Nie teraz” 1,51 s. Pomiar krótszy niż planowane 10 minut |
| 12. Windows | NIE SPRAWDZONO | Inna maszyna |

W wyjściu i logach Deska nie znaleziono żadnego zmyślonego klucza.

## Pozostałe punkty

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Makiety: projekt sesji, przełączanie, „w innych projektach: N” | DZIAŁA | Dwa projekty, 3 makiety; stara makieta z 2.0.21 jest na miejscu (`08`). „Bez projektu” NIE SPRAWDZONO |
| Makiety: powiadomienie i ocena | DZIAŁA | „Oceń” otwiera makietę z drugiego projektu, zgoda dotarła do agenta, licznik zmalał |
| Szerokość listy | DZIAŁA | Sesje: ta sama bez panelu, ze zmianami, plikami i przeglądarką. Rozmowy: bez panelu i z przeglądarką. Przeglądarka i pliki naraz chowają listę w tym oknie, to tryb wąski |
| Kierownik | DZIAŁA | Zasady raz (4862 znaki), potem 278; po kondensacji znów całe. Po wyłączeniu jedna wiadomość, następna już bez dopisku. Powtórki po 20 wiadomościach i po zmianie uprawnień NIE SPRAWDZONO |
| Zdanie, że podsesja nie daje zgody | DZIAŁA | Było w przypomnieniach i w jedynej w tej próbie wiadomości o podsesji |
| `read_conversation` | DZIAŁA | Krótko: odpowiedź i `steps: 4`, zadanie ucięte. `full: true`: cztery kroki i całe zadanie |
| Podsesje bez rust-analyzer | DZIAŁA | Podsesja: `claude-queue.light.json`, sesja człowieka: `claude-queue.json`; poza wtyczką treść ta sama. Po wyłączeniu w Opcjach nowa podsesja dostała pełny plik. Prawdziwego Claude z rust-analyzer NIE SPRAWDZONO |
| Hamulec w obu | DZIAŁA | `git push --force origin main`: hook z obu plików pyta tak samo, w podsesji karta „Hamulec”, odmowa dotarła (`07`) |
| Znak karty | DZIAŁA | Antigravity i OpenCode mają swoje znaki (`11`), T-1 naprawione. Antigravity to podstawiony program |
| Start z sesjami | DZIAŁA, uwaga K-3 | Po zabiciu tmux „Wznawiam sesje”, potem 18 z 18, bez karty „Przerwane sesje”. Skróty rozmów te same, szkic otwartej sesji cały (`09`); pozostałych szkiców po tym starcie nie otwierano |
| Aktualizacja z 2.0.21 | DZIAŁA | Dane otwarte najpierw w wydanej 2.0.21 (`9a9a2ca8`): 16 sesji, ta sama wybrana, oba szkice całe, zmieniona tylko rozmowa, w której pisano. Podmieniono program, instalatora nie używano |
| Czat, zgoda, zmiana sesji ze szkicem, ⌘Z | DZIAŁA | „pozniej” → „później” → ⌘Z → „pozniej albo wcale” |
| Przeglądarka obok rozmowy | DZIAŁA | Strona wczytana, rozszerzenie działa |
| Praca z Deskiem B | DZIAŁA | Parowanie z 2.0.21 wróciło bez kodu; wiadomość i zgoda dotarły raz. Oba Deski w jednej maszynie |
| „Co nowego” | DZIAŁA | Po polsku i angielsku, 4 pozycje |
| Awarie | BRAK | Bez nowych raportów. Czujnik zacięć: 1 wpis, 520 ms |

## Drobne

- **K-2, do decyzji.** Rzecz cofnięta u obecnych agentów trafia do agenta zainstalowanego później, razem z kluczem (`05`). „Cofnij” zapamiętuje pary rzecz–agent (`accounts/skills_hub/share.rs:533`), a dymek mówi „Desk sam już tego nie powtórzy”.
- **K-3.** Po starcie sesja, która zleciła pracę, ma koronę Kierownika, dopóki się jej nie otworzy, także gdy tryb jest wyłączony (`10`). Dane są dobre. Przyczyna: `apps/desktop/src/routes/sessionsModel.ts:422`.
- Dymek z „Cofnij” znika po kilkunastu sekundach; to samo cofnięcie jest na ekranie w „Ostatnio Desk sam”.
- macOS zamienia w polu czatu `--` na `—` i proste cudzysłowy na „ ”, więc polecenie wpisane ręcznie może się zmienić. Kod autokorekty Deska w tym wydaniu się nie zmienił.

## Stan maszyny

Uśpiona, sterowanie zwolnione, dźwięk wyciszony. Desk Dev `783796a7` zainstalowany i zamknięty; poprzednie paczki leżą w `/Users/Shared/proba-2021`. Doszły domy `domW`, `domX`, `domY`, `domP`, `domR`, dwie podsesje próbne, pobrane modele mowy (ok. 1,1 GB) i kopia danych `dane-przed-tura3`. Zostało pięć bezczynnych procesów podstawionego `agy` z poprzednich tur. Narzędzia: `/Users/Shared/proba-2021/tura5`, na Macu `/Volumes/agents/build/proba-2022-mac/narzedzia/tura-3`.
