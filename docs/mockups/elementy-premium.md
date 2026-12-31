# Własne odpowiedniki elementów „premium”

> Właściciel, 28.12.2026: „zerknij jak one wyglądają i zrób takie same / podobne”. Chodzi o płatne elementy AffectUI („Pro”), których nie było w zaakceptowanej makiecie. **Wszystkie są już w użyciu**: `WaitingList` w Sesjach (etap 4), pozostałe w czacie (etap 3).

Wzorem jest tylko to, co widać w publicznym podglądzie na www.affectui.com (oglądane 28.12.2026, styl „Clean”). Kod, nazwy, ikony i teksty są nasze. Płatnego kodu nie pobieraliśmy ani nie czytaliśmy, więc nie ma też wpisu w `THIRD_PARTY_NOTICES.md`.

> **29.12.2026:** `WorkTrail`, `PlanRail` i `HelperGroup` mają nowy wygląd „Nić” (makieta „Własny UI 2”; `HelperGroup` to teraz `HelperBranch`, gałąź na nici), a pole pisania „Zorza” („Własny UI 1”). Aktualne zasady są w [UI.md](../UI.md). Opisy tych elementów niżej są historyczne.

## Zbudowane

Kod: `apps/desktop/src/components/kit/work`, wygląd: `kit-work.css` w tym samym folderze. Zdjęcia: `pnpm screens --only "element"`.

| Nasz element | Wzór (podgląd) | Gdzie wpiąć | Dane, które już są | Co zrobiliśmy inaczej |
| --- | --- | --- | --- | --- |
| `WorkTrail`, tok pracy | [Thinking State](https://www.affectui.com/components/thinking-state) | czat: `ThinkingLine` i `Quiet` w `AnswerParts.tsx` | `AnswerPart` typu `thinking` i `quiet` | Bez połysku na napisie. Czas podaje czat, element nie ma własnego zegara. |
| `PlanRail`, plan | [Agent Plan](https://www.affectui.com/components/agent-plan) | czat: `Plan` w `AnswerParts.tsx` | `PlanStep[]` | Tylko pokazuje. Zmiana kolejności i „Run plan” byłyby nową funkcją. |
| `HelperGroup`, pomocnicy | [Agent Group](https://www.affectui.com/components/agent-group), linie jak w [Agent Tree](https://www.affectui.com/components/agent-tree) | czat: kilka kart `SubAgent` obok siebie; `onOpen` otwiera `HelperDialog` | `SubagentCard[]` | Bez kosztu przy pomocniku, bo Desk go nie zna. |
| `ConsentCard`, zgoda | [Permission Request](https://www.affectui.com/components/permission-request), [Approval Card](https://www.affectui.com/components/approval-card) | nad polem pisania w Rozmowach i w kafelku Sesji (`.approve-bar`), po odpowiedzi `.approve-done` | `approvalText().title`, `approvalSummary()`, `BrakeHit[]`, `alwaysRule`, `cwd` | Kolejność z UI.md: Zezwól, Zawsze, Odrzuć. Bez zgody Enterem, bez odliczania, bez „na godzinę” i bez „cofnij”. Całe żądanie jest zawsze widoczne. |
| `ContextCells`, kontekst | [Context Window](https://www.affectui.com/components/context-window) | `ContextPanel.tsx` zamiast paska i listy; przycisk „Skondensuj rozmowę” i dopiski idą jako `children` | `contextView()` bez zmian | Kolor ma tylko rozmowa, reszta to szarości (dotychczasowa zasada panelu). Bez usuwania plików z kontekstu. |
| `CondensedBar`, kondensacja | [Context Compaction](https://www.affectui.com/components/context-compaction) | czat: część `compaction` w `AnswerParts.tsx` | `CompactionBlock` | Jedna linia i pasek zamiast całej karty z listą wpisów. |
| `WaitingList`, czeka na Ciebie | [Agent Inbox](https://www.affectui.com/components/agent-inbox), układ wiersza jak w [Away Summary](https://www.affectui.com/components/away-summary) | góra listy Sesji (etap 4), miejsce z makiety `wyglad-2` | sesje w stanie „czeka” | Wiersz otwiera sesję. Zgody nie da się dać z listy, bo nie widać tam całego żądania. |

### Co zmieniło się przy wpinaniu w czat

- `WorkTrail` przyjmuje w tytule linki do sesji, znak stanu i zwykłą treść zamiast kroków (widok „Pełny”). Zwija się tak jak karty.
- `HelperGroup` jest też dla jednego pomocnika, żeby nie było dwóch wyglądów. Do czterech wierszy jest otwarta od razu, a w widoku „Pełny” praca stoi pod wierszem (`detail`).
- `ConsentCard` ma „Pokaż pełne żądanie” (otwarte, gdy krótki tekst coś pomija), „Pokaż diff” w kafelku i zdanie o „Zawsze” z `alwaysText`. Linia po odpowiedzi to osobny `ConsentAnswer`.
- `WaitingList` (etap 4): czas stoi w pierwszym wierszu obok nazwy i projektu, żeby pytanie miało całą szerokość. Nazwa jest ucinana ostatnia. Buźka kiwa jak w drzewie.
- Sceny „element: …” zostają, bo pokazują stany, których czat na danych pokazowych nie ma.

### Dla sesji, która będzie wpinać

- `ConsentCard`: gdy hamulec coś zatrzymał, jako `request` podaj `approvalSummary()`, nie `approvalText().text`, bo ten drugi powtarza cele z listy „Co się stanie”.
- `ConsentCard` sam nie ogranicza swojej wysokości. Przewija się tylko żądanie (do 132 px), lista celów hamulca nie. W niskim kafelku trzeba zostawić dzisiejsze przewijanie `.approve-bar`.
- `ContextCells` nie ma ramki ani tła: bierze je z panelu `.cx-ctx`.
- `HelperGroup` i `WorkTrail` pamiętają, co było przy pierwszym pokazaniu, i tylko nowe wiersze wchodzą z ruchem. Potrzebują stałego `key` na czas odpowiedzi.
- `WaitingList` dostaje wiersze już posortowane, a czas już napisany słowami.
- Po wpięciu usuń stare style i dopisz element do `docs/UI.md`. Scenę „element: …” można wtedy skasować, jeśli ekran pokazuje te same stany.

## Obejrzane i nie robimy

| Element | Podgląd | Do czego byłby w Desku | Dlaczego nie |
| --- | --- | --- | --- |
| Agent Tree (karty) | [podgląd](https://www.affectui.com/components/agent-tree) | rój, Sesje | Rój ma własny schemat, a Sesje własne drzewo. Wzięliśmy z niego tylko linie. |
| Reasoning Summary | [podgląd](https://www.affectui.com/components/reasoning-summary) | podsumowanie czasu odpowiedzi | Desk zna czas myślenia i poleceń, ale nie czytania i szukania. Podział byłby nieprawdziwy. |
| Trace Waterfall | [podgląd](https://www.affectui.com/components/trace-waterfall) | oś czasu pracy | Jak wyżej: brak czasu i kosztu pojedynczych kroków. |
| Blocked on You | [podgląd](https://www.affectui.com/components/blocked-on-you) | ile agenci czekali | Desk nie zbiera takiej historii. Byłby to nowy ekran. |
| Away Summary | [podgląd](https://www.affectui.com/components/away-summary) | „gdy Cię nie było” | Strona rano na Starcie robi to samo i więcej. |
| Running Now | [podgląd](https://www.affectui.com/components/running-now) | stan pracy w nagłówku | Mają to pasek stanu i panel „Co działa w tle”. Wstrzymywanie zadań to nowa funkcja. |
| Agent Queue | [podgląd](https://www.affectui.com/components/agent-queue) | kolejka | To kolejka maszyn z przepustowością. Nasza kolejka to wiadomości i ma swój wygląd z makiety. |
| Agent Task Log | [podgląd](https://www.affectui.com/components/agent-task-log) | tablica zadań | Desk nie ma tablicy zadań z numerami i priorytetem. |
| Tool Activity | [podgląd](https://www.affectui.com/components/tool-activity) | użycie narzędzi po dniach | Nie ma takich danych ani ekranu. |
| Inline Diff | [podgląd](https://www.affectui.com/components/inline-diff) | poprawki w tekście | Dotyczy prozy przyjmowanej słowo po słowie. Desk pokazuje zmiany w kodzie. |
| Response Stream | [podgląd](https://www.affectui.com/components/response-stream) | przerwana odpowiedź | Czat ma już pisanie na bieżąco, „Przerwano” i kolejkę. „Dokończ od tego słowa” to nowa funkcja. |
| Chat Composer | [podgląd](https://www.affectui.com/components/chat-composer) | pole pisania | Zaakceptowana makieta ma pole z AI Elements ze wszystkimi naszymi przyciskami. |
| Model Picker | [podgląd](https://www.affectui.com/components/model-picker) | wybór modelu | Nasz ma też konta, limity, ranking i Kierownika. Kreski szybkości i jakości warto rozważyć przy etapie okna modeli. |
| Usage Meter | [podgląd](https://www.affectui.com/components/usage-meter) | limity | Podział na kategorie nie pasuje do okien limitu, które podają dostawcy. |

Reszty katalogu (ponad 340 pozycji, z tego 266 płatnych) nie otwieraliśmy pojedynczo. Odpadła po nazwie na [liście](https://www.affectui.com/components): wykresy i analizy przebiegów, całe ekrany i bloki, ilustracje, gradienty i poświaty (zakazane w UI.md), części do CRM, poczty i płatności. Zwykłe części (tabela, kalendarz, paleta) mamy z coss ui.

## Sprawdzone

- 27 stanów w szerokim (680 px) i wąskim (300 px) miejscu, po polsku i angielsku, ciemny i jasny, trzy szerokości okna.
- 12 motywów: najniższy kontrast tekstu 6,1 : 1.
- Żywa strona w Chrome: w spoczynku żadnej animacji, podczas pracy tylko znaki stanu i buźka, przy „Ogranicz ruch” nic.
- Tabulator w prośbie o zgodę: żądanie, Zezwól, Zawsze, Odrzuć, z widocznym fokusem.

Po wpięciu w czat (etap 3): te same stany w prawdziwym czacie i w kafelku Sesji, w Chrome i w WebKit.
