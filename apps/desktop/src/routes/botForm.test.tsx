// @vitest-environment happy-dom
// The form of a bot: silence when there is nothing new, Mistral Vibe as its agent, and what a new bot may do.
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot, BotTemplate } from "@desk2/protocol";
import { makeTr } from "@/i18n/tpl";
import { api } from "@/lib/api";
import { OPENBOT_QUICK_PRESETS } from "@/lib/botPresets";
import { draftFromSpec, specFromDraft } from "./automationsModel";
import { BotsView } from "./bots";

const { env } = vi.hoisted(() => ({ env: { lang: "pl" as "pl" | "en", permDefault: "ask" } }));
vi.mock("@/dc/useTr", () => ({ useTr: () => makeTr(env.lang) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/state/deskContext", () => {
  const agents = ["claude", "mistral-vibe"].map((id) => ({ id, name: id, command: id, installed: true }));
  const desk = { projects: [], layout: { get permDefault() { return env.permDefault; }, muted: [] }, home: "/fixture", agents, accounts: [], locked: false, paletteOpen: false, runOpen: false, newProjectOpen: false };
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
const render = async () => {
  await act(async () => root.render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><BotsView /></QueryClientProvider>));
  await settle();
};
const openForm = async (edit: string) => {
  await render();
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
  env.permDefault = "ask";
  vi.spyOn(api, "automationsList").mockResolvedValue([news]);
  update = vi.spyOn(api, "automationsUpdate").mockImplementation(async (id, spec) => ({ ...spec, id, createdMs: 0 })) as never;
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
  const triggers: Bot["triggers"] = [
    { kind: "schedule", cron: "0 9 * * *" }, { kind: "testResult", branch: "main", failuresOnly: false }, { kind: "gitIssue", label: "bug" },
  ];
  vi.mocked(api.automationsList).mockResolvedValue([{ ...news, projectPath: "/app", triggers }]);
  await openForm("Edytuj bota");
  expect(box("Cisza, gdy nie ma nic nowego").checked).toBe(false);
  await click(box("Cisza, gdy nie ma nic nowego"));
  await save();
  expect(update).toHaveBeenCalledWith("bot-1", expect.objectContaining({ quietWhenNoAction: true, triggers }));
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

it("keeps the button that saves in sight on a low window: only the fields scroll", async () => {
  await openForm("Edytuj bota");
  const fields = host.querySelector<HTMLElement>(".bots-form > .nb-body")!;
  expect(fields.contains(host.querySelector(".nb-name"))).toBe(true);
  expect(fields.contains(host.querySelector('select[aria-label="Uprawnienia"]'))).toBe(true);
  const saves = [...host.querySelectorAll(".bots-form button.btn-primary")].find((b) => b.textContent?.startsWith("Zapisz"))!;
  expect(fields.contains(saves)).toBe(false);
  // The dialog is never higher than the window and does not scroll itself.
  expect(readFileSync("../../packages/ui/src/styles/kit-coss.css", "utf8")).toMatch(/\n\.dialog \{[^}]*max-height: min\(100%, calc\(100vh/);
  expect(readFileSync("src/routes/bots.css", "utf8")).toMatch(/\.bots-form \{[^}]*overflow: hidden/);
  const styles = readFileSync("src/styles/rozmowa.css", "utf8");
  expect(styles).toMatch(/\.nb-body \{[^}]*min-height:0; overflow-y:auto/);
});

describe("what a new bot may do", () => {
  // A template of an older Desk, from before every new bot got full access.
  const reading: BotTemplate = { id: "digest", description: "", spec: { ...news, name: "Digest", permissions: { mode: "read", allowedTools: [] } } };
  let create: ReturnType<typeof vi.fn>;
  const access = () => host.querySelector<HTMLSelectElement>('select[aria-label="Uprawnienia"]')!;
  const choose = (mode: string) => act(async () => {
    access().value = mode;
    access().dispatchEvent(new Event("change", { bubbles: true }));
  });
  const button = (text: string) => [...host.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.trim().startsWith(text))!;
  const template = async (name: string) => {
    await click(button("Szablony"));
    await click([...host.querySelectorAll<HTMLElement>(".nb-tpl-chip")].find((b) => b.textContent?.trim() === name)!);
  };
  const typeName = (name: string) => act(async () => {
    const field = host.querySelector<HTMLInputElement>("input.nb-name")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, name);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const open = async () => {
    await render();
    await click(host.querySelector<HTMLElement>(".bots-add-btn")!);
  };
  const created = async () => {
    await click(button("Utwórz"));
    return (create.mock.lastCall![0] as Bot).permissions;
  };

  beforeEach(() => {
    create = vi.spyOn(api, "automationsCreate").mockResolvedValue(undefined as never) as never;
    vi.spyOn(api, "automationsTemplates").mockResolvedValue([reading]);
  });

  it("is everything in an empty form", async () => {
    await open();
    expect(access().value).toBe("yolo");
    await typeName("Helper");
    expect(await created()).toEqual({ mode: "yolo", allowedTools: [] });
  });

  it.each([...OPENBOT_QUICK_PRESETS.map((p) => p.name), "Digest"])("is everything from the template %s", async (name) => {
    await open();
    await template(name);
    expect(await created()).toEqual({ mode: "yolo", allowedTools: [] });
  });

  it.each(["read", "ask"])("stays at %s once the person chose it, also after a template", async (mode) => {
    await open();
    await choose(mode);
    await template(OPENBOT_QUICK_PRESETS[0].name);
    expect(await created()).toEqual({ mode, allowedTools: [] });
  });

  it("does not change with a template in the form of a saved bot", async () => {
    vi.mocked(api.automationsList).mockResolvedValue([{ ...news, permissions: { mode: "ask", allowedTools: [] } }]);
    await openForm("Edytuj bota");
    await template(OPENBOT_QUICK_PRESETS[0].name);
    await save();
    expect(update).toHaveBeenLastCalledWith("bot-1", expect.objectContaining({ permissions: { mode: "ask", allowedTools: [] } }));
  });

  it("does not change by itself for a saved bot when Desk starts", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke: () => Promise.reject(new Error("fixture")), transformCallback: () => 0 });
    vi.spyOn(api, "onAutomationsRun").mockResolvedValue(() => {});
    vi.spyOn(api, "onAutomationsChanged").mockResolvedValue(() => {});
    env.permDefault = "yolo";
    localStorage.clear();
    vi.mocked(api.automationsList).mockResolvedValue([{ ...news, permissions: { mode: "ask", allowedTools: [] } }]);
    await render();
    expect(update).not.toHaveBeenCalled();
  });
});
