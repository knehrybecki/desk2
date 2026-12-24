// @vitest-environment happy-dom
// The form of a bot: silence when there is nothing new, and Mistral Vibe as its agent.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Bot } from "@desk2/protocol";
import { makeTr } from "@/i18n/tpl";
import { api } from "@/lib/api";
import { draftFromSpec, specFromDraft } from "./automationsModel";
import { BotsView } from "./bots";

const { env } = vi.hoisted(() => ({ env: { lang: "pl" as "pl" | "en" } }));
vi.mock("@/dc/useTr", () => ({ useTr: () => makeTr(env.lang) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/state/deskContext", () => {
  const agents = ["claude", "mistral-vibe"].map((id) => ({ id, name: id, command: id, installed: true }));
  const desk = { projects: [], layout: { permDefault: "ask", muted: [] }, home: "/fixture", agents, accounts: [], locked: false, paletteOpen: false, runOpen: false, newProjectOpen: false };
  return { useDesk: () => desk };
});
vi.mock("@/state/chats", () => {
  const chats = { store: { close: vi.fn(), get: () => undefined, create: vi.fn(), seed: vi.fn(), configure: vi.fn() }, threads: [] };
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

const news = {
  ...specFromDraft({ ...draftFromSpec(""), name: "News", prompt: "Notes", kind: "manual" }), id: "bot-1", avatar: "bot-blob-yellow", createdMs: 1,
  triggers: [{ kind: "manual" }], permissions: { mode: "yolo", allowedTools: [] },
} as Bot;

let root: Root;
let host: HTMLDivElement;
let update: ReturnType<typeof vi.fn>;
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 5))));
const click = async (el: HTMLElement) => {
  await act(async () => el.click());
  await settle();
};
const openForm = async (edit: string) => {
  await act(async () => root.render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><BotsView /></QueryClientProvider>));
  await settle();
  await click(host.querySelector<HTMLElement>(`button[aria-label="${edit}"]`)!);
};
const box = (text: string) => {
  const row = [...host.querySelectorAll("label")].find((l) => l.textContent?.includes(text));
  if (!row) throw new Error(`no checkbox ${text}`);
  return row.querySelector<HTMLInputElement>("input")!;
};
const save = () => click([...host.querySelectorAll<HTMLElement>("button.btn-primary")].find((b) => b.textContent?.startsWith("Zapisz"))!);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  env.lang = "pl";
  vi.spyOn(api, "automationsList").mockResolvedValue([news]);
  update = vi.spyOn(api, "automationsUpdate").mockResolvedValue(undefined as never) as never;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("saves the silence of a bot that has nothing new", async () => {
  await openForm("Edytuj bota");
  expect(box("Cisza, gdy nie ma nic nowego").checked).toBe(false);
  await click(box("Cisza, gdy nie ma nic nowego"));
  await save();
  expect(update).toHaveBeenCalledWith("bot-1", expect.objectContaining({ quietWhenNoAction: true }));
});

it("has the silence in English", async () => {
  env.lang = "en";
  await openForm("Edit bot");
  expect(box("Quiet when there is nothing new").checked).toBe(false);
});

it("gives a bot to Mistral Vibe", async () => {
  await openForm("Edytuj bota");
  const agent = host.querySelector<HTMLSelectElement>('select[aria-label="Agent"]')!;
  expect([...agent.options].map((o) => o.text)).toContain("Mistral Vibe");
  await act(async () => {
    agent.value = "mistral-vibe";
    agent.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await save();
  expect(update).toHaveBeenCalledWith("bot-1", expect.objectContaining({ agent: "mistral-vibe", model: "", effort: "" }));
});
