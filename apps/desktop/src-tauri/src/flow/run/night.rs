//! A night without anybody at the computer: accounts run out of their limits, the
//! next ones take over, and with nobody left the run sleeps until one comes back.
use super::tests::{MIN, Sim, bugs, fan};
use super::*;
use serde_json::json;

/// "Naprawia" works on Codex and has another account of it and one of Claude behind it.
fn relay() -> serde_json::Value {
    let mut v = bugs();
    v["roles"][1]["relay"] = json!([{"account": "firma2"}, {"agent": "claude", "account": "k3"}]);
    v
}

/// "Naprawia" has the case "Zły VAT" and works on it.
fn fixing(def: serde_json::Value) -> Sim {
    let mut s = Sim::new(def);
    s.found("szuka", &["Zły VAT"]);
    assert_eq!(s.working(), ["naprawia"]);
    s
}

impl Sim {
    /// The account shows this much used, until `resets` minutes after the start.
    fn used(&mut self, account: &str, percent: f64, resets: i64) {
        self.limits.insert(account.into(), Limit { used: percent, resets_ms: resets * MIN });
        self.ev(Event::Limits(self.limits.clone())).unwrap();
    }

    /// The turn breaks off on the limit of its account.
    fn runs_out(&mut self, role: &str) {
        let slug = self.slug(role);
        self.turn(&slug, TurnState::Limit);
        self.settle();
    }

    fn ends_turn(&mut self, role: &str) {
        let slug = self.slug(role);
        self.turn(&slug, TurnState::Idle);
        for _ in 0..8 {
            self.tick();
        }
    }

    fn hands_off(&mut self, role: &str, text: &str) {
        self.ev(Event::HandedOff { role: role.into(), text: text.into() }).unwrap();
        let slug = self.slug(role);
        self.turn(&slug, TurnState::Idle);
        self.settle();
    }

    fn seat(&self, role: &str) -> String {
        self.run.to_open(role).unwrap().seats()[0].key()
    }

    fn noted(&self, part: &str) -> usize {
        self.run.bus.iter().filter(|m| m.kind == BusKind::Note && m.text.contains(part)).count()
    }
}

#[test]
fn over_the_threshold_the_next_account_finishes_the_case() {
    let mut s = fixing(relay());
    let first = s.slug("naprawia");
    let sent = s.sent.len();
    s.used("codex/", 91.0, 300);
    s.tick();
    assert_eq!((s.sent.len(), s.interrupted.len()), (sent, 0), "the turn goes on to its end");

    s.ends_turn("naprawia");
    let ask = s.last("naprawia").to_string();
    assert!(ask.contains("handoff") && !ask.contains("Napraw błąd."), "{ask}");
    assert_eq!((s.sent.len(), s.slug("naprawia")), (sent + 1, first.clone()));

    s.hands_off("naprawia", "Test dopisany, została sama poprawka w cart.ts.");
    assert_ne!(s.slug("naprawia"), first);
    assert_eq!(s.seat("naprawia"), "codex/firma2");
    let prompt = s.last("naprawia");
    assert!(prompt.contains("Napraw błąd.") && prompt.contains("Zły VAT"), "{prompt}");
    assert!(prompt.contains("została sama poprawka w cart.ts."), "{prompt}");
    assert!(prompt.contains("git status"), "{prompt}");
    assert_eq!((s.commits.len(), s.aside.len(), s.run.questions.len()), (0, 0, 0));
    assert_eq!(s.noted("„Naprawia”: konto codex ma zużyte 91% limitu. Pracę przejmuje codex firma2."), 1);

    // It is one case from the beginning to the end.
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    assert_eq!(s.commits, ["Zły VAT"]);
}

#[test]
fn a_case_handed_in_needs_no_successor() {
    let mut s = fixing(relay());
    s.used("codex/", 91.0, 300);
    let sent = s.sent.len();
    s.report("naprawia", "ok");
    assert_eq!(s.working(), ["sprawdza"]);
    assert_eq!(s.sent.len(), sent + 1);
    s.report("sprawdza", "nie-przeszlo");
    // The next time it is somebody with room to spare.
    assert_eq!(s.seat("naprawia"), "codex/firma2");
    assert_eq!(s.opened.iter().filter(|r| *r == "naprawia").count(), 2);
}

/// The session may still say that it has finished after all.
#[test]
fn a_result_instead_of_a_description_is_just_as_good() {
    let mut s = fixing(relay());
    s.used("codex/", 91.0, 300);
    s.ends_turn("naprawia");
    s.report("naprawia", "ok");
    assert_eq!(s.working(), ["sprawdza"]);
}

#[test]
fn a_description_nobody_asked_for_is_refused() {
    let mut s = fixing(relay());
    let e = s.ev(Event::HandedOff { role: "naprawia".into(), text: "Nie chce mi się.".into() }).unwrap_err();
    assert_eq!(e, "Nikt teraz nie przejmuje tej sprawy. Dokończ ją i oddaj wynik.");
}

#[test]
fn at_97_percent_nobody_waits_for_the_end_of_the_turn() {
    let mut s = fixing(relay());
    let first = s.slug("naprawia");
    s.used("codex/", 97.0, 300);
    s.tick();
    assert_eq!(s.interrupted, std::slice::from_ref(&first));
    for _ in 0..8 {
        s.tick();
    }
    assert!(s.last("naprawia").contains("handoff"));
    // It writes nothing for five minutes: Desk says what it knows.
    s.wait(6 * MIN);
    assert_eq!(s.briefs, [first]);
    assert_eq!(s.seat("naprawia"), "codex/firma2");
    assert!(s.last("naprawia").contains("(zebrane przez Deska)"));
}

#[test]
fn a_limit_error_hands_over_what_desk_knows() {
    let mut s = fixing(relay());
    let first = s.slug("naprawia");
    let to_first = |s: &Sim| s.sent_to.iter().filter(|t| **t == first).count();
    let before = to_first(&s);
    s.runs_out("naprawia");
    assert_eq!((to_first(&s), s.briefs.clone(), s.interrupted.clone()), (before, vec![first.clone()], vec![first.clone()]));
    assert_eq!(s.seat("naprawia"), "codex/firma2");
    assert!(s.last("naprawia").contains("(zebrane przez Deska)"));
    assert_eq!(s.noted("„Naprawia”: limit konta codex się skończył. Pracę przejmuje codex firma2."), 1);
}

#[test]
fn a_result_given_just_before_the_limit_counts() {
    let mut s = fixing(relay());
    s.ev(Event::Reported { role: "naprawia".into(), report: Report { result: "ok".into(), summary: "gotowe".into(), items: None, question: None } }).unwrap();
    s.runs_out("naprawia");
    assert_eq!(s.working(), ["sprawdza"]);
    assert!(s.briefs.is_empty());
}

#[test]
fn accounts_go_round() {
    let mut s = fixing(relay());
    let first = s.slug("naprawia");
    s.used("codex/", 100.0, 60);
    s.runs_out("naprawia");
    assert_eq!(s.seat("naprawia"), "codex/firma2");
    s.used("codex/firma2", 100.0, 400);
    s.runs_out("naprawia");
    assert_eq!(s.seat("naprawia"), "claude/k3");
    // The first one has its limit back: it goes on in the session that knows the case.
    s.now = 61 * MIN;
    s.runs_out("naprawia");
    assert_eq!((s.seat("naprawia").as_str(), s.slug("naprawia")), ("codex/", first));
    assert_eq!(s.opened.iter().filter(|r| *r == "naprawia").count(), 3);
}

#[test]
fn with_every_account_used_up_the_run_sleeps_and_wakes() {
    let mut s = fixing(relay());
    for (account, resets) in [("codex/", 200), ("codex/firma2", 90), ("claude/k3", 300)] {
        s.used(account, 100.0, resets);
        s.runs_out("naprawia");
    }
    assert_eq!((s.run.roles["naprawia"].wake_ms, s.working()), (Some(90 * MIN), vec![]));
    assert_eq!(s.run.state, RunState::Running);
    let (sent, opened) = (s.sent.len(), s.opened.len());
    s.wait(90 * MIN - s.now - 1);
    assert_eq!((s.sent.len(), s.opened.len(), s.run.questions.len(), s.notices.len()), (sent, opened, 0, 0));
    assert_eq!(s.noted("Praca ruszy sama"), 1);
    s.settle();
    s.wait(MIN);
    assert_eq!((s.seat("naprawia").as_str(), s.working()), ("codex/firma2", vec!["naprawia"]));
    assert_eq!(s.run.roles["naprawia"].wake_ms, None);
    assert!(s.last("naprawia").contains("Zły VAT"));
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    assert_eq!(s.commits, ["Zły VAT"]);
}

#[test]
fn without_relief_the_same_session_goes_on_after_the_reset() {
    let mut s = fixing(bugs());
    let first = s.slug("naprawia");
    s.used("codex/", 95.0, 30);
    s.ends_turn("naprawia");
    assert!(!s.last("naprawia").contains("handoff"), "there is nobody to hand over to");
    s.used("codex/", 100.0, 30);
    s.runs_out("naprawia");
    assert_eq!((s.working(), s.run.roles["naprawia"].wake_ms), (vec![], Some(30 * MIN)));
    s.wait(32 * MIN - s.now);
    assert_eq!((s.working(), s.slug("naprawia")), (vec!["naprawia"], first));
    assert_eq!(s.opened.iter().filter(|r| *r == "naprawia").count(), 1);
}

/// Without a known hour of the reset it is tried again every half an hour.
#[test]
fn an_unknown_reset_is_tried_again_after_half_an_hour() {
    let mut s = fixing(bugs());
    let since = s.now;
    s.runs_out("naprawia");
    let wake = s.run.roles["naprawia"].wake_ms.unwrap();
    assert!((since + 30 * MIN..=since + 31 * MIN).contains(&wake));
}

#[test]
fn a_sleeping_session_leaves_room_for_the_others() {
    // Two sessions with code copies of their own, one at a time; only the first is on Codex.
    let mut def = fan(2, true, 1);
    def["roles"][2]["agent"] = json!("claude");
    let mut s = Sim::new(def);
    s.found("plan", &["A", "B"]);
    assert_eq!(s.working(), ["w0"]);
    s.runs_out("w0");
    assert_eq!(s.working(), ["w1"]);
    assert!(s.run.roles["w0"].wake_ms.is_some());
}

#[test]
fn an_account_that_cannot_open_is_skipped() {
    let mut s = Sim::new(relay());
    s.broken_seats = vec!["codex/".into()];
    s.found("szuka", &["Zły VAT"]);
    s.wait(5 * MIN);
    assert_eq!((s.seat("naprawia").as_str(), s.working()), ("codex/firma2", vec!["naprawia"]));
    assert_eq!((s.noted("nie jesteś zalogowany"), s.run.questions.len()), (1, 0));

    // Signed out: the agent stands at its login screen and never gets ready.
    let mut s = Sim::new(relay());
    s.starting_seats = vec!["codex/".into()];
    s.report_items("szuka", &["Zły VAT"]);
    s.wait(6 * MIN);
    assert_eq!((s.seat("naprawia").as_str(), s.run.questions.len()), ("codex/firma2", 0));
}

#[test]
fn when_nobody_can_open_the_owner_is_asked() {
    let mut s = Sim::new(relay());
    s.broken_seats = vec!["codex/".into(), "codex/firma2".into(), "claude/k3".into()];
    s.found("szuka", &["Zły VAT"]);
    s.wait(12 * MIN);
    assert_eq!(s.run.questions.len(), 1);
    assert!(s.run.questions[0].text.contains("nie jesteś zalogowany"), "{}", s.run.questions[0].text);
    // Signed in again, an answer is enough: every account gets another chance.
    s.broken_seats.clear();
    let question = s.run.questions[0].id;
    s.ev(Event::Answer { question, text: "Już zalogowane.".into() }).unwrap();
    s.found("szuka", &[]);
    assert_eq!((s.working(), s.run.roles["naprawia"].wake_ms), (vec!["naprawia"], None));
}

/// Claude goes on by itself once its limit is back, next to the one who took over.
#[test]
fn a_parked_session_that_wakes_up_is_stopped() {
    let mut s = fixing(relay());
    let first = s.slug("naprawia");
    s.runs_out("naprawia");
    s.interrupted.clear();
    s.turn(&first, TurnState::Working);
    s.tick();
    assert!(s.interrupted.is_empty(), "the owner may be writing there");
    s.turn(&first, TurnState::Woke);
    s.tick();
    assert_eq!(s.interrupted, [first.clone()]);
    s.tick();
    assert_eq!(s.interrupted.len(), 1, "once");
}

/// The same with nobody to take over: Desk, not the agent, says when it goes on.
#[test]
fn a_sleeping_session_that_wakes_up_by_itself_is_stopped() {
    let mut s = fixing(bugs());
    let slug = s.slug("naprawia");
    s.used("codex/", 100.0, 30);
    s.runs_out("naprawia");
    s.interrupted.clear();
    s.turn(&slug, TurnState::Woke);
    s.tick();
    assert_eq!(s.interrupted, [slug]);
}

#[test]
fn a_new_version_with_other_accounts_starts_from_the_first() {
    let mut s = fixing(relay());
    s.runs_out("naprawia");
    assert_eq!(s.seat("naprawia"), "codex/firma2");
    let mut def = relay();
    def["roles"][1]["relay"] = json!([{"agent": "gemini"}]);
    let def = crate::flow::def::parse(&def).unwrap();
    s.ev(Event::Apply { def: Box::new(def), end_at_ms: None }).unwrap();
    s.report("naprawia", "ok");
    s.report("sprawdza", "nie-przeszlo");
    // Codex without a name is still out of its limit.
    assert_eq!(s.seat("naprawia"), "gemini/");
    assert!(s.run.roles["naprawia"].parked.is_empty());
}

/// Its account rests, but Claude may still go on by itself next to whoever has the copy.
#[test]
fn a_session_let_go_by_a_new_version_is_stopped_when_it_wakes_up() {
    let changed = |s: &mut Sim, def: serde_json::Value| {
        let def = crate::flow::def::parse(&def).unwrap();
        s.ev(Event::Apply { def: Box::new(def), end_at_ms: None }).unwrap();
        s.report("naprawia", "ok");
    };
    // Other accounts, or no such session at all.
    for removed in [false, true] {
        let mut s = fixing(relay());
        let first = s.slug("naprawia");
        s.runs_out("naprawia");
        let mut def = relay();
        if removed {
            def["roles"].as_array_mut().unwrap().remove(1);
            def["links"] = json!([{"from": "szuka", "to": "sprawdza"}, {"from": "sprawdza", "to": "szuka"}]);
        } else {
            def["roles"][1]["relay"] = json!([{"agent": "gemini"}]);
        }
        changed(&mut s, def);
        s.settle();
        if !removed {
            s.report("sprawdza", "nie-przeszlo");
        }
        assert!(s.run.roles.get("naprawia").is_none_or(|r| r.sessions().all(|x| *x != first)), "removed: {removed}");
        assert!(s.run.slugs().contains(&first), "Desk still looks at it, removed: {removed}");
        s.wait(MIN);
        s.interrupted.clear();
        s.turn(&first, TurnState::Woke);
        s.tick();
        assert_eq!(s.interrupted, std::slice::from_ref(&first), "removed: {removed}");
        s.turn(&first, TurnState::Gone);
        s.tick();
        assert!(!s.run.slugs().contains(&first));
    }
}

/// Nobody may remind it any more, but what it changed must not be lost in the copy.
#[test]
fn a_turn_that_ends_without_a_result_after_the_hour_is_set_aside() {
    let mut s = Sim::until(bugs(), Some(60 * MIN));
    s.found("szuka", &["Zły VAT"]);
    s.wait(60 * MIN - s.now + 1);
    s.tick();
    let sent = s.sent.len();
    let slug = s.slug("naprawia");
    s.turn(&slug, TurnState::Idle);
    s.wait(2 * MIN);
    s.settle();
    assert_eq!((s.run.state, s.aside.len(), s.sent.len()), (RunState::Done, 1, sent));
}

#[test]
fn the_end_hour_comes_while_asleep() {
    let mut s = Sim::until(bugs(), Some(60 * MIN));
    s.found("szuka", &["Zły VAT"]);
    s.used("codex/", 100.0, 300);
    s.runs_out("naprawia");
    s.wait(61 * MIN - s.now);
    s.settle();
    assert_eq!((s.run.state, s.aside.len()), (RunState::Done, 1));
}

/// Two accounts near their limits: the work goes on until one has really run out.
#[test]
fn with_everyone_over_the_threshold_the_work_goes_on() {
    let mut s = fixing(relay());
    for account in ["codex/firma2", "claude/k3", "codex/"] {
        s.used(account, 92.0, 300);
    }
    s.ends_turn("naprawia");
    assert!(!s.last("naprawia").contains("handoff"));
    s.used("codex/", 98.0, 300);
    s.settle();
    s.wait(6 * MIN);
    assert_eq!((s.seat("naprawia").as_str(), s.run.roles["naprawia"].wake_ms), ("codex/firma2", None));
}

/// A reading is worth nothing once the limit it speaks of has been reset.
#[test]
fn an_old_reading_does_not_count() {
    let mut s = fixing(relay());
    s.used("codex/", 99.0, 0);
    s.settle();
    assert!(s.interrupted.is_empty());
}

#[test]
fn a_paused_run_hands_nothing_over() {
    let mut s = fixing(relay());
    s.ev(Event::Pause).unwrap();
    s.used("codex/", 98.0, 300);
    let sent = s.sent.len();
    s.ends_turn("naprawia");
    s.wait(10 * MIN);
    assert_eq!((s.sent.len(), s.interrupted.len()), (sent, 0));
    s.ev(Event::Resume).unwrap();
    s.wait(8 * MIN);
    assert_eq!(s.seat("naprawia"), "codex/firma2");
}
