//! Who may start heavy work now and who waits, in the order they came. Only decides: it reads and starts nothing.

use super::{Kind, Limits, Task};
use serde::Serialize;
use std::time::{Duration, Instant};

/// A command let in counts as running from the start, though its processes show up only later.
const STARTS_WITHIN: Duration = Duration::from_secs(20);

/// Why heavy work waits.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "why", rename_all = "camelCase")]
pub enum Reason {
    /// As many as may run at once.
    Full { used: u32, limit: u32 },
    /// "I need the power" is on.
    Power,
    /// The processor is too hot.
    Hot,
    /// Little memory is left.
    Memory,
}

/// A command of an agent that stands before the queue.
#[derive(Debug, Clone, PartialEq)]
pub struct Ask {
    pub id: String,
    pub owner: String,
    pub kind: Kind,
    pub since: Instant,
    /// Why it waits; None until it was first told to.
    pub reason: Option<Reason>,
}

#[derive(Default)]
pub struct Queue {
    waiting: Vec<Ask>,
    /// Let in, not seen running yet.
    started: Vec<(String, Kind, Instant)>,
    running: Vec<Task>,
}

impl Queue {
    pub fn waiting(&self) -> &[Ask] {
        &self.waiting
    }

    pub fn running(&self) -> &[Task] {
        &self.running
    }

    pub fn ask(&mut self, id: String, owner: String, kind: Kind, now: Instant) {
        if !self.waiting.iter().any(|a| a.id == id) {
            self.waiting.push(Ask { id, owner, kind, since: now, reason: None });
        }
    }

    /// Forgets the commands that no longer stand there.
    pub fn keep(&mut self, still: impl Fn(&Ask) -> bool) {
        self.waiting.retain(still);
    }

    /// What runs now. What was let in and has started is no longer counted twice.
    pub fn saw(&mut self, running: Vec<Task>, now: Instant) {
        self.running = running;
        let mut taken = vec![false; self.running.len()];
        let running = &self.running;
        self.started.retain(|(owner, kind, at)| {
            let age = now.duration_since(*at);
            let seen = running.iter().enumerate().position(|(i, t)| !taken[i] && t.kind == *kind && t.owner == *owner && t.secs <= age.as_secs() + 1);
            if let Some(i) = seen {
                taken[i] = true;
            }
            seen.is_none() && age < STARTS_WITHIN
        });
    }

    pub fn used(&self, kind: Kind) -> u32 {
        (self.running.iter().filter(|t| t.kind == kind).count() + self.started.iter().filter(|s| s.1 == kind).count()) as u32
    }

    /// No heavy work runs or is about to.
    pub fn idle(&self) -> bool {
        self.running.is_empty() && self.started.is_empty()
    }

    /// The first who waits only for a place goes although there is none.
    pub fn one_more(&mut self, now: Instant) -> Option<Ask> {
        let i = self.waiting.iter().position(|a| matches!(a.reason, Some(Reason::Full { .. })))?;
        let ask = self.waiting.remove(i);
        self.started.push((ask.owner.clone(), ask.kind, now));
        Some(ask)
    }

    /// Lets in whoever may go now. `held`: nobody may, for this reason; `limits` None: everybody may.
    /// With little memory one may still go when nothing runs: what fills the memory then is not the work of Desk, and
    /// the agents would stand still.
    pub fn decide(&mut self, held: Option<Reason>, limits: Option<Limits>, now: Instant) -> Vec<Ask> {
        let mut go = Vec::new();
        for mut ask in std::mem::take(&mut self.waiting) {
            let why = limits.and_then(|limits| {
                held.filter(|why| *why != Reason::Memory || !self.idle()).or_else(|| {
                    let (used, limit) = (self.used(ask.kind), limits.of(ask.kind));
                    // More may run than the limit says now: "3 of 2 taken" would look like a mistake.
                    (used >= limit).then_some(Reason::Full { used, limit: limit.max(used) })
                })
            });
            match why {
                Some(why) => {
                    ask.reason = Some(why);
                    self.waiting.push(ask);
                }
                None => {
                    self.started.push((ask.owner.clone(), ask.kind, now));
                    go.push(ask);
                }
            }
        }
        go
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIMITS: Option<Limits> = Some(Limits { builds: 1, tests: 2 });

    fn task(owner: &str, kind: Kind, secs: u64) -> Task {
        Task { owner: owner.into(), kind, secs }
    }

    fn ids(asks: &[Ask]) -> Vec<&str> {
        asks.iter().map(|a| a.id.as_str()).collect()
    }

    #[test]
    fn lets_in_up_to_the_limit_in_the_order_they_came() {
        let start = Instant::now();
        let at = |secs| start + Duration::from_secs(secs);
        let mut q = Queue::default();
        for (i, owner) in ["a", "b", "c", "d"].iter().enumerate() {
            q.ask(format!("t{i}"), owner.to_string(), Kind::Test, start);
        }
        // Asking again does not take a second place.
        q.ask("t3".into(), "d".into(), Kind::Test, start);
        q.ask("b0".into(), "a".into(), Kind::Build, start);
        assert_eq!(ids(&q.decide(None, LIMITS, start)), ["t0", "t1", "b0"]);
        assert_eq!(ids(q.waiting()), ["t2", "t3"]);
        assert_eq!(q.waiting()[0].reason, Some(Reason::Full { used: 2, limit: 2 }));
        // Both show up as processes: still two, not four.
        q.saw(vec![task("a", Kind::Test, 3), task("b", Kind::Test, 3)], at(5));
        assert!(q.decide(None, LIMITS, at(5)).is_empty());
        q.saw(vec![task("b", Kind::Test, 9)], at(9));
        assert_eq!(ids(&q.decide(None, LIMITS, at(9))), ["t2"]);
        // A higher limit works at once, for those already waiting too.
        assert_eq!(ids(&q.decide(None, Some(Limits { builds: 1, tests: 3 }), at(9))), ["t3"]);
    }

    #[test]
    fn a_command_that_never_showed_up_frees_its_place() {
        let start = Instant::now();
        let mut q = Queue::default();
        q.ask("b0".into(), "a".into(), Kind::Build, start);
        q.ask("b1".into(), "a".into(), Kind::Build, start);
        assert_eq!(ids(&q.decide(None, LIMITS, start)), ["b0"]);
        // An older build of the same session is not the one just let in.
        let later = start + Duration::from_secs(5);
        q.saw(vec![task("a", Kind::Build, 60)], later);
        assert_eq!(q.used(Kind::Build), 2);
        q.saw(vec![], start + STARTS_WITHIN);
        assert_eq!(ids(&q.decide(None, LIMITS, start + STARTS_WITHIN)), ["b1"]);
    }

    #[test]
    fn little_memory_lets_in_one_at_a_time_and_a_free_processor_one_more() {
        let now = Instant::now();
        let mut q = Queue::default();
        for id in ["a", "b", "c"] {
            q.ask(id.into(), id.into(), Kind::Test, now);
        }
        assert_eq!(ids(&q.decide(Some(Reason::Memory), LIMITS, now)), ["a"]);
        assert!(q.waiting().iter().all(|a| a.reason == Some(Reason::Memory)));
        // It is no place that they wait for.
        assert_eq!(q.one_more(now), None);
        assert_eq!(ids(&q.decide(None, LIMITS, now)), ["b"]);
        assert_eq!(q.one_more(now).map(|a| a.id).as_deref(), Some("c"));
        q.ask("d".into(), "d".into(), Kind::Test, now);
        assert!(q.decide(None, LIMITS, now).is_empty());
        assert_eq!(q.waiting()[0].reason, Some(Reason::Full { used: 3, limit: 3 }));
    }

    #[test]
    fn holds_everybody_and_lets_everybody_go() {
        let now = Instant::now();
        let mut q = Queue::default();
        q.ask("a".into(), "a".into(), Kind::Test, now);
        q.ask("b".into(), "b".into(), Kind::Build, now);
        assert!(q.decide(Some(Reason::Power), LIMITS, now).is_empty());
        assert!(q.waiting().iter().all(|a| a.reason == Some(Reason::Power)));
        q.keep(|a| a.id != "a");
        // Turned off: no limits, no reasons.
        assert_eq!(ids(&q.decide(Some(Reason::Hot), None, now)), ["b"]);
    }
}
