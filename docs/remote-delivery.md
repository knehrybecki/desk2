# Zdalnie i powiadomienia

## iPhone: przez serwer Deska

Droga: komputer z Deskiem → serwer Deska (`push-server/`) → Apple → aplikacja Desk. Użytkownik niczego nie ustawia: paruje telefon i zezwala na powiadomienia. Działa od chwili, gdy serwer jest wdrożony, a jego adres wpisany w `packages/protocol/push-server.json`. Z pustym adresem zostaje tylko droga z własnym kluczem, opisana niżej.

1. Telefon rejestruje na serwerze swój adres od Apple, własny sekret i losowy klucz dla komputera (`apps/mobile/src/pushServer.ts`).
2. Ten sam klucz podaje komputerowi przez sparowane połączenie (`pushToken`).
3. Desk bez własnego klucza Apple wysyła na serwer adres, klucz, rodzaj zdarzenia i język (`push_server.rs`). Tekst układa serwer.

- Każdy komputer telefonu ma własny klucz i losowy znacznik. Rozłączenie unieważnia tylko klucz tego komputera, także gdy jest wyłączony; wyłączenie powiadomień unieważnia wszystkie.
- Nazwę komputera dopisuje na telefonie rozszerzenie `DeskNotices`, i tylko gdy komputerów jest kilka. Powiadomienie z jednego komputera nie zastępuje powiadomienia z drugiego.
- Komputer dostaje adres telefonu dopiero po pierwszej rejestracji na serwerze: serwer uznaje za właściciela adresu tego, kto poda go pierwszy. Odwołanie, którego serwer nie usłyszał, telefon ponawia, także po restarcie aplikacji.
- Telefon rejestruje się także wtedy, gdy Desk ma własny klucz Apple; serwer zapisuje tylko skróty.
- Gdy serwer nie działa, powiadomienie czeka w kolejce i Desk ponawia je sam. „Wyślij próbne” podaje powód.
- Limity, wdrożenie i wymiana klucza: `push-server/README.md`.

## iPhone: z własnym kluczem, prosto przez Apple

Droga: komputer z Deskiem → Apple (APNs) → aplikacja Desk, z pominięciem serwera. Klucz dodany w Desku ma pierwszeństwo.

1. W Apple Developer: Certificates, Identifiers & Profiles → Keys → „+”. Zaznacz Apple Push Notifications service (APNs), w Configure wybierz **Sandbox & Production**, jeśli jest taka opcja, i **Team Scoped**. Plik `.p8` można pobrać tylko raz.
2. W Desku: Zdalnie i telefon → Powiadomienia na telefon → Zaawansowane → **Dodaj klucz Apple** i wskaż plik (bez adresu serwera Deska przycisk stoi od razu w głównej części). Tam też **Usuń klucz** zabiera go z Deska; na koncie Apple klucz zostaje. Key ID jest w nazwie pliku; po zmianie nazwy Desk o niego zapyta.
3. Otwórz Desk na iPhonie i zezwól na powiadomienia. Telefon sam przekazuje swój adres od Apple przez sparowane połączenie (`pushToken`) i robi to przy każdym powrocie do aplikacji.

- Aplikacja musi być podpisana kontem z Apple Developer Program, z uprawnieniem `aps-environment`. Klucz musi być z tego samego zespołu. Podpis darmowym Apple ID nie dostaje adresu od Apple; taki telefon może użyć ntfy.
- Klucz zostaje w katalogu danych Desku (`apns-key.p8`, 0600). Nie trafia do repozytorium, telefonu ani widoku ustawień.
- Apple dostaje wyłącznie stały, ogólny tekst. Nowsze powiadomienie tego samego rodzaju zastępuje starsze (`apns-collapse-id`).
- Jeden podpis służy 50 minut: Apple odrzuca nowe częściej niż co 20 minut i starsze niż godzina.
- Adres z wersji z Xcode działa na testowym serwerze Apple. Desk sam próbuje drugiego serwera i zapamiętuje właściwy.
- Gdy Apple nie zna już adresu, Desk przestaje na niego wysyłać do czasu, aż telefon zgłosi nowy. Bez klucza zdarzenia nie czekają w kolejce.
- Wyłączenie powiadomień w telefonie albo rozłączenie komputera cofa adres. Jeśli komputer jest wtedy niedostępny, odłącz telefon w Desku.
- „Agent dzwoni” przychodzi jako zwykłe powiadomienie, ważne 60 s. Dzwonienie na pełnym ekranie przy zamkniętej aplikacji (PushKit) nie jest podłączone.

## Android

Android nie potrzebuje serwera ani klucza. Usługa w Kotlinie (`NoticeLoop.kt`) sama pyta Deska o powiadomienia (`notices`), także w tle, przy zgaszonym ekranie i po restarcie telefonu.

Żeby nie zużywać baterii, usługa nie trzyma procesora obudzonego przez cały czas:

- **Komputer coś robi:** połączenie zostaje otwarte, a telefon śpi. Budzi go pakiet z powiadomieniem.
- **Nic się nie dzieje:** po 5 minutach bez pracy (w tym bez budów/testów w tle) i bez właściciela przy komputerze Desk dodaje do odpowiedzi `"rest": 600` (lub krótszy czas, gdy zbliża się zaplanowany bot dzwoniący, odłożone połączenie albo oczekiwanie na zgodę). Telefon rozłącza się i pyta ponownie po tym czasie, po włączeniu ekranu albo po otwarciu aplikacji. Pierwsze niezaplanowane powiadomienie po takiej ciszy może więc przyjść około 10 minut później, a gdy Android opóźni budzik w Doze, do 18 minut (połączenie ważne 60 s może wtedy wygasnąć). Obecność właściciela Desk rozpoznaje tylko na Macu.
- **Komputer nie odpowiada:** kolejne próby są po 1, 3 i 10 s, dwie co minutę, sześć co 10 minut, przez dobę co 30 minut, a potem co 3 godziny.
- **Kilka komputerów:** jedna usługa, jedno gniazdo sieciowe, jedna blokada uśpienia i jeden budzik (`Together.kt`). Kto miał przyjść w ciągu 5 minut, przychodzi razem z innymi.
- **Telefon nie ma sieci:** nie dzwoni wcale. Próbuje, gdy sieć wróci.
- **Otwarta rozmowa głosowa:** Desk dodaje `"call": true` i telefon nie śpi do jej końca.
- **Telefon przespał powiadomienie:** przez następne 30 minut nie śpi, a gdy to się powtarza, przez 1, 2, 4 i 8 godzin.

Podczas odpoczynku Desk pokazuje telefon jako niepołączony. Starszy Desk nie wysyła `rest` ani `call`: telefon zostaje wtedy połączony i śpi między powiadomieniami. Starszy telefon pomija oba pola i działa jak dawniej.

Pozostałe zasady:

- Powiadomienia pokazują się też przy otwartej aplikacji. Wyjątek: rozmowa, która jest akurat na ekranie.
- Telefon potwierdza powiadomienie dopiero, gdy je pokazał. Nieodebrane potwierdzenie nie dubluje powiadomienia.
- Z jednego komputera wiszą najwyżej dwa powiadomienia: co czeka i co skończone. Nowsze z tej samej grupy zastępuje starsze, jak na iPhonie.
- Gdy na liście Deska nic z grupy już nie zostało, telefon sam zdejmuje jej powiadomienie. iPhone robi to dopiero po otwarciu aplikacji, a wysłanego przez ntfy nie da się cofnąć.
- Zgoda na powiadomienia odebrana w ustawieniach telefonu wyłącza je także w aplikacji i w Desku; oddana włącza je z powrotem, jeśli nie wyłączono ich w aplikacji.
- O prośbach o zgodę dowiaduje się tylko telefon z prawem do zgód, a o rozmowach tylko telefon z prawem do sesji. To samo dotyczy iPhone’a.
- Połączenia przychodzące (`desk-call`) w tle i przy zamkniętej aplikacji idą przez osobny kanał dzwonka (`desk-incoming-call-v1`, `CATEGORY_CALL`, dźwięk dzwonka z powtarzaniem, pełny ekran gdy system na to pozwala, automatyczne wygaśnięcie po 60 s) i znikają od razu, gdy komputer przestanie dzwonić (`"ringing": false`).
- Po otwarciu aplikacji telefon łączy się od razu, także w czasie odpoczynku.

## Zgody samego Deska

Gdy agent prosi serwer MCP Deska o zmianę (np. `desk.add_plan_item`), prośba czeka na komputerze i w telefonie. Prośba spoza listy sesji (Rozmowa, bot, głos) stoi na pierwszym ekranie w „Czeka na Ciebie” i otwiera się osobno.

- Pierwsza odpowiedź wygrywa i zamyka kartę w drugim miejscu. Druga dostaje `stale` i niczego nie zmienia.
- Prośba czeka 30 minut (`expiresAt`), potem wygasa bez wykonania. Prośba z rozmowy głosowej czeka 55 s.
- Gdy agent przestaje czekać i zamyka połączenie, karta znika, a spóźniona zgoda niczego nie wykonuje.
- Desk ustawia agentom limit czekania na 31 minut: Claude i Gemini `timeout`, Codex `tool_timeout_sec`. Bez tego Claude 2.1.356 odchodzi po 60 s. Agentowi podłączonemu przez ACP limitu nie da się ustawić, więc o czasie decyduje on.
- Telefon dostaje do 40 000 znaków treści z ukrytymi sekretami. Dłuższej nie pozwala zatwierdzić.

## Co jest rzeczywiste

W Tauri ekran Zdalnie korzysta z osobnego widoku `NativeRemoteView`, a nie ze skryptu makiety. Parowanie jest jednorazowe i wygasa. Uprawnienie do terminala nadal włącza się oddzielnie przy konkretnym urządzeniu. Puste dane nie są zastępowane przykładami.

- ntfy: własny serwer HTTPS, opcjonalny token publikowania, osobna zgoda dla każdego sparowanego telefonu, rodzaje zdarzeń i cisza nocna.
- Bramka e-mail: oddzielna konfiguracja i zgoda. Wymaga własnej bramki HTTPS przyjmującej `{text}`; Desk nie udaje skonfigurowanego konta SMTP. Starsze pliki z kanałami Slack i Telegram nadal się wczytują, ale te kanały nie są pokazywane ani używane.
- SSH: dodanie i usunięcie zapisuje wspólne `servers.json`. Zdalnie i Serwery korzystają z tych samych danych. Otwarcie sesji bierze host, port, użytkownika, ścieżkę klucza i ProxyJump z tej listy. Test uruchamia ograniczone czasowo `ssh ... true`, bez interaktywnego pytania o hasło i z kontrolą znanego klucza hosta. Nie odczytuje ani nie kopiuje klucza.
- Tailscale: lokalny `status --json`, wykrycie braku programu, stanu zalogowania i adresów. Nie jest to dowód osiągalności telefonu z internetu.
- Cloudflare i iroh korzystają z istniejących komend. Wyświetlenie widoku samo nie generuje kodu parowania, nie testuje SSH i nie wysyła próbnego powiadomienia.

## Zgody, dane i przechowywanie

Domyślnie zaznaczone są prośby o zgodę, koniec pracy i raporty botów; nie ma serwera ntfy ani kanału. iPhone dostaje powiadomienia od chwili, gdy sam poda swój adres, a wyłączenie go w Desku zostaje w mocy. Zapis serwera ntfy oraz kanału wymaga jawnego potwierdzenia w UI. Zmiana serwera unieważnia tematy i zgody telefonów; token starego serwera nie przechodzi do nowego.

Każde urządzenie dostaje losowy, niezgadywalny temat ntfy związany także z czasem parowania. RPC `pushSubscription` oddaje wyłącznie temat wywołującego, sparowanego urządzenia; zablokowany Desk go nie ujawnia. Token publikowania nigdy nie trafia do telefonu. Cofnięcie parowania usuwa przyszłe cele wysyłki. Cofnięcie prawa do zgód albo do sesji uniemożliwia nowe alerty o zgodach albo o rozmowach na tym urządzeniu.

Powiadomienia mają wyłącznie stałe, ogólne teksty. Nie zawierają nazwy projektu, zadania, ścieżki, promptu, transkryptu ani parametrów prośby. Kliknięcie otwiera skrzynkę powiadomień. Nie ma przycisku pozwalającego zatwierdzić polecenie przez ntfy ani bramkę e-mail. Istniejące zgody w telefonie nadal wymagają sprawdzenia aktualnej prośby i uwierzytelnienia.

Desktop zapisuje konfigurację, sekrety i kolejkę w `remote-push.json` w swoim katalogu danych, atomowo, z uprawnieniami 0600 na systemach Unix. Widok ustawień nie zwraca tokenów, adresów webhooków ani tajnych tematów. Telefon przechowuje zgodę, kursor i ograniczoną historię generycznych zdarzeń w SecureStore, osobno dla sparowanego komputera, bez kopii na inne urządzenie.

Sekretny temat jest uprawnieniem do odczytu. Własny serwer musi pozwalać telefonowi czytać ten temat bez desktopowego tokenu publikowania. Nie należy upubliczniać tematów ani włączać listy tematów. Publikowanie powinno wymagać tokenu po stronie serwera. Konto tokenu powinno móc wyłącznie publikować; odczyt i konfiguracja nie są potrzebne. Cofnięcie w Desk nie usuwa już opublikowanych komunikatów z pamięci serwera lub osobnej aplikacji ntfy. Retencję ustala operator serwera.

## Jedno miejsce zdarzeń

Wszystko, o czym właściciel ma się dowiedzieć, przechodzi przez `owner_events::tell(app, News)` (`apps/desktop/src-tauri/src/owner_events.rs`). `What` mówi, co się stało: `Finished`, `Failed`, `Approval`, `Question`, `Mockup`, `BotReply`, `Summary` (podsumowanie Kierownika), `Short` (krótka odpowiedź), `Call`. Z tego jednego wywołania powstają trzy rzeczy:

1. wpis na liście właściciela (`inbox.rs`), z której okno robi karty, skrzynkę pod dzwonkiem, listę na Starcie i kropki;
2. wpis w kolejce telefonu (`PushStore::tell`);
3. powiadomienie systemowe Maca (`mac_notices.rs`).

### Jedna lista

Listę trzyma Desk, w swoim katalogu danych, więc przeżywa restart i jest ta sama w oknie, w powiadomieniach Maca i w telefonie. Okno dostaje `inbox://changed`, a telefon czyta ją akcją `inbox` (`phone.rs`). Czynności (`inbox::Act`) są wspólne: przeczytane, zamknięte, odpowiedź, wyciszenie, rodzaj na telefonie. Dlatego to, co przeczytano na Macu, znika w telefonie i odwrotnie.

- Trzy części: „Czeka na Ciebie” (zgoda, pytanie, praca, która stanęła, makieta), „Skończone” i „Wcześniej”.
- Odpowiedź podaje `id` wpisu. Gdy prośba jest już załatwiona albo inna, wraca `stale` i nic się nie dzieje.
- „Zezwól” jest tylko tam, gdzie widać całą prośbę. Znaki, które ukrywają albo przestawiają tekst, są wypisane.
- Prośby z terminala załatwia się w samej rozmowie.
- Zablokowany Desk nie oddaje listy, nie przyjmuje odpowiedzi i zabiera swoje powiadomienia z Maca.
- Czytanie listy wymaga w telefonie prawa do sesji, a odpowiedź prawa do zgód.

Skąd przychodzą:

| Źródło | Skąd Desk wie |
| --- | --- |
| Rozmowa i sesja otwarta jako czat | okno Deska (`src/phone/chatNotices.ts`), komenda `owner_event` |
| Claude w terminalu | hooki: `Stop`, `StopFailure`, `PermissionRequest`, `Notification`; plik stanu sesji |
| Codex w terminalu | `notify` na koniec tury; o zgodach Codex nic nie mówi |
| Inny program w terminalu | tylko gdy sam zgłasza stan (OSC 7501) |
| Zgoda MCP Deska | `on_approvals_changed` |
| Bot | koniec uruchomienia, jeśli bot ma tak odpowiadać |
| Makieta | zapis artefaktu do oceny |

- To samo zdarzenie ma ten sam `id` i idzie raz. Lista znanych `id` przeżywa restart. Koniec starszy niż 2 minuty nie jest zgłaszany, więc start Deska niczego nie wysypuje.
- O końcu i błędzie podsesji mówi Kierownik, dlatego nie ma o nich osobnego powiadomienia, dopóki jego rozmowa działa. Zgody i pytania podsesji przychodzą zawsze.
- Sesja wstrzymana z powodu odłączonego dysku ani nie skończyła, ani nie padła. `worktree_disk::holds` odrzuca taki koniec, także zanim strażnik dysku zdąży sesję wstrzymać. O samym dysku Mac mówi raz.
- Pomijane są czaty tymczasowe, przerwane przez właściciela i zespoły botów.

### Mac

- Powiadomienie nie pojawia się, gdy okno Deska jest aktywne i widać w nim tę rozmowę. Powrót do rozmowy zabiera jej powiadomienie. Nowsze z tej samej rozmowy zastępuje starsze.
- Kliknięcie otwiera rozmowę. Plugin Tauri tego nie umie bez osobnego wątku na każde powiadomienie i nie potrafi ich zdjąć ani zastąpić, więc w spakowanej aplikacji Desk używa `UNUserNotificationCenter`. W `tauri dev` zostaje plugin, bez kliknięcia.
- Przyciski: Zezwól, Odrzuć, gotowe odpowiedzi i Otwórz. „Zezwól” jest tylko wtedy, gdy cała prośba mieści się w powiadomieniu (160 znaków, 2 wiersze polecenia). Odpowiedź wymaga odblokowanego Maca.
- Dwie grupy: co czeka i co skończone. Przy ukrytych podglądach macOS pokazuje sam ogólny tekst.
- Przy zablokowanym Desku powiadomienie ma tylko ogólny tekst, bez przycisków, a wcześniejsze znikają.
- To, czy powiadomienie wisi do zamknięcia, wybiera właściciel: Ustawienia systemowe → Powiadomienia → Desk 2 → styl „Trwałe”. Aplikacja nie ma na to API.
- Opcje → „Powiadomienia” ma osiem rodzajów osobno dla Deska, Maca i telefonu, czas pracy, po którym karta wisi (domyślnie 2 minuty), dzwonienie telefonu podczas pracy w Desku i prośby wyciszonych sesji. Te same przełączniki telefonu są w Ustawieniach aplikacji i dotyczą wszystkich telefonów.

### „Kończę na dziś”

Jedna cisza do wybranej godziny (5:00–9:00). Trzyma ją `evening.rs`, w `evening.json` w katalogu danych, więc przeżywa restart. Każdy, kto chce wiedzieć, czy trwa, pyta `evening::is_silent(app)`; kolejka telefonu, zdalny dostęp i połączenia agentów mają kopię tej samej `Silence`.

- W ciszy zdarzenia trafiają tylko na listę właściciela. Nie ma kart, powiadomień Maca, wpisów w kolejce telefonu ani połączeń, także tych, które omijają zwykłą ciszę nocną. `ring` niczego nie kolejkuje, a `waiting_for` i `dispatch` sprawdzają ciszę jeszcze raz przed wysyłką. Odpowiedzi botów telefon dostaje po ciszy.
- Na listę idzie wtedy także to, co zwykle jest tylko powiadomieniem Maca (`owner_events::show`): koniec i zatrzymanie workflow, start, który się nie udał, odłączony dysk, `notify_owner` agenta i Strażnik. Skończone trafia do „Skończone”, zatrzymane do „Praca stanęła”. Workflow, który czeka z pytaniem albo na dysk, mówi o tym na liście tylko w ciszy.
- Taki wpis ma własny klucz zamiast rozmowy: `flow:<projekt, workflow, przebieg>`, `disk:<id>`, `guardian:`. Każdy przebieg workflow ma jeden wpis, ze swoim ostatnim stanem. Słowa agenta z `notify_owner` (`Entry::note`) stoją obok wpisu jego rozmowy i go nie zastępują. Kliknięcie otwiera workflow albo sesje i oznacza wpis jako przeczytany.
- Są dwa wyjątki (`Note::Halted`, `Note::Battery`): od minuty nic nie pracuje, a na liście jest praca, która stanęła albo czeka na odpowiedź od początku ciszy; bateria spadła do 20% podczas pracy. Każdy mówi raz i nie patrzy na wybrane rodzaje ani na ciszę nocną telefonu. Praca, która się po prostu skończyła, nie jest wyjątkiem, także workflow.
- Praca to także pełna budowa albo zestaw testów, które sesja Deska zostawiła w tle (`heavy::Work::goes_on`), również przy wyłączonej „Płynnej pracy”. Pojedynczy test i proces odłączony od sesji się nie liczą.
- Na końcu i po „Wracam” idzie jedno powiadomienie z liczbami (`Note::Morning`). Gdy nic się nie zebrało, nie ma go wcale. Szanuje wybrane rodzaje i zwykłą ciszę nocną telefonu.
- Poranne powiadomienie przychodzi o wybranej godzinie tylko wtedy, gdy komputer nie śpi, a Desk działa. Gdy komputer śpi, przychodzi po jego obudzeniu, a gdy Desk był wyłączony, po jego uruchomieniu.
- Po końcu z zegara okno Deska na wierzchu nie wystarcza, by pominąć powiadomienie: ktoś musiał też ostatnio używać Maca (`inbox::left_for`). Po „Wracam” wystarcza samo okno.
- Telefon dostaje stan ciszy razem ze stanem komputera (`computer.evening`: od kiedy, do kiedy, godzina na zegarze komputera, klapa), więc co 10 s i także podczas rozmowy. Nie ma tam nazw sesji, dlatego idzie też przy zablokowanym Desku. Starszy Desk nie podaje tego pola i wtedy apka nie pokazuje „Kończę na dziś”.
- Włącza ją i kończy akcja `evening` (`{ act: "start", hour, lid? }` albo `{ act: "end" }`). Zasady są te same co dla „Nie zasypiaj”: prawo „zasilanie” i odblokowany Desk. `lid` idzie tylko wtedy, gdy przełącznik został zmieniony. Gdy komputer zapytałby o hasło, z telefonu nie da się go włączyć.
- Telefon, który zakończył ciszę, nie dostaje porannego powiadomienia (`evening::By::Phone`). Inne telefony i Mac dostają je jak zwykle.
- Apka na wierzchu i tuż po wyjściu z niej sama pokazuje prośby o zgodę, odpowiedzi botów i połączenia. Przed każdym takim powiadomieniem pyta komputer, czy trwa cisza, najwyżej 3 s, a bez odpowiedzi ufa ostatniemu znanemu stanowi. W ciszy nie pokazuje nic.
- Na Androidzie wyjątek (`desk-alarm`) znika z telefonu po końcu ciszy: odpowiedź na pytanie o powiadomienia mówi, czy ona trwa (`silent`). Na iPhonie zostaje do zamknięcia.
- „Kończę na dziś” i „Wracam” rozpoznaje `eveningOrder` z `packages/protocol`, to samo dla paska, głosu na Macu i rozmowy w telefonie. Odpowiada Desk, bez modelu. „Wracam” bez ciszy i każde inne zdanie idzie do agenta, tak samo wszystko w rozmowie o jednej sesji.
- Starsza apka nie wymaga zmian: powiadomienia i wpisy mają znane jej rodzaje. Starsza apka po dotknięciu wpisu workflow, dysku albo Strażnika otwiera pustą rozmowę; nowa oznacza go jako przeczytany. Wspólny serwer iPhone'a i ntfy pokazują przy powiadomieniach stały tekst rodzaju, bez liczb. Uśpiony telefon z Androidem może dostać wyjątek do około 10 minut później.
- Podczas ciszy Desk nie daje komputerowi zasnąć, dopóki trwa praca. Strażnik baterii i temperatury z `coffee.rs` działa jak zawsze.
- Okno na komputerze pyta najwyżej o trzy rzeczy (`routes/startQuestions.ts`): najpierw zgody, potem limit konta, potem pytania czekające najdłużej. Pokazuje tylko pytanie pojedyncze, z gotowymi odpowiedziami i z czatu albo workflow; resztę wymienia plan. Karta, która już jest w oknie, nie ustępuje miejsca nowej. Odpowiedź idzie przez `useNotices().answer`, tak jak ze Startu, i mówi, czy została przyjęta (`lib/noticeAnswer.ts`). Cisza zaczyna się dopiero wtedy, gdy wszystkie wybrane odpowiedzi doszły. Telefon i głos nie pytają.
- Kiedy skończy się limit konta, liczy `lib/limitForecast.ts` z zapisanych próbek zużycia: ostatnie 2 godziny, co najmniej 3 próbki z co najmniej 30 minut, najnowsza nie starsza niż 45 minut. Bez nich nie ma pytania ani zdania, zostaje sam procent. Godzina jest zaokrąglona do 10 minut i zawsze z „około”.
- Zgoda na zmianę konta to para kont w `evening.json` (`moves`). Przeżywa restart i zmianę godziny, a znika z końcem ciszy. Ustawień kont nie zmienia.
- Gdy limit zatrzyma w ciszy sesję Claude, `lib/nightMoves.ts` pyta `evening_account` o konto. Rust daje je tylko przy zgodzie na tę noc albo przy włączonym „Przełączaj konta automatycznie”, tylko z abonamentu i ze znanym wolnym miejscem. Każde konto rozmowa odwiedza najwyżej raz w ciągu nocy (`used`, zapisane przed przejściem). Sesję przenosi ten sam kod co ręczna zmiana konta, ale projekt i następne nowe sesje zostają przy swoim koncie. Potem Desk pisze do niej, żeby dokończyła pracę, i że nie jest to zgoda ani odpowiedź.
- Na rano zostają: sesja, która o coś pytała, gdy limit się skończył, sesja bez wolnego konta i każda, gdy Desk jest zablokowany. Zablokowany Desk przeniesie ją po odblokowaniu, jeśli cisza jeszcze trwa. Model Auto i praca ciągła mają własne zasady i tej zmiany nie używają.
- Strona rano (`morning.json`, `EveningView.morning`) powstaje na końcu ciszy: wyniki z listy właściciela, zmiany kont (`evening_moved`), nieudane testy oddane agentowi (`evening::tests_returned`, wołane przez `ci_return`) i chwile, gdy Desk się odezwał. Przeczytanie wpisu niczego z niej nie zabiera, a po zmianie konta wpisy prowadzą do nowej sesji. Stan testów jest czytany na bieżąco z `ci_return`.
- Strona trwa 6 godzin od chwili, gdy ktoś pierwszy raz użył okna Deska po ciszy, i kończy ją następna cisza. Przy zablokowanym Desku i w ciszy `morning` nie jest podawane, bo zawiera nazwy sesji.
- To, co czeka, i to, co stoi, strona bierze z żywej listy (`routes/morningModel.ts`). Błąd, który został tylko przeczytany, ma `stands`: znika, gdy jego rozmowa ruszy dalej. Wspólny przycisk obejmuje wyłącznie zwykłe pytania z jednym zaleceniem. Prośby z terminala mają samo przejście do sesji.
- „Cofnij” wysyła agentowi wiadomość w imieniu właściciela, żeby przerwał i zapytał jeszcze raz. Wysłane odpowiedzi są w `localStorage` (`desk2.morning.sent`) do następnej nocy.
- „Dokończ na…” używa tego samego przejścia co noc (`NightMoves.finish`), także w dzień. Jest tylko przy sesji Claude, którą zatrzymał limit, i gdy inne konto ma znane wolne miejsce.
- W ciszy okno Deska na wierzchu, przy którym nikt nie siedzi, nie oznacza wpisów jako przeczytanych (`owner_events::at_window`).

## Dostarczanie i wspólny interfejs Rust

`remote_delivery::PushStore::tell(id, what, chat, now)` zapisuje do kolejki, nie wykonuje HTTP. Oddaje `false`, gdy o tym zdarzeniu już mówiono. Rodzaje na telefonie (`EventKind`) są cztery: pytanie, zgoda i makieta to `Approval`, koniec, błąd i podsumowanie to `Finished`, dalej `BotReply` i `Call`. To grupy dawnych przełączników; osiem rodzajów wyłącza się osobno w `layout::Notices`.

Interfejs nie przyjmuje dowolnego tytułu ani treści: dzięki temu nikt nie wyśle przypadkiem sekretu na zewnętrzny serwer. `id` służy wyłącznie lokalnej deduplikacji. `chat` (sam identyfikator rozmowy) dostaje tylko telefon z Androidem, przez sparowane, szyfrowane połączenie: dzięki niemu nie pokazuje powiadomienia o rozmowie, która jest na jego ekranie.

iPhone dostaje przez wspólny serwer tekst samego rodzaju, więc pytanie brzmi tam jak prośba o zgodę. Tak samo jest przez ntfy. Z własnym kluczem i na Androidzie każde zdarzenie ma swój tekst.

Obserwator pliku stanu od razu kolejkuje zdarzenia sesji, bez wykonywania HTTP. Pracownik tła co 5 s sprawdza je jeszcze raz, na wypadek zgubionej zmiany pliku. Wyłączenie dostępu zdalnego zatrzymuje dostarczanie.

Kolejka ma najwyżej 512 zdarzeń, maksymalnie 8 prób HTTP w jednym przebiegu, czas pojedynczego żądania 5 s, ponawianie od 60 s do 15 min i ważność 24 h. Brak przekierowań HTTP. Przed wysyłką ponownie sprawdzane są parowanie, zgoda, uprawnienie do terminala i filtr zdarzeń. Cisza używa lokalnego czasu komputera, obejmuje zakres przez północ. Połączenia omijają ciszę tylko wtedy, gdy ich rodzaj jest włączony. Wyłączony rodzaj nigdy niczego nie wysyła. Status zapisuje jedynie kod i liczbę odpowiedzi serwera; przyjęcie przez serwer nie jest potwierdzeniem odbioru telefonu.

## Telefon i ograniczenia iOS

Włącz odbiór ntfy w Ustawieniach telefonu po skonfigurowaniu tego urządzenia na komputerze. Aktywny Desk odczytuje wiadomości z ntfy co 15 s, przez HTTPS, bez tokenu publikowania. W tle przerywa odczyt. Odbiornik akceptuje jedynie znane, ogólne rodzaje zdarzeń; ignoruje polecenia, przyciski i adresy z odpowiedzi relaya. Deduplikuje wiadomości i sprawdza aktualny przydział tematu.

Aplikacja podpisana bez uprawnień APNs nie uzyskuje ich przez zmianę flagi w Expo. Bez własnego płatnego konta Developer można używać osobnej aplikacji ntfy, a jej subskrypcję wpisać danymi pokazanymi po świadomym kliknięciu w Desk. Na Androidzie dostępne jest także jawne otwarcie `ntfy://`. Na iOS nie zakładamy obsługi tego linku.

Dla natychmiastowych komunikatów iOS na własnym serwerze ntfy trzeba skonfigurować jego upstream zgodnie z dokumentacją operatora. To osobna usługa z własnymi zasadami prywatności; w tym zadaniu niczego nie konfigurowano ani nie wysyłano. Wyłączenie odbioru w Desk nie usuwa subskrypcji z aplikacji ntfy; wyłącz urządzenie na komputerze, by zatrzymać nowe publikacje.

Ta gałąź nie dodaje natywnego transportu iroh na Androidzie. W tej bazie moduł natywny jest dostępny na iOS; wspólny odbiornik wymaga rzeczywistego sparowanego transportu i nie zastępuje jego brakującej implementacji. Działania na fizycznym Androidzie pozostają do sprawdzenia po dodaniu tego transportu.

Zegar symulujący zestawianie tunelu jest ograniczony do transportu mock. Prawdziwy telefon pokazuje wynik i opóźnienie rzeczywistego odczytu iroh, bez udawanych etapów. Wersja Expo jest sprawdzana razem z manifestami desktopu.

Źródła techniczne sprawdzone 20.12.2026:
- [ntfy: aplikacje i linki do tematów](https://docs.ntfy.sh/subscribe/phone/)
- [ntfy: publikowanie](https://docs.ntfy.sh/publish/)
- [ntfy: iOS na własnym serwerze](https://docs.ntfy.sh/config/#ios-instant-notifications)
- [Expo SDK 58: powiadomienia](https://docs.expo.dev/versions/v58.0.0/sdk/notifications/)

## Sprawdzenia bez usług

Testy używają atrap HTTP, prywatnego katalogu ustawień, atrap procesów SSH oraz sztucznego czasu. Obejmują zakres tematów, cofnięcie zgody, brak tokenu na telefonie, ciszę, ponowienie, deduplikację, ograniczenie retencji, zapis i odczyt hostów, błędy procesu, lifecycle aplikacji mobilnej i zgodność manifestów.

Nie uruchamiano Desk, fizycznego telefonu, prawdziwego ntfy, SSH, Tailscale, webhooków ani APNs. Przed użyciem potrzebny jest test na kontrolowanym serwerze i sparowanym urządzeniu, po konfiguracji oraz wyraźnej zgodzie właściciela.
