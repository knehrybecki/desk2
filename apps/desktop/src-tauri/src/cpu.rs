//! The processor in the status bar: how hot and how busy it is, and which tile keeps it busy.
//! The temperature comes from the sensor thread (thermal.rs). The graphics card heats the same chip, so it stands beside (gpu.rs).

use crate::gpu;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Ten minutes.
const HISTORY: usize = 120;
const TOP: usize = 8;
/// The CPU time of the processes is compared over at least this long,
const WINDOW: Duration = Duration::from_millis(400);
/// but not with what was read when the panel was open the last time.
const STALE: Duration = Duration::from_secs(10);

/// The CPU time of all cores since the computer started, in any unit.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Ticks {
    user: u64,
    system: u64,
    idle: u64,
}

/// How busy the processor was, in %.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Sample {
    /// Unix time in seconds.
    at: u64,
    user: f32,
    system: f32,
    /// The graphics card, in %. None where Desk cannot tell, here and below.
    gpu: Option<f32>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Process {
    name: String,
    /// % of one core, as Activity Monitor counts.
    percent: f32,
    /// % of the graphics card.
    gpu: Option<f32>,
    /// The tile or the chat it runs in.
    owner: Option<String>,
}

/// The tile or the chat that uses the processor most, with everything it started.
#[derive(Debug, PartialEq, Serialize)]
pub struct Busiest {
    owner: String,
    /// Its busiest program.
    program: String,
    percent: f32,
}

#[derive(Serialize)]
pub struct Details {
    celsius: Option<f32>,
    cores: usize,
    /// The last 1, 5 and 15 minutes. None: Windows does not count it.
    load: Option<[f64; 3]>,
    /// % of the graphics card, the last 10 s: one reading jumps between 0 and 26 on a quiet Mac.
    gpu: Option<f32>,
    /// One for every 5 s, oldest first.
    history: Vec<Sample>,
    /// The busiest for the processor, the busiest first, then those that are among the busiest only for the card.
    top: Vec<Process>,
    busiest: Option<Busiest>,
}

/// A tile or a chat and its first process.
pub type Root = (String, u32);

struct Proc {
    pid: u32,
    parent: u32,
    name: String,
    /// CPU time so far.
    time: Duration,
}

struct Reading {
    at: Instant,
    procs: Vec<Proc>,
}

impl Reading {
    fn now() -> Self {
        Self { procs: os::procs(), at: Instant::now() }
    }
}

/// The share of user and of system code between two readings, in %.
fn usage(a: Ticks, b: Ticks) -> Option<(f32, f32)> {
    let user = b.user.checked_sub(a.user)? as f64;
    let system = b.system.checked_sub(a.system)? as f64;
    let all = user + system + b.idle.checked_sub(a.idle)? as f64;
    (all > 0.0).then(|| ((user / all * 100.0) as f32, (system / all * 100.0) as f32))
}

/// macOS: `ps -A -o pid=,ppid=,time=,comm=`. The time is minutes and seconds ("413:51.32", with a comma in some
/// languages), the program may be a path with spaces, or "-zsh" for a login shell.
#[cfg(any(target_os = "macos", test))]
fn parse_ps(out: &str) -> Vec<Proc> {
    out.lines()
        .filter_map(|line| {
            let mut rest = line.trim();
            let mut word = || {
                let (word, tail) = rest.split_once(char::is_whitespace)?;
                rest = tail.trim_start();
                Some(word)
            };
            let (pid, parent, time) = (word()?.parse().ok()?, word()?.parse().ok()?, word()?.replace(',', "."));
            let secs = time.split(':').try_fold(0.0, |sum, part| Some(sum * 60.0 + part.parse::<f64>().ok()?))?;
            let name = rest.rsplit('/').next()?.trim_start_matches('-').to_string();
            Some(Proc { pid, parent, name, time: Duration::try_from_secs_f64(secs).ok()? })
        })
        .collect()
}

/// The tile or the chat of each process: the nearest one above it.
fn owners<'a>(roots: &'a [Root], procs: &[Proc]) -> HashMap<u32, &'a str> {
    let parents: HashMap<u32, u32> = procs.iter().map(|p| (p.pid, p.parent)).collect();
    let roots: HashMap<u32, &str> = roots.iter().map(|(owner, pid)| (*pid, owner.as_str())).collect();
    let owner_of = |mut pid: u32| {
        // Process trees are flatter than this; reused numbers could make a circle.
        for _ in 0..64 {
            if let Some(owner) = roots.get(&pid) {
                return Some(*owner);
            }
            pid = *parents.get(&pid)?;
        }
        None
    };
    procs.iter().filter_map(|p| Some((p.pid, owner_of(p.pid)?))).collect()
}

/// What used the processor between two readings. A process seen only once counts for nothing.
fn compare(before: &Reading, after: &Reading, card: Option<&gpu::Shares>, roots: &[Root]) -> (Vec<Process>, Option<Busiest>) {
    let secs = after.at.duration_since(before.at).as_secs_f32();
    let old: HashMap<u32, Duration> = before.procs.iter().map(|p| (p.pid, p.time)).collect();
    let owners = owners(roots, &after.procs);
    // None: nobody knows. A program that is not in the list does not use the card.
    let card = |pid: u32| card.map(|all| all.get(&pid).copied().unwrap_or(0.0));
    let mut used: Vec<(&Proc, f32, Option<f32>)> = after
        .procs
        .iter()
        .filter_map(|p| Some((p, p.time.saturating_sub(*old.get(&p.pid)?).as_secs_f32() / secs * 100.0, card(p.pid))))
        .filter(|(_, percent, card)| *percent >= 0.5 || card.is_some_and(|c| c >= 0.5))
        .collect();
    used.sort_by(|a, b| b.1.total_cmp(&a.1));
    let mut tiles: Vec<Busiest> = vec![];
    for (p, percent, _) in &used {
        let Some(owner) = owners.get(&p.pid) else { continue };
        match tiles.iter_mut().find(|t| t.owner == *owner) {
            Some(tile) => tile.percent += percent,
            // They come sorted, so the first program of a tile is its busiest.
            None => tiles.push(Busiest { owner: owner.to_string(), program: p.name.clone(), percent: *percent }),
        }
    }
    let mut by_card: Vec<&(&Proc, f32, Option<f32>)> = used.iter().skip(TOP).filter(|u| u.2.is_some_and(|c| c >= 0.5)).collect();
    by_card.sort_by(|a, b| b.2.unwrap_or(0.0).total_cmp(&a.2.unwrap_or(0.0)));
    let top = used.iter().take(TOP).chain(by_card.into_iter().take(TOP)).map(|(p, percent, card)| Process {
        name: p.name.clone(),
        percent: *percent,
        gpu: *card,
        owner: owners.get(&p.pid).map(|o| o.to_string()),
    });
    (top.collect(), tiles.into_iter().max_by(|a, b| a.percent.total_cmp(&b.percent)))
}

#[derive(Default)]
struct State {
    celsius: Option<f32>,
    /// The last two readings.
    gpu: [Option<f32>; 2],
    ticks: Option<Ticks>,
    history: VecDeque<Sample>,
    last: Option<Reading>,
}

impl State {
    fn add(&mut self, celsius: Option<f32>, ticks: Option<Ticks>, gpu: Option<f32>, at: u64) {
        self.celsius = celsius;
        self.gpu = [self.gpu[1], gpu];
        if let Some((user, system)) = self.ticks.zip(ticks).and_then(|(a, b)| usage(a, b)) {
            self.history.push_back(Sample { at, user, system, gpu });
            if self.history.len() > HISTORY {
                self.history.pop_front();
            }
        }
        self.ticks = ticks;
    }

    fn gpu(&self) -> Option<f32> {
        let [before, now] = self.gpu;
        Some(before.map_or(now?, |b| (b + now.unwrap_or(b)) / 2.0)).filter(|_| now.is_some())
    }
}

#[derive(Default)]
pub struct Monitor {
    state: Mutex<State>,
    card: Mutex<gpu::Total>,
    programs: Mutex<gpu::Programs>,
}

impl Monitor {
    /// One reading of the sensor thread (thermal.rs), every 5 s.
    pub fn add(&self, celsius: Option<f32>) {
        let at = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
        let (ticks, gpu) = (os::ticks(), self.card.lock().unwrap_or_else(|e| e.into_inner()).read());
        self.state().add(celsius, ticks, gpu, at);
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The last reading of the processor. None: this computer has no sensor Desk can read.
    pub fn celsius(&self) -> Option<f32> {
        self.state().celsius
    }

    /// `cpu` for the queue of heavy work, which goes by the processor on macOS only (heavy/pace.rs).
    pub fn busy(&self) -> Option<f32> {
        if cfg!(target_os = "macos") { self.cpu() } else { None }
    }

    /// How busy the processor is, %: the last 10 s, so one spike says nothing. None where Desk cannot tell.
    pub fn cpu(&self) -> Option<f32> {
        let state = self.state();
        let last: Vec<f32> = state.history.iter().rev().take(2).map(|s| s.user + s.system).collect();
        (!last.is_empty()).then(|| last.iter().sum::<f32>() / last.len() as f32)
    }

    /// How busy the graphics card is, %: the last 10 s. None where Desk cannot tell.
    pub fn gpu(&self) -> Option<f32> {
        self.state().gpu()
    }

    /// For the open panel. `processes`: also what uses the processor most; without it no process is looked at.
    /// The first look at the processes has nothing to compare with, so it takes `WINDOW`.
    pub fn details(&self, roots: &[Root], processes: bool) -> Details {
        let (top, busiest) = if processes { self.top(roots) } else { Default::default() };
        let state = self.state();
        Details {
            celsius: state.celsius,
            cores: std::thread::available_parallelism().map_or(1, |n| n.get()),
            load: os::load(),
            gpu: state.gpu(),
            history: state.history.iter().cloned().collect(),
            top,
            busiest,
        }
    }

    fn top(&self, roots: &[Root]) -> (Vec<Process>, Option<Busiest>) {
        let mut programs = self.programs.lock().unwrap_or_else(|e| e.into_inner());
        let last = self.state().last.take().filter(|r| r.at.elapsed() < STALE);
        let before = last.unwrap_or_else(|| {
            programs.read();
            Reading::now()
        });
        std::thread::sleep(WINDOW.saturating_sub(before.at.elapsed()));
        let after = Reading::now();
        let found = compare(&before, &after, programs.read().as_ref(), roots);
        self.state().last = Some(after);
        found
    }
}

#[cfg(target_os = "macos")]
mod os {
    use super::Ticks;

    const HOST_CPU_LOAD_INFO: i32 = 3;

    unsafe extern "C" {
        fn mach_host_self() -> u32;
        fn host_statistics(host: u32, flavor: i32, info: *mut u32, count: *mut u32) -> i32;
    }

    pub fn ticks() -> Option<Ticks> {
        // Asked once: every call adds a reference to the port.
        static HOST: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
        // SAFETY: takes nothing.
        let host = *HOST.get_or_init(|| unsafe { mach_host_self() });
        let mut ticks = [0u32; 4];
        let mut count = ticks.len() as u32;
        // SAFETY: writes at most `count` numbers into `ticks`.
        let ok = unsafe { host_statistics(host, HOST_CPU_LOAD_INFO, ticks.as_mut_ptr(), &mut count) } == 0;
        let [user, system, idle, nice] = ticks.map(u64::from);
        ok.then_some(Ticks { user: user + nice, system, idle })
    }

    pub(super) use super::unix_load as load;

    /// `ps` runs as root, so it sees the processes of the system too.
    pub fn procs() -> Vec<super::Proc> {
        let out = crate::background::command("/bin/ps")
            .args(["-A", "-o", "pid=,ppid=,time=,comm="])
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
            .unwrap_or_default();
        super::parse_ps(&out)
    }
}

#[cfg(unix)]
fn unix_load() -> Option<[f64; 3]> {
    let mut load = [0.0; 3];
    // SAFETY: writes at most 3 numbers into `load`.
    (unsafe { libc::getloadavg(load.as_mut_ptr(), 3) } == 3).then_some(load)
}

/// The first line of `/proc/stat`: "cpu  user nice system idle iowait irq softirq steal guest guest_nice".
#[cfg(any(target_os = "linux", test))]
fn parse_stat(text: &str) -> Option<Ticks> {
    let mut words = text.lines().next()?.strip_prefix("cpu ")?.split_whitespace();
    let mut next = || words.next()?.parse::<u64>().ok();
    let (user, nice, system, idle) = (next()?, next()?, next()?, next()?);
    // A processor that waits for the disk is free. Guests are counted in `user` already.
    let (iowait, irq, softirq, steal) = (next().unwrap_or(0), next().unwrap_or(0), next().unwrap_or(0), next().unwrap_or(0));
    Some(Ticks { user: user + nice, system: system + irq + softirq + steal, idle: idle + iowait })
}

/// `/proc/<pid>/stat`: "42 (a (b) c) S 1 ...". `hertz`: ticks in a second.
#[cfg(any(target_os = "linux", test))]
fn parse_proc(pid: u32, text: &str, hertz: u64) -> Option<Proc> {
    let (_, name) = text.split_once('(')?;
    let (name, rest) = name.rsplit_once(')')?;
    let fields: Vec<&str> = rest.split_whitespace().collect();
    let number = |i: usize| fields.get(i)?.parse::<u64>().ok();
    let time = Duration::from_millis((number(11)? + number(12)?) * 1000 / hertz.max(1));
    Some(Proc { pid, parent: number(1)? as u32, name: name.into(), time })
}

#[cfg(target_os = "linux")]
mod os {
    pub(super) use super::unix_load as load;

    pub fn ticks() -> Option<super::Ticks> {
        super::parse_stat(&std::fs::read_to_string("/proc/stat").ok()?)
    }

    pub fn procs() -> Vec<super::Proc> {
        // SAFETY: only asks for a number.
        let hertz = unsafe { libc::sysconf(libc::_SC_CLK_TCK) }.max(1) as u64;
        let pids = std::fs::read_dir("/proc").into_iter().flatten().flatten().filter_map(|e| e.file_name().to_str()?.parse::<u32>().ok());
        pids.filter_map(|pid| super::parse_proc(pid, &std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?, hertz)).collect()
    }
}

#[cfg(windows)]
mod os {
    use std::time::Duration;
    use windows::Win32::Foundation::{CloseHandle, FILETIME};
    use windows::Win32::System::Threading::{GetProcessTimes, GetSystemTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

    /// In units of 100 ns.
    fn number(t: FILETIME) -> u64 {
        u64::from(t.dwHighDateTime) << 32 | u64::from(t.dwLowDateTime)
    }

    pub fn ticks() -> Option<super::Ticks> {
        let (mut idle, mut kernel, mut user) = Default::default();
        // SAFETY: writes into the three locals.
        unsafe { GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)) }.ok()?;
        // The time of the kernel holds the idle time too.
        Some(super::Ticks { user: number(user), system: number(kernel).saturating_sub(number(idle)), idle: number(idle) })
    }

    pub fn load() -> Option<[f64; 3]> {
        None
    }

    fn time(pid: u32) -> Option<Duration> {
        let (mut made, mut ended, mut kernel, mut user) = Default::default();
        // SAFETY: writes into the locals; the handle is closed right after.
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let got = GetProcessTimes(process, &mut made, &mut ended, &mut kernel, &mut user);
            let _ = CloseHandle(process);
            got.ok()?;
        }
        Some(Duration::from_nanos((number(kernel) + number(user)) * 100))
    }

    /// Those of the system that an ordinary user may not ask about are left out. 0 is the idle processor.
    pub fn procs() -> Vec<super::Proc> {
        let all = crate::thermal::processes().into_iter().filter(|p| p.pid != 0);
        all.filter_map(|p| Some(super::Proc { pid: p.pid, parent: p.parent, time: time(p.pid)?, name: p.name })).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_user_and_system_and_keeps_ten_minutes() {
        let a = Ticks { user: 100, system: 50, idle: 850 };
        assert_eq!(usage(a, Ticks { user: 160, system: 70, idle: 870 }), Some((60.0, 20.0)));
        assert_eq!(usage(a, a), None);
        // The counters started again.
        assert_eq!(usage(a, Ticks { user: 1, system: 1, idle: 1 }), None);

        let mut state = State::default();
        for i in 0..=(HISTORY as u64 + 5) {
            state.add(Some(50.0), Some(Ticks { user: i * 3, system: i, idle: i * 6 }), Some(if i % 2 == 0 { 10.0 } else { 30.0 }), i);
        }
        assert_eq!(state.history.len(), HISTORY);
        assert_eq!(state.history.back(), Some(&Sample { at: HISTORY as u64 + 5, user: 30.0, system: 10.0, gpu: Some(30.0) }));
        assert_eq!(state.gpu(), Some(20.0), "one reading jumps");
        state.add(None, None, None, 0);
        assert_eq!(state.gpu(), None);
    }

    #[test]
    fn reads_ps() {
        let out = "    1     0  32:21.97 /sbin/launchd\n  412     1   0:00,50 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Helper (Renderer)\nbad\n  900   412 413:51.32 -zsh\n";
        let rows: Vec<_> = parse_ps(out).into_iter().map(|p| (p.pid, p.parent, p.name, p.time.as_millis())).collect();
        assert_eq!(rows, [
            (1, 0, "launchd".into(), 1_941_970),
            (412, 1, "Google Chrome Helper (Renderer)".into(), 500),
            (900, 412, "zsh".to_string(), 24_831_320),
        ]);
    }

    #[test]
    fn names_the_tile_of_a_process_and_the_busiest_one() {
        let start = Instant::now();
        let reading = |secs: u64, rows: &[(u32, u32, &str, u64)]| Reading {
            at: start + Duration::from_secs(secs),
            procs: rows.iter().map(|&(pid, parent, name, ms)| Proc { pid, parent, name: name.into(), time: Duration::from_millis(ms) }).collect(),
        };
        let before = reading(0, &[(1, 0, "launchd", 0), (100, 1, "zsh", 0), (110, 100, "cargo", 0), (111, 110, "rustc", 0), (200, 1, "claude", 0), (300, 1, "WindowServer", 0)]);
        // 112 started in between.
        let after = reading(1, &[(1, 0, "launchd", 0), (100, 1, "zsh", 0), (110, 100, "cargo", 300), (111, 110, "rustc", 400), (112, 110, "rustc", 900), (200, 1, "claude", 500), (300, 1, "WindowServer", 600)]);
        let (top, busiest) = compare(&before, &after, None, &[("shop".into(), 100), ("chat".into(), 200)]);
        let top: Vec<_> = top.iter().map(|p| (p.name.as_str(), p.percent.round(), p.owner.as_deref())).collect();
        assert_eq!(top, [("WindowServer", 60.0, None), ("claude", 50.0, Some("chat")), ("rustc", 40.0, Some("shop")), ("cargo", 30.0, Some("shop"))]);
        let busiest = busiest.unwrap();
        assert_eq!((busiest.owner.as_str(), busiest.program.as_str(), busiest.percent.round()), ("shop", "rustc", 70.0));

        // Eight programs on the processor, and one that works only on the graphics card: it is in the list too.
        let many = |secs: u64| {
            let rows: Vec<(u32, u32, &str, u64)> = (1..=9).map(|pid| (pid, 0, if pid == 9 { "game" } else { "cc" }, if pid == 9 { 0 } else { secs * 500 })).collect();
            reading(secs, &rows)
        };
        let (top, _) = compare(&many(0), &many(2), Some(&[(9, 60.0)].into()), &[]);
        assert_eq!(top.len(), 9);
        assert_eq!((top[8].name.as_str(), top[8].gpu.map(f32::round), top[0].gpu), ("game", Some(60.0), Some(0.0)));
    }

    #[test]
    fn reads_proc() {
        let stat = "cpu  100 5 50 800 20 3 2 10 7 0\ncpu0 1 1 1 1\n";
        assert_eq!(parse_stat(stat), Some(Ticks { user: 105, system: 65, idle: 820 }));
        let line = "42 (tmux: (a) b) S 7 42 42 0 -1 4194560 1 2 3 4 250 50 0 0 20 0 1 0 99 0 0";
        let p = parse_proc(42, line, 100).unwrap();
        assert_eq!((p.pid, p.parent, p.name.as_str(), p.time), (42, 7, "tmux: (a) b", Duration::from_secs(3)));
    }

    #[test]
    fn reads_this_computer() {
        assert!(os::ticks().is_some_and(|t| t.idle > 0));
        assert!(os::procs().iter().any(|p| p.pid == std::process::id()));
        let details = Monitor::default().details(&[("self".into(), std::process::id())], true);
        assert!(details.load.is_some() == cfg!(unix) && details.cores >= 1, "{:?}", details.load);
        assert!(details.top.len() <= 2 * TOP);
    }
}
