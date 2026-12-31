# Budowa: wiadomości, wariant „Poświata”

Makieta „Własny UI 5: wiadomości” (`wlasny-ui-5-wiadomosci-dd215a`), przyjęta 29.12.2026. Wygląd do przeniesienia: `messages.css`, bloki „wspólne” i „A · POŚWIATA” (`data-v="a"`). Wariantów B i C nie budujemy.

## Gotowe, gdy

- [ ] Wiadomość właściciela ma dymek ze światłem w prawym dolnym rogu, które stoi.
- [ ] Odpowiedź agenta jest tekstem bez ramki, a kod i tabela stoją w ramkach.
- [ ] Gdy agent pisze, światło w jego kolorze stoi za ostatnim słowem i znika, gdy skończy.
- [ ] Wiadomość dosłana w trakcie pracy ma podpis „dosłane w trakcie”.
- [ ] Cytat w wiadomości właściciela wygląda jak cytat, bez znaku „>”.
- [ ] Kod ma numery wierszy, które się nie kopiują.
- [ ] Kolejka, plik, obrazek, przerwanie i błąd wyglądają jak w makiecie.
- [ ] Działa wszystko z listy „Co musi zostać”.
- [ ] Sprawdzone w ciemnym, jasnym i „Wysokim kontraście”, w rozmowie i w wąskim kafelku Sesji.

## Co zastępuje w kodzie

Ścieżki od `apps/desktop/src`.

| W makiecie | W aplikacji | Co zmienić |
| --- | --- | --- |
| `.m-bub`, `.m-lit` | `.dc-talk .bubble.say` w `styles/rozmowa.css`, znacznik w `components/chat/chat.tpl.html` (gałąź `t.user`) | wygląd; światło jako `::before`, bez nowego znacznika |
| `.m-files` | wiersze `t.files` pod dymkiem, ten sam szablon | plakietka zamiast wiersza `mono muted` |
| `.m-pic` | `.sent-images img` | róg i cień |
| `.m-act` | `.msg-actions`, `CopyButton.tsx` | już zbudowane, zostaje |
| `.m-mid` | nowe pole tury | patrz „Dosłane w trakcie” |
| `.m-txt`, listy, linki, cytat | `components/chat/rich-chat.css` | wygląd, zawsze pod `.dc-talk` |
| `.m-code` | `CodeBlock` w `components/chat/RichMarkdown.tsx`, `.rich-code` | ramka i kolumna numerów |
| `.m-tab` | `table` w `RichMarkdown.tsx` | potrzebna ramka wokół tabeli |
| `.m-tail` | `.rich-markdown` rosnącego tekstu | patrz „Pisze na żywo” |
| `.m-stop`, `.m-err` | „Przerwano” i `.chat-err` w `chat.tpl.html` | wygląd |
| `.m-q` | `components/chat/queue.css` | wygląd, `QueueBar.tsx` bez zmian w działaniu |

## Wartości

Kolory liczą się z ról. Definicje na `.dc-talk .turns` i na `.dc-talk .queue`:

```css
--lum: .72;  /* motywy light, mgla, sakura: .6 */
--c1: oklch(from var(--accent) var(--lum) min(calc(c * 2.5), .17) h);
--c2: oklch(from var(--accent) var(--lum) min(calc(c * 2.5), .17) calc(h + 58));
--c3: oklch(from var(--accent) calc(var(--lum) + .06) min(calc(c * 2.2), .14) calc(h - 52));
--ag: oklch(from var(--glow) var(--lum) min(calc(c * 2.5), .16) h);
--ag2: oklch(from var(--glow) var(--lum) min(calc(c * 2.5), .15) calc(h + 34));
```

`--glow` to kolor agenta tej tury: `--agent-claude`, `--agent-codex`, `--agent-grok`, dla innych `--accent`. Ta sama lista jest w `kit-work.css` przy `.kw-trail[data-agent]`.

| Część | Wartości |
| --- | --- |
| dymek | róg `16px 16px 4px 16px`, wnętrze 12 na 16, szerokość do `min(80%, 36rem)`, tekst 14/22, tło `linear-gradient(180deg, color-mix(in oklab, var(--fg) 6%, var(--elevated)), var(--elevated))`, ramka 1 px `--hairline-strong` |
| cień dymka | ciemny `0 14px 32px -22px` czarny 60%, jasny `-24px` i 28%; w ciemnym jasna kreska u góry `inset 0 1px 0` biała 8% |
| światło dymka | trzy `radial-gradient` jak w `.m-lit`, `opacity` .62, w jasnych motywach .42; pod tekstem, `pointer-events: none` |
| plik | wysokość 32, róg 12, wnętrze 0 12 0 10, ikona 14 w `--c1`, tło `--c1` 9% na `--elevated`, ramka `--c1` 26% na `--hairline` |
| obrazek | róg 16 |
| akapity | odstęp 12, w liście 8 |
| nagłówki | `h1` i `h2` 16/24, dalsze 14/22, wszystkie 600 |
| lista numerowana | kółko 22, cyfra 11/600, tło `--c1` 14% na `--canvas`, ramka `--c1` 34%; tekst zaczyna się 32 px od lewej |
| lista punktowana | znacznik w `--c1` |
| link | kolor `--fg`, podkreślenie 1,5 px w `--c1`, odsunięte o 3 |
| plik w tekście (`.chat-file-link`) | róg 8, wnętrze 0 6, pismo mono 12/20, tło `--c1` 10% na `--elevated`, ramka `--c1` 26% na `--hairline` |
| cytat | kreska 3 px z lewej (góra i dół po 6), wnętrze 6 12 6 16, bez tła; u właściciela `--c1` do `--c2`, w odpowiedzi `--ag` do `--ag2` |
| ramka kodu i tabeli | róg 12, ramka 1 px `--hairline-strong`, tło `linear-gradient(180deg, color-mix(in oklab, var(--fg) 4%, var(--elevated)), var(--elevated) 60px)` |
| nagłówek kodu | wysokość 36, linia `--hairline` pod spodem, nazwa języka 12 `--fg-muted`, kopiowanie zawsze widoczne |
| kod | mono 13/22; kolumna numerów 44 px, do prawej, `--fg-subtle` |
| tabela | wnętrze komórki 8 na 12, nagłówek 12/500 `--fg-muted`, linie tylko między wierszami, cyfry równej szerokości |
| „Przerwano” | pigułka, wysokość 28, wnętrze 0 12 0 8, kwadrat 14, pismo 13, tło `--fg` 7% |
| błąd | róg 12, wnętrze 12, tło `--rose` 9% na `--elevated`, ramka `--rose` 40%, ikona w `--rose`, zdanie 13/20 w `--fg`, treść techniczna mono 11/16 `--fg-muted` |
| kolejka | tło i ramka jak dymek, róg 16; kropka wiersza 10 px pełna w `--c1`; wybrany sposób: tło `--c1` 18%, ramka 40% |

Trzy liczby różnią się od makiety, bo `layoutSpacing.test.ts` ich nie przepuści: odstęp listy 34 → 32, wnętrze pliku 7 → 6, nagłówek 15 → 14 i 16. Pełny róg to `9999px`, nie `99px`. Czerń i biel cienia bierz z `color-mix(in oklab, black 60%, transparent)`, bo test liczy ręczne `rgb()`.

## Stany i skąd się biorą

| Stan | Źródło |
| --- | --- |
| odpowiedź gotowa | `t.running === false` |
| pisze na żywo | `running` w `AnswerParts` i tekst jest ostatnią częścią odpowiedzi |
| dosłana w trakcie | nowe pole, niżej |
| przerwana | `t.interrupted` |
| błąd | `t.error`, `t.errorText`, `t.errorRaw`; błąd całej rozmowy: `chatError` |
| w kolejce | `QueueBar`: `m.mode`, `m.state` (`sent`, `running`, `done`, `failed`), `m.held` |
| obrazek, plik | `t.images`, `t.files` |

**Dosłane w trakcie.** `message_taken` w `lib/chatModel.ts` tworzy zwykłą turę właściciela i nie zostawia śladu. Dodaj do `UserTurn` pole `during?: true`, ustawiaj je tylko tam, a w `chat.logic.ts` podaj do szablonu. Sprawdź, że pole przechodzi zapis i odczyt historii. Stare rozmowy go nie mają i podpisu nie pokazują: nie zgaduj z godzin. Podpis: wysokość 22, wnętrze 0 8, pełny róg, tło `--ag` 16%, ikona 12 w `--ag`, tekst 11 w `--fg`, za godziną. Słowa dopisz też po angielsku.

**Pisze na żywo.** Ogon to jeden `::after` za ostatnim słowem: 10 na 16, róg 4, `margin-left: 2px`, `vertical-align: -3px`, gradient `--ag` do `--ag2`, poświata `0 0 18px 4px` z `--ag` 60%. Oddycha samą `opacity` od 1 do .45, 1,1 s, `var(--m-ease-sway)`, `infinite alternate`. Zaznacz `.rich-markdown` atrybutem `data-live` i powieś ogon na ostatnim akapicie, a gdy na końcu jest lista, na jej ostatnim punkcie. Za kodem i tabelą ogona nie ma. `streaming` w `RichMarkdown` nie wystarczy: jest fałszem przy wyłączonym ruchu, a ogon ma wtedy być i stać. Nowe słowa mają już swoje wejście (`rm-fresh`), nie dodawaj drugiego.

**Cytat właściciela.** `t.text` to zwykły tekst. Podziel go na kawałki: kolejne wiersze zaczynające się od „>” to jeden `blockquote` (13/20), reszta zostaje tekstem. Nie puszczaj wiadomości właściciela przez Markdown: gwiazdki i krzyżyki, które napisał, mają zostać. „Kopiuj” i „Odpowiedz cytatem” biorą nadal całe `t.text`.

**Numery wierszy.** Osobna kolumna obok kodu, `aria-hidden`, `user-select: none`, liczona z liczby wierszy. Nie owijaj wierszy w znaczniki, bo kolorowanie ma znaczniki na kilka wierszy naraz. Kolumna stoi, gdy kod przewija się w bok. Kod bez zamkniętego płotka, czyli w trakcie pisania, też ją ma.

## Co musi zostać

- Kopiuj, Odpowiedz cytatem, Nowa rozmowa stąd (także wyłączona, z powodem w podpowiedzi), godzina, „Pracował …”, model z buźką, zużycie tokenów w sesjach z terminala.
- Słowa przy ostatniej odpowiedzi od 620 px, spokojniejsze ikony przy starszych.
- Wiersz „Pracuje · 12 s” z buźką (`WorkStatusLine`). Ogon go nie zastępuje.
- Nić, plan, pomocnicy, zmienione pliki, karty, obrazki i pytania między akapitami: `AnswerParts` bez zmian.
- Mermaid, podgląd HTML, wzory, zadania z ptaszkiem, „Pokaż obraz” przed pobraniem, nazwy sesji jako linki.
- Wygląd czatu z Opcji: `--chat-fg`, `--chat-font` i `data-match-terminal` (13 px, 1.52).
- W kolejce: sposób, popraw, usuń, wyślij, „Na później”, odpowiedź na boku, błąd wysłania, znikanie w stronę rozmowy.
- Wejścia `is-sent` i `is-new`.

## Pułapki

- **Ramka dymka to `border`, nie cień.** Tury mają `content-visibility: auto`, które obcina wszystko poza turą. Dymek dotyka prawej krawędzi, więc `0 0 0 1px` z makiety zniknie po prawej. To samo dotyczy ramki kodu i tabeli.
- **`RichMarkdown` jest też w raportach botów, notatce sesji i kolejce**, a `.br .rich-markdown` w `report.css` ma własne listy, tabele i cytaty. Style trzymaj pod `.dc-talk .say` i sprawdź raport bota.
- **`.bubble.say` jest też w Botach** (Dot i zespół botów, razem z `is-pending`). Ma wyglądać tak samo; obejrzyj oba ekrany. `.remote-phone .bubble` zostaje bez zmian.
- **`.chat-file-link` ma też nazwa sesji** (`.chat-session-link`), również w wierszach narzędzi, gdzie jest ucinana. Tam plakietki nie dawaj.
- **Przewijanie zna budowę odpowiedzi**: `lib/chatScroll.ts` schodzi po `.say > .rich-markdown`. Nie wstawiaj między nie niczego.
- **Ramka tabeli** to nowy `div` z komponentu `table`. `rich-chat.test.tsx` szuka `<table>` bez atrybutów. Tabela ma dziś `display: block`; w ramce ma wrócić do `table`, a przewija się ramka.
- **Pisanie nie rysuje historii**: niczego nowego nie licz w `renderVals` poza `from` (`typing.test.tsx`). Podział cytatu licz raz na wiadomość.
- **Światła nie ruszaj i nie rozmywaj filtrem.** W długiej rozmowie jest ich kilkadziesiąt. W pętli rusza się tylko jeden ogon na rozmowę.
- **Kontrast**: podpisy na świetle są w `--fg` albo `--fg-muted`, nigdy w `--fg-subtle`. Komentarz w kodzie to dziś `--fg-subtle`, w makiecie `--fg-muted`.
- `prefers-reduced-motion` i ukryte okno: ogon stoi, nie znika.

Po zbudowaniu dopisz do `docs/UI.md` rozdział „Wiadomości” i dodaj je do listy przyjętych elementów ze światłem.
