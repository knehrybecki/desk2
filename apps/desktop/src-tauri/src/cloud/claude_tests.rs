use super::super::runner::receive_branch;
use super::super::tests::{init_repo, run_git};
use super::*;

fn put(dir: &Path, name: &str, text: &str) {
    let file = dir.join(name);
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(file, text).unwrap();
}

fn snap(repo: &Path, to: &Path) -> Sent {
    let branch = run_git(repo, &["branch", "--show-current"]);
    snapshot(repo, &run_git(repo, &["rev-parse", "HEAD"]), &branch, to).unwrap()
}

fn has_object(repo: &Path, id: &str) -> bool {
    Command::new("git").arg("-C").arg(repo).args(["cat-file", "-e", id]).stderr(std::process::Stdio::null()).status().unwrap().success()
}

/// The hook as the cloud runs it.
fn hook(repo: &Path, part: &str, stdin: &str, most: Option<&str>) -> String {
    let mut cmd = Command::new("sh");
    cmd.arg(repo.join(HOOK_FILE)).arg(part).env("CLAUDE_CODE_REMOTE", "true").env("CLAUDE_PROJECT_DIR", repo);
    if let Some(most) = most {
        cmd.env("DESK_RESULT_MOST", most);
    }
    let mut child = cmd.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).spawn().unwrap();
    let _ = child.stdin.take().unwrap().write_all(stdin.as_bytes());
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    String::from_utf8(out.stdout).unwrap()
}

#[test]
fn only_committed_code_without_secrets_leaves_the_computer() {
    let tmp = tempfile::tempdir().unwrap();
    let (repo, to) = (tmp.path().join("shop"), tmp.path().join("sent"));
    init_repo(&repo);
    put(&repo, "old.txt", "PASSWORD-IN-HISTORY");
    run_git(&repo, &["add", "-A"]);
    run_git(&repo, &["commit", "-qm", "a secret that was removed later"]);
    let removed = run_git(&repo, &["rev-parse", "HEAD:old.txt"]);
    std::fs::remove_file(repo.join("old.txt")).unwrap();

    // Committed, but they must stay: ignored by git now, or a secret by name.
    let committed = [".env", "app/.env.production", "keys/server.pem", "local.json", "infra/prod.tfvars"];
    committed.iter().for_each(|f| put(&repo, f, &format!("SECRET {f}")));
    put(&repo, ".env.example", "KEY=");
    put(&repo, "src/a b ż.txt", "code");
    run_git(&repo, &["add", "-A"]);
    put(&repo, ".gitignore", "local.json\nbuild/\n");
    run_git(&repo, &["add", "-f", ".gitignore"]);
    run_git(&repo, &["commit", "-qm", "all"]);
    run_git(&repo, &["branch", "another"]);
    let secrets: Vec<String> = committed.iter().map(|f| run_git(&repo, &["rev-parse", &format!("HEAD:{f}")])).collect();

    // Not committed: changed, staged, new, ignored.
    put(&repo, "cart.txt", "UNCOMMITTED");
    put(&repo, "staged.txt", "STAGED");
    run_git(&repo, &["add", "staged.txt"]);
    put(&repo, "new.txt", "NEW");
    put(&repo, "build/out.txt", "IGNORED");
    let staged = run_git(&repo, &["rev-parse", ":staged.txt"]);
    let status = run_git(&repo, &["status", "--porcelain"]);

    let sent = snap(&repo, &to);
    let files = run_git(&to, &["-c", "core.quotePath=false", "ls-tree", "-r", "--name-only", "HEAD"]);
    let expected = [".claude/desk-result.sh", ".claude/settings.json", ".env.example", ".gitignore", "cart.txt", "src/a b ż.txt"];
    assert_eq!(files.lines().collect::<Vec<_>>(), expected);
    assert_eq!(run_git(&to, &["show", "HEAD:cart.txt"]), "discount = 2x");
    assert_eq!(sent.left_out.len(), committed.len(), "{:?}", sent.left_out);
    assert_eq!(run_git(&to, &["rev-parse", "HEAD^{tree}"]), sent.tree);

    // Claude Code sends the whole repository: nothing of it may be in there, not even as a loose object.
    assert_eq!(run_git(&to, &["rev-list", "--all", "--count"]), "1");
    assert_eq!(run_git(&to, &["for-each-ref", "--format=%(refname)"]), "refs/heads/main");
    assert_eq!(run_git(&to, &["log", "-1", "--format=%an %ae"]), "Desk desk@localhost");
    assert!(!to.join(".git/objects/info/alternates").exists());
    for id in secrets.iter().chain([&removed, &staged]) {
        assert!(has_object(&repo, id) && !has_object(&to, id), "{id}");
    }
    assert_eq!(run_git(&to, &["status", "--porcelain"]), "");
    assert_eq!(run_git(&to, &["remote"]), "");
    // And the project did not notice.
    assert_eq!(run_git(&repo, &["status", "--porcelain"]), status);
}

#[test]
fn a_worktree_sends_its_own_head() {
    let tmp = tempfile::tempdir().unwrap();
    let (repo, wt) = (tmp.path().join("shop"), tmp.path().join("wt"));
    init_repo(&repo);
    run_git(&repo, &["worktree", "add", "-q", "-b", "feat/x", wt.to_str().unwrap()]);
    put(&wt, "cart.txt", "from the worktree\n");
    run_git(&wt, &["commit", "-qam", "x"]);
    let to = tmp.path().join("sent");
    snap(&wt, &to);
    assert_eq!(run_git(&to, &["show", "feat/x:cart.txt"]), "from the worktree");
}

#[test]
fn secrets_are_known_by_name() {
    for yes in [".env", "a/.ENV", ".env.local", "prod.env", "x/id_ed25519", "cert.PEM", ".netrc", "release.keystore"] {
        assert!(secret(yes), "{yes}");
    }
    for no in [".env.example", ".env.sample", "environment.ts", "src/key.rs", "id_rsa.pub", "keys.md"] {
        assert!(!secret(no), "{no}");
    }
}

#[test]
fn the_settings_of_the_project_stay_and_get_the_hook() {
    let own = json!({"model": "opus", "disableAllHooks": true, "hooks": {"Stop": [{"hooks": [{"type": "command", "command": "mine"}]}]}});
    let all = with_hook(Some(own));
    assert_eq!(all["model"], "opus");
    assert!(all.get("disableAllHooks").is_none());
    assert_eq!(all["hooks"]["Stop"][0]["hooks"][0]["command"], "mine");
    assert_eq!(all["hooks"]["Stop"].as_array().unwrap().len(), 2);
    assert_eq!(with_hook(Some(json!("odd")))["hooks"]["SessionStart"].as_array().unwrap().len(), 1);
}

/// The mode of a file and a link are part of what comes back, and Windows has neither.
#[cfg(unix)]
#[test]
fn what_the_agent_made_comes_back_exactly() {
    let tmp = tempfile::tempdir().unwrap();
    let (repo, to) = (tmp.path().join("shop"), tmp.path().join("sent"));
    init_repo(&repo);
    put(&repo, "gone.txt", "x\n");
    put(&repo, ".env", "SECRET");
    put(&repo, ".gitignore", "out/\n");
    run_git(&repo, &["add", "-A"]);
    run_git(&repo, &["commit", "-qm", "more"]);
    let sent = snap(&repo, &to);
    assert_eq!(hook(&to, "start", "{}", None), "");

    // Some of it committed, some not, as agents do.
    put(&to, "cart.txt", "discount = 1x\nno newline at the end");
    std::fs::rename(to.join("gone.txt"), to.join("moved.txt")).unwrap();
    run_git(&to, &["add", "-A"]);
    run_git(&to, &["commit", "-qm", "work"]);
    std::fs::write(to.join("ż ó.bin"), [0u8, 159, 146, 150, 0, 10]).unwrap();
    put(&to, "run.sh", "#!/bin/sh\r\n");
    std::os::unix::fs::PermissionsExt::set_mode(&mut std::fs::metadata(to.join("run.sh")).unwrap().permissions(), 0o755);
    std::fs::set_permissions(to.join("run.sh"), std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    std::os::unix::fs::symlink("cart.txt", to.join("link")).unwrap();
    put(&to, "out/ignored.txt", "x");
    put(&to, "node_modules/p/index.js", "x");

    let changes = unpack(&hook(&to, "stop", r#"{"background_tasks":[]}"#, None)).unwrap();
    assert_eq!(changes.base, sent.tree);
    assert!(!changes.settings);
    let head = run_git(&repo, &["rev-parse", "HEAD"]);
    let (stats, commit) = receive_branch(&repo, &head, "chmura/x", &changes.diff, "x").unwrap();
    assert_eq!(stats.files, 6);
    // The review screen shows the same, also when the current branch went on, and leaves the files alone.
    put(&repo, "later.txt", "x\n");
    run_git(&repo, &["add", "later.txt"]);
    run_git(&repo, &["commit", "-qm", "later"]);
    let shown = crate::review::branch_diff(&repo, "chmura/x").unwrap();
    let mut paths: Vec<_> = shown.iter().map(|f| f.path.as_str()).collect();
    paths.sort();
    assert_eq!(paths, ["cart.txt", "link", "moved.txt", "run.sh", "ż ó.bin"], "a moved file is one entry");
    assert_eq!(run_git(&repo, &["status", "--porcelain"]), "");
    assert!(crate::review::branch_diff(&repo, "chmura/none").is_err());

    run_git(&to, &["rm", "-rq", "--cached", ".claude"]);
    run_git(&to, &["add", "-A", "--", ".", ":(exclude).claude", ":(exclude)node_modules"]);
    let theirs = run_git(&to, &["ls-files", "-s"]);
    let mine = run_git(&repo, &["ls-tree", "-r", "--format=%(objectmode) %(objectname) 0%x09%(path)", &commit]);
    let mine: Vec<&str> = mine.lines().filter(|l| !l.ends_with("\t.env")).collect();
    assert_eq!(mine, theirs.lines().collect::<Vec<_>>());
    assert!(run_git(&repo, &["show", "chmura/x:.env"]).contains("SECRET"), "what stayed here is not lost");
}

#[test]
fn the_hook_says_when_there_is_nothing_when_it_is_too_much_and_when_work_goes_on() {
    let tmp = tempfile::tempdir().unwrap();
    let (repo, to) = (tmp.path().join("shop"), tmp.path().join("sent"));
    init_repo(&repo);
    snap(&repo, &to);
    hook(&to, "start", "{}", None);
    assert!(unpack(&hook(&to, "stop", "{}", None)).unwrap().diff.is_empty());

    // The work is on a branch, and the agent went back.
    run_git(&to, &["switch", "-qc", "work"]);
    put(&to, "cart.txt", "discount = 1x\n");
    run_git(&to, &["commit", "-qam", "work"]);
    run_git(&to, &["switch", "-q", "main"]);
    assert!(!unpack(&hook(&to, "stop", "{}", None)).unwrap().diff.is_empty());

    put(&to, "cart.txt", "discount = 5x\n");
    put(&to, SETTINGS_FILE, "{}");
    let printed = hook(&to, "stop", r#"{"background_tasks":[{"id":"b1"}]}"#, None);
    assert!(printed.lines().next().unwrap().contains(" busy=1 "), "{printed}");
    assert!(unpack(&printed).unwrap().settings);
    let refused = unpack(&hook(&to, "stop", "{}", Some("10"))).unwrap_err();
    assert!(refused.contains("MB"), "{refused}");
    // Cut on the way.
    assert!(unpack(&printed[..printed.len() - 30]).is_err());
    assert!(unpack(&printed.replacen("sum=", "sum=0", 1)).is_err());
}

#[test]
fn outside_the_cloud_the_hook_does_nothing() {
    let tmp = tempfile::tempdir().unwrap();
    let (repo, to) = (tmp.path().join("shop"), tmp.path().join("sent"));
    init_repo(&repo);
    snap(&repo, &to);
    let out = Command::new("sh").arg(to.join(HOOK_FILE)).arg("start").env_remove("CLAUDE_CODE_REMOTE").env("CLAUDE_PROJECT_DIR", &to).output().unwrap();
    assert!(out.status.success() && out.stdout.is_empty());
    assert!(!to.join(".git/desk-base").exists());
}

const REPO: &str = "/tmp/send-1/repo";

fn screen(text: &str) -> Screen {
    read_screen(text, Path::new(REPO))
}

#[test]
fn only_the_two_known_questions_about_this_very_folder_get_an_answer() {
    let trust = format!("\n Trust this folder?\n\n {REPO}\n\n   Yes, I trust this folder\n ❯ No, exit\n");
    assert_eq!(screen(&trust), Screen::Trust);
    assert!(!chosen_yes(&trust));
    assert!(chosen_yes(&trust.replace("   Yes,", " ❯ Yes,").replace("❯ No", "  No")));
    let upload = format!(" Upload this repository to Anthropic?\n {REPO}\n   Yes, upload it and don't ask again for this repository\n ❯ No\n");
    assert_eq!(screen(&upload), Screen::Upload);
    for other in [trust.replace(REPO, "/Users/me/shop"), upload.replace(REPO, "/tmp/send-1/repository"), " Delete all files?\n ❯ Yes, delete\n   No\n".into()] {
        assert!(matches!(screen(&other), Screen::Unknown(q) if q.ends_with('?')), "{other}");
    }
    assert_eq!(screen("Preparing…"), Screen::Busy);
    let made = "Created cloud session: Fix\nView: https://claude.ai/code/session_01EmTHJ7XzZdhn5VaG2GsWMX\nResume with: claude --teleport session_01Em";
    assert_eq!(screen(made), Screen::Created("session_01EmTHJ7XzZdhn5VaG2GsWMX".into()));
}

#[test]
fn errors_of_claude_code_are_told_apart() {
    assert_eq!(fetch_error("Session not found: session_01"), Fetch::Gone);
    assert!(matches!(fetch_error("connect ECONNREFUSED 1.2.3.4:443"), Fetch::Later(m) if !m.contains("ECONN")));
    assert!(matches!(fetch_error("Cloud sessions need a claude.ai sign-in. Run `claude auth login`"), Fetch::Later(_)));
    assert!(matches!(start_error("You've hit your weekly limit · resets 10pm"), ProviderError::LimitExhausted { .. }));
    assert!(matches!(start_error("fetch failed"), ProviderError::Transient(_)));
    assert!(matches!(start_error("Cloud sessions are not available for your organization"), ProviderError::Permanent(_)));
    assert!(signed_in(br#"{"loggedIn":true,"authMethod":"claude.ai"}"#));
    assert!(!signed_in(br#"{"loggedIn":true,"authMethod":"apiKey"}"#));
    assert!(!signed_in(b""));
    assert_eq!(session_id(&json!({"session_id": "../../x"})), None);
}

fn rows(rows: &[Value]) -> Reading {
    let tail = json!({"type": "user", "isMeta": true, "message": {"content": "This session is being continued from another machine. x"}});
    let after = json!({"type": "assistant", "message": {"content": [{"type": "text", "text": "not the agent"}]}});
    let text: String = rows.iter().chain([&tail, &after]).map(|r| format!("{r}\n")).collect();
    read(&text, 10_000)
}

fn user(text: &str) -> Value {
    json!({"type": "user", "message": {"content": text}})
}

fn says(text: &str) -> Value {
    json!({"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}})
}

fn calls(name: &str, input: Value) -> Value {
    json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "t1", "name": name, "input": input}]}})
}

fn answer(text: &str) -> Value {
    json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t1", "content": text}]}})
}

fn error(kind: &str, text: &str) -> Value {
    json!({"type": "assistant", "isApiErrorMessage": true, "error": kind, "message": {"model": "<synthetic>", "content": [{"type": "text", "text": text}]}})
}

fn result(busy: u8, at: &str) -> Value {
    let stdout = format!("DESK-RESULT base=b sum=e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 size=28 busy={busy} rules=0\nH4sIAAAAAAACAwMAAAAAAAAAAAA=\nDESK-RESULT-END\n");
    json!({"type": "attachment", "timestamp": at, "attachment": {"type": "hook_success", "hookEvent": "Stop", "stdout": stdout, "content": "cut"}})
}

fn end() -> Value {
    json!({"type": "system", "subtype": "stop_hook_summary"})
}

const LONG_AGO: &str = "1970-01-01T00:10:00Z";
const JUST_NOW: &str = "1970-01-01T02:46:30Z";

#[test]
fn a_conversation_tells_what_the_agent_does() {
    let cut = "[Tool call result not in this copy: it was running]";
    let synthetic = json!({"type": "assistant", "message": {"model": "<synthetic>", "content": [{"type": "text", "text": "No response requested."}]}});
    let works = rows(&[user("Fix"), says("On it."), calls("Bash", json!({"command": "pnpm  test"})), answer(cut), synthetic.clone()]);
    assert_eq!(works, Reading { lines: vec!["On it.".into(), "$ pnpm test".into()], phase: Phase::Working });

    let question = json!({"questions": [{"question": "Which database?", "options": []}]});
    let asks = [user("Fix"), calls("AskUserQuestion", question), answer(cut), synthetic];
    assert_eq!(rows(&asks).phase, Phase::Waiting("Which database?".into()));
    let mut answered = asks.to_vec();
    answered.push(answer("Postgres"));
    assert_eq!(rows(&answered).phase, Phase::Working);
}

#[test]
fn a_finished_turn_has_a_result_a_limit_or_an_error() {
    let done = |phase: Phase| match phase {
        Phase::Done { result, said } => (result.map(|c| c.diff), said),
        other => panic!("{other:?}"),
    };
    let turn = |busy, at| vec![user("Fix"), says("Done."), result(busy, at), end()];
    assert_eq!(done(rows(&turn(0, JUST_NOW)).phase), (Ok(vec![]), "Done.".into()));
    // A server left running: wait a little for the agent to speak again, then take what there is.
    assert_eq!(rows(&turn(1, JUST_NOW)).phase, Phase::Working);
    assert_eq!(done(rows(&turn(1, LONG_AGO)).phase).1, "Done.");
    // The end of a turn without the result, and a new turn after a result.
    assert!(done(rows(&[user("Fix"), says("Done."), end()]).phase).0.is_err());
    let mut again = turn(0, JUST_NOW);
    again.push(user("<task-notification>"));
    assert_eq!(rows(&again).phase, Phase::Working);

    let limit = "You've hit your weekly limit · resets 10pm (Europe/Warsaw)";
    assert_eq!(rows(&[user("Fix"), error("rate_limit", limit), end()]).phase, Phase::Limit(limit.into()));
    assert!(matches!(rows(&[user("Fix"), error("server_error", "API Error: 500"), end()]).phase, Phase::Broken(_)));
    assert_eq!(rows(&[user("Fix"), error("rate_limit", limit), end(), user("Continue")]).phase, Phase::Working);
}

/// From Desk to the cloud and back, for real: it uses the limit of the account. Run it by hand on a made-up project:
/// `DESK_CLOUD_LIVE=/folder/of/a/test/repo cargo test --lib cloud_live -- --ignored --nocapture`
#[test]
#[ignore = "uses the owner's account and limit"]
fn cloud_live() {
    use super::super::{Runtime, Wish, change, file, runner::RunState, runs::Ask, tests::work_view};
    let repo = PathBuf::from(std::env::var("DESK_CLOUD_LIVE").expect("DESK_CLOUD_LIVE"));
    let task = std::env::var("DESK_CLOUD_TASK").unwrap_or_else(|_| "Add a file named hello.txt with the word hello.".into());
    let tmp = tempfile::tempdir().unwrap();
    let rt = std::sync::Arc::new(Runtime::load(tmp.path().to_path_buf()));
    rt.register_provider(std::sync::Arc::new(ClaudeCloud::new(tmp.path().to_path_buf(), crate::env::home())));
    assert!(rt.check_ready(), "Claude Code is not ready for the cloud");
    let verdict = || rt.assess_for(Wish::Cloud, &repo, Service::Claude, false, &work_view(vec![]), &[]);
    assert!(verdict().refused, "no consent, no cloud");
    change(&rt.consents, &file(tmp.path()), |c| c.set(&repo, std::collections::BTreeSet::from([Service::Claude]))).unwrap();
    let ask = Ask { folder: repo.clone(), task, model: Some("sonnet".into()), effort: Some("low".into()), ..Ask::default() };
    let id = rt.start_run(&verdict(), ask, &[]).unwrap().id;
    rt.watch(std::sync::Arc::new(|_, _| vec![]));
    let (started, mut last) = (Instant::now(), None);
    while started.elapsed() < Duration::from_secs(900) {
        let run = rt.runs().into_iter().find(|r| r.id == id).unwrap();
        if last.as_ref() != Some(&run.state) {
            println!("{:>4} s  {:?}  {:?}  {:?}", started.elapsed().as_secs(), run.state, run.trouble, run.url);
            last = Some(run.state.clone());
        }
        if !run.state.is_active() {
            println!("{}", run.logs.join("\n"));
            assert!(matches!(run.state, RunState::ReadyToMerge { .. }));
            return;
        }
        std::thread::sleep(Duration::from_secs(1));
    }
    panic!("no result in time");
}
