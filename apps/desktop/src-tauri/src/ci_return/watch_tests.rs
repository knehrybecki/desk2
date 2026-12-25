//! `watch.rs` against a pretend GitHub, pretend sessions and a clock that only the test moves.
use super::super::report::Outcome;
use super::*;

const P: &str = "/p/app";
const B: &str = "feat/x";

#[derive(Default)]
struct World {
    now: u64,
    places: Vec<Place>,
    /// None: GitHub cannot be reached.
    report: Option<Report>,
    asked: u32,
    logs: u32,
    reruns: Vec<(u64, bool)>,
    rerun_fails: bool,
    locked: bool,
    /// The person locks Desk while a log is on its way.
    lock_on_log: bool,
    spent: bool,
    /// How the next message ends.
    answer: Option<Result<(), bool>>,
    sent: Vec<(String, String, String)>,
    returned: Vec<String>,
    told: Vec<Matter>,
    settled: Vec<String>,
}

#[derive(Default)]
struct Fake(Mutex<World>);

impl Host for Fake {
    fn now(&self) -> u64 {
        self.0.lock().unwrap().now
    }
    fn places(&self, projects: &BTreeSet<String>) -> Vec<Place> {
        self.0.lock().unwrap().places.iter().filter(|p| projects.contains(&p.project)).cloned().collect()
    }
    fn ask(&self, _: &Place) -> Option<Report> {
        let mut w = self.0.lock().unwrap();
        w.asked += 1;
        w.report.clone()
    }
    fn log(&self, _: &Place, job: u64) -> Option<String> {
        let mut w = self.0.lock().unwrap();
        w.logs += 1;
        w.locked |= w.lock_on_log;
        Some(format!("log of {job}\n##[error]Process completed with exit code 1."))
    }
    fn rerun(&self, _: &Place, run: u64, failed_only: bool) -> bool {
        let mut w = self.0.lock().unwrap();
        w.reruns.push((run, failed_only));
        !w.rerun_fails
    }
    fn unlocked(&self) -> bool {
        !self.0.lock().unwrap().locked
    }
    fn free(&self, slug: &str) -> bool {
        self.0.lock().unwrap().places.iter().flat_map(|p| &p.sessions).any(|s| s.slug == slug && !matches!(s.state, Some(State::Working | State::Waiting)))
    }
    fn room(&self, _: &Session) -> bool {
        !self.0.lock().unwrap().spent
    }
    fn send(&self, slug: &str, text: &str, key: &str) -> Result<(), bool> {
        let mut w = self.0.lock().unwrap();
        w.sent.push((slug.into(), text.into(), key.into()));
        w.answer.unwrap_or(Ok(()))
    }
    fn returned(&self, slug: &str, place: &Place, attempt: u32, tests: &[String]) {
        self.0.lock().unwrap().returned.push(format!("{slug} {} {attempt} {}", place.branch, tests.join(" ")));
    }
    fn tell(&self, matter: &Matter) {
        self.0.lock().unwrap().told.push(matter.clone());
    }
    fn settle(&self, _: &str, key: &str) {
        self.0.lock().unwrap().settled.push(key.into());
    }
}

struct Test {
    dir: tempfile::TempDir,
    watch: Watch<Fake>,
}

fn check(id: u64, name: &str, outcome: Outcome) -> Check {
    Check { id: Some(id), run: Some(7), name: name.into(), url: "https://github.com/o/r".into(), outcome }
}

fn report(sha: &str, checks: Vec<Check>) -> Report {
    Report { sha: sha.into(), title: format!("Change {sha}"), email: "me@example.com".into(), checks, goal: "main".into(), ..Report::default() }
}

fn failure(sha: &str) -> Report {
    report(sha, vec![check(1, "test", Outcome::Failed), check(2, "lint", Outcome::Passed)])
}

fn session(slug: &str, state: State) -> Session {
    Session { slug: slug.into(), agent: "claude".into(), model: String::new(), state: Some(state), active: 1 }
}

impl Test {
    /// Switched on, one free session on the branch, and the change `a` with a failed test.
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let place = Place {
            project: P.into(), branch: B.into(), folder: "/p/app".into(), repo: "o/r".into(), head: "a".into(), pushed: "a".into(),
            me: "me@example.com".into(), made_here: true, sessions: vec![session("s1", State::Idle)],
        };
        let world = World { now: 1_000_000, places: vec![place], report: Some(failure("a")), ..World::default() };
        let watch = Watch::new(Fake(Mutex::new(world)), dir.path().join("ci-return.json"));
        watch.set(P, true).unwrap();
        Self { dir, watch }
    }
    fn world(&self) -> std::sync::MutexGuard<'_, World> {
        self.watch.host.0.lock().unwrap()
    }
    fn tick(&self) -> &Self {
        self.watch.tick();
        self
    }
    fn after(&self, secs: u64) -> &Self {
        self.world().now += secs;
        self.tick()
    }
    fn state(&self) -> &'static str {
        self.watch.view(P, B).state
    }
    fn sent(&self) -> usize {
        self.world().sent.len()
    }
    // Each takes the lock only for itself, so one assertion may use several.
    fn text(&self, n: usize) -> String {
        self.world().sent[n].1.clone()
    }
    fn asked(&self) -> u32 {
        self.world().asked
    }
    fn logs(&self) -> u32 {
        self.world().logs
    }
    fn reruns(&self) -> Vec<(u64, bool)> {
        self.world().reruns.clone()
    }
    fn settled(&self) -> Vec<String> {
        self.world().settled.clone()
    }
    fn told(&self) -> Vec<String> {
        self.world().told.iter().map(|m| m.text.clone()).collect()
    }
    fn session(&self, state: State) {
        self.world().places[0].sessions[0].state = Some(state);
    }
    fn commit(&self, sha: &str) {
        self.world().places[0].head = sha.into();
    }
    /// The agent has pushed another change.
    fn push(&self, sha: &str, report: Report) {
        self.commit(sha);
        let mut w = self.world();
        w.places[0].pushed = sha.into();
        w.report = Some(report);
    }
    /// Desk was closed and opened again.
    fn restart(self) -> Self {
        let world = std::mem::take(&mut *self.world());
        let watch = Watch::new(Fake(Mutex::new(world)), self.dir.path().join("ci-return.json"));
        Self { dir: self.dir, watch }
    }
}

#[test]
fn it_is_off_until_a_person_switches_it_on_and_then_off_again_at_once() {
    let t = Test::new();
    t.watch.set(P, false).unwrap();
    t.after(3600);
    assert_eq!((t.asked(), t.sent(), t.watch.view(P, B)), (0, 0, View { branch: B.into(), state: "none", of: 3, ..View::default() }));
    t.watch.set(P, true).unwrap();
    t.tick();
    assert_eq!((t.sent(), t.watch.view(P, B).on, t.watch.view("/p/other", B).on), (1, true, false));
    t.watch.set(P, false).unwrap();
    t.push("b", failure("b"));
    let asked = t.asked();
    t.after(3600);
    assert_eq!((t.sent(), t.asked()), (1, asked));
}

#[test]
fn a_file_that_cannot_be_read_means_off() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ci-return.json");
    std::fs::write(&path, "{ half").unwrap();
    assert!(!Watch::new(Fake::default(), path).view(P, B).on);
}

#[test]
fn the_session_gets_one_message_once_all_tests_of_the_change_have_ended() {
    let t = Test::new();
    t.world().report = Some(report("a", vec![check(1, "test", Outcome::Failed), check(2, "lint", Outcome::Pending)]));
    t.tick().after(RUNNING);
    assert_eq!((t.sent(), t.state()), (0, "watching"));
    t.world().report = Some(failure("a"));
    t.after(RUNNING);
    assert_eq!((t.sent(), t.state()), (1, "sent"));
    {
        let w = t.world();
        let (slug, text, _) = &w.sent[0];
        assert_eq!(slug, "s1");
        assert!(text.contains("Test: test\nLink: https://github.com/o/r\nLog:\nlog of 1") && !text.contains("lint") && text.contains("próba 1 z 3"), "{text}");
        assert_eq!(w.returned, ["s1 feat/x 1 test"]);
    }
    let view = t.watch.view(P, B);
    assert_eq!((view.attempt, view.of, view.tests), (1, 3, vec!["test".to_string()]));
    for _ in 0..20 {
        t.session(State::Working);
        t.after(300);
    }
    assert_eq!(t.sent(), 1, "one change, one message");
}

#[test]
fn it_waits_for_the_end_of_the_turn_and_for_an_answer() {
    let t = Test::new();
    for state in [State::Working, State::Waiting] {
        t.session(state);
        t.after(30);
        assert_eq!((t.sent(), t.state()), (0, "ready"));
    }
    assert_eq!(t.asked(), 1, "GitHub is not asked while the session works");
    t.session(State::Idle);
    t.after(30);
    assert_eq!(t.sent(), 1);
}

#[test]
fn a_failure_that_waited_long_is_read_once_more_before_it_is_sent() {
    let t = Test::new();
    t.session(State::Working);
    t.tick();
    // Meanwhile somebody started the tests again.
    t.world().report = Some(report("a", vec![check(3, "test", Outcome::Passed)]));
    t.session(State::Idle);
    t.after(FRESH + 1);
    assert_eq!((t.sent(), t.state()), (0, "passed"));

    let t = Test::new();
    t.session(State::Working);
    t.tick();
    t.session(State::Idle);
    t.world().report = None;
    t.after(FRESH + 1);
    assert_eq!((t.sent(), t.state(), t.asked()), (0, "ready", 2), "without a network it waits on");
    t.after(30);
    assert_eq!(t.asked(), 2, "and does not ask all the time");
    t.world().report = Some(failure("a"));
    t.after(LONGEST);
    assert_eq!(t.sent(), 1);
}

#[test]
fn results_of_an_older_change_are_not_sent() {
    let t = Test::new();
    // There is already a newer change here, so nobody even asks.
    t.commit("b");
    t.tick();
    assert_eq!((t.asked(), t.sent()), (0, 0));
    // GitHub speaks of another change than the one pushed from here.
    t.push("b", failure("a"));
    t.after(30).after(FIRST);
    assert_eq!((t.asked(), t.sent()), (1, 0));
    // The failure was read, and before the agent was free it made a new change.
    let t = Test::new();
    t.session(State::Working);
    t.tick();
    t.commit("b");
    t.session(State::Idle);
    t.after(30);
    assert_eq!(t.sent(), 0);
    t.push("b", failure("b"));
    t.after(30).after(FIRST);
    assert_eq!((t.sent(), t.text(0).contains("zmiany b ")), (1, true));
}

#[test]
fn a_used_up_account_and_a_locked_desk_wait() {
    let t = Test::new();
    t.world().spent = true;
    t.tick();
    assert_eq!((t.sent(), t.state()), (0, "ready"));
    (t.world().spent, t.world().locked) = (false, true);
    t.after(30);
    assert_eq!(t.sent(), 0);
    t.world().locked = false;
    t.after(30);
    assert_eq!(t.sent(), 1);
}

#[test]
fn a_test_that_fails_on_the_goal_branch_too_is_for_a_person() {
    let t = Test::new();
    t.world().report = Some(Report { failing_there: vec!["test".into()], ..failure("a") });
    t.tick().after(30);
    assert_eq!((t.sent(), t.state(), t.told().len()), (0, "goal", 1));
    assert!(t.told()[0].contains("na gałęzi main") && t.told()[0].contains("test"));
    assert_eq!(t.watch.view(P, B).goal, "main");
    // Only the new one goes to the agent, and it knows of the other.
    let t = Test::new();
    let both = vec![check(1, "test", Outcome::Failed), check(2, "old", Outcome::Failed)];
    t.world().report = Some(Report { failing_there: vec!["old".into()], ..report("a", both) });
    t.tick();
    assert_eq!((t.sent(), t.watch.view(P, B).tests), (1, vec!["test".to_string()]));
    assert!(t.text(0).contains("docelowej main: old"));
}

#[test]
fn a_cut_run_starts_once_more_and_costs_no_try() {
    let t = Test::new();
    let cut = |id| report("a", vec![check(id, "test", Outcome::Cancelled), check(2, "lint", Outcome::Passed)]);
    t.world().report = Some(cut(1));
    t.tick();
    assert_eq!((t.reruns(), t.sent(), t.state()), (vec![(7, false)], 0, "watching"));
    // GitHub still shows the old result for a while.
    t.after(RUNNING).after(RUNNING);
    assert_eq!((t.reruns().len(), t.state()), (1, "watching"));
    t.world().report = Some(failure("a"));
    t.after(RUNNING);
    assert_eq!((t.sent(), t.watch.view(P, B).attempt), (1, 1), "the first try");

    // Cut again: no third start, a person hears of it.
    let t = Test::new();
    t.world().report = Some(report("a", vec![check(1, "test", Outcome::NoMachine)]));
    t.tick();
    t.world().report = Some(cut(9));
    t.after(RUNNING).after(RUNNING);
    assert_eq!((t.reruns(), t.sent(), t.state(), t.told().len()), (vec![(7, true)], 0, "cut", 1));

    let t = Test::new();
    (t.world().report, t.world().rerun_fails) = (Some(cut(1)), true);
    t.tick().after(30);
    assert_eq!((t.state(), t.told().len(), t.reruns().len()), ("cut", 1, 1), "GitHub refused to start it");
}

#[test]
fn after_three_tries_a_person_reads_in_one_sentence_what_was_tried() {
    let t = Test::new();
    t.tick();
    for sha in ["b", "c"] {
        t.push(sha, failure(sha));
        t.after(30).after(FIRST);
    }
    assert_eq!((t.sent(), t.watch.view(P, B).attempt), (3, 3));
    assert!(t.text(2).contains("próba 3 z 3"));
    t.push("d", failure("d"));
    t.after(30).after(FIRST);
    assert_eq!((t.sent(), t.state()), (3, "tried"));
    assert_eq!(t.told(), ["Testy na gałęzi feat/x nie przechodzą po 3 próbach agenta: „Change b”, „Change c”, „Change d”. Nadal padają: test."]);
    t.after(WAITS).after(WAITS);
    assert_eq!((t.sent(), t.told().len()), (3, 1), "told once");
    // The next change does not begin the count again by itself.
    t.push("e", failure("e"));
    t.after(30).after(FIRST);
    assert_eq!((t.sent(), t.told().len(), t.settled().len()), (3, 2, 1));
}

#[test]
fn passed_tests_begin_the_count_again_and_clear_the_list() {
    let t = Test::new();
    t.tick();
    t.push("b", failure("b"));
    t.after(30).after(FIRST);
    assert_eq!(t.watch.view(P, B).attempt, 2);
    t.push("c", report("c", vec![check(1, "test", Outcome::Passed)]));
    t.after(30).after(FIRST);
    assert_eq!((t.state(), t.watch.view(P, B).attempt), ("passed", 0));
    let asked = t.asked();
    t.after(LONGEST).after(LONGEST);
    assert_eq!(t.asked(), asked, "nobody is asked about a change that passed");
    t.push("d", failure("d"));
    t.after(30).after(FIRST);
    assert_eq!(t.watch.view(P, B).attempt, 1);

    // The person started the tests again, and now they pass.
    let t = Test::new();
    t.world().report = Some(Report { failing_there: vec!["test".into()], ..failure("a") });
    t.tick();
    t.world().report = Some(report("a", vec![check(5, "test", Outcome::Passed)]));
    t.after(WAITS);
    assert_eq!((t.state(), t.settled()), ("passed", vec![format!("{P}\n{B}")]));
}

#[test]
fn a_word_of_a_person_in_the_session_begins_the_count_again() {
    let t = Test::new();
    t.tick();
    t.push("b", failure("b"));
    t.after(30).after(FIRST);
    t.watch.person_wrote("s2");
    t.push("c", failure("c"));
    t.after(30).after(FIRST);
    assert_eq!(t.watch.view(P, B).attempt, 3, "another session changes nothing");
    t.watch.person_wrote("s1");
    t.push("d", failure("d"));
    t.after(30).after(FIRST);
    assert_eq!((t.sent(), t.watch.view(P, B).attempt), (4, 1));

    // What waits for the person is theirs now, until the next change.
    let t = Test::new();
    t.world().report = Some(Report { failing_there: vec!["test".into()], ..failure("a") });
    t.tick();
    t.watch.person_wrote("s1");
    assert_eq!((t.state(), t.settled().len()), ("none", 1));
    t.after(WAITS);
    assert_eq!((t.sent(), t.told().len()), (0, 1));
}

#[test]
fn an_agent_that_ends_without_a_new_change_on_github_is_for_a_person() {
    let t = Test::new();
    t.tick();
    t.session(State::Working);
    t.after(2 * STALLED);
    t.session(State::Idle);
    t.after(30).after(STALLED - 60);
    assert_eq!((t.state(), t.told().len()), ("sent", 0));
    t.after(60);
    assert_eq!((t.state(), t.told().len()), ("noChange", 1));

    // Its change is there and nobody allowed it to push.
    let t = Test::new();
    t.tick();
    t.commit("b");
    t.after(30).after(STALLED);
    assert_eq!(t.state(), "notPushed");
    assert!(t.told()[0].contains("na wypchnięcie"));
    t.push("b", failure("b"));
    t.after(30).after(FIRST);
    assert_eq!((t.sent(), t.watch.view(P, B).attempt), (2, 2));

    // The person talks with the agent themselves.
    let t = Test::new();
    t.tick();
    t.watch.person_wrote("s1");
    t.after(30).after(STALLED);
    assert_eq!((t.state(), t.told().len()), ("none", 0));
}

#[test]
fn a_person_can_stop_it_and_let_it_begin_again() {
    let t = Test::new();
    t.session(State::Working);
    t.tick();
    t.watch.stop(P, B, true).unwrap();
    t.session(State::Idle);
    let asked = t.asked();
    t.after(30);
    t.push("b", failure("b"));
    t.after(30).after(LONGEST);
    assert_eq!((t.sent(), t.state(), t.asked()), (0, "stopped", asked));
    let t = t.restart();
    t.after(30);
    assert_eq!(t.state(), "stopped");
    t.watch.stop(P, B, false).unwrap();
    t.tick();
    assert_eq!((t.sent(), t.watch.view(P, B).attempt), (1, 1));
    // The agent has this one already.
    t.watch.stop(P, B, true).unwrap();
    t.watch.stop(P, B, false).unwrap();
    t.after(30);
    assert_eq!(t.sent(), 1);
}

#[test]
fn nothing_is_sent_twice_after_a_restart() {
    let t = Test::new();
    t.tick();
    let t = t.restart();
    t.after(30).after(SENT);
    assert_eq!((t.sent(), t.state(), t.watch.view(P, B).attempt), (1, "sent", 1));

    // The failure waited for a busy session when Desk was closed.
    let t = Test::new();
    t.session(State::Working);
    t.tick();
    let t = t.restart();
    t.session(State::Idle);
    t.after(30).after(30);
    assert_eq!(t.sent(), 1);
}

#[test]
fn a_message_that_perhaps_arrived_is_not_repeated_and_one_that_surely_did_not_is() {
    let t = Test::new();
    t.world().answer = Some(Err(true));
    t.tick().after(30).after(RUNNING);
    assert_eq!((t.sent(), t.state()), (1, "sent"));

    let t = Test::new();
    t.world().answer = Some(Err(false));
    t.tick();
    assert_eq!((t.sent(), t.state(), t.watch.view(P, B).attempt), (1, "ready", 1));
    assert!(t.world().returned.is_empty(), "nobody got it");
    t.after(30);
    assert_eq!((t.sent(), t.logs()), (1, 1), "a pause first");
    t.world().answer = None;
    t.after(RUNNING);
    assert_eq!((t.sent(), t.state(), t.watch.view(P, B).attempt), (2, "sent", 1), "still the first try");
}

#[test]
fn without_a_place_to_write_it_down_nothing_is_sent() {
    let t = Test::new();
    // A folder stands where the file should be.
    let path = t.dir.path().join("ci-return.json");
    std::fs::remove_file(&path).unwrap();
    std::fs::create_dir_all(path.join("x")).unwrap();
    t.tick().after(30);
    assert_eq!((t.sent(), t.reruns().len()), (0, 0));
}

#[test]
fn github_is_asked_sparingly_and_an_error_only_makes_the_pause_longer() {
    let t = Test::new();
    t.world().report = Some(report("a", vec![check(1, "test", Outcome::Pending)]));
    for _ in 0..120 {
        t.after(30);
    }
    assert!((25..=31).contains(&t.asked()), "every two minutes in an hour: {}", t.asked());

    let t = Test::new();
    t.world().report = None;
    for _ in 0..(6 * 120) {
        t.after(30);
    }
    assert!(t.asked() <= 11, "six hours without a network: {}", t.asked());
    assert_eq!((t.state(), t.sent(), t.told().len()), ("watching", 0, 0));

    // A project without tests.
    let t = Test::new();
    t.world().report = Some(report("a", vec![]));
    for _ in 0..240 {
        t.after(30);
    }
    assert!(t.asked() <= 10 && t.state() == "none", "{}", t.asked());
}

#[test]
fn on_the_main_branch_only_the_own_change_goes_back() {
    for (email, sent) in [("me@example.com", 1), ("noreply@example.com", 0)] {
        let t = Test::new();
        t.world().report = Some(Report { goal: String::new(), email: email.into(), ..failure("a") });
        t.tick().after(30);
        assert_eq!((t.sent(), t.told().len()), (sent, 0), "{email}");
        // Nobody starts a run of others again.
        let t = Test::new();
        let cut = vec![check(1, "test", Outcome::Cancelled)];
        t.world().report = Some(Report { goal: String::new(), email: email.into(), ..report("a", cut) });
        t.tick().after(30);
        assert_eq!((t.reruns().len(), t.told().len()), (sent, 0), "{email}");
    }
}

#[test]
fn a_change_of_somebody_else_never_reaches_the_agent() {
    // Another address, or this one on a change that was not made here.
    for (email, made_here) in [("other@example.com", true), ("me@example.com", false)] {
        let t = Test::new();
        t.world().places[0].made_here = made_here;
        t.world().report = Some(Report { email: email.into(), ..failure("a") });
        t.tick().after(30);
        assert_eq!((t.sent(), t.logs(), t.state(), t.told().len()), (0, 0, "others", 1), "{email}");
        let t = Test::new();
        t.world().places[0].made_here = made_here;
        t.world().report = Some(Report { email: email.into(), ..report("a", vec![check(1, "test", Outcome::Cancelled)]) });
        t.tick().after(30);
        assert_eq!((t.reruns().len(), t.told().len()), (0, 0), "{email}");
    }
}

#[test]
fn a_desk_locked_while_the_logs_were_read_sends_nothing() {
    let t = Test::new();
    t.world().lock_on_log = true;
    t.tick();
    assert_eq!((t.logs(), t.sent(), t.state()), (1, 0, "ready"));
    let mut w = t.world();
    (w.locked, w.lock_on_log) = (false, false);
    drop(w);
    t.after(30);
    assert_eq!((t.sent(), t.watch.view(P, B).attempt), (1, 1));
}

#[test]
fn the_session_that_worked_last_gets_it_and_keeps_the_matter() {
    let t = Test::new();
    t.world().places[0].sessions.push(Session { active: 9, ..session("s2", State::Idle) });
    t.tick();
    assert_eq!(t.world().sent[0].0, "s2");
    t.world().places[0].sessions[0].active = 99;
    t.push("b", failure("b"));
    t.after(30).after(FIRST);
    assert_eq!(t.world().sent[1].0, "s2");
    // It was closed, so the other one goes on.
    t.world().places[0].sessions.pop();
    t.push("c", failure("c"));
    t.after(30).after(FIRST);
    assert_eq!(t.world().sent[2].0, "s1");
}

#[test]
fn a_matter_is_told_only_once_the_session_rests() {
    let t = Test::new();
    t.world().report = Some(Report { failing_there: vec!["test".into()], ..failure("a") });
    t.session(State::Working);
    t.tick().after(30);
    assert_eq!((t.state(), t.told().len()), ("goal", 0));
    t.session(State::Idle);
    t.after(30).after(30);
    assert_eq!(t.told().len(), 1);
    let t = t.restart();
    t.after(30);
    assert_eq!(t.told().len(), 1);
}
