//! Safe bridge from the local guardian to Desk's existing `McpEngine`.
//!
//! Read tools execute under the `"guardian"` caller key; write tools are
//! disabled unless `allow_propose_writes` is enabled and still pass
//! `mcp::check_hard_limits`, lock checks, per-agent daily limits, and owner
//! approval on desktop or a paired phone.

use super::schema::McpToolRoute;
use crate::mcp::{self, McpEngine};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq)]
pub enum BridgeOutcome {
    Executed { tool: String, result: Value },
    NoAction,
    NeedsClarification,
    Blocked(String),
}

pub fn dispatch_route(
    engine: &McpEngine,
    expected_generation: Option<u64>,
    route: &McpToolRoute,
    default_project_path: &str,
    allow_writes: bool,
) -> BridgeOutcome {
    if route.needs_clarification {
        return BridgeOutcome::NeedsClarification;
    }
    if route.tool == "none" {
        return BridgeOutcome::NoAction;
    }
    if let Err(err) = mcp::check_hard_limits(&route.tool, &route.args) {
        return BridgeOutcome::Blocked(err);
    }
    if mcp::WRITE_TOOLS.contains(&route.tool.as_str()) && !allow_writes {
        return BridgeOutcome::Blocked(
            "propozycje akcji zapisu dla strażnika są wyłączone w Opcjach".into(),
        );
    }
    match engine.call_tool_for_guardian(
        expected_generation,
        &route.tool,
        &route.args,
        default_project_path,
        allow_writes,
    ) {
        Ok(result) => BridgeOutcome::Executed {
            tool: route.tool.clone(),
            result,
        },
        Err(err) => BridgeOutcome::Blocked(err),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::accounts::AccountUsage;
    use crate::automations::{Bot, BotSpec};
    use crate::discovery::Project;
    use crate::mcp::{BotPatch, McpHost, OpenSessionRequest, PendingApproval, WorkflowSummary};
    use crate::remote::RemoteSession;
    use crate::review::PrCheck;
    use serde_json::json;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex, mpsc};
    use std::time::Duration;

    #[derive(Default)]
    struct FakeHost {
        locked: AtomicBool,
        notifications: AtomicUsize,
        approvals: Mutex<Option<mpsc::Sender<Vec<PendingApproval>>>>,
    }

    impl McpHost for FakeHost {
        fn list_projects(&self) -> Vec<Project> {
            vec![Project {
                path: "/workspace/demo-app".into(),
                name: "demo-app".into(),
                last_active_ms: 0,
                is_git: true,
                worktree_of: None,
                claude_sessions: 1,
            }]
        }
        fn list_sessions(&self) -> Vec<RemoteSession> {
            Vec::new()
        }
        fn list_bots(&self) -> Vec<Bot> {
            Vec::new()
        }
        fn list_workflows(&self) -> Vec<WorkflowSummary> {
            Vec::new()
        }
        fn account_limits(&self, _agents: &[String]) -> Vec<AccountUsage> {
            Vec::new()
        }
        fn ci_status(&self, _project_path: &str, _pr: Option<u64>) -> Result<Vec<PrCheck>, String> {
            Ok(Vec::new())
        }
        fn is_locked(&self) -> bool {
            self.locked.load(Ordering::Relaxed)
        }
        fn is_known_project(&self, project_path: &str) -> bool {
            project_path == "/workspace/demo-app"
        }
        fn is_agent_installed(&self, agent: &str) -> bool {
            agent == "claude"
        }
        fn create_bot(&self, _spec: BotSpec) -> Result<Bot, String> {
            Err("not expected".into())
        }
        fn update_bot(&self, _id: &str, _patch: BotPatch) -> Result<Bot, String> {
            Err("not expected".into())
        }
        fn run_workflow(&self, _id: &str) -> Result<(), String> {
            Ok(())
        }
        fn open_session(&self, _req: OpenSessionRequest) -> Result<String, String> {
            Ok("demo-claude-1".into())
        }
        fn create_worktree(&self, _p: &str, _g: &str, _n: &str) -> Result<PathBuf, String> {
            Ok(PathBuf::from("/workspace/demo-app-worktrees/mcp/feat"))
        }
        fn notify_owner(&self, _a: &str, _s: &str, _t: &str, _b: &str) -> Result<(), String> {
            self.notifications.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }
        fn on_approvals_changed(&self, pending: Vec<PendingApproval>) {
            if !pending.is_empty()
                && let Some(tx) = self.approvals.lock().unwrap().as_ref()
            {
                let _ = tx.send(pending);
            }
        }
    }

    #[test]
    fn read_tools_execute_while_writes_and_forbidden_keys_are_blocked() {
        let tmp = tempfile::tempdir().unwrap();
        let host = Arc::new(FakeHost::default());
        let engine = McpEngine::with_timeout(
            tmp.path().to_path_buf(),
            host.clone(),
            true,
            10,
            Duration::from_millis(50),
        );

        engine.set_guardian_access(true, false);
        let read = dispatch_route(
            &engine,
            engine.guardian_generation(),
            &McpToolRoute {
                tool: "list_projects".into(),
                args: json!({}),
                needs_clarification: false,
            },
            "",
            false,
        );
        assert!(matches!(read, BridgeOutcome::Executed { tool, .. } if tool == "list_projects"));

        let write_disabled = dispatch_route(
            &engine,
            engine.guardian_generation(),
            &McpToolRoute {
                tool: "notify_owner".into(),
                args: json!({"title": "Alert", "body": "Test"}),
                needs_clarification: false,
            },
            "",
            false,
        );
        assert!(matches!(write_disabled, BridgeOutcome::Blocked(_)));

        let forbidden = dispatch_route(
            &engine,
            engine.guardian_generation(),
            &McpToolRoute {
                tool: "open_session".into(),
                args: json!({"projectPath": "/workspace/demo-app", "yolo": true}),
                needs_clarification: false,
            },
            "",
            true,
        );
        assert!(matches!(forbidden, BridgeOutcome::Blocked(_)));

        // Even with allow_writes=true, locked Desk blocks write proposals immediately.
        engine.set_guardian_access(true, true);
        host.locked.store(true, Ordering::Relaxed);
        let locked_write = dispatch_route(
            &engine,
            engine.guardian_generation(),
            &McpToolRoute {
                tool: "notify_owner".into(),
                args: json!({"title": "Alert", "body": "Test"}),
                needs_clarification: false,
            },
            "",
            true,
        );
        assert!(matches!(locked_write, BridgeOutcome::Blocked(_)));

        let clarify = dispatch_route(
            &engine,
            engine.guardian_generation(),
            &McpToolRoute {
                tool: "none".into(),
                args: json!({}),
                needs_clarification: true,
            },
            "",
            false,
        );
        assert_eq!(clarify, BridgeOutcome::NeedsClarification);

        let none = dispatch_route(
            &engine,
            engine.guardian_generation(),
            &McpToolRoute {
                tool: "none".into(),
                args: json!({}),
                needs_clarification: false,
            },
            "",
            false,
        );
        assert_eq!(none, BridgeOutcome::NoAction);
    }

    #[test]
    fn guardian_cannot_bypass_disabled_mcp_or_its_own_revocation() {
        let tmp = tempfile::tempdir().unwrap();
        let host = Arc::new(FakeHost::default());
        let engine =
            McpEngine::with_timeout(tmp.path().into(), host, false, 10, Duration::from_secs(2));
        let route = McpToolRoute {
            tool: "list_projects".into(),
            args: json!({}),
            needs_clarification: false,
        };
        engine.set_guardian_access(true, false);
        assert!(matches!(
            dispatch_route(&engine, engine.guardian_generation(), &route, "", false),
            BridgeOutcome::Blocked(_)
        ));
        engine.set_config(true, 10);
        assert!(matches!(
            dispatch_route(&engine, engine.guardian_generation(), &route, "", false),
            BridgeOutcome::Executed { .. }
        ));
        let old_generation = engine.guardian_generation();
        engine.set_guardian_access(false, false);
        engine.set_guardian_access(true, false);
        assert!(matches!(
            dispatch_route(&engine, old_generation, &route, "", false),
            BridgeOutcome::Blocked(_)
        ));
        engine.set_guardian_access(false, false);
        assert!(matches!(
            dispatch_route(&engine, engine.guardian_generation(), &route, "", false),
            BridgeOutcome::Blocked(_)
        ));
    }

    #[test]
    fn writes_wait_for_human_consent_and_revocation_cancels_stale_approval() {
        let tmp = tempfile::tempdir().unwrap();
        let host = Arc::new(FakeHost::default());
        let (tx, rx) = mpsc::channel();
        *host.approvals.lock().unwrap() = Some(tx);
        let engine = McpEngine::with_timeout(
            tmp.path().into(),
            host.clone(),
            true,
            10,
            Duration::from_secs(2),
        );
        let route = McpToolRoute {
            tool: "notify_owner".into(),
            args: json!({"title": "Alert", "body": "Test"}),
            needs_clarification: false,
        };
        engine.set_guardian_access(true, true);
        let run = |engine: Arc<McpEngine>, route: McpToolRoute| {
            std::thread::spawn(move || {
                dispatch_route(&engine, engine.guardian_generation(), &route, "", true)
            })
        };
        let first = run(engine.clone(), route.clone());
        let pending = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!(host.notifications.load(Ordering::SeqCst), 0);
        engine.set_guardian_access(false, false);
        engine.set_guardian_access(true, true);
        assert!(
            engine
                .answer_approval(&pending[0].id, true, "desktop")
                .is_err()
        );
        assert!(matches!(first.join().unwrap(), BridgeOutcome::Blocked(_)));
        assert_eq!(host.notifications.load(Ordering::SeqCst), 0);

        let second = run(engine.clone(), route);
        let pending = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!(host.notifications.load(Ordering::SeqCst), 0);
        engine
            .answer_approval(&pending[0].id, true, "desktop")
            .unwrap();
        assert!(matches!(
            second.join().unwrap(),
            BridgeOutcome::Executed { .. }
        ));
        assert_eq!(host.notifications.load(Ordering::SeqCst), 1);
    }
}
