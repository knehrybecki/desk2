import type { Layout, Notice, NoticeKind, NoticeSettings, NoticeView } from "@desk2/protocol";
import { detailTooLong } from "./attention";

type Tr = (text: string) => string;

/** In the order of the settings; `name`: over a card, `option`: in the settings when it differs. */
export const KINDS: Record<NoticeKind, { name: string; option?: string; hint?: string; waits: boolean }> = {
  approval: { name: "Prosi o zgodę", waits: true },
  question: { name: "Zadaje pytanie", waits: true },
  failed: { name: "Praca stanęła", hint: "Limit konta, błąd, zamknięty program", waits: true },
  mockup: { name: "Makieta do oceny", waits: true },
  finished: { name: "Skończone", option: "Sesja skończyła", hint: "Praca dłuższa niż {time}", waits: false },
  botReply: { name: "Bot skończył", waits: false },
  summary: { name: "Podsumowanie Kierownika", waits: false },
  short: { name: "Krótka odpowiedź", hint: "Praca do {time}. Znika sama po 8 sekundach", waits: false },
};
export const KIND_IDS = Object.keys(KINDS) as NoticeKind[];

/** Visual light tone of a notice: amber waits, rose failed, emerald finished. */
export type NoticeTone = "wait" | "bad" | "ok";
export const noticeTone = (n: Pick<Notice, "kind" | "part">): NoticeTone =>
  n.kind === "failed" ? "bad" : n.part === "waiting" ? "wait" : "ok";

/** What the one button of a kind says; the requests have their own answers beside „Otwórz”. */
export const OPEN_TEXT: Record<NoticeKind, string> = {
  approval: "Otwórz",
  question: "Otwórz",
  failed: "Otwórz sesję",
  mockup: "Oceń",
  finished: "Zobacz wynik",
  botReply: "Zobacz odpowiedź",
  summary: "Przeczytaj",
  short: "Otwórz",
};

/** What is no conversation: a workflow, the disk of the sessions, Guardian. */
const OPEN_PLACE: [RegExp, string][] = [[/^flow:/, "Otwórz workflow"], [/^(disk|guardian):/, "Zobacz sesje"]];
export const openText = (n: Pick<Notice, "chat" | "kind">): string => OPEN_PLACE.find(([of]) => of.test(n.chat))?.[1] ?? OPEN_TEXT[n.kind];
/** Whether it is about something with a voice of its own, which can be muted. */
export const canMute = (chat: string) => !/^(peer|mockup|flow|disk|guardian|update|restart):/.test(chat);

/** The run named by a bot notice, when its id is `bot:<run id>`; `chat` still names only the bot. */
export const noticeRunId = (n: Pick<Notice, "id" | "chat">): string | undefined =>
  n.chat.startsWith("bot:") && n.id.startsWith("bot:run-") ? n.id.slice("bot:".length) : undefined;

/** Opens the conversation of a notice, passing the run id only when it names a bot run. */
export function openNotice(open: (chat: string, runId?: string) => void, n: Pick<Notice, "id" | "chat">) {
  const runId = noticeRunId(n);
  if (runId) open(n.chat, runId);
  else open(n.chat);
}

/** A short answer leaves its card after so long. */
export const SHORT_MS = 8_000;
/** Below this width of the window one card stays whole, so the message field is not covered. */
export const NARROW = 960;

export const NOTICE_DEFAULTS: NoticeSettings = { deskOff: [], macOff: [], phoneOff: ["short"], longAfter: 120, phoneWhileHere: true, mutedAsks: true };
export const noticeSettings = (layout: Pick<Layout, "notices"> | null | undefined): NoticeSettings => ({ ...NOTICE_DEFAULTS, ...layout?.notices });

export const EMPTY_VIEW: NoticeView = { locked: false, rows: [], dots: [] };

let inbox = EMPTY_VIEW;
/** The list of this window as it is now, for what answers another computer outside the screens. */
export const inboxNow = () => inbox;
export const noteInbox = (view: NoticeView) => { inbox = view; };

const URGENT: NoticeKind[] = ["approval", "question", "failed", "mockup"];
/** First what one click settles; within a kind what has waited longest. */
export const byUrgency = (rows: readonly Notice[]) => [...rows].sort((a, b) => URGENT.indexOf(a.kind) - URGENT.indexOf(b.kind) || a.at - b.at);

export interface Parts { waiting: Notice[]; finished: Notice[]; earlier: Notice[] }
export function partsOf(view: NoticeView): Parts {
  const part = (name: Notice["part"]) => view.rows.filter((r) => r.part === name);
  return { waiting: byUrgency(part("waiting")), finished: part("finished"), earlier: part("earlier") };
}

export interface Stack {
  /** One card for all that came while the owner was away. */
  back?: { away: number; waiting: number; finished: number };
  /** Whole cards of what waits, and the rest of it in one row. */
  waiting: Notice[];
  more: Notice[];
  /** One: a card. More: one card with a list, or in a small window a row. */
  finished: Notice[];
  finishedRow: boolean;
}

/**
 * `folded`: ids of the cards that the owner left for another one. They are only at the bell, which counts them: a row that
 * stayed here for them could not be closed, and lay over the buttons at the top of every screen.
 */
export function stackOf(view: NoticeView, folded: ReadonlySet<string>, narrow: boolean): Stack {
  const cards = view.rows.filter((r) => r.card);
  const none: Stack = { waiting: [], more: [], finished: [], finishedRow: false };
  const { back } = view;
  // What has come since then is a card again.
  if (back && !cards.some((r) => r.at > back[1])) {
    const parts = partsOf(view);
    return { ...none, back: { away: back[1] - back[0], waiting: parts.waiting.length, finished: parts.finished.length } };
  }
  const up = cards.filter((r) => !folded.has(r.id));
  const waiting = byUrgency(up.filter((r) => r.part === "waiting"));
  const finished = up.filter((r) => r.part !== "waiting");
  const whole = narrow ? 1 : 2;
  return {
    waiting: waiting.slice(0, whole),
    more: waiting.slice(whole),
    finished,
    finishedRow: narrow && waiting.length > 0 && finished.length > 0,
  };
}

/** Polish forms: 1, 2–4, the rest. */
export const form = (n: number) => (n === 1 ? 0 : n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14) ? 1 : 2);
export const moreText = (n: number, tr: Tr) => (form(n) === 1 ? tr("Jeszcze {n} czekają") : tr("Jeszcze {n} czeka")).replace("{n}", String(n));
export const waitsForYou = (n: number, tr: Tr) =>
  (form(n) === 0 ? tr("Na Ciebie czeka {n} sprawa.") : form(n) === 1 ? tr("Na Ciebie czekają {n} sprawy.") : tr("Na Ciebie czeka {n} spraw.")).replace("{n}", String(n));

export function awayText(seconds: number, tr: Tr): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(minutes / 60);
  return [hours ? tr("{n} godz.").replace("{n}", String(hours)) : "", minutes % 60 || !hours ? `${minutes % 60} min` : ""].filter(Boolean).join(" ");
}

/** "2 min", as the settings and their hints say it. */
export const longText = (seconds: number, tr: Tr) => (seconds < 60 ? tr("{n} s").replace("{n}", String(seconds)) : tr("{n} min").replace("{n}", String(Math.round(seconds / 60))));

const base = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** Under or beside the name: the project, or what else tells where it comes from. */
export function placeOf(n: Notice, tr: Tr): string {
  // First on which computer: the same project may be on both.
  if (n.computer) return [n.computer, base(n.project)].filter(Boolean).join(" · ");
  if (n.kind === "summary") return tr("Kierownik");
  if (n.kind === "mockup") return [base(n.project), tr("makieta, wersja {n}").replace("{n}", n.id.split(":").at(-1) ?? "1")].filter(Boolean).join(" · ");
  if (n.child) return tr("podsesja");
  return n.project ? base(n.project) : n.chat.startsWith("talk:") ? tr("rozmowa") : "";
}

/** A session without a title is named by its agent. */
export function nameOf(n: Pick<Notice, "name" | "agent" | "chat">, tr: Tr): string {
  if (n.name) return n.name;
  return n.agent ? n.agent[0].toUpperCase() + n.agent.slice(1) : n.chat.startsWith("bot:") ? tr("Bot") : tr("Rozmowa");
}

/** The answers that a card may give; the rest is answered in the conversation. */
export function answersOf(n: Notice): { allow: boolean; deny: boolean; ready: string[]; cut: boolean } {
  if (n.part !== "waiting" || n.via === "terminal" || !n.request) return { allow: false, deny: false, ready: [], cut: false };
  if (n.kind === "question") return { allow: false, deny: false, ready: n.via === "chat" && !n.cut ? n.answers.slice(0, 4) : [], cut: false };
  if (n.kind !== "approval") return { allow: false, deny: false, ready: [], cut: false };
  // A request of Desk's own tools can be answered nowhere else, so its card scrolls and warns instead.
  const cut = n.cut || (n.via === "chat" && detailTooLong(n.command));
  return { allow: !cut || n.via === "tool", deny: true, ready: [], cut };
}

/** `field_line` of mcp.rs keeps the name in one line, so after it everything is the message, whatever its own lines look like. */
const SPOKEN_ORDER = /^(?:Wyślij wiadomość do sesji|Send a message to a session) \([^\n]*\)\n(?:sesja|session): ([^\n]*)\n(?:tekst|text): ([\s\S]*)$/;
/** A message that a live conversation wants to send: to which session, and the whole of it. Null: another request. */
export function spokenOrder(n: Pick<Notice, "kind" | "via" | "command">): { session: string; text: string } | null {
  const found = n.kind === "approval" && n.via === "tool" ? SPOKEN_ORDER.exec(n.command) : null;
  return found && { session: found[1], text: found[2] };
}

/** The conversation of the page behind a notice; null: a terminal or no conversation. */
export function threadOf(chat: string): string | null {
  if (chat.startsWith("talk:")) return chat.slice("talk:".length);
  if (chat.startsWith("bot:")) return chat;
  return chat.includes(":") ? null : `seschat:${chat}`;
}

const SCREEN_OF: [RegExp, "rozmowa" | "boty" | "makiety" | "workflow"][] = [[/^talk:/, "rozmowa"], [/^bot:/, "boty"], [/^mockup:/, "makiety"], [/^flow:/, "workflow"]];
/** The screens with something new, for the dots of the left bar. */
export function screensOf(dots: readonly string[]): Set<string> {
  return new Set(dots.map((chat) => SCREEN_OF.find(([of]) => of.test(chat))?.[1] ?? "sesje"));
}

export function withMute(layout: Pick<Layout, "muted">, chat: string, on: boolean): Partial<Layout> {
  const rest = (layout.muted ?? []).filter((key) => key !== chat);
  return { muted: on ? [...rest, chat] : rest };
}

export type NoticePlace = "desk" | "mac" | "phone";
const OFF = { desk: "deskOff", mac: "macOff", phone: "phoneOff" } as const;

export function isOn(layout: Pick<Layout, "notices" | "notifications">, place: NoticePlace, kind: NoticeKind): boolean {
  return (place !== "mac" || layout.notifications !== false) && !noticeSettings(layout)[OFF[place]].includes(kind);
}

export function withKind(layout: Pick<Layout, "notices" | "notifications">, place: NoticePlace, kind: string, on: boolean): Partial<Layout> {
  const now = noticeSettings(layout);
  const key = OFF[place];
  // An older Desk had one switch for all of them: the first one that is turned on turns on only itself.
  const all = place === "mac" && layout.notifications === false;
  const off = (all ? KIND_IDS as string[] : now[key]).filter((k) => k !== kind);
  return { notices: { ...now, [key]: on ? off : [...off, kind] }, ...(place === "mac" && on ? { notifications: true } : {}) };
}
