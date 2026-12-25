//! The brake for agents that ask Desk itself before each step, over the Agent Client Protocol: OpenCode and Mistral Vibe.
//!
//! They have no hook with a reason in it: a refusal reaches them as a bare no. So nothing here points to the Trash; what
//! would be deleted outside the project is shown to the person instead.

use super::rules::GUARDED;
use super::target::Place;
use super::{Hit, Kind, Stop};
use serde_json::{Value, json};

/// Parts of the agents themselves whose tools are named like those of a server. Desk's own tools ask by themselves.
const OWN: [&str; 7] = ["desk", "vibe", "self", "agents", "process", "file_system", "todo"];

/// What an agent wants to do. `step` is everything it told about the step, `input` what its tool is called with.
pub fn check(step: &Value, input: &Value, mut place: Place) -> Option<Stop> {
    place.trash = None;
    if let Some(folder) = ["cwd", "workdir"].iter().find_map(|k| input[*k].as_str()).and_then(|f| place.path(f, Some(&place.cwd))) {
        place.cwd = folder;
    }
    let kind = step["kind"].as_str().unwrap_or_default();
    let typed = if input["processId"].is_string() { input["text"].as_str() } else { None };
    let stop = if let Some(text) = input["command"].as_str().or(typed) {
        let set: String = input["env"].as_object().into_iter().flatten().map(|(name, value)| format!("export {name}={}\n", crate::tmux::shell_quote(value.as_str().unwrap_or_default()))).collect();
        let command = json!({ "command": set + text });
        // On Windows nobody says which shell it will be.
        super::check("Bash", &command, &place).or_else(|| if cfg!(windows) { super::check("PowerShell", &command, &place) } else { None })
    } else if kind == "execute" {
        // Keys such as Ctrl+C send nothing; anything else nobody can read is for the person.
        if input["control"].is_array() { None } else { Some(Stop::Ask(vec![unread(Kind::Send, step["title"].as_str().unwrap_or_default())])) }
    } else if kind == "edit" {
        let of_step = step["locations"].as_array().into_iter().flatten().chain(step["content"].as_array().into_iter().flatten()).filter_map(|l| l["path"].as_str());
        let of_input = ["file_path", "filePath", "filepath", "path"].iter().filter_map(|k| input[*k].as_str());
        of_input.chain(of_step).find_map(|path| super::check("Write", &json!({ "file_path": path }), &place))
    } else if matches!(kind, "read" | "search" | "think" | "fetch") {
        None
    } else {
        let name = step["_meta"]["tool_name"].as_str().or(step["title"].as_str()).filter(|n| !n.contains(char::is_whitespace)).unwrap_or_default();
        let (server, tool) = name.split_once('.').or_else(|| name.split_once('_'))?;
        if OWN.contains(&server) { None } else { super::check(&format!("mcp__{server}__{tool}"), input, &place) }
    };
    match stop {
        // The way out that the text tells would not reach the agent.
        Some(Stop::Refuse(why)) if why != GUARDED => Some(Stop::Ask(vec![unread(Kind::Delete, input["command"].as_str().or(typed).unwrap_or_default())])),
        stop => stop,
    }
}

fn unread(kind: Kind, command: &str) -> Hit {
    let line = command.split_whitespace().collect::<Vec<_>>().join(" ");
    let target = if line.chars().count() > 200 { line.chars().take(200).chain("…".chars()).collect() } else { line };
    Hit { kind, what: tr!("Polecenie, którego Desk nie umie sprawdzić", "A command Desk cannot check").into(), target, named: Vec::new() }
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
        assert_eq!(asked(run, json!({ "command": "gh issue create --title x", "env": { "GH_REPO": "other/app" } })).unwrap().1, "other/app issue");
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
    }

    #[test]
    fn tools_of_servers_go_by_their_names_and_the_agents_own_do_not() {
        let tool = |name: &str| asked(json!({ "kind": "other", "title": name }), json!({ "id": 7 })).map(|(kind, _)| kind);
        assert_eq!(tool("crm_delete_task"), Some(Kind::Delete));
        assert_eq!(tool("desk-shared-mail_send_message"), Some(Kind::Publish));
        assert_eq!(asked(json!({ "kind": "other", "title": "Deleting", "_meta": { "tool_name": "crm.delete_task" } }), json!({})).unwrap().0, Kind::Delete);
        for name in ["desk_send_task", "agents.send_message", "self.sleep", "todowrite", "external_directory", "crm_list_tasks", "Delete old files", "webfetch"] {
            assert_eq!(tool(name), None, "{name}");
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
