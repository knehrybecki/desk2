use super::super::runner::stub::StubProvider;
use super::super::tests::{init_repo, run_git, work_view};
use super::super::{Wish, change, file};
use super::*;
use std::collections::BTreeSet;
use std::path::Path;

const PATCH: &str = "diff --git a/cart.txt b/cart.txt\n--- a/cart.txt\n+++ b/cart.txt\n@@ -1 +1 @@\n-discount = 2x\n+discount = 1x\n";

struct Desk {
    tmp: tempfile::TempDir,
    rt: Arc<Runtime>,
    stub: Arc<StubProvider>,
}

fn window(used: f64) -> Vec<Window> {
    vec![Window { label: "5h".into(), used_percent: used, resets_at: unix_now() + 5000, group: None }]
}

impl Desk {
    /// A project with consent and a provider that is ready.
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        init_repo(&tmp.path().join("shop"));
        let (rt, stub) = Self::load(tmp.path());
        let desk = Self { tmp, rt, stub };
        desk.consent(true);
        desk
    }

    fn load(dir: &Path) -> (Arc<Runtime>, Arc<StubProvider>) {
        let rt = Arc::new(Runtime::load(dir.join("support")));
        let stub = Arc::new(StubProvider::new(Service::Claude));
        rt.register_provider(stub.clone());
        assert!(rt.available().is_empty(), "nothing is offered before the provider says it works");
        assert!(rt.check_ready());
        (rt, stub)
    }

    fn repo(&self) -> PathBuf {
        self.tmp.path().join("shop")
    }

    fn consent(&self, yes: bool) {
        let services = if yes { BTreeSet::from([Service::Claude]) } else { BTreeSet::new() };
        change(&self.rt.consents, &file(&self.tmp.path().join("support")), |c| c.set(&self.repo(), services)).unwrap();
    }

    fn ask(&self, task: &str) -> Result<RunView, String> {
        let verdict = self.rt.assess_for(Wish::Cloud, &self.repo(), Service::Claude, false, &work_view(vec![]), &[]);
        self.rt.start_run(&verdict, Ask { folder: self.repo(), task: task.into(), ..Ask::default() }, &window(30.0))
    }

    /// A run the agent works on.
    fn running(&self, task: &str) -> String {
        let id = self.ask(task).unwrap().id;
        assert_eq!(self.rt.launch(&id).unwrap().state, RunState::Running);
        id
    }

    fn poll(&self, id: &str, update: ProviderUpdate) -> RunView {
        self.stub.push_update(update);
        self.rt.poll_run(id, &|| window(41.0)).unwrap()
    }

    fn done(&self, id: &str, diff: &str) -> RunView {
        self.poll(id, ProviderUpdate::Completed { diff: diff.into(), lines: vec!["$ pnpm test".into()], summary: "Fixed.".into() })
    }

    fn git(&self, args: &[&str]) -> String {
        run_git(&self.repo(), args)
    }
}

fn branch_of(view: &RunView) -> String {
    match &view.state {
        RunState::ReadyToMerge { branch, .. } => branch.clone(),
        other => panic!("{other:?}"),
    }
}

#[test]
fn the_result_is_a_branch_and_the_folder_stays_as_it_was() {
    let desk = Desk::new();
    let id = desk.running("Testy koszyka: żółty rabat");
    // The person works on, also on the same file.
    std::fs::write(desk.repo().join("cart.txt"), "mine\n").unwrap();
    std::fs::write(desk.repo().join("new.txt"), "mine\n").unwrap();
    desk.git(&["add", "new.txt"]);
    let (head, status) = (desk.git(&["rev-parse", "HEAD"]), desk.git(&["status", "--porcelain"]));

    let view = desk.done(&id, PATCH);
    let RunState::ReadyToMerge { branch, files, insertions, deletions, .. } = &view.state else { panic!("{:?}", view.state) };
    assert_eq!((branch.as_str(), *files, *insertions, *deletions), ("chmura/testy-koszyka-zolty-rabat", 1, 1, 1));
    assert_eq!(view.used_percent, Some(11.0));
    assert_eq!(desk.git(&["show", &format!("{branch}:cart.txt")]), "discount = 1x");
    assert_eq!(desk.git(&["rev-parse", &format!("{branch}^")]), head);

    assert_eq!(desk.git(&["rev-parse", "HEAD"]), head);
    assert_eq!(desk.git(&["branch", "--show-current"]), "main");
    assert_eq!(desk.git(&["status", "--porcelain"]), status);
    assert_eq!(std::fs::read_to_string(desk.repo().join("cart.txt")).unwrap(), "mine\n");
    assert_eq!(desk.git(&["worktree", "list"]).lines().count(), 1);
}

#[test]
fn a_taken_name_gets_a_number_and_the_same_result_makes_no_second_branch() {
    let desk = Desk::new();
    desk.git(&["branch", "chmura/kasa"]);
    let theirs = desk.git(&["rev-parse", "chmura/kasa"]);
    let id = desk.running("Kasa");
    assert_eq!(branch_of(&desk.done(&id, PATCH)), "chmura/kasa-2");
    assert_eq!(desk.git(&["rev-parse", "chmura/kasa"]), theirs);

    // The owner went on with the agent on its page and wants the rest.
    desk.rt.act(&id, Action::Fetch).unwrap();
    assert_eq!(branch_of(&desk.done(&id, PATCH)), "chmura/kasa-2");
    desk.rt.act(&id, Action::Fetch).unwrap();
    assert_eq!(branch_of(&desk.done(&id, &PATCH.replace("1x", "3x"))), "chmura/kasa-3");
    assert_eq!(desk.git(&["show", "chmura/kasa-2:cart.txt"]), "discount = 1x");
}

#[test]
fn only_the_owner_merges_and_only_into_a_clean_folder_on_that_branch() {
    let desk = Desk::new();
    let id = desk.running("Kasa");
    let branch = branch_of(&desk.done(&id, PATCH));
    desk.git(&["switch", "-qc", "other"]);
    assert!(desk.rt.act(&id, Action::Merge).unwrap_err().contains("other"));
    assert_eq!(desk.git(&["branch", "--show-current"]), "other");
    desk.git(&["switch", "-q", "main"]);
    std::fs::write(desk.repo().join("note.txt"), "x").unwrap();
    assert!(desk.rt.act(&id, Action::Merge).is_err());
    std::fs::remove_file(desk.repo().join("note.txt")).unwrap();
    assert_eq!(desk.rt.act(&id, Action::Merge).unwrap().state, RunState::Merged { branch });
    assert_eq!(std::fs::read_to_string(desk.repo().join("cart.txt")).unwrap(), "discount = 1x\n");
}

#[test]
fn a_merge_with_conflicts_leaves_nothing_behind() {
    let desk = Desk::new();
    let id = desk.running("Kasa");
    let branch = branch_of(&desk.done(&id, PATCH));
    std::fs::write(desk.repo().join("cart.txt"), "discount = 9x\n").unwrap();
    desk.git(&["commit", "-qam", "mine"]);
    assert!(desk.rt.act(&id, Action::Merge).unwrap_err().contains(&branch));
    assert_eq!(desk.git(&["status", "--porcelain"]), "");
    assert_eq!(std::fs::read_to_string(desk.repo().join("cart.txt")).unwrap(), "discount = 9x\n");
}

#[test]
fn a_branch_with_other_work_is_not_discarded() {
    let desk = Desk::new();
    let id = desk.running("Kasa");
    let branch = branch_of(&desk.done(&id, PATCH));
    let made = desk.git(&["rev-parse", &branch]);
    desk.git(&["update-ref", &format!("refs/heads/{branch}"), "HEAD"]);
    assert!(desk.rt.act(&id, Action::Discard).is_err());
    desk.git(&["update-ref", &format!("refs/heads/{branch}"), &made]);
    desk.rt.act(&id, Action::Discard).unwrap();
    assert_eq!(desk.git(&["branch", "--list", "chmura/*"]), "");
}

#[test]
fn without_consent_nothing_starts_also_when_it_is_taken_back_on_the_way() {
    let desk = Desk::new();
    let id = desk.ask("Kasa").unwrap().id;
    desk.consent(false);
    assert!(matches!(desk.rt.launch(&id).unwrap().state, RunState::Failed { can_retry: false, .. }));
    assert!(desk.stub.started.lock().unwrap().is_empty());
    assert!(desk.ask("Kasa").is_err());

    // A task that already runs goes on, but Desk does not ask the agent for more.
    desk.consent(true);
    let id = desk.running("Druga");
    desk.consent(false);
    let view = desk.poll(&id, ProviderUpdate::Failed { message: "server error".into(), retryable: true, gone: false });
    assert!(matches!(view.state, RunState::Failed { can_retry: true, can_fetch: true, attempts: 1, .. }));
    assert!(desk.rt.act(&id, Action::Retry).is_err());
    assert!(desk.stub.resumed.lock().unwrap().is_empty());
}

#[test]
fn an_error_is_retried_once_in_the_same_session() {
    let desk = Desk::new();
    let id = desk.running("Testy");
    let error = || ProviderUpdate::Failed { message: "server error".into(), retryable: true, gone: false };
    let again = desk.poll(&id, error());
    assert_eq!((again.state, again.attempts), (RunState::Running, 2));
    assert!(matches!(desk.poll(&id, error()).state, RunState::Failed { attempts: 2, can_retry: true, can_fetch: true, .. }));
    assert_eq!(desk.stub.started.lock().unwrap().len(), 1, "the code went out once");
    assert_eq!(*desk.stub.resumed.lock().unwrap(), ["stub-1"]);
    // The owner may try more, and a session that is gone starts anew.
    assert_eq!(desk.rt.act(&id, Action::Retry).unwrap().state, RunState::Running);
    let gone = desk.poll(&id, ProviderUpdate::Failed { message: "gone".into(), retryable: false, gone: true });
    assert!(matches!(gone.state, RunState::Failed { can_retry: true, can_fetch: false, .. }));
    assert_eq!(desk.rt.act(&id, Action::Retry).unwrap().state, RunState::Starting);
}

#[test]
fn a_lost_connection_is_said_and_forgotten_when_it_is_back() {
    let desk = Desk::new();
    let id = desk.running("Testy");
    let lost = desk.poll(&id, ProviderUpdate::Unreachable { message: "offline".into() });
    assert_eq!((lost.state, lost.trouble.as_deref()), (RunState::Running, Some("offline")));
    let back = desk.poll(&id, ProviderUpdate::Running { lines: vec!["$ ls".into()] });
    assert_eq!(back.trouble, None);
    assert!(back.logs.contains(&"$ ls".to_string()));
}

#[test]
fn a_question_an_empty_result_and_one_that_did_not_come_have_their_own_states() {
    let desk = Desk::new();
    let id = desk.running("Testy");
    let asks = desk.poll(&id, ProviderUpdate::Waiting { lines: vec![], question: "Which database?".into() });
    assert_eq!(asks.state, RunState::Waiting { question: "Which database?".into() });
    let empty = desk.poll(&id, ProviderUpdate::Empty { lines: vec![], summary: "Nothing to fix.".into() });
    assert_eq!(empty.state, RunState::Empty { summary: "Nothing to fix.".into() });
    assert_eq!(desk.git(&["branch", "--list", "chmura/*"]), "");

    desk.rt.act(&id, Action::Fetch).unwrap();
    let missing = || ProviderUpdate::NotFetched { lines: vec![], message: "too large".into() };
    assert_eq!(desk.poll(&id, missing()).state, RunState::Running);
    desk.poll(&id, missing());
    assert!(matches!(desk.poll(&id, missing()).state, RunState::Failed { can_fetch: true, can_retry: false, .. }));
}

#[test]
fn a_result_that_does_not_apply_is_kept_in_a_file() {
    let desk = Desk::new();
    let id = desk.running("Testy");
    let odd = PATCH.replace("2x", "7x");
    let RunState::Failed { message, can_fetch: true, .. } = desk.done(&id, &odd).state else { panic!() };
    let results = desk.tmp.path().join("support").join("cloud").join("results");
    let kept: Vec<_> = std::fs::read_dir(results).unwrap().flatten().map(|f| f.path()).collect();
    assert_eq!(kept.len(), 1);
    assert!(message.contains(&kept[0].display().to_string()), "{message}");
    assert_eq!(std::fs::read_to_string(&kept[0]).unwrap(), odd);
    assert_eq!(desk.git(&["branch", "--list", "chmura/*"]), "");
}

#[test]
fn after_a_limit_the_same_session_goes_on_when_the_owner_wants_to_wait() {
    let desk = Desk::new();
    let id = desk.running("Testy");
    let now = unix_now();
    let stands = desk.poll(&id, ProviderUpdate::LimitExhausted { resets_at: Some(now + 100), message: "weekly limit".into() });
    assert!(matches!(stands.state, RunState::LimitExhausted { waiting_resume: false, .. }));
    assert_eq!(desk.rt.due(now + 9999), []);
    desk.rt.act(&id, Action::WaitResume).unwrap();
    assert_eq!(desk.rt.due(now + 50), []);
    assert_eq!(desk.rt.due(now + 200), [Job::Resume(id.clone())]);
    assert_eq!(desk.rt.resume(&id).unwrap().state, RunState::Running);
    assert_eq!(*desk.stub.resumed.lock().unwrap(), ["stub-1"]);
}

#[test]
fn a_limit_at_the_start_and_a_refusal_are_told_apart() {
    let desk = Desk::new();
    let launch = |error| {
        desk.stub.push_start(Err(error));
        let id = desk.ask("Testy").unwrap().id;
        desk.rt.launch(&id).unwrap().state
    };
    assert!(matches!(launch(ProviderError::LimitExhausted { resets_at: Some(9), message: "limit".into() }), RunState::LimitExhausted { resets_at: Some(9), .. }));
    assert!(matches!(launch(ProviderError::Transient("offline".into())), RunState::Failed { can_retry: true, can_fetch: false, .. }));
    assert!(matches!(launch(ProviderError::Permanent("no".into())), RunState::Failed { can_retry: false, .. }));
}

#[test]
fn nobody_hears_that_the_agent_stopped_when_it_did_not() {
    let desk = Desk::new();
    let id = desk.running("Testy");
    *desk.stub.offline.lock().unwrap() = true;
    assert!(desk.rt.act(&id, Action::Close).is_err());
    assert!(desk.rt.act(&id, Action::MoveLocal).is_err());
    assert_eq!(desk.rt.runs()[0].state, RunState::Running);
    *desk.stub.offline.lock().unwrap() = false;
    assert_eq!(desk.rt.act(&id, Action::MoveLocal).unwrap().state, RunState::MovedLocal { branch: "main".into() });
    assert_eq!(*desk.stub.cancelled.lock().unwrap(), ["stub-1"]);
    desk.rt.act(&id, Action::Close).unwrap();
    assert!(desk.rt.runs().is_empty());
}

#[test]
fn a_task_closed_while_it_was_being_sent_does_not_run_on() {
    let desk = Desk::new();
    let id = desk.ask("Testy").unwrap().id;
    desk.rt.act(&id, Action::Close).unwrap();
    assert!(desk.rt.launch(&id).is_err());
    assert!(desk.stub.started.lock().unwrap().is_empty());
}

#[test]
fn tasks_survive_a_restart() {
    let desk = Desk::new();
    let (runs, sending) = (desk.running("Testy"), desk.ask("Kasa").unwrap().id);
    let merged = desk.running("Rabat");
    desk.done(&merged, PATCH);
    desk.rt.act(&merged, Action::Merge).unwrap();

    let (rt, stub) = Desk::load(desk.tmp.path());
    let state = |id: &str| rt.runs().into_iter().find(|r| r.id == id).map(|r| r.state);
    assert_eq!(state(&runs), Some(RunState::Running));
    assert!(matches!(state(&sending), Some(RunState::Failed { can_retry: true, .. })));
    assert_eq!(state(&merged), None);
    assert_eq!(rt.due(unix_now()), [Job::Poll(runs.clone())]);
    // The branch still comes, though main went on.
    stub.push_update(ProviderUpdate::Completed { diff: PATCH.into(), lines: vec![], summary: String::new() });
    assert_eq!(branch_of(&rt.poll_run(&runs, &Vec::new).unwrap()), "chmura/testy");
}

#[test]
fn a_task_is_worked_on_by_one_at_a_time() {
    let desk = Desk::new();
    let id = desk.running("Testy");
    let far = unix_now() + 999;
    assert_eq!(desk.rt.due(far), [Job::Poll(id.clone())]);
    assert_eq!(desk.rt.due(far), []);
    let usage: Usage = Arc::new(|_, _| vec![]);
    desk.rt.work(Job::Poll(id.clone()), &usage);
    assert_eq!(desk.rt.due(unix_now()), [], "not before its time");
    assert_eq!(desk.rt.due(far), [Job::Poll(id)]);
}

#[test]
fn a_session_without_a_task_or_a_commit_does_not_start() {
    let desk = Desk::new();
    assert!(desk.ask("  ").is_err());
    let bare = desk.tmp.path().join("bare");
    std::fs::create_dir_all(&bare).unwrap();
    run_git(&bare, &["init", "-q"]);
    change(&desk.rt.consents, &file(&desk.tmp.path().join("support")), |c| c.set(&bare, BTreeSet::from([Service::Claude]))).unwrap();
    let verdict = desk.rt.assess_for(Wish::Cloud, &bare, Service::Claude, false, &work_view(vec![]), &[]);
    let ask = Ask { folder: bare, task: "Testy".into(), ..Ask::default() };
    assert!(desk.rt.start_run(&verdict, ask, &[]).is_err());
}

#[test]
fn the_window_gets_the_names_it_reads() {
    let state = RunState::Failed { message: "x".into(), used_percent: None, attempts: 1, can_retry: true, can_fetch: false };
    let json = serde_json::to_value(state).unwrap();
    assert_eq!(json, serde_json::json!({"kind": "failed", "message": "x", "usedPercent": null, "attempts": 1, "canRetry": true, "canFetch": false}));
}
