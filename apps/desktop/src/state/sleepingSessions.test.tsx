// @vitest-environment happy-dom
// What a new session and a woken one do to those that sleep in the same project.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SessionInfo, SleptSession } from "@desk2/protocol";
import { api } from "@/lib/api";
import { ChatStore } from "@/lib/chatStore";
import { sessionTileViews } from "@/lib/chatUi";
import { KeptChats } from "@/lib/keptChats";
import { tileChatId } from "@/lib/tileChat";
import { DeskProvider, useDesk } from "./deskContext";

let root: Root;
let desk: ReturnType<typeof useDesk>;
let live: SessionInfo[];
let kept: KeptChats;
let store: ChatStore;
const Probe = () => { desk = useDesk(); return null; };
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
const slugOf = (agent: string, instance: number) => `crm-${agent}-${instance}`;
const asleep = (agent: string, instance: number, more: Partial<SleptSession> = {}): SleptSession => ({ slug: slugOf(agent, instance), path: "/p/crm", agent, instance, account: "claude-default", sessionId: null, ...more });
const chatOf = (slug: string) => JSON.parse(kept.pack(slug) ?? "null")?.turns?.[0]?.text;

const start = async (slept: SleptSession[], sessions: SessionInfo[] = []) => {
  live = sessions;
  const boot = await api.bootstrap();
  vi.spyOn(api, "bootstrap").mockResolvedValue({ ...boot, sessions, states: [], layout: { ...boot.layout, lanes: [[]], autostart: [], hiddenProjects: [], hiddenSessionSlugs: [], slept } });
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><DeskProvider><Probe /></DeskProvider></QueryClientProvider>));
  await settle();
};
const keepChat = (slug: string, text: string) => kept.unpack(slug, JSON.stringify({ meta: { title: "", tile: slug, createdAt: 1, cwd: "/p/crm", projectPath: "/p/crm", projectName: "crm" }, sessionId: null, usage: null, turns: [{ id: "u", role: "user", text, attachments: [], at: 1 }] }));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  const off = vi.fn(async () => {});
  store = new ChatStore({ start: off, send: off, interrupt: off, answer: off, close: off });
  kept = new KeptChats(store, localStorage);
  vi.spyOn(api, "listSessions").mockImplementation(async () => [...live]);
  vi.spyOn(api, "openSession").mockImplementation(async (path, agent, instance) => {
    const slug = slugOf(agent, instance);
    if (!live.some((s) => s.slug === slug)) live = [...live, { slug, path, agent, instance, account: "claude-default" }];
    return slug;
  });
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
});

it("a new session takes a number of its own, is on the screen, and leaves the chat of the sleeping one", async () => {
  await start([asleep("claude", 0)]);
  keepChat("crm-claude-0", "stara rozmowa");
  let slug = "";
  await act(async () => { slug = await desk.openProjectSession("/p/crm", "claude", { account: "claude-default" }); });
  await settle();
  expect(slug).toBe("crm-claude-1");
  expect(chatOf("crm-claude-0")).toBe("stara rozmowa");
  expect(desk.sessions.map((s) => s.slug)).toEqual(["crm-claude-1"]);
});

it("a woken session gets its own number back and its kept chat is never gone", async () => {
  const item = asleep("claude", 0);
  await start([item]);
  keepChat("crm-claude-0", "stara rozmowa");
  let slug = "";
  await act(async () => { slug = await desk.openProjectSession("/p/crm", "claude", { account: "claude-default", wake: item }); });
  expect(slug).toBe("crm-claude-0");
  expect(chatOf("crm-claude-0")).toBe("stara rozmowa");
  expect(store.get(tileChatId(slug))).toBeUndefined();
});

it("only a missing agent that the person opens may be installed, and in a terminal they see", async () => {
  // As the core answers: Codex is not on this computer, so it is not on the list.
  const agent = (id: string) => ({ id, name: id, command: id, installed: true, installable: false, builtin: true, acp: false, installHint: "" });
  vi.spyOn(api, "listAgents").mockResolvedValue([agent("claude"), agent("shell")] as never);
  await start([]);
  const opened = async (id: string) => {
    let slug = "";
    await act(async () => { slug = await desk.openProjectSession("/p/crm", id, { account: `${id}-default`, view: "chat" }); });
    return { install: vi.mocked(api.openSession).mock.lastCall![13], view: sessionTileViews.peek(slug, id, {}) };
  };
  expect(await opened("claude")).toEqual({ install: false, view: "chat" });
  expect(await opened("codex")).toEqual({ install: true, view: "term" });
});

it("a session that has the number of a sleeping one since 2.0.14 is not taken for it", async () => {
  const item = asleep("claude", 0);
  await start([item], [{ slug: "crm-claude-0", path: "/p/crm", agent: "claude", instance: 0, account: "claude-default" }]);
  let slug = "";
  await act(async () => { slug = await desk.openProjectSession("/p/crm", "claude", { account: "claude-default", wake: item }); });
  expect(slug).toBe("crm-claude-1");
});
