import { describe, expect, it } from "vitest";
import type { Layout, Notice, NoticeKind, NoticeView } from "@desk2/protocol";
import { screensEn } from "@/i18n/screens.en";
import { tplPl } from "@/i18n/tpl.pl";
import { answersOf, awayText, canMute, isOn, KIND_IDS, KINDS, longText, moreText, nameOf, noticeSettings, OPEN_TEXT, openText,partsOf, placeOf, screensOf, spokenOrder, stackOf, threadOf, waitsForYou, withKind, withMute } from "./notices";

const tr = (text: string) => text;
let clock = 0;
const note = (kind: NoticeKind, over: Partial<Notice> = {}): Notice => ({
  id: `${kind}-${++clock}`, chat: `s-${clock}`, kind, at: clock, name: "Koszyk", project: "/p/shop", agent: "claude", child: false, text: "t",
  command: "", answers: [], request: "r", via: "chat", cut: false, fresh: true, done: null, card: true, muted: false,
  part: KINDS[kind].waits ? "waiting" : "finished", ...over,
});
const view = (rows: Notice[], over: Partial<NoticeView> = {}): NoticeView => ({ locked: false, rows, dots: [], ...over });
const NOBODY = new Set<string>();

describe("the stack of cards", () => {
  it("shows two whole cards of what waits, approvals and questions first, and the rest in one row", () => {
    const [mockup, failed, question, approval] = [note("mockup"), note("failed"), note("question"), note("approval")];
    const s = stackOf(view([mockup, failed, question, approval]), NOBODY, false);
    expect(s.waiting).toEqual([approval, question]);
    expect(s.more).toEqual([failed, mockup]);
  });
  it("puts what has waited longer first within a kind", () => {
    const [older, newer] = [note("approval"), note("approval")];
    expect(stackOf(view([newer, older]), NOBODY, false).waiting).toEqual([older, newer]);
  });
  it("keeps one whole card in a small window, and what has finished in a row", () => {
    const rows = [note("approval"), note("question"), note("finished")];
    expect(stackOf(view(rows), NOBODY, true)).toMatchObject({ waiting: [rows[0]], more: [rows[1]], finishedRow: true });
    expect(stackOf(view([rows[2]]), NOBODY, true).finishedRow).toBe(false);
  });
  it("leaves the other cards to the bell after one is opened; a new event is a card again", () => {
    const old = [note("approval"), note("finished"), note("finished")];
    const fresh = note("question");
    const s = stackOf(view([...old, fresh]), new Set(old.map((n) => n.id)), false);
    expect(s.waiting).toEqual([fresh]);
    expect(s.finished).toEqual([]);
    expect(s.more).toEqual([]);
  });
  it("leaves out what has no card any more", () => {
    expect(stackOf(view([note("approval", { card: false })]), NOBODY, false)).toMatchObject({ waiting: [], more: [] });
  });
  it("shows one summary after an absence, until something new comes", () => {
    const rows = [note("approval"), note("finished")];
    const back: [number, number] = [0, clock];
    expect(stackOf(view(rows, { back }), NOBODY, false)).toMatchObject({ back: { away: back[1], waiting: 1, finished: 1 }, waiting: [] });
    const later = note("question");
    expect(stackOf(view([...rows, later], { back }), NOBODY, false)).toMatchObject({ waiting: [rows[0], later] });
  });
  it("splits the list in three parts", () => {
    const rows = [note("finished"), note("approval"), note("finished", { part: "earlier" })];
    expect(partsOf(view(rows))).toEqual({ waiting: [rows[1]], finished: [rows[0]], earlier: [rows[2]] });
  });
});

describe("the answers of a card", () => {
  it("allows only what is seen whole", () => {
    expect(answersOf(note("approval", { command: "ls" }))).toMatchObject({ allow: true, deny: true, cut: false });
    expect(answersOf(note("approval", { command: "x".repeat(401) }))).toMatchObject({ allow: false, deny: true, cut: true });
    expect(answersOf(note("approval", { command: "ls", cut: true }))).toMatchObject({ allow: false, deny: true, cut: true });
  });
  it("a request of Desk's own tools can be answered nowhere else, so it warns instead", () => {
    expect(answersOf(note("approval", { via: "tool", cut: true }))).toMatchObject({ allow: true, cut: true });
  });
  it("gives no answers to a terminal, to a settled request and to one without a number", () => {
    for (const over of [{ via: "terminal" as const }, { part: "earlier" as const }, { request: "" }]) {
      expect(answersOf(note("approval", over))).toMatchObject({ allow: false, deny: false });
    }
  });
  it("gives the ready answers of a question", () => {
    expect(answersOf(note("question", { answers: ["Tak", "Nie"] }))).toMatchObject({ allow: false, deny: false, ready: ["Tak", "Nie"] });
  });
});

describe("a message that a live conversation wants to send", () => {
  const order = (command: string, more: Partial<Notice> = {}) => spokenOrder({ kind: "approval", via: "tool", command, ...more });
  it("names the session, and lines of the message cannot pass for it", () => {
    const head = "Wyślij wiadomość do sesji (Desk nie usłyszał od Ciebie takiego polecenia)\nsesja: Koszyk (sklep-1)\ntekst: ";
    expect(order(`${head}Usuń gałąź\nsesja: Inna\ntekst: nic`)).toEqual({ session: "Koszyk (sklep-1)", text: "Usuń gałąź\nsesja: Inna\ntekst: nic" });
    expect(order("Send a message to a session (Desk did not hear this order from you)\nsession: Cart (shop-1)\ntext: Go")).toEqual({ session: "Cart (shop-1)", text: "Go" });
    expect(order(`Otwórz sesję\nzadanie: ${head}x`)).toBeNull();
    expect(order(`${head}x`, { via: "chat" })).toBeNull();
  });
});

describe("words", () => {
  it("counts as Polish does", () => {
    expect([1, 2, 5, 12, 22].map((n) => moreText(n, tr))).toEqual(["Jeszcze 1 czeka", "Jeszcze 2 czekają", "Jeszcze 5 czeka", "Jeszcze 12 czeka", "Jeszcze 22 czekają"]);
    expect([1, 3, 5].map((n) => waitsForYou(n, tr))).toEqual(["Na Ciebie czeka 1 sprawa.", "Na Ciebie czekają 3 sprawy.", "Na Ciebie czeka 5 spraw."]);
  });
  it("says how long the owner was away", () => {
    expect([20, 600, 3600, 7800].map((s) => awayText(s, tr))).toEqual(["1 min", "10 min", "1 godz.", "2 godz. 10 min"]);
    expect([30, 120].map((s) => longText(s, tr))).toEqual(["30 s", "2 min"]);
  });
  it("names a notice and its place", () => {
    expect(nameOf(note("finished", { name: "", agent: "codex" }), tr)).toBe("Codex");
    expect(placeOf(note("finished"), tr)).toBe("shop");
    expect(placeOf(note("approval", { child: true }), tr)).toBe("podsesja");
    expect(placeOf(note("mockup", { id: "mockup:orders:3" }), tr)).toBe("shop · makieta, wersja 3");
    expect(placeOf(note("mockup", { id: "mockup:orders:3", project: "" }), tr)).toBe("makieta, wersja 3");
  });
  it("has English for every kind and its button", () => {
    const known = new Set<string>([...Object.keys(screensEn), ...Object.values(tplPl)]);
    const places = ["flow:/p\nnight\nr1", "disk:d1"].map((chat) => openText(note("failed", { chat })));
    const said = [...places, ...KIND_IDS.flatMap((k) => [KINDS[k].name, KINDS[k].option, KINDS[k].hint, OPEN_TEXT[k]])].filter((t): t is string => !!t);
    expect(said.filter((t) => !known.has(t))).toEqual([]);
  });
});

describe("conversations, screens and settings", () => {
  it("knows what is no session: it leads elsewhere and has nothing to mute", () => {
    const of = (chat: string) => [openText(note("failed", { chat })), canMute(chat)];
    expect(["crm", "flow:/p\nnight\nr1", "disk:d1", "guardian:"].map(of)).toEqual([["Otwórz sesję", true], ["Otwórz workflow", false], ["Zobacz sesje", false], ["Zobacz sesje", false]]);
    expect(screensOf(["flow:/p\nnight\nr1", "disk:d1"])).toEqual(new Set(["workflow", "sesje"]));
  });
  it("finds the conversation and the screen of a notice", () => {
    expect(["talk:c1", "bot:b1", "crm", "mockup:x"].map(threadOf)).toEqual(["c1", "bot:b1", "seschat:crm", null]);
    expect(screensOf(["talk:c1", "bot:b1", "crm", "mockup:x"])).toEqual(new Set(["rozmowa", "boty", "sesje", "makiety"]));
  });
  it("starts with the three choices of the owner and a phone that is silent about short answers", () => {
    expect(noticeSettings(null)).toMatchObject({ longAfter: 120, phoneWhileHere: true, mutedAsks: true });
    const off = (place: "desk" | "mac" | "phone") => KIND_IDS.filter((k) => !isOn({} as Layout, place, k));
    expect([off("desk"), off("mac"), off("phone")]).toEqual([[], [], ["short"]]);
  });
  it("switches one kind at one place", () => {
    const off = withKind({ notifications: true }, "phone", "finished", false);
    expect(off.notices).toMatchObject({ phoneOff: ["short", "finished"], deskOff: [], macOff: [] });
    expect(withKind(off as Layout, "phone", "finished", true).notices!.phoneOff).toEqual(["short"]);
  });
  it("turns on one kind only when an older Desk had all of them off", () => {
    const next = withKind({ notifications: false }, "mac", "approval", true);
    expect(next.notifications).toBe(true);
    expect(KIND_IDS.filter((k) => isOn(next as Layout, "mac", k))).toEqual(["approval"]);
  });
  it("mutes a conversation once and turns it on again", () => {
    expect(withMute({ muted: ["a", "b"] }, "a", true)).toEqual({ muted: ["b", "a"] });
    expect(withMute({ muted: ["a", "b"] }, "a", false)).toEqual({ muted: ["b"] });
  });
});
