import type { EveningMorning, EveningStep, Notice } from "@desk2/protocol";
import type { MorningActs } from "@/routes/startMorning";

const hour = (h: number, m: number) => Math.floor(new Date().setHours(h, m, 0, 0) / 1000);
const done = (id: string, chat: string, name: string, project: string, agent: string, at: number, text: string): EveningMorning["results"][number] => ({
  id, chat, name, project, agent, at, text, kind: "finished", child: false, command: "", answers: [], request: "", via: "chat", cut: false, fresh: false, done: null,
});
const RESULTS = [
  done("r1", "shop-cart", "Poprawka koszyka", "/sklep-online", "claude", hour(2, 52), "Rabat 10% odejmuje się teraz od sumy w koszyku. Zamówienie próbne przeszło."),
  done("r2", "blog-form", "Formularz kontaktowy", "/blog-ogrodniczy", "codex", hour(2, 20), "Formularz wysyła wiadomość i pokazuje potwierdzenie."),
  done("r3", "talk:photos", "Kopie zdjęć", "", "claude", hour(1, 40), "Znalazłem 214 powtórzonych zdjęć. Niczego jeszcze nie skasowałem."),
  done("r4", "shop-text", "Opisy produktów", "/sklep-online", "gemini", hour(1, 15), "Gotowe są opisy 18 produktów."),
  done("r5", "bot:mail", "Listonosz", "", "bot-blob-yellow", hour(0, 30), "4 zgłoszenia, żadne nie jest pilne."),
];
const MORE = ["Ikony kategorii", "Wyszukiwarka lekcji", "Zestawienie miesięczne"].map((name, i) => done(`m${i}`, `more-${i}`, name, "/kurs-jezykowy", "claude", hour(0, 20 - i), "Zrobione."));
const STEPS: EveningStep[] = [
  { is: "moved", at: hour(1, 20), chat: "course-lessons", name: "Lekcje do powtórki", agent: "claude", project: "/kurs-jezykowy", from: "claude-default", to: "claude-2" },
  { is: "tests", at: hour(3, 5), chat: "course-lessons", name: "Lekcje do powtórki", agent: "claude", project: "/kurs-jezykowy", root: "/kurs-jezykowy", branch: "lekcje", attempt: 1, tests: ["Testy przeglądarki"], now: "passed" },
];

/** The page of the morning in the preview: `#/…?evening=morning|morning-many|morning-stopped|morning-quiet|morning-empty`. */
export function morningFixture(which: string): EveningMorning | undefined {
  if (!which.startsWith("morning")) return undefined;
  const page = (results: EveningMorning["results"], steps: EveningStep[]): EveningMorning => ({ since: hour(0, 0) - 5_400, ended: hour(7, 0), results, steps });
  if (which === "morning-empty") return page([], []);
  if (which === "morning-quiet") return page(RESULTS.slice(0, 2), []);
  if (which === "morning-many") return page([...RESULTS, ...MORE], STEPS);
  if (which === "morning-stopped") return page([RESULTS[0], RESULTS[3]], [...STEPS, { is: "said", at: hour(3, 52), battery: true }]);
  return page(RESULTS, STEPS);
}

type Row = Pick<Notice, "id" | "chat" | "kind" | "name" | "text"> & Partial<Notice>;
type Question = (id: string, chat: string, name: string, project: string, agent: string, minutes: number, text: string, options: [string, string][]) => Notice;

/** What waits on that page: `notices=morning|morning-many|morning-stopped`. */
export function morningNotices(which: string, row: (n: Row, minutes: number) => Notice, question: Question): Notice[] {
  const ask = (id: string, name: string, project: string, agent: string, text: string, answers: [string, string], why: string) =>
    question(id, `chat-${id}`, name, project, agent, 90, text, [[`${answers[0]} (zalecane)`, why], [answers[1], ""]]);
  const usual = [
    ask("q1", "Raty w kursie", "/kurs-jezykowy", "codex", "Pokazać raty także w koszyku?", ["Pokaż", "Tylko przy kursie"], "Bez tego widać je dopiero na końcu."),
    ask("q2", "Mapa z trasą dnia", "/planer-podrozy", "gemini", "Jak opisać miejsca na mapie?", ["Krótka nazwa", "Nazwa i godziny"], "Dłuższe opisy nachodzą na siebie."),
    ask("q3", "Poprawka koszyka", "/sklep-online", "claude", "Pokazać rabat też na liście?", ["Tylko w koszyku", "W obu miejscach"], "Na liście brakuje miejsca na telefonie."),
  ];
  const publish = question("c1", "chat-page", "Strona kursu", "/kurs-jezykowy", "claude", 70, "Opublikować nową stronę kursu?", [["Opublikuj", "Zobaczą ją wszyscy odwiedzający."], ["Nie teraz", ""]]);
  const terminal = row({ id: "t1", chat: "chat-t", kind: "approval", name: "Testy zakupu", project: "/kurs-jezykowy", agent: "claude", text: "Prosi o zgodę na polecenie.", command: "npm run test:zakup", via: "terminal", request: "" }, 50);
  if (which === "morning-many") {
    return [
      ...usual,
      ask("q4", "Lekcje do powtórki", "/kurs-jezykowy", "claude", "Ile powtórek dziennie na początek?", ["Pięć", "Dziesięć"], "Tyle zajmuje jedna lekcja."),
      ask("q5", "Ikony kategorii", "/sklep-online", "gemini", "Który zestaw ikon?", ["Liniowe", "Pełne"], "Pasują do reszty strony."),
      ask("q6", "Zestawienie miesięczne", "/raporty", "codex", "Kwoty z groszami?", ["Bez groszy", "Z groszami"], "Tabela mieści się na jednej stronie."),
      publish,
      row({ id: "c2", chat: "chat-server", kind: "approval", name: "Poprawka koszyka", project: "/sklep-online", text: "Chce wysłać nową wersję na serwer testowy.", command: "npm run deploy -- --env test" }, 40),
      question("o1", "chat-home", "Nowa strona główna", "/sklep-online", "claude", 30, "Który układ strony głównej?", [["Układ A", "Duże zdjęcie na górze."], ["Układ B", "Lista kategorii na górze."]]),
      terminal,
    ];
  }
  if (which === "morning-stopped") {
    return [
      { ...row({ id: "s1", chat: "chat-bugs", kind: "failed", name: "Nocne błędy", project: "/sklep-online", text: "Naprawione 3 z 5 błędów, 2 czekają." }, 0), at: hour(2, 14) },
      { ...row({ id: "s2", chat: "chat-tests", kind: "failed", name: "Raty w kursie", project: "/kurs-jezykowy", agent: "codex", text: "Testy nadal padają po 3 próbach agenta." }, 0), at: hour(4, 10), part: "earlier", done: "", stands: true },
      ...usual.slice(0, 2),
    ];
  }
  return [...usual, publish, terminal];
}

/** The preview has no sessions behind its notices. */
export const morningFixtureActs: MorningActs = {
  spent: async (slug) => (slug === "chat-bugs" ? "claude-default" : null),
  finish: async () => true,
  undo: () => true,
};
