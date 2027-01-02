# Dyktowanie uczy się Twoich słów — rozpoznanie techniczne

Stan z 2.01.2027, pozycja planu `plan-1a2d7a1c61a-22`. Dokument opisuje stan obecny podpowiedzi TinyASR i dyktowania z telefonu, projekt dwuetapowego słownika „Moje słowa”, uczciwą analizę polskich odmian, zasady ostrożnej nauki oraz zestaw zdań testowych przed wdrożeniem. Makieta klikalna: `docs/mockups/dyktowanie-moje-slowa/index.html`.

## Wnioski w skrócie

1. **Dziś budżet 64 podpowiedzi TinyASR jest niemal pełny jeszcze przed słowami użytkownika.** `BASE_DESK_HINTS` (37 słów) i nazwy agentów z `CATALOG` zajmują ok. 52–57 z `MAX_HINTS = 64` slotów. Dla nazw projektów zostaje kilka miejsc, a własnych nazwisk, firm czy produktów nie da się dodać.
2. **Słownik w `stt.rs` zadziała od razu także dla dyktowania z telefonu.** Gdy telefon jest połączony z Deskiem, wysyła dźwięk do `call_audio_transcribe` / `dictation_audio_partial` (`lib.rs:1025-1065`), które wywołują `Stt::transcribe_pcm` → `Job::Raw` na tym samym wątku `voice-stt` z profilem `HintProfile::Dictation`.
3. **Warto podzielić wdrożenie na dwa osobne etapy.** Etap 1 (ręczna lista „Moje słowa” + pary „usłyszane → poprawne” + licznik budżetu 64) daje natychmiastową wartość bez ryzyka fałszywych alarmów. Etap 2 (nauka z poprawek w polach Deska) dokładamy dopiero z twardymi bramkami bezpieczeństwa i weryfikacją na polskich zdaniach testowych.
4. **Polskie odmiany wymagają osobnej reguły.** Naiwne kopiowanie mechanizmu z angielskiego (`tarovoice`, Apache-2.0) albo zużyłoby 6 z 64 slotów na jedno nazwisko, albo psuło zdania przez podmianę dopełniacza na mianownik (`Makarowskiego → Makarowski`).

---

## 1. Jak to działa dziś w kodzie

### Podpowiedzi TinyASR (`apps/desktop/src-tauri/src/voice/stt.rs`)

- **Twardy limit:** `const MAX_HINTS: usize = 64` (`stt.rs:32`). Pomocnik `desk-stt-helper` dostaje listę przez stdin komendą `HINTS <długość_bajtów> [score]\n<słowa_rozdzielone_przecinkami>` (`stt.rs:406-431`).
- **Dwa profile podpowiedzi (`stt.rs:180-198`):**
  - `HintProfile::Dictation` (`score = 0.0`, domyślna waga modelu) — używany przy dyktowaniu (`Hold`, `Chat`), długich transkrypcjach (`Job::Transcript`) i dyktowaniu z telefonu (`Job::Raw`).
  - `HintProfile::Commands` (`COMMAND_HINT_SCORE = 1.8`) — używany przy „Ekran na żywo” i „Hej Desk” (`MicOwner::Live | MicOwner::Wake`). Zawiera polskie komendy (`BASE_COMMAND_HINTS_PL`), popularne strony i zainstalowane aplikacje (z ręczną tablicą polskich odmian `inflect_app_name_pl`).
- **Skąd dziś biorą się podpowiedzi dla dyktowania (`collect_desk_hints_from_layout`, `stt.rs:666-706`):**
  1. `BASE_DESK_HINTS` — 37 stałych słów (`Desk`, `Hej Desk`, `commit`, `branch`, `worktree`, …).
  2. `CATALOG.iter().take(12)` — nazwy i identyfikatory agentów (do ~24 wpisów przed deduplikacją).
  3. `layout.agents` — własne agenty.
  4. Nazwy folderów projektów z `lanes`, `project_order`, `extra_folders`, `autostart`.
  - Ponieważ `push` ucina listę przy `out.len() >= 64`, nazwy projektów często się już nie mieszczą, a słowa użytkownika nie mają w ogóle źródła.
- **Luka w odświeżaniu podpowiedzi:**
  - `HintCache` ma `HINT_CACHE_TTL = 60 s` (`stt.rs:37, 200-221`).
  - `TinyRecognizer::needs_hints` (`stt.rs:389-391`) sprawdza wyłącznie zmianę `(hint_profile, hint_score)`. Jeśli użytkownik doda nowe słowo w tym samym profilu `Dictation`, działający proces `desk-stt-helper` **nie dostanie nowej listy**, dopóki nie zmieni się profil albo nie przyjdzie `Job::Reload` (który niepotrzebnie ubija i uruchamia pomocnika od nowa).
  - **Potrzebna poprawka w Etapie 1:** dodać numer wersji / skrót listy (`hints_version: u64`) do `TinyRecognizer` i lekki `Job::RefreshHints` (czyści `HintCache` i wysyła samo `HINTS …` bez restartu pomocnika).

### Dyktowanie z telefonu (`apps/mobile/src/useDictation.ts` + `lib.rs`)

- Gdy telefon jest połączony z Deskiem i `dictation_audio_ready()` zwraca `true`, `useDictation` otwiera szyfrowany strumień audio (`openDictationAudio`, `useDictation.ts:112`).
- Po stronie komputera `lib.rs:1025-1065` przekazuje próbki PCM 16 kHz do `Stt::transcribe_pcm` (wynik końcowy) i `Stt::transcribe_pcm_partial` (podgląd na żywo).
- Oba wywołania trafiają do `Job::Raw` (`stt.rs:1469-1492`), który korzysta z `HintProfile::Dictation` i tego samego procesu `TinyRecognizer`.
- **Skutek:** wszystko, co podłączymy w `stt.rs` (priorytetowe podpowiedzi w `HintProfile::Dictation` + deterministyczne podmiany par po `run_tiny_audio`), zadziała **automatycznie również przy dyktowaniu z telefonu** — bez zmian w protokole i bez wysyłania danych poza komputer.
- **Ograniczenie trybu offline na telefonie:** gdy komputer jest wyłączony, zablokowany lub offline, `useDictation.ts` przełącza się na rozpoznawanie systemowe iOS/Android (`source === "phone"`). Wtedy podpowiedzi TinyASR nie działają. W przyszłości (opcjonalny Etap 3) można zsynchronizować na telefon samą lekką listę par podmian po tekście, ale nie jest to potrzebne w Etapach 1–2.

### Ustawienia i wstawianie tekstu w Desku

- Ustawienia dyktowania siedzą w `apps/desktop/src/components/DictationSettingsCard.tsx`, wyświetlanej na dole sekcji `VoiceAndDictationSettings` w `apps/desktop/src/routes/settings.tsx:685`. Nowe wiersze trzeba dopisać także w `apps/desktop/src/lib/settingsIndex.ts` (wyszukiwarka i paleta).
- Wstawianie tekstu z dyktowania do pól Deska przechodzi przez `dictateIntoDesk` / `insertIntoActiveDeskInput` w `apps/desktop/src/state/live.tsx:78-84` (omija pola haseł `isPasswordInput`).
- Desk ma już moduł sprawdzania pisowni oparty o słownik systemowy (`apps/desktop/src-tauri/src/autocorrect.rs` + `apps/desktop/src/lib/autocorrect.ts`), który potrafi rozpoznać zwykłe polskie słowa oraz odfiltrować bloki kodu, ścieżki i polecenia powłoki (`isShell`).

---

## 2. Etap 1: Lista „Moje słowa” w Ustawieniach (od razu użyteczna)

### Dwa rodzaje wpisów w jednym prostym formularzu

| Rodzaj | Przykład | Jak działa w TinyASR | Jak działa po rozpoznaniu |
| --- | --- | --- | --- |
| **Słowo** (podpowiedź) | `Makarowski`, `Enova`, `Rzeszów`, `KRS` | Trafia do `HINTS` (jeśli mieści się w limicie 64). Podbija rozpoznanie już w dekoderze. | Bez podmiany tekstowej. |
| **Para „usłyszane → poprawne”** | `makarowski → Makarowski`, `enowa → Enova`, `szubiekt → Subiekt` | Słowo docelowe (`poprawne`) trafia do `HINTS` (jeśli mieści się w limicie 64). | Deterministyczna podmiana na granicach słów Unicode — działa **zawsze**, nawet powyżej limitu 64 i u dostawców w chmurze. |

### Budżet 64 podpowiedzi (`MAX_HINTS = 64`) i kolejność pierwszeństwa

Zamiast dotychczasowego wypełniania od stałych `BASE_DESK_HINTS`, lista podpowiedzi dla `HintProfile::Dictation` powstaje w stałej kolejności priorytetów:

1. **Ręcznie dodane przez użytkownika** (`source = "manual"`) — sortowane wg ostatniego użycia (`lastUsedAt`), potem daty dodania.
2. **Wyuczone z poprawek** (`source = "learned"`, od Etapu 2) — sortowane wg `lastUsedAt` i liczby trafień (`hits`).
3. **Słowa Deska** — najpierw nazwy aktywnych projektów z `layout`, potem agenty, na końcu `BASE_DESK_HINTS` (aż do 64).

**Gdy użytkownik przekroczy 64 własne słowa (np. 72 wpisy):**

- Pasek budżetu w Ustawieniach zmienia kolor na bursztynowy (`--amber` — zgodnie z `docs/UI.md`: limit się kończy) i pokazuje dokładny podział, np. `64 / 64 w podpowiedziach TinyASR · 8 poza limitem`.
- Pierwsze 64 wpisy (ręczne i ostatnio używane) dostają znacznik aktywnej podpowiedzi; pozostałe **nie są kasowane**:
  - dla par: wyraźna informacja „Poza limitem 64 — działa podmiana po dyktowaniu”;
  - dla pojedynczych słów: „Poza limitem 64 — wejdzie, gdy zwolnisz miejsce albo go użyjesz”.
- Gdy słowo z pary spoza limitu zostanie użyte (zadziała podmiana), rośnie jego `lastUsedAt`, więc może naturalnie wyprzeć dawno nieużywane słowo wyuczone.

### Przechowywanie lokalne

- Plik `<support_dir>/dictation_words.json` (zapis atomowy: plik tymczasowy + `rename`, uprawnienia tylko dla właściciela, bez sieci).
- Osobny od `layout.json`, żeby nie obciążać synchronizacji i zapisu układu okien.
- Struktura JSON:

```json
{
  "version": 1,
  "learnFromEdits": true,
  "entries": [
    {
      "id": "w_01",
      "heard": "enowa",
      "word": "Enova",
      "source": "manual",
      "caseFamily": false,
      "hits": 14,
      "lastUsedAt": 1798891200,
      "createdAt": 1798800000
    }
  ],
  "candidates": [
    {
      "heard": "szubiekt",
      "word": "Subiekt",
      "count": 1,
      "lastSeenAt": 1798891000
    }
  ],
  "blocked": [
    { "heard": "kodu", "word": "kody", "blockedAt": 1798880000 }
  ]
}
```

### Reguły podmiany po rozpoznaniu (post-processing)

- Działa wyłącznie na pełnych tokenach słownych (granice Unicode `\p{L}\p{N}`, nigdy w środku dłuższego wyrazu — np. `enowa` nie ruszy `terenowa`).
- Dopasowanie `heard` jest niewrażliwe na wielkość liter, ale **zachowuje wielką literę na początku zdania** (np. jeśli `word` to `worktree`, a stoi na początku zdania, zostaje `Worktree`).
- Jeśli wpis ma `caseFamily: true` (zmiana samej wielkości liter nazwy własnej, np. `makarowski → Makarowski`), dopasowuje też formy z tym samym długim rdzeniem (≥ 6 znaków) i polską końcówką przypadka, zmieniając **wyłącznie pierwszą literę na wielką** (`makarowskiego → Makarowskiego`), bez dotykania końcówki!
- Post-processing wykonuje się w `stt.rs` dla finalnych wyników (`DictJob::recognize`, `Job::RetryLast`, `Job::Raw`, `Job::Transcript`). Dla wyników częściowych (`partial`) też można go zastosować, żeby tekst na żywo nie „skakał” na końcu zdania.

---

## 3. Etap 2: Ostrożna nauka z poprawek w polach Deska

Inspiracja koncepcyjna: `tarovoice` (Apache-2.0) — idea cichego uczenia się z poprawek użytkownika, z dwustopniowym progiem i czarną listą. Kod piszemy w całości od zera w Desku, bez kopiowania zewnętrznych plików i z pełnym uwzględnieniem polskiej fleksji.

### Zakres obserwacji (bez globalnego keyloggera)

- Obserwujemy **wyłącznie pola wewnątrz okna Deska** (głównie pole pisania w czacie `Composer` oraz inne pola, do których trafił tekst przez `dictateIntoDesk`), w tym tekst podyktowany z telefonu do aktywnej rozmowy.
- Po wstawieniu tekstu z dyktowania trzymamy w pamięci (tylko w obrębie bieżącego pola, czyszczone po wysłaniu lub po 3 minutach bezczynności) strukturę `DictationSpan { start, end, tokens }`.
- Gdy użytkownik poprawia słowo wewnątrz `DictationSpan` (po przejściu kursora poza słowo / po spacji / przy wysłaniu wiadomości), uruchamiamy lekkie wyrównanie tokenów 1:1 (LCS / diff na poziomie słów).
- **Czego nigdy nie obserwujemy:** pól haseł (`isPasswordInput`), bloków kodu (`` ``` ``, `` ` ``), ścieżek plików (`/`, `\`), adresów URL, poleceń powłoki (`isShell`), ani całych przeformułowanych zdań (jeśli zmieniło się > 40% słów w zdaniu, uznajemy je za redakcję, nie poprawkę dyktowania).
- **Nigdy nie zapisujemy całych zdań** — na dysk trafia wyłącznie para słów `(heard, word)`.

### Uczciwa analiza polskich odmian

W języku angielskim nazwisko lub nazwa firmy ma zazwyczaj 1 formę (`Makarowski`). W polszczyźnie jedna nazwa własna ma 5–7 form fleksyjnych:

- `Makarowski`, `Makarowskiego`, `Makarowskiemu`, `Makarowskim`, `Makarowscy`, `Makarowskich`
- `Enova`, `Enovy`, `Enovie`, `Enovę`, `Enovą`
- `Kraków`, `Krakowa`, `Krakowowi`, `Krakowie`, `Krakowem`

**Trzy pułapki naiwnego algorytmu:**

1. **Zapychanie budżetu 64 podpowiedzi** — zapisanie 6 odmian jednego nazwiska zabiera niemal 10% całego limitu TinyASR.
2. **Psujące podmiany przypadków** — gdyby reguła zamieniała rdzeń na mianownik, zepsułaby poprawne zdania („zamówienie od Makarowski” zamiast „od Makarowskiego”).
3. **Fałszywe pary z redakcji gramatycznej** — użytkownik podyktował „Makarowski”, potem zmienił szyk zdania i dopisał „Makarowskiego”. To zmiana składni, nie błąd rozpoznawania! Zapamiętanie `Makarowski → Makarowskiego` psułoby mianownik.

**Jak rozwiązujemy to uczciwie w Desku:**

1. **Filtr końcówek fleksyjnych (blokada fałszywych par):** jeśli `heard` i `word` (po sprowadzeniu do małych liter) mają wspólny prefiks o długości ≥ 5 znaków (i ≥ 70% krótszego słowa) oraz różnią się wyłącznie polską końcówką przypadka/liczby (`-a`, `-owi`, `-em`, `-ie`, `-ego`, `-emu`, `-im`, `-ym`, `-ich`, `-ych`, `-ów`, `-ami`, `-ach`, `-ę`, `-ą`, `-y`, `-i`, `-u`, `-o`, `-e`), **nie tworzymy pary podmiany**. Taki ruch traktujemy jako redakcję gramatyczną.
2. **Rodzina wielkiej litery (`caseFamily`):** jeśli różnica dotyczy **wyłącznie wielkości pierwszej litery** (np. `makarowski → Makarowski`, `enovy → Enovy`, nie na początku zdania), zapisujemy **1 wpis** z `caseFamily: true`. W podpowiedziach TinyASR zajmuje **1 slot**, a w post-processingu podnosi pierwszą literę dla całej rodziny odmian o tym samym rdzeniu — **bez zmieniania końcówki**.
3. **Prawdziwy błąd fonetyczny (np. `makarofskiego → Makarowskiego`, `enowa → Enova`, `szubiekt → Subiekt`):**
   - W post-processingu podmieniamy **tylko dokładną formę** `heard → word`, więc nie ma ryzyka popsucia innego przypadka.
   - W podpowiedziach TinyASR wysyłamy poprawioną formę (użytkownik może ją też w Ustawieniach skrócić do mianownika). Ponieważ TinyASR używa tokenizacji podwyrazowej (BPE), jedna forma bazowa (`Makarowski`, `Enova`) zwykle wzmacnia rdzeń również w odmianach — dokładny zysk na odmianach zmierzymy na nagraniach z sekcji 6 przed włączeniem Etapu 2 domyślnie.

### Twarde zasady ostrożnej nauki (bramki bezpieczeństwa)

Każda wykryta para `(heard, word)` musi przejść **wszystkie** bramki:

| Bramka | Reguła | Przykład odrzucony | Przykład przyjęty |
| --- | --- | --- | --- |
| 1. Długość | Oba słowa mają **> 3 znaki** (`chars().count() >= 4`). | `tak → tam`, `kod → kot`, `pan → pań` | `enowa → Enova` (5) |
| 2. Znakowość | Tylko litery (ew. myślnik/apostrof w środku), bez cyfr, ścieżek, URL i kodu. | `v2 → v3`, `src/app → src/apps` | `cherry-pick`, `Makarowski` |
| 3. Czarna lista | Para nie występuje w `blocked`. | słowo cofnięte wcześniej przez „Cofnij” lub usunięte | nowe słowo |
| 4. Polska fleksja | Odrzuć zamianę samej końcówki przypadka przy wspólnym rdzeniu (chyba że zmienia się wyłącznie wielkość litery). | `Makarowski → Makarowskiego`, `faktura → faktury` | `makarowski → Makarowski` (wielka litera), `enowa → Enova` (błąd fonetyczny) |
| 5. Słownik zwykłych słów | Jeśli **oba** słowa są zwykłymi słowami słownikowymi (sprawdzenie przez `autocorrect.rs` + wbudowaną listę najczęstszych słów PL) i nie jest to wielka litera nazwy własnej → odrzuć (to zmiana myśli autora). | `jutro → pojutrze`, `wysłać → przesłać`, `dobry → dobrych` | `enowa` (spoza słownika) → `Enova`, `łorktri` → `worktree` |
| 6. Podobieństwo fonetyczne | Po normalizacji (`ó↔u`, `rz↔ż`, `ch↔h`, `w↔f`, `dż↔dz`, bez diakrytyków) znormalizowana odległość Damerau-Levenshteina ≤ 0,45. | `klient → dostawca`, `spotkanie → telefon` | `szubiekt → Subiekt`, `makarofski → Makarowski` |
| 7. Próg 1 vs 2 razy | **Za 1. razem (pewne):** tylko zmiana wielkości litery nazwy własnej w środku zdania (`makarowski → Makarowski`) albo odległość 1 znaku przy `heard` spoza słownika (`enowa → Enova`). **Za 2. razem (niepewne):** wszystkie pozostałe poprawki — trafiają najpierw do `candidates` (wygasają po 30 dniach). | 1. raz `kemit → commit` (czeka jako kandydat) | 2. raz `kemit → commit` → trafia do „Moich słów” |

### Dyskretny toast „Zapamiętano”

- Zgodny z `docs/UI.md` („Powiadomienia”, `.toast`): wysokość 44 px, znak 15 px (`--emerald`), zwięzły napis:
  `Zapamiętano: makarowski → Makarowski` + przycisk `Cofnij`.
- Znika sam po 6 s (pauza przy najechaniu myszą lub fokusie klawiatury, jak `holdShort`).
- Kliknięcie **Cofnij** natychmiast:
  1. usuwa wpis z „Moich słów”,
  2. odświeża podpowiedzi TinyASR,
  3. dopisuje parę do `blocked`, żeby Desk nie zapytał o nią ponownie.

---

## 4. Makieta i decyzje projektowe UI

Makieta klikalna: `docs/mockups/dyktowanie-moje-slowa/index.html` (zgodna z `docs/UI.md` i `docs/LAYOUT.md`, tokeny z `packages/ui/src/styles/tokens.css`, motywy ciemny `obsidian` i jasny `light`, rozmiar normalny i wąskie okno `800 × 500`).

- **Miejsce w Ustawieniach:** nowa karta „Moje słowa” bezpośrednio pod kartą „Dyktowanie” w Ustawieniach głosu (ta sama lewa i prawa krawędź, odstępy 12/16/20 px, bez wewnętrznego paska przewijania — przewija się zewnętrzny panel).
- **Pasek budżetu 64 podpowiedzi:** na górze karty, z licznikiem w `tabular-nums`, podziałem na ręczne / wyuczone / słowa Deska i jasnym stanem ostrzegawczym (`--amber`) po przekroczeniu 64.
- **Dodawanie w jednym wierszu:** pole „Poprawne słowo” (wymagane) + opcjonalne pole „Gdy usłyszy (opcjonalnie)” + przycisk „Dodaj”. Bez zbędnych okienek przy dodawaniu.
- **Akcje widoczne od razu:** edycja i usunięcie nie są schowane pod najechaniem myszą (zgodnie z `docs/UI.md` pkt 3). Usunięcie ma bezpieczne potwierdzenie (z informacją, że wyuczone słowo trafi na czarną listę i nie wróci samo).
- **Osobny widok Etapu 2 w makiecie:** podgląd pola pisania w czacie Deska, gdzie użytkownik może kliknąć symulację poprawki (za 1. razem — pewna zmiana albo kandydat oczekujący, za 2. razem — awans do słownika) i zobaczyć dyskretny toast `Zapamiętano: makarowski → Makarowski [Cofnij]`.

---

## 5. Szczegółowy plan etapów wdrożenia

### Etap 1 — Ręczna lista „Moje słowa” + budżet 64 + podmiany (komputer i telefon)

1. **Rdzeń Rust (`apps/desktop/src-tauri/src/voice/user_words.rs`):**
   - Model `UserWordsStore`, atomowy zapis/odczyt `<support_dir>/dictation_words.json`.
   - Walidacja wpisów (przycinanie, blokada przecinków/znaków sterujących psujących protokół `HINTS`, deduplikacja).
   - Funkcja `apply_replacements(text: &str, entries: &[WordEntry]) -> (String, Vec<String>)` z granicami słów Unicode, obsługą `caseFamily` i zwrotem ID użytych wpisów (do aktualizacji `hits` i `lastUsedAt`).
2. **Integracja z TinyASR (`apps/desktop/src-tauri/src/voice/stt.rs`):**
   - `collect_desk_hints_with_user_words` z kolejnością priorytetów: ręczne → wyuczone (ostatnio używane) → projekty → agenty → `BASE_DESK_HINTS`, cięcie na `MAX_HINTS = 64`.
   - Dodać `hints_version: u64` do `TinyRecognizer` i lekki `Job::RefreshHints` (bez zabijania pomocnika).
   - Wywołanie `apply_replacements` po rozpoznaniu w `DictJob::recognize`, `Job::RetryLast`, `Job::Raw` (telefon!) i `Job::Transcript`.
3. **Komendy Tauri + protokół (`packages/protocol`, `apps/desktop/src-tauri/src/lib.rs`, `apps/desktop/src/lib/api.ts`):**
   - `dictation_words_get`, `dictation_words_add`, `dictation_words_update`, `dictation_words_delete`, `dictation_words_set_learning`.
4. **UI w Ustawieniach (`apps/desktop/src/components/DictationWordsCard.tsx`, `routes/settings.tsx`, `lib/settingsIndex.ts`):**
   - Karta „Moje słowa” w Ustawieniach głosu, pasek budżetu 64, wyszukiwanie/filtrowanie, dodawanie, edycja w wierszu, potwierdzenie usunięcia.
5. **Testy celowane:**
   - Unit testy Rust: granice słów Unicode (`enowa` vs `terenowa`), `caseFamily` na polskich odmianach, priorytety przy > 64 słowach, atomowy zapis.

### Etap 2 — Ostrożna nauka z poprawek w polach Deska

1. **Moduł analizy poprawek (`apps/desktop/src/lib/dictationLearning.ts` + weryfikacja słownikowa przez `autocorrect.rs`):**
   - Śledzenie `DictationSpan` po wstawieniu tekstu w `live.tsx` / `Composer`.
   - Wyrównanie tokenów 1:1 + wszystkie 7 bramek bezpieczeństwa z sekcji 3 (w tym filtr polskich końcówek fleksyjnych i odległość fonetyczną).
   - Zarządzanie `candidates` (próg 2 razy, wygasanie 30 dni) oraz `blocked` (czarna lista).
2. **Dyskretny toast „Zapamiętano + Cofnij”:**
   - Podpięcie pod istniejący `useToast` / `packages/ui/src/tafla/toast.tsx`, akcja „Cofnij” wywołująca `dictation_words_undo_learned` (usuwa wpis + dodaje do `blocked`).
3. **Rozszerzenie karty „Moje słowa”:**
   - Przełącznik „Ucz się z moich poprawek w Desku”, odznaki źródła („Ręczne” / „Wyuczone”), licznik oczekujących kandydatów (opcjonalnie do podglądu) oraz licznik zablokowanych z możliwością wyczyszczenia czarnej listy.
4. **Weryfikacja na zbiorze zdań testowych (sekcja 6):**
   - Automatyczny test wszystkich 28 przypadków przed włączeniem przełącznika domyślnie.

### Etap 3 (opcjonalny, po weryfikacji w praktyce)

- Pomiar na prawdziwych nagraniach głosowych: jak pojedyncza forma bazowa w `HINTS` wpływa na odmiany w TinyASR `pl-cs-sk` (czy `Makarowski` w `HINTS` wystarcza dla `Makarowskiego`).
- Lekka synchronizacja listy par podmian na telefon dla trybu offline (`source === "phone"`).

---

## 6. Zbiór polskich zdań testowych (do weryfikacji przed wdrożeniem nauki)

Każdy przypadek definiuje: tekst podyktowany (z błędem lub bez), tekst po edycji użytkownika oraz **oczekiwaną decyzję** algorytmu nauki.

### A. Nazwiska i polskie odmiany

| # | Podyktowane (STT) | Po poprawce użytkownika | Oczekiwana decyzja | Powód |
| --- | --- | --- | --- | --- |
| A1 | `Zadzwoń do pana makarowski jutro.` | `Zadzwoń do pana Makarowski jutro.` | **Przyjmij za 1. razem** (`caseFamily: true`) | Wielka litera nazwy własnej w środku zdania |
| A2 | `Faktura od makarowskiego już przyszła.` | `Faktura od Makarowskiego już przyszła.` | **Przyjmij za 1. razem** (lub trafia w rodzinę A1) | Wielka litera tej samej rodziny rdzenia, bez zmiany końcówki |
| A3 | `Wyślij ofertę Makarowski.` | `Wyślij ofertę Makarowskiemu.` | **ODRZUĆ** | Zmiana wyłącznie końcówki fleksyjnej (redakcja gramatyczna) |
| A4 | `Rozmawiałem z Makarowski o dostawie.` | `Rozmawiałem z Makarowskim o dostawie.` | **ODRZUĆ** | Zmiana wyłącznie końcówki fleksyjnej |
| A5 | `To jest zamówienie dla makarofskiego.` | `To jest zamówienie dla Makarowskiego.` | **Przyjmij za 1. razem** (`makarofskiego → Makarowskiego`) | Błąd fonetyczny `f/w`, 1 zmiana, słowo spoza słownika |
| A6 | `Przekaż to kowalczykowi z magazynu.` | `Przekaż to Kowalczykowi z magazynu.` | **Przyjmij za 1. razem** (`caseFamily: true`) | Wielka litera w środku zdania |
| A7 | `Napisz do brzęczyszczykiewicza.` | `Napisz do Brzęczyszczykiewicza.` | **Przyjmij za 1. razem** (`caseFamily: true`) | Długie polskie nazwisko w odmianie |

### B. Nazwy firm, systemów i produktów

| # | Podyktowane (STT) | Po poprawce użytkownika | Oczekiwana decyzja | Powód |
| --- | --- | --- | --- | --- |
| B1 | `Sprawdź zamówienie w enowa.` | `Sprawdź zamówienie w Enova.` | **Przyjmij za 1. razem** (`enowa → Enova`) | 1 zmiana (`w/v`) + wielka litera, `enowa` spoza słownika |
| B2 | `Nie widzę tego w enowie.` | `Nie widzę tego w Enovie.` | **Przyjmij za 1. razem** (`enowie → Enovie`) | Dokładna forma w miejscowniku, nie psuje mianownika |
| B3 | `Wystaw korektę w szubiekt.` | `Wystaw korektę w Subiekt.` | **Kandydat (1/2) → Przyjmij za 2. razem** | 1–2 zmiany, większa różnica pisowni |
| B4 | `Zrób eksport z bejslinkera.` | `Zrób eksport z Baselinkera.` | **Kandydat (1/2) → Przyjmij za 2. razem** | Zapis fonetyczny obcej nazwy (odległość > 1, ale fonetycznie blisko) |
| B5 | `Nadaj paczkę przez in post.` | `Nadaj paczkę przez InPost.` | **Poza zakresem 1:1 w Etapie 2** (do ręcznego dodania w Etapie 1) | Złączenie 2 tokenów w 1 — bezpieczniej nie zgadywać automatycznie |
| B6 | `Sprawdź stany w meble makarowski.` | `Sprawdź stany w Meble Makarowski.` | **Przyjmij `makarowski → Makarowski`**; `meble` **ODRZUĆ** | `meble` to zwykłe słowo słownikowe — nie uczymy się zamiany `meble → Meble` w każdym zdaniu! |
| B7 | `Klienci zamawiają sofę malmo.` | `Klienci zamawiają sofę Malmö.` | **Przyjmij za 1. razem** (`malmo → Malmö`) | Nazwa modelu spoza słownika PL, 1 znak diakrytyczny |

### C. Słowa techniczne i anglicyzmy w polskim zdaniu

| # | Podyktowane (STT) | Po poprawce użytkownika | Oczekiwana decyzja | Powód |
| --- | --- | --- | --- | --- |
| C1 | `Zrób nowy łorktri na tej gałęzi.` | `Zrób nowy worktree na tej gałęzi.` | **Kandydat (1/2) → Przyjmij za 2. razem** | Zapis fonetyczny anglicyzmu |
| C2 | `Puść testy w tajpskrypcie.` | `Puść testy w TypeScripcie.` | **Kandydat (1/2) → Przyjmij za 2. razem** | Spolszczona odmiana anglicyzmu |
| C3 | `Zrób komit przed zmianą gałęzi.` | `Zrób commit przed zmianą gałęzi.` | **Kandydat (1/2) → Przyjmij za 2. razem** | Częsta poprawka fonetyczna (`komit → commit`) |
| C4 | `Sprawdź logi w tajniasr.` | `Sprawdź logi w TinyASR.` | **Kandydat (1/2) → Przyjmij za 2. razem** | Nazwa własna z wielkimi literami w środku |

### D. Fałszywe alarmy (MUSZĄ zostać odrzucone)

| # | Podyktowane (STT) | Po poprawce użytkownika | Oczekiwana decyzja | Powód |
| --- | --- | --- | --- | --- |
| D1 | `To jest dobry kod.` | `To jest dobry kot.` | **ODRZUĆ** | Krótkie słowo (≤ 3 znaki) i oba słownikowe |
| D2 | `Zrób to tak szybko.` | `Zrób to tam szybko.` | **ODRZUĆ** | Krótkie słowo (≤ 3 znaki) |
| D3 | `Wyślij to jutro rano.` | `Wyślij to pojutrze rano.` | **ODRZUĆ** | Oba słowa ze słownika (zmiana myśli autora) |
| D4 | `Muszę wysłać ofertę klientowi.` | `Muszę przesłać ofertę klientowi.` | **ODRZUĆ** | Oba słowa ze słownika (synonim / redakcja) |
| D5 | `Dzwonił klient w sprawie sofy.` | `Dzwonił dostawca w sprawie sofy.` | **ODRZUĆ** | Brak podobieństwa fonetycznego i oba słownikowe |
| D6 | `Mamy problem z fakturą.` | `Mamy problem z fakturami.` | **ODRZUĆ** | Zmiana samej liczby/przypadka (fleksja) |
| D7 | `Otwórz plik /tmp/enowa.log.` | `Otwórz plik /tmp/enova.log.` | **ODRZUĆ** | Ścieżka pliku — nie uczymy się z tokenów ścieżek |
| D8 | ``Uruchom `enowa --sync` teraz.`` | ``Uruchom `enova --sync` teraz.`` | **ODRZUĆ** | Fragment wewnątrz bloku kodu (backticks) |
| D9 | `Zaloguj się hasłem makarowski123.` | *(pole `type="password"`)* | **ODRZUĆ** | Pole hasła oraz cyfry w tokenie |
| D10 | `Zamówienie od enowa.` *(po wcześniejszym „Cofnij”)* | `Zamówienie od Enova.` | **ODRZUĆ** | Para jest na czarnej liście `blocked` |
