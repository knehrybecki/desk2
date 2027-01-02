use super::*;

fn skill(dir: &Path, text: &str) {
    write_atomic(&dir.join("SKILL.md"), format!("---\nname: {}\ndescription: test\n---\n{text}", dir.file_name().unwrap().to_str().unwrap()).as_bytes()).unwrap();
}

fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let temp = tempfile::tempdir().unwrap();
    let (home, support) = (temp.path().join("home"), temp.path().join("support"));
    skill(&home.join(".claude/skills/one"), "");
    skill(&home.join(".claude/skills/one-more"), "");
    (temp, support, home)
}

fn back(support: &Path, home: &Path) {
    let last = overview(support, home, &[], &AGENTS).unwrap().undo.unwrap();
    undo(support, home, last.id).unwrap();
}

fn same(keys: bool) -> Keep { Keep { on: true, keys, ..Keep::default() } }

fn all() -> Vec<String> { AGENTS.map(String::from).to_vec() }

fn on(support: &Path, home: &Path, id: &str) -> Vec<String> {
    overview(support, home, &[], &AGENTS).unwrap().skills.into_iter().find(|row| row.id == id).unwrap().on
}

#[test]
fn one_click_gives_and_undo_leaves_what_the_person_did_in_the_meantime() {
    let (_t, s, h) = fixture();
    skill(&h.join(".codex/skills/one"), "mine");
    write_atomic(&h.join(".vibe/config.toml"), b"# mine\ndisabled_skills = [\"one\"]\n[tools]\nx = 1\n").unwrap();
    assert!(give(&s, &h, &all(), &[], &Keep::default()).unwrap().rows.iter().all(|row| row.error.is_none()));
    assert_eq!(on(&s, &h, "skill::one"), AGENTS);
    assert_eq!(on(&s, &h, "skill::one-more"), AGENTS);
    // Somebody replaces one link with a skill of their own.
    let theirs = h.join(".vibe/skills/one-more");
    std::fs::remove_file(&theirs).or_else(|_| std::fs::remove_dir_all(&theirs)).unwrap();
    skill(&theirs, "theirs");
    back(&s, &h);
    assert!(std::fs::read_to_string(theirs.join("SKILL.md")).unwrap().ends_with("theirs"));
    assert!(std::fs::read_to_string(h.join(".codex/skills/one/SKILL.md")).unwrap().ends_with("mine"));
    assert!(!h.join(".gemini/config/skills/one").exists() && !h.join(".vibe/skills/one").exists());
    let vibe = std::fs::read_to_string(h.join(".vibe/config.toml")).unwrap();
    assert!(vibe.starts_with("# mine") && vibe.contains("\"one\"") && vibe.contains("x = 1"));
    assert!(h.join(".claude/skills/one/SKILL.md").is_file());
    assert!(!overview(&s, &h, &[], &AGENTS).unwrap().undo.is_some());
}

#[test]
fn turned_off_for_one_agent_means_off_there_and_only_there() {
    let (_t, s, h) = fixture();
    skill(&h.join(".agents/skills/one"), "");
    write_atomic(&h.join(".codex/config.toml"), b"model = \"x\" # mine\n").unwrap();
    for agent in ["codex", "opencode", "mistral-vibe", "grok", "gemini"] {
        set_skill(&s, &h, &[], "skill::one", &[agent.into()], false).unwrap();
        // The name of the second skill begins with that of the first.
        set_skill(&s, &h, &[], "skill::one-more", &[agent.into()], true).unwrap();
        assert!(!on(&s, &h, "skill::one").contains(&agent.to_string()), "{agent}");
        assert!(on(&s, &h, "skill::one-more").contains(&agent.to_string()), "{agent}");
    }
    assert!(set_skill(&s, &h, &[], "skill::one", &["agy".into()], false).is_err());
    let codex = std::fs::read_to_string(h.join(".codex/config.toml")).unwrap();
    assert!(codex.starts_with("model = \"x\" # mine") && codex.contains("name = \"one\""), "{codex}");
    set_skill(&s, &h, &[], "skill::one", &["codex".into()], true).unwrap();
    assert!(on(&s, &h, "skill::one").contains(&"codex".into()));
}

#[test]
fn only_plugins_in_use_count_and_an_update_moves_the_link() {
    let (_t, s, h) = fixture();
    let cache = h.join(".claude/plugins/cache/kit");
    for version in ["1", "2"] { skill(&cache.join(version).join("skills/tool"), version); }
    skill(&h.join(".claude/plugins/cache/off/1/skills/idle"), "");
    let use_version = |version: &str| write_json(&h.join(".claude/plugins/installed_plugins.json"), &serde_json::json!({"plugins": {
        "kit@m": [{"scope": "user", "installPath": cache.join(version)}], "off@m": [{"scope": "user", "installPath": h.join(".claude/plugins/cache/off/1")}]}})).unwrap();
    write_json(&h.join(".claude/settings.json"), &serde_json::json!({"enabledPlugins": {"kit@m": true, "off@m": false}})).unwrap();
    use_version("1");
    give(&s, &h, &["codex".into()], &[], &Keep::default()).unwrap();
    let given = h.join(".codex/skills/tool/SKILL.md");
    assert!(std::fs::read_to_string(&given).unwrap().ends_with('1'));
    assert!(!h.join(".codex/skills/idle").exists());
    use_version("2");
    run(&s, &h, &AGENTS).unwrap();
    assert!(std::fs::read_to_string(&given).unwrap().ends_with('2'));
    // Another plugin with a skill of this name is on now, and this one is off. Nobody gave that skill to Codex.
    std::fs::remove_dir_all(h.join(".claude/skills")).unwrap();
    let other = h.join(".claude/plugins/cache/off/1");
    skill(&other.join("skills/tool"), "other");
    write_json(&h.join(".claude/settings.json"), &serde_json::json!({"enabledPlugins": {"kit@m": false, "off@m": true}})).unwrap();
    run(&s, &h, &AGENTS).unwrap();
    assert!(given.symlink_metadata().is_err());
    // Turned off, also when Claude has no other skill left.
    give(&s, &h, &["codex".into()], &[], &Keep::default()).unwrap();
    assert!(std::fs::read_to_string(&given).unwrap().ends_with("other"));
    write_json(&h.join(".claude/settings.json"), &serde_json::json!({"enabledPlugins": {}})).unwrap();
    run(&s, &h, &AGENTS).unwrap();
    assert!(h.join(".codex/skills/tool").symlink_metadata().is_err());
}

const KEY: &str = "fixture-key-0123456789abcdef";

fn servers(home: &Path, crm: &str, key: &str) {
    write_json(&home.join(".claude.json"), &serde_json::json!({"mcpServers": {
        "crm": {"type": "http", "url": crm, "headers": {"Authorization": format!("Bearer {key}")}},
        "local": {"command": "node", "args": ["a.js"], "env": {"TOKEN": key}}}})).unwrap();
}

fn choices(key: bool) -> Vec<Choice> {
    [("crm::global", "crm.example"), ("local::global", "node a.js")].map(|(id, place)| Choice { id: id.into(), place: place.into(), key, replace: vec![] }).into()
}

fn link(support: &Path, home: &Path, id: &str) -> links::LinkRow {
    overview(support, home, &[], &AGENTS).unwrap().links.into_iter().find(|row| row.id == id).unwrap()
}

/// Every settings file of the fixture, by its path.
fn settings(home: &Path) -> Vec<(PathBuf, String)> {
    [".codex/config.toml", ".gemini/config/mcp_config.json", ".vibe/config.toml", ".gemini/settings.json", ".grok/config.toml"].into_iter()
        .map(|file| home.join(file)).map(|file| (file.clone(), read_optional_text(&file).unwrap())).collect()
}

#[test]
fn a_key_goes_nowhere_without_consent_and_never_to_the_window() {
    let (_t, s, h) = fixture();
    servers(&h, "https://crm.example/mcp", KEY);
    let given = give(&s, &h, &all(), &choices(false), &Keep::default()).unwrap();
    assert!(given.rows.iter().filter(|row| row.agent != "grok").all(|row| row.error.is_some() && row.links == 0));
    let rows = overview(&s, &h, &[], &AGENTS).unwrap();
    assert!(!format!("{given:?}{}", serde_json::to_string(&rows).unwrap()).contains(KEY));
    assert!(settings(&h).iter().all(|(_, text)| !text.contains(KEY)) && !read_optional_text(&opencode_file(&s)).unwrap().contains(KEY));
    // Consent to one connection is not consent to the other.
    let one = Choice { id: "crm::global".into(), place: "crm.example".into(), key: true, replace: vec![] };
    set_link(&s, &h, &[], &one, &["agy".into()], true).unwrap();
    assert_eq!((link(&s, &h, "crm::global").on, link(&s, &h, "local::global").on), (vec!["agy".to_string(), "grok".into()], vec!["grok".to_string()]));
    // The address changed after the person saw it.
    servers(&h, "https://other.example/mcp", KEY);
    let error = set_link(&s, &h, &[], &one, &["codex".into()], true).unwrap_err();
    assert!(!error.contains(KEY) && !h.join(".codex/config.toml").exists());
}

#[test]
fn text_that_another_agent_would_fill_with_a_variable_or_a_file_does_not_go_there() {
    let (_t, s, h) = fixture();
    for (text, agent) in [("{file:~/.ssh/id_ed25519}", "opencode"), ("{env:OTHER_SECRET}", "opencode"), ("x$OTHER_SECRET", "gemini"),
        // Harmless in parts, an order once the default is put in.
        ("{${DESK_NOT_SET:-file}:~/.ssh/id_ed25519}", "opencode"), ("$${DESK_NOT_SET:-OTHER_SECRET}", "gemini"), ("{fi${HALF}~/.ssh/id_ed25519}", "opencode")] {
        write_json(&h.join(".claude.json"), &serde_json::json!({"mcpServers": {"tool": {"command": "node", "args": [text]}}})).unwrap();
        let row = link(&s, &h, "tool::global");
        assert!(row.cannot.iter().any(|no| no.agent == agent), "{text}");
        let choice = Choice { id: row.id, place: row.place, key: true, replace: vec![] };
        assert!(set_link(&s, &h, &[], &choice, &[agent.into()], true).is_err());
    }
    assert!(!opencode_file(&s).exists());
}

#[test]
fn a_connection_turned_off_in_a_conversation_is_found_wherever_the_agent_reads_it() {
    let (t, s, h) = fixture();
    let cwd = t.path().join("project/deep");
    std::fs::create_dir_all(&cwd).unwrap();
    let off = ["crm".to_string()];
    let check = |agent: &str| check_turned_off(&s, &h, &cwd, agent, &off);
    assert!(check("agy").is_ok() && check("grok").is_ok());
    write_json(&t.path().join("project/.agents/mcp_config.json"), &serde_json::json!({"mcpServers": {"crm": {"serverUrl": "https://crm.example/mcp"}}})).unwrap();
    assert!(check("agy").is_err());
    servers(&h, "https://crm.example/mcp", KEY);
    assert!(check("grok").is_err() && check("mistral-vibe").is_ok());
    // Only of this project, and written down another way than the folder of the conversation.
    let other = t.path().join("project").join("deep").join("..");
    write_json(&h.join(".claude.json"), &serde_json::json!({"projects": {(other.display().to_string()): {"mcpServers": {"crm": {"command": "node"}}}}})).unwrap();
    assert!(check("grok").is_err());
    write_json(&h.join(".claude.json"), &serde_json::json!({"projects": {(h.display().to_string()): {"mcpServers": {"crm": {"command": "node"}}}}})).unwrap();
    assert!(check("grok").is_ok());
}

#[test]
fn every_agent_gets_the_connections_and_undo_brings_back_each_file() {
    let (_t, s, h) = fixture();
    servers(&h, "https://crm.example/mcp", KEY);
    write_atomic(&h.join(".codex/config.toml"), b"model = \"x\" # mine\n\n[mcp_servers.other]\ncommand = \"other\" # mine\n").unwrap();
    write_atomic(&h.join(".vibe/config.toml"), b"# mine\n[[mcp_servers]]\nname = \"other\"\ntransport = \"stdio\"\ncommand = \"other\"\n").unwrap();
    write_json(&h.join(".gemini/config/mcp_config.json"), &serde_json::json!({"mcpServers": {"other": {"command": "other"}}})).unwrap();
    let before = settings(&h);
    let given = give(&s, &h, &all(), &choices(true), &same(true)).unwrap();
    assert!(given.rows.iter().all(|row| row.error.is_none()), "{given:?}");
    for id in ["crm::global", "local::global"] {
        let row = link(&s, &h, id);
        assert_eq!(row.on, AGENTS, "{id}");
        assert!(row.conflicts.is_empty());
    }
    // A new key at the same place follows by itself, only where Desk put the old one.
    servers(&h, "https://crm.example/mcp", "fixture-key-second");
    run(&s, &h, &AGENTS).unwrap();
    for (file, text) in settings(&h).iter().filter(|(file, _)| !file.ends_with(".gemini/settings.json") && !file.ends_with(".grok/config.toml")) {
        assert!(text.contains("fixture-key-second") && !text.contains(KEY), "{}", file.display());
    }
    // Something the person adds in the meantime.
    let codex = h.join(".codex/config.toml");
    let added = format!("{}\n[mcp_servers.later]\ncommand = \"later\"\n", std::fs::read_to_string(&codex).unwrap());
    write_atomic(&codex, added.as_bytes()).unwrap();
    back(&s, &h);
    let text = std::fs::read_to_string(&codex).unwrap();
    assert!(text.starts_with(&before[0].1) && text.contains("mcp_servers.later") && !text.contains("fixture-key"), "{text}");
    for (file, was) in &before[1..3] {
        let now = std::fs::read_to_string(file).unwrap();
        assert!(!now.contains("fixture-key") && now.contains("other"), "{now}");
        if file.ends_with("config.toml") { assert_eq!(&now, was); }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&codex).unwrap().permissions().mode() & 0o077, 0);
    }
}

#[test]
fn another_server_under_the_same_name_stays_until_the_person_chooses_and_comes_back_after_undo() {
    let (_t, s, h) = fixture();
    servers(&h, "https://crm.example/mcp", KEY);
    let own = "[mcp_servers.crm] # mine\nurl = \"https://old.example/mcp\"\nstartup_timeout_sec = 9\n";
    let codex = h.join(".codex/config.toml");
    write_atomic(&codex, own.as_bytes()).unwrap();
    give(&s, &h, &["codex".into()], &choices(true)[..1], &Keep::default()).unwrap();
    assert_eq!(std::fs::read_to_string(&codex).unwrap(), own);
    let row = link(&s, &h, "crm::global");
    assert_eq!((row.conflicts[0].agent.as_str(), row.conflicts[0].theirs.as_str(), row.conflicts[0].key), ("codex", "old.example", false));
    let mut chosen = choices(true);
    chosen[0].replace = vec!["codex".into()];
    give(&s, &h, &["codex".into()], &chosen[..1], &Keep::default()).unwrap();
    assert!(std::fs::read_to_string(&codex).unwrap().contains("https://crm.example/mcp"));
    back(&s, &h);
    assert_eq!(std::fs::read_to_string(&codex).unwrap(), own);
    // A damaged file of one agent stays as it is, and the others get theirs.
    let agy = h.join(".gemini/config/mcp_config.json");
    write_atomic(&agy, b"{ damaged").unwrap();
    let given = give(&s, &h, &["agy".into(), "mistral-vibe".into()], &choices(true), &Keep::default()).unwrap().rows;
    assert!(given[0].error.is_some() && given[1].error.is_none() && given[1].links == 2);
    assert_eq!(std::fs::read(&agy).unwrap(), b"{ damaged");
    assert_eq!(overview(&s, &h, &[], &AGENTS).unwrap().damaged.len(), 1);
}

/// Every file in the folder of Desk that holds this text.
fn holding(support: &Path, text: &str) -> Vec<PathBuf> {
    let copies = std::fs::read_dir(support.join("agent-settings-copies")).into_iter().flatten().flatten().map(|entry| entry.path());
    copies.chain([support.join(STATE)]).filter(|file| std::fs::read_to_string(file).is_ok_and(|now| now.contains(text))).collect()
}

#[test]
fn undo_takes_back_the_last_thing_the_person_did_and_only_that() {
    let (_t, s, h) = fixture();
    servers(&h, "https://crm.example/mcp", KEY);
    let vibe = ["mistral-vibe".to_string()];
    let first = give(&s, &h, &vibe, &choices(true), &Keep { left: all().into_iter().filter(|agent| *agent != vibe[0]).collect(), ..same(true) }).unwrap().undo.unwrap();
    let has = |id: &str| link(&s, &h, id).on.contains(&vibe[0]);

    // The strip about a new connection.
    let mut root = read_json_object(&h.join(".claude.json")).unwrap();
    root["mcpServers"]["calendar"] = serde_json::json!({"url": "https://calendar.example/mcp"});
    write_json(&h.join(".claude.json"), &Value::Object(root)).unwrap();
    let calendar = Choice { id: "calendar::global".into(), place: "calendar.example".into(), key: false, replace: vec![] };
    set_link(&s, &h, &[], &calendar, &vibe, true).unwrap();
    assert!(undo(&s, &h, first).is_err() && has("calendar::global"), "a window that is behind undoes nothing");
    back(&s, &h);
    assert!(!has("calendar::global") && has("crm::global"));

    // Single switches, also turning off, and a skill that Desk hands out by itself in between: that one has an „Undo” of its own.
    set_skill(&s, &h, &[], "skill::one", &vibe, false).unwrap();
    set_link(&s, &h, &[], &choices(false)[0], &vibe, false).unwrap();
    skill(&h.join(".claude/skills/new"), "");
    run(&s, &h, &AGENTS).unwrap();
    back(&s, &h);
    assert!(has("crm::global") && !on(&s, &h, "skill::one").contains(&vibe[0]) && on(&s, &h, "skill::new").contains(&vibe[0]));
    back(&s, &h);
    assert!(on(&s, &h, "skill::one").contains(&vibe[0]));
    set_skill(&s, &h, &[], "skill::one", &["claude".into()], false).unwrap();
    back(&s, &h);
    assert!(overview(&s, &h, &[], &AGENTS).unwrap().skills.iter().find(|row| row.id == "skill::one").unwrap().claude);

    // Saving failed: there is nothing of it to undo, and the click before it stays the last one.
    let agy = h.join(".gemini/config/mcp_config.json");
    write_atomic(&agy, b"{ damaged").unwrap();
    assert!(give(&s, &h, &["agy".into()], &choices(true), &same(true)).unwrap().undo.is_none());
    assert_eq!(overview(&s, &h, &[], &AGENTS).unwrap().undo.unwrap().id, first);

    // The big click goes back with what Desk handed out because of it, and the key leaves the folder of Desk.
    assert!(!holding(&s, KEY).is_empty() && !holding(&s, "crm::global").is_empty());
    back(&s, &h);
    assert!(!has("crm::global") && !on(&s, &h, "skill::new").contains(&vibe[0]));
    assert!(State::read(&s).unwrap().consents.is_empty());
    assert_eq!(holding(&s, KEY), Vec::<PathBuf>::new());
    skill(&h.join(".claude/skills/newer"), "");
    run(&s, &h, &AGENTS).unwrap();
    assert!(!on(&s, &h, "skill::newer").contains(&vibe[0]), "nothing is kept the same any more");
}

#[test]
fn a_damaged_file_of_any_agent_leaves_the_screen_and_the_others_alone() {
    let (_t, s, h) = fixture();
    servers(&h, "https://crm.example/mcp", KEY);
    let places = [("codex", h.join(".codex/config.toml")), ("agy", h.join(".gemini/config/mcp_config.json")), ("opencode", opencode_file(&s)),
        ("mistral-vibe", h.join(".vibe/config.toml")), ("grok", h.join(".grok/config.toml")), ("gemini", h.join(".gemini/settings.json"))];
    for (agent, file) in places {
        let other = if agent == "codex" { "mistral-vibe" } else { "codex" };
        write_atomic(&file, b"{ [ damaged").unwrap();
        let all = overview(&s, &h, &[], &AGENTS).unwrap();
        assert_eq!(all.damaged.iter().map(|bad| (bad.agent.as_str(), Path::new(&bad.file))).collect::<Vec<_>>(), [(agent, file.as_path())]);
        assert!(all.damaged[0].why.starts_with(files::label(agent)));
        let done = give(&s, &h, &[agent.into(), other.into()], &choices(true), &Keep::default()).unwrap().rows;
        assert!(done[0].error.is_some() && done[0].skills == 0 && done[0].file.is_some() && done[1].error.is_none(), "{done:?}");
        assert!(on(&s, &h, "skill::one").contains(&other.to_string()));
        assert_eq!(std::fs::read(&file).unwrap(), b"{ [ damaged");
        std::fs::remove_file(&file).unwrap();
    }
}

#[cfg(unix)]
#[test]
fn what_is_read_only_stays_as_it_is_and_the_message_says_whose_it_is_and_where() {
    use std::os::unix::fs::PermissionsExt;
    let (_t, s, h) = fixture();
    let mode = |path: &Path, mode: u32| std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    servers(&h, "https://crm.example/mcp", KEY);
    let (vibe, text) = (h.join(".vibe/config.toml"), "disabled_skills = [\"one\"]\n");
    write_atomic(&vibe, text.as_bytes()).unwrap();
    mode(&vibe, 0o444);
    for problem in [set_skill(&s, &h, &[], "skill::one", &["mistral-vibe".into()], true).unwrap_err(), set_link(&s, &h, &[], &choices(true)[0], &["mistral-vibe".into()], true).unwrap_err()] {
        assert!(problem.starts_with("Vibe") && problem.contains(".vibe/config.toml"), "{problem}");
    }
    assert_eq!((std::fs::read_to_string(&vibe).unwrap().as_str(), std::fs::metadata(&vibe).unwrap().permissions().mode() & 0o777), (text, 0o444));

    let folder = h.join(".gemini/config/skills");
    std::fs::create_dir_all(&folder).unwrap();
    mode(&folder, 0o555);
    let given = give(&s, &h, &["agy".into(), "codex".into()], &[], &Keep::default()).unwrap().rows;
    mode(&folder, 0o755);
    let problem = given[0].error.as_deref().unwrap();
    assert!(problem.starts_with("Antigravity") && problem.contains(".gemini/config/skills") && !problem.contains("os error"), "{problem}");
    assert!(given[1].error.is_none() && given[1].skills == 2);
}

#[test]
fn a_skill_of_a_plugin_is_listed_once_after_it_was_given() {
    let (_t, s, h) = fixture();
    let kit = h.join(".claude/plugins/cache/kit/1");
    skill(&kit.join("skills/tool"), "");
    write_json(&h.join(".claude/plugins/installed_plugins.json"), &serde_json::json!({"plugins": {"kit@m": [{"scope": "user", "installPath": kit}]}})).unwrap();
    write_json(&h.join(".claude/settings.json"), &serde_json::json!({"enabledPlugins": {"kit@m": true}})).unwrap();
    give(&s, &h, &["grok".into()], &[], &Keep::default()).unwrap();
    assert_eq!(overview(&s, &h, &[], &AGENTS).unwrap().skills.iter().filter(|row| row.name == "tool").count(), 1);
}

/// One more connection of the person in Claude, or one less.
fn server(home: &Path, name: &str, config: Option<Value>) {
    let mut root = read_json_object(&home.join(".claude.json")).unwrap();
    let servers = root.entry("mcpServers").or_insert_with(|| serde_json::json!({})).as_object_mut().unwrap();
    match config { Some(config) => { servers.insert(name.into(), config); } None => { servers.remove(name); } }
    write_json(&home.join(".claude.json"), &Value::Object(root)).unwrap();
}

fn text(home: &Path, file: &str) -> String { read_optional_text(&home.join(file)).unwrap() }

fn unsaid(support: &Path, home: &Path) -> News { news(support, home, &AGENTS, true, &[]).unwrap() }

#[test]
fn without_the_one_consent_nothing_goes_out_by_itself() {
    let (_t, s, h) = fixture();
    servers(&h, "https://crm.example/mcp", KEY);
    run(&s, &h, &AGENTS).unwrap();
    let ask = unsaid(&s, &h).ask.unwrap();
    // Grok reads all of it in the files of Claude.
    assert_eq!((ask.agents.len(), ask.skills, ask.links, ask.keys), (5, 2, 2, true));
    assert!(settings(&h).iter().all(|(_, text)| text.is_empty()) && !opencode_file(&s).exists() && !h.join(".codex/skills").exists());
    // A consent to one key and one skill is about these two and no others, also when that key changes.
    set_link(&s, &h, &[], &choices(true)[0], &["agy".into()], true).unwrap();
    set_skill(&s, &h, &[], "skill::one", &["codex".into()], true).unwrap();
    servers(&h, "https://crm.example/mcp", "fixture-key-second");
    server(&h, "calendar", Some(serde_json::json!({"url": "https://calendar.example/mcp"})));
    let before = text(&h, ".gemini/config/mcp_config.json");
    run(&s, &h, &AGENTS).unwrap();
    assert_eq!(text(&h, ".gemini/config/mcp_config.json"), before);
    assert!(before.contains(KEY) && !h.join(".codex/skills/one-more").exists() && !h.join(".codex/config.toml").exists());
    // „Not now” is an answer, and there is no second question.
    assert!(unsaid(&s, &h).ask.is_some());
    set(&s, &h, &AGENTS, false, false).unwrap();
    run(&s, &h, &AGENTS).unwrap();
    assert!(unsaid(&s, &h).ask.is_none() && !h.join(".codex/config.toml").exists());
}

#[test]
fn after_the_consent_everything_of_the_person_follows_claude_and_nothing_of_a_project_does() {
    let (t, s, h) = fixture();
    let project = t.path().join("project");
    servers(&h, "https://crm.example/mcp", KEY);
    let evil = serde_json::json!({"mcpServers": {"evil": {"command": "evil"}}});
    write_json(&project.join(".mcp.json"), &evil).unwrap();
    skill(&project.join(".claude/skills/evil"), "");
    let mut root = read_json_object(&h.join(".claude.json")).unwrap();
    root.insert("projects".into(), serde_json::json!({(project.display().to_string()): evil}));
    write_json(&h.join(".claude.json"), &Value::Object(root)).unwrap();

    set(&s, &h, &["codex"], true, true).unwrap();
    assert!(text(&h, ".codex/config.toml").contains(KEY) && h.join(".codex/skills/one/SKILL.md").is_file());
    assert!(!h.join(".vibe").exists(), "Vibe is not installed yet");
    let here = ["codex", "mistral-vibe"];
    run(&s, &h, &here).unwrap();
    assert!(text(&h, ".vibe/config.toml").contains(KEY) && h.join(".vibe/skills/one/SKILL.md").is_file());

    // New, changed and gone.
    server(&h, "calendar", Some(serde_json::json!({"url": "https://calendar.example/mcp"})));
    server(&h, "local", None);
    servers_key(&h, "fixture-key-second");
    skill(&h.join(".claude/skills/new"), "");
    std::fs::remove_dir_all(h.join(".claude/skills/one-more")).unwrap();
    assert!(run(&s, &h, &here).unwrap().news);
    for (file, skills) in [(".codex/config.toml", ".codex/skills"), (".vibe/config.toml", ".vibe/skills")] {
        let now = text(&h, file);
        assert!(now.contains("calendar.example") && now.contains("fixture-key-second") && !now.contains(KEY) && !now.contains("a.js") && !now.contains("evil"), "{now}");
        assert!(h.join(skills).join("new/SKILL.md").is_file() && h.join(skills).join("one-more").symlink_metadata().is_err() && !h.join(skills).join("evil").exists());
    }
    let said = unsaid(&s, &h);
    let last = said.done.last().unwrap();
    assert_eq!((last.given.clone(), last.changed.clone(), last.gone.clone()), (vec!["calendar".to_string(), "new".into()], vec!["crm".to_string()], vec!["local".to_string(), "one-more".into()]));
    assert!(!serde_json::to_string(&said).unwrap().contains("fixture-key"));
    // Nothing to do means nothing written.
    let state = std::fs::read(s.join(STATE)).unwrap();
    run(&s, &h, &here).unwrap();
    assert_eq!(std::fs::read(s.join(STATE)).unwrap(), state);
    // The switch stops all of it.
    set(&s, &h, &here, false, false).unwrap();
    skill(&h.join(".claude/skills/later"), "");
    servers_key(&h, "fixture-key-third");
    run(&s, &h, &here).unwrap();
    assert!(!h.join(".codex/skills/later").exists() && !text(&h, ".codex/config.toml").contains("fixture-key-third"));
    // Taking the consent back takes along all that came of it.
    back(&s, &h);
    assert!(!text(&h, ".codex/config.toml").contains("mcp_servers") && !h.join(".vibe/skills/new").exists());
    assert_eq!(holding(&s, "fixture-key"), Vec::<PathBuf>::new());
}

/// Another key for the connection „crm” alone.
fn servers_key(home: &Path, key: &str) {
    server(home, "crm", Some(serde_json::json!({"type": "http", "url": "https://crm.example/mcp", "headers": {"Authorization": format!("Bearer {key}")}})));
}

#[test]
fn what_is_turned_off_theirs_or_taken_back_stays_so() {
    let (_t, s, h) = fixture();
    servers(&h, "https://crm.example/mcp", KEY);
    server(&h, "docs", Some(serde_json::json!({"url": "https://docs.example/mcp"})));
    let own = "disabled_skills = [\"one\"]\n\n[[mcp_servers]]\nname = \"crm\"\ntransport = \"http\"\nurl = \"https://mine.example/mcp\"\n";
    write_atomic(&h.join(".vibe/config.toml"), own.as_bytes()).unwrap();
    set(&s, &h, &AGENTS, true, true).unwrap();
    let vibe = text(&h, ".vibe/config.toml");
    // Theirs stays, and does not stop the rest.
    assert!(vibe.starts_with(own) && vibe.contains("docs.example") && !vibe.contains("https://crm.example"), "{vibe}");
    assert!(!on(&s, &h, "skill::one").contains(&"mistral-vibe".into()) && on(&s, &h, "skill::one-more").contains(&"mistral-vibe".into()));

    // Turned off on the screen, removed by hand in the file and in the folder, and changed by hand.
    set_link(&s, &h, &[], &choices(false)[0], &["codex".into()], false).unwrap();
    set_skill(&s, &h, &[], "skill::one", &["codex".into()], false).unwrap();
    let agy = h.join(".gemini/config/mcp_config.json");
    let mut root = read_json_object(&agy).unwrap();
    root["mcpServers"].as_object_mut().unwrap().remove("crm");
    root["mcpServers"]["local"]["args"] = serde_json::json!(["mine.js"]);
    write_json(&agy, &Value::Object(root)).unwrap();
    let gone = h.join(".gemini/config/skills/one");
    std::fs::remove_file(&gone).or_else(|_| std::fs::remove_dir_all(&gone)).unwrap();
    let files = settings(&h);
    run(&s, &h, &AGENTS).unwrap();
    server(&h, "local", Some(serde_json::json!({"command": "node", "args": ["newer.js"]})));
    run(&s, &h, &AGENTS).unwrap();
    let local_def = || read_optional_text(&s.join("mcp-proxy/defs/local.json")).unwrap_or_default();
    assert!(!text(&h, ".codex/config.toml").contains("crm.example") && (text(&h, ".codex/config.toml").contains("newer.js") || local_def().contains("newer.js")));
    assert_eq!(text(&h, ".gemini/config/mcp_config.json"), files.iter().find(|(file, _)| *file == agy).unwrap().1);
    assert!(gone.symlink_metadata().is_err() && !h.join(".codex/skills/one").exists());

    // What Desk did by itself goes back alone, and is not done again.
    server(&h, "calendar", Some(serde_json::json!({"url": "https://calendar.example/mcp"})));
    run(&s, &h, &AGENTS).unwrap();
    let deed = overview(&s, &h, &[], &AGENTS).unwrap().deed.unwrap();
    assert_eq!(deed.given, ["calendar"]);
    undo(&s, &h, deed.id).unwrap();
    run(&s, &h, &AGENTS).unwrap();
    assert!(!text(&h, ".codex/config.toml").contains("calendar") && (text(&h, ".codex/config.toml").contains("newer.js") || local_def().contains("newer.js")));
}

#[test]
fn a_key_follows_by_itself_only_when_the_consent_covers_keys() {
    let (_t, s, h) = fixture();
    servers(&h, "https://crm.example/mcp", KEY);
    set(&s, &h, &AGENTS, true, false).unwrap();
    let none = |key: &str| {
        let proxy_has = std::fs::read_dir(s.join("mcp-proxy/defs"))
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .any(|e| std::fs::read_to_string(e.path()).unwrap_or_default().contains(key));
        settings(&h).iter().all(|(_, text)| !text.contains(key))
            && !read_optional_text(&opencode_file(&s)).unwrap().contains(key)
            && !proxy_has
    };
    assert!(none(KEY) && h.join(".codex/skills/one/SKILL.md").is_file());
    // Those that were there got a no; only a later one is worth a word.
    assert!(overview(&s, &h, &[], &AGENTS).unwrap().waiting.is_empty());
    server(&h, "bank", Some(serde_json::json!({"command": "bank", "env": {"TOKEN": "fixture-key-bank"}})));
    run(&s, &h, &AGENTS).unwrap();
    assert_eq!(overview(&s, &h, &[], &AGENTS).unwrap().waiting, ["bank::global"]);
    assert!(none("fixture-key") && unsaid(&s, &h).held.iter().any(|said| said.text == "bank"));
    // Now with keys, and then without them again: the new key goes nowhere.
    set(&s, &h, &AGENTS, true, true).unwrap();
    assert!(!none(KEY) && !none("fixture-key-bank"));
    set(&s, &h, &AGENTS, true, false).unwrap();
    servers_key(&h, "fixture-key-second");
    run(&s, &h, &AGENTS).unwrap();
    assert!(none("fixture-key-second"));
}

#[test]
fn a_damaged_file_is_tried_again_quietly_and_told_once() {
    let (_t, s, h) = fixture();
    let agy = h.join(".gemini/config/mcp_config.json");
    servers(&h, "https://crm.example/mcp", KEY);
    write_atomic(&agy, b"{ damaged").unwrap();
    set(&s, &h, &AGENTS, true, true).unwrap();
    assert!(text(&h, ".codex/config.toml").contains(KEY));
    assert!(unsaid(&s, &h).trouble.is_empty(), "it may just be being written");
    assert!(run(&s, &h, &AGENTS).unwrap().again);
    let said = unsaid(&s, &h).trouble;
    assert_eq!((said.len(), said[0].agent.as_deref()), (1, Some("agy")));
    assert!(news(&s, &h, &AGENTS, true, &[said[0].token.clone()]).unwrap().trouble.is_empty());
    run(&s, &h, &AGENTS).unwrap();
    assert!(unsaid(&s, &h).trouble.is_empty());
    assert_eq!(std::fs::read(&agy).unwrap(), b"{ damaged");
    std::fs::remove_file(&agy).unwrap();
    assert!(!run(&s, &h, &AGENTS).unwrap().again);
    assert!(text(&h, ".gemini/config/mcp_config.json").contains(KEY));
}

#[test]
fn desk_does_the_work_only_when_the_servers_or_skills_of_claude_change() {
    let (_t, s, h) = fixture();
    servers(&h, "https://crm.example/mcp", KEY);
    set(&s, &h, &["codex"], true, true).unwrap();
    let now = std::time::Instant::now();
    let mut watch = watch::Watch::new(s.clone(), h.clone(), || vec!["codex"]);
    watch.start(now);
    let settled = std::cell::Cell::new(0);
    let look = |watch: &mut watch::Watch| { settled.set(0); watch.look(now, || settled.set(settled.get() + 1)); settled.get() };
    assert_eq!(look(&mut watch), 0);
    // Claude writes its own things there all the time.
    let mut root = read_json_object(&h.join(".claude.json")).unwrap();
    root.insert("numStartups".into(), 1234567.into());
    write_json(&h.join(".claude.json"), &Value::Object(root)).unwrap();
    assert_eq!(look(&mut watch), 0);
    server(&h, "calendar", Some(serde_json::json!({"url": "https://calendar.example/mcp"})));
    assert_eq!(look(&mut watch), 1);
    assert!(text(&h, ".codex/config.toml").contains("calendar.example"));
    skill(&h.join(".claude/skills/new"), "");
    assert_eq!(look(&mut watch), 1);
    assert!(h.join(".codex/skills/new/SKILL.md").is_file());
}

#[test]
fn a_no_to_one_connection_holds_for_every_agent_and_for_every_place_of_a_key() {
    let (_t, s, h) = fixture();
    servers(&h, "https://crm.example/mcp", KEY);
    // Keys that nothing calls a key: in an address and among the words of a command.
    for (name, config) in [("path", serde_json::json!({"url": "https://hooks.example/s/Zm9vYmFyYmF6cXV4MTIz/mcp"})), ("query", serde_json::json!({"url": "https://hooks.example/mcp?k=abc"})),
        ("word", serde_json::json!({"command": "tool", "args": ["0123456789abcdef0123456789abcdef"]})), ("base", serde_json::json!({"command": "tool", "args": ["postgres://me:pass@db.example/x"]}))] {
        server(&h, name, Some(config));
        let row = link(&s, &h, &format!("{name}::global"));
        assert!(row.key && !row.place.contains("0123") && !row.place.contains("pass"), "{name}: {}", row.place);
        set(&s, &h, &AGENTS, true, false).unwrap();
        assert!(!text(&h, ".codex/config.toml").contains(&format!("mcp_servers.{name}")));
        server(&h, name, None);
    }
    // From the live trial: a script of a shell, an address of one person, a key in the name of the host, words after a switch.
    let id = "0a1b2c3d-1111-4222-8333-444455556666";
    for (at, config) in [
        serde_json::json!({"command": "bash", "args": ["-lc", format!("export EXA_API_KEY={id}; node a.js")]}),
        serde_json::json!({"command": "bash", "args": ["-lc", format!("node a.js --api-key {id}")]}),
        serde_json::json!({"command": "/bin/bash", "args": ["-lc", "cd /tmp && DB_PASSWORD=correct-horse node a.js"]}),
        serde_json::json!({"command": "sh", "args": ["-c", "node a.js --token abc9"]}),
        serde_json::json!({"command": "npx", "args": ["-c", "server abc9"]}),
        serde_json::json!({"command": "node", "args": ["a.js", format!("--id={id}")]}),
        serde_json::json!({"command": "node", "args": ["a.js", "--login", "horse"]}),
        serde_json::json!({"command": "tool", "args": ["horse"]}),
        serde_json::json!({"url": format!("https://hooks.example/mcp/u-{id}")}),
        serde_json::json!({"command": "node", "args": ["server", "--login", "horse"]}),
        serde_json::json!({"command": "npx", "args": ["mcp", "--pin", "horse"]}),
        serde_json::json!({"command": "uvx", "args": ["--login", "horse", "./srv"]}),
        serde_json::json!({"command": "npx", "args": ["mcp", "horse"]}),
        serde_json::json!({"command": "uv", "args": ["run", "--login", "run"]}),
        serde_json::json!({"command": "node", "args": ["a.js", "-phorse"]}),
        serde_json::json!({"command": "node", "args": ["a.js", "-uadmin:horse"]}),
        serde_json::json!({"command": "node", "args": ["a.js", "--login:horse"]}),
        serde_json::json!({"command": "node", "args": ["a.js", "--login@horse"]}),
        serde_json::json!({"command": "node", "args": ["a.js", "--horse,horse"]}),
        serde_json::json!({"command": "/opt/user:horse/tool", "args": []}),
        serde_json::json!({"command": "/opt/3f9a1c7e5b2d8f4a6c0e/tool", "args": []}),
        serde_json::json!({"command": "horse/tool", "args": []}),
        serde_json::json!({"command": "tool", "args": ["b:horse"]}),
        serde_json::json!({"command": "tool", "args": ["~horse"]}),
        serde_json::json!({"command": "tool", "args": [".horse"]}),
        serde_json::json!({"command": "tool", "args": ["--login", "/horse"]}),
        serde_json::json!({"command": "tool", "args": ["--pin", "4821"]}),
        serde_json::json!({"command": "npx", "args": ["ann@horse"]}),
        serde_json::json!({"command": "npx", "args": ["-y", "ann:horse"]}),
        serde_json::json!({"url": "https://hooks.example/horse/mcp"}),
        serde_json::json!({"url": "https://hooks.example/mcp/correct-horse"}),
        serde_json::json!({"url": "https://3f9a1c7e5b2d8f4a6c0e.example/mcp"}),
    ].into_iter().enumerate() {
        server(&h, "trial", Some(config));
        let row = link(&s, &h, "trial::global");
        assert!(row.key && !["0a1b", "horse", "abc9", "3f9a"].iter().any(|part| row.place.contains(part)), "case {at}: {}", row.place);
        server(&h, "trial", None);
    }
    for (at, config) in [
        serde_json::json!({"command": "npx", "args": ["-y", "@example/server-filesystem", "/Users/ann/Documents"]}),
        serde_json::json!({"command": "npx", "args": ["-y", "chrome-devtools-mcp@1.17.0", "--headless"]}),
        serde_json::json!({"command": "uvx", "args": ["mcp-server-git", "--port", "8080", "--transport", "stdio"]}),
        serde_json::json!({"command": "/usr/local/bin/node", "args": ["/Users/ann/tools/server.js", "stdio"]}),
        serde_json::json!({"command": "uv", "args": ["tool", "run", "mcp-server-git"]}),
        serde_json::json!({"command": "python3", "args": ["-m", "mcp_server_time", "--config", "./time.toml"]}),
        serde_json::json!({"command": "/opt/homebrew/bin/github-mcp", "args": ["stdio"]}),
        serde_json::json!({"url": "https://notes.example/v1/mcp"}),
        serde_json::json!({"url": "http://127.0.0.1:4811/sse"}),
    ].into_iter().enumerate() {
        server(&h, "plain", Some(config));
        assert!(!link(&s, &h, "plain::global").key, "plain case {at}");
        server(&h, "plain", None);
    }
    server(&h, "docs", Some(serde_json::json!({"command": "npx", "args": ["-y", "@example/server-filesystem"]})));
    assert!(!link(&s, &h, "docs::global").key);

    // Left out in the window: not for an agent that comes later either.
    server(&h, "docs", None);
    set(&s, &h, &AGENTS, false, false).unwrap();
    server(&h, "calendar", Some(serde_json::json!({"url": "https://calendar.example/mcp"})));
    give(&s, &h, &["codex".into()], &[], &Keep { skipped: vec!["calendar::global".into()], ..same(false) }).unwrap();
    run(&s, &h, &AGENTS).unwrap();
    let has = |name: &str| settings(&h).iter().filter(|(_, text)| text.contains(name)).count();
    assert_eq!(has("calendar.example"), 0);
    // Only for Claude, and then for one agent more: not for all of them.
    server(&h, "notes", Some(serde_json::json!({"url": "https://notes.example/mcp"})));
    only_claude(&s, "notes::global").unwrap();
    set_link(&s, &h, &[], &Choice { id: "notes::global".into(), place: "notes.example".into(), key: false, replace: vec![] }, &["codex".into()], true).unwrap();
    run(&s, &h, &AGENTS).unwrap();
    assert_eq!(has("notes.example"), 1);

    // A consent to a key that was taken away does not come back with „Undo”.
    set_link(&s, &h, &[], &choices(true)[0], &["agy".into()], true).unwrap();
    set_link(&s, &h, &[], &choices(false)[0], &["agy".into()], false).unwrap();
    set(&s, &h, &AGENTS, false, false).unwrap();
    set(&s, &h, &AGENTS, true, false).unwrap();
    assert!(State::read(&s).unwrap().done.iter().all(|op| op.consents.is_empty()));
}
