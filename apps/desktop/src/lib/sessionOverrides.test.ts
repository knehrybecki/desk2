import { expect, it } from "vitest";
import type { Layout, SessionInfo } from "@desk2/protocol";
import { buildSesModel, sessionTitle } from "@/routes/sessionsModel";
import { chatReducer, emptyChat, type ChatState } from "./chatModel";
import type { Thread } from "./chatStore";
import { sessionOverrides, threadBrand } from "./sessionOverrides";

const status = (chat: ChatState) => {
  const thread = { meta: { id: "tile:s", tile: "s", modelIdx: 0 }, chat } as unknown as Thread;
  return buildSesModel({
    projects: [], sessions: [{ slug: "s", path: "/p", agent: "claude", instance: 0 } as SessionInfo], hidden: [], states: [], branches: new Map(),
    layout: { lanes: [[]], autostart: [], colors: {}, titles: {} } as unknown as Layout, now: 0, threadOverrides: sessionOverrides([thread], []),
  }).sessions[0].status;
};

it("a chat works, waits for a permission, and after a failure is not shown as done", () => {
  let chat = chatReducer(emptyChat(), { type: "user_send", id: "u", text: "x", attachments: [], at: 1 });
  expect(status(chat)).toBe("working");
  const asked = chatReducer(chat, { type: "event", at: 2, event: { type: "permission_request", id: "p", tool: "Bash", summary: "ls", cwd: "/p" } as never });
  expect(status(asked)).toBe("waiting");
  expect(status(chatReducer(asked, { type: "permission_answered", id: "p", allow: true, at: 3 }))).toBe("working");
  chat = chatReducer(chat, { type: "failed", message: "limit", at: 4 });
  expect(status(chat)).toBe("error");
  expect(status(chatReducer(chat, { type: "user_send", id: "v", text: "y", attachments: [], at: 5 }))).toBe("working");
});

it("a session knows which model its price mark is about", () => {
  const thread = { meta: { id: "seschat:s", tile: "s", modelIdx: 0, selectedModel: { agent: "claude", id: "claude-fable-5-2", name: "Fable 5.2", efforts: [], effort: null } }, chat: emptyChat() } as unknown as Thread;
  expect(sessionOverrides([thread], []).get("s")?.priced).toMatchObject({ agent: "claude", id: "claude-fable-5-2" });
});

it("a chat that nobody opened since the start has its kept name, after a name of the terminal and before its number", () => {
  const s = { slug: "p-2", path: "/p", agent: "claude", instance: 1 } as SessionInfo;
  const tr = (key: string) => key;
  expect(sessionTitle(s, {}, undefined, undefined, tr)).toMatch(/ #2$/);
  expect(sessionTitle(s, {}, undefined, undefined, tr, "Napraw koszyk")).toBe("Napraw koszyk");
  expect(sessionTitle({ ...s, title: "Z terminala" }, {}, undefined, undefined, tr, "Napraw koszyk")).toBe("Z terminala");
  expect(sessionTitle({ ...s, view: "chat", title: "Z terminala" }, {}, undefined, undefined, tr, "Napraw koszyk")).toBe("Napraw koszyk");
  expect(sessionTitle({ ...s, view: "chat" }, {}, undefined, undefined, tr, "↻ Tryb wytrwały · runda 1/50")).toMatch(/ #2$/);
});

it("formats raw Claude model ids into human-readable names in session list (N-3)", () => {
  const fromCurrent = {
    meta: { id: "seschat:s1", tile: "s1", modelIdx: 0 },
    chat: { ...emptyChat(), currentModel: "claude-opus-5-6" },
  } as unknown as Thread;
  const fromSelected = {
    meta: { id: "seschat:s2", tile: "s2", modelIdx: 0, selectedModel: { agent: "claude", id: "claude-haiku-5-5", name: "claude-haiku-5-5", efforts: [], effort: "low" } },
    chat: emptyChat(),
  } as unknown as Thread;
  const overrides = sessionOverrides([fromCurrent, fromSelected], []);
  expect(overrides.get("s1")?.modelLabel).toBe("Opus 5.6");
  expect(overrides.get("s2")?.modelLabel).toBe("Haiku 5.5");
});

it("keeps saved and default chat model names for unopened sessions after restart instead of falling back to Claude Code #2 (N-5)", () => {
  const storageMap = new Map<string, string>([
    [
      "desk2.loose.seschat:sklep-haiku-2",
      JSON.stringify({
        meta: {
          title: "",
          modelIdx: 0,
          effort: 0,
          selectedModel: { agent: "claude", id: "claude-haiku-5-5", name: "Haiku 5.5", efforts: ["low", "high"], effort: "low" },
        },
        sessionId: "sess-1",
        usage: null,
        turns: [],
      }),
    ],
  ]);
  const storage = { getItem: (key: string) => storageMap.get(key) ?? null };
  const layout = { lanes: [[]], autostart: [], colors: {}, titles: {}, chatUi: true } as unknown as Layout;
  const sessions: SessionInfo[] = [
    { slug: "sklep-haiku-2", path: "/p/sklep", agent: "claude", instance: 1 },
    { slug: "sklep-fresh-3", path: "/p/sklep", agent: "claude", instance: 2 },
    { slug: "sklep-shell-0", path: "/p/sklep", agent: "shell", instance: 0 },
  ];
  const overrides = sessionOverrides([], [], { sessions, layout, storage });
  const m = buildSesModel({
    projects: [],
    sessions,
    hidden: [],
    states: [],
    branches: new Map(),
    layout,
    now: 0,
    threadOverrides: overrides,
  });
  expect(m.sessions.map((s) => [s.slug, s.title, s.model])).toEqual([
    ["sklep-haiku-2", "Haiku 5.5 #2", "Haiku 5.5"],
    ["sklep-fresh-3", "Opus 5.6 #3", "Opus 5.6"],
    ["sklep-shell-0", "shell", "shell"],
  ]);
});

it("a chat with Antigravity has its mark and not the one of Gemini", () => {
  expect(threadBrand({}, "gemini", true)).toBe("antigravity");
  expect(threadBrand({}, "gemini", false)).toBe("gemini");
  expect(threadBrand({ autoModel: true }, "gemini", true)).toBe("auto");
});
