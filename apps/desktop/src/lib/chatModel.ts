import type { BrakeHit, ChatEvent, ClaudeQuotaStatus, FileChange, PersistentStatus, PlanStep } from "@desk2/protocol";
import { BROWSER_TOOL, browserStep, isBrowserRule } from "./browserSteps";
import { plainCommand } from "./shellCommand";

/** Pure model of a chat thread: user messages and agent turns folded from the `chat://event` stream. */

export type ToolStatus = "running" | "ok" | "error";
export type PermissionState = "pending" | "allowed" | "denied" | "cancelled";

export interface TextBlock { kind: "text"; text: string }
/** Most agents tell only when they think, not what. `marked`: the next text is another thought. */
export interface ThinkingBlock { kind: "thinking"; text: string; from?: number; to?: number; marked?: boolean }
export interface ToolBlock {
  kind: "tool"; id: string; name: string; input: string; status: ToolStatus; output?: string;
  filePaths?: string[]; recordedAt?: number;
  /** What it is changing; once it is done, what it did change. */
  changes?: FileChange[];
  /** Since when it runs, and how long it ran. */
  at?: number; ms?: number;
  /** A message to another session whose address was given: the name of that session. */
  peer?: string;
}
/** What another session wrote to this one. */
export interface PeerBlock { kind: "peer"; from: string; address: string; text: string }
/** `from` and `to`: when it began and ended, where Desk has seen it. */
export interface SubagentBlock { kind: "subagent"; id: string; agent: string; status: "running" | "done"; children: Block[]; from?: number; to?: number }
export interface PermissionDetails { id: string; tool: string; summary: string; cwd?: string; alwaysRule?: string; brake?: BrakeHit[] }
/** `answers`: what the owner said to the agent's questions, by question, and when. */
export interface PermissionBlock extends PermissionDetails { kind: "permission"; state: PermissionState; answers?: Record<string, string>; answeredAt?: number }
/** From here on the agent knows only a summary of the conversation so far. Tokens of the context before and after. */
export interface CompactionBlock { kind: "compaction"; state: "running" | "done" | "failed"; before?: number; after?: number }
/** The steps the agent works by. `id`: the number Claude gives a step. */
export interface PlanBlock { kind: "plan"; steps: (PlanStep & { id?: string })[] }
export type Block = TextBlock | ThinkingBlock | ToolBlock | SubagentBlock | PermissionBlock | CompactionBlock | PlanBlock | PeerBlock;

export interface UserTurn { id: string; role: "user"; text: string; attachments: string[]; at: number; /** Sent while the agent was already working (`message_taken`). */ during?: true }
export interface ShellTurn {
  id: string;
  role: "shell";
  command: string;
  cwd: string;
  status: ToolStatus;
  output: string;
  exitCode: number | null;
  stopped?: boolean;
  truncatedChars?: number;
  at: number;
  endedAt: number | null;
  ms?: number;
  /** True once this command's output has been attached to a subsequent message sent to the agent. */
  delivered?: boolean;
}
export interface AgentTurn {
  id: string;
  role: "agent";
  blocks: Block[];
  usage?: ChatUsage;
  running: boolean;
  interrupted: boolean;
  at: number;
  endedAt: number | null;
  /** When its last event came. */
  seen?: number;
  error: string | null;
  /** Snapshot of the agent & model that actually produced this turn (never changes when user switches models later). */
  agent?: string;
  program?: string;
  model?: string;
  account?: string;
}
export type Turn = UserTurn | AgentTurn | ShellTurn;

export interface ChatUsage { inputTokens: number; outputTokens: number; contextUsed: number | null; contextLimit: number | null; costUsd?: string }

export interface ChatState {
  turns: Turn[];
  /** Live ACP catalog from session/new or session/load, never a guessed model list. */
  models: { id: string; name: string; efforts?: string[] }[];
  currentModel: string | null;
  busy: boolean;
  usage: ChatUsage | null;
  /** Claude / Codex session id (to resume or save the conversation), known from the first words of the agent. */
  sessionId: string | null;
  /** First permission request that was not answered yet. */
  pending: PermissionDetails | null;
  /** Display only. It cannot change the active account, prompt queue or budget. */
  claudeQuota: ClaudeQuotaStatus | null;
  /** Error that is not tied to a turn (e.g. the process could not start). */
  error: string | null;
  /** Persistent mode of this chat (null: not asked yet). */
  persistent: PersistentStatus | null;
  /** Post-turn project rule violations (never reverted automatically). */
  ruleViolations?: Array<{ ruleId: string; ruleName: string; files: string[]; sharedFolder: boolean }>;
}

export const emptyChat = (): ChatState => ({ turns: [], models: [], currentModel: null, busy: false, usage: null, sessionId: null, pending: null, error: null, persistent: null, claudeQuota: null });

export type ChatAction =
  | { type: "user_send"; id: string; text: string; attachments: string[]; at: number }
  | { type: "event"; event: ChatEvent; at: number }
  | { type: "permission_answered"; id: string; allow: boolean; answers?: Record<string, string>; at: number }
  | { type: "shells_delivered"; ids: string[] }
  /** The process of the agent was closed. */
  | { type: "closed" }
  | { type: "failed"; message: string; at: number };

let seq = 0;
/** Conversations outlive the page, so a turn from now must not get the id of a kept one. */
const run = Date.now().toString(36);
const nextId = (p: string) => `${p}${run}-${++seq}`;

/** A new list only when something in it changed: what did not change is not drawn again. */
function mapBlocks(blocks: Block[], fn: (b: Block) => Block): Block[] {
  const out = blocks.map(fn);
  return out.some((b, i) => b !== blocks[i]) ? out : blocks;
}

/** Applies `fn` to the list that holds the wanted block: the answer's own or a sub-agent's. */
function inList(blocks: Block[], wanted: (b: Block) => boolean, fn: (list: Block[]) => Block[]): Block[] {
  if (blocks.some(wanted)) return fn(blocks);
  return mapBlocks(blocks, (b) => {
    if (b.kind !== "subagent") return b;
    const children = inList(b.children, wanted, fn);
    return children === b.children ? b : { ...b, children };
  });
}

function appendText(list: Block[], text: string): Block[] {
  const last = list[list.length - 1];
  return last?.kind === "text" ? [...list.slice(0, -1), { kind: "text", text: last.text + text }] : [...list, { kind: "text", text }];
}

/** Thinking began when the agent was last heard of. An empty text only marks a beginning or an end. */
function think(t: AgentTurn, text: string, at: number): Block[] {
  const last = t.blocks[t.blocks.length - 1];
  const known = last?.kind === "thinking" ? last : null;
  const gap = known?.marked && known.text && text ? "\n\n" : "";
  const block: ThinkingBlock = { kind: "thinking", text: (known?.text ?? "") + gap + text, from: known ? known.from : t.seen ?? t.at, to: at, marked: !text };
  return [...(known ? t.blocks.slice(0, -1) : t.blocks), block];
}

/** What still runs waited for something that is over now, a question or the step before it: its time begins here. */
const restarted = (b: Block, at: number): Block => (b.kind === "tool" && b.status === "running" ? { ...b, at } : b);

function lastAgent(state: ChatState): [number, AgentTurn] | null {
  for (let i = state.turns.length - 1; i >= 0; i--) {
    const t = state.turns[i];
    if (t.role === "shell") continue;
    return t.role === "agent" ? [i, t] : null;
  }
  return null;
}

function withAgent(state: ChatState, fn: (t: AgentTurn) => AgentTurn): ChatState {
  const hit = lastAgent(state);
  if (!hit) return state;
  const turns = state.turns.slice();
  turns[hit[0]] = fn(hit[1]);
  return { ...state, turns };
}

/** Finishes everything still running (tools without a result, open sub-agents), but not the cards that go on. */
function settle(blocks: Block[], goesOn: (card: SubagentBlock) => boolean = () => false): Block[] {
  return mapBlocks(blocks, (b) => {
    if (b.kind === "tool" && b.status === "running") return { ...b, status: "error" };
    if (b.kind === "compaction" && b.state === "running") return { ...b, state: "failed" };
    if (b.kind !== "subagent" || goesOn(b)) return b;
    const children = settle(b.children);
    return b.status === "done" && children === b.children ? b : { ...b, status: "done", children };
  });
}

/** The answer is over. Claude's agents in the background work on: their calls were answered at once. */
function settleAnswer(blocks: Block[]): Block[] {
  const sent = new Set(blocks.flatMap((b) => (b.kind === "tool" && b.status === "ok" && /^(?:Agent|Task)$/.test(b.name) ? [b.id] : [])));
  return settle(blocks, (card) => card.status === "running" && sent.has(card.id));
}

/** Nothing goes on any more: the agent is closed, or this conversation is from before. */
export function ended(state: ChatState): ChatState {
  const turns = state.turns.map((t): Turn => {
    if (t.role === "shell") {
      return t.status === "running" ? { ...t, status: "error", stopped: true, endedAt: t.endedAt ?? t.at } : t;
    }
    const blocks = t.role === "agent" ? settle(t.blocks) : null;
    return t.role === "agent" && blocks !== t.blocks ? { ...t, blocks: blocks! } : t;
  });
  return turns.some((t, i) => t !== state.turns[i]) ? { ...state, turns } : state;
}

/** Adds to the answer that is being written; opens it when there is none yet. */
const answer = (state: ChatState, at: number, fn: (t: AgentTurn) => Block[]): ChatState =>
  withAgent(ensureTurn(state, at), (t) => ({ ...t, blocks: fn(t), seen: at }));

/** Changes the list that holds a block, in the newest answer that has it: an agent in the background outlives the answer that started it. */
function change(state: ChatState, at: number, wanted: (b: Block) => boolean, fn: (list: Block[]) => Block[]): ChatState {
  const end = state.turns.length - 1;
  for (let i = end; i >= 0; i--) {
    const t = state.turns[i];
    if (t.role !== "agent") continue;
    // Codex numbers its steps from the start in every answer: in an older one only what still runs is meant.
    const blocks = inList(t.blocks, i === end ? wanted : (b) => wanted(b) && "status" in b && b.status === "running", fn);
    if (blocks === t.blocks) continue;
    const turns = state.turns.slice();
    turns[i] = { ...t, blocks, seen: at };
    return { ...state, turns };
  }
  return state;
}

function inCard(state: ChatState, at: number, id: string, fn: (card: SubagentBlock) => SubagentBlock): ChatState {
  const own = (b: Block): b is SubagentBlock => b.kind === "subagent" && b.id === id;
  return change(state, at, own, (list) => list.map((b) => (own(b) ? fn(b) : b)));
}

/** Claude keeps its plan with tools: each call is one change of it. Null: this one changed nothing. */
function planned(steps: PlanBlock["steps"], call: ToolBlock): PlanBlock["steps"] | null {
  const i = parseInput(call.input);
  const status = (s: unknown): PlanStep["status"] => (s === "completed" ? "done" : s === "in_progress" ? "running" : "pending");
  if (call.name === "TodoWrite") {
    return Array.isArray(i.todos) ? i.todos.map((todo: Record<string, unknown> | null) => ({ text: str(todo?.content), status: status(todo?.status) })) : null;
  }
  if (call.name === "TaskCreate") {
    const id = /^Task #(\S+) created/.exec(call.output ?? "")?.[1];
    return id ? [...steps, { id, text: str(i.subject), status: "pending" }] : null;
  }
  const id = String(i.taskId ?? "");
  if (call.name !== "TaskUpdate" || !steps.some((s) => s.id === id)) return null;
  if (i.status === "deleted") return steps.filter((s) => s.id !== id);
  return steps.map((s) => (s.id === id ? { ...s, text: str(i.subject) || s.text, status: i.status === undefined ? s.status : status(i.status) } : s));
}

/** One plan in an answer, where it first appeared. A new answer goes on with the steps that an earlier one left. */
function withPlan(state: ChatState, at: number, next: (steps: PlanBlock["steps"]) => PlanBlock["steps"] | null): ChatState {
  const isPlan = (b: Block): b is PlanBlock => b.kind === "plan";
  const own = lastAgent(state)?.[1].blocks.find(isPlan);
  const earlier = () => state.turns.flatMap((t) => (t.role === "agent" ? t.blocks.filter(isPlan) : [])).at(-1)?.steps ?? [];
  const steps = next(own?.steps ?? earlier().filter((s) => s.id && s.status !== "done"));
  if (!steps) return state;
  const plan: PlanBlock = { kind: "plan", steps };
  return withAgent(state, (t) => ({ ...t, seen: at, blocks: own ? t.blocks.map((b) => (b === own ? plan : b)) : [...t.blocks, plan] }));
}

function ensureTurn(state: ChatState, at: number): ChatState {
  const hit = lastAgent(state);
  if (hit && hit[1].running) return state;
  const turn: AgentTurn = { id: nextId("a"), role: "agent", blocks: [], running: true, interrupted: false, at, endedAt: null, error: null };
  return { ...state, turns: [...state.turns, turn], busy: true };
}

export function reduceEvent(state: ChatState, ev: ChatEvent, at: number): ChatState {
  switch (ev.type) {
    case "configuration":
      return state; // Metadata is applied to the mirror thread by ChatStore.
    case "models":
      return { ...state, models: ev.models, currentModel: ev.current };
    case "persistent":
      return { ...state, persistent: ev.status };
    case "turn_start":
      return ensureTurn({ ...state, error: null }, at);
    case "user_message":
      return {
        ...state,
        error: null,
        claudeQuota: null,
        busy: true,
        turns: [...state.turns, { id: nextId("u"), role: "user", text: ev.text, attachments: [], at }],
      };
    case "message_taken": {
      // It stands where the agent read it: what was written before is above it, what follows is a new part.
      const last = lastAgent(state)?.[1];
      const turns = last?.running && !last.blocks.length ? state.turns.slice(0, -1)
        : last?.running ? withAgent(state, (t) => ({ ...t, running: false, endedAt: at, blocks: settleAnswer(t.blocks) })).turns
        : state.turns;
      return { ...state, busy: true, turns: [...turns, { id: nextId("u"), role: "user", text: ev.text, attachments: ev.attachments, at, during: true }] };
    }
    case "peer_message":
      return answer(state, at, (t) => [...t.blocks, { kind: "peer", from: ev.from, address: ev.address, text: ev.text }]);
    case "reset":
      return { ...emptyChat(), persistent: state.persistent };
    case "text_delta":
      return answer(state, at, (t) => appendText(t.blocks, ev.text));
    case "thinking_delta":
      return answer(state, at, (t) => think(t, ev.text, at));
    case "tool_call": {
      const step: ToolBlock = {
        kind: "tool", id: ev.id, name: ev.name, input: ev.input, status: "running", at,
        ...(ev.filePaths && { filePaths: ev.filePaths }),
        ...(ev.recordedAt !== undefined && { recordedAt: ev.recordedAt }),
        ...(ev.changes && { changes: ev.changes }),
      };
      const to = sentMessage(step)?.to;
      const peer = to && state.turns.flatMap((t) => (t.role === "agent" ? t.blocks : [])).findLast((b): b is PeerBlock => b.kind === "peer" && b.address === to);
      if (peer) step.peer = peer.from;
      const { parent } = ev;
      const next = parent === undefined ? state : inCard(state, at, parent, (card) => ({ ...card, children: [...card.children, step] }));
      // Nobody told about its agent: it is a step of the answer, when one is being written.
      return next !== state || (parent !== undefined && !state.busy) ? next : answer(state, at, (t) => [...t.blocks, step]);
    }
    case "tool_result": {
      const own = (b: Block): b is ToolBlock => b.kind === "tool" && b.id === ev.id;
      const next = change(state, at, own, (list) => list.map((b): Block => (own(b) ? {
        ...b, status: ev.ok ? "ok" : "error", output: ev.output,
        ...(ev.filePaths && { filePaths: ev.filePaths }),
        changes: ev.ok ? ev.changes ?? b.changes : undefined,
        ms: ev.ms ?? (b.at === undefined ? undefined : Math.max(0, at - b.at)),
      } : restarted(b, at))));
      const call = lastAgent(next)?.[1].blocks.find(own);
      return ev.ok && call ? withPlan(next, at, (steps) => planned(steps, call)) : next;
    }
    case "plan":
      return withPlan(ensureTurn(state, at), at, () => ev.steps);
    case "subagent_text":
      return inCard(state, at, ev.parentToolId, (card) => ({ ...card, children: [...card.children, { kind: "text", text: ev.text }] }));
    case "subagent_start": {
      const card: SubagentBlock = { kind: "subagent", id: ev.parentToolId, agent: ev.agent, status: "running", children: [], from: at };
      const call = (b: Block) => b.kind === "tool" && b.id === card.id;
      const next = change(state, at, call, (list) => list.flatMap((b) => (call(b) ? [b, card] : [b])));
      return next === state ? answer(state, at, (t) => [...t.blocks, card]) : next;
    }
    case "subagent_end":
      return inCard(state, at, ev.parentToolId, (card) => ({ ...card, status: "done", children: settle(card.children), to: at }));
    case "permission_request": {
      const next = answer(state, at, (t) => [...t.blocks, { kind: "permission", id: ev.id, tool: ev.tool, summary: ev.summary, cwd: ev.cwd, state: "pending", alwaysRule: ev.alwaysRule, brake: ev.brake }]);
      return { ...next, pending: next.pending ?? { id: ev.id, tool: ev.tool, summary: ev.summary, cwd: ev.cwd, alwaysRule: ev.alwaysRule, brake: ev.brake } };
    }
    case "permission_cancelled":
      return resolvePermission(state, ev.id, "cancelled", at);
    case "usage": {
      const last = state.usage;
      const known = { contextUsed: ev.contextUsed, contextLimit: ev.contextLimit ?? last?.contextLimit ?? null };
      // "/compact" itself uses nothing: only the context is new.
      if (last && !ev.inputTokens && !ev.outputTokens) return { ...state, usage: { ...last, ...known, costUsd: ev.costUsd ?? last.costUsd } };
      const usage = { inputTokens: ev.inputTokens, outputTokens: ev.outputTokens, ...known, costUsd: ev.costUsd };
      return withAgent({ ...state, usage }, (t) => ({ ...t, usage }));
    }
    case "compaction": {
      const { state: now, before, after } = ev;
      const block: CompactionBlock = { kind: "compaction", state: now, ...(before !== undefined && { before }), ...(after !== undefined && { after }) };
      const usage = after === undefined ? state.usage : { ...(state.usage ?? { inputTokens: 0, outputTokens: 0, contextLimit: null }), contextUsed: after };
      // It can also come between two answers: that starts no new one.
      return withAgent({ ...(state.busy ? ensureTurn(state, at) : state), usage }, (t) => {
        const open = t.blocks.findIndex((b) => b.kind === "compaction" && b.state === "running");
        return { ...t, blocks: open < 0 ? [...t.blocks, block] : t.blocks.map((b, i) => (i === open ? block : b)) };
      });
    }
    case "session":
      return ev.sessionId === state.sessionId ? state : { ...state, sessionId: ev.sessionId };
    case "turn_end": {
      const next = withAgent(state, (t) => ({ ...t, running: false, interrupted: ev.interrupted, endedAt: at, blocks: settleAnswer(t.blocks) }));
      return { ...next, busy: false, pending: null, sessionId: ev.sessionId ?? state.sessionId };
    }
    case "rule_violation": {
      const prev = state.ruleViolations ?? [];
      return {
        ...state,
        ruleViolations: [...prev, { ruleId: ev.ruleId, ruleName: ev.ruleName, files: ev.files, sharedFolder: ev.sharedFolder }],
      };
    }
    case "claude_quota":
      return ev.status === state.claudeQuota ? state : { ...state, claudeQuota: ev.status };
    case "error": {
      const hit = lastAgent(state);
      if (hit && hit[1].running) {
        const next = withAgent(state, (t) => ({ ...t, error: ev.message }));
        return { ...next, error: ev.message };
      }
      return { ...state, error: ev.message, busy: false };
    }
    case "shell_start": {
      if (state.turns.some((t) => t.role === "shell" && t.id === ev.id)) return state;
      const turn: ShellTurn = {
        id: ev.id,
        role: "shell",
        command: ev.command,
        cwd: ev.cwd,
        status: "running",
        output: "",
        exitCode: null,
        at,
        endedAt: null,
        delivered: false,
      };
      return { ...state, turns: [...state.turns, turn] };
    }
    case "shell_output": {
      const idx = state.turns.findLastIndex((t) => t.role === "shell" && t.id === ev.id);
      if (idx < 0) return state;
      const cur = state.turns[idx] as ShellTurn;
      if (cur.status !== "running") return state;
      if (cur.output === ev.output && cur.truncatedChars === ev.truncatedChars) return state;
      const turns = state.turns.slice();
      turns[idx] = { ...cur, output: ev.output, ...(ev.truncatedChars !== undefined ? { truncatedChars: ev.truncatedChars } : {}) };
      return { ...state, turns };
    }
    case "shell_end": {
      const idx = state.turns.findLastIndex((t) => t.role === "shell" && t.id === ev.id);
      if (idx < 0) return state;
      const cur = state.turns[idx] as ShellTurn;
      const turns = state.turns.slice();
      turns[idx] = {
        ...cur,
        status: ev.ok ? "ok" : "error",
        output: ev.output,
        exitCode: ev.exitCode,
        stopped: ev.stopped,
        ...(ev.truncatedChars !== undefined ? { truncatedChars: ev.truncatedChars } : {}),
        endedAt: at,
        ms: ev.ms,
      };
      return { ...state, turns };
    }
  }
}

export function chatReducer(state: ChatState, a: ChatAction): ChatState {
  switch (a.type) {
    case "user_send":
      return {
        ...state,
        error: null,
        claudeQuota: null,
        busy: true,
        turns: [...state.turns, { id: a.id, role: "user", text: a.text, attachments: a.attachments, at: a.at }],
      };
    case "event":
      return reduceEvent(state, a.event, a.at);
    case "permission_answered":
      return resolvePermission(state, a.id, a.allow ? "allowed" : "denied", a.at, a.answers);
    case "shells_delivered": {
      if (!a.ids.length) return state;
      const set = new Set(a.ids);
      const turns = state.turns.map((t) => (t.role === "shell" && set.has(t.id) && !t.delivered ? { ...t, delivered: true } : t));
      return turns.some((t, i) => t !== state.turns[i]) ? { ...state, turns } : state;
    }
    case "closed":
      return ended(state);
    case "failed": {
      const next = withAgent(ended(state), (t) => (t.running ? { ...t, running: false, endedAt: a.at, error: a.message } : t));
      return { ...next, busy: false, pending: null, error: a.message };
    }
  }
}

function resolvePermission(state: ChatState, id: string, result: PermissionState, at: number, answers?: Record<string, string>): ChatState {
  const next = withAgent(state, (t) => ({
    ...t,
    seen: at,
    blocks: mapBlocks(t.blocks, (b) => {
      if (b.kind === "permission" && b.id === id && b.state === "pending") return { ...b, state: result, ...(answers && { answers, answeredAt: at }) };
      if (b.kind !== "subagent") return restarted(b, at);
      const children = mapBlocks(b.children, (c) => restarted(c, at));
      return children === b.children ? b : { ...b, children };
    }),
  }));
  return { ...next, pending: state.pending?.id === id ? nextPending(next) : state.pending };
}

/** The next unanswered permission request in the last turn. */
function nextPending(state: ChatState): ChatState["pending"] {
  const b = lastAgent(state)?.[1].blocks.find((block): block is PermissionBlock => block.kind === "permission" && block.state === "pending");
  return b ? { id: b.id, tool: b.tool, summary: b.summary, cwd: b.cwd, alwaysRule: b.alwaysRule, brake: b.brake } : null;
}

// ---- derived view data ------------------------------------------------------------------------

export type ToolKind = "read" | "search" | "list" | "web" | "browser" | "skill" | "mcp" | "shell" | "edit" | "task" | "plan" | "other";

export interface ToolInfo {
  kind: ToolKind; label: string; target: string;
  /** The file or folder, as the agent named it. */
  path?: string;
  /** The words for this step when the kind says too little ("Kliknął"). */
  verb?: string;
}

/** The names that Claude, Codex, Antigravity and the ACP agents have for the same tools. */
const TOOL_KINDS: [ToolKind, RegExp][] = [
  ["read", /^(?:Read|read_file|NotebookRead|view_image)$/i],
  ["search", /^(?:Grep|Glob)$/i],
  ["list", /^LS$/i],
  ["web", /^(?:WebFetch|WebSearch|web_search|search_web)$/i],
  ["edit", /^(?:Edit|Write|edit_file|write_file|replace|MultiEdit|NotebookEdit|apply_patch|file_change|fileChange)$/i],
  ["skill", /^Skill$/i],
  ["mcp", /^mcp__/],
  ["shell", /^(?:Bash|shell|command_execution|commandExecution|exec_command|run_shell_command|run_command|exec)$/i],
  ["task", /^(?:Task|Agent|spawn_agent|invoke_subagent)$/i],
  ["plan", /^(?:TodoWrite|Task(?:Create|Update|List|Get))$/],
];

function parseInput(input: string): Record<string, unknown> {
  try {
    const v = JSON.parse(input);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** What the agent writes to another session or to its own helper; null: this step is something else. */
export function sentMessage(b: Pick<ToolBlock, "name" | "input" | "peer">): { to: string; who: string; text: string } | null {
  if (b.name !== "SendMessage") return null;
  const { to, message } = parseInput(b.input);
  if (!str(to) || !str(message)) return null;
  // An address says nothing to a person.
  return { to: str(to), who: b.peer || (str(to).includes(":/") ? "" : str(to)), text: str(message) };
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/** Every file that the input of an editing tool names. */
export function editedPaths(input: string): string[] {
  const i = parseInput(input);
  const list = Array.isArray(i) ? i : Array.isArray(i.changes) ? i.changes : [];
  const named = [i.file_path, i.path, i.Path, i.notebook_path, i.file, ...list.map((change) => (change as { path?: unknown } | null)?.path)];
  const patch = str(i.patch) || str(i.input) || input;
  const paths = [...named.map(str), ...[...patch.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map((m) => m[1])];
  return [...new Set(paths.filter(Boolean))];
}

/** What a tool call is about, for the parts of an answer. */
export function describeTool(name: string, input: string, tr?: (text: string) => string): ToolInfo {
  if (name === BROWSER_TOOL) {
    const { verb, target } = browserStep(input, tr);
    return { kind: "browser", label: name, verb, target };
  }
  if (name === "mcp__desk__check_changed") {
    const i = parseInput(input);
    return {
      kind: "mcp",
      label: name,
      verb: tr ? tr("Sprawdził zmienione pliki") : undefined,
      target: tr ? (str(i.base) || tr("Sprawdź zmienione pliki")) : "desk · check_changed",
    };
  }
  const kind = TOOL_KINDS.find(([, names]) => names.test(name))?.[0] ?? "other";
  const i = parseInput(input);
  const path = kind === "edit" ? editedPaths(input)[0] : str(i.file_path) || str(i.path) || str(i.Path) || str(i.notebook_path);
  const file = path ? baseName(path) : "";
  const first = (...values: unknown[]) => values.map(str).find(Boolean) ?? "";
  const [, server = "", ...tool] = name.split("__");
  const target = {
    read: () => file || first(i.title),
    search: () => first(i.pattern, i.query) || file || first(i.title),
    list: () => path || first(i.title),
    web: () => first(i.query, i.url, i.title),
    browser: () => "",
    skill: () => first(i.skill, i.command),
    mcp: () => `${server} · ${tool.join("__")}`,
    // Codex sends the command itself.
    shell: () => plainCommand(first(i.command, i.cmd, i.CommandLine, i.title) || (/^\s*\{/.test(input) ? "" : input)),
    edit: () => file,
    task: () => first(i.description, i.subagent_type, i.Role, i.TypeName) || first(i.prompt, i.Prompt).trim().split("\n")[0].slice(0, 120),
    plan: () => "",
    other: () => file || first(i.title),
  }[kind]();
  return { kind, label: name, target, ...(path && { path }) };
}

export interface SubagentCard {
  id: string;
  agent: string;
  /** What the parent asked it to do (the Task call's description). */
  task: string;
  status: "running" | "done" | "failed";
  /** What it is doing right now: the target of its running tool call. Empty when idle or done. */
  step: string;
  /** The text it handed back to the parent. */
  result: string;
}

/** One card per subagent in a turn, nested ones included, in start order. */
export function subagentCards(blocks: Block[]): SubagentCard[] {
  const out: SubagentCard[] = [];
  const tools = new Map<string, ToolBlock>();
  const walk = (list: Block[]) => {
    for (const b of list) {
      if (b.kind === "tool") tools.set(b.id, b);
      if (b.kind !== "subagent") continue;
      const call = tools.get(b.id);
      const running = [...b.children].reverse().find((c): c is ToolBlock => c.kind === "tool" && c.status === "running");
      const info = call ? describeTool(call.name, call.input) : null;
      const step = b.status === "running" && running ? describeTool(running.name, running.input).target || running.name : "";
      out.push({
        id: b.id,
        agent: b.agent,
        task: info?.target ?? "",
        status: b.status === "running" ? "running" : call?.status === "error" ? "failed" : "done",
        step,
        // An agent in the background gives its call no answer: its last words are the result.
        result: b.status === "running" ? "" : call?.output || (b.children.filter((c): c is TextBlock => c.kind === "text").at(-1)?.text ?? ""),
      });
      walk(b.children);
    }
  };
  walk(blocks);
  return out;
}

/** The shell command of the last turn that failed and was not followed by one that worked. */
export function lastFailedCommand(state: ChatState): { id: string; command: string; output: string } | null {
  const turn = state.turns[state.turns.length - 1];
  // An agent that still works tries something else, and one that wrote an answer after the failure has told about it.
  if (!turn || turn.role !== "agent" || turn.interrupted || turn.running) return null;
  const lastOf = (list: Block[], from: ToolBlock | null): ToolBlock | null =>
    list.reduce<ToolBlock | null>((at, b) => {
      if (b.kind === "subagent") return lastOf(b.children, at);
      if (b.kind === "text") return b.text.trim() ? null : at;
      return b.kind === "tool" && describeTool(b.name, b.input).kind === "shell" ? b : at;
    }, from);
  const last = lastOf(turn.blocks, null);
  if (last?.status !== "error") return null;
  // Codex numbers its commands from the start in every answer: only the turn tells two of them apart.
  return { id: `${turn.id}:${last.id}`, command: describeTool(last.name, last.input).target || last.name, output: last.output ?? "" };
}

/** What Codex's requests carry for the program, not for the person. */
const CODEX_INNER = new Set([
  "threadId", "turnId", "itemId", "approvalId", "environmentId", "startedAtMs", "commandActions", "cwd",
  "proposedExecpolicyAmendment", "proposedNetworkPolicyAmendments",
]);

/** A request of Codex in words; null when something in it is not known here, so that nothing stays untold. */
function codexRequest(request: Record<string, unknown>, tr: (text: string) => string): string | null {
  const { command, reason, networkApprovalContext: network, item, kind, ...rest } = request;
  if (Object.entries(rest).some(([key, value]) => value != null && !CODEX_INNER.has(key)) || (kind != null && kind !== "command")) return null;
  const step = (item ?? {}) as { command?: unknown; changes?: { path?: unknown; kind?: { type?: unknown; move_path?: unknown } }[] };
  const files = (step.changes ?? []).map(({ path, kind: change }) => {
    const what = { add: tr("nowy"), delete: tr("do usunięcia") }[str(change?.type)];
    return [[str(path), str(change?.move_path)].filter(Boolean).join(" → "), what].filter(Boolean).join(" · ");
  });
  const { host, protocol } = (network ?? {}) as { host?: unknown; protocol?: unknown };
  const about = str(command) || str(step.command) || files.join("\n");
  if (network ? !str(host) : !about) return null;
  return [
    about,
    network && tr("Dostęp do sieci: {host}").replace("{host}", () => [str(protocol), str(host)].filter(Boolean).join("://")),
    str(reason) && tr("Powód: {reason}").replace("{reason}", () => str(reason)),
  ].filter(Boolean).join("\n");
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** One argument of a command, in quotes when a space or a sign in it could be read as something else. */
const shellWord = (word: string) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);

const ACP_REQUEST = new Set(["sessionId", "options", "toolCall", "_meta"]);
/** The title is in the question itself, the id and the status say nothing about what will happen, the rest is shown. */
const ACP_INNER = new Set(["toolCallId", "title", "kind", "status", "content", "locations", "rawInput"]);
const ACP_PATH = new Set(["path", "file_path", "filePath"]);
/** The text of a change: left out only when it is the one that the step in the chat shows as a diff. */
const ACP_CHANGE = new Set(["old_string", "new_string", "oldString", "newString", "content"]);

/**
 * What an ACP agent (Gemini, OpenCode) asks about: its command, the files, and everything else it told about the step.
 * Null when the request has something that is not known here, so that nothing stays untold. The title says the rest.
 */
function acpRequest(request: Record<string, unknown>): string | null {
  const call = request.toolCall;
  if (!isObject(call) || !str(call.toolCallId) || !Array.isArray(request.options)) return null;
  if (Object.entries(request).some(([key, value]) => value != null && !ACP_REQUEST.has(key))) return null;
  if (Object.entries(call).some(([key, value]) => value != null && !ACP_INNER.has(key))) return null;
  const { rawInput: raw = {}, content = [], locations = [] } = call;
  if (!isObject(raw) || !Array.isArray(content) || !Array.isArray(locations)) return null;
  if (!content.every((part) => isObject(part) && part.type === "diff" && str(part.path)) || !locations.every((part) => isObject(part) && str(part.path))) return null;
  const { command: told, ...rest } = raw;
  const command = Array.isArray(told) && told.every((word) => typeof word === "string") ? told.map(shellWord).join(" ") : str(told);
  const paths = [...new Set([...content, ...locations].map((part) => str(part.path)))];
  const seen = content.flatMap((part) => [part.oldText, part.newText]);
  const left = Object.entries(command ? rest : raw).filter(([key, value]) =>
    value != null && !(ACP_PATH.has(key) && paths.includes(str(value))) && !(ACP_CHANGE.has(key) && seen.includes(value)));
  // A command and a diff speak for themselves; of other steps only the kind may tell that files get deleted or moved.
  const plain = call.kind == null || call.kind === "other" || (call.kind === "execute" && command) || (call.kind === "edit" && content.length);
  return [plain ? "" : `kind: ${str(call.kind) || JSON.stringify(call.kind)}`, command, ...paths, left.length ? JSON.stringify(Object.fromEntries(left)) : ""].filter(Boolean).join("\n");
}

/** Lossless approval summary: full paths, full multiline commands, and raw input for MCP/other tools. */
export function approvalSummary(name: string, input: string, tr: (text: string) => string = (text) => text): string {
  const i = parseInput(input);
  // The input of an MCP tool comes from the model, which could write it to look like such a request.
  if (name.startsWith("mcp__")) return input;
  if (i.toolCall && str(i.sessionId)) return acpRequest(i) ?? input;
  if (/^(?:commandExecution|fileChange)$/.test(name) && i.itemId !== undefined) return codexRequest(i, tr) ?? input;
  const file = str(i.file_path) || str(i.path) || str(i.notebook_path) || str(i.file);
  switch (describeTool(name, input).kind) {
    case "read": case "search": case "list": case "web":
      return file || str(i.pattern) || str(i.url) || str(i.query) || input;
    case "edit":
      return file || input;
    case "shell":
      return str(i.command) || input;
    default:
      return input;
  }
}

/** The question of a permission request: a short title and what else the person needs to decide. */
export function approvalText(tool: string, summary: string, tr: (text: string) => string, brake: BrakeHit[] = []): { title: string; text: string } {
  if (brake.length) {
    // The safety brake says what would happen and to what; the whole command stands under it.
    const targets = brake.length === 1 ? [brake[0].target] : brake.map((hit) => [hit.what, hit.target].filter(Boolean).join(": "));
    const what = [...new Set(brake.map((hit) => hit.what))].join(", ");
    return { title: tr("Zezwolić: {tool}?").replace("{tool}", () => what), text: [...targets, approvalSummary(tool, summary, tr)].filter(Boolean).join("\n") };
  }
  if (tool === BROWSER_TOOL) {
    const { ask, details } = browserStep(summary, tr);
    return { title: ask, text: details };
  }
  return { title: tr("Zezwolić: {tool}?").replace("{tool}", () => askedName(tool, summary, tr)), text: approvalSummary(tool, summary, tr) };
}

/** What a request is about, in a word or two. */
function askedName(tool: string, summary: string, tr: (text: string) => string): string {
  const info = describeTool(tool, summary);
  return tool === "mcp__desk__check_changed" ? tr("sprawdzenie zmienionych plików")
    : info.kind === "mcp" ? info.target
    : /^(?:commandExecution|execCommandApproval)$/.test(tool) ? tr("polecenie")
    : /^(?:fileChange|applyPatchApproval)$/.test(tool) ? tr("zmiany w plikach")
    : tool;
}

/** What stays in the chat after the answer: the command or the file, and where the request is only data, the name of the tool. */
export function answeredWhat(pend: Pick<PermissionDetails, "tool" | "summary" | "brake">, tr: (text: string) => string): string {
  if (pend.brake?.length) return [...new Set(pend.brake.map((hit) => hit.what))].join(", ");
  if (pend.tool === BROWSER_TOOL) return browserStep(pend.summary, tr).ask.replace(/\?$/, "");
  const first = approvalSummary(pend.tool, pend.summary, tr).trim().split("\n")[0];
  return !first || first.startsWith("{") ? askedName(pend.tool, pend.summary, tr) : first.slice(0, 200);
}

/** The question in plain words where the words under it say the rest. What the safety brake stopped keeps its own title. */
export function askTitle(pend: Pick<PermissionDetails, "tool" | "summary" | "brake">, tr: (text: string) => string): string {
  if (!pend.brake?.length) {
    if (pend.tool === "Bash" || pend.tool === "commandExecution") return tr("Uruchomić to polecenie?");
    if (["Edit", "Write", "MultiEdit"].includes(pend.tool)) return tr("Zmienić ten plik?");
  }
  return approvalText(pend.tool, pend.summary, tr, pend.brake).title;
}

/**
 * Whether the whole request is to be open beside its short text (`approvalSummary`): when that one leaves something out.
 * A step of the browser is told whole in words.
 */
export function askNeedsRaw(tool: string, summary: string): boolean {
  if (!summary || tool === BROWSER_TOOL) return false;
  const short = approvalSummary(tool, summary);
  if (short === summary) return false;
  // `description` is what the agent says about its command, it changes nothing in it.
  return Object.entries(parseInput(summary)).some(([key, value]) => value !== short && !(tool === "Bash" && key === "description"));
}

/** What "Zawsze" allows, in words where the rule itself says nothing to a person. */
export function alwaysText(rule: string, tr: (text: string) => string): string {
  if (isBrowserRule(rule)) return tr("„Zawsze” zezwoli w tej sesji na wszystkie kroki w przeglądarce obok.");
  return tr("„Zawsze” zezwoli w tej sesji: {rule}").replace("{rule}", () => ruleWords(rule, tr));
}

/** The rules of Claude (`[{"toolName":"Bash","ruleContent":"ls:*"}]`) in words, none left out. One of another shape stays as it is. */
function ruleWords(rule: string, tr: (text: string) => string): string {
  let rules: unknown;
  try { rules = JSON.parse(rule); } catch { return rule; }
  if (!Array.isArray(rules) || !rules.length) return rule;
  const words = rules.map((r: { toolName?: unknown; ruleContent?: unknown } | null) => {
    if (typeof r?.toolName !== "string" || (r.ruleContent !== undefined && typeof r.ruleContent !== "string")) return null;
    const { toolName: tool, ruleContent: what } = r as { toolName: string; ruleContent?: string };
    if (!what) return tool;
    const say = (text: string, x: string) => tr(text).replace("{x}", () => x);
    if (tool === "Bash") {
      const start = /^([^*]+?)(?::\*| \*)$/.exec(what)?.[1];
      return start ? say("polecenia zaczynające się od „{x}”", start) : say(what.includes("*") ? "polecenia pasujące do „{x}”" : "polecenie „{x}”", what);
    }
    if (tool === "Read") return say("czytanie „{x}”", what);
    if (tool === "Edit" || tool === "Write") return say("zmiany w „{x}”", what);
    if (tool === "WebFetch" && what.startsWith("domain:")) return say("strony z „{x}”", what.slice(7));
    return `${tool}: ${what}`;
  });
  return words.includes(null) ? rule : words.join(", ");
}

/** Context fill in percent: the CLI's own number when it reports one, else input tokens against `fallbackLimit`. */
export function contextPercent(u: ChatUsage | null, fallbackLimit = 200_000): number {
  if (!u) return 0;
  const used = u.contextUsed ?? u.inputTokens;
  const limit = u.contextLimit ?? fallbackLimit;
  return limit > 0 ? Math.max(0, Math.min(100, Math.round((used / limit) * 100))) : 0;
}

/** "3 min" / "45 s" for the "Pracował …" label. */
export function workedLabel(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  return `${m} min`;
}
