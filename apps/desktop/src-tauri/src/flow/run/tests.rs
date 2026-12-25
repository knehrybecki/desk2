//! The run on a pretend clock: `Sim` answers every effect the way Desk would.
use super::*;
use crate::flow::def::parse;
use serde_json::{Value, json};

pub(super) const MIN: i64 = 60_000;

pub(super) struct Sim {
    pub run: Run,
    pub now: i64,
    pub turns: BTreeMap<String, Turn>,
    pub opened: Vec<String>,
    pub sent: Vec<(String, String)>,
    pub commits: Vec<String>,
    pub aside: Vec<String>,
    pub notices: Vec<String>,
    pub said: Vec<(String, String)>,
    pub interrupted: Vec<String>,
    /// Opening a session fails with this text.
    pub broken: Option<String>,
    /// Commits find no changed files.
    pub nothing_changed: bool,
    /// Pasted prompts start no turn.
    pub deaf: bool,
    /// Sessions with a message of the owner left unsent in them.
    pub busy: Vec<String>,
    /// Commits fail with this text.
    pub unsaved: Option<String>,
    pub messages: Vec<String>,
    /// The sessions of `sent`, in the same order.
    pub sent_to: Vec<String>,
    /// What the accounts show as used.
    pub limits: BTreeMap<String, Limit>,
    /// Sessions Desk described for their successors.
    pub briefs: Vec<String>,
    /// Accounts nobody is signed in to: a session does not open...
    pub broken_seats: Vec<String>,
    /// ...or opens and never gets ready.
    pub starting_seats: Vec<String>,
    slugs: u32,
}

impl Sim {
    pub fn new(def: Value) -> Self {
        Self::until(def, None)
    }

    pub fn until(def: Value, end_at_ms: Option<i64>) -> Self {
        let mut s = Self::unstarted(def, end_at_ms);
        s.settle();
        s
    }

    pub fn unstarted(def: Value, end_at_ms: Option<i64>) -> Self {
        let def = parse(&def).unwrap();
        let hash = def.hash();
        Self {
            run: Run::new("nocne-1".into(), "/p".into(), def, hash, 0, end_at_ms, true),
            now: 0,
            turns: BTreeMap::new(),
            opened: vec![],
            sent: vec![],
            commits: vec![],
            aside: vec![],
            notices: vec![],
            said: vec![],
            interrupted: vec![],
            broken: None,
            nothing_changed: false,
            deaf: false,
            busy: vec![],
            unsaved: None,
            messages: vec![],
            sent_to: vec![],
            limits: BTreeMap::new(),
            briefs: vec![],
            broken_seats: vec![],
            starting_seats: vec![],
            slugs: 0,
        }
    }

    pub fn turn(&mut self, slug: &str, state: TurnState) {
        let t = self.turns.entry(slug.into()).or_insert(Turn { state, mark: 0 });
        *t = Turn { state, mark: t.mark + 1 };
    }

    pub fn ev(&mut self, ev: Event) -> Result<usize, String> {
        let effects = self.run.on(ev, self.now)?;
        let n = effects.len();
        for e in effects {
            match e {
                Effect::Open { role } => {
                    let seat = self.run.to_open(&role).unwrap().seats()[0].key();
                    let signed_out = self.broken_seats.contains(&seat).then(|| "nie jesteś zalogowany".to_string());
                    if let Some(error) = self.broken.clone().or(signed_out) {
                        self.ev(Event::OpenFailed { role, error })?;
                        continue;
                    }
                    self.slugs += 1;
                    let slug = format!("{role}-{}", self.slugs);
                    self.opened.push(role.clone());
                    self.turn(&slug, if self.starting_seats.contains(&seat) { TurnState::Starting } else { TurnState::Idle });
                    let copy = self.run.def.role(&role).unwrap().copy.clone();
                    self.ev(Event::Opened { role, slug, dir: format!("/w/{copy}"), branch: Some(format!("wf/{copy}")) })?;
                }
                Effect::Send { role, slug, .. } if self.busy.contains(&slug) => {
                    self.ev(Event::SendFailed { role, error: BUSY.into() })?;
                }
                Effect::Send { role, slug, text } => {
                    assert_ne!(self.turns[&slug].state, TurnState::Working, "pasted into a working session");
                    self.sent.push((role.clone(), text));
                    self.sent_to.push(slug.clone());
                    if !self.deaf {
                        self.turn(&slug, TurnState::Working);
                    }
                    self.ev(Event::Sent { role })?;
                }
                Effect::Say { slug, text } => self.said.push((slug, text)),
                Effect::Interrupt { slug } => {
                    self.interrupted.push(slug.clone());
                    self.turn(&slug, TurnState::Idle);
                }
                Effect::Commit { job, copy, .. } if self.unsaved.is_some() => {
                    let error = self.unsaved.clone().unwrap();
                    self.ev(Event::SaveFailed { job, copy, error })?;
                }
                Effect::Commit { job, copy, message } => {
                    self.messages.push(message.clone());
                    let commit = (!self.nothing_changed).then(|| {
                        self.commits.push(message.lines().next().unwrap().to_string());
                        format!("c{}", self.commits.len())
                    });
                    self.ev(Event::Saved { job, copy, commit })?;
                }
                Effect::SetAside { job, copy, branch, message: _ } => {
                    self.aside.push(branch.clone());
                    let commit = (!self.nothing_changed).then(|| "a1".to_string());
                    self.ev(Event::Saved { job, copy, commit })?;
                }
                Effect::Brief { role, slug, dir: _ } => {
                    self.briefs.push(slug);
                    self.ev(Event::Briefed { role, text: "(zebrane przez Deska)".into() })?;
                }
                Effect::Notify { quiet: true, .. } => {}
                Effect::Notify { title, .. } => self.notices.push(title),
            }
        }
        Ok(n)
    }

    pub fn tick(&mut self) -> usize {
        self.now += 2000;
        self.ev(Event::Tick(self.turns.clone())).unwrap()
    }

    /// Ticks until Desk has nothing more to do on its own.
    pub fn settle(&mut self) {
        for _ in 0..30 {
            if self.tick() == 0 {
                return;
            }
        }
        panic!("the run never settles");
    }

    /// Time passes and every working session shows signs of life.
    pub fn wait(&mut self, ms: i64) {
        let end = self.now + ms;
        while self.now < end {
            self.now = (self.now + MIN).min(end);
            for t in self.turns.values_mut().filter(|t| t.state == TurnState::Working) {
                t.mark += 1;
            }
            self.ev(Event::Tick(self.turns.clone())).unwrap();
        }
    }

    pub fn slug(&self, role: &str) -> String {
        self.run.roles[role].slug.clone().unwrap_or_else(|| panic!("{role} has no session"))
    }

    pub fn give(&mut self, role: &str, report: Report) {
        let slug = self.slug(role);
        self.ev(Event::Reported { role: role.into(), report }).unwrap();
        self.turn(&slug, TurnState::Idle);
        self.settle();
    }

    pub fn report(&mut self, role: &str, result: &str) {
        self.give(role, Report { result: result.into(), summary: format!("{role}: {result}"), items: None, question: None });
    }

    fn list(items: &[&str]) -> Report {
        let items = items.iter().map(|t| ReportItem { title: (*t).into(), detail: format!("szczegóły: {t}") }).collect();
        Report { result: "ok".into(), summary: "lista".into(), items: Some(items), question: None }
    }

    pub fn found(&mut self, role: &str, items: &[&str]) {
        self.give(role, Self::list(items));
    }

    /// The same when the next session is not ready yet, so the run does not settle.
    pub fn report_items(&mut self, role: &str, items: &[&str]) {
        let slug = self.slug(role);
        self.ev(Event::Reported { role: role.into(), report: Self::list(items) }).unwrap();
        self.turn(&slug, TurnState::Idle);
        for _ in 0..5 {
            self.tick();
        }
    }

    pub fn working(&self) -> Vec<&str> {
        self.run.roles.iter().filter(|(_, r)| r.phase != Phase::Idle).map(|(id, _)| id.as_str()).collect()
    }

    pub fn last(&self, role: &str) -> &str {
        &self.sent.iter().rev().find(|(r, _)| r == role).unwrap_or_else(|| panic!("nothing sent to {role}")).1
    }

    pub fn order(&self) -> Vec<&str> {
        self.sent.iter().map(|(r, _)| r.as_str()).collect()
    }
}

pub(super) fn bugs() -> Value {
    json!({
        "name": "Nocne błędy",
        "roles": [
            {"id": "szuka", "name": "Szuka", "agent": "claude", "task": "Znajdź błędy."},
            {"id": "naprawia", "name": "Naprawia", "agent": "codex", "task": "Napraw błąd.", "access": "zmienia"},
            {"id": "sprawdza", "name": "Sprawdza", "agent": "claude", "task": "Sprawdź poprawkę."}
        ],
        "links": [
            {"from": "szuka", "to": "naprawia"},
            {"from": "naprawia", "to": "sprawdza"},
            {"from": "sprawdza", "to": "naprawia", "on": "nie-przeszlo"},
            {"from": "sprawdza", "to": "szuka"}
        ]
    })
}

pub(super) fn with(mut v: Value, key: &str, value: Value) -> Value {
    v[key] = value;
    v
}

#[test]
fn three_roles_and_two_loops_run_two_rounds() {
    let mut s = Sim::new(with(bugs(), "end", json!({"rounds": 2})));
    assert_eq!((s.run.round, s.working()), (1, vec!["szuka"]));
    s.found("szuka", &["Koszyk gubi rabat", "Zły VAT"]);
    s.report("naprawia", "ok");
    s.report("sprawdza", "nie-przeszlo");
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    assert_eq!((s.run.round, s.working()), (2, vec!["szuka"]));
    s.found("szuka", &["Pusty koszyk"]);
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    assert_eq!(s.run.state, RunState::Done);
    assert_eq!(s.commits, ["Koszyk gubi rabat", "Zły VAT", "Pusty koszyk"]);
    assert_eq!(
        s.order(),
        ["szuka", "naprawia", "sprawdza", "naprawia", "sprawdza", "naprawia", "sprawdza", "szuka", "naprawia", "sprawdza"]
    );
    // One session per role for the whole run.
    assert_eq!(s.opened, ["szuka", "naprawia", "sprawdza"]);
    assert!(s.run.items.iter().all(|i| i.state == ItemState::Done && i.commit.is_some()));
}

#[test]
fn items_go_one_at_a_time_through_a_shared_copy() {
    let mut s = Sim::new(bugs());
    s.found("szuka", &["A", "B"]);
    assert!(s.last("naprawia").contains("szczegóły: A"));
    s.report("naprawia", "ok");
    // B waits: A is not checked and committed yet.
    assert_eq!(s.working(), ["sprawdza"]);
    s.report("sprawdza", "ok");
    assert_eq!(s.commits, ["A"]);
    assert_eq!(s.working(), ["naprawia"]);
    assert!(s.last("naprawia").contains("szczegóły: B"));
}

#[test]
fn known_items_are_not_handed_on_again() {
    let mut s = Sim::new(bugs());
    s.found("szuka", &["Zły VAT"]);
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    assert!(s.last("szuka").contains("Zły VAT"), "the next round names what was already reported");
    s.found("szuka", &["zły  vat.", "Nowy błąd"]);
    assert_eq!(s.run.items.len(), 2);
    assert!(s.last("naprawia").contains("Nowy błąd"));
    assert!(s.run.bus.iter().any(|m| m.text.contains("zły  vat.")), "the skipped one is written down");
}

#[test]
fn ends_after_the_given_rounds() {
    let mut s = Sim::new(with(bugs(), "end", json!({"rounds": 1})));
    s.found("szuka", &["A"]);
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    assert_eq!((s.run.state, s.run.reason.as_str()), (RunState::Done, "Zrobione: ustalona liczba rund (1)."));
    assert!(s.run.ended_ms.is_some_and(|t| t > 0 && t <= s.now));
    assert_eq!(s.order().iter().filter(|r| **r == "szuka").count(), 1);
}

#[test]
fn ends_after_two_rounds_without_new_items() {
    let mut s = Sim::new(bugs());
    s.found("szuka", &["A"]);
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    s.found("szuka", &["A"]);
    assert_eq!((s.run.state, s.run.empty_rounds, s.run.round), (RunState::Running, 1, 3));
    s.found("szuka", &[]);
    assert_eq!((s.run.state, s.run.reason.as_str()), (RunState::Done, "Zrobione: 2 rundy pod rząd bez nowych pozycji."));
}

#[test]
fn a_new_item_starts_the_count_of_empty_rounds_again() {
    let mut s = Sim::new(bugs());
    s.found("szuka", &[]);
    s.found("szuka", &["A"]);
    s.report("naprawia", "ok");
    s.report("sprawdza", "ok");
    s.found("szuka", &[]);
    assert_eq!((s.run.state, s.run.empty_rounds), (RunState::Running, 1));
}

pub(super) fn two_devs() -> Value {
    json!({
        "name": "Na zmianę",
        "roles": [
            {"id": "a", "name": "A", "agent": "claude", "task": "Pracuj.", "access": "zmienia"},
            {"id": "b", "name": "B", "agent": "codex", "task": "Dokończ.", "access": "zmienia"}
        ],
        "links": [{"from": "a", "to": "b"}, {"from": "b", "to": "a"}]
    })
}

#[test]
fn without_items_a_round_is_empty_when_nothing_was_committed() {
    let mut s = Sim::new(two_devs());
    for _ in 0..4 {
        s.report("a", "ok");
        s.report("b", "ok");
    }
    assert_eq!((s.run.state, s.run.round, s.commits.len()), (RunState::Running, 5, 4));
    s.nothing_changed = true;
    s.report("a", "ok");
    s.report("b", "ok");
    s.report("a", "ok");
    s.report("b", "ok");
    assert_eq!(s.run.state, RunState::Done);
}

/// Seen with real agents: the work is done and the list of cases comes along, empty.
#[test]
fn an_empty_list_next_to_work_does_not_skip_the_next_session() {
    let mut s = Sim::new(two_devs());
    s.found("a", &[]);
    assert_eq!(s.working(), ["b"]);
    s.found("b", &[]);
    assert_eq!((s.run.round, s.run.empty_rounds, s.commits.len()), (2, 0, 1));
    // Nobody changed anything: that is what an empty round is.
    s.nothing_changed = true;
    for _ in 0..2 {
        s.found("a", &[]);
        s.found("b", &[]);
    }
    assert_eq!((s.run.state, s.commits.len()), (RunState::Done, 1));
}

/// The same when nothing is left of the list: its titles are blank or known from before.
#[test]
fn a_list_without_new_cases_next_to_work_does_not_skip_the_next_session() {
    let mut s = Sim::new(two_devs());
    s.found("a", &[" "]);
    assert_eq!(s.working(), ["b"]);
    s.report("b", "ok");
    s.found("a", &["Koszyk"]);
    s.report("b", "ok");
    let saved = s.commits.len();
    s.found("a", &["koszyk."]);
    assert_eq!((s.run.round, s.working(), s.commits.len()), (3, vec!["b"], saved), "checked before it is saved");
}

#[test]
fn an_empty_list_from_a_checker_is_a_check_like_any_other() {
    let mut v = two_devs();
    v["roles"][1]["access"] = json!("czyta");
    let mut s = Sim::new(v);
    s.report("a", "ok");
    s.found("b", &[]);
    assert_eq!((s.run.round, s.run.empty_rounds, s.commits.len()), (2, 0, 1));
    assert!(!s.run.bus.iter().any(|m| m.text.contains("nic nowego")));
}

#[test]
fn ends_at_the_hour_and_lets_the_open_turn_finish() {
    let mut s = Sim::until(bugs(), Some(60 * MIN));
    s.found("szuka", &["A", "B"]);
    s.wait(61 * MIN);
    assert_eq!((s.run.state, s.working()), (RunState::Running, vec!["naprawia"]));
    s.report("naprawia", "ok");
    assert_eq!((s.run.state, s.run.reason.as_str()), (RunState::Done, "Minęła godzina końca."));
    assert_eq!(s.sent.len(), 2, "nothing new was started");
    // The unchecked fix is kept apart from the checked ones.
    assert_eq!((s.commits.len(), s.aside.len()), (0, 1));
}

#[test]
fn a_turn_that_never_ends_does_not_hold_the_end_forever() {
    let mut s = Sim::until(bugs(), Some(60 * MIN));
    s.found("szuka", &["A"]);
    s.wait(75 * MIN);
    assert_eq!(s.run.state, RunState::Done);
    assert!(s.aside.is_empty(), "files of a working session are left alone");
}

#[test]
fn a_chain_ends_after_one_pass() {
    let mut v = bugs();
    v["links"].as_array_mut().unwrap().truncate(2);
    let mut s = Sim::new(v);
    s.found("szuka", &["A", "B"]);
    for _ in 0..2 {
        s.report("naprawia", "ok");
        s.report("sprawdza", "ok");
    }
    assert_eq!((s.run.state, s.run.reason.as_str(), s.run.round), (RunState::Done, "Zrobione: wszystkie kroki.", 1));
    assert_eq!(s.commits, ["A", "B"]);
}

pub(super) fn fan(n: usize, split: bool, max: u8) -> Value {
    let mut roles = vec![json!({"id": "plan", "name": "Plan", "agent": "claude", "task": "Spisz plan."})];
    let mut links = vec![];
    for i in 0..n {
        roles.push(json!({"id": format!("w{i}"), "name": format!("W{i}"), "agent": "codex", "task": "Zrób.", "access": "zmienia", "copy": format!("k{i}")}));
        links.push(json!({"from": "plan", "to": format!("w{i}"), "split": split}));
    }
    json!({"name": "Plan", "roles": roles, "links": links, "maxSessions": max})
}

#[test]
fn at_most_max_sessions_work_at_once() {
    let mut s = Sim::new(fan(5, false, 2));
    s.report("plan", "ok");
    assert_eq!(s.working().len(), 2);
    let first = s.working()[0].to_string();
    s.report(&first, "ok");
    assert_eq!(s.working().len(), 2);
}

#[test]
fn split_shares_the_work_and_plain_links_copy_it() {
    let mut s = Sim::new(fan(2, true, 8));
    s.found("plan", &["A", "B", "C"]);
    let of = |s: &Sim, r: &str| s.run.jobs.iter().filter(|j| j.role == r).count();
    assert_eq!((of(&s, "w0"), of(&s, "w1")), (2, 1));
    let mut s = Sim::new(fan(2, false, 8));
    s.found("plan", &["A", "B", "C"]);
    assert_eq!((of(&s, "w0"), of(&s, "w1")), (3, 3));
}

#[test]
fn sessions_with_their_own_copies_work_at_the_same_time() {
    let mut s = Sim::new(fan(2, true, 8));
    s.found("plan", &["A", "B"]);
    assert_eq!(s.working(), ["w0", "w1"]);
}

#[test]
fn the_bus_shows_who_gave_what_to_whom() {
    let mut s = Sim::new(bugs());
    s.found("szuka", &["A"]);
    let m = s.run.bus.iter().find(|m| m.kind == BusKind::Handover).unwrap();
    assert_eq!((m.from.as_deref(), m.to.as_deref()), (Some("szuka"), Some("naprawia")));
    assert_eq!(m.items, ["A"]);
}

#[test]
fn a_run_survives_being_written_and_read() {
    let mut s = Sim::new(bugs());
    s.found("szuka", &["A"]);
    let text = serde_json::to_string(&s.run).unwrap();
    let back: Run = serde_json::from_str(&text).unwrap();
    assert_eq!(serde_json::to_string(&back).unwrap(), text);
}
