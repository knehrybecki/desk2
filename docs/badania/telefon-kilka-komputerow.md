# Kilka komputerów w telefonie

Stan kodu: `cbf3d08f`, 29.12.2026. Rozpoznanie sprzed budowy: miejsca w kodzie są z tego stanu. Makieta przyjęta 29.12.2026. Ścieżki telefonu bez folderu są w `apps/mobile/src`, Kotlin w `apps/mobile/modules/desk-iroh/android/src/main/java/expo/modules/deskiroh`.

## Wniosek

1. **Na ekranie jest jeden wybrany komputer, a „Czeka na Ciebie” jest wspólne dla wszystkich.** Tak samo działa praca Maca na drugim komputerze.
2. **Prawie wszystko robi się w telefonie i na serwerze powiadomień.** Starszy Desk na komputerze wystarcza do etapów 1–3.
3. **Najwięcej pracy jest w powiadomieniach, nie w ekranach.** iPhone ma dziś miejsce na klucz jednego komputera, a usługa Androida na jedno połączenie.
4. **Kilku połączeń nie wolno po prostu otworzyć.** Dwa punkty sieciowe z tym samym kluczem telefonu wypychają się nawzajem z przekaźnika.

## Stan dziś

Telefon pamięta **jeden** komputer: jeden wpis w pęku kluczy (`pairingStore.ts:10`). Parowanie drugiego:

1. Pyta „Zmienić komputer?” (`useDeskTransport.ts:28`, `useDeskTransport.ts:220`).
2. Po zgodzie nadpisuje zapisany komputer (`useDeskTransport.ts:227`) i zamyka stare połączenie (`useDeskTransport.ts:157`).
3. iPhone odwołuje stary klucz powiadomień (`useDeskTransport.ts:79`). Android przestawia usługę na nowy komputer.
4. Cały ekran startuje od nowa, bo jest przypięty do numeru zmiany (`App.tsx:1762`).

Stary komputer nie dowiaduje się o odejściu: telefon zostaje na jego liście, dopóki ktoś go tam nie usunie.

| Co | Dziś | Gdzie |
| --- | --- | --- |
| Klucz telefonu | jeden, ten sam dla każdego komputera | `pairingStore.ts:13` |
| Nazwa, adres do budzenia | osobno dla komputera, już gotowe | `desk/memory.ts:12` |
| Szkice, załączniki, cytaty | tylko w pamięci; giną przy zmianie komputera i zamknięciu aplikacji | `App.tsx:201` |
| Sesje, rozmowy, boty, limity, makiety, roje | czytane na żywo z wybranego; telefon nie trzyma historii | `App.tsx:404`, `App.tsx:439`, `App.tsx:459` |
| Odpowiedzi botów, ntfy | zapisane osobno dla komputera | `botReplyStore.ts:27`, `ntfyStore.ts:7` |
| Włącznik powiadomień | jeden na telefon | `desk/memory.ts:30` |
| Powiadomienia, iPhone | jeden klucz; nowy kończy stary, w telefonie i na serwerze | `pushServer.ts:20`, `push-server/src/index.js:42` |
| Powiadomienia, Android | jedno połączenie i jedna pętla | `LinkStore.kt:16`, `DeskKeepAliveService.kt:183` |
| Zastępowanie powiadomień | według rodzaju, bez komputera | `DeskKeepAliveService.kt:489`, `push-server/src/apple.js:36` |
| Kliknięcie powiadomienia | skrzynka albo rozmowa, bez nazwy komputera | `App.tsx:1009`, `callLogic.ts:410` |
| Dzwonienie | pyta tylko wybrany komputer; odrzucenie w tle bierze jedyny zapisany | `useLiveCall.ts:1024`, `DeskKeepAliveService.kt:364` |
| Zgoda | karta podaje projekt i gałąź, bez komputera | `App.tsx:1102` |
| Nagłówek czatu | sam tytuł, bez komputera | `desk/ChatScreen.tsx:44` |

## Propozycja

### Co widać

- **Jeden komputer:** jak dziś. Zrzut Startu jest identyczny co do piksela. Zmienia się tylko napis „Połącz inny komputer” na „Dodaj komputer”, i ten przycisk niczego już nie zastępuje.
- **Dwa i więcej:** pasek z nazwą na górze pięciu głównych ekranów. Otwiera listę: kto pracuje, kto czeka, kto milczy.
- **„Czeka na Ciebie”** zbiera prośby ze wszystkich, z nazwą komputera nad każdą. Najpierw wybrany komputer, potem reszta w stałej kolejności.
- **Rozmowa:** nazwa komputera pod tytułem. Gdy woła inny, pasek pokazuje, kto i o co prosi, a prośba otwiera się nad rozmową.
- Sesje, limity i boty zostają osobno. Zmieszane w jednej liście zacierałyby, gdzie co się wykona.

### Wiadomość i zgoda na właściwym komputerze

- Ekran, szkic i połączenie należą do jednego komputera, jak dziś przez `key={epoch}`. Zamknięte połączenie odrzuca prośby (`irohTransport.ts:122`).
- Każda prośba na wspólnej liście niesie identyfikator swojego komputera. Odpowiedź idzie jego połączeniem, nigdy „bieżącym”. Same `slug` i `id` nie wystarczą, bo mogą się powtórzyć na dwóch komputerach.
- Szkice zapisujemy pod komputerem i rozmową, żeby przełączenie ich nie kasowało.
- Desk na komputerze dalej odrzuca odpowiedź na nieaktualną prośbę (`stale`).

### Połączenia, gdy aplikacja jest otwarta

Pełne odświeżanie ma tylko wybrany komputer. Resztę telefon pyta lekko: `overview`, `inbox` i `listPermissions` co 15 s. Zna je też starszy Desk. Prośba z terminala czeka 55 s, więc rzadziej nie warto. Przy sterowaniu ekranem i w rozmowie głosowej lekkie pytania stają.

Potrzebny jest **jeden punkt sieciowy na telefon i wiele połączeń z niego**. Dziś każde `connect` tworzy własny z tym samym kluczem (`apps/mobile/native/desk-iroh/src/lib.rs:369`), a komentarz w `SharedClients.kt:8` opisuje skutek. Osobny klucz na komputer też by działał, ale utrzymywałby kilka łączy z przekaźnikiem.

### Bateria w tle, uczciwie

iPhone nic nie traci: w tle nie ma połączenia, powiadomienia niesie Apple. Koszt dotyczy Androida.

Pomiar z emulatora (`docs/play-store/plan-budowy.md`), blokada uśpienia na dobę **na jeden komputer**: pracuje 0,6 h, bezczynny 0,23 h, wyłączony około 0,5 h. Gdyby dla każdego komputera uruchomić osobną pętlę, najgorszy wynik jest sumą:

| Komputery | Suma na dobę |
| --- | --- |
| jeden pracuje, jeden bezczynny | 0,8 h |
| jeden pracuje, dwa bezczynne, dwa wyłączone | 2,1 h, ponad próg Google 2 h |
| pięć pracuje całą dobę | 3,0 h |

To rachunek, nie pomiar. Dochodzi radio: każdy komputer z pracującym agentem to około 3600 pakietów na godzinę. Dlatego:

- jedna usługa i jeden budzik: bezczynne i wyłączone komputery sprawdzane są razem, w jednym przebudzeniu;
- stałe połączenie tylko z tymi, na których ktoś pracuje;
- komputer milczący od doby telefon sprawdza w tle co 3 godziny oraz przy każdym otwarciu aplikacji;
- limit 10 komputerów.

Przed wydaniem trzeba powtórzyć pomiar z dwoma i pięcioma komputerami oraz zrobić zaległą próbę na prawdziwym telefonie. Jeśli wyjdzie źle, odpowiedzią jest FCM (decyzja właściciela), a nie rzadsze powiadomienia. Zużycia w MB nikt dotąd nie zmierzył.

### Gdy komputer nie odpowiada

- **Wyłączony albo uśpiony:** telefon tego nie rozróżni, więc pisze „Nie odpowiada” i kiedy był ostatnio. Reszta działa.
- **Budzenie:** tylko Mac podaje adres (`phone_host.rs:272`). Przy Windowsie i Linuksie nie ma „Obudź”, dopóki Desk się tego nie nauczy.
- **Wszystkie milczą:** jeden komunikat o internecie w telefonie. To domysł z ciszy, dlatego tekst mówi „Sprawdź”.
- **Starszy Desk:** działa. Brakujące funkcje mówią o nowszym Desku, jak dziś.

### Powiadomienia

| | Android | iPhone |
| --- | --- | --- |
| Skąd wiadomo, który komputer | wie usługa, która je odebrała | serwer rozpoznaje klucz komputera i dopisuje do powiadomienia losowy znacznik nadany przez telefon |
| Nazwa w tytule | dopisuje telefon | dopisuje rozszerzenie powiadomień na iPhonie (nowa część aplikacji) |
| Zastępowanie | rodzaj i komputer | rodzaj i znacznik |
| Starszy Desk | działa | działa przez serwer Deska |

- Treść zostaje ogólna. Nazwa komputera nie idzie do Apple ani na serwer.
- Jedna prośba na tym komputerze: kliknięcie otwiera właśnie ją. Kilka: „Czeka na Ciebie” z jego prośbami na górze. Koniec pracy: powiadomienia tego komputera.
- Desk z własnym kluczem Apple omija serwer (`apns.rs:357`), więc znacznik musi dodać sam. Do tego czasu jego powiadomienia nie mają nazwy i otwierają Start.
- Dzwonić może każdy komputer, rozmowa jest naraz jedna. Odebranie i odrzucenie niosą identyfikator komputera.

## Bezpieczeństwo

- Każdy komputer ma własny kod, własne sześć praw i własne odłączenie. Prawa sprawdza komputer, nie telefon.
- Prośba zawsze podaje komputer: na Starcie, w Sesjach, w rozmowie i w pytaniach hamulca.
- Rozłączenie usuwa tylko wpisy tego komputera: adres, nazwę, szkice, odpowiedzi botów, ntfy, klucz powiadomień i wiszące powiadomienia. Gdy serwer nie odpowiada, telefon ponawia odwołanie klucza, jak dziś.
- Zgubiony telefon trzeba odłączyć na każdym komputerze osobno. Aplikacja ma to napisać przy dodawaniu drugiego.
- **Już sparowani nie parują ponownie.** Klucz telefonu zostaje, a obecny wpis staje się pierwszym na liście. Każdy komputer dostaje osobny wpis, bo pęk kluczy mieści około 2 KB (`desk/memory.ts:20`). Stary wpis zostaje i wskazuje ostatnio wybrany komputer, więc cofnięcie wersji też działa. To samo z kluczem powiadomień i zapisem usługi Androida: najpierw zapis nowego, potem odczyt sprawdzający.

## Etapy

**Stan 29.12.2026:** etapy 1–3 są w kodzie na `wf/telefon/kilka-komputerow`. Rust telefonu skompilowany i przetestowany (8 testów). Kotlin i Swift etapu 3 czekają na kompilację, serwer na wdrożenie. Co zrobić po kolei: [telefon-kilka-komputerow-etap3.md](telefon-kilka-komputerow-etap3.md).

Odstępstwo od planu: szkice przeżywają przełączenie komputera, ale nie zamknięcie aplikacji, tak jak dziś.

| Etap | Co daje | Gdzie | Wielkość |
| --- | --- | --- | --- |
| **1. Podstawa** | lista komputerów z przeniesieniem danych, jeden punkt sieciowy, szkice osobno dla komputera. Nic nowego nie widać | telefon: TypeScript, Rust, Kotlin, Swift | średni |
| **2. Ekrany** | pasek, lista, dodawanie, nazwa, rozłączanie, wspólne „Czeka na Ciebie”, pasek w rozmowie, nazwa przy zgodzie | telefon | średni |
| **3. Powiadomienia i dzwonienie** | Android: jedna usługa dla wielu; serwer: wiele kluczy i znacznik; iPhone: rozszerzenie z nazwą; kliknięcie i dzwonienie z komputerem; pomiar baterii | telefon i serwer | duży |
| **4. Wygoda** | jedno trzymane pytanie zamiast pytań co 15 s, budzenie Windowsa i Linuksa, pożegnanie przy rozłączeniu, znacznik przy własnym kluczu Apple | **nowy Desk** i telefon | mały do średniego |

- **Etapy 1–3 wychodzą razem.** Po samym etapie 2 drugi komputer zabrałby iPhone'owi powiadomienia z pierwszego.
- Serwer wdraża się przed aplikacją. Musi dalej przyjmować jeden klucz od starszych telefonów.
- Limity serwera (30 na minutę, 500 na dobę, `push-server/src/index.js:12`) są na telefon, więc komputery się nimi dzielą. Do sprawdzenia przy pięciu.

## Do sprawdzenia przed budową

1. Jeden punkt sieciowy i dwa komputery naraz: Wi-Fi, sieć komórkowa, przejście między nimi.
2. Aktualizacja z 2.0.22 na telefonie z parą, na Androidzie i iPhonie.
3. Czy rozszerzenie powiadomień iPhone'a odczyta nazwę z zablokowanego telefonu. Dzisiejsze wpisy są dostępne tylko po odblokowaniu.
4. Dwa dzwoniące komputery w tej samej chwili.

## Makieta

Artefakt „Desk na telefonie: kilka komputerów”. Źródło i budowanie: `docs/mockups/telefon-komputery/README.md`. Claude Design nie było dostępne w tej sesji, więc są to prawdziwe ekrany telefonu na zmyślonych danych.
