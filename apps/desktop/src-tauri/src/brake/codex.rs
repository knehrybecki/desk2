//! The brake for Codex (`codex app-server`), which asks Desk before commands, file changes and MCP tool calls.
//!
//! Like OpenCode and Mistral Vibe, Codex v2 approval responses carry no refusal reason text (only `accept`/`decline`),
//! so nothing here points to the Trash; what would be deleted outside the project is shown to the person instead, while
//! Desk's own guarded brake files are always refused at once.

use super::rules::GUARDED;
use super::target::{Folder, Place};
use super::{Hit, Kind, Stop};
use serde_json::{Value, json};

/// Checks a Codex approval request before Desk auto-approves or asks the person.
/// `method` is the JSON-RPC server request method, `params` its params, `item` the matching `item/started`
/// payload (if any), and `mcp_tool` the canonical `mcp__<server>__<tool>` name for MCP elicitations.
pub fn check(
    method: &str,
    params: &Value,
    item: Option<&Value>,
    mcp_tool: &str,
    mut place: Place,
) -> Option<Stop> {
    place.trash = None;
    let req_cwd = params["cwd"]
        .as_str()
        .or_else(|| item.and_then(|i| i["cwd"].as_str()))
        .filter(|s| !s.is_empty());
    if let Some(folder) = req_cwd.and_then(|f| place.path(f, Some(&place.cwd))) {
        place.cwd = folder;
    }
    let stop = match method {
        "item/commandExecution/requestApproval" | "execCommandApproval" => {
            command(params, item, &place)
        }
        "item/fileChange/requestApproval" | "applyPatchApproval" => {
            file_change(params, item, &place)
        }
        "mcpServer/elicitation/request" => mcp(params, mcp_tool, &place),
        _ => None,
    };
    match stop {
        // The way out that the text tells would not reach Codex.
        Some(Stop::Refuse(why)) if why != GUARDED => {
            let raw = command_text(params, item).unwrap_or_default();
            Some(Stop::Ask(vec![unread(Kind::Delete, &raw)]))
        }
        stop => stop,
    }
}

fn command_text(params: &Value, item: Option<&Value>) -> Option<String> {
    fn read(v: &Value) -> Option<String> {
        match v {
            Value::String(s) if !s.trim().is_empty() => Some(s.clone()),
            Value::Array(arr) if !arr.is_empty() => {
                let mut parts = Vec::with_capacity(arr.len());
                for elem in arr {
                    parts.push(crate::tmux::shell_quote(elem.as_str()?));
                }
                Some(parts.join(" "))
            }
            _ => None,
        }
    }
    read(&params["command"]).or_else(|| item.and_then(|i| read(&i["command"])))
}

fn command(params: &Value, item: Option<&Value>, place: &Place) -> Option<Stop> {
    let Some(text) = command_text(params, item) else {
        let target = params["networkApprovalContext"]["host"]
            .as_str()
            .or_else(|| params["reason"].as_str())
            .unwrap_or_default();
        return Some(Stop::Ask(vec![unread(Kind::Send, target)]));
    };
    let cmd = json!({ "command": text });
    super::check("Bash", &cmd, place)
        .or_else(|| if cfg!(windows) { super::check("PowerShell", &cmd, place) } else { None })
}

fn collect_changes(value: &Value, out: &mut Vec<(String, Option<String>, bool)>) {
    match value {
        Value::Array(list) => {
            for entry in list {
                let Some(path) = entry["path"].as_str().filter(|s| !s.is_empty()) else {
                    continue;
                };
                let kind = entry["kind"]["type"]
                    .as_str()
                    .or_else(|| entry["kind"].as_str())
                    .or_else(|| entry["type"].as_str());
                let move_path = entry["kind"]["move_path"]
                    .as_str()
                    .or_else(|| entry["move_path"].as_str())
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
                out.push((path.to_owned(), move_path, kind == Some("delete")));
            }
        }
        Value::Object(map) => {
            for (path, entry) in map {
                if path.is_empty() {
                    continue;
                }
                let kind = entry["kind"]["type"]
                    .as_str()
                    .or_else(|| entry["type"].as_str())
                    .or_else(|| entry["kind"].as_str());
                let move_path = entry["kind"]["move_path"]
                    .as_str()
                    .or_else(|| entry["move_path"].as_str())
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
                out.push((path.clone(), move_path, kind == Some("delete")));
            }
        }
        _ => {}
    }
}

fn file_change(params: &Value, item: Option<&Value>, place: &Place) -> Option<Stop> {
    let mut entries = Vec::new();
    collect_changes(&params["fileChanges"], &mut entries);
    collect_changes(&params["changes"], &mut entries);
    if let Some(item) = item {
        collect_changes(&item["changes"], &mut entries);
    }
    collect_changes(&params["item"]["changes"], &mut entries);
    let grant_root = params["grantRoot"].as_str().filter(|s| !s.is_empty());
    if entries.is_empty() && grant_root.is_none() {
        let target = params["reason"].as_str().unwrap_or_default();
        return Some(Stop::Ask(vec![unread(Kind::Delete, target)]));
    }
    let mut hits = Vec::new();
    if let Some(root) = grant_root {
        if let Some(path) = place.path(root, Some(&place.cwd))
            && (place.is_guarded(&path) || place.holds_guarded(&path))
        {
            return Some(Stop::Refuse(GUARDED.into()));
        }
        match super::check("Write", &json!({ "file_path": root }), place) {
            Some(Stop::Refuse(why)) => return Some(Stop::Refuse(why)),
            Some(Stop::Ask(more)) => push_unique(&mut hits, more),
            None => {}
        }
    }
    for (path, move_path, is_delete) in entries {
        for target_path in std::iter::once(path.as_str()).chain(move_path.as_deref()) {
            if move_path.is_some()
                && let Some(resolved) = place.path(target_path, Some(&place.cwd))
                && place.holds_guarded(&resolved)
            {
                return Some(Stop::Refuse(GUARDED.into()));
            }
            match super::check("Edit", &json!({ "file_path": target_path }), place) {
                Some(Stop::Refuse(why)) => return Some(Stop::Refuse(why)),
                Some(Stop::Ask(more)) => push_unique(&mut hits, more),
                None => {}
            }
        }
        if is_delete && !matches!(place.folder(&path, Some(&place.cwd)), Folder::Own) {
            let target = place
                .path(&path, Some(&place.cwd))
                .map(|p| p.display().to_string())
                .unwrap_or_else(|| path.clone());
            push_unique(
                &mut hits,
                vec![Hit {
                    kind: Kind::Delete,
                    what: tr!("Trwałe usunięcie z tego komputera", "Delete for good from this computer").into(),
                    target,
                    named: Vec::new(),
                    rule_id: None,
                    rule_name: None,
                }],
            );
        }
    }
    (!hits.is_empty()).then_some(Stop::Ask(hits))
}

fn mcp(params: &Value, mcp_tool: &str, place: &Place) -> Option<Stop> {
    let server = params["serverName"].as_str().unwrap_or_default();
    let tool_name = params["_meta"]["tool_name"].as_str().unwrap_or_default();
    // Tools of Desk (including its browser tool) ask and enforce the brake by themselves.
    if server == "desk" && (tool_name == "browser" || crate::mcp::is_own_tool(tool_name)) {
        return None;
    }
    let normalized;
    let checked_name = if server == "desk" {
        normalized = format!("mcp__desk-__{tool_name}");
        normalized.as_str()
    } else {
        mcp_tool
    };
    super::check(checked_name, &params["_meta"]["tool_params"], place)
}

fn push_unique(hits: &mut Vec<Hit>, more: Vec<Hit>) {
    for hit in more {
        if !hits.contains(&hit) {
            hits.push(hit);
        }
    }
}

fn unread(kind: Kind, command: &str) -> Hit {
    let line = command.split_whitespace().collect::<Vec<_>>().join(" ");
    let target = if line.chars().count() > 200 {
        line.chars().take(200).chain("…".chars()).collect()
    } else {
        line
    };
    Hit {
        kind,
        what: tr!("Polecenie, którego Desk nie umie sprawdzić", "A command Desk cannot check").into(),
        target,
        named: Vec::new(),
        rule_id: None,
        rule_name: None,
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::brake::target::test_place;
    use crate::project_rules::{ProjectRule, RuleKind};

    fn place_with_rules() -> (tempfile::TempDir, Place) {
        let (dir, mut place) = test_place();
        let runtime = place.home.join("desk2-runtime");
        std::fs::create_dir_all(runtime.join("brake")).unwrap();
        place.guarded = vec![runtime];
        place.project_rules = vec![
            ProjectRule {
                id: "r-mig".into(),
                name: "Migracji nikt nie rusza".into(),
                kind: RuleKind::File,
                patterns: vec!["migrations/**".into()],
                exceptions: vec!["!migrations/README.md".into()],
                enabled: true,
                by: "owner".into(),
                created_at_ms: 0,
                hits: 0,
            },
            ProjectRule {
                id: "r-force".into(),
                name: "Nikt nie robi force push".into(),
                kind: RuleKind::Command,
                patterns: vec!["git push --force".into()],
                exceptions: vec![],
                enabled: true,
                by: "owner".into(),
                created_at_ms: 0,
                hits: 0,
            },
        ];
        (dir, place)
    }

    #[test]
    fn command_approvals_allow_safe_and_stop_risky_or_guarded() {
        let (_dir, place) = place_with_rules();
        assert_eq!(
            check("item/commandExecution/requestApproval", &json!({"command": "git status"}), None, "", place.clone()),
            None
        );
        let rm = check("item/commandExecution/requestApproval", &json!({"command": "rm -rf ~/Documents"}), None, "", place.clone());
        match rm {
            Some(Stop::Ask(hits)) => {
                assert_eq!(hits[0].kind, Kind::Delete);
                assert!(hits[0].target.ends_with("Documents"));
            }
            other => panic!("expected Ask(Delete), got {other:?}"),
        }
        // Legacy execCommandApproval passes argv as an array of strings and explicit cwd.
        let legacy = check(
            "execCommandApproval",
            &json!({"command": ["rm", "-rf", "photos"], "cwd": "/elsewhere"}),
            None,
            "",
            place.clone(),
        );
        match legacy {
            Some(Stop::Ask(hits)) => assert_eq!((hits[0].kind, hits[0].target.as_str()), (Kind::Delete, "/elsewhere/photos")),
            other => panic!("expected Ask(Delete), got {other:?}"),
        }
        // Guarded brake files are refused outright without asking.
        let guarded_file = place.guarded[0].join("brake/on").display().to_string();
        assert!(matches!(
            check("item/commandExecution/requestApproval", &json!({"command": format!("rm '{guarded_file}'")}), None, "", place.clone()),
            Some(Stop::Refuse(_))
        ));
        // Missing command fails closed.
        assert!(matches!(
            check("item/commandExecution/requestApproval", &json!({"itemId": "c1"}), None, "", place),
            Some(Stop::Ask(hits)) if hits[0].kind == Kind::Send
        ));
    }

    #[test]
    fn file_change_approvals_enforce_project_rules_guarded_files_and_foreign_deletes() {
        let (_dir, place) = place_with_rules();
        let ok_item = json!({"changes": [{"path": "src/main.rs", "kind": {"type": "update"}}]});
        assert_eq!(
            check("item/fileChange/requestApproval", &json!({"itemId": "f1"}), Some(&ok_item), "", place.clone()),
            None
        );
        let mig_item = json!({"changes": [{"path": "migrations/001.sql", "kind": {"type": "update"}}]});
        match check("item/fileChange/requestApproval", &json!({"itemId": "f2"}), Some(&mig_item), "", place.clone()) {
            Some(Stop::Ask(hits)) => {
                assert_eq!(hits[0].kind, Kind::ProjectRule);
                assert_eq!(hits[0].rule_id.as_deref(), Some("r-mig"));
            }
            other => panic!("expected Ask(ProjectRule), got {other:?}"),
        }
        // Exception is allowed.
        let exc_item = json!({"changes": [{"path": "migrations/README.md", "kind": {"type": "update"}}]});
        assert_eq!(
            check("item/fileChange/requestApproval", &json!({"itemId": "f3"}), Some(&exc_item), "", place.clone()),
            None
        );
        // Guarded brake file is refused immediately even inside applyPatchApproval.
        let guarded_file = place.guarded[0].join("brake/rules/x.json").display().to_string();
        let mut file_changes = serde_json::Map::new();
        file_changes.insert(guarded_file, json!({"type": "update", "unified_diff": ""}));
        assert!(matches!(
            check("applyPatchApproval", &json!({"fileChanges": file_changes}), None, "", place.clone()),
            Some(Stop::Refuse(_))
        ));
        // Deleting a file outside the project asks.
        let foreign_del = json!({"changes": [{"path": "~/Documents/photos/a.jpg", "kind": {"type": "delete"}}]});
        assert!(matches!(
            check("item/fileChange/requestApproval", &json!({"itemId": "f4"}), Some(&foreign_del), "", place),
            Some(Stop::Ask(hits)) if hits[0].kind == Kind::Delete
        ));
    }

    #[test]
    fn mcp_elicitations_check_external_tools_and_skip_desk_own_tools() {
        let (_dir, place) = place_with_rules();
        let req = |server: &str, tool: &str, params: Value| {
            json!({
                "serverName": server,
                "_meta": { "codex_approval_kind": "mcp_tool_call", "tool_name": tool, "tool_params": params }
            })
        };
        assert_eq!(
            check("mcpServer/elicitation/request", &req("crm", "list_tasks", json!({})), None, "mcp__crm__list_tasks", place.clone()),
            None
        );
        assert!(matches!(
            check("mcpServer/elicitation/request", &req("crm", "delete_task", json!({"id": 7})), None, "mcp__crm__delete_task", place.clone()),
            Some(Stop::Ask(hits)) if hits[0].kind == Kind::Delete && hits[0].target.contains("delete_task")
        ));
        assert!(matches!(
            check("mcpServer/elicitation/request", &req("mail", "send_message", json!({"to": "a@b.com"})), None, "mcp__mail__send_message", place.clone()),
            Some(Stop::Ask(hits)) if hits[0].kind == Kind::Publish
        ));
        assert_eq!(
            check("mcpServer/elicitation/request", &req("desk", "browser", json!({"action": "click"})), None, "mcp__desk__browser", place.clone()),
            None
        );
        // Unknown tool on a server named "desk" is not trusted as Desk's own tool.
        assert!(matches!(
            check("mcpServer/elicitation/request", &req("desk", "delete_all", json!({})), None, "mcp__desk__delete_all", place),
            Some(Stop::Ask(hits)) if hits[0].kind == Kind::Delete
        ));
    }
}
