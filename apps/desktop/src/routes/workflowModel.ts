import type { AgentBusMessage, Workflow, WorkflowEdge, WorkflowNode, WorkflowNodeStatus, WorkflowRunState } from "@desk2/protocol";
import { CHAT_MODELS } from "@/lib/chatCatalog";
import { describeTool, type Block, type SubagentBlock } from "@/lib/chatModel";
import type { Thread } from "@/lib/chatStore";

/** Pure model of the Workflow screen (Workflow.dc.html): graph layout, statuses, templates, step editing, bus view. */

export const AGENTS = [
  { id: "auto", name: "Auto" },
  { id: "claude", name: "Claude Code" },
  { id: "codex", name: "Codex" },
];
export const agentName = (id: string) => AGENTS.find((a) => a.id === id)?.name ?? id;

export const MODES: { id: WorkflowNode["mode"]; name: string; where: string }[] = [
  { id: "worktree", name: "Worktree", where: "własny worktree (Claude: bez izolacji systemowej)" },
  { id: "read-only", name: "Tylko odczyt", where: "tylko odczyt" },
  { id: "full", name: "Pełny dostęp", where: "pełny dostęp" },
];

export type ViewState = "queued" | "live" | "done" | "wait" | "paused" | "failed" | "stopped" | "rejected" | "ready";
export interface StatusLook { text: string; color: string; dot: string; badge: string }
export const STATUS: Record<ViewState, StatusLook> = {
  queued: { text: "W kolejce", color: "var(--fg-muted)", dot: "", badge: "" },
  live: { text: "Na żywo", color: "var(--accent)", dot: "dot--accent live-dot", badge: "badge--accent" },
  done: { text: "Gotowe", color: "var(--emerald)", dot: "dot--emerald", badge: "badge--emerald" },
  wait: { text: "Czeka", color: "var(--amber)", dot: "dot--amber live-dot", badge: "badge--amber" },
  paused: { text: "Wstrzymano", color: "var(--amber)", dot: "dot--amber", badge: "badge--amber" },
  failed: { text: "Błąd", color: "var(--rose)", dot: "dot--rose", badge: "t-rose" },
  stopped: { text: "Zatrzymano", color: "var(--rose)", dot: "dot--rose", badge: "t-rose" },
  rejected: { text: "Odrzucono", color: "var(--rose)", dot: "dot--rose", badge: "t-rose" },
  ready: { text: "Gotowy", color: "var(--fg-muted)", dot: "", badge: "" },
};

const NODE_STATE: Record<WorkflowNodeStatus, ViewState> = {
  pending: "queued",
  running: "live",
  completed: "done",
  waiting: "wait",
  paused: "paused",
  failed: "failed",
  stopped: "stopped",
  rejected: "rejected",
};
export const nodeState = (s: WorkflowNodeStatus): ViewState => NODE_STATE[s];

/** The badge next to the title: the run state, refined by what the nodes are doing. */
export function overallState(run: WorkflowRunState, nodes: WorkflowNode[]): ViewState {
  if (run === "running") return nodes.some((n) => n.status === "running") ? "live" : nodes.some((n) => n.status === "waiting") ? "wait" : "live";
  if (run === "paused") return "paused";
  if (run === "done") return "done";
  if (run === "failed") return "failed";
  if (run === "stopped") return nodes.some((n) => n.status === "rejected") ? "rejected" : "stopped";
  return nodes.length && nodes.every((n) => n.status === "completed") ? "done" : "ready";
}

/** Longest path from a root: the column of each node. */
export function columns(nodes: WorkflowNode[], edges: WorkflowEdge[]): number[] {
  const col = new Map<string, number>();
  const of = (id: string, seen: Set<string>): number => {
    if (col.has(id)) return col.get(id)!;
    if (seen.has(id)) return 0;
    seen.add(id);
    const preds = edges.filter((e) => e.to === id).map((e) => of(e.from, seen));
    const c = preds.length ? Math.max(...preds) + 1 : 0;
    col.set(id, c);
    return c;
  };
  return nodes.map((n) => of(n.id, new Set()));
}

export interface Box { x: number; y: number; height: number }
export interface GraphEdge { x1: number; y1: number; x2: number; y2: number; d: string; stroke: string; port: string; cls: string }
export const NODE_W = 196;
const PLANE_W = 768;

/** Card boxes and edge curves in the plane's local pixels (the SVG and the ports use the same coordinates as the cards). */
export function graphLayout(nodes: WorkflowNode[], edges: WorkflowEdge[]): { boxes: Box[]; edges: GraphEdge[]; height: number } {
  const col = columns(nodes, edges);
  const count = Math.max(0, ...col) + 1;
  const sizes = Array.from({ length: count }, (_, c) => col.filter((x) => x === c).length);
  const height = Math.max(...sizes, 2) * 144 + 12;
  const step = count > 1 ? (PLANE_W - 32 - NODE_W) / (count - 1) : 0;
  const seen = new Array(count).fill(0);
  const boxes = nodes.map((n, i) => {
    const c = col[i];
    const row = seen[c]++;
    const h = n.requireApproval ? 132 : 108;
    return { x: Math.round(16 + c * step), y: height / 2 + (row - (sizes[c] - 1) / 2) * 144 - h / 2, height: h };
  });
  const states = nodes.map((n) => nodeState(n.status));
  const out: GraphEdge[] = [];
  for (const e of edges) {
    const a = nodes.findIndex((n) => n.id === e.from);
    const b = nodes.findIndex((n) => n.id === e.to);
    if (a < 0 || b < 0) continue;
    const l = boxes[a], r = boxes[b];
    const x1 = l.x + NODE_W, y1 = l.y + l.height / 2, x2 = r.x, y2 = r.y + r.height / 2;
    const cx = (x1 + x2) / 2;
    const live = states[a] === "live" || states[b] === "live";
    const stroke = live ? "var(--accent)" : states[a] === "done" ? "var(--emerald)" : "var(--hairline-strong)";
    out.push({ x1, y1, x2, y2, d: `M ${x1} ${y1} C ${cx} ${y1} ${cx} ${y2} ${x2} ${y2}`, stroke, port: live || states[a] === "done" ? stroke : "var(--fg-subtle)", cls: live ? "edge edge-flow" : "edge" });
  }
  return { boxes, edges: out, height };
}

// ---- templates ------------------------------------------------------------

type Draft = Omit<WorkflowNode, "status" | "summary" | "accountId"> & { accountId?: string };
const mk = (d: Draft): WorkflowNode => ({ accountId: "", status: "pending", summary: "", ...d });

export interface Template { id: string; name: string; nodes: WorkflowNode[]; edges: WorkflowEdge[] }

/** Starting points of the title picker; saved per project on first use. */
export const TEMPLATES: Template[] = [
  {
    id: "fix",
    name: "Naprawa + audyt",
    nodes: [
      mk({ id: "lead", role: "Lider", agent: "claude", mode: "read-only", requireApproval: false, task: "Przeanalizuj zadanie, ułóż plan zmian i przekaż go dalej." }),
      mk({ id: "tests", role: "Worktree", agent: "codex", mode: "worktree", requireApproval: false, task: "Zaimplementuj zmiany z planu w swoim worktree i uruchom testy." }),
      mk({ id: "audit", role: "Krytyk", agent: "claude", mode: "read-only", requireApproval: false, task: "Przejrzyj zmiany pod kątem błędów i bezpieczeństwa. Niczego nie zmieniaj." }),
      mk({ id: "gate", role: "Bramka", agent: "claude", mode: "read-only", requireApproval: true, task: "Podsumuj wyniki prac i zaproponuj scalenie zmian." }),
    ],
    edges: [["lead", "tests"], ["lead", "audit"], ["tests", "gate"], ["audit", "gate"]].map(([from, to]) => ({ from, to })),
  },
  {
    id: "security",
    name: "Duet bezpieczeństwa",
    nodes: [
      mk({ id: "lead", role: "Lider", agent: "claude", mode: "read-only", requireApproval: false, task: "Określ zakres audytu bezpieczeństwa i przekaż go dalej." }),
      mk({ id: "scan", role: "Audytor", agent: "codex", mode: "read-only", requireApproval: false, task: "Zbadaj kod w zakresie audytu. Niczego nie zmieniaj, zgłoś ustalenia." }),
      mk({ id: "audit", role: "Krytyk", agent: "claude", mode: "read-only", requireApproval: false, task: "Zweryfikuj ustalenia audytora i oceń ich wagę." }),
      mk({ id: "gate", role: "Bramka", agent: "claude", mode: "read-only", requireApproval: true, task: "Zbierz zweryfikowane ustalenia w krótki raport." }),
    ],
    edges: [["lead", "scan"], ["lead", "audit"], ["scan", "gate"], ["audit", "gate"]].map(([from, to]) => ({ from, to })),
  },
  {
    id: "refactor",
    name: "Refaktor z testami",
    nodes: [
      mk({ id: "lead", role: "Lider", agent: "claude", mode: "read-only", requireApproval: false, task: "Podziel moduł na mniejsze części i opisz kolejność prac." }),
      mk({ id: "refactor", role: "Worktree", agent: "codex", mode: "worktree", requireApproval: false, task: "Przeprowadź refaktor według planu w swoim worktree." }),
      mk({ id: "tests", role: "Testy", agent: "claude", mode: "worktree", requireApproval: false, task: "Dopisz testy regresji i uruchom cały zestaw w swoim worktree." }),
      mk({ id: "gate", role: "Bramka", agent: "claude", mode: "read-only", requireApproval: true, task: "Podsumuj zmiany i wyniki testów, zaproponuj scalenie." }),
    ],
    edges: [["lead", "refactor"], ["lead", "tests"], ["refactor", "gate"], ["tests", "gate"]].map(([from, to]) => ({ from, to })),
  },
];

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "p";

/** Short stable hash (FNV-1a) of a path: two projects with the same folder name get different ids. */
export function pathHash(path: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < path.length; i++) {
    h ^= path.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** A saved workflow of `projectPath` from a template (ids are safe for branch and folder names, unique per project path). */
export function fromTemplate(t: Template, projectPath: string, projectName: string, leaderAgent?: string): Workflow {
  const nodes = structuredClone(t.nodes);
  // Only a new template gets the preference; a saved workflow keeps its explicit assignments.
  const leader = nodes.find((n) => !t.edges.some((e) => e.to === n.id));
  if (leader && AGENTS.some((agent) => agent.id === leaderAgent)) leader.agent = leaderAgent!;
  return { id: `${t.id}-${slug(projectName)}-${pathHash(projectPath)}`, name: t.name, nodes, edges: structuredClone(t.edges), projectPath };
}

// ---- step editing -----------------------------------------------------------

export type StepKind = 0 | 1 | 2 | 3;
export const STEP_KINDS = ["Agent", "Bramka człowieka", "Test", "Skill"];

const uniqueId = (nodes: WorkflowNode[], base: string) => {
  let n = nodes.length + 1;
  while (nodes.some((x) => x.id === `${base}${n}`)) n++;
  return `${base}${n}`;
};

/** Adds a step: workers hang below the first node and feed the gates; a gate closes the graph. Returns the new node's index. */
export function addStep(wf: Workflow, kind: StepKind): { wf: Workflow; index: number } {
  const lead = wf.nodes[0]?.id;
  const gates = wf.nodes.filter((n) => n.requireApproval).map((n) => n.id);
  const sinks = wf.nodes.filter((n) => !wf.edges.some((e) => e.from === n.id)).map((n) => n.id);
  const nodes = [...wf.nodes];
  const edges = [...wf.edges];
  if (kind === 1) {
    const node = mk({ id: uniqueId(nodes, "gate"), role: "Bramka", agent: "claude", mode: "read-only", requireApproval: true, task: "Podsumuj wyniki i poproś o zgodę na publikację." });
    nodes.push(node);
    for (const s of sinks) edges.push({ from: s, to: node.id });
    return { wf: { ...wf, nodes, edges }, index: nodes.length - 1 };
  }
  const spec = [
    { role: "Agent", agent: "codex", mode: "worktree" as const, task: "Zrób drugą opinię o zmianach w swoim worktree." },
    null,
    { role: "Test", agent: "codex", mode: "worktree" as const, task: "Uruchom testy integracji w swoim worktree i opisz wynik." },
    { role: "Skill", agent: "claude", mode: "read-only" as const, task: "Sprawdź typy i lint. Niczego nie zmieniaj." },
  ][kind]!;
  const node = mk({ id: uniqueId(nodes, "step"), requireApproval: false, ...spec });
  const at = nodes.findIndex((n) => n.requireApproval);
  nodes.splice(at < 0 ? nodes.length : at, 0, node);
  if (lead && lead !== node.id) edges.push({ from: lead, to: node.id });
  for (const g of gates) edges.push({ from: node.id, to: g });
  return { wf: { ...wf, nodes, edges }, index: nodes.findIndex((n) => n.id === node.id) };
}

/** Removes a step and reconnects its predecessors to its successors. */
export function removeStep(wf: Workflow, id: string): Workflow {
  const into = wf.edges.filter((e) => e.to === id).map((e) => e.from);
  const out = wf.edges.filter((e) => e.from === id).map((e) => e.to);
  const edges = wf.edges.filter((e) => e.from !== id && e.to !== id);
  for (const a of into) for (const b of out) if (!edges.some((e) => e.from === a && e.to === b)) edges.push({ from: a, to: b });
  return { ...wf, nodes: wf.nodes.filter((n) => n.id !== id), edges };
}

export const patchNode = (wf: Workflow, id: string, patch: Partial<WorkflowNode>): Workflow => ({
  ...wf,
  nodes: wf.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)),
});

// ---- bus -----------------------------------------------------------------------

export type BusFilter = 0 | 1 | 2 | 3;
/** Wszystko / Przekazania / Zgody (approval and human) / Uwagi (findings). */
export const BUS_FILTERS = ["Wszystko", "Przekazania", "Zgody", "Uwagi"];
export function inFilter(m: AgentBusMessage, f: BusFilter): boolean {
  if (f === 0) return true;
  if (f === 1) return m.kind === "handoff";
  if (f === 2) return m.kind === "approval" || m.kind === "human";
  return m.kind === "finding";
}

export const clock = (ts: string) => {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? ts : d.toTimeString().slice(0, 8);
};

export interface Party { avatar: string; name: string; color: string; hasAvatar: boolean }
/** Who a bus address is: a node (its agent and role), the human or everyone. */
export function party(id: string, nodes: WorkflowNode[]): Party {
  if (id === "human") return { avatar: "adam", name: "Ty", color: "var(--fg)", hasAvatar: true };
  if (id === "all") return { avatar: "", name: "wszyscy", color: "var(--fg-muted)", hasAvatar: false };
  const n = nodes.find((x) => x.id === id);
  if (!n) return { avatar: "", name: id, color: "var(--fg-muted)", hasAvatar: false };
  return { avatar: n.agent, name: n.role, color: `var(--agent-${n.agent}, var(--fg))`, hasAvatar: true };
}

/** `Worktree` node folder shown in the details (matches orchestrator.rs). */
export function nodePath(wf: Workflow, n: WorkflowNode): string {
  if (n.mode !== "worktree") return wf.projectPath;
  const cut = wf.projectPath.replace(/[\\/]+$/, "");
  const i = Math.max(cut.lastIndexOf("/"), cut.lastIndexOf("\\"));
  return `${cut.slice(0, i + 1)}${cut.slice(i + 1)}-worktrees/${wf.id}/${n.id}`;
}

/** Applies a `workflow://status` snapshot unless a newer one of the workflow was already applied. */
export function applyStatus<T extends { id: string; runState: string; nodes: WorkflowNode[]; seq?: number }>(
  list: T[] | undefined,
  e: { seq: number; workflowId: string; runState: string; nodes: WorkflowNode[] },
  seen: Map<string, number>,
): T[] | undefined {
  if ((seen.get(e.workflowId) ?? 0) >= e.seq) return list;
  seen.set(e.workflowId, e.seq);
  return list?.map((w) => (w.id === e.workflowId ? { ...w, runState: e.runState, nodes: e.nodes, seq: e.seq } : w));
}

/**
 * A fresh `workflow_list` result against what status events already delivered: a workflow whose
 * cached state is newer than the fetched one (an event arrived while the call was in flight) keeps it.
 */
export function mergeList<T extends { id: string; runState: string; nodes: WorkflowNode[]; seq: number }>(
  fresh: T[],
  cached: T[] | undefined,
  seen: Map<string, number>,
): T[] {
  const ids = new Set(fresh.map((w) => w.id));
  for (const id of [...seen.keys()]) if (!ids.has(id)) seen.delete(id); // deleted: a re-created id starts over
  return fresh.map((w) => {
    if ((seen.get(w.id) ?? 0) > w.seq) {
      const old = cached?.find((c) => c.id === w.id);
      if (old) return { ...w, runState: old.runState, nodes: old.nodes, seq: old.seq };
    } else seen.set(w.id, w.seq);
    return w;
  });
}

// ---- real sub-agents view (from chat events & workflow state) ----------------

export interface SubagentNodeView {
  id: string;
  parentId: string;
  depth: 1 | 2;
  type: string;
  task: string;
  model: string;
  status: "done" | "running" | "waiting" | "failed" | "stopped" | "queued";
  elapsed: number | null;
  tokensK: number | null;
  readOnly: boolean;
  worktree: string;
  currentTool: string;
  parentLabel: string;
  brief: string;
  tools: { name: string; count: number }[];
  lines: string[];
  result: string;
}

export interface SubagentBusView {
  fromName: string;
  toName: string;
  fromAv: string;
  fromType: string;
  text: string;
  kind: "handoff" | "result";
  time: string;
}

export interface SubagentSetView {
  source: "empty" | "chat" | "workflow";
  selected: string;
  root: {
    id: string;
    av: string;
    title: string;
    project: string;
    model: string;
    baseTokensK: number | null;
    baseElapsed: number | null;
    saved: string;
    brief: string;
    tools: { name: string; count: number }[];
    lines: string[];
    result: string;
  };
  subs: SubagentNodeView[];
  bus: SubagentBusView[];
}

function summarizeBlocks(blocks: readonly Block[]): {
  tools: { name: string; count: number }[];
  lines: string[];
  currentTool: string;
  result: string;
} {
  const counts = new Map<string, number>();
  const lines: string[] = [];
  let currentTool = "";
  let result = "";
  for (const b of blocks) {
    if (b.kind === "tool") {
      counts.set(b.name, (counts.get(b.name) ?? 0) + 1);
      const step = [b.name, describeTool(b.name, b.input).target.slice(0, 120)].filter(Boolean).join(" ");
      if (b.status === "running") currentTool = step;
      lines.push(`> ${step}`);
    } else if (b.kind === "text" && b.text.trim()) {
      const trimmed = b.text.trim();
      result = trimmed;
      lines.push(trimmed.split(/\r?\n/)[0].slice(0, 140));
    }
  }
  return {
    tools: [...counts.entries()].map(([name, count]) => ({ name, count })),
    lines,
    currentTool,
    result,
  };
}

function normalizeSubType(raw: string): "Explore" | "reviewer" | "tests" | "general-purpose" {
  const l = raw.toLowerCase();
  if (l.includes("explore") || l.includes("search") || l.includes("research")) return "Explore";
  if (l.includes("review") || l.includes("audit") || l.includes("krytyk")) return "reviewer";
  if (l.includes("test")) return "tests";
  return "general-purpose";
}

function emptySubSet(agentId: string, projectName: string): SubagentSetView {
  return {
    source: "empty",
    selected: "root",
    root: {
      id: "root",
      av: agentId,
      title: agentName(agentId),
      project: projectName,
      model: agentName(agentId),
      baseTokensK: null,
      baseElapsed: null,
      saved: "",
      brief: "",
      tools: [],
      lines: [],
      result: "",
    },
    subs: [],
    bus: [],
  };
}

/** Builds real sub-agent trees from live chat subagent blocks and (as fallback) workflow worker nodes. */
export function buildRealSubagentSets(
  threads: readonly Thread[],
  workflow: Workflow | null | undefined,
  bus: readonly AgentBusMessage[],
  projectName: string,
  projectPath?: string,
): Record<string, SubagentSetView> {
  const out: Record<string, SubagentSetView> = {
    claude: emptySubSet("claude", projectName),
    codex: emptySubSet("codex", projectName),
    gemini: emptySubSet("gemini", projectName),
  };

  const normalizedPath = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  // Each panel is one recorded parent conversation, never a sum of unrelated projects.
  const candidates = [...threads].filter((thread) =>
    (!projectPath || normalizedPath(thread.meta.projectPath || thread.meta.cwd) === normalizedPath(projectPath))
    && thread.chat.turns.some((turn) => turn.role === "agent" && turn.blocks.some((b) => b.kind === "subagent"))
  ).sort((a, b) => b.meta.createdAt - a.meta.createdAt);
  for (const thread of candidates) {
    const parentAgent = CHAT_MODELS[thread.meta.modelIdx]?.agent ?? "claude";
    const set = out[parentAgent] ?? out.claude;
    if (set.source === "chat") continue;
    set.source = "chat";
    set.root.title = thread.meta.title || agentName(parentAgent);
    set.root.model = CHAT_MODELS[thread.meta.modelIdx]?.name || agentName(parentAgent);
    set.root.baseElapsed = thread.chat.busy ? null : 0;
    const usage = thread.chat.usage;
    if (usage) {
      set.root.baseTokensK = (usage.inputTokens + usage.outputTokens) / 1000;
    }
    const pushSub = (block: SubagentBlock, parentId: string, parentLabel: string, depth: 1 | 2, turnAt: number, turnEnd: number | null) => {
      const info = summarizeBlocks(block.children);
      const type = normalizeSubType(block.agent);
      const status = block.status === "running" ? "running" : "done";
      set.subs.push({
        id: `${thread.meta.id}:${block.id}`,
        parentId,
        depth,
        type,
        task: block.agent,
        model: "",
        status,
        elapsed: null,
        tokensK: null,
        // A role label does not prove which permissions the CLI gave this worker.
        readOnly: false,
        worktree: "",
        currentTool: info.currentTool,
        parentLabel,
        brief: thread.meta.title || block.agent,
        tools: info.tools,
        lines: info.lines,
        result: info.result,
      });
      if (depth === 1) {
        for (const child of block.children) {
          if (child.kind === "subagent") {
            pushSub(child, `${thread.meta.id}:${block.id}`, block.agent, 2, turnAt, turnEnd);
          }
        }
      }
    };

    for (const turn of thread.chat.turns) {
      if (turn.role !== "agent") continue;
      if (turn.endedAt && set.root.baseElapsed !== null) {
        set.root.baseElapsed += Math.max(0, Math.round((turn.endedAt - turn.at) / 1000));
      }
      for (const block of turn.blocks) {
        if (block.kind === "subagent") {
          pushSub(block, "root", agentName(parentAgent), 1, turn.at, turn.endedAt);
        }
      }
    }
    // Streaming snapshots can repeat a sub-agent block in subsequent turns.
    set.subs = [...new Map(set.subs.map((sub) => [sub.id, sub])).values()];
  }

  if (workflow && workflow.nodes.length > 1) {
    const lead = workflow.nodes[0];
    const targetKey = lead.agent in out ? lead.agent : "claude";
    const set = out[targetKey];
    if (set.subs.length === 0 && workflow.nodes.some((n) => n.status !== "pending")) {
      set.source = "workflow";
      set.root.title = workflow.name;
      set.root.project = projectName || workflow.projectPath;
      set.root.av = lead.agent;
      set.root.model = agentName(lead.agent);
      set.root.brief = lead.task;
      set.root.result = lead.summary;
      for (const node of workflow.nodes.slice(1)) {
        const status: SubagentNodeView["status"] =
          node.status === "completed"
            ? "done"
            : node.status === "running"
              ? "running"
              : node.status === "waiting"
                ? "waiting"
                : node.status === "failed"
                  ? "failed"
                  : node.status === "stopped" || node.status === "rejected"
                    ? "stopped"
                    : "queued";
        set.subs.push({
          id: node.id,
          parentId: "root",
          depth: 1,
          type: normalizeSubType(node.role),
          task: node.role,
          model: agentName(node.agent),
          status,
          elapsed: null,
          tokensK: null,
          readOnly: node.mode === "read-only",
          worktree: node.mode === "worktree" ? node.id : "",
          currentTool: status === "running" ? node.role : "",
          parentLabel: lead.role,
          brief: node.task,
          tools: [],
          lines: node.summary ? [node.summary] : [],
          result: node.summary,
        });
      }
      for (const m of bus) {
        const fromParty = party(m.from, workflow.nodes);
        const toParty = party(m.to, workflow.nodes);
        set.bus.push({
          fromName: fromParty.name,
          toName: toParty.name,
          fromAv: fromParty.avatar,
          fromType: "",
          text: m.content,
          kind: m.kind === "handoff" ? "handoff" : "result",
          time: clock(m.ts),
        });
      }
    }
  }

  return out;
}
