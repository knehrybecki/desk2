// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "@desk2/protocol";
import { chatReducer, emptyChat, type ChatState } from "@/lib/chatModel";
import { registerVisibleChat } from "@/lib/visibleChats";

// The lists keep their identity between renders, as they do in the app while no agent does anything.
const fake = vi.hoisted(() => ({ chats: { threads: [] as unknown[], store: {} }, desk: { states: [], sessions: [], hiddenSessions: [] }, programs: {} }));
vi.mock("@/state/chats", () => ({ useChats: () => fake.chats }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => fake.desk }));
vi.mock("@/lib/programStatus", () => ({ useProgramStatuses: () => fake.programs }));

import { AttentionCards, useAttention } from "./AttentionCards";

type Ev = ChatEvent extends infer E ? (E extends { chatId: string } ? Omit<E, "chatId"> : never) : never;
/** One answer in which `command` failed. Codex numbers its commands from the start in every answer. */
const answer = (chat: ChatState, command: string): ChatState => {
  const events: Ev[] = [
    { type: "turn_start" },
    { type: "tool_call", id: "item_2", name: "Bash", input: JSON.stringify({ command }) },
    { type: "tool_result", id: "item_2", ok: false, output: "no" },
    { type: "turn_end", sessionId: null, interrupted: false },
  ];
  return events.reduce((s, e) => chatReducer(s, { type: "event", event: { chatId: "bot:1", ...e } as ChatEvent, at: 1 }), chat);
};
const show = (chat: ChatState) => {
  fake.chats = { ...fake.chats, threads: [{ meta: { id: "bot:1", tile: null, title: "tes" }, chat }] };
};

function Cards() {
  const { cards, dismiss } = useAttention();
  return <AttentionCards cards={cards} dismiss={dismiss} open={() => {}} locked={false} />;
}

let root: Root;
let host: HTMLDivElement;
const mount = async () => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Cards />));
};
const unmount = async () => {
  await act(async () => root.unmount());
  host.remove();
};
const hide = () => act(async () => host.querySelector<HTMLButtonElement>("article button")!.click());

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
});
afterEach(unmount);

describe("a card of a conversation on screen", () => {
  const asks = (tool: string, input: object) =>
    [{ type: "turn_start" }, { type: "permission_request", id: "p1", tool, summary: JSON.stringify(input) }].reduce(
      (s, e) => chatReducer(s, { type: "event", event: { chatId: "bot:1", ...e } as ChatEvent, at: 1 }),
      emptyChat(),
    );

  it("does not repeat what the conversation asks, and comes when the person leaves it", async () => {
    show(asks("mcp__desk__browser", { action: "click", ref: "3-12", desk: { name: "Kup teraz", site: "allegro.pl" } }));
    const leave = registerVisibleChat("bot:1");
    await mount();
    expect(host.querySelector("article")).toBeNull();
    await act(async () => leave());
    expect(host.querySelector("article")!.textContent).toContain("Click „Kup teraz”?\nallegro.pl");
  });

  it("leaves a question to the form above its message field, and asks from anywhere else with a way there", async () => {
    show(asks("AskUserQuestion", { questions: [{ question: "Który kolor?", options: ["Biały"] }] }));
    const leave = registerVisibleChat("bot:1");
    await mount();
    expect(host.querySelector("article")).toBeNull();
    await act(async () => leave());
    expect(host.textContent).toContain("Który kolor?");
    expect([...host.querySelectorAll("article button")].at(-1)!.textContent).toMatch(/Otwórz|Open/);
  });
});

describe("a card of a failed command", () => {
  it("goes away on a click, and does not come back when the app starts again", async () => {
    show(answer(emptyChat(), "ls /nowhere"));
    await mount();
    expect(host.textContent).toContain("ls /nowhere");
    await hide();
    expect(host.querySelector("article")).toBeNull();
    await unmount();
    await mount();
    expect(host.querySelector("article")).toBeNull();
  });

  it("shows the next failure, also when the agent gives the command the same number", async () => {
    const first = answer(emptyChat(), "ls /nowhere");
    show(first);
    await mount();
    await hide();
    show(answer(first, "pnpm test"));
    await act(async () => root.render(<Cards />));
    expect(host.textContent).toContain("pnpm test");
  });
});
