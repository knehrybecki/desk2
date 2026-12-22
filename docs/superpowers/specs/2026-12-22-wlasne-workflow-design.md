# Własne workflow opisywane słowami

Data: 2026-12-22. Gałąź: `feat/desk2-custom-workflows`. Stan: zaakceptowany przez właściciela 2026-12-22. Etapy 1 i 2 gotowe, etap 3 przed nami.
Makieta: https://claude.ai/artifact/88Zi2kzq7nadAx2U7KJhTn (4 ekrany, dane przykładowe).

## Po co

Właściciel chce zostawiać agentów na noc, ale z konkretnym, przez siebie wymyślonym sposobem pracy i komunikacji. Obecne „Zadania” tego nie dają: przyjmują sam cel, a Desk sam decyduje, jak go podzielić.

Słowa właściciela:

- „chcę mieć odpaloną sesję i tam piszę, aby stworzyć workflow, który sobie wymyślę”
- „mają być customowe, a ja będę opisywał słownie, jak ma jakiś workflow działać” (nie gotowe workflow)
- „workflow może być ogromny, a to, co piszę, to małe przykłady”
- „jak jeden jest bliski końca limitu, to rzuca prompta do drugiego, co ma dokończyć, i tak w kółko w pętli”
- workflow tworzy „jakiś agent z projektu, bo zazwyczaj do tego się będą odnosić”
- „i to zobrazujemy jakoś”

## Cele

1. Właściciel opisuje workflow zwykłymi słowami w dowolnej sesji projektu. Agent tej sesji go układa, a Desk pokazuje schemat i zasady.
2. Uczestnicy to prawdziwe sesje Deska: widać je, można do nich wejść i coś dopisać.
3. Desk, a nie model, pilnuje kolejności, pętli, limitów i końca.
4. Workflow przetrwa noc: zmianę konta przy limicie, odnowienie limitu, restart Deska, zablokowany ekran.
5. Schemat na żywo pokazuje, kto pracuje, co komu przekazał i co czeka na właściciela.

## Poza zakresem

- Gotowe workflow, szablony, galeria i edytor przeciągania klocków. Zmiany też robi się słowami.
- Push, wydania i wdrożenia z workflow.
- Sesje na zdalnych serwerach.
- Podgląd workflow w telefonie (osobny etap, po tym projekcie).

## Czego unikamy

- Ekranu, który trzeba rozumieć, żeby zacząć. Nazwy klocków nie pojawiają się w interfejsie.
- Nocy zmarnowanej po cichu: każde zatrzymanie ma powód widoczny rano.
- Dwóch silników obok siebie. Po etapie 3 zostaje jeden.

## Podejścia

| Sposób | Zaleta | Wada |
|---|---|---|
| **1. Agent układa z klocków, Desk pilnuje (wybrane)** | kolejności pilnuje program, nie model; korzysta z części obecnego silnika | działa tylko to, na co jest klocek |
| 2. Jedna sesja dyryguje resztą według opisu | najszybsze, przyjmie każdy pomysł | dyrygent zużywa limit całą noc; gdy się pogubi, stoi wszystko |
| 3. Agent pisze skrypt | dowolna logika | nieczytelny, trudny do narysowania, w nocy działa kod napisany przez agenta |

Właściciel wybrał 1 z klockiem „lider”, z zastrzeżeniem: żadnych gotowych workflow, tylko własne, opisywane słownie.

## Jak to działa dla właściciela

1. Pisze w sesji, np. „zrób workflow na noc, jedna sesja szuka błędów…”.
2. Agent dopytuje tylko o to, czego nie da się rozsądnie założyć. Własne założenia wymienia nad schematem.
3. W rozmowie pojawia się karta: nazwa, schemat, cztery zasady (zmiana konta, koniec, co gdy utknie, main) oraz „Uruchom teraz” i „O godzinie…”.
4. Poprawki pisze pod spodem, a karta się odświeża.
5. Po uruchomieniu ekran Workflow pokazuje schemat na żywo. Kliknięcie sesji pokazuje, co robi, i pozwala ją otworzyć.
6. Na koniec widzi, co jest gotowe do scalenia i jakie decyzje czekają.

## Klocki (wewnętrzne)

| Klocek | Znaczenie |
|---|---|
| rola | sesja: nazwa, agent, konta w kolejności, instrukcja, kopia kodu, prawa (czyta / zmienia) |
| połączenie | od roli do roli, dla konkretnego wyniku (np. `ok`, `nie-przeszlo`); może iść wstecz i tworzy wtedy pętlę |
| dla każdego | osobna sesja na każdą pozycję listy, z limitem sesji naraz |
| lider | rola, która w trakcie sama dodaje zadania dla innych ról, w granicach limitów |
| zmiana konta | próg (domyślnie 90%) i kolejność kont |
| koniec | godzina, liczba rund, liczba rund bez nowych pozycji |
| gdy utknie | `odloz` (domyślnie), `zapytaj` (powiadomienie i telefon przez istniejące `agent_calls`), `zdecyduj` |
| main | `czeka-na-wlasciciela` (domyślnie) albo `scal-po-sprawdzeniu`, tylko gdy właściciel to napisał |

Workflow z pętlą bez warunku końca dostaje domyślny: 2 rundy bez nowych pozycji albo 8 godzin. Karta to pokazuje.

## Zapis i narzędzia agenta

- Definicja: `<projekt>/.desk/workflows/<id>.json`, z numerem wersji formatu. Leży w projekcie, więc następny agent ją znajdzie i zmieni.
- Przebiegi, dziennik i stan: katalog danych Deska, nie projekt.
- Nowe narzędzia Desk MCP:
  - `workflow_guide` (odczyt): opis klocków i formatu, pobierany dopiero, gdy agent układa workflow;
  - `workflow_draft`: zapisuje definicję i pokazuje kartę. Błędy zwraca prostymi zdaniami, żeby agent sam je poprawił. Niczego nie uruchamia;
  - `workflow_report`: sesja roli oddaje wynik, podsumowanie, listę pozycji albo pytanie;
  - `workflow_add_tasks`: tylko dla lidera.
- Uruchamia wyłącznie kliknięcie właściciela. Dotyczy ono wersji pokazanej na karcie (Desk zapamiętuje jej skrót). Jeśli plik się potem zmieni, potrzebne jest nowe kliknięcie.

## Sesje i przekazywanie pracy

- Rola to zwykła sesja Deska (`open_session`, tmux), oznaczona nazwą workflow i zgrupowana na liście Sesji. Rola trzyma tę samą sesję między rundami; „dla każdego” otwiera nową na pozycję.
- Koniec tury Desk poznaje po stanie z hooków (Claude) i po zapisie rozmowy (Codex, Gemini), tak jak `mirror`.
- Sesja kończy pracę przez `workflow_report`. Gdy tura się skończy bez raportu, Desk przypomina najwyżej dwa razy, a potem traktuje rolę jak zablokowaną.
- Desk wkleja następnej sesji prompt: instrukcja roli, przekazana treść i miejsce pracy. Treść od innego agenta jest oznaczona jako dane, jak dziś w `orchestrator.rs`.
- Gdy właściciel sam pisze w sesji roli, Desk czeka, aż ta tura się skończy, i dopiero wtedy wkleja swoje.
- Role mogą dzielić kopię kodu (np. „naprawia” i „sprawdza”), ale zmienia ją naraz tylko jedna. Sesje „dla każdego” mają osobne kopie, a łączy je rola sprawdzająca.
- Po sprawdzonej pozycji Desk robi commit w kopii. Rano jedna pozycja to jeden commit.

## Limity kont

- Desk czyta zużycie konta co minutę (`usage_for_account`). Odczyt istnieje tylko dla Claude i Codex. Inni agenci zmieniają konto dopiero po błędzie limitu.
- Po przekroczeniu progu Desk czeka na koniec tury i prosi sesję o prompt dla następcy: co zrobione, co zostało, od czego zacząć. Przy 97% nie czeka.
- Następne konto dostaje ten prompt w tej samej kopii kodu. Gdy poprzednie nie zdążyło go napisać, Desk składa go z ostatnich wiadomości i `git status`.
- Konto po odnowieniu limitu wraca do kolejki. Praca przechodzi na nie przy następnym progu, więc konta zmieniają się w kółko.
- Gdy wszystkie konta są wyczerpane, workflow śpi do najbliższego odnowienia i sam rusza dalej.

## Noc

- **Blokada:** dziś zablokowany Desk odmawia otwarcia sesji. Workflow uruchomiony przez właściciela może po zablokowaniu otwierać sesje ze swojej definicji i do nich pisać. Człowiek przy klawiaturze nadal nie może nic.
- **Usypianie:** na czas przebiegu Desk włącza istniejące „nie usypiaj” (`coffee`) i potem przywraca poprzednie ustawienie. Przy starcie na baterii karta ostrzega.
- **Restart Deska:** stan zapisuje się po każdym zdarzeniu. Sesje tmux żyją dalej, więc Desk się do nich podłącza i kontynuuje bez kliknięcia. Gdy sesja zniknęła, otwiera nową z promptem dla następcy.
- **Restart Maca:** przebieg czeka na „Wznów”, bo sesji już nie ma, a Desk jest zablokowany.
- **Prośba o uprawnienie:** sesje działają w trybie ustawionym w Opcjach. Jeśli mimo to pojawi się pytanie, obowiązuje „gdy utknie”.
- **Zablokowana rola** to: pytanie w raporcie, brak raportu po dwóch przypomnieniach, 15 minut bez aktywności albo 3 błędy z rzędu.

## Ekrany

Wygląd pochodzi z ekranu Workflow w klikalnym prototypie (https://claude.ai/artifact/LsYgFUbrZXKQVeMsaLrAyT), który właściciel wolał od pierwszej wersji tej makiety: karty sesji z logo i statusem, łączenia z ruchem tam, gdzie trwa praca, kropkowane tło, Bus po prawej. Style i układ kart są już w repo, w `apps/desktop/src`: `styles/workflow.css`, `routes/dc/workflow.tpl.html`, `routes/workflowModel.ts`.

- **Karta w rozmowie** (makieta 1). W widoku terminala zamiast niej pojawia się powiadomienie z odnośnikiem do ekranu Workflow.
- **Ekran Workflow** (makiety 2 i 3):
  - nazwa u góry rozwija listę workflow projektu i „Opisz nowy”; obok „Wstrzymaj”, „Zatrzymaj”, „Zmień słowami”;
  - schemat na żywo. Pętle to linie przerywane z podpisem, karta pokazuje limit konta. Układ liczy Desk. Przy „dla każdego” widać do 6 sesji, reszta jest zwinięta w jedną kartę;
  - kliknięcie karty pokazuje pod schematem, co ta sesja robi, i ostatnie linie z terminala. Stamtąd „Dopisz tej sesji” i „Otwórz sesję”;
  - na dole lista pozycji z bieżącej rundy albo kopie kodu;
  - Bus agentów: wszystko, co sesje sobie przekazują. „Pytania” to sprawy odłożone dla właściciela, z odpowiedziami do wyboru. Pole na dole pisze do wszystkich albo do wybranej sesji.
- **Po zakończeniu** (makieta 4): ten sam ekran. Ostatnia karta to właściciel ze „Scal do main”, pod schematem są poprawki, a w Busie otwarte pytania.
- „Sub-agenci jednego agenta” działa tak jak w prototypie. Etap 1 go nie obejmuje.
- „Zmień słowami” otwiera sesję, która ułożyła workflow, a gdy jej nie ma, nową sesję w projekcie z dołączoną definicją. Zmiana działającego workflow wchodzi od następnego kroku, po kliknięciu „Zastosuj”.
- „Scal do main” najpierw łączy zmiany w osobnej kopii i uruchamia testy (istniejąca bramka z `manager.rs`). Potem scala lokalnie, bez push. Gdy testy nie przejdą albo w main są kolidujące, niezapisane zmiany, nic nie robi i mówi dlaczego.

## Co z „Zadaniami”

- Ekran Workflow zastępuje „Zadania” w menu i w oknie nowej rozmowy. „Zadania” na ekranie Start to coś innego (GitHub, Linear, CRM) i zostają.
- Stare zapisy w `workflows.json` zostają na dysku, ale Desk ich nie pokazuje.
- Trzy wbudowane szablony i stary kod ekranu znikają po etapie 3.

## Etapy

Każdy etap da się używać osobno.

**Etap 1: opisujesz i działa.** Gotowe, gdy:
- [x] Opis w sesji kończy się kartą ze schematem i zasadami, a poprawka słowami zmienia kartę.
- [x] „Uruchom teraz” otwiera prawdziwe sesje. Można do nich wejść i pisać.
- [x] Workflow z trzema rolami i dwiema pętlami przechodzi co najmniej 2 rundy na prawdziwych agentach.
- [x] Workflow sam się kończy na każdym z trzech warunków końca.
- [x] Zablokowana sprawa trafia do „Pytań” w Busie, a reszta idzie dalej.
- [x] Schemat na żywo pokazuje pracującą sesję, rundę i przekazane wiadomości.
- [x] „Zadania” zniknęły z menu.

Sprawdzone 22.12.2026 w próbnym Desku na repo z trzema podłożonymi błędami, na prawdziwych sesjach Claude: karta po 45 s, poprawka po 15 s; trzy role, trzy rundy, trzy błędy naprawione w osobnych commitach; pętla „do poprawy”, pytanie i odpowiedź w drugim przebiegu; koniec po rundzie bez nowych spraw, po liczbie rund i o godzinie (6 s po czasie, po dokończonej turze). Nie sprawdzone na żywo: role Codex i Gemini.

**Etap 2: wytrzymuje noc.** Gotowe, gdy:
- [x] Przy progu limitu drugie konto kończy zaczętą pracę, a po odnowieniu pierwsze może ją przejąć z powrotem.
- [x] Przy wyczerpaniu wszystkich kont workflow śpi i sam rusza po odnowieniu.
- [x] Restart Deska w trakcie nie gubi ani nie powtarza kroku.
- [x] Zablokowany Desk nie zatrzymuje workflow.
- [x] Start o wybranej godzinie działa, jednorazowo i codziennie.

Sprawdzone 22.12.2026 w próbnym Desku na prawdziwych sesjach: start o ustawionej minucie przy zablokowanym Desku; Codex z wyczerpanym limitem oddał sprawę Claude po 44 s, a ten znalazł trzy podłożone błędy i naprawił je w osobnych commitach; Desk ubity w środku tury wrócił do tej samej sprawy, a sesja odcięta od jego narzędzi oddała wynik tekstem; Claude przerwany w połowie pracy napisał opis dla następcy; bez wolnego konta workflow zasnął z podaną godziną i sam ruszył na pierwszym koncie. W próbie progi były obniżone, a powrót limitu udawany. Blokada była włączona bez zasłaniania ekranu, żeby nie zająć komputera właściciela. Nie sprawdzone na żywo, tylko testami: start codzienny, praca Gemini po przejęciu (próbny folder nie miał jego zaufania), restart Maca, usypianie. Prawdziwa noc jeszcze przed nami.

**Etap 3: duże workflow i poranek.** Gotowe, gdy:
- [ ] Lider rozdaje zadania w trakcie, a limit sesji naraz jest zachowany.
- [ ] „Dla każdego” uruchamia osobne sesje z osobnymi kopiami, a ich zmiany łączą się w jedną.
- [ ] Rolą może być już otwarta sesja, gdy właściciel wskaże ją w opisie.
- [ ] Ekran po zakończeniu pozwala odpowiedzieć na pytania i scalić do main po testach.
- [ ] Stary silnik, stary ekran i szablony są usunięte.

## Sprawdzanie

- Silnik: testy na atrapie hosta, jak dziś w `orchestrator.rs`, z udawanym zegarem i udawanymi limitami. Pokrywają pętle, każdy warunek końca, zmianę konta, restart w każdym stanie i blokadę.
- Definicje: test, że nieznany klocek, brakująca rola i pętla bez końca dają zrozumiały komunikat.
- Każdy etap: przeklikanie w Desk Dev i jeden przebieg na prawdziwych agentach. Etap 2 kończy prawdziwa noc.

## Zostaje dla budującego

- Czy rozbudować `orchestrator.rs`, czy napisać nowy moduł i przenieść do niego wspólne części (kopie kodu, limity, dziennik, bramka). Warunek: na końcu jest jeden silnik.
- Dokładne pola JSON, nazwy typów w `packages/protocol` i algorytm układania schematu.
- Tłumaczenia angielskie (aplikacja ma polski i angielski).

## Decyzje podjęte za właściciela

1. Domyślnie nic nie trafia do main bez kliknięcia.
2. Domyślny koniec pętli: 2 puste rundy albo 8 godzin.
3. Próg zmiany konta 90%, najwyżej 3 sesje naraz. Oba można zmienić słowami.
4. Po restarcie Deska workflow rusza sam, po restarcie Maca czeka na kliknięcie.
5. Działający workflow może otwierać swoje sesje także przy zablokowanym Desku.
6. „Zadania” znikają z menu.

## Ograniczenia

- Odczyt limitu bywa opóźniony. Gdy konto stanie przed progiem, działa zmiana po błędzie limitu.
- Agenci dostają na noc szerokie prawa na koncie właściciela. Osobna kopia kodu chroni main, ale nie jest piaskownicą.
