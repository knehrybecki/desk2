# Serwer powiadomień dla iPhone’ów

Apple przyjmuje powiadomienia tylko podpisane kluczem zespołu, który wydał aplikację. Ten Worker trzyma taki klucz i przekazuje powiadomienia z Desków wszystkich użytkowników. Kto doda w Desku własny klucz, omija ten serwer.

- **Co przez niego idzie:** adres telefonu u Apple, rodzaj zdarzenia i język. Tekst układa serwer (`src/notices.js`), więc treść rozmowy, nazwa projektu ani kod nie mają jak tędy przejść.
- **Kto może wysłać:** telefon rejestruje się sam i nadaje klucz swojemu komputerowi przez sparowane połączenie. Bez tego klucza serwer odmawia. Sparowanie z innym komputerem albo wyłączenie powiadomień unieważnia stary klucz.
- **Limity:** 30 powiadomień na minutę i 500 na dobę na telefon, do tego 60 rejestracji i 120 wysyłek na minutę z jednego adresu sieciowego (w IPv6 z jednej sieci /64).
- **Co zapisuje:** same skróty SHA-256 adresu i kluczy, liczniki i datę ostatniego użycia. Nieużywany telefon znika po 180 dniach.
- **Logi Cloudflare:** włączone, żeby dało się znaleźć błąd. Cloudflare zapisuje w nich przez kilka dni dane zapytań, w tym adresy IP, ale nie ich treść. Wyłącza się je w `wrangler.jsonc` (`observability`).
- **Koszt:** mieści się w darmowym planie Cloudflare. Jedna wysyłka to 1 zapytanie do Workera i 2 do Durable Objects, a dzienny limit to 100 000 każdego rodzaju, czyli około 50 000 powiadomień na dobę.

Połączenie z Apple idzie przez `connect()` i własny mały klient HTTP/2 (`src/http2.js`), bo Cloudflare nie gwarantuje HTTP/2 w `fetch()`.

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
npx wrangler deploy                                                  # poda adres https://desk-push.….workers.dev
node check.mjs https://desk-push.….workers.dev                       # musi napisać „Dobrze”
```

Potem wpisz adres do `packages/protocol/push-server.json` i wydaj Deska oraz aplikację na iPhone’a. Dopóki adres jest pusty, obie aplikacje działają jak wcześniej, czyli potrzebują własnego klucza.

Na koniec próba na prawdziwych iPhone’ach, także u osoby bez własnego klucza: „Wyślij próbne”, potem zakończenie pracy agenta przy zablokowanym ekranie.

**Wymiana klucza:** wgraj nowe `APNS_KEY` i `APNS_KEY_ID`, uruchom `check.mjs`, dopiero potem unieważnij stary klucz w Apple. **Wyłączenie:** `npx wrangler delete`; Desk działa dalej, a „Wyślij próbne” powie, że serwer nie odpowiada. Wyczyść też adres w `push-server.json` i wydaj aplikacje: nowy iPhone czeka z podaniem adresu Deskowi, aż serwer go zarejestruje.
