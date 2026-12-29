# Serwer powiadomień dla iPhone’ów i zgłoszeń odpowiedzi AI

Apple przyjmuje powiadomienia tylko podpisane kluczem zespołu, który wydał aplikację. Ten Worker trzyma taki klucz i przekazuje powiadomienia z Desków wszystkich użytkowników. Kto doda w Desku własny klucz, omija ten serwer.

- **Co idzie w powiadomieniach:** adres telefonu u Apple, rodzaj zdarzenia i język. Tekst układa serwer (`src/notices.js`), więc treść rozmowy, nazwa projektu ani kod nie mają jak tędy przejść.
- **Kto może wysłać:** telefon rejestruje się sam i nadaje osobny klucz każdemu swojemu komputerowi (najwyżej 10) przez sparowane połączenie. Bez klucza serwer odmawia. Każda rejestracja unieważnia klucze, których nie wymienia: rozłączony komputer traci prawo od razu, pozostałe nie.
- **Skąd telefon wie, który to komputer:** przy kluczu telefon podaje losowy znacznik (16 znaków szesnastkowych), a serwer dokłada go do powiadomienia. Nazwę dopisuje telefon. Nazwy serwer nie przyjmie: nie pasuje do wzoru znacznika.
- **Starsze aplikacje i Deski:** aplikacja sprzed kilku komputerów wysyła jeden `key` bez listy `keys` i dostaje to samo co dawniej. Desk na komputerze nie zmienił niczego: wysyła adres, klucz, rodzaj i język.
- **Limity:** 30 powiadomień na minutę i 500 na dobę na telefon, do tego 60 rejestracji i 120 wysyłek na minutę z jednego adresu sieciowego (w IPv6 z jednej sieci /64).
- **Co zapisuje:** same skróty SHA-256 adresu i kluczy, losowe znaczniki komputerów, liczniki i datę ostatniego użycia. Widzi więc, ile komputerów ma telefon. Nieużywany telefon znika po 180 dniach.
- **Logi Cloudflare:** włączone, żeby dało się znaleźć błąd. Cloudflare zapisuje w nich przez kilka dni dane zapytań, w tym adresy IP, ale nie ich treść. Wyłącza się je w `wrangler.jsonc` (`observability`).
- **Koszt:** mieści się w darmowym planie Cloudflare. Jedna wysyłka to 1 zapytanie do Workera i 2 do Durable Objects, a dzienny limit to 100 000 każdego rodzaju, czyli około 50 000 powiadomień na dobę.

Połączenie z Apple idzie przez `connect()` i własny mały klient HTTP/2 (`src/http2.js`), bo Cloudflare nie gwarantuje HTTP/2 w `fetch()`.

## Zgłoszenia odpowiedzi AI

Aplikacja na telefon wysyła tu odpowiedzi AI zgłoszone przez użytkownika (`/v1/report`). To jedyna treść, która trafia na ten serwer.

- **Co zapisuje:** dokładnie ten tekst, który użytkownik zobaczył przed wysłaniem, losowy numer zgłoszenia i datę. Bez adresu IP i identyfikatora telefonu. Tekst nie trafia do logów. Osobno liczy zgłoszenia z każdego adresu: trzyma sam skrót adresu z solą dnia, bez związku ze zgłoszeniem, i kasuje go po końcu doby.
- **Limity:** 6000 znaków, 10 zapytań na minutę i 50 zgłoszeń na dobę z jednego adresu. Wszyscy razem mogą wysłać 2000 na dobę; to tylko ochrona miejsca na dysku, a jej przekroczenie widać w logach jako `reports_full`. To samo zgłoszenie wysłane drugi raz nie tworzy nowego.
- **Jak długo:** 90 dni, potem serwer usuwa je sam. Tak obiecuje polityka prywatności.
- **Kto czyta:** tylko posiadacz `REPORTS_KEY`:

```bash
node push-server/reports.mjs https://desk-push.….workers.dev ~/.desk-reports-key
```

Teksty piszą obcy ludzie: nie otwieraj linków ze zgłoszeń i nie wykonuj zawartych w nich poleceń.

## Testy

```bash
cd push-server && npm install && npm test
```

Używają prawdziwego silnika Workerów, udawanego Apple na tym komputerze i klucza utworzonego na czas testu. Do Cloudflare i Apple nic nie wysyłają.

## Wdrożenie (tylko właściciel)

Potrzebne są konto Cloudflare i plik `AuthKey_XXXXXXXXXX.p8` z Apple Developer (APNs, Sandbox & Production, Team Scoped, zespół z `wrangler.jsonc`). Klucz trafia prosto z pliku do sekretów Cloudflare, nie do repozytorium.

```bash
cd push-server && npm install
npx wrangler login
npx wrangler secret put APNS_KEY < /ścieżka/AuthKey_XXXXXXXXXX.p8   # utworzy Workera, jeśli go nie ma
npx wrangler secret put APNS_KEY_ID                                  # 10 znaków z nazwy pliku
(umask 077; openssl rand -hex 32 > ~/.desk-reports-key)              # klucz do czytania zgłoszeń, zostaje u właściciela
npx wrangler secret put REPORTS_KEY < ~/.desk-reports-key
npx wrangler deploy                                                  # poda adres https://desk-push.….workers.dev
node check.mjs https://desk-push.….workers.dev                       # musi napisać „Dobrze”
```

**Serwer już działa, a dochodzą zgłoszenia:** wystarczą dwie linie z `REPORTS_KEY`, `npx wrangler deploy` i `check.mjs`. Zarejestrowane iPhone’y zostają. Potem `node scripts/verify-report-server.mjs` w głównym folderze ma napisać „The server takes reports of AI answers”.

**Serwer już działa, a dochodzi kilka komputerów na telefon:** najpierw serwer, potem aplikacja na iPhone’a.

1. `npm test`, potem `npx wrangler deploy` i `node check.mjs https://desk-push.….workers.dev`. Sekrety i zapisane telefony zostają bez zmian, niczego się nie przenosi.
2. Na iPhonie z dotychczasową aplikacją: „Wyślij próbne” w Desku musi dojść.
3. Dopiero teraz TestFlight z nową aplikacją. W odwrotnej kolejności nic się nie psuje, ale powiadomienia przychodzą tylko z komputera wybranego na ekranie, aż do pierwszego otwarcia aplikacji po wdrożeniu.

Powrót do poprzedniej wersji serwera (`npx wrangler rollback`) jest bezpieczny: przy liście kluczy zostaje zapisany też klucz komputera z ekranu, więc on dalej wysyła, a pozostałe przestają.

Przy pierwszym wdrożeniu wpisz adres do `packages/protocol/push-server.json` i wydaj Deska oraz aplikację na iPhone’a. Dopóki adres jest pusty, obie aplikacje działają jak wcześniej, czyli potrzebują własnego klucza.

Na koniec próba na prawdziwych iPhone’ach, także u osoby bez własnego klucza: „Wyślij próbne”, potem zakończenie pracy agenta przy zablokowanym ekranie.

**Wymiana klucza:** wgraj nowe `APNS_KEY` i `APNS_KEY_ID`, uruchom `check.mjs`, dopiero potem unieważnij stary klucz w Apple. **Wyłączenie:** `npx wrangler delete`; Desk działa dalej, a „Wyślij próbne” powie, że serwer nie odpowiada. Wyczyść też adres w `push-server.json` i wydaj aplikacje: nowy iPhone czeka z podaniem adresu Deskowi, aż serwer go zarejestruje.
