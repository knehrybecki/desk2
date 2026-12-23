import { expect, it } from "vitest";
import type { Layout, SessionInfo } from "@desk2/protocol";
import { buildSesModel } from "@/routes/sessionsModel";
import { chatReducer, emptyChat, type ChatState } from "./chatModel";
import type { Thread } from "./chatStore";
import { sessionOverrides } from "./sessionOverrides";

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
