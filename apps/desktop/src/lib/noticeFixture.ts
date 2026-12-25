import type { Notice, NoticeAct, NoticeView } from "@desk2/protocol";
import type { PermissionDetails } from "./chatModel";
import { morningNotices } from "./morningFixture";
import { withMute } from "./notices";

/** Sample data of the browser preview: what `inbox.rs` holds in the application. */
const now = Math.floor(Date.now() / 1000);
const row = (n: Partial<Notice> & Pick<Notice, "id" | "chat" | "kind" | "name" | "text">, minutes: number): Notice => {
  const waits = ["approval", "question", "failed", "mockup"].includes(n.kind);
  return {
    project: "", agent: "claude", child: false, command: "", answers: [], request: n.id, via: "chat", cut: false,
    fresh: true, done: null, part: waits ? "waiting" : "finished", card: true, muted: false, ...n, at: now - minutes * 60,
  };
};

const ALL: Notice[] = [
  row({ id: "n1", chat: "crm-queue", kind: "approval", name: "Kolejka webhooków", project: "/acme-crm", text: "Chce uruchomić migrację bazy na serwerze testowym.", command: "pnpm migrate:staging" }, 1),
  row({ id: "n2", chat: "shop-cart", kind: "question", name: "Koszyk na telefonie", project: "/shop-frontend", text: "Czy pokazać koszt dostawy już w koszyku?", answers: ["Tak, pokaż", "Dopiero przy płatności"] }, 3),
  row({ id: "n3", chat: "crm-pdf", kind: "failed", name: "Faktury PDF", project: "/acme-crm", agent: "codex", text: "Skończył się limit konta Codex. Odnowi się o 13:05, 6 z 9 plików jest gotowych." }, 6),
  row({ id: "mockup:orders:2", chat: "mockup:orders", kind: "mockup", name: "Lista zamówień", text: "Agent poprawił makietę i czeka z budową na Twoją decyzję." }, 8),
  row({ id: "n5", chat: "crm-filters", kind: "finished", name: "Filtry zamówień", project: "/acme-crm", agent: "codex", text: "Lista zamówień ma filtr po dacie wysyłki. Testy przeszły." }, 9),
  row({ id: "n6", chat: "shop-contact", kind: "finished", name: "Strona kontaktu", project: "/shop-frontend", text: "Formularz wysyła wiadomość i pokazuje potwierdzenie." }, 12),
  row({ id: "n7", chat: "bot:review", kind: "botReply", name: "Bot przeglądu PR", project: "/acme-crm", agent: "bot-blob-blue", text: "Sprawdził PR #218 i ma dwie uwagi." }, 14),
  row({ id: "n8", chat: "bot:majster", kind: "botReply", name: "Majster", project: "/shop-frontend", agent: "bot-blob-yellow", text: "Naprawił znikający koszyk i otworzył PR #221." }, 18),
  row({ id: "n9", chat: "desk-lead", kind: "summary", name: "Desk 2.0.7", project: "/desk_2.0", text: "Trzy podsesje skończyły, wszystkie zmiany są scalone." }, 25),
];

/** What a silence collects beside the conversations: without cards. */
const NIGHT: Notice[] = [
  row({ id: "w1", chat: "disk:d1", kind: "failed", agent: "", name: "Dysk „Praca” jest odłączony", text: "Wstrzymane sesje: 2. Ruszą same, gdy go podłączysz." }, 40),
  row({ id: "w2", chat: "flow:/shop-frontend\nceny\nceny-0115-0200", kind: "question", agent: "", name: "Ceny w sklepie", project: "/shop-frontend", text: "Które ceny są aktualne: z pliku czy ze sklepu?" }, 95),
  row({ id: "w3", chat: "flow:/acme-crm\nnocne-bledy\nnocne-bledy-0115-0100", kind: "finished", agent: "", name: "Nocne błędy", project: "/acme-crm", text: "Zrobione: 2 rundy pod rząd bez nowych pozycji." }, 180),
  row({ id: "w4", chat: "guardian:", kind: "finished", agent: "", name: "Strażnik Desku", text: "Konto Claude zbliża się do limitu." }, 200),
  row({ id: "w5", chat: "crm-filters", kind: "finished", name: "Filtry zamówień", project: "/acme-crm", agent: "codex", text: "Wersja testowa: Jest gotowa do obejrzenia." }, 210),
].map((n) => ({ ...n, card: false }));

const ASKED: Record<string, PermissionDetails> = {};
/** A question of an agent, with what it says about each answer. Of the window "Done for today" (`ask`, `consent`). */
const question = (id: string, chat: string, name: string, project: string, agent: string, minutes: number, text: string, options: [string, string][]) => {
  ASKED[id] = { id, tool: "AskUserQuestion", summary: JSON.stringify({ questions: [{ question: text, header: "", options: options.map(([label, description]) => ({ label, description })) }] }) };
  return row({ id, chat, kind: "question", name, project, agent, text, answers: options.map(([label]) => label) }, minutes);
};
const EVENING: Notice[] = [
  question("e1", "course-pay", "Płatności w kursie", "/kurs-online", "codex", 32, "Raty od razu czy dopiero od 300 zł?", [["Od 300 zł (zalecane)", "Przy małych kwotach prowizja jest wyższa niż zysk."], ["Od razu", ""]]),
  question("e2", "day-map", "Mapa z trasą dnia", "/mapa-tras", "gemini", 12, "Ile miejsc pokazać na mapie na początku?", [["Najważniejsze (zalecane)", "Wszystkie 64 naraz zasłaniają trasę."], ["Wszystkie", ""]]),
];
const CONSENT: Notice[] = [
  ...EVENING,
  row({ id: "e3", chat: "shop-fix", kind: "approval", name: "Poprawka koszyka", project: "/sklep-online", text: "Chce wysłać nową wersję na serwer testowy.", command: "npm run deploy -- --env test" }, 4),
  question("e4", "shop-text", "Opisy w sklepie", "/sklep-online", "claude", 2, "Opublikować nowe opisy?", [["Opublikuj", "Klienci zobaczą je od razu."], ["Nie teraz", ""]]),
];

/** The whole request behind a notice of the preview. */
export const noticeFixtureAsked = (n: Notice): PermissionDetails | null => ASKED[n.id] ?? { id: n.request, tool: n.kind === "question" ? "AskUserQuestion" : "Bash", summary: n.kind === "question" ? JSON.stringify({ questions: [{ question: n.text, options: n.answers }] }) : JSON.stringify({ command: n.command }) };

/** `#/…?notices=all|two|short|back|night|ask|consent|morning…|none` picks what the preview shows. */
export function noticeFixture(hash = typeof window === "undefined" ? "" : window.location.hash): NoticeView {
  const which = new URLSearchParams(hash.split("?")[1] ?? "").get("notices") ?? "two";
  const rows = which === "none" ? [] : which.startsWith("morning") ? morningNotices(which, row, question) : which === "night" ? NIGHT : which === "ask" ? EVENING : which === "consent" ? CONSENT : which === "all" || which === "back" ? ALL
    : which === "short" ? [row({ id: "n10", chat: "talk:leave", kind: "short", name: "Plan urlopu w sierpniu", text: "Odpowiedź jest gotowa." }, 0)]
      : [ALL[0], ALL[4]];
  return { locked: false, rows, dots: rows.map((r) => r.chat), ...(which === "back" ? { back: [now - 7800, now] as [number, number] } : {}) };
}

/** What Desk does with an act, for the preview alone. */
export function noticeFixtureAct(view: NoticeView, act: NoticeAct): NoticeView {
  const read = (hit: (n: Notice) => boolean): NoticeView => {
    const rows = view.rows.map((n): Notice => (!hit(n) ? n : { ...n, card: false, fresh: false, part: n.part === "waiting" && n.kind !== "failed" ? "waiting" : "earlier" }));
    return { ...view, rows, dots: view.dots.filter((c) => rows.some((n) => n.chat === c && n.fresh)) };
  };
  if (act.act === "seen") return read((n) => n.chat === act.chat);
  if (act.act === "readFinished") return read((n) => n.part === "finished");
  if (act.act === "close") {
    const next = read((n) => act.ids.includes(n.id) && n.part === "finished");
    return { ...next, rows: next.rows.map((n) => (act.ids.includes(n.id) ? { ...n, card: false } : n)) };
  }
  if (act.act === "lower") return { ...view, rows: view.rows.map((n) => (act.ids.includes(n.id) ? { ...n, card: false } : n)) };
  if (act.act === "back") return { ...view, back: undefined, rows: view.rows.map((n) => ({ ...n, card: false })) };
  if (act.act === "unread") return { ...view, dots: [...new Set([...view.dots, act.chat])] };
  if (act.act === "mute") return { ...view, rows: view.rows.map((n) => (n.chat === act.chat ? { ...n, muted: withMute({ muted: [] }, act.chat, act.on).muted!.length > 0 } : n)) };
  return view;
}
