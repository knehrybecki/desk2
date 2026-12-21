//! Multi-agent workflows for Desk 2.0: the data model and planning logic
//! only. A workflow is a directed graph of agent nodes (each running in a
//! worktree, read-only, or with full access); an edge means the target may
//! only start once its predecessors have completed.
//!
//! Nothing here spawns a process or talks to an agent: callers drive nodes
//! with [`apply_event`], ask [`ready_nodes`] which pending nodes may start,
//! and keep the live agent-to-agent traffic in a bounded [`BusLog`].
//! Workflows are saved and loaded as JSON, matching `WorkflowNode` and
//! `AgentBusMessage` in `packages/protocol/src/index.ts`.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fmt;
use std::path::Path;

/// How much a node may change: an isolated git worktree, read-only access,
/// or full access to the project.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum NodeMode {
    Worktree,
    ReadOnly,
    Full,
}

impl fmt::Display for NodeMode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let s = match self {
            NodeMode::Worktree => "worktree",
            NodeMode::ReadOnly => "read-only",
            NodeMode::Full => "full",
        };
        f.write_str(s)
    }
}

/// Lifecycle of a workflow node. The allowed transitions are enforced by
/// [`apply_event`]; see it for the table.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NodeStatus {
    Pending,
    Running,
    Completed,
    Waiting,
    Paused,
    /// The agent's turn ended with an error.
    Failed,
    /// Stopped by the user (or by a rejected approval).
    Stopped,
    /// The approval was refused.
    Rejected,
}

impl fmt::Display for NodeStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let s = match self {
            NodeStatus::Pending => "pending",
            NodeStatus::Running => "running",
            NodeStatus::Completed => "completed",
            NodeStatus::Waiting => "waiting",
            NodeStatus::Paused => "paused",
            NodeStatus::Failed => "failed",
            NodeStatus::Stopped => "stopped",
            NodeStatus::Rejected => "rejected",
        };
        f.write_str(s)
    }
}

/// One agent in a workflow, matching `WorkflowNode` in the protocol.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowNode {
    pub id: String,
    pub role: String,
    pub agent: String,
    pub account_id: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub effort: String,
    #[serde(default)]
    pub token_budget: u64,
    #[serde(default, skip_deserializing)]
    pub used_tokens: u64,
    #[serde(default, skip_deserializing)]
    pub route_reason: String,
    /// Desk may move this step to another agent on a usage limit or a stall.
    #[serde(default)]
    pub handover: bool,
    /// Review step: id of the step it reviews. It runs on another provider than that step
    /// and sends gaps back to it.
    #[serde(default)]
    pub reviews: String,
    pub mode: NodeMode,
    pub require_approval: bool,
    /// Issued by the engine only while waiting. Never accept a token from a saved graph.
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub decision_id: Option<String>,
    pub status: NodeStatus,
    pub summary: String,
    /// What the agent is asked to do (the first prompt of its chat).
    #[serde(default)]
    pub task: String,
}

/// A directed edge: `from` must complete before `to` may start.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Edge {
    pub from: String,
    pub to: String,
}

/// A named set of nodes and edges for one project.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workflow {
    pub id: String,
    pub name: String,
    pub nodes: Vec<WorkflowNode>,
    pub edges: Vec<Edge>,
    /// Project the workflow runs in; a path only, never read here.
    pub project_path: String,
    /// Shared by all steps of one run, including fallback attempts.
    #[serde(default)]
    pub token_budget: u64,
}

/// What a bus message is about.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BusKind {
    Handoff,
    Finding,
    Approval,
    Human,
}

/// One message on the agent bus, matching `AgentBusMessage` in the protocol.
/// `ts` is an RFC 3339 string, kept as text so the wire format is untouched.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BusMessage {
    pub id: String,
    pub from: String,
    pub to: String,
    pub ts: String,
    pub kind: BusKind,
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meta: Option<String>,
}

/// The protocol name for [`BusMessage`].
pub type AgentBusMessage = BusMessage;

/// Check a workflow: at least one node, unique node ids, every edge between
/// existing nodes, no self-edges, and no cycles. All problems found are
/// reported together; a cycle error names its node ids.
pub fn validate(workflow: &Workflow) -> Result<(), Vec<String>> {
    if workflow.nodes.is_empty() {
        return Err(vec!["workflow has no nodes".to_string()]);
    }

    let mut errors = Vec::new();
    let mut ids = HashSet::new();
    for node in &workflow.nodes {
        if let Err(e) = crate::router::validate_choice(&node.agent, &node.model, &node.effort) {
            errors.push(format!("{}: {e}", node.id));
        }
        if !ids.insert(node.id.as_str()) {
            errors.push(format!("duplicate node id: {}", node.id));
        }
    }

    let mut has_self_edge = false;
    let mut all_endpoints_known = true;
    for edge in &workflow.edges {
        if edge.from == edge.to {
            has_self_edge = true;
            errors.push(format!("self-edge on node: {}", edge.from));
        }
        if !ids.contains(edge.from.as_str()) {
            all_endpoints_known = false;
            errors.push(format!("edge from unknown node: {}", edge.from));
        }
        if !ids.contains(edge.to.as_str()) {
            all_endpoints_known = false;
            errors.push(format!("edge to unknown node: {}", edge.to));
        }
    }

    // Cycle detection needs a well-defined graph; self-edges are already
    // reported above, so don't report them twice as one-node cycles.
    if !has_self_edge && all_endpoints_known && ids.len() == workflow.nodes.len() {
        if let Some(cycle) = find_cycle(workflow) {
            let mut shown = cycle.clone();
            shown.push(cycle[0].clone());
            errors.push(format!("cycle detected: {}", shown.join(" -> ")));
        }
    }

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

/// Pending nodes whose every predecessor is completed, in the order the
/// nodes appear in the workflow. A node with no predecessors is ready.
/// Predecessors that are missing or not yet completed block their targets.
pub fn ready_nodes(workflow: &Workflow) -> Vec<String> {
    let status: HashMap<&str, NodeStatus> = workflow
        .nodes
        .iter()
        .map(|n| (n.id.as_str(), n.status))
        .collect();
    workflow
        .nodes
        .iter()
        .filter(|node| {
            node.status == NodeStatus::Pending
                && workflow
                    .edges
                    .iter()
                    .filter(|edge| edge.to == node.id)
                    .all(|edge| status.get(edge.from.as_str()) == Some(&NodeStatus::Completed))
        })
        .map(|node| node.id.clone())
        .collect()
}

/// Node ids in an order where every edge goes from earlier to later,
/// using Kahn's algorithm and preferring the earliest-inserted node
/// whenever several are ready. Errors on duplicate ids, edges to unknown
/// nodes, or a cycle (which names its node ids).
pub fn topo_order(workflow: &Workflow) -> Result<Vec<String>, String> {
    let mut seen = HashSet::new();
    for node in &workflow.nodes {
        if !seen.insert(node.id.as_str()) {
            return Err(format!("duplicate node id: {}", node.id));
        }
    }
    let mut indegree: HashMap<&str, usize> =
        workflow.nodes.iter().map(|n| (n.id.as_str(), 0)).collect();
    let mut successors: HashMap<&str, Vec<&str>> = HashMap::new();
    for edge in &workflow.edges {
        if !indegree.contains_key(edge.from.as_str()) || !indegree.contains_key(edge.to.as_str()) {
            return Err(format!(
                "edge between unknown nodes: {} -> {}",
                edge.from, edge.to
            ));
        }
        *indegree.get_mut(edge.to.as_str()).unwrap() += 1;
        successors
            .entry(edge.from.as_str())
            .or_default()
            .push(edge.to.as_str());
    }

    let mut emitted: HashSet<&str> = HashSet::new();
    let mut order = Vec::with_capacity(workflow.nodes.len());
    while order.len() < workflow.nodes.len() {
        // Stable: scan in insertion order and take the first ready node.
        let next = workflow
            .nodes
            .iter()
            .find(|node| !emitted.contains(node.id.as_str()) && indegree[node.id.as_str()] == 0)
            .map(|node| node.id.as_str());
        let Some(id) = next else {
            let remaining: Vec<&str> = workflow
                .nodes
                .iter()
                .map(|n| n.id.as_str())
                .filter(|id| !emitted.contains(id))
                .collect();
            return Err(match find_cycle(workflow) {
                Some(cycle) => format!("cycle detected: {}", cycle.join(" -> ")),
                None => format!("cycle detected involving: {}", remaining.join(", ")),
            });
        };
        emitted.insert(id);
        order.push(id.to_string());
        if let Some(targets) = successors.get(id) {
            for target in targets {
                *indegree.get_mut(target).unwrap() -= 1;
            }
        }
    }
    Ok(order)
}

/// Move one node to `new_status`, replacing its `summary` when one is given
/// (a `None` summary leaves the old one untouched). Only these transitions
/// are allowed:
///
/// - pending -> running
/// - running -> completed | waiting | paused
/// - waiting -> running | stopped | rejected
/// - paused -> running | stopped
/// - running -> failed | stopped
///
/// Anything else, and unknown node ids, are errors and change nothing.
pub fn apply_event(
    workflow: &mut Workflow,
    node_id: &str,
    new_status: NodeStatus,
    summary: Option<String>,
) -> Result<(), String> {
    let node = workflow
        .nodes
        .iter_mut()
        .find(|n| n.id == node_id)
        .ok_or_else(|| format!("unknown node: {node_id}"))?;
    let allowed = matches!(
        (node.status, new_status),
        (NodeStatus::Pending, NodeStatus::Running)
            | (NodeStatus::Running, NodeStatus::Completed)
            | (NodeStatus::Running, NodeStatus::Waiting)
            | (NodeStatus::Running, NodeStatus::Paused)
            | (NodeStatus::Waiting, NodeStatus::Running)
            | (NodeStatus::Paused, NodeStatus::Running)
            | (NodeStatus::Running, NodeStatus::Failed)
            | (NodeStatus::Running, NodeStatus::Stopped)
            | (NodeStatus::Waiting, NodeStatus::Stopped)
            | (NodeStatus::Waiting, NodeStatus::Rejected)
            | (NodeStatus::Paused, NodeStatus::Stopped)
    );
    if !allowed {
        return Err(format!(
            "invalid transition for node {node_id}: {} -> {new_status}",
            node.status
        ));
    }
    node.decision_id = None;
    node.status = new_status;
    if let Some(summary) = summary {
        node.summary = summary;
    }
    Ok(())
}

/// The first cycle found by depth-first search over nodes in insertion
/// order, as its node ids in traversal order (the closing edge back to the
/// first id is implied). `None` when the graph is acyclic.
fn find_cycle(workflow: &Workflow) -> Option<Vec<String>> {
    // 0 = unvisited, 1 = on the current path, 2 = finished.
    let mut state: HashMap<&str, u8> = HashMap::new();
    let mut path: Vec<&str> = Vec::new();
    for node in &workflow.nodes {
        if state.get(node.id.as_str()).copied().unwrap_or(0) == 0
            && let Some(cycle) = visit(node.id.as_str(), workflow, &mut state, &mut path)
        {
            return Some(cycle);
        }
    }
    None
}

fn visit<'a>(
    id: &'a str,
    workflow: &'a Workflow,
    state: &mut HashMap<&'a str, u8>,
    path: &mut Vec<&'a str>,
) -> Option<Vec<String>> {
    state.insert(id, 1);
    path.push(id);
    for edge in &workflow.edges {
        if edge.from != id {
            continue;
        }
        match state.get(edge.to.as_str()).copied().unwrap_or(0) {
            1 => {
                let start = path.iter().position(|&x| x == edge.to.as_str())?;
                return Some(path[start..].iter().map(|s| s.to_string()).collect());
            }
            0 => {
                if let Some(cycle) = visit(edge.to.as_str(), workflow, state, path) {
                    return Some(cycle);
                }
            }
            _ => {}
        }
    }
    path.pop();
    state.insert(id, 2);
    None
}

/// A bounded log of bus messages: at most `max` are kept, the oldest are
/// dropped as new ones arrive. A `max` of 0 keeps nothing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BusLog {
    pub max: usize,
    pub messages: VecDeque<BusMessage>,
}

impl BusLog {
    pub fn new(max: usize) -> Self {
        BusLog {
            max,
            messages: VecDeque::new(),
        }
    }

    /// Append a message, dropping the oldest ones past `max`.
    pub fn push(&mut self, message: BusMessage) {
        if self.max == 0 {
            return;
        }
        self.messages.push_back(message);
        while self.messages.len() > self.max {
            self.messages.pop_front();
        }
    }

    /// Messages from or to `id`, oldest first.
    pub fn for_node(&self, id: &str) -> Vec<BusMessage> {
        self.messages
            .iter()
            .filter(|m| m.from == id || m.to == id)
            .cloned()
            .collect()
    }

    pub fn len(&self) -> usize {
        self.messages.len()
    }

    pub fn is_empty(&self) -> bool {
        self.messages.is_empty()
    }
}

/// Load the workflows saved by [`save_workflows`].
pub fn load_workflows(path: &Path) -> Result<Vec<Workflow>, String> {
    // A broken link is still an existing store. Never replace it with templates.
    match path.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("workflow: {e}")),
        Ok(_) => {}
    }
    let text = std::fs::read_to_string(path).map_err(|e| format!("workflow: {e}"))?;
    serde_json::from_str(&text).map_err(|e| format!("workflow: {e}"))
}

/// Create the file readable by its owner only (0600 on Unix).
fn write_private(path: &Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(path)?;
    f.write_all(data)
}

/// Save workflows as pretty JSON, atomically: write a uniquely named sibling
/// `.tmp` file, then rename it over `path`, so a crash never leaves a half-written
/// file behind.
pub fn save_workflows(path: &Path, workflows: &[Workflow]) -> Result<(), String> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent).map_err(|e| format!("workflow: {e}"))?;
    }
    // A name of its own per save: concurrent saves never share a temp file.
    static SAVES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let tmp = path.with_file_name(format!(
        "{}.{}.{}.tmp",
        path.file_name()
            .map(|f| f.to_string_lossy().into_owned())
            .unwrap_or_default(),
        std::process::id(),
        SAVES.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    ));
    let json = serde_json::to_string_pretty(workflows).map_err(|e| format!("workflow: {e}"))?;
    if let Err(e) = write_private(&tmp, json.as_bytes()) {
        return Err(format!("workflow: {e}"));
    }
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("workflow: {e}")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(id: &str, status: NodeStatus) -> WorkflowNode {
        WorkflowNode {
            model: String::new(), effort: String::new(), token_budget: 0, used_tokens: 0, route_reason: String::new(), handover: false, reviews: String::new(),
            id: id.to_string(),
            role: format!("role {id}"),
            agent: "claude".to_string(),
            account_id: "default".to_string(),
            mode: NodeMode::Worktree,
            decision_id: None,
            require_approval: false,
            status,
            summary: String::new(),
            task: String::new(),
        }
    }

    fn edge(from: &str, to: &str) -> Edge {
        Edge {
            from: from.to_string(),
            to: to.to_string(),
        }
    }

    fn workflow(nodes: Vec<WorkflowNode>, edges: Vec<Edge>) -> Workflow {
        Workflow {
            token_budget: 0,
            id: "wf1".to_string(),
            name: "Test workflow".to_string(),
            nodes,
            edges,
            project_path: "/tmp/project".to_string(),
        }
    }

    /// The diamond: a -> b, a -> c, b -> d, c -> d.
    fn diamond() -> Workflow {
        workflow(
            vec![
                node("a", NodeStatus::Pending),
                node("b", NodeStatus::Pending),
                node("c", NodeStatus::Pending),
                node("d", NodeStatus::Pending),
            ],
            vec![
                edge("a", "b"),
                edge("a", "c"),
                edge("b", "d"),
                edge("c", "d"),
            ],
        )
    }

    fn msg(id: &str, from: &str, to: &str) -> BusMessage {
        BusMessage {
            id: id.to_string(),
            from: from.to_string(),
            to: to.to_string(),
            ts: "2026-12-20T20:41:02Z".to_string(),
            kind: BusKind::Handoff,
            content: format!("{from} -> {to}"),
            meta: None,
        }
    }

    #[test]
    fn validates_diamond_and_single_node() {
        assert_eq!(validate(&diamond()), Ok(()));
        assert_eq!(
            validate(&workflow(vec![node("a", NodeStatus::Pending)], vec![])),
            Ok(())
        );
    }

    #[test]
    fn validate_requires_at_least_one_node() {
        let errs = validate(&workflow(vec![], vec![])).unwrap_err();
        assert!(errs.iter().any(|e| e.contains("no nodes")), "{errs:?}");
    }

    #[test]
    fn validate_reports_duplicate_unknown_and_self_edges() {
        let wf = workflow(
            vec![
                node("a", NodeStatus::Pending),
                node("a", NodeStatus::Pending),
                node("b", NodeStatus::Pending),
            ],
            vec![edge("a", "ghost"), edge("ghost2", "b"), edge("b", "b")],
        );
        let errs = validate(&wf).unwrap_err();
        assert!(
            errs.iter()
                .any(|e| e.contains("duplicate") && e.contains('a')),
            "{errs:?}"
        );
        assert!(errs.iter().any(|e| e.contains("ghost")), "{errs:?}");
        assert!(errs.iter().any(|e| e.contains("ghost2")), "{errs:?}");
        assert!(errs.iter().any(|e| e.contains("self-edge")), "{errs:?}");
    }

    #[test]
    fn validate_reports_cycle_with_node_ids() {
        let wf = workflow(
            vec![
                node("a", NodeStatus::Pending),
                node("b", NodeStatus::Pending),
                node("c", NodeStatus::Pending),
            ],
            vec![edge("a", "b"), edge("b", "c"), edge("c", "a")],
        );
        let errs = validate(&wf).unwrap_err();
        assert_eq!(errs.len(), 1, "{errs:?}");
        for id in ["a", "b", "c"] {
            assert!(
                errs[0].contains(id),
                "cycle error names {id}: {:?}",
                errs[0]
            );
        }
    }

    #[test]
    fn ready_nodes_follow_diamond_in_insertion_order() {
        let mut wf = diamond();
        assert_eq!(ready_nodes(&wf), vec!["a"]);

        apply_event(&mut wf, "a", NodeStatus::Running, None).unwrap();
        assert!(ready_nodes(&wf).is_empty(), "a still running");
        apply_event(&mut wf, "a", NodeStatus::Completed, None).unwrap();
        assert_eq!(ready_nodes(&wf), vec!["b", "c"]);

        apply_event(&mut wf, "b", NodeStatus::Running, None).unwrap();
        apply_event(&mut wf, "b", NodeStatus::Completed, None).unwrap();
        assert_eq!(ready_nodes(&wf), vec!["c"], "d waits for c too");

        apply_event(&mut wf, "c", NodeStatus::Running, None).unwrap();
        apply_event(&mut wf, "c", NodeStatus::Completed, None).unwrap();
        assert_eq!(ready_nodes(&wf), vec!["d"]);
    }

    #[test]
    fn ready_nodes_ignores_non_pending_and_unknown_predecessors() {
        let wf = workflow(
            vec![
                node("a", NodeStatus::Running),
                node("b", NodeStatus::Pending),
                node("c", NodeStatus::Pending),
            ],
            vec![edge("a", "b"), edge("ghost", "c")],
        );
        assert!(ready_nodes(&wf).is_empty());
    }

    #[test]
    fn topo_order_is_stable_for_diamond() {
        assert_eq!(topo_order(&diamond()).unwrap(), vec!["a", "b", "c", "d"]);
    }

    #[test]
    fn topo_order_keeps_insertion_order_without_edges() {
        let wf = workflow(
            vec![
                node("c", NodeStatus::Pending),
                node("a", NodeStatus::Pending),
                node("b", NodeStatus::Pending),
            ],
            vec![],
        );
        assert_eq!(topo_order(&wf).unwrap(), vec!["c", "a", "b"]);
    }

    #[test]
    fn topo_order_errors_on_cycle_unknown_and_duplicate() {
        let cyclic = workflow(
            vec![
                node("a", NodeStatus::Pending),
                node("b", NodeStatus::Pending),
            ],
            vec![edge("a", "b"), edge("b", "a")],
        );
        let err = topo_order(&cyclic).unwrap_err();
        assert!(err.contains('a') && err.contains('b'), "{err}");

        let unknown = workflow(
            vec![node("a", NodeStatus::Pending)],
            vec![edge("a", "ghost")],
        );
        assert!(topo_order(&unknown).unwrap_err().contains("ghost"));

        let duplicate = workflow(
            vec![
                node("a", NodeStatus::Pending),
                node("a", NodeStatus::Pending),
            ],
            vec![],
        );
        assert!(topo_order(&duplicate).unwrap_err().contains("duplicate"));
    }

    #[test]
    fn apply_event_walks_the_legal_transitions() {
        let mut wf = workflow(vec![node("a", NodeStatus::Pending)], vec![]);
        apply_event(&mut wf, "a", NodeStatus::Running, Some("started".into())).unwrap();
        assert_eq!(wf.nodes[0].status, NodeStatus::Running);
        assert_eq!(wf.nodes[0].summary, "started");

        // A None summary leaves the previous one alone.
        apply_event(&mut wf, "a", NodeStatus::Waiting, None).unwrap();
        assert_eq!(wf.nodes[0].summary, "started");
        apply_event(&mut wf, "a", NodeStatus::Running, None).unwrap();
        apply_event(&mut wf, "a", NodeStatus::Paused, Some("held".into())).unwrap();
        assert_eq!(wf.nodes[0].summary, "held");
        apply_event(&mut wf, "a", NodeStatus::Running, None).unwrap();
        apply_event(&mut wf, "a", NodeStatus::Completed, Some("done".into())).unwrap();
        assert_eq!(wf.nodes[0].status, NodeStatus::Completed);
        assert_eq!(wf.nodes[0].summary, "done");
    }

    #[test]
    fn apply_event_rejects_illegal_transitions() {
        let illegal = [
            (NodeStatus::Pending, NodeStatus::Pending),
            (NodeStatus::Pending, NodeStatus::Completed),
            (NodeStatus::Pending, NodeStatus::Waiting),
            (NodeStatus::Pending, NodeStatus::Paused),
            (NodeStatus::Running, NodeStatus::Running),
            (NodeStatus::Running, NodeStatus::Pending),
            (NodeStatus::Waiting, NodeStatus::Completed),
            (NodeStatus::Waiting, NodeStatus::Paused),
            (NodeStatus::Paused, NodeStatus::Completed),
            (NodeStatus::Paused, NodeStatus::Waiting),
            (NodeStatus::Completed, NodeStatus::Running),
            (NodeStatus::Completed, NodeStatus::Completed),
        ];
        for (from, to) in illegal {
            let mut wf = workflow(vec![node("a", from)], vec![]);
            let err = apply_event(&mut wf, "a", to, Some("nope".into())).unwrap_err();
            assert!(
                err.contains(&from.to_string()) && err.contains(&to.to_string()),
                "{err}"
            );
            assert_eq!(wf.nodes[0].status, from, "rejected event changed status");
            assert_eq!(wf.nodes[0].summary, "", "rejected event changed summary");
        }
        let mut wf = workflow(vec![node("a", NodeStatus::Pending)], vec![]);
        assert!(
            apply_event(&mut wf, "ghost", NodeStatus::Running, None)
                .unwrap_err()
                .contains("ghost")
        );
    }

    #[test]
    fn bus_log_drops_oldest_past_max() {
        let mut log = BusLog::new(2);
        assert!(log.is_empty());
        log.push(msg("m1", "a", "b"));
        log.push(msg("m2", "b", "c"));
        assert_eq!(log.len(), 2);
        log.push(msg("m3", "c", "d"));
        let ids: Vec<&str> = log.messages.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["m2", "m3"]);

        let mut zero = BusLog::new(0);
        zero.push(msg("m1", "a", "b"));
        assert!(zero.is_empty());
    }

    #[test]
    fn bus_log_for_node_matches_from_or_to() {
        let mut log = BusLog::new(10);
        log.push(msg("m1", "a", "b"));
        log.push(msg("m2", "b", "c"));
        log.push(msg("m3", "c", "a"));
        log.push(msg("m4", "x", "y"));
        let ids: Vec<String> = log.for_node("b").into_iter().map(|m| m.id).collect();
        assert_eq!(ids, vec!["m1", "m2"]);
        assert_eq!(
            log.for_node("a")
                .into_iter()
                .map(|m| m.id)
                .collect::<Vec<_>>(),
            vec!["m1".to_string(), "m3".to_string()]
        );
        assert!(log.for_node("nobody").is_empty());
    }

    #[test]
    fn saves_and_loads_workflows_atomically() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("nested/workflows.json");
        let saved = vec![
            diamond(),
            workflow(vec![node("x", NodeStatus::Pending)], vec![]),
        ];

        save_workflows(&path, &saved).unwrap();
        assert!(
            !path.with_file_name("workflows.json.tmp").exists(),
            "temp file renamed over the target"
        );
        assert_eq!(load_workflows(&path).unwrap(), saved);

        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"projectPath\""), "camelCase: {text}");
        assert!(text.contains("\"requireApproval\""), "camelCase: {text}");
        assert!(load_workflows(&tmp.path().join("missing.json")).unwrap().is_empty());
    }

    #[test]
    fn serializes_like_the_protocol() {
        let mut n = node("n1", NodeStatus::Pending);
        n.mode = NodeMode::ReadOnly;
        n.require_approval = true;
        let json = serde_json::to_string(&n).unwrap();
        assert!(json.contains("\"accountId\":\"default\""), "{json}");
        assert!(json.contains("\"mode\":\"read-only\""), "{json}");
        assert!(json.contains("\"requireApproval\":true"), "{json}");
        assert!(json.contains("\"status\":\"pending\""), "{json}");

        // A bus message without meta, as in the TypeScript `meta?: string`.
        let parsed: BusMessage = serde_json::from_str(
            r#"{"id":"m1","from":"a","to":"b","ts":"2026-12-20T20:41:02Z","kind":"handoff","content":"go"}"#,
        )
        .unwrap();
        assert_eq!(parsed.meta, None);
        assert!(!serde_json::to_string(&parsed).unwrap().contains("meta"));
        assert_eq!(parsed.kind, BusKind::Handoff);
    }

    #[test]
    fn stop_fail_and_reject_transitions() {
        let mut w = workflow(vec![node("a", NodeStatus::Pending)], vec![]);
        for (from, to, ok) in [
            (NodeStatus::Running, NodeStatus::Failed, true),
            (NodeStatus::Running, NodeStatus::Stopped, true),
            (NodeStatus::Waiting, NodeStatus::Stopped, true),
            (NodeStatus::Waiting, NodeStatus::Rejected, true),
            (NodeStatus::Paused, NodeStatus::Stopped, true),
            (NodeStatus::Pending, NodeStatus::Stopped, false),
            (NodeStatus::Completed, NodeStatus::Failed, false),
            (NodeStatus::Failed, NodeStatus::Running, false),
            (NodeStatus::Running, NodeStatus::Rejected, false),
        ] {
            w.nodes[0].status = from;
            assert_eq!(apply_event(&mut w, "a", to, None).is_ok(), ok, "{from} -> {to}");
        }
        let json = serde_json::to_string(&node("a", NodeStatus::Rejected)).unwrap();
        assert!(json.contains(r#""status":"rejected""#) && json.contains(r#""task":"""#));
        let old = r#"{"id":"a","role":"r","agent":"claude","accountId":"x","mode":"full","requireApproval":false,"status":"pending","summary":""}"#;
        assert_eq!(serde_json::from_str::<WorkflowNode>(old).unwrap().task, "");
    }
}
