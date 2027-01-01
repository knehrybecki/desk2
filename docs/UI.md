# Wygląd i ruch Deska

> Zaakceptowane przez właściciela 28.12.2026 (makieta „Desk: wygodniej i spokojniej”). Obowiązuje każdy nowy element. Stare ekrany przechodzą na te zasady etapami: etapy 1 (kolory, rogi, pismo), 2 (zwykłe części, ruch), 3 (czat) i 4 (Sesje) są w kodzie. Rogów, pisma i nowych ręcznych kolorów pilnuje `apps/desktop/src/lib/layoutSpacing.test.ts`.

Zasady dla każdego nowego elementu w oknie na komputerze. Odstępy i układ są w [LAYOUT.md](LAYOUT.md). Pasek nad systemem i telefon mają własne makiety.

## Zanim dodasz coś nowego

1. Sprawdź, czy Desk nie ma już takiej części w `@desk2/ui`. Użyj jej. Ekran podaje tylko jej rozmiar i miejsce: kolor, ramka, róg, cień i ruch są we wspólnej definicji.
2. Każda ikona, której znaczenia nie zgadnie nowa osoba, ma obok słowo. Gdy brakuje miejsca, najpierw znika słowo, nigdy przycisk.
3. Tego, co robi się codziennie, nie chowaj pod najechaniem myszą. Może być spokojniejsze, ale ma być widoczne.
4. Ta sama czynność ma wszędzie to samo słowo, tę samą kolejność i ten sam kolor. Zgoda to zawsze: Zezwól, Zawsze, Odrzuć.
5. Narysuj też stan pusty, błąd, wczytywanie, długi tekst i wąskie okno.

## Pakiet `@desk2/ui`

[Instrukcja i przykład użycia](../packages/ui/README.md) obejmują Desk i osobny projekt React/Vite. Komponenty importuj z `@desk2/ui`. W nowej aplikacji załaduj raz `@desk2/ui/styles` i wybierz motyw przez `data-theme` na `html`. Desk wczytuje poszczególne arkusze w kolejności z `apps/desktop/src/index.css`.

| Część | Eksporty |
| --- | --- |
| Tafla | `Button`, `IconButton`, `SplitButton`, `Dialog`, `DialogHead`, `DialogFoot`, `Input`, `Field`, `Textarea`, `Check`, `Label`, `Switch`, `Tabs`, `Seg`, `Chip`, `Badge`, `Surface`, `Card`, `CardHeader`, `CardTitle`, `CardContent`, `Kbd`, `Toast`, `ToastProvider`, `useToast`, `Tooltips`, `ViewMenu` |
| Stworki | `AgentAvatar`, `avatarForms`, `avatarToneStyle`, `AVATAR_STATES`, `startBotEyes` |
| Zorza i Poświata | `Composer`, `ComposerLight`, `ComposerCaption`, `ComposerWork`, `UserMessageText` |
| Nić i Latarnia | `WorkTrail`, `HelperBranch`, `PlanRail`, `ContextCells`, `CondensedBar`, `Sign`, `Mark`, `ConsentCard`, `ConsentAnswer`, `WaitingCard`, `WaitingList` |
| Latarenki | `NoticeCard` |
| Gałązka i Gałązka rozmów | `BranchThread`, `ThreadRow` |
| Nakładka dyktowania | `DictationOverlay` |
| Nić dnia | `DayThread`, `DaySection`, `DayHeading`, `DayList`, `DayRow` |

Nowy wspólny element dodaj w `packages/ui/src` i wyeksportuj z `index.ts`. Dane, podpisy, tłumaczenia i akcje przekaż przez właściwości komponentu. Nawigację, odczyt stanu i wywołania Tauri zostaw w aplikacji. Styl dodaj w `src/styles` pakietu, uwzględnij go w `styles/index.css` i w odpowiednim miejscu w Desku. Sprawdź oba miejsca użycia, obsługę klawiaturą i ograniczenie ruchu.

## Kolory

Kolor bierze się tylko z roli. Wartości dla 12 motywów są w `@desk2/ui/styles/tokens.css` i nigdzie indziej.

| Rola | Do czego |
| --- | --- |
| `--stage`, `--canvas`, `--rail` | podkład okna, płótno ekranu, paski z boku |
| `--elevated`, `--elevated-2` | karta, pole, menu; to, co wskazane albo wybrane |
| `--hairline`, `--hairline-strong` | podział; ramka kontrolki |
| `--fg`, `--fg-muted`, `--fg-subtle` | tytuł i treść; opis; godzina i ścieżka |
| `--accent` | fokus i włączony tryb |
| `--cta-bg`, `--cta-fg` | jeden główny przycisk w grupie |
| `--emerald` | pracuje, działa, dodane wiersze |
| `--amber` | czeka na człowieka, limit się kończy. Nic innego |
| `--rose` | błąd, zatrzymanie, usunięte wiersze |

- Tło, wybranie i cień kontrolki to `--control`, `--control-hover`, `--control-on`, `--control-field`, `--shadow-control`, `--shadow-menu`, `--shadow-dialog` i `--scrim`. Liczą się z ról, więc nowy motyw ich nie podaje.
- Przezroczystość stanu: `color-mix(in oklab, var(--amber) 12%, transparent)`, nie własne `rgba`.
- Kolor nigdy nie jest jedyną wskazówką. Obok stoi kształt albo słowo.
- Tekst ma kontrast co najmniej 4,5 : 1. Pilnuje tego `themeContrast.test.ts`.
- Światło, gradient i poświata są tylko w elementach „Własny UI”, które przyjął właściciel (pole pisania, kroki pracy agenta, karta zgody, awatary, wiadomości, wiersz sesji i karty, przyciski, menu i okna). Zawsze coś mówią (kto działa, co się dzieje) i liczą się z roli koloru. Poza nimi nadal bez gradientów i poświat.
- `--violet` to światło „Desk myśli”. Nie jest kolorem tekstu.

## Rogi

| Wartość | Do czego |
| --- | --- |
| 4 | skrót klawiszowy, plakietka |
| 8 | przycisk, pole, wiersz listy, pozycja menu |
| 12 | karta, menu, prośba o zgodę |
| 16 | okno, pole pisania, duża karta |
| pełne | kropka, przełącznik, pasek postępu |

Wewnątrz zaokrąglonej karty róg jest mniejszy o odstęp od jej brzegu.

## Pismo

Rozmiary: 11 dopisek, 12 przycisk i opis, 13 lista i nazwy, 14 treść rozmowy i nagłówek grupy, 16 nazwa w panelu, 18 nagłówek okienka, 24 tytuł ekranu. Liczby, które się zmieniają, mają `font-variant-numeric: tabular-nums`.

## Ruch

Czasy i krzywe są w `@desk2/ui/styles/motion.css` (`--m-fast`, `--m-base`, `--m-enter`, `--m-ease-out`).

- Każdy przycisk odpowiada na naciśnięcie: `scale: 0.97`, 140 ms. Robi to sam, nic nie trzeba dopisywać. Szeroki wiersz odpowiada tłem (`--press: 1`), bo skalowanie za bardzo by nim ruszyło.
- Czasy: 140 ms naciśnięcie i najechanie, 200 ms menu, 240 ms okno i nowa karta.
- Rusza się tylko `transform`, `scale`, `translate` i `opacity`. Nigdy `transition: all`.
- Menu wychodzi z przycisku, który je otworzył. Róg bierze się ze stylu `right:` i `bottom:` menu; gdy miejsce ustawia klasa, dopisz ją przy `--from` w `kit-coss.css`. Okno pojawia się na środku.
- **Rusza się ten, kto coś robi. W spoczynku nic nie rusza się w pętli** (właściciel 28.12.2026: „żywe buźki i płynne wejścia”). W pętli wolno ruszać się tylko:
  - buźce agenta (`AgentAvatar`), w każdym stanie inaczej (niżej, „Awatary”). Po pracy raz podskakuje albo mruga i stoi. Kto pokazuje buźkę agenta, który może pracować, podaje jej stan (`state`, `status`, `live`, `waitingForApproval`). Buźka autora, konta albo modelu na liście wyboru stoi, tak samo buźka agenta, który czeka na limit albo na innego agenta,
  - kółku stanu (`.se-state`): „pracuje” kręci się (1,1 s), „pracuje w tle” kręci się wolniej (2,6 s), tak samo kółko trwającego kroku w odpowiedzi. To jest informacja, nie ozdoba: nie usuwać przy porządkach. Czeka, gotowe i błąd stoją i mają inny kształt,
  - kropce stanu (`.dot`) tam, gdzie nie ma `.se-state`. Klasa daje jej kształt i ruch, a obok zawsze stoi podpis. Pilnuje tego `styles/stateMotion.test.ts`:

    | Stan | Klasa | Kształt | Ruch |
    | --- | --- | --- | --- |
    | pracuje | `is-work` | otwarte kółko | kręci się |
    | pracuje w tle | `is-background` | dwa łuki | kręci się wolniej |
    | czeka na właściciela | `is-ask` | pełna kropka | dwa uderzenia i długa przerwa |
    | błąd | `is-bad` | krzyżyk | stoi |

    Czekanie na limit albo na innego agenta to nie czekanie na właściciela: bez `is-ask`,
  - znakowi `.typing` przy słowach agenta, który właśnie pisze,
  - krótkiemu wczytywaniu: ikona z klasą `.is-loading-icon`. Praca agenta to nie wczytywanie,
  - światłu pola pisania, gdy ktoś mówi, Desk myśli albo agent pracuje (niżej, „Pole pisania”),
  - znakowi z dziewięciu kropek (`Sign`) i krokowi, który trwa (niżej, „Kroki pracy agenta”),
  - głosowi, gdy ktoś mówi albo Desk słucha, i dzwonieniu, dopóki nikt nie odbierze.
- Nie wracają: kropki pulsujące bez powodu (połączone, włączone, zapisane), połysk na napisach, iskry, świecące ramki poza elementami „Własny UI”.
- **To, co przychodzi, wchodzi raz, krótko (najwyżej 240 ms), i niczego nie wstrzymuje:**
  - ekran wchodzi w całości (`.scr` w `@desk2/ui/styles/motion.css`). To, co na nim jest, nie wchodzi już osobno: jedno wejście na pojemnik, bez kaskady,
  - nowy wiersz albo karta na liście, która już jest na ekranie, a także zwijanie i rozwijanie drzewa: `listMotion` z `packages/ui/src/listMotion.ts` jako `ref` listy, a na wierszu `data-row`. Pierwsze pokazanie listy, szukanie i lista podmieniona na inną nie ruszają się,
  - nowa wiadomość w otwartej rozmowie. Historia tylko się pokazuje.
- Bez animacji: szukanie, paleta, pisanie, przewijanie.
- W ukrytym oknie wszystko stoi (`data-page-hidden` w `main.tsx`).
- `prefers-reduced-motion` albo „Ogranicz animacje” w Ustawieniach (`packages/ui/src/reducedMotion.ts` włącza te same reguły, więc styl piszesz raz, a w kodzie pytasz `prefersReducedMotion()`): buźki i znaki stanu stoją, znika przesuwanie, skalowanie i kręcenie, zostaje przenikanie.

## Podpowiedzi

Wystarczy zwykły `title`: `packages/ui/src/Tooltips.tsx` pokaże go w wyglądzie Deska, także przy brzegu okna i od razu po przejściu klawiszem `Tab` (`:focus-visible`; pola tekstowe go nie mają). Na bocznych paskach (`data-tips="right"` albo `"left"`) stoi obok przycisku i przychodzi szybciej, bo w małym oknie jest jedynym napisem. Skrót dopisuje się po kropce: `Sesje · ⌘1–9`. Ikona bez słowa ma mieć `aria-label`. Gdy go nie ma, podpowiedź na czas pokazania sama nim zostaje, żeby czytnik ekranu nie zgubił nazwy.

## Prośba o zgodę

To jedyne miejsce, w którym wygląd wpływa na bezpieczeństwo.

Trzeci element „Własny UI”: makieta „Własny UI 3: karta zgody”, wariant „Latarnia”, przyjęta 29.12.2026.

- Bursztynowe światło pada z górnej krawędzi na pytanie. Raz rozbłyska, gdy karta przychodzi, potem stoi. Gdy zatrzymał hamulec, jest cieplejsze; czerwony zostaje dla błędu.
- Znak po lewej mówi, o co chodzi: polecenie, plik, publikacja, usunięcie, płatność, wysłanie. Kto pyta i gdzie, stoi pod pytaniem.
- Zmianę w pliku widać jako wiersze (`askedChange`), ale tylko wtedy, gdy są w nich wszystkie zmiany i nic poza nimi. W każdym innym przypadku stoi całe żądanie. Długie wiersze się łamią, bo koniec za krawędzią mógłby coś ukryć.
- To samo światło z górnej krawędzi ma prośba w prawym górnym rogu (niżej, „Powiadomienia”). Polecenie z rozmowy na żywo mówi tam najpierw, do której sesji pójdzie (`spokenOrder`), a potem pokazuje całą wiadomość.

- Prośba stoi nad polem pisania, wszędzie tak samo: `ConsentCard` rysuje ją czat, także w kafelku Sesji. Po odpowiedzi zostaje w rozmowie jedna linia (`ConsentAnswer`).
- Kolejność: pytanie, co dokładnie, odpowiedzi w jednym rzędzie.
- Gdy hamulec coś zatrzymał, tytuł mówi co. Zwykłe pytanie nie może go zastąpić (`askTitle`).
- Zapis całego pliku mówi przy jego nazwie „Może zastąpić cały plik”, także przy nowym pliku. Desk nie sprawdza, czy plik istnieje: ścieżkę podał agent, a zgody jeszcze nie ma. Na Windowsie samo zajrzenie pod `\\serwer\…`, także przez dowiązanie w projekcie, połączyłoby komputer z obcym serwerem.
- Pełne żądanie wolno zwinąć tylko wtedy, gdy krótki tekst niczego nie pomija (`askNeedsRaw`).
- Długie polecenie przewija się w środku, a przyciski zawsze widać. W niskim kafelku widać razem pytanie, początek polecenia i odpowiedzi; pole pisania jest niżej, po przewinięciu.

## Pole pisania

Pierwszy element „Własny UI”: makieta „Własny UI 1: pole pisania”, wariant „Zorza”, przyjęta 29.12.2026. Kod: `packages/ui/src/Composer.tsx`, słowa i stan: `packages/ui/src/composerLight.ts`.

| Stan (`data-light`) | Światło | Ruch |
| --- | --- | --- |
| `rest` | ledwo widoczne, akcent motywu | stoi |
| `ready`, a także fokus | jaśniejsze, zapala się przycisk wysyłania | stoi |
| `listening`, `dictating` | akcent | płynie i podnosi się z głosem |
| `thinking`, `improving` | fiolet | płynie szybciej |
| `speaking` | zielone | płynie i podnosi się z głosem |
| `working` | kolor agenta | płynie wolno |
| `muted` | bursztynowe, słabe | stoi |

- Światło siedzi przy dolnej krawędzi i pod polem. Tekst stoi na spokojnym tle, a opisy na świetle są jaśniejsze, żeby trzymały 4,5 : 1 w każdym motywie.
- Kolory liczą się z jednej roli (`--glow`) przez `oklch(from …)`. Nowy motyw niczego nie podaje.
- Gdy agent pracuje, pole mówi, co robi i jak długo (`ComposerWork`). Gdy agent czeka na odpowiedź właściciela, światło stoi, a wiersza nie ma: uwagę ma prośba nad polem.
- Każdy stan ma też swój znak i słowo, więc kolor nie jest jedyną wskazówką.
- JavaScript rusza światłem tylko wtedy, gdy ktoś mówi. Resztę robi CSS na `transform` i `opacity`.

## Kroki pracy agenta

Drugi element „Własny UI”: makieta „Własny UI 2: kroki pracy agenta”, wariant „Nić”, przyjęta 29.12.2026. Wygląd: `WorkTrail`, `HelperBranch` i `PlanRail` w `packages/ui/src/work`. Z odpowiedzi agenta układa go `components/chat/WorkThread.tsx`.

- **Wszystko, co agent zrobił między dwiema wypowiedziami, wisi na jednej nici**: myślenie, czytanie, szukanie, zmiany w plikach, polecenia, wezwani pomocnicy. Nowy rodzaj kroku dostaje ikonę i odcień (`data-kind` w `kit-work.css`), nie własną kartę.
- **Świeci tylko krok, który trwa.** Skończone cichną, nieudany ma krzyżyk i słowo „błąd”. Gdy agent czeka na odpowiedź właściciela, nić stoi i mówi „Czeka na Ciebie”.
- **Po pracy nić zwija się w jedną linię**, która mówi, co zostało zrobione, i liczy błędy. Nie zwija się to, czego ktoś dotknął, ani nic w widokach „Z myśleniem” i „Pełny”.
- **Pod zwiniętą linią zostaje to, co było widać przed Nicią**: zmienione wiersze pierwszych trzech plików odpowiedzi (`preview` w `lib/answerParts.ts`) i pomocnicy, gdy jest ich najwyżej czterech. Pierwsze kliknięcie linii otwiera wszystkie kroki, drugie chowa wszystko.
- **Nic nie znika, tylko czeka pod plakietką.** Plakietka ze strzałką otwiera zmienione wiersze albo wynik polecenia. Dłuższa nić pokazuje pięć ostatnich kroków, a wcześniejsze są pod jednym przyciskiem.
- Plan ma tę samą nić z numerami, a każdy pomocnik jest odgałęzieniem tej samej nici w kolorze swojego agenta: mówi, co robi albo co znalazł, i ile to trwało. Kliknięcie otwiera jego pracę. Skrócenie rozmowy (`CondensedBar`) to jeden krok na nici.
- Schowanych kroków nie ma w drzewie strony, więc historia nic nie kosztuje przy pisaniu i przewijaniu. Nie zmieniaj tego na samo ukrywanie.
- Czas kroku pokazujemy tylko tam, gdzie Desk go zna. Nie zgadujemy.
- Ruszają się tylko `opacity` i `scale`. Napis trwającego kroku oddycha drugą warstwą (`.kw-now`), nie gradientem.

## Awatary

Czwarty element „Własny UI”: makieta „Własny UI 4: awatary i stany agenta (Claude)”, wariant „Stworki”, przyjęta 29.12.2026; kolory firm doprecyzowane makietą „Własny UI: twarze firm, od Claude”, wariant A „Stworek w kolorze marki” (bez obcych plików logo w repo). Kod: `packages/ui/src/AgentAvatar.tsx`, `@desk2/ui/styles/avatars.css`, `@desk2/ui/styles/tokens.css`, kształty w `packages/ui/src/avatarForms.ts`, stany w `packages/protocol/src/avatar.ts`.

Miękka bryła z mieniącym się kolorem. Bot ma na niej oczy i dwubarwne światło Stworka; agent firmy ma naszą bryłę i nasz biały znak w jednym kolorze swojej marki (Claude koralowy `#D97757`, ChatGPT / Codex / Dot, Grok, Cursor, OpenCode i pozostali agenci z katalogu neutralni/srebrni, Gemini niebieski, Antigravity osobno niebiesko-indygowy, Mistral Vibe pomarańczowy, Amp zielony). Nigdy odwrotnie. Światło wiersza sesji, kart, wiadomości, nici pracy i pola pisania idzie za tym kolorem marki; karta zgody zostaje bursztynowa.

| Stan | Kształt | Znak w rogu | Ruch |
| --- | --- | --- | --- |
| `idle` | własny | brak | stoi; oczy bota patrzą za kursorem |
| `thinking` | chmurka | brak | rozgląda się i zerka w górę |
| `working` | osiem płatków | brak | przeskakuje o płatek, wzrok chodzi po wierszach |
| `background` | osiem płatków | trzy kropki | to samo, wolno |
| `waiting-for-approval` | dymek | wykrzyknik | dwa kiwnięcia i długa przerwa |
| `listening` | własny, przechylony | brak | poświata zbiera się do środka |
| `speaking` | własny | brak | poświata rozchodzi się z głosem |
| `done` | własny, uśmiech | ptaszek | jeden podskok, potem stoi |
| `error` | spłaszczony, szary | krzyżyk | stoi |
| `asleep` | własny, zamknięte oczy | „z” | stoi |

- Kształt i znak mówią stan bez koloru i bez ruchu. Nowy stan dostaje własny kształt albo znak, nie sam kolor.
- Wszystkie kształty mają tyle samo punktów, więc jeden przechodzi w drugi. Nowy dopisz w `FORMS`, nie jako gotową ścieżkę.
- Kolory liczą się z jednego (`--av-base`), także z koloru bota wybranego przez człowieka. Ciepłe idą tylko w stronę czerwieni, bo obok żółci leży brudna zieleń.
- Do 28 px twarz jest prostsza: bez krawędzi, ziarna i cienia, a światła obracają się z bryłą, zamiast ruszać się osobno. Twarz zmniejsza `zoom`, nie `scale()`, a ruszający się znak i oczy mają własną warstwę. Bez tego 40 pracujących twarzy brało do 78% rdzenia zamiast około 12%. Po zmianie mierz cały procesor razem z grafiką: główny wątek tego nie pokazuje.
- Rozmiar podaje `size` albo `--av`. Ekran nie dodaje twarzy tła, ramki ani koloru.

## Wiadomości

Piąty element „Własny UI”: makieta „Własny UI 5: wiadomości”, wariant „Poświata”, przyjęta 29.12.2026. Kod: `components/chat/RichMarkdown.tsx`, `packages/ui/src/UserMessageText.tsx`, `@desk2/ui/styles/rich-chat.css`, `components/chat/attachments.css`, `components/chat/queue.css` i `styles/rozmowa.css`.

- **Twoja wiadomość** stoi w dymku (`16px 16px 4px 16px`) z nieruchomym światłem Zorzy w prawym dolnym rogu (`::before`, bez dodatkowych węzłów DOM). Załączone obrazki mają róg 16 px, a pliki są pigułkami z ikoną dokumentu w kolorze akcentu. Cytat zaczynający się od `>` pokazuje się jako blok cytatu z pionowym paskiem koloru, nie jako surowy znak `>`.
- **Wiadomość dosłana w trakcie pracy agenta** (`message_taken`) dostaje przy godzinie pigułkę „dosłane w trakcie” w kolorze pracującego agenta.
- **Odpowiedź agenta** nie ma ramki. Listy numerowane mają kółka jak węzły Nici, linki do plików w projekcie są pigułkami w kolorze akcentu, a cytat ma pionowy pasek w kolorze odpowiadającego agenta.
- **Kod i tabela** stoją na kartach o rogu 12 px z delikatnym światłem u góry. Blok kodu ma niekopiowalne numery wierszy (`user-select: none`) i przycisk kopiowania z przejściem w zielony ptaszek; zaznaczenie i „Kopiuj” nigdy nie biorą numerów wierszy.
- **Pisanie na żywo**: nowe słowa pojawiają się czystym `opacity`, a za ostatnim słowem oddycha światło w kolorze pracującego agenta (`::after`, tylko `opacity`, zatrzymane przy `prefers-reduced-motion` i `data-page-hidden`).
- **Przerwana** to pigułka ze znakiem stopu; **błąd** ma tło w odcieniu `--rose`, treść w `--fg` (kontrast co najmniej 4,5 : 1 w każdym motywie), ikonę w `--rose` i techniczny opis w monospacji pod spodem.
- **Kolejka** nad polem pisania ma to samo podniesienie co dymek i karty, kropki w kolorze akcentu i podświetlony wybrany tryb.

## Powiadomienia

Ósmy element „Własny UI”: makieta „Własny UI 8: powiadomienia, od Claude”, wariant „Latarenki”, przyjęta 29.12.2026. Kod: `components/notices`, `lib/notices.ts`, `state/notices.tsx` i `packages/ui/src/tafla/toast.tsx`.

- **Światło z górnej krawędzi mówi rodzaj sprawy** (`.nz-lamp`, `noticeTone`): bursztyn czeka na człowieka (zgoda, pytanie, makieta), róż oznacza zatrzymaną pracę albo błąd, a zieleń błyska raz (1,6 s) przy skończonej pracy i gaśnie.
- **Po wejściu kart nic się w nich nie rusza w pętli**: czekający Stworek w karcie i w skrzynce kiwa raz i stoi; karty wchodzą krótko z prawej (240 ms), a po odpowiedzi odjeżdżają w prawo (200 ms, kopia `inert` bez kliknięć), podczas gdy reszta zsuwa się na ich miejsce.
- **Zwinięta linia „Jeszcze N czeka”** pokazuje nakładające się twarze czekających (20 px) i słabszą lampę. Rzeczy bez agenta (makieta, workflow, dysk, Strażnik) mają znak zamiast Stworka.
- **Krótka odpowiedź** ma pasek odliczania 8 s; najechanie myszą albo fokus z klawiatury zatrzymuje razem pasek i prawdziwy zegar (`holdShort` w `state/notices.tsx`).
- **Bezpieczeństwo zostaje bez zmian**: treść polecenia w karcie zgody jest pełna albo wyraźnie ucięta (przewija się w środku, maks. 116 px), a uciętej prośby nie da się zatwierdzić z karty (`answersOf`); przyciski odpowiedzi budzą się dopiero po 700 ms (`useSettled`).
- **Skrzynka pod dzwonkiem** (440 px, róg 16) podświetla czekające i zatrzymane wiersze delikatnym światłem z lewej, a gdy nic nie czeka, pokazuje śpiącego Stworka (80 px). Krótkie komunikaty Deska (`.toast`) mają wysokość 44 px, znak 15 px (zielony albo różowy przy błędzie) i zwykłe przyciski.

## Czat

- **Pole pisania mówi, co robi.** Uprawnienia, Wytrwały, Rój i kontekst mają słowa. Gdy brakuje miejsca, najpierw znika całe słowo Wytrwałego, potem Roju, potem reszta; nic nie jest ucięte, a przyciski zostają. Pliki dodaje jedno „+ Dodaj” (załącznik jest pierwszy w menu), wklejenie albo upuszczenie.
- **Akcje pod wiadomością widać od razu.** Ostatnia odpowiedź ma je słowami, starsze jako spokojniejsze ikony.
- **Kroki jednego rodzaju to jeden wiersz** nici (niżej, „Kroki pracy agenta”), a to, czego dotyczyły, stoi pod nim. Pomocnicy wezwani razem odchodzą od nici w jednym miejscu; ich praca otwiera się w oknie, a w widoku „Pełny” stoi pod każdym z nich.
- **Pisanie nie rysuje historii.** To, od czego zależą wiadomości, jest w `from` w `renderVals` (`chat.logic.ts`). Stan jednego przycisku albo karty trzymaj w nim samym (`CopyButton`, `ConsentCard`). Pilnuje tego `typing.test.tsx`.
- **Zwijany wiersz trzyma miejsce przy klikaniu**: jego przycisk musi być na liście w `onToggleDown` (`lib/chatScroll.ts`).
- Wyniku testów nie pokazujemy pod poleceniem (właściciel 28.12.2026: bez kart z testami).

## Start („Nić dnia”)

W `routes/startView.tsx` główną kolumnę tworzy `DayThread`. Sekcje `DaySection` mają wspólny nagłówek `DayHeading`, a listy `DayList` łączą wiersze `DayRow` nicią szerokości 2 px. Przebiega ona przez środek awatarów, 20 px od lewej krawędzi. Kończy się przed „Pokaż pozostałe”.

- Najpierw pokaż sprawę, która wymaga decyzji. `WaitingCard` w świetle Latarni podaje projekt, autora i pytanie. Przy zgodzie widać pełną treść oraz akcje. Gdy nic nie czeka, można wrócić do ostatniej rozmowy albo zacząć pierwszy projekt.
- W „Pracuje” długość kreski pokazuje pracę w ostatniej godzinie. Obok jest czas trwania. Po sześciu wierszach resztę można rozwinąć.
- Projekty i zadania są na głównej osi. Obok stoją limity, boty i zakończone sprawy. Na wąskim ekranie druga kolumna przechodzi pod pierwszą.
- Tło poranka, dnia i wieczoru oraz układ całego ekranu należą do `styles/start.css`. Nić i karty są w `@desk2/ui/styles/day-thread.css`.

## Sesje

Szósty element „Własny UI”: makieta „Własny UI 6: wiersz sesji i karty, od Claude”, wariant „Gałązka”, przyjęta 29.12.2026 (`docs/mockups/wlasny-ui/wiersz-sesji/BUDOWA.md`).

- **Sesje gałęzi wiszą na jednej nici** (`2 px` na osi `20 px`), a Stworki są jej węzłami. Podsesje, pomocnicy, kolejka, praca w tle, rój i wiersz ekranów odchodzą od nici łukiem o rogu `12 px` (`data-more` liczone z danych, nie z `:last-child`). Zwinięta gałąź pokazuje liczbę sesji i ich stany.
- **Światło wiersza i karty mówi stan i stoi w miejscu:** otwarta sesja i jej karta u góry (`34 px`, róg `12 px`) mają to samo światło w kolorze agenta (`--av-base`, ciepłe odcienie obracają się w stronę różu, nigdy w żółty); pracująca sesja ma małą poświatę pod Stworkiem; czekająca ma bursztyn z góry (bez światła agenta, nawet gdy otwarta) i słowo „czeka”; błąd ma czerwień od lewej i słowo „błąd”; uśpiona ma księżyc i tekst `--fg-muted` zamiast przezroczystości. Ten sam wygląd wiersza i kart mają Rozmowy (ze Stworkiem agenta) i Boty.
- **Kto czeka, stoi nad drzewem** (`WaitingList`, wiersze układa `waitingRows` w `routes/sessionsWaiting.ts`): sesje i roje ze wszystkich projektów, także ze zwiniętych, najdłużej czekający pierwszy, w świetle Latarni z pytaniem w dwóch liniach poprzedzonym nazwą projektu. Sesja zostaje też na swoim miejscu w drzewie. Wiersz tylko otwiera: zgody nie daje się z listy, bo nie widać tam całego żądania. Błąd to nie czekanie i tu nie wchodzi. Gdy nikt nie czeka, bloku nie ma. Gdy drzewo jest schowane, liczba czekających stoi na przycisku, który je pokazuje.
- **Stan ma jeden kolor**: pracuje zielony, czeka na właściciela bursztynowy, gotowe szary. Kropka gałęzi mówi to samo o jej sesjach.
- **Nazwa sesji ma cały pierwszy wiersz.** Wszystko, co ją opisuje („główna”, model, czas), stoi w drugim. Karta u góry jest tak szeroka jak nazwa (nazwa do 200 px). Gdy karty się nie mieszczą, najpierw oddają skróty, potem pasek się przewija.
- **Skrót ustępuje nazwie.** Na Windows i Linuksie skrót to „Ctrl+Shift+1”. Nazwa i skrót stoją razem w `.se-fit`: gdy nie mieszczą się oboje, znika skrót, a ma go podpowiedź (`withKey`). Nowy wiersz ze skrótem obejrzyj też w scenach „sesje: Windows”.
- **Słowo agenta nie rysuje drzewa.** Rozmowy czyta się przez `useQuietChats`, sekundy liczy `EverySecond`, a znak w pętli ma `restOutOfView`. Nowy wiersz nie dostaje własnego zegara ani obserwatora.

## Przyciski, menu i okna

Siódmy element „Własny UI”: makieta „Własny UI 7: przyciski, menu i okna, od Claude” (wersja 2), wariant „Tafla”, przyjęta 29.12.2026 (`docs/mockups/wlasny-ui/czesci/BUDOWA.md`). Cały wygląd żyje w jednym miejscu (`@desk2/ui/styles/kit-coss.css`) oraz we wspólnych częściach (`packages/ui/src/tafla/button.tsx`, `packages/ui/src/tafla/dialog.tsx`, `components/Palette.tsx`, `packages/ui/src/Tooltips.tsx`).

- **Jedna tafla**: menu (`.menu`, `.se-ctx-menu`), okna (`.dialog`), paleta (`.palette`) i podpowiedzi (`.kit-tip`) mają to samo tło (`--fg` 7% na `--elevated` do `--elevated`, w jasnych motywach samo `--elevated`), górną kreskę `--kit-hi` i miękki cień.
- **Pięć rodzajów przycisków w siedmiu stanach**: główny (`.btn-primary`, poświata `--kit-c1` po najechaniu), zwykły (`.btn-ghost`, `.sbtn`), cichy bez ramki (`.btn-quiet`, używany przy „Anuluj” w oknach), sama ikona (`.icon-btn`) i usuwanie (czerwone słowo na zwykłej tafli; pełny czerwony `.btn-danger-solid` tylko w oknie potwierdzającym usunięcie, z ciemnym tekstem w motywach ciemnych i białym w jasnych). Przycisk w trakcie pracy dostaje `disabled` i `data-busy="true"` (kursor `progress`, kręcące się kółko, pełna czytelność zamiast wyblakłego `opacity`), a stan „zrobione” (`data-done="true"`) pokazuje zielony ptaszek.
- **Przełączniki, pola i menu**: wybrane z `.seg` siedzi jako jaśniejsza tafla w ciemniejszym rowku, `.tabs` ma dwukolorowe podkreślenie, aktywny `button.chip` świeci `--kit-c1`, a `label.check input[type="checkbox"]` i `.switch` trzymają jedną geometrię. Pole tekstowe (`.field`, 32 px) przy fokusie dostaje światło od dołu, a przy błędzie (`aria-invalid="true"`) czerwoną ramkę i komunikat `.field-err` z `role="alert"`. Wskazana pozycja menu dostaje światło od lewej, a wybrana opcja `role="menuitemradio"` ptaszek po prawej przed skrótem.
- **Okna**: szerokość 480 px (pytania 420 px przez `small` / `data-small="true"`), róg 16 px, nieruchoma górna lampa (120 px, rysowana na tle okna, więc nie przewija się z treścią), opcjonalny znak 36 px (`icon` w `Dialog`) i stopka `.dlg-foot` z linią. Okno usuwania dostaje `tone="bad"` (`data-tone="bad"`): czerwoną lampę, listę skutków (`.dlg-will`) i pełny czerwony przycisk, bez zmiany domyślnego fokusu na „Anuluj”. Bursztynowa lampa zostaje wyłącznie dla kart zgody.
- **Paleta i podpowiedzi**: paleta otwiera się natychmiast, bez animacji; podpowiedź (`.kit-tip`, do 260 px) bierze treść z `title`, oddziela skrót klawiszowy na prawą stronę i nic nie zabiera czytnikowi ekranu.

## Pasek Rozmów

Dziewiąty element „Własny UI”: makieta „Własny UI 9: pasek Rozmów, od Claude”, wariant „Gałązka rozmów” (`docs/mockups/wlasny-ui/pasek-rozmow/BUDOWA.md`). Kod: `routes/rozmowa.tsx`, `routes/dc/rozmowa.tpl.html`, `routes/dc/rozmowa.logic.ts`, `styles/rozmowa.css`, `lib/conversationList.ts`, `lib/keptChats.ts`, `lib/screenLive.ts`.

- **Jedna linia u góry (`46 px`)**: tytuł „Rozmowy”, przycisk dzielony „+ Nowa” ze strzałką (menu Tafli z „Nowa rozmowa” i „Tymczasowa”, z pełną obsługą strzałek i Escape) oraz przycisk ukrycia listy. Poniżej 250 px (`@container rozmowy`) tytuł maleje do 14 px, a z „+ Nowa” zostaje samo „+”.
- **Ciche pole szukania (`32 px`)** świeci światłem Zorzy dopiero po skupieniu lub wpisaniu tekstu; szuka także w ostatnim zdaniu (`preview`), podświetla trafienia `<mark>` i pokazuje licznik wyników.
- **Kolejność grup**: na samej górze „Czeka na Ciebie” w świetle Latarni z pytaniem agenta w drugiej linii, niżej „Zapisane” (znika całkowicie, gdy puste), potem dni. Przy zwiniętym pasku przycisk otwierania przy kartach pokazuje bursztynową liczbę czekających.
- **Wiersze (`44 px`)** mają twarz agenta (`24 px`, `AgentAvatar`, z obwódką znaku stanu dopasowaną do tła wiersza `--rail` / `--elevated`), dwie linie (tytuł + godzina `tabular-nums`, niżej projekt i ostatnie zdanie albo bieżąca czynność) i to samo światło otwartej rozmowy co karta u góry. Nieprzeczytane ma kropkę `--accent` (`8 px`) bez ptaszka „gotowe”; tymczasowa ma przerywaną obwódkę wokół twarzy i kursywę.
- **Rozmów głosowych tu nie ma** (właściciel 30.12.2026: „rozmowy voice dzielimy jako osobne nie wrzucamy do rozmowy”): ani jako wierszy, ani jako grupy, kart, zapisanych, ani jako zapisów z dysku. Mają własną listę (niżej, „Rozmowy głosowe”). Rozdziela je `isVoiceConversation` w `lib/screenLive.ts`, a listy układają `looseRows` i `voiceRows` w `lib/keptChats.ts`. Nowy rodzaj rozmowy głosowej dostaje przy tworzeniu `voice: true`.
- **Dymek karty u góry** pokazuje się tylko wtedy, gdy nazwa jest ucięta (`scrollWidth > clientWidth`), stoi pod kartą w najwyżej dwóch liniach i nie wystaje za pasek ani za okno.
- **Pusta lista i brak wyników** pokazują Stworka Deska (`48 px`, `idle` / `asleep`), nigdy logo firmy.

## Rozmowy głosowe

Zakładka na ekranie Głos: `components/VoiceTalks.tsx`, `lib/voiceTalks.ts`, style w `styles/glos.css`. Należą tu „Ekran na żywo”, pytania z przytrzymanym `Fn`, połączenia i rozmowy na żywo z Claude i Codexem.

- **Lista po lewej, przebieg po prawej.** Wiersze, grupy dni i światło wybranego są te same co w pasku Rozmów (`BranchThread`, `ThreadRow`). Poniżej 640 px widać jedno naraz, a z rozmowy wraca „Wróć do listy”.
- **Nazwa to pierwsze słowa człowieka**, nigdy zdanie, którym Desk otwiera rozmowę. Gdy nic nie padło, stoi „Bez polecenia”. „Ekran na żywo” ma w drugiej linii czas i liczbę czynności, pozostałe ostatnie zdanie.
- **Przebieg pokazuje to, co padło**: dymek człowieka, odpowiedź agenta i zwinięte czynności na ekranie. Instrukcji Deska i JSON-u agenta nie widać. Pytanie z `Fn` i połączenie to zwykły czat (`ChatPane`), więc można w nim pisać dalej.
- **„Usuń” zdejmuje rozmowę z listy** i ma „Cofnij”. Zapisu, który należy do programu agenta, Desk nie kasuje.
- Panel sam wjeżdża w widok, bo w niskim oknie stoi pod stanem sterowania.
- **Na telefonie** są pod zakładką Rozmowy, za przełącznikiem „Rozmowy / Rozmowy głosowe” (`desk/Talks.tsx`), z tymi samymi dniami, nazwami i drugą linią. „Ekran na żywo” można tam tylko przeczytać: zamiast pola pisania stoi jedno zdanie.

## Nakładka dyktowania

Dziesiąty element „Własny UI”: makieta „Własny UI 10: nakładka dyktowania”, wariant „Pasek u góry”, przyjęta 1.01.2027 (`docs/mockups/wlasny-ui/dyktowanie`). Kod: `packages/ui/src/DictationOverlay.tsx`, `@desk2/ui/styles/dictation.css`, słowa i przebieg w `lib/dictation.ts`.

- **Jest jedna.** Stoi na pasku nad systemem (czarna w każdym motywie), a w oknie Deska tylko wtedy, gdy pasek jest zajęty czymś innym (pigułka w kolorach motywu, `lib/holdPlace.ts`).
- **„Słucham” znaczy, że mikrofon naprawdę słyszy.** Wcześniej stoi „Włączam mikrofon” z nieruchomą falą. Po krótkim naciśnięciu klawisza (do 150 ms) nic się nie pokazuje, bo `Fn` służy też do innych rzeczy.
- **Pauza niczego nie zamyka.** Dopóki klawisz jest trzymany, nakładka zostaje, a wpisane zdania są spokojniejsze.
- **Zawsze mówi, co się stało z tekstem**: wpisany, w schowku, pole hasła, niedosłyszany, brak mikrofonu. Kto dyktuje w innym programie, nie widzi okna Deska, więc nie zastępuj tego krótkim komunikatem w oknie.
- Klawisz ma prawdziwą nazwę z ustawień (`Fn`, „Prawy Ctrl”), a stan ma własny znak, nie tylko kolor.
- Nie zabiera klawiatury. Rusza się tylko, gdy ktoś mówi albo Desk rozpoznaje mowę; poziom głosu idzie prosto z rdzenia, bez rysowania strony.

## Rysowanie i przewijanie

Jedenasty element „Własny UI”: makieta „Własny UI 11: rysowanie i płynne przewijanie” (wersja 2), przyjęta 1.01.2027 (`docs/mockups/wlasny-ui/rysowanie`). Kod: `packages/ui/src/DrawingOverlay.tsx`, `@desk2/ui/styles/drawing.css`, słowa w `drawingAsked` i `drawingLook` (`lib/bar.ts`). Jak to działa: `docs/badania/rysowanie-po-ekranie.md`.

- **Jedna zgoda na cały rysunek.** Mówi, co powstanie, ile jest kresek i ile razy Desk wybierze kolor lub pędzel. Bursztynowy pierścień otacza płótno, tak jak przy kliknięciu otacza przycisk. Nie ma tu „Nie pytaj więcej”, a pytanie przychodzi w każdym trybie, także przy „Działaj bez pytania”: kropka to kliknięcie.
- **Pasek mówi, która to kreska**, i ma „Pauza” oraz „Zatrzymaj Esc Esc”. Tło, światło i przyciski są te same co w nakładce dyktowania.
- **Po przejęciu myszy Desk nie wraca sam**, inaczej niż przy klikaniu: człowiek mógł coś dorysować. Czeka na „Dokończ” i kończy kreskę od miejsca, w którym stanęła.
- **Przewijanie nie pyta o zgodę** i w pasku ma jedną linię („Przewijam w dół”).

## Wspólna pamięć projektu

Makieta „Wspólna pamięć projektu”, przyjęta 1.01.2027 (`docs/mockups/wspolna-pamiec-projektu`). Kod: `MemoryPanel`, `MemoryDialog` i `MemoryPreview` w `components/file-panel`, style w `memory.css`.

- **Propozycja agenta stoi w bursztynowym świetle nad zapisanymi faktami**, po jednej naraz, jako zwykły tekst bez działających linków. Przyciski budzą się po 700 ms (`useSettled`), żeby drugie kliknięcie nie zatwierdziło następnej.
- **Podejrzanej propozycji nie da się zapisać**: „Zapisz” jest wyłączone, a powód stoi słowami. Reguły zna rdzeń, okno tylko je pokazuje.
- **Pasek kontekstu** mówi, ile z 1200 B zajmuje pamięć, i od 90% jest bursztynowy. Desk niczego sam nie usuwa.
- **„Podgląd” pokazuje dokładnie ten tekst, który dostają agenci**, w karcie obok rozmowy. Każdą zmianę można cofnąć z komunikatu.

## Lewy pasek, widok i Ustawienia

Makiety „Własny UI: jedno wejście do ustawień, od Claude” i „Własny UI: ikony, które się rozumie, od Claude”, przyjęte 29.12.2026 (`docs/mockups/wlasny-ui/ustawienia-wejscie`, `docs/mockups/wlasny-ui/ikony`).

- **Pasek ma 76 px i słowo pod każdą ikoną.** W oknie węższym niż 900 px albo niższym niż 600 px ma 56 px, a słowo mówi podpowiedź. Tak samo prawy panel (`.fp-closed`). Rozmiary liczy `railScreens` w `lib/rail.ts`; gdy przypiętych jest za dużo, najpierw znikają słowa, potem nadmiar zostaje w „Ekrany”.
- **Jedna czynność ma jeden rysunek**: suwaki to każde wejście do ustawień i widoku, folder to Pliki, ekran na nóżce to makieta. Koła zębatego nie używamy.
- **„Ekrany” pokazuje tylko to, czego nie ma na pasku.** Przypina się w „Edytuj pasek”. Pod linią „Aplikacja” są Zablokuj i Zakończ. Ustawień tam nie dopisujemy.
- **Ustawienia mają jedno wejście** na dole paska (`⌘O`). Mają cztery grupy (`lib/optionTabs.ts`). Nowe ustawienie dopisz też w `lib/settingsIndex.ts`: stąd biorą je wyszukiwarka i paleta, a skok trafia do wiersza po jego nazwie. Test w `settings.test.tsx` powie, gdy nazwa się nie zgadza.
- **Nowa wersja Deska** ma nad Ustawieniami własny przycisk „Aktualizuj” z niebieską kropką i numerem w podpowiedzi (właściciel 30.12.2026: „pokazuj info, że jest dostępna aktualizacja”). Otwiera okno nowej wersji i zostaje także po „Później”, aż do instalacji albo „Pomiń tę wersję”. Kropka na samych Ustawieniach nie wraca: nie mówiła, o co chodzi, i nie prowadziła do instalacji.
- **Widok ekranu** ma przycisk „Widok …” w prawym górnym rogu (`components/ViewMenu.tsx`, w szablonach `.btn-quiet` z suwakami), a na dole menu link do Ustawień. W małym oknie mówi „Widok”.
- **Link do ustawień** z innego miejsca brzmi „Ustawienia [czego] →” i otwiera właściwą sekcję (`?tab=`), a gdy trzeba, także wiersz (`&row=`).
- **Krótkie słowo jest całe albo go nie ma.** Gdy brakuje miejsca nad sesją, „Historia” i „Obok” przechodzą do „Więcej”.

## Skąd bierzemy elementy

Domyślnie element pochodzi z zestawu i dostaje nasze role kolorów, nasze rozmiary i polskie słowa. Własny robimy tylko wtedy, gdy zamiana zabrałaby funkcję albo wygodę, i zapisujemy powód.

| Zestaw | Do czego | Gdzie w kodzie |
| --- | --- | --- |
| [coss ui](https://github.com/cosscom/ui), MIT | zwykłe części: przycisk, menu, okno, zakładki, lista, przełącznik, pole, podpowiedź, powiadomienie, paleta, plakietka | `@desk2/ui/styles/kit-coss.css`, `packages/ui/src/Tooltips.tsx` |
| [AI Elements](https://github.com/vercel/ai-elements), Apache-2.0 | rozmowa: wiadomość, podpowiedzi, plakietka narzędzia, kolejka, pytanie | `styles/rozmowa.css`, `parts.css`, `queue.css` i `questions.css` w `components/chat` |
| [AffectUI](https://github.com/flohoeller/affectui), MIT, bez „Pro” | ikona kopiowania; skrzynka decyzji i kroki postępu przyjdą ze Startem | `components/chat/CopyButton.tsx` |

Elementy pracy agentów (tok pracy, plan, pomocnicy, zgoda, kontekst, kondensacja, „Czeka na Ciebie”) są nasze: `packages/ui/src/work`. „Czeka na Ciebie” korzysta z `WaitingCard` na Starcie, w Sesjach i w Rozmowach. Opis: `docs/mockups/elementy-premium.md`.

- Skopiowany kod ma na górze pliku źródło, licencję i to, co zmieniliśmy, oraz wpis w `THIRD_PARTY_NOTICES.md`.
- Zachowanie (klawisze, Escape, fokus) jest nasze. Nowa biblioteka wymaga zgody właściciela.
- Aktualna lista z powodami: `docs/mockups/wyglad-2/origin.js`.

## Jak to sprawdzić

`pnpm screens:diff main --only "<ekrany>"` pokaże, co się zmieniło. Obejrzyj ciemny, jasny i wąskie okno, także po angielsku.
