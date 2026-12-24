//! How the computer copes: whether heavy work must wait for memory, whether fewer or more tasks fit than the limit says,
//! and whether the person needs the processor right now. Only decides, from the signs it is given.

use super::Smooth;
use crate::memory::Memory;
use std::time::{Duration, Instant};

/// What Desk reads every few seconds. None: this computer does not tell.
#[derive(Debug, Clone, Copy, Default)]
pub struct Signs {
    /// How busy the processor is, %.
    pub busy: Option<f32>,
    /// Programs that want to run, for each core.
    pub load: Option<f64>,
    /// Since the last key or click of a person.
    pub idle: Option<Duration>,
    pub memory: Option<Memory>,
    /// The system itself says that memory has run out.
    pub critical: bool,
}

/// `busy` comes from cpu.rs, which measures it anyway.
pub fn read(busy: Option<f32>) -> Signs {
    Signs { busy, load: load(), idle: os::idle(), memory: crate::memory::read(), critical: os::critical() }
}

/// Memory is low under the first and enough again over the second, % free.
const LOW: (u64, u64) = (8, 12);
/// A full processor alone is fine, that is what it is for. This many programs for each core make the computer stutter.
const OVER: (f32, f64) = (90.0, 2.0);
const CALM: (f32, f64) = (70.0, 1.2);
/// Under this the processor has room for one more than the limit, provided at least this % of memory is free.
const ROOM: f32 = 50.0;
const ROOM_MEMORY: u64 = 20;
const OVER_FOR: Duration = Duration::from_secs(10);
const CALM_FOR: Duration = Duration::from_secs(20);
/// Between two changes of the limit: the first must show in the signs.
const SETTLES: Duration = Duration::from_secs(30);
const STARTS: Duration = Duration::from_secs(15);
/// The person is at the computer; away after the second.
const HERE: (Duration, Duration) = (Duration::from_secs(30), Duration::from_secs(60));

#[derive(Default)]
pub struct Pace {
    low: bool,
    lowered: u32,
    you: bool,
    room: bool,
    over_since: Option<Instant>,
    calm_since: Option<Instant>,
    changed: Option<Instant>,
}

impl Pace {
    pub fn step(&mut self, signs: &Signs, smooth: &Smooth, now: Instant) {
        let free_pct = |m: Memory| m.total.saturating_sub(m.used) * 100 / m.total.max(1);
        self.low = smooth.memory_guard
            && signs.memory.is_some_and(|m| signs.critical || free_pct(m) < if self.low { LOW.1 } else { LOW.0 });
        let over = signs.busy.zip(signs.load).is_some_and(|(busy, load)| busy >= OVER.0 && load >= OVER.1);
        let calm = signs.busy.zip(signs.load).is_none_or(|(busy, load)| busy < CALM.0 || load < CALM.1);
        self.over_since = over.then(|| self.over_since.unwrap_or(now));
        self.calm_since = calm.then(|| self.calm_since.unwrap_or(now));
        let lasts = |since: Option<Instant>, least: Duration| since.is_some_and(|at| now.duration_since(at) >= least);
        let settled = self.changed.is_none_or(|at| now.duration_since(at) >= SETTLES);
        let limits = smooth.limits();
        if smooth.mode == "full" {
            self.lowered = 0;
        } else if settled && lasts(self.over_since, OVER_FOR) && self.lowered + 1 < limits.builds.max(limits.tests) {
            (self.lowered, self.changed) = (self.lowered + 1, Some(now));
        } else if settled && lasts(self.calm_since, CALM_FOR) && self.lowered > 0 {
            (self.lowered, self.changed) = (self.lowered - 1, Some(now));
        }
        // Slowed work still wants to run, so the load alone says whether there is much of it.
        let much = if self.you { signs.load.is_some_and(|load| load >= CALM.1) } else { over };
        self.you = smooth.you_first && much && signs.idle.is_some_and(|idle| idle < if self.you { HERE.1 } else { HERE.0 });
        // Limits of one's own are kept to the letter, and "gentle" means one at a time.
        let mem_room = !signs.critical && signs.memory.is_none_or(|m| free_pct(m) >= ROOM_MEMORY);
        let load_room = signs.load.is_none_or(|load| load < CALM.1);
        self.room = !self.low
            && mem_room
            && load_room
            && self.lowered == 0
            && smooth.mode != "gentle"
            && smooth.builds.is_none()
            && smooth.tests.is_none()
            && signs.busy.is_some_and(|busy| busy < ROOM);
    }

    /// Little memory is left.
    pub fn low(&self) -> bool {
        self.low
    }

    /// How many tasks fewer than the limit.
    pub fn lowered(&self) -> u32 {
        self.lowered
    }

    /// The person works at a computer that has too much to do.
    pub fn you(&self) -> bool {
        self.you
    }

    /// Both the processor and memory have spare capacity now.
    pub fn has_room(&self) -> bool {
        self.room
    }

    /// One more than the limit fits. `last`: when the last task was let in, which may not show in the signs yet.
    pub fn room(&self, last: Option<Instant>, now: Instant) -> bool {
        self.room && last.is_none_or(|at| now.duration_since(at) >= STARTS)
    }
}

/// Whether Desk can tell that a person is at the computer.
pub const SEES_PERSON: bool = cfg!(target_os = "macos");

#[cfg(not(unix))]
fn load() -> Option<f64> {
    None
}

/// Programs that want to run, for each core, over the last minute.
#[cfg(unix)]
fn load() -> Option<f64> {
    let mut load = [0.0f64; 1];
    // SAFETY: writes at most one number into `load`.
    let got = unsafe { libc::getloadavg(load.as_mut_ptr(), 1) };
    let cores = std::thread::available_parallelism().ok()?.get();
    (got == 1).then(|| load[0] / cores as f64)
}

#[cfg(target_os = "macos")]
mod os {
    use std::time::Duration;

    /// Of the keyboard, the mouse and the trackpad themselves: clicks made by an agent do not count. Needs no permission.
    pub fn idle() -> Option<Duration> {
        #[link(name = "ApplicationServices", kind = "framework")]
        unsafe extern "C" {
            fn CGEventSourceSecondsSinceLastEventType(state: i32, kind: u32) -> f64;
        }
        const HARDWARE: i32 = 1;
        const ANY_INPUT: u32 = !0;
        // SAFETY: only asks.
        Duration::try_from_secs_f64(unsafe { CGEventSourceSecondsSinceLastEventType(HARDWARE, ANY_INPUT) }).ok()
    }

    pub fn critical() -> bool {
        let mut level = 0i32;
        let mut len = size_of::<i32>();
        // SAFETY: writes at most `len` bytes into `level`.
        let ok = unsafe { libc::sysctlbyname(c"kern.memorystatus_vm_pressure_level".as_ptr(), (&raw mut level).cast(), &mut len, std::ptr::null_mut(), 0) } == 0;
        // 1 normal, 2 warning, 4 critical.
        ok && level >= 4
    }
}

#[cfg(not(target_os = "macos"))]
mod os {
    pub fn idle() -> Option<std::time::Duration> {
        None
    }
    pub fn critical() -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CALM_SIGNS: Signs = Signs { busy: Some(60.0), load: Some(0.8), idle: None, memory: None, critical: false };
    const OVER_SIGNS: Signs = Signs { busy: Some(99.0), load: Some(3.5), ..CALM_SIGNS };

    fn mode(mode: &str) -> Smooth {
        Smooth { mode: mode.into(), ..Smooth::default() }
    }

    /// Steps every 5 s for so long.
    fn run(pace: &mut Pace, at: &mut Instant, secs: u64, signs: Signs, smooth: &Smooth) {
        for _ in 0..secs / 5 {
            pace.step(&signs, smooth, *at);
            *at += Duration::from_secs(5);
        }
    }

    #[test]
    fn lowers_the_limit_of_an_overloaded_computer_and_raises_it_again() {
        let (mut pace, mut at) = (Pace::default(), Instant::now());
        let own = Smooth { builds: Some(3), tests: Some(3), ..mode("balanced") };
        // A spike says nothing, nor does a processor that is just full.
        run(&mut pace, &mut at, 10, OVER_SIGNS, &own);
        run(&mut pace, &mut at, 60, Signs { load: Some(1.1), ..OVER_SIGNS }, &own);
        assert_eq!(pace.lowered(), 0);
        run(&mut pace, &mut at, 20, OVER_SIGNS, &own);
        assert_eq!(pace.lowered(), 1);
        // One is always left.
        run(&mut pace, &mut at, 300, OVER_SIGNS, &own);
        assert_eq!(pace.lowered(), 2);
        // In between nothing changes.
        run(&mut pace, &mut at, 300, Signs { load: Some(1.6), ..OVER_SIGNS }, &own);
        assert_eq!(pace.lowered(), 2);
        run(&mut pace, &mut at, 30, CALM_SIGNS, &own);
        assert_eq!(pace.lowered(), 1);
        run(&mut pace, &mut at, 60, CALM_SIGNS, &own);
        assert_eq!(pace.lowered(), 0);
        run(&mut pace, &mut at, 300, OVER_SIGNS, &mode("full"));
        assert_eq!(pace.lowered(), 0);
    }

    #[test]
    fn memory_is_low_until_there_is_clearly_more() {
        let mut pace = Pace::default();
        let mut low = |used: u64, critical: bool, smooth: &Smooth| {
            pace.step(&Signs { memory: Some(Memory { used, total: 100 }), critical, ..CALM_SIGNS }, smooth, Instant::now());
            pace.low()
        };
        let on = mode("full");
        assert_eq!([91, 93, 90, 88].map(|used| low(used, false, &on)), [false, true, true, false]);
        assert!(low(50, true, &on));
        assert!(!low(99, true, &Smooth { memory_guard: false, ..on }));
    }

    #[test]
    fn the_person_comes_first_only_while_there_is_too_much_work() {
        let mut pace = Pace::default();
        let mut you = |idle: u64, signs: Signs, smooth: &Smooth| {
            pace.step(&Signs { idle: Some(Duration::from_secs(idle)), ..signs }, smooth, Instant::now());
            pace.you()
        };
        let on = mode("balanced");
        assert!(!you(1, CALM_SIGNS, &on));
        assert!(!you(45, OVER_SIGNS, &on));
        assert!(you(1, OVER_SIGNS, &on));
        // Slowed, the work leaves the processor free, but it is still there.
        assert!(you(45, Signs { busy: Some(40.0), load: Some(3.0), ..CALM_SIGNS }, &on));
        assert!(!you(61, OVER_SIGNS, &on));
        assert!(you(1, OVER_SIGNS, &on));
        assert!(!you(1, CALM_SIGNS, &on));
        assert!(!you(1, OVER_SIGNS, &Smooth { you_first: false, ..on }));
    }

    #[test]
    fn a_free_processor_has_room_for_one_more() {
        let (mut pace, now) = (Pace::default(), Instant::now());
        let free = Signs { busy: Some(20.0), ..CALM_SIGNS };
        let mut room = |signs: Signs, smooth: &Smooth, last: Option<Instant>| {
            pace.step(&signs, smooth, now);
            pace.room(last, now + STARTS)
        };
        assert!(room(free, &mode("balanced"), None) && room(free, &mode("full"), Some(now)));
        assert!(!room(free, &mode("balanced"), Some(now + Duration::from_secs(5))));
        assert!(!room(free, &mode("gentle"), None));
        assert!(!room(free, &Smooth { tests: Some(3), ..mode("balanced") }, None));
        assert!(!room(CALM_SIGNS, &mode("balanced"), None));
        assert!(!room(Signs { busy: None, ..free }, &mode("balanced"), None));
        // Memory must also have room, and load must be low.
        assert!(!room(Signs { memory: Some(Memory { used: 85, total: 100 }), ..free }, &mode("balanced"), None));
        assert!(room(Signs { memory: Some(Memory { used: 70, total: 100 }), ..free }, &mode("balanced"), None));
        assert!(!room(Signs { load: Some(1.5), ..free }, &mode("balanced"), None));
    }

    #[test]
    fn reads_this_computer() {
        let signs = read(Some(5.0));
        assert_eq!(signs.busy, Some(5.0));
        assert_eq!(signs.idle.is_some(), SEES_PERSON);
        assert_eq!(signs.load.is_some(), cfg!(unix));
    }
}
