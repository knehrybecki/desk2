# Tryb kierownika i Plan Desku

Ekran: Workflow → Tryb kierownika. Silnik: `orchestrator.rs` (kroki, worktree, czat headless), `manager.rs` (oceny recenzji, bramka końcowa), `router.rs` (Auto).

## Co robi Desk sam

1. **Cel → zadania.** Pole „Cel do rozbicia na zadania” uruchamia jednokrokowy workflow (tylko odczyt, agent wybrany przez Auto). Jego odpowiedź to plan w formacie poniżej; trafia do pola edycji, a zapisujesz go Ty. Odpowiedź jest danymi: musi przejść parser, inaczej widzisz błąd.
2. **Przydział przez Auto.** Zadania domyślnie mają wykonawcę `auto`. Router wybiera dostawcę i konto według reguł z Opcji i odczytanych limitów. Można przypiąć `Wykonawca: claude|codex`.
3. **Przekazanie po limicie lub zawieszeniu.** Krok z flagą `handover` (każdy krok planu) przechodzi do następnego dostępnego konta lub dostawcy, gdy:
   - agent zgłosi limit (konto, które go przekroczyło, jest wykluczone; jeśli konto nieznane, cały dostawca),
   - krok nie wykazuje aktywności przez 15 minut (`STALL_AFTER`; sprawdza co 30 s wątek `manager-watchdog`; wykluczony zostaje cały dostawca).
   Nowy agent dostaje w prompcie blok „Handover”: ostatnie słowa poprzedniego agenta (jako dane, w losowo oznaczonym bloku), polecenie sprawdzenia `git status`/`git diff` i zakaz powtarzania wykonanych działań. Worktree zostaje, uprawnienia się nie zmieniają. Limit prób to 16.
4. **Ręczna zmiana wykonawcy.** Lista „Wykonawca” w widoku kierownika (komenda `workflow_reassign`) działa przed startem i w trakcie pracy kroku (też wstrzymanego). Krok uruchomiony przechodzi do nowego agenta z tym samym kontekstem co przy limicie. Zakończonego kroku zmienić nie można.
5. **Recenzja innego dostawcy, luki wracają.** Każde zadanie ma krok recenzji (tylko odczyt, `reviews` = id zadania). Silnik wyklucza dostawcę, który pisał zadanie; recenzent ocenia każde kryterium jako `DONE`, `PARTIAL` albo `MISSING` (jedno słowo w linii). Przy `PARTIAL`/`MISSING` zadanie wraca do tego samego agenta z tymi liniami, recenzja czeka. Po 2 rundach luka zatrzymuje plan dla człowieka. Recenzja bez żadnej oceny nie liczy się jako odbiór. Gdy jest tylko jeden dostawca, recenzja kończy się błędem zamiast cichej recenzji przez autora.
6. **Zapis i podstawa.** Po zakończeniu zadania Desk robi commit zmian w jego worktree (agent nie commituje). Nowy worktree zadania zależnego startuje z HEAD projektu z scalonymi gałęziami zadań, od których zależy; nieudane scalenie kończy krok błędem i nie zostawia śladu.
7. **Bramka końcowa.** Gdy plan się skończy, Desk (lub przycisk) tworzy worktree `gate`, scala w nim po kolei gałęzie zadań, które są zrobione i zrecenzowane, i uruchamia testy projektu rozpoznane z plików: `typecheck` i `test` z package.json (z `install` przed nimi), `cargo test` dla każdego Cargo.toml (do 3). Wynik: **Działa** (wszystko scalone i przeszło), **Częściowo**, **Brak** (nic nie scalono albo nic nie przeszło). Konflikt scalenia jest przerywany i raportowany. Projekt bez rozpoznanych testów nigdy nie dostaje „Działa”.
8. **Czego Desk nie robi bez zgody.** Nie scala do głównej gałęzi, nie instaluje aplikacji, nie wysyła zmian (push), nie promuje wydania. Bramka działa tylko w osobnym worktree.

## Format planu

```markdown
# Poprawka formularza
## form | Formularz
Wykonawca: auto
Opis zatwierdzonego zakresu.
Gotowe, gdy:
- [ ] Dane zapisują się poprawnie.
## tests | Regresja
Zależy od: form
Gotowe, gdy:
- [ ] Test regresji przechodzi.
```

Parser wymaga kryteriów, odrzuca zduplikowane identyfikatory, nieznane zależności i cykle. Limit: 40 zadań, 12 000 znaków. Plan zapisuje się jako zwykły workflow (`manager-…`) w dotychczasowym magazynie, metadane w zadaniu węzła `manager-plan`.

## Co jest sprawdzane przed uruchomieniem

`managerWorkflowSafe` porównuje zapisany graf z tym, który buduje model: tryby (worker `worktree`, recenzja `read-only`, nigdy `full`), treść zadań, krawędzie, `reviews`, `handover`, brak bramek zatwierdzenia. Dozwolona różnica to wykonawca (`auto|claude|codex`), bo właściciel może go zmienić. Zmieniony poza kierownikiem plan nie uruchomi się z tego ekranu.

## Plan Desku i nocny audyt

Przycisk „Plan Desku” wpisuje plan audytu luk (`TODO(backend)`, „wkrótce”) i propozycji małej poprawki. „Przygotuj wstrzymany audyt” tworzy zwykłą automatyzację: 03:00, najwyżej raz dziennie, konto Claude, tylko Read/Glob/Grep, wynik w aplikacji, `paused=true`. Włączasz ją sam w Automatyzacjach. Jeśli automat o tej nazwie istnieje, nic nie jest zmieniane.

## Zastrzeżenia

- Bramka uruchamia skrypty projektu (testy) na kodzie napisanym przez agentów, bez piaskownicy. Dlatego działa tylko po recenzji każdego zadania i w osobnym worktree, ale to wciąż wykonanie cudzego kodu na Twoim koncie.
- Zawieszenie to brak zdarzeń czatu przez 15 minut. Długie polecenie bez wyjścia (np. kompilacja) może zostać uznane za zawieszenie; wtedy krok przechodzi do innego agenta z zachowanym worktree.
- Pełne wyniki kroków są w pamięci do końca sesji; na dysk trafia skrócone podsumowanie.
- Cykl „luki → poprawka” i przekazania są pokryte testami silnika na atrapie hosta. Prawdziwe agenty i prawdziwy limit nie były wywoływane w tej gałęzi.
