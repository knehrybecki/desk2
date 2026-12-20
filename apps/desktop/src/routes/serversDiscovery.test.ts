import { describe, expect, it } from "vitest";
import type { ChatAgent, MapPrompt, ServerHost } from "@desk2/protocol";
import { buildDiscoveryThreadOptions, safeAliasesForCheck } from "./serversModel";

const host = (alias: string): ServerHost => ({
  alias,
  hostName: `${alias}.example.com`,
  user: "deploy",
  port: 22,
  identityFile: "~/.ssh/id_ed25519",
  proxyJump: null,
  tags: [],
  services: [],
});

const mapPrompt: MapPrompt = {
  prompt: "Map services on vps-crm",
  resultPath: "/tmp/desk/server-maps/vps-crm.json",
  cwd: "/tmp/desk/server-maps",
};

describe("servers discovery helpers", () => {
  it("builds Claude chat thread options with ask permission and prompt cwd", () => {
    const models: { agent: ChatAgent }[] = [{ agent: "codex" }, { agent: "claude" }];
    expect(buildDiscoveryThreadOptions("vps-crm", mapPrompt, models)).toEqual({
      cwd: "/tmp/desk/server-maps",
      projectPath: null,
      projectName: "",
      modelIdx: 1,
      perm: "ask",
      title: "Mapowanie: vps-crm",
    });
    expect(buildDiscoveryThreadOptions("vps-crm", mapPrompt, models, "Mapping: vps-crm").title).toBe(
      "Mapping: vps-crm",
    );
  });

  it("rejects missing Claude model or blank cwd", () => {
    expect(() => buildDiscoveryThreadOptions("vps-crm", mapPrompt, [{ agent: "codex" }])).toThrow(
      "Claude model is not available.",
    );
    expect(() =>
      buildDiscoveryThreadOptions("vps-crm", { ...mapPrompt, cwd: "   " }, [{ agent: "claude" }]),
    ).toThrow("Discovery cwd is empty.");
  });

  it("filters unsafe aliases, dot segments, and duplicates before checking results", () => {
    const hosts = [
      host("vps-crm"),
      host("vps-crm"),
      host("staging_api.1"),
      host("-oProxyCommand=x"),
      host("../secret"),
      host("a/b"),
      host("a;id"),
      host("."),
      host(".."),
      host(""),
    ];
    expect(safeAliasesForCheck(hosts)).toEqual(["vps-crm", "staging_api.1"]);
  });
});
