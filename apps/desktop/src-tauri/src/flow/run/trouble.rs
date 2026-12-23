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
    let silent = s.slug("naprawia");
    turn_ends(&mut s, "naprawia");
    assert_eq!(s.run.questions.len(), 1);
    assert_eq!(s.run.questions[0].text, "Sesja skończyła bez oddania wyniku, mimo dwóch przypomnień.");
    assert!(s.last("naprawia").contains("szczegóły: B"), "the next case goes on");
    // In a new session: what the old one still hands in cannot pass for this case.
    assert_ne!(s.slug("naprawia"), silent);
    assert_eq!(s.interrupted, [silent]);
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
    let mut s = Sim::unstarted(bugs(), None);
    // Pasted, but the session stays as it was.
    s.deaf = true;
    for _ in 0..12 {
        s.tick();
    }
    assert_eq!(s.sent.len(), 1);
    for _ in 0..20 {
        s.tick();
    }
    assert_eq!(s.sent.len(), 2);
    assert!(s.last("szuka").contains("Znajdź błędy."), "the whole prompt, not just a reminder");
}

#[test]
fn an_unknown_result_is_refused_and_moves_nothing() {
    let mut s = fixing(bugs());
    s.report("naprawia", "ok");
    let report = |result: &str| Report { result: result.into(), summary: String::new(), items: None, question: None };
    let e = s.ev(Event::Reported { role: "sprawdza".into(), report: report("nie-dziala") }).unwrap_err();
    assert_eq!(e, "Wynik „nie-dziala” nie pasuje. Dozwolone: nie-przeszlo, ok.");
    s.settle();
    assert!(s.commits.is_empty());
    s.ev(Event::Reported { role: "sprawdza".into(), report: report("Nie przeszło") }).unwrap();
}

#[test]
fn a_question_needs_no_result() {
    let mut s = fixing(bugs());
    s.give("naprawia", Report { result: String::new(), ..ask("Usunąć?") });
    assert_eq!(s.run.questions.len(), 1);
}

#[test]
fn a_result_the_new_version_dropped_is_asked_about() {
    let mut s = fixing(bugs());
    s.report("naprawia", "ok");
    let report = Report { result: "nie-przeszlo".into(), summary: String::new(), items: None, question: None };
    s.ev(Event::Reported { role: "sprawdza".into(), report }).unwrap();
    let mut v = bugs();
    v["links"].as_array_mut().unwrap().remove(2);
    s.ev(Event::Apply { def: Box::new(crate::flow::def::parse(&v).unwrap()), end_at_ms: None }).unwrap();
    let slug = s.slug("sprawdza");
    s.turn(&slug, TurnState::Idle);
    s.settle();
    assert!(s.commits.is_empty(), "a refused fix is never committed");
    assert_eq!(s.run.questions.len(), 1);
}

pub(super) fn two_checkers() -> serde_json::Value {
    json!({
        "name": "Dwóch sprawdza",
        "roles": [
            {"id": "szuka", "name": "Szuka", "agent": "claude", "task": "x"},
            {"id": "naprawia", "name": "Naprawia", "agent": "codex", "task": "x", "access": "zmienia"},
            {"id": "s1", "name": "S1", "agent": "claude", "task": "x"},
            {"id": "s2", "name": "S2", "agent": "gemini", "task": "x"}
        ],
        "links": [
            {"from": "szuka", "to": "naprawia"},
            {"from": "naprawia", "to": "s1"}, {"from": "naprawia", "to": "s2"},
            {"from": "s1", "to": "naprawia", "on": "nie-przeszlo"}, {"from": "s1", "to": "szuka"},
            {"from": "s2", "to": "naprawia", "on": "nie-przeszlo"}, {"from": "s2", "to": "szuka"}
        ]
    })
}

#[test]
fn a_fix_is_committed_only_after_every_checker_accepts_it() {
    let mut s = Sim::new(two_checkers());
    s.found("szuka", &["A", "B"]);
    s.report("naprawia", "ok");
    s.report("s1", "ok");
    assert!(s.commits.is_empty(), "the second checker has not looked yet");
    assert_eq!(s.working(), ["s2"], "the next item waits for the copy");
    s.report("s2", "ok");
    assert_eq!(s.commits, ["A"]);
    assert!(s.last("naprawia").contains("szczegóły: B"));
}

#[test]
fn two_refusals_of_one_fix_come_back_as_one_case() {
    let mut s = Sim::new(two_checkers());
    s.found("szuka", &["A"]);
    s.report("naprawia", "ok");
    s.report("s1", "nie-przeszlo");
    // The other checker still looks at this version, then the fixer gets both answers.
    if s.working() == ["s2"] {
        s.report("s2", "nie-przeszlo");
    }
    let before = s.order().iter().filter(|r| **r == "naprawia").count();
    s.report("naprawia", "ok");
    s.report("s1", "ok");
    s.report("s2", "ok");
    assert_eq!(s.commits, ["A"]);
    assert_eq!(s.order().iter().filter(|r| **r == "naprawia").count(), before);
    assert_eq!(s.run.round, 2);
}

#[test]
fn an_acceptance_of_a_refused_fix_does_not_count() {
    let mut s = Sim::new(two_checkers());
    s.found("szuka", &["A"]);
    s.report("naprawia", "ok");
    s.report("s1", "nie-przeszlo");
    s.report("s2", "ok");
    assert_eq!((s.working(), s.commits.len()), (vec!["naprawia"], 0));
    s.report("naprawia", "ok");
    s.report("s1", "ok");
    s.report("s2", "ok");
    assert_eq!((s.run.round, s.commits.len()), (2, 1));
    assert_eq!(s.last("szuka").matches("Od „S2”").count(), 1, "{}", s.last("szuka"));
}

#[test]
fn a_checkers_question_takes_the_whole_case_aside() {
    let mut s = Sim::new(two_checkers());
    s.found("szuka", &["A", "B"]);
    s.report("naprawia", "ok");
    s.give("s1", ask("Czy to ma być po staremu?"));
    assert_eq!((s.aside.len(), s.commits.len()), (1, 0));
    assert!(s.last("naprawia").contains("szczegóły: B"));
    assert_eq!(s.order().iter().filter(|r| **r == "s2").count(), 0, "nothing left to check in the clean copy");
}

/// Two lines of work that need each other's code copy.
pub(super) fn crossed() -> serde_json::Value {
    json!({
        "name": "Na krzyż",
        "roles": [
            {"id": "a", "name": "A", "agent": "claude", "task": "x"},
            {"id": "l1", "name": "L1", "agent": "claude", "task": "x", "access": "zmienia", "copy": "lewa"},
            {"id": "p1", "name": "P1", "agent": "claude", "task": "x", "access": "zmienia", "copy": "prawa"},
            {"id": "l2", "name": "L2", "agent": "claude", "task": "x", "access": "zmienia", "copy": "lewa"},
            {"id": "p2", "name": "P2", "agent": "claude", "task": "x", "access": "zmienia", "copy": "prawa"}
        ],
        "links": [
            {"from": "a", "to": "l1", "split": true}, {"from": "a", "to": "p1", "split": true},
            {"from": "l1", "to": "p2"}, {"from": "p1", "to": "l2"}
        ]
    })
}

#[test]
fn cases_waiting_for_each_others_copy_never_mix_their_changes() {
    let mut s = Sim::new(crossed());
    s.found("a", &["X", "Y"]);
    assert_eq!(s.working(), ["l1", "p1"]);
    let (l1, p1) = (s.slug("l1"), s.slug("p1"));
    let report = Report { result: "ok".into(), summary: String::new(), items: None, question: None };
    s.ev(Event::Reported { role: "l1".into(), report: report.clone() }).unwrap();
    s.ev(Event::Reported { role: "p1".into(), report }).unwrap();
    s.turn(&l1, TurnState::Idle);
    s.turn(&p1, TurnState::Idle);
    s.settle();
    assert_eq!(s.aside.len(), 1, "one of them steps back with its changes on a branch");
    assert_eq!(s.working().len(), 1);
    assert_eq!(s.run.questions[0].text, "Ta sprawa i inna czekały nawzajem na swoje kopie kodu. Ta ustąpiła.");
}

#[test]
fn a_huge_report_is_cut_down_before_it_travels() {
    let mut s = fixing(bugs());
    let items = (0..5000).map(|i| ReportItem { title: format!("{i} {}", "x".repeat(1000)), detail: "y".repeat(50_000) }).collect();
    s.give("naprawia", Report { result: "ok".into(), summary: "z".repeat(500_000), items: Some(items), question: None });
    assert!(s.last("sprawdza").chars().count() < 40_000, "{}", s.last("sprawdza").chars().count());
    assert!(serde_json::to_string(&s.run).unwrap().len() < 4_000_000);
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
fn a_question_from_a_session_closed_right_after_goes_to_the_owner() {
    let mut s = fixing(with(bugs(), "stuck", json!("zdecyduj")));
    s.ev(Event::Reported { role: "naprawia".into(), report: ask("Usunąć?") }).unwrap();
    let slug = s.slug("naprawia");
    s.turn(&slug, TurnState::Gone);
    s.settle();
    assert_eq!(s.run.questions.len(), 1);
    assert!(s.last("naprawia").contains("szczegóły: B"));
}

#[test]
fn a_question_from_a_session_that_hangs_goes_to_the_owner() {
    let mut s = fixing(with(bugs(), "stuck", json!("zdecyduj")));
    s.ev(Event::Reported { role: "naprawia".into(), report: ask("Usunąć?") }).unwrap();
    s.now += 16 * MIN;
    s.settle();
    assert_eq!(s.run.questions.len(), 1);
}

#[test]
fn a_removed_session_is_not_opened_again() {
    let mut s = fixing(bugs());
    let mut v = bugs();
    v["roles"].as_array_mut().unwrap().remove(1);
    v["links"] = json!([{"from": "szuka", "to": "sprawdza"}, {"from": "sprawdza", "to": "szuka"}]);
    s.ev(Event::Apply { def: Box::new(crate::flow::def::parse(&v).unwrap()), end_at_ms: None }).unwrap();
    let slug = s.slug("naprawia");
    s.turn(&slug, TurnState::Gone);
    s.settle();
    assert_eq!(s.opened.iter().filter(|r| *r == "naprawia").count(), 1);
    assert_eq!(s.run.questions.len(), 2, "both cases wait for the owner");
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
    assert_eq!(s.interrupted, [old], "it must not come back to life in the same copy");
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
    let slug = s.slug("szuka");
    for _ in 0..4 {
        s.turn(&slug, TurnState::Idle);
        s.now += 2000;
        let fx = s.run.on(Event::Tick(s.turns.clone()), s.now).unwrap();
        assert!(matches!(fx[0], Effect::Send { .. }));
        s.turn(&slug, TurnState::Working);
        s.ev(Event::SendFailed { role: "szuka".into(), error: BUSY.into() }).unwrap();
        s.wait(20 * MIN);
    }
    assert!(s.sent.is_empty() && s.run.questions.is_empty());
    s.turn(&slug, TurnState::Idle);
    s.settle();
    assert_eq!(s.order(), ["szuka"]);
}

/// Desk looks at the sessions for this long; nobody touches them.
fn minutes(s: &mut Sim, n: i64) {
    for _ in 0..n * MIN / 2000 {
        s.tick();
    }
}

#[test]
fn a_message_left_unsent_in_a_session_does_not_hold_the_case_forever() {
    let mut s = Sim::unstarted(bugs(), None);
    s.tick();
    let first = s.slug("szuka");
    s.busy.push(first.clone());
    for _ in 0..20 {
        // The owner is still writing.
        s.turn(&first, TurnState::Idle);
        minutes(&mut s, 1);
    }
    minutes(&mut s, 13);
    assert_eq!((s.slug("szuka"), s.sent.len()), (first.clone(), 0));
    minutes(&mut s, 3);
    let second = s.slug("szuka");
    assert_ne!(second, first);
    assert_eq!((s.order(), s.run.questions.len()), (vec!["szuka"], 0));
    assert!(s.run.bus.iter().any(|m| m.text.contains("niewysłana wiadomość")));
}

#[test]
fn a_second_session_that_takes_no_prompt_is_asked_about() {
    let mut s = Sim::unstarted(bugs(), None);
    s.tick();
    s.busy.extend([s.slug("szuka"), "szuka-2".to_string()]);
    minutes(&mut s, 35);
    assert_eq!(s.opened, ["szuka", "szuka"]);
    assert_eq!(s.run.questions[0].text, "Sesja nie przyjmuje poleceń, druga z kolei. Otwórz ją i sprawdź, co na niej widać.");
}

#[test]
fn a_session_that_hangs_before_its_prompt_is_replaced() {
    let mut s = Sim::unstarted(bugs(), None);
    s.tick();
    let first = s.slug("szuka");
    s.turn(&first, TurnState::Working);
    minutes(&mut s, 14);
    assert_eq!(s.slug("szuka"), first);
    minutes(&mut s, 2);
    assert_ne!(s.slug("szuka"), first);
    assert_eq!((s.order(), s.run.questions.len()), (vec!["szuka"], 0));
    assert_eq!(s.interrupted, [first], "it must not come back to life next to the new one");
}

#[test]
fn a_session_removed_before_it_took_its_prompt_leaves_its_case_to_the_owner() {
    let mut s = Sim::new(bugs());
    s.busy.push("naprawia-2".into());
    s.report_items("szuka", &["A"]);
    assert_eq!(s.run.roles["naprawia"].slug.as_deref(), Some("naprawia-2"));
    // Its prompt is on the way when the owner takes it out of the workflow.
    s.now += 2000;
    let fx = s.run.on(Event::Tick(s.turns.clone()), s.now).unwrap();
    assert!(matches!(fx[0], Effect::Send { .. }));
    let mut v = bugs();
    v["roles"].as_array_mut().unwrap().remove(1);
    v["links"] = json!([{"from": "szuka", "to": "sprawdza"}, {"from": "sprawdza", "to": "szuka"}]);
    s.ev(Event::Apply { def: Box::new(crate::flow::def::parse(&v).unwrap()), end_at_ms: None }).unwrap();
    s.ev(Event::SendFailed { role: "naprawia".into(), error: BUSY.into() }).unwrap();
    s.settle();
    assert_eq!(s.run.questions.len(), 1);
    assert_eq!(s.working(), ["szuka"], "the next round goes on");
}

#[test]
fn a_session_told_to_change_files_only_now_has_its_work_saved() {
    let mut v = bugs();
    v["roles"][1]["access"] = json!("czyta");
    let mut s = Sim::new(v);
    s.busy.push("naprawia-2".into());
    s.report_items("szuka", &["A"]);
    s.ev(Event::Apply { def: Box::new(crate::flow::def::parse(&bugs()).unwrap()), end_at_ms: None }).unwrap();
    s.busy.clear();
    s.settle();
    assert!(s.last("naprawia").contains("Nie rób commitów"), "{}", s.last("naprawia"));
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    assert_eq!(s.commits, ["A"]);
}

#[test]
fn changes_set_aside_before_are_not_forgotten_when_the_case_gets_stuck_again() {
    let mut s = fixing(bugs());
    s.give("naprawia", ask("Usunąć stary koszyk?"));
    let answer = |s: &mut Sim, n: usize| {
        let id = s.run.questions[n].id;
        s.ev(Event::Answer { question: id, text: "Tak.".into() }).unwrap();
    };
    answer(&mut s, 0);
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    assert!(s.last("naprawia").contains("odlozone-1"));
    // It asks again before it has brought its changes back: the copy is clean.
    s.nothing_changed = true;
    s.give("naprawia", ask("A nowy?"));
    answer(&mut s, 1);
    s.found("szuka", &[]);
    assert!(s.last("naprawia").contains("A nowy?"));
    assert!(s.last("naprawia").contains("git cherry-pick --no-commit wf/nocne-1/odlozone-1"), "{}", s.last("naprawia"));
    // The next set of changes holds the earlier one.
    s.nothing_changed = false;
    s.give("naprawia", ask("A rabat?"));
    answer(&mut s, 2);
    s.found("szuka", &[]);
    let p = s.last("naprawia");
    assert!(p.contains("--no-commit wf/nocne-1/odlozone-3") && !p.contains("odlozone-1"), "{p}");
}

#[test]
fn a_result_handed_in_before_the_prompt_is_not_an_answer_to_it() {
    let mut s = Sim::unstarted(bugs(), None);
    s.tick();
    let report = || Event::Reported { role: "szuka".into(), report: Report { result: "ok".into(), summary: String::new(), items: None, question: None } };
    let refused = "Ta sesja nie ma teraz sprawy do oddania.";
    assert_eq!(s.ev(report()).unwrap_err(), refused, "the session is only opening");
    s.now += 2000;
    let fx = s.run.on(Event::Tick(s.turns.clone()), s.now).unwrap();
    assert!(matches!(fx[0], Effect::Send { .. }));
    assert_eq!(s.ev(report()).unwrap_err(), refused, "the prompt is on its way");
    s.ev(Event::Sent { role: "szuka".into() }).unwrap();
    s.ev(report()).unwrap();
}

#[test]
fn an_open_question_never_leaves_the_bus() {
    let mut s = fixing(bugs());
    s.give("naprawia", ask("Usunąć stary koszyk?"));
    let id = s.run.questions[0].id;
    let asked = |s: &Sim| s.run.bus.iter().any(|m| m.kind == BusKind::Question && m.question == Some(id));
    let noise = |s: &mut Sim| {
        for n in 0..2 * MAX_BUS {
            s.ev(Event::Note { kind: BusKind::Note, text: format!("{n}") }).unwrap();
        }
    };
    noise(&mut s);
    assert_eq!((asked(&s), s.run.bus.len()), (true, MAX_BUS));
    s.ev(Event::Answer { question: id, text: "Tak.".into() }).unwrap();
    noise(&mut s);
    assert!(!asked(&s), "answered ones go like everything else");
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
fn a_session_whose_disk_is_away_opens_after_resume() {
    let mut s = Sim::unstarted(bugs(), None);
    s.now += 2000;
    let opened = s.run.on(Event::Tick(s.turns.clone()), s.now).unwrap();
    assert!(opened.iter().any(|e| matches!(e, Effect::Open { role } if role == "szuka")), "{opened:?}");
    s.ev(Event::NoDisk { role: "szuka".into(), why: "Dysk „agents” jest odłączony".into() }).unwrap();
    s.wait(10 * MIN);
    assert_eq!((s.run.state, s.run.reason.as_str()), (RunState::Paused, "Dysk „agents” jest odłączony"));
    assert_eq!((s.opened.len(), s.sent.len(), s.run.questions.len()), (0, 0, 0));
    s.ev(Event::Resume).unwrap();
    s.settle();
    assert_eq!((s.run.state, s.opened.len(), s.order()), (RunState::Running, 1, vec!["szuka"]));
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
    // The ones without a case would all start working at once: they get it with the next one.
    assert_eq!(s.said, [(s.slug("naprawia"), "Kończymy o 6.".to_string())]);
    for role in ["szuka", "sprawdza"] {
        assert_eq!(s.run.roles[role].notes, ["Kończymy o 6."]);
    }
    assert_eq!(s.run.bus.last().unwrap().text, "Wiadomość trafi z następną sprawą do: Szuka, Sprawdza.");
}

#[test]
fn owner_text_does_not_wake_a_session_while_another_works_in_its_copy() {
    let mut s = fixing(bugs());
    s.ev(Event::Say { role: Some("szuka".into()), text: "Szukaj też w rabatach.".into() }).unwrap();
    assert!(s.said.is_empty());
    for _ in 0..2 {
        s.report("naprawia", "ok");
        s.report("sprawdza", "ok");
    }
    assert!(s.last("szuka").contains("Szukaj też w rabatach."));
    // Nobody works now, so it can answer right away.
    s.give("szuka", ask("Który sklep?"));
    assert_eq!(s.run.state, RunState::Waiting);
    s.ev(Event::Say { role: Some("szuka".into()), text: "Zaraz sprawdzę.".into() }).unwrap();
    assert_eq!(s.said, [(s.slug("szuka"), "Zaraz sprawdzę.".to_string())]);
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
fn nothing_changed_means_no_branch_to_speak_of() {
    let mut s = Sim::new(bugs());
    s.found("szuka", &["A"]);
    s.nothing_changed = true;
    s.give("naprawia", ask("Usunąć?"));
    let id = s.run.questions[0].id;
    s.ev(Event::Answer { question: id, text: "Tak.".into() }).unwrap();
    s.found("szuka", &[]);
    assert_eq!(s.working(), ["naprawia"]);
    assert!(!s.last("naprawia").contains("cherry-pick"), "{}", s.last("naprawia"));
    assert!(!s.run.bus.iter().any(|m| m.text.contains("odlozone")));
}

#[test]
fn a_session_removed_while_it_opens_leaves_its_case_to_the_owner() {
    let mut s = Sim::new(bugs());
    s.broken = Some("chwilowo".into());
    s.found("szuka", &["A"]);
    let mut v = bugs();
    v["roles"].as_array_mut().unwrap().remove(1);
    v["links"] = json!([{"from": "szuka", "to": "sprawdza"}, {"from": "sprawdza", "to": "szuka"}]);
    s.ev(Event::Apply { def: Box::new(crate::flow::def::parse(&v).unwrap()), end_at_ms: None }).unwrap();
    s.broken = None;
    s.settle();
    assert_eq!(s.run.questions.len(), 1);
    assert_eq!(s.working(), ["szuka"], "the next round goes on");
}

#[test]
fn only_effects_that_still_matter_are_wanted() {
    let mut s = Sim::unstarted(bugs(), None);
    let fx = s.run.on(Event::Tick(BTreeMap::new()), 0).unwrap();
    assert!(matches!(&fx[0], Effect::Open { role } if role == "szuka"));
    assert!(s.run.wants(&fx[0]));
    s.run.on(Event::Stop, 0).unwrap();
    assert!(!s.run.wants(&fx[0]));
    assert!(s.run.wants(&Effect::Commit { job: 1, copy: "wspolna".into(), message: "x".into() }), "accepted work is saved anyway");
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
fn a_failed_commit_pauses_the_run_and_is_tried_again_after_resume() {
    let mut s = Sim::new(bugs());
    s.found("szuka", &["A", "B"]);
    s.report("naprawia", "ok");
    s.unsaved = Some("index.lock".into());
    s.report("sprawdza", "ok");
    let m = s.run.bus.iter().find(|m| m.kind == BusKind::Error).unwrap();
    assert!(m.text.contains("index.lock"), "{}", m.text);
    assert_eq!((s.run.state, s.working().len()), (RunState::Paused, 0), "B must not start among the changes of A");
    assert_eq!(s.notices.len(), 1);
    s.unsaved = None;
    s.ev(Event::Resume).unwrap();
    s.settle();
    assert_eq!((s.commits.len(), s.working()), (1, vec!["naprawia"]));
    assert!(s.last("naprawia").contains("szczegóły: B"));
}

#[test]
fn a_run_that_cannot_save_still_ends_at_the_hour() {
    let mut s = Sim::until(bugs(), Some(60 * MIN));
    s.found("szuka", &["A"]);
    s.report("naprawia", "ok");
    s.unsaved = Some("dysk pełny".into());
    s.report("sprawdza", "ok");
    s.wait(61 * MIN);
    assert_eq!(s.run.state, RunState::Done);
}

#[test]
fn a_checkers_answered_question_goes_back_to_the_one_who_can_restore_the_changes() {
    let mut s = Sim::new(bugs());
    s.found("szuka", &["A"]);
    s.report("naprawia", "ok");
    s.give("sprawdza", ask("Czy rabat ma się sumować?"));
    let id = s.run.questions[0].id;
    s.ev(Event::Answer { question: id, text: "Tak.".into() }).unwrap();
    // The next round has started meanwhile and has the copy.
    s.found("szuka", &[]);
    assert_eq!(s.working(), ["naprawia"]);
    let p = s.last("naprawia");
    assert!(p.contains("Czy rabat ma się sumować?") && p.contains("Tak."), "{p}");
    assert!(p.contains("git cherry-pick --no-commit wf/nocne-1/odlozone-1"), "{p}");
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    assert_eq!(s.commits, ["A"]);
}

#[test]
fn a_case_with_two_questions_waits_for_both_answers() {
    let mut v = two_checkers();
    v["roles"][3]["copy"] = json!("druga");
    let mut s = Sim::new(v);
    s.found("szuka", &["A"]);
    s.report("naprawia", "ok");
    assert_eq!(s.working(), ["s1", "s2"]);
    s.give("s1", ask("Pierwsze?"));
    assert!(s.aside.is_empty(), "the other checker still looks");
    let id = s.run.questions[0].id;
    s.ev(Event::Answer { question: id, text: "Raz.".into() }).unwrap();
    s.settle();
    assert_eq!(s.working(), ["s2"]);
    s.give("s2", ask("Drugie?"));
    assert_eq!((s.aside.len(), s.working()), (1, vec!["szuka"]));
    let id = s.run.questions[1].id;
    s.ev(Event::Answer { question: id, text: "Dwa.".into() }).unwrap();
    s.found("szuka", &[]);
    assert_eq!(s.working(), ["naprawia"]);
    let p = s.last("naprawia");
    assert!(p.contains("Raz.") && p.contains("Dwa."), "{p}");
}

#[test]
fn the_commit_says_what_the_fixer_did() {
    let mut s = Sim::new(bugs());
    s.found("szuka", &["A"]);
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    assert!(s.messages[0].contains("naprawia: ok") && !s.messages[0].contains("sprawdza"), "{}", s.messages[0]);
}
