import { isTauriRuntime } from "@/lib/runtime";
// Pure data helpers for the Serwery screen (zero React/Tauri dependencies).
import type { ChatAgent, MapPrompt, ServerChange, ServerHost, ServerInventory, ServerService, ServerTag, ServiceKind } from "@desk2/protocol";
import type { CreateOptions } from "../lib/chatStore";

export const ALL_TAGS: readonly ServerTag[] = ["prod", "staging", "dev"];
export const ALL_SERVICE_KINDS: readonly ServiceKind[] = ["web", "db", "cache", "queue", "other"];

export type HostIconKind = "mac" | "server" | "mcp" | "spark" | "globe" | "git";

export interface DiffLine {
  cls: "d-ctx" | "d-del" | "d-add";
  ln: string;
  text: string;
}

export interface TouchEvent {
  id: string;
  agent: string;
  agentName: string;
  session: string;
  project: string;
  hostId: string;
  type: "read" | "question" | "change";
  text: string;
  answer: string;
  time: string;
  pending: boolean;
  decision: "" | "approved" | "rejected";
  diffLines: DiffLine[];
  fresh: boolean;
}

export interface TopologyNode {
  id: string;
  host: ServerHost | null;
  mac: boolean;
  x: number;
  top: number;
  width: number;
  icon: HostIconKind;
  title: string;
  subtitle: string;
}

export interface TopologyEdge {
  id: string;
  from: string;
  to: string;
  path: string;
  dashed: boolean;
  labelText: string;
  mx: number;
  my: number;
  pillW: number;
}

export function tagBadgeClass(tag: ServerTag): string {
  if (tag === "prod") return "badge badge--rose";
  if (tag === "staging") return "badge badge--amber";
  return "badge badge--accent";
}

export function serviceKindBadgeClass(kind: ServiceKind): string {
  if (kind === "db") return "badge badge--amber";
  if (kind === "web") return "badge badge--emerald";
  if (kind === "cache") return "badge badge--accent";
  if (kind === "queue") return "badge badge--rose";
  return "badge";
}

export function inferHostIcon(host: ServerHost): HostIconKind {
  const hay = `${host.alias} ${host.hostName ?? ""}`.toLowerCase();
  if (hay.includes("mcp") || hay.includes("db") || host.services.some((s) => s.kind === "db")) return "mcp";
  if (hay.includes("spark") || hay.includes("gpu")) return "spark";
  if (hay.includes("git")) return "git";
  if (hay.includes("sklep") || hay.includes("shop") || hay.includes("web")) return "globe";
  return "server";
}

export function isSafeSshAlias(alias: string): boolean {
  return Boolean(alias) && alias !== "." && alias !== ".." && !alias.startsWith("-") && /^[a-zA-Z0-9._-]+$/.test(alias);
}

export function safeAliasesForCheck(hosts: readonly ServerHost[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const h of hosts) {
    if (isSafeSshAlias(h.alias) && h.alias !== "." && h.alias !== ".." && !seen.has(h.alias)) {
      seen.add(h.alias);
      out.push(h.alias);
    }
  }
  return out;
}

export function buildDiscoveryThreadOptions(
  alias: string,
  mapPrompt: MapPrompt,
  models: readonly { agent: ChatAgent }[],
  title?: string,
): CreateOptions {
  const modelIdx = models.findIndex((m) => m.agent === "claude");
  if (modelIdx < 0) throw new Error("Claude model is not available.");
  if (!mapPrompt.cwd.trim()) throw new Error("Discovery cwd is empty.");
  return {
    cwd: mapPrompt.cwd,
    projectPath: null,
    projectName: "",
    modelIdx,
    perm: "ask",
    title: title ?? `Mapowanie: ${alias}`,
  };
}

/**
 * The command to paste in a terminal, or `null` when the host cannot be put in one
 * safely. Only the alias is used (ssh reads the rest from ~/.ssh/config): user, host
 * name and port come from a file a remote or foreign host may have shaped, so they
 * never end up in a copyable command.
 */
export function formatSshCommand(host: Pick<ServerHost, "alias">): string | null {
  return isSafeSshAlias(host.alias) ? `ssh ${host.alias}` : null;
}

export function hostSubtitle(host: ServerHost): string {
  const base = host.hostName || host.alias;
  const port = host.port && host.port !== 22 ? `:${host.port}` : "";
  return `${base}${port}`;
}

export function filterHostsByTag(hosts: ServerHost[], tag: "all" | ServerTag): ServerHost[] {
  if (tag === "all") return hosts;
  return hosts.filter((h) => h.tags.includes(tag));
}

export function tagCounts(hosts: ServerHost[]): Record<"all" | ServerTag, number> {
  return {
    all: hosts.length,
    prod: hosts.filter((h) => h.tags.includes("prod")).length,
    staging: hosts.filter((h) => h.tags.includes("staging")).length,
    dev: hosts.filter((h) => h.tags.includes("dev")).length,
  };
}

export function totalServices(hosts: ServerHost[]): number {
  return hosts.reduce((sum, h) => sum + h.services.length, 0);
}

export function sortTags(tags: ServerTag[]): ServerTag[] {
  return ALL_TAGS.filter((t) => tags.includes(t));
}

export function toggleHostTag(host: ServerHost, tag: ServerTag): ServerHost {
  const has = host.tags.includes(tag);
  const next = has ? host.tags.filter((t) => t !== tag) : [...host.tags, tag];
  return { ...host, tags: sortTags(next) };
}

export function updateHostTags(inv: ServerInventory, alias: string, tag: ServerTag): ServerInventory {
  return {
    ...inv,
    hosts: inv.hosts.map((h) => (h.alias === alias ? toggleHostTag(h, tag) : h)),
  };
}

export function addHostToInventory(inv: ServerInventory, host: ServerHost): ServerInventory {
  return {
    ...inv,
    hosts: [...inv.hosts, { ...host, tags: sortTags(host.tags), services: [...host.services] }],
  };
}

function cloneChanges(changes: ServerInventory["changes"]): Record<string, ServerChange[]> {
  const out: Record<string, ServerChange[]> = {};
  if (!changes) return out;
  for (const [alias, list] of Object.entries(changes)) {
    out[alias] = list.map((c) => ({ ...c }));
  }
  return out;
}

/** Appends a persisted change entry for `alias` (capped to 4 newest entries). */
export function recordHostChange(
  inv: ServerInventory,
  alias: string,
  text: string,
  time: string,
  authorId = "owner",
): ServerInventory {
  const changes = cloneChanges(inv.changes);
  changes[alias] = [{ authorId, text, time }, ...(changes[alias] ?? [])].slice(0, 4);
  return { ...inv, changes };
}

export function removeHostFromInventory(inv: ServerInventory, alias: string): ServerInventory {
  const changes = cloneChanges(inv.changes);
  delete changes[alias];
  return {
    ...inv,
    hosts: inv.hosts.filter((h) => h.alias !== alias),
    changes,
  };
}

export function addServiceToHost(inv: ServerInventory, alias: string, svc: ServerService): ServerInventory {
  return {
    ...inv,
    hosts: inv.hosts.map((h) =>
      h.alias === alias ? { ...h, services: [...h.services, { ...svc }] } : h,
    ),
  };
}

export function removeServiceFromHost(inv: ServerInventory, alias: string, index: number): ServerInventory {
  return {
    ...inv,
    hosts: inv.hosts.map((h) =>
      h.alias === alias ? { ...h, services: h.services.filter((_, i) => i !== index) } : h,
    ),
  };
}

/**
 * Merges a fresh `~/.ssh/config` scan into the saved inventory:
 * keeps existing `services` and `tags` on matching aliases while refreshing
 * connection metadata (`hostName`, `user`, `port`, `identityFile`, `proxyJump`).
 */
export function mergeSshScan(
  current: ServerInventory,
  scanned: ServerInventory,
): { inventory: ServerInventory; added: number; updated: number } {
  const byAlias = new Map(current.hosts.map((h) => [h.alias, h]));
  let added = 0;
  let updated = 0;
  const hosts = current.hosts.map((h) => ({ ...h, tags: [...h.tags], services: h.services.map((s) => ({ ...s })) }));
  const indexByAlias = new Map(hosts.map((h, i) => [h.alias, i]));

  for (const fresh of scanned.hosts) {
    const prev = byAlias.get(fresh.alias);
    if (!prev) {
      hosts.push({ ...fresh, tags: sortTags(fresh.tags), services: fresh.services.map((s) => ({ ...s })) });
      indexByAlias.set(fresh.alias, hosts.length - 1);
      added += 1;
      continue;
    }
    const idx = indexByAlias.get(fresh.alias);
    if (idx === undefined) continue;
    const changed =
      prev.hostName !== fresh.hostName ||
      prev.user !== fresh.user ||
      prev.port !== fresh.port ||
      prev.identityFile !== fresh.identityFile ||
      prev.proxyJump !== fresh.proxyJump;
    if (changed) {
      hosts[idx] = {
        ...hosts[idx],
        hostName: fresh.hostName,
        user: fresh.user,
        port: fresh.port,
        identityFile: fresh.identityFile,
        proxyJump: fresh.proxyJump,
      };
      updated += 1;
    }
  }

  return {
    inventory: {
      hosts,
      knownHostsCount: scanned.knownHostsCount,
      changes: cloneChanges(current.changes),
    },
    added,
    updated,
  };
}

export function layoutTopology(hosts: ServerHost[]): {
  viewBox: string;
  width: number;
  height: number;
  nodes: TopologyNode[];
  edges: TopologyEdge[];
} {
  const width = 868;
  const nodeH = 68;
  const rowGap = 96;
  const padTop = 30;
  const aliases = new Set(hosts.map((h) => h.alias));

  const direct = hosts.filter((h) => !h.proxyJump || !aliases.has(h.proxyJump));
  const jumped = hosts.filter((h) => Boolean(h.proxyJump && aliases.has(h.proxyJump)));
  const maxRows = Math.max(1, direct.length, jumped.length);
  const height = Math.max(220, padTop * 2 + (maxRows - 1) * rowGap + nodeH + 20);

  const macTop = Math.round((height - nodeH) / 2);
  const nodes: TopologyNode[] = [
    {
      id: "mac",
      host: null,
      mac: true,
      x: 16,
      top: macTop,
      width: 158,
      icon: "mac",
      title: "Ten Mac",
      subtitle: "~/.ssh/config",
    },
  ];

  const posById = new Map<string, TopologyNode>([["mac", nodes[0]]]);

  const placeColumn = (list: ServerHost[], x: number, nodeW: number) => {
    const colHeight = (list.length - 1) * rowGap + nodeH;
    const startTop = Math.max(padTop, Math.round((height - colHeight) / 2));
    list.forEach((host, i) => {
      const node: TopologyNode = {
        id: host.alias,
        host,
        mac: false,
        x,
        top: startTop + i * rowGap,
        width: nodeW,
        icon: inferHostIcon(host),
        title: host.alias,
        subtitle: hostSubtitle(host),
      };
      nodes.push(node);
      posById.set(host.alias, node);
    });
  };

  placeColumn(direct, 312, 206);
  placeColumn(jumped, 626, 212);

  const edges: TopologyEdge[] = [];
  for (const host of hosts) {
    const fromId = host.proxyJump && aliases.has(host.proxyJump) ? host.proxyJump : "mac";
    const a = posById.get(fromId);
    const b = posById.get(host.alias);
    if (!a || !b) continue;
    const x1 = a.x + a.width;
    const y1 = a.top + Math.round(nodeH / 2);
    const x2 = b.x;
    const y2 = b.top + Math.round(nodeH / 2);
    const dx = Math.max(38, (x2 - x1) * 0.5);
    const path =
      Math.abs(y1 - y2) < 2
        ? `M ${x1} ${y1} L ${x2} ${y2}`
        : `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
    const viaJump = fromId !== "mac";
    const labelText = viaJump ? `jump · ${fromId}` : host.port !== 22 ? `SSH · :${host.port}` : "SSH";
    const pillW = Math.max(54, Math.min(138, labelText.length * 7 + 20));
    edges.push({
      id: `e-${host.alias}`,
      from: fromId,
      to: host.alias,
      path,
      dashed: viaJump,
      labelText,
      mx: Math.round((x1 + x2) / 2),
      my: Math.round((y1 + y2) / 2),
      pillW,
    });
  }

  return { viewBox: `0 0 ${width} ${height}`, width, height, nodes, edges };
}

function nowHHMM(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function seedTouchFeed(hosts: ServerHost[]): TouchEvent[] {
  if (isTauriRuntime()) return [];
  if (hosts.length === 0) return [];
  const pick = (idx: number) => hosts[idx % hosts.length];
  const h0 = pick(0);
  const h1 = pick(1);
  const h2 = pick(2);
  const svc0 = h0.services[0]?.name ?? "nginx";
  const cfg0 = h0.services[0]?.deployPath ?? `/etc/nginx/sites-enabled/${h0.alias}.conf`;
  const port2 = h2.services[0]?.port || 8000;
  return [
    {
      id: "ev-1",
      agent: "claude",
      agentName: "Claude",
      session: "acme-crm",
      project: "acme-crm",
      hostId: h0.alias,
      type: "change",
      text: `edycja ${cfg0}`,
      answer: "",
      time: "22:36",
      pending: true,
      decision: "",
      diffLines: [
        { cls: "d-ctx", ln: "13", text: "  location /api/ {" },
        { cls: "d-del", ln: "14", text: "- proxy_read_timeout 30s;" },
        { cls: "d-add", ln: "14", text: "+ proxy_read_timeout 90s;" },
      ],
      fresh: false,
    },
    {
      id: "ev-2",
      agent: "codex",
      agentName: "Codex",
      session: "shop",
      project: "shop-frontend",
      hostId: h1.alias,
      type: "question",
      text: `Gdzie jest konfiguracja usługi ${svc0}?`,
      answer: `Odpowiedź z inwentarza: ${h1.alias} (${hostSubtitle(h1)})${h1.services[0]?.deployPath ? `, ${h1.services[0].deployPath}` : ""}.`,
      time: "22:34",
      pending: false,
      decision: "",
      diffLines: [],
      fresh: false,
    },
    {
      id: "ev-3",
      agent: "claude",
      agentName: "Claude",
      session: "acme-crm",
      project: "acme-crm",
      hostId: h0.alias,
      type: "read",
      text: `ssh ${h0.alias} 'docker compose logs --tail 200'`,
      answer: "",
      time: "22:33",
      pending: false,
      decision: "",
      diffLines: [],
      fresh: false,
    },
    {
      id: "ev-4",
      agent: "gemini",
      agentName: "Gemini",
      session: "ops-check",
      project: "desk_2.0",
      hostId: h2.alias,
      type: "read",
      text: `curl -s http://${h2.hostName || h2.alias}:${port2}/health`,
      answer: "",
      time: "22:31",
      pending: false,
      decision: "",
      diffLines: [],
      fresh: false,
    },
    {
      id: "ev-5",
      agent: "shell",
      agentName: "Shell",
      session: "ops-check",
      project: "acme-crm",
      hostId: h0.alias,
      type: "read",
      text: `ssh ${h0.alias} 'df -h'`,
      answer: "",
      time: "22:29",
      pending: false,
      decision: "",
      diffLines: [],
      fresh: false,
    },
  ];
}

export function buildNextTouchEvent(
  hosts: ServerHost[],
  seq: number,
): TouchEvent | null {
  if (isTauriRuntime()) return null;
  if (hosts.length === 0) return null;
  const host = hosts[seq % hosts.length];
  const templates: Omit<TouchEvent, "id" | "time" | "decision" | "fresh">[] = [
    {
      agent: "codex",
      agentName: "Codex",
      session: "ops-check",
      project: "shop-frontend",
      hostId: host.alias,
      type: "read",
      text: `ssh ${host.alias} 'uptime'`,
      answer: "",
      pending: false,
      diffLines: [],
    },
    {
      agent: "claude",
      agentName: "Claude",
      session: "acme-crm",
      project: "acme-crm",
      hostId: host.alias,
      type: "question",
      text: `Jakie usługi działają na ${host.alias}?`,
      answer: host.services.length
        ? `Inwentarz: ${host.services.map((s) => (s.port ? `${s.name}:${s.port}` : s.name)).join(", ")}.`
        : "Brak zapisanych usług. Uruchom mapowanie z Claude.",
      pending: false,
      diffLines: [],
    },
    {
      agent: "gemini",
      agentName: "Gemini",
      session: "infra-audit",
      project: "desk_2.0",
      hostId: host.alias,
      type: "read",
      text: `ssh -o BatchMode=yes ${host.alias} 'ss -tlnp'`,
      answer: "",
      pending: false,
      diffLines: [],
    },
  ];
  const tpl = templates[seq % templates.length];
  return {
    ...tpl,
    id: `ev-live-${seq}`,
    time: nowHHMM(),
    decision: "",
    fresh: true,
  };
}
