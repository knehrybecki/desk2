import { describe, expect, it } from "vitest";
import panel from "@/components/BackgroundPanel.tsx?raw";
import { makeTr } from "@/i18n/tpl";
import source from "./background.ts?raw";
import { backgroundPlaces, canStop, countText, lastedText, openTasks, refused, sessionBackground, stageText, type BackgroundTask, type BackgroundView } from "./background";

const pl = makeTr("pl");
const task = (id: string, over: Partial<BackgroundTask> = {}): BackgroundTask =>
  ({ id, name: `Task ${id}`, command: "", kind: "command", since: 0, until: null, stage: "running", answer: false, reason: null, told: false, process: false, unsure: false, deaf: false, ...over });
const view = (chatId: string, tasks: BackgroundTask[], lost: string[] = [], seen = false): BackgroundView => ({ chatId, tasks, lost, seen });
const chat = (id: string, over: object = {}) => ({ id, tile: null, started: true, modelIdx: 0, tileAgent: "claude", selectedModel: { agent: "claude", id: "x" }, ...over }) as never;
const tile = (slug: string, agent = "claude", view: "chat" | "term" = "chat") => ({ slug, agent, view });

describe("what Desk knows about the background", () => {
  it("while Desk is locked the names are the last known, and nothing is told of a chat that ended", async () => {
    let views: BackgroundView[] | null = [view("a", [task("1"), task("2", { stage: "done", until: 5 })]), view("b", [task("3")]), view("answer", [task("4", { answer: true })]), view("c", [], ["Old"])];
    const open = openTasks({ view: async () => views ?? Promise.reject(new Error("locked")), busy: async () => ["a", "new"] });
    const names = async () => [...await open()].map(([id, tasks]) => [id, tasks.map((t) => t.name)]);
    expect(await names()).toEqual([["a", ["Task 1"]], ["b", ["Task 3"]]]);
    views = null;
    expect(await names()).toEqual([["a", ["Task 1"]], ["new", [""]]]);
  });

  it("a chat with Claude tells it, and with nothing in the background it says nothing", () => {
    const views = [view("seschat:a", [task("1"), task("2", { stage: "done", until: 5 })])];
    const places = backgroundPlaces(views, [tile("a"), tile("b")], [chat("seschat:a", { tile: "a" }), chat("seschat:b", { tile: "b" })]);
    expect(places.map((p) => [p.slug, p.blind, p.tasks.length])).toEqual([["a", null, 2]]);
    expect(countText(places, pl)).toBe("W tle: 1");
  });

  it("an agent Desk does not follow is a question mark and never a zero", () => {
    const other = { selectedModel: { agent: "codex", id: "x" } };
    const tiles = [tile("term", "claude", "term"), tile("codex", "codex", "term"), tile("shell", "shell", "term"), tile("chat", "codex"), tile("idle", "codex"), tile("mirror")];
    const chats = [chat("seschat:chat", { tile: "chat", ...other }), chat("seschat:idle", { tile: "idle", started: false, ...other }), chat("tile:mirror", { tile: "mirror", mirror: true }), chat("talk", other)];
    const places = backgroundPlaces([], tiles, chats, [{ slug: "cloud:1", service: "claude" }]);
    expect(places.map((p) => [p.slug ?? p.id, p.blind])).toEqual([["term", "agent"], ["codex", "agent"], ["chat", "agent"], ["mirror", "agent"], ["cloud:1", "cloud"], ["talk", "agent"]]);
    expect(countText(places, pl)).toBe("W tle: ?");
    // A shell and an agent that was not started have nothing to hide.
    expect(backgroundPlaces([], [tile("shell", "shell", "term")], [])).toEqual([]);
  });

  it("where the core reads processes, an agent it has found needs no question mark", () => {
    const other = { selectedModel: { agent: "codex", id: "x" } };
    const tiles = [tile("term", "codex", "term"), tile("lost", "codex", "term"), tile("chat", "codex")];
    const chats = [chat("seschat:chat", { tile: "chat", ...other }), chat("talk", other)];
    const row = task("p:1", { process: true, deaf: true });
    const views = [view("?", [task("p:2", { process: true, unsure: true })], [], true), view("term", [row], [], true), view("gone", [task("p:3", { process: true })], [], true)];
    const places = backgroundPlaces(views, tiles, chats);
    expect(places.map((p) => [p.id, p.slug, p.blind, p.tasks.length, p.closed])).toEqual([["term", "term", null, 1, false], ["seschat:lost", "lost", "agent", 0, false], ["?", null, null, 1, true], ["gone", null, null, 1, true]]);
    expect([row, places[2].tasks[0]].map(canStop)).toEqual([true, false]);
    expect(stageText(places[2].tasks[0], pl)!.text).toContain("nie ma tu przycisku");
    expect(stageText({ ...row, stage: "owner" }, pl)!.text).toBe("Zatrzymane przez Ciebie. Powiedz o tym agentowi, bo sam się nie dowie.");
  });

  it("a process wakes no agent when it ends", async () => {
    expect((await openTasks({ view: async () => [view("a", [task("p:1", { process: true })])], busy: async () => [] })()).size).toBe(0);
  });

  it("the terminal behind a chat counts once somebody has talked in it", () => {
    const chats = [chat("seschat:a", { tile: "a", started: false })];
    expect(backgroundPlaces([], [tile("a")], chats)).toEqual([]);
    expect(backgroundPlaces([], [{ ...tile("a"), title: "Fix the cart" }], chats).map((p) => p.blind)).toEqual(["agent"]);
  });

  it("what an ended agent left stays a question mark, also after its session", () => {
    const places = backgroundPlaces([view("seschat:a", [], ["Preview"]), view("closed", [], ["Old build"])], [tile("a")], [chat("seschat:a", { tile: "a", started: false })]);
    expect(places.map((p) => [p.id, p.slug, p.closed, p.lost])).toEqual([["seschat:a", "a", false, ["Preview"]], ["closed", null, true, ["Old build"]]]);
    expect(countText(places, pl)).toBe("W tle: ?");
    // Working ones are never "after a closed session", even when the window does not know their chat.
    expect(backgroundPlaces([view("x", [task("1")])], [], [])[0].closed).toBe(false);
  });

  it("the header and the row of a session", () => {
    const place = (tasks: BackgroundTask[], over = {}) => ({ id: "c", slug: "a", agent: "claude", tasks, lost: [], blind: null, closed: false, ...over });
    const said = (p: ReturnType<typeof place>) => sessionBackground(p, 252 * 60_000, pl, false, () => {});
    expect(said(place([task("1"), task("2")]))).toMatchObject({ text: "W tle: 2", alert: false, row: { names: "Task 1 i inne", time: "4 h", status: "" } });
    expect(said(place([task("1", { stage: "refused" })]))).toMatchObject({ alert: true, row: { names: "nie udało się zatrzymać", status: "error" } });
    expect(said(place([task("1", { stage: "done", until: 1 })]))).toMatchObject({ text: "W tle: 0", row: null });
    expect(said(place([], { lost: ["Preview"] }))).toMatchObject({ text: "W tle: ?", label: "Desk nie wie, co działa w tle", row: { names: "Preview", time: "" } });
    expect(said(place([], { blind: "agent" }))).toMatchObject({ text: "W tle: ?", row: null });
    expect(refused([place([task("1", { stage: "stopping" })])])).toBe(false);
  });

  it("says how long it has worked and how it ended", () => {
    expect([0, 20_000, 60_000, 59 * 60_000, 252 * 60_000, 120 * 60_000].map((ms) => lastedText(ms))).toEqual(["1 s", "20 s", "1 min", "59 min", "4 h 12 min", "2 h"]);
    expect(stageText(task("1"), pl)).toBeNull();
    expect(stageText(task("1", { stage: "refused", reason: "The agent is silent." }), pl)).toEqual({ text: "Nie udało się zatrzymać. The agent is silent.", bad: true });
    expect(stageText(task("1", { stage: "owner" }), pl)!.text).toContain("z następną wiadomością");
    expect(stageText(task("1", { stage: "owner", told: true }), pl)!.text).toContain("już o tym wie");
  });

  it("every sentence is in English too", () => {
    const en = makeTr("en");
    const words = [panel, source].flatMap((code) => [...code.matchAll(/"([^"\n]+)"/g)].map((m) => m[1])).filter((s) => /[ąćęłńóśźż]/i.test(s) || /^(W tle|Zatrzymaj|Obserwuje|Podagent|Zadanie|Rozmowa|Ukryj|Zatrzymane)/.test(s));
    expect(words.length).toBeGreaterThan(30);
    expect(words.filter((s) => en(s) === s)).toEqual([]);
  });
});
