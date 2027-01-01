// @vitest-environment happy-dom
// The cards at the top of Rozmowy: only conversations the owner opened and has not closed.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "@desk2/protocol";
import { displayCombo } from "@/lib/keys";
import { api } from "@/lib/api";
import { backgroundApi } from "@/lib/background";
import { ChatStore, type ChatBackend } from "@/lib/chatStore";
import { keepDraft, readDraft } from "@/lib/composerDrafts";
import { KeptChats, showLoose, takeLoose, takeVoice } from "@/lib/keptChats";
import { MessageQueue } from "@/lib/messageQueue";
import { setPrefs } from "@/state/prefs";

const fake = vi.hoisted(() => ({
  chats: {} as Record<string, any>,
  desk: { accounts: [], agents: [], layout: { saved: {} }, updateLayout: () => {}, home: "/home/u", openProjectSession: () => {}, locked: false },
  notices: { view: { rows: [], dots: [] } },
  toast: () => {},
  go: () => {},
}));
vi.mock("@/state/chats", async () => {
  const react = await import("react");
  return { useChats: () => ({ ...fake.chats, threads: react.useSyncExternalStore(fake.chats.store.subscribe, fake.chats.store.getSnapshot) }) };
});
vi.mock("@/state/deskContext", () => ({ useDesk: () => fake.desk }));
vi.mock("@/state/notices", () => ({ useNotices: () => fake.notices }));
vi.mock("@/state/resume", () => ({ useResumeSession: () => fake.go }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => fake.go }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => fake.toast }));
vi.mock("@/components/file-panel/FilePanel", () => ({ FilePanelLayout: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/chat/ChatPane", () => ({ ChatPane: ({ threadId }: { threadId: string }) => <div data-thread={threadId}><textarea aria-label="Wiadomość" /></div> }));

import { Component } from "./dc/rozmowa.logic";
import { ConversationsView } from "./rozmowa";

const backend = () => ({
  start: vi.fn(async () => {}), send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), answer: vi.fn(async () => {}), close: vi.fn(async () => {}),
}) satisfies ChatBackend;

let root: Root;
let host: HTMLDivElement;
let agents: ReturnType<typeof backend>;
let stops: (() => void)[] = [];
let now = 1000;

/** New stores over the same storage are a restart of Desk. */
const startDesk = () => {
  stops.forEach((stop) => stop());
  agents = backend();
  const store = new ChatStore(agents, () => now);
  const kept = new KeptChats(store, localStorage);
  const queue = new MessageQueue(store, agents, localStorage);
  stops = [kept.connect(), queue.connect()];
  fake.chats = { store, kept, queue };
};
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
const draw = async () => {
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><ConversationsView /></QueryClientProvider>));
  await settle();
};
const leave = () => act(async () => root.render(<div />));
const restart = async () => {
  await leave();
  takeLoose();
  startDesk();
  await draw();
};

const create = (id: string) => fake.chats.store.create({ id, cwd: "/chat", projectPath: null, projectName: "" });
const emit = (id: string, type: string, more = {}) => {
  fake.chats.store.handleEvent({ chatId: id, type, ...more } as ChatEvent);
  fake.chats.store.flush();
};
/** A conversation with one question and answer; its title is the question. */
const talk = (id: string, question: string) => act(async () => {
  now += 1000;
  create(id);
  await fake.chats.store.send(id, question);
  emit(id, "turn_start");
  emit(id, "text_delta", { text: "ok" });
  emit(id, "turn_end", { sessionId: `s-${id}`, interrupted: false });
});
/** One whose agent is still writing. */
const working = (id: string, question: string) => act(async () => {
  now += 1000;
  create(id);
  await fake.chats.store.send(id, question);
  emit(id, "turn_start");
});

const click = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await settle();
};
const cards = () => [...host.querySelectorAll<HTMLButtonElement>(".ptab-main")].map((b) => b.dataset.title ?? "");
const listed = () => [...host.querySelectorAll<HTMLButtonElement>(".conv-main")].map((b) => b.title);
const open = (title: string) => click([...host.querySelectorAll<HTMLButtonElement>(".conv-main")].find((b) => b.title === title));
const card = (title: string) => click([...host.querySelectorAll<HTMLButtonElement>(".ptab-main")].find((b) => b.dataset.title === title));
const close = (title: string) => click(host.querySelector(`.ptab-x[aria-label="Zamknij kartę ${title}"]`));
const newChat = () => click(host.querySelector(".new-chat"));
const tempChat = async () => {
  await click(host.querySelector(".new-chat-more"));
  await click(host.querySelector(".temp-chat"));
};
const shown = () => host.querySelector("[data-thread]")?.getAttribute("data-thread") ?? "";

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setPrefs({ lang: "pl" });
  localStorage.clear();
  takeLoose();
  vi.spyOn(api, "chatDir").mockResolvedValue("/chat");
  vi.spyOn(api, "sessionHistoryListing").mockResolvedValue({ sessions: [], botSessions: [] });
  vi.spyOn(api, "onHandoff").mockResolvedValue(() => {});
  vi.spyOn(api, "tempChatCreate").mockImplementation(async (id) => ({ id, cwd: `/tmp/${id}` }) as never);
  vi.spyOn(api, "tempChatClose").mockResolvedValue(undefined as never);
  startDesk();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await draw();
});
afterEach(async () => {
  await act(async () => root.unmount());
  stops.forEach((stop) => stop());
  stops = [];
  host.remove();
  vi.restoreAllMocks();
});

describe("Rozmowy: cards only for what the owner opened", () => {
  it("gives no card to a conversation that only exists, however it came to be", async () => {
    await talk("c1", "Z telefonu");
    await working("c2", "Praca w tle");
    expect(cards()).toEqual([]);
    expect(shown()).toBe("");
    expect(listed()).toEqual(["Praca w tle", "Z telefonu"]);
    expect(host.querySelector('.conv[data-status="working"] .conv-main')?.getAttribute("title")).toBe("Praca w tle");
  });

  it("sends one held by voice to Głos: here it has neither a card nor a row", async () => {
    await act(async () => { fake.chats.store.create({ id: "fn", cwd: "/chat", projectPath: null, projectName: "", title: "Co to?", voice: true }); });
    await act(async () => showLoose("fn"));
    await settle();
    expect(cards()).toEqual([]);
    expect(listed()).toEqual([]);
    expect(takeVoice()).toBe("fn");
  });

  it("opens the card from the list, and goes to it the next time", async () => {
    await talk("c1", "Pierwsza");
    await talk("c2", "Druga");
    await open("Pierwsza");
    await open("Druga");
    await open("Pierwsza");
    expect(cards()).toEqual(["Pierwsza", "Druga"]);
    expect(shown()).toBe("c1");
    await act(async () => {
      await fake.chats.store.send("c1", "[Obraz #1] Włącz logowanie przez Google");
      emit("c1", "turn_start");
      emit("c1", "text_delta", { text: "Logowanie działa" });
      emit("c1", "turn_end", { sessionId: "s-c1", interrupted: false });
    });
    expect(cards()).toEqual(["Włącz logowanie przez Google", "Druga"]);
    expect(listed()).toContain("Włącz logowanie przez Google");
    await card("Druga");
    expect(shown()).toBe("c2");
  });

  it("puts a new conversation in front and keeps the cards over a visit to another screen", async () => {
    await talk("c1", "Pierwsza");
    await open("Pierwsza");
    await newChat();
    await leave();
    await draw();
    expect(cards()).toEqual(["Nowa rozmowa", "Pierwsza"]);
    expect(shown()).not.toBe("c1");
  });

  it("goes to the card beside the closed one", async () => {
    for (const [id, title] of [["c1", "Pierwsza"], ["c2", "Druga"], ["c3", "Trzecia"]]) {
      await talk(id, title);
      await open(title);
    }
    await card("Druga");
    await close("Druga");
    expect(shown()).toBe("c3");
    await close("Trzecia");
    expect([cards(), shown()]).toEqual([["Pierwsza"], "c1"]);
  });

  it("takes only the card away: the work, the queue, the written text and the list stay", async () => {
    await working("c1", "Długie zadanie");
    keepDraft("c1", { text: "niewysłane", attachments: [] });
    await act(async () => void fake.chats.queue.add("c1", "Potem podsumuj", [], "after"));
    await open("Długie zadanie");
    await close("Długie zadanie");
    expect([cards(), shown()]).toEqual([[], ""]);
    expect(fake.chats.store.get("c1").chat.busy).toBe(true);
    expect(agents.interrupt).not.toHaveBeenCalled();
    expect(agents.close).not.toHaveBeenCalled();
    expect(fake.chats.queue.list("c1").map((m: { text: string }) => m.text)).toEqual(["Potem podsumuj"]);
    expect(readDraft("c1").text).toBe("niewysłane");
    expect(listed()).toEqual(["Długie zadanie"]);
  });

  it("drops a new conversation in which nothing was written, and keeps one with a draft", async () => {
    await newChat();
    await close("Nowa rozmowa");
    expect(listed()).toEqual([]);
    await newChat();
    keepDraft(shown(), { text: "szkic", attachments: [] });
    await close("Nowa rozmowa");
    expect([cards(), listed()]).toEqual([[], ["Nowa rozmowa"]]);
  });

  it("gives a temporary conversation the same rights as an ordinary new one", async () => {
    const layout = fake.desk.layout as { saved: object; permDefault?: string };
    for (const permDefault of ["ask", "yolo"]) {
      layout.permDefault = permDefault;
      await leave();
      await draw();
      await tempChat();
      expect(fake.chats.store.get(shown())!.meta).toMatchObject({ temporary: true, perm: permDefault });
    }
    delete layout.permDefault;
  });

  it("ends a temporary conversation with its card, as its button promises", async () => {
    await tempChat();
    const id = shown();
    await close("Rozmowa tymczasowa · tymczasowa");
    expect(fake.chats.store.get(id)).toBeUndefined();
    expect(api.tempChatClose).toHaveBeenCalledWith(id);
  });

  it("brings back after a restart only the conversation last looked at", async () => {
    for (const [id, title] of [["c1", "Pierwsza"], ["c2", "Druga"], ["c3", "Trzecia"]]) {
      await talk(id, title);
      await open(title);
    }
    await card("Druga");
    await restart();
    expect([cards(), shown()]).toEqual([["Druga"], "c2"]);
    expect(listed()).toEqual(["Trzecia", "Druga", "Pierwsza"]);
    // The others are loaded as before: a queued message of one still finds it.
    expect(fake.chats.store.get("c1")).toBeTruthy();
  });

  it("does not let a temporary or a still empty conversation replace the one that comes back", async () => {
    await talk("c1", "Pierwsza");
    await open("Pierwsza");
    await newChat();
    await tempChat();
    await restart();
    expect([cards(), shown()]).toEqual([["Pierwsza"], "c1"]);
  });

  it("brings back nothing when the owner closed every card", async () => {
    await talk("c1", "Pierwsza");
    await open("Pierwsza");
    await close("Pierwsza");
    await restart();
    expect([cards(), shown()]).toEqual([[], ""]);
    expect(listed()).toEqual(["Pierwsza"]);
  });

  it("starts with one card after an update, not with the pile of the old version", async () => {
    await talk("c1", "Stara");
    await talk("c2", "Najnowsza");
    await talk("c3", "Średnia");
    now += 1000;
    await act(async () => {
      await fake.chats.store.send("c2", "jeszcze jedno");
      emit("c2", "turn_start");
      emit("c2", "turn_end", { sessionId: "s-c2", interrupted: false });
    });
    // What the old version left: the conversations, and nothing about cards.
    localStorage.removeItem("desk2.talk-last");
    await restart();
    expect([cards(), shown()]).toEqual([["Najnowsza"], "c2"]);
    expect(listed()).toHaveLength(3);
  });

  it("takes the card along when its conversation is removed or ended elsewhere", async () => {
    await talk("c1", "Pierwsza");
    await talk("c2", "Druga");
    await open("Pierwsza");
    await open("Druga");
    await act(async () => void fake.chats.kept.remove("c2"));
    await settle();
    expect([cards(), shown()]).toEqual([["Pierwsza"], "c1"]);
  });

  it("opens the one the owner asked for elsewhere: history, a notification, the held Fn key", async () => {
    await talk("c1", "Pierwsza");
    await act(async () => showLoose("c1"));
    await settle();
    expect([cards(), shown()]).toEqual([["Pierwsza"], "c1"]);
  });

  it("loads the one asked for when it is no longer in memory, as after its card was closed before a restart", async () => {
    await talk("c1", "Pierwsza");
    await act(() => fake.chats.store.close("c1"));
    await act(async () => showLoose("c1"));
    await settle();
    expect([cards(), shown()]).toEqual([["Pierwsza"], "c1"]);
  });

  it("stays where it is when asked for a conversation of a bot", async () => {
    await talk("c1", "Pierwsza");
    await open("Pierwsza");
    await talk("bot:x", "Rozmowa bota");
    await act(async () => showLoose("bot:x"));
    await settle();
    expect([cards(), shown()]).toEqual([["Pierwsza"], "c1"]);
  });

  it("hides a previously opened and pinned bot run from cards, results and search", async () => {
    await talk("human", "Pytanie człowieka");
    await talk("old-run", "Raport automatyczny");
    await open("Raport automatyczny");
    const previous = fake.desk.layout.saved;
    fake.desk.layout.saved = { "/chat": { "s-old-run": "Zapisany raport" } };
    try {
      vi.mocked(api.sessionHistoryListing).mockResolvedValue({ sessions: [], botSessions: ["s-old-run"] });
      await restart();
      expect(cards()).not.toContain("Raport automatyczny");
      expect(listed()).toEqual(["Pytanie człowieka"]);
      expect(host.textContent).not.toContain("Zapisany raport");
      const field = host.querySelector<HTMLInputElement>('input[type="search"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "raport");
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(listed()).toEqual([]);
    } finally {
      fake.desk.layout.saved = previous;
    }
  });

  it("opens a new composer and accepts input while history is still pending", async () => {
    let finish!: (value: Awaited<ReturnType<typeof api.sessionHistoryListing>>) => void;
    vi.mocked(api.sessionHistoryListing).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    await leave();
    await draw();
    await newChat();
    const composer = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Wiadomość"]')!;
    await act(async () => {
      composer.value = "Piszę w trakcie odczytu";
      composer.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(composer.value).toBe("Piszę w trakcie odczytu");
    await act(async () => finish({ sessions: [], botSessions: [] }));
    expect(composer.value).toBe("Piszę w trakcie odczytu");
  });

  it("does not draw the list anew with every word of an answer, only when something in it changes", async () => {
    await talk("c1", "Pierwsza");
    await working("c2", "Długa odpowiedź");
    await open("Długa odpowiedź");
    const draws = vi.spyOn(Component.prototype, "renderVals");
    for (let i = 0; i < 20; i++) await act(async () => emit("c2", "text_delta", { text: "słowo " }));
    expect(draws).not.toHaveBeenCalled();
    await act(async () => emit("c2", "turn_end", { sessionId: "s-c2", interrupted: false }));
    expect(draws).toHaveBeenCalled();
    expect(host.querySelector('.conv[data-status="working"]')).toBeNull();
    // What the list calls is of the newest render, also after draws that were left out.
    await open("Pierwsza");
    expect([cards(), shown()]).toEqual([["Długa odpowiedź", "Pierwsza"], "c1"]);
  });

  it("keeps the + button out of the strip that scrolls", () => {
    const button = `[aria-label="Nowa rozmowa ${displayCombo("chat")}"]`;
    expect(host.querySelector(`.pane-bar ${button}`)).toBeTruthy();
    expect(host.querySelector(`.ptabs ${button}`)).toBeNull();
  });

  it("shows the card tooltip only when the tab title is truncated and shows waiting count on list-open", async () => {
    await talk("c1", "Krótka");
    await open("Krótka");
    const btn = host.querySelector<HTMLButtonElement>(".ptab-main")!;
    const clip = btn.querySelector<HTMLElement>(".clip")!;
    // Not truncated: no tooltip.
    Object.defineProperty(clip, "scrollWidth", { value: 60, configurable: true });
    Object.defineProperty(clip, "clientWidth", { value: 120, configurable: true });
    await act(async () => btn.focus());
    expect(host.querySelector(".ptab-tip")).toBeNull();
    await act(async () => btn.blur());
    // Truncated: tooltip appears.
    Object.defineProperty(clip, "scrollWidth", { value: 260, configurable: true });
    Object.defineProperty(clip, "clientWidth", { value: 120, configurable: true });
    await act(async () => btn.focus());
    expect(host.querySelector(".ptab-tip")?.textContent).toBe("Krótka");
    await act(async () => btn.blur());
    expect(host.querySelector(".ptab-tip")).toBeNull();

    // Waiting count on .list-open
    await act(async () => emit("c1", "turn_start"));
    await act(async () => emit("c1", "permission_request", { id: "p1", tool: "Bash", summary: "rm -rf" }));
    await settle();
    expect(host.querySelector(".list-open em")?.textContent).toBe("1");
  });

  it("does not poll background_view while Desk is locked", async () => {
    const viewSpy = vi.spyOn(backgroundApi, "view").mockResolvedValue([]);
    const prev = (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    try {
      await leave();
      viewSpy.mockClear();
      fake.desk.locked = true;
      await draw();
      expect(viewSpy).not.toHaveBeenCalled();

      await leave();
      fake.desk.locked = false;
      await draw();
      expect(viewSpy).toHaveBeenCalledTimes(1);
    } finally {
      fake.desk.locked = false;
      if (prev === undefined) delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
      else (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = prev;
    }
  });
});
