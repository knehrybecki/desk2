# Próba końcowa Deska 2.0.22: Windows i Linux ARM

**Aktualna ocena jest w części „Ostateczne paczki `783796a7`”.** Dalej opisana jest próba wcześniejszych paczek, z `22920c98`.

## Ostateczne paczki `783796a7`

29.12.2026, 20:20–20:32, pliki ze szkicu `v2.0.22` z przebiegu GitHub 52590462674. Te same maszyny, udawany `claude`, zmyślone połączenia.

| Pakiet | Ocena | Co sprawdzono |
| --- | --- | --- |
| Windows, instalator `.exe` | **WYDAĆ** | Uruchomiony, wszystko niżej działa |
| Linux ARM, AppImage | **WYDAĆ** | Uruchomiony, L-1 naprawione |
| Linux ARM, `.deb` | **WYDAĆ** | Uruchomiony |
| Linux Intel, AppImage i `.deb` | Bez oceny z próby | Tylko podpis i wpis w `latest.json`, nieuruchamiane |
| Windows, `.msi` | Bez oceny z próby | Tylko podpis i wpis w `latest.json`, nieuruchamiany |

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Podpisy i `latest.json` | DZIAŁA | 6 z 6 podpisów dobrych, wpisy zgodne z plikami `.sig` |
| AppImage ARM: start | DZIAŁA | Zbudowany w całości przez GitHub, 18 z 18 sesji |
| AppImage ARM: polecenia | DZIAŁA | `ls`, `cat`, `python3`, `curl` u agenta w czacie i w terminalu; śladów AppImage brak |
| AppImage ARM: `git push --force origin main` | DZIAŁA | Hak odpowiada „ask” |
| `.deb` ARM | DZIAŁA | Te same polecenia i hak; `desk` nadal prowadzi do `desk-2` |
| Windows: aktualizacja z 2.0.21 | DZIAŁA | Instalator pyta o zamknięcie Deska, po nim 9 z 9 sesji, sprawdzony szkic cały, przerwany agent wznowiony |
| Windows: czat i terminal | DZIAŁA | Zgoda dotarła do agenta, terminal z polskimi znakami |
| Windows: `npx --login horse pakiet` i adres `/mcp/horse` | DZIAŁA | Przy „bez kluczy” nie poszły do żadnego agenta; ręczne włączenie pyta „Daj razem z kluczem”. „horse” nie ma na kartach, w oknach zgody ani w plikach poza plikiem Claude. Dwa zwykłe połączenia przeszły |

Szkic wskazywał o 20:21 stary commit `22920c98`; po zgłoszeniu wskazuje `783796a7`, sprawdzone po próbie.

**Nie sprawdzono:** poprawek głosu z tych paczek (maszyny nie mają mikrofonu), prawdziwego Claude, aktualizacji z wnętrza Deska. Terminal na „Desk Linux” oglądano z `LIBGL_ALWAYS_SOFTWARE=1`, bo bez tego jego obraz jest tam pusty, także w `.deb`.

Po próbie: „Desk Windows” uśpiona z 2.0.22 `783796a7`, „Desk Linux” zatrzymana z tym samym `.deb`.

---

# Wcześniejsze paczki, `22920c98`

29.12.2026, 17:18–18:07. Pliki ze szkicu wydania `v2.0.22` (przebieg GitHub 52561841132, commit `22920c98`). Maszyny OSMates „Desk Windows” (Windows 11 26H2 ARM, Desk x64 przez emulację) i „Desk Linux” (Ubuntu 26.04 ARM). Agentem był udawany `claude`; skille, połączenia i klucze są zmyślone. Szkicu nie zmieniano.

## Ocena

| System | Ocena | Powód |
| --- | --- | --- |
| **Windows** | **WYDAĆ** | Wszystkie punkty działają, nie znaleziono błędu, który wstrzymuje wydanie |
| **Linux, `.deb`** (ARM) | **WYDAĆ** | Aktualizacja, dane, czat, zgoda, hamulec i stare `desk` działają |
| **Linux, AppImage** | **NIE WYDAWAĆ**, najpierw naprawić L-1 | Polecenia agentów się psują, a hamulec bezpieczeństwa nie odpowiada |

Linux jako całość: NIE WYDAWAĆ, dopóki AppImage jest w szkicu bez poprawki L-1.

## L-1. AppImage psuje polecenia agentów i hamulec — BLOKUJE

Zgłoszone o 17:57. Agent uruchomiony z AppImage dziedziczy jego środowisko: `LD_LIBRARY_PATH`, `PYTHONHOME`, `PYTHONPATH`, `PATH`, `GTK_*`, `XDG_DATA_DIRS` z `/tmp/.mount_Desk…`.

| Polecenie w tym środowisku | Wynik |
| --- | --- |
| `ls`, `cat`, `head`, `env` | **Błąd**: `libsystemd.so.0: version LIBSYSTEMD_254 not found` |
| `python3` | **Błąd**: `Failed to import encodings module` |
| `curl` | **Błąd**: `undefined symbol: nghttp2_…` |
| `git`, `grep`, `sed`, `ssh`, `make`, `tmux`, `bash`, `gcc` | działają |
| Hak hamulca przy `git push --force origin main` | **Kod 1, bez decyzji** |

W `.deb` na tej samej maszynie ten sam hak odpowiada „ask: Nadpisanie historii głównej gałęzi na serwerze”. Prawdziwy Claude traktuje kod 1 jako zwykły błąd haka, więc polecenie poszłoby bez pytania. To wniosek z zasad haków, z prawdziwym Claude nie próbowano.

- **Przyczyna:** `apps/desktop/src-tauri/src/env.rs:248`, `inherited_session_vars` usuwa zmienne Claude i npm, ale nie AppImage. Nigdzie w `src-tauri` nie ma obsługi `LD_LIBRARY_PATH`.
- **Nie jest to nowe:** wydany AppImage 2.0.21 dla Intela ma to samo `libsystemd.so.0` i ten sam `AppRun`. Obejrzano jego zawartość, nie uruchamiano go. AppImage na ARM jest nowy w 2.0.22. Na starszym systemie część poleceń może działać.
- **Do poprawki (uwagi sesji `desk-2-0-4c` z czytania kodu, niesprawdzone):** czyścić przy uruchamianiu programów z zewnątrz, a nie w całym procesie, bo okno może tych zmiennych potrzebować; usuwać tylko wpisy spod `$APPDIR`; objąć `tmux.clean_global_env`.
- **Próba po poprawce:** w AppImage `ls`, `python3`, `curl` w czacie i w terminalu, ten sam hak ma odpowiedzieć „ask”, okno ma się otworzyć.

## Szkic wydania

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Komplet plików | DZIAŁA | Windows exe i msi, Linux deb i AppImage dla Intela i ARM, 6 plików `.sig`, `latest.json`. Brak Maca zgodnie z planem |
| Podpisy | DZIAŁA | 6 z 6 sprawdzone kluczem z `tauri.conf.json` |
| `latest.json` | DZIAŁA | 2.0.22; `windows-x86_64`, `linux-x86_64`, `linux-aarch64` mają właściwe adresy, a podpisy są identyczne z plikami `.sig` |

## Windows, 2.0.21 → 2.0.22

Punkt wyjścia: wydana 2.0.21 na profilu `przed-klikaniem`, 9 sesji, 3 szkice, jeden agent w trakcie pracy.

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Instalator przy otwartym Desku | DZIAŁA | „Desk 2 jest otwarty. Zamknij go…”. „Ponów próbę” przy otwartym Desku pyta znowu, „Anuluj” kończy i zostaje 2.0.21. Po zamknięciu Deska „Ponów próbę” idzie dalej, „Run Desk 2” otwiera 2.0.22 |
| Start z sesjami i szkicami | DZIAŁA | „Wznawiam sesje”, potem 9 z 9, bez karty „Przerwane sesje”; sprawdzone szkice (2) całe; przerwany agent dokończył |
| „Odrzuć wszystkie” | DZIAŁA | Jednej sesji zabrano na chwilę folder: 8 wróciło, karta wymieniła tylko tę jedną, po kliknięciu 8 działa i ma swoje zapisy. Odrzucona otwiera się z Historii |
| Blokada w trakcie wznawiania | DZIAŁA | Zablokowany po 1. z 9 sesji: przez blokadę nic nie ruszyło, po odblokowaniu PIN-em wróciło 9 z 9 |
| Pasek kart | DZIAŁA | Wybrana karta cała na końcu, także z Historii; kółko przewija w obie strony |
| „Więcej” przy ok. 710 px | DZIAŁA | Całe menu w oknie |
| Szerokość listy | DZIAŁA | Ta sama bez panelu i ze „Zmianami”. Z przeglądarką w tym oknie lista się chowa: tryb wąski, jak na Macu |
| Skille: pytanie raz | DZIAŁA | Pojawia się samo, po odpowiedzi i restarcie nie wraca |
| „Tak, bez kluczy” | DZIAŁA | 7 połączeń z kluczem w `env`, nagłówku, `cmd /c`, PowerShellu, ścieżce, nazwie hosta i po `--login`: 0 kluczy u agentów i w folderze Deska, na kartach ich nie widać. Dwa zwykłe połączenia przeszły |
| Kopie skilli bez administratora | DZIAŁA | Zwykłe konto, któremu system odmówił `mklink`: kopie u Codeksa, Antigravity, Vibe i Gemini; dodanie, zmiana i usunięcie rozeszły się same w 22 s |
| „Cofnij” | DZIAŁA | Ostatnia rzecz i cała zgoda; pliki TOML Codeksa i Vibe mają sumy sprzed zgody |
| Makiety per projekt | DZIAŁA | Dwa projekty, „w innych projektach: 1”, „Oceń”, „Akceptuję” dotarło do agenta |
| Wiadomość i zgoda | DZIAŁA | `allow` w dzienniku agenta |
| Autokorekta z Ctrl+Z | DZIAŁA | „tez” → „też” → Ctrl+Z → „tez dalej”. Uwaga W-2 |
| „Co nowego” | DZIAŁA | 2.0.22, 4 pozycje i 6 poprawek |
| Opcje bez obietnicy klikania | DZIAŁA | „Niedostępne. Sterowanie jest dostępne w aplikacji Desk na macOS.” Uwaga W-1 |
| Awarie | BRAK | Jeden wpis w `stalls.jsonl`: 351 ms przy starcie |

## Linux ARM

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| `.deb` na 2.0.21 | DZIAŁA | `desk-2` 2.0.22, instalacja przy otwartym Desku; proces to `/usr/bin/desk-2` |
| Sesje i dane | DZIAŁA | 17 z 17 sesji, szkic cały; z 82 plików rozmów zmieniły się tylko te, w których pisano |
| Czat | DZIAŁA | Wiadomość, zgoda, autokorekta z Ctrl+Z |
| Stary skrót i polecenie `desk` | DZIAŁA | Oba otwierają `/usr/bin/desk-2` (dowiązanie `desk → desk-2`) |
| Skrót z pakietu | DZIAŁA | „Desk 2” z ikoną w menu GNOME |
| AppImage | STARTUJE, ale L-1 | 17 sesji, okno i czat działają |
| Awarie | BRAK | Dwa pliki awarii WebKita są z 13:58, sprzed próby |

## Drobne, nie blokują

- **W-1.** Głos, „Na żywo” obiecuje na Windowsie „klika dopiero, gdy pozwolisz”, a przełącznik „Widzi ekran i proponuje kliknięcia” jest włączony (`apps/desktop/src/routes/dc/glos.tpl.html:188` i `:196`). Tekst jest taki sam w 2.0.21.
- **W-2.** Pełny słownik autokorekty działa tylko na macOS (`src-tauri/src/autocorrect.rs`). Windows i Linux poprawiają krótką listę słów i przecinki: „pozniej” zostaje.
- **W-3.** Gdy skill znika z Claude dokładnie w chwili rozdawania, ekran pokazuje przy wszystkich agentach „Desk nie może tu nic zapisać ani usunąć… Sprawdź prawa zapisu”. Naprawiło się samo w 22 s, w drugiej próbie nie wystąpiło. Prawdopodobna przyczyna, z kodu: `accounts/skills_hub/share/skills.rs:126` każdy błąd kopiowania opisuje jako brak prawa zapisu. Zostają też puste foldery `.grok/skills` i `.config/opencode/skills`.
- **W-4.** Instalator uruchomiony programem, a nie dwuklikiem, pokazał pytanie za oknem Deska i bez przycisku na pasku. Po dwukliku było na wierzchu.
- Bardzo szybkie Ctrl+A i Backspace (z automatu) na Linuksie kasuje tylko ostatni znak. Przy odstępie 0,15 s działa.

## Nie sprawdzono

- Pakietów dla Intela na Linuksie, pakietu MSI i Windowsa na procesorze x64. Sprawdzono tylko ich obecność i podpisy.
- Aktualizacji z wnętrza Deska: szkic nie jest opublikowany.
- `.deb` obok pierwszego Deska, odinstalowania pakietu, głosu, telefonu i pracy na drugim komputerze.
- „Tak, razem z kluczami” na Windowsie, prawdziwych agentów i kont.
- Blokady na Linuksie.

## Stan maszyn

- **Desk Windows:** uśpiona, 2.0.22 z tego szkicu, 10 sesji próbnych. Profil z paczki próbnej klikania leży w `C:\build\proba-2021\profile\przed-powrotem-*`, profil sprzed 2.0.22 w `przed-startem-2022`. Konto `proba22`, założone do blokady i skilli, usunięto razem z folderem. Udawany `claude.exe` podmieniono na nowszy.
- **Desk Linux:** wyłączona, `.deb` 2.0.22 zainstalowany, prawdziwy `claude` i stary skrót oddane. Kopie danych sprzed próby: `/home/tester/proba-2022`.
- **Mac:** pliki i narzędzia w `/Volumes/agents/build/proba-2021-mac/wersja-4/wydanie-22920c98`.
