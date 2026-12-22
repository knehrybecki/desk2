import { describe, expect, it } from "vitest";
import type { HistorySession, PastEvent, Project } from "@desk2/protocol";
import { CHAT_MODELS } from "./chatCatalog";
import { findSessions, folderNames, groupSessions, modelName, pastChat, projectRoot, resumeModel } from "./sessionHistory";

const project = (path: string, worktreeOf: string | null = null): Project => ({ path, name: path.split("/").pop()!, lastActiveMs: 0, isGit: true, worktreeOf, claudeSessions: 0 });
const projects = [project("/p/crm"), project("/p/crm-wt", "/p/crm"), project("/p/crm-tools"), project("/p/shop")];
const session = (id: string, path: string, more: Partial<HistorySession> = {}): HistorySession => ({
  id, agent: "claude", account: "claude-default", path, title: id, last: null, model: null, branch: null, messages: null, modifiedMs: 0, tile: null, ...more,
});

describe("session history", () => {
  it("finds the project of a subfolder and of a worktree", () => {
    expect(projectRoot("/p/crm/apps/web", projects)).toBe("/p/crm");
    expect(projectRoot("/p/crm-wt/src", projects)).toBe("/p/crm");
    expect(projectRoot("/p/crm-tools", projects)).toBe("/p/crm-tools");
    expect(projectRoot("/elsewhere", projects)).toBe("/elsewhere");
  });

  it("shows the conversations of this folder, of the project with its worktrees, or all", () => {
    const all = [session("a", "/p/crm"), session("b", "/p/crm-wt"), session("c", "/p/crm/apps/web"), session("d", "/p/shop")];
    const ids = (scope: Parameters<typeof findSessions>[1], path: string) => findSessions(all, scope, path, "", projects).map((s) => s.id);
    expect(ids("folder", "/p/crm/")).toEqual(["a"]);
    expect(ids("project", "/p/crm-wt")).toEqual(["a", "b", "c"]);
    expect(ids("all", "/p/shop")).toEqual(["a", "b", "c", "d"]);
  });

  it("searches every word, without Polish letters and case", () => {
    const all = [
      session("a", "/p/crm", { title: "Zaokrąglanie kwot", last: { mine: false, text: "Łączna suma się zgadza" } }),
      session("b", "/p/shop", { title: "Koszyk", agent: "codex", model: "gpt-6.3-astra", branch: "feat/cart" }),
    ];
    const ids = (search: string) => findSessions(all, "all", "/", search, projects).map((s) => s.id);
    expect(ids("zaokraglanie LACZNA")).toEqual(["a"]);
    expect(ids("codex feat/cart")).toEqual(["b"]);
    expect(ids("koszyk crm")).toEqual([]);
    expect(ids("  ")).toEqual(["a", "b"]);
  });

  it("groups by folder in the order of the list", () => {
    const all = [session("a", "/p/shop"), session("b", "/p/crm"), session("c", "/p/shop")];
    expect(groupSessions(all).map((g) => [g.path, g.sessions.map((s) => s.id)])).toEqual([["/p/shop", ["a", "c"]], ["/p/crm", ["b"]]]);
  });

  it("names the folders so that two of them never look the same", () => {
    const paths = ["/p/crm", "/p/crm-wt", "/p/crm/apps/web", "/p/crm-wt/apps/web", "/x/notes", "/y/notes", "/z/shop"];
    expect([...folderNames(paths, projects)]).toEqual([
      ["/p/crm", "crm"], ["/p/crm-wt", "crm / crm-wt"], ["/p/crm/apps/web", "crm / apps/web"], ["/p/crm-wt/apps/web", "crm / web"],
      ["/x/notes", "x/notes"], ["/y/notes", "y/notes"], ["/z/shop", "shop"],
    ]);
  });

  it("names models as the chat does", () => {
    expect(["claude-opus-5-6", "claude-sonnet-4-20250514", "claude-opus-4-1-20250805", "claude-haiku-5-5", "gpt-6.3-astra", "my-model"].map(modelName))
      .toEqual(["Opus 5.6", "Sonnet 4", "Opus 4.1", "Haiku 5.5", "GPT-6.3-Astra", "my-model"]);
  });

  it("goes on with the model of the conversation", () => {
    const idx = (agent: string, id: string) => CHAT_MODELS.findIndex((m) => m.agent === agent && m.id === id);
    expect(resumeModel({ agent: "claude", model: "claude-sonnet-5-5" })).toEqual({ modelIdx: idx("claude", "sonnet") });
    expect(resumeModel({ agent: "codex", model: "gpt-6.2-sol" })).toEqual({ modelIdx: idx("codex", "gpt-6.2-sol") });
    expect(resumeModel({ agent: "codex", model: null })).toEqual({ modelIdx: CHAT_MODELS.findIndex((m) => m.agent === "codex") });
    expect(resumeModel({ agent: "claude", model: "claude-fable-5-2" })).toMatchObject({ modelIdx: idx("claude", "opus"), selectedModel: { agent: "claude", id: "claude-fable-5-2", name: "Fable 5.2" } });
  });

  it("turns the transcript into the messages of a chat, each answer with its own model and time", () => {
    const events: PastEvent[] = [
      { at: 1000, type: "user_message", text: "Pierwsze" },
      { at: 1100, type: "turn_start" },
      { at: 1200, type: "configuration", model: "claude-opus-5-5" },
      { at: 1300, type: "tool_call", id: "t", name: "Read", input: "{}" },
      { at: 1400, type: "tool_result", id: "t", ok: true, output: "treść" },
      { at: 1500, type: "text_delta", text: "Odpowiedź" },
      { at: 1600, type: "turn_end", sessionId: null, interrupted: false },
      { at: 2000, type: "user_message", text: "Drugie" },
      { at: 2100, type: "configuration", model: "claude-sonnet-5-6" },
      { at: 2200, type: "text_delta", text: "Urwana" },
      { at: 2300, type: "turn_end", sessionId: null, interrupted: true },
    ];
    const chat = pastChat(events, { id: "s1", agent: "claude", account: "claude-work", model: "claude-sonnet-5-6" });
    expect(chat).toMatchObject({ busy: false, sessionId: "s1", error: null });
    expect(chat.turns).toMatchObject([
      { role: "user", text: "Pierwsze", at: 1000 },
      { role: "agent", agent: "claude", account: "claude-work", model: "Opus 5.5", at: 1100, endedAt: 1600, running: false, interrupted: false, blocks: [{ kind: "tool", status: "ok" }, { kind: "text", text: "Odpowiedź" }] },
      { role: "user", text: "Drugie", at: 2000 },
      { role: "agent", model: "Sonnet 5.6", interrupted: true },
    ]);
    expect(pastChat([], { id: "s2", agent: "codex", account: "", model: null })).toMatchObject({ turns: [], sessionId: "s2" });
  });
});
