// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { LimitRow } from "./limitsModel";
import { WeeklyLimits } from "./WeeklyLimits";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DAY = 86_400, NOW = new Date(2026, 11, 26, 16).getTime() / 1000;
const week = (percent: number, group?: string) => ({ label: "7d" as const, percent, resetsAt: NOW + 3 * DAY, ...(group && { group }) });
const row = (id: string, ...windows: LimitRow["windows"]): LimitRow => ({ id, name: id, windows, avatar: "claude", from: "" });
const ROWS = [row("Claude", week(28), week(72, "Fable")), row("Claude #2", week(7))];

let host: HTMLElement, root: Root;
const show = (rows: LimitRow[]) => act(async () => root.render(<WeeklyLimits rows={rows} activeId="Claude" samples={[]} now={NOW} tr={(text) => text} />));
const pick = (name: string) => act(async () => [...host.querySelectorAll<HTMLElement>(".seg button")].find((b) => b.textContent === name)!.click());
const open = () => { host = document.body.appendChild(document.createElement("div")); root = createRoot(host); };
const close = async () => { await act(async () => root.unmount()); host.remove(); };
beforeEach(() => { localStorage.clear(); open(); });
afterEach(close);

it("shows a row for every limit with its forecast and the most to use a day", async () => {
  await show(ROWS);
  const rows = [...host.querySelectorAll(".lim-row:not(.lim-head)")].map((r) => r.textContent);
  expect(rows).toHaveLength(3);
  expect(rows[0]).toContain("Starczy na ok. 10 dna koniec okna ok. 49%, reset we wtorek o 16:00");
  expect(rows[1]).toContain("Fable");
  expect(rows[1]).toContain("Skończy się w poniedziałek o 5:20za 1 d 13 h, 1 d 10 h przed resetem");
  expect(rows[1]).toContain("18% dziennienajwyżej 9.3%");
  expect(host.querySelector('[role="meter"]')!.getAttribute("aria-valuetext")).toBe("28%, minęło 57% okna, na koniec okna ok. 49%");
});

it("switches the view and comes back to the last one", async () => {
  await show(ROWS);
  await pick("Oś czasu");
  expect(host.querySelector(".lim-hero")!.textContent).toContain("Najpierw skończy sięFableClaude1 d 13 h");
  expect(host.textContent).toContain("1 d 10 h bez Fable");
  expect(host.textContent).toContain("starczy do resetu, zostanie ok. 51%");
  await close(); open();
  await show(ROWS);
  expect(host.querySelector(".lim-hero")).not.toBeNull();
  expect(host.querySelector('.seg button[aria-pressed="true"]')!.textContent).toBe("Oś czasu");
});

it("changes the view and the range with the arrow keys, takes the focus along and remembers both", async () => {
  const press = (key: string) => act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
  const group = (label: string) => host.querySelector(`[aria-label="${label}"]`)!;
  const on = (label: string) => group(label).querySelector<HTMLElement>('button[aria-pressed="true"]')!;
  const rows = [row("Claude", week(28), { label: "5h", percent: 74, resetsAt: NOW + 2 * 3600 })];
  await show(rows);
  on("Widok limitów").focus();
  await press("ArrowLeft");
  expect(on("Widok limitów").textContent, "round to the last one").toBe("Oś czasu");
  expect(document.activeElement).toBe(on("Widok limitów"));
  await press("ArrowUp");
  expect(host.querySelector(".lim-area")).not.toBeNull();
  on("Zakres wykresu").focus();
  await press("ArrowRight");
  expect(on("Zakres wykresu").textContent).toBe("5 h");
  expect(document.activeElement).toBe(on("Zakres wykresu"));
  await close(); open();
  await show(rows);
  expect(on("Widok limitów").textContent).toBe("Wykres");
  expect(on("Zakres wykresu").textContent).toBe("5 h");
});

it("draws one account at a time, with the numbers of the moment pointed at", async () => {
  await show(ROWS);
  await pick("Wykres");
  const area = () => host.querySelector<HTMLElement>(".lim-area")!;
  expect(area().getAttribute("aria-label")).toBe("Tydzień 28%: Starczy na ok. 10 d; Fable 72%: Skończy się w poniedziałek o 5:20");
  area().getBoundingClientRect = () => ({ left: 0, width: 700 }) as DOMRect;
  await act(async () => area().dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 500 })));
  expect(host.querySelector(".lim-tip")!.textContent).toBe("nd. 16:00 · prognozaTydzień 35%Fable 90%");
  await act(async () => [...host.querySelectorAll<HTMLElement>(".lim-chips button")][1].click());
  expect(area().getAttribute("aria-label")).toBe("Tydzień 7%: Starczy na ok. 53 d");
});

it("draws the window of five hours by the hour and remembers it", async () => {
  const five = (percent: number) => ({ label: "5h" as const, percent, resetsAt: NOW + 2 * 3600 });
  const rows = [row("Claude", week(28), five(74)), row("Codex", five(10))];
  await show(ROWS);
  await pick("Wykres");
  expect(host.querySelectorAll('[aria-label="Zakres wykresu"]'), "no window of five hours, no choice").toHaveLength(0);
  await show(rows);
  expect(host.querySelectorAll(".lim-chips button")).toHaveLength(1);
  await pick("5 h");
  expect(host.querySelector(".lim-area")!.getAttribute("aria-label")).toBe("Okno 5 h 74%: Skończy się dzisiaj o 17:00");
  expect([...host.querySelectorAll(".lim-x span")].map((e) => e.textContent)).toEqual(["14:00", "15:00", "16:00", "17:00"]);
  expect(host.querySelector(".lim-side")!.textContent).toContain("tempo 24.7% na godzinę, na koniec okna ok. 123%do resetu: najwyżej 13% na godzinę");
  expect([...host.querySelectorAll(".lim-chips button")].map((b) => b.textContent), "also an account without a weekly limit").toEqual(["Claude", "Codex"]);
  await close(); open();
  await show(rows);
  expect(host.querySelector(".lim-area")!.getAttribute("aria-label")).toContain("Okno 5 h");
});

it("stands in every view with limits that are spent, unused, new or all last", async () => {
  const early = { ...week(1), resetsAt: NOW + 7 * DAY - 600 };
  for (const [rows, hero] of [
    [[row("Claude", week(100))], "Wyczerpany, odnowi się za"], [[row("Claude", week(0))], "Najbliżej końca jest"], [[row("Claude", early)], "Za wcześnie na prognozę"], [[row("Claude", week(28))], "Wszystko starczy do resetu."],
  ] as const) {
    await show([...rows]);
    for (const view of ["Paski", "Wykres", "Oś czasu"]) await pick(view);
    expect(host.querySelector(".lim-hero")!.textContent).toContain(hero);
    expect(host.innerHTML).not.toMatch(/NaN|Infinity|undefined/);
  }
  await show([row("Codex", { ...week(5), label: "5h" })]);
  expect(host.innerHTML, "nothing without a weekly limit").toBe("");
});

it("ranks a new high-usage limit above a low lasting limit in Timeline view", async () => {
  const freshHigh = { label: "7d" as const, percent: 85, resetsAt: NOW + 7 * DAY - 600, group: "Fable" };
  await show([row("Claude", week(5), freshHigh)]);
  await pick("Oś czasu");
  expect(host.querySelector(".lim-hero")!.textContent).toContain("Fable");
});
