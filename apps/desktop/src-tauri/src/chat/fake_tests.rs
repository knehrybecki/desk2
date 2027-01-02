use super::*;
use ChatEvent::*;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::sync::mpsc::Receiver;

const SESSION: &str = "0197a3d8-d0e2-7107-831b-a43876e3ef18";

fn cli(dir: &Path) -> PathBuf {
    let path = dir.join("agent");
    fs::write(&path, include_bytes!("../../tests/fixtures/chat/agent.py")).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    path
}

fn start(chats: &Chats, dir: &Path, mode: &str, resume: bool) -> Receiver<ChatEvent> {
    let agent = match mode {
        "fallback" | "reject" => Agent::Codex,
        other => serde_json::from_value(json!(other)).unwrap(),
    };
    let config = Config {
        computer: None,
        agent,
        program: cli(dir),
        cwd: dir.into(),
        model: Some("example".into()),
        effort: Some("high".into()),
        permission: Permission::Ask,
        env: vec![
            ("TEST_AGENT".into(), mode.into()),
            ("TEST_RESUME".into(), u8::from(resume).to_string()),
            (
                "CLAUDE_CONFIG_DIR".into(),
                dir.join("selected").display().to_string(),
            ),
        ],
        disabled_mcp:vec![], mcp: Default::default(), acp: None,
    };
    let (tx, rx) = mpsc::channel();
    chats
        .start(
            "tile:x".into(),
            config,
            resume.then(|| SESSION.into()),
            move |ev| {
                let _ = tx.send(ev);
            },
        )
        .unwrap();
    rx
}

fn next(rx: &Receiver<ChatEvent>) -> ChatEvent {
    rx.recv_timeout(Duration::from_secs(5)).unwrap()
}

fn turn(chats: &Chats, rx: &Receiver<ChatEvent>, prompt: &str) {
    chats.send_text("tile:x", prompt.into()).unwrap();
    assert_eq!(next(rx), TurnStart);
    let mut event = next(rx);
    if matches!(event, Models { .. }) { event = next(rx); }
    assert_eq!(event, TextDelta { text: prompt.into() });
    assert!(matches!(next(rx), ToolCall { id, .. } if id == "tool"));
    let PermissionRequest { id, .. } = next(rx) else {
        panic!("expected approval")
    };
    if prompt == "cancel" {
        chats.interrupt("tile:x").unwrap();
    } else {
        chats.answer("tile:x", &id, prompt == "allow").unwrap();
    }
    assert_eq!(
        next(rx),
        TurnEnd {
            session_id: Some(SESSION.into()),
            interrupted: prompt == "cancel"
        }
    );
    assert!(chats.answer("tile:x", &id, true).is_err());
}

fn round_trip(mode: &str) {
    let dir = tempfile::tempdir().unwrap();
    let chats = Chats::default();
    let rx = start(&chats, dir.path(), mode, false);
    for prompt in ["allow", "deny", "cancel", "allow"] {
        turn(&chats, &rx, prompt);
    }
    chats.close("tile:x");
    assert_eq!(
        fs::read_to_string(dir.path().join("starts"))
            .unwrap()
            .lines()
            .count(),
        1
    );
    let rx = start(&chats, dir.path(), mode, true);
    turn(&chats, &rx, "allow");
    chats.shutdown();
    assert!(!dir.path().join("overlap").exists());
}

#[test]
fn persistent_claude() {
    round_trip("claude");
}

#[test]
fn the_conversation_is_known_before_its_first_answer_ends() {
    let dir = tempfile::tempdir().unwrap();
    let chats = Chats::default();
    let rx = start(&chats, dir.path(), "claude", false);
    let heard = Arc::new(Mutex::new(vec![]));
    let to = heard.clone();
    chats.on_session("tile:x", move |id| to.lock().unwrap().push(id.to_string())).unwrap();
    chats.send_text("tile:x", "allow".into()).unwrap();
    let id = loop {
        if let PermissionRequest { id, .. } = next(&rx) { break id; }
    };
    assert_eq!(heard.lock().unwrap().len(), 1, "the answer still runs");
    chats.answer("tile:x", &id, true).unwrap();
    let end = loop {
        if let TurnEnd { session_id, .. } = next(&rx) { break session_id; }
    };
    assert_eq!(heard.lock().unwrap().iter().collect::<Vec<_>>(), end.iter().collect::<Vec<_>>());
    turn(&chats, &rx, "allow");
    assert_eq!(heard.lock().unwrap().len(), 1, "the same conversation is told once");
    chats.shutdown();
}

#[test]
fn claude_tells_its_context_between_answers_and_in_the_middle_of_one() {
    let dir = tempfile::tempdir().unwrap();
    let chats = Chats::default();
    let rx = start(&chats, dir.path(), "claude", false);
    let shared = chats.get("tile:x").unwrap();
    let ask = |wait| Chat::ask(&shared, "get_context_usage", Duration::from_millis(wait));
    assert_eq!(ask(5000), Ok(None), "no process yet, and the question starts none");
    turn(&chats, &rx, "allow");
    let answer = json!({"totalTokens": 5});
    assert_eq!(ask(5000), Ok(Some(answer.clone())));

    chats.send_text("tile:x", "allow".into()).unwrap();
    let id = loop {
        if let PermissionRequest { id, .. } = next(&rx) { break id; }
    };
    assert_eq!(ask(5000), Ok(Some(answer)));
    chats.answer("tile:x", &id, true).unwrap();
    assert!(matches!(next(&rx), TurnEnd { interrupted: false, .. }), "the question is not a part of the conversation");
    assert!(shared.lock().unwrap().asked.is_empty());

    // Nobody answers a question of a stopped process, and the next one finds no process.
    chats.interrupt("tile:x").unwrap();
    Chat::stop_and_flush(&shared, false);
    assert_eq!(ask(5000), Ok(None));
    chats.shutdown();
    assert_eq!(fs::read_to_string(dir.path().join("starts")).unwrap().lines().count(), 1);
}

#[test]
fn claude_changes_model_effort_and_permissions_in_the_middle_of_an_answer() {
    let dir = tempfile::tempdir().unwrap();
    let chats = Chats::default();
    let rx = start(&chats, dir.path(), "claude", false);
    let shared = chats.get("tile:x").unwrap();
    let adjust = |model: Option<&str>, effort: Option<&str>, permission| Chat::adjust(&shared, model.map(Into::into), effort.map(Into::into), permission);
    assert_eq!(adjust(Some("other"), None, None), Ok(false), "no process to tell");

    chats.send_text("tile:x", "allow".into()).unwrap();
    let id = loop {
        if let PermissionRequest { id, .. } = next(&rx) { break id; }
    };
    assert_eq!(adjust(Some("other"), Some("low"), Some(Permission::Edit)), Ok(true));
    assert_eq!(adjust(Some("unknown"), None, None), Ok(false));
    assert_eq!(adjust(None, None, Some(Permission::Read)), Ok(false));
    assert!(adjust(Some("--flag"), None, None).is_err() && adjust(None, Some("huge"), None).is_err());
    chats.answer("tile:x", &id, true).unwrap();
    assert!(matches!(next(&rx), TurnEnd { interrupted: false, .. }), "the answer goes on");

    let told: Vec<serde_json::Value> = fs::read_to_string(dir.path().join("adjusted")).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
    assert_eq!(told[..3], [
        json!({"subtype": "set_permission_mode", "mode": "acceptEdits"}),
        json!({"subtype": "set_model", "model": "other"}),
        json!({"subtype": "apply_flag_settings", "settings": {"effortLevel": "low"}}),
    ]);
    // A process that starts later has the same choice.
    let chat = shared.lock().unwrap();
    assert_eq!((chat.config.model.as_deref(), chat.config.effort.as_deref(), chat.config.permission), (Some("other"), Some("low"), Permission::Edit));
    drop(chat);
    chats.shutdown();
}

#[test]
fn claude_answers_by_itself_when_its_helper_in_the_background_is_done() {
    let dir = tempfile::tempdir().unwrap();
    let chats = Chats::default();
    let rx = start(&chats, dir.path(), "claude", false);
    let end = TurnEnd { session_id: Some(SESSION.into()), interrupted: false };
    let until_end = || {
        let mut events = vec![];
        loop {
            match next(&rx) {
                Models { .. } => {}
                event if event == end => return events,
                event => events.push(event),
            }
        }
    };
    chats.send_text("tile:x", "background".into()).unwrap();
    let first = until_end();
    assert!(matches!(first.as_slice(), [TurnStart, ToolCall { .. }, SubagentStart { .. }, ToolResult { .. }]), "{first:?}");
    let own = until_end();
    let [ToolCall { parent: Some(parent), .. }, ToolResult { id, .. }, SubagentEnd { .. }, TurnStart, TextDelta { text }] = own.as_slice() else { panic!("{own:?}") };
    assert_eq!((parent.as_str(), id.as_str(), text.as_str()), ("helper", "step", "found"));
    // The next message gets its own answer.
    turn(&chats, &rx, "allow");

    // A module that counts the answers gets one for each message.
    let shared = chats.get("tile:x").unwrap();
    shared.lock().unwrap().headless = true;
    chats.send_text("tile:x", "background".into()).unwrap();
    assert_eq!(until_end().len(), 4);
    // The answer to this question comes after everything the CLI wrote by itself.
    assert!(Chat::ask(&shared, "get_context_usage", Duration::from_secs(5)).unwrap().is_some());
    turn(&chats, &rx, "allow");
    chats.shutdown();
}

#[test]
fn codex_condenses_a_conversation_with_its_own_request() {
    let dir = tempfile::tempdir().unwrap();
    let chats = Chats::default();
    let rx = start(&chats, dir.path(), "codex", false);
    let compact = || {
        chats.send_text("tile:x", "/compact".into()).unwrap();
        assert_eq!(next(&rx), TurnStart);
        assert_eq!(next(&rx), CompactionState::Running.into());
    };
    let end = TurnEnd { session_id: Some(SESSION.into()), interrupted: false };
    for _ in 0..2 {
        compact();
        assert_eq!(next(&rx), CompactionState::Done.into());
        assert_eq!(next(&rx), end);
    }
    compact();
    assert_eq!(next(&rx), Error { message: "no room for a summary".into() });
    assert_eq!(next(&rx), end);
    turn(&chats, &rx, "allow");
    chats.shutdown();
}

/// Claude, Codex, Antigravity and Vibe: each gets what the preview shows, once, and again when it may have lost it.
#[test]
fn the_memory_of_the_project_reaches_all_four_agents_the_same() {
    use crate::project_memory::{Category, Draft, Reminder, Store};
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(Store::new(dir.path().join("memory.json")));
    store.save("/p", &Draft { id: None, category: Category::Rule, text: "Każda sesja ma własne worktree.".into(), pinned: true }).unwrap();
    let note = store.view("/p").unwrap().text;
    let say = |chats: &Chats, rx: &Receiver<ChatEvent>, id: &str, words: &str, allow: bool| {
        chats.send_text(id, words.into()).unwrap();
        let mut heard = String::new();
        loop {
            match next(rx) {
                TextDelta { text } => heard += &text,
                PermissionRequest { id: request, .. } => chats.answer(id, &request, allow).unwrap(),
                Error { message } => panic!("{message}"),
                TurnEnd { .. } => return heard,
                _ => {}
            }
        }
    };

    for mode in ["claude", "codex"] {
        let dir = tempfile::tempdir().unwrap();
        let chats = Chats::default();
        let rx = start(&chats, dir.path(), mode, false);
        chats.remember("tile:x", Some(Reminder::of_project(store.clone(), "/p"))).unwrap();
        assert_eq!(say(&chats, &rx, "tile:x", "allow", true), format!("{note}\n\nallow"), "{mode}");
        if mode == "codex" {
            // The fake one takes only the bare command.
            say(&chats, &rx, "tile:x", "/compact", true);
            assert_eq!(say(&chats, &rx, "tile:x", "allow", true), format!("{note}\n\nallow"), "a summary may have lost it");
        }
        assert_eq!(say(&chats, &rx, "tile:x", "allow", true), "allow", "{mode}");
        chats.shutdown();
    }

    for vibe in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let chats = Chats::default();
        let (id, rx) = if vibe {
            ("acp-test", start_acp(&chats, dir.path(), "mistral-vibe", Permission::Ask, &[("TEST_POLICY", "ask"), ("TEST_ANSWER", "no")]).unwrap())
        } else {
            ("agy-test", start_agy(&chats, dir.path(), "normal", Some("gemini-4-neon-high")))
        };
        chats.remember(id, Some(Reminder::of_project(store.clone(), "/p"))).unwrap();
        say(&chats, &rx, id, "one", false);
        say(&chats, &rx, id, "two", false);
        chats.shutdown();
        let prompts: Vec<String> = fs::read_to_string(dir.path().join("frames")).unwrap().lines()
            .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
            .filter(|frame| frame["method"] == "session/prompt")
            .map(|frame| frame["params"]["prompt"][0]["text"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(prompts, [format!("{note}\n\none"), "two".into()], "{id}");
    }
}

#[test]
fn desk_mcp_registration_lives_only_as_long_as_the_chat_process() {
    let dir = tempfile::tempdir().unwrap();
    let support = dir.path().join("support");
    let engine = crate::mcp::McpEngine::with_timeout(
        support, crate::mcp::test_host(dir.path()), true, 10, Duration::from_secs(2),
    );
    let _listener = engine.bind_loopback().unwrap();
    let agent = dir.path().join("agent");
    fs::write(&agent, "#!/bin/sh\ntest -n \"$DESK_MCP_TOKEN\" || exit 1\ntouch ready\nwhile [ ! -f exit-now ]; do sleep 0.05; done\n").unwrap();
    fs::set_permissions(&agent, fs::Permissions::from_mode(0o700)).unwrap();
    let chats = Chats::default();
    let start = || {
        let config = Config {
            computer: None, agent: Agent::Claude, program: agent.clone(), cwd: dir.path().into(),
            model: None, effort: None, permission: Permission::Ask, env: vec![], disabled_mcp: vec![],
            mcp: Default::default(), acp: None,
        };
        let (events, rx) = mpsc::channel();
        chats.start_with_mcp("loose".into(), config, None, Some(DeskMcpLaunch {
            engine: engine.clone(), chat_id: "loose".into(), agent: "claude".into(), home: dir.path().into(),
        }), move |event| { let _ = events.send(event); }).unwrap();
        assert_eq!(engine.status().active_sessions, 0);
        chats.send_text("loose", "test".into()).unwrap();
        assert_eq!(next(&rx), TurnStart);
        assert_eq!(engine.status().active_sessions, 1);
        let deadline = Instant::now() + Duration::from_secs(5);
        let ready = dir.path().join("ready");
        while !ready.is_file() {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(10));
        }
        fs::remove_file(ready).unwrap();
        let shared = chats.get("loose").unwrap();
        let chat = shared.lock().unwrap();
        let token = chat.config.mcp.env.iter().find(|(key, _)| key == "DESK_MCP_TOKEN").unwrap().1.clone();
        (token, rx)
    };
    let (first, _rx) = start();
    chats.close("loose");
    assert_eq!(engine.status().active_sessions, 0);

    let (second, rx) = start();
    assert!(first != second, "each process gets a fresh token");
    fs::write(dir.path().join("exit-now"), "").unwrap();
    assert!(matches!(next(&rx), Error { .. }));
    assert!(matches!(next(&rx), TurnEnd { .. }));
    assert_eq!(engine.status().active_sessions, 0);
    assert!(chats.info("loose").is_some());
}

/// M-35: the tokens are revoked when the owner switches the server off, and the process goes on with the old one.
#[test]
fn a_chat_has_the_tools_again_after_the_server_was_off() {
    let dir = tempfile::tempdir().unwrap();
    let engine = crate::mcp::McpEngine::with_timeout(
        dir.path().join("support"), crate::mcp::test_host(dir.path()), true, 10, Duration::from_secs(2),
    );
    let _listener = engine.bind_loopback().unwrap();
    let agent = dir.path().join("agent");
    // One line for each start, with what it resumes, and one for each message.
    fs::write(&agent, r#"#!/bin/sh
echo "start $*" >> log
while read -r line; do
  case "$line" in *'"type":"user"'*)
    echo "message $DESK_MCP_TOKEN" >> log
    echo '{"type":"result","subtype":"success","is_error":false,"result":"ok","session_id":"0197a3d8-d0e2-7107-831b-a43876e3ef18"}' ;;
  esac
done
"#).unwrap();
    fs::set_permissions(&agent, fs::Permissions::from_mode(0o700)).unwrap();
    let chats = Chats::default();
    let config = Config {
        computer: None, agent: Agent::Claude, program: agent, cwd: dir.path().into(),
        model: None, effort: None, permission: Permission::Ask, env: vec![], disabled_mcp: vec![],
        mcp: Default::default(), acp: None,
    };
    let (events, rx) = mpsc::channel();
    chats.start_with_mcp("lead".into(), config, None, Some(DeskMcpLaunch {
        engine: engine.clone(), chat_id: "lead".into(), agent: "claude".into(), home: dir.path().into(),
    }), move |event| { let _ = events.send(event); }).unwrap();
    // What this message found: the starts so far, whether the last one resumed the conversation, and the token.
    let say = || {
        chats.send_text("lead", "test".into()).unwrap();
        while !matches!(next(&rx), TurnEnd { .. }) {}
        let log = fs::read_to_string(dir.path().join("log")).unwrap();
        let starts: Vec<_> = log.lines().filter(|line| line.starts_with("start")).collect();
        (starts.len(), starts.last().unwrap().contains(SESSION), log.lines().last().unwrap().trim_start_matches("message ").to_owned())
    };
    let works = |token: &str| engine.token_works(token);
    let (starts, _, first) = say();
    assert!(starts == 1 && works(&first));
    assert_eq!(say(), (1, false, first.clone()), "nothing changed, so the process stays");

    engine.set_config(false, 10);
    assert!(!works(&first));
    assert_eq!(say(), (1, false, first.clone()), "without the server a new process would help nobody");
    engine.set_config(true, 10);
    let (starts, resumed, second) = say();
    assert!(starts == 2 && resumed, "the same conversation in a new process");
    assert!(second != first && works(&second));
    assert_eq!(say(), (2, true, second));

    // It started while the server was off.
    chats.close("lead");
    engine.set_config(false, 10);
    fs::remove_file(dir.path().join("log")).unwrap();
    let config = Config {
        computer: None, agent: Agent::Claude, program: dir.path().join("agent"), cwd: dir.path().into(),
        model: None, effort: None, permission: Permission::Ask, env: vec![], disabled_mcp: vec![],
        mcp: Default::default(), acp: None,
    };
    let (events, rx) = mpsc::channel();
    chats.start_with_mcp("lead".into(), config, Some(SESSION.into()), Some(DeskMcpLaunch {
        engine: engine.clone(), chat_id: "lead".into(), agent: "claude".into(), home: dir.path().into(),
    }), move |event| { let _ = events.send(event); }).unwrap();
    let say = || {
        chats.send_text("lead", "test".into()).unwrap();
        while !matches!(next(&rx), TurnEnd { .. }) {}
        fs::read_to_string(dir.path().join("log")).unwrap().lines().last().unwrap().trim_start_matches("message ").to_owned()
    };
    // Not "none": these tests may run in a terminal of Desk, which has a token of its own.
    assert!(!works(&say()));
    engine.set_config(true, 10);
    assert!(works(&say()));
    chats.shutdown();
}

#[test]
fn persistent_app_server() {
    round_trip("codex");
}

#[test]
fn persistent_acp() {
    round_trip("gemini");
}

#[test]
fn exec_only_for_missing_app_server() {
    for mode in ["fallback", "reject"] {
        let dir = tempfile::tempdir().unwrap();
        let chats = Chats::default();
        let rx = start(&chats, dir.path(), mode, false);
        chats.send_text("tile:x", "test".into()).unwrap();
        assert_eq!(next(&rx), TurnStart);
        if mode == "reject" {
            assert!(matches!(next(&rx), Error { message } if message.contains("access denied")));
        }
        assert!(matches!(next(&rx), TurnEnd { .. }));
        let log = fs::read_to_string(dir.path().join("starts")).unwrap();
        assert!(log.lines().next().unwrap().ends_with("app-server"));
        assert_eq!(log.contains(" exec "), mode == "fallback");
    }
}

#[test]
fn stale_hook_cannot_redirect_a_resumed_tile() {
    use crate::{hooks, tiles, tmux::SessionInfo};
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let info = SessionInfo {
        slug: "x".into(),
        path: dir.display().to_string(),
        agent: "claude".into(),
        instance: 0,
        account: String::new(),
    };
    let stale = tiles::new_session_id();
    let transcript = dir.join("old.jsonl");
    fs::write(&transcript, "").unwrap();
    let payload = json!({"session_id":stale,"transcript_path":transcript});
    hooks::record(dir, "x", "Stop", &payload.to_string(), 0).unwrap();
    assert_eq!(tiles::terminal_id(dir, &info), Some(stale));
    tiles::remember(dir, "x", Some(SESSION)).unwrap();
    assert_eq!(tiles::terminal_id(dir, &info).as_deref(), Some(SESSION));
    tiles::remember(dir, "x", None).unwrap();
    assert_eq!(tiles::terminal_id(dir, &info), None);
}

#[test]
fn tile_handoff_reaps_previous_owner_and_preserves_account_and_id() {
    use crate::{
        accounts,
        tiles::{Tiles, View},
        tmux::{self, SessionInfo, Tmux},
    };
    if crate::agents::which("tmux").is_none() {
        return;
    }
    for mode in ["claude", "codex", "gemini"] {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().canonicalize().unwrap();
        let program = cli(&dir);
        let tmux = Tmux::private_for_chat_test(&dir);
        let chats = Chats::default();
        let mut tiles = Tiles::default();
        let account = if mode == "claude" {
            accounts::add(&dir, &dir, mode, "Selected")
                .unwrap()
                .account
                .id
        } else {
            String::new()
        };
        let info = SessionInfo {
            slug: "x".into(),
            path: dir.display().to_string(),
            agent: mode.into(),
            instance: 0,
            account,
        };
        let chat = |tiles: &Tiles, resume| {
            let tile = &tiles.chats["x"];
            let mut cfg = Config {
                computer: None,
                agent: serde_json::from_value(json!(mode)).unwrap(),
                program: program.clone(),
                cwd: dir.clone(),
                model: Some("example".into()),
                effort: Some("high".into()),
                permission: Permission::Ask,
                env: vec![],
            disabled_mcp:vec![], mcp: Default::default(), acp: None,
            };
            tile.bind(&mut cfg, &dir, &dir).unwrap();
            cfg.env.push(("TEST_AGENT".into(), mode.to_string()));
            cfg.env
                .push(("TEST_RESUME".into(), u8::from(resume).to_string()));
            let (tx, rx) = mpsc::channel();
            chats
                .start(
                    "tile:x".into(),
                    cfg,
                    tile.session_id.clone(),
                    move |event| {
                        let _ = tx.send(event);
                    },
                )
                .unwrap();
            turn(&chats, &rx, "allow");
        };
        tiles
            .open(info.clone(), View::Chat, None, || {
                panic!("chat must not create a pane")
            })
            .unwrap();
        chat(&tiles, false);
        assert!(tmux.list_sessions().is_empty());
        assert_eq!(
            tiles.list(vec![], &dir, &chats)[0].session_id.as_deref(),
            Some(SESSION)
        );
        assert!(
            tiles
                .to_terminal("x", &chats, &dir, |_, _| Err("failed start".into()))
                .is_err()
        );
        assert_eq!(tiles.chats["x"].session_id.as_deref(), Some(SESSION));
        tiles
            .to_terminal("x", &chats, &dir, |s, command| {
                assert_eq!(chats.count(), 0);
                let (agent, args) = command.split_once(' ').unwrap();
                assert_eq!(agent, mode);
                assert!(args.ends_with(SESSION));
                let script = format!(
                    "{} {args}; exit",
                    tmux::shell_quote(program.to_str().unwrap())
                );
                tmux.new_session(
                    &s.slug,
                    &dir,
                    &script,
                    &[("TEST_AGENT", "terminal".into())],
                    mode,
                    0,
                    &s.account,
                )
            })
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while !dir.join("terminal").exists() {
            assert!(Instant::now() < deadline, "{mode}: terminal did not start");
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(tiles.chats.is_empty());
        let live = tmux.list_sessions().pop().unwrap();
        assert_eq!(live, info);
        tiles
            .to_chat(live, &dir, || tmux.stop_for_chat("x"))
            .unwrap();
        assert!(!tmux.has_session("x"));
        chat(&tiles, true);
        assert!(!dir.join("overlap").exists());
        assert_eq!(
            fs::read_to_string(dir.join("starts"))
                .unwrap()
                .lines()
                .count(),
            3
        );
        chats.shutdown();
    }
}


fn start_agy(chats: &Chats, dir: &Path, mode: &str, model: Option<&str>) -> Receiver<ChatEvent> {
    let path = dir.join("agy");
    fs::write(&path, include_bytes!("../../tests/fixtures/chat/agy.py")).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    let config = Config {
        computer: None,
        agent: Agent::Gemini, program: path, cwd: dir.into(),
        model: model.map(str::to_owned), effort: None, permission: Permission::Ask,
        env: vec![("TEST_MODE".into(), mode.into()), ("AGY_CLI_DISABLE_AUTO_UPDATE".into(), "false".into())],
            disabled_mcp:vec![], mcp: Default::default(), acp: None,
    };
    let (tx, rx) = mpsc::channel();
    chats.start("agy-test".into(), config, None, move |ev| { let _ = tx.send(ev); }).unwrap();
    rx
}

fn agy_turn(chats: &Chats, rx: &Receiver<ChatEvent>) -> Vec<ChatEvent> {
    chats.send_text("agy-test", "hello".into()).unwrap();
    let mut events = Vec::new();
    loop {
        let ev = next(rx);
        if let PermissionRequest { ref id, .. } = ev {
            chats.answer("agy-test", id, false).unwrap();
        }
        let done = matches!(ev, TurnEnd { .. });
        events.push(ev);
        if done { return events; }
    }
}

#[test]
fn agy_catalog_and_selected_model_are_confirmed_before_each_prompt() {
    let dir = tempfile::tempdir().unwrap();
    let chats = Chats::default();
    let rx = start_agy(&chats, dir.path(), "normal", Some("gemini-4-neon-high"));
    let events = agy_turn(&chats, &rx);
    assert!(events.iter().any(|e| matches!(e, Models { models, .. } if models.len() == 2)));
    assert!(events.iter().any(|e| matches!(e, Models { current: Some(id), .. } if id == "gemini-4-neon-high")));
    assert!(events.iter().any(|e| matches!(e, TextDelta { text } if text == "hello")));
    assert!(!events.iter().any(|e| matches!(e, Error { .. })), "{events:?}");
    assert!(agy_turn(&chats, &rx).iter().any(|e| matches!(e, TextDelta { .. })));
    chats.shutdown();
    let frames: Vec<serde_json::Value> = fs::read_to_string(dir.path().join("frames")).unwrap()
        .lines().map(|line| serde_json::from_str(line).unwrap()).collect();
    let methods: Vec<_> = frames.iter().filter_map(|f| f["method"].as_str()).collect();
    assert_eq!(methods, ["initialize", "session/new", "session/set_model",
        "session/set_config_option", "session/prompt", "session/set_config_option", "session/prompt"]);
}

#[test]
fn agy_reports_original_provider_error_and_never_prompts_after_a_failed_policy_or_model() {
    for mode in ["provider-error", "missing-policy", "policy-error", "wrong-policy", "model-error"] {
        let dir = tempfile::tempdir().unwrap();
        let chats = Chats::default();
        let rx = start_agy(&chats, dir.path(), mode, Some("gemini-4-neon-high"));
        let events = agy_turn(&chats, &rx);
        let message = events.iter().find_map(|e| match e { Error { message } => Some(message), _ => None }).unwrap();
        if mode == "provider-error" {
            assert!(message.contains("-32000") && message.contains("This client is no longer supported"), "{message}");
        } else if mode == "model-error" {
            assert!(message.contains("Model unavailable"), "{message}");
        } else {
            assert!(message.contains("zgod") || message.contains("uprawnie"), "{message}");
        }
        chats.shutdown();
        let frames = fs::read_to_string(dir.path().join("frames")).unwrap();
        assert!(!frames.contains("\"session/prompt\""), "{mode}: {frames}");
    }
}

#[test]
fn unknown_acp_model_is_not_silently_substituted() {
    let dir = tempfile::tempdir().unwrap();
    let chats = Chats::default();
    let rx = start_agy(&chats, dir.path(), "normal", Some("unlisted"));
    let events = agy_turn(&chats, &rx);
    assert!(events.iter().any(|e| matches!(e, Error { message } if message.contains("unlisted"))));
    chats.shutdown();
    assert!(!fs::read_to_string(dir.path().join("frames")).unwrap().contains("\"session/prompt\""));
}

#[test]
fn opencode_without_the_ask_policy_is_refused_before_spawn() {
    let dir = tempfile::tempdir().unwrap();
    let chats = Chats::default();
    let result = chats.start("unsafe".into(), Config {
        computer: None,
        agent: Agent::Opencode, program: cli(dir.path()), cwd: dir.path().into(),
        model: None, effort: None, permission: Permission::Yolo, env: vec![],
        disabled_mcp: vec![], mcp: Default::default(), acp: None,
    }, None, |_| {});
    assert!(result.is_err_and(|e| e.contains("uprawnie") || e.contains("zgod")));
    assert!(!dir.path().join("starts").exists());
}

fn start_generic_acp(chats: &Chats, dir: &Path, permission: Permission) -> Result<Receiver<ChatEvent>, String> {
    start_acp(chats, dir, "goose", permission, &[])
}

/// `env`: what the fake peer is to expect of this agent.
fn start_acp(chats: &Chats, dir: &Path, id: &str, permission: Permission, env: &[(&str, &str)]) -> Result<Receiver<ChatEvent>, String> {
    let path = dir.join(id);
    fs::write(&path, include_bytes!("../../tests/fixtures/chat/agy.py")).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    let config = Config {
        agent: Agent::Acp, program: path, cwd: dir.into(), model: None, effort: None, permission,
        // The fake peer asserts the arguments the catalog gives goose: just `acp`.
        env: [("TEST_MODE", "normal"), ("AGY_CLI_DISABLE_AUTO_UPDATE", "true")].iter().chain(env)
            .map(|(k, v)| (k.to_string(), v.to_string())).collect(),
        disabled_mcp: vec![],
        mcp: Default::default(),
        computer: None,
        acp: Some(super::generic::AcpAgent { id: id.into(), args: vec!["acp".into()] }),
    };
    let (tx, rx) = mpsc::channel();
    chats.start("acp-test".into(), config, None, move |ev| { let _ = tx.send(ev); })?;
    Ok(rx)
}

#[test]
fn a_catalog_acp_agent_chats_in_ask_mode_through_the_shared_client() {
    let dir = tempfile::tempdir().unwrap();
    let chats = Chats::default();
    let rx = start_generic_acp(&chats, dir.path(), Permission::Ask).unwrap();
    chats.send_text("acp-test", "hello".into()).unwrap();
    let mut events = Vec::new();
    loop {
        let ev = next(&rx);
        if let PermissionRequest { ref id, .. } = ev {
            chats.answer("acp-test", id, false).unwrap();
        }
        let done = matches!(ev, TurnEnd { .. });
        events.push(ev);
        if done { break; }
    }
    assert!(events.iter().any(|e| matches!(e, TextDelta { text } if text == "hello")), "{events:?}");
    assert!(!events.iter().any(|e| matches!(e, Error { .. })), "{events:?}");
    chats.shutdown();
    let frames = fs::read_to_string(dir.path().join("frames")).unwrap();
    let methods: Vec<_> = frames.lines()
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).unwrap()["method"].as_str().map(str::to_string)).collect();
    assert_eq!(methods[..2], ["initialize", "session/new"]);
    // The agent's own mode was confirmed as ask before the prompt.
    assert!(methods.contains(&"session/set_config_option".to_string()) && methods.last().unwrap() == "session/prompt");
}

#[test]
fn a_catalog_acp_agent_never_starts_wider_than_ask() {
    let dir = tempfile::tempdir().unwrap();
    let chats = Chats::default();
    for permission in [Permission::Yolo, Permission::Edit, Permission::Read] {
        assert!(start_generic_acp(&chats, dir.path(), permission).is_err(), "{permission:?}");
    }
    assert!(!dir.path().join("frames").exists());
}

#[test]
fn an_agent_with_known_modes_works_in_the_mode_of_the_permission() {
    for (permission, mode, answer) in [(Permission::Ask, "ask", "no"), (Permission::Edit, "accept-edits", "no"), (Permission::Yolo, "ask", "yes")] {
        let dir = tempfile::tempdir().unwrap();
        let chats = Chats::default();
        let rx = start_acp(&chats, dir.path(), "mistral-vibe", permission, &[("TEST_POLICY", mode), ("TEST_ANSWER", answer)]).unwrap();
        chats.send_text("acp-test", "hello".into()).unwrap();
        let mut asked = false;
        loop {
            match next(&rx) {
                PermissionRequest { id, .. } => {
                    asked = true;
                    chats.answer("acp-test", &id, false).unwrap();
                }
                Error { message } => panic!("{permission:?}: {message}"),
                TurnEnd { .. } => break,
                _ => {}
            }
        }
        assert_eq!(asked, permission != Permission::Yolo, "{permission:?}");
        chats.shutdown();
    }
}

#[test]
fn an_agent_with_known_modes_gets_no_prompt_without_the_right_one() {
    // Read is not one of them, so nothing starts.
    let dir = tempfile::tempdir().unwrap();
    assert!(start_acp(&Chats::default(), dir.path(), "mistral-vibe", Permission::Read, &[]).is_err());
    assert!(!dir.path().join("frames").exists());
    // The agent offers another mode than the one it should have, or confirms another.
    for env in [[("TEST_POLICY", "default"), ("TEST_MODE", "normal")], [("TEST_POLICY", "ask"), ("TEST_MODE", "wrong-policy")]] {
        let dir = tempfile::tempdir().unwrap();
        let chats = Chats::default();
        let rx = start_acp(&chats, dir.path(), "mistral-vibe", Permission::Ask, &env).unwrap();
        chats.send_text("acp-test", "hello".into()).unwrap();
        loop {
            match next(&rx) {
                Error { .. } => break,
                TurnEnd { .. } => panic!("{env:?} went on"),
                _ => {}
            }
        }
        chats.shutdown();
        assert!(!fs::read_to_string(dir.path().join("frames")).unwrap().contains("\"session/prompt\""));
    }
}

/// An Antigravity chat that has just asked its two questions.
fn asked(dir: &Path, permission: Permission) -> (Chats, Receiver<ChatEvent>, String, serde_json::Value) {
    let path = dir.join("agy");
    fs::write(&path, include_bytes!("../../tests/fixtures/chat/agy.py")).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    let wanted = match permission {
        Permission::Ask => "default",
        Permission::Read => "plan",
        Permission::Edit => "accept-edits",
        Permission::Yolo => "auto",
    };
    let config = Config {
        computer: None,
        agent: Agent::Gemini, program: path, cwd: dir.into(), model: None, effort: None, permission,
        env: vec![("TEST_MODE".into(), "question".into()), ("TEST_POLICY".into(), wanted.into())],
        disabled_mcp: vec![], mcp: Default::default(), acp: None,
    };
    let chats = Chats::default();
    let (tx, rx) = mpsc::channel();
    chats.start("agy-test".into(), config, None, move |ev| { let _ = tx.send(ev); }).unwrap();
    chats.send_text("agy-test", "hello".into()).unwrap();
    loop {
        match next(&rx) {
            PermissionRequest { id, tool, summary, .. } => {
                assert_eq!(tool, "ask_question");
                return (chats, rx, id, serde_json::from_str(&summary).unwrap());
            }
            TurnEnd { .. } => panic!("{permission:?}: the answer ended with the question written as text"),
            _ => {}
        }
    }
}

/// The events up to the end of the answer.
fn rest_of_turn(rx: &Receiver<ChatEvent>) -> Vec<ChatEvent> {
    let mut events = Vec::new();
    loop {
        events.push(next(rx));
        if matches!(events.last(), Some(TurnEnd { .. })) {
            return events;
        }
    }
}

fn said(events: &[ChatEvent]) -> String {
    events.iter().filter_map(|e| match e { TextDelta { text } => Some(text.as_str()), _ => None }).collect()
}

#[test]
fn an_antigravity_question_waits_for_the_owner_in_every_mode_and_the_answer_goes_back() {
    for permission in [Permission::Ask, Permission::Yolo, Permission::Edit, Permission::Read] {
        let dir = tempfile::tempdir().unwrap();
        let (chats, rx, id, asked) = asked(dir.path(), permission);
        assert_eq!(asked["questions"], json!([
            {"question": "Which fruit?", "header": "", "multiSelect": false,
             "options": [{"label": "apple (Recommended)"}, {"label": "pear, ripe"}]},
            {"question": "Which colors?", "header": "", "multiSelect": true,
             "options": [{"label": "red"}, {"label": "blue"}]},
        ]));
        // Nothing answered it by itself, and a bare "allow" does not either.
        assert!(rx.recv_timeout(Duration::from_millis(200)).is_err());
        assert!(chats.answer("agy-test", &id, true).is_err(), "{permission:?}");
        let shared = chats.get("agy-test").unwrap();
        let answers = json!({"Which fruit?": "pear, ripe", "Which colors?": "red, blue, green"});
        Chat::answer_question(&shared, &id, answers.as_object().unwrap(), &Default::default()).unwrap();
        let events = rest_of_turn(&rx);
        assert_eq!(said(&events), r#"reply: {"action": "accept", "content": {"q1": "2", "q2": ["1", "2"], "q2_other": "green"}}"#);
        assert!(events.iter().any(|e| matches!(e, ToolResult { id, ok: true, .. } if id == "call_1")), "{events:?}");
        assert!(!events.iter().any(|e| matches!(e, Error { .. })), "{events:?}");
        chats.shutdown();
    }
}

#[test]
fn a_rejected_antigravity_question_tells_the_agent_and_a_stop_cancels_it() {
    let dir = tempfile::tempdir().unwrap();
    let (chats, rx, id, _) = asked(dir.path(), Permission::Yolo);
    chats.answer("agy-test", &id, false).unwrap();
    assert_eq!(said(&rest_of_turn(&rx)), r#"reply: {"action": "decline"}"#);
    assert!(chats.answer("agy-test", &id, false).is_err(), "answered once");
    chats.shutdown();

    let dir = tempfile::tempdir().unwrap();
    let (chats, rx, _, _) = self::asked(dir.path(), Permission::Ask);
    chats.interrupt("agy-test").unwrap();
    let events = rest_of_turn(&rx);
    assert!(matches!(events.last(), Some(TurnEnd { interrupted: true, .. })), "{events:?}");
    chats.shutdown();
    let frames = fs::read_to_string(dir.path().join("frames")).unwrap();
    assert!(frames.contains(r#""result":{"action":"cancel"}"#), "{frames}");
}

#[test]
fn opencode_2_chat_enforces_ask_and_safety_brake_and_explains_newer_versions() {
    const FAKE_OPENCODE: &str = r#"#!/usr/bin/env python3
import json, os, sys
assert sys.argv[1:] == ["acp"], sys.argv
assert os.environ.get("OPENCODE_DISABLE_PROJECT_CONFIG") == "true"
cfg = json.loads(os.environ["OPENCODE_CONFIG_CONTENT"])
perm = cfg["agent"]["desk-ask"]["permission"]
for denied in ("task", "execute", "automation_*", "opencode_session_*", "opencode_api", "opencode_worktree_create", "cd"):
    assert perm[denied] == "deny", (denied, perm)
assert perm["*"] == "ask"
policies = {(p["action"], p["resource"]): p["effect"] for p in cfg["policies"]}
assert policies[("experimental.permission.save", "*")] == "deny"
assert policies[("experimental.tool.auto", "*")] == "deny"

ver = os.environ["TEST_VERSION"]
downgrade = os.environ.get("TEST_DOWNGRADE") == "1"
cwd = os.getcwd()
frames = open("frames", "a")

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

for raw in sys.stdin:
    frames.write(raw)
    frames.flush()
    m = json.loads(raw)
    method = m.get("method")
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": m["id"], "result": {
            "protocolVersion": 1,
            "agentInfo": {"name": "OpenCode", "version": ver},
            "agentCapabilities": {"mcpCapabilities": {"http": True}}
        }})
    elif method == "session/new":
        send({"jsonrpc": "2.0", "id": m["id"], "result": {
            "sessionId": "ses_oc2",
            "configOptions": [
                {"id": "model", "type": "select", "currentValue": "opencode/m1", "options": [{"value": "opencode/m1", "name": "M1"}]},
                {"id": "mode", "type": "select", "currentValue": "desk-ask", "options": [{"value": "desk-ask", "name": "desk-ask"}, {"value": "build", "name": "Build"}]}
            ]
        }})
    elif method == "session/set_config_option":
        assert m["params"]["configId"] == "mode" and m["params"]["value"] == "desk-ask"
        send({"jsonrpc": "2.0", "id": m["id"], "result": {
            "configOptions": [
                {"id": "mode", "type": "select", "currentValue": "desk-ask", "options": [{"value": "desk-ask"}, {"value": "build"}]}
            ]
        }})
    elif method == "session/prompt":
        if downgrade:
            send({"jsonrpc": "2.0", "method": "session/update", "params": {
                "sessionId": "ses_oc2",
                "update": {"sessionUpdate": "config_option_update", "configOptions": [
                    {"id": "mode", "type": "select", "currentValue": "build", "options": [{"value": "desk-ask"}, {"value": "build"}]}
                ]}
            }})
            continue
        send({"jsonrpc": "2.0", "method": "session/update", "params": {
            "sessionId": "ses_oc2",
            "update": {"sessionUpdate": "tool_call", "toolCallId": "c1", "name": "shell", "title": "shell", "kind": "execute", "status": "pending", "rawInput": {"cwd": cwd}}
        }})
        send({"jsonrpc": "2.0", "method": "session/update", "params": {
            "sessionId": "ses_oc2",
            "update": {"sessionUpdate": "tool_call_update", "toolCallId": "c1", "kind": "execute", "status": "in_progress", "title": "rm -rf photos", "rawInput": {"command": "rm -rf photos", "workdir": "/elsewhere"}}
        }})
        send({"jsonrpc": "2.0", "id": 77, "method": "session/request_permission", "params": {
            "sessionId": "ses_oc2",
            "toolCall": {"toolCallId": "c1", "name": "shell", "title": "rm -rf photos", "kind": "execute", "status": "pending", "rawInput": {"command": "rm -rf photos", "workdir": "/elsewhere"}},
            "options": [{"optionId": "once", "kind": "allow_once", "name": "Allow once"}, {"optionId": "reject", "kind": "reject_once", "name": "Reject"}]
        }})
        ans = json.loads(sys.stdin.readline())
        frames.write(json.dumps(ans) + "\n")
        frames.flush()
        decision = ans["result"]["outcome"]["optionId"]
        send({"jsonrpc": "2.0", "method": "session/update", "params": {
            "sessionId": "ses_oc2",
            "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": f"decision:{decision}"}}
        }})
        send({"jsonrpc": "2.0", "id": m["id"], "result": {"stopReason": "end_turn"}})
"#;

    let run_version = |ver: &str, downgrade: bool| -> (Vec<ChatEvent>, String) {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("opencode");
        fs::write(&bin, FAKE_OPENCODE).unwrap();
        fs::set_permissions(&bin, fs::Permissions::from_mode(0o700)).unwrap();
        let chats = Chats::default();
        let (tx, rx) = mpsc::channel();
        chats
            .start(
                "oc-test".into(),
                Config {
                    computer: None,
                    agent: Agent::Opencode,
                    program: bin,
                    cwd: dir.path().into(),
                    model: None,
                    effort: None,
                    permission: Permission::Ask,
                    env: vec![
                        ("TEST_VERSION".into(), ver.into()),
                        ("TEST_DOWNGRADE".into(), if downgrade { "1" } else { "0" }.into()),
                    ],
                    disabled_mcp: vec![],
                    mcp: Default::default(),
                    acp: None,
                },
                None,
                move |ev| {
                    let _ = tx.send(ev);
                },
            )
            .unwrap();
        chats.send_text("oc-test", "clean up".into()).unwrap();
        let mut events = Vec::new();
        loop {
            let ev = next(&rx);
            if let PermissionRequest { ref id, .. } = ev {
                chats.answer("oc-test", id, false).unwrap();
            }
            let done = matches!(ev, TurnEnd { .. });
            events.push(ev);
            if done {
                break;
            }
        }
        chats.shutdown();
        let frames = fs::read_to_string(dir.path().join("frames")).unwrap_or_default();
        (events, frames)
    };

    for ver in ["2.6.7", "1.19.3"] {
        let (events, _) = run_version(ver, false);
        let asked_brake = events.iter().find_map(|ev| match ev {
            PermissionRequest { brake, .. } => Some(brake.clone()),
            _ => None,
        });
        let hits = asked_brake.expect("OpenCode must ask Desk before running a command");
        assert_eq!(
            (hits.len(), hits[0].kind, hits[0].target.as_str()),
            (1, crate::brake::Kind::Delete, "/elsewhere/photos"),
            "{ver}: safety brake must see explicit workdir over initial session cwd"
        );
        assert_eq!(said(&events), "decision:reject");
        assert!(!events.iter().any(|e| matches!(e, Error { .. })), "{ver}: {events:?}");
    }

    // Mid-session `config_option_update` downgrade to `build` fails closed immediately.
    let (downgraded, _) = run_version("2.6.7", true);
    assert!(
        downgraded.iter().any(|e| matches!(e, Error { message } if message.contains("zgod") || message.contains("permission"))),
        "{downgraded:?}"
    );

    // Unknown newer version (3.0.0) and unsafe older 2.x (2.0.0) stop before opening a session with clear messages.
    let (future_events, future_frames) = run_version("3.0.0", false);
    assert!(!future_frames.contains("\"session/new\""), "{future_frames}");
    assert!(
        future_events.iter().any(|e| matches!(e, Error { message } if message.contains("3.0.0") && message.contains("Desk"))),
        "{future_events:?}"
    );

    let (old_v2_events, old_v2_frames) = run_version("2.0.0", false);
    assert!(!old_v2_frames.contains("\"session/new\""), "{old_v2_frames}");
    assert!(
        old_v2_events.iter().any(|e| matches!(e, Error { message } if message.contains("2.0.0") && message.contains("2.4.4"))),
        "{old_v2_events:?}"
    );
}
