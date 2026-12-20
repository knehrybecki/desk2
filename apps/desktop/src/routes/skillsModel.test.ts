import { describe, expect, it } from "vitest";
import type { DiscoveredMcpServer, DiscoveredSkill } from "@desk2/protocol";
import { buildServerRows, buildSkillRows } from "./skillsModel";

const skill = (over: Partial<DiscoveredSkill>): DiscoveredSkill => ({
  id: "x", name: "crm-db-rules", description: "d", path: "~/.claude/skills/crm-db-rules/SKILL.md", source: "claude-global",
  projectPath: null, hasScripts: true, syncedAgents: ["claude", "codex", "grok"], injectMode: "auto-inject", ...over,
});

describe("skills model", () => {
  it("maps synced agents to the codex/gemini/grok/opencode switches", () => {
    const [row] = buildSkillRows([skill({})]);
    expect(row.access).toBe("1010");
    expect(row.source).toBe("~/.claude/skills/crm-db-rules");
    expect(row.scripts).not.toBe("");
    expect(row.mode).toBe("Natywnie (SKILL.md)");
  });

  it("maps servers: claude is always on, http/sse show as HTTP, wireguard as route", () => {
    const server = { name: "crm", transport: "sse", syncedAgents: ["gemini"], enabled: true, useWireGuard: true } as DiscoveredMcpServer;
    const [row] = buildServerRows([server]);
    expect(row).toMatchObject({ access: "10100", transport: "HTTP", route: "WireGuard onetun", connected: true });
  });
});
