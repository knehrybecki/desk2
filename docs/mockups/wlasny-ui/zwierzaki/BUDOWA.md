# Budowa: postacie botów-zwierząt, wariant „Zwierzaki”

Makieta „Własny UI: postacie botów-zwierząt, od Claude”. **ANULOWANA przez właściciela 29.12.2026: nie buduj.** Rysunki: `pets.mjs`, kolory i stany: `pets.css`.

## Gotowe, gdy

- [ ] Bóbr, żubr, wiewiórka, sowa i bocian mają własny wygląd wszędzie, gdzie jest twarz bota.
- [ ] Zwierzę można poznać w 20 px i w każdym z dziesięciu stanów.
- [ ] Zwykłe boty i agenci wyglądają bez zmian.
- [ ] Telefon pokazuje te same zwierzęta.
- [ ] Sprawdzone w ciemnym i jasnym, w liście, w rozmowie, przy wyborze postaci i w dzwonieniu.

## Dlaczego dziś są podobne

`ALIAS_MAP` w `packages/protocol/src/avatar.ts` zna tylko sowę i robi z niej `bot-blob-violet`. Bobra, żubra, wiewiórki i bociana nie zna wcale, więc `resolveAvatarSpec` losuje im zwykły kształt z nazwy. Rysunki `.av--bot-pet-*` w `styles/desk-proto.css` są zasłonięte przez `.desk-av` i po tej zmianie są do usunięcia, jeśli nic innego ich nie używa.

## Co zmienić

| Gdzie | Co |
| --- | --- |
| `packages/protocol/src/avatar.ts` | pięć własnych wpisów z kolorem i kształtem, zamiast aliasu i losowania |
| `apps/desktop/src/components/AgentAvatar.tsx` | dwie warstwy SVG: `bk` w `.desk-av__body` przed `.desk-av__turn`, `fr` w `.desk-av__face` przed oczami |
| `apps/desktop/src/styles/avatars.css` | kolory warstw, jasność bryły, oczy sowy, węższy ruch oczu |
| `apps/mobile/src/desk/BotFace.tsx` | te same rysunki w `react-native-svg` |

Rysunki trzymaj w `packages/protocol`, żeby komputer i telefon miały jedno źródło. Zapisz je jako listę części (ścieżka, koło, elipsa i rola koloru), nie jako tekst HTML.

## Wartości

| Zwierzę | id | Bryła | Odcień, siła | Jasność | Środek oczu |
| --- | --- | --- | --- | --- | --- |
| Bóbr | `bot-pet-beaver` | pebble | 52, .62 | -.06 | 43 |
| Żubr | `bot-pet-bison` | square | 32, .42 | -.17 | 50 |
| Wiewiórka | `bot-pet-squirrel` | drop | 38, 1.12 | 0 | 50 |
| Sowa | `bot-pet-owl` | nowy `pill6` z `pets.mjs`, w kodzie nazwij go `owl` | 288, .72 | -.04 | 45 |
| Bocian | `bot-pet-stork` | round | 235, .1 | +.24 | 42 |

Jasność dodaje się do stałych z `--av-0`…`--av-4`; dziś kod nie ma na nią miejsca, potrzebna jest nowa zmienna z wartością domyślną 0. Role kolorów w rysunku: `m` bryła, `d` ciemny, `l` jasny, `w` biel, `n` nos, `x` dziób. Dokładne wzory są na początku `pets.css`.

## Stany

Te same co dziś, z `mapAvatarState`. Różnice tylko dla zwierząt:

- Twarz nie wraca na środek przy pracy, myśleniu i czekaniu (`--face-y` zostaje własne), bo pysk rozjechałby się z uszami. Przy błędzie obniża się o 14.
- Oczy mają 19 zamiast 23 wysokości i ruszają się o 5 zamiast 8, żeby nie wchodziły na pysk.
- Przy błędzie dziób też szarzeje.

## Co musi zostać

- Zapisane boty mają w danych stare id. Id się nie zmieniają, zmienia się tylko wygląd.
- `bot-pet-cat`, `dog`, `fox`, `panda`, `frog`, `bear`, `bunny` i `penguin` zostają aliasami.
- Kolor wybrany przez człowieka działa dla zwykłych botów jak dziś.

## Pułapki

- `apps/desktop/src/lib/avatar.test.ts` i `apps/mobile/src/avatar.test.ts` sprawdzają, że sowa ma kolor `bot-blob-violet` i kształt `pebble`. Trzeba je zmienić razem z kodem.
- Warstwa `bk` musi leżeć poza `.desk-av__turn`. Inaczej uszy będą się kręcić przy pracy.
- Reguły dla znaków firm (`.desk-av__brand`) nie mogą trafić w nowe SVG.
- Znak stanu siedzi w prawym dolnym rogu, dlatego ogony bobra i wiewiórki są po lewej.
- Uszy, rogi i dziób wystają do 9 px poza pole 100 × 100. Miejsca z `overflow: hidden` wokół twarzy trzeba obejrzeć.
- Do 28 px znikają kreski (`.dt`). Rysunek jest nieruchomy, więc nie dokłada ruchu.
