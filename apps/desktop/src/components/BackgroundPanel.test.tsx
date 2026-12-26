// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackgroundTask, BackgroundView } from "@/lib/background";
import { setPrefs } from "@/state/prefs";

const fake = vi.hoisted(() => ({ invoke: vi.fn(), navigate: vi.fn(), toast: vi.fn(), setActiveSlug: vi.fn(), desk: {} as Record<string, unknown> }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fake.invoke }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => fake.navigate }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => fake.toast }));
vi.mock("@/lib/runtime", () => ({ isTauriRuntime: () => true }));
const claude = { agent: "claude", id: "x" };
const threads = [
  { meta: { id: "seschat:s1", title: "Cart", tile: "s1", started: true, selectedModel: claude } },
  { meta: { id: "talk", title: "Photos", tile: null, started: true, selectedModel: claude } },
];
vi.mock("@/state/chats", () => ({ useChats: () => ({ threads }) }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => fake.desk }));

import { BackgroundChip, useSessionBackground } from "./BackgroundPanel";

const task = (id: string, over: Partial<BackgroundTask> = {}): BackgroundTask =>
  ({ id, name: `Task ${id}`, command: `run ${id}`, kind: "command", since: Date.now() - 180_000, until: null, stage: "running", answer: false, reason: null, told: false, process: false, unsure: false, deaf: false, ...over });

let root: Root;
let host: HTMLDivElement;
let views: BackgroundView[];
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
function Header() {
  const { rows, panel } = useSessionBackground(true, Date.now());
  const own = rows.s1;
  return <>{own && <button id="chip" onClick={own.toggle}>{own.text}</button>}{panel}</>;
}
const draw = async (node: React.ReactNode) => {
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>));
  await settle();
};
const click = async (el: Element | null | undefined) => {
  await act(async () => { (el as HTMLElement).focus(); (el as HTMLElement).click(); });
  await settle();
};
const escape = async () => {
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  await settle();
};
const panel = () => document.querySelector<HTMLElement>(".bt-panel");
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === text || b.getAttribute("aria-label") === text);
const calls = (name: string) => fake.invoke.mock.calls.filter(([n]) => n === name).map(([, args]) => args);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setPrefs({ lang: "pl" });
  views = [{ chatId: "seschat:s1", tasks: [task("b1"), task("b2")], lost: [], seen: false }];
  fake.desk = { sessions: [{ slug: "s1", path: "/work/shop", agent: "claude", instance: 0, view: "chat" }], hiddenSessions: [], projects: [{ path: "/work/shop", name: "shop" }], layout: { titles: {} }, setActiveSlug: fake.setActiveSlug, locked: false };
  fake.invoke.mockImplementation(async (name: string, args: { ids: string[] }) =>
    name === "background_view" ? views : name === "background_lines" ? Object.fromEntries(args.ids.map((id) => [id, [`first ${id}`, `last ${id}`]])) : name === "cloud_runs" ? [] : undefined);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

it("a new chat has no question mark, although its terminal runs behind it", async () => {
  views = [];
  const session = { slug: "s1", path: "/work/shop", agent: "claude", instance: 0, view: "term" };
  fake.desk = { ...fake.desk, sessions: [session] };
  await draw(<Header />);
  expect(button("W tle: ?")).toBeUndefined();
  fake.desk = { ...fake.desk, layout: { titles: {}, chatUi: false } };
  await draw(<Header />);
  expect(button("W tle: ?")).toBeDefined();
});

it("the list of all sessions does not count to zero what it does not know", async () => {
  views = [{ chatId: "seschat:s1", tasks: [], lost: ["Preview"], seen: false }];
  await draw(<BackgroundChip />);
  await click(button("Desk nie wie, co działa w tle"));
  expect(panel()!.querySelector("header")!.textContent).toBe("W tleWszystkie sesje: ?");
});

describe("the panel of one session", () => {
  it("shows what works, more on a click, and stops one by its id", async () => {
    await draw(<Header />);
    await click(host.querySelector("#chip"));
    expect(document.activeElement).toBe(panel());
    expect(panel()!.textContent).toContain("shop · Cart");
    expect(panel()!.textContent).toContain("Działa: 2");
    expect(panel()!.textContent).toContain("run b1last b1");
    expect(panel()!.textContent).not.toContain("first b1");
    await click(button("Task b1"));
    expect(panel()!.textContent).toContain("first b1\nlast b1");
    await click(button("Zatrzymaj: Task b1"));
    expect(calls("background_stop")).toEqual([{ chatId: "seschat:s1", ids: ["b1"] }]);
  });

  it("asks before it stops all; Escape takes back the question, then the panel, and the focus returns", async () => {
    await draw(<Header />);
    const chip = host.querySelector<HTMLElement>("#chip")!;
    await click(chip);
    await click(button("Zatrzymaj wszystkie"));
    const asked = document.querySelector("[role='alertdialog']")!;
    expect(asked.textContent).toContain("(2)? Agent zostaje włączony");
    expect(document.activeElement!.textContent).toBe("Anuluj");
    expect(calls("background_stop")).toEqual([]);
    await escape();
    expect(document.querySelector("[role='alertdialog']")).toBeNull();
    expect(panel()).not.toBeNull();
    await click(button("Zatrzymaj wszystkie"));
    await click(button("Zatrzymaj 2"));
    expect(calls("background_stop")).toEqual([{ chatId: "seschat:s1", ids: ["b1", "b2"] }]);
    await escape();
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(chip);
  });

  it("says that it stops, that it could not, and how the rest ended", async () => {
    views[0].tasks = [task("b1", { stage: "stopping" }), task("b2", { stage: "refused", reason: "Agent nie potwierdził końca." }), task("b3", { stage: "done", until: Date.now() }), task("b4", { stage: "owner", until: Date.now() })];
    await draw(<Header />);
    await click(host.querySelector("#chip"));
    const text = panel()!.textContent!;
    for (const part of ["Działa: 2", "Zatrzymuję…", "Czekam, aż agent potwierdzi koniec.", "Nie udało się zatrzymać. Agent nie potwierdził końca.", "Spróbuj ponownie", "Skończone", "Skończyło się samo", "Zatrzymane przez Ciebie."]) expect(text).toContain(part);
    expect(button("Zatrzymuję…")!.disabled).toBe(true);
    expect(button("Zatrzymaj: Task b3")).toBeUndefined();
    expect(button("Zatrzymaj wszystkie")).toBeUndefined();
  });

  it("does not know, and says so instead of nothing", async () => {
    views = [{ chatId: "seschat:s1", tasks: [], lost: ["Preview"], seen: false }];
    await draw(<Header />);
    expect(host.querySelector("#chip")!.textContent).toBe("W tle: ?");
    await click(host.querySelector("#chip"));
    expect(panel()!.textContent).toContain("Desk nie wie, czy to jeszcze działa.Preview");
    expect(panel()!.textContent).not.toContain("Nic już nie działa");
    await click(button("Ukryj"));
    expect(calls("background_forget")).toEqual([{ chatId: "seschat:s1" }]);
  });
});

describe("processes", () => {
  it("have a button only when Desk knows what they are, and their lines are not asked for", async () => {
    views[0] = { chatId: "seschat:s1", tasks: [task("p:1", { process: true, deaf: true }), task("p:2", { process: true, deaf: true })], lost: [], seen: true };
    views.push({ chatId: "?", tasks: [task("p:3", { process: true, unsure: true, reason: "Folder: /work" })], lost: [], seen: true });
    await draw(<BackgroundChip />);
    await click(host.querySelector("button"));
    expect(panel()!.textContent).toContain("Nie wiadomo, z której sesji");
    expect(panel()!.textContent).toContain("więc nie ma tu przycisku");
    expect(button("Zatrzymaj: Task p:3")).toBeUndefined();
    await click(button("Task p:3"));
    expect(panel()!.textContent).toContain("Folder: /work");
    expect(calls("background_lines")).toEqual([]);
    await click(button("Zatrzymaj: Task p:1"));
    expect(calls("background_stop")).toEqual([{ chatId: "seschat:s1", ids: ["p:1"] }]);
    await click(button("Zatrzymaj wszystkie"));
    expect(panel()!.textContent).toContain("nie dowie się o tym od Deska");
  });
});

describe("the count of all sessions", () => {
  it("is not there with nothing in the background, and with Desk locked", async () => {
    views = [];
    await draw(<BackgroundChip />);
    expect(host.textContent).toBe("");
    views = [{ chatId: "talk", tasks: [task("b9")], lost: [], seen: false }];
    fake.desk.locked = true;
    fake.invoke.mockClear();
    await draw(<BackgroundChip />);
    expect(host.textContent).toBe("");
    expect(calls("background_view")).toEqual([]);
  });

  it("counts sessions and conversations, reads lines only of an open row, and goes to the session", async () => {
    views.push({ chatId: "talk", tasks: [task("b9")], lost: [], seen: false }, { chatId: "closed", tasks: [], lost: ["Old build"], seen: false });
    await draw(<BackgroundChip />);
    expect(host.textContent).toBe("W tle: 3");
    await click(host.querySelector("button"));
    const text = panel()!.textContent!;
    for (const part of ["Wszystkie sesje: 3", "shop · Cart", "Photos", "Po zamkniętej sesji", "Old build"]) expect(text).toContain(part);
    expect(calls("background_lines")).toEqual([]);
    await click(button("Task b9"));
    expect(calls("background_lines")[0]).toEqual({ chatId: "talk", ids: ["b9"] });
    await click(button("shop · Cart"));
    expect(fake.setActiveSlug).toHaveBeenCalledWith("s1");
    expect(panel()).toBeNull();
  });
});
