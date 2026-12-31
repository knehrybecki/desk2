# Budowa: przyciski, menu i okna, wariant „Tafla”

Makieta „Własny UI 7: przyciski, menu i okna, od Claude” (`wlasny-ui-7-przyciski-menu-i-okna-od-cla-b57593`), przyjęta 29.12.2026 (wersja 2). Budujemy polecany wariant „Tafla”. Wygląd: `parts.css`, blok wspólny i `data-look="a"`.

## Gotowe, gdy

- [ ] Wygląd zmienia się w jednym miejscu, w `styles/kit-coss.css`, a ekrany nie dostają własnych wyjątków.
- [ ] Pięć rodzajów przycisków ma wszystkie siedem stanów z makiety.
- [ ] Menu, prawy przycisk, wybór z listy, okna, paleta i podpowiedź są z tej samej tafli.
- [ ] Okno usuwania ma czerwone światło, listę skutków i pełny czerwony przycisk.
- [ ] Przycisk w trakcie pracy mówi, co robi, i nie da się go kliknąć drugi raz.
- [ ] Klawiatura, Escape i czytnik ekranu działają jak dziś.
- [ ] Sprawdzone: 12 motywów, okno 800 × 500, angielski, ograniczony ruch.

## Co zastępuje w kodzie

Ścieżki od `apps/desktop/src`.

| W makiecie | W aplikacji |
| --- | --- |
| `.k-b` main, plain, quiet, icon, bad | `.btn-primary`, `.btn-ghost` i `.sbtn`, nowa `.btn-quiet`, `.icon-btn`, `.btn-ghost` z `.t-rose` albo `.danger`; warianty w `components/ui/button.tsx` |
| `.k-seg`, `.k-tabs`, `.k-chip`, `.k-sw` | `.seg`, `.tabs`, `components/ui/chip.tsx`, `.switch` |
| `.k-chk` | `label.check` z `input type="checkbox"` |
| `.k-in`, `.k-pick` | `.field`, `select.field`, `.opt-select-pill`, `.opt-combo` |
| `.k-menu`, `.k-it` | `.menu` i jego przyciski, `.se-ctx-menu`, `.se-ctx-item` |
| `.k-dlg` | `.dialog` w `components/ui/dialog.tsx`, `.se-ctx-dialog`, `.se-helper-dialog` |
| `.k-pal` | `.palette` w `components/Palette.tsx` |
| `.k-tip` | `.kit-tip` w `components/kit/Tooltips.tsx` |

## Wartości

`--c1` i `--c2` liczą się z `--accent` tak jak w `composer.css`; `--rs` to `oklch(from var(--rose) var(--lum) .17 h)`. `--lum` to .72, w jasnych motywach .66. `--hi`, jasna kreska u góry, to biel 10%, w jasnych pełna biel.

| Część | Wartości |
| --- | --- |
| tafla (menu, okno, paleta, podpowiedź) | tło od `--fg` 7% na `--elevated` do `--elevated`; ramka 1 px `--hairline-strong`; kreska `--hi`; cień `0 20px 44px -18px` czarny 70%. W jasnych motywach samo `--elevated` i cień 34% |
| przycisk | wysokość 28, wnętrze 0 12, róg 8, pismo 12/16 i 500, ikona 14, odstęp 6 |
| główny | `--cta-bg` do 88% z `--cta-fg`; po najechaniu światło `0 5px 18px -3px` z `--c1` 80% |
| zwykły | `--fg` 13% do 7% na `--elevated`, po najechaniu 19% do 12% |
| cichy i ikona | bez tła, po najechaniu `--fg` 10% |
| usuwanie | czerwone słowo na zwykłej tafli; pełny czerwony tylko w oknie, które pyta o usunięcie |
| wciśnięty | `scale: .97` i cień do środka |
| wybrane z kilku | jaśniejsza tafla na ciemniejszym rowku |
| znacznik wybrany | `--c1` 20%, ramka 60% |
| pole | wysokość 32, tło `--fg` 4% na `--canvas`; przy pisaniu ramka `--focus-ring`, obwódka 3 px i światło od dołu |
| pozycja menu | wysokość 30, wnętrze 0 8, róg 8; wskazana ma `--fg` 9% i światło `--c1` 30% od lewej |
| pozycja usuwająca | wskazana: `--rose` 8%, światło 26%, słowo `--rose` 72% na `--fg` (sam `--rose` ma tu 4,1 : 1) |
| okno | róg 16, szerokość 480, pytania 420, wnętrze 20, lampa u góry 120 px, znak 36 z rogiem 12, stopka 12 na 20 z linią |
| podpowiedź | wnętrze 4 na 8, róg 8, najwyżej 260 szerokości, skrót po prawej |

Wartości spoza skali (13, 14 i 34 px) zamień na najbliższą z `docs/LAYOUT.md`: test `layoutSpacing.test.ts` ich nie przepuści.

## Stany i skąd się biorą

| Stan | Źródło |
| --- | --- |
| trwa | `disabled` i nowy atrybut `data-busy`; słowo podaje ekran, na przykład z `busy` w `NewProjectDialog` |
| zrobione | jak w `CopyButton`: 1,6 s, stan trzyma sam przycisk |
| wybrane | `aria-pressed`, `aria-selected`, `aria-checked`, bez nowych klas |
| błąd pola | `aria-invalid` i zdanie z `role="alert"` pod polem |
| rodzaj okna | nowa właściwość `tone` (`plain`, `bad`) i `icon` w `Dialog`; bez nich okno nie ma znaku |

## Co musi zostać

- Kolejność przycisków i słowa. Zgoda to nadal Zezwól, Zawsze, Odrzuć i ma własną kartę „Latarnia”.
- Kierunek, z którego wychodzi menu (`--from`), i drugi poziom po lewej, gdy brakuje miejsca.
- Paleta pojawia się bez ruchu.
- `.switch::before`, czyli większe pole kliknięcia.
- Podpowiedzi biorą słowa z `title` i niczego nie zabierają czytnikowi.
- Natywny `select` zostaje natywny. Lista z szukaniem dotyczy tylko miejsc, które już dziś mają własną listę.

## Pułapki

- `.btn-ghost` jest w ponad stu miejscach i dziś znaczy też „Anuluj”. Cichy wygląd dostaje tylko nowa klasa, dopisana przy „Anuluj” w oknach. Nie zmieniaj całego `.btn-ghost`.
- **Bursztyn jest tylko dla czekania na właściciela.** Zwykłe okno nie dostaje bursztynowej lampy, nawet gdy ostrzega.
- `.dialog` ma `overflow: auto`. Lampa ma stać u góry okna, a nie przewijać się z treścią.
- Skala wciśnięcia nie dotyczy szerokich wierszy (`--press: 1`).
- Pełny czerwony przycisk ma w ciemnych motywach ciemne słowo, w jasnych białe.
- `themeContrast.test.ts` nie widzi gradientów. Wskazane pozycje menu sprawdź na zrzutach.
- Test liczy ręczne kolory (`rgb()`), więc biel i czerń bierz przez `color-mix`.
