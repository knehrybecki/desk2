import { describe, expect, it } from "vitest";
import type { DockerSnapshot } from "@desk2/protocol";
import {
  deployFolder,
  deriveNetworks,
  dockerAddressProblem,
  dockerDeployCommand,
  dockerExecCommand,
  formatBytes,
  isSafeContainerRef,
  isTroubleContainer,
  parseDockerError,
  parseLogLine,
  parseSizeBytes,
  summarizeResources,
} from "./dockerModel";

const sampleSnapshot: DockerSnapshot = {
  groups: [
    {
      name: "acme-crm",
      isCompose: true,
      projectDir: "/srv/acme-crm",
      configFiles: ["/srv/acme-crm/docker-compose.yml"],
      status: "running(1), exited(1)",
      agentAccess: "readLogs",
      containers: [
        {
          id: "aaa111bbb222",
          name: "api",
          service: "api",
          project: "acme-crm",
          image: "acme-crm/api:dev",
          state: "running",
          status: "Up 2 hours (healthy)",
          health: "healthy",
          ports: [{ hostIp: "0.0.0.0", hostPort: 8000, containerPort: 8000, protocol: "tcp", label: "localhost:8000", previewUrl: "http://localhost:8000" }],
          cpuPercent: 5.5,
          memPercent: 2.0,
          memUsedBytes: 256 * 1024 * 1024,
          memLimitBytes: 1024 * 1024 * 1024,
          memUsage: "256MiB / 1GiB",
          networks: ["acme-crm_default", "edge"],
          mounts: ["pgdata"],
        },
        {
          id: "ccc333ddd444",
          name: "worker",
          service: "worker",
          project: "acme-crm",
          image: "acme-crm/worker:dev",
          state: "exited",
          status: "Exited (1) 3 minutes ago",
          health: "none",
          ports: [],
          cpuPercent: 0,
          memPercent: 0,
          memUsedBytes: null,
          memLimitBytes: null,
          memUsage: null,
          networks: ["acme-crm_default"],
          mounts: [],
        },
      ],
    },
  ],
  images: [
    { id: "i1", repository: "acme-crm/api", tag: "dev", size: "500MB", sizeBytes: 500_000_000, createdSince: "1d", createdAt: "", digest: null, usedBy: ["api"] },
    { id: "i2", repository: "node", tag: "20", size: "1GB", sizeBytes: null, createdSince: "2d", createdAt: "", digest: null, usedBy: [] },
  ],
  volumes: [
    { name: "pgdata", driver: "local", mountpoint: "/var/lib/pg", scope: "local", size: "2.5GB", project: "acme-crm", usedBy: ["api"] },
  ],
};

describe("docker model", () => {
  it("parses structured and fallback errors", () => {
    expect(parseDockerError({ kind: "notInstalled" })).toEqual({ kind: "notInstalled" });
    expect(parseDockerError({ kind: "daemonDown" })).toEqual({ kind: "daemonDown" });
    expect(parseDockerError({ kind: "other", message: "boom" })).toEqual({ kind: "other", message: "boom" });
    expect(parseDockerError(new Error("oops"))).toEqual({ kind: "other", message: "Error: oops" });
  });

  it("formats and parses byte sizes", () => {
    expect(formatBytes(0)).toBe("0 MB");
    expect(formatBytes(312 * 1024 * 1024)).toBe("312 MB");
    expect(formatBytes(1.5 * 1024 * 1024 * 1024)).toBe("1,5 GB");
    expect(parseSizeBytes("2.5GB")).toBe(2_500_000_000);
    expect(parseSizeBytes("N/A")).toBeNull();
  });

  it("summarizes CPU, RAM and disk usage", () => {
    const res = summarizeResources(sampleSnapshot);
    expect(res.runningCount).toBe(1);
    expect(res.totalCpu).toBe(5.5);
    expect(res.ramPercent).toBe(25);
    expect(res.imagesBytes).toBe(1_500_000_000);
    expect(res.volumesBytes).toBe(2_500_000_000);
    expect(res.diskUsedBytes).toBe(4_000_000_000);
  });

  it("derives sorted networks from containers", () => {
    const nets = deriveNetworks(sampleSnapshot);
    expect(nets.map((n) => n.name)).toEqual(["acme-crm_default", "edge"]);
    expect(nets[0].containers.map((c) => c.name)).toEqual(["api", "worker"]);
  });

  it("detects trouble containers and validates container refs", () => {
    expect(isTroubleContainer(sampleSnapshot.groups[0].containers[0])).toBe(false);
    expect(isTroubleContainer(sampleSnapshot.groups[0].containers[1])).toBe(true);
    expect(isSafeContainerRef("a4b8c1d2e3f4")).toBe(true);
    expect(isSafeContainerRef("--rm")).toBe(false);
    expect(isSafeContainerRef("bad;id")).toBe(false);
  });

  it("puts only a checked address and container into the terminal", () => {
    expect(dockerExecCommand("a4b8c1d2e3f4", null)).toBe("docker exec -it a4b8c1d2e3f4 sh");
    expect(dockerExecCommand("a4b8c1d2e3f4", "ssh://deploy@192.0.2.10")).toBe("docker -H ssh://deploy@192.0.2.10 exec -it a4b8c1d2e3f4 sh");
    expect(dockerExecCommand("a4b8c1d2e3f4", "tcp://[2001:db8::1]:2375")).toBe("docker -H 'tcp://[2001:db8::1]:2375' exec -it a4b8c1d2e3f4 sh");
    for (const url of ["ssh://a;id", "ssh://-oProxyCommand=x", "ssh://$(id)", "ssh://a b", "tcp://192.0.2.20", "unix:///x", " ssh://a", "ssh://a\nid"]) {
      expect(dockerExecCommand("a4b8c1d2e3f4", url), url).toBeNull();
    }
    expect(dockerExecCommand("bad;id", null)).toBeNull();
    expect(dockerDeployCommand("acme-crm", "ssh://deploy@192.0.2.10")).toBe("docker -H ssh://deploy@192.0.2.10 compose -p acme-crm up -d --build");
    expect(dockerDeployCommand("acme;id", "ssh://a")).toBeNull();
    expect(dockerDeployCommand("acme-crm", "ssh://a;id")).toBeNull();
    expect(dockerAddressProblem("tcp", "192.0.2.20")).toBe("port");
    expect(dockerAddressProblem("ssh", "deploy@192.0.2.10")).toBeNull();
  });

  it("deploys only from the one open folder that belongs to the project", () => {
    const shop = (projectDir: string | null, configFiles: string[] = []) => ({ name: "shop", projectDir, configFiles });
    expect(deployFolder(shop("/work/shop-copy"), ["/work/shop", "/work/shop-copy"])).toBe("/work/shop-copy");
    expect(deployFolder(shop("/srv/shop"), ["/work/Shop", "/work/other"])).toBe("/work/Shop");
    expect(deployFolder(shop(null), ["C:/work\\shop"])).toBe("C:/work\\shop");
    expect(deployFolder(shop("/srv/shop"), ["/a/shop", "/b/shop"])).toBeNull();
    expect(deployFolder(shop("/srv/shop"), ["/work/other"])).toBeNull();
    expect(deployFolder(shop("/a/one", ["/a/one/compose.yml", "/a/two/compose.yml"]), ["/a/one", "/a/two", "/a/shop"])).toBeNull();
  });

  it("parses structured and plain log lines", () => {
    const structured = parseLogLine("22:14:07 ERROR FATAL: boom");
    expect(structured.ts).toBe("22:14:07");
    expect(structured.lvl).toBe("ERROR");
    expect(structured.lvlCls).toBe("dkr-log-lvl--err");
    expect(structured.msg).toBe("FATAL: boom");

    const plainWarn = parseLogLine("WARN slow query 120ms");
    expect(plainWarn.lvl).toBe("WARN");
    expect(plainWarn.lvlCls).toBe("dkr-log-lvl--warn");
  });
});
