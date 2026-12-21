import { describe, expect, it } from "vitest";
import type { ServerHost, ServerInventory } from "@desk2/protocol";
import {
  addServiceToHost,
  filterHostsByTag,
  formatSshCommand,
  isSafeSshAlias,
  layoutTopology,
  mergeSshScan,
  recordHostChange,
  removeHostFromInventory,
  removeServiceFromHost,
  seedTouchFeed,
  tagCounts,
  toggleHostTag,
} from "./serversModel";

const host = (alias: string, over: Partial<ServerHost> = {}): ServerHost => ({
  alias,
  hostName: `${alias}.example.com`,
  user: "deploy",
  port: 22,
  identityFile: "~/.ssh/id_ed25519",
  proxyJump: null,
  tags: [],
  services: [],
  ...over,
});

describe("servers model", () => {
  it("filters hosts by environment tag and keeps canonical tag order", () => {
    const hosts = [
      host("prod-1", { tags: ["prod"] }),
      host("stg-1", { tags: ["staging"] }),
      host("dev-1", { tags: ["dev"] }),
    ];
    expect(filterHostsByTag(hosts, "all")).toHaveLength(3);
    expect(filterHostsByTag(hosts, "prod").map((h) => h.alias)).toEqual(["prod-1"]);
    expect(tagCounts(hosts)).toEqual({ all: 3, prod: 1, staging: 1, dev: 1 });
    expect(toggleHostTag(host("a", { tags: ["dev"] }), "prod").tags).toEqual(["prod", "dev"]);
  });

  it("merges ssh scans while preserving existing services and user tags", () => {
    const current: ServerInventory = {
      knownHostsCount: 2,
      hosts: [
        host("prod-1", {
          port: 22,
          tags: ["prod"],
          services: [{ name: "api", port: 3000, kind: "web", deployPath: "/srv/api" }],
        }),
      ],
    };
    const scanned: ServerInventory = {
      knownHostsCount: 5,
      hosts: [
        host("prod-1", { port: 2222, tags: [] }),
        host("dev-1", { tags: ["dev"] }),
      ],
    };
    const { inventory, added, updated } = mergeSshScan(current, scanned);
    expect(added).toBe(1);
    expect(updated).toBe(1);
    expect(inventory.knownHostsCount).toBe(5);
    expect(inventory.hosts[0].port).toBe(2222);
    expect(inventory.hosts[0].tags).toEqual(["prod"]);
    expect(inventory.hosts[0].services).toHaveLength(1);
    expect(inventory.hosts[1].alias).toBe("dev-1");
  });

  it("adds and removes services cleanly per host", () => {
    const inv: ServerInventory = { hosts: [host("web-1")], knownHostsCount: 1 };
    const withSvc = addServiceToHost(inv, "web-1", { name: "nginx", port: 443, kind: "web", deployPath: "/etc/nginx" });
    expect(withSvc.hosts[0].services).toHaveLength(1);
    const cleared = removeServiceFromHost(withSvc, "web-1", 0);
    expect(cleared.hosts[0].services).toEqual([]);
  });

  it("lays out jump hosts in column 2 and validates ssh alias safety", () => {
    const hosts = [host("bastion"), host("internal", { proxyJump: "bastion" })];
    const topo = layoutTopology(hosts);
    expect(topo.nodes.map((n) => n.id)).toEqual(["mac", "bastion", "internal"]);
    expect(topo.edges.find((e) => e.to === "internal")?.from).toBe("bastion");
    expect(topo.edges.find((e) => e.to === "internal")?.dashed).toBe(true);

    expect(isSafeSshAlias("vps-app_1")).toBe(true);
    expect(isSafeSshAlias("-oProxyCommand=x")).toBe(false);
    expect(formatSshCommand(host("vps-app"))).toBe("ssh vps-app");
    expect(isSafeSshAlias(".")).toBe(false);
    expect(isSafeSshAlias("..")).toBe(false);
    expect(seedTouchFeed(hosts).length).toBeGreaterThan(0);
    expect(seedTouchFeed([])).toEqual([]);
  });
});

describe("formatSshCommand never builds a command from unsafe fields", () => {
  it("returns null for an unsafe alias, whatever the other fields say", () => {
    for (const alias of ["a;rm -rf ~", "$(id)", "a b", "`x`", "-oProxyCommand=x", ".", "..", "", "a\nb"]) {
      expect(formatSshCommand(host(alias, { user: "u;x", hostName: "h$(y)" }))).toBeNull();
    }
  });
  it("uses only the alias for a safe host, even with odd user and host name", () => {
    expect(formatSshCommand(host("web-1", { user: "root;x", hostName: "$(id)", port: 2222 }))).toBe("ssh web-1");
  });
});

describe("persisted host change history", () => {
  it("caps changes at 4, preserves them across SSH scans, and removes them with the host", () => {
    let inv: ServerInventory = { hosts: [host("web-1")], knownHostsCount: 1, changes: {} };
    for (let i = 1; i <= 5; i++) {
      inv = recordHostChange(inv, "web-1", `change ${i}`, `12:0${i}`);
    }
    expect(inv.changes?.["web-1"]?.map((c) => c.text)).toEqual([
      "change 5",
      "change 4",
      "change 3",
      "change 2",
    ]);
    const merged = mergeSshScan(inv, { hosts: [host("web-1", { port: 2222 })], knownHostsCount: 2 });
    expect(merged.inventory.changes?.["web-1"]?.length).toBe(4);
    expect(merged.inventory.changes?.["web-1"]?.[0].text).toBe("change 5");
    const removed = removeHostFromInventory(merged.inventory, "web-1");
    expect(removed.changes?.["web-1"]).toBeUndefined();
  });
});
