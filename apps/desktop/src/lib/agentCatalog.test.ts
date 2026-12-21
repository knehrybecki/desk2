import { afterEach, describe, expect, it } from "vitest";
import { setAcpAgents } from "./tileChat";
import type { AgentInfo } from "@desk2/protocol";
import { agentBadge, autoCandidates, customAgentError, installAction, launchableAgents, viewFor } from "./agentCatalog";

const agent = (id: string, installed: boolean, over: Partial<AgentInfo> = {}): AgentInfo => ({
  id, name: id, command: id, installed, installable: false, builtin: true, acp: false, installHint: "", ...over,
});

describe("agent catalog", () => {
  const all = [agent("claude", false), agent("goose", true), agent("shell", true), agent("amp", true), agent("aider", false)];

  it("lists installed agents first, without the shell, keeping catalog order", () => {
    expect(launchableAgents(all).map((a) => a.id)).toEqual(["goose", "amp", "claude", "aider"]);
  });

  it("offers Auto routing only installed agents", () => {
    expect(autoCandidates(all)).toEqual(["goose", "amp"]);
  });

  afterEach(() => setAcpAgents([]));

  it("opens chat for built-in backends and installed ACP agents, the rest in the terminal", () => {
    expect(viewFor({ id: "claude" }, "chat")).toBe("chat");
    expect(viewFor({ id: "goose" }, "chat")).toBe("term");
    expect(viewFor({ id: "claude" }, "term")).toBe("term");
    setAcpAgents([agent("goose", true, { acp: true }), agent("amp", true), agent("cline", false, { acp: true })]);
    expect(viewFor({ id: "goose" }, "chat")).toBe("chat");
    expect(viewFor({ id: "amp" }, "chat")).toBe("term");
    expect(viewFor({ id: "cline" }, "chat")).toBe("term");
  });

  it("says how to install a missing agent", () => {
    expect(installAction(agent("amp", false, { installHint: "npm install -g @sourcegraph/amp" }))).toEqual({ kind: "command", text: "npm install -g @sourcegraph/amp" });
    expect(installAction(agent("grok", false, { installHint: "https://x.ai" }))).toEqual({ kind: "link", text: "https://x.ai" });
    expect(installAction(agent("amp", true, { installHint: "x" })).kind).toBe("none");
  });

  it("gives every agent a stable badge", () => {
    expect(agentBadge("goose", "Goose")).toEqual(agentBadge("goose", "Goose"));
    expect(agentBadge("goose", "Goose").letter).toBe("G");
    expect(agentBadge("goose").hue).not.toBe(agentBadge("amp").hue);
  });

  it("validates a custom agent: name, command and no shadowing of the catalog", () => {
    expect(customAgentError("", "x", all)).toMatch(/nazwę/);
    expect(customAgentError("mine", " ", all)).toMatch(/komendę/);
    expect(customAgentError("Goose", "goose", all)).toMatch(/już/);
    expect(customAgentError("my agent", "x", all)).toMatch(/Nazwa/);
    expect(customAgentError("mine", "mine --flag", all)).toBeNull();
  });
});
