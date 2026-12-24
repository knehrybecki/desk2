// @vitest-environment happy-dom
// A bot goes only after "Tak, usuń", from every place of the Boty screen, every time.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot } from "@desk2/protocol";
import { makeTr } from "@/i18n/tpl";
import { api } from "@/lib/api";
import { draftFromSpec, specFromDraft } from "./automationsModel";
import { BotsView } from "./bots";

const { env, toast, close } = vi.hoisted(() => ({ env: { lang: "pl" as "pl" | "en" }, toast: vi.fn(), close: vi.fn(async () => {}) }));
vi.mock("@/dc/useTr", () => ({ useTr: () => makeTr(env.lang) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => toast }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/state/deskContext", () => {
  // Full access by default: the question comes all the same.
  const desk = { projects: [], layout: { permDefault: "yolo", muted: [] }, home: "/fixture", agents: [], accounts: [], locked: false, paletteOpen: false, runOpen: false, newProjectOpen: false };
  return { useDesk: () => desk };
});
vi.mock("@/state/chats", () => {
  const chats = { store: { close, get: () => undefined, create: vi.fn(), seed: vi.fn(), configure: vi.fn() }, threads: [] };
  return { useChats: () => chats };
});
vi.mock("@/state/notices", () => {
  const notices = { view: { dots: [] }, act: vi.fn(), mute: vi.fn() };
  return { useNotices: () => notices };
});
vi.mock("@/components/chat/ChatPane", () => ({ ChatPane: () => null }));
vi.mock("@/components/bots/BotInspector", () => ({ BotInspector: () => null }));
vi.mock("@/components/bots/TeamChannelPane", () => ({ TeamChannelPane: () => null }));
vi.mock("@/components/links/SessionBrowser", () => ({ SessionBrowser: () => null }));

const bot = (id: string, name: string): Bot => ({
  ...specFromDraft({ ...draftFromSpec(""), name, prompt: "Notes", kind: "manual" }), id, name, avatar: "bot-blob-yellow", createdMs: 1, triggers: [{ kind: "manual" }], permissions: { mode: "yolo", allowedTools: [] },
}) as Bot;

let root: Root;
let host: HTMLDivElement;
let bots: Bot[];
let remove: ReturnType<typeof vi.fn>;
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 5))));
const show = async () => {
  await act(async () => root.render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><BotsView /></QueryClientProvider>));
  await settle();
};
const dialog = () => host.querySelector<HTMLElement>('[role="alertdialog"]');
const labelled = (label: string) => {
  const found = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!found) throw new Error(`no button ${label}`);
  return found;
};
const answer = (name: string) => {
  const found = [...dialog()!.querySelectorAll("button")].find((b) => b.textContent === name);
  if (!found) throw new Error(`no answer ${name}`);
  return found;
};
const click = async (button: HTMLElement) => {
  await act(async () => button.click());
  await settle();
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  env.lang = "pl";
  toast.mockClear();
  close.mockClear();
  bots = [bot("bot-1", "Notatki"), bot("bot-2", "Poczta")];
  vi.spyOn(api, "automationsList").mockImplementation(async () => bots);
  remove = vi.spyOn(api, "automationsDelete").mockImplementation(async (id) => { bots = bots.filter((b) => b.id !== id); }) as never;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each([
  ["the list", "Usuń Poczta", "Poczta", "bot-2"],
  ["the open bot", "Usuń bota", "Notatki", "bot-1"],
])("the bin of %s", (_, bin, name, id) => {
  it("asks each time, and a no in either way removes nothing", async () => {
    await show();
    await click(labelled(bin));
    expect(remove).not.toHaveBeenCalled();
    expect(dialog()!.textContent).toContain(`Na pewno usunąć bota ${name}?`);
    expect(dialog()!.textContent).toContain("rozmowa, pamięć, rutyny i historia uruchomień");
    expect(document.activeElement).toBe(answer("Anuluj"));

    await click(answer("Anuluj"));
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(labelled(bin));

    await click(labelled(bin));
    await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(dialog()).toBeNull();
    expect(remove).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(bots).toHaveLength(2);
  });

  it("removes the bot and its conversations once after a yes, also on a double click", async () => {
    await show();
    await click(labelled(bin));
    const yes = answer("Tak, usuń");
    await act(async () => { yes.click(); yes.click(); });
    await settle();
    expect(remove.mock.calls).toEqual([[id]]);
    expect(close.mock.calls).toEqual([[`bot:${id}`], [`bot-team:${id}`]]);
    expect(dialog()).toBeNull();
    expect(host.querySelector(`button[aria-label="Usuń ${name}"]`)).toBeNull();
  });
});

it("cannot be called off or repeated while the bot is being removed", async () => {
  let finish!: () => void;
  remove.mockImplementation(() => new Promise<void>((done) => { finish = done; }));
  await show();
  await click(labelled("Usuń bota"));
  await click(answer("Tak, usuń"));
  await click(answer("Tak, usuń"));
  await click(answer("Anuluj"));
  expect(dialog()).not.toBeNull();
  expect(remove).toHaveBeenCalledOnce();
  await act(async () => finish());
  await settle();
  expect(dialog()).toBeNull();
});

it("keeps the bot and says why when it could not be removed, and can try again", async () => {
  env.lang = "en";
  remove.mockRejectedValueOnce("Bot pracuje. Poczekaj na zakończenie, zanim go usuniesz.");
  await show();
  await click(labelled("Delete bot"));
  expect(dialog()!.textContent).toContain("Are you sure you want to remove the bot Notatki?");
  expect(dialog()!.textContent).toContain("conversation, memory, routines and run history");
  await click(answer("Yes, remove it"));
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe("The bot is working. Wait until it finishes before you remove it.");
  expect(close).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Notatki");
  await click(answer("Yes, remove it"));
  expect(remove).toHaveBeenCalledTimes(2);
  expect(dialog()).toBeNull();
});

it("tells a screen reader the whole question", async () => {
  await show();
  await click(labelled("Usuń bota"));
  expect(dialog()!.getAttribute("aria-label")).toBe("Usuń bota");
  expect(document.getElementById(dialog()!.getAttribute("aria-describedby")!)!.textContent).toContain("Na pewno usunąć bota Notatki?");
});
