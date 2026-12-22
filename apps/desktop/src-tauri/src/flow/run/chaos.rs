//! Random reports, answers, crashes and clicks. Whatever happens, sessions never
//! mix their changes and the run never stands still without a reason.
use super::tests::{MIN, Sim, bugs, fan, two_devs, with};
use super::trouble::{crossed, two_checkers};
use super::*;
use serde_json::json;

/// A tiny generator, so every failure can be repeated from its seed.
struct Dice(u64);

impl Dice {
    fn roll(&mut self, n: usize) -> usize {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        ((self.0 >> 33) % n as u64) as usize
    }
}

fn check(s: &Sim, seed: u64) {
    let r = &s.run;
    let busy: Vec<_> = r.roles.values().filter(|x| x.job.is_some()).collect();
    assert!(busy.len() <= usize::from(r.def.max_sessions), "seed {seed}: too many sessions");
    for (i, a) in busy.iter().enumerate() {
        assert!(busy[..i].iter().all(|b| b.copy != a.copy), "seed {seed}: two sessions in one copy");
        let job = r.jobs.iter().find(|j| Some(j.id) == a.job).unwrap();
        assert_eq!(job.state, JobState::Active, "seed {seed}");
        let held = r.copies[&a.copy].held_by;
        assert!(held.is_none_or(|h| h == r.case_of(job.id)), "seed {seed}: works among someone else's changes");
    }
    for (name, c) in &r.copies {
        if let Some(h) = c.held_by {
            let j = r.jobs.iter().find(|j| j.id == h).unwrap();
            assert!(j.copies.contains(name) && j.parent.is_none(), "seed {seed}: a copy without an owner");
        }
    }
    for j in r.jobs.iter().filter(|j| j.state == JobState::Active && r.active()) {
        assert!(r.roles.values().any(|x| x.job == Some(j.id)), "seed {seed}: a case nobody has");
    }
    for (id, x) in &r.roles {
        assert!(!x.parked.contains_key(&x.seat), "seed {seed}: two sessions on one account");
        assert!(x.wake_ms.is_none() || x.job.is_none(), "seed {seed}: works in its sleep");
        let waits = r.jobs.iter().any(|j| j.state == JobState::Queued && j.role == *id);
        assert!(x.wake_ms.is_none() || waits || r.state != RunState::Running || r.closing.is_some(), "seed {seed}: sleeps without a case");
    }
    for q in r.questions.iter().filter(|q| q.answer.is_none() && r.active()) {
        let j = r.jobs.iter().find(|j| j.id == q.job).unwrap();
        assert!(j.asked.contains(&q.id), "seed {seed}: a question nobody waits with");
    }
}

fn act(s: &mut Sim, dice: &mut Dice) {
    let working: Vec<String> = s.run.roles.iter().filter(|(_, r)| r.phase == Phase::Working).map(|(id, _)| id.clone()).collect();
    let one = (!working.is_empty()).then(|| working[dice.roll(working.len())].clone());
    match (dice.roll(29), one) {
        (0..=12, Some(role)) => {
            let results = s.run.def.results(&role);
            let result = results[dice.roll(results.len())].clone();
            let items = (dice.roll(3) == 0).then(|| {
                (0..dice.roll(4)).map(|_| ReportItem { title: format!("Sprawa {}", dice.roll(40)), detail: String::new() }).collect()
            });
            let question = (dice.roll(8) == 0).then(|| Ask { text: "Co dalej?".into(), options: vec![] });
            let slug = s.slug(&role);
            let _ = s.ev(Event::Reported { role, report: Report { result, summary: "x".into(), items, question } });
            if dice.roll(6) > 0 {
                s.turn(&slug, TurnState::Idle);
            }
        }
        (13, Some(role)) => {
            let slug = s.slug(&role);
            s.turn(&slug, TurnState::Gone);
        }
        (14, Some(role)) => {
            let slug = s.slug(&role);
            s.turn(&slug, TurnState::Idle);
        }
        (15..=17, _) => {
            let open: Vec<u32> = s.run.questions.iter().filter(|q| q.answer.is_none()).map(|q| q.id).collect();
            if !open.is_empty() {
                let _ = s.ev(Event::Answer { question: open[dice.roll(open.len())], text: "Tak".into() });
            }
        }
        (18, _) => drop(s.ev(Event::Pause)),
        (19, _) => s.unsaved = if s.unsaved.is_some() || dice.roll(3) > 0 { None } else { Some("pełny dysk".into()) },
        (20, _) => s.broken = if s.broken.is_some() || dice.roll(3) > 0 { None } else { Some("brak konta".into()) },
        (21, _) => s.now += 16 * MIN,
        (22, _) => {
            // The owner changes the workflow in the middle of the work.
            let mut def = s.run.def.clone();
            match dice.roll(3) {
                0 if def.links.len() > 1 => drop(def.links.pop()),
                1 => {
                    let one = dice.roll(def.roles.len());
                    if !def.start.contains(&def.roles[one].id) {
                        let gone = def.roles.remove(one).id;
                        def.links.retain(|l| l.from != gone && l.to != gone);
                    }
                }
                _ => {
                    let one = dice.roll(def.roles.len());
                    def.roles[one].agent = "gemini".into();
                }
            }
            let _ = s.ev(Event::Apply { def: Box::new(def), end_at_ms: s.run.end_at_ms });
        }
        (23, None) => drop(s.ev(Event::Say { role: None, text: "Hej".into() })),
        (24 | 25, _) => {
            let keys: Vec<String> = s.run.def.roles.iter().flat_map(Role::seats).map(|seat| seat.key()).collect();
            let limits = keys.into_iter().map(|k| (k, Limit { used: [5.0, 92.0, 98.0][dice.roll(3)], resets_ms: s.now + dice.roll(90) as i64 * MIN }));
            let _ = s.ev(Event::Limits(limits.collect()));
        }
        (26, Some(role)) => {
            let slug = s.slug(&role);
            s.turn(&slug, TurnState::Limit);
        }
        (27, _) => {
            let writing = s.run.roles.iter().find(|(_, r)| r.phase == Phase::Handing && r.slug.is_some()).map(|(id, _)| id.clone());
            if let Some(role) = writing {
                let slug = s.slug(&role);
                let _ = s.ev(Event::HandedOff { role, text: "Zostało pół.".into() });
                s.turn(&slug, TurnState::Idle);
            }
        }
        (28, _) => {
            let parked: Vec<String> = s.run.roles.values().flat_map(|r| r.parked.values().map(|p| p.slug.clone())).collect();
            for slug in parked {
                s.turn(&slug, TurnState::Woke);
            }
        }
        _ => drop(s.ev(Event::Resume)),
    }
}

/// Desk starts again with what it wrote down, sometimes together with the computer.
fn restart(s: &mut Sim, dice: &mut Dice) {
    s.run = serde_json::from_str(&serde_json::to_string(&s.run).unwrap()).unwrap();
    let boot = if dice.roll(3) == 0 { format!("start {}", dice.roll(1000)) } else { s.run.boot.clone() };
    if boot != s.run.boot {
        for slug in s.turns.keys().cloned().collect::<Vec<_>>() {
            s.turn(&slug, TurnState::Gone);
        }
    }
    s.run.reattach(&boot, s.now);
}

/// Every session goes along from now on; the run must reach its end.
fn calm_down(s: &mut Sim, seed: u64) {
    // Two sessions that change something in every round would rightly go on for ever.
    (s.unsaved, s.broken, s.nothing_changed) = (None, None, true);
    let _ = s.ev(Event::Resume);
    for _ in 0..600 {
        if s.run.roles.values().any(|r| r.wake_ms.is_some()) {
            s.now += MIN;
        }
        s.tick();
        check(s, seed);
        if !s.run.active() {
            return;
        }
        let _ = s.ev(Event::Resume);
        for q in s.run.questions.clone().iter().filter(|q| q.answer.is_none()) {
            s.ev(Event::Answer { question: q.id, text: "Tak".into() }).unwrap();
        }
        let working: Vec<String> = s.run.roles.iter().filter(|(_, r)| r.phase != Phase::Idle && r.slug.is_some()).map(|(id, _)| id.clone()).collect();
        for role in working {
            let slug = s.slug(&role);
            if s.turns[&slug].state == TurnState::Working {
                let items = s.run.def.start.contains(&role).then(Vec::new);
                let result = s.run.roles[&role].results.last().cloned().unwrap_or_default();
                let _ = s.ev(Event::Reported { role, report: Report { result, summary: String::new(), items, question: None } });
                s.turn(&slug, TurnState::Idle);
            }
        }
    }
    panic!("seed {seed}: never ends: {:?} round {} jobs {:#?}", s.run.state, s.run.round, s.run.jobs.iter().filter(|j| j.open()).collect::<Vec<_>>());
}

/// `FLOW_SEEDS=5000 cargo test chaos` for a longer look.
fn seeds(usual: u64) -> std::ops::Range<u64> {
    0..std::env::var("FLOW_SEEDS").ok().and_then(|n| n.parse().ok()).unwrap_or(usual)
}

/// Every session has two more accounts behind it.
fn with_relay(mut def: serde_json::Value) -> serde_json::Value {
    for role in def["roles"].as_array_mut().unwrap() {
        role["relay"] = json!([{ "account": "firma2" }, { "agent": "codex", "account": "k3" }]);
    }
    def
}

#[test]
fn nothing_random_breaks_a_run() {
    for seed in seeds(120) {
        let mut dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
        for _ in 0..8 {
            dice.roll(2);
        }
        let def = match dice.roll(6) {
            0 => bugs(),
            1 => two_checkers(),
            2 => with(two_checkers(), "maxSessions", json!(1)),
            3 => two_devs(),
            4 => fan(3, dice.roll(2) == 0, 2),
            _ => crossed(),
        };
        let def = if dice.roll(2) == 0 { with_relay(def) } else { def };
        let def = with(def, "maxTries", json!(1 + dice.roll(3)));
        let def = with(def, "stuck", json!(["odloz", "zapytaj", "zdecyduj"][dice.roll(3)]));
        let mut s = Sim::unstarted(def, None);
        s.run.boot = "start".into();
        for _ in 0..120 {
            if !s.run.active() {
                break;
            }
            act(&mut s, &mut dice);
            check(&s, seed);
            if dice.roll(12) == 0 {
                restart(&mut s, &mut dice);
                check(&s, seed);
            }
            s.tick();
            check(&s, seed);
        }
        if s.run.active() {
            calm_down(&mut s, seed);
        }
    }
}

#[test]
fn a_random_run_always_ends_at_its_hour() {
    for seed in seeds(80) {
        let mut dice = Dice(seed.wrapping_mul(0xD1B5_4A32_D192_ED03));
        let def = if dice.roll(2) == 0 { two_checkers() } else { with_relay(crossed()) };
        let mut s = Sim::until(def, Some(120 * MIN));
        for _ in 0..40 {
            act(&mut s, &mut dice);
            s.tick();
            check(&s, seed);
        }
        s.now = s.now.max(120 * MIN);
        s.wait(11 * MIN);
        assert!(!s.run.active(), "seed {seed}: {:?}", s.run.state);
    }
}
