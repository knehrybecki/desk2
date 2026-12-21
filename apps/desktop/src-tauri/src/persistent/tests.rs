use super::*;
use std::sync::atomic::AtomicI64;

fn clock() -> (Arc<AtomicI64>, Box<dyn Fn() -> i64 + Send + Sync>) {
    let t = Arc::new(AtomicI64::new(1_000_000));
    let c = t.clone();
    (t, Box::new(move || c.load(Ordering::SeqCst)))
}

fn engine(dir: &Path) -> (Persistent, Arc<AtomicI64>, Arc<Mutex<Vec<Value>>>) {
    let (t, now) = clock();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    let e = Persistent::with_clock(dir.to_path_buf(), Box::new(move |_, v| sink.lock().unwrap().push(v)), now);
    (e, t, seen)
}

fn req(objective: &str) -> StartRequest {
    StartRequest {
        objective: objective.into(), max_rounds: None, max_minutes: None, max_consecutive_errors: None,
        max_agents: None, max_parallel_agents: None, verify_command: None, verify_cwd: None, verify_timeout_seconds: None,
    }
}

fn started(e: &Persistent, r: StartRequest) -> String {
    e.start("c", r).unwrap();
    e.begin_round("c", false).unwrap()
}

#[test]
fn start_needs_an_objective_and_counts_round_one() {
    let dir = tempfile::tempdir().unwrap();
    let (e, ..) = engine(dir.path());
    assert!(e.start("c", req("  ")).is_err());
    let prompt = started(&e, req("ship it"));
    assert!(prompt.contains("Round: 1/50") && prompt.contains("\"ship it\""));
    assert_eq!(e.get("c").rounds, 1);
    assert!(e.start("c", req("again")).is_err(), "already active");
}

#[test]
fn every_finished_turn_sends_the_next_round_until_the_round_budget() {
    let dir = tempfile::tempdir().unwrap();
    let (e, ..) = engine(dir.path());
    started(&e, StartRequest { max_rounds: Some(3), ..req("x") });
    let Next::Round(p2) = e.on_turn_end("c", false, false, false) else { panic!("round 2") };
    assert!(p2.contains("Round: 2/3"));
    let Next::Round(p3) = e.on_turn_end("c", false, false, false) else { panic!("round 3") };
    assert!(p3.contains("Round: 3/3"));
    assert_eq!(e.on_turn_end("c", false, false, false), Next::Nothing);
    let run = e.get("c");
    assert_eq!((run.status, run.reason.as_deref()), (Status::Paused, Some("round-limit")));
}

#[test]
fn time_budget_pauses_the_run() {
    let dir = tempfile::tempdir().unwrap();
    let (e, t, _) = engine(dir.path());
    started(&e, StartRequest { max_minutes: Some(10), ..req("x") });
    t.fetch_add(11 * 60_000, Ordering::SeqCst);
    assert_eq!(e.on_turn_end("c", false, false, false), Next::Nothing);
    assert_eq!(e.get("c").reason.as_deref(), Some("time-limit"));
}

#[test]
fn consecutive_errors_pause_but_a_good_turn_resets_the_streak() {
    let dir = tempfile::tempdir().unwrap();
    let (e, ..) = engine(dir.path());
    started(&e, StartRequest { max_consecutive_errors: Some(2), ..req("x") });
    assert!(matches!(e.on_turn_end("c", false, true, false), Next::Round(_)));
    assert!(matches!(e.on_turn_end("c", false, false, false), Next::Round(_)));
    assert!(matches!(e.on_turn_end("c", false, true, false), Next::Round(_)));
    assert_eq!(e.on_turn_end("c", false, true, false), Next::Nothing);
    assert_eq!(e.get("c").reason.as_deref(), Some("error"));
}

#[test]
fn an_interrupted_turn_pauses_and_only_a_human_resumes() {
    let dir = tempfile::tempdir().unwrap();
    let (e, ..) = engine(dir.path());
    started(&e, req("x"));
    assert_eq!(e.on_turn_end("c", true, false, false), Next::Nothing);
    assert_eq!(e.get("c").status, Status::Paused);
    // A later turn end (e.g. the human typed something) never restarts it by itself.
    assert_eq!(e.on_turn_end("c", false, false, false), Next::Nothing);
    assert_eq!(e.get("c").status, Status::Paused);
    e.resume("c", ResumePatch::default()).unwrap();
    assert!(e.begin_round("c", false).is_some());
}

#[test]
fn resume_with_an_exhausted_budget_asks_for_a_bigger_one() {
    let dir = tempfile::tempdir().unwrap();
    let (e, ..) = engine(dir.path());
    started(&e, StartRequest { max_rounds: Some(1), ..req("x") });
    e.on_turn_end("c", false, false, false);
    assert!(e.resume("c", ResumePatch::default()).is_err());
    assert!(e.resume("c", ResumePatch { max_rounds: Some(5), ..Default::default() }).is_ok());
    assert!(matches!(e.on_turn_end("c", false, false, false), Next::Round(_)));
}

#[test]
fn restart_brings_an_active_run_back_paused_and_never_auto_resumes() {
    let dir = tempfile::tempdir().unwrap();
    {
        let (e, ..) = engine(dir.path());
        started(&e, StartRequest { verify_command: Some("true".into()), ..req("keep going") });
        assert_eq!(e.get("c").status, Status::Active);
    }
    let (e, ..) = engine(dir.path());
    let run = e.get("c");
    assert_eq!((run.status, run.reason.as_deref()), (Status::Paused, Some("restarted")));
    assert_eq!(run.verify_command.as_deref(), Some("true"));
    assert_eq!(run.objective, "keep going");
    assert_eq!(e.on_turn_end("c", false, false, false), Next::Nothing);
    assert!(e.begin_round("c", false).is_none());
}

#[test]
fn restore_tolerates_garbage_and_clamps_bad_numbers() {
    assert_eq!(Run::restore("not json"), Run::default());
    let run = Run::restore(r#"{"status":"paused","maxRounds":0,"maxMinutes":0,"maxParallelAgents":0,"objective":"o"}"#);
    assert_eq!((run.max_rounds, run.max_minutes, run.max_parallel_agents), (50, 120, 4));
    let idle = Run::restore(r#"{"status":"idle","verifyCommand":"  pnpm test  ","objective":"stale"}"#);
    assert_eq!((idle.verify_command.as_deref(), idle.objective.as_str()), (Some("pnpm test"), ""));
}

#[test]
fn finishing_without_a_gate_needs_a_summary() {
    let dir = tempfile::tempdir().unwrap();
    let (e, ..) = engine(dir.path());
    started(&e, req("x"));
    assert!(e.finish("c", "  ", dir.path(), false).is_err());
    e.confirm_finish("c", None).unwrap();
    let out = e.finish("c", "all green: pnpm test", dir.path(), false).unwrap();
    assert_eq!(out["accepted"], true);
    assert_eq!(e.get("c").status, Status::Done);
    assert_eq!(e.on_turn_end("c", false, false, false), Next::Nothing);
}

#[test]
fn the_verify_gate_counts_only_with_exit_zero() {
    let dir = tempfile::tempdir().unwrap();
    let (e, ..) = engine(dir.path());
    #[cfg(windows)]
    let command = r#"echo "boom" & exit /b 3"#;
    #[cfg(not(windows))]
    let command = "echo boom; exit 3";
    started(&e, StartRequest { verify_command: Some(command.into()), ..req("x") });
    e.confirm_finish("c", None).unwrap();
    let out = e.finish("c", "done, trust me", dir.path(), false).unwrap();
    assert_eq!(out["accepted"], false);
    let run = e.get("c");
    assert_eq!(run.status, Status::Active, "a failing gate keeps working");
    let last = run.last_verification.clone().unwrap();
    assert_eq!((last.passed, last.exit_code), (false, 3));
    assert!(last.output.contains("boom"));
    // The next round tells the agent what failed.
    let Next::Round(prompt) = e.on_turn_end("c", false, false, false) else { panic!("next round") };
    assert!(prompt.contains("Last verification failed (exit 3)") && prompt.contains("boom"));
    assert!(prompt.contains("the owner must review the diff"));
}

#[test]
fn a_passing_gate_finishes_and_runs_in_the_configured_folder() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("marker"), "x").unwrap();
    let (e, ..) = engine(dir.path());
    started(&e, StartRequest {
        verify_command: Some("test -f marker".into()),
        verify_cwd: Some(dir.path().display().to_string()),
        ..req("x")
    });
    e.confirm_finish("c", None).unwrap();
    let out = e.finish("c", "verified", Path::new("/nonexistent"), false).unwrap();
    assert_eq!(out["accepted"], true);
    assert_eq!(e.get("c").status, Status::Done);
}

#[cfg(unix)]
#[test]
fn a_changed_verify_script_requires_a_separate_owner_confirmation_with_a_diff() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path();
    let script = cwd.join("verify work");
    std::fs::write(&script, "#!/bin/sh\necho original\n").unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
    let (e, _, events) = engine(cwd);
    started(&e, StartRequest {
        verify_command: Some("'./verify work'".into()),
        verify_cwd: Some(cwd.display().to_string()),
        ..req("x")
    });
    e.confirm_finish("c", None).unwrap(); // This covers the independent review only.
    std::fs::write(&script, "#!/bin/sh\necho changed\n").unwrap();

    let result = e.finish("c", "summary", cwd, false).unwrap();
    assert_eq!(result["accepted"], false);
    assert_eq!(result["needsHumanConfirmation"], true);
    assert_eq!(result["run"]["lastVerification"]["passed"], true);
    assert!(result["run"]["verificationReview"].is_null());
    assert_eq!(e.on_turn_end("c", false, false, false), Next::Nothing);
    assert_eq!(e.finish("c", "retry", cwd, false).unwrap()["accepted"], false);

    let owner = events.lock().unwrap().last().unwrap().clone();
    let review = &owner["verificationReview"];
    let diff = review["diff"].as_str().unwrap();
    assert!(diff.contains("verify work") && diff.contains("SHA-256"));
    assert!(diff.contains("-echo original\n+echo changed"));
    assert!(e.confirm_finish("c", None).is_err());
    assert!(e.confirm_finish("c", Some("stale")).is_err());
    let confirmed = e.confirm_finish("c", review["id"].as_str()).unwrap();
    assert_eq!(confirmed.status, Status::Done);
    assert_eq!(confirmed.reason.as_deref(), Some("finished (verified, but the check itself changed): summary"));
}

#[test]
fn package_scripts_and_named_test_configs_are_hashed_from_the_start() {
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path();
    let package = cwd.join("package.json");
    let config_file = cwd.join("test config.ts");
    let cli_config = cwd.join("cli.conf");
    std::fs::write(&package, r#"{"version":"1","scripts":{"check":"vitest --config='test config.ts'"}}"#).unwrap();
    std::fs::write(&config_file, "export default { include: ['src/**'] }").unwrap();
    std::fs::write(&cli_config, "strict=true").unwrap();
    let baseline = VerificationFiles::capture("true;pnpm run check --config cli.conf", cwd);
    std::fs::write(&package, r#"{"version":"2","scripts":{"check":"vitest --config='test config.ts'"}}"#).unwrap();
    assert!(baseline.diff(&baseline.recapture()).is_empty(), "only package scripts are versioned for the check");

    std::fs::write(&package, r#"{"scripts":{"check":"vitest --config='test config.ts' --changed"}}"#).unwrap();
    std::fs::write(&config_file, "export default { include: [] }").unwrap();
    std::fs::remove_file(cli_config).unwrap();
    let diff = baseline.diff(&baseline.recapture());
    for changed in ["package.json (scripts)", "--changed", "test config.ts", "+export default { include: [] }", "cli.conf [file absent]", "-strict=true"] {
        assert!(diff.contains(changed), "{changed} missing from the diff");
    }
}

#[test]
fn changes_during_verification_and_after_display_invalidate_automatic_finish() {
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path();
    let script = cwd.join("verify.sh");
    std::fs::write(&script, "printf 'changed\\n' > check.ini\n").unwrap();
    std::fs::write(cwd.join("check.ini"), "original\n").unwrap();
    let (e, ..) = engine(cwd);
    started(&e, StartRequest {
        verify_command: Some("sh ./verify.sh --config=check.ini".into()),
        verify_cwd: Some(cwd.display().to_string()),
        ..req("x")
    });
    e.confirm_finish("c", None).unwrap();
    assert_eq!(e.finish("c", "summary", cwd, false).unwrap()["accepted"], false);
    let presented = e.get("c").owner_view(e.now())["verificationReview"].clone();
    assert!(presented["diff"].as_str().unwrap().contains("-original\n+changed"));

    std::fs::write(cwd.join("check.ini"), "changed again\n").unwrap();
    assert!(e.confirm_finish("c", presented["id"].as_str()).is_err());
    assert_eq!(e.get("c").status, Status::Paused);
    assert_eq!(e.get("c").reason.as_deref(), Some("verify-check-changed-again"));
}

#[test]
fn a_restored_run_without_a_verification_snapshot_needs_owner_confirmation() {
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path();
    std::fs::write(cwd.join(file_name("c")), r#"{"status":"paused","objective":"x","verifyCommand":"true","startedAt":1000000}"#).unwrap();
    let (e, ..) = engine(cwd);
    e.resume("c", ResumePatch::default()).unwrap();
    e.confirm_finish("c", None).unwrap();
    assert_eq!(e.finish("c", "summary", cwd, false).unwrap()["accepted"], false);
    let owner = e.get("c").owner_view(e.now());
    assert_eq!(owner["verificationReview"]["baselineMissing"], true);
    assert!(e.confirm_finish("c", owner["verificationReview"]["id"].as_str()).is_ok());
}

#[test]
fn resuming_uses_the_files_captured_at_the_original_start() {
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path();
    let script = cwd.join("verify.sh");
    std::fs::write(&script, "echo original\n").unwrap();
    {
        let (e, ..) = engine(cwd);
        started(&e, StartRequest {
            verify_command: Some("sh ./verify.sh".into()),
            verify_cwd: Some(cwd.display().to_string()),
            ..req("x")
        });
    }
    std::fs::write(&script, "echo changed\n").unwrap();
    let (e, ..) = engine(cwd);
    e.resume("c", ResumePatch::default()).unwrap();
    e.confirm_finish("c", None).unwrap();
    assert_eq!(e.finish("c", "summary", cwd, false).unwrap()["accepted"], false);
    let owner = e.get("c").owner_view(e.now());
    assert_eq!(owner["verificationReview"]["baselineMissing"], false);
    assert!(owner["verificationReview"]["diff"].as_str().unwrap().contains("-echo original\n+echo changed"));
}

#[test]
#[cfg_attr(windows, ignore = "cmd.exe exit code for a missing command is not reliably 9009; detection on Windows needs its own fix")]
fn a_gate_that_cannot_run_or_times_out_pauses_instead_of_looping() {
    let dir = tempfile::tempdir().unwrap();
    let (e, ..) = engine(dir.path());
    started(&e, StartRequest { verify_command: Some("definitely-not-a-command-xyz".into()), ..req("x") });
    e.confirm_finish("c", None).unwrap();
    e.finish("c", "s", dir.path(), false).unwrap();
    assert_eq!(e.get("c").reason.as_deref(), Some("verify-failed"));

    #[cfg(windows)]
    let command = r#"powershell.exe -NoProfile -NonInteractive -Command "Start-Sleep -Seconds 30""#;
    #[cfg(not(windows))]
    let command = "sleep 30";
    let (e, ..) = engine(dir.path());
    started(&e, StartRequest { verify_command: Some(command.into()), verify_timeout_seconds: Some(1), ..req("x") });
    e.confirm_finish("c", None).unwrap();
    let started_at = Instant::now();
    let out = e.finish("c", "s", dir.path(), false).unwrap();
    assert!(started_at.elapsed() < Duration::from_secs(10));
    assert_eq!(out["accepted"], false);
    let run = e.get("c");
    assert_eq!(run.status, Status::Paused);
    assert!(run.last_verification.unwrap().timed_out);
}

#[test]
fn pause_kills_a_running_verification_at_once() {
    let dir = tempfile::tempdir().unwrap();
    let (e, ..) = engine(dir.path());
    let e = Arc::new(e);
    started(&e, StartRequest { verify_command: Some("sleep 30".into()), ..req("x") });
    let (e2, cwd) = (e.clone(), dir.path().to_path_buf());
    let started_at = Instant::now();
    e.confirm_finish("c", None).unwrap();
    let h = std::thread::spawn(move || e2.finish("c", "s", &cwd, false).unwrap());
    while e.get("c").activity != Some(Activity::Verifying) {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(e.pause("c", "cancelled"));
    let out = h.join().unwrap();
    assert_eq!(out["accepted"], false);
    assert!(started_at.elapsed() < Duration::from_secs(10));
    assert_eq!(e.get("c").status, Status::Paused);
}

#[test]
fn wait_ends_on_timer_human_message_or_pause() {
    let dir = tempfile::tempdir().unwrap();
    let (e, ..) = engine(dir.path());
    let e = Arc::new(e);
    started(&e, req("x"));
    assert_eq!(e.wait_ms("c", 50, "ci").unwrap()["outcome"], "timer");

    let e2 = e.clone();
    let h = std::thread::spawn(move || e2.wait_ms("c", 30_000, "ci").unwrap());
    while e.get("c").activity != Some(Activity::Waiting) {
        std::thread::sleep(Duration::from_millis(10));
    }
    let t = Instant::now();
    e.human_message("c");
    assert_eq!(h.join().unwrap()["outcome"], "woken-by-user");
    assert!(t.elapsed() < Duration::from_secs(5));

    let e2 = e.clone();
    let h = std::thread::spawn(move || e2.wait_ms("c", 30_000, "ci").unwrap());
    while e.get("c").activity != Some(Activity::Waiting) {
        std::thread::sleep(Duration::from_millis(10));
    }
    e.pause("c", "cancelled");
    assert_eq!(h.join().unwrap()["outcome"], "interrupted");
    assert!(e.wait_ms("c", 10, "x").is_err(), "no waiting once paused");
}

#[test]
fn wait_spends_no_rounds() {
    let dir = tempfile::tempdir().unwrap();
    let (e, ..) = engine(dir.path());
    started(&e, req("x"));
    e.wait_ms("c", 20, "build").unwrap();
    assert_eq!(e.get("c").rounds, 1);
}

#[test]
fn helpers_are_charged_against_the_budget_even_when_they_fail() {
    let dir = tempfile::tempdir().unwrap();
    let (e, ..) = engine(dir.path());
    started(&e, StartRequest { max_agents: Some(3), max_parallel_agents: Some(2), ..req("x") });
    let t = |r: &str| (r.to_string(), "look".to_string());
    assert!(e.team_admit("c", &[]).is_err());
    assert!(e.team_admit("c", &[t("a"), t("b"), t("c")]).is_err(), "over the parallel limit");
    assert!(e.team_admit("c", &[t("a"), t("a")]).is_err(), "roles must differ");
    assert!(e.team_admit("c", &[t("a"), ("".into(), "x".into())]).is_err());
    assert_eq!(e.get("c").agents_used, 0);
    e.team_admit("c", &[t("a"), t("review")]).unwrap();
    assert_eq!(e.get("c").activity, Some(Activity::Team));
    assert!(e.finish("c", "s", dir.path(), false).is_err(), "no finishing while helpers run");
    let out = e.team_done("c", vec![BatchEntry { role: "a".into(), agent: None, status: "failed".into() }], None);
    assert_eq!(out["agentsLeft"], 1);
    assert!(e.team_admit("c", &[t("a"), t("b")]).is_err(), "insufficient budget");
    assert!(e.team_admit("c", &[t("a")]).is_ok());
}

#[test]
fn helpers_need_a_budget_the_human_gave() {
    let dir = tempfile::tempdir().unwrap();
    let (e, ..) = engine(dir.path());
    started(&e, req("x"));
    assert!(e.team_admit("c", &[("a".into(), "b".into())]).is_err());
}

#[test]
fn stop_is_final_and_reset_returns_to_idle_keeping_the_gate() {
    let dir = tempfile::tempdir().unwrap();
    let (e, ..) = engine(dir.path());
    started(&e, StartRequest { verify_command: Some("pnpm test".into()), ..req("x") });
    e.stop("c", "need a decision").unwrap();
    assert_eq!(e.on_turn_end("c", false, false, false), Next::Nothing);
    assert!(e.resume("c", ResumePatch::default()).is_err());
    e.reset("c");
    let run = e.get("c");
    assert_eq!((run.status, run.verify_command.as_deref()), (Status::Idle, Some("pnpm test")));
}

#[test]
fn closing_chat_pauses_the_saved_run() {
    let dir = tempfile::tempdir().unwrap();
    let (e, ..) = engine(dir.path());
    started(&e, req("x"));
    e.forget("c");
    assert_eq!(e.get("c").status, Status::Paused, "a closed chat keeps its run paused on disk");
}

#[test]
fn status_changes_are_published_for_the_status_bar() {
    let dir = tempfile::tempdir().unwrap();
    let (e, _, seen) = engine(dir.path());
    started(&e, req("x"));
    e.count_worker_call("c");
    let last = seen.lock().unwrap().last().cloned().unwrap();
    assert_eq!((last["status"].as_str(), last["round"].as_u64(), last["workerCalls"].as_u64()), (Some("active"), Some(1), Some(1)));
}

#[test]
fn the_round_prompt_mentions_helpers_and_worker_only_when_available() {
    let mut run = Run { objective: "o".into(), status: Status::Active, ..Run::default() };
    let plain = run.round_prompt(1, 0, false);
    assert!(!plain.contains("persistent_team") && !plain.contains("local_worker"));
    assert!(plain.contains("owner must confirm"));
    run.max_agents = 2;
    let full = run.round_prompt(1, 0, true);
    assert!(full.contains("persistent_team") && full.contains("different model") && full.contains("local_worker"));
}

#[test]
fn a_human_start_arms_round_one_for_the_next_message_exactly_once() {
    let dir = tempfile::tempdir().unwrap();
    let (e, ..) = engine(dir.path());
    assert!(e.take_armed("c", false).is_none());
    e.start("c", req("x")).unwrap();
    let prompt = e.take_armed("c", false).unwrap();
    assert!(prompt.contains("Round: 1/50"));
    assert!(e.take_armed("c", false).is_none());
    // A round that could not be sent is armed again.
    e.round_not_sent("c", None);
    assert!(e.take_armed("c", false).unwrap().contains("Round: 1/50"));
    // A paused run is not armed until the human resumes it.
    e.pause("c", "cancelled");
    assert!(e.take_armed("c", false).is_none());
    e.resume("c", ResumePatch::default()).unwrap();
    assert!(e.take_armed("c", false).is_some());
}

#[test]
fn finishing_needs_a_fresh_independent_review_in_the_same_round() {
    let dir = tempfile::tempdir().unwrap();
    let (e, ..) = engine(dir.path());
    started(&e, StartRequest { max_agents: Some(3), ..req("x") });
    let out = e.finish("c", "done", dir.path(), true).unwrap();
    assert_eq!((out["accepted"].clone(), out["needsReview"].clone()), (false.into(), true.into()));
    assert!(out["why"].as_str().unwrap().contains("review"));
    assert_eq!(e.get("c").status, Status::Active);
    // A review helper ran and its verdict is recorded: the finish is accepted.
    e.team_admit("c", &[("review".into(), "look".into())]).unwrap();
    e.team_done("c", vec![], Some(("codex".into(), "no findings".into())));
    assert_eq!(e.get("c").review.unwrap().verdict, "no findings");
    assert_eq!(e.finish("c", "done", dir.path(), true).unwrap()["accepted"], true);
}

#[test]
fn a_review_of_an_earlier_round_does_not_count() {
    let dir = tempfile::tempdir().unwrap();
    let (e, ..) = engine(dir.path());
    started(&e, StartRequest { max_agents: Some(3), ..req("x") });
    e.team_admit("c", &[("review".into(), "look".into())]).unwrap();
    e.team_done("c", vec![], Some(("codex".into(), "ok".into())));
    assert!(matches!(e.on_turn_end("c", false, false, false), Next::Round(_)));
    let out = e.finish("c", "done", dir.path(), true).unwrap();
    assert_eq!(out["needsReview"], true, "changes of round 2 were not reviewed");
}

#[test]
fn without_a_possible_review_the_human_must_confirm_and_only_once() {
    let dir = tempfile::tempdir().unwrap();
    let (e, ..) = engine(dir.path());
    started(&e, req("x"));
    let out = e.finish("c", "done", dir.path(), false).unwrap();
    assert_eq!((out["accepted"].clone(), out["needsHumanConfirmation"].clone()), (false.into(), true.into()));
    assert!(e.get("c").awaiting_confirm);
    e.confirm_finish("c", None).unwrap();
    assert!(!e.get("c").awaiting_confirm);
    assert_eq!(e.finish("c", "done", dir.path(), false).unwrap()["accepted"], true);
    // A new run needs its own confirmation.
    started(&e, req("y"));
    assert_eq!(e.finish("c", "done", dir.path(), false).unwrap()["accepted"], false);
}

#[test]
fn the_review_gate_comes_before_the_verification_command() {
    let dir = tempfile::tempdir().unwrap();
    let marker = dir.path().join("ran");
    let (e, ..) = engine(dir.path());
    started(&e, StartRequest { verify_command: Some(format!("touch {}", marker.display())), ..req("x") });
    e.finish("c", "done", dir.path(), true).unwrap();
    assert!(!marker.exists(), "the gate command must not run before the review");
}
