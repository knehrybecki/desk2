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
  prompt: "Map services on vps-app",
  resultPath: "/tmp/desk/server-maps/vps-app.json",
  cwd: "/tmp/desk/server-maps",
};

describe("servers discovery helpers", () => {
  it("builds Claude chat thread options with ask permission and prompt cwd", () => {
    const models: { agent: ChatAgent }[] = [{ agent: "codex" }, { agent: "claude" }];
    expect(buildDiscoveryThreadOptions("vps-app", mapPrompt, models)).toEqual({
      cwd: "/tmp/desk/server-maps",
      projectPath: null,
      projectName: "",
      modelIdx: 1,
      perm: "ask",
      title: "Mapowanie: vps-app",
    });
    expect(buildDiscoveryThreadOptions("vps-app", mapPrompt, models, "Mapping: vps-app").title).toBe(
      "Mapping: vps-app",
    );
  });

  it("rejects missing Claude model or blank cwd", () => {
    expect(() => buildDiscoveryThreadOptions("vps-app", mapPrompt, [{ agent: "codex" }])).toThrow(
      "Claude model is not available.",
    );
    expect(() =>
      buildDiscoveryThreadOptions("vps-app", { ...mapPrompt, cwd: "   " }, [{ agent: "claude" }]),
    ).toThrow("Discovery cwd is empty.");
  });

  it("filters unsafe aliases, dot segments, and duplicates before checking results", () => {
    const hosts = [
      host("vps-app"),
      host("vps-app"),
      host("staging_api.1"),
      host("-oProxyCommand=x"),
      host("../secret"),
      host("a/b"),
      host("a;id"),
      host("."),
      host(".."),
      host(""),
    ];
    expect(safeAliasesForCheck(hosts)).toEqual(["vps-app", "staging_api.1"]);
  });
});
