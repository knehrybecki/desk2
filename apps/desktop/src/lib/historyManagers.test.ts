import type { HistorySession } from "@desk2/protocol";
import { describe, expect, it } from "vitest";
import type { Thread } from "./chatStore";
import type { ClosedRecord } from "./closedProjects";
import { knownChats, nestRows, withManagers } from "./historyManagers";
import type { KeptRecord } from "./keptChats";

const row = (id: string, more: Partial<HistorySession> = {}): HistorySession => ({
  id, agent: "claude", account: "a", path: "/p", title: `plik ${id}`, last: null, model: null, branch: null, messages: null, modifiedMs: 1, tile: null, ...more,
});
const kept = (sessionId: string, title: string, manager = false): KeptRecord => ({ id: sessionId, title, projectName: "", tile: null, sessionId, at: 1, agent: "claude", manager });
const keyOf = (s: HistorySession) => s.id;

describe("Managers in the history", () => {
  it("knows them from open chats, kept chats and closed projects, with the name the person gave", () => {
    const threads = [
      { meta: { tile: "crm-1", title: "Zadanie od sesji głównej: popraw koszyk" }, chat: { sessionId: "open" } },
      { meta: { tile: "crm-2", title: "Temat", managerMode: true }, chat: { sessionId: "named" } },
      { meta: { mirror: true, title: "Terminal", managerMode: true }, chat: { sessionId: "mirror" } },
    ] as unknown as Thread[];
    const session = (sessionId: string, title: string, manager: boolean) => ({ info: { agent: "claude" }, title, manager, chat: JSON.stringify({ sessionId }) });
    const closed = [{ sessions: [session("closed", "Wydanie 2.0.8", true), session("plain", "Claude Code #2", false), { info: { agent: "claude" }, title: "x", manager: false, chat: "{" }] }] as unknown as ClosedRecord[];
    expect(Object.fromEntries(knownChats(threads, [kept("kept", "Plan", true)], closed, { "crm-2": "Szef wydania" }))).toEqual({
      open: { title: "popraw koszyk", manager: false },
      named: { title: "Szef wydania", manager: true },
      kept: { title: "Plan", manager: true },
      closed: { title: "Wydanie 2.0.8", manager: true },
      plain: { title: "", manager: false },
    });
  });

  it("marks one that only its file, or only Desk, knows as a Manager", () => {
    const rows = [row("file"), row("desk"), row("none")];
    const counted = [row("file", { manager: true, messages: 7 }), row("desk", { messages: 2 }), row("none")];
    const seen = withManagers(rows, counted, new Map([["desk", { title: "Szef", manager: true }]]), keyOf);
    expect(seen.map((s) => [s.title, s.manager, s.messages])).toEqual([["plik file", true, 7], ["Szef", true, 2], ["plik none", false, null]]);
    // Before the slow count is ready.
    expect(withManagers(rows, undefined, new Map(), keyOf).map((s) => s.manager)).toEqual([false, false, false]);
  });

  it("puts its sessions right under it, each once", () => {
    const ids = (rows: HistorySession[]) => nestRows(rows).map((r) => [r.session.id, r.under]);
    expect(ids([row("kid", { lead: "boss" }), row("other"), row("boss"), row("lost", { lead: "gone" })]))
      .toEqual([["other", false], ["boss", false], ["kid", true], ["lost", false]]);
    expect(ids([row("x", { lead: "y" }), row("y", { lead: "x" }), row("z", { lead: "z" })])).toEqual([["z", false], ["x", false], ["y", true]]);
  });
});
