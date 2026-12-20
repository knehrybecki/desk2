import type { DockerContainer, DockerError, DockerSnapshot } from "@desk2/protocol";

export interface ParsedLogLine {
  ts: string;
  lvl: string;
  lvlCls: "" | "dkr-log-lvl--warn" | "dkr-log-lvl--err";
  msg: string;
  raw: string;
}

export interface NetworkSummary {
  name: string;
  project: string | null;
  containers: DockerContainer[];
}

export interface ResourceSummary {
  runningCount: number;
  totalCpu: number;
  memUsedBytes: number;
  memLimitBytes: number | null;
  ramPercent: number | null;
  imagesBytes: number;
  volumesBytes: number | null;
  diskUsedBytes: number;
}

/** Recognizes a structured DockerError returned by Tauri commands. */
export function parseDockerError(err: unknown): DockerError {
  if (typeof err === "object" && err !== null && "kind" in err) {
    const rec = err as { kind?: unknown; message?: unknown };
    if (rec.kind === "notInstalled") return { kind: "notInstalled" };
    if (rec.kind === "daemonDown") return { kind: "daemonDown" };
    if (rec.kind === "other") return { kind: "other", message: String(rec.message ?? "") };
  }
  return { kind: "other", message: String(err) };
}

/** Formats bytes using binary MiB/GiB units matching Docker's display. */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(1).replace(".", ",")} GB`;
  return `${Math.round(mb)} MB`;
}

/** Formats a decimal size string such as "4.2GB" or "120MB" into bytes, or null if unavailable. */
export function parseSizeBytes(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const match = /^([0-9]+(?:\.[0-9]+)?)\s*(B|kB|KB|MB|GB|TB|KiB|MiB|GiB|TiB)$/i.exec(trimmed);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num < 0) return null;
  const unit = match[2];
  const map: Record<string, number> = {
    b: 1,
    kb: 1_000,
    mb: 1_000_000,
    gb: 1_000_000_000,
    tb: 1_000_000_000_000,
    kib: 1024,
    mib: 1024 ** 2,
    gib: 1024 ** 3,
    tib: 1024 ** 4,
  };
  const mult = map[unit.toLowerCase()];
  return mult === undefined ? null : Math.round(num * mult);
}

export function formatCpu(cpuPercent: number): string {
  return `${Math.max(0, cpuPercent).toFixed(1).replace(".", ",")}%`;
}

export function resourceColor(pct: number): string {
  if (pct >= 90) return "var(--rose)";
  if (pct >= 75) return "var(--amber)";
  return "var(--fg-muted)";
}

/** Computes CPU, RAM, and disk totals from a real DockerSnapshot. */
export function summarizeResources(snapshot: DockerSnapshot): ResourceSummary {
  const containers = snapshot.groups.flatMap((g) => g.containers);
  const running = containers.filter((c) => isRunningState(c.state));
  const totalCpu = Math.min(100, running.reduce((acc, c) => acc + (c.cpuPercent || 0), 0));
  const memUsedBytes = running.reduce((acc, c) => acc + (c.memUsedBytes ?? 0), 0);
  const limitMax = running.reduce((max, c) => Math.max(max, c.memLimitBytes ?? 0), 0);
  const memLimitBytes = limitMax > 0 ? limitMax : null;
  const ramPercent = memLimitBytes ? Math.min(100, Math.round((memUsedBytes / memLimitBytes) * 100)) : null;

  const imagesBytes = snapshot.images.reduce((acc, im) => acc + (im.sizeBytes ?? parseSizeBytes(im.size) ?? 0), 0);
  let volumeTotal = 0;
  let hasVolumeSize = false;
  for (const vol of snapshot.volumes) {
    const parsed = parseSizeBytes(vol.size);
    if (parsed !== null) {
      volumeTotal += parsed;
      hasVolumeSize = true;
    }
  }
  const volumesBytes = hasVolumeSize ? volumeTotal : null;
  return {
    runningCount: running.length,
    totalCpu,
    memUsedBytes,
    memLimitBytes,
    ramPercent,
    imagesBytes,
    volumesBytes,
    diskUsedBytes: imagesBytes + (volumesBytes ?? 0),
  };
}

/** Derives unique networks and attached containers from snapshot groups. */
export function deriveNetworks(snapshot: DockerSnapshot): NetworkSummary[] {
  const map = new Map<string, NetworkSummary>();
  for (const group of snapshot.groups) {
    for (const c of group.containers) {
      for (const netName of c.networks) {
        const name = netName.trim();
        if (!name) continue;
        let entry = map.get(name);
        if (!entry) {
          entry = { name, project: c.project, containers: [] };
          map.set(name, entry);
        }
        entry.containers.push(c);
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export function isRunningState(state: string): boolean {
  return state.toLowerCase() === "running";
}

export function isStoppedState(state: string): boolean {
  const s = state.toLowerCase();
  return s === "exited" || s === "created" || s === "dead" || s === "stopped";
}

export function isTroubleContainer(c: DockerContainer): boolean {
  if (c.health === "unhealthy") return true;
  if (isStoppedState(c.state) && /exited \(([1-9]\d*)\)/i.test(c.status)) return true;
  return false;
}

/** Validates container ID/name before embedding it in a shell `docker exec` command. */
export function isSafeContainerRef(ref: string): boolean {
  return ref.length > 0 && !ref.startsWith("-") && /^[A-Za-z0-9_.-]+$/.test(ref);
}

/** Parses a raw Docker log line into timestamp, severity level, and message. */
export function parseLogLine(raw: string): ParsedLogLine {
  const trimmed = raw.replace(/\r$/, "");
  const full = /^(\d{2}:\d{2}:\d{2}(?:\.\d+)?)\s+(ERROR|WARN|WARNING|INFO|DEBUG|FATAL)\s+(.*)$/i.exec(trimmed);
  if (full) {
    const rawLvl = full[2].toUpperCase();
    const lvl = rawLvl === "WARNING" ? "WARN" : rawLvl === "FATAL" ? "ERROR" : rawLvl;
    return {
      ts: full[1],
      lvl,
      lvlCls: lvl === "ERROR" ? "dkr-log-lvl--err" : lvl === "WARN" ? "dkr-log-lvl--warn" : "",
      msg: full[3],
      raw: trimmed,
    };
  }
  const lower = trimmed.toLowerCase();
  const isErr = /\b(error|fatal|panic|exception)\b/.test(lower);
  const isWarn = !isErr && /\bwarn(ing)?\b/.test(lower);
  return {
    ts: "",
    lvl: isErr ? "ERROR" : isWarn ? "WARN" : "",
    lvlCls: isErr ? "dkr-log-lvl--err" : isWarn ? "dkr-log-lvl--warn" : "",
    msg: trimmed,
    raw: trimmed,
  };
}
