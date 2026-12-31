# Układ i odstępy Deska

Krótkie zasady dla ekranów komputera. Desk to gęste narzędzie: ma pokazać dużo pracy naraz, więc bierze mniejszą połowę skal z wytycznych i nie używa odstępów stron WWW. Telefon ma własną makietę i tu go nie ma.

Tokeny są w jednym miejscu: `packages/ui/src/styles/tokens.css` (`--space-*`, `--text-*`). Pilnuje ich test `apps/desktop/src/lib/layoutSpacing.test.ts`.

## Skala odstępów

`0, 2, 4, 6, 8, 10, 12, 16, 20, 24, 28, 32, 36` px, a dla całych stron i wcięć drzewa także `40, 48, 64, 80`. 1 px to tylko linia.

| Relacja | Odstęp | Skąd |
| --- | --- | --- |
| Ikona i jej napis | 4, 6 albo 8 | [Atlassian](https://atlassian.design/foundations/spacing): 0–8 to ikona z tekstem i wnętrze pól |
| Wnętrze kontrolki | pion 4, 6 albo 8, poziom 8, 10 albo 12 | [Atlassian](https://atlassian.design/foundations/spacing), [Fluent](https://fluent2.microsoft.design/layout) (ma też 10) |
| Kontrolki obok siebie, wiersze listy | 2, 4 albo 8 | [Fluent](https://fluent2.microsoft.design/layout), [Carbon](https://www.carbondesignsystem.com/building-blocks/foundations/spacing/overview) |
| Wnętrze karty i panelu | 12, w Ustawieniach 16 na 20 | [Atlassian](https://atlassian.design/foundations/spacing): 12–24 to wnętrze pojemnika |
| Grupy na ekranie | 20 | [Apple](https://developer.apple.com/design/human-interface-guidelines/layout): rzeczy powiązane razem, grupy osobno |
| Brzeg strony | 20–36, zależnie od szerokości | [Atlassian](https://atlassian.design/foundations/spacing), [Fluent](https://fluent2.microsoft.design/layout) |

Ta sama relacja ma ten sam odstęp na każdym ekranie. 10 px wolno tylko wewnątrz kontrolki. 14 px nie ma w żadnym ze źródeł: użyj 12 albo 16.

## Wspólne krawędzie

- Listy z boku (Sesje, Rozmowy, Boty, Ustawienia): ramki 12 px od brzegu panelu, tekst i nagłówki 20 px. W wąskim oknie 8 i 16.
- Czat: tekst odpowiedzi i tekst w polu pisania zaczynają się na jednej linii.
- Ustawienia: wszystko w zakładce ma jedną lewą i jedną prawą krawędź. Przewija się tylko zewnętrzny panel, bo drugi pasek przewijania w środku zwęża treść i ją przesuwa.
- Wcięcie znaczy „należy do tego wyżej” i rośnie co 16 px.

Skąd: [Apple](https://developer.apple.com/design/human-interface-guidelines/layout) (wyrównanie ułatwia przeglądanie, wcięcie pokazuje hierarchię), [Ant](https://ant.design/docs/spec/layout) i [Ant, wyrównanie](https://ant.design/docs/spec/alignment) (jeden punkt startu dla oka).

## Pismo

| Token | px | Do czego |
| --- | --- | --- |
| `--text-micro` | 11 | liczniki, godziny, stopka |
| `--text-caption` | 11 | dopiski |
| `--text-ui` | 12 | przyciski, opisy |
| `--text-body` | 13 | tekst, nazwy, wiadomości |
| `--text-section` | 14 | nagłówek grupy, treść rozmowy |
| `--text-subheading` | 16 | nazwa w panelu |
| `--text-heading` | 18 | nagłówek okienka |
| `--text-title` | 24 | tytuł ekranu |
| `--text-display` | 24 | ekrany powitalne |

Bez połówek (11,5, 12,5). Zwykły tekst 13 to wartość macOS z [Apple](https://developer.apple.com/design/human-interface-guidelines/typography). Najmniejszy ma 11: 10 jest dozwolone, ale trudniej je przeczytać.

## Rogi

4 skrót i plakietka, 8 przycisk, pole i wiersz listy, 12 karta i menu, 16 okno i duża karta, pełne kropka i przełącznik. Innych nie ma. Pilnuje tego ten sam test.

## Kolory

Tylko role z `tokens.css`. Zielony (`--emerald`) znaczy „działa”, bursztynowy (`--amber`) „czeka albo się kończy”, czerwony (`--rose`) „błąd”.

## Cel kliknięcia

Najmniej 20 × 20 px, zwykły przycisk 28. Gdy rysunek ma być mniejszy (przełącznik, krzyżyk na obrazku), powiększ niewidoczne pole kliknięcia. Skąd: [Apple, dostępność](https://developer.apple.com/design/human-interface-guidelines/accessibility), macOS: 28 zwykle, 20 najmniej.

## Panele i wąskie okno

- **Lista i szczegóły** (Sesje, Rozmowy, Boty, Ustawienia): dwie kolumny obok siebie, lista węższa. Skąd: [Material](https://m3.material.io/foundations/layout/canonical-examples/overview).
- **Panel pomocniczy** (pliki, artefakt, szczegóły bota): najwyżej około jednej trzeciej szerokości, główna treść dostaje resztę. Skąd: [Material](https://m3.material.io/foundations/layout/canonical-examples/overview).
- **Gdy brakuje miejsca**, panel pomocniczy kładzie się na treści, a treść główna się nie zgniata. Dotyczy to prawego panelu i szczegółów bota w oknie do 1000 px. Szczegóły bota są wtedy na początku zamknięte i wracają, gdy okno urośnie. Skąd: [Apple, paski boczne](https://developer.apple.com/design/human-interface-guidelines/sidebars), [Fluent](https://fluent2.microsoft.design/layout) (pokaż i ukryj).
- **Rozmowy i Boty** chowają listę tak jak Sesje: przy 810 px szerokości ekranu lista znika i wysuwa się na treść przyciskiem albo ⌘S. Po poszerzeniu wraca, chyba że właściciel sam ją schował.
- **Lewy pasek**: na wierzchu są Sesje, Rozmowy, Makiety, Boty i Ustawienia oraz Start, bo do nich wraca się przez cały dzień. Reszta jest w „Ekrany”: pliki i git są też w prawym panelu, a konta, serwery czy skille ustawia się rzadko. Każdą pozycję z „Ekrany” można przypiąć w „Edytuj pasek”. Otwarty ekran zawsze widać na pasku, a kropki schowanych pozycji przechodzą na „Ekrany”.
- **Niskie okno**: lewy pasek najpierw oddaje puste miejsce, potem zmniejsza przyciski, potem chowa słowa. Przypięte, które się nie mieszczą, zostają w „Ekrany”.
- **Rój** (kilku agentów nad jednym zadaniem): schemat agentów jest treścią główną, wiadomości panelem pomocniczym.
  - Progi liczą się od miejsca, które dostał ekran roju, nie od okna, bo obok stoi lista sesji. Do 1030 px wiadomości kładą się na schemacie i otwiera je przycisk. Do 760 px opis wybranego agenta i jego terminal stoją jeden pod drugim. Do 560 px kłopoty i fakty gotowej zmiany są w jednej kolumnie.
  - Karty agentów mają 180–208 px szerokości i zawsze 80 px wysokości, czy jest ich trzech, czy dwunastu. Od siedmiu torów pojedyncze części stoją w dwóch kolumnach, jak cegły. Gdy schemat i tak się nie mieści, przewija się tylko on.
  - Części na tych samych plikach stoją w jednej ramce, od lewej do prawej w kolejności pracy.
  - Na telefonie nie ma schematu: agenci są listą w grupach „Czeka na Ciebie”, „Pracuje”, „Czeka”, „Gotowe”, a „Zmiana” lub „Agenci”, „Wiadomości” i „Przebieg” to trzy widoki pod nagłówkiem. Główny przycisk albo pole pisania jest zawsze na dole. Pole dotyku ma tam najmniej 44 px.
- Najmniejsze okno to 800 × 500. Nic nie może być w nim ucięte ani nachodzić na siebie.

## Gdzie źródła się różnią

| Spór | Decyzja | Powód |
| --- | --- | --- |
| Podstawa: Ant 8, Fluent 4, Atlassian i Carbon od 2 | 4, z krokiem 2 przy ikonach | samo 8 nie mieści gęstych list |
| 6 px: jest w Atlassian i Fluent, nie ma w Carbon | jest | wysokość przycisku 28 z wierszem 16 |
| Cel kliknięcia: Fluent 44–48, Apple na macOS 20–28 | 20–28 | Deska obsługuje mysz, nie palec |
| Progi szerokości: podaje je tylko Fluent | próg tam, gdzie treść przestaje się mieścić | panele Deska mają zmienną szerokość, więc szerokość okna mało mówi |

## Wyjątki

Tylko rysunki, w których liczba jest częścią obrazka: miniatury okien, czatu i telefonu, słupki fali głosu, wskaźnik agenta rysowany na ekranie, wcięcie pominiętych wierszy za numerami w podglądzie zmian. Nowy wyjątek dopisz w teście razem z powodem.

Test `layoutSpacing.test.ts` sprawdza wszystkie style i znaczniki aplikacji, więc nowy ekran jest nim objęty od razu. Poza nim jest tylko pasek nad systemem (`bar.css`, `routes/bar.tsx`), który ma własną makietę.

## Co przeczytano

23.12.2026. Ant, Atlassian, Carbon i Fluent zwykłym odczytem. Strony Apple i Material działają tylko ze skryptami, więc otworzyła je przeglądarka bez okna. Progów Material w dp nie odczytano i nie ma ich tutaj.
