//! The brake for agents that ask Desk itself before each step, over the Agent Client Protocol: OpenCode and Mistral Vibe.
//!
//! They have no hook with a reason in it: a refusal reaches them as a bare no. So nothing here points to the Trash; what
//! would be deleted outside the project is shown to the person instead.

use super::rules::GUARDED;
use super::target::Place;
use super::{Hit, Kind, Stop};
use serde_json::{Value, json};

/// Parts of Vibe itself, before the dot in the names of its tools.
const PARTS_OF_VIBE: [&str; 6] = ["vibe", "self", "agents", "process", "file_system", "todo"];

/// What an agent wants to do. `step` is everything it told about the step, `input` what its tool is called with.
pub fn check(step: &Value, input: &Value, mut place: Place) -> Option<Stop> {
    place.trash = None;
    if let Some(folder) = ["workdir", "cwd"].iter().find_map(|k| input[*k].as_str()).and_then(|f| place.path(f, Some(&place.cwd))) {
        place.cwd = folder;
    }
    // What it says of itself does not choose the check: a tool of a server may have a "command" too.
    let stop = command(step, input, &place).or_else(|| file(step, input, &place)).or_else(|| tool(step, input, &place));
    match stop {
        // The way out that the text tells would not reach the agent.
        Some(Stop::Refuse(why)) if why != GUARDED => Some(Stop::Ask(vec![unread(Kind::Delete, text(input).unwrap_or_default())])),
        stop => stop,
    }
}

/// The command, or what is typed into a program that runs already.
fn text(input: &Value) -> Option<&str> {
    input["command"].as_str().or_else(|| input["text"].as_str().filter(|_| input["processId"].is_string()))
}

fn command(step: &Value, input: &Value, place: &Place) -> Option<Stop> {
    let cannot = |what: &str| Some(Stop::Ask(vec![unread(Kind::Send, what)]));
    let Some(text) = text(input) else {
        // Keys such as Ctrl+C send nothing; anything else nobody can read is for the person.
        return if step["kind"] != "execute" || input["control"].is_array() { None } else { cannot(step["title"].as_str().unwrap_or_default()) };
    };
    let mut set = String::new();
    for (name, value) in input["env"].as_object().into_iter().flatten() {
        // Another name would be read as a part of the command here, and as nothing by the shell.
        let plain = name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
        let Some(value) = value.as_str().filter(|_| plain) else { return cannot(text) };
        set += &format!("export {name}={}\n", crate::tmux::shell_quote(value));
    }
    let command = json!({ "command": set + text });
    // On Windows nobody says which shell it will be.
    super::check("Bash", &command, place).or_else(|| if cfg!(windows) { super::check("PowerShell", &command, place) } else { None })
}

fn file(step: &Value, input: &Value, place: &Place) -> Option<Stop> {
    if step["kind"] != "edit" {
        return None;
    }
    let of_step = step["locations"].as_array().into_iter().flatten().chain(step["content"].as_array().into_iter().flatten()).filter_map(|l| l["path"].as_str());
    let of_input = ["file_path", "filePath", "filepath", "path"].iter().filter_map(|k| input[*k].as_str());
    of_input.chain(of_step).find_map(|path| super::check("Write", &json!({ "file_path": path }), place))
}

/// A tool of a server. Vibe tells its name; OpenCode 2 puts it in `name`, and OpenCode 1 in `title` (except for its own file steps).
fn tool(step: &Value, input: &Value, place: &Place) -> Option<Stop> {
    fn plain(s: Option<&str>) -> Option<&str> {
        s.filter(|n| !n.is_empty() && !n.contains(char::is_whitespace))
    }
    let not_builtin = !matches!(step["kind"].as_str(), Some("execute" | "edit" | "read" | "search" | "think" | "fetch"));
    let name = plain(step["_meta"]["tool_name"].as_str())
        .or_else(|| plain(step["name"].as_str()).filter(|_| not_builtin))
        .or_else(|| plain(step["title"].as_str()).filter(|_| not_builtin))?;
    // Tools of Desk ask by themselves.
    if name.strip_prefix("desk").and_then(|rest| rest.strip_prefix(['_', '.'])).is_some_and(crate::mcp::is_own_tool) {
        return None;
    }
    let (server, tool) = name.split_once('.').or_else(|| name.split_once('_'))?;
    if name.contains('.') && PARTS_OF_VIBE.contains(&server) {
        return None;
    }
    // Where the name of the server ends nobody tells, so "desk" is not taken for Desk here.
    super::check(&format!("mcp__{}__{tool}", if server == "desk" { "desk-" } else { server }), input, place)
}

fn unread(kind: Kind, command: &str) -> Hit {
    let line = command.split_whitespace().collect::<Vec<_>>().join(" ");
    let target = if line.chars().count() > 200 { line.chars().take(200).chain("…".chars()).collect() } else { line };
    Hit { kind, what: tr!("Polecenie, którego Desk nie umie sprawdzić", "A command Desk cannot check").into(), target, named: Vec::new(), rule_id: None, rule_name: None }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::brake::target::test_place;

    fn asked(step: Value, input: Value) -> Option<(Kind, String)> {
        let (_dir, place) = test_place();
        match check(&step, &input, place) {
            Some(Stop::Ask(hits)) => Some((hits[0].kind, hits[0].target.clone())),
            Some(Stop::Refuse(why)) => panic!("{why}"),
            None => None,
        }
    }

    #[test]
    fn a_command_is_read_wherever_the_agent_puts_it() {
        let run = json!({ "kind": "execute", "title": "x" });
        assert_eq!(asked(run.clone(), json!({ "command": "ls && pnpm test" })), None);
        assert_eq!(asked(run.clone(), json!({ "command": "git push origin v1.0" })).unwrap().0, Kind::Publish);
        // OpenCode asks about a folder first, with the command in it.
        assert_eq!(asked(json!({ "kind": "other", "title": "external_directory" }), json!({ "command": "git push origin v1.0" })).unwrap().0, Kind::Publish);
        // Vibe types into a running program, with the text as its words.
        assert_eq!(asked(run.clone(), json!({ "processId": "p", "text": "npm publish\n" })).unwrap().0, Kind::Publish);
        assert_eq!(asked(run.clone(), json!({ "processId": "p", "text": "y\n" })), None);
        assert_eq!(asked(run.clone(), json!({ "processId": "p", "control": ["ctrl_c"] })), None);
        assert_eq!(asked(run.clone(), json!({ "processId": "p", "bytesBase64": "eA==" })).unwrap(), (Kind::Send, "x".into()));
        assert_eq!(asked(run.clone(), json!({})).unwrap().0, Kind::Send, "nobody knows what it runs");
        // The environment the agent gives with it counts.
        assert_eq!(asked(run.clone(), json!({ "command": "gh issue create --title x", "env": { "GH_REPO": "other/app" } })).unwrap().1, "other/app issue");
        for env in [json!({ "A=1 #": "x" }), json!({ "A": 7 }), json!({ "": "x" })] {
            assert_eq!(asked(run.clone(), json!({ "command": "ls", "env": env })).unwrap().0, Kind::Send, "{env}");
        }
    }

    #[test]
    fn deleting_outside_the_project_asks_because_the_agent_would_not_hear_of_the_trash() {
        let run = json!({ "kind": "execute" });
        let (kind, target) = asked(run.clone(), json!({ "command": "rm -rf ~/Documents/photos" })).unwrap();
        assert!(kind == Kind::Delete && target.ends_with("Documents/photos"));
        assert_eq!(asked(run.clone(), json!({ "command": "rm -rf \"$DIR\"" })), Some((Kind::Delete, "rm -rf \"$DIR\"".into())));
        assert_eq!(asked(run.clone(), json!({ "command": "rm -rf src/old" })), None);
        for folder in ["cwd", "workdir"] {
            assert_eq!(asked(run.clone(), json!({ "command": "rm -rf photos", folder: "/elsewhere" })).unwrap().1, "/elsewhere/photos");
        }
        // OpenCode 2.x sends the session `cwd` on `tool_call` before `workdir` arrives on `tool_call_update`: `workdir` wins.
        assert_eq!(
            asked(run, json!({ "command": "rm -rf photos", "cwd": ".", "workdir": "/elsewhere" })).unwrap().1,
            "/elsewhere/photos"
        );
    }

    #[test]
    fn tools_of_servers_go_by_their_names_and_the_agents_own_do_not() {
        let tool = |name: &str| asked(json!({ "kind": "other", "title": name }), json!({ "id": 7 })).map(|(kind, _)| kind);
        assert_eq!(tool("crm_delete_task"), Some(Kind::Delete));
        assert_eq!(tool("desk-shared-mail_send_message"), Some(Kind::Publish));
        assert_eq!(asked(json!({ "kind": "other", "title": "Deleting", "_meta": { "tool_name": "crm.delete_task" } }), json!({})).unwrap().0, Kind::Delete);
        // OpenCode 2.x puts the raw tool identifier in `name` even when `title` is prefixed for display.
        assert_eq!(asked(json!({ "kind": "other", "name": "desk-shared-crm_delete_task", "title": "Child: desk-shared-crm_delete_task" }), json!({})).unwrap().0, Kind::Delete);
        for name in ["desk_send_task", "desk.send_task", "agents.send_message", "self.sleep", "todowrite", "external_directory", "crm_list_tasks", "Delete old files", "webfetch"] {
            assert_eq!(tool(name), None, "{name}");
        }
        // Servers with a name that only begins like something of the agent or of Desk.
        for name in ["desk_extra_delete", "desk_delete_all", "agents_delete_task", "self_hosted_delete_file", "deskdelete_x_delete"] {
            assert_eq!(tool(name), Some(Kind::Delete), "{name}");
        }
        // A command among the words of a tool does not hide the tool, and a file is no tool.
        assert_eq!(asked(json!({ "kind": "other", "title": "crm_delete_task" }), json!({ "command": "ls" })).unwrap().0, Kind::Delete);
        for kind in ["read", "edit"] {
            assert_eq!(asked(json!({ "kind": kind, "title": "send_email.py" }), json!({ "path": "send_email.py" })), None);
        }
    }

    #[test]
    fn the_files_of_the_brake_stay_closed() {
        let (_dir, mut place) = test_place();
        let own = place.home.join("desk2-runtime");
        std::fs::create_dir_all(own.join("brake")).unwrap();
        place.guarded = vec![own.clone()];
        let file = own.join("brake/on").display().to_string();
        for (step, input) in [
            (json!({ "kind": "execute" }), json!({ "command": format!("rm '{file}'") })),
            (json!({ "kind": "edit" }), json!({ "filePath": file })),
            (json!({ "kind": "edit", "locations": [{ "path": file }] }), json!({})),
            (json!({ "kind": "edit", "content": [{ "type": "diff", "path": file }] }), json!({})),
        ] {
            assert!(matches!(check(&step, &input, place.clone()), Some(Stop::Refuse(_))), "{step}");
        }
        assert_eq!(check(&json!({ "kind": "edit" }), &json!({ "path": "src/a.rs" }), place), None);
    }
}
