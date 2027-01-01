// @vitest-environment happy-dom
// What wakes a bot: the form, the state of a routine, the day, the last wakings and the card in the conversation.
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Bot, BotHappening, BotRun, BotSleep, BotSpec } from "@desk2/protocol";
import { draftFromSpec, specFromDraft, specOf } from "@/routes/automationsModel";

vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));
const { choose } = vi.hoisted(() => ({ choose: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: choose }));

import { Routines, type AskRoutine } from "./Routines";
import { WakeCard } from "./WakeCard";
import { listLine, stateOf, wakeLine, wokeBy } from "./wakeWords";

const NOW = Date.now();
const sleep = (over: Partial<BotSleep> = {}): BotSleep => ({ hold: "nothing", untilMs: null, waiting: 0, sinceMs: null, woken: 3, checks: 112, checkedMs: NOW - 125_000, trouble: null, ...over });
const pdf = { kind: "fileChange", glob: "**/*.pdf", folder: "/home/me/Faktury", added: true, task: "Wypisz kwotę" } as const;
const bot = (over: Partial<Bot> = {}): Bot => ({
  ...specFromDraft({ ...draftFromSpec(""), name: "Dyżurny", prompt: "Dyżurny", kind: "manual" }), id: "bot-1", createdMs: 1, triggers: [pdf], wakes: sleep(), ...over,
});
const file = (name: string, over: Partial<BotHappening> = {}): BotHappening => ({ key: name, what: "added", name, folder: "/home/me/Faktury", atMs: NOW, ...over });
const run = (id: string, by: BotHappening[], night?: boolean): BotRun => ({ id, botId: "bot-1", trigger: "file-change", startedMs: NOW - 1_000, endedMs: NOW, status: "ok", summary: "Gotowe.", woke: { by, night } });

const update = vi.fn<(bot: Bot, next: BotSpec) => Promise<void>>();
const calls = { add: vi.fn(), remove: vi.fn(), pause: vi.fn(), copy: vi.fn(), open: vi.fn(), all: vi.fn(), sample: vi.fn(), toast: vi.fn() };
let host: HTMLDivElement;
let root: Root;

function Panel({ of, runs = [], asked = null }: { of: Bot; runs?: BotRun[]; asked?: AskRoutine | null }) {
  const [ask, setAsk] = useState(asked);
  const [done] = useState(() => () => setAsk(null));
  const [form] = useState(() => () => {});
  return <Routines bot={of} runs={runs} ask={ask} onAsked={done} onForm={form} onAddSchedule={calls.add} onRemoveSchedule={calls.remove} onUpdateSpec={update}
    onTogglePaused={calls.pause} onCopyWebhook={calls.copy} onOpenRun={calls.open} onAll={calls.all} onSample={calls.sample} busy={false} tr={(s) => s} toast={calls.toast} />;
}
const show = (of: Bot, more: { runs?: BotRun[]; asked?: AskRoutine | null } = {}) => act(async () => root.render(<QueryClientProvider client={new QueryClient()}><Panel of={of} {...more} /></QueryClientProvider>));
const button = (text: string) => {
  const found = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim().startsWith(text) || b.getAttribute("aria-label") === text);
  if (!found) throw new Error(`no button ${text}`);
  return found;
};
const click = (text: string) => act(async () => button(text).click());
const field = (label: string) => {
  const found = [...host.querySelectorAll("label")].find((l) => l.textContent?.startsWith(label));
  return found!.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input, select, textarea")!;
};
const set = (label: string, value: string) => act(async () => {
  const el = field(label);
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
});
const sentence = () => host.querySelector(".bz-zdanie strong")?.textContent;
const saved = () => update.mock.lastCall![1];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  update.mockResolvedValue();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("sets a bot without routines to wake at a new file", async () => {
  await show(bot({ triggers: [{ kind: "manual" }], wakes: undefined, paused: true }));
  await click("Gdy coś się stanie");
  expect(button("Zapisz").disabled).toBe(true);
  choose.mockResolvedValue("/home/me/Umowy");
  await act(async () => host.querySelector<HTMLButtonElement>(".bz-folder")!.click());
  expect(sentence()).toBe("Obudzi się, gdy w folderze Umowy przybędzie plik PDF.");
  await set("Co ma zrobić", " Streść umowę ");
  await set("Jak często", "daily");
  await set("Najwyżej dziennie", "5");
  await click("W nocy zbieraj, obudź rano");
  expect(host.querySelector(".bz-wiecej summary")?.textContent).toBe("Raz dziennie rano, najwyżej 5 razy dziennie");
  await click("Zapisz");
  expect(saved()).toMatchObject({
    paused: false, wake: { pace: "daily", limit: 5, night: false },
    triggers: [{ kind: "fileChange", glob: "**/*.pdf", folder: "/home/me/Umowy", added: true, task: "Streść umowę" }],
  });
  expect(saved()).not.toHaveProperty("wakes");
  expect(calls.toast).toHaveBeenCalledWith("Zapisano. Obudzi się, gdy w folderze Umowy przybędzie plik PDF.");
  expect(host.querySelector("form")).toBeNull();
});

it("does not take a folder where other people put files", async () => {
  await show(bot(), { asked: { trigger: pdf } });
  await set("Kto wkłada tu pliki", "others");
  expect(button("Zapisz").disabled).toBe(true);
  expect(host.textContent).toContain("bez narzędzi i haseł");
  await act(async () => host.querySelector("form")!.requestSubmit());
  expect(update).not.toHaveBeenCalled();
});

it("changes only its own routine and keeps the pause and the others", async () => {
  const old = { kind: "fileChange", glob: "src/**/*" } as const;
  const cron = { kind: "schedule", cron: "0 9 * * *" } as const;
  await show(bot({ triggers: [cron, pdf, old], projectPath: "/home/me/sklep", paused: true }));
  await click("Zmień: Zmiana w plikach · src/**/*, sklep");
  expect(sentence()).toBe("Obudzi się, gdy w folderze sklep zmieni się plik pasujący do src/**/*.");
  await set("Wzorzec", "docs/*.md");
  await click("Zapisz");
  expect(saved().triggers).toEqual([cron, pdf, { kind: "fileChange", glob: "docs/*.md" }]);
  expect(saved().paused).toBe(true);

  await click("Zmień: Nowy plik PDF, Faktury");
  await click("Usuń");
  expect(saved().triggers).toEqual([cron, old]);
});

it("offers a push and a PR only to a bot with a project, and the arrows go through them", async () => {
  await show(bot({ triggers: [] }));
  await click("Gdy coś się stanie");
  expect(host.querySelectorAll("[role=radio]")).toHaveLength(2);
  await act(async () => root.render(null));
  await show(bot({ triggers: [], projectPath: "/home/me/sklep" }));
  await click("Gdy coś się stanie");
  const radios = [...host.querySelectorAll<HTMLElement>("[role=radio]")];
  expect(radios.map((r) => r.textContent)).toEqual(["Plik w folderze", "Push na gałąź", "Wynik testów", "Zgłoszenie", "PR na GitHubie", "Webhook"]);
  const press = (key: string) => act(async () => void host.querySelector('[role=radio][tabindex="0"]')!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
  await press("ArrowRight");
  expect(document.activeElement).toBe(radios[1]);
  await set("Gałąź", "main");
  expect(sentence()).toBe("Obudzi się, gdy wypchniesz zmiany z sklep na gałąź main.");
  await press("ArrowLeft");
  await press("ArrowLeft");
  expect(radios.at(-1)?.getAttribute("aria-checked")).toBe("true");
  expect(sentence()).toBe("Obudzi się, gdy inny program wywoła adres dyzurny.");
  await click("Wynik testów");
  expect(field("Gałąź").value).toBe("");
  expect(field("Obudź, gdy").value).toBe("failed");
  await set("Gałąź", " release ");
  await set("Obudź, gdy", "all");
  await click("Zapisz");
  expect(saved().triggers).toEqual([{ kind: "testResult", branch: "release", failuresOnly: false }]);
});

it("preserves other sources and blocks saving an issue reader with a shell", async () => {
  const projectPath = "/home/me/sklep";
  const issue = { kind: "gitIssue", label: "bug" } as const;
  await show(bot({ triggers: [pdf, issue], projectPath, agent: "codex" }));
  await click("Zmień: Zgłoszenie · bug, sklep");
  expect(button("Zapisz").disabled).toBe(true);
  expect(host.textContent).toContain("Claude, Auto");
  await act(async () => root.render(null));
  await show(bot({ triggers: [pdf, issue], projectPath }));
  await click("Zmień: Zgłoszenie · bug, sklep");
  await set("Etykieta", " błąd ");
  await click("Zapisz");
  expect(saved().triggers).toEqual([pdf, { kind: "gitIssue", label: "błąd" }]);
});

it("shows the day, the last wakings and the way to all of them", async () => {
  const runs = [run("r1", [file("2026/faktura.pdf")]), run("r2", [file("a.pdf"), file("b.pdf")], true), { ...run("r3", []), woke: undefined }];
  await show(bot(), { runs });
  expect(host.textContent).toContain("Sprawdzone 2 min temu");
  expect(host.textContent).toContain("3 z 10");
  expect(host.textContent).toContain("112 razy");
  expect(host.querySelectorAll(".bz-miara i[data-on]")).toHaveLength(3);
  expect([...host.querySelectorAll(".br-item-title")].map((t) => t.textContent)).toEqual(["faktura.pdf", "2 pliki z nocy"]);
  await click("Wszystkie");
  expect(calls.all).toHaveBeenCalled();
});

it("offers a try to a bot that has not been woken yet", async () => {
  await show(bot({ wakes: sleep({ woken: 0, checks: 12 }) }));
  expect(host.textContent).toContain("Jeszcze ani razu. Desk sprawdził 12 razy i nic nie przyszło.");
  await click("Próba na ostatnim pliku");
  expect(calls.sample).toHaveBeenCalled();
  await show(bot({ wakes: sleep({ hold: "merging", waiting: 3, woken: 0, checks: 12 }) }));
  expect(host.textContent).toContain("Jeszcze ani razu. 3 pliki czekają.");
});

it("says why a run started", () => {
  const by = (list: BotHappening[]) => wokeBy(run("r", list), (s) => s);
  expect(by([file("in/a.pdf")])).toBe("Obudził go plik a.pdf w folderze Faktury");
  expect(by([file("a.pdf"), file("b.pdf"), file("c.pdf")])).toBe("Obudziły go 3 pliki naraz: a.pdf, b.pdf, c.pdf");
  expect(by(Array.from({ length: 12 }, (_, i) => file(`${i}.pdf`)))).toBe("Obudziło go 12 plików naraz");
  expect(by([file("12", { what: "pull", folder: undefined })])).toBe("Obudził go nowy PR #12");
  expect(wokeBy({ ...run("r", []), woke: undefined }, (s) => s)).toBeNull();
});

it.each([
  [sleep({ hold: "limit", waiting: 4 }), "Limit na dziś, 4 czekają", "Limit na dziś", "limit"],
  [sleep({ hold: "limit" }), "Limit na dziś", "Limit na dziś", null],
  [sleep({ hold: "stopped", waiting: 1 }), "Wstrzymane, 1 czeka", "Wstrzymany", "stopped"],
  [sleep({ hold: "night", waiting: 5 }), "Zbiera do rana, 5 czeka", undefined, "night"],
  [sleep({ hold: "night" }), "Sprawdzone 2 min temu", undefined, null],
  [sleep({ hold: "own", waiting: 2 }), "2 czekają na następne obudzenie", undefined, null],
])("tells the state %#", (wakes, line, inList, card) => {
  const b = bot({ wakes });
  expect(wakeLine(b, pdf, NOW, (s) => s).text).toBe(line);
  expect(listLine(b, (s) => s)?.text).toBe(inList);
  expect(stateOf(b)).toBe(card);
  expect(stateOf({ ...b, paused: true })).toBeNull();
});

it("says only of the folder that is away that it is away", () => {
  const other = { ...pdf, folder: "/home/me/Umowy" };
  const b = bot({ triggers: [pdf, other], wakes: sleep({ trouble: { source: "folder|/home/me/Umowy", sinceMs: NOW, text: "Folderu „Umowy” nie ma na swoim miejscu." } }) });
  expect(wakeLine(b, pdf, NOW, (s) => s).tone).toBe("");
  expect(wakeLine(b, other, NOW, (s) => s)).toMatchObject({ tone: "amber", text: expect.stringMatching(/^Brak dostępu od \d\d:\d\d$/) });
});

it("has the button that helps on the card", async () => {
  const on = { wake: vi.fn(), look: vi.fn(), routine: vi.fn(), edit: vi.fn() };
  const card = (wakes: BotSleep, busy = false) => act(async () => root.render(<WakeCard bot={bot({ wakes })} now={NOW} busy={busy} onWake={on.wake} onLook={on.look} onRoutine={on.routine} onEdit={on.edit} />));
  await card(sleep({ trouble: { source: "folder|/home/me/Faktury", sinceMs: NOW, text: "Folderu „Faktury” nie ma na swoim miejscu." } }));
  expect(host.textContent).toContain("Folderu „Faktury” nie ma na swoim miejscu.");
  await click("Sprawdź ponownie");
  await click("Zmień folder");
  expect(on.look).toHaveBeenCalled();
  expect(on.routine).toHaveBeenCalledWith({ trigger: pdf, focus: "folder" });
  await card(sleep({ hold: "limit", waiting: 4, sinceMs: NOW }));
  expect(host.textContent).toContain("4 pliki czekają. Jutro bot zajmie się tym w jednej pracy.");
  await click("Zmień limit");
  expect(on.routine).toHaveBeenLastCalledWith({ focus: "limit" });
  await click("Obudź teraz");
  await card(sleep({ hold: "stopped", waiting: 2 }));
  await click("Spróbuj teraz");
  expect(on.wake).toHaveBeenCalledTimes(2);
  await click("Zmień model");
  expect(on.edit).toHaveBeenCalled();
  await card(sleep({ hold: "night", waiting: 1 }), true);
  expect(button("Obudź teraz").disabled).toBe(true);
});

it("opens at the limit when the card asks for it", async () => {
  await show(bot(), { asked: { trigger: pdf, focus: "limit" } });
  expect(host.querySelector("details")!.open).toBe(true);
  expect(document.activeElement).toBe(field("Najwyżej dziennie"));
});

it("keeps the folder and the waking when the bot is changed in the other form", () => {
  const b = bot({ wake: { pace: "hourly", limit: 20, night: false }, triggers: [pdf, { ...pdf, folder: "/home/me/Umowy" }] });
  const back = specFromDraft({ ...draftFromSpec("", specOf(b)), name: "Nowa nazwa" });
  expect(back.triggers).toEqual(b.triggers);
  expect(back.wake).toEqual(b.wake);
});
