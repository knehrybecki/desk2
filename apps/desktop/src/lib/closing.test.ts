import type { SessionInfo } from "@desk2/protocol";
import { describe, expect, it } from "vitest";
import { closeFacts, needsQuestion, type CloseView } from "./closing";
import { emptyChat, type ChatState } from "./chatModel";
import type { ChatStore } from "./chatStore";
import { idleOrphans } from "./orphans";

const view = (slug: string, more: Partial<CloseView> = {}): CloseView => ({ slug, title: slug, working: false, manager: false, queued: 0, ...more });
const ask = (slug: string, all: CloseView[], more = {}) => needsQuestion({ kind: "session", slug, ...more }, closeFacts([slug], all));

describe("what closing would interrupt", () => {
  it("counts the sessions, those that work, Managers with their open sessions, and unsent messages", () => {
    const all = [view("lead", { manager: true, queued: 2 }), view("a", { parent: "lead", working: true }), view("b", { parent: "lead" }), view("other", { working: true })];
    expect(closeFacts(["lead", "a"], all)).toEqual({ sessions: 2, working: ["a"], managers: [{ title: "lead", children: 2 }], queued: 2 });
  });

  it("asks about a project unless it has no session", () => {
    const project = { kind: "project", path: "/p", name: "p" } as const;
    expect(needsQuestion(project, closeFacts(["a"], [view("a")]))).toBe(true);
    expect(needsQuestion(project, closeFacts([], [view("a")]))).toBe(false);
  });

  it("asks about one session only when it works, has unsent messages, or is a Manager with open sessions", () => {
    expect(ask("a", [view("a")])).toBe(false);
    expect(ask("a", [view("a")], { ask: true })).toBe(true);
    expect(ask("a", [view("a", { working: true })])).toBe(true);
    expect(ask("a", [view("a", { queued: 1 })])).toBe(true);
    expect(ask("a", [view("a", { manager: true })])).toBe(false);
    expect(ask("a", [view("a", { manager: true }), view("b", { parent: "a" })])).toBe(true);
    // Its lead is a Manager; the session itself has nothing to lose.
    expect(ask("b", [view("a", { manager: true }), view("b", { parent: "a" })])).toBe(false);
  });
});

describe("an agent without its terminal", () => {
  const session = (slug: string, orphan = false): SessionInfo => ({ slug, path: "/p", agent: "claude", instance: 0, ...(orphan && { orphan }) });
  const store = (busy: Record<string, boolean>) =>
    ({ get: (id: string) => (id.slice(8) in busy ? { chat: { ...emptyChat(), busy: busy[id.slice(8)] } as ChatState } : undefined) }) as unknown as ChatStore;

  it("ends with its terminal when it does nothing, and stays until the person ends it when it works", () => {
    const known = new Map<string, "open" | "orphan">();
    expect(idleOrphans([session("idle"), session("busy")], store({ idle: false, busy: true }), known)).toEqual([]);
    expect(idleOrphans([session("idle", true), session("busy", true)], store({ idle: false, busy: true }), known)).toEqual(["idle"]);
    // Its answer is ready now: it must not vanish.
    expect(idleOrphans([session("busy", true)], store({ busy: false }), known)).toEqual([]);
  });

  it("is never ended when this window did not see it open: after a reload the person decides", () => {
    expect(idleOrphans([session("found", true)], store({ found: false }), new Map())).toEqual([]);
  });
});
