// @vitest-environment happy-dom
// Głos → Rozmowy głosowe: the list of conversations held by voice, what was said in one, and taking it off the list.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatEvent, HistorySession, PastEvent } from "@desk2/protocol";
import { api } from "@/lib/api";
import { ChatStore } from "@/lib/chatStore";
import { isLoose, KeptChats, looseRows, showVoice, takeVoice } from "@/lib/keptChats";
import { fnThreadOptions, liveThreadOptions } from "@/lib/screenLive";
import { setPrefs } from "@/state/prefs";

const fake = vi.hoisted(() => ({
  core: {} as { store: ChatStore; kept: KeptChats },
  toast: vi.fn(),
  resume: vi.fn(async () => {}),
}));
vi.mock("@/state/chats", async () => {
  const react = await import("react");
  const threads = () => react.useSyncExternalStore(fake.core.store.subscribe, fake.core.store.getSnapshot);
  return { useChatsCore: () => fake.core, useQuietChats: () => ({ ...fake.core, threads: threads() }), useChatThread: (id: string) => threads().find((t) => t.meta.id === id) };
});
vi.mock("@/state/deskContext", () => ({ useDesk: () => ({ layout: { saved: {} } }) }));
vi.mock("@/state/resume", () => ({ useResumeSession: () => fake.resume }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => () => {} }));
vi.mock("./ui/toast", () => ({ useToast: () => fake.toast }));
vi.mock("./chat/ChatPane", () => ({ ChatPane: ({ threadId }: { threadId: string }) => <div data-thread={threadId} /> }));

import { VoiceTalks } from "./VoiceTalks";

const call: HistorySession = {
  id: "s-call", agent: "claude", account: "a", path: "/p", title: "Otwórz przeglądarkę", last: { mine: false, text: "Otwieram." }, model: null, branch: null, messages: null, modifiedMs: 9_000, tile: null, voice: true,
};
const SAID: PastEvent[] = [
  { at: 1, type: "user_message", text: "Rozmawiamy wyłącznie po polsku, od pierwszego słowa, także wtedy…" }, { at: 1, type: "turn_start" }, { at: 1, type: "text_delta", text: "OK" }, { at: 1, type: "turn_end", sessionId: "s-call", interrupted: false },
  { at: 2, type: "user_message", text: "Otwórz przeglądarkę" }, { at: 2, type: "turn_start" }, { at: 2, type: "text_delta", text: "Otwieram." }, { at: 2, type: "turn_end", sessionId: "s-call", interrupted: false },
];

let root: Root;
let host: HTMLDivElement;
let stop: () => void;
let now = 1_000;
const settle = () => act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); });
const draw = async () => {
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><VoiceTalks /></QueryClientProvider>));
  await settle();
};
const talk = async (id: string, options: Parameters<ChatStore["create"]>[0], asked: string, answer: string) => {
  now += 1_000;
  const { store } = fake.core;
  store.create({ ...options, id });
  await store.send(id, asked);
  for (const e of [{ type: "turn_start" }, { type: "text_delta", text: answer }, { type: "turn_end", sessionId: `s-${id}`, interrupted: false }]) store.handleEvent({ chatId: id, ...e } as ChatEvent);
  store.flush();
};
const rows = () => [...host.querySelectorAll<HTMLButtonElement>(".conv-main")];
const names = () => rows().map((r) => r.title);
const click = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await settle();
};
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text);

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setPrefs({ lang: "pl" });
  localStorage.clear();
  takeVoice();
  now = 1_000;
  vi.clearAllMocks();
  vi.spyOn(api, "sessionHistoryListing").mockResolvedValue({ sessions: [call, { ...call, id: "s-typed", title: "Napraw koszyk", voice: false }], botSessions: [] });
  vi.spyOn(api, "sessionTranscript").mockResolvedValue(SAID);
  const none = async () => {};
  const store = new ChatStore({ start: none, send: none, interrupt: none, answer: none, close: none }, () => now);
  const kept = new KeptChats(store, localStorage);
  stop = kept.connect();
  fake.core = { store, kept };
  await talk("c1", { cwd: "/chat", projectPath: null, projectName: "" }, "Plan urlopu", "ok");
  await talk("live", liveThreadOptions("/chat"), "Jesteś agentem sterującym komputerem Mac przez Desk.\n\nUżytkownik: Otwórz pocztę",
    '{"actions":[{"type":"open","app":"Mail","why":"poczta"},{"type":"click","on":"Odebrane"}],"done":true,"say":"Poczta jest otwarta."}');
  await talk("fn", fnThreadOptions("/chat", "Co to za błąd?"), "Co to za błąd?", "Brak uprawnień.");
  await store.close("live");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await draw();
});
afterEach(async () => {
  await act(async () => root.unmount());
  stop();
  host.remove();
  vi.restoreAllMocks();
});

describe("Rozmowy głosowe", () => {
  it("lists what was held by voice, and nothing else", () => {
    expect(names()).toEqual(["Otwórz przeglądarkę", "Co to za błąd?", "Otwórz pocztę"]);
    expect(rows()[2].textContent).toContain("Ekran na żywo · 1 min · 2 czynności");
  });

  it("shows a live session as words and actions, without the instructions and the JSON", async () => {
    await click(rows()[2]);
    const said = host.querySelector(".vt-lines")!.textContent!;
    expect(said).toContain("Otwórz pocztę");
    expect(said).toContain("Poczta jest otwarta.");
    expect(said).toContain("Otwarcie: Mail");
    expect(said).not.toMatch(/Jesteś agentem|"actions"/);
    // Read to the end, it does not stay in memory.
    await click(rows()[0]);
    expect(fake.core.store.get("live")).toBeUndefined();
    await act(async () => { await vi.waitFor(() => expect(host.querySelector(".vt-lines")?.textContent).toMatch(/^Otwórz przeglądarkę.*Otwieram\./)); });
  });

  it("opens a question asked with the held Fn key as a chat one can write on in", async () => {
    await act(async () => showVoice("fn"));
    await settle();
    expect(host.querySelector("[data-thread]")?.getAttribute("data-thread")).toBe("fn");
  });

  it("takes one off the list for good, and brings it back when that was a mistake", async () => {
    await click(rows()[0]);
    await click(button("Usuń"));
    await click(rows()[1]);
    await click(button("Usuń"));
    expect(names()).toEqual(["Co to za błąd?"]);
    await draw();
    expect(names()).toEqual(["Co to za błąd?"]);
    // Neither comes back to Rozmowy instead.
    const { store, kept } = fake.core;
    expect(looseRows(store.getSnapshot().filter(isLoose), kept.loose(), [call]).map((r) => r.id)).toEqual(["c1"]);
    await act(async () => fake.toast.mock.calls.forEach(([, , undo]) => undo()));
    await settle();
    expect(names()).toEqual(["Otwórz przeglądarkę", "Co to za błąd?", "Otwórz pocztę"]);
  });
});
