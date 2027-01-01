# Kontrakt BLE: Garmin „Powiedz do Deska” ↔ `apps/mobile` (v1)

Ten dokument opisuje 1:1 format wiadomości przesyłanych przez `Toybox.Communications.transmit()` / `registerForPhoneAppMessages()` (po stronie zegarka w `source/BleProtocol.mc`) oraz Connect IQ Mobile SDK (przyszły moduł `apps/mobile/modules/desk-garmin`).

## Zasady ogólne

1. **Klucze słownika są wyłącznie napisami (`String`), nigdy symbolami Monkey C** — dzięki temu iOS (`NSDictionary`) i Android (`Map<String, Object>`) odbierają identyczne słowniki JSON-podobne bez utraty nazw pól.
2. **Dane binarne audio idą w polu `"b"` jako natywny `ByteArray`** (Connect IQ API 6.0.0+), bez kodowania Base64 (oszczędność 33% pasma BLE i RAM zegarka).
3. **Rozmiar paczki binarnej:** `448 B` (`BleProtocol.CHUNK_BYTES`, bezpieczne okno `384–512 B`).
4. **Sterowanie przepływem (flow control):** zegarek trzyma w locie maksymalnie **1 paczkę** wymagającą potwierdzenia (`b`, `d`, `e`), czeka na `ConnectionListener.onComplete()` ORAZ odpowiedź `"k"` (ACK) z telefonu. Brak potwierdzenia w ciągu `3500 ms` (`4000 ms` dla `"b"`) powoduje do `3` ponowień (`MAX_RETRIES = 3`).
5. **Bezpieczeństwo zgód:** protokół **celowo nie posiada** typu wiadomości zezwalającego ani odrzucającego prośbę o zgodę (`ConsentCard`). Zegarek może jedynie wyświetlić informację `"ap": 1` („Otwórz w telefonie”).
6. **Kierowanie do Rozmów głosowych:** każda sesja otwierana z zegarka wysyła `"dst": "voice"`, aby Desk na komputerze zapisywał polecenie wyłącznie w **Rozmowach głosowych** (`voice: true`), zgodnie z `docs/UI.md`.

---

## 1. Zegarek → Telefon

### `hi` — Powitanie i prośba o listę komputerów
Wysyłane przy uruchomieniu aplikacji (`onStart`) oraz przy ponowieniu po błędzie. Nie wymaga osobnego ACK — telefon odpowiada pakietem `st`.

```json
{
  "t": "hi",
  "v": 1,
  "cap": ["opus"],
  "src": "garmin"
}
```
- `v`: wersja protokołu (`1`).
- `cap`: wykryte w runtime kodeki obsługiwane przez zegarek (`["opus"]` lub `["adpcm"]`).
- `src`: stałe `"garmin"`.

### `b` — Rozpoczęcie sesji dyktowania *(wymaga ACK `k` z `i: -1`)*
```json
{
  "t": "b",
  "s": "g1",
  "c": "a1b2c3d4",
  "f": "opus",
  "sr": 16000,
  "dst": "voice"
}
```
- `s`: identyfikator sesji nadany przez zegarek (`"g1"`, `"g2"`, …).
- `c`: krótki identyfikator wybranego komputera (pierwsze 8 znaków `node` z `st`) lub `""` (telefon używa aktualnie wybranego komputera `at`).
- `f`: format strumienia w paczkach `d`:
  - `"opus"` — surowe bajty kontenera Ogg/Opus prosto z `Toybox.Audio.Capture`,
  - `"adpcm"` — samowystarczalne ramki 4-bitowego IMA ADPCM (nagłówek `[predictor: i16 LE][step_index: u8][odd_flag: u8][nibble...]`), zgodne 1:1 z `apps/desktop/src-tauri/src/remote_audio.rs`.
- `sr`: częstotliwość próbkowania (`16000` lub `8000` Hz).
- `dst`: zawsze `"voice"`.

### `d` — Paczka danych audio *(wymaga ACK `k` z `i: <seq>`)*
```json
{
  "t": "d",
  "s": "g1",
  "i": 0,
  "b": "<ByteArray, <= 448 B>"
}
```
- `i`: rosnący numer paczki od `0`. Przy ponowieniu zegarek wysyła ten sam numer `i` — telefon musi traktować powtórzony numer idempotentnie (nadpisać/zignorować duplikat i odesłać `k` z tym samym `i`).

### `e` — Koniec nagrania *(wymaga ACK `k` z `i: <n>`)*
```json
{
  "t": "e",
  "s": "g1",
  "n": 24,
  "ms": 6800
}
```
- `n`: łączna liczba wysłanych paczek `d` (`0..n-1`).
- `ms`: czas trwania nagrania w milisekundach (maks. `20000`).

### `x` — Anulowanie sesji *(bez ACK)*
```json
{
  "t": "x",
  "s": "g1"
}
```
Telefon natychmiast przerywa buforowanie audio / STT dla sesji `s` i nie wysyła polecenia do komputera.

---

## 2. Telefon → Zegarek

### `st` — Migawka listy komputerów (maks. 10 pozycji, < 450 B)
Wysyłana w odpowiedzi na `hi` oraz przy zmianie listy lub stanu komputerów w aplikacji mobilnej.

```json
{
  "t": "st",
  "a": 0,
  "p": [
    ["a1b2c3d4", "Mac Studio Biuro", 1, 0, "Połączony · gotowy"],
    ["e5f60718", "ThinkPad Dom", 1, 2, "Połączony · 2 pracują"],
    ["99aa11bb", "Serwer WSL", 0, 0, "Nie odpowiada · wczoraj"]
  ]
}
```
- `a`: indeks aktywnego komputera w telefonie (`0..p.length-1`).
- `p[k]`: tablica `[shortId, nazwa, online(0|1), workingCount, opcjonalnyOpis]`.
  - Nazwę warto przyciąć po stronie telefonu do ≤ 20 znaków, a opis do ≤ 24 znaków.

### `k` — Potwierdzenie odbioru paczki (ACK)
```json
{
  "t": "k",
  "s": "g1",
  "i": 0
}
```
- Dla ramki `b`: telefon odsyła `"i": -1`.
- Dla ramki `d`: telefon odsyła `"i": <odebrany numer paczki>`.
- Dla ramki `e`: telefon odsyła `"i": <n>` (lub dowolny numer potwierdzający zakończenie transferu).

### `pr` — Postęp przetwarzania po zakończeniu BLE
```json
{
  "t": "pr",
  "s": "g1",
  "ph": "agent",
  "tx": "Sprawdź, czy przeszły testy"
}
```
- `ph`: `"stt"` (rozpoznawanie mowy) albo `"agent"` (komputer przetwarza polecenie).
- `tx`: opcjonalny podgląd rozpoznanego polecenia (≤ 60 znaków), resetuje też timer oczekiwania na zegarku (`45 s`).

### `ok` — Krótka odpowiedź agenta
```json
{
  "t": "ok",
  "s": "g1",
  "ag": "Claude",
  "cl": "claude",
  "hd": "Sprawdź, czy przeszły testy w sklepie.",
  "tx": "Wszystkie 42 testy przeszły bez błędów. Gałąź gotowa do scalenia.",
  "tr": 0,
  "ap": 0
}
```
- `ag`: nazwa agenta wyświetlana u góry tarczy.
- `cl`: kod koloru marki Deska (`"claude"`, `"gemini"`, `"antigravity"`, `"codex"`, `"grok"`, `"cursor"`, `"mistral"`, `"amp"`, `"desk"`).
- `hd`: rozpoznane słowa użytkownika (opcjonalnie, przycinane na zegarku do 1 linii).
- `tx`: zwięzła odpowiedź agenta (**zalecane ≤ 220 B UTF-8**, 3–5 linii na tarczy).
- `tr`: `1`, jeśli odpowiedź została skrócona na potrzeby zegarka (wyświetla przypis „Pełna odpowiedź w telefonie”).
- `ap`: `1`, jeśli agent zatrzymał się na prośbie o zgodę (`ConsentCard`) — zegarek przełącza kartę na bursztynową Latarnię z informacją „Otwórz w telefonie — bez zgody z zegarka” i nie pokazuje przycisku zezwolenia.

### `er` — Błąd sesji
```json
{
  "t": "er",
  "s": "g1",
  "cd": "IROH_UNREACHABLE",
  "tx": "Wybrany komputer jest uśpiony."
}
```
Zarezerwowane kody `cd`:
- `BLE_NO_PHONE` — brak połączenia Bluetooth z telefonem (wykrywane też lokalnie na zegarku),
- `IOS_APP_SUSPENDED` — BT działa, ale aplikacja Desk na iOS nie odpowiada na otwarcie sesji `b`,
- `IROH_UNREACHABLE` — wybrany komputer jest offline / nieosiągalny (pozwala na zegarku od razu otworzyć „Komputery”),
- `PC_LOCKED` — komputer jest zablokowany,
- `STT_EMPTY` — nie rozpoznano mowy w nagraniu,
- `MIC_BACKGROUNDED`, `MIC_UNSUPPORTED_FORMAT`, `MIC_INIT_FAILED`, `BLE_ACK_TIMEOUT`, `AGENT_TIMEOUT` — kody lokalne zegarka.
