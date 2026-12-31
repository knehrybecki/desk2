import type { DockerComposeGroup, DockerContainer, DockerError, DockerSnapshot } from "@desk2/protocol";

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
    if (rec.kind === "noAnswer") return { kind: "noAnswer" };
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

export type DockerLink = "ssh" | "tcp";

/** Splits a server address into the way of connecting and the rest. An address without a scheme keeps `link`. */
export function splitDockerUrl(text: string, link: DockerLink = "ssh"): { link: DockerLink; address: string } {
  const match = /^\s*(ssh|tcp):\/\/(.*)$/i.exec(text);
  return match ? { link: match[1].toLowerCase() as DockerLink, address: match[2].trim() } : { link, address: text.trim() };
}

/** What is wrong with a typed address, or null. Mirrors `validate_url` in docker_hosts.rs, which decides. */
export function dockerAddressProblem(link: DockerLink, address: string): "empty" | "port" | "invalid" | null {
  if (!address) return "empty";
  const match = /^(?:([\w.-]+)@)?([A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::(\d{1,5}))?$/.exec(address);
  if (!match) return "invalid";
  const [, user, host, port] = match;
  if (user?.startsWith("-") || host.startsWith("-") || (link === "tcp" && user)) return "invalid";
  if (port === undefined) return link === "tcp" ? "port" : null;
  return Number(port) > 0 && Number(port) < 65536 ? null : "port";
}

/** The address of a server as a part of a command, or null when it is not safe to put into a terminal. */
function shellUrl(url: string): string | null {
  const { link, address } = splitDockerUrl(url);
  if (url !== `${link}://${address}` || dockerAddressProblem(link, address)) return null;
  // Brackets of an IPv6 address are a pattern for the shell.
  return address.includes("[") ? `'${url}'` : url;
}

/** The command that opens a shell in a container, or null when a part is not safe to put into a terminal. */
export function dockerExecCommand(id: string, url: string | null): string | null {
  if (!isSafeContainerRef(id)) return null;
  if (url === null) return `docker exec -it ${id} sh`;
  const target = shellUrl(url);
  return target && `docker -H ${target} exec -it ${id} sh`;
}

/** The command that builds a Compose project from the current folder and starts it on a server, or null as above. */
export function dockerDeployCommand(project: string, url: string): string | null {
  const target = shellUrl(url);
  return target && isSafeContainerRef(project) ? `docker -H ${target} compose -p ${project} up -d --build` : null;
}

const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? "";

/**
 * The open project that a Compose project of a server is deployed from: the folder of its last deploy, or else the only
 * one with its name. With none or more than one there is no guess, because it would put the wrong code on the server.
 */
export function deployFolder(
  group: Pick<DockerComposeGroup, "name" | "projectDir" | "configFiles">,
  openPaths: readonly string[],
): string | null {
  const lastDirs = [group.projectDir, ...group.configFiles.map((file) => file.replace(/[\\/][^\\/]*$/, ""))];
  const last = new Set(openPaths.filter((path) => lastDirs.includes(path)));
  if (last.size > 0) return last.size === 1 ? [...last][0] : null;
  const named = new Set(openPaths.filter((path) => folderName(path).toLowerCase() === group.name.toLowerCase()));
  return named.size === 1 ? [...named][0] : null;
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
