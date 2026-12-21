import { assertBrowserPreview } from "./runtime";
import type { AgentBusMessage, Workflow, WorkflowBusEvent, WorkflowNode, WorkflowRunState, WorkflowStatusEvent, WorkflowListItem } from "@desk2/protocol";

/**
 * Browser stand-in for orchestrator.rs: the same commands and events, with timed fake agents, so the Workflow
 * screen runs without Tauri (parity screenshots, dev server). Not used inside Tauri.
 */
const flows = new Map<string, WorkflowListItem>();
const bus = new Map<string, AgentBusMessage[]>();
const timers = new Map<string, number[]>();
const status = new Set<(e: WorkflowStatusEvent) => void>();
const busListeners = new Set<(e: WorkflowBusEvent) => void>();
let seq = 1;

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const view = (id: string) => flows.get(id)!;

function say(id: string, from: string, to: string, kind: AgentBusMessage["kind"], content: string) {
  const m: AgentBusMessage = { id: `m${seq++}`, from, to, ts: new Date().toISOString(), kind, content };
  bus.set(id, [...(bus.get(id) ?? []), m]);
  busListeners.forEach((l) => l({ ...m, workflowId: id }));
}

let statusSeq = 0;
function publish(id: string) {
  const v = view(id);
  v.seq = ++statusSeq;
  status.forEach((l) => l({ seq: v.seq, workflowId: id, runState: v.runState, nodes: clone(v.nodes) }));
}

const node = (id: string, nid: string) => view(id).nodes.find((n) => n.id === nid)!;
const later = (id: string, ms: number, fn: () => void) => {
  const t = window.setTimeout(fn, ms);
  timers.set(id, [...(timers.get(id) ?? []), t]);
};
const clear = (id: string) => {
  (timers.get(id) ?? []).forEach((t) => window.clearTimeout(t));
  timers.delete(id);
};

function schedule(id: string) {
  const v = view(id);
  if (v.runState !== "running") return;
  const done = (n: string) => node(id, n).status === "completed";
  for (const n of v.nodes.filter((x) => x.status === "pending" && v.edges.filter((e) => e.to === x.id).every((e) => done(e.from)))) {
    n.status = "running";
    if (n.requireApproval) {
      n.status = "waiting";
      n.decisionId = String(seq++);
      say(id, n.id, "human", "approval", "Czekam na Twoją zgodę.");
      continue;
    }
    const ms = n.id === "tests" ? 2600 : 1100;
    later(id, ms, () => finish(id, n));
  }
  if (!v.nodes.some((n) => ["running", "waiting"].includes(n.status))) {
    v.runState = v.nodes.every((n) => n.status === "completed") ? "done" : "failed";
  }
  publish(id);
}

function finish(id: string, n: WorkflowNode) {
  if (n.status !== "running") return;
  n.status = "completed";
  n.summary = `${n.role}: gotowe.`;
  for (const e of view(id).edges.filter((x) => x.from === n.id)) say(id, n.id, e.to, "handoff", n.summary);
  schedule(id);
}

export const workflowFixtureList = (): WorkflowListItem[] => (assertBrowserPreview(), [...flows.values()].map(clone));
export function workflowFixtureSave(w: Workflow) {
  assertBrowserPreview();
  const prev = flows.get(w.id);
  if (prev && ["running", "paused"].includes(prev.runState)) throw "workflow is running: stop it first";
  flows.set(w.id, { ...clone(w), nodes: w.nodes.map((n) => ({ ...n, status: "pending", summary: "" })), runState: "idle", seq: flows.get(w.id)?.seq ?? 0 });
}
export function workflowFixtureDelete(id: string) {
  assertBrowserPreview();
  clear(id);
  flows.delete(id);
  bus.delete(id);
}
export function workflowFixtureRun(id: string) {
  assertBrowserPreview();
  const v = view(id);
  if (v.runState === "running") throw "workflow is already running";
  if (v.runState === "paused") {
    v.runState = "running";
    v.nodes.filter((n) => n.status === "paused").forEach((n) => (n.status = "running", later(id, 800, () => finish(id, n))));
    say(id, "human", "all", "human", "Wznowiono workflow.");
  } else {
    clear(id);
    v.nodes.forEach((n) => ((n.status = "pending"), (n.summary = "")));
    v.runState = "running";
    say(id, "human", "all", "human", `Uruchomiono workflow „${v.name}”.`);
  }
  schedule(id);
}
export function workflowFixturePause(id: string) {
  assertBrowserPreview();
  const v = view(id);
  if (v.runState !== "running") throw "workflow is not running";
  clear(id);
  v.runState = "paused";
  v.nodes.filter((n) => n.status === "running").forEach((n) => (n.status = "paused"));
  say(id, "human", "all", "human", "Wstrzymano workflow.");
  publish(id);
}
export function workflowFixtureReassign(id: string, nodeId: string, agent: string, accountId: string) {
  assertBrowserPreview();
  const n = node(id, nodeId);
  if (!["pending", "waiting", "running", "paused"].includes(n.status)) throw "step is finished";
  n.agent = agent;
  n.accountId = accountId;
  say(id, "human", nodeId, "human", `Zmieniono wykonawcę kroku na ${agent}.`);
  publish(id);
}
export function workflowFixtureStop(id: string) {
  assertBrowserPreview();
  const v = view(id);
  if (!["running", "paused"].includes(v.runState)) return;
  clear(id);
  v.runState = "stopped" as WorkflowRunState;
  v.nodes.forEach((n) => delete n.decisionId);
  v.nodes.filter((n) => ["running", "waiting", "paused"].includes(n.status)).forEach((n) => (n.status = "stopped"));
  say(id, "human", "all", "human", "Zatrzymano workflow. Zmiany w worktree zostają.");
  publish(id);
}
export function workflowFixtureApprove(id: string, nodeId: string, decisionId: string, approve: boolean) {
  assertBrowserPreview();
  const n = node(id, nodeId);
  if (view(id).runState !== "running" || n.status !== "waiting" || !decisionId || decisionId !== n.decisionId) throw "expired workflow decision";
  delete n.decisionId;
  if (approve) {
    say(id, "human", nodeId, "human", `Zatwierdzono krok ${nodeId}.`);
    n.status = "running";
    publish(id);
    later(id, 900, () => finish(id, n));
  } else {
    n.status = "rejected";
    say(id, "human", "all", "human", `Odrzucono krok ${nodeId}. Workflow zatrzymany.`);
    workflowFixtureStop(id);
  }
}
export const workflowFixtureBus = (id: string): AgentBusMessage[] => (assertBrowserPreview(), clone(bus.get(id) ?? []));
export const workflowFixtureSend = (id: string, text: string) => (assertBrowserPreview(), say(id, "human", "all", "human", text));
export const workflowFixtureOnStatus = async (cb: (e: WorkflowStatusEvent) => void) => {
  assertBrowserPreview();
  const own = (e: WorkflowStatusEvent) => cb(e);
  status.add(own);
  return () => void status.delete(own);
};
export const workflowFixtureOnBus = async (cb: (e: WorkflowBusEvent) => void) => {
  assertBrowserPreview();
  const own = (e: WorkflowBusEvent) => cb(e);
  busListeners.add(own);
  return () => void busListeners.delete(own);
};
