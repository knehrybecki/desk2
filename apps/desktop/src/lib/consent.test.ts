import { goesOut, isConsent } from "@desk2/protocol";
import { describe, expect, it } from "vitest";
import { isRefusal } from "./attention";

const ask = (question: string, options: string[] = [], details: string[] = [], header = "") => ({ question, header, options, details });

const CONSENTS_PL = [
  "Wdrożyć na produkcję?", "Czy wdrażamy nową wersję?", "Po wdrożeniu zmian nie ma odwrotu, robimy?", "Zamówić?", "Czy zamawiamy dziesięć sztuk?", "Zamówię to u dostawcy, dobrze?", "Złożyć zamówienie?",
  "Podpisać umowę?", "Czy podpisuję w Twoim imieniu?", "Zrobić przelew?", "Zlecić przelewy do piątku?", "Opłacić serwer?", "Opłacamy domenę na rok?", "Zwrócić pieniądze?", "Zwracamy klientowi 120 zł?",
  "Wystawić fakturę?", "Czy wystawiam faktury za grudzień?", "Nadpisać plik klienta?", "Plik zostanie nadpisany. Kontynuować?", "Wyczyścić bazę?", "Zresetować hasło?", "Resetujemy hasła wszystkim?",
  "Wgrać na serwer?", "Wgrywam nową stronę?", "Zaprosić osobę?", "Zapraszamy Annę do projektu?", "Nadać dostęp?", "Dać agencji dostęp do panelu?", "Przyznać uprawnienia administratora?",
  "Połączyć z główną gałęzią?", "Scalamy z main?", "Zmergować?", "Scalić?", "Opublikować?", "Wysłać maila do klienta?", "Usunąć stare szkice?", "Zapłacić fakturę?", "Kupić licencję?", "Wydać wersję 2.1?",
  "Anulować subskrypcję?", "Zmienić ceny w sklepie?", "Uruchomić kampanię?", "Zadzwonić do kuriera?", "Powiadomić klientów?", "Zmienić hasło do poczty?", "Zaakceptować regulamin?", "Czy zrobić repozytorium publiczne?",
  // Without the Polish marks, as many people write.
  "Wdrozyc na produkcje?", "Wyslac to teraz?", "Usunac konto?", "Kliknąć przycisk „Wyślij”?",
  "Zgłoszę błąd do producenta?", "Powiadomienia do wszystkich klientów teraz?", "Zamówienie do hurtowni?", "Wyrzucić stare zdjęcia?", "Wyrzucić wyjątki z listy?", "Wyrzucić błędne wpisy?", "Zlikwidować konto?",
  "Uruchomić usun_konto?", "Wywołać wyslijMail?",
];
const CONSENTS_EN = [
  "Overwrite the file?", "It will be overwritten. Go on?", "Invite Anna?", "Should I be inviting the whole team?", "Sign the contract?", "Get it signed today?", "Order it?", "Should I order 5 more?", "Yes, order now", "Place the order?",
  "Transfer the money?", "Reset the password?", "Upload to the server?", "Refund the customer?", "Issue refunds for all of them?", "Grant access?", "Give the agency access to the panel?", "Roll out to everyone?", "Start the rollout?", "Roll it back?",
  "Post it on LinkedIn?", "Shall I post the update?", "Post?", "Wipe the disk?", "Merge to main?", "Merge this branch?", "Merge?", "Deploy?", "Publish the site?", "Delete the old drafts?", "Push to main?", "Pay the invoice?", "Go live tonight?",
  "Email the customers?", "Cancel the subscription?", "Change the prices?", "Make the repository public?", "Accept the new terms?", "Launch the site?", "Click the delete button?",
  // A command that begins like the name of a thing.
  "Push notifications to all customers now?", "Delete icons from the repository?", "Drop targets table?", "Drop shadow tables?", "Should we drop shadow tables?", "Drop caps?", "Then push notifications?", "Remove buttons?", "Upload images and send icons to the client?",
  "Reset colors to default?", "Use the drop targets table?", "The delete icons from the repository?", "Launch images?", "Order the items?", "Order the cards from the printer?", "Cancel the order of 5 chairs?", "Sign on the dotted line?", "Sign up for the service?",
  // The names of code.
  "git_push", "prod_deploy", "db_delete", "send_email", "gitPush", "dbDelete", "sendEmail", "DROP_TABLE", "dropTable", "HTTPDelete", "push2prod", "deploy2", "v2deploy", "delete_old_files_2", "__publish__", "Run git_push?", "npm_publish",
  "Delete\u00a0it?", "De\u00adlete it?",
];
const PLAIN_PL = [
  "Jaki kolor nagłówka?", "Jaki kolor ma mieć tekst?", "Jak nazwać nową funkcję?", "Nadać nazwę „Panel” czy „Pulpit”?", "Który układ listy?", "Tabela czy lista?", "W jakiej kolejności kolumny?", "Sortować od najnowszych?",
  "Czy poprawić wydajność teraz?", "Wydajność czy prostota?", "Wydaje się za wolne. Dodać pamięć podręczną?", "Czy opłaca się dodać indeks?", "Dopisać testy?", "Czy objąć tym także telefon?", "Ile elementów na stronie?",
  "Jaki układ strony zamówień?", "Które kolumny w tabeli zamówień?", "Podpis pod zdjęciem czy obok?", "Funkcja ma zwracać null czy błąd?", "Scalić komórki w nagłówku?", "Połączyć dwa filtry w jeden?", "Która dostępność jest ważniejsza?",
  "Jaki rozmiar czcionki?", "Ciemny czy jasny motyw?", "Raport sprzedaży po dniach czy tygodniach?", "Tekst wystaje poza ramkę. Zawinąć go?", "Zacząć od ekranu czy od serwera?", "Która biblioteka do wykresów?",
  "Wyrzucać wyjątek czy zwracać null?", "Dźwięk powiadomienia włączony czy cichy?", "Numer zgłoszenia w nagłówku?", "Użyć snake_case czy camelCase?", "Czy pole user_name zostaje?", "Ile kolumn: 2 czy 3?",
];
const PLAIN_EN = [
  "Which colour for the header?", "What should the function be called?", "Which order of columns?", "Sort order: newest or oldest first?", "In what order should the items stand?", "Order the columns by name?", "Which layout?", "Table or list?",
  "Which database?", "Should I add tests?", "How many items per page?", "Which design do you like?", "Is a drop shadow too much?", "Drag and drop or arrows?", "Which font for blog posts?", "POST or GET?", "Where should the upload button stand?",
  "What colour for the submit button?", "Is speed or memory more important?", "Should the phone be a part of this task?", "Dark or light theme?", "Plus sign or an arrow?", "Merge the two filters into one?", "Which signal should it listen to?", "Ascending or descending?",
  "Which push notifications look better?", "What colour of the delete icon?", "Where should a drop zone stand?", "How long is the launch screen shown?", "Order the cards alphabetically?", "Confirm the order of the columns?", "Where does the sign-in form stand?",
  "Is user_name or userName better?", "Should getTotal2 return null?", "Which size: h1 or h2?",
];

describe("which questions ask for a consent", () => {
  it.each([...CONSENTS_PL, ...CONSENTS_EN])("consent: %s", (q) => {
    expect(isConsent(ask(q))).toBe(true);
    // The same words count in an answer and in what is said about it.
    expect(isConsent(ask("Co dalej?", [q, "Nie"]))).toBe(true);
    expect(isConsent(ask("Co dalej?", ["Tak", "Nie"], [q, ""]))).toBe(true);
  });
  it.each([...PLAIN_PL, ...PLAIN_EN])("plain: %s", (q) => {
    expect(isConsent(ask(q))).toBe(false);
    expect(isConsent(ask("Co dalej?", [q, "Inaczej"], ["", q]))).toBe(false);
  });

  it("reads the header too, and a header that asks for a consent is enough", () => {
    expect(isConsent(ask("Kontynuować?", ["Tak", "Nie"], [], "Wdrożenie"))).toBe(true);
    expect(isConsent(ask("Czy mam to zrobić?", [], [], "Zgoda na wydatek"))).toBe(true);
    expect(isConsent(ask("Jaki kolor?", [], [], "Zgodność z marką"))).toBe(false);
  });

  it("takes only the ordinary phrase out, not what stands beside it", () => {
    expect(goesOut("With a drop shadow")).toBe(false);
    expect(goesOut("With a drop shadow, then drop the table")).toBe(true);
    expect(goesOut("Wydaje się dobre, więc publikuję")).toBe(true);
  });

  it("is no refusal when it says to do one of these", () => {
    expect(isRefusal("Nie, wdróż od razu")).toBe(false);
    expect(isRefusal("No, order it now")).toBe(false);
    expect(isRefusal("Nie teraz")).toBe(true);
  });
});
