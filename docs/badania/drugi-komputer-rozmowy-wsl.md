# Rozmowy na drugim komputerze i projekty w WSL

31.12.2026. Zgłoszenie właściciela: Rozmowy nie działają na drugim komputerze (Windows), „pisze, że nie obsługuje i trzeba na Maca się przełączyć”. Kod: `10a07d79` (2.0.26). Kodu nie zmieniano.

Próba na dwóch klonach maszyn OSMates, z wydanymi paczkami z GitHuba: Mac (macOS 27.3.1) klika, Windows 11 na ARM pracuje. Połączenie przez publiczny przekaźnik, 240–1100 ms. Agentem był udawany `claude`, żadnego konta nie użyto. Klony usunięto.

Ścieżki bez folderu są w `apps/desktop/src-tauri/src`.

## Rozmowy: 2.0.26 na obu komputerach DZIAŁA

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Mac 2.0.26, Windows 2.0.23 | Objaw ze zgłoszenia | „Zaktualizuj Deska na DESK-WINDOWS. Rozmowy z tego komputera wymagają nowszej wersji”, przycisk „Rozmawiaj na tym Macu” |
| Aktualizacja samego Windowsa do 2.0.26 | DZIAŁA | Rozmowy otworzyły się same w niecałą minutę od startu Deska na Windowsie. Bez parowania, bez restartu i bez kliknięcia na Macu |
| Wiadomość w istniejącej rozmowie | DZIAŁA | Odpowiedź na Macu, wiadomość w dzienniku agenta na Windowsie |
| Nowa rozmowa | DZIAŁA | Powstała na Windowsie, odpowiedź przyszła |

Przyczyna: Rozmowy na drugim komputerze są od 2.0.24 (`cc23c9eb`). Potrzebują tej wersji **na obu** komputerach.

- Starszy jest drugi komputer: „Zaktualizuj Deska na …”.
- Starszy (2.0.21–2.0.23) jest ten, przy którym się siedzi: „Rozmowy: jeszcze nie z …”. To z kodu, nie klikane.

Których wersji używał właściciel, nie wiadomo. Na Macu, na którym powstała ta notatka, jest 2.0.26, ale żaden drugi komputer nie jest na nim zapamiętany.

Umiejętność `talks` nie zostaje stara: Mac pyta o nią przy każdym połączeniu (`apps/desktop/src/peer/peerLink.ts:122`) i nie trzyma jej na dysku. Lista umiejętności jest jedna dla wszystkich systemów (`peer/mod.rs:22`), więc na Linuksie jest taka sama. Linuksa nie uruchamiano.

Uwaga do używania: od 2.0.24 Rozmowy mają własny wybór komputera i po starcie zawsze pokazują ten komputer, także gdy Sesje są na drugim. Drugi komputer wybiera się nad listą rozmów.

## Ekrany, które dalej mówią „jeszcze nie z …”

Start, Makiety, Boty, Pliki, Przeglądarka, Workflow, Przegląd, Automatyzacje, Skille, Konta i limity, Serwery, Docker (`apps/desktop/src/peer/PeerParts.tsx:31` i `:184`). Na żywo sprawdzono Boty, reszta z kodu.

Zawsze dotyczą komputera, przy którym się siedzi: Ustawienia, Zdalnie i telefon, Głos i gesty, Co nowego, Pierwsze kroki.

## WSL: co dzieje się dziś

Desk nie ma obsługi WSL. Agenta uruchamia zawsze jako program Windowsa (`chat.rs:2734`, `agents.rs:550`). Sprawdzono z WSL 1, bo WSL 2 nie rusza w tej maszynie (brak zagnieżdżonej wirtualizacji). Desk stał na Windowsie, projekt w `\\wsl.localhost\Ubuntu\home\kamil\sklep` był dopisany do folderów w pliku ustawień.

| Układ | Wynik |
| --- | --- |
| `claude` w Windowsie, projekt w WSL | Nowa sesja z Maca i odpowiedź działają. Agent jest jednak programem Windowsa: poleceń nie wykonuje w Linuksie |
| `claude` tylko w WSL | Nie działa. W rozmowie stoi samo „claude not found”, po angielsku i bez rady |
| Start Deska, gdy `claude` jest tylko w WSL | Desk uruchamia instalator Claude dla Windowsa w ukrytym terminalu każdej wznawianej sesji, u nas dziewięć naraz (`agents.rs:322`) |
| Git z Windowsa na takim projekcie | Odmowa: „detected dubious ownership” |

Z kodu, nie sprawdzano:

- Projekty z WSL nie pojawiają się same, bo Desk szuka tylko w katalogu domowym Windowsa (`discovery.rs:234`).
- Panel plików odrzuca ścieżki sieciowe, także `\\wsl.localhost` (`preview.rs:134`).
- `claude` z npm to plik `.cmd`, a `cmd.exe` nie umie pracować w folderze `\\…`. Taka sesja może ruszyć w złym folderze.

Desk zainstalowany w samym WSL to zwykły Desk na Linuksa. Tego układu nie uruchamiano.

## WSL: co byłoby potrzebne

1. **Mała poprawka, warta zrobienia osobno:** zamiast „claude not found” powiedzieć po polsku i angielsku, czego brakuje i gdzie to zainstalować. Nie uruchamiać instalatora w ukrytych terminalach przy wznawianiu.
2. Szukanie agentów w dystrybucjach i uruchamianie ich przez `wsl.exe -d <dystrybucja> --cd <folder> --exec …`, z osobnymi argumentami i sprawdzoną nazwą dystrybucji.
3. Tłumaczenie ścieżek w obie strony: folder, załączniki, pliki `--settings` i `--mcp-config`, zmiany pokazywane w czacie.
4. Hamulec: dziś działa jako program Windowsa i nie rozumie ścieżek Linuksa (`brake/target.rs`). Bez tego agent w WSL nie może ruszyć.
5. Narzędzia Deska dla agenta są pod `127.0.0.1` Windowsa. WSL 2 w zwykłym trybie sieci zwykle tam nie sięga; do sprawdzenia na prawdziwym WSL 2.
6. Historia rozmów, konta, limity i zatrzymywanie procesów po stronie Linuksa.

Punkty 2–4 muszą wejść razem. To osobne zadanie, nie poprawka.
