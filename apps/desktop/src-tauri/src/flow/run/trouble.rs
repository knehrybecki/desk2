//! What happens when a session, the owner or the machine does not go along.
use super::tests::{MIN, Sim, bugs, with};
use super::*;
use serde_json::json;

fn ask(text: &str) -> Report {
    Report {
        result: "ok".into(),
        summary: "Nie wiem, co dalej.".into(),
        items: None,
        question: Some(Ask { text: text.into(), options: vec!["Tak".into(), "Nie".into()] }),
    }
}

/// The session ends its turn; Desk gets to see it for a while.
fn turn_ends(s: &mut Sim, role: &str) {
    let slug = s.slug(role);
    s.turn(&slug, TurnState::Idle);
    for _ in 0..10 {
        s.tick();
    }
}

fn fixing(def: serde_json::Value) -> Sim {
    let mut s = Sim::new(def);
    s.found("szuka", &["A", "B"]);
    s
}

#[test]
fn a_turn_without_a_report_is_reminded_twice_then_asked_about() {
    let mut s = fixing(bugs());
    let sent = s.sent.len();
    turn_ends(&mut s, "naprawia");
    assert_eq!(s.sent.len(), sent + 1);
    assert!(s.last("naprawia").contains("Desk czeka na wynik"));
    turn_ends(&mut s, "naprawia");
    assert_eq!(s.sent.len(), sent + 2);
    turn_ends(&mut s, "naprawia");
    assert_eq!(s.run.questions.len(), 1);
    assert_eq!(s.run.questions[0].text, "Sesja skończyła bez oddania wyniku, mimo dwóch przypomnień.");
    assert!(s.last("naprawia").contains("szczegóły: B"), "the next case goes on");
}

#[test]
fn a_reminder_waits_until_the_turn_has_really_ended() {
    let mut s = fixing(bugs());
    let sent = s.sent.len();
    let slug = s.slug("naprawia");
    s.turn(&slug, TurnState::Idle);
    s.tick();
    s.turn(&slug, TurnState::Working);
    s.tick();
    assert_eq!(s.sent.len(), sent, "a short gap between two steps is not the end");
}

#[test]
fn a_prompt_that_never_started_a_turn_is_sent_again() {
    let mut s = fixing(bugs());
    let slug = s.slug("naprawia");
    // Pasted, but the session stays as it was.
    s.turns.insert(slug, Turn { state: TurnState::Idle, mark: 7 });
    for _ in 0..10 {
        s.tick();
    }
    let sent = s.sent.len();
    for _ in 0..20 {
        s.tick();
    }
    assert_eq!(s.sent.len(), sent + 1);
    assert!(s.last("naprawia").contains("szczegóły: A"), "the whole prompt, not just a reminder");
}

#[test]
fn a_second_report_changes_nothing() {
    let mut s = fixing(bugs());
    let report = |result: &str| Report { result: result.into(), summary: String::new(), items: None, question: None };
    s.ev(Event::Reported { role: "naprawia".into(), report: report("ok") }).unwrap();
    let second = s.ev(Event::Reported { role: "naprawia".into(), report: report("ok") });
    assert_eq!(second.unwrap_err(), "Wynik tej sprawy jest już oddany. Zakończ turę.");
    let slug = s.slug("naprawia");
    s.turn(&slug, TurnState::Idle);
    s.settle();
    assert_eq!(s.sent.iter().filter(|(r, _)| r == "sprawdza").count(), 1);
}

#[test]
fn a_report_moves_the_case_only_after_the_turn_has_ended() {
    let mut s = fixing(bugs());
    let report = Report { result: "ok".into(), summary: String::new(), items: None, question: None };
    s.ev(Event::Reported { role: "naprawia".into(), report }).unwrap();
    s.settle();
    assert_eq!(s.working(), ["naprawia"]);
}

#[test]
fn a_late_report_for_a_set_aside_case_is_refused() {
    let mut s = Sim::new(with(bugs(), "maxSessions", json!(1)));
    s.found("szuka", &["A"]);
    s.wait(1000);
    s.now += 16 * MIN;
    s.settle();
    assert_eq!(s.run.questions.len(), 1);
    let report = Report { result: "ok".into(), summary: String::new(), items: None, question: None };
    let e = s.ev(Event::Reported { role: "naprawia".into(), report }).unwrap_err();
    assert_eq!(e, "Ta sesja nie ma teraz sprawy do oddania.");
}

#[test]
fn waits_for_the_owners_turn_before_pasting() {
    let mut s = Sim::new(bugs());
    s.found("szuka", &["A"]);
    s.report("naprawia", "ok");
    s.report("sprawdza", "nie-przeszlo");
    s.report("naprawia", "ok");
    // The owner writes to "Sprawdza" while the case is being fixed again.
    let checker = s.slug("sprawdza");
    s.report("sprawdza", "nie-przeszlo");
    s.turn(&checker, TurnState::Working);
    let before = s.sent.len();
    s.report("naprawia", "ok");
    assert_eq!(s.sent.len(), before, "`Sim` also fails when Desk pastes into a working session");
    s.turn(&checker, TurnState::Idle);
    s.settle();
    assert_eq!(s.order().last(), Some(&"sprawdza"));
}

#[test]
fn a_closed_session_is_reopened_once_with_the_same_case() {
    let mut s = fixing(bugs());
    let slug = s.slug("naprawia");
    s.turn(&slug, TurnState::Gone);
    s.settle();
    assert_eq!(s.opened, ["szuka", "naprawia", "naprawia"]);
    assert_ne!(s.slug("naprawia"), slug);
    assert!(s.last("naprawia").contains("szczegóły: A"));
    let slug = s.slug("naprawia");
    s.turn(&slug, TurnState::Gone);
    s.settle();
    assert_eq!(s.run.questions[0].text, "Sesja została zamknięta w trakcie pracy, dwa razy.");
    assert!(s.last("naprawia").contains("szczegóły: B"));
}

#[test]
fn an_idle_session_the_owner_closed_opens_again_when_needed() {
    let mut s = fixing(bugs());
    let slug = s.slug("szuka");
    s.turn(&slug, TurnState::Gone);
    s.settle();
    assert_eq!(s.opened, ["szuka", "naprawia"]);
    for _ in 0..2 {
        s.report("naprawia", "ok");
        s.report("sprawdza", "ok");
    }
    assert_eq!(s.opened, ["szuka", "naprawia", "sprawdza", "szuka"]);
}

#[test]
fn a_question_sets_the_case_aside_and_the_rest_goes_on() {
    let mut s = fixing(bugs());
    s.give("naprawia", ask("Usunąć stary koszyk?"));
    let q = &s.run.questions[0];
    assert_eq!((q.text.as_str(), q.options.len(), q.role.as_str()), ("Usunąć stary koszyk?", 2, "naprawia"));
    assert_eq!(s.aside, ["wf/nocne-1/odlozone-1"]);
    assert_eq!(s.run.items[0].state, ItemState::Aside);
    assert!(s.last("naprawia").contains("szczegóły: B"));
    let m = s.run.bus.iter().find(|m| m.kind == BusKind::Question).unwrap();
    assert_eq!((m.from.as_deref(), m.question), (Some("naprawia"), Some(q.id)));
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    assert_eq!((s.run.state, s.run.round), (RunState::Running, 2), "an open question does not stop the loop");
    assert!(s.notices.is_empty());
}

#[test]
fn an_answer_brings_the_case_back_with_the_branch_name() {
    let mut s = fixing(bugs());
    s.give("naprawia", ask("Usunąć stary koszyk?"));
    let id = s.run.questions[0].id;
    s.ev(Event::Answer { question: id, text: "Tak, usuń.".into() }).unwrap();
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    let p = s.last("naprawia");
    assert!(p.contains("szczegóły: A") && p.contains("Tak, usuń.") && p.contains("wf/nocne-1/odlozone-1"), "{p}");
    assert_eq!(s.run.questions[0].answer.as_deref(), Some("Tak, usuń."));
    let again = s.ev(Event::Answer { question: id, text: "Nie".into() }).unwrap_err();
    assert_eq!(again, "Na to pytanie już jest odpowiedź.");
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    assert!(s.run.items.iter().all(|i| i.state == ItemState::Done));
}

#[test]
fn ask_also_notifies_the_owner() {
    let mut s = fixing(with(bugs(), "stuck", json!("zapytaj")));
    s.give("naprawia", ask("Usunąć?"));
    assert_eq!((s.notices.len(), s.run.questions.len()), (1, 1));
}

#[test]
fn decide_answers_once_by_itself() {
    let mut s = fixing(with(bugs(), "stuck", json!("zdecyduj")));
    s.give("naprawia", ask("Usunąć?"));
    assert!(s.run.questions.is_empty());
    assert_eq!(s.last("naprawia"), "Zdecyduj sam: wybierz bezpieczniejsze wyjście i opisz je w podsumowaniu.");
    assert_eq!(s.working(), ["naprawia"]);
    s.give("naprawia", ask("A teraz?"));
    assert_eq!(s.run.questions.len(), 1);
}

#[test]
fn fifteen_quiet_minutes_count_as_stuck() {
    let mut s = fixing(bugs());
    let old = s.slug("naprawia");
    s.now += 14 * MIN;
    s.tick();
    assert!(s.run.questions.is_empty());
    s.now += 2 * MIN;
    s.settle();
    assert_eq!(s.run.questions[0].text, "Przez 15 minut nic się w tej sesji nie działo.");
    assert_eq!(s.run.questions[0].slug.as_deref(), Some(old.as_str()));
    assert_eq!(s.interrupted, [old.clone()]);
    assert_ne!(s.slug("naprawia"), old, "the next case gets a fresh session");
}

#[test]
fn a_session_that_works_for_hours_is_left_alone() {
    let mut s = fixing(bugs());
    s.wait(180 * MIN);
    assert!(s.run.questions.is_empty() && s.interrupted.is_empty());
}

#[test]
fn a_permission_prompt_shows_and_then_counts_as_stuck() {
    let mut s = fixing(bugs());
    let slug = s.slug("naprawia");
    s.turn(&slug, TurnState::Approval);
    s.tick();
    assert_eq!(s.run.roles["naprawia"].phase, Phase::Approval);
    s.now += 16 * MIN;
    s.settle();
    assert_eq!(s.run.questions[0].text, "Sesja czeka w terminalu na zgodę.");
}

#[test]
fn the_inner_loop_stops_after_max_tries() {
    let mut s = Sim::new(with(bugs(), "maxTries", json!(2)));
    s.found("szuka", &["A"]);
    for _ in 0..2 {
        s.report("naprawia", "ok");
        s.report("sprawdza", "nie-przeszlo");
    }
    s.report("naprawia", "ok");
    assert!(s.run.questions.is_empty());
    s.report("sprawdza", "nie-przeszlo");
    assert_eq!(s.run.questions[0].text, "Sprawa wróciła już 2 razy do „Naprawia” i dalej nie przechodzi.");
}

#[test]
fn opening_fails_three_times_before_asking() {
    let mut s = Sim::unstarted(bugs(), None);
    s.broken = Some("brak konta".into());
    s.settle();
    for _ in 0..40 {
        s.tick();
    }
    assert_eq!(s.run.questions.len(), 1);
    assert_eq!(s.run.questions[0].text, "Nie udało się otworzyć sesji: brak konta");
    assert_eq!(s.run.state, RunState::Waiting);
}

#[test]
fn a_stuck_start_waits_instead_of_spinning() {
    let mut s = Sim::new(bugs());
    s.give("szuka", ask("Który sklep?"));
    s.wait(5 * MIN);
    assert_eq!((s.run.state, s.run.round), (RunState::Waiting, 1));
    assert_eq!(s.run.reason, "Czeka na Twoją odpowiedź.");
    let id = s.run.questions[0].id;
    s.ev(Event::Answer { question: id, text: "Oba".into() }).unwrap();
    s.settle();
    assert_eq!((s.run.state, s.working()), (RunState::Running, vec!["szuka"]));
    assert!(s.last("szuka").contains("Oba"));
}

#[test]
fn three_rounds_of_nothing_but_trouble_wait_for_the_owner() {
    let mut s = Sim::until(with(bugs(), "end", json!({"at": "07:00"})), Some(600 * MIN));
    for i in 0..3 {
        s.found("szuka", &[&format!("Błąd {i}")]);
        s.give("naprawia", ask("Usunąć?"));
    }
    assert_eq!((s.run.state, s.run.round), (RunState::Waiting, 3));
}

#[test]
fn a_hung_session_is_replaced_for_the_next_case() {
    let mut s = Sim::new(bugs());
    s.found("szuka", &["A", "B"]);
    s.report("naprawia", "ok");
    // It keeps "working" on nothing after handing its case in.
    let old = s.slug("naprawia");
    s.turn(&old, TurnState::Working);
    s.report("sprawdza", "ok");
    assert_eq!(s.working().len(), 0);
    s.now += 16 * MIN;
    s.settle();
    assert_ne!(s.slug("naprawia"), old);
    assert!(s.last("naprawia").contains("szczegóły: B"));
}

#[test]
fn a_session_that_never_gets_ready_is_asked_about() {
    let mut s = Sim::unstarted(bugs(), None);
    s.tick();
    let slug = s.slug("szuka");
    s.turn(&slug, TurnState::Approval);
    s.tick();
    s.now += 6 * MIN;
    s.settle();
    assert_eq!(s.run.questions[0].text, "Sesja nie jest gotowa do pracy. Otwórz ją i sprawdź, o co pyta.");
    assert!(s.sent.is_empty());
}

#[test]
fn a_session_busy_at_the_last_moment_gets_its_prompt_later() {
    let mut s = Sim::unstarted(bugs(), None);
    s.tick();
    s.now += 2000;
    let fx = s.run.on(Event::Tick(s.turns.clone()), s.now).unwrap();
    assert!(matches!(fx[0], Effect::Send { .. }));
    let slug = s.slug("szuka");
    s.turn(&slug, TurnState::Working);
    s.ev(Event::SendFailed { role: "szuka".into(), error: BUSY.into() }).unwrap();
    s.wait(20 * MIN);
    assert!(s.sent.is_empty() && s.run.questions.is_empty());
    s.turn(&slug, TurnState::Idle);
    s.settle();
    assert_eq!(s.order(), ["szuka"]);
}

#[test]
fn a_reopened_session_is_told_about_the_unfinished_changes() {
    let mut s = fixing(bugs());
    let slug = s.slug("naprawia");
    s.turn(&slug, TurnState::Gone);
    s.settle();
    assert!(s.last("naprawia").contains("git status"), "{}", s.last("naprawia"));
}

#[test]
fn a_chain_with_an_open_question_waits_for_the_answer() {
    let mut v = bugs();
    v["links"].as_array_mut().unwrap().truncate(2);
    let mut s = Sim::new(v);
    s.found("szuka", &["A"]);
    s.give("naprawia", ask("Usunąć?"));
    assert_eq!(s.run.state, RunState::Waiting);
}

#[test]
fn the_hour_ends_a_waiting_run_too() {
    let mut s = Sim::until(bugs(), Some(60 * MIN));
    s.give("szuka", ask("Który sklep?"));
    s.wait(61 * MIN);
    assert_eq!(s.run.state, RunState::Done);
}

#[test]
fn pause_lets_turns_finish_and_starts_nothing() {
    let mut s = fixing(bugs());
    s.ev(Event::Pause).unwrap();
    s.report("naprawia", "ok");
    assert_eq!((s.run.state, s.working().len()), (RunState::Paused, 0));
    s.ev(Event::Resume).unwrap();
    s.settle();
    assert_eq!(s.working(), ["sprawdza"]);
}

#[test]
fn a_long_pause_is_not_mistaken_for_a_quiet_session() {
    let mut s = fixing(bugs());
    s.ev(Event::Pause).unwrap();
    s.now += 60 * MIN;
    s.tick();
    s.ev(Event::Resume).unwrap();
    s.settle();
    assert!(s.run.questions.is_empty());
}

#[test]
fn stop_keeps_the_sessions_and_says_why() {
    let mut s = fixing(bugs());
    let slug = s.slug("naprawia");
    s.ev(Event::Stop).unwrap();
    assert_eq!((s.run.state, s.run.reason.as_str()), (RunState::Stopped, "Zatrzymane przez Ciebie."));
    assert_eq!(s.run.roles["naprawia"].slug.as_deref(), Some(slug.as_str()));
    assert!(s.interrupted.is_empty());
    let sent = s.sent.len();
    s.wait(5 * MIN);
    assert_eq!(s.sent.len(), sent);
    assert_eq!(s.ev(Event::Pause).unwrap_err(), "Ten workflow już się skończył.");
}

#[test]
fn owner_text_goes_to_an_open_session_or_waits_for_the_next_prompt() {
    let mut s = fixing(bugs());
    s.ev(Event::Say { role: Some("naprawia".into()), text: "Nie ruszaj API.".into() }).unwrap();
    assert_eq!(s.said, [(s.slug("naprawia"), "Nie ruszaj API.".to_string())]);
    s.ev(Event::Say { role: Some("sprawdza".into()), text: "Sprawdź też mobile.".into() }).unwrap();
    assert_eq!(s.said.len(), 1);
    s.report("naprawia", "ok");
    assert!(s.last("sprawdza").contains("Sprawdź też mobile."));
    s.report("sprawdza", "nie-przeszlo");
    s.report("naprawia", "ok");
    assert!(!s.last("sprawdza").contains("Sprawdź też mobile."), "said once");
    assert_eq!(s.run.bus.iter().filter(|m| m.kind == BusKind::Owner).count(), 2);
    let e = s.ev(Event::Say { role: Some("ktos".into()), text: "x".into() }).unwrap_err();
    assert_eq!(e, "Nie ma takiej sesji w tym workflow.");
}

#[test]
fn owner_text_to_everyone_reaches_every_session() {
    let mut s = fixing(bugs());
    s.ev(Event::Say { role: None, text: "Kończymy o 6.".into() }).unwrap();
    assert_eq!(s.said.len(), 2);
    assert_eq!(s.run.roles["sprawdza"].notes, ["Kończymy o 6."]);
}

#[test]
fn apply_changes_the_next_step_only() {
    let mut s = fixing(bugs());
    let mut v = bugs();
    v["roles"][0]["task"] = json!("Szukaj tylko w koszyku.");
    v["roles"][2] = json!({"id": "testuje", "name": "Testuje", "agent": "claude", "task": "Uruchom testy."});
    v["links"] = json!([
        {"from": "szuka", "to": "naprawia"}, {"from": "naprawia", "to": "testuje"},
        {"from": "testuje", "to": "naprawia", "on": "nie-przeszlo"}, {"from": "testuje", "to": "szuka"}
    ]);
    let def = crate::flow::def::parse(&v).unwrap();
    let hash = def.hash();
    let sent = s.sent.len();
    s.ev(Event::Apply { def: Box::new(def), end_at_ms: None }).unwrap();
    s.settle();
    assert_eq!((s.sent.len(), s.run.hash.as_str()), (sent, hash.as_str()));
    s.report("naprawia", "ok");
    assert_eq!(s.working(), ["testuje"]);
    s.report("testuje", "ok");
    s.report("naprawia", "ok");
    s.report("testuje", "ok");
    assert!(s.last("szuka").contains("Szukaj tylko w koszyku."));
    assert!(!s.run.roles.contains_key("sprawdza"));
}

#[test]
fn a_changed_agent_gets_a_new_session() {
    let mut s = fixing(bugs());
    let mut v = bugs();
    v["roles"][1]["agent"] = json!("claude");
    let def = crate::flow::def::parse(&v).unwrap();
    s.ev(Event::Apply { def: Box::new(def), end_at_ms: None }).unwrap();
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    assert_eq!(s.opened, ["szuka", "naprawia", "sprawdza", "naprawia"]);
}

#[test]
fn a_failed_commit_is_written_down_and_the_run_goes_on() {
    let mut s = Sim::new(bugs());
    s.found("szuka", &["A"]);
    s.report("naprawia", "ok");
    let slug = s.slug("sprawdza");
    let report = Report { result: "ok".into(), summary: String::new(), items: None, question: None };
    s.run.on(Event::Reported { role: "sprawdza".into(), report }, s.now).unwrap();
    s.turn(&slug, TurnState::Idle);
    s.now += 2000;
    let fx = s.run.on(Event::Tick(s.turns.clone()), s.now).unwrap();
    let Effect::Commit { job, copy, .. } = fx[0].clone() else { panic!("{fx:?}") };
    s.ev(Event::SaveFailed { job, copy, error: "index.lock".into() }).unwrap();
    s.settle();
    let m = s.run.bus.iter().find(|m| m.kind == BusKind::Error).unwrap();
    assert!(m.text.contains("index.lock"), "{}", m.text);
    assert_eq!((s.run.round, s.working()), (2, vec!["szuka"]));
}
