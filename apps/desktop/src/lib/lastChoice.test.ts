// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import type { Account, AgentInfo, Layout } from "@desk2/protocol";
import { readLastChoice, rememberAccount, rememberChoice, startChoice } from "./lastChoice";
import type { ThreadMeta } from "./chatStore";

const account = (id: string, isDefault: boolean) => ({ id, name: id, agent: "claude", dir: "", builtin: isDefault, isDefault }) as Account;
const accounts = [account("claude-default", true), account("firma2", false)];
const agents = [{ id: "claude", installed: true }, { id: "codex", installed: true }] as AgentInfo[];
const layout = { projectAccounts: {}, leaderAgent: "claude" } as unknown as Layout;
const opus = { agent: "claude" as const, id: "opus", name: "Opus", efforts: ["low", "high", "max"], effort: "max" };
const codex = { agent: "codex" as const, id: "gpt", name: "GPT", efforts: ["high"], effort: "high" };
const meta = (over: Partial<ThreadMeta>) => ({ modelIdx: 0, effort: 2, account: "claude-default", ...over }) as ThreadMeta;
const start = (l = layout, a = agents, acc = accounts) => startChoice(readLastChoice(), "claude", "/p", l, acc, a);

beforeEach(() => localStorage.clear());

describe("what a new session starts with", () => {
  it("is the default account when nothing was picked yet", () => {
    expect(start()).toEqual({ account: "claude-default", chat: { autoModel: false } });
    expect(start({ ...layout, leaderAgent: "auto" } as Layout).chat.autoModel).toBe(true);
  });

  it("is the model, effort and profile picked last", () => {
    rememberChoice(meta({ selectedModel: opus, account: "firma2" }), { selectedModel: opus });
    expect(start()).toMatchObject({ account: "firma2", chat: { selectedModel: opus, account: "firma2", autoModel: false } });
  });

  it("does not change with permissions", () => {
    rememberChoice(meta({ account: "firma2" }), { perm: "read" });
    expect(readLastChoice()).toEqual({});
  });

  it("keeps the Claude profile while another agent is used", () => {
    rememberAccount("firma2");
    rememberChoice(meta({ selectedModel: codex, account: undefined }), { selectedModel: codex });
    const next = start();
    expect(next.account).toBe("firma2");
    expect(next.chat).toMatchObject({ selectedModel: codex, account: undefined });
  });

  it("falls back when the account or the agent is gone", () => {
    rememberChoice(meta({ selectedModel: codex, account: undefined }), { selectedModel: codex });
    rememberAccount("removed");
    expect(start(layout, [agents[0]])).toEqual({ account: "claude-default", chat: { autoModel: false } });
  });

  it("remembers Auto", () => {
    rememberChoice(meta({ autoModel: true }), { autoModel: true });
    expect(start().chat.autoModel).toBe(true);
  });
});
