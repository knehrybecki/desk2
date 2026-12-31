// What a person does, step by step. Every step is a picture, and a step that cannot be done is a finding of its own.
import { ACCOUNT, clear, click, hover, key, pass, type, typeHere } from "./steps.mjs";

const N = "?notices=none";
const path = (id, screen, at, steps, more = {}) => ({
  // After a step that cannot be done the rest would show something else, so the path ends there.
  id: `ścieżka: ${id}`, kind: "path", screen, group: "ścieżki", at, weight: steps.length, chain: true, ...more,
  states: [{ name: "0. początek" }, ...steps.map(([name, ...acts], i) => ({ name: `${i + 1}. ${name}`, steps: acts }))],
});
const FIELD = "Treść wiadomości";

export const PATHS = [
  path("wysłanie wiadomości i odpowiedź", "rozmowa", `/rozmowa${N}`, [
    ["otwarta rozmowa", click("Filtry zamówień")],
    ["wpisana wiadomość", type(FIELD, "Dodaj test")],
    ["wysłana", key("Enter", { wait: 100 })],
    ["agent pracuje", pass(1500)],
    ["odpowiedź gotowa", pass(12000)],
  ]),
  path("odpowiedź na pytania agenta", "rozmowa", `/rozmowa${N}`, [
    ["otwarta rozmowa", click("Filtry zamówień")],
    ["agent pyta", type(FIELD, "Zadaj mi pytania"), key("Enter", { wait: 2000 })],
    ["pierwsza odpowiedź", click("css:.question-option >> 1 Redis")],
    ["druga odpowiedź", click("css:.question-option >> 1 24 godziny")],
    ["pytania odrzucone", click("Odrzuć")],
  ]),
  path("zgoda na polecenie", "rozmowa", `/rozmowa${N}`, [
    ["rozmowa czeka na zgodę", click("Kolejka webhooków")],
    ["zgoda dana", click("Zezwól")],
  ]),
  path("zatrzymanie agenta", "rozmowa", `/rozmowa${N}`, [
    ["agent pracuje", click("Filtry zamówień"), type(FIELD, "Dodaj test"), key("Enter", { wait: 1200 })],
    ["zatrzymany", click("Zatrzymaj odpowiedź")],
  ]),
  path("nowa rozmowa", "rozmowa", `/rozmowa${N}`, [
    ["czysta rozmowa", click("Nowa rozmowa w czystym folderze")],
    ["wpisana wiadomość", type(FIELD, "Ułóż plan tygodnia")],
    ["wysłana", key("Enter", { wait: 300 })],
  ]),
  path("szukanie i usunięcie rozmowy", "rozmowa", `/rozmowa${N}`, [
    ["wynik szukania", type("Szukaj rozmowy", "Filtry")],
    ["po usunięciu", hover("css:.conv-main >> Filtry zamówień"), click("Usuń rozmowę Filtry zamówień")],
  ]),
  path("otwarcie i zamknięcie sesji", "sesje", `/sessions${N}`, [
    ["druga sesja", click("css:[data-ctx-slug='acme-crm-wt-codex-1'] .se-item")],
    ["pytanie o zamknięcie", click("css:button[aria-label^='Zamknij i zakończ']", { nth: 1 })],
    ["zamknięta", pass(9000)],
  ]),
  path("przejście po projektach", "sesje", `/sessions${N}`, [
    ["desk_2.0", click("css:[data-ctx-slug='desk_2.0-claude-1'] .se-item")],
    ["shop-frontend", click("css:[data-ctx-slug='shop-frontend-shell-1'] .se-item")],
    ["siatka", click("Wróć do siatki")],
  ]),
  path("zwijanie drzewa", "sesje", `/sessions${N}`, [
    ["bez podsesji", click("Zwiń podsesje: 1")],
    ["projekt zwinięty", click("css:.se-project")],
    ["drzewo ukryte", click("Ukryj drzewo pracy")],
  ]),
  path("nowa sesja", "sesje", `/sessions${N}`, [
    ["wybór agenta", click("Nowa sesja w acme-crm")],
    ["anulowane", key("Escape")],
  ]),
  path("nowy projekt", "sesje", `/sessions${N}`, [
    ["okno", click("Nowy projekt")],
    ["wpisana nazwa", typeHere("sklep-demo")],
    ["anulowane", key("Escape")],
  ]),
  path("szukanie i skok do ekranu", "start", `/${N}`, [
    ["szukanie", click("Szukaj projektów")],
    ["wpisane", typeHere("dock")],
    ["otwarty ekran", key("Enter")],
  ]),
  path("zmiana konta sesji", "sesje", `/sessions${N}`, [
    ["okno konta", click("acme-crm · main · Kolejka webhooków"), ACCOUNT],
    ["anulowane", key("Escape")],
  ]),
  path("zmiana konta na ekranie Konta", "konta", `/accounts${N}`, [
    ["drugie konto aktywne", click("Ustaw jako aktywne")],
    ["automat włączony", click("Przełączaj konta automatycznie")],
  ], { tall: true }),
  path("opcje: język i motyw", "opcje", `/settings${N}`, [
    ["inny motyw", click("Tokyo Night")],
    ["pasek stanu przełączony", click("Pasek stanu")],
    ["większa czcionka", click("Zwiększ czcionkę")],
  ]),
  path("ustawienia: szukanie prowadzi do ustawienia", "opcje", `/settings${N}`, [
    ["wyniki", type("Szukaj ustawień", "monitor")],
    ["wyczyszczone", clear("Szukaj ustawień")],
  ]),
  path("co nowego", "nowosci", `/whats-new${N}`, [
    ["starsza wersja", click("2.0.12")],
    ["rozwinięte poprawki", click("Poprawki")],
    ["powrót do nowych", click("Nowe dla Ciebie")],
  ], { tall: true }),
  path("powiadomienia", "sesje", "/sessions?notices=all", [
    ["skrzynka", click("Powiadomienia")],
    ["zamknięta", key("Escape")],
  ]),
  path("bot: uruchomienie i raport", "boty", `/bots${N}`, [
    ["szczegóły przebiegu", click("Szczegóły przebiegu")],
    ["uruchomiony", click("Uruchom teraz w tle")],
    ["panel zamknięty", click("Zamknij panel")],
  ]),
  path("nowy bot", "boty", `/bots${N}`, [
    ["formularz", click("Nowy bot")],
    ["anulowane", key("Escape")],
  ]),
  path("przegląd: plik z historii", "przeglad", `/przeglad${N}`, [
    ["historia", click("Historia")],
    ["inny commit", click("refactor(webhook): wydziel klienta HTTP")],
    ["plik", click("css:.rv-hist-side .rv-file")],
    ["z powrotem", key("Escape")],
    ["szukanie bez wyniku", type("Szukaj w historii", "zzz")],
  ]),
  path("przegląd: uwaga do linii i commit", "przeglad", `/przeglad${N}`, [
    ["pole uwagi", click("Dodaj uwagę do linii 34")],
    ["wpisana uwaga", typeHere("Tu brakuje testu.")],
    ["opis commita", type("Opis commita", "Pamiętaj filtr zamówień")],
  ]),
  path("workflow: odpowiedź na pytanie", "workflow", `/workflow${N}`, [
    ["krok czeka", click("03")],
    ["odpowiedź", click("200 MB")],
    ["zatrzymanie", click("Zatrzymaj")],
  ]),
  path("rój: przed startem", "workflow", "/workflow?notices=none&swarm=large:plan", [
    ["lista workflow", click("Nocne szukanie błędów")],
    ["podział na części", click("Zwroty biletów")],
    ["mniej naraz", click("Mniej agentów naraz")],
    ["uruchomiony", click("Uruchom")],
  ]),
  path("rój: praca", "sesje", "/sessions?notices=none&swarm=large:work", [
    ["otwarty", click("css:[data-swarm-row] .se-item")],
    ["agenci na liście", click("Rozwiń agentów roju")],
    ["jeden zatrzymany", click("Zatrzymaj: Lista zwrotów")],
    ["wszyscy zatrzymani", click("Zatrzymaj wszystkich")],
    ["wznowieni", click("Wznów wszystkich")],
  ]),
  path("rój: uruchomił Kierownik", "sesje", "/sessions?notices=none&swarm=large:work&manager", [
    ["pod swoim Kierownikiem", click("Rozwiń agentów roju")],
  ]),
  path("rój: kłopoty", "sesje", "/sessions?notices=none&swarm=large:trouble", [
    ["pytanie, test i limit", click("css:[data-swarm-row] .se-item")],
    ["odpowiedziane", click("Tak, oddajemy")],
  ]),
  path("rój: gotowa zmiana", "sesje", "/sessions?notices=none&swarm=large:done", [
    ["do scalenia", click("css:[data-swarm-row] .se-item")],
    ["pliki", click("Zobacz pliki")],
    ["scalone", click("Scal do main")],
    ["cofnięte", click("Cofnij")],
    ["przebieg", click("Przebieg")],
  ]),
  path("rój: trzech agentów", "sesje", "/sessions?notices=none&swarm=small:work", [["otwarty", click("css:[data-swarm-row] .se-item")]]),
  path("rój: dwunastu agentów", "sesje", "/sessions?notices=none&swarm=twelve:work", [["otwarty", click("css:[data-swarm-row] .se-item")]]),
  path("docker: zatrzymanie kontenera", "docker", `/docker${N}`, [
    ["zatrzymany", click("Zatrzymaj acme-crm-api-1")],
    ["logi", click("Logi")],
  ]),
  path("docker: serwer", "docker", `/docker${N}`, [
    ["wybrany", click("Serwer Dockera: Ten komputer"), click("css:.dkr-host >> Produkcja")],
    ["pytanie o zatrzymanie", click("Zatrzymaj acme-crm-api-1")],
    ["pytanie o restart", key("Escape"), click("Restartuj kontener acme-crm-api-1")],
    ["pytanie o wdrożenie", key("Escape"), click("Wdróż")],
    ["menu serwera", key("Escape"), click("Menu silnika Docker")],
    ["usunięcie z listy", click("Usuń serwer z listy…")],
    ["nie odpowiada", key("Escape"), click("Serwer Dockera: Produkcja"), click("css:.dkr-host >> Stary serwer")],
  ]),
  path("automatyzacja: wyłączenie", "automaty", `/automations${N}`, [
    ["wyłączona", click("Poranne podsumowanie")],
    ["historia", click("Historia i opcje")],
  ]),
  path("makieta: ocena", "makiety", `/makiety${N}`, [
    ["otwarta", click("css:.mk-card")],
    ["zamknięta", key("Escape")],
  ]),
  path("makieta: anulowanie", "makiety", `/makiety${N}`, [
    ["otwarta", click("css:.mk-card")],
    ["anulowana", click("Anuluj makietę")],
    ["uwaga", click("Dodaj uwagę")],
    ["bez uwagi", click("css:.art-verdict .btn-ghost")],
    ["lista anulowanych", click("Wróć do wszystkich makiet"), click("Anulowane")],
  ]),
  path("pierwsze kroki", "onboarding", `/onboarding${N}`, [
    ["wygląd", click("css:.onboard-steps button:nth-last-of-type(3)")],
    ["telefon", click("css:.onboard-steps button:nth-last-of-type(2)")],
    ["wstecz", click("Wstecz")],
    ["później", click("Dokończę później")],
  ]),
  path("kończę na dziś", "start", "/?notices=ask", [
    ["okno", click("Kończę na dziś")],
    ["anulowane", key("Escape")],
  ]),
];
