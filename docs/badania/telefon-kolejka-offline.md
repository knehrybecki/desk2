# Telefon: kolejka wiadomości offline

Stan kodu: `35db14e4`, 02.01.2027. Pozycja planu: `plan-1a2d7a1c209-20` („Telefon: wiadomość napisana bez połączenia czeka i wychodzi sama”). Rozpoznanie sprzed budowy — kod produkcyjny pozostaje nietknięty do akceptacji makiety (`docs/mockups/telefon-kolejka-offline/index.html`).

## Wniosek

1. **Komputer nie ma dziś deduplikacji wiadomości z telefonu.** Ani `Action::Say` (`apps/desktop/src-tauri/src/phone.rs:162`), ani `Action::NewTalk` (`phone.rs:194`), ani `remote.rs` / `phone_host.rs` / `bridge.ts` nie przyjmują stałego identyfikatora `clientMessageId`. Bez dodania tego w Rust ponowienie wysyłki po urwanej odpowiedzi mogłoby wysłać wiadomość do agenta dwa razy.
2. **Telefon dziś blokuje pisanie w trybie offline i trzyma szkice tylko w pamięci RAM.** Gdy `online === false`, ekran rozmowy podmienia `Composer` na baner `<Offline flat />` (`apps/mobile/App.tsx:1273, 1481`), a `useKept` (`apps/mobile/src/desk/kept.ts`) znika po ubiciu aplikacji przez system. Zdjęcia są wysyłane od razu w chwili wyboru (`App.tsx:837`), więc offline w ogóle nie da się ich dołączyć.
3. **Trwała kolejka na telefonie musi żyć na dysku (`expo-file-system`), osobno na `(node, slug)`**, a nie w `expo-secure-store` (limit ~2 KB na wpis i brak miejsca na zdjęcia). Zdjęcia trafiają do trwałego katalogu aplikacji (`Paths.document`) do czasu potwierdzenia wysyłki lub usunięcia wpisu.
4. **Twarda granica bezpieczeństwa jest bezdyskusyjna:** zgody hamulca (`Action::Answer`, `Request::AnswerPermission`), odpowiedzi na pytania agenta (`pending.questions`, `App.tsx:788`) oraz polecenia/klawisze do terminala (`Action::Key`, sesja w trybie terminala) **nigdy nie trafiają do kolejki** — po czasie kontekst na komputerze mógł się zmienić.
5. **Długie czekanie (domyślnie > 30 min) wymaga krótkiego potwierdzenia przed wysłaniem** („Wyślij teraz” / „Popraw” / „Wyrzuć”), zamiast cichego wysłania nieaktualnego polecenia po powrocie zasięgu.
6. **iOS nie wyśle kolejki w tle bez otwarcia aplikacji** — w przeciwieństwie do Androida (usługa `DeskKeepAliveService`) iPhone usypia aplikację w tle i nie utrzymuje tunelu `iroh`. Trzeba to uczciwie komunikować w interfejsie.

---

## Stan dziś

Przegląd aktualnej ścieżki wysyłki z telefonu na komputer (`35db14e4`):

| Obszar | Stan obecny | Miejsce w kodzie |
| --- | --- | --- |
| Pole pisania offline | Cały `Composer` znika; zamiast niego stoi `<Offline flat />` | `apps/mobile/App.tsx:1273`, `App.tsx:1481` |
| Szkice, załączniki, cytaty | `useKept(node, ...)` — wyłącznie `Map` w pamięci RAM; przetrwa przełączenie komputera, ale ginie po zamknięciu/ubiciu aplikacji | `apps/mobile/src/desk/kept.ts:4`, `App.tsx:214–218` |
| Wysyłka wiadomości | `submit()` wywołuje bezpośrednio `say(slug, text, paths)` (`kind: 'say'`) lub `newTalk`; przy błędzie sieci pokazuje toast i zostawia szkic w polu | `apps/mobile/App.tsx:783–818` |
| Odpowiedź na pojedyncze pytanie agenta | `submit()` wykrywa `pending?.questions.length === 1` i wywołuje `decide(...)` zamiast `say(...)` — krytyczne do wykluczenia z kolejki | `apps/mobile/App.tsx:788–792` |
| Zdjęcia i pliki | `attach()` natychmiast streamuje plik w kawałkach 480 KB (`kind: 'upload'`) przed wysłaniem wiadomości; offline nie działa | `apps/mobile/App.tsx:837–853`, `src/desk/upload.ts:15` |
| Tymczasowe URI zdjęć | `pickFile()` zwraca ścieżkę z cache'u pickera — system może ją usunąć po restarcie aplikacji | `apps/mobile/src/desk/pickFile.ts:14–26` |
| Wielu sparowanych komputerów | `useDeskTransport` trzyma `computers: { host, transport }[]`; `DeskMobileShell` jest montowane per komputer (`key={epoch}`) | `apps/mobile/src/useDeskTransport.ts:24`, `App.tsx:120` |
| Deduplikacja na komputerze | **Brak.** `Action::Say` i `Action::NewTalk` nie mają pola `clientMessageId`; `remote.rs:2172` przekazuje każde żądanie prosto do `phone_host::run` | `apps/desktop/src-tauri/src/phone.rs:162, 194`, `remote.rs:2172`, `phone_host.rs:56–68` |
| Upload plików na komputerze | `phone::upload` wymaga `create_new(true)` przy `offset == 0` i dokładnego `size == offset` — ponowienie z tym samym `id` pliku po urwanym ACK zwróci błąd | `apps/desktop/src-tauri/src/phone.rs:935–954` |
| Kolejka „gdy agent pracuje” | Istnieje osobna kolejka po stronie komputera (`QueueRow`, `PhoneQueued`, `kind: 'queue'`) — dotyczy wyłącznie już dostarczonych wiadomości, gdy agent jest zajęty | `apps/mobile/src/desk/Composer.tsx:136`, `apps/desktop/src/phone/bridge.ts:517` |

---

## Projekt rozwiązania

### 1. Trwała kolejka na telefonie (osobna na komputer i rozmowę)

- **Lokalizacja na dysku:** `Paths.document/offline-queue/` przez już zainstalowane `expo-file-system` (`~58.0.18`). Zapis atomowy (plik tymczasowy + `move`/zamiana) dla metadanych, bo `SecureStore` ma twardy limit 2 KB na wpis i nie nadaje się na treść wiadomości ani załączniki.
- **Struktura danych (kluczowana po `node` i `slug`):**
  ```ts
  type OfflineStatus =
    | 'pending'        // czeka na połączenie (bezpiecznie edytowalna / usuwalna)
    | 'needs_confirm'  // czekała długo (> 30 min) — wymaga decyzji przed wysłaniem
    | 'sending'        // w trakcie wysyłki (upload zdjęć + Action::Say) — edycja/usunięcie ZABLOKOWANE
    | 'sent'           // potwierdzona przez komputer (krótko widoczna, potem znika po wczytaniu tury)
    | 'rejected';      // odrzucona trwale przez komputer z powodem (można poprawić lub usunąć)

  interface QueuedAttachment {
    localId: string;
    name: string;
    localUri: string;      // kopia w Paths.document/offline-queue/files/<localId>
    size: number;
    isImage: boolean;
    remotePath?: string;   // wypełniane po udanym Action::Upload (przy retry ze świeżym uploadId)
  }

  interface OfflineMessage {
    clientMessageId: string;  // UUIDv4 / 32-hex z expo-crypto, stały dla całej żywotności wiadomości
    node: string;             // identyfikator sparowanego komputera (PairedHost.node)
    slug: string;             // identyfikator rozmowy / sesji na tym komputerze (nigdy NEW_TALK na start albo osobna obsługa)
    text: string;
    quote?: string;
    attachments: QueuedAttachment[];
    createdAt: number;        // ms epoch — liczenie progu 30 min
    updatedAt: number;
    status: OfflineStatus;
    attempts: number;
    lastError?: string;       // powód odrzucenia albo ostatniego błędu sieci
    rejectCode?: 'locked' | 'forbidden' | 'stale_session' | 'read_only' | 'too_large' | 'unknown';
  }
  ```
- **Izolacja między komputerami:**
  - Każda wiadomość należy ściśle do pary `(node, slug)`. Przełączenie na inny komputer w pasku `Computers` nigdy nie wysyła kolejki Komputera A do Komputera B.
  - Przy odłączeniu komputera (`disconnect(node)` w `useDeskTransport.ts`) kolejka i pliki dla tego `node` są usuwane (z ostrzeżeniem, jeśli zostały niewysłane wiadomości).
  - Na przełączniku komputerów oraz liście sesji/rozmów można pokazać dyskretny licznik czekających wiadomości dla danego komputera/rozmowy.
- **Załączniki i zdjęcia offline:**
  - Gdy `online === false`, `attach()` nie wywołuje `upload(...)`. Kopiuje wybrany plik/zdjęcie (`pickFile`) do `Paths.document/offline-queue/files/` i sprawdza limit `MAX_UPLOAD` (40 MB) lokalnie przed dopisaniem.
  - Przy wysyłce w stanie `sending` kolejka najpierw wysyła brakujące załączniki (`Action::Upload` ze **świeżym 32-znakowym hex `id` dla każdej próby**, co omija ograniczenie `create_new(true)` w `phone.rs:948`), a dopiero po uzyskaniu wszystkich `remotePath` wysyła `Action::Say` z tym samym `clientMessageId`.
  - Po przejściu w `sent` lub usunięciu wiadomości przez użytkownika lokalne kopie plików są natychmiast kasowane z dysku.
- **Kolejność wysyłki:** ściśle FIFO w ramach jednej rozmowy `(node, slug)`. Jeśli pierwsza wiadomość w rozmowie wymaga potwierdzenia (`needs_confirm`) albo została odrzucona (`rejected`), kolejne w tej samej rozmowie nie przeskakują przed nią, żeby nie rozbić sensu poleceń.

### 2. Stały identyfikator i deduplikacja po stronie komputera

- **Protokół (`packages/protocol/src/index.ts` i `apps/desktop/src-tauri/src/phone.rs`):**
  - Do `Action::Say` oraz `Action::NewTalk` dodajemy opcjonalne pole:
    ```rust
    #[serde(default, skip_serializing_if = "Option::is_none")]
    client_message_id: Option<String>,
    ```
    (z `rename_all_fields = "camelCase"` serializuje się jako `clientMessageId`).
  - Walidacja w `Action::check()` (`phone.rs:416`): jeśli `Some(id)`, musi mieć 16–64 znaki `[0-9a-zA-Z_-]` (np. 32-znakowy hex lub UUID).
  - Zgodność wsteczna: `phone::Action` nie ma `deny_unknown_fields`, więc starszy Desk zignoruje `clientMessageId`. Nowy Desk zwraca w `Action::Computer` flagę `"messageDedup": true`.
    - Gdy komputer ma `messageDedup: true`: telefon bezpiecznie ponawia `sending` po utracie sieci/timeoucie z tym samym `clientMessageId`.
    - Gdy komputer jest starszy (`messageDedup` brak): po niejednoznacznym urwaniu w trakcie `sending` telefon **nie** ponawia automatycznie w ciemno — przełącza wiadomość w stan wymagający decyzji użytkownika („Nie wiadomo, czy dotarła — sprawdź w rozmowie”), aby uniknąć duplikatu.
- **Gdzie w Rust trzymać rejestr deduplikacji (`remote.rs` / `phone_host.rs`):**
  - Klucz: `(peer_node_id: String, client_message_id: String)` — jeden telefon nie może kolidować z drugim, ani podszyć się pod jego ID.
  - Miejsce: warstwa `phone_host.rs` (tuż przed rozwidleniem na `phone_window::ask` i `mirror::say`, oraz dla `NewTalk`), dzięki czemu **jedna logika chroni zarówno czaty w oknie Deska (`bridge.ts`), jak i sesje terminalowe (`mirror::say`) oraz tworzenie nowej rozmowy**.
  - Maszyna stanów wpisu w rejestrze (pod `Mutex` + zapis do `support_dir()/phone-dedup.json`, limit np. 500 wpisów na telefon, TTL 24 h):
    1. **Brak wpisu** → wstaw `InFlight`, wykonaj akcję:
       - sukces (`Ok(val)`) → zamień na `Done(val, timestamp)` i zwróć `Ok(val)`;
       - błąd przejściowy / nieutrwalony → usuń wpis (lub nie oznaczaj jako `Done`), zwróć `Err(e)` (telefon może ponowić z tym samym ID).
    2. **Jest `InFlight`** (równoległe ponowienie przed skończeniem pierwszego) → zwróć błąd przejściowy / poczekaj (albo `dedup_in_flight`), nigdy nie wywołuj `say` drugi raz.
    3. **Jest `Done(val)`** → zwróć od razu zapisane `Ok(val)` (dla `Say`: `{}`, dla `NewTalk`: `{ id }`) **bez ponownego wysłania do agenta**.
- **Ważny szczegół dla `phone_host.rs:56`:** jeśli plik został już przesłany (`own_files`), a powtórne żądanie trafi w `Done(val)`, deduplikacja musi zadziałać **przed** `own_files(files)` albo na samym początku `phone_host::run` (zaraz po sprawdzeniu uprawnień i blokady w `remote.rs:2172`), żeby nawet wyczyszczony plik tymczasowy nie zepsuł idempotentnego ACK.

### 3. Wyraźne stany w rozmowie i zasada edycji/usuwania

Każda wiadomość w kolejce pojawia się od razu na dole rozmowy (jako dymek użytkownika z podpisem stanu — kolor nigdy nie jest jedyną wskazówką, zawsze towarzyszy mu ikona i słowo zgodnie z `docs/UI.md`):

| Stan | Kolor roli (`tokens.css`) | Znak i podpis | Edycja / Usuwanie |
| --- | --- | --- | --- |
| **Czeka na połączenie** (`pending`) | `--amber` (tło `color-mix 10%`, ramka przerywana) | Zegar + „Czeka na połączenie” (+ czas oczekiwania `tabular-nums`) | **Dozwolone** („Popraw”, „Usuń”) — wiadomość na pewno nie opuściła telefonu |
| **Czekała długo — potwierdź** (`needs_confirm`) | `--amber` (wyraźniejsza górna krawędź jak karta decyzji) | Wykrzyknik/zegar + „Czekała 42 min — wysłać teraz?” | **Dozwolone** („Wyślij teraz”, „Popraw”, „Wyrzuć”) |
| **Wysyłanie** (`sending`) | `--accent` | Kółko postępu + „Wysyłanie…” (przy zdjęciach: „Wysyłanie zdjęcia 1/2…”) | **ZABLOKOWANE** — żądanie mogło już dotrzeć do komputera; przyciski znikają/są nieaktywne z jasnym opisem |
| **Wysłana** (`sent`) | `--emerald` | Ptaszek + „Wysłana” (znika po wczytaniu właściwej tury z komputera) | Nie dotyczy (jest już w rozmowie) |
| **Odrzucona** (`rejected`) | `--rose` | Krzyżyk + „Nie wysłano” + konkretny powód (np. „Desk jest zablokowany”, „Rozmowa została zamknięta”, „Brak uprawnień”) | **Dozwolone** („Spróbuj ponownie”, „Popraw”, „Usuń”) — komputer wyraźnie ją odrzucił |

**Zasada bezpieczeństwa edycji:** zmiana treści lub usunięcie atomowo sprawdza `status === 'pending' || status === 'needs_confirm' || status === 'rejected'`. W chwili startu wysyłki flusher przestawia wpis w `sending` (i zapisuje to na dysk) **zanim** wywoła `transport.act(...)`. Dzięki temu użytkownik nigdy nie zedytuje ani nie skasuje wiadomości, która już leci do agenta.

### 4. Twarda granica bezpieczeństwa (co NIGDY nie jest kolejkowane)

Następujące akcje wymagają połączenia na żywo — po czasie agent może być już w innym kroku, na innej gałęzi albo pytać o inne polecenie:

1. **Zgody hamulca i uprawnienia** (`Action::Answer`, `Request::AnswerPermission`, `DecideMockup`, `SetPermission`).
2. **Odpowiedzi na pytania agenta** (`pending.questions` w `AskCard`, w tym odpowiedź wpisana w `Composer` przy `pending?.questions.length === 1` z `App.tsx:788`).
3. **Polecenia i klawisze do terminala** (`Action::Key`, wpisywanie w widoku terminala `at1.terminal`, komendy sterujące `/model`, `/effort`, `Interrupt`, sterowanie ekranem `Input`).
4. **Czat tylko do odczytu** („Ekran na żywo” — już zablokowany przez `onlyRead`).

**Zachowanie w UI, gdy brak połączenia:**
- Nad polem pisania karta zgody lub pytania agenta ma nieaktywne przyciski akcji oraz wyraźną informację w kolorze `--amber` / `--fg-muted`: *„Zgody i odpowiedzi na pytania wymagają połączenia na żywo — nie kolejkujemy ich, bo sytuacja na komputerze mogła się zmienić.”*
- W widoku terminala pole wpisywania / pasek klawiszy jest zablokowane z komunikatem: *„Polecenia do terminala wymagają połączenia na żywo — po czasie mogłyby trafić w inne miejsce.”*
- Zwykła wiadomość tekstowa (ze zdjęciami/plikami) w czacie sesji lub rozmowie pozostaje w pełni dostępna do napisania i trafia do kolejki z przyciskiem „Zapisz do kolejki” / ikoną zegara przy przycisku wysyłki.

### 5. Potwierdzenie po długim czekaniu (> 30 min)

- **Próg:** domyślnie `STALE_QUEUE_MS = 30 * 60 * 1000` (30 minut od `createdAt`).
- **Kiedy się włącza:**
  - Gdy połączenie wraca, a dla rozmowy istnieją wiadomości ze statusem `pending` starsze niż 30 min, flusher **nie** wysyła ich automatycznie. Zmienia ich status na `needs_confirm`.
  - Na górze listy czekających (i na samej karcie wiadomości w rozmowie) pojawia się kompaktowy pasek decyzji z czasem oczekiwania (`tabular-nums`, np. *„Napisane 47 min temu, przed przerwą w połączeniu”*) i trzema przyciskami o stałych słowach i kolejności:
    1. **Wyślij teraz** (główny `--cta-bg` / `--cta-fg`) — natychmiast przekazuje do `sending` (resetując sprawdzenie progu dla tej pozycji).
    2. **Popraw** (zwykły przycisk) — wraca treść i zdjęcia do edycji w polu pisania (usuwa z kolejki dopiero po zatwierdzeniu lub edytuje w miejscu).
    3. **Wyrzuć** (czerwony tekst `--rose`) — usuwa wpis z kolejki i kasuje lokalne kopie zdjęć.
- Jeśli w rozmowie są nowsze wiadomości (< 30 min) **za** starszą (> 30 min), czekają na decyzję o starszej, żeby zachować kolejność.

### 6. Uczciwe ograniczenie iOS (praca w tle)

Na iPhonie system iOS zawiesza aplikację w ciągu kilkudziesięciu sekund po wyjściu do tła i zamyka połączenia sieciowe (`iroh`). Mechanizm `BGAppRefreshTask` jest uruchamiany wyłącznie według uznania systemu (często po godzinach lub wcale w trybie niskiego zużycia energii) i nie gwarantuje dostarczenia wiadomości w tle.

- **Co robimy na iOS:**
  - Kolejka zapisuje się trwale na dysku od razu po wysłaniu (przetrwa zamknięcie i restart aplikacji).
  - Wysyłka rusza automatycznie, gdy aplikacja jest otwarta i odzyska połączenie z komputerem (`AppState === 'active'` + ponowne połączenie tunelu).
  - W pasku kolejki na iOS pokazujemy krótką, uczciwą notatkę (bez obiecywania cudów): *„Na iPhonie wysyłka ruszy po otwarciu Deska i odzyskaniu połączenia.”*
- **Co robimy na Androidzie:**
  - Wysyłka rusza automatycznie przy otwartej aplikacji, a dodatkowo może zostać wyzwolona po wznowieniu połączenia przez działającą usługę `DeskKeepAliveService` (gdy jest włączona dla danego komputera).
- **Wspólne dla obu platform:** jeśli użytkownik zamknie aplikację z niewysłaną wiadomością, po ponownym uruchomieniu kolejka ładuje się z dysku przed otwarciem ekranu rozmowy, więc nic nie ginie.

---

## Plan etapów wdrożenia (po akceptacji makiety)

### Etap 1 — Deduplikacja na komputerze + trwała kolejka w `apps/mobile`
1. **Protokół (`packages/protocol/src/index.ts`)**: opcjonalne `clientMessageId?: string` w `PhoneAction` (`say`, `newTalk`) oraz `messageDedup?: boolean` w `PhoneComputer`.
2. **Komputer (`apps/desktop/src-tauri/src/phone.rs`, `phone_host.rs`, `remote.rs`)**:
   - dodanie i walidacja `client_message_id` w `Action::Say` i `Action::NewTalk`,
   - rejestr deduplikacji `(peer_node_id, client_message_id)` ze stanami `InFlight` / `Done(Value)` (bounded LRU + zapis w `support_dir()/phone-dedup.json`, TTL 24 h), uruchamiany w `phone_host::run` przed `own_files` / `phone_window::ask` / `mirror::say`,
   - wystawienie `"messageDedup": true` w `phone_host::computer`.
3. **Telefon (`apps/mobile/src/desk/offlineQueue.ts`, `offlineQueueStore.ts`)**:
   - trwały zapis kolejki i kopii załączników w `Paths.document/offline-queue/` przez `expo-file-system`, osobno na `(node, slug)`,
   - czyszczenie przy `disconnect(node)`,
   - maszyna stanów (`pending` → `needs_confirm` / `sending` → `sent` / `rejected`), FIFO per rozmowa, świeży `uploadId` przy każdej próbie uploadu, blokada edycji/usunięcia w stanie `sending`,
   - flusher wyzwalany przy powrocie `online` i `AppState: active`, respektujący flagę `messageDedup` dla starszych wersji Deska.

### Etap 2 — Interfejs w aplikacji mobilnej
1. **Odblokowanie `Composer` w trybie offline (`apps/mobile/App.tsx`, `Composer.tsx`)**:
   - zamiana pełnego zasłaniania pola przez `<Offline flat />` na kompaktowy pasek stanu połączenia nad aktywnym `Composer` (w zwykłych rozmowach/czatach).
   - zachowanie twardej blokady (z jasnym komunikatem powodu) w `AskCard` (zgody i pytania agenta), w `submit()` przy `pending?.questions.length === 1` oraz w widoku terminala (`at1.terminal`, `Action::Key`).
2. **Stany wiadomości w `ChatScreen.tsx`**:
   - renderowanie dymków z kolejki ze stanami `Czeka na połączenie`, `Wysyłanie` (w tym postęp zdjęć), `Wysłana`, `Odrzucona` (z powodem i ponowieniem),
   - przyciski „Popraw” / „Usuń” widoczne i aktywne wyłącznie dla `pending`, `needs_confirm`, `rejected`,
   - karta szybkiego potwierdzenia dla wiadomości czekających > 30 min („Wyślij teraz” / „Popraw” / „Wyrzuć”),
   - uczciwa notatka o tle na iOS (`Platform.OS === 'ios'`),
   - dyskretny licznik czekających wiadomości na przełączniku komputerów (`Computers.tsx`) i liście sesji.

### Etap 3 — Testy (tylko celowe, łapiące realne błędy)
1. **Rust (`phone.rs` / `phone_host.rs`)**: test idempotentności `(peer, client_message_id)` — powtórzone `Say` i `NewTalk` nie dostarczają drugi raz, a inny telefon z tym samym ID jest izolowany; test walidacji błędnego `clientMessageId`.
2. **Mobile (`offlineQueue.test.ts`)**:
   - trwałość (serializacja/odczyt) i izolacja między dwoma komputerami `(nodeA, slug)` vs `(nodeB, slug)`,
   - brak możliwości edycji/usunięcia po wejściu w `sending` (race condition),
   - twarda blokada kolejkowania zgód hamulca, pytań agenta i klawiszy terminala,
   - przejście w `needs_confirm` po przekroczeniu progu 30 min i zachowanie kolejności FIFO,
   - brak automatycznego retry przy niejednoznacznym błędzie dla starszego Deska bez `messageDedup`.

---

## Otwarte decyzje dla właściciela

1. **Próg długiego czekania:** proponujemy **30 minut** (po tym czasie przed wysłaniem pojawia się „Wyślij teraz / Popraw / Wyrzuć”). Czy 30 min jest w sam raz, czy wolisz np. 15 min albo 60 min?
2. **Nowa rozmowa (`NEW_TALK`) offline:** w etapie 1–2 proponujemy kolejkowanie wyłącznie w istniejących rozmowach/sesjach (gdzie znany jest `slug` i kontekst), a tworzenie zupełnie nowej rozmowy zostawić online (lub dopisać później, bo wymaga też wyboru agenta/konta z komputera). Czy to akceptowalne?
