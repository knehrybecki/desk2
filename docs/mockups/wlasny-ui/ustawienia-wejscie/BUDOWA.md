# Budowa: jedno wejście do ustawień, wariant „Jedne Ustawienia + czyste Ekrany”

Makieta „Własny UI: jedno wejście do ustawień, od Claude” (`wlasny-ui-jedno-wejscie-do-ustawien-od-c-2dacc9`), przyjęta 29.12.2026 (wersja 1, bez uwag). Budujemy polecany wariant „Jedne Ustawienia + czyste Ekrany”. Pełna tabela przenosin 18 obecnych wejść: `TABELA.md` obok. Wspólny lewy pasek z makietą „Własny UI: ikony, które się rozumie, od Claude” (`../ikony`).

## Gotowe, gdy

- [ ] Na samym dole lewego paska stoi jedno główne wejście **„Ustawienia”** (`⌘O`) z podpisem (w oknie poniżej 600 px wysokości albo poniżej 900 px szerokości chowa podpis i pokazuje szybki dymek z `⌘O`).
- [ ] Menu **„Ekrany”** (zastępuje dawne „Więcej”) pokazuje wyłącznie ekrany, których nie ma aktualnie na pasku — żaden przypięty ekran nie pojawia się dwa razy.
- [ ] Przypinanie i odpinanie odbywa się w trybie **„Edytuj pasek”** w menu „Ekrany” (`menuitemcheckbox`).
- [ ] Motyw, Kawa (`⌘K`), Wysuwane okno (`⌘\``), Aktualizacje i Pierwsze kroki znikają z menu „Ekrany” i żyją wyłącznie w **Ustawieniach** (kropka aktualizacji przenosi się na „Ustawienia”). Skróty klawiszowe i zapisane ustawienia użytkowników działają dalej bez zmian.
- [ ] Szybkie czynności aplikacji (**Zablokuj Deska `⌘B`**, **Zakończ Desk**) są oddzielone od ekranów linią i nagłówkiem **„Aplikacja”**.
- [ ] Na każdym ekranie z ustawieniami widoku (Sesje, Rozmowy, Makiety, Przeglądarka) w prawym górnym rogu stoi ten sam przycisk z podpisem (`Widok sesji`, `Widok rozmów`, `Widok makiet`, `Widok przeglądarki`), z linkiem na dole menu do pełnych Ustawień.
- [ ] Nazwa „Opcje” zmienia się na **„Ustawienia”** w pasku, nagłówku, palecie i linkach kontekstowych.
- [ ] Wyszukiwarka w Ustawieniach szuka konkretnych ustawień w 4 grupach (`Wygląd i język`, `Praca i agenci`, `Spokój i zasilanie`, `Aplikacja`) i skacze do wybranego wiersza.
- [ ] Sprawdzone: 12 motywów, okno 800 × 500, klawiatura i Escape, ograniczony ruch.

## Co zmienić w kodzie

Ścieżki od `apps/desktop/src`.

| Obszar | Pliki | Zmiana |
| --- | --- | --- |
| Lewy pasek i menu „Ekrany” | `components/Rail.tsx`, `lib/rail.ts`, `components/icons.tsx` | Jedno wejście „Ustawienia” na dole (szer. paska 76 px z podpisami, 56 px w ciasnym oknie); usunąć z menu Motyw, Kawę, Wysuwane okno, Aktualizacje, Zużycie oraz osobne kółko Pierwszych kroków; filtrować listę do nieprzypiętych ekranów; dodać tryb „Edytuj pasek”; oddzielić „Aplikacja” (Zablokuj, Zakończ) |
| Przycisk widoku na ekranach | `routes/dc/sessions.tpl.html`, `routes/dc/rozmowa.tpl.html`, `routes/artifacts/MockupsView.tsx`, `routes/browser.tsx` | Zamienić ikonę koła zębatego na przycisk `.btn-quiet` z ikoną suwaków i podpisem („Widok sesji”, „Widok rozmów”, „Widok makiet”, „Widok przeglądarki”) oraz linkiem „Wszystkie ustawienia … →” na dole menu |
| Ekran Ustawień | `routes/settings.tsx`, `lib/optionTabs.ts`, `i18n/pl.ts`, `i18n/en.ts` | Zmienić „Opcje” → „Ustawienia”; zgrupować sekcje w 4 grupy; rozszerzyć wyszukiwarkę o listę pasujących wierszy ustawień z nazwą grupy i skokiem do sekcji |
| Linki kontekstowe | `components/notices/NoticeBox.tsx`, `components/CpuPanel.tsx`, `routes/startFunctions.tsx`, `components/chat/ToolsOffBar.tsx`, `routes/remoteNative.tsx`, `routes/whatsNew.tsx`, `components/SmoothSettings.tsx` | Ujednolicić opisy („Ustawienia powiadomień →”, „Ustawienia temperatury →”, „Wszystkie ustawienia →”) |

## Wartości

| Część | Wartości |
| --- | --- |
| lewy pasek | 76 px z podpisami (w niskim/wąskim oknie 56 px bez podpisów + szybki dymek), przycisk min-height 46 px, ikona 16–17 px, podpis 11/13 i 500, róg 10 px |
| menu „Ekrany” | Tafla 256 px, otwierane od dołu (`--from: 0 100%`), na dole sekcja „Aplikacja” po separatorze |
| przycisk widoku | Tafla cichy (`.btn-quiet`), ikona suwaków 14 px + nazwa ekranu, zawsze w prawym górnym rogu paska; menu 256 px (`--from: 100% 0`) z linkiem do Ustawień na dole |
| ekran Ustawień | pasek lewy 236 px (w 800 × 500: 196 px), pole szukania 32 px, 4 grupy, wyniki wyszukiwania jako karty 12 × 14 px z nawiasem grupy |

## Pułapki

- **Nie usuwaj skrótów klawiszowych.** `⌘O`, `⌘K` (Kawa), `⌘\`` (Dropdown), `⌘B` (Blokada) i `⌘P` (Paleta) muszą działać dokładnie jak dziś.
- **Nie duplikuj przypiętych ekranów.** Jeśli ekran jest przypięty, nie pokazuje się w zwykłym widoku menu „Ekrany” — dopiero po kliknięciu „Edytuj pasek”.
- **Kropka aktualizacji.** Ponieważ „Aktualizacje” znikają z menu „Ekrany”, niebieska kropka dostępnej wersji przechodzi na przycisk „Ustawienia”.
