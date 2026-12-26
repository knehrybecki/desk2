use super::*;

const NOW: u64 = 1_000 * SECOND;

/// A computer that is made up: what each process is, by its number.
#[derive(Default)]
struct Fake {
    args: HashMap<u32, Vec<String>>,
    fed: HashSet<u32>,
    marks: HashMap<u32, String>,
    folders: HashMap<u32, PathBuf>,
    sessions: HashMap<u32, u32>,
}

impl Read for Fake {
    fn args(&self, pid: u32) -> Option<Vec<String>> { self.args.get(&pid).cloned() }
    fn fed(&self, pid: u32) -> bool { self.fed.contains(&pid) }
    fn mark(&self, pid: u32) -> Option<String> { self.marks.get(&pid).cloned() }
    fn folder(&self, pid: u32) -> Option<PathBuf> { self.folders.get(&pid).cloned() }
    fn session(&self, pid: u32) -> Option<u32> { self.sessions.get(&pid).copied() }
}

impl Fake {
    fn with(mut self, pid: u32, args: &[&str]) -> Self {
        self.args.insert(pid, args.iter().map(ToString::to_string).collect());
        self
    }
}

fn p(pid: u32, parent: u32, group: u32) -> Proc {
    Proc { id: Id { pid, start: u64::from(pid) * SECOND / 10 }, parent, group, own: true }
}

fn terminal(owner: &str, pid: u32) -> Root {
    Root { owner: owner.into(), pid, agent: None, told: false }
}

fn rows(state: &State) -> Vec<(String, &str, bool, Stage)> {
    let mut rows: Vec<_> = state.rows.iter().map(|row| (name_of(&row.command), row.owner.as_str(), row.known, row.stage)).collect();
    rows.sort_by(|a, b| a.0.cmp(&b.0));
    rows
}

const FRAME: &str = "source /Users/x/.claude/shell-snapshots/snapshot-zsh-1.sh 2>/dev/null || true && eval 'cd /w && pnpm dev --filter '\\''shop'\\''' < /dev/null && pwd -P >| /tmp/claude-1-cwd";

/// A terminal (100) with Claude (110), and one command of it (200) that runs a server (201).
fn claude() -> (Fake, Vec<Proc>) {
    let read = Fake::default().with(100, &["-zsh"]).with(110, &["claude"]).with(200, &["/bin/zsh", "-c", FRAME]).with(201, &["node", "vite"]);
    (read, vec![p(100, 1, 100), p(110, 100, 110), p(200, 110, 200), p(201, 200, 200)])
}

#[test]
fn a_command_is_told_from_the_helpers_of_an_agent() {
    let args = |args: &[&str]| args.iter().map(ToString::to_string).collect::<Vec<_>>();
    assert_eq!(given(&args(&["/bin/zsh", "-c", FRAME]), true).as_deref(), Some("cd /w && pnpm dev --filter 'shop'"));
    assert_eq!(given(&args(&["/bin/sh", "-c", "exec 3<&0; \"$@\" & wait", "sh", "git"]), true), None);
    assert_eq!(given(&args(&["/bin/zsh", "-lc", "cargo test"]), false).as_deref(), Some("cargo test"));
    assert_eq!(given(&args(&["bash", "--noprofile", "-c", "make"]), false).as_deref(), Some("make"));
    assert_eq!(given(&args(&["/bin/sh", "/usr/local/bin/tool"]), false), None);
    assert_eq!(given(&args(&["node", "-c", "x"]), false), None);
    assert_eq!(name_of("cd /w && cd shop && pnpm   dev"), "pnpm dev");
    assert_eq!([agent(&args(&["/opt/bin/claude"])), agent(&args(&["node", "/lib/bin/codex.js"])), agent(&args(&["node", "server.js"])), agent(&args(&["-zsh"]))], [Some(true), Some(false), None, None]);
    assert!(spared(&args(&["tmux: server"])) && spared(&args(&["/usr/bin/tmux", "new"])) && !spared(&args(&["node", "tmux"])));
}

#[test]
fn a_command_in_a_terminal_has_a_row_and_what_it_leaves_behind_keeps_its_session() {
    let (mut read, mut table) = claude();
    let mut state = State::default();
    state.look(&[terminal("shop", 100)], &table, NOW, &read);
    assert_eq!(rows(&state), [("pnpm dev --filter 'shop'".into(), "shop", true, Stage::Running)]);
    assert!(state.owners.contains("shop"));

    // The shell has ended, and two servers without a parent stay in its group: each has a row.
    read = read.with(202, &["python3", "-m", "http.server"]);
    table = vec![p(100, 1, 100), p(110, 100, 110), p(201, 1, 200), p(202, 1, 200)];
    state.look(&[terminal("shop", 100)], &table, NOW, &read);
    let open = |state: &State| rows(state).into_iter().filter(|row| row.3 == Stage::Running).map(|row| (row.0, row.2)).collect::<Vec<_>>();
    assert_eq!(open(&state), [("node vite".into(), true), ("python3 -m http.server".into(), true)]);

    // Also when the agent is gone.
    table = vec![p(201, 1, 200), p(202, 1, 200)];
    state.look(&[], &table, NOW, &read);
    assert_eq!(open(&state).len(), 2);
    assert!(state.rows.iter().all(|row| row.owner == "shop"));

    // The same numbers with another start are not they.
    table = vec![Proc { id: Id { pid: 200, start: NOW - 20 * SECOND }, ..p(200, 1, 200) }];
    state.look(&[], &table, NOW, &read);
    assert!(open(&state).is_empty() && state.groups.is_empty());
}

#[test]
fn a_chat_that_tells_about_its_commands_has_only_what_they_left_behind() {
    let (read, table) = claude();
    let chat = || [Root { owner: "seschat:shop".into(), pid: 110, agent: Some(true), told: true }];
    let mut state = State::default();
    state.look(&chat(), &table, NOW, &read);
    assert!(state.rows.is_empty());
    state.look(&chat(), &[p(110, 1, 110), p(201, 1, 200)], NOW, &read);
    assert_eq!(rows(&state), [("node vite".into(), "seschat:shop", true, Stage::Running)]);
}

#[test]
fn a_reading_says_nothing_about_what_began_after_it() {
    let (read, table) = claude();
    let mut state = State::default();
    let agent = Proc { id: Id { pid: 110, start: NOW + 1 }, ..p(110, 1, 110) };
    let shell = Proc { id: Id { pid: 200, start: NOW + 2 }, ..p(200, 110, 200) };
    let left = Proc { id: Id { pid: 201, start: NOW + 3 }, ..p(201, 1, 200) };
    state.chats.push((Root { owner: "talk".into(), pid: 110, agent: Some(true), told: true }, agent.id));
    state.hosts.insert(110, Host { owner: "talk".into(), group: 110, claude: true, told: true });
    state.born(110, &shell, &read);
    state.look(&[], &table[..1], NOW, &read);
    assert!(state.hosts.contains_key(&110) && state.groups.contains_key(&200));
    // The shell is gone in the next one, and its server is still known.
    state.look(&[], &[table[0], agent, left], NOW + 20 * SECOND, &read);
    assert_eq!(rows(&state), [("node vite".into(), "talk", true, Stage::Running)]);
    state.look(&[], &table[..1], NOW + 30 * SECOND, &read);
    assert!(state.hosts.is_empty() && state.chats.is_empty() && state.groups.is_empty());
}

#[test]
fn what_desk_does_not_recognize_has_no_button_and_a_server_of_tools_no_row() {
    let mut read = Fake::default().with(100, &["-zsh"]).with(110, &["codex"])
        .with(200, &["helper", "--watch"])
        .with(210, &["node", "mcp-server"])
        .with(220, &["/bin/zsh", "-c", "make all"])
        .with(230, &["/bin/zsh", "-c", "tail -f log"]);
    read.fed.extend([210, 230]);
    // 220 works in the group of the agent itself.
    let table = [p(100, 1, 100), p(110, 100, 110), p(200, 110, 200), p(210, 110, 210), p(220, 110, 110), p(230, 110, 230)];
    let mut state = State::default();
    state.look(&[terminal("shop", 100)], &table, NOW, &read);
    assert_eq!(rows(&state).iter().map(|row| (row.0.as_str(), row.2)).collect::<Vec<_>>(), [("helper --watch", false), ("make all", false), ("zsh -c tail -f log", false)]);
    for row in &state.rows {
        assert!(state.target(&row.key, &table, &read).is_err(), "{}", row.command);
    }
}

#[test]
fn a_guess_is_shown_without_a_button() {
    let mut read = Fake::default().with(100, &["-zsh"]).with(110, &["claude"])
        .with(300, &["node", "marked"]).with(301, &["node", "in the folder"]).with(302, &["node", "elsewhere"]).with(303, &["tmux"]).with(304, &["node", "of a gone session"]).with(306, &["sleep", "in the terminal"]);
    read.sessions = HashMap::from([(110, 100), (306, 100)]);
    read.marks = HashMap::from([(300, "shop".into()), (303, "shop".into()), (304, "old".into())]);
    read.folders = HashMap::from([(110, "/work/shop".into()), (301, "/work/shop/api".into()), (302, "/work/other".into())]);
    let table = [p(100, 1, 100), p(110, 100, 110), p(300, 1, 300), p(301, 1, 301), p(302, 1, 302), p(303, 1, 303), p(304, 1, 304), p(306, 1, 306), Proc { own: false, ..p(305, 1, 305) }];
    let mut state = State::default();
    state.look(&[terminal("shop", 100)], &table, NOW, &read);
    assert_eq!(rows(&state), [
        ("node in the folder".into(), NOBODY, false, Stage::Running),
        ("node marked".into(), "shop", false, Stage::Running),
        ("node of a gone session".into(), NOBODY, false, Stage::Running),
        ("sleep in the terminal".into(), "shop", false, Stage::Running),
    ]);
    assert!(state.rows.iter().all(|row| state.target(&row.key, &table, &read).is_err()));
    assert!(!inside(Path::new("/work"), Path::new("/")) && !inside(&crate::env::home().join("x"), &crate::env::home()));
}

#[test]
fn a_signal_reaches_only_the_command_that_was_asked_for() {
    let (mut read, mut table) = claude();
    let roots = [terminal("shop", 100)];
    let mut state = State::default();
    state.look(&roots, &table, NOW, &read);
    let key = state.rows[0].key.clone();
    let ids = |pids: &[u32]| pids.iter().map(|pid| p(*pid, 0, 0).id).collect::<Vec<_>>();
    assert_eq!(state.target(&key, &table, &read), Ok(Target::Group(200, ids(&[200, 201]))));
    assert!(state.target("p:99", &table, &read).is_err());

    // The hard signal takes also what it has started since.
    let mut later = table.clone();
    later.push(p(202, 201, 200));
    read = read.with(202, &["sleep"]);
    assert_eq!(state.rest(Some(200), ids(&[201]), &later, &read), Target::Group(200, ids(&[200, 201, 202])));

    // Somebody else's process, a terminal server or an agent in the group: no signal at all.
    for (stranger, args) in [(Proc { own: false, ..p(203, 1, 200) }, "x"), (p(203, 1, 200), "tmux")] {
        let read = Fake { args: read.args.clone(), ..Default::default() }.with(203, &[args]);
        let mut table = table.clone();
        table.push(stranger);
        assert!(state.target(&key, &table, &read).is_err());
        assert_eq!(state.rest(Some(200), ids(&[201]), &table, &read), Target::Each(ids(&[201])));
    }
    table[0].group = 200;
    assert!(state.target(&key, &table, &read).is_err(), "the terminal is in the group");
    // The number belongs to another process now.
    table = claude().1;
    table[2].id.start += 1;
    assert_eq!(state.target(&key, &table, &read), Ok(Target::Gone));
    table[3].group = 110;
    table[2] = p(200, 110, 110);
    assert!(state.target(&key, &table, &read).is_err(), "it is in the group of the agent now");

    // One of two that stand in one group.
    table = vec![p(100, 1, 100), p(110, 100, 110), p(201, 1, 200), p(202, 201, 200), p(203, 1, 200)];
    read = read.with(203, &["node", "api"]);
    state.look(&roots, &table, NOW, &read);
    let key = state.rows.iter().find(|row| row.command == "node vite").unwrap().key.clone();
    assert_eq!(state.target(&key, &table, &read), Ok(Target::Each(ids(&[201, 202]))));
}

#[test]
fn a_daemon_of_a_command_belongs_to_it_but_never_a_terminal_server() {
    let (read, mut table) = claude();
    let read = read.with(210, &["java", "GradleDaemon"]).with(220, &["tmux", "new", "-d"]).with(221, &["-zsh"]);
    table.extend([p(210, 201, 210), p(220, 201, 220), p(221, 220, 221)]);
    let mut state = State::default();
    state.look(&[terminal("shop", 100)], &table, NOW, &read);
    assert_eq!(state.rows.len(), 1, "they are a part of the command");
    let table = [p(100, 1, 100), p(110, 100, 110), p(210, 1, 210), p(220, 1, 220), p(221, 220, 221)];
    state.look(&[terminal("shop", 100)], &table, NOW, &read);
    let open: Vec<_> = rows(&state).into_iter().filter(|row| row.3 == Stage::Running).map(|row| (row.0, row.2)).collect();
    assert_eq!(open, [("java GradleDaemon".into(), true), ("tmux new -d".into(), false)]);
}

#[test]
fn only_what_worked_long_stays_after_its_end_for_an_hour() {
    let (read, _) = claude();
    let mut state = State::default();
    let young = Proc { id: Id { pid: 200, start: NOW - 5 * SECOND }, ..p(200, 110, 200) };
    let table = [p(100, 1, 100), p(110, 100, 110), young];
    let roots = [terminal("shop", 100)];
    state.look(&roots, &table, NOW, &read);
    assert_eq!(state.rows.len(), 1);
    state.look(&roots, &table[..2], NOW, &read);
    assert!(state.rows.is_empty());
    state.look(&roots, &[table[0], table[1], young], NOW + 100 * SECOND, &read);
    state.look(&roots, &table[..2], NOW + 100 * SECOND, &read);
    assert_eq!(rows(&state)[0].3, Stage::Ended);
    state.look(&roots, &table[..2], NOW + 100 * SECOND + KEPT * 1000, &read);
    assert!(state.rows.is_empty());
}

#[test]
fn the_list_says_whose_agent_desk_sees() {
    let (read, table) = claude();
    let shells = Shells::default();
    let background = Background::default();
    let mut views = vec![];
    shells.add(&mut views, &background);
    assert!(views.is_empty(), "nothing was read yet, so nothing is claimed");
    shells.state().look(&[terminal("shop", 100)], &table, NOW, &read);
    shells.add(&mut views, &background);
    assert_eq!(views.iter().map(|view| (view.chat_id.as_str(), view.tasks.len(), view.seen)).collect::<Vec<_>>(), [(NOBODY, 0, true), ("shop", 1, true)]);
    let task = &views[1].tasks[0];
    assert!(task.process && task.deaf && !task.unsure && !task.told);
    assert!(Shells::is_row(&task.id) && !task.id.contains("200"), "the window never learns the number");
}

/// Real processes, all started here: an "agent" that starts commands in groups of their own.
#[cfg(target_os = "macos")]
#[test]
fn real_commands_are_found_and_one_stop_ends_only_one() {
    use std::io::Write;
    use std::process::{Command, Stdio};
    // Another run of this test has other numbers, so neither touches the other.
    let tag = format!(".{}", std::process::id());
    let script = r#"set -m; read go
        /bin/sh -c 'sleep 7300; true' </dev/null &
        /bin/sh -c 'sleep 7301 & sleep 7302 & sleep 0.05' </dev/null &
        /bin/sh -c 'trap "" TERM; sleep 7303; sleep 7304' </dev/null &
        wait; read end"#;
    let script = &[7300, 7301, 7302, 7303, 7304].iter().fold(script.to_string(), |script, n| script.replace(&n.to_string(), &format!("{n}{tag}")));
    /// Also when the test fails, nothing of it stays.
    struct Tidy(String);
    impl Drop for Tidy {
        fn drop(&mut self) {
            for p in table::all().into_iter().filter(|p| p.own && p.id.pid != std::process::id()) {
                if table::args(p.id.pid).is_some_and(|args| args.iter().any(|arg| arg.contains(&self.0))) { let _ = table::signal(p.id.pid, false, table::KILL); }
            }
        }
    }
    let _tidy = Tidy(tag.clone());
    let mut agent = Command::new("/bin/bash").args(["-c", script]).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
    let pid = agent.id();
    let shells = Shells::default();
    let background = Background::default();
    shells.follow(Vec::new);
    // At once, as a chat does it: no look comes between the start and the first command.
    shells.agent_started("test", pid, false, false);
    let wait = |what: &str, done: &dyn Fn(&State) -> bool| {
        let until = Instant::now() + Duration::from_secs(20);
        while !done(&shells.state()) {
            assert!(Instant::now() < until, "{what}: {:?}", shells.state().rows);
            std::thread::sleep(Duration::from_millis(50));
        }
    };
    let open = |state: &State| {
        let mut open: Vec<_> = state.rows.iter().filter(|row| row.owner == "test" && row.known && row.stage == Stage::Running).map(|row| row.command.replace(&tag, "")).collect();
        open.sort();
        open
    };
    let key = |part: &str| shells.state().rows.iter().find(|row| row.command.contains(part)).unwrap().key.clone();
    let stage = |state: &State, key: &str| state.rows.iter().find(|row| row.key == key).unwrap().stage;

    // It lives for as long as its input is open.
    let mut input = agent.stdin.take().unwrap();
    input.write_all(b"go\n").unwrap();
    wait("all of them", &|state| open(state).len() == 4);
    assert_eq!(open(&shells.state()), ["sleep 7300; true", "sleep 7301", "sleep 7302", "trap \"\" TERM; sleep 7303; sleep 7304"]);

    let (one, stubborn) = (key("7301"), key("7303"));
    let began = Instant::now();
    shells.stop(&[one.clone(), stubborn.clone()], &background);
    wait("one", &|state| stage(state, &one) == Stage::Owner);
    assert!(began.elapsed() < POLITE);
    assert_eq!(open(&shells.state()), ["sleep 7300; true", "sleep 7302"]);
    wait("the one that ignores the polite signal", &|state| stage(state, &stubborn) == Stage::Owner);
    assert!(began.elapsed() >= POLITE);
    assert_eq!(open(&shells.state()), ["sleep 7300; true", "sleep 7302"]);
    assert!(agent.try_wait().unwrap().is_none(), "the agent works on");

    let rest = [key("7300"), key("7302")];
    shells.stop(&rest, &background);
    wait("the rest", &|state| rest.iter().all(|key| stage(state, key) == Stage::Owner));
    drop(input);
    let _ = agent.wait();
}
